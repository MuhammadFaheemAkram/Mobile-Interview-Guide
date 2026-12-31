---
title: The Compose Mental Model & Runtime
summary: What declarative UI means in Compose, what the compiler plugin does to a composable function, how the slot table, groups and positional memoization work, how the Recomposer turns state changes into frames, the three phases, the Applier and LayoutNode tree, and why the runtime is not tied to Android.
level: advanced
tags: [android, kotlin, compose, runtime, compiler-plugin, slot-table, recomposer, applier, layoutnode]
checked: 2026-12-23
---

## Overview

Jetpack Compose is a declarative UI toolkit: you write functions that describe the UI for the current state, and the framework keeps the screen in sync when that state changes. Since Google I/O 2026 Android UI development is officially Compose first, so senior Android interviews now ask about Compose the way they used to ask about the View lifecycle: not "what does `remember` do" but "where does the remembered value live, and why does it move when I reorder a list".

Three layers explain almost everything:

1. **The compiler plugin** rewrites every `@Composable` function. It adds a hidden `Composer` parameter and change flags, wraps bodies in **groups** with keys derived from source position, and generates the code that skips a function when its inputs have not changed.
2. **The runtime** (`androidx.compose.runtime`) records the result of each composition in a **slot table**, remembers values by their position in it, tracks which state each scope read, and schedules **recomposition** of only the scopes whose state changed. It manages a tree of nodes through an **Applier**, without knowing what the nodes are.
3. **Compose UI** (`androidx.compose.ui`) supplies the node type (`LayoutNode`), the layout and drawing phases, input and semantics, and the Android integration (`AndroidComposeView`).

Interviewers ask this topic to see whether you have a correct mental model or a set of memorised rules. With the model, the rules follow: composables must be side-effect free because they can run any number of times; call order matters because identity is positional; state reads should be deferred because each phase tracks its own reads; and Compose can render terminals, widgets and iOS because the runtime is just a tree manager.

This page is the foundation for the rest of the section. Recomposition and stability, state and snapshots, side effects, and layout each have their own topic; here they appear only as far as the model needs them.

## How it works under the hood

### Declarative UI: UI as a function of state

In the View system you build a tree of objects once and then **mutate** it: `textView.text = name`, `button.isEnabled = false`. Every state change needs code that finds the right view and updates it, and bugs come from views and state drifting apart.

In Compose you describe the UI for the current state:

```kotlin
@Composable
fun Greeting(name: String, enabled: Boolean, onClick: () -> Unit) {
    Column {
        Text("Hello, $name")
        Button(onClick = onClick, enabled = enabled) { Text("Continue") }
    }
}
```

There is no handle to a `Text` and no setter. When `name` changes, Compose calls `Greeting` again (or only the parts that read `name`), compares the result with what it produced last time, and applies the difference to the real UI tree. The function does not return a UI object: it returns `Unit`, and the UI is **emitted** as a side product of calling it.

That gives the rules every composable must follow:

| Property | Why it is required |
| --- | --- |
| **Idempotent** | Called with the same inputs, it must emit the same UI. Compose may call it again at any time |
| **Free of side effects** | It may run many times per second, be skipped, or be discarded if composition is abandoned. Side effects belong in effect handlers |
| **Fast** | It can run every frame during an animation. No I/O, no heavy computation in the body |
| **Independent of call order between siblings** | The documentation reserves the right to compose siblings in any order or in parallel, so a composable must not depend on a sibling having run first |

### The compiler plugin

`@Composable` is not a normal annotation that a library reads at runtime. It is a **type modifier**, like `suspend`, that the Compose compiler plugin understands. Since Kotlin 2.0 the plugin lives in the Kotlin repository and ships with the Kotlin version, applied with the Gradle plugin `org.jetbrains.kotlin.plugin.compose`.

The plugin changes each composable function in four ways:

1. **Extra parameters.** It adds `$composer: Composer` and one or more `$changed: Int` bitmasks, plus `$default: Int` if the function has default arguments. Calls between composables pass these along, which is why a composable can only be called from another composable: a normal function has no `Composer` to pass. Like `suspend`, this is function colouring.
2. **Groups.** It wraps the body and parts of it in calls such as `$composer.startRestartGroup(key)` and `endRestartGroup()`. Groups are the structure of the slot table, and each has a **key**: an integer the compiler derives from the source location of the call.
3. **Skipping.** For each parameter it records in `$changed` whether the caller already knows the value is the same, different, static or uncertain. If every parameter is known unchanged (or compares equal) and the function is skippable, the generated code calls `skipToGroupEnd()` and the body does not run.
4. **Restart scopes.** For a restartable function, `endRestartGroup()` returns a scope, and the generated code registers a lambda that calls the function again with the same arguments. That is how Compose recomposes only `Greeting` when a state it read changes, without re-running its parent.

Simplified, `Greeting` above becomes something like this (real output depends on the compiler version and differs in detail):

```kotlin
fun Greeting(
    name: String,
    enabled: Boolean,
    onClick: () -> Unit,
    $composer: Composer?,
    $changed: Int,
) {
    val composer = $composer!!.startRestartGroup(0x4f2a91c3) // key from source location
    var dirty = $changed
    // For each parameter whose state the caller did not already know, compare now.
    if ($changed and 0b0110 == 0) {
        dirty = dirty or if (composer.changed(name)) 0b0100 else 0b0010
    }
    // ... same for enabled (next 3 bits) and onClick
    // The real code compares dirty against a bit pattern meaning
    // "force bit clear and every parameter known to be Same".
    if (!allParamsSame(dirty) || !composer.skipping) {
        Column(composer, 0) {
            Text("Hello, $name", composer, 0)
            Button(onClick, enabled, composer, 0) { Text("Continue", composer, 6) }
        }
    } else {
        composer.skipToGroupEnd() // inputs unchanged: reuse last result
    }
    composer.endRestartGroup()?.updateScope { nextComposer, _ ->
        Greeting(name, enabled, onClick, nextComposer, updateChangedFlags($changed or 1))
    }
}
```

What to take from it:

- Each parameter uses **3 bits** of `$changed`: two describe whether it is same, different, static or uncertain, and one records stability. Bit 0 forces recomposition. With 10 parameters per `Int`, functions with many parameters get several `$changed` ints.
- The caller passes what it knows. A literal (`"Continue"`) is **static**, so the callee never compares it. A value the caller just compared is passed as same or different, so comparisons are not repeated down the tree.
- Whether a parameter can be compared at all depends on stability. With **strong skipping** (the default since the compiler moved into Kotlin 2.0.20), unstable parameters are compared by instance and lambdas are remembered automatically. The recomposition topic covers stability, skipping and compiler reports.

### Groups

A group is a region of the slot table that corresponds to a piece of the composable call tree. The compiler emits several kinds:

| Group | Emitted for | Purpose |
| --- | --- | --- |
| Restart group | Restartable composable function bodies | Can be recomposed on its own when state it read changes |
| Replaceable group | Conditional or non-restartable code, inline composables | Can be replaced as a whole when the branch changes |
| Movable group | `key(...) { }` and `movableContentOf` | Can move to a new position and keep its state |
| Node group | `ComposeNode` and `ReusableComposeNode` | Owns a node in the UI tree (a `LayoutNode` in Compose UI) |
| Reusable group | `ReusableContent`, lazy list items | Can be reused for different content, keeping the node but resetting state |

Groups give the runtime its notion of **identity**. A composable call's identity is the path of group keys from the root to it, plus its position among siblings with the same key. Two calls to `Text` on different lines have different keys. A `Text` call inside a `for` loop has the same key every iteration, so its iterations are told apart by order, which is why reordering a list without `key` moves state to the wrong item.

### The slot table

The slot table is where a composition stores everything it needs to remember between runs:

- The **group tree**: for each group, its key, flags, size and parent, stored in a flat `IntArray`.
- The **slots**: an `Array<Any?>` holding remembered values, parameter values used for comparison, composition locals, recompose scopes and node references.

It is a linear, flat structure rather than a tree of objects, because composition walks it in exactly the order the code executes. Historically it is implemented as a **gap buffer**: an array with an empty region (the gap) at the current editing position, so inserting or removing groups where the composer is working is cheap, and moving the gap is a copy. Reading during recomposition uses a `SlotReader`; inserting new content uses a `SlotWriter` on a separate insert table that is merged when changes are applied. `Anchor` objects track positions that stay valid when content moves.

> [!NOTE]
> The runtime has an experimental alternative implementation, enabled with `ComposeRuntimeFlags.isLinkBufferComposerEnabled` (off by default), which stores the slot table as linked buffers to make deleting, moving and reordering content cheaper. You do not need it in normal apps; it is worth knowing that the storage behind the model is an implementation detail that is still evolving.

```mermaid
flowchart LR
  A["Root group"] --> B["Restart group: Greeting"]
  B --> C["Node group: Column"]
  C --> D["Restart group: Text, slot holds last text"]
  C --> E["Restart group: Button, slots hold enabled and onClick"]
  E --> F["Remembered: interaction source"]
  B --> G["Recompose scope for Greeting"]
```

### Positional memoization: how `remember` works

`remember { expensive() }` stores a value in the slot at the current position and returns it on later compositions instead of recomputing it. The compiler turns it into something like:

```kotlin
val value = composer.cache(invalid = false) { expensive() }
// cache() reads the next slot:
//   if it holds Composer.Empty, compute, write the result with updateRememberedValue, return it
//   otherwise return the stored value
```

With keys, `remember(userId) { load(userId) }` becomes `composer.cache(composer.changed(userId)) { ... }`: the stored key is compared and the value is recomputed when it differs.

This is called **positional memoization** because the cache key is the position in the composition, not a name. Consequences:

- A remembered value lives exactly as long as its group stays in the composition. When the group is removed (a branch flips, an item leaves a list), the value is **forgotten**. Objects implementing `RememberObserver` get `onForgotten`, which is how effects and coroutine scopes are cleaned up.
- Two calls at different source positions never share a value, even with identical code.
- Inside loops, the position is the iteration index unless you add `key(item.id)`, which creates a movable group whose identity follows the item.
- `remember` survives recomposition but not configuration changes or process death. `rememberSaveable` writes to the saved state registry, and `retain` (Compose 1.10) keeps values across configuration changes without serialisation. The state topic covers the choice.

### Composition, recomposition and the change list

```mermaid
sequenceDiagram
  participant S as Snapshot system
  participant R as Recomposer
  participant C as Composition
  participant A as Applier
  S->>R: apply notification, states X and Y changed
  R->>R: find scopes that read X or Y, mark invalid
  R->>R: await next frame from the frame clock
  R->>C: recompose invalid scopes
  C->>C: run restart lambdas, compare slots, record changes
  C->>A: apply recorded changes to the node tree
  C->>C: dispatch remember observers, run SideEffects
  Note over A: Layout and draw phases follow in the same frame
```

- **Initial composition** runs the whole content, writes the slot table and records changes that create nodes.
- **Recomposition** does not start at the root. The runtime tracks which `RecomposeScope` read which state object (state reads during composition register the current scope as an observer). When the snapshot system reports that states changed, the `Recomposer` invalidates exactly those scopes and, on the next frame, re-runs their restart lambdas. Inside them, children whose inputs are unchanged are skipped.
- **Changes are recorded, then applied.** While composing, the composer does not touch the UI tree directly. It records operations (insert node, remove, move, update property, remember value) in a change list. Only when composition of the frame succeeds does it apply them through the `Applier` and to the slot table, then notify `RememberObserver`s and run `SideEffect` callbacks. If composition throws, the recorded changes are discarded and the UI stays consistent.

### The Recomposer and the frame clock

On Android each window has a `Recomposer` (created by `WindowRecomposer` the first time a `ComposeView` attaches, shared by all compositions in that window). It runs `runRecomposeAndApplyChanges()` in a coroutine on the main thread's `AndroidUiDispatcher`, and its `MonotonicFrameClock` is backed by `Choreographer`. The loop is:

1. Wait until some composition has invalid scopes or pending work.
2. `withFrameNanos { }`: suspend until the next frame, so many state changes in the same frame produce one recomposition.
3. When the frame arrives, first resume frame-aligned work such as animations that also used `withFrameNanos`, so the values they write count for this frame.
4. Recompose all invalid compositions and apply their changes.

This is why setting a state value does not recompose immediately: it schedules work for the next frame. It is also why tests need a clock: the Compose test rule controls the frame clock so recomposition can be advanced deterministically.

### The three phases

Every frame Compose can run up to three phases for the parts of the UI that need them:

```mermaid
flowchart LR
  A["Composition: what to show, runs composables, updates the node tree"] --> B["Layout: measure and place each LayoutNode"]
  B --> C["Drawing: record draw commands into graphics layers"]
```

| Phase | Answers | State reads here trigger |
| --- | --- | --- |
| Composition | What nodes exist, with which parameters | Recomposition of the reading scope, then layout and draw as needed |
| Layout (measure and place) | Size and position of each node | Re-measure or re-place only, no recomposition |
| Drawing | Pixels | Redraw only |

Each phase tracks its own state reads. Reading an animated offset in the composition (`Modifier.offset(x.value.dp)`) recomposes every frame; reading it in the placement lambda (`Modifier.offset { IntOffset(x.value.roundToInt(), 0) }`) only re-places. This is the single most important performance idea in Compose; the layout and performance topics go deeper.

### The Applier and the node tree

The runtime does not know what a "node" is. It talks to the UI through an `Applier<N>`:

| Method | Called when |
| --- | --- |
| `down(node)` and `up()` | The composer moves into and out of a node's children |
| `insertTopDown(index, node)` or `insertBottomUp(index, node)` | A new node is added under the current one |
| `remove(index, count)` | Nodes leave the composition |
| `move(from, to, count)` | Nodes are reordered (movable groups) |
| `clear()` | The composition is disposed |
| `onBeginChanges()` and `onEndChanges()` | Around a batch of applied changes |

Two insert methods exist because building a tree top-down or bottom-up has different costs. If inserting a child into an attached parent notifies all ancestors (as `LayoutNode` does, to request layout), it is cheaper to build new subtrees bottom-up while detached and attach the finished subtree once. Compose UI's internal `UiApplier` does exactly that.

In Compose UI the node type is **`LayoutNode`**. Layout composables such as `Box`, `Column` and `Text` end in `Layout(...)`, which calls `ReusableComposeNode<ComposeUiNode, Applier<Any>>` to emit a `LayoutNode` and set its measure policy, modifier chain, density and layout direction. Each `LayoutNode` holds:

- A **measure policy** that measures children and decides its size and their positions.
- A **modifier node chain** built from the `Modifier` you passed, as `Modifier.Node` instances that take part in layout, drawing, input and semantics.
- Children and a parent, plus an **Owner**: on Android, the `AndroidComposeView` that hosts the tree.

The same tree produces the semantics tree used by accessibility and tests.

### How Compose reaches the screen on Android

```mermaid
flowchart TD
  A["Activity setContent or a ComposeView in XML"] --> B["AndroidComposeView, a single ViewGroup in the View hierarchy"]
  B --> C["Root LayoutNode"]
  C --> D["LayoutNode tree emitted by composition"]
  B --> E["Measure and layout of LayoutNodes in onMeasure and onLayout"]
  B --> F["Drawing into graphics layers backed by RenderNodes"]
  F --> G["RenderThread and SurfaceFlinger, same pipeline as Views"]
```

`setContent` on a `ComponentActivity` creates a `ComposeView`, which creates an `AndroidComposeView`: one `ViewGroup` from the point of view of the View system (it only has real child Views for interop, through `AndroidView`). Compose measures and places its `LayoutNode`s inside the View `onMeasure` and `onLayout`, draws into `GraphicsLayer`s backed by `RenderNode`s, and from there the frame goes through RenderThread and SurfaceFlinger exactly like a View frame. Input arrives as `MotionEvent`s on that one View and is dispatched through Compose's own hit testing. Accessibility is exposed through an `AccessibilityDelegate` that translates the semantics tree.

### Subcomposition and composition context

Some content is composed separately from its parent, in a **subcomposition**: lazy list items (composed on demand during measurement), `SubcomposeLayout` and `BoxWithConstraints` (composition that depends on constraints), `Dialog` and `Popup` (separate windows). A subcomposition has its own slot table but a parent `CompositionContext`, so composition locals, invalidations and the frame clock flow from the parent. `rememberCompositionContext()` gives you that link if you create your own.

### Pausable composition

Normally a composition pass runs to completion in one go on the main thread. **Pausable composition** lets the runtime compose part of a subtree, pause, and resume later, so work can be spread across frames. Since Compose 1.10, lazy layouts use it for prefetching by default: items that are about to scroll into view are composed in small slices during idle time between frames, which reduces jank when a heavy item appears. It works because composition records changes before applying them: a paused composition has not touched the UI tree yet.

### The runtime and UI split

```mermaid
flowchart TD
  A["Compose compiler plugin, in the Kotlin compiler"] --> B["compose.runtime: Composer, slot table, Recomposer, snapshots, Applier interface"]
  B --> C["compose.ui: LayoutNode, modifiers, layout, drawing, input, semantics"]
  C --> D["compose.foundation: Lazy layouts, text, gestures, scrolling"]
  D --> E["compose.material3: Material components and theming"]
  B --> F["Other node trees: Glance RemoteViews, vector graphics, terminal or iOS renderers"]
```

`compose.runtime` has no dependency on Android or on any UI concept. It is a Kotlin Multiplatform library that manages a tree of nodes of any type and a snapshot-based state system. Everything Android-specific lives in `compose.ui` and above.

That is why Compose is "not tied to Android":

- **Compose Multiplatform** (JetBrains) runs the same runtime, UI and foundation layers on desktop, iOS and web with Skia-based rendering.
- **Jetpack Glance** uses the Compose runtime with its own node types and Applier, translating the result into `RemoteViews` for app widgets. Same composable syntax, entirely different output.
- **Inside Compose UI itself**, vector graphics (`rememberVectorPainter`) are a separate composition with its own Applier over vector nodes.
- Libraries such as **Molecule** use the runtime with no UI at all, to write presenters as composable functions that produce a `StateFlow`, and others render to terminals or native iOS views.

The runtime is a general engine for "keep a tree in sync with state", and Compose UI is one client of it.

## Code examples

### Positional identity in a loop, and `key`

```kotlin
data class Task(val id: Long, val title: String)

@Composable
fun TaskList(tasks: List<Task>) {
    Column {
        for (task in tasks) {
            // Without key: each row's state is stored at "iteration N".
            // Insert a task at the top: titles move down, checkbox states stay where they were,
            // so every tick is now next to the wrong task.
            TaskRow(task)
        }
    }
}

@Composable
fun KeyedTaskList(tasks: List<Task>) {
    Column {
        for (task in tasks) {
            // key creates a movable group: the row's slots follow task.id when the list reorders.
            key(task.id) {
                TaskRow(task)
            }
        }
    }
}

@Composable
private fun TaskRow(task: Task) {
    var checked by remember { mutableStateOf(false) } // lives at this row's position
    Row(verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked = checked, onCheckedChange = { checked = it })
        Text(task.title)
    }
}
```

In real code the checked state should come from the model (it is screen state, not UI element state), but the example shows the runtime behaviour. `LazyColumn` has the same rule through its `key` parameter.

### Remember with and without keys

```kotlin
@Composable
fun UserHeader(userId: String, formatter: DateTimeFormatter) {
    // Recomputed only when userId changes: the key is compared with the stored one.
    val avatarColor = remember(userId) { colorFor(userId) }

    // Computed once for the lifetime of this call site. If formatter changes,
    // this keeps using the first one: a classic stale-capture bug.
    val staleLabel = remember { "Joined " + formatter.format(LocalDate.now()) }

    // Correct: include every input the calculation depends on.
    val label = remember(formatter) { "Joined " + formatter.format(LocalDate.now()) }

    Row {
        Box(Modifier.size(40.dp).background(avatarColor, CircleShape))
        Text(label)
    }
}

private fun colorFor(id: String): Color {
    val hue = id.hashCode().mod(360).toFloat() // mod is never negative
    return Color.hsv(hue, 0.5f, 0.9f)
}
```

### Phase-aware state reads

```kotlin
@Composable
fun SlidingBanner(progress: State<Float>) {
    // Composition read: every frame of the animation recomposes SlidingBanner.
    // Box(Modifier.offset(x = (progress.value * 200).dp)) { ... }

    // Layout read: the lambda runs in the placement phase, so only placement repeats.
    Box(
        Modifier
            .offset { IntOffset((progress.value * 200).roundToInt(), 0) }
            // Draw read: alpha changes only re-run drawing.
            .graphicsLayer { alpha = 0.5f + progress.value / 2f },
    ) {
        Text("Now playing")
    }
}
```

Passing a `State<Float>` (or a lambda `() -> Float`) instead of a `Float` is what makes this possible: the value is read inside the lambdas, not in the composable body.

### Observing the runtime from code

```kotlin
@Composable
fun RecompositionCounter(label: String) {
    // Debug only: counts how many times this scope actually ran.
    val count = remember { IntArray(1) }
    SideEffect { count[0]++ } // runs after each successful composition of this scope
    Text("$label recomposed ${count[0]} times")
}

@Composable
fun ManualInvalidation() {
    // Every restartable composable has a scope; you can invalidate it directly.
    // Useful to understand the model, rarely right in production code.
    val scope = currentRecomposeScope
    Button(onClick = { scope.invalidate() }) { Text("Recompose this scope") }
}
```

Use Layout Inspector's recomposition counts or composition tracing in Perfetto for real investigations; the performance topic covers them.

### A composable that is safe to run many times

```kotlin
@Composable
fun ProductCard(product: Product, onOpen: (Long) -> Unit, analytics: Analytics) {
    // Wrong: runs on every composition, may run for a composition that is discarded.
    // analytics.log("product_shown", product.id)

    // Right: an effect keyed on the identity of what was shown.
    LaunchedEffect(product.id) {
        analytics.log("product_shown", product.id)
    }

    // Derived values are cheap and pure: fine in the body.
    val priceLabel = remember(product.priceCents, product.currency) {
        formatPrice(product.priceCents, product.currency)
    }

    Card(onClick = { onOpen(product.id) }) {
        Column(Modifier.padding(16.dp)) {
            Text(product.name, style = MaterialTheme.typography.titleMedium)
            Text(priceLabel)
        }
    }
}
```

### Moving content without losing its state

```kotlin
@Composable
fun VideoLayoutSwitcher(isLandscape: Boolean) {
    // movableContentOf creates content whose slots and nodes move with it,
    // so the player is not recreated when it changes parent.
    val player = remember {
        movableContentOf {
            VideoPlayer() // holds remembered player state
        }
    }

    if (isLandscape) {
        Row {
            Box(Modifier.weight(2f)) { player() }
            Comments(Modifier.weight(1f))
        }
    } else {
        Column {
            player()
            Comments(Modifier.weight(1f))
        }
    }
}
```

Without `movableContentOf`, flipping `isLandscape` would remove the `VideoPlayer` group from the `Row` branch and insert a new one in the `Column` branch, resetting its state.

## Pitfalls and interview traps

> [!TRAP]
> **"A composable returns UI."** It returns `Unit`. UI is emitted into the node tree through the composer as a side effect of the call. That is why you cannot store a composable's "result" in a variable, and why `@Composable () -> Unit` lambdas are how you pass UI around.

> [!TRAP]
> **"Recomposition re-runs the whole screen."** It re-runs only the invalidated recompose scopes, and inside them skips calls whose inputs did not change. A state read in a small child composable recomposes only that child.

> [!TRAP]
> **"Setting state recomposes immediately."** Writing a state object marks readers invalid; the `Recomposer` waits for the next frame and batches all changes. Reading the UI right after a write in the same frame sees the old tree.

> [!TRAP]
> **"remember survives rotation."** It survives recomposition only. On configuration change the activity, its composition and its slot table are recreated. Use `rememberSaveable`, `retain`, or state in a `ViewModel`, depending on what the value is.

> [!TRAP]
> **Calling a composable conditionally and expecting its state to persist.** When the condition flips, the group is removed and its remembered values are forgotten. Hoist the state above the condition, or keep the call and hide it with a modifier if the state must survive.

> [!WARNING]
> **Side effects in the composable body.** Logging, network calls, writing to a `ViewModel`, or incrementing a counter in the body run on every composition, including compositions that are later discarded or paused. They cause duplicate events and feedback loops (a write that triggers recomposition that writes again). Use `LaunchedEffect`, `SideEffect`, `DisposableEffect` or event callbacks.

> [!TRAP]
> **"The order composables run in is the order they are written."** Today sibling composition order is source order, but the documented contract does not promise it, and pausable composition already splits work across frames. Code that relies on one composable running before another (for example a sibling writing a variable another reads) is fragile.

> [!TRAP]
> **Reading animated state too high.** `val x by animateFloatAsState(...)` read in a screen-level composable recomposes the whole screen every frame. Read it in the lowest place possible, ideally inside a layout or draw lambda.

> [!TRAP]
> **"Compose is an Android library."** The runtime is a Kotlin Multiplatform tree and state engine with no Android dependency. Compose UI is the Android (and Compose Multiplatform) client; Glance, vector graphics and libraries such as Molecule are other clients.

## Interview questions

### Q1. What does "declarative UI" mean in Compose, and how is it different from the View system?

In the View system, you create a tree of view objects once and then imperatively mutate it when state changes: find the view, call a setter. The UI's current state is spread across those objects, and keeping them in sync with the app's state is your job.

In Compose, you write functions that describe the UI for a given state. When the state changes, Compose calls the affected functions again, compares the new description with the previous one, and updates the real UI tree itself. There are no handles to UI elements and no setters. The source of truth is the state you pass in, and the UI is a function of it.

The practical effects: whole classes of bugs disappear (a view showing stale data because one code path forgot a setter), state hoisting and unidirectional data flow become natural, and UI is easier to test and preview. The cost is a new set of rules: composables must be pure and fast, and you think about recomposition and identity instead of view lifecycles.

### Q2. What does the @Composable annotation do?

It changes the function's type, the way `suspend` does. The Compose compiler plugin rewrites every composable: it adds a hidden `Composer` parameter and `$changed` bitmasks (and `$default` for default arguments), wraps the body in groups keyed by source position, generates skipping logic based on whether parameters changed, and for restartable functions registers a lambda so the function can be re-run on its own.

Because of the hidden `Composer` parameter, you can only call a composable from another composable, just as you can only call a suspend function from a coroutine. A `@Composable () -> Unit` is a different function type from `() -> Unit`, and the compiler wraps composable lambdas in objects that can be recomposed independently.

> [!SENIOR]
> Mention where the plugin lives: since Kotlin 2.0 the Compose compiler ships with Kotlin and is applied with `org.jetbrains.kotlin.plugin.compose`, so upgrading Kotlin upgrades the Compose compiler. That changed how teams plan upgrades: there is no separate compiler version matrix anymore, and compiler features such as strong skipping follow Kotlin releases.

### Q3. What is the Composer, and what are the $changed parameters for?

The `Composer` is the runtime object a composition uses while composables run. It walks the slot table in step with the code, starting and ending groups, reading and writing remembered values, comparing parameters, recording changes to the node tree, and tracking which recompose scope is current so that state reads are attributed to it.

`$changed` carries what the caller already knows about each argument: 3 bits per parameter encoding whether it is the same as last time, different, static (a constant that can never change), or uncertain, plus stability information. Bit 0 forces recomposition. The callee only compares parameters marked uncertain, and passes its knowledge further down. That avoids repeating equality checks at every level and lets static arguments skip comparison entirely.

### Q4. What is the slot table?

The slot table is the composition's memory. It records, in a flat structure, the tree of groups produced by the last composition (each group's key, flags, size and parent) and an array of slots holding remembered values, parameter values used for comparison, composition locals, recompose scopes and node references.

It is laid out in execution order, so the composer can walk it linearly while composables run and compare what the code does now with what it did last time. The classic implementation is a gap buffer: an array with a gap at the editing position so that inserting or removing content where the composer is working is cheap. There is also an experimental linked-buffer implementation behind a runtime flag that makes moves and deletions cheaper. Positional memoization (`remember`), skipping and identity are all reads and writes of this table.

### Q5. How does `remember` work, and what is positional memoization?

`remember { calc() }` compiles to a call that reads the next slot at the current position in the slot table. If the slot is empty (first composition at that position), it runs `calc()`, stores the result and returns it; on later compositions it returns the stored value. With keys, it also stores the keys and recalculates when any key changed.

"Positional" means the cache is addressed by where the call sits in the composition, not by a name or by the arguments alone. So the value lives as long as that position (that group) stays in the composition. When a branch flips or an item leaves a list, the value is forgotten, and objects implementing `RememberObserver` get `onForgotten`, which is how `remember { CoroutineScope(...) }`-like helpers and effects clean up.

It does not survive configuration changes: the composition is recreated with the activity. That is `rememberSaveable`, `retain` or a `ViewModel`, depending on what the value is.

### Q6. How does Compose identify a composable call, and why does call order matter?

Each call site has a compile-time key derived from its source location. Identity in the composition is the path of group keys from the root, plus, for siblings with the same key, their order. Two `Text` calls on different lines are distinct by key. Repeated calls from a loop share a key, so they are distinguished only by position: the first iteration's state is "the state of the first `TaskRow`".

If the list changes order or an item is inserted at the top, position-based identity attaches each remembered value to whatever item now sits at that position, so state appears to jump between rows. `key(item.id) { }` creates a movable group whose identity is the key, so the slots move with the item. `LazyColumn` exposes the same idea with its `key` parameter, which also preserves scroll position when items are inserted above.

### Q7. What kinds of groups does the compiler generate?

- **Restart groups** around restartable composable functions: they can be recomposed alone through the scope lambda registered in `endRestartGroup()`.
- **Replaceable groups** around conditional or non-restartable code: when a branch changes, the old group is removed and a new one inserted in its place.
- **Movable groups** for `key()` and movable content: they can change position while keeping their slots.
- **Node groups** for `ComposeNode`: they own a node in the target tree, and the Applier is told to insert, move or remove it.
- **Reusable groups** (`ReusableContent`): the node is kept and reused for new content with fresh state, which lazy lists use to reuse item layouts.

Knowing the kinds explains behaviour: an `if` that flips destroys state because it swaps replaceable groups, while a modifier change keeps state because the same group is updated.

### Q8. Walk me through what happens between a state write and pixels on screen.

1. Code writes `count.value = 3`. The state object records the write in the current snapshot. A write outside any snapshot goes to the global snapshot; Compose UI posts a task to the main thread that applies it and notifies observers (the state topic covers snapshots).
2. The `Recomposer` receives the apply notification with the set of changed state objects, finds the recompose scopes that read any of them, and marks them invalid.
3. It suspends in `withFrameNanos` until the next frame, which batches all writes made in the meantime.
4. On the frame, it recomposes the invalid scopes: their restart lambdas run, children with unchanged inputs are skipped, and the composer records changes.
5. Changes are applied through the Applier to the `LayoutNode` tree; remember observers and `SideEffect`s run.
6. Changed nodes request re-measure or re-draw. The layout phase measures and places affected nodes; the drawing phase records new commands into graphics layers.
7. The frame goes to RenderThread and SurfaceFlinger like any View frame.

If the state was only read in the layout or draw phase, steps 2 to 5 are skipped entirely and only layout or drawing re-runs.

### Q9. What are the three phases of a Compose frame, and why does it matter which phase reads state?

Composition decides what to show by running composables and updating the node tree. Layout measures and places each node (a single-pass measurement with constraints). Drawing records the draw commands.

Each phase tracks its own state reads. A read during composition invalidates the composition scope, which then triggers layout and drawing for what changed. A read inside a layout lambda (`Modifier.offset { }`, `Modifier.layout { }`) invalidates only layout. A read inside a draw lambda (`drawBehind { }`, `graphicsLayer { }`) invalidates only drawing.

So for anything that changes every frame (animations, scroll-linked effects), reading the value in the latest possible phase turns a recomposition per frame into a re-placement or a redraw per frame. It is the main lever for Compose performance.

### Q10. What is the Applier, and what is a LayoutNode?

The `Applier<N>` is the bridge between the runtime and a concrete tree. The runtime knows only that there are nodes, and calls the applier to move down and up the tree, insert nodes top-down or bottom-up, remove, move and clear. It never inspects the nodes.

In Compose UI the node type is `LayoutNode`. Every layout composable ends in `Layout(...)`, which emits a `LayoutNode` through `ReusableComposeNode` and sets its measure policy and modifier chain. A `LayoutNode` knows its children, its measure policy, its chain of `Modifier.Node`s (layout, draw, pointer input, semantics), and its owner, the `AndroidComposeView`. The UI applier inserts bottom-up, so new subtrees are assembled while detached and attached once, instead of notifying ancestors for every inserted node.

### Q11. What is the Recomposer, and how many are there in an app?

The `Recomposer` drives recomposition for one or more compositions. It listens for snapshot apply notifications, keeps the set of invalid scopes, and on each frame from its `MonotonicFrameClock` recomposes and applies changes. On Android, there is typically one per window: `WindowRecomposer` creates it lazily when the first `ComposeView` in that window attaches, runs it on the main thread's `AndroidUiDispatcher`, and ties its frame clock to `Choreographer`. All `ComposeView`s in the window, and their subcompositions (lazy items, dialogs use their own window but a parent context), share it.

It is tied to the window's view tree and lifecycle. When the lifecycle stops, it pauses the frame clock it gives to compositions, so animations and other `withFrameNanos` users stop. Recomposition itself is not paused: a state write in a stopped activity can still recompose, which is one reason to collect flows with `collectAsStateWithLifecycle`.

### Q12. What are the rules for writing composable functions, and why?

- **Idempotent**: same inputs, same UI, because Compose may call it again at any time.
- **No side effects in the body**: it can run many times per frame, be skipped, or run in a composition that is discarded or paused. Side effects go in effect handlers or event callbacks.
- **Fast**: it can run every frame during animations; no I/O, no heavy computation, no blocking.
- **Do not depend on execution order** of siblings or on running at all: skipped composables do not run.
- **Read state as late as possible** and pass the narrowest data down, so that only the right scopes recompose.

All of these follow from one fact: the runtime decides when and how often your function runs.

> [!SENIOR]
> In a team I turn these into review checks and tooling: lint rules from the Compose lint artifacts (for example on unremembered state or modifiers not being the first optional parameter), a custom detector or review rule against logging and repository calls in composable bodies, and composition tracing in performance tests. The rules only stick when they are enforced mechanically.

### Q13. What is a subcomposition, and where does Compose use it?

A subcomposition is a separate composition with its own slot table that is linked to a parent through a `CompositionContext`, so composition locals, invalidation and the frame clock flow from the parent. Compose uses it when content cannot be composed in the normal pass: lazy list items are composed on demand during measurement (only visible and prefetched items), `SubcomposeLayout` and `BoxWithConstraints` compose content after constraints are known, and `Dialog` and `Popup` compose into a separate window.

The cost is real: subcomposition during measurement is more work than plain layout, which is why `BoxWithConstraints` should not be used where a custom `Layout` or modifier would do, and why lazy lists rely on prefetching and pausable composition to stay smooth.

### Q14. What happens if a composable throws during composition?

The composer records changes rather than applying them directly, so when composition of a frame fails, the recorded changes are abandoned: the node tree and slot table stay as they were after the last successful composition, and remember observers for values created in the failed pass get `onAbandoned`. The exception then propagates out of the Recomposer, which on Android crashes the app by default.

This design is also what makes pausable composition and multi-threaded composition possible in principle: nothing is visible until changes are applied. There is no try and catch around a composable call (the compiler forbids it), so error handling belongs in the state layer: model loading and errors as state, and compose UI for each case.

### Q15. Why is Compose described as not tied to Android? Give concrete examples.

The runtime (`compose.runtime`) is a Kotlin Multiplatform library with no Android or UI dependency. It manages a tree of nodes of any type through an `Applier`, and a snapshot-based state system. Android-specific code lives in `compose.ui` and above.

Examples:

- **Compose Multiplatform** runs the runtime, UI and foundation layers on desktop, iOS and web.
- **Jetpack Glance** uses the runtime with its own node types and Applier, and translates the tree into `RemoteViews` for app widgets.
- **Vector graphics** inside Compose UI are a separate composition with its own vector node tree.
- **Molecule** uses the runtime with no UI to build presenters as composable functions that emit a `StateFlow`, giving recomposition and state tracking for business logic.

The interview point: Compose is a general "keep a tree in sync with state" engine, and Compose UI is one client.

### Q16. How does a Compose UI actually get drawn on Android?

`setContent` creates a `ComposeView`, which hosts an `AndroidComposeView`: from the View system's point of view, a single `ViewGroup` (it only gets real child Views for interop). It owns the root `LayoutNode`. In its `onMeasure` and `onLayout` it measures and places the `LayoutNode` tree; in drawing, each node's content is recorded into `GraphicsLayer`s backed by `RenderNode`s. The frame then goes through the same hardware-accelerated pipeline as Views: RenderThread, the GPU, SurfaceFlinger.

Input arrives as `MotionEvent`s to that one View and is dispatched by Compose's own hit testing over `LayoutNode`s. Accessibility is exposed through a delegate that maps the semantics tree to virtual accessibility nodes. That is why a Compose screen shows as one view in the classic View hierarchy dump, and why interop (`AndroidView`, `ComposeView` in XML) is just Views inside Views.

### Q17. What is pausable composition, and why was it added?

Pausable composition lets the runtime compose part of a subtree, stop, and resume later before applying the changes. Since Compose 1.10, lazy layouts use it for prefetching by default: an item about to appear is composed in slices during the idle time between frames, instead of in one block that might overrun a frame.

It works because composition is separated from application: until the change list is applied, nothing in the UI tree has changed, so a paused composition is invisible. It matters most for heavy list items (complex cards, nested rows) where the cost of composing one item could cause a dropped frame on fast scrolls. It is also one more reason composables must be side-effect free: part of a composition may run in a different frame from the rest.

### Q18. A team is moving from Views to Compose. Which mental model shifts do you teach first, and which mistakes do you expect?

I teach four shifts:

1. **No handles, no setters.** UI is a function of state. If something must change on screen, a state value must change. That leads straight into state hoisting and unidirectional data flow.
2. **The runtime decides when your code runs.** Bodies run often, can be skipped, and can be discarded, so they must be pure and fast; effects are explicit.
3. **Identity is positional.** State lives at a position in the composition. Conditionals reset state, loops need keys, and moving content needs `movableContentOf` or hoisted state.
4. **Phases.** Where you read state decides what re-runs. Defer frequently changing reads to layout or draw.

The mistakes I expect, in order of frequency: side effects in bodies (analytics, navigation calls, ViewModel writes), reading animated or scroll state at screen level, unkeyed lists that shuffle state, unstable parameters causing excessive recomposition (less with strong skipping, but still real when each pass creates a new list or object to pass down), and wrapping everything in `remember` without keys so values go stale.

> [!SENIOR]
> A senior answer adds how you measure the migration: recomposition counts in Layout Inspector during review, Macrobenchmark scroll and startup tests before and after, and a small set of shared, well-reviewed components and patterns (a screen template with state hoisting and effects in the right places) so the team copies good code rather than inventing it per screen.

## Problem solving

### Problem 1: Explain and fix state jumping between rows

A filter screen shows a list of saved searches. Each row has an "expanded" toggle held in `remember`. When the user deletes the first search, the second row suddenly appears expanded or collapsed incorrectly, and rows show a preview that was loaded for another search. The code:

```kotlin
@Composable
fun SavedSearches(searches: List<SavedSearch>, onDelete: (SavedSearch) -> Unit) {
    Column {
        searches.forEach { search ->
            SavedSearchRow(search, onDelete)
        }
    }
}

@Composable
fun SavedSearchRow(search: SavedSearch, onDelete: (SavedSearch) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    var preview by remember { mutableStateOf<Preview?>(null) }
    LaunchedEffect(Unit) { preview = loadPreview(search.query) }
    // ... row UI using expanded and preview
}
```

Explain the bug in terms of the runtime and fix it.

#### Solution

Every `SavedSearchRow` call comes from the same source location inside the loop, so all rows share one group key and are identified only by their position. The `remember` slots and the `LaunchedEffect` live at "row 0", "row 1", and so on. Deleting the first item removes the **last** group (there is one fewer iteration), and every remaining row's slots now belong to the item that moved into that position: row 0's `expanded` value is shown for what used to be row 1. The effect has key `Unit`, so it does not restart for the new item; its `preview` holds the old item's data. A load still running at that moment also finishes with the old query, because the effect captured the `search` it was started with.

Fix: give each row an identity based on the item, and key the effect on the data it uses.

```kotlin
@Composable
fun SavedSearches(searches: List<SavedSearch>, onDelete: (SavedSearch) -> Unit) {
    Column {
        searches.forEach { search ->
            key(search.id) { // movable group: slots follow the item
                SavedSearchRow(search, onDelete)
            }
        }
    }
}

@Composable
fun SavedSearchRow(search: SavedSearch, onDelete: (SavedSearch) -> Unit) {
    var expanded by rememberSaveable { mutableStateOf(false) } // also survives rotation
    // produceState restarts when the query changes and is cancelled when the row leaves.
    val preview by produceState<Preview?>(initialValue = null, search.query) {
        value = loadPreview(search.query)
    }
    // ... row UI
}
```

With `key(search.id)`, deleting the first item removes that item's group, and the others keep their slots. Keying the effect on `search.query` makes it restart if the same row's query changes. In a `LazyColumn`, use `items(searches, key = { it.id })`, which does the same and also preserves scroll position. If `expanded` matters beyond the screen (for example it should survive navigation), move it into the screen's UI state in the `ViewModel`, keyed by ID.

### Problem 2: Use the Compose runtime without Compose UI

Build a minimal tree with the Compose runtime and no Android dependency: composables emit nodes into your own tree, and changing a `mutableStateOf` updates only what changed. Render the tree as indented text. This is the core of how Glance, Compose Multiplatform renderers and libraries such as Molecule work.

#### Solution

Three pieces: a node type, an `Applier` for it, and a `Recomposer` driven by a frame clock. Composables emit nodes with `ComposeNode`.

```kotlin
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ComposeNode
import androidx.compose.runtime.Composition
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield

// 1. The node type: plain Kotlin, nothing UI-specific.
class TextNode(var label: String = "") {
    val children = mutableListOf<TextNode>()

    fun render(indent: String = ""): String = buildString {
        if (label.isNotEmpty()) appendLine(indent + label)
        children.forEach { append(it.render(if (label.isEmpty()) indent else "$indent  ")) }
    }
}

// 2. The Applier: how the runtime edits our tree.
class TextApplier(root: TextNode) : AbstractApplier<TextNode>(root) {
    override fun insertTopDown(index: Int, instance: TextNode) {
        current.children.add(index, instance) // cheap: no ancestors to notify
    }

    override fun insertBottomUp(index: Int, instance: TextNode) {
        // We build top-down, so nothing to do here.
    }

    override fun remove(index: Int, count: Int) {
        current.children.remove(index, count) // helper from AbstractApplier
    }

    override fun move(from: Int, to: Int, count: Int) {
        current.children.move(from, to, count)
    }

    override fun onClear() {
        root.children.clear()
    }
}

// 3. Composables that emit nodes.
@Composable
fun Line(text: String) {
    ComposeNode<TextNode, TextApplier>(
        factory = { TextNode() },
        update = { set(text) { label = it } }, // runs only when text changed
    )
}

@Composable
fun Section(title: String, content: @Composable () -> Unit) {
    ComposeNode<TextNode, TextApplier>(
        factory = { TextNode() },
        update = { set(title) { label = it } },
        content = content,
    )
}

// 4. Drive it: a recomposer, a frame clock, and snapshot notifications.
// runBlocking gives a single-threaded event loop, so ordering is predictable.
fun main() = runBlocking {
    val clock = BroadcastFrameClock()
    val recomposer = Recomposer(coroutineContext + clock)
    launch(clock, start = CoroutineStart.UNDISPATCHED) {
        recomposer.runRecomposeAndApplyChanges()
    }

    // Outside Android nothing applies the global snapshot for us: forward writes.
    val writeObserver = Snapshot.registerGlobalWriteObserver {
        launch { Snapshot.sendApplyNotifications() }
    }

    val root = TextNode()
    val composition = Composition(TextApplier(root), recomposer)

    var unread by mutableStateOf(2)
    var showArchive by mutableStateOf(false)

    composition.setContent { // initial composition happens synchronously
        Section("Inbox") {
            Line("Unread: $unread")
            if (showArchive) Line("Archive")
        }
    }
    println(root.render())

    unread = 5
    showArchive = true
    // Let the apply notification run, let the recomposer reach withFrameNanos,
    // then deliver frames. Extra frames with nobody waiting are harmless.
    repeat(3) {
        yield()
        clock.sendFrame(System.nanoTime())
    }
    yield()
    println(root.render())

    writeObserver.dispose()
    composition.dispose()
    recomposer.cancel()
}
```

Output:

```text
Inbox
  Unread: 2

Inbox
  Unread: 5
  Archive
```

What it demonstrates:

- The runtime never inspects `TextNode`. It calls the applier to insert the `Archive` node and the `update` block to change one label. The `Section` node is untouched.
- `set(text) { }` in `update` runs only when the value differs from the one stored in the slot table: that is positional memoization applied to node properties.
- Nothing recomposes until a frame arrives: state writes mark scopes invalid; the `Recomposer` waits on the clock.
- On Android, `AndroidUiFrameClock` (backed by `Choreographer`) replaces `BroadcastFrameClock`, and Compose UI's platform integration applies the global snapshot for you.

The write observer here is deliberately simple. A production setup coalesces notifications (schedule one apply per frame instead of launching per write), which is what libraries built on the runtime do.

### Problem 3: Why does the analytics event fire a different number of times than impressions?

A product grid logs an impression with `analytics.logImpression(product.id)` directly in the `ProductCard` composable body. The data team reports that impression counts are inflated by an unpredictable factor, worse on some devices, and that some products are logged without ever being visible. Explain all the reasons using the runtime model and design the fix.

#### Solution

The body of a composable is not "rendered once". The impression is logged every time the scope runs, and it runs in several situations that are not impressions:

1. **Recomposition.** Any state the card reads (price updates, a favourite toggle, theme change) re-runs the body and logs again.
2. **Prefetch.** Lazy grids compose items that are about to scroll into view; since Compose 1.10, prefetch uses pausable composition by default. Those items are composed but not yet visible, and some never become visible if the user stops scrolling.
3. **Discarded compositions.** A composition that throws or is abandoned still ran the body.
4. **Device differences.** Idle time for prefetch, screen size and refresh rate (more recompositions per second during animations) differ, so the factor varies by device.
5. **Configuration changes** recreate the composition and log again for the same visible items.

The fix separates "composed" from "seen": log in a side effect that runs only after a real impression, and key it so it fires once per item per screen session.

```kotlin
@Composable
fun ProductCard(
    product: Product,
    onImpression: (Long) -> Unit,
    modifier: Modifier = Modifier,
) {
    // The callback can change between compositions; always call the latest one.
    val currentOnImpression by rememberUpdatedState(onImpression)
    Card(
        modifier = modifier.onVisibilityChanged(
            minDurationMs = 500,      // seen for at least half a second
            minFractionVisible = 0.5f, // and at least half on screen
        ) { visible ->
            if (visible) currentOnImpression(product.id)
        },
    ) {
        // ... pure UI
    }
}

class ProductGridViewModel(private val analytics: Analytics) : ViewModel() {
    private val logged = mutableSetOf<Long>() // once per screen session, survives rotation

    fun onImpression(productId: Long) {
        if (logged.add(productId)) analytics.logImpression(productId)
    }
}
```

Key points of the design:

- The composable body stays pure; the impression is an event driven by a visibility signal, not by composition.
- `onVisibilityChanged` (Compose 1.12 deprecated `onFirstVisible` in its favour) reports visibility with a minimum visible fraction and a minimum continuous duration, so prefetched items that never reach the viewport do not count.
- De-duplication lives in the `ViewModel`, which survives configuration changes, so rotation does not double count.
- The event definition (50% visible for 500 ms) is a product decision; write it down with the data team so the metric means the same thing on every platform.

## Recap

- Compose is declarative: composables describe UI for the current state and emit nodes; they return `Unit`, and Compose applies the difference to the real tree.
- `@Composable` is a type modifier like `suspend`: the compiler plugin adds `$composer`, `$changed` (3 bits per parameter) and `$default`, wraps code in keyed groups and generates skipping and restart logic. It ships with Kotlin since 2.0.
- The slot table stores groups and remembered values in execution order; `remember` is positional memoization, so values live as long as their position in the composition.
- Identity is the path of compile-time keys plus order among siblings; use `key()` or lazy list keys for collections, and `movableContentOf` to move content without losing state.
- State reads register the current recompose scope; the `Recomposer` batches invalidations, waits for a frame from `Choreographer`, recomposes only invalid scopes, and applies recorded changes through the Applier.
- Three phases (composition, layout, drawing) each track their own reads; defer frequently changing reads to layout or draw lambdas.
- Compose UI's node is `LayoutNode`, hosted by one `AndroidComposeView` and drawn through RenderNodes on the normal Android pipeline.
- Composables must be idempotent, fast and free of side effects because they can run often, be skipped, be paused (lazy prefetch since 1.10) or be discarded.
- The runtime is a multiplatform tree and state engine with no Android dependency: Compose Multiplatform, Glance, vector graphics and Molecule are all clients of it.
