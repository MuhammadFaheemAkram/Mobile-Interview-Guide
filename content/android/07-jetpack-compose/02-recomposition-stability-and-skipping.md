---
title: Recomposition, Stability & Skipping
summary: What triggers recomposition, how recompose scopes and the compiler's skipping logic work, what makes a type stable, how strong skipping and lambda memoization changed the rules, and how to measure and fix wasted recomposition.
level: advanced
tags: [android, kotlin, compose, recomposition, stability, strong-skipping, performance, compose-compiler]
checked: 2026-12-23
---

## Overview

Twelve football matches are on a live scores screen. One team scores, and Layout Inspector counts a recomposition for all twelve rows.

```kotlin
// :core:model, a module without the Compose compiler
data class Match(val id: Long, val teams: String, val score: String)

// :feature:scores, gets a new list from the socket after every goal
@Composable
fun MatchRow(match: Match) { /* ... */ }
```

Eleven matches are equal to the old ones, and strong skipping is on, so why did their rows run? Because Compose did not call `equals`. It cannot trust a class that its compiler never saw, so it compared instances with `===`, and every match was a new object.

Recomposition is Compose re-running composable functions so the UI matches new state. Skipping is reusing a composable's previous output because its inputs have not changed. Stability is the property of a type that tells the compiler whether "equal now" means "equal later", which makes skipping safe.

The rules changed. Before Kotlin 2.0.20, a single unstable parameter (a `List`, a class from a data module, a `var` property) made a composable impossible to skip. Strong skipping mode, on by default since then (the Compose compiler has shipped with Kotlin since 2.0.0), made every restartable composable skippable and memoized lambdas automatically. Many interview answers in circulation are older than that.

A senior answer separates three questions:

- **What invalidates a scope?** A write to snapshot state that it read, a new parameter value, a `CompositionLocal` change.
- **Can the invalidated function skip?** That depends on whether it is restartable, and on how its parameters compare.
- **Does it matter?** Many "too much recomposition" problems are better fixed by deferring a read to layout or draw, and many "unstable" warnings cost nothing.

> [!NOTE]
> This page assumes the runtime basics from the Compose mental model topic. Snapshot internals are covered in the state topic and effects in the side effects topic.

## How it works under the hood

### What triggers recomposition

There are four sources of invalidation. Everything else ("the parent recomposed", "the screen re-rendered") is a consequence of one of these.

| Source | Mechanism | What gets invalidated |
| --- | --- | --- |
| Snapshot state write | The write is recorded; when the snapshot is applied, apply observers receive the changed state objects | Every recompose scope that read that state object during its last composition |
| New parameter value | A parent's scope re-runs and calls the child with different arguments | The child function, unless it can skip |
| `CompositionLocal` change | `compositionLocalOf` tracks readers; `staticCompositionLocalOf` does not | Readers only (dynamic) or the whole `CompositionLocalProvider` content (static) |
| Explicit invalidation | `currentRecomposeScope.invalidate()`, used by library code | That scope |

The first row is the one that matters most. During composition, the `Recomposer` runs each scope inside a mutable snapshot with a **read observer**. Every `State.value` read is reported to the observer and recorded against the current recompose scope. Later, when any thread writes to that state and the write is applied to the global snapshot, the `Recomposer`'s apply observer maps the changed object back to the scopes that read it, marks them invalid, and asks the frame clock for a frame. On the next frame only those scopes run again.

```mermaid
flowchart TD
  W["Write: count.value = 5"] --> A["Snapshot applied"]
  A --> O["Recomposer apply observer"]
  O --> M["Look up scopes that read count"]
  M --> I["Mark scopes invalid"]
  I --> F["Request next frame"]
  F --> R["Re-run invalid scopes in order"]
  R --> S{"Child params changed?"}
  S -->|"no"| K["Skip child, reuse slot table"]
  S -->|"yes"| C["Run child, diff its output"]
```

> [!TIP]
> Reads are tracked per scope, not per composable call site. If a composable reads `count` and passes it to ten children, a write to `count` invalidates only the reading scope. The children run again only if the value they receive is different and they cannot skip.

### Recompose scopes: who can restart

A recompose scope is the unit Compose can re-run on its own. The compiler creates one for every **restartable** composable function. Restartable means: the function returns `Unit`, is not `inline`, and is not annotated `@NonRestartableComposable`.

| Kind of composable | Restartable (own scope) | Skippable |
| --- | --- | --- |
| Ordinary `@Composable fun Foo(...)` returning `Unit` | Yes | Yes (always, under strong skipping) |
| `inline` composables such as `Column`, `Row`, `Box` | No, reads belong to the caller's scope | No |
| Composables returning a value (`remember`, `rememberSaveable`, `stringResource`) | No | No |
| `@NonRestartableComposable` | No | No |
| `@NonSkippableComposable` | Yes | No |
| Composable lambdas passed as content (`Button { ... }`) | Yes, each lambda is its own scope | Yes |

Two consequences come up constantly:

- **Inline layouts do not create a boundary.** A state read inside `Column { ... }` invalidates the function that contains the `Column`, because `Column` and its content lambda are inlined into it.
- **Composable lambdas do create a boundary.** A read inside the `content` lambda of `Button`, `Card` or `Scaffold` invalidates only that lambda. The function that created the lambda can be skipped while the lambda runs. This is often called donut-hole skipping: the outer function is the ring, the lambda is the hole that recomposes on its own.

```kotlin
@Composable
fun Counter(viewModel: CounterViewModel) {
    val count by viewModel.count.collectAsStateWithLifecycle()
    Column {                              // inline: no scope of its own
        Title()                           // skippable child, no params
        Button(onClick = viewModel::increment) {
            Text("Count: $count")         // the read happens here, in the lambda's scope
        }
    }
}
```

`count` is a delegated property, so `State.value` is read where `count` is used, not on the `by` line. Here that is inside `Button`'s content lambda, so a change re-runs only that lambda and `Counter` stays untouched. If `Counter` used `count` directly (or inside the inline `Column` content), or declared it as `val count = viewModel.count.collectAsStateWithLifecycle().value`, the read would belong to `Counter`: its whole body would re-run and `Title()` would then skip.

### How the compiler implements skipping

The Compose compiler rewrites every composable. A simplified view of what it generates for a restartable, skippable function:

```text
@Composable
fun Greeting(name: String, modifier: Modifier, composer: Composer, changed: Int) {
    composer.startRestartGroup(key = 0x6f1a)          // marks the scope in the slot table
    var dirty = changed
    if (changed says "name unknown") {
        dirty = dirty or (if (composer.changed(name)) DIFFERENT else SAME)
    }
    if (changed says "modifier unknown") {
        dirty = dirty or (if (composer.changed(modifier)) DIFFERENT else SAME)
    }
    if (dirty has any DIFFERENT bit || !composer.skipping) {
        Text("Hello $name", modifier, composer, ...)   // run the body
    } else {
        composer.skipToGroupEnd()                       // reuse the previous output
    }
    composer.endRestartGroup()?.updateScope { c, _ ->  // how to re-run this scope alone
        Greeting(name, modifier, c, changed or FORCE)
    }
}
```

The key ideas:

- **`changed: Int` is a bitmask.** It carries a few bits per parameter from the caller: "I know this is the same", "I know this is different", "it is a static constant", or "uncertain, check yourself". Callers that can prove a value did not change (a literal, a parameter they themselves received as same) save the callee a comparison.
- **`composer.changed(value)`** compares the new argument with the one stored in the slot table and stores the new one. For stable types it uses `equals`. For unstable types under strong skipping, and for function types, the compiler emits `changedInstance`, which uses `===`.
- **`updateScope`** stores a lambda that can re-run exactly this function with the same arguments. That lambda is what the `Recomposer` invokes when the scope is invalidated by a state read, without re-running the parent.

> [!NOTE]
> The bit layout of `changed` is an implementation detail and has changed between compiler versions. In an interview, describe it as "per-parameter change information passed from caller to callee" and you are on safe ground.

### Stability: the contract

The compiler treats a type as **stable** if it can assume all three:

1. For two given instances, `equals` always returns the same result (the instances do not change in ways `equals` would see without Compose knowing).
2. If a public property changes, Compose is notified (because the property is backed by snapshot state).
3. All public properties are themselves stable.

Immutable types satisfy this trivially. Mutable types can satisfy it if every mutable property is a `MutableState` (that is what `@Stable` means).

The compiler **infers** stability where it can:

| Type | Inferred as | Why |
| --- | --- | --- |
| Primitives, `String`, enums, function types | Stable | Immutable or compared by identity |
| `MutableState<T>`, `State<T>`, `Modifier` | Stable | Annotated `@Stable` in the library |
| `data class User(val id: Long, val name: String)` in a module built with the Compose compiler | Stable | All `val`, all stable types |
| Same class with a `var name: String` | Unstable | A plain `var` can change without notifying Compose |
| `List<T>`, `Set<T>`, `Map<K, V>` | Unstable | Interfaces: the instance may be a mutable `ArrayList` |
| `kotlinx.collections.immutable.ImmutableList<T>` and friends | Stable (if `T` is) | Known to the compiler as immutable |
| Interfaces and abstract classes | Unstable | Any implementation is possible |
| Classes from modules not compiled with the Compose compiler (including Java classes) | Unstable | The compiler cannot see how they were built |
| `class Box<T>(val value: T)` | Depends on `T` at runtime | Stability is computed per instantiation |
| `Array<T>`, `IntArray` | Unstable | Mutable, and `equals` is identity |

For generic classes the compiler cannot decide at compile time, so it emits a synthetic `$stable` field and computes stability at the call site from the type arguments. The compiler reports show these as `runtime`. Kotlin 2.5 reports also show interface types as `runtime` with `Uncertain(List)` instead of `unstable`: the documentation treats them as unstable and compared with `===`, but the generated code picks `equals` or `===` from a stability flag the caller passes, so check the report and measure rather than relying on either.

### `@Stable` and `@Immutable`

Both annotations are promises from you to the compiler. Neither changes the class, adds checks or makes anything immutable.

| Annotation | Promise | Typical use |
| --- | --- | --- |
| `@Immutable` | No public property ever changes after construction | Value types whose fields are all read-only but which the compiler cannot prove stable, such as a class holding a `List` you never mutate |
| `@Stable` | Properties may change, but only through snapshot state, so Compose is notified; `equals` is consistent | State holder classes with `mutableStateOf` properties, interfaces whose implementations you control |

`@Stable` on an interface applies to every implementation, which is how `Modifier` and `State` are treated as stable. Since Compose 1.9 the annotations live in the small multiplatform `runtime-annotation` artifact, so a pure Kotlin data module can depend on it without pulling the Compose runtime.

> [!WARNING]
> Lying to the compiler breaks the UI. If a class is annotated `@Immutable` but someone mutates an internal `ArrayList` in place, `equals` still says "same" (same instance, now different contents), the composable skips, and the screen shows stale data. There is no error and no log: the bug looks like "the list does not refresh sometimes".

### Strong skipping mode

Strong skipping mode is the default since Kotlin 2.0.20 and is configured through the Compose compiler Gradle plugin (`org.jetbrains.kotlin.plugin.compose`). It changed two rules.

**Rule 1: every restartable composable is skippable.** Previously a composable with any unstable parameter was "restartable but not skippable": whenever its parent recomposed, it ran. Now the compiler generates comparisons for all parameters:

| Parameter type | Before strong skipping | With strong skipping |
| --- | --- | --- |
| Stable | Compared with `equals` | Compared with `equals` |
| Unstable | Composable not skippable at all | Compared with `===` (instance equality) |

**Rule 2: lambdas inside composables are memoized automatically.** Every lambda created in a composable body, including non-composable ones such as `onClick = { viewModel.select(item.id) }`, is wrapped in a `remember` whose keys are the lambda's captured values. Stable captures are compared with `equals`, unstable ones with `===`. Before strong skipping, a lambda capturing an unstable value was re-created on every recomposition, which defeated skipping in every child it was passed to.

```mermaid
flowchart TD
  P["Parent recomposes and calls Child"] --> R{"Child restartable?"}
  R -->|"no: inline or returns a value"| RUN["Run body"]
  R -->|"yes"| NS{"NonSkippableComposable?"}
  NS -->|"yes"| RUN
  NS -->|"no"| EACH["Compare each parameter"]
  EACH --> ST{"Type stable?"}
  ST -->|"yes"| EQ["old.equals new"]
  ST -->|"no"| ID["old === new"]
  EQ --> ALL{"All same?"}
  ID --> ALL
  ALL -->|"yes"| SKIP["skipToGroupEnd"]
  ALL -->|"no"| RUN
```

Two opt-outs exist for the rare cases where the new behaviour is wrong:

- `@NonSkippableComposable` on a function makes it run whenever its parent does, as before.
- `@DontMemoize` on a lambda expression stops the automatic `remember`.

One tap on a small screen shows the rules together:

```play
compose-recomposition
```

### So does stability still matter?

Yes, but for a narrower reason. With strong skipping, an unstable parameter only causes a recomposition when the **instance** changes. That is free when your data layer keeps references stable (a `StateFlow` that re-emits the same list object, a Room query whose result did not change because `distinctUntilChanged` filtered it). It costs you when your pipeline allocates new but equal objects on every emission, which is common:

```kotlin
// Every emission creates new UiItem objects, even when nothing changed.
val items: StateFlow<List<UiItem>> = repository.observeOrders()
    .map { orders -> orders.map { it.toUiItem() } }
    .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
```

If `UiItem` is stable, each row compares with `equals` and skips. If `UiItem` is unstable (say it holds a `java.time.Instant` from a non-Compose module), every row compares with `===`, sees a new instance and recomposes.

The official guidance in 2026 is deliberately cautious about the opposite mistake: do not blanket-convert `List` to `ImmutableList` or annotate collection-holding models. With strong skipping, a plain `List` parameter costs one `===` check. An `ImmutableList` or an `@Immutable` wrapper costs an element-by-element `equals` whenever a different instance arrives, which for a large list can be more expensive than just recomposing. Make a type stable when you have measured that new-but-equal instances are causing real recomposition, and the type is small with a cheap `equals`.

### Stability configuration file

For types you do not own (a `java.time` class, a model from a library or from a module without the Compose compiler), you can tell the compiler to treat them as stable without wrapping them. The configuration file is a plain text list, one fully qualified name per line, with `*` (one segment) and `**` (any depth) wildcards. Partial-name patterns such as `*Model` are not supported.

```text
// stability_config.conf
// Treat these value types as stable
java.time.Instant
java.time.LocalDate
// All models in the shared data module and its subpackages
com.example.core.model.**
// Generic class: stable based on its first type argument only
com.example.core.Paged<*,_>
```

The file is a contract like the annotations. The compiler does not check it. If one of those classes has a mutable field, you have introduced the stale-UI bug described above, in a place nobody will look.

### Default arguments and static expressions

Default parameter expressions are classified too. A default that is a compile-time constant or a reference to a stable top-level value is `@static`: it can never change, so no comparison is needed. A default that computes or reads something at runtime (`MaterialTheme.colorScheme.primary`, a `CompositionLocal`) is `@dynamic`. A default is evaluated inside the composable itself, and only when its body runs, so leaving an argument out never prevents a skip. But any `CompositionLocal` or state read in the default belongs to that composable's scope and re-runs it when the value changes. You will see both markers in the compiler reports.

### Measuring: compiler reports and metrics

The Compose compiler can write reports describing every class and composable in a module:

| File | Contains |
| --- | --- |
| `<module>-classes.txt` | Each class with its inferred stability (`stable`, `unstable`, `runtime`) and the stability of every property |
| `<module>-composables.txt` | Each composable with `restartable`, `skippable`, `inline` flags and the stability of each parameter |
| `<module>-composables.csv` | The per-composable flags and counts (not the per-parameter stability) in CSV form, easy to diff or check in CI |
| `<module>-module.json` | Aggregate counts: how many composables are skippable, restartable, how many lambdas memoized |

Reports are a compile-time view: they tell you what the compiler decided, not what happens at runtime. For runtime behaviour use the Layout Inspector's recomposition counts (how many times each composable recomposed and how many times it skipped) and composition tracing in Perfetto (which composables ran in a janky frame). The performance topic covers the tools in depth.

> [!NOTE]
> Measure on a release build with R8 and a Baseline Profile when you look at timing. Debug builds are debuggable, so ART runs them largely interpreted with no profile-guided compilation, and they skip R8's optimisations; they are slower in ways that have nothing to do with stability. Recomposition counts, on the other hand, are essentially the same in debug and release, so the Layout Inspector is fine for counting.

## Code examples

### Narrowing the scope that reads fast-changing state

A media player screen receives playback progress 30 times a second. If the screen function reads it, the whole screen recomposes 30 times a second. Pass a provider instead, and read it as late as possible.

```kotlin
data class PlayerUiState(
    val title: String,
    val artist: String,
    val isPlaying: Boolean,
)

@Composable
fun PlayerScreen(
    state: PlayerUiState,
    progress: () -> Float,          // provider: the read happens where it is invoked
    onPlayPause: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.padding(16.dp)) {
        TrackHeader(title = state.title, artist = state.artist) // skips while only progress changes
        PlaybackBar(progress = progress)
        PlayPauseButton(isPlaying = state.isPlaying, onClick = onPlayPause)
    }
}

@Composable
private fun PlaybackBar(progress: () -> Float) {
    // Material 3 accepts a lambda here and invokes it in the draw phase,
    // so progress changes cause a redraw, not a recomposition.
    LinearProgressIndicator(
        progress = progress,
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
fun PlayerRoute(viewModel: PlayerViewModel) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val progress = viewModel.progress.collectAsStateWithLifecycle()
    PlayerScreen(
        state = state,
        progress = { progress.value },  // the State object is captured, not its value
        onPlayPause = viewModel::togglePlayback,
    )
}
```

`PlayerRoute` never reads `progress.value` itself: it only captures the `State` object in a lambda. The memoized lambda keeps the same identity across recompositions, `PlayerScreen` skips, and the only reader of the value is the draw code inside `LinearProgressIndicator`.

### What the compiler infers

```kotlin
// Stable: all val, all stable types, module built with the Compose compiler.
data class Price(val amountMinor: Long, val currency: String)

// Unstable: var without snapshot backing.
class CartBadge(var count: Int)

// Not stable: List is an interface, the instance may be an ArrayList.
data class Cart(val items: List<Price>)

// Stable: ImmutableList is known to the compiler as immutable.
data class FrozenCart(val items: ImmutableList<Price>)

// Stable by contract: mutation goes through snapshot state.
@Stable
class SearchBarState(initial: String) {
    var query by mutableStateOf(initial)
        private set
    val isEmpty: Boolean get() = query.isEmpty()
    fun update(newQuery: String) { query = newQuery }
}

// Runtime: depends on T at each call site.
data class Loadable<T>(val value: T?, val isLoading: Boolean)
```

And the matching lines from `<module>-classes.txt` (Kotlin 2.5, abridged):

```text
stable class Price {
  stable val amountMinor: Long
  stable val currency: String
  <runtime stability> = Stable
}
unstable class CartBadge {
  stable var count: Int
  <runtime stability> = Unstable
}
runtime class Cart {
  runtime val items: List<Price>
  <runtime stability> = Uncertain(List)
}
runtime class Loadable {
  runtime val value: T?
  stable val isLoading: Boolean
  <runtime stability> = Parameter(T)
}
```

`CartBadge.count` is listed as a stable *type* (`Int`) on a `var`, which is exactly why the class is unstable: the field can change without Compose knowing.

### Fixing a model from a non-Compose module

The domain module is pure Kotlin and does not apply the Compose compiler. Its `Order` uses `java.time.Instant`. You have three options; pick per case.

```kotlin
// :core:model (pure Kotlin, no Compose compiler)
data class Order(
    val id: String,
    val total: Long,
    val placedAt: Instant,
    val lines: List<OrderLine>,
)

// Option 1: map to a UI model that is stable by construction (usually the best answer).
@Immutable // honest: built once, never mutated, lines copied into an immutable list
data class OrderRowUi(
    val id: String,
    val totalText: String,
    val placedAtText: String,
    val lineCount: Int,
)

fun Order.toRowUi(formatter: OrderFormatter): OrderRowUi = OrderRowUi(
    id = id,
    totalText = formatter.money(total),
    placedAtText = formatter.relative(placedAt),
    lineCount = lines.size,
)

// Option 2: declare the foreign type stable in stability_config.conf
//   java.time.Instant
//   com.example.core.model.Order        <- only if Order is truly never mutated
//
// Option 3: depend on androidx.compose.runtime:runtime-annotation in :core:model
// and annotate Order with @Immutable there.
```

The UI model is the strongest option because it also removes work from composition: formatting happens once in the ViewModel instead of on every recomposition of the row, and the row receives exactly the four values it shows.

### Lambda memoization in practice

```kotlin
@Composable
fun OrderList(
    orders: List<OrderRowUi>,
    onOpen: (String) -> Unit,
    viewModel: OrdersViewModel,
) {
    LazyColumn {
        items(orders, key = { it.id }) { order ->
            OrderRow(
                order = order,
                // Memoized automatically with keys (onOpen, order).
                // order is stable, so the key compares with equals.
                onClick = { onOpen(order.id) },
                // Bound reference: memoized too, keyed on the receiver, so
                // OrderRow gets the same instance and still skips.
                onArchive = viewModel::archive,
            )
        }
    }
}

@Composable
fun OrderRow(order: OrderRowUi, onClick: () -> Unit, onArchive: (String) -> Unit) {
    ListItem(
        headlineContent = { Text(order.totalText) },
        supportingContent = { Text(order.placedAtText) },
        modifier = Modifier.clickable(onClick = onClick),
        trailingContent = {
            IconButton(onClick = { onArchive(order.id) }) {
                Icon(Icons.Default.Delete, contentDescription = "Archive")
            }
        },
    )
}

@Composable
fun DebugOnlyRow(order: OrderRowUi, onClick: () -> Unit) {
    // Rare opt-out: a lambda whose identity must change every time,
    // for example when a third-party API uses identity to detect updates.
    val handler = @DontMemoize { onClick() }
    Text(order.totalText, Modifier.clickable(onClick = handler))
}
```

### Turning on reports and the stability configuration

```kotlin
// build-logic convention plugin, applied to every Compose module
plugins.withId("org.jetbrains.kotlin.plugin.compose") {
    extensions.configure<ComposeCompilerGradlePluginExtension> {
        stabilityConfigurationFiles.add(
            rootProject.layout.projectDirectory.file("compose/stability_config.conf")
        )
        // Only when asked for: reports slow the build slightly and are noise day to day.
        if (providers.gradleProperty("composeReports").isPresent) {
            reportsDestination.set(layout.buildDirectory.dir("compose_compiler"))
            metricsDestination.set(layout.buildDirectory.dir("compose_compiler"))
        }
    }
}
```

Run `./gradlew :feature:orders:assembleRelease -PcomposeReports` and read `build/compose_compiler/`. Generate reports from a release build so they reflect the code you ship.

### A recomposition counter that does not lie

```kotlin
class RecompositionCounter { var count = 0 }

// Must be inline: a normal composable with a stable String parameter would
// itself be skipped when its parent recomposes, and the counter would undercount.
@Composable
inline fun LogRecompositions(tag: String) {
    val counter = remember { RecompositionCounter() }
    SideEffect { counter.count++ }               // runs once per successful recomposition
    Log.d("Recompose", "$tag composed ${counter.count + 1} times")
}

@Composable
fun ProfileHeader(user: UserUi) {
    LogRecompositions("ProfileHeader")           // part of ProfileHeader's own scope
    Text(user.name, style = MaterialTheme.typography.titleLarge)
}
```

Use it to confirm a hypothesis in a debug build, then remove it. The Layout Inspector gives the same numbers without code changes and also shows skip counts.

## Pitfalls and interview traps

> [!TRAP]
> **"Unstable parameters make a composable unskippable."** That was true before strong skipping. Since Kotlin 2.0.20 every restartable composable is skippable; unstable parameters are compared by instance (`===`). The right answer explains both rules and why the difference still matters when new-but-equal instances are created.

> [!TRAP]
> **"Recomposing a parent recomposes all its children."** No. The parent re-runs and calls each child, and each child compares its parameters and skips if nothing changed. Children that read state themselves recompose only when that state changes, regardless of the parent.

> [!TRAP]
> **"Column creates a scope, so reading state inside it is isolated."** `Column`, `Row` and `Box` are inline. Their content lambdas are inlined into the caller, so a read inside them invalidates the enclosing function. To isolate a read, move it into a separate composable or into a non-inline content lambda.

> [!TRAP]
> **"Switch every `List` to `ImmutableList` for performance."** Under strong skipping this can make things slower: a plain `List` costs one `===` check, while a stable collection costs an element-by-element `equals` whenever a new instance arrives. Do it only where a measurement shows new-but-equal lists causing recomposition, and only for small lists or where structural sharing keeps `equals` cheap.

> [!TRAP]
> **"`@Immutable` makes the class immutable."** Annotations are promises the compiler does not check. An `@Immutable` class that is mutated in place causes skipped updates and stale UI with no error.

> [!TRAP]
> **"Fewer recompositions always means faster UI."** A recomposition that skips almost everything is cheap. A single recomposition of a heavy scope can be expensive. Measure frame time and composition time, not counts alone, and remember that moving a read to layout or draw (`Modifier.offset { }`, `drawBehind`, lambda-based progress) removes the composition phase entirely for that change.

> [!WARNING]
> **Stability configuration files hide bugs.** Adding a package wildcard such as `com.example.data.**` to the config is tempting. If any class in it gains a mutable field later, recomposition silently stops reflecting it. Keep entries narrow, list classes explicitly, and review the file like code.

> [!WARNING]
> **Backwards writes loop forever.** Writing to state that the current scope has already read during composition (for example incrementing a counter in the body) invalidates the scope while it is running. Compose recomposes again, writes again, and the frame never settles. Write state from event handlers and effects, never from the composable body.

> [!TRAP]
> **"Reading `viewModel.uiState.value` in a composable is fine because it is a StateFlow."** `StateFlow.value` is not snapshot state, so the read is not tracked and the UI never updates. Convert with `collectAsStateWithLifecycle()`.

## Interview questions

### Q1. What is recomposition, and what triggers it?

Recomposition is Compose calling composable functions again so the UI tree reflects new inputs. It is not a redraw: it re-runs your Kotlin code, diffs the result against the slot table and applies changes to the layout node tree, which then may need layout and drawing.

Four things trigger it. A write to snapshot state that a scope read during its last composition, which is by far the most common. A parent passing a different argument to a child. A change to a `CompositionLocal` value (readers only for `compositionLocalOf`, the whole provided subtree for `staticCompositionLocalOf`). And explicit invalidation by library code through `currentRecomposeScope`.

The mechanism for state is read tracking: while a scope composes, every `State.value` read is recorded against it. When a write is applied, the `Recomposer` invalidates exactly the scopes that read the changed object and schedules a frame. Nothing is pushed into composables; they are re-run.

### Q2. What is a recompose scope, and which functions get one?

A recompose scope is the smallest unit Compose can re-run on its own. The compiler creates one for each restartable composable: a non-inline function returning `Unit` that is not marked `@NonRestartableComposable`. Each composable lambda (the `content` of `Button`, `Card`, `Scaffold` slots) is also its own scope.

Inline composables (`Column`, `Row`, `Box`) and composables that return a value (`remember`, `stringResource`) have no scope. A state read inside them is attributed to the nearest enclosing scope. That is why reading a fast-changing value inside a `Column` recomposes the whole function containing it, while reading it inside a `Button`'s content lambda recomposes only that lambda.

In practice: if you want to isolate a read, put it in its own composable function or in a non-inline lambda, or defer it to layout or draw.

### Q3. What does "skipping" mean and how does the compiler implement it?

Skipping means a composable is called but its body does not run, because its inputs are the same as last time, so Compose reuses its previous output in the slot table.

The compiler adds a `Composer` parameter and a `changed` bitmask to every composable. In the prologue it checks each parameter: if the caller already knows it is the same or different, it uses that; otherwise it calls `composer.changed(value)` (which compares with the stored value using `equals`, or `===` for unstable types under strong skipping) and records the result. If no parameter differs and the composer is not in a forced state, the generated code calls `skipToGroupEnd()` instead of running the body. At the end, `updateScope` stores a lambda that re-runs just this function when one of its own state reads is invalidated.

> [!SENIOR]
> Mention that the caller passes change information down. A literal argument is marked static, a parameter the caller itself received as "same" is forwarded as "same", so many comparisons never happen. That is why the cost of skipping is usually a handful of integer checks rather than `equals` calls.

### Q4. What does "stable" mean for a type?

A stable type is one where the compiler can trust `equals` across time: for two instances, `equals` always gives the same answer; any change to a public property notifies Compose (because it is snapshot state); and all public properties are stable too.

The compiler infers stability: primitives, `String`, enums and function types are stable; a class with only `val` properties of stable types, in a module compiled with the Compose compiler, is stable; a `var` property, an interface type such as `List`, an abstract type, an array, or any class from a module without the Compose compiler makes the containing type unstable. Generic classes get "runtime" stability decided per instantiation.

Stability lets the compiler compare with `equals` and skip when the instance is new but equal. Without it, the compiler cannot assume that "equal now" means "still equal when we skip".

### Q5. What is the difference between `@Stable` and `@Immutable`?

Both are promises to the compiler, not enforcement. `@Immutable` says that no public property will ever change after construction. `@Stable` says properties may change, but only through snapshot state, so Compose will be notified, and `equals` stays consistent.

Use `@Immutable` for value classes the compiler cannot prove stable (a model that holds a `List` you never mutate, or a type from a module that cannot apply the Compose compiler). Use `@Stable` for state holder classes whose mutable properties are `mutableStateOf`, and for interfaces where you control all implementations. `Modifier` and `State` are `@Stable` interfaces, which is why every implementation is treated as stable.

The danger is the same for both: if the promise is false, Compose skips when it should not and the UI shows stale data with no error.

### Q6. Why is `List<T>` treated as unstable, and what should you do about it?

`List` is a read-only interface, not an immutable type. The instance behind it may be an `ArrayList` that someone mutates in place, so the compiler cannot trust `equals` over time.

Under strong skipping, a `List` parameter is compared with `===`. That is cheap and correct, and if your pipeline passes the same instance when nothing changed, the composable skips. You only have a problem when the data layer produces a new but equal list on every emission. Then the options are: keep references stable upstream (`distinctUntilChanged`, avoid re-mapping unchanged data), wrap or convert to a stable type (`ImmutableList`, an `@Immutable` wrapper, or a stability configuration entry), or restructure so the list goes straight into a `LazyColumn` with keys, where per-item skipping matters more than the list parameter.

Converting to a stable collection is not free: it switches the comparison to element-by-element `equals` whenever the instance differs. Current official guidance is to do it only when a measurement shows a benefit.

### Q7. What is strong skipping mode, and what did it change?

Strong skipping is the Compose compiler behaviour that has been on by default since Kotlin 2.0.20. It changed two rules. First, every restartable composable is skippable, even with unstable parameters: stable parameters are compared with `equals`, unstable ones with `===`. Before, a single unstable parameter made the function "restartable but not skippable", so it ran every time its parent did. Second, lambdas created inside composables are automatically wrapped in `remember`, keyed on their captured values, so a lambda no longer gets a new identity on each recomposition just because it captured an unstable value.

Opt-outs are `@NonSkippableComposable` for a function and `@DontMemoize` for a lambda. You rarely need them.

> [!SENIOR]
> Say what it did to team practice: it removed most of the stability busywork (wrappers, annotations, immutable collections everywhere) and turned stability into a targeted optimisation for pipelines that allocate new-but-equal objects. If a codebase still has `@Immutable` on every class, that is a candidate for cleanup, not a sign of quality.

### Q8. With strong skipping on by default, does stability still matter?

Yes, in one situation: when a parameter's instance changes but its content does not. With an unstable type the `===` check fails and the composable runs; with a stable type `equals` says "same" and it skips.

That situation is common in MVVM code that maps a database or network result into UI models on every emission. Each emission creates new row objects even for rows that did not change. If the row model is stable, unchanged rows skip; if not, every visible row recomposes on every update.

It does not matter when references are stable already, or when the composable is cheap. So the senior approach is to measure first (Layout Inspector counts, composition tracing in a janky frame), then make the specific hot type stable, preferably by mapping to a small UI model.

### Q9. How does lambda memoization work under strong skipping?

The compiler wraps each lambda literal in a composable body in a `remember` call keyed on everything the lambda captures. If all captures compare equal (stable ones with `equals`, unstable ones with `===`), the previous lambda instance is reused, so children receiving it see the same function and can skip.

```kotlin
// You write:
Button(onClick = { viewModel.select(item.id) }) { Text(item.title) }

// Conceptually the compiler generates:
val onClick = remember(viewModel, item.id) { { viewModel.select(item.id) } }
Button(onClick = onClick) { Text(item.title) }
```

Bound function references such as `viewModel::select` are memoized the same way, keyed on the receiver, so they also behave well. This matters because parameters of function types are compared by instance. `@DontMemoize` opts out for a specific lambda, for example when a third-party API relies on getting a new function instance to detect a change.

### Q10. A composable recomposes on every update even though its parameters "look equal". What could cause it?

Work through the comparison rules:

| Cause | Why it fails to skip | Fix |
| --- | --- | --- |
| Unstable parameter, new instance each time | `===` is false | Keep the reference stable upstream, or use a stable UI model |
| `equals` not overridden (plain `class`) | Identity `equals` on a stable-looking class | Use a `data class` or implement `equals` |
| A lambda capturing a value that changes each time (a new object) | Memoization key changed | Capture stable values, hoist the object, or pass the id instead |
| The composable reads state itself | Invalidated by the read, not by parameters | Expected; narrow or defer the read |
| A default argument that reads state or a `CompositionLocal` | The read belongs to the composable's own scope | Pass the value explicitly, or accept the recomposition |
| `@NonSkippableComposable` or not restartable (inline, returns a value) | Never skips by design | Extract a restartable child |

Then confirm with the compiler reports (is the parameter `unstable`?) and the Layout Inspector (recompose count rising, skip count flat).

### Q11. Does recomposing a parent recompose all of its children?

No. The parent's body runs again and calls each child, but each child runs its own skip check. If its parameters are unchanged it skips, and so does everything below it that did not read changed state. Conversely, a child that reads state itself can recompose without its parent recomposing at all.

The one structural exception is inline layouts: `Column`, `Row` and `Box` content is part of the caller's body, so it always runs when the caller does. Their child composable calls inside still get their own skip checks.

### Q12. How do you read the Compose compiler reports, and what do you look for?

Enable `reportsDestination` and `metricsDestination` in the `composeCompiler` block (I gate it behind a Gradle property in a convention plugin) and build a release variant. You get a classes file with inferred stability per class and property, a composables file with `restartable`, `skippable` and per-parameter stability, a CSV of the same, and a module JSON with totals.

```text
restartable skippable scheme("[androidx.compose.ui.UiComposable]") fun OrderRow(
  stable order: OrderRowUi
  stable onClick: Function0<Unit>
  unstable formatter: OrderFormatter
)
```

I look for: hot composables (rows in lists, items on animated screens) with `unstable` parameters; UI model classes reported as `unstable` and the property that caused it; `@dynamic` defaults on composables called many times. I ignore unstable parameters on screen-level composables that run once per navigation.

> [!SENIOR]
> Reports are compile-time intent, not runtime behaviour. Pair them with runtime evidence before changing code, and if the team cares, compare the classes report in CI and flag new unstable UI models in a pull request comment rather than failing the build.

### Q13. What is the stability configuration file and when would you use it?

It is a text file passed to the Compose compiler (`stabilityConfigurationFiles` in the `composeCompiler` block) that lists fully qualified class names, with `*` and `**` wildcards, to treat as stable. It is the way to mark types you cannot annotate: `java.time` classes, library models, models in a pure Kotlin module.

I use it for value types that are genuinely immutable, such as `java.time.Instant` or `LocalDate`, and for a small number of shared model classes after measuring. I avoid broad package wildcards because the compiler does not verify anything: a class that later gains a mutable field silently breaks updates. Each module's compiler run reads the file, so a single root-level file applied by a convention plugin keeps behaviour consistent.

### Q14. When would you use `@NonRestartableComposable` or `@NonSkippableComposable`?

`@NonRestartableComposable` removes the restart group: the function has no scope of its own, and its reads belong to the caller. It suits tiny wrapper composables that only forward to another composable, where the group bookkeeping costs more than it saves. Several framework helpers use it.

`@NonSkippableComposable` keeps the scope but removes skipping, restoring the old behaviour where the function runs whenever its parent does. Use it when a function's output depends on something the parameters do not capture and you cannot express that dependency as state, which is almost always a design smell. I would expect to see it rarely in application code and would ask for a comment explaining why.

### Q15. What is the cost of lying with `@Immutable`, and how would you catch it?

The cost is stale UI. If an `@Immutable` class wraps a `MutableList` and code mutates it in place, the instance is the same and `equals` compares the same object with itself, so composables skip and the screen does not change. There is no exception or log, so the bug looks random ("sometimes the cart total does not refresh").

To catch it: make mutation impossible by construction (store `List` from `toList()`, or `ImmutableList`, and never expose the mutable backing list), keep annotated classes small and in a UI model package with review rules, and write UI tests that change data and assert the screen updates. Static analysis helps at the edges: the community Compose rules for Detekt and ktlint flag patterns such as unstable collections in composable parameters, and a simple custom lint or review checklist can reject `var` and `MutableList` in annotated classes.

### Q16. How do recomposition, layout and draw relate when optimising?

Composition runs your composables; layout measures and places nodes; draw records drawing commands. A state change invalidates only the phase that read it. A value read in a composable body triggers composition, layout and draw. The same value read inside `Modifier.offset { }`, a `Layout` measure block or `drawBehind { }` triggers only layout or only draw.

So for values that change every frame (scroll offset, animation progress, drag position) the best optimisation is often not stability at all: move the read into a lambda-based modifier so composition does not run. Stability and skipping reduce the cost of composition; deferring reads removes it.

### Q17. A list of 200 orders updates every few seconds from a WebSocket and the scroll stutters. Walk me through your approach.

First, confirm the cause in a release build with a Baseline Profile: record a Perfetto trace with composition tracing and see whether frames are dominated by recomposition of rows. In the Layout Inspector check whether every visible row's recompose count increases on each message.

If they do, look at the data path. The ViewModel probably maps the whole list to new UI objects on every message, and the row model is either unstable (compared with `===`, always different) or stable but expensive to compare. Fixes in order of preference:

1. Give `LazyColumn` stable keys (`key = { it.id }`) and a `contentType`, so items keep identity and state.
2. Make the row model a small stable UI model with only the displayed fields, preformatted, so `equals` is cheap and unchanged rows skip.
3. Reuse unchanged row objects upstream: keep a map of previous UI models by id and only map orders whose version changed. Then even `===` succeeds.
4. Move any per-frame reads in the row (timers, progress) into draw-phase lambdas.

Then measure again. I would expect most rows to skip and only changed rows to recompose.

> [!SENIOR]
> The structural sharing in step 3 is the high-leverage fix in large apps: it makes performance independent of stability inference and benefits every consumer of the list, not only Compose. Mention the trade-off: a small cache in the ViewModel and a requirement that domain objects expose a cheap version or `updatedAt` for change detection.

### Q18. How would you set team guidelines for stability in a 20-module app?

I would write down four rules rather than "annotate everything":

1. UI layer composables take UI models, defined in the feature module, built with the Compose compiler, and containing only displayed values. Domain and network models do not cross into composables.
2. No `var` and no mutable collections in UI models; collections are copied with `toList()` when the model is built.
3. `@Immutable` and stability configuration entries only with a measurement or a comment pointing to one; the configuration file lists classes explicitly, no package wildcards.
4. Performance-sensitive screens (feeds, editors, anything animated) get a Macrobenchmark frame timing test in CI and a compiler report check on their row composables.

The convention plugin applies the compiler options and the shared stability file to every Compose module, so behaviour is identical everywhere. This keeps the rules small enough that reviewers can enforce them, and puts effort where users feel it.

## Problem solving

### Problem 1: The chat screen that recomposes every bubble

A chat screen collects messages from Room. Each time a new message arrives, the Layout Inspector shows every visible `MessageBubble` recomposing. Find the causes and fix them.

```kotlin
// :core:model, a pure Kotlin module without the Compose compiler
data class Message(
    val id: String,
    val senderId: String,
    val text: String,
    val sentAt: Instant,
    var isRead: Boolean,
)

class ChatViewModel(repo: ChatRepository) : ViewModel() {
    val messages: StateFlow<List<Message>> = repo.observeMessages()
        .map { list -> list.sortedBy { it.sentAt } }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
}

@Composable
fun ChatList(viewModel: ChatViewModel) {
    val messages by viewModel.messages.collectAsStateWithLifecycle()
    LazyColumn {
        items(messages) { message ->
            MessageBubble(message, onLongPress = { viewModel.copy(message) })
        }
    }
}
```

#### Solution

There are three independent problems.

1. **`Message` is unstable twice over.** It comes from a module without the Compose compiler, and it has a `var`. Under strong skipping it is compared with `===`.
2. **Every emission creates new `Message` objects.** Room maps rows into new instances on each query re-run, so `===` fails for every row, even unchanged ones.
3. **No keys.** Without `key`, items are identified by position. Inserting a message anywhere but the end shifts the indexes after it, so items are matched to the wrong previous content.

The `onLongPress` lambda is fine: under strong skipping it is memoized with `viewModel` and `message` as keys. It changes only when `message` does.

```kotlin
// Feature module, compiled with the Compose compiler: stable by inference.
data class MessageUi(
    val id: String,
    val text: String,
    val timeText: String,
    val isRead: Boolean,
    val isMine: Boolean,
)

class ChatViewModel(
    repo: ChatRepository,
    private val formatter: TimeFormatter,
    private val currentUserId: String,
) : ViewModel() {

    val messages: StateFlow<List<MessageUi>> = repo.observeMessages()
        .map { list -> list.sortedBy { it.sentAt }.map { it.toUi() } }
        .flowOn(Dispatchers.Default)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    private fun Message.toUi() = MessageUi(
        id = id,
        text = text,
        timeText = formatter.shortTime(sentAt),
        isRead = isRead,
        isMine = senderId == currentUserId,
    )

    fun copy(messageId: String) { /* look up and copy */ }
}

@Composable
fun ChatList(viewModel: ChatViewModel) {
    val messages by viewModel.messages.collectAsStateWithLifecycle()
    LazyColumn {
        items(
            items = messages,
            key = { it.id },
            contentType = { if (it.isMine) "mine" else "theirs" },
        ) { message ->
            MessageBubble(message, onLongPress = { viewModel.copy(message.id) })
        }
    }
}
```

Now `MessageUi` is stable, so new-but-equal rows compare with `equals` and skip. Keys keep each row's identity and remembered state when a message is inserted above it. The lambda captures `message.id` (a `String`) instead of the whole object. Mapping moved off the main thread with `flowOn`. The cost is one `equals` per visible row per emission, which is a handful of field comparisons. The UI model also carries derived, display-ready values (`timeText`, `isMine`), so the bubble does no formatting work during composition.

### Problem 2: The stopwatch that redraws the world

```kotlin
@Composable
fun WorkoutScreen(viewModel: WorkoutViewModel) {
    val elapsedMs by viewModel.elapsedMs.collectAsStateWithLifecycle() // ticks every 16 ms
    val workout by viewModel.workout.collectAsStateWithLifecycle()
    Column {
        WorkoutHeader(workout)
        Text(formatElapsed(elapsedMs), style = MaterialTheme.typography.displayLarge)
        ExerciseList(workout.exercises)
        Controls(onPause = viewModel::pause)
    }
}
```

The screen recomposes about 60 times a second. Reduce the work without changing what the user sees.

#### Solution

`elapsedMs` is read in the `Column` content, and `Column` is inline, so the read belongs to `WorkoutScreen`'s scope: there is no boundary in between. Every tick re-runs the whole body: the children skip because their arguments are the same instances, but the screen function, the `Column` content and the parameter checks for every child still run 60 times a second, and any child given a freshly allocated argument recomposes too.

Isolate the read in its own scope and reduce the update rate to what the display needs:

```kotlin
@Composable
fun WorkoutScreen(viewModel: WorkoutViewModel) {
    val workout by viewModel.workout.collectAsStateWithLifecycle()
    Column {
        WorkoutHeader(workout)
        ElapsedTime(viewModel.elapsedMs)       // pass the flow, not the value
        ExerciseList(workout.exercises)
        Controls(onPause = viewModel::pause)
    }
}

@Composable
private fun ElapsedTime(elapsedMs: StateFlow<Long>) {
    // Only the derivedStateOf calculation below reads the tick.
    val elapsed by elapsedMs.collectAsStateWithLifecycle()
    // derivedStateOf: the text changes once per second even though the input changes every frame.
    val text by remember { derivedStateOf { formatElapsed(elapsed / 1_000 * 1_000) } }
    Text(text, style = MaterialTheme.typography.displayLarge)
}
```

Now a tick only re-runs the small `derivedStateOf` calculation, and `ElapsedTime`, which reads the derived text, recomposes only when the visible second changes. Better still, change the ViewModel to emit once per second if nothing else needs millisecond precision: the cheapest recomposition is the one whose state never changes. If the element were a moving progress ring rather than text, read the value inside `drawBehind` or `Canvas` so only the draw phase runs.

Trade-off: passing a `StateFlow` into a composable couples the child to flows; in a design system component you would pass a `() -> Long` provider or a `State<Long>` instead.

### Problem 3: Guarding stability in CI

Your team keeps adding UI models that accidentally become unstable (a `var`, a `java.time` field, a `List` from the domain). Design a cheap CI check that catches new unstable classes in UI model packages without failing on legitimate cases.

#### Solution

Generate compiler reports in CI and compare the unstable classes in `ui.model` packages against a checked-in baseline.

```kotlin
// build-logic: a task that reads <module>-classes.txt files and reports
// unstable classes in UI model packages that are not in the baseline.
abstract class CheckComposeStability : DefaultTask() {
    @get:InputFiles abstract val reports: ConfigurableFileCollection
    @get:InputFile abstract val baseline: RegularFileProperty
    @get:OutputFile abstract val result: RegularFileProperty

    @TaskAction
    fun check() {
        // "runtime" is included because a class holding a List is reported as Uncertain(List).
        // Generic models are reported as runtime too: put those in the baseline.
        val header = Regex("""^(?:unstable|runtime) class (\S+) \{""")
        val unstable = reports.files
            .filter { it.name.endsWith("-classes.txt") }
            .flatMap { file -> file.readLines().mapNotNull { header.find(it)?.groupValues?.get(1) } }
            .toSortedSet()

        val allowed = baseline.get().asFile.readLines().map { it.trim() }.filter { it.isNotEmpty() }.toSet()
        // Class names in reports are simple names, so the convention is that UI models end in "Ui".
        val offenders = unstable.filter { it.endsWith("Ui") && it !in allowed }

        result.get().asFile.writeText(offenders.joinToString("\n"))
        if (offenders.isNotEmpty()) {
            throw GradleException(
                "Unstable UI models: ${offenders.joinToString()}. " +
                    "Make them stable or add them to compose/stability_baseline.txt with a reason."
            )
        }
    }
}
```

Design choices worth saying out loud:

- **Baseline, not zero tolerance.** Existing unstable models are listed with a reason, so the check only blocks regressions and the team can burn down the list.
- **Scoped by naming convention.** Only UI models are checked. Screen-level parameters and ViewModels are unstable by nature and irrelevant.
- **Release reports only, on demand.** The task depends on a release compile with the report property set, and runs in the pull request pipeline for modules that changed, so local builds stay fast.
- **Pair with runtime evidence.** The static check prevents easy mistakes; a Macrobenchmark frame timing test on the two or three hottest screens catches the rest.

The cost is a few seconds of CI per changed module and one more file in review. The benefit is that stability stops depending on reviewers remembering the rules.

## Recap

- Recomposition is triggered by snapshot state writes to values a scope read, by new parameter values, by `CompositionLocal` changes and by explicit invalidation. Reads are tracked per recompose scope.
- Restartable composables (non-inline, `Unit`-returning) and composable lambdas get their own scope; inline layouts such as `Column` do not, so their reads belong to the caller.
- The compiler adds a `Composer` and a `changed` bitmask, compares parameters in the prologue and calls `skipToGroupEnd()` when nothing changed; `updateScope` lets a scope re-run alone.
- A stable type has a trustworthy `equals` over time and notifies Compose of changes. `var`, interfaces like `List`, arrays and classes from non-Compose modules are unstable by inference.
- `@Immutable` and `@Stable` are unchecked promises. Breaking them causes stale UI, silently.
- Strong skipping (default since Kotlin 2.0.20) makes every restartable composable skippable, compares unstable parameters with `===`, and memoizes lambdas keyed on their captures.
- Stability now matters mainly when pipelines create new-but-equal objects; fix with small UI models or reference reuse upstream, not blanket `ImmutableList` conversions, which add element-wise `equals` costs.
- Use `stabilityConfigurationFiles` for foreign value types, listed explicitly; use compiler reports for intent, Layout Inspector counts and Perfetto composition tracing for runtime truth.
- For values that change every frame, defer the read to layout or draw instead of optimising recomposition.
