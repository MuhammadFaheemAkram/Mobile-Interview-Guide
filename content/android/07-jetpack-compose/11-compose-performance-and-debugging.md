---
title: Compose Performance & Debugging
summary: The three-phase cost model, how to stop unnecessary recomposition, deferring state reads, derivedStateOf done right, baseline profiles, release-only measurement, and the tools (Layout Inspector, composition tracing, compiler reports) that find the real cause of jank.
level: senior
tags: [android, kotlin, compose, performance, recomposition, baseline-profiles, perfetto, debugging]
checked: 2026-12-23
---

## Overview

Compose performance questions are where senior interviews separate people who have shipped Compose at scale from people who have read the docs. The junior answer is a list of tips ("use `remember`", "add keys"). The senior answer is a **cost model**: every frame Compose may run three phases (composition, layout, drawing), a state read in one phase invalidates that phase and everything after it, and almost every performance problem is a state read happening in an earlier phase, or more often, than it needs to.

Interviewers use this topic to check four things:

- Whether you can explain **why** a screen is slow in terms of phases, recompose scopes and skipping, not just guess.
- Whether you know the **specific fixes**: deferring reads into lambdas, `derivedStateOf` for high-frequency inputs, stable parameters, keys and content types, avoiding backwards writes.
- Whether you **measure correctly**: release build, R8, baseline profiles, real device, Macrobenchmark, never a debug build on an emulator.
- Whether you can **use the tools**: Layout Inspector recomposition counts, composition tracing in Perfetto, Compose compiler reports, and know what each one can and cannot tell you.

The neighbouring topics own the details of recomposition and stability (topic 02), state and snapshots (03), layout and modifiers (05) and lazy lists (06). The Performance section owns Baseline Profile generation and Macrobenchmark in depth. This page ties them together into a diagnosis method.

## How it works under the hood

### The three-phase cost model

Every frame that has work to do runs up to three phases, in order, on the main thread (rendering itself then continues on the RenderThread):

```mermaid
flowchart LR
  A["State change in a snapshot"] --> B["Composition: run invalidated composable functions"]
  B --> C["Layout: measure and place LayoutNodes"]
  C --> D["Drawing: record draw commands into display lists"]
  D --> E["RenderThread: GPU work and frame submission"]
```

The key rule: **a phase only re-runs for the scopes whose state reads were invalidated, and an invalidation in an earlier phase usually triggers the later ones for the affected nodes**. The snapshot system records which scope read which state object, so a write to that state marks exactly those scopes dirty.

| Where the state is read | What re-runs on change | Typical example |
| --- | --- | --- |
| In a composable body | Composition of that recompose scope, then layout and draw of changed nodes | `Text(text = viewModelState.title)` |
| In a layout lambda (`Modifier.layout {}`, `offset {}`, `Layout` measure block) | Layout (and draw) only, no composition | `Modifier.offset { IntOffset(0, scroll.value) }` |
| In a draw lambda (`drawBehind {}`, `Canvas`, `graphicsLayer {}` block) | Draw only, or just a layer property update | `Modifier.graphicsLayer { alpha = fade.value }` |

That table is the whole performance model in three rows. A scroll offset read in composition re-runs composition on every frame of scrolling. The same value read in `offset {}` re-runs only placement. Read in `graphicsLayer {}`, it often only updates a property on the RenderNode, which is cheaper still.

> [!NOTE]
> Layout and draw invalidation are tracked per `LayoutNode` and per modifier node, not per composable function. That is why deferring a read into a modifier lambda isolates the work so well: there is no recompose scope involved at all.

### Recompose scopes and skipping in one paragraph

The Compose compiler wraps each restartable composable in a **recompose scope**. When state read inside that scope changes, only that scope is scheduled to re-run on the next frame. When it re-runs and calls children, each child that is **skippable** compares its new arguments with the previous ones and skips its body if they are equal. With strong skipping mode (on by default since Kotlin 2.0.20), every restartable composable is skippable: stable parameters are compared with `equals`, unstable parameters with instance identity (`===`), and lambdas are memoized automatically. Topic 02 covers this in depth. For performance work the consequences are:

- A **new instance** of an unstable type on every parent recomposition (for example `items.filter { }` producing a new `List` each time) defeats skipping for the child.
- **Inline composables** (`Column`, `Row`, `Box`) do not have their own scope. Reading state inside their content lambda invalidates the nearest enclosing non-inline composable, which is often bigger than you think.
- A scope can only be as small as the function you write. Extracting a small composable that reads the fast-changing state is a legitimate optimisation.

### Deferring state reads

Deferring means moving a read to a later phase, or into a smaller scope:

1. **Into a later phase**: use the lambda versions of modifiers. `offset { }` instead of `offset(x, y)`, `graphicsLayer { }` instead of `alpha()`, `scale()`, `rotate()` with animated values, `drawBehind { }` instead of `background(animatedColor)`.
2. **Into a smaller scope**: pass a lambda `() -> Float` to a child instead of the `Float` value, so only the child (or only the child's layout) reads it.

```mermaid
flowchart TD
  S["scrollState.value changes every frame"] --> P1{"Read where?"}
  P1 -->|"In Screen body"| R1["Recompose Screen, compare all children, relayout, redraw"]
  P1 -->|"In Header body via lambda"| R2["Recompose Header only"]
  P1 -->|"In offset or graphicsLayer lambda"| R3["Relayout or redraw one node, no composition"]
```

The lambda trick works because a lambda instance created once (memoized) is equal to itself on every parent recomposition, so the child skips, and the read happens only when the child (or its modifier) invokes the lambda.

### `derivedStateOf`: what it really does

`derivedStateOf { calculation }` creates a state object whose value is computed from other state objects. It records which states the calculation read, recomputes when any of them changes, and **only notifies its own readers when the result actually changes** (by `equals`, or by the policy you pass).

That gives one rule for when it helps: **use it when the inputs change more often than the output**. In `listState.firstVisibleItemIndex > 0`, the input changes every time an item scrolls past, but the output flips only when the user leaves or returns to the top. Wrapped in `derivedStateOf`, the reader recomposes on those flips instead of once per item.

It does **not** help, and only adds overhead (a state object, dependency tracking, a snapshot read), when the output changes as often as the input: `derivedStateOf { "$firstName $lastName" }` re-notifies on every keystroke anyway. A plain expression or `remember(firstName, lastName)` is the right tool there.

Two mechanical details matter:

- It must be **remembered**: `val showButton by remember { derivedStateOf { ... } }`. Without `remember`, a new derived state is created on every recomposition and you get no benefit.
- It tracks **State reads only**. If the calculation uses a plain parameter (not a `State`), that parameter must be a `remember` key, or the derived state keeps using the captured old value: `remember(threshold) { derivedStateOf { scroll.value > threshold } }`.

### Backwards writes

A **backwards write** is writing to a state object after it was already read in the same composition. Compose has to invalidate the scope that read it and recompose again, and if the write happens on every composition, the screen recomposes every frame forever.

```kotlin
@Composable
fun BadCounter() {
    var count by remember { mutableIntStateOf(0) }
    Text("Recomposed $count times")
    count++ // backwards write: read above, written below, in composition
}
```

The fix is never to write state during composition. Write in event handlers, in effects (`LaunchedEffect`, `SideEffect` for non-Compose objects), or derive the value instead of storing it.

### Why debug builds lie

Measuring Compose in a debug build gives numbers that can be several times worse than release, and the gap is bigger than for Views. The reasons are mechanical:

| Factor | Debug build | Release build |
| --- | --- | --- |
| Code shrinking and optimisation | No R8: no inlining, no class merging, no dead code removal | R8 full mode optimises Compose and app code |
| ART compilation | Debuggable apps run without the AOT code from profiles, with debugging support that limits JIT optimisations | Baseline and cloud profiles compile hot code ahead of time |
| Tooling overhead | Live Edit support, inspection data, composition source info | Stripped |
| Where the toolkit lives | Compose is library code inside your APK | Same, but compiled from profiles |

The last row is the reason Compose is more sensitive than Views. The View toolkit is part of the Android framework: its classes are compiled ahead of time into the **boot image** and preloaded in the Zygote, so every app gets fast View code for free. Compose is **unbundled**: it ships inside your APK like any other library. Without a profile, the first runs after install are interpreted and JIT compiled. That is why Baseline Profiles matter so much more for a Compose app, and why the Compose libraries themselves ship profile rules that AGP merges into your app.

> [!WARNING]
> Never accept a Compose performance bug report, or a "Compose is slow" argument in a design review, that was measured on a debug build. Ask for a release build (or a `benchmark` build type that is non-debuggable, minified and signed with the debug key) on a physical mid-range device.

### Baseline Profiles for Compose

A Baseline Profile is a list of classes and methods (human-readable rules in `baseline-prof.txt`) that `dex2oat` compiles ahead of time at install. A separate startup profile, generated from the startup journeys, lets R8 lay out DEX files so startup code is packed together. For Compose apps the profile should cover:

- **Startup**: the path from `Application.onCreate` to the first frame of the first screen.
- **Critical journeys**: scrolling the main feed, opening a detail screen, the first keystroke in search. The first scroll of a `LazyColumn` without a profile is a classic source of jank right after install, because the lazy layout, prefetch and item composables run interpreted.

You generate it with Macrobenchmark's `BaselineProfileRule` and the `androidx.baselineprofile` Gradle plugin, and you verify it with a Macrobenchmark that compares `CompilationMode.None()` against `CompilationMode.Partial(BaselineProfileMode.Require)`. The Performance section (Startup Performance & Baseline Profiles) covers generation and DEX layout in depth.

### Pausable composition and prefetch

Before Compose 1.10, once composition of an item started it had to finish, so a heavy lazy-list item prefetched between frames could still overrun the frame. Since Compose 1.10 (BOM 2025.12.00), **pausable composition in lazy prefetch is on by default**: the runtime can stop composing a prefetched item when it runs out of time in the current frame and resume in the next one. Combined with the cache window APIs from Compose 1.9, (which you opt into), this reduces scroll jank on heavy items; pausable composition itself needs no code changes. It does not make a slow item cheap: an item whose composition takes longer than a frame still delays it from appearing, so the item itself still needs fixing.

### The tools and what each tells you

| Tool | Answers | Limits |
| --- | --- | --- |
| Layout Inspector (recomposition counts) | Which composables recompose and how often, and how often they skip | Debuggable app only, so counts are right but timings are not |
| Composition tracing in Perfetto (Android Studio system trace) | How long each composable takes inside a real frame, alongside layout, draw and RenderThread | Needs the runtime-tracing dependency; tracing itself adds some overhead |
| Compose compiler reports and metrics | Which classes are unstable, which composables are restartable and skippable, which parameters are unstable | Static: says what can skip, not what actually recomposes |
| Macrobenchmark `FrameTimingMetric` | Frame CPU duration and frame overrun percentiles on a release build | Needs a scripted journey; lab device, not field data |
| JankStats and Play vitals | Janky frames in production, by state you tag | Tells you where, not why |
| A custom recomposition counter that logs | Quick local check while developing | Not for production |

The professional workflow is: **field data or a benchmark tells you a journey is janky, a Perfetto trace tells you which phase and which composable costs the time, Layout Inspector and compiler reports tell you why it recomposes, and a benchmark proves the fix**.

```mermaid
sequenceDiagram
  participant Field as Play vitals or JankStats
  participant Bench as Macrobenchmark
  participant Trace as Perfetto trace
  participant LI as Layout Inspector
  participant Rep as Compiler reports
  Field->>Bench: Journey X is janky
  Bench->>Trace: Capture trace of the scripted journey
  Trace->>LI: Long composition in FeedItem
  LI->>Rep: FeedItem recomposes on every scroll, never skips
  Rep-->>Bench: Unstable List parameter found and fixed
  Bench-->>Field: P90 frame overrun improved, ship
```

### Common performance smells

| Smell | Why it is slow | Fix |
| --- | --- | --- |
| Animated or scroll value read in a composable body | Composition every frame | Read it in `offset {}`, `graphicsLayer {}`, `drawBehind {}` |
| `derivedStateOf` missing for a threshold on a fast input | Recomposition on every input change | `remember { derivedStateOf { ... } }` |
| `derivedStateOf` used for a same-frequency mapping | Overhead with no reduction | Plain expression or `remember(keys)` |
| New `List` or object built in the parent on every recomposition | Child cannot skip (unstable, new instance) | Hoist and `remember`, use immutable collections or stable wrappers |
| Sorting, filtering, formatting in a composable body | Expensive work repeated on each recomposition | Move to the ViewModel or `remember(input)` |
| Lazy list without `key` and `contentType` | State and node reuse broken, extra compositions on insert | Stable keys, content types |
| Writing state during composition | Infinite recomposition loop | Write in events or effects |
| `BoxWithConstraints` or `SubcomposeLayout` everywhere | Composition deferred into layout, more work per measure | Use `Layout`, `onSizeChanged` or window size classes |
| Legacy `Modifier.composed {}` custom modifiers | Extra composition per use, no skipping | Rewrite with `Modifier.Node` |
| `collectAsState` of a flow that emits many times per frame | Recomposition on every frame (many writes in one frame are batched) | `conflate`, `sample`, or read the value later in the phase pipeline |
| Large images decoded at full size | Memory pressure, GC pauses, slow first draw | Request sized images from Coil or Glide |

### Compose versus Views in 2026

Interviewers ask this as a judgement question. The honest answer has three parts:

- **Steady-state rendering**: Google stated with Compose 1.10 that its internal scroll benchmarks show Compose matching View performance. Since Google I/O 2026 Android is "Compose first" and the View toolkit is in maintenance mode, so the platform investment is all on the Compose side.
- **Startup and first use**: Compose is library code inside the APK, so it pays for class loading and needs profiles to be fast on first launch. With Baseline Profiles and R8, this cost is small but real, and it is the area where an unprofiled Compose app looks worst.
- **Developer-caused cost**: most slow Compose screens are slow because of unstable parameters, reads in the wrong phase or work in composition. Those are fixable, and Views had equivalent problems (deep hierarchies, double taxation, overdraw).

> [!SENIOR]
> Do not quote performance numbers you have not measured yourself. The senior answer is "both toolkits can hit frame deadlines; Compose needs release builds, R8 and Baseline Profiles to be measured fairly, and I would prove it on our own journeys with Macrobenchmark on a low-end device before and after migrating a screen".

## Code examples

### Deferring a scroll read into the layout and draw phases

A collapsing header that moves and fades with the list. The first version reads the scroll offset in composition and recomposes the whole screen on every frame of scrolling. The second reads it only inside modifier lambdas.

```kotlin
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp

// Before: the offset is read in composition, so FeedScreenSlow recomposes
// on every frame of scrolling, and HeaderImage gets a new offset value each time.
@Composable
fun FeedScreenSlow(items: List<FeedItem>) {
    val listState = rememberLazyListState()
    val offsetPx = listState.firstVisibleItemScrollOffset // read in composition
    Box {
        LazyColumn(state = listState) {
            item(key = "header") { Spacer(Modifier.height(200.dp)) }
            items(items, key = { it.id }) { FeedRow(it) }
        }
        HeaderImage(
            modifier = Modifier
                .offset(y = (-offsetPx / 2).dp) // value-based modifier
                .fillMaxWidth()
                .height(200.dp)
        )
    }
}

// After: no state read in composition. Scrolling only re-runs placement
// and a layer property update for one node.
@Composable
fun FeedScreenFast(items: List<FeedItem>) {
    val listState = rememberLazyListState()
    Box {
        LazyColumn(state = listState) {
            // Item 0 leaves room for the header, so its scroll offset is the header's.
            item(key = "header") { Spacer(Modifier.height(200.dp)) }
            items(items, key = { it.id }) { FeedRow(it) }
        }
        HeaderImage(
            modifier = Modifier
                .offset { IntOffset(0, -listState.headerOffset() / 2) } // layout phase
                .graphicsLayer { alpha = 1f - listState.headerFraction(size.height) } // draw phase
                .fillMaxWidth()
                .height(200.dp)
        )
    }
}

private fun LazyListState.headerOffset(): Int =
    if (firstVisibleItemIndex == 0) firstVisibleItemScrollOffset else Int.MAX_VALUE / 4

private fun LazyListState.headerFraction(headerPx: Float): Float =
    if (firstVisibleItemIndex == 0) (firstVisibleItemScrollOffset / headerPx).coerceIn(0f, 1f) else 1f
```

The helper functions read `LazyListState` properties, but they are called only from inside the `offset {}` and `graphicsLayer {}` lambdas, so the reads are recorded against the layout and draw phases of one node.

### Passing a lambda to push the read into a child

When a child needs the value in composition (for example to choose text), pass a provider instead of the value. Only the child's scope can re-run.

```kotlin
@Composable
fun PlayerScreen(viewModel: PlayerViewModel) {
    val progress = viewModel.progress // State<Float>, updated about every 16 ms
    Column {
        Artwork(viewModel.track)               // never re-runs for progress
        TrackTitle(viewModel.track.title)      // never re-runs for progress
        ProgressRow(progressProvider = { progress.value }) // reads inside
    }
}

@Composable
fun ProgressRow(progressProvider: () -> Float) {
    // Reads progress in the draw phase, so no recomposition here.
    LinearProgressIndicator(progress = progressProvider)
    // Elapsed time changes once per second, so derive it to avoid
    // recomposing the Text 60 times per second.
    val elapsedSeconds by remember(progressProvider) {
        derivedStateOf { (progressProvider() * TRACK_SECONDS).toInt() }
    }
    Text(formatElapsed(elapsedSeconds))
}
```

`LinearProgressIndicator` in Material 3 already takes `progress: () -> Float` for exactly this reason: it reads the value in the draw phase.

### `derivedStateOf` used correctly, and with a key

```kotlin
@Composable
fun MessagesList(messages: List<Message>, unreadThreshold: Int) {
    val listState = rememberLazyListState()

    // Input (first visible index) changes each time an item scrolls past.
    // Output flips rarely. This is the textbook use.
    val showScrollToTop by remember {
        derivedStateOf { listState.firstVisibleItemIndex > 3 }
    }

    // unreadThreshold is a plain parameter, not State. Without it as a key,
    // the derived state would keep comparing against the first value forever.
    val pastUnread by remember(unreadThreshold) {
        derivedStateOf { listState.firstVisibleItemIndex >= unreadThreshold }
    }

    Box {
        LazyColumn(state = listState) {
            items(messages, key = { it.id }, contentType = { it.type }) { MessageRow(it) }
        }
        if (showScrollToTop) ScrollToTopButton(listState)
        if (pastUnread) UnreadDivider()
    }
}

// Misuse: output changes exactly as often as the inputs.
// This only adds a state object and dependency tracking.
@Composable
fun FullNameBad(first: String, last: String) {
    val full by remember(first, last) { derivedStateOf { "$first $last" } }
    Text(full)
}

// Right: just compute it. String concatenation is cheap.
@Composable
fun FullName(first: String, last: String) {
    Text("$first $last")
}
```

### Fixing an unstable collection parameter

```kotlin
import kotlinx.collections.immutable.ImmutableList
import kotlinx.collections.immutable.persistentListOf
import kotlinx.collections.immutable.toImmutableList

// Tag is stable when this module is built with the Compose compiler (in a pure
// Kotlin module it would be unstable). List is an interface that could be
// mutable, so List<Tag> is treated as unstable either way.
data class Tag(val id: String, val label: String)

// Option 1: an immutable collection, stable as long as Tag itself is stable.
@Composable
fun TagRow(tags: ImmutableList<Tag>, onTagClick: (Tag) -> Unit) {
    Row { tags.forEach { TagChip(it, onClick = { onTagClick(it) }) } }
}

// Option 2: a small UI model annotated as immutable, built once in the ViewModel.
@Immutable
data class TagsUi(val tags: List<Tag>)

class ProfileViewModel(repo: ProfileRepository) : ViewModel() {
    val tags: StateFlow<ImmutableList<Tag>> = repo.tags
        .map { it.toImmutableList() } // once per emission, not in composition
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), persistentListOf())
}
```

With strong skipping, an unstable parameter is still compared by instance identity, so passing the **same** list instance skips. The real bug is usually that the parent builds a new list on each recomposition (`tags.filter { it.visible }` in the body). Option 3 is therefore often the simplest: compute the list once, in the ViewModel or in `remember(tags) { ... }`, and pass the same instance.

### Gradle setup for diagnosis

```kotlin
// app/build.gradle.kts (AGP 9: Kotlin is built in, the Compose compiler
// plugin is still applied explicitly)
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)       // org.jetbrains.kotlin.plugin.compose
    alias(libs.plugins.androidx.baselineprofile)
}

composeCompiler {
    // Generate reports only when asked, they slow the build.
    if (providers.gradleProperty("composeReports").isPresent) {
        reportsDestination = layout.buildDirectory.dir("compose_compiler")
        metricsDestination = layout.buildDirectory.dir("compose_compiler")
    }
    // Declare external types as stable for the whole module.
    stabilityConfigurationFiles.add(
        rootProject.layout.projectDirectory.file("compose_stability.conf")
    )
}

dependencies {
    implementation(platform(libs.androidx.compose.bom))
    // Composable function names appear as sections in system traces.
    implementation(libs.androidx.compose.runtime.tracing)
    // Installs the Baseline Profile on sideloaded and pre-Play installs.
    implementation(libs.androidx.profileinstaller)
    baselineProfile(project(":baselineprofile"))
}
```

```text
// compose_stability.conf: one fully qualified name or pattern per line.
// Only list types you know are never mutated after construction.
java.time.Instant
java.time.LocalDate
com.example.core.model.*
```

Run `./gradlew :app:assembleRelease -PcomposeReports` and open `build/compose_compiler`. The `*-classes.txt` report lists each class as `stable`, `unstable` or `runtime` with its properties, `*-composables.txt` lists each composable as `restartable`, `skippable` or neither with the stability of every parameter, and `*-module.json` contains the counts.

### A scroll benchmark that proves a fix

```kotlin
@RunWith(AndroidJUnit4::class)
class FeedScrollBenchmark {

    @get:Rule
    val rule = MacrobenchmarkRule()

    @Test
    fun scrollNoCompilation() = scroll(CompilationMode.None())

    @Test
    fun scrollWithBaselineProfile() =
        scroll(CompilationMode.Partial(BaselineProfileMode.Require))

    private fun scroll(mode: CompilationMode) = rule.measureRepeated(
        packageName = "com.example.app",
        metrics = listOf(FrameTimingMetric()),
        compilationMode = mode,
        startupMode = StartupMode.WARM,
        iterations = 10,
        setupBlock = { startActivityAndWait() },
    ) {
        // Requires Modifier.semantics { testTagsAsResourceId = true } on the
        // root composable, and Modifier.testTag("feed_list") on the LazyColumn.
        val list = device.findObject(By.res("feed_list"))
        list.setGestureMargin(device.displayWidth / 5)
        repeat(3) { list.fling(Direction.DOWN) }
        device.waitForIdle()
    }
}
```

`FrameTimingMetric` reports `frameDurationCpuMs` and, on Android 12 and later, `frameOverrunMs`, as percentiles (P50, P90, P95, P99). Compare P90 and P99 before and after, on the same device, with the app built as a non-debuggable, minified build type.

### A quick recomposition counter for local debugging

```kotlin
// Debug-only helper. Logs how many times the enclosing scope has been composed.
class RecompositionCount { var value = 0 }

// Must be inline: a normal composable with unchanged parameters would be
// skipped when its caller recomposes, and the count would stay at 1.
@Composable
inline fun RecompositionLog(tag: String, enabled: Boolean = true) {
    if (!enabled) return
    val counter = remember { RecompositionCount() }
    // SideEffect runs after each successful composition of this scope.
    SideEffect {
        counter.value++
        Log.d("Recompose", "$tag composed ${counter.value} times")
    }
}

@Composable
fun FeedRow(item: FeedItem) {
    RecompositionLog("FeedRow ${item.id}", enabled = BuildConfig.DEBUG)
    // ...
}
```

Layout Inspector gives the same counts without code changes. A logging helper is useful in tests and when you want counts over a scripted sequence of actions, but it must never ship enabled.

## Pitfalls and interview traps

> [!TRAP]
> **"Recomposition is expensive, so the goal is zero recompositions."** Recomposition of a small scope is cheap. The goal is to avoid recomposition that is **unnecessary** (nothing visible changed) or **too frequent** (every frame for something that changes rarely), and to keep per-frame work under the frame budget. Chasing zero turns code unreadable.

> [!TRAP]
> **"Wrap everything in `derivedStateOf` to be safe."** It only helps when the output changes less often than the input. For a same-frequency mapping it adds a state object and dependency tracking for nothing. And without `remember` it is recreated on each recomposition and does nothing useful.

> [!TRAP]
> **"`Modifier.alpha(animatedAlpha)` and `graphicsLayer { alpha = animatedAlpha }` are the same."** The first reads the animated value when the modifier is created, in composition, so the scope recomposes every frame. The lambda form reads it in the draw phase and only updates the layer.

> [!TRAP]
> **"I measured it on my debug build and it janks."** Debug builds skip R8, run without profile-compiled code and carry tooling overhead. Compose, as unbundled library code, suffers more from this than Views. Measure a release-like build on a real device.

> [!WARNING]
> **Writing state during composition** (incrementing a counter, setting a "loaded" flag, calling a ViewModel setter from a composable body) causes backwards writes and can loop recomposition every frame, which also drains the battery. Move writes to events or effects.

> [!TRAP]
> **"`@Stable` is a performance hint I can add anywhere."** It is a contract: equal instances must stay equal, and changes to public properties must be observable through snapshot state. Annotating a mutable class as `@Stable` makes children skip when they should not, so the UI shows stale data. That is a correctness bug, worse than slowness.

> [!WARNING]
> **Listing `kotlin.collections.*` in the stability configuration file** tells the compiler every `List`, `Map` and `Set` is stable. If anyone passes a `MutableList` that is later mutated in place, skipped composables show stale data. Prefer immutable collection types or stable wrappers, and keep the stability file to types you control or know are immutable.

> [!TRAP]
> **"Compiler reports show my composable is skippable, so it does not recompose."** Skippable means it **can** skip when arguments are equal. If the parent passes a new instance every time, it still re-runs. Reports are static; Layout Inspector counts are what actually happens.

> [!TRAP]
> **"`BoxWithConstraints` is the normal way to build responsive layouts."** It uses `SubcomposeLayout`, which defers composition of its content into the layout phase and recomposes when constraints change. Use it when content truly depends on incoming constraints; for screen-level decisions use window size classes, and for sizing use `Layout` or weights.

## Interview questions

### Q1. Explain the three Compose phases and how state reads map to them.

Composition runs composable functions and builds or updates the tree of `LayoutNode`s, layout measures and places those nodes, and drawing records draw commands into display lists that the RenderThread turns into GPU work. The snapshot system records which state object was read in which phase and by which scope or node. A write to that state invalidates only those readers: a read in a composable body invalidates that recompose scope (and then layout and draw for changed nodes), a read in a layout lambda such as `offset {}` or a `Layout` measure block invalidates layout of that node, and a read in a draw lambda invalidates only drawing. The practical consequence is that the same value can cost a full recomposition per frame or a single layer update per frame depending only on where you read it. That is the first thing I check when a screen janks during scroll or animation.

### Q2. What does "deferring state reads" mean? Give an example.

It means moving a state read to a later phase or to a smaller scope so that changes invalidate less work. The classic example is a parallax header: `Modifier.offset(y = scroll.value.dp)` reads the scroll value in composition, so every scrolled pixel recomposes the screen. `Modifier.offset { IntOffset(0, scroll.value) }` reads it inside a lambda called during placement, so only that node is re-placed. The same applies to `graphicsLayer { }` for alpha, scale, rotation and translation, and `drawBehind { }` for an animated colour. The second technique is to pass `() -> T` to a child instead of `T`: the memoized lambda is the same instance on each parent recomposition, so the child skips, and only the child reads the value. I use these for anything that changes per frame: scroll, animation, drag, playback progress.

### Q3. When should you use `derivedStateOf`, and when should you not?

Use it when a value is computed from state that changes more often than the result. `listState.firstVisibleItemIndex > 0` is the canonical case: the index changes with every item that scrolls past, the boolean flips rarely, and `derivedStateOf` only notifies readers when the result changes, so a button that depends on it recomposes twice in a long scroll instead of once per item. Do not use it when the output changes as often as the input, such as combining two text fields into a full name; then it is pure overhead and a plain expression or `remember(a, b) { }` is right. A quick test I use: if I cannot name a case where the inputs change and the output stays the same, `derivedStateOf` is the wrong tool.

### Q4. Why must `derivedStateOf` be wrapped in `remember`, and what goes wrong with plain parameters?

`derivedStateOf` creates an object that caches the result and tracks dependencies. Created directly in a composable body, a new object is created on every recomposition, the cache is lost and you pay the tracking cost each time. With `remember { }` it is created once per call site. The second issue is that it only tracks reads of snapshot `State`. If the calculation captures a plain parameter, for example a threshold passed from the parent, the remembered lambda keeps the first value forever, because nothing tells it the parameter changed. The fix is to make the parameter a key: `remember(threshold) { derivedStateOf { index.value > threshold } }`, or to pass it as state with `rememberUpdatedState`.

### Q5. What is a backwards write, and why is it dangerous?

It is writing to a state object in composition after something in the same composition already read it. Compose must invalidate the reader and recompose again; if the write happens every time the composable runs, the screen recomposes on every frame indefinitely. Symptoms are constant CPU use, warm devices, battery drain and Layout Inspector counts that increase while nothing is happening. Typical causes are `count++` in a body for "debugging", setting a ViewModel flag from a composable body, or syncing two states by assignment in composition. The fix is to write only in event callbacks or effects, and to derive values rather than copy them from one state into another.

### Q6. Why must Compose performance be measured in a release build, and why is Compose more affected than Views?

A debug build has no R8 (so no inlining, class merging or dead code removal), runs without profile-guided AOT code because debuggable apps are not compiled that way, and carries tooling overhead for Live Edit and inspection. All UI code pays for that, but Views less, because the View toolkit is part of the Android framework: it is compiled into the boot image and preloaded in the Zygote. Compose is unbundled library code in your APK, so in a debug build it runs mostly interpreted or JIT compiled. I measure with a dedicated non-debuggable, minified build type signed with the debug key, on a physical mid-range device, with Macrobenchmark. Anything else produces numbers that mislead design decisions.

> [!SENIOR]
> In a migration review I insist the "Compose versus Views" comparison uses identical conditions: both screens in a release-like build with Baseline Profiles, `CompilationMode.Partial`, warm start, the same device, P90 and P99 frame overrun. Most "Compose is slower" claims disappear under those conditions, and the ones that remain are real bugs worth fixing.

### Q7. How do Baseline Profiles help a Compose app, and how do you verify they work?

A Baseline Profile lists the classes and methods used on startup and critical journeys. At install time, `dex2oat` compiles them ahead of time, so the first launch and first scroll do not run interpreted, and a separate startup profile lets R8 lay out DEX files so startup classes are loaded together. Compose benefits more than Views because the whole toolkit is app code. The Compose libraries ship their own profile rules, which AGP merges, but your own composables, ViewModels and data layer need your profile. I generate it with `BaselineProfileRule` over scripted journeys (startup, feed scroll, open detail), using the `androidx.baselineprofile` Gradle plugin, and verify with a Macrobenchmark that runs the same journey with `CompilationMode.None()` and `CompilationMode.Partial(BaselineProfileMode.Require)`. The profile is a build artifact: I regenerate it when journeys change and check it in CI.

### Q8. A composable recomposes far more often than you expect. How do you find out why?

I start with Layout Inspector on a debuggable build, with recomposition counts enabled: it shows, for each composable, how many times it recomposed and how many times it skipped while I perform the action. A high recompose count with zero skips points to arguments that change every time. Then I look at the parent: is it passing a new list, a new object, or a lambda that captures one? The Compose compiler reports tell me whether the parameters are stable and whether the composable is skippable. If the composable is skipping correctly but its own scope is invalidated, the cause is a state read inside it; I find which read and move it to a later phase or a smaller scope. For timing rather than counts, I switch to a Perfetto trace with composition tracing on a release build.

### Q9. What do the Compose compiler reports and metrics tell you, and how has strong skipping changed how you read them?

`classes.txt` lists each class with its inferred stability and its properties, so you can see the cause, for example a `var` or an unstable field type. `composables.txt` lists each composable with flags such as `restartable` and `skippable`, and marks each parameter as `stable` or `unstable`, or with no marker when it is decided at runtime (Kotlin 2.5 does this for a `List`). `module.json` has counts: how many composables are restartable, how many skippable, how many lambdas memoized. Before strong skipping, an unstable parameter made the composable non-skippable, so the reports were the main tool. With strong skipping as the default, every restartable composable is skippable and unstable parameters are compared by instance identity. The reports still matter, because an unstable parameter now skips only if the **same instance** is passed, which is easy to break by building collections or objects in the parent. I use reports as a static audit (for example in CI, failing if the count of unstable parameters on public design system composables grows) and Layout Inspector for runtime behaviour.

### Q10. What is composition tracing, and how do you use it?

It is integration between the Compose runtime and the Android tracing system that emits a trace section for each composable function during composition. You add the `androidx.compose.runtime:runtime-tracing` dependency, record a system trace from Android Studio's profiler (or a Perfetto trace from a Macrobenchmark run), and the trace shows named slices such as `FeedRow` and `ProfileHeader` inside the `Recomposer` frame work, next to layout, draw and RenderThread activity. Without it you only see "Compose:recompose" as one opaque block. I use it to answer "which composable is taking the time in this janky frame", after a benchmark has told me the journey is janky. Because tracing adds overhead, I compare relative costs within the trace rather than treating the absolute durations as exact.

### Q11. A child takes `List<Item>` and never skips. What are your options?

First I check why it never skips. With strong skipping it compares the unstable `List` by instance, so if it never skips, the parent is passing a new instance each time, usually from `filter`, `map` or `sortedBy` in the parent's body. Options, from simplest:

| Option | How | Trade-off |
| --- | --- | --- |
| Pass the same instance | Compute the list in the ViewModel or `remember(source) { }` | Simplest, needs discipline |
| Immutable collection | `ImmutableList` from kotlinx.collections.immutable | Extra dependency, conversion at the boundary, and an element-by-element `equals` when the instance differs |
| Stable wrapper | `@Immutable data class Items(val list: List<Item>)` | You promise nobody mutates the list |
| Stability config file | Mark your model package as stable | Module-wide promise, easy to break silently |

I prefer fixing the instance first, then an immutable collection at the UI-model boundary where a measurement shows new-but-equal lists. I avoid declaring `kotlin.collections.*` stable globally, because one mutable list passed in place then causes stale UI that is much harder to debug than slowness.

### Q12. What is the difference between `Modifier.alpha(a)` and `Modifier.graphicsLayer { alpha = a }` when `a` is animated?

`Modifier.alpha(a)` takes a `Float` value, so the animated state is read when the modifier chain is built, in composition. Each animation frame invalidates the composable, which recomposes, rebuilds the modifier chain and redraws. `graphicsLayer { alpha = a }` takes a lambda that is invoked when the layer properties are updated, so the read happens in the draw phase, the composable does not recompose, and the change often becomes a property update on the existing RenderNode without re-recording content. Under the hood `alpha()` is itself implemented with a graphics layer, so the visual result is identical; the difference is purely in which phase reads the state. The same pattern applies to `offset` versus `offset {}` and `background(color)` versus `drawBehind { drawRect(color) }`.

### Q13. A flow emits 100 or more times per second (sensor data, download progress). How do you render it without jank?

The UI cannot show more than one frame per vsync, and Compose batches state writes into one recomposition per frame, so emitting faster than that only creates work upstream. I reduce at the source first: `sample(16)` or `conflate()` for progress, or emit only when the visible value changes (percentage changes by 1, `distinctUntilChanged` after rounding). In the ViewModel I expose it as a `StateFlow`, which already conflates for slow collectors. In Compose I read it where it is used, ideally in a draw or layout lambda (a progress indicator that takes `() -> Float`, a `Canvas` that reads the value), not at the top of the screen. If a text label needs it, I pass a provider to a small child and use `derivedStateOf` for coarser display values like "3 of 10 MB". The test is a Layout Inspector session where only the progress composable's count rises.

### Q14. What is the performance cost of `BoxWithConstraints` and `SubcomposeLayout`?

`SubcomposeLayout` composes its content during the layout phase, after it knows the constraints. That means composition happens later in the frame, cannot be skipped by the normal parent-child path as cheaply, and re-runs when constraints change, for example during an animated resize. `BoxWithConstraints` is built on it. They are the right tool when what you compose really depends on incoming constraints (lazy lists, `Scaffold` measuring slots, a component that shows different children at different sizes). They are the wrong tool for screen-level responsive layout, where a window size class read once at the top is cheaper and clearer, or for sizing that a custom `Layout` or weights can express in one measure pass.

### Q15. Why is `Modifier.composed {}` discouraged, and what replaced it?

`Modifier.composed` creates a modifier whose factory is a composable lambda. Every use site has to run that lambda in composition to materialise it, the resulting modifier cannot be compared for equality, so the chain is considered changed on every recomposition, and it allocates on each pass. The replacement is the `Modifier.Node` API: a `ModifierNodeElement` (a cheap, comparable data class that creates and updates the node) and a `Modifier.Node` that lives as long as the layout node and implements interfaces such as `DrawModifierNode`, `LayoutModifierNode` or `PointerInputModifierNode`. Nodes are updated in place instead of recreated, can read state in their own phase, and avoid the extra composition work. The built-in modifiers such as `clickable` were migrated to `Modifier.Node` for this reason, and I ask for the same in a design system.

### Q16. What did pausable composition in lazy prefetch change in Compose 1.10, and what did it not change?

Lazy layouts prefetch items that are about to scroll into view, composing them in idle time between frames. Before Compose 1.10, once composition of a prefetched item started it had to run to completion, so a heavy item could still overrun the frame it started in. Since 1.10 the runtime can pause that composition when the frame's time runs out and resume it in the next frame, and this is on by default. It reduces jank from heavy items without code changes. It does not reduce the total work: an item that takes several frames to compose may still not be ready when it needs to be shown, so expensive item composition, unsized images and work in item bodies still need fixing. It also does not help items composed outside prefetch.

### Q17. How do you track item impressions in a lazy list without hurting scroll performance?

The slow way reads layout coordinates or `LazyListState.layoutInfo` in composition and recomposes on every scroll frame. Better options: in a `LaunchedEffect`, collect `snapshotFlow { listState.layoutInfo.visibleItemsInfo.map { it.key } }` with `distinctUntilChanged()`, so the work happens outside composition and only when the visible set changes. Per item, `Modifier.onVisibilityChanged` (which replaced the deprecated `onFirstVisible` in Compose 1.12) is implemented as a modifier node and reports visibility with a minimum fraction and duration, without recomposition. Either way, impressions are batched and sent off the main thread. I avoid `onGloballyPositioned` for this, because it is called on every placement change and invites heavy work in a hot path.

### Q18. In 2026, what do you say when someone claims Compose is slower than Views?

That it depends on what is measured. For steady-state scrolling, Google reported with Compose 1.10 that its internal scroll benchmarks show Compose matching Views, and Android is now Compose first with Views in maintenance mode. The real cost difference is first use: Compose is library code, so an app without its own Baseline Profile runs much of its UI code interpreted on first launch and first scroll, while View code lives precompiled in the framework. The rest is developer-caused: unstable parameters, reads in the wrong phase, work in composition, missing keys. So my answer is to measure both on our own journeys with Macrobenchmark on a low-end device, in a release build with profiles, and fix what the trace shows. I would not quote generic numbers in a decision document.

### Q19. How would you keep a Compose codebase fast as a team of N engineers grows?

Performance has to be a process, not a hero effort. I would put four guardrails in place:

- **Benchmarks in CI**: Macrobenchmark for startup and two or three critical journeys on a fixed physical device or device farm, run nightly, alerting on P90 regressions beyond a set tolerance.
- **Baseline Profiles as a build artifact**: regenerated by a scheduled job, with a benchmark proving they still help.
- **Static checks**: Compose lint rules (for example unstable parameters on public design system components, `composed {}` usage, missing keys), and compiler metrics diffed in CI so the count of unstable parameters cannot grow silently.
- **Field data**: JankStats with screen state tags and Play vitals reviewed per release, so lab numbers are checked against real devices.

Then I make the cost model part of onboarding: the three phases, deferring reads, stable inputs. Most regressions come from people who never learned it, not from hard problems.

> [!SENIOR]
> The lead-level point is ownership: name an owner for performance budgets per critical journey, make the CI gate block merges only on clear regressions (to avoid flaky benchmark noise eroding trust), and review one Perfetto trace together as a team each quarter so the knowledge spreads.

## Problem solving

### Problem 1: The janky collapsing toolbar

A profile screen has a large header image, an avatar that shrinks as you scroll and a `LazyColumn` of posts. Scrolling janks on mid-range devices. Layout Inspector shows `ProfileScreen`, `Header` and the `LazyColumn` recomposing on every scroll frame, with the skip count of every visible `PostRow` climbing.

```kotlin
@Composable
fun ProfileScreen(state: ProfileUi) {
    val listState = rememberLazyListState()
    val collapse = (listState.firstVisibleItemScrollOffset / 300f).coerceIn(0f, 1f)
    val posts = state.posts.filter { !it.hidden }
    Box {
        LazyColumn(state = listState) {
            item { Spacer(Modifier.height(240.dp)) }
            items(posts) { post ->
                PostRow(post, onLike = { state.onLike(post.id) })
            }
        }
        Header(
            imageUrl = state.headerUrl,
            avatarSize = (96 - 48 * collapse).dp,
            alpha = 1f - collapse,
        )
    }
}
```

Find the causes and fix them.

#### Solution

Four things to look at:

1. `collapse` reads the scroll offset in `ProfileScreen`'s body, so the whole screen's scope recomposes on every frame of scrolling. It also ignores `firstVisibleItemIndex`, so the header expands again each time a new item reaches the top.
2. `state.posts.filter { }` builds a new list on each recomposition. The `LazyColumn` content lambda captures it, so the lambda is new too and the `LazyColumn` cannot skip. `items` also has no key, so the lazy list cannot match items by identity.
3. `PostRow` receives a lambda capturing `state` and `post`. With strong skipping it is memoized by its captures, which have not changed, so the row skips. That is fine on its own, but because the list content is new on every frame, every visible row is still called and compared on every frame.
4. `Header` receives values computed from the scroll offset, so it also recomposes every frame.

The fix moves every per-frame read into layout or draw lambdas, and computes the list once:

```kotlin
@Composable
fun ProfileScreen(state: ProfileUi) {
    val listState = rememberLazyListState()
    // A provider, not a value: reading happens only where it is invoked.
    val collapse: () -> Float = remember(listState) {
        {
            if (listState.firstVisibleItemIndex > 0) 1f
            else (listState.firstVisibleItemScrollOffset / 300f).coerceIn(0f, 1f)
        }
    }
    val visiblePosts = remember(state.posts) { state.posts.filter { !it.hidden } }

    Box {
        LazyColumn(state = listState) {
            item(key = "header-space") { Spacer(Modifier.height(240.dp)) }
            items(visiblePosts, key = { it.id }, contentType = { "post" }) { post ->
                PostRow(post, onLike = state.onLike)
            }
        }
        Header(imageUrl = state.headerUrl, collapse = collapse)
    }
}

@Composable
fun Header(imageUrl: String, collapse: () -> Float) {
    Box(Modifier.fillMaxWidth().height(240.dp)) {
        AsyncImage(
            model = imageUrl,
            contentDescription = null,
            modifier = Modifier
                .matchParentSize()
                .graphicsLayer { alpha = 1f - collapse() }, // draw phase
        )
        Avatar(
            modifier = Modifier
                .size(96.dp)
                .graphicsLayer {                              // draw phase
                    val s = 1f - 0.5f * collapse()
                    scaleX = s
                    scaleY = s
                },
        )
    }
}
```

`PostRow` now takes `onLike: (String) -> Unit`, a stable reference to a ViewModel function, instead of a per-row lambda. Scaling the avatar with `graphicsLayer` instead of changing its `size` avoids relayout entirely; if the layout must really change (text reflowing next to the avatar), a `Modifier.layout {}` that reads `collapse()` keeps the cost in the layout phase. After the fix, Layout Inspector shows zero recompositions of `ProfileScreen`, `Header` and visible rows during scroll. Verify with a Macrobenchmark fling: P90 `frameOverrunMs` should drop, and the Perfetto trace should show no `ProfileScreen` composition slices during the fling.

### Problem 2: Typing lag on a search screen

A search screen holds the query, the full results and the filters in one `UiState` data class collected at the top of the screen. Each keystroke takes visibly long to appear. The results list has 300 items and each row formats a price and a date.

```kotlin
@Composable
fun SearchScreen(viewModel: SearchViewModel) {
    val ui by viewModel.state.collectAsStateWithLifecycle()
    Column {
        TextField(value = ui.query, onValueChange = viewModel::onQuery)
        FilterChips(ui.filters, viewModel::toggle)
        LazyColumn {
            items(ui.results.sortedBy { it.price }) { r ->
                ResultRow(r, price = NumberFormat.getCurrencyInstance().format(r.price))
            }
        }
    }
}
```

#### Solution

Each keystroke produces a new `UiState`, `SearchScreen` recomposes, and in that recomposition it sorts 300 results and creates a `NumberFormat` (expensive: locale data lookup) and a new string for every visible row. The rows also have no keys. And if the ViewModel filters on every keystroke synchronously on the main thread, that adds to the input latency.

Fixes, in order of impact:

1. **Keep the text field responsive and local.** Use a `TextFieldState` (Material 3 1.4 `TextField(state = ...)`) held in the ViewModel or hoisted state, and derive the search query from it with `snapshotFlow { textState.text }.debounce(250)` in the ViewModel. The keystroke updates only the text field's own state.
2. **Do the expensive work once, off the main thread.** The ViewModel sorts and formats in a `map` on `Dispatchers.Default` and exposes a `List<ResultUi>` with preformatted strings, built once per result set, not per recomposition.
3. **Split the state** so the results list only recomposes when results change: separate `StateFlow`s or separate reads of fields of the state object in separate child composables.
4. **Keys and content types** on the list.

```kotlin
class SearchViewModel(private val repo: SearchRepository) : ViewModel() {
    val query = TextFieldState()

    private val formatter = NumberFormat.getCurrencyInstance() // created once

    val results: StateFlow<List<ResultUi>> =
        snapshotFlow { query.text.toString() }
            .debounce(250)
            .distinctUntilChanged()
            .mapLatest { q ->
                // search() handles network failures itself (for example returns cached
                // results): an exception here would end the flow and crash the app.
                repo.search(q)
                    .sortedBy { it.price }
                    .map { ResultUi(it.id, it.title, formatter.format(it.price)) }
            }
            .flowOn(Dispatchers.Default)
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
}

@Composable
fun SearchScreen(viewModel: SearchViewModel) {
    Column {
        TextField(state = viewModel.query)        // only the field reacts to typing
        Results(viewModel)                         // own scope, own collection
    }
}

@Composable
private fun Results(viewModel: SearchViewModel) {
    val results by viewModel.results.collectAsStateWithLifecycle()
    LazyColumn {
        items(results, key = { it.id }, contentType = { "result" }) { ResultRow(it) }
    }
}
```

`NumberFormat` is not thread-safe, but here it is only used inside `mapLatest`, which processes one query at a time (the previous block is cancelled before the next runs), so a single instance is safe. Complexity per result set is O(n log n) for the sort, once, instead of once per keystroke and per recomposition. The remaining per-keystroke work is updating one text field.

### Problem 3: Smooth in testing, janky right after install

QA reports that the home feed janks badly on the first few scrolls after a fresh install from Play, then becomes smooth. Developers cannot reproduce it on their debug builds (which are always janky a little) or on release builds they install from Android Studio. How do you diagnose and fix it?

#### Solution

The pattern "bad right after install, fine later" points at code compilation state, not at the composables. After a fresh install, ART has no profile for the app's hot code unless a Baseline Profile or a Play cloud profile provides one. Compose and the app's feed code then run interpreted or JIT compiled until background dex optimisation compiles them from the profile collected during use, which is why it becomes smooth later.

Diagnosis:

1. Check that the release build contains a Baseline Profile (`assets/dexopt/baseline.prof` in the APK, or the merged profile in the bundle) and that `profileinstaller` is a dependency for non-Play installs.
2. Run a Macrobenchmark of the feed fling with `CompilationMode.None()` (simulating no profile) and `CompilationMode.Partial(BaselineProfileMode.Require)`. A large gap in P90 `frameOverrunMs` confirms the cause.
3. Inspect whether the existing profile covers the feed journey at all. Many teams generate a profile for startup only; the feed's item composables, image loading and paging code are then missing.

Fix:

```kotlin
@RunWith(AndroidJUnit4::class)
class BaselineProfileGenerator {
    @get:Rule
    val rule = BaselineProfileRule()

    @Test
    fun generate() = rule.collect(packageName = "com.example.app") {
        pressHome()
        startActivityAndWait()
        // Cover the journey that janks, not only startup.
        val feed = device.findObject(By.res("feed_list"))
        feed.setGestureMargin(device.displayWidth / 5)
        repeat(4) { feed.fling(Direction.DOWN) }
        // Any visible row (all rows share this tag): the first post is off screen by now.
        device.findObject(By.res("post_row")).click()
        device.waitForIdle()
    }
}
```

Then regenerate the profile in CI on a schedule, keep the verification benchmark, and add the feed journey to the performance dashboard. Developers did not see it because debug builds are always slow for other reasons, and installing a release build from Studio may install the profile through `profileinstaller` and compile it during their testing, so they never saw the truly cold state that Play users without a cloud profile see. The trade-off is a slightly larger profile and longer install-time compilation, which is negligible compared to the first-impression jank.

## Recap

- Compose has three phases: composition, layout, drawing. A state read invalidates the phase it happens in, so where you read state decides what a change costs.
- Defer per-frame reads: lambda modifiers (`offset {}`, `graphicsLayer {}`, `drawBehind {}`) and `() -> T` providers passed to small children.
- `derivedStateOf` is for inputs that change more often than the output; always `remember` it, and key it on plain parameters it captures.
- Never write state in composition: backwards writes cause recomposition loops.
- Strong skipping compares unstable parameters by instance, so the most common bug is building a new list or object in the parent on every recomposition.
- Measure only release-like builds on physical devices; Compose is unbundled library code and suffers more than Views from debug builds and missing profiles.
- Baseline Profiles should cover startup and critical journeys such as the first feed scroll; verify them with Macrobenchmark compilation modes.
- Tools: field data or benchmarks find the journey, Perfetto with composition tracing finds the composable, Layout Inspector and compiler reports explain the recomposition, a benchmark proves the fix.
- Pausable composition (default since Compose 1.10) smooths heavy prefetch but does not make slow items cheap.
- At lead level, performance is a process: CI benchmarks, profile regeneration, static checks and field monitoring.
