---
title: Side Effects & Effect Handlers
summary: Why composition must be free of side effects, how LaunchedEffect, DisposableEffect, SideEffect (now keyed), rememberCoroutineScope, rememberUpdatedState and produceState work on top of RememberObserver, in what order they run, the lifecycle-aware effects, and the bugs interviewers expect you to spot.
level: advanced
tags: [android, kotlin, compose, side-effects, launchedeffect, disposableeffect, coroutines, lifecycle]
checked: 2026-12-23
---

## Overview

The analytics dashboard says that a buyer opens the checkout fourteen times before paying. The product manager wants to know what scares people away. Nothing does.

```kotlin
@Composable
fun CheckoutScreen(uiState: CheckoutUiState, analytics: Analytics) {
    LaunchedEffect(uiState) { analytics.log("checkout_viewed") }
    // address, promo code, Pay button
}
```

Every letter typed into the promo code field makes a new `uiState`, and a new key restarts the effect. Changing the key to `Unit` looks like the whole fix, until someone rotates the phone and is counted twice. To choose well, you need to know what an effect is tied to and what makes it start again.

A side effect is anything a composable does that is visible outside its own output: starting a coroutine, registering a listener, logging analytics, navigating, showing a snackbar. Composable bodies must not do this directly, because Compose gives no guarantee about how often, in what order, or whether a composition's results are kept at all.

Effect handlers are the controlled way. They run **after** a composition has been successfully applied, they are tied to the lifetime of a call site, and most have **keys** that decide when they restart.

Interviewers like the other bugs in this family too:

- an effect that captures a stale callback because it did not use `rememberUpdatedState`;
- a coroutine launched straight from the composable body, on every recomposition;
- navigation triggered from state that fires again after returning to the screen;
- a listener registered in `remember` that is never unregistered.

A senior answer explains the mechanism (effects are `RememberObserver` objects stored in the slot table) and the boundary with the ViewModel: effects connect composition to the outside world; business logic still belongs in the ViewModel.

## How it works under the hood

### Why composition must be side-effect free

Compose is allowed to:

- run a composable many times (every recomposition of its scope), or zero times (skipped);
- run composables in any order the runtime chooses, and, with pausable composition (used by lazy list prefetch since Compose 1.10), compose part of a subtree, pause, and resume later;
- **discard** a composition: if composing fails or is cancelled (for example, a prefetched item that is never shown), nothing it produced is applied.

Code in the body runs during composition, before Compose knows whether the result will be used. A network call or analytics event in the body can fire many times per second, or for UI that never appeared. Effect handlers wait until the composition is applied, and then run once per entry into the composition (or once per key change, or once per successful recomposition for `SideEffect`).

### Effects are remembered observers

Almost every effect is built the same way: an object implementing `RememberObserver` is stored with `remember(keys)`. The runtime calls:

| Callback | When |
| --- | --- |
| `onRemembered()` | After the composition that created the object is applied |
| `onForgotten()` | After a composition is applied in which the object is no longer remembered: the call site left, or the keys changed and a new object replaced it |
| `onAbandoned()` | Instead of `onRemembered`, if the composition that created the object was discarded |

From that, each effect follows directly:

| Effect | Built as | On enter | On key change | On leave |
| --- | --- | --- | --- | --- |
| `LaunchedEffect(keys) { }` | `remember(keys) { LaunchedEffectImpl }` | Launch coroutine | Cancel old coroutine, launch new | Cancel coroutine |
| `DisposableEffect(keys) { onDispose { } }` | `remember(keys) { DisposableEffectImpl }` | Run setup block | Run old `onDispose`, run setup again | Run `onDispose` |
| `SideEffect { }` | Recorded on the composer each time it composes | Runs | Runs after every successful recomposition of its scope | Nothing |
| `SideEffect(keys) { }` (Compose 1.12) | Keyed one-shot effect | Runs | Runs again only when keys change | Nothing |
| `rememberCoroutineScope()` | `remember { scope holder }` | Scope created | No keys | Scope cancelled |
| `produceState(initial, keys) { }` | `remember { mutableStateOf }` plus `LaunchedEffect(keys)` | Launch producer | Restart producer, state kept | Cancel producer, run `awaitDispose` cleanup |
| `rememberUpdatedState(value)` | `remember { mutableStateOf(value) }.apply { this.value = value }` | Holds value | Updates the value, no restart | Forgotten |

```mermaid
stateDiagram-v2
  [*] --> Composing: call site composed
  Composing --> Abandoned: composition discarded
  Composing --> Active: composition applied, onRemembered
  Active --> Active: recomposed, same keys
  Active --> Restarting: keys changed
  Restarting --> Active: old disposed or cancelled, new started
  Active --> Disposed: call site left, onForgotten
  Abandoned --> [*]
  Disposed --> [*]
```

### Keys decide restarts

Keys are compared with `equals`, exactly like `remember` keys. The rule to remember: **every value the effect uses must either be a key or be read through `rememberUpdatedState`**.

- If changing the value should restart the effect (a new user id means a new subscription), make it a key.
- If the effect is long-lived and should keep running but always use the latest value (a timeout that calls the latest `onTimeout`), wrap the value with `rememberUpdatedState` and do not key on it.
- A constant key (`Unit`, `true`) means "run once per entry into the composition". It is correct for setup that genuinely depends on nothing, and suspicious otherwise. The official docs compare `LaunchedEffect(true)` to `while (true)`.

`LaunchedEffect` and `DisposableEffect` with no keys at all do not compile: the no-key overloads exist only to report an error that forces you to choose.

### Where `LaunchedEffect` coroutines run

The coroutine is launched in the composition's effect coroutine context, supplied by the `Recomposer`. On Android that means the main thread (Compose's `AndroidUiDispatcher`) with a `MonotonicFrameClock` in the context. Two consequences:

- Code in a `LaunchedEffect` runs on the main thread unless you switch dispatchers. Do blocking work with `withContext(Dispatchers.IO)`, or better, call a suspending repository function that already does.
- Frame-based APIs work inside it: `withFrameNanos`, `Animatable.animateTo`, `LazyListState.animateScrollToItem` all need the frame clock, which is why they work in `LaunchedEffect` and in `rememberCoroutineScope()` scopes but fail in a `viewModelScope` coroutine.

The coroutine starts **dispatched**: `onRemembered` launches it, and its body begins after the current apply has finished, not synchronously inside it.

### Ordering within a frame

```mermaid
sequenceDiagram
  participant RC as Recomposer
  participant C as Composition
  participant RO as RememberObservers
  participant D as Main dispatcher
  RC->>C: compose invalid scopes in a snapshot
  C->>RC: changes recorded, snapshot applied
  RC->>C: apply changes to the node tree
  C->>RO: dispose removed effects, in reverse order
  C->>RO: set up DisposableEffects, launch LaunchedEffects
  C->>RO: run SideEffects
  RO->>D: LaunchedEffect bodies run later, when dispatched
  D->>D: layout and draw for the frame
```

What you can rely on:

- Effects run on the main thread after the composition's changes have been applied to the UI tree.
- Disposal happens before setup in the same apply, and disposals run in reverse order of composition, so an inner effect is torn down before an outer one, like nested `try`/`finally`.
- `DisposableEffect` setups and `LaunchedEffect` launches share one queue and run in composition order (the order in which the effect calls were reached).
- `SideEffect` blocks run after all of those callbacks, also in composition order. The `SideEffect` documentation states this.
- A `LaunchedEffect` body starts later, when the main dispatcher runs it.

So in one apply a `SideEffect` runs after the `DisposableEffect` setups but before any `LaunchedEffect` body. Moving code from one kind of effect to another (for example into the new keyed `SideEffect`) therefore changes when it runs relative to its neighbours, and the Compose 1.12 announcement warns to be careful with `LaunchedEffect`s that must start after the current frame. If two effects depend on each other's order, merge them into one effect instead of relying on the queue.

### `SideEffect` and keyed `SideEffect`

`SideEffect { }` publishes Compose state to non-Compose code after every successful recomposition of its scope: set a property on an analytics SDK, update a non-Compose controller, sync a view's property. It has no coroutine and no cleanup, so it is the cheapest effect. It runs after every recomposition, so the work must be cheap and idempotent.

Compose 1.12 added keyed overloads, `SideEffect(key1, key2) { }`, which fire only when the keys change (and on first composition). They fill a long-standing gap: "run this when the screen or id changes" used to be written as `LaunchedEffect(key) { }` with an unused coroutine or `DisposableEffect(key) { ...; onDispose { } }` with an empty dispose. The release announcement describes `SideEffect` as up to 90% faster than `LaunchedEffect` and about 20% faster than `DisposableEffect` for this use, because it creates no coroutine and no disposable handle.

### `rememberCoroutineScope`

`rememberCoroutineScope()` returns a `CoroutineScope` bound to the call site: it uses the composition's effect context (main thread plus frame clock), and it is cancelled when the call site leaves the composition. It is for **event handlers**: code that must start a coroutine in response to a click, swipe or callback, such as showing a snackbar, scrolling a list, or animating a drawer.

It must not be used to launch work from the composable body. `scope.launch { }` in the body launches a new coroutine on every recomposition, during composition, before Compose knows if the composition will be applied.

### `rememberUpdatedState`

A long-running effect captures values when it starts. If a parent passes a new lambda later and the effect is not keyed on it, the effect keeps calling the old one. `rememberUpdatedState(value)` returns a `State` that is updated on every recomposition with the latest value, without restarting anything. The effect reads `currentValue` at the moment it needs it.

### `produceState`

`produceState(initialValue, keys) { }` turns a non-Compose source into Compose state. It remembers a `MutableState`, launches the producer block in a `LaunchedEffect` keyed on `keys`, and gives the block a `ProduceStateScope` where `value = ...` writes the state. For callback-based sources, `awaitDispose { }` suspends until the effect leaves and then runs cleanup. The returned state conflates: rapid writes may be seen only as the last one.

### Lifecycle-aware effects

Composition lifetime and Android lifecycle are different. A composable can stay in the composition while its activity is stopped (covered by another activity, or while the app is in the background). Work that should run only while the screen is visible needs the lifecycle, not just the composition.

`lifecycle-runtime-compose` provides:

| API | Behaviour |
| --- | --- |
| `LifecycleEventEffect(event) { }` | Runs the block each time the given `Lifecycle.Event` is dispatched. Cannot observe `ON_DESTROY`, because the composition is disposed before that event |
| `LifecycleStartEffect(keys) { ...; onStopOrDispose { } }` | Runs the block on `ON_START` (and when keys change while started); cleanup runs on `ON_STOP` or when the effect leaves. The cleanup block is required |
| `LifecycleResumeEffect(keys) { ...; onPauseOrDispose { } }` | Same for `ON_RESUME` and `ON_PAUSE` |
| `collectAsStateWithLifecycle()` | Collects a flow only while at least `STARTED` |
| `lifecycle.currentStateAsState()` | The current lifecycle state as Compose state |
| `dropUnlessResumed { }` | Wraps a click handler so it is ignored unless the lifecycle is `RESUMED`, which prevents double navigation during transitions |

The lifecycle comes from `LocalLifecycleOwner`, which the hosting activity, fragment or navigation entry provides. Inside Navigation Compose and Navigation 3 each destination has its own lifecycle owner, so a screen in the back stack is `CREATED` while another screen is on top.

For the retention lifecycle added in Compose 1.10 there is also `RetainedEffect`, which behaves like `DisposableEffect` but follows `retain` semantics: its cleanup runs when the value is retired, not on a configuration change.

```mermaid
flowchart TD
  Q["What does the effect need?"] --> A{"Suspend functions or a coroutine?"}
  A -->|"yes, tied to composition"| LE["LaunchedEffect with keys"]
  A -->|"yes, started from a click"| RCS["rememberCoroutineScope"]
  A -->|"no"| B{"Cleanup needed?"}
  B -->|"yes"| C{"Visible only, start to stop?"}
  C -->|"yes"| LSE["LifecycleStartEffect or LifecycleResumeEffect"]
  C -->|"no, whole time in composition"| DE["DisposableEffect"]
  B -->|"no"| E{"Every recomposition or on key change?"}
  E -->|"every"| SE["SideEffect"]
  E -->|"on key change"| KSE["SideEffect with keys"]
  Q --> P{"Turning a source into State?"}
  P -->|"Flow"| CSL["collectAsStateWithLifecycle"]
  P -->|"callback or suspend"| PS["produceState"]
```

## Code examples

### `LaunchedEffect` keyed on what it uses

```kotlin
@Composable
fun UserProfile(userId: String, repository: ProfileRepository) {
    var profile by remember { mutableStateOf<ProfileUi?>(null) }

    // Restart when userId changes: the old load is cancelled, a new one starts.
    // repository is a key too: a different repository means a different source.
    LaunchedEffect(userId, repository) {
        profile = null
        profile = repository.loadProfile(userId)   // suspend, main-safe
    }

    profile?.let { ProfileContent(it) } ?: CircularProgressIndicator()
}
```

In production the loading belongs in a ViewModel keyed by the navigation argument; this shape is fine for a self-contained component, and it shows the rule: every captured value that should restart the effect is a key.

### Timeout with the latest callback

```kotlin
@Composable
fun SessionTimeout(
    timeoutMs: Long,
    onTimeout: () -> Unit,           // the parent may pass a new lambda on each recomposition
) {
    // Always call the most recent onTimeout without restarting the timer.
    val currentOnTimeout by rememberUpdatedState(onTimeout)

    // Restart only when the duration changes.
    LaunchedEffect(timeoutMs) {
        delay(timeoutMs)
        currentOnTimeout()
    }
}
```

Without `rememberUpdatedState`, the effect would call the `onTimeout` captured on first composition. Keying on `onTimeout` instead would restart the timer every time the parent recomposed with a new lambda, so the timeout might never fire.

### One-off events from a ViewModel

```kotlin
sealed interface CheckoutEvent {
    data class ShowError(val message: String) : CheckoutEvent
    data class OrderPlaced(val orderId: String) : CheckoutEvent
}

@Composable
fun CheckoutRoute(
    viewModel: CheckoutViewModel,
    snackbarHostState: SnackbarHostState,
    onOrderPlaced: (String) -> Unit,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnOrderPlaced by rememberUpdatedState(onOrderPlaced)

    LaunchedEffect(viewModel, lifecycleOwner) {
        // Collect only while visible, so events are not handled for a screen in the back stack.
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            viewModel.events.collect { event ->
                when (event) {
                    // showSnackbar suspends until dismissed: launch it, or it blocks the next event.
                    is CheckoutEvent.ShowError -> launch { snackbarHostState.showSnackbar(event.message) }
                    is CheckoutEvent.OrderPlaced -> currentOnOrderPlaced(event.orderId)
                }
            }
        }
    }

    val state by viewModel.uiState.collectAsStateWithLifecycle()
    CheckoutScreen(state = state, onPlaceOrder = viewModel::placeOrder)
}
```

`viewModel.events` is a `Channel`-backed flow (`receiveAsFlow()`), so events wait in the buffer while nobody collects, and each one is handled at most once even if the collector stops and restarts. Many teams prefer to model such outcomes as state that the UI consumes and acknowledges; the architecture section discusses the trade-off. Either way, the effect is the bridge, and the decision logic stays in the ViewModel.

### `DisposableEffect` for a listener that must be removed

```kotlin
@Composable
fun BatteryLevelIndicator(onLevelChanged: (Int) -> Unit) {
    val context = LocalContext.current
    val currentOnLevelChanged by rememberUpdatedState(onLevelChanged)

    DisposableEffect(context) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                if (level >= 0) currentOnLevelChanged(level)
            }
        }
        ContextCompat.registerReceiver(
            context,
            receiver,
            IntentFilter(Intent.ACTION_BATTERY_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        onDispose { context.unregisterReceiver(receiver) }
    }
}
```

The context is the key: if the composable moves to a different window or activity, the receiver is re-registered against the right one. The callback is read through `rememberUpdatedState`, so a new lambda from the parent does not cause re-registration.

### Visible-only work with lifecycle effects

```kotlin
@Composable
fun LiveLocationMap(locationClient: LocationClient, onLocation: (LatLng) -> Unit) {
    val currentOnLocation by rememberUpdatedState(onLocation)

    // Start on ON_START, stop on ON_STOP or when leaving the composition.
    // In the background the composable stays composed, but GPS is released.
    LifecycleStartEffect(locationClient) {
        val subscription = locationClient.requestUpdates(intervalMs = 5_000) { location ->
            currentOnLocation(location)
        }
        onStopOrDispose { subscription.cancel() }
    }
}

@Composable
fun ScreenAnalytics(screenName: String, analytics: Analytics) {
    // Fires every time the screen becomes resumed, including when returning from another screen.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        analytics.logScreenView(screenName)
    }
}
```

Compare with `DisposableEffect`: it would keep GPS running while the app is in the background, because the composition is still alive. The lifecycle effects are the declarative form of registering a `LifecycleEventObserver` in a `DisposableEffect`.

### `SideEffect`, plain and keyed

```kotlin
@Composable
fun AnalyticsUserProperties(user: UserUi, analytics: Analytics) {
    // Runs after every successful recomposition: keep the SDK in sync with current state.
    // Cheap and idempotent, so running it often is harmless.
    SideEffect {
        analytics.setUserProperty("plan", user.plan.name)
    }
}

@Composable
fun ProductScreenTracking(productId: String, source: String, analytics: Analytics) {
    // Compose 1.12: runs on first composition and when productId or source changes,
    // without a coroutine (LaunchedEffect) or an empty onDispose (DisposableEffect).
    SideEffect(productId, source) {
        analytics.logProductView(productId, source)
    }
}
```

On Compose versions before 1.12 the second example is written `LaunchedEffect(productId, source) { analytics.logProductView(productId, source) }`. When migrating, check that nothing depended on the old effect running after its neighbours.

### `rememberCoroutineScope` for event handlers

```kotlin
@Composable
fun FeedScreen(items: List<FeedItemUi>, onRefresh: suspend () -> Unit) {
    val listState = rememberLazyListState()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    var isRefreshing by remember { mutableStateOf(false) }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        floatingActionButton = {
            FloatingActionButton(onClick = {
                // Event handler: launching here is correct. The animation needs the
                // frame clock, which this scope's context provides.
                scope.launch { listState.animateScrollToItem(0) }
            }) { Icon(Icons.Default.KeyboardArrowUp, contentDescription = "Back to top") }
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = isRefreshing,
            onRefresh = {
                scope.launch {
                    isRefreshing = true
                    val failed = try {
                        onRefresh()
                        false
                    } catch (e: CancellationException) {
                        throw e                     // never swallow cancellation
                    } catch (e: Exception) {
                        true
                    } finally {
                        isRefreshing = false
                    }
                    // Suspends until dismissed, so show it after the spinner is gone.
                    if (failed) snackbarHostState.showSnackbar("Refresh failed")
                }
            },
            modifier = Modifier.padding(padding),
        ) {
            LazyColumn(state = listState) {
                items(items, key = { it.id }) { FeedRow(it) }
            }
        }
    }
}
```

The scope is cancelled when `FeedScreen` leaves the composition, so an in-flight scroll animation or snackbar does not outlive the screen. A refresh whose result matters beyond the screen (writing to the database) should run in the ViewModel's scope instead.

### `produceState` over a callback API

```kotlin
@Composable
fun rememberNetworkAvailable(connectivity: ConnectivityManager): State<Boolean> =
    produceState(initialValue = connectivity.isCurrentlyConnected(), connectivity) {
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { value = true }
            override fun onLost(network: Network) { value = false } // no default network is left
        }
        connectivity.registerDefaultNetworkCallback(callback)
        // Suspends until the effect leaves the composition or the key changes.
        awaitDispose { connectivity.unregisterNetworkCallback(callback) }
    }

private fun ConnectivityManager.isCurrentlyConnected(): Boolean =
    getNetworkCapabilities(activeNetwork)
        ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
```

Writing `value` from the callback thread is safe because it is snapshot state. For app-wide connectivity the better design is a repository exposing a `StateFlow`, collected with `collectAsStateWithLifecycle()`; `produceState` suits small, self-contained components.

## Pitfalls and interview traps

> [!TRAP]
> **"Launching a coroutine in the composable body is fine if it is cheap."** `scope.launch { }` or `viewModel.load()` in the body runs on every recomposition, during composition, possibly for a composition that is discarded. Put it in `LaunchedEffect` with the right keys, or better, trigger the load in the ViewModel (in `init`, or lazily when its state flow is first collected).

> [!TRAP]
> **"`LaunchedEffect(Unit)` runs once, so it is always safe."** It runs once per entry into the composition, and it captures parameter values from that first composition. If it uses a parameter that can change, it keeps using the old value. Either key on the parameter or read it through `rememberUpdatedState`.

> [!TRAP]
> **"Key the effect on the whole UI state."** `LaunchedEffect(uiState) { }` restarts, cancelling the running coroutine, on every emission. Key on the specific value that should restart it, such as `uiState.selectedId`, and read the rest through `rememberUpdatedState` or `snapshotFlow`.

> [!TRAP]
> **"Navigate when `state.isSuccess` becomes true."** `LaunchedEffect(state.isSuccess) { if (state.isSuccess) navigate() }` navigates again whenever the screen re-enters the composition with the same state, for example after pressing back from the next screen or after a configuration change. Either consume the event (tell the ViewModel it was handled so the state resets) or deliver it as a one-shot event, and collect it only while `STARTED`.

> [!TRAP]
> **"Register listeners in `remember`."** `remember { manager.addListener(...) }` registers once but never unregisters, and the registration happens during composition. Use `DisposableEffect` (or a lifecycle effect) so `onDispose` removes it.

> [!TRAP]
> **"`DisposableEffect` is how you pause work in the background."** A composable stays in the composition when its activity is stopped. `DisposableEffect` cleanup runs only when the composable leaves, not on `ON_STOP`. For visible-only work use `LifecycleStartEffect` or `LifecycleResumeEffect`, or `repeatOnLifecycle` inside a `LaunchedEffect`.

> [!TRAP]
> **"Use `LifecycleEventEffect(ON_DESTROY)` for cleanup."** It cannot see `ON_DESTROY`: the composition is disposed before that event. Use the dispose path of `DisposableEffect` or `LifecycleStartEffect`.

> [!TRAP]
> **"Catch exceptions in a `LaunchedEffect` with `catch (e: Exception)`."** That also catches the `CancellationException` thrown when the effect is cancelled by a key change or by leaving the composition. Swallowing it lets the coroutine keep running code after it should have stopped. Rethrow `CancellationException`, or catch narrower types.

> [!WARNING]
> **Effects that write state they read loop.** A `SideEffect` that writes a new value to a state object the same scope reads causes another recomposition, which runs the effect again, possibly every frame. A `LaunchedEffect` does the same if it writes the state it is keyed on. Effects should write to the outside world, or to state the effect itself does not trigger on.

> [!WARNING]
> **Heavy work in `SideEffect` runs on every recomposition.** If the scope recomposes 60 times a second during an animation, so does the effect. Keep plain `SideEffect` trivial, and use the keyed form (Compose 1.12) or `LaunchedEffect(key)` for anything that should happen only when something changes.

> [!TRAP]
> **"A `viewModelScope` coroutine can animate the list."** Frame-based APIs (`animateScrollToItem`, `Animatable.animateTo`, `withFrameNanos`) need a `MonotonicFrameClock` in the coroutine context, which composition-bound scopes have and `viewModelScope` does not. Send an event or state to the UI and animate from `LaunchedEffect` or `rememberCoroutineScope`.

## Interview questions

### Q1. What is a side effect in Compose, and why can't composables perform them directly?

A side effect is any change visible outside the composable's own UI output: network calls, analytics, navigation, registering listeners, writing to non-Compose objects. Composables must not perform them directly because composition is not a reliable place to run code once. A composable may run on every recomposition, be skipped, run in an order chosen by the runtime, be paused and resumed (pausable composition in lazy prefetch), or have its composition discarded entirely.

Effect handlers run after the composition has been applied, on the main thread, and are tied to the call site's lifetime in the composition. Most have keys that control when they restart. So the rule is: composable bodies compute UI from state; effects connect that UI to the outside world.

### Q2. How does `LaunchedEffect` work internally?

It is a remembered object. `LaunchedEffect(keys, block)` calls `remember(keys) { LaunchedEffectImpl(context, block) }`. The object implements `RememberObserver`. In `onRemembered`, after the composition is applied, it launches `block` in a coroutine scope built from the composition's effect context (on Android, the main-thread UI dispatcher plus a frame clock). In `onForgotten` it cancels the job. In `onAbandoned` (the composition was discarded) it never launched, so there is nothing to cancel.

When a key changes, `remember` produces a new object. In the same apply, the old object is forgotten (cancelling its coroutine) and the new one is remembered (launching a fresh coroutine). When the call site leaves the composition, the object is forgotten and the coroutine cancelled.

> [!SENIOR]
> Saying "it is just a `RememberObserver` stored in the slot table" lets you derive every other effect on the spot: `DisposableEffect` runs a block in `onRemembered` and its `onDispose` in `onForgotten`; `rememberCoroutineScope` cancels its scope in `onForgotten`; `produceState` is `remember { mutableStateOf }` plus `LaunchedEffect`.

### Q3. What do the keys of an effect do, and how do you choose them?

Keys are compared with `equals` on each recomposition. If any key changed, the effect is disposed (or cancelled) and started again with the new values. If none changed, the running effect continues untouched.

Choose keys from the values the effect uses: every value whose change should restart the effect is a key. Values that should not restart a long-running effect but must be current when used (usually callbacks) go through `rememberUpdatedState`. A constant key such as `Unit` means "once per entry into the composition" and is only right when the effect truly depends on nothing that changes. Keying on large or frequently changing objects (a whole UI state, a new lambda each time) restarts the effect far more often than intended.

### Q4. When do you use `rememberUpdatedState`?

When a long-lived effect needs the latest value of something without restarting. The classic case is a callback parameter used inside a `LaunchedEffect` that should outlive recompositions: a timeout, a polling loop, a listener registered in `DisposableEffect`.

```kotlin
val currentOnTimeout by rememberUpdatedState(onTimeout)
LaunchedEffect(timeoutMs) {
    delay(timeoutMs)
    currentOnTimeout()     // the latest lambda, not the one captured at launch
}
```

Internally it is `remember { mutableStateOf(value) }` with the value assigned on every recomposition. The effect captures the `State` object, which never changes, and reads its current value at the moment it needs it.

### Q5. What is the difference between `LaunchedEffect` and `rememberCoroutineScope`?

`LaunchedEffect` starts a coroutine because of the composition: when a call site enters or its keys change. `rememberCoroutineScope` gives you a scope to start coroutines because of an event: a click, a swipe, a callback. Both run on the composition's effect context (main thread with a frame clock) and both are cancelled when the call site leaves the composition.

The mistake is to mix them up: using `rememberCoroutineScope().launch` in the composable body (that launches on every recomposition) or using `LaunchedEffect` with a counter key to simulate a click handler. Clicks go to `rememberCoroutineScope`; reactions to composition or state go to `LaunchedEffect`.

### Q6. Explain `DisposableEffect` and when it is the right choice.

`DisposableEffect(keys) { setup; onDispose { cleanup } }` runs `setup` when the effect enters the composition or its keys change, and runs `cleanup` when its keys change (before the new setup) or when it leaves. The block must end with `onDispose`, and an empty `onDispose` is a code smell that suggests a different effect.

It is right for non-suspending registrations whose lifetime should match the composable's presence in the composition: a listener on a non-Compose object, a `BroadcastReceiver`, an `OnBackPressedCallback`, a view-system observer. It is the wrong choice when the registration should stop while the screen is not visible, because the composition can stay alive in the background; then use `LifecycleStartEffect` or `LifecycleResumeEffect`.

### Q7. What does `SideEffect` do, and what changed in Compose 1.12?

`SideEffect { }` runs its block after every successful recomposition of its scope, on the main thread. It is for publishing Compose state to code that Compose does not manage: setting a property on an analytics SDK, syncing a value into a non-Compose controller. Because it runs after every recomposition, the work must be cheap and idempotent. It has no keys, no coroutine and no cleanup.

Compose 1.12 added keyed overloads, such as `SideEffect(key1, key2) { }`, which run on first composition and then only when a key changes. That covers "do this once per screen view or per id" without a coroutine or an empty `onDispose`, and the release announcement reports it as much cheaper than `LaunchedEffect` and somewhat cheaper than `DisposableEffect`. `SideEffect` runs after `DisposableEffect` setups and before `LaunchedEffect` bodies, so migrating code into it can change ordering.

### Q8. What is `produceState` and how does it relate to other effects?

`produceState(initialValue, keys) { }` returns a `State<T>` whose value is produced by a coroutine. It is `remember { mutableStateOf(initialValue) }` combined with a `LaunchedEffect(keys)` that runs your block with a `ProduceStateScope`, where you assign `value`. For callback sources, `awaitDispose { }` suspends until the effect ends and then unregisters.

It is a convenient way to turn a callback API, a one-shot suspend call or a non-Flow stream into Compose state inside a component. For screen data from repositories, I prefer a ViewModel exposing a `StateFlow` and `collectAsStateWithLifecycle()`, because that survives configuration changes, does not restart on rotation and keeps business logic testable without Compose.

### Q9. In what order do effects run?

Effects run after the composition's changes are applied to the UI tree, on the main thread. Effects that are leaving are disposed first, in reverse order of composition, so inner effects are cleaned up before outer ones. New `DisposableEffect` and `LaunchedEffect` objects are then started in composition order, and `SideEffect` blocks run after them. `LaunchedEffect` bodies begin later still, when the main dispatcher runs the launched coroutine.

I still avoid relying on order between different effect types, because replacing a `LaunchedEffect` with a keyed `SideEffect` moves the work earlier, which surprises people migrating code. If two effects must happen in a fixed order, I put them in one effect.

### Q10. How do you make an effect run only while the screen is visible?

Use the lifecycle, not the composition. `LifecycleStartEffect(keys) { ...; onStopOrDispose { } }` starts on `ON_START` and cleans up on `ON_STOP` or when the composable leaves; `LifecycleResumeEffect` does the same for resume and pause. For flows, `collectAsStateWithLifecycle()` collects only while `STARTED`, and inside a `LaunchedEffect` you can use `lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) { }`.

The lifecycle owner comes from `LocalLifecycleOwner`. In Navigation Compose and Navigation 3, each destination provides its own owner, so a screen covered by another full-screen destination drops to `CREATED` and then leaves the composition, and its visible-only work stops. Under a dialog destination it stays composed and `STARTED`, but not `RESUMED`.

### Q11. A `LaunchedEffect` keyed on `Unit` calls a lambda parameter after a delay. What can go wrong?

It captures the lambda from the first composition. If the parent later passes a different lambda (because it captured new state, or navigation changed), the effect still calls the old one, which may navigate to a stale route or act on outdated data. Keying on the lambda is not a fix: lambdas can change identity often and the delay would restart each time, possibly never completing.

The fix is `rememberUpdatedState(onTimeout)` and a key that reflects what should restart the delay (for example the timeout duration). This is exactly the splash screen example in the official documentation.

### Q12. How should a composable handle one-off events such as "show a snackbar" or "navigate after success"?

The ViewModel decides that something happened; the UI performs the UI part. There are two accepted shapes. One is modelling the outcome as state (`uiState.userMessage`, `uiState.placedOrderId`) that the UI renders and then acknowledges by calling the ViewModel, which clears it; this survives configuration changes (and process death if it is backed by `SavedStateHandle`) and is easy to test. The other is a one-shot event stream backed by a `Channel`, collected in a `LaunchedEffect` with `repeatOnLifecycle(STARTED)`, which buffers events while the screen is not visible and hands each one to the collector at most once.

What I avoid is a `LaunchedEffect` keyed on a boolean in state with no acknowledgement, because it re-fires when the screen re-enters the composition, and collecting a `SharedFlow` without replay outside `STARTED`, which can drop events.

> [!SENIOR]
> Mention the edge cases each approach handles: an event emitted while the screen is in the background (the channel buffers it, state keeps it), an event during a configuration change (both work if collection uses the lifecycle), and process death (only state backed by `SavedStateHandle` survives). The choice is a team convention; consistency matters more than the shape.

### Q13. Why must you not swallow `CancellationException` in a `LaunchedEffect`?

Because cancellation is how Compose stops the effect when keys change or the composable leaves. Cancellation is cooperative: the coroutine receives a `CancellationException` at its next suspension point. A `catch (e: Exception)` around the work intercepts it, and the code after the `catch` keeps running in a coroutine that is supposed to be dead, for example writing state for a screen that is gone or showing an error for a load that was simply superseded.

Catch specific exceptions (`IOException`, your domain errors), or rethrow `CancellationException` explicitly, and prefer to keep error handling in the repository or ViewModel so effects stay thin.

### Q14. Why do `animateScrollToItem` and `Animatable.animateTo` work in a `LaunchedEffect` but not in `viewModelScope`?

They suspend on frames using `withFrameNanos`, which needs a `MonotonicFrameClock` in the coroutine context. Composition-bound scopes (`LaunchedEffect`, `rememberCoroutineScope`, `produceState`) inherit the composition's effect context, which includes the frame clock that drives Compose rendering. `viewModelScope` uses `Dispatchers.Main.immediate` and has no frame clock, so those calls fail.

Architecturally this is correct anyway: animation is UI logic. The ViewModel exposes state or an event ("scroll to the new message"), and the UI performs the animation in an effect.

### Q15. How would you replace an imperative `onResume` analytics call and a location listener from a Fragment when migrating to Compose?

The analytics call becomes `LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { analytics.logScreenView(name) }`, which fires on every resume, like the fragment did. The location listener becomes `LifecycleStartEffect(locationClient) { val sub = ...; onStopOrDispose { sub.cancel() } }`, which starts on `ON_START`, stops on `ON_STOP`, and also cleans up if the composable leaves the composition.

During a gradual migration, where a `ComposeView` sits inside a fragment, `LocalLifecycleOwner` is the fragment's view lifecycle owner (with the right `ViewCompositionStrategy`), so these effects follow the same lifecycle the old callbacks did. I would verify that with a test that moves the activity through `STARTED` and `CREATED`.

### Q16. How do you test composables that use effects?

Through their observable behaviour with the Compose test rule. Effects run when the test's composition is applied; `LaunchedEffect` coroutines run on the test's effect dispatcher, and `delay` advances with the test's main clock. With `mainClock.autoAdvance = false` you can step time with `advanceTimeBy` and assert, for example, that a timeout callback fired after exactly the configured duration.

The v2 test APIs (`androidx.compose.ui.test.junit4.v2.createComposeRule`, since Compose 1.11) use a standard test dispatcher where the deprecated v1 rule used an unconfined one, which makes effect timing more realistic: launched work does not run until the test lets it, so tests must wait for idle or advance the clock explicitly. For lifecycle effects, provide a `TestLifecycleOwner` through `LocalLifecycleOwner` and move it between states. The testing section covers the details.

### Q17. Review this code. What is wrong and how would you fix it?

```kotlin
@Composable
fun OrderScreen(viewModel: OrderViewModel, orderId: String, onDone: () -> Unit) {
    viewModel.load(orderId)
    val state = viewModel.state.collectAsState().value
    LaunchedEffect(state) {
        if (state.completed) onDone()
    }
    remember { viewModel.tracker.start() }
}
```

Four problems:

1. `viewModel.load(orderId)` in the body runs on every recomposition. Move loading into the ViewModel (triggered by the navigation argument through `SavedStateHandle`), or at minimum `LaunchedEffect(orderId) { viewModel.load(orderId) }`.
2. `collectAsState()` collects even in the background. Use `collectAsStateWithLifecycle()`.
3. `LaunchedEffect(state)` restarts on every emission and fires `onDone` again whenever the screen re-enters the composition with `completed = true`. Key on `state.completed`, call the latest `onDone` via `rememberUpdatedState`, and have the ViewModel record that completion was handled, or deliver completion as a one-shot event.
4. `remember { tracker.start() }` starts work during composition and never stops it. Use `LifecycleStartEffect(viewModel) { tracker.start(); onStopOrDispose { tracker.stop() } }`, or move tracking into the ViewModel.

```kotlin
@Composable
fun OrderRoute(viewModel: OrderViewModel, onDone: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val currentOnDone by rememberUpdatedState(onDone)

    LaunchedEffect(state.completed) {
        if (state.completed) {
            currentOnDone()
            viewModel.onCompletionHandled()
        }
    }
    LifecycleStartEffect(viewModel) {
        viewModel.tracker.start()
        onStopOrDispose { viewModel.tracker.stop() }
    }
    OrderScreen(state = state)
}
```

### Q18. Where is the line between effects in composables and logic in the ViewModel?

Effects are adapters between composition and the world outside it. They belong in the UI when the work is about the UI or the platform: animations, scrolling, focus, snackbars, registering a platform listener whose lifetime is the screen's presence, publishing UI state to an SDK, triggering navigation. They should stay small: start or stop something, forward a value, call a ViewModel function.

Decisions, data loading, retries, validation and anything that must survive configuration changes belong in the ViewModel or below. A useful review heuristic: if an effect contains an `if` about business rules, a repository call, or more than a few lines, it probably wants to be a ViewModel function that the effect calls. That keeps the logic testable with plain unit tests and keeps effect keys simple.

> [!SENIOR]
> In a team setting I would back this with conventions: one route composable per screen that collects state and owns effects, stateless screen composables below it, lint or review rules against `LaunchedEffect(Unit)` and effects keyed on whole state objects, and Compose UI tests for every effect that navigates or shows messages.

## Problem solving

### Problem 1: Inactivity logout

A banking-style screen must call `onTimeout()` after 2 minutes without user interaction. Any touch resets the timer. The parent may pass a new `onTimeout` lambda at any time. Implement it without a ViewModel and explain the effect choice.

#### Solution

The timer is a coroutine that should restart on every interaction, so the interaction is the key. The callback must be current but must not restart the timer, so it goes through `rememberUpdatedState`. Touches are observed without consuming them, so the content still receives them.

```kotlin
@Composable
fun InactivityTimeout(
    timeoutMs: Long = 2 * 60_000L,
    onTimeout: () -> Unit,
    content: @Composable () -> Unit,
) {
    var lastInteraction by remember { mutableLongStateOf(0L) }
    val currentOnTimeout by rememberUpdatedState(onTimeout)

    // Restarts (cancelling the previous delay) on every interaction or duration change.
    LaunchedEffect(lastInteraction, timeoutMs) {
        delay(timeoutMs)
        currentOnTimeout()
    }

    Box(
        Modifier
            .fillMaxSize()
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        // Initial pass: see the event before children, do not consume it.
                        awaitPointerEvent(PointerEventPass.Initial)
                        lastInteraction = System.nanoTime()
                    }
                }
            },
    ) {
        content()
    }
}
```

Why this works: each write to `lastInteraction` changes the effect key, so the old `LaunchedEffect` is cancelled (its `delay` throws `CancellationException`) and a new one starts. Writing a state the effect is keyed on is fine here because the write happens in an input handler, not in the effect itself, so there is no loop.

Trade-offs worth mentioning:

- Every pointer event recomposes `InactivityTimeout` (it reads `lastInteraction` for the key). That is a small scope with no layout work, so it is cheap; if it showed up in a trace, throttle the writes (only update when more than a second has passed).
- The timer runs only while this composable is composed. If the app goes to the background, the activity is stopped but the composition stays, so the timer usually keeps running, but not reliably: `delay` does not advance while the device sleeps, and the system can freeze a background process. For a real security timeout also record `SystemClock.elapsedRealtime()` on pause and check the elapsed time on resume with a `LifecycleResumeEffect`.
- A real banking app also enforces the session timeout on the server; the client timer is a UX convenience.

### Problem 2: Shake to report, only while resumed

Write a `ShakeDetector(onShake: () -> Unit)` composable that listens to the accelerometer only while the screen is resumed, never leaks the listener, and always calls the latest callback.

#### Solution

```kotlin
@Composable
fun ShakeDetector(
    onShake: () -> Unit,
    thresholdG: Float = 2.7f,
    cooldownMs: Long = 1_000,
) {
    val context = LocalContext.current
    val currentOnShake by rememberUpdatedState(onShake)
    val sensorManager = remember(context) { context.getSystemService<SensorManager>() }

    // Register on ON_RESUME, unregister on ON_PAUSE or when leaving the composition.
    LifecycleResumeEffect(sensorManager, thresholdG, cooldownMs) {
        val accelerometer = sensorManager?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        var lastShakeAt = 0L
        val listener = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) {
                val (x, y, z) = event.values
                val gForce = sqrt(x * x + y * y + z * z) / SensorManager.GRAVITY_EARTH
                val now = SystemClock.elapsedRealtime()
                if (gForce > thresholdG && now - lastShakeAt > cooldownMs) {
                    lastShakeAt = now
                    currentOnShake()
                }
            }
            override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
        }
        if (accelerometer != null) {
            sensorManager?.registerListener(listener, accelerometer, SensorManager.SENSOR_DELAY_UI)
        }
        onPauseOrDispose { sensorManager?.unregisterListener(listener) }
    }
}
```

Design choices:

- **`LifecycleResumeEffect`, not `DisposableEffect`.** The sensor should stop when another activity or a dialog-themed activity covers the screen, and when the app goes to the background. `DisposableEffect` would keep it registered for as long as the composable is composed.
- **Keys** are the inputs that change what is registered (the manager and the tuning values). A change re-runs `onPauseOrDispose` and then the setup.
- **`rememberUpdatedState`** keeps the listener registered when the parent passes a new lambda, while still calling the latest one.
- **No state writes.** The composable emits nothing; all work is in the effect, so shaking causes no recomposition until `onShake` changes something.

The listener's callbacks arrive on the main thread by default, so `currentOnShake()` is safe to call into UI code.

### Problem 3: Debounced search inside a reusable component

A design-system `SearchField` must call `onSearch(query)` 300 ms after the user stops typing, cancel pending searches when the text changes, and never call `onSearch` for a query the user has already cleared. There is no ViewModel in the component. Implement it two ways and compare.

#### Solution

Version A uses a `LaunchedEffect` keyed on the text, so each keystroke cancels the previous delay:

```kotlin
@Composable
fun SearchFieldA(onSearch: (String) -> Unit, modifier: Modifier = Modifier) {
    val state = rememberTextFieldState()
    val currentOnSearch by rememberUpdatedState(onSearch)
    val text = state.text.toString()           // read during composition: recomposes per keystroke

    LaunchedEffect(text) {
        if (text.isBlank()) return@LaunchedEffect
        delay(300)
        currentOnSearch(text.trim())
    }
    OutlinedTextField(state = state, modifier = modifier, label = { Text("Search") })
}
```

Version B observes the state with `snapshotFlow` inside one long-lived effect:

```kotlin
@OptIn(FlowPreview::class)
@Composable
fun SearchFieldB(onSearch: (String) -> Unit, modifier: Modifier = Modifier) {
    val state = rememberTextFieldState()
    val currentOnSearch by rememberUpdatedState(onSearch)

    LaunchedEffect(state) {
        snapshotFlow { state.text.toString().trim() }
            .debounce(300)
            .distinctUntilChanged()            // before filter, so clear + same query searches again
            .filter { it.isNotEmpty() }
            .collect { currentOnSearch(it) }
    }
    OutlinedTextField(state = state, modifier = modifier, label = { Text("Search") })
}
```

Comparison:

| | Version A: keyed `LaunchedEffect` | Version B: `snapshotFlow` |
| --- | --- | --- |
| Recomposition per keystroke | Yes, the scope reads the text to compute the key | No, the text is read only inside the flow |
| Coroutines | A new coroutine per keystroke | One coroutine for the component's lifetime |
| Duplicate suppression | Searches again if the user types and deletes a character | `distinctUntilChanged` skips repeated queries |
| Readability | Very simple | Needs flow operators and an opt-in for `debounce` |

Both cancel correctly: in A because the key change cancels the delay, in B because `debounce` drops values that are superseded within the window. I would ship Version B in a shared component because it does no work in composition and handles duplicates, and use Version A in a quick feature screen where clarity matters more. In a full screen the debounce belongs in the ViewModel, as in the state topic's search example.

## Recap

- Composable bodies must be free of side effects: they can run many times, be skipped, be paused or be discarded. Effect handlers run after the composition is applied, on the main thread.
- Effects are `RememberObserver` objects stored with `remember(keys)`: start in `onRemembered`, clean up in `onForgotten`, nothing in `onAbandoned`. Key changes dispose the old effect and start a new one.
- Every value an effect uses is either a key (change restarts it) or read through `rememberUpdatedState` (always current, no restart). Constant keys mean once per entry into the composition.
- `LaunchedEffect` runs a coroutine tied to the call site on the main thread with a frame clock; `rememberCoroutineScope` is for event handlers; never launch from the body.
- `DisposableEffect` pairs registration with cleanup for the composable's whole time in the composition; `LifecycleStartEffect`, `LifecycleResumeEffect` and `collectAsStateWithLifecycle` limit work to when the screen is visible. `LifecycleEventEffect` cannot see `ON_DESTROY`.
- `SideEffect` runs after every successful recomposition; keyed `SideEffect` (Compose 1.12) runs only on key changes and is cheaper than a `LaunchedEffect` or `DisposableEffect` for one-shot work.
- `produceState` turns callbacks or suspend calls into `State`, with `awaitDispose` for cleanup; prefer ViewModel flows for screen data.
- Disposals run before setups, inner before outer; then come new `DisposableEffect` setups, then `SideEffect` blocks, then `LaunchedEffect` bodies. Check this order when migrating to keyed `SideEffect`.
- Classic bugs: stale captured callbacks, effects keyed on whole state objects, navigation re-firing from unacknowledged state, listeners registered in `remember`, swallowed `CancellationException`, frame-based animations in `viewModelScope`.
