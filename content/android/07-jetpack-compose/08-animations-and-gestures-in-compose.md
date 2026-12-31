---
title: Animations & Gestures in Compose
summary: How Compose animations run on the frame clock as state, from animate*AsState to Animatable, transitions, shared elements and two-stage predictive back, and how pointer input, drag, anchored drag and nested scroll work underneath.
level: advanced
tags: [android, kotlin, compose, animation, gestures, pointer-input, nested-scroll, predictive-back, shared-elements]
checked: 2026-12-23
---

## Overview

In Compose an animation is not an object that "plays" on a view. It is **state that changes once per frame**. Every animation API, from `animateFloatAsState` to shared element transitions, ends up in the same place: a coroutine that suspends on the frame clock, computes the next value from an `AnimationSpec`, and writes it into a snapshot state object. Whatever reads that state gets invalidated, exactly like any other state change.

Gestures are the mirror image. Pointer events arrive from the `View` system, Compose hit-tests them against the layout tree, and suspending gesture detectors turn a stream of events into higher-level callbacks. Those callbacks usually write state, and very often they drive an `Animatable` directly so that a drag can hand its velocity to a fling or a settle animation.

Interviewers ask about this topic for three reasons:

- **It exposes whether you understand the state model.** A candidate who knows that animations are state writes can explain why a fade causes recomposition on every frame, and how to move that read to the draw phase.
- **It is where interruption and cancellation bugs live.** Two animations on the same value, a gesture that starts mid-animation, a back gesture cancelled half way: these all depend on the `MutatorMutex` inside `Animatable` and on coroutine cancellation.
- **Senior roles own motion systems.** Shared element transitions, predictive back (on by default for apps targeting API 36), Material motion schemes and nested scroll coordination are design-system and architecture questions, not just API trivia.

This page covers the animation APIs from high level to low level, the specs, shared elements, predictive back and the deferred (two-stage) transitions added in Compose 1.12, then the pointer input pipeline, drag, anchored drag, transform gestures and nested scroll. Recomposition, layout phases and performance tooling have their own pages; this one links the animation mechanics to them where it matters.

## How it works under the hood

### The animation stack, from high level to low level

```mermaid
flowchart TD
  A["animate*AsState, AnimatedVisibility, AnimatedContent, Crossfade"] --> B["Transition: updateTransition, rememberTransition"]
  A --> C["Animatable: suspend animateTo, animateDecay, snapTo"]
  B --> D["Animation: TargetBasedAnimation, DecayAnimation"]
  C --> D
  D --> E["AnimationSpec: spring, tween, keyframes, decay"]
  C --> F["withFrameNanos on MonotonicFrameClock"]
  B --> F
  F --> G["Choreographer frame callback"]
  C --> H["Snapshot state write: value"]
  H --> I["Readers invalidated: composition, layout or draw"]
```

Three layers matter in interviews:

| Layer | Examples | You control | Typical use |
| --- | --- | --- | --- |
| High level, state driven | `animateFloatAsState`, `AnimatedVisibility`, `AnimatedContent`, `animateContentSize` | The target and the spec | Most UI motion |
| Transition | `updateTransition`, `rememberTransition`, `rememberInfiniteTransition` | A state machine with several child values | Coordinated multi-property changes |
| Imperative | `Animatable`, `Animation`, `withFrameNanos` | Start, stop, velocity, bounds | Gestures, flings, custom choreography |

The higher APIs are built from the lower ones. `animateFloatAsState` creates an `Animatable` and launches `animateTo` from a `LaunchedEffect` whenever the target changes. `AnimatedVisibility` is a `Transition<EnterExitState>` with child animations for alpha, scale, offset and size. Knowing this lets you predict behaviour: interruption, velocity continuity and cancellation all come from `Animatable` and the coroutine it runs in.

### The frame clock

Every Compose animation suspends in `withFrameNanos`, a function on `MonotonicFrameClock`. On Android the clock in the composition's coroutine context is backed by `Choreographer`: each call waits for the next frame callback and resumes with the frame time in nanoseconds.

```kotlin
// Roughly what Animatable.animateTo does inside, simplified
suspend fun runAnimation(animation: Animation<Float, AnimationVector1D>, write: (Float) -> Unit) {
    val start = withFrameNanos { it }              // first frame time
    while (true) {
        val playTime = withFrameNanos { it } - start
        write(animation.getValueFromNanos(playTime))
        if (animation.isFinishedFromNanos(playTime)) break
    }
}
```

Consequences worth saying out loud:

- **Animations are tied to frames.** No frame callbacks, no progress. While the window's lifecycle is stopped, the frame clock is paused and the coroutine stays suspended.
- **Values are computed from elapsed time, not counted ticks.** A dropped frame skips ahead; it does not slow the animation down.
- **The clock is replaceable.** Compose UI tests install a test clock (`composeTestRule.mainClock`) so you can pause it with `autoAdvance = false` and step it with `advanceTimeBy`.
- **Duration scale is honoured.** Compose reads a `MotionDurationScale` from the coroutine context. On Android it follows the system animator duration scale, so "Remove animations" in accessibility settings (scale 0) makes animations jump to their end. Design for that: never encode business logic in "after the animation finishes" if the animation can last zero frames.

### Animatable: a value with an owner

`Animatable<T, V>` holds the current value in snapshot state, plus velocity, bounds and a target. Its key properties:

- `animateTo(target, spec, initialVelocity)` and `animateDecay(velocity, decaySpec)` are **suspend** functions. They return when the animation ends, and they throw `CancellationException` if interrupted.
- All mutations go through a **`MutatorMutex`**. Starting a new `animateTo`, `snapTo` or `animateDecay` cancels the running one. The new animation starts from the current value **and the current velocity**, which is why interrupted springs feel continuous.
- `stop()` cancels the running animation and leaves the value where it is. That is what you call on pointer down so the user "catches" a moving element.
- `updateBounds(lower, upper)` clamps the value; a decay that hits a bound ends with `AnimationEndReason.BoundReached`.

Values of any type animate through a `TwoWayConverter<T, V>` that maps the value to an `AnimationVector1D` to `AnimationVector4D`. `Color` converts into four floats in a perceptual colour space (Oklab by default in recent Compose versions), so a colour tween does not pass through muddy greys the way naive RGB interpolation does.

### Animation specs

| Spec | Defined by | Velocity aware | Good for |
| --- | --- | --- | --- |
| `spring(dampingRatio, stiffness)` | Physics, no fixed duration | Yes | Default for most motion, interruptible UI, gestures |
| `tween(durationMillis, delayMillis, easing)` | Duration and easing curve | No (restarts from 0 velocity) | Fades, colour changes, choreographed sequences |
| `keyframes { }` | Values at time stamps with per-segment easing | No | Multi-stage effects such as a "bump" |
| `snap(delayMillis)` | Immediate jump | No | Disabling motion, tests |
| `repeatable`, `infiniteRepeatable` | Wrap a duration-based spec | No | Loaders, pulses |
| `exponentialDecay`, `splineBasedDecay` | Initial velocity and friction | Yes | Flings after a drag |

`spring()` with no arguments uses `Spring.DampingRatioNoBouncy` (1f) and `Spring.StiffnessMedium` (1500f). `tween()` defaults to 300 ms with `FastOutSlowInEasing`. The `animate*AsState` functions default to a spring with a visibility threshold suited to the type, so a `Dp` animation stops when it is within a fraction of a pixel instead of chasing an invisible tail.

> [!NOTE]
> Springs are the default for a reason: they carry velocity across interruptions. A tween restarted half way snaps velocity to zero and then accelerates again, which looks like a stutter when the user taps quickly. Prefer springs for anything the user can interrupt.

Material 3 also exposes motion through the theme: `MaterialTheme.motionScheme` (stable with the Expressive work in Material 3 1.5) returns spring specs such as `defaultSpatialSpec()` and `fastEffectsSpec()`. Spatial specs may overshoot (position, size); effects specs must not (alpha, colour). Using the scheme instead of hand-written springs keeps motion consistent across a design system.

### Transitions: a state machine with children

`updateTransition(targetState)` creates a `Transition<S>` that tracks `currentState` and `targetState`. Child animations (`animateFloat`, `animateDp`, `animateColor`) are declared inside it, each with a `transitionSpec` that can depend on the direction (`initialState isTransitioningTo targetState`).

```mermaid
stateDiagram-v2
  state "Collapsed" as C
  state "Expanded" as E
  [*] --> C
  C --> E: target set to Expanded
  E --> C: target set to Collapsed
  note right of E
    All child animations share one Transition.
    isRunning is true until every child settles.
  end note
```

Why use a transition instead of several `animate*AsState` calls?

- **One source of truth.** All children agree on the state. There is no frame where the height animates for "expanded" while the colour still animates for "collapsed".
- **Introspection.** `transition.isRunning`, `currentState` and `targetState` let you gate UI on "animation finished", and Android Studio's Animation Preview can scrub a labelled transition.
- **Seeking and initial state.** `rememberTransition(MutableTransitionState(false))` with `targetState = true` animates on first appearance. `SeekableTransitionState` (with `seekTo(fraction)`) lets a gesture drive a transition by fraction, which is how gesture-driven and predictive back motion can reuse the same transition definitions.

`AnimatedVisibility` and `AnimatedContent` are transitions too, and both can be called as extensions on a parent `Transition` so that child content animates in lockstep with the parent's state.

### AnimatedVisibility and AnimatedContent

`AnimatedVisibility(visible)` keeps the content **in the composition during the exit animation** and removes it when the exit finishes. Enter and exit are built from `EnterTransition` and `ExitTransition` values combined with `+`: `fadeIn() + expandVertically()`. Inside the content, `Modifier.animateEnterExit` gives a child its own enter and exit on top of the parent's.

`AnimatedContent(targetState)` composes **both** the outgoing and incoming content during the transition, keyed by target state (or by `contentKey`). Its `transitionSpec` returns a `ContentTransform` built with `enter togetherWith exit`, plus an optional `SizeTransform` that animates the container size. `Crossfade` is the simple alpha-only version.

The important under-the-hood detail: because both versions of the content are composed at once, any state remembered inside the content is per target state. Two different targets mean two different composition groups, so `remember` inside the lambda does not carry from the old screen to the new one. That is the behaviour you want for screens and the surprise you get for small widgets.

### Lookahead, animateBounds and shared elements

Compose runs a **lookahead** pass inside a `LookaheadScope`: it measures and places the layout at its target state first, then lets modifiers animate from the current geometry to the lookahead geometry over subsequent frames. Two APIs build on it:

- `Modifier.animateBounds(lookaheadScope)` (Compose 1.8) animates size and position changes of an element when its parent layout changes, for example an item (kept with `movableContentOf`) moving from a `Row` to a `Column`.
- **Shared element transitions** (`SharedTransitionLayout`, `Modifier.sharedElement`, `Modifier.sharedBounds`), stable since Compose 1.10.

```mermaid
sequenceDiagram
  participant App as State change
  participant STL as SharedTransitionLayout
  participant Old as Outgoing content
  participant New as Incoming content
  participant Overlay as Shared overlay
  App->>STL: target changes inside AnimatedContent
  STL->>New: lookahead measure and place at target bounds
  STL->>Old: keep composed during exit
  STL->>Overlay: match keys, render shared element on top
  Overlay->>Overlay: animate bounds old to new with BoundsTransform
  STL->>Old: exit finishes, leave composition
  Overlay->>New: hand element back to its layout
```

Mechanics to remember:

- Matching is by **key** inside a `SharedTransitionScope`. The same key must be visible in the outgoing and incoming content at the same time, which is why shared elements always pair with an `AnimatedVisibilityScope` (from `AnimatedContent`, `AnimatedVisibility` or a navigation destination).
- `sharedElement` is for the **same content** in both places (an image). `sharedBounds` is for **visually different content** that occupies a shared container (a card that becomes a screen); it cross-fades the two contents inside animated bounds.
- During the transition the element renders in an **overlay** above other content, so it is not clipped by the list it came from. `Modifier.renderInSharedTransitionScopeOverlay` lifts other elements (a bottom bar) into the overlay when they must stay on top.
- Compose 1.10 added `SharedContentConfig.isEnabled` to switch a matched element off dynamically, `prepareTransitionWithInitialVelocity` to hand a gesture's velocity to the transition, and `Modifier.skipToLookaheadPosition()` for reveal-style effects.

### Predictive back and two-stage transitions

For apps targeting Android 16 (API 36) on Android 16 devices, the predictive back system animations (back-to-home, cross-task, cross-activity) are on by default, `onBackPressed` is no longer called and `KEYCODE_BACK` is no longer dispatched. Back handling has to go through `OnBackPressedDispatcher` callbacks, which in Compose means `BackHandler` and `PredictiveBackHandler`. Since Play requires target API 36 from 31 August 2026, this is now the normal case, not an opt-in.

`PredictiveBackHandler` gives you a `Flow<BackEventCompat>`: each event has `progress` (0 to 1), `touchX`, `touchY` and `swipeEdge`. The flow completes when the user commits and throws `CancellationException` when they cancel. That maps cleanly to a **two-stage transition**:

1. **Deferred phase.** While the finger is down, the UI follows the gesture (scale, offset) without committing.
2. **Commit or cancel.** On release, an automatic animation takes over, ideally starting from the gesture's current values and velocity.

Compose 1.12 (August 2026) added `DeferredAnimatedContent` and `DeferredAnimatedVisibility` for exactly this, built on a `DeferredTransitionState` that you either `defer(target)` (gesture in progress, properties manipulated manually through a mutable transform) or `animateTo(target)` (commit). The engine then hands off from the manual values to the automatic transition, including velocity. These APIs were experimental in 1.12 and were promoted to stable in Compose 1.13 (November 2026). Navigation Compose and Navigation 3 already implement predictive back animations for destination changes, so you mostly use these APIs for in-screen components: a detail pane, a search overlay, a bottom sheet.

```mermaid
stateDiagram-v2
  state "Idle on screen A" as Idle
  state "Deferred: following finger" as Deferred
  state "Committing: animate to B" as Commit
  state "Cancelling: animate back to A" as Cancel
  [*] --> Idle
  Idle --> Deferred: back gesture starts
  Deferred --> Deferred: progress events
  Deferred --> Commit: flow completes
  Deferred --> Cancel: CancellationException
  Commit --> [*]
  Cancel --> Idle
```

### The pointer input pipeline

Touch events arrive at `AndroidComposeView` as `MotionEvent`s. Compose converts them to `PointerInputChange`s and dispatches them through the layout tree:

1. **Hit testing.** Compose finds the top-most (last drawn) pointer input node under the pointer, plus its ancestors. A sibling hidden underneath it gets nothing by default. Touch target expansion for small elements (minimum 48 dp for accessibility on interactive Material components) affects this step.
2. **Three passes.** Each event is delivered in `PointerEventPass.Initial` (ancestor to descendant), then `Main` (descendant to ancestor), then `Final` (ancestor to descendant). Most detectors work in `Main`, which is why a child gets first chance to consume and its parent sees the leftover.
3. **Consumption.** A handler calls `change.consume()` to say "this movement is mine". Other detectors check `isConsumed` and back off. Consumption is cooperative: nothing stops a handler from ignoring it.

```mermaid
flowchart LR
  M["MotionEvent from View"] --> H["Hit test the LayoutNode tree"]
  H --> I["Initial pass: parent to child"]
  I --> MA["Main pass: child to parent"]
  MA --> F["Final pass: parent to child"]
  MA --> C["Detectors consume changes"]
  C --> S["State writes and Animatable updates"]
```

`Modifier.pointerInput(key) { ... }` runs a **suspending block** in a `PointerInputScope`. Inside it, `awaitPointerEventScope` (or `awaitEachGesture`, which loops one gesture at a time and waits for all pointers to lift between gestures) lets you write gesture logic as straight-line code: `awaitFirstDown()`, then loop on `awaitPointerEvent()`. The block restarts when `key` changes, which is the source of a classic stale-lambda bug covered below.

Built-in detectors are just suspending functions over that scope: `detectTapGestures`, `detectDragGestures`, `detectHorizontalDragGestures`, `detectTransformGestures`. They wait for **touch slop** (the platform's `ViewConfiguration` scaled touch slop) before declaring a drag, so a tap with a tiny wobble is not a drag.

### Higher-level gesture modifiers

| Modifier | State object | Gives you | Notes |
| --- | --- | --- | --- |
| `draggable` | `DraggableState` | One-axis deltas, `onDragStopped(velocity)` | You apply the delta yourself |
| `draggable2D` | `Draggable2DState` | Two-axis deltas | Free movement |
| `scrollable` | `ScrollableState` | Deltas with fling and nested scroll | Participates in nested scroll, overscroll |
| `anchoredDraggable` | `AnchoredDraggableState<T>` | Snapping between named anchors with fling | Sheets, swipe to reveal, drawers |
| `transformable` | `TransformableState` | Zoom, pan, rotation | Pinch to zoom |

These modifiers are implemented on the `Modifier.Node` API, handle accessibility semantics where it applies and integrate with `MutatorMutex` so that a programmatic `animateTo` and a user drag cannot fight. Prefer them to raw `pointerInput` unless you need custom gesture logic.

`AnchoredDraggableState` holds `currentValue`, `targetValue`, `offset` and a set of `DraggableAnchors` (value to pixel offset). Anchors usually depend on measured size, so you set them from a layout modifier with `updateAnchors`. On release, the modifier's fling behaviour picks the next anchor from the velocity and a positional threshold, and animates there.

### Nested scroll

Nested scroll is a protocol for sharing one gesture between several scrollable things, for example a collapsing top bar and a list. The child that receives the drag offers each delta up the chain **before** and **after** it consumes:

```mermaid
sequenceDiagram
  participant List as LazyColumn child
  participant Conn as Parent NestedScrollConnection
  List->>Conn: onPreScroll available delta
  Conn-->>List: consumed part, for example toolbar collapses
  List->>List: scroll by the remaining delta
  List->>Conn: onPostScroll consumed and available
  Conn-->>List: consumed part, for example overscroll
  List->>Conn: onPreFling velocity
  List->>List: fling with remaining velocity
  List->>Conn: onPostFling leftover velocity
```

`NestedScrollConnection` has four callbacks: `onPreScroll`, `onPostScroll`, `onPreFling`, `onPostFling`. Each returns what it consumed. You attach a connection with `Modifier.nestedScroll(connection)`. The same protocol powers `TopAppBarScrollBehavior`, `pullToRefresh` and bottom sheets. Interop with the View nested scrolling system (`NestedScrollingParent3` and `NestedScrollingChild3`) is covered on the interop page.

## Code examples

### animate*AsState with the read deferred to the draw phase

```kotlin
@Composable
fun FavouriteButton(isFavourite: Boolean, onToggle: () -> Unit) {
    // A spring by default: interruptible, keeps velocity on rapid taps.
    val scale by animateFloatAsState(
        targetValue = if (isFavourite) 1.2f else 1f,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioMediumBouncy,
            stiffness = Spring.StiffnessMediumLow,
        ),
        label = "favouriteScale",
    )
    val tint by animateColorAsState(
        targetValue = if (isFavourite) Color(0xFFE53935) else Color.Gray,
        animationSpec = tween(durationMillis = 200), // effects: no overshoot
        label = "favouriteTint",
    )

    IconButton(onClick = onToggle) {
        Icon(
            imageVector = if (isFavourite) Icons.Filled.Favorite else Icons.Outlined.FavoriteBorder,
            contentDescription = if (isFavourite) "Remove from favourites" else "Add to favourites",
            tint = tint, // read in composition: recomposes this Icon each frame while animating
            modifier = Modifier.graphicsLayer {
                // Read inside the graphicsLayer lambda: only the draw layer is
                // invalidated each frame, no recomposition and no relayout.
                scaleX = scale
                scaleY = scale
            },
        )
    }
}
```

The `scale` read is deferred into the layer block, so the per-frame cost is a layer property update. The `tint` read happens during composition, which is acceptable for a small `Icon` but would be wasteful for a large subtree. The performance page covers phase-deferred reads in depth.

### A coordinated transition

```kotlin
enum class CardState { Collapsed, Expanded }

@Composable
fun ExpandableCard(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
) {
    var state by rememberSaveable { mutableStateOf(CardState.Collapsed) }
    val transition = updateTransition(targetState = state, label = "card")

    val elevation by transition.animateDp(label = "elevation") { s ->
        if (s == CardState.Expanded) 8.dp else 1.dp
    }
    val cornerRadius by transition.animateDp(
        label = "corner",
        transitionSpec = {
            // Direction-aware specs: expand slowly, collapse quickly.
            if (CardState.Collapsed isTransitioningTo CardState.Expanded) {
                spring(stiffness = Spring.StiffnessLow)
            } else {
                spring(stiffness = Spring.StiffnessMedium)
            }
        },
    ) { s -> if (s == CardState.Expanded) 4.dp else 16.dp }

    Card(
        onClick = {
            state = if (state == CardState.Collapsed) CardState.Expanded else CardState.Collapsed
        },
        shape = RoundedCornerShape(cornerRadius),
        elevation = CardDefaults.cardElevation(defaultElevation = elevation),
        modifier = modifier,
    ) {
        Column(Modifier.padding(16.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            // Child visibility driven by the same Transition: always in sync.
            transition.AnimatedVisibility(
                visible = { it == CardState.Expanded },
                enter = fadeIn() + expandVertically(),
                exit = fadeOut() + shrinkVertically(),
            ) {
                Text(body, Modifier.padding(top = 8.dp))
            }
        }
    }
}
```

### AnimatedContent with direction and size

```kotlin
@Composable
fun AnimatedCounter(count: Int, modifier: Modifier = Modifier) {
    AnimatedContent(
        targetState = count,
        transitionSpec = {
            val goingUp = targetState > initialState
            val enter = slideInVertically { height -> if (goingUp) height else -height } + fadeIn()
            val exit = slideOutVertically { height -> if (goingUp) -height else height } + fadeOut()
            // clip = false lets the sliding digits overflow the container during the change.
            (enter togetherWith exit).using(SizeTransform(clip = false))
        },
        label = "counter",
        modifier = modifier,
    ) { target ->
        // Both the old and new Text are composed during the transition.
        Text(text = "$target", style = MaterialTheme.typography.displaySmall)
    }
}
```

### Swipe to dismiss with Animatable, velocity and decay

This is the classic low-level example: the gesture writes the value directly with `snapTo`, then hands the release velocity to either a spring back or a decay off screen.

```kotlin
@Composable
fun SwipeToDismissRow(
    onDismissed: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val offsetX = remember { Animatable(0f) }
    // pointerInput(Unit) never restarts, so read the latest callback through updated state.
    val currentOnDismissed by rememberUpdatedState(onDismissed)

    Box(
        modifier
            .pointerInput(Unit) {
                val decay = splineBasedDecay<Float>(this) // PointerInputScope is a Density
                coroutineScope {
                    while (true) {
                        // Wait for a finger and stop any running settle animation: the user "catches" the row.
                        val pointerId = awaitPointerEventScope { awaitFirstDown().id }
                        offsetX.stop()

                        val tracker = VelocityTracker()
                        awaitPointerEventScope {
                            // Wait for horizontal slop, so a vertical drag still scrolls a parent list.
                            val drag = awaitHorizontalTouchSlopOrCancellation(pointerId) { change, _ ->
                                tracker.addPosition(change.uptimeMillis, change.position)
                                change.consume()
                            }
                            if (drag != null) {
                                horizontalDrag(drag.id) { change ->
                                    val newOffset = offsetX.value + change.positionChange().x
                                    launch { offsetX.snapTo(newOffset) }
                                    tracker.addPosition(change.uptimeMillis, change.position)
                                    change.consume()
                                }
                            }
                        }

                        val velocity = tracker.calculateVelocity().x
                        val projected = decay.calculateTargetValue(offsetX.value, velocity)
                        offsetX.updateBounds(
                            lowerBound = -size.width.toFloat(),
                            upperBound = size.width.toFloat(),
                        )
                        launch {
                            if (projected.absoluteValue <= size.width) {
                                // Not enough momentum: spring back, keeping the release velocity.
                                offsetX.animateTo(0f, initialVelocity = velocity)
                            } else {
                                // Enough momentum: decay until the bound, then report.
                                offsetX.animateDecay(velocity, decay)
                                currentOnDismissed()
                            }
                        }
                    }
                }
            }
            .offset { IntOffset(offsetX.value.roundToInt(), 0) }, // layout-phase read, no recomposition
    ) {
        content()
    }
}
```

In production you would usually reach for `SwipeToDismissBox` from Material 3 or `anchoredDraggable`. Knowing this version lets you explain what those components do: stop on down, track velocity, project the fling, choose a target.

### Anchored drag for a reveal action

```kotlin
enum class RevealValue { Closed, Open }

@Composable
fun RevealRow(
    actionWidth: Dp,
    actions: @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    val actionWidthPx = with(density) { actionWidth.toPx() }
    val state = remember {
        AnchoredDraggableState(
            initialValue = RevealValue.Closed,
            anchors = DraggableAnchors {
                RevealValue.Closed at 0f
                RevealValue.Open at -actionWidthPx
            },
        )
    }
    // If the width can change (font scale, configuration), update anchors rather than recreating state.
    LaunchedEffect(actionWidthPx) {
        state.updateAnchors(
            DraggableAnchors {
                RevealValue.Closed at 0f
                RevealValue.Open at -actionWidthPx
            },
        )
    }

    Box {
        Box(Modifier.align(Alignment.CenterEnd)) { actions() }
        Box(
            Modifier
                .offset { IntOffset(state.requireOffset().roundToInt(), 0) }
                .anchoredDraggable(state, Orientation.Horizontal),
        ) {
            content()
        }
    }
}
```

The state is the single owner of the offset. A "close all rows" button can call `state.animateTo(RevealValue.Closed)` from a coroutine; if the user is dragging at the same moment, the internal mutex decides who wins instead of two writers fighting.

### Pinch to zoom with transformable

```kotlin
@Composable
fun ZoomableImage(painter: Painter, contentDescription: String?) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val state = rememberTransformableState { _, zoomChange, panChange, _ -> // centroid, zoom, pan, rotation
        scale = (scale * zoomChange).coerceIn(1f, 5f)
        // Pan only while zoomed in; recentre when back at 1x.
        offset = if (scale > 1f) offset + panChange else Offset.Zero
    }

    Image(
        painter = painter,
        contentDescription = contentDescription,
        modifier = Modifier
            .fillMaxSize()
            // Before graphicsLayer, so pan deltas are in unscaled pixels and follow the finger.
            // canPan leaves one-finger drags to the parent until the image is zoomed in.
            // lockRotationOnZoomPan keeps rotation out of a two-finger pan.
            .transformable(state = state, canPan = { scale > 1f }, lockRotationOnZoomPan = true)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = offset.x
                translationY = offset.y
            },
    )
}
```

### A collapsing header with NestedScrollConnection

```kotlin
@Composable
fun CollapsingHeaderScreen(items: List<String>) {
    val maxHeaderPx = with(LocalDensity.current) { 200.dp.toPx() }
    var headerOffsetPx by remember { mutableFloatStateOf(0f) } // 0 = fully shown, -max = hidden

    val connection = remember(maxHeaderPx) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                // Scrolling up (negative y): collapse the header before the list scrolls.
                // Scrolling down: expand eagerly too ("enter always"). To expand only once the
                // list is at its top, handle positive y in onPostScroll instead.
                val newOffset = (headerOffsetPx + available.y).coerceIn(-maxHeaderPx, 0f)
                val consumed = newOffset - headerOffsetPx
                headerOffsetPx = newOffset
                return Offset(0f, consumed)
            }
        }
    }

    Box(Modifier.fillMaxSize().nestedScroll(connection)) {
        LazyColumn(
            // The list sits below the header and follows it, so no gap opens while it collapses.
            modifier = Modifier
                .fillMaxSize()
                .offset { IntOffset(0, (maxHeaderPx + headerOffsetPx).roundToInt()) },
        ) {
            items(items, key = { it }) { Text(it, Modifier.padding(16.dp)) }
        }
        Box(
            Modifier
                .fillMaxWidth()
                .height(200.dp)
                // Layout-phase read: header moves without recomposing the screen.
                .offset { IntOffset(0, headerOffsetPx.roundToInt()) }
                .background(MaterialTheme.colorScheme.primaryContainer),
        )
    }
}
```

### Shared element from a list to a detail screen

```kotlin
data class Photo(val id: String, val title: String, val url: String)

@Composable
fun PhotoGallery(photos: List<Photo>) {
    var selected by remember { mutableStateOf<Photo?>(null) }
    // Hoisted: the grid leaves the composition on the detail screen, and the shared
    // element needs the tapped cell to be on screen again when we come back.
    val gridState = rememberLazyGridState()

    SharedTransitionLayout {
        AnimatedContent(targetState = selected, label = "gallery") { target ->
            if (target == null) {
                PhotoGrid(
                    photos = photos,
                    gridState = gridState,
                    onClick = { selected = it },
                    sharedScope = this@SharedTransitionLayout,
                    animatedScope = this@AnimatedContent,
                )
            } else {
                PhotoDetail(
                    photo = target,
                    onBack = { selected = null },
                    sharedScope = this@SharedTransitionLayout,
                    animatedScope = this@AnimatedContent,
                )
            }
        }
    }
}

@Composable
private fun PhotoGrid(
    photos: List<Photo>,
    gridState: LazyGridState,
    onClick: (Photo) -> Unit,
    sharedScope: SharedTransitionScope,
    animatedScope: AnimatedVisibilityScope,
) = with(sharedScope) {
    LazyVerticalGrid(columns = GridCells.Adaptive(120.dp), state = gridState) {
        items(photos, key = { it.id }) { photo ->
            AsyncImage(
                model = photo.url,
                contentDescription = photo.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .aspectRatio(1f)
                    .sharedElement(
                        rememberSharedContentState(key = "photo-${photo.id}"),
                        animatedVisibilityScope = animatedScope,
                    )
                    .clickable { onClick(photo) },
            )
        }
    }
}

@Composable
private fun PhotoDetail(
    photo: Photo,
    onBack: () -> Unit,
    sharedScope: SharedTransitionScope,
    animatedScope: AnimatedVisibilityScope,
) = with(sharedScope) {
    BackHandler(onBack = onBack)
    Column {
        AsyncImage(
            model = photo.url,
            contentDescription = photo.title,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(4f / 3f)
                .sharedElement(
                    rememberSharedContentState(key = "photo-${photo.id}"), // same key as the grid
                    animatedVisibilityScope = animatedScope,
                ),
        )
        Text(
            photo.title,
            style = MaterialTheme.typography.headlineSmall,
            modifier = Modifier
                .padding(16.dp)
                // Not shared: enters with its own fade on top of the parent transition.
                .then(with(animatedScope) { Modifier.animateEnterExit(enter = fadeIn(), exit = fadeOut()) }),
        )
    }
}
```

`AsyncImage` is Coil's composable; any image composable works. The key, the matching `AnimatedVisibilityScope` and an image that is already in memory cache at the destination are what make the transition smooth.

### Predictive back for an in-screen panel

```kotlin
@Composable
fun SearchOverlay(isOpen: Boolean, onClose: () -> Unit, content: @Composable () -> Unit) {
    var backProgress by remember { mutableFloatStateOf(0f) }

    PredictiveBackHandler(enabled = isOpen) { events: Flow<BackEventCompat> ->
        try {
            events.collect { event -> backProgress = event.progress } // deferred phase
            onClose()                                                 // committed
        } catch (e: CancellationException) {
            backProgress = 0f                                         // user cancelled
            throw e
        }
    }
    // Reset once the panel is closed so the next open starts at full scale.
    LaunchedEffect(isOpen) { if (!isOpen) backProgress = 0f }

    AnimatedVisibility(visible = isOpen, enter = fadeIn(), exit = fadeOut()) {
        Box(
            Modifier.graphicsLayer {
                // Follow the gesture: shrink up to 10 percent and fade slightly.
                val scale = 1f - 0.1f * backProgress
                scaleX = scale
                scaleY = scale
                alpha = 1f - 0.3f * backProgress
            },
        ) { content() }
    }
}
```

This works on every Compose version that has `PredictiveBackHandler` (activity-compose). The limitation is the hand-off: when the user commits, `backProgress` resets as soon as `isOpen` turns false, so the panel jumps to full scale while `AnimatedVisibility` fades it out: the exit knows nothing about the gesture. The deferred transition APIs fix that.

### Two-stage transition with DeferredAnimatedContent

The API below was introduced in Compose 1.12 and stabilised in 1.13.

```kotlin
@Composable
fun ListDetailWithPredictiveBack(selectedId: String?, onBack: () -> Unit) {
    val target: Screen = if (selectedId == null) Screen.List else Screen.Detail(selectedId)
    val transitionState = remember { DeferredTransitionState<Screen>(target) }
    val transition = rememberDeferredTransition(transitionState)

    var swipeProgress by remember { mutableFloatStateOf(0f) }
    var backInProgress by remember { mutableStateOf(false) }

    PredictiveBackHandler(enabled = selectedId != null) { events ->
        swipeProgress = 0f    // reset at the start, not the end: the hand-off needs the last value
        backInProgress = true
        try {
            events.collect { swipeProgress = it.progress }
            onBack() // commit: target becomes Screen.List
        } finally {
            backInProgress = false // commit and cancel both hand over to animateTo below
        }
    }

    LaunchedEffect(target, backInProgress) {
        if (backInProgress) {
            transitionState.defer(Screen.List) // deferred phase: we drive properties manually
        } else {
            transitionState.animateTo(target)  // automatic phase: engine takes over with velocity
        }
    }

    transition.DeferredAnimatedContent(
        mutableTransformSpec = {
            MutableContentTransform {
                // Manual control while the gesture is in progress.
                initialContentTransform { scale = 1f - 0.1f * swipeProgress }
            }
        },
    ) { screen ->
        ScreenContent(screen)
    }
}
```

The value of this API over the previous example is the hand-off: when the deferred phase ends, the transition starts from the manually set values and carries their velocity, so commit and cancel both look continuous.

### Testing an animation with a paused clock

```kotlin
class FavouriteButtonTest {
    @get:Rule val rule = createComposeRule()

    @Test
    fun toggle_updates_semantics_and_animation_is_steppable() {
        var favourite by mutableStateOf(false)
        rule.setContent { FavouriteButton(isFavourite = favourite, onToggle = { favourite = !favourite }) }

        rule.mainClock.autoAdvance = false     // freeze time
        favourite = true
        rule.mainClock.advanceTimeByFrame()    // recompose with the new target
        // Semantics follow state immediately, not the animation.
        rule.onNodeWithContentDescription("Remove from favourites").assertExists()
        rule.mainClock.advanceTimeBy(100)      // mid-animation: a screenshot here captures the halfway frame
        rule.mainClock.advanceTimeBy(300)      // past the end of the tween and the spring
        rule.waitForIdle()
    }
}
```

Freezing the clock makes animation tests deterministic. Screenshot tests at fixed clock times are the usual way to assert intermediate frames.

## Pitfalls and interview traps

> [!TRAP]
> **"Animations in Compose run on a separate thread, so they never cause recomposition."** They run as coroutines on the main thread's frame clock, and every frame writes snapshot state. If you read the animated value in a composable body, that scope recomposes every frame. Read it inside `graphicsLayer {}`, `offset {}`, `drawBehind {}` or `layout {}` to limit the work to the draw or layout phase.

> [!TRAP]
> **"`animate*AsState` and `Animatable` do the same thing."** `animate*AsState` is declarative: you give it a target and it animates whenever the target changes, cancelling and restarting from the current value and velocity. `Animatable` is imperative: you decide when to start, stop, snap or decay, which you need for gestures, sequences and flings. Using `animate*AsState` for a drag means fighting it: the animation chases a target that changes every pointer event.

> [!TRAP]
> **"Calling `animateTo` twice runs two animations."** `Animatable` serialises mutations through a `MutatorMutex`. The second call cancels the first, which then throws `CancellationException` in its coroutine. Code after `animateTo` in the first coroutine does not run. If you sequence work after an animation, handle cancellation explicitly or use `try/finally`.

> [!TRAP]
> **"`pointerInput(Unit)` is fine because the lambda captures the latest values."** The block starts once and keeps running, so it captures whatever values existed at that time. A callback or a `size` dependency read from outside the block goes stale. Either pass the dependency as a key (which restarts the gesture coroutine, cancelling an in-progress gesture) or read it through `rememberUpdatedState`.

> [!WARNING]
> Running business logic "after the animation ends" breaks when the user turns animations off. With an animator duration scale of 0, animations finish immediately or in a single frame. Drive the logic from the state change, and let the animation follow. The same applies to tests that disable animations on CI emulators.

> [!TRAP]
> **"`AnimatedVisibility(visible = false)` removes the content immediately."** It keeps the content composed until the exit animation finishes. Effects inside it keep running, and focusable or clickable elements can still receive input during the exit. Disable interaction explicitly when that matters (a "Delete" button inside a disappearing panel).

> [!TRAP]
> **"State remembered inside `AnimatedContent` survives the switch."** Each target state gets its own content composition. The old content's `remember` values die when its exit finishes, and the new content starts fresh. Hoist state that must survive above `AnimatedContent`, or use `contentKey` so that targets that are "the same screen" reuse one composition.

> [!TRAP]
> **"Shared elements match by object identity."** They match by key inside one `SharedTransitionScope`, and both ends must be composed at the same time under an `AnimatedVisibilityScope`. Two common failures: a key that includes something that changes between screens (a list position), and a destination image that is not loaded yet, so the element animates a blank box.

> [!WARNING]
> Apps targeting API 36 no longer get `onBackPressed` or `KEYCODE_BACK`. Back logic in `Activity.onBackPressed` overrides silently stops running. Move it to `OnBackPressedCallback`, `BackHandler` or `PredictiveBackHandler`. The manifest opt-out (`android:enableOnBackInvokedCallback="false"`) is documented as temporary.

> [!TRAP]
> **"A tween is fine for anything."** A tween has a fixed duration and ignores incoming velocity. When it interrupts a moving element, velocity drops to zero and ramps up again. For anything the user can interrupt (drag release, toggles tapped quickly, sheets), use springs or decay.

> [!TRAP]
> **"Consuming a pointer change stops other handlers from seeing it."** Consumption is a flag. Other handlers still receive the change and must check `isConsumed` themselves. Built-in detectors respect it; custom ones often do not, which is how a custom drag inside a `HorizontalPager` ends up moving both.

## Interview questions

### Q1. How does an animation actually run in Compose?

As a coroutine that suspends on the frame clock and writes snapshot state each frame. `Animatable.animateTo` builds an `Animation` from the start value, target, spec and initial velocity, then loops: `withFrameNanos` resumes with the frame time, the animation computes the value for the elapsed play time, and the result is written into a `mutableStateOf`-backed value. On Android the frame clock is backed by `Choreographer`, so the loop runs once per frame while the window's lifecycle is at least `STARTED`.

Because the output is state, everything else follows the normal rules: whoever read the value is invalidated. If the read is in composition, that scope recomposes every frame; if it is in a layout or draw lambda, only that phase reruns. Values are computed from elapsed time rather than tick counts, so a dropped frame skips ahead instead of slowing the animation.

> [!SENIOR]
> Tie this to cost. "An animation is a state write per frame" means a 300 ms fade at 60 Hz is about 18 writes. If that state is read at the top of a screen, you recompose the screen 18 times. The fix is moving the read to `graphicsLayer {}`, which turns each frame into a property change on a render node. That sentence shows you can connect the animation model to the phase model.

### Q2. When do you use `animate*AsState`, `updateTransition` and `Animatable`?

- `animate*AsState` for a single value that follows a target derived from state: a colour for selected, a size for expanded. You never start or stop it.
- `updateTransition` when several values change together for one state change, especially when specs depend on direction, or when you want `isRunning` and tooling support. It guarantees all children agree on the state.
- `Animatable` when you need imperative control: gestures that `snapTo` while dragging, flings with `animateDecay`, sequences (`animateTo` A, then B), stopping on touch, or starting from a known velocity.

A useful rule in reviews: if the code calls `animateTo` from a `LaunchedEffect(target)`, it is reimplementing `animate*AsState`. If it calls `animate*AsState` with a target that changes on every pointer event, it should be an `Animatable` with `snapTo`.

### Q3. What happens when an animation is interrupted?

With `Animatable` (and everything built on it), the new mutation acquires the internal `MutatorMutex`, which cancels the running animation's coroutine. The new animation starts from the **current value and current velocity**. For a spring, that means the motion bends smoothly toward the new target. For a tween, velocity is not used, so the motion restarts from rest, which looks like a hitch.

The cancelled coroutine receives `CancellationException` from `animateTo`, so any code after it does not run. With `animate*AsState`, the `finishedListener` is only called when an animation actually finishes, not when it is interrupted.

```kotlin
scope.launch {
    offset.animateTo(100f)
    showTooltip() // never runs if another animateTo interrupts the first
}
```

### Q4. Explain spring, tween, keyframes and decay. Which would you choose by default?

- **Spring:** physics model with damping ratio and stiffness, no fixed duration. Velocity aware, so interruptions are smooth. Default `spring()` is no bounce, medium stiffness (1500).
- **Tween:** fixed duration plus easing curve (default 300 ms, `FastOutSlowInEasing`). Predictable timing, good for fades and colour, poor for interruption.
- **Keyframes:** values at specific times with per-segment easing. Good for multi-stage effects such as a shake or a bump.
- **Decay:** starts from a velocity and slows with friction until it stops, with no target. Used after a fling. `splineBasedDecay` matches the platform's scroll fling feel; `exponentialDecay` is simpler and density independent.

Default to springs for spatial motion the user can interrupt, and to non-overshooting specs for effects such as alpha and colour. In a Material 3 app, take both from `MaterialTheme.motionScheme` so the whole product moves consistently.

### Q5. How does `AnimatedVisibility` differ from wrapping content in `if (visible)`?

`if (visible)` adds or removes the content from composition instantly. `AnimatedVisibility` keeps the content composed while the exit animation runs and removes it only when the exit finishes. It also runs an enter animation when `visible` becomes true, and composes nothing when the content is fully hidden.

Mechanically it is a `Transition<EnterExitState>` (`PreEnter`, `Visible`, `PostExit`) with child animations for alpha, scale, slide and size. Enter and exit transitions are values combined with `+`. Inside the content you can add `Modifier.animateEnterExit` so a child has its own motion relative to the parent's state.

Two consequences: effects and input inside the content stay live during exit, and if you need a value from the hidden state (for example, the item being deleted), hold it yourself, because the caller may already have moved on.

### Q6. How does `AnimatedContent` decide what to animate, and what is `SizeTransform`?

`AnimatedContent(targetState)` composes content for the current target. When the target changes (compared with `equals`, or by `contentKey` if provided), it keeps the old content composed, composes the new one and runs the `ContentTransform` from `transitionSpec`: `enter togetherWith exit`. The spec has access to `initialState` and `targetState`, so direction-aware motion (slide up when the count increases) is simple.

`SizeTransform` animates the container's size between the two contents' measured sizes. With `clip = true` (default) content is clipped to the animating bounds; with `clip = false`, sliding content can overflow during the change. You can also control the z order with `targetContentZIndex` when the incoming content should go under the outgoing one.

The trap is state: each target has its own composition, so state remembered inside does not carry across targets. Use `contentKey` to collapse targets that should keep one composition, for example `contentKey = { it.screenType }`.

### Q7. How would you make an animation cheap when it runs on a large screen?

Keep the animated value's read out of composition. Read it in a phase-deferring lambda:

| Property | Cheap API | Phase |
| --- | --- | --- |
| Alpha, scale, rotation, translation | `Modifier.graphicsLayer { }` | Draw (layer properties) |
| Position | `Modifier.offset { IntOffset(...) }` | Layout (placement only) |
| Custom drawing, colour of a background | `Modifier.drawBehind { }`, `drawWithCache` | Draw |
| Size | `Modifier.layout { }` or `animateContentSize` | Layout |

Then verify: Layout Inspector's recomposition counts should stay flat during the animation, and a Perfetto trace should show no composition work per frame. Also avoid animating something that forces relayout of a large parent (animating the height of the first item in a long `Column` relays out every sibling).

> [!SENIOR]
> Add the platform angle: `graphicsLayer` properties map to RenderNode properties, so the per-frame work is a cheap property update and the RenderThread re-renders the layer. Animating `padding` or `size` instead forces measure and layout each frame. On a feed this is the difference between a smooth 120 Hz expand and visible jank on mid-range devices.

### Q8. Explain the pointer input passes and consumption.

Every pointer event is delivered to the hit-tested pointer input nodes three times. `Initial` goes from ancestors to descendants, so a parent can see and consume an event before its children (useful for intercepting). `Main` goes from descendants to ancestors and is where almost all detectors work, so the deepest child gets the first chance to claim a gesture. `Final` goes from ancestors to descendants again, so a child can learn that a parent consumed something during `Main`.

Consumption is a flag on `PointerInputChange` (`consume()`, `isConsumed`). Built-in detectors check it: a drag detector ignores changes already consumed, and a tap is cancelled if its up event was consumed by someone else. It is cooperative; custom gesture code must check it too.

This is how a horizontal swipe inside a vertical list works: the child's horizontal drag detector consumes horizontal movement after touch slop, and the parent's vertical scroll does not see it as available movement.

### Q9. What is the stale capture bug with `pointerInput`, and how do you fix it?

`Modifier.pointerInput(key) { ... }` starts a coroutine when the modifier is attached and keeps it running until the key changes or the node leaves. Anything the block captured at start stays fixed. If you write `pointerInput(Unit) { detectTapGestures { onTap(item) } }` and `item` or `onTap` change later, taps still use the original values.

Two fixes, with different trade-offs:

- **Key on the dependency:** `pointerInput(item) { ... }`. The gesture coroutine restarts when `item` changes, which cancels an in-progress gesture. Fine for values that change rarely.
- **Read through updated state:** `val currentOnTap by rememberUpdatedState(onTap)` and call `currentOnTap()` inside. The block keeps running; it always calls the latest lambda. Best for callbacks.

The same reasoning applies to `LaunchedEffect`; the effects page covers the general rule.

### Q10. Compare `draggable`, `anchoredDraggable`, `scrollable` and a raw `pointerInput`.

- `draggable` gives you one-axis deltas and a release velocity. You own the offset and the settle logic. Good for sliders and simple drag handles.
- `anchoredDraggable` owns the offset and snaps between named anchors with fling and positional thresholds. It is the right base for bottom sheets, drawers, swipe-to-reveal rows. `AnchoredDraggableState` replaced the old Material `swipeable`.
- `scrollable` turns drags into scroll deltas with fling, overscroll and nested scroll participation. Use it when the thing behaves like content scrolling, not like a handle.
- `pointerInput` is the raw gesture layer: needed for multi-step or custom gestures (drag after long press with custom rules, drawing apps), at the cost of reimplementing slop, velocity, consumption and accessibility.

The higher-level ones are built on `Modifier.Node`, coordinate with programmatic animations through a mutex, and in the case of `scrollable` provide semantics such as scroll actions for accessibility services.

### Q11. How does nested scroll work in Compose? Design a collapsing toolbar.

Nested scroll is a cooperative protocol. The scrollable child that receives a drag offers each delta to its ancestors in `onPreScroll`, consumes what is left, then reports the leftover in `onPostScroll`. Flings follow the same pattern with `onPreFling` and `onPostFling`. Each callback returns what it consumed. A parent participates by attaching `Modifier.nestedScroll(connection)`.

For a collapsing toolbar: when the user scrolls up (content moves up), the parent's `onPreScroll` collapses the toolbar first and consumes that delta, so the list does not move until the toolbar is gone. When scrolling down, the list scrolls first and the toolbar expands in `onPostScroll` with the leftover, so the toolbar reappears only once the list reaches the top (or, for an "enter always" behaviour, in `onPreScroll` too). Snapping to fully open or closed belongs in `onPostFling`.

Store the toolbar offset in state and read it in `offset {}` or `layout {}` so the screen does not recompose per frame. Material 3's `TopAppBarScrollBehavior` implementations (`pinnedScrollBehavior`, `enterAlwaysScrollBehavior`, `exitUntilCollapsedScrollBehavior`) are exactly this pattern.

### Q12. How do shared element transitions work, and what breaks them?

Wrap the area in `SharedTransitionLayout`, which provides a `SharedTransitionScope`. Inside an `AnimatedContent` (or a navigation host), mark the element on both screens with `Modifier.sharedElement(rememberSharedContentState(key), animatedVisibilityScope)`. When the target changes, Compose runs a lookahead pass to find the element's bounds in the new layout, matches the key with the outgoing element, renders the element in an overlay above both screens, and animates its bounds with a `BoundsTransform`. When the transition ends, the element returns to its normal place in the incoming layout. `sharedBounds` is the variant for different content sharing a container, with a cross-fade.

What breaks them:

- Keys that differ between screens, or are not unique (two items with the same key).
- Missing `AnimatedVisibilityScope`, or using a scope from the wrong `AnimatedContent`.
- Content that changes size or loads late at the destination (an image without a cached thumbnail).
- Clipping or z-order surprises: items that should stay on top during the transition need `renderInSharedTransitionScopeOverlay`.

The APIs are stable since Compose 1.10, which also added dynamic enabling through `SharedContentConfig` and passing a gesture's velocity with `prepareTransitionWithInitialVelocity`.

### Q13. What changed with predictive back, and how do you support it in Compose?

For apps targeting API 36 on Android 16+, the predictive back system animations (back to home, cross-task, cross-activity) are on by default, and the old interception points are gone: `onBackPressed` is not called and `KEYCODE_BACK` is not dispatched. Back must go through `OnBackPressedDispatcher`. Since Play requires target API 36 from 31 August 2026, every maintained app is in this world.

In Compose:

- `BackHandler(enabled) { }` for simple interception (close a sheet, clear a selection).
- `PredictiveBackHandler(enabled) { events -> }` for gesture-following UI. Collect `BackEventCompat.progress` to drive the animation, run the commit after the flow completes, and reset on `CancellationException`.
- Navigation Compose and Navigation 3 already animate destination changes predictively; you configure the pop transitions rather than writing them.
- For in-screen components, the deferred transitions (`DeferredAnimatedContent`, `DeferredAnimatedVisibility`, added in Compose 1.12 and stable in 1.13) let the gesture drive properties manually and then hand off to the automatic transition with velocity.

> [!SENIOR]
> Mention the audit: search the codebase for `onBackPressed` overrides and `KeyEvent.KEYCODE_BACK` handling, because they silently stop working after the target bump. Then check that every `BackHandler` has a correct `enabled` flag; a callback that is always enabled swallows back and breaks the system's back-to-home animation.

### Q14. How do you test animations deterministically?

Control the clock. The Compose test rule exposes `mainClock`. Set `autoAdvance = false`, change state, then `advanceTimeBy(ms)` or `advanceTimeByFrame()` and assert. Screenshot tests at fixed clock times verify intermediate frames. For gestures, `performTouchInput { swipeLeft() }` or explicit `down`, `moveBy`, `up` sequences drive the pointer pipeline, and with the clock paused you can assert the state at each step.

At the unit level, keep animation decisions in plain functions where possible: "which anchor should we settle to for this offset and velocity" is a pure function you can test without Compose.

Two CI realities: emulators often run with animations disabled (duration scale 0), which hides timing bugs but also shows whether your logic depends on animations completing, and the current (v2) Compose test rules use `StandardTestDispatcher` for effects, so code that assumed eager execution may need an explicit `waitForIdle`. The testing section owns the details.

### Q15. How would you build a bottom sheet from scratch?

State: an `AnchoredDraggableState<SheetValue>` with anchors `Hidden`, `PartiallyExpanded` (if the content is tall enough) and `Expanded`, computed from the container and content heights in a layout modifier via `updateAnchors`. Layout: the sheet is placed with `offset { IntOffset(0, state.requireOffset().roundToInt()) }`, so dragging never recomposes it. Gesture: `anchoredDraggable(state, Orientation.Vertical)` on the sheet, with a fling behaviour that uses positional and velocity thresholds.

Nested scroll is the hard part: the sheet's content is usually a list. A `NestedScrollConnection` on the sheet consumes upward drags in `onPreScroll` until the sheet is expanded, then lets the list scroll. Downward drags go to the list first and the sheet consumes the leftover in `onPostScroll` (so the sheet only starts closing when the list is at the top). On fling, `onPreFling` settles the sheet when it is between anchors.

Then the rest of a real component: a scrim whose alpha is derived from the offset, `BackHandler` or `PredictiveBackHandler` to collapse, semantics for "expand" and "collapse" actions, and window insets. Material 3's `ModalBottomSheet` does all this; in 1.5 it stopped removing the partially expanded anchor by height heuristics, so you control anchors explicitly.

### Q16. Where should animation specs live in a large app?

In the design system, not in feature code. Feature code should express intent ("this is a spatial motion", "this is an effect") and the theme should provide the spec. Material 3 does this with `MaterialTheme.motionScheme` (`defaultSpatialSpec`, `fastSpatialSpec`, `slowSpatialSpec`, and the matching effects specs). A custom design system can expose its own motion tokens through a `CompositionLocal`, with durations and spring parameters, and a reduced-motion variant.

Benefits: consistent feel, one place to tune, one place to respect accessibility. Combined with Android Studio's Animation Preview and labelled transitions, designers and engineers can review motion together.

> [!SENIOR]
> Talk about governance. In a 20-person team, put lint rules or code review checks against hard-coded `tween(...)` values in feature modules, document "spatial versus effects" in the design system, and add screenshot tests of key transitions at fixed frames. Motion regressions are rarely caught otherwise.

### Q17. A list item's expand animation janks on mid-range devices. How do you investigate?

Reproduce with a release build and baseline profile installed, because debug builds are not representative. Then measure, in order:

1. **Recomposition.** Layout Inspector recomposition counts during the expand. If the whole list or the screen recomposes each frame, find the animated read and move it to a layout or draw lambda, or scope it to the item.
2. **Layout.** `animateContentSize` or an animated height relays out the item and pushes siblings, and in a `LazyColumn` that can trigger composition of newly visible items mid-animation. Check a Perfetto trace for composition and measure work inside the frame. Consider animating a `graphicsLayer` reveal (clip or translation) instead of the height, or prefetching.
3. **Content cost.** Images decoded on the main thread when the item expands, or text layout of a long body. Pre-measure or load in advance.
4. **Frame timing.** JankStats or Macrobenchmark `FrameTimingMetric` before and after, so the fix is proven.

The usual answer is two changes: defer the reads, and stop animating a property that forces layout across many nodes.

### Q18. How do gestures and accessibility interact?

Custom gestures are invisible to accessibility services unless you add semantics. A swipe-to-dismiss row needs a custom accessibility action ("Dismiss"), a reveal row needs actions for each revealed button, and a slider built on `draggable` needs `progressBarRangeInfo` and `setProgress`. Built-in components such as `Slider` and `ModalBottomSheet` provide these. Custom ones must add `Modifier.semantics { customActions = listOf(...) }`, and so must rows in Material's `SwipeToDismissBox`, which adds no dismiss action of its own.

Also: respect minimum touch targets (48 dp) for draggable handles, never make a gesture the only way to perform an action, and respect reduced motion so that animations triggered by gestures do not become disorienting. Interviewers ask this to see whether you think beyond the happy path of a touch screen.

## Problem solving

### Problem 1: A shake animation for invalid input

Write a modifier-friendly way to shake a text field horizontally when validation fails. Requirements: it must be triggerable many times, it must not recompose the field each frame, and rapid failures must restart the shake cleanly.

#### Solution

Use an `Animatable` owned by a small state holder, keyframes for the shape, and a layout-phase read.

```kotlin
@Stable
class ShakeController {
    internal val offset = Animatable(0f)

    suspend fun shake() {
        // animateTo cancels any running shake through the internal mutex, so rapid
        // failures restart cleanly from wherever the field currently is.
        offset.animateTo(
            targetValue = 0f,
            animationSpec = keyframes {
                durationMillis = 400
                -24f at 50
                24f at 100
                -16f at 175
                16f at 250
                -8f at 325
                0f at 400
            },
        )
    }
}

@Composable
fun rememberShakeController(): ShakeController = remember { ShakeController() }

fun Modifier.shake(controller: ShakeController): Modifier =
    this.offset { IntOffset(controller.offset.value.roundToInt(), 0) } // read in layout phase

@Composable
fun EmailField(error: Boolean, errorEvents: Int, value: String, onValueChange: (String) -> Unit) {
    val shake = rememberShakeController()
    // errorEvents is a counter incremented by the ViewModel on each failed submit,
    // so two identical failures in a row still restart the effect. The baseline stops
    // an old failure from shaking again when the screen is recreated (rotation).
    val initialEvents = remember { errorEvents }
    LaunchedEffect(errorEvents) {
        if (errorEvents != initialEvents) shake.shake()
    }
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        isError = error,
        label = { Text("Email") },
        modifier = Modifier.shake(shake),
    )
}
```

Why it works: keyframes encode the decaying oscillation in a single spec, `animateTo` from a new trigger cancels the previous run, and reading `offset.value` inside `offset {}` invalidates placement only. Cost per frame: one placement of the text field. Keying on a counter rather than on `error` handles "failed twice in a row", which a boolean key would miss.

### Problem 2: Drag to reorder in a LazyColumn

Sketch drag-to-reorder for a `LazyColumn` of tasks: long press to pick up an item, drag to move, neighbours shift out of the way, release to drop. What state do you keep, how do you detect the swap and how do you keep it smooth?

#### Solution

State, owned by a `ReorderState` holder:

- `draggingKey`: the key of the picked item, or null.
- `dragOffsetY`: the accumulated drag delta for the picked item, read in `graphicsLayer { translationY = ... }` so dragging does not recompose the list.
- The list order itself lives in the ViewModel (or a local `mutableStateListOf` mirrored to it on drop).

Gesture: `Modifier.pointerInput(Unit) { detectDragGesturesAfterLongPress(...) }` on the list (not on each item, so the gesture survives the item's composition moving). On start, find the item under the pointer from `listState.layoutInfo.visibleItemsInfo`. On each drag, add the delta and compute the dragged item's current midpoint.

Swap detection: if the midpoint crosses the midpoint of the neighbour above or below (from `visibleItemsInfo`), move the item in the data list, and correct `dragOffsetY` by the distance the layout moves the item, so it stays under the finger after the move.

```kotlin
fun onDrag(deltaY: Float) {
    dragOffsetY += deltaY
    val current = listState.layoutInfo.visibleItemsInfo.firstOrNull { it.key == draggingKey } ?: return
    val midpoint = current.offset + dragOffsetY + current.size / 2f
    val target = listState.layoutInfo.visibleItemsInfo.firstOrNull { other ->
        val otherMidpoint = other.offset + other.size / 2f
        (other.index > current.index && midpoint > otherMidpoint) ||
            (other.index < current.index && midpoint < otherMidpoint)
    } ?: return
    onMove(current.index, target.index)                 // reorder data, keys stay stable
    // Where the dragged item lands; moving down past a taller item is not simply target.offset.
    val newOffset = if (target.index > current.index) {
        target.offset + target.size - current.size
    } else {
        target.offset
    }
    dragOffsetY += current.offset - newOffset           // compensate for the layout move
}
```

Smoothness: neighbours animate into place with `Modifier.animateItem()` inside `items(..., key = { it.id })`, which requires stable keys. Auto-scroll near the edges with `listState.scrollBy` from a coroutine while the pointer is in the edge zone. On release, animate `dragOffsetY` back to 0 with an `Animatable` (a spring) and persist the order once.

Complexity: each drag event scans visible items, which is O(visible), a handful. Accessibility: add custom actions "Move up" and "Move down" on each item, because a long-press drag is not usable with TalkBack.

### Problem 3: Velocity hand-off from a drag to a settle

A horizontally draggable card should follow the finger, and on release settle to the left edge, the centre or the right edge, whichever is nearest to where a fling would land. The settle must continue the release velocity. Implement the settle decision and animation.

#### Solution

Project the fling with the decay curve, pick the nearest anchor to the projected value, then animate there with a spring that starts at the release velocity.

```kotlin
suspend fun Animatable<Float, AnimationVector1D>.settle(
    velocity: Float,
    anchors: List<Float>,
    decay: DecayAnimationSpec<Float>,
) {
    // Where would the card stop if we just let it fling?
    val projected = decay.calculateTargetValue(value, velocity)
    // Nearest anchor to the projection, not to the current position: a fast flick
    // toward the right edge goes there even if the finger lifted near the centre.
    val target = anchors.minBy { (it - projected).absoluteValue }
    animateTo(
        targetValue = target,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioLowBouncy,
            stiffness = Spring.StiffnessMediumLow,
        ),
        initialVelocity = velocity, // continuity: no stall at release
    )
}
```

Use it from the drag's end callback (`Modifier.draggable(onDragStopped = { v -> offset.settle(v, anchors, decay) })`, where `onDragStopped` already runs in a coroutine). During the drag call `offset.snapTo(offset.value + delta)` so the mutex cancels any settle still running when the user grabs the card again.

Trade-offs: projecting with the same decay curve as scrolling makes the gesture feel native. Using the nearest anchor to the current position instead ignores intent, and users perceive that as the UI fighting them. `anchoredDraggable` implements essentially this logic with positional and velocity thresholds; writing it once by hand is the best way to explain those thresholds in an interview.

## Recap

- Every Compose animation is a coroutine on the frame clock that writes snapshot state each frame; whoever reads it is invalidated, so read animated values in `graphicsLayer {}`, `offset {}` or draw lambdas.
- Choose by control: `animate*AsState` for state-driven targets, `updateTransition` for coordinated multi-value changes, `Animatable` for gestures, flings and sequences.
- `Animatable` serialises mutations with a `MutatorMutex`: a new animation cancels the old one and continues from the current value and velocity, which is why springs beat tweens for interruptible motion.
- `AnimatedVisibility` keeps content composed during exit; `AnimatedContent` composes both old and new content and gives each target its own state.
- Shared element transitions (stable since Compose 1.10) match keys inside a `SharedTransitionLayout`, use lookahead to find target bounds and render in an overlay.
- Apps targeting API 36 lose `onBackPressed` and `KEYCODE_BACK`; use `BackHandler`, `PredictiveBackHandler`, and the deferred transitions from Compose 1.12 (stable in 1.13) for gesture-following, velocity-preserving hand-off.
- Pointer events go through hit testing and three passes (Initial, Main, Final); consumption is a cooperative flag; `pointerInput` blocks capture values at start, so key them or use `rememberUpdatedState`.
- Prefer `draggable`, `anchoredDraggable`, `scrollable` and `transformable` over raw `pointerInput`; anchored drag is the base for sheets and swipe actions.
- Nested scroll shares one gesture through `onPreScroll`, `onPostScroll`, `onPreFling` and `onPostFling`; collapsing toolbars and sheets are this protocol plus state read in the layout phase.
- Motion specs belong in the design system (`MaterialTheme.motionScheme` or custom tokens), with reduced motion and accessibility actions for every custom gesture.
