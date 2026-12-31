---
title: StateFlow, SharedFlow & Hot Flows
summary: Hot versus cold, how SharedFlow buffers and replays, StateFlow conflation and equality, stateIn and shareIn with SharingStarted, atomic updates, the one-off events debate, and how StateFlow relates to Compose state.
level: advanced
tags: [android, kotlin, coroutines, stateflow, sharedflow, statein, sharein, events]
checked: 2026-12-23
---

## Overview

Type a wrong PIN and a message appears. Type another wrong PIN and nothing happens, so people tap the button again and report that it is broken.

```kotlin
val error = MutableStateFlow<String?>(null)

fun submit(pin: String) {
    if (!vault.accepts(pin)) error.value = "Wrong PIN"
}
```

The unit test passes, because after each attempt `error.value` is "Wrong PIN". The screen collects the flow, and a `StateFlow` does not deliver a value that equals the current one. It answers "what is true now?", and the second mistake changed nothing about that. The page returns to this question under **one-off events**.

A cold `Flow` runs its producer once per collector and stops when the collector stops. **Hot flows** exist **independently** of who is listening: the UI state of a screen, the logged-in user, a stream of push events.

kotlinx.coroutines has two. `SharedFlow` broadcasts values to every active collector, with a configurable replay cache and buffer. `StateFlow` is a specialised `SharedFlow` that always has exactly one current value, skips equal values and gives late collectors the latest value at once. `stateIn` and `shareIn` turn cold flows into hot ones, controlled by a `SharingStarted` policy.

In modern Android the ViewModel exposes a `StateFlow<UiState>` and the UI collects it with lifecycle awareness. Interviewers ask why `WhileSubscribed(5000)`, why `tryEmit` returns `false`, and why `_state.value = _state.value.copy(...)` loses updates under concurrency.

## How it works under the hood

### Hot versus cold

| | Cold `Flow` | `SharedFlow` | `StateFlow` |
| --- | --- | --- | --- |
| Runs without collectors | No | Yes (emitters run regardless) | Yes |
| Values per collector | Full independent run | Values emitted while subscribed, plus replay | Current value, then changes |
| Completes | When the producer finishes | Never (`collect` returns `Nothing`) | Never |
| Initial value | None | Optional, through replay | Required |
| Equal consecutive values | Delivered | Delivered | Skipped |
| Typical Android use | Repository and DAO streams | Event buses, broadcasts | Screen state, app state |

The phrase "hot" refers to the producer's lifetime. A `MutableStateFlow` is a variable whose changes can be observed; the "producer" is whoever writes to it.

### SharedFlow: a ring buffer with subscriber slots

`MutableSharedFlow<T>(replay, extraBufferCapacity, onBufferOverflow)` keeps one internal circular buffer. Conceptually it has two regions:

- the **replay cache**: the last `replay` values, delivered to every new subscriber before live values;
- the **extra buffer**: room for values that have been emitted but not yet delivered to the slowest subscriber.

Each subscriber holds a **slot** that records the index of the next value it needs. The buffer keeps a value until every subscriber has moved past it (and it is no longer needed for replay).

```mermaid
flowchart LR
  E["emit 7"] --> B["buffer: 5 6 7"]
  B --> R["replay cache: last 2 values, 6 and 7"]
  B --> S1["subscriber A at index 5"]
  B --> S2["subscriber B at index 7"]
  S1 -.->|"slowest subscriber keeps 5 in the buffer"| B
```

When an emitter has a value and the buffer is full because a subscriber is slow, `onBufferOverflow` decides:

| Strategy | Effect | When |
| --- | --- | --- |
| `SUSPEND` (default) | `emit` suspends until the slowest subscriber catches up | Every value matters and slow consumers may slow producers |
| `DROP_OLDEST` | Oldest buffered value is dropped, `emit` never suspends | Latest data matters more than history |
| `DROP_LATEST` | The new value is dropped, `emit` never suspends | Rare, for rate limiting |

Using a drop strategy requires `replay` or `extraBufferCapacity` to be positive; the constructor throws `IllegalArgumentException` otherwise.

Two facts follow from the design and appear in interviews:

1. **With no subscribers, values are not buffered for later.** `emit` returns immediately; the value lands only in the replay cache, if `replay > 0`. A `MutableSharedFlow<Event>()` with default arguments loses every event emitted while nobody collects.
2. **`tryEmit` is the non-suspending version, and with the defaults it fails whenever there are subscribers.** With `replay = 0` and `extraBufferCapacity = 0` there is no space to put the value without waiting, so `tryEmit` returns `false`. Give the flow `extraBufferCapacity` (or a drop strategy) if you call `tryEmit` from non-suspending code such as a click listener.

`subscriptionCount: StateFlow<Int>` exposes how many collectors are active, which is what `SharingStarted` uses. `resetReplayCache()` clears the replay values.

### StateFlow: a SharedFlow with rules

A `StateFlow` behaves like `MutableSharedFlow(replay = 1, onBufferOverflow = DROP_OLDEST)` with an initial value, plus three rules:

1. **Always has a value.** `value` is readable synchronously from any thread.
2. **Conflation.** Collectors are not guaranteed to see every value. If the value changes three times while a collector is busy, it gets the latest when it is ready. StateFlow represents state, not a log of changes.
3. **Equality-based distinctness.** Setting a value `equals` to the current one does nothing. Collectors never see two equal consecutive values.

Its implementation is simpler and cheaper than a general `SharedFlow`: a single value and a sequence number guarded by a lock, and per-collector slots that are either idle, waiting, or "pending" (a new value is available). Setting `value` updates the value and marks every slot pending; each collector wakes (resumed outside the lock), reads the current value, and compares it with the last value it delivered. Adding a subscriber is amortised O(1); updating the value is O(N) in the number of active collectors.

Because these rules are built in, the documentation states that applying `flowOn`, `conflate`, `buffer` with `CONFLATED` or `RENDEZVOUS` capacity, `distinctUntilChanged` or `cancellable` to a StateFlow has no effect, and the library flags `distinctUntilChanged()` on a StateFlow at compile time.

```mermaid
sequenceDiagram
    participant W as Writer
    participant SF as StateFlow
    participant C as Collector
    W->>SF: value = Loading
    SF->>C: Loading
    Note over C: collector is busy rendering
    W->>SF: value = Data v1
    W->>SF: value = Data v2
    C->>SF: ready for next
    SF->>C: Data v2, v1 was conflated
    W->>SF: value = Data v2 again
    Note over SF: equal value, nothing delivered
```

### Atomic updates: `update {}` is a CAS loop

`MutableStateFlow.value` is thread safe for single reads and writes, but `state.value = state.value.copy(loading = false)` is a **read, then a write**. Two coroutines on different threads can both read the same old value, and one of their writes is lost.

`update {}` fixes it with compare-and-set:

```kotlin
public inline fun <T> MutableStateFlow<T>.update(function: (T) -> T) {
    while (true) {
        val prevValue = value
        val nextValue = function(prevValue)
        if (compareAndSet(prevValue, nextValue)) return
    }
}
```

If another writer changed the value in between, `compareAndSet` fails and the lambda runs again on the new value. So the lambda **must be pure and fast**: no network calls, no logging that must happen once, no side effects. There are also `getAndUpdate` and `updateAndGet`. `compareAndSet` compares with `equals`, not identity.

### `stateIn` and `shareIn`: making a cold flow hot

```kotlin
fun <T> Flow<T>.stateIn(scope: CoroutineScope, started: SharingStarted, initialValue: T): StateFlow<T>
fun <T> Flow<T>.shareIn(scope: CoroutineScope, started: SharingStarted, replay: Int = 0): SharedFlow<T>
suspend fun <T> Flow<T>.stateIn(scope: CoroutineScope): StateFlow<T>   // waits for the first value
```

Both launch **one** coroutine in `scope` that collects the upstream and writes into an internal `MutableStateFlow` or `MutableSharedFlow`. Every downstream collector reads from that hot flow, so the upstream runs once however many collectors there are. When does the sharing coroutine run? That is `SharingStarted`:

| Policy | Starts upstream | Stops upstream | Use |
| --- | --- | --- | --- |
| `Eagerly` | Immediately | Never (until the scope ends) | Data that must be warm before the UI asks |
| `Lazily` | On the first subscriber | Never | Expensive to start, cheap to keep |
| `WhileSubscribed(stopTimeoutMillis, replayExpirationMillis)` | On the first subscriber | `stopTimeoutMillis` after the last subscriber leaves | Screen state in ViewModels |

`SharingStarted` is an interface: its `command(subscriptionCount)` returns a `Flow<SharingCommand>` (`START`, `STOP`, `STOP_AND_RESET_REPLAY_CACHE`), so you can write custom policies, for example one that also stops when the app goes to the background.

```mermaid
stateDiagram-v2
    state "No subscribers, upstream idle" as Idle
    state "Collecting upstream" as Active
    state "Last subscriber left, timer running" as Grace
    Idle --> Active: first subscriber
    Active --> Grace: subscriber count drops to 0
    Grace --> Active: new subscriber within timeout
    Grace --> Idle: timeout expires, upstream cancelled
```

### Why `WhileSubscribed(5_000)`

A ViewModel outlives configuration changes; its collectors do not. On rotation, the old Activity stops collecting and the new one starts a few hundred milliseconds later. With `WhileSubscribed(0)` the upstream would be cancelled and restarted on every rotation: Room queries re-run, location updates unregister and register again, a network-backed flow refetches.

A 5 second grace period rides out configuration changes and short interruptions (a permission dialog, a quick app switch), while still stopping the upstream when the user really leaves: after the app has been in the background for five seconds, collectors with `repeatOnLifecycle(STARTED)` have stopped, the timer expires, and location or database observation stops. The number is a judgement call, not a platform constant; 5 seconds is the value Google's guidance and samples use.

`replayExpirationMillis` (default `Long.MAX_VALUE`) controls what the next subscriber sees after a stop. With the default, the last state stays in the `StateFlow` and appears instantly when the user returns, then the restarted upstream refreshes it. Set it to 0 to reset to `initialValue`, if stale state would be misleading (for example a stale "online" indicator).

### What happens to errors in `stateIn`

The sharing coroutine is a child of `scope`. If the upstream throws, that coroutine fails. In `viewModelScope` (which uses a `SupervisorJob`) the exception goes to the thread's uncaught exception handler and **crashes the app**; in a scope whose handler swallows it, the `StateFlow` silently stops updating. Always handle errors in the cold part of the chain, before `stateIn`, by mapping them to UI state with `catch`.

### One-off events: the debate

"Show a snackbar", "navigate to details", "play a sound" happen once. Three ways to model them, each with a known flaw:

| Approach | Delivery when no collector | Duplicate risk | Loss risk |
| --- | --- | --- | --- |
| `MutableSharedFlow<Event>()` (replay 0) | Lost | None | High: lost during rotation or in background |
| `Channel<Event>(BUFFERED).receiveAsFlow()` | Buffered until collected | None for a single collector | Small: a received event can be dropped if the collector is cancelled before it handles it |
| Event as state, then "consumed" | Kept in state | Possible if the consume call is forgotten | None |

Google's current guidance (the "UI events" page in the architecture docs) is that ViewModel events should usually **become state**: the ViewModel sets `userMessage = "Saved"` in the UI state, the UI shows the snackbar and calls `onMessageShown()`, which clears it. That survives rotation, can be put in `SavedStateHandle` to survive process death, is testable as plain state, and is not lost when nobody is collecting.

A `Channel` is still common and defensible for navigation-style events, as long as the UI collects with `repeatOnLifecycle` on `Dispatchers.Main.immediate` (what `lifecycleScope` uses), which closes most of the window where an element has been received but not yet handled. A `SharedFlow` with replay 0 for events is the option to argue against.

### MutableStateFlow versus Compose `State`

Both hold observable state, and both skip equal values by default (`mutableStateOf` uses `structuralEqualityPolicy`). They come from different systems:

| | `MutableStateFlow` | Compose `mutableStateOf` |
| --- | --- | --- |
| Part of | kotlinx.coroutines, platform independent | Compose runtime snapshot system |
| Observation | Explicit `collect`, a coroutine per collector | Automatic read tracking in composition, layout, draw |
| Thread model | Writes from any thread, CAS updates with `update` | Writes from any thread within snapshots, applied atomically |
| Operators | Full Flow operator set | `derivedStateOf`, `snapshotFlow` to bridge to Flow |
| Lifecycle | Needs `collectAsStateWithLifecycle` in UI | Part of composition |

The common architecture keeps `StateFlow` in the ViewModel (testable without Compose, combinable with repository flows) and converts at the edge with `collectAsStateWithLifecycle()`. Holding `mutableStateOf` directly in a ViewModel works and some teams prefer it for simple screens, but it ties the ViewModel to the Compose runtime and loses Flow operators. `snapshotFlow { }` converts the other way, for example to observe a `LazyListState` scroll position as a Flow.

### Exposing read-only state

The classic pattern is a private mutable property and a public read-only view:

```kotlin
private val _state = MutableStateFlow(UiState())
val state: StateFlow<UiState> = _state.asStateFlow()
```

Kotlin 2.4 makes explicit backing fields stable, which removes the second name:

```kotlin
val state: StateFlow<UiState>
    field = MutableStateFlow(UiState())     // inside the class, state smart casts to MutableStateFlow
```

`asStateFlow()` wraps the flow in a read-only object, so outside code cannot cast it back to `MutableStateFlow`. With an explicit backing field (and with `val state: StateFlow<UiState> = _state`), the object outside sees **is** the mutable flow, and a cast would succeed. That only matters against hostile code, but it is worth knowing.

### New in kotlinx.coroutines 1.11

`SharedFlow.asFlow()` (experimental) returns a plain `Flow` view that hides hot-flow semantics, useful when an API should not promise "never completes". `StateFlow.collectLatest` gained an overload returning `Nothing`, so the compiler flags code after it as unreachable. `StateFlow.onSubscription` now returns a `StateFlow`, matching the `SharedFlow` version.

## Code examples

### A ViewModel exposing one StateFlow

```kotlin
data class CartUiState(
    val items: List<CartItem> = emptyList(),
    val isCheckingOut: Boolean = false,
    val userMessage: String? = null,          // a one-off message modelled as state
)

class CartViewModel(
    private val cart: CartRepository,
) : ViewModel() {

    private val transient = MutableStateFlow(TransientState())   // UI-only flags

    val uiState: StateFlow<CartUiState> =
        combine(
            cart.observeItems().catch {          // on the source only: after combine it would end the whole state
                transient.update { it.copy(message = "Could not load cart") }
                emit(emptyList())
            },
            transient,
        ) { items, t ->
            CartUiState(items = items, isCheckingOut = t.checkingOut, userMessage = t.message)
        }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), CartUiState())

    fun checkout() {
        if (transient.value.checkingOut) return
        transient.update { it.copy(checkingOut = true) }
        viewModelScope.launch {
            val message = try {
                cart.checkout()                  // sends an idempotency key saved before the first try
                "Order placed"
            } catch (e: CancellationException) {
                throw e
            } catch (e: OrderRejectedException) { // the server said no
                "Checkout failed"
            } catch (e: Exception) {             // timeout, offline, 5xx: the order may exist
                "Still confirming your order"
            }
            transient.update { it.copy(checkingOut = false, message = message) }
        }
    }

    fun onMessageShown() = transient.update { it.copy(message = null) }

    private data class TransientState(val checkingOut: Boolean = false, val message: String? = null)
}
```

Note the `checkout` guard reads `value` and then writes: two quick taps on the main thread are serialised, so it is safe here, but code that can be called from several threads should use `getAndUpdate` and check the previous value instead.

### Consuming it in Compose and in Views

```kotlin
@Composable
fun CartRoute(viewModel: CartViewModel = viewModel()) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()   // collects only while STARTED
    val snackbar = remember { SnackbarHostState() }

    state.userMessage?.let { message ->
        LaunchedEffect(message) {
            snackbar.showSnackbar(message)
            viewModel.onMessageShown()                // consume: the message becomes null
        }
    }
    CartScreen(state, snackbar, onCheckout = viewModel::checkout)
}

// In a Fragment
viewLifecycleOwner.lifecycleScope.launch {
    viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
        viewModel.uiState.collect { render(it) }       // cancelled in onStop, restarted in onStart
    }
}
```

### An app-wide hot flow with `shareIn`

```kotlin
class SessionRepository(
    private val authApi: AuthApi,
    private val tokenStore: TokenStore,
    appScope: CoroutineScope,                      // an application-lifetime scope, injected
) {
    /** One upstream for the whole app, replaying the latest session to late subscribers. */
    val session: SharedFlow<Session?> =
        tokenStore.observeToken()                  // cold DataStore flow
            .distinctUntilChanged()
            .map { token -> token?.let { authApi.session(it) } }   // null only if the server rejects the token
            .retryWhen { _, attempt ->             // offline or 5xx is not "signed out": wait and try again
                delay(1_000L shl attempt.coerceAtMost(5).toInt())
                true
            }
            .shareIn(appScope, SharingStarted.Lazily, replay = 1)
}
```

`shareIn` with `replay = 1` behaves like a `StateFlow` without an initial value and without equality conflation. If every consumer wants "the current session", `stateIn` with an explicit initial `Loading` state is simpler (an initial `null` would look like "signed out"). Do not turn a failed call into `null` with `catch`: one offline start would sign the user out, and the completed upstream would never recover.

### An event channel for navigation

```kotlin
sealed interface CheckoutEffect {
    data class OpenOrder(val orderId: String) : CheckoutEffect
    data object ShowPaymentSheet : CheckoutEffect
}

class CheckoutViewModel : ViewModel() {
    private val effects = Channel<CheckoutEffect>(Channel.BUFFERED)
    val effectFlow: Flow<CheckoutEffect> = effects.receiveAsFlow()   // each effect to one collector

    fun onOrderPlaced(id: String) {
        viewModelScope.launch { effects.send(CheckoutEffect.OpenOrder(id)) }
    }
}

// UI: collect only while STARTED, and on Main.immediate so a received effect is handled
// in the same dispatch, with almost no gap in which cancellation could drop it.
LaunchedEffect(viewModel, lifecycleOwner) {
    lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
        withContext(Dispatchers.Main.immediate) {
            viewModel.effectFlow.collect { effect ->
                when (effect) {
                    is CheckoutEffect.OpenOrder -> navController.navigate(OrderRoute(effect.orderId))
                    CheckoutEffect.ShowPaymentSheet -> showSheet = true
                }
            }
        }
    }
}
```

The channel buffers effects sent while the UI is stopped (for example during rotation), and each effect is received by one collector.

### A SharedFlow configured for `tryEmit`

```kotlin
class AnalyticsBus {
    // Non-suspending emit from click listeners: needs buffer space, drops oldest if a consumer stalls.
    private val events = MutableSharedFlow<AnalyticsEvent>(
        extraBufferCapacity = 64,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    val stream: SharedFlow<AnalyticsEvent> = events.asSharedFlow()

    fun track(event: AnalyticsEvent) {
        val accepted = events.tryEmit(event)      // true: buffered or no subscribers
        check(accepted)                            // with DROP_OLDEST it never returns false
    }
}
```

With the default constructor, `tryEmit` would return `false` as soon as one subscriber is collecting, and those events would be silently lost by code that ignores the return value.

### A custom `SharingStarted` that respects app foreground

```kotlin
/** Like WhileSubscribed, but also stops when the whole app goes to the background. */
class WhileSubscribedAndForeground(
    private val appInForeground: StateFlow<Boolean>,   // from ProcessLifecycleOwner
    private val stopTimeoutMillis: Long = 5_000,
) : SharingStarted {
    @OptIn(ExperimentalCoroutinesApi::class)
    override fun command(subscriptionCount: StateFlow<Int>): Flow<SharingCommand> =
        combine(subscriptionCount, appInForeground) { count, fg -> count > 0 && fg }
            .transformLatest { active ->
                if (active) {
                    emit(SharingCommand.START)
                } else {
                    delay(stopTimeoutMillis)          // cancelled if we become active again
                    emit(SharingCommand.STOP)
                }
            }
            .dropWhile { it != SharingCommand.START }  // do not emit STOP before the first START
            .distinctUntilChanged()
}
```

### Testing a `stateIn` flow (brief)

```kotlin
@Test
fun `ui state reflects repository`() = runTest {
    val repo = FakeCartRepository()
    val vm = CartViewModel(repo)

    // WhileSubscribed needs a subscriber, or the upstream never runs.
    // Main is an UnconfinedTestDispatcher (JUnit rule), so updates arrive without runCurrent().
    backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.uiState.collect() }

    repo.emit(listOf(CartItem("A")))
    assertEquals(listOf(CartItem("A")), vm.uiState.value.items)
}
```

Turbine's `test {}` is the alternative and also asserts on intermediate values. Remember that StateFlow conflates, so a test that expects every intermediate state can be flaky with a standard dispatcher; assert on the final state or use Turbine with care. The testing section covers this fully.

## Pitfalls and interview traps

> [!TRAP]
> **"`_state.value = _state.value.copy(x = 1)` is atomic because StateFlow is thread safe."** Each read and each write is atomic, but the read-modify-write sequence is not. Concurrent updates lose writes. Use `_state.update { it.copy(x = 1) }`, which retries with compare-and-set.

> [!TRAP]
> **"I emitted the same object after mutating it, but the UI did not update."** StateFlow compares with `equals`. If you mutate a list inside the current state and set the same instance again, the new value equals the old one (it is the same object) and nothing is emitted. State must be immutable: build a new list or a new data class with `copy`.

> [!TRAP]
> **"Every value I set on a StateFlow reaches the collector."** StateFlow is conflated. A collector that is busy sees only the latest value. Do not use StateFlow as an event log or to count occurrences; use a `SharedFlow` or a `Channel` if every value matters.

> [!TRAP]
> **"`MutableSharedFlow<Event>()` buffers events until someone collects."** With the defaults, events emitted with no subscribers are dropped, and `tryEmit` returns `false` whenever there is a subscriber. Configure `replay` or `extraBufferCapacity`, or use a `Channel` for single-consumer events.

> [!WARNING]
> An exception in the upstream of `stateIn(viewModelScope, ...)` crashes the app, because the sharing coroutine's failure goes to the uncaught exception handler. Put `catch` before `stateIn` and turn errors into state.

> [!TRAP]
> **"`stateIn` in a function is fine."** A `fun state() = repo.flow.stateIn(viewModelScope, ...)` called from the UI creates a new sharing coroutine and a new StateFlow on every call (and on every recomposition if called from a composable). Create hot flows once, in a property.

> [!TRAP]
> **"`SharingStarted.Eagerly` is the safest choice."** It keeps the upstream running for the whole scope lifetime, including while the app is in the background: location, sensors and database observers never stop. Use `WhileSubscribed` for screen state, and `Eagerly` only for small app-level state that must always be warm.

> [!WARNING]
> `WhileSubscribed` with `repeatOnLifecycle` or `collectAsStateWithLifecycle` is what actually stops work in the background. Collecting with `lifecycleScope.launch { flow.collect {} }` keeps one subscriber alive while the activity is stopped, so the upstream never stops.

> [!TRAP]
> **"`update {}` runs my lambda once."** Under contention it can run several times. Network calls, analytics or ID generation inside it produce duplicates. Compute side effects outside and keep the lambda a pure function of the old state.

## Interview questions

### Q1. What is the difference between a hot and a cold flow?

A cold flow runs its producer when collected and once per collector. It has no existence apart from collection: no collectors, no work. A hot flow is active independently of collectors; values are produced whether or not anyone listens, and collectors observe the stream from the point they subscribe, plus any replay.

In kotlinx.coroutines, `flow {}` and the operators on it are cold, while `SharedFlow`, `StateFlow` and `Channel` are hot. You convert cold to hot with `shareIn` or `stateIn`, which start one collection of the upstream in a scope and share its values.

The design consequence: repositories expose cold flows (cheap, nothing runs unless needed, each consumer controls its lifetime), and the ViewModel converts them into one hot `StateFlow` that several UI collectors and configuration changes can share without restarting the upstream.

### Q2. What are the defining properties of StateFlow?

It always has a value, readable synchronously through `value`. It is conflated: slow collectors get the latest value, not every value. It is distinct: setting a value equal to the current one (by `equals`) does nothing, so collectors never see two equal consecutive values. New collectors immediately get the current value. It never completes.

Under the hood it behaves exactly like a `SharedFlow` with replay 1, drop-oldest overflow and `distinctUntilChanged` applied, but it has its own allocation-free implementation (a value and a sequence number under a lock, plus lightweight collector slots), which makes it cheaper than a general `SharedFlow`.

Those properties make it a model of state, not of events. Use it for "what the screen should show now". Do not use it for "this happened three times".

### Q3. How do you configure a SharedFlow, and what do `replay`, `extraBufferCapacity` and `onBufferOverflow` do?

`replay` is how many recent values a new subscriber receives on subscription. `extraBufferCapacity` is additional buffer space, beyond replay, for values emitted but not yet consumed by slow subscribers. Together they make up the buffer. `onBufferOverflow` decides what happens when the buffer is full: `SUSPEND` the emitter (default), `DROP_OLDEST`, or `DROP_LATEST`; the drop strategies require a non-zero buffer.

Examples: an event bus where emitters must never block gets `extraBufferCapacity = 64, onBufferOverflow = DROP_OLDEST`. A "latest value without an initial value" stream gets `replay = 1`. A flow where slow consumers should slow producers keeps `SUSPEND`.

The default `MutableSharedFlow()` has replay 0 and no buffer: values emitted with no subscribers are dropped, and with subscribers, `emit` waits until all of them have received the value.

### Q4. Why does `tryEmit` return false?

`tryEmit` emits without suspending. It returns `false` when the value cannot be accepted without suspension, which happens when the buffer is full and the overflow strategy is `SUSPEND`.

With the default configuration (`replay = 0`, `extraBufferCapacity = 0`, `SUSPEND`) there is no buffer at all, so as soon as one subscriber is active, `tryEmit` always returns `false`. With no subscribers it returns `true` and the value is simply dropped. Code that calls `tryEmit` from a click listener and ignores the result loses every event.

The fix is to give the flow buffer capacity, and usually `DROP_OLDEST` so `tryEmit` never fails, or to call the suspending `emit` from a coroutine.

### Q5. Why does StateFlow skip some values, and when is that a problem?

Two reasons. Conflation: a collector that is still processing a value does not queue the newer ones; when it is ready, it reads the current value. And distinctness: a value `equals` to the previous is never delivered.

That is exactly right for state. The UI only needs to render the current state, and rendering intermediate states that are already obsolete is wasted work.

It is a problem when the stream is really a sequence of events: "item added" twice must not become once, a progress counter that a test expects to step through every value, or emitting the same `Error` object twice to show the same message twice. In those cases model the event in state with a unique ID, or use a `SharedFlow` or `Channel`.

### Q6. How does `MutableStateFlow.update {}` work, and why use it?

It is a compare-and-set loop: read the current value, compute the new value with your lambda, and set it only if the current value still equals what was read. If another thread changed it in between, the loop retries with the fresh value.

It exists because `state.value = state.value.copy(...)` is a read followed by a write: two concurrent updates can both read the same old value and one change is lost. This is a real bug when updates come from several coroutines on `Dispatchers.Default` or `IO`.

The lambda can run more than once under contention, so it must be pure and fast. `getAndUpdate` returns the previous value, which is useful for guards ("start checkout only if not already checking out") without a lock.

> [!SENIOR]
> A senior answer mentions that on a single-threaded dispatcher (all updates on Main) the race cannot happen, so `update` is cheap insurance rather than a necessity there, and that the team convention should be "always `update`" so the code stays correct when someone later moves work to a background dispatcher.

### Q7. What do `stateIn` and `shareIn` do internally?

They launch one coroutine in the given scope that collects the upstream cold flow and writes each value into an internal `MutableStateFlow` (for `stateIn`) or `MutableSharedFlow` (for `shareIn`, with the given replay). They return the read-only hot flow. Downstream collectors subscribe to that hot flow, so the upstream runs once for any number of collectors.

When the sharing coroutine starts and stops is decided by `SharingStarted`, which watches `subscriptionCount`. The upstream's lifetime is bounded by the scope: when `viewModelScope` is cancelled in `onCleared`, sharing stops.

There is also a suspending `stateIn(scope)` with no initial value. It starts eagerly and suspends until the first value arrives, which is useful in a repository where a sensible initial value does not exist.

### Q8. Explain the `SharingStarted` policies and why `WhileSubscribed(5000)` is the common choice.

`Eagerly` starts the upstream immediately and never stops it until the scope is cancelled. `Lazily` starts it on the first subscriber and never stops it. `WhileSubscribed(stopTimeoutMillis, replayExpirationMillis)` starts on the first subscriber and stops `stopTimeoutMillis` after the last one leaves.

For screen state in a ViewModel, `WhileSubscribed` is right because the upstream (Room observation, location updates, a polling loop) should stop when nobody is looking. The timeout exists for configuration changes: during rotation the old UI unsubscribes and the new one subscribes a moment later. With a 5 second timeout the upstream keeps running through that gap instead of being cancelled and restarted. When the app goes to the background, lifecycle-aware collectors stop, the timer runs out and the upstream stops.

`replayExpirationMillis` decides whether the last value survives a stop. By default it does, so a returning user sees the last state instantly while the upstream refreshes.

### Q9. What happens if the upstream of `stateIn` throws?

The sharing coroutine fails with that exception. Because it was launched in the scope you passed, the exception follows that scope's rules: in `viewModelScope`, which has a `SupervisorJob`, a failing child does not cancel the scope but the exception is unhandled, so it reaches the thread's uncaught exception handler and crashes the app. The `StateFlow` keeps its last value and never updates again.

The fix is to handle errors in the cold part of the chain: `catch { emit(UiState.Error(...)) }` before `stateIn`, or map results with a `Result` type. If the error is recoverable, add `retryWhen` with backoff before the `catch`.

### Q10. How should a ViewModel send one-off events such as navigation or a snackbar?

There are three options and I pick based on the event.

My default is to model it as state: the UI state has `userMessage: String?`; the UI shows it and calls `onMessageShown()`, which clears it. It survives rotation, can be saved for process death, cannot be lost and is easy to test. This is what Google's architecture guidance recommends.

For navigation that must not repeat, a `Channel(BUFFERED)` exposed with `receiveAsFlow()` is a reasonable choice. It buffers while the UI is stopped and delivers each event to one collector. The UI must collect it with `repeatOnLifecycle` on `Main.immediate`, which closes most of the window in which a received event can be lost.

I avoid `SharedFlow` with replay 0 for events, because anything emitted during rotation or in the background is silently dropped, and replay greater than 0 replays old events to new collectors.

> [!SENIOR]
> The senior framing: "events" are often state in disguise. "Navigate to the order screen" is really "the order was placed", which is state the screen can react to. Pushing logic into state makes the ViewModel a pure reducer, which is easier to test and to restore after process death.

### Q11. What is the difference between `asStateFlow()` and simply upcasting to `StateFlow`?

Both give callers a read-only type. `val state: StateFlow<T> = _state` returns the same object typed as `StateFlow`; a caller can cast it back to `MutableStateFlow` and write to it. `asStateFlow()` wraps it in a read-only implementation, so the cast fails.

Kotlin 2.4's explicit backing fields (`val state: StateFlow<T>` with `field = MutableStateFlow(...)`) remove the `_state` duplicate property, and inside the class the property smart casts to the mutable type. Like the plain upcast, the outside sees the actual mutable object.

In practice the cast-back risk only matters for a public SDK API. Inside an app, the explicit backing field reads cleanly; in a library, wrap with `asStateFlow()`.

### Q12. When would you use `shareIn` rather than `stateIn`?

`stateIn` when consumers need a current value: screen state, the current user, settings. It requires an initial value (or the suspending variant), conflates, and skips equal values.

`shareIn` when values are events or when equal consecutive values are meaningful: a stream of incoming messages from a WebSocket that several features consume, location updates where every fix matters, or a "latest value but no meaningful initial value" stream with `replay = 1`. It does not conflate (with `SUSPEND` overflow), so slow collectors can slow the upstream.

A common production case is an app-level WebSocket: one `callbackFlow` connection shared with `shareIn(appScope, WhileSubscribed(...), replay = 0)`, so the socket opens when the first feature listens and closes when the last stops.

### Q13. How does StateFlow compare with LiveData?

Both are observable holders of a current value. LiveData is lifecycle-aware by itself: it delivers only to observers in STARTED or RESUMED and removes them at DESTROYED. It dispatches on the main thread, and `postValue` from a background thread coalesces values.

StateFlow is platform-independent and not lifecycle-aware; the UI adds that with `repeatOnLifecycle` or `collectAsStateWithLifecycle`. It requires an initial value, skips equal values (LiveData does not), works with the full Flow operator set, and can be used in plain Kotlin modules, KMP code and unit tests without Android.

For new code, StateFlow is the default. LiveData still appears in older View code and in interviews because of its sticky-event behaviour: a new observer receives the last value, which is the same reason it is a poor event carrier.

### Q14. Should a ViewModel hold a `MutableStateFlow` or Compose `mutableStateOf`?

Either works; I default to `StateFlow`. It keeps the ViewModel free of the Compose runtime, so it is usable from Views, testable as plain coroutines, and composable with repository flows using `combine`, `map` and `stateIn`. The UI converts once with `collectAsStateWithLifecycle()`.

`mutableStateOf` in a ViewModel is simpler for small screens and avoids the conversion, and Compose reads it with automatic tracking. The costs are coupling to the snapshot system, no Flow operators without `snapshotFlow`, and care around writes from background threads (snapshot writes are thread safe but are applied when the global snapshot advances).

The important thing is consistency within a codebase and a single state object per screen, rather than many separate flows the UI must combine.

### Q15. How do you test hot flows built with `stateIn(WhileSubscribed)`?

The upstream only runs while someone collects, so the test must subscribe. Either collect in `backgroundScope` with an `UnconfinedTestDispatcher` (so the subscription starts eagerly), then drive fakes and assert on `value`; or use Turbine's `test {}` and assert on items with `awaitItem()`.

Because StateFlow conflates, a test that expects every intermediate state (Loading then Success) can miss Loading when the fake returns immediately. Make the fake controllable (a `CompletableDeferred` or a `MutableSharedFlow` the test drives), or assert only on the final state.

`viewModelScope` uses `Dispatchers.Main.immediate`, so tests replace Main with a test dispatcher through a JUnit rule. The testing section has the full setup.

### Q16. You see a screen restarting its Room query on every rotation. How do you diagnose and fix it?

Likely causes, in order: the flow is cold and collected directly by the UI (each new UI instance starts a new collection); `stateIn` is called in a function or in a composable, creating a new StateFlow per call; or `WhileSubscribed(0)` stops the upstream as soon as the old UI unsubscribes.

To confirm, add `onStart { log("start") }` and `onCompletion { log("stop") }` around the upstream and rotate.

The fix is a single `StateFlow` property in the ViewModel built with `stateIn(viewModelScope, WhileSubscribed(5_000), initial)`, collected with lifecycle awareness. The ViewModel survives rotation, the StateFlow is created once, and the 5 second grace period keeps the upstream alive across the gap.

### Q17. Design an app-wide connectivity or session state that many features observe.

One owner, one upstream, one hot flow. A `ConnectivityRepository` in the data layer wraps `ConnectivityManager.registerDefaultNetworkCallback` in a `callbackFlow` that unregisters in `awaitClose`. It converts it with `stateIn(appScope, SharingStarted.WhileSubscribed(5_000), initialValue = currentStatus())`, where `appScope` is an injected application-lifetime scope with a `SupervisorJob`.

Features inject the repository and read `status: StateFlow<Status>`; each feature's ViewModel combines it into its own UI state. The callback is registered once, only while some feature is listening, and the current status is synchronously available.

> [!SENIOR]
> Points that lift the answer: inject `appScope` instead of using `GlobalScope` so tests can cancel it; seed the initial value synchronously so `combine` downstream never stalls; debounce flapping network changes before they reach UI; and add a custom `SharingStarted` if the callback is expensive and should stop as soon as the app is in the background. Also say who owns it in a modular app: a `core:data` module, with an interface in an API module so features do not depend on the implementation.

### Q18. What changed for hot flows in kotlinx.coroutines 1.11?

Three small but useful additions. `SharedFlow.asFlow()`, experimental, returns a `Flow` view that hides that it is hot, which helps APIs that should not promise "never completes" or expose `replayCache`. `StateFlow.collectLatest` has an overload returning `Nothing`, so code written after it is flagged as unreachable, a common bug since StateFlow never completes. `StateFlow.onSubscription` now returns a `StateFlow`, matching the `SharedFlow` overload, so you do not lose `value` after adding it.

The release also fixed a `SharedFlow` bug where a subscriber and an emitter cancelled at the same time could leave it in an invalid state. The broader 1.11 changes (dispatcher as a context key deprecated, lint on passing a `Job` to builders) are covered in the dispatcher and structured concurrency topics.

## Problem solving

### Problem 1: Lost updates under concurrency

A download manager updates progress for many files from `Dispatchers.IO`. The UI sometimes shows a finished file as still downloading. Find the bug and fix it.

```kotlin
class Downloads(private val scope: CoroutineScope, private val api: Api) {
    private val _state = MutableStateFlow<Map<String, Int>>(emptyMap())
    val state: StateFlow<Map<String, Int>> = _state

    fun start(ids: List<String>) {
        ids.forEach { id ->
            scope.launch(Dispatchers.IO) {
                api.download(id) { percent ->
                    _state.value = _state.value + (id to percent)
                }
            }
        }
    }
}
```

#### Solution

The read-modify-write `_state.value = _state.value + (id to percent)` races. Two downloads on different IO threads read the same old map, each adds its own entry, and the second write overwrites the first, so one file's latest progress (possibly its 100%) disappears.

```kotlin
class Downloads(private val scope: CoroutineScope, private val api: Api) {
    val state: StateFlow<Map<String, Int>>
        field = MutableStateFlow(emptyMap())              // Kotlin 2.4 explicit backing field

    fun start(ids: List<String>) {
        ids.forEach { id ->
            scope.launch(Dispatchers.IO) {
                api.download(id) { percent ->
                    state.update { current -> current + (id to percent) }   // CAS retry loop
                }
            }
        }
    }
}
```

`update` retries until its compare-and-set succeeds, so no write is lost. The lambda is pure (it builds a new map), so retrying it is safe.

Trade-off: with hundreds of files updating many times a second, copying a map on every update and retrying under contention costs CPU, and the UI cannot render that fast anyway. Throttle updates per file (only when the percentage changes by at least 1), or confine all state writes to one coroutine that receives progress through a `Channel` (the actor pattern from the channels topic), which removes contention entirely.

### Problem 2: Build `stateIn` behaviour by hand

Without using `stateIn`, write a function that shares a cold flow as a `StateFlow`: start collecting on the first subscriber, stop 5 seconds after the last one leaves, and keep the last value. Explain what the library adds beyond your version.

#### Solution

```kotlin
@OptIn(ExperimentalCoroutinesApi::class)
fun <T> Flow<T>.shareAsState(scope: CoroutineScope, initial: T, stopTimeoutMs: Long = 5_000): StateFlow<T> {
    val state = MutableStateFlow(initial)
    val upstream = this

    scope.launch {
        state.subscriptionCount
            .map { it > 0 }
            .distinctUntilChanged()
            .transformLatest { hasSubscribers ->
                if (hasSubscribers) {
                    emit(true)
                } else {
                    delay(stopTimeoutMs)        // cancelled if a subscriber comes back
                    emit(false)
                }
            }
            .distinctUntilChanged()
            .collectLatest { active ->
                if (active) upstream.collect { state.value = it }   // cancelled when active turns false
            }
    }
    return state.asStateFlow()
}
```

`subscriptionCount` drives the logic. `transformLatest` turns "zero subscribers" into a delayed stop that is cancelled if someone subscribes again. `collectLatest` collects the upstream while active and cancels that collection when the command switches to inactive. The last value stays in `state` across stops.

What the library adds: the `SharingStarted` abstraction with `replayExpirationMillis` and custom policies; fusion with upstream `flowOn` and `buffer` to avoid extra channels; the suspending `stateIn` that waits for the first value; careful handling of subscriber races at start; and a single coroutine with less overhead. The hand-written version is a good interview answer because it shows you understand that `WhileSubscribed` is just a function of `subscriptionCount`.

### Problem 3: Choose the right hot flow

For each requirement, choose `StateFlow`, `SharedFlow` (with configuration) or `Channel`, and justify: (a) the current list of cart items shown on two screens; (b) chat messages arriving on a socket consumed by the chat screen and a notification badge; (c) "navigate to login" after a 401 from any request; (d) analytics events from click listeners that must never block.

#### Solution

| Case | Choice | Why |
| --- | --- | --- |
| a | `StateFlow` from `stateIn` | It is state; conflation and distinctness are wanted; both screens see the current list immediately |
| b | `SharedFlow` from `shareIn(appScope, WhileSubscribed(5_000), replay = 0)`, or `replay = 1` if the badge needs the last message | Every message matters and has several consumers; StateFlow would drop equal messages and conflate bursts. Save messages to the database first: with no subscriber, replay 0 loses them |
| c | `Channel(BUFFERED)` exposed via `receiveAsFlow()`, collected by the top-level UI, or session state that becomes `LoggedOut` | Must go to one consumer, not repeat, and survive the UI being stopped; best of all as state |
| d | `MutableSharedFlow(extraBufferCapacity = 64, onBufferOverflow = DROP_OLDEST)` with `tryEmit` | Non-suspending emit from listeners; losing the oldest events under backpressure is acceptable; never blocks the main thread |

The common thread: state goes in `StateFlow`; broadcasts to many consumers go in `SharedFlow`; work items for exactly one consumer go in a `Channel`.

## Recap

- Hot flows exist independently of collectors; `SharedFlow` broadcasts, `StateFlow` holds a current value, neither ever completes.
- `SharedFlow` is a ring buffer of replay plus extra capacity with per-subscriber slots; default config drops values with no subscribers and makes `tryEmit` fail with subscribers.
- `StateFlow` = always a value, conflated, distinct by `equals`; state must be immutable or updates are invisible.
- `update {}` is a compare-and-set retry loop; keep its lambda pure. Plain `value = value.copy()` loses writes under concurrency.
- `stateIn` and `shareIn` run one collector of the upstream in a scope; `SharingStarted` decides when, from `subscriptionCount`.
- `WhileSubscribed(5_000)` survives configuration changes and stops work in the background; `replayExpirationMillis` decides whether stale state is kept.
- Catch errors before `stateIn`; an upstream exception in `viewModelScope` crashes the app.
- One-off events: prefer modelling them as state; a buffered `Channel` with `receiveAsFlow` is acceptable for navigation; avoid replay-0 `SharedFlow`.
- Keep `StateFlow` in the ViewModel and convert with `collectAsStateWithLifecycle`; Kotlin 2.4 explicit backing fields replace the `_state` pattern.
- 1.11 added `SharedFlow.asFlow()`, a `Nothing`-returning `StateFlow.collectLatest` and a `StateFlow`-returning `onSubscription`.
