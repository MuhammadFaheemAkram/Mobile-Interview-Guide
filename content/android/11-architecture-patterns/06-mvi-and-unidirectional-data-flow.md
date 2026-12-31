---
title: MVI & Unidirectional Data Flow
summary: Unidirectional data flow from first principles, MVI as intents, a pure reducer, immutable state and side effects, one-off events done safely, Orbit, Mavericks, Circuit and Molecule, testing reducers, and an honest MVVM versus MVI comparison for Compose apps.
level: senior
tags: [android, kotlin, architecture, mvi, udf, compose, state-management, stateflow, testing]
checked: 2026-12-23
---

## Overview

Support forwards a screenshot: twelve flights in a list, and above them the words "No flights found". Nobody on the team can reproduce it.

```kotlin
fun search(day: LocalDate) = viewModelScope.launch {
    message.value = null
    loading.value = true
    flights.value = api.search(day)
    if (flights.value.isEmpty()) message.value = "No flights found"
    loading.value = false
}
```

The traveller tapped 14 May, then quickly 15 May. Both searches ran. The first found nothing and set the message, after the second had already cleared it. Then the second delivered twelve flights. Three separate flows allowed a screen that makes no sense. With one state object that holds either a list or "nothing found", both cannot be on screen together. What to do with the older search is a separate decision, and this page covers it too.

**Unidirectional data flow (UDF)** is one rule: state flows down, events flow up. A state holder (usually a ViewModel) owns the screen state and exposes it as a read-only stream. The UI renders it and sends user events back up. There is exactly one place where state changes.

**MVI (Model, View, Intent)** is a stricter form of UDF borrowed from Cycle.js, Redux and the Elm architecture. It adds three conventions:

1. Every user action and external signal is an **intent** (a value of a sealed type), sent through one entry point.
2. State changes happen in a **reducer**: a pure function `(State, Change) -> State`.
3. Work that is not a state change (network calls, navigation, analytics) is a **side effect**, handled outside the reducer.

Google's own guidance is UDF, not MVI by name: a ViewModel exposing one `StateFlow<UiState>` and functions like `onRefresh()` is UDF. Interviewers want to hear **why** a single immutable state and a pure reducer matter. Then they probe the hard parts: one-off events, concurrency between intents, giant state classes and when MVI is ceremony.

> [!NOTE]
> MVVM, UI state modelling basics and the history of MVP are in **MVC, MVP & MVVM**. StateFlow and Channel mechanics are in **StateFlow, SharedFlow & Hot Flows** and **Channels, Select & Producers**. Layering is in **Clean Architecture & Modern App Architecture**.

## How it works under the hood

### The UDF loop

```mermaid
flowchart LR
  UI["UI: Composable or View"] -->|"intent / event"| VM["State holder: ViewModel"]
  VM -->|"calls"| D["Domain and data layers"]
  D -->|"results as Flow or suspend return"| VM
  VM -->|"reduce to new immutable state"| S["StateFlow of UiState"]
  S -->|"collect and render"| UI
  VM -.->|"one-off effect"| E["Effect channel: navigate, snackbar"]
  E -.-> UI
```

Three properties make this work:

| Property | What it means | What breaks without it |
| --- | --- | --- |
| Single source of truth | The ViewModel's state is the only authority for the screen | Two flows disagree: list shows items while the empty view is also visible |
| Immutability | Each state is a snapshot; changing it means producing a new one | A list mutated in place is not seen by `StateFlow` (same reference, equal value) or by Compose |
| One-way direction | UI only sends events; only the state holder writes state | Logic leaks into the UI, two writers race, and bugs cannot be reproduced from inputs |

The payoff is that the screen becomes a function: `render(state)`. If you log the sequence of intents and states you can reproduce any bug. That is the original pitch of Redux devtools and "time travel" debugging.

### MVI anatomy

| Part | Typical Kotlin shape | Responsibility |
| --- | --- | --- |
| Intent (also Action, Event) | `sealed interface SearchIntent` | What the user or the system wants. Named in the past or imperative: `QueryChanged`, `RetryClicked` |
| Processor / middleware | `suspend` functions or Flow pipelines in the ViewModel | Turns intents into async work and emits results |
| Result / mutation (optional) | `sealed interface SearchMutation` | The outcome of work: `Loaded(items)`, `Failed(error)` |
| Reducer | `fun reduce(state: S, m: Mutation): S` | Pure: computes the next state. No I/O, no time, no randomness |
| State | `data class SearchState(...)` | Immutable, complete description of the screen |
| Effect (side effect, label, news) | `sealed interface SearchEffect` | One-off outputs that are not state: navigation, haptics, a share sheet |

There are two common shapes.

**Redux-style**: intents go through middleware that performs async work and dispatches results; the reducer only sees results. MVICore (Badoo) and many hand-rolled stores follow this.

**Elm-style**: the reducer receives the intent itself and returns **both** the next state and a list of effects to run: `(State, Intent) -> Pair<State, List<Effect>>`. An effect handler runs those effects and feeds their results back as new intents. This keeps every decision in one pure function and makes the reducer the whole business logic of the screen, which is extremely testable.

```mermaid
sequenceDiagram
  participant UI
  participant Store
  participant Reducer
  participant Handler as EffectHandler
  participant Repo as Repository
  UI->>Store: SearchIntent.QueryChanged q
  Store->>Reducer: reduce state and intent
  Reducer-->>Store: new state loading, effect Search q
  Store-->>UI: emit state loading
  Store->>Handler: run Search q
  Handler->>Repo: search q
  Repo-->>Handler: results
  Handler->>Store: SearchIntent.ResultsArrived
  Store->>Reducer: reduce state and intent
  Reducer-->>Store: new state with results, no effects
  Store-->>UI: emit state content
```

### Why the reducer must be pure

A pure reducer gives you three guarantees:

1. **Determinism**: the same state and input always give the same output, so a test is just `assertEquals(expected, reduce(given, input))`.
2. **Atomicity under contention**: `MutableStateFlow.update {}` is a compare-and-set loop. If two coroutines update at the same moment, the loser re-runs its lambda with the fresh value. That is only safe if the lambda has no side effects, because it can run more than once.
3. **Replayability**: you can rebuild any state from the initial state and the logged inputs.

```kotlin
// Simplified from kotlinx.coroutines: why update {} must be pure
public inline fun <T> MutableStateFlow<T>.update(function: (T) -> T) {
    while (true) {
        val prevValue = value
        val nextValue = function(prevValue)          // may run several times
        if (compareAndSet(prevValue, nextValue)) return
    }
}
```

### Ordering and concurrency of intents

A screen receives intents from several sources at once: taps, text changes, a Flow from the database, a timer. You have to decide whether intents are processed **sequentially** or **concurrently**.

| Strategy | How | Good for | Risk |
| --- | --- | --- | --- |
| Sequential queue | Intents sent to a `Channel`, one coroutine consumes them in order | Strict ordering, simple reasoning, Elm-style stores | A slow intent blocks later ones unless its work is moved to an effect |
| Concurrent, atomic reduce | Each intent launches its own coroutine; state written only via `update {}` | Independent actions (like and bookmark on different items) | Results can arrive out of order: a stale search response overwrites a newer one |
| Latest wins per stream | Intents of one kind go through a Flow with `flatMapLatest` or `collectLatest` | Search as you type, filters | Must be designed per intent type |

Most production stores combine them: reduce synchronously and atomically, run slow work in coroutines, and make cancellation explicit for "latest wins" streams. A common bug is launching a new search coroutine per keystroke without cancelling the previous one, so responses arrive out of order.

### State modelling: one state or many?

MVI pushes towards one `data class` per screen. Two shapes are common:

```kotlin
// Shape A: flat data class with flags (easy copy, allows impossible combinations)
data class FeedState(
    val isLoading: Boolean = false,
    val items: List<Post> = emptyList(),
    val error: String? = null,
)

// Shape B: sealed content plus orthogonal fields (impossible states unrepresentable)
data class FeedState(
    val content: Content = Content.Loading,
    val isRefreshing: Boolean = false,      // can overlap with any content
    val pendingMessage: UserMessage? = null,
) {
    sealed interface Content {
        data object Loading : Content
        data class Loaded(val items: List<Post>) : Content
        data class Failed(val reason: ErrorReason) : Content
    }
}
```

Use sealed types for **mutually exclusive** states and plain fields for **orthogonal** ones (refreshing can overlap with loaded content; a snackbar can show over anything). Shape A is acceptable for small screens, but it allows `isLoading = true` and `error != null` at the same time, and every renderer has to decide what that means.

```mermaid
stateDiagram-v2
  [*] --> Loading
  Loading --> Loaded: results arrived
  Loading --> Failed: error
  Failed --> Loading: retry
  Loaded --> Loaded: refresh succeeded
  Loaded --> Loaded: refresh failed, message shown
```

### One-off events: the hardest part of UDF

Navigation after a successful payment, a snackbar, a haptic tick: these happen once. State is "level-triggered" (the UI always shows the latest value), but these are "edge-triggered". There are three accepted approaches, and Google's UI events guidance prefers the first.

| Approach | Mechanism | Pros | Cons |
| --- | --- | --- | --- |
| Model as state, consume explicitly | `state.pendingMessage`, UI calls `onMessageShown(id)` after showing it | Survives configuration change and, with SavedStateHandle, process death. Testable as state. Never lost | Boilerplate. The UI must remember to acknowledge |
| `Channel(Channel.BUFFERED)` + `receiveAsFlow()` | Buffered queue; each event delivered to exactly one collector | Events wait while the UI is stopped. Simple API | Not saved across process death. Can be lost in a narrow window unless collected on `Dispatchers.Main.immediate`. Multiple collectors split events |
| `MutableSharedFlow(replay = 0)` | Broadcast to current subscribers | Fan-out to several collectors | Events emitted with no collector are dropped silently (for example during rotation) |

> [!SENIOR]
> The senior position is: most "events" are really state. "Navigate to receipt" is "payment state = Completed(receiptId)"; the UI navigates when it sees that state and then tells the ViewModel it has done so. Keep a small effect channel for things that genuinely have no state (haptics, opening a share sheet), collect it on `Main.immediate` within the lifecycle, and accept that it is not durable.

Why `Main.immediate` matters for a Channel: when the producer sends on the main thread and the collector runs on `Dispatchers.Main`, the receiving coroutine can take the element and then be dispatched later. If the lifecycle stops in between, the collector is cancelled after the element left the channel, and it is lost. With `Main.immediate`, the collector resumes inline without a dispatch, which closes that window when producer and consumer are both on the main thread.

### Compose and UDF

Compose is UDF at the language level. A composable is a function of its parameters, state hoisting moves state up, and lambdas carry events up. MVI fits it naturally:

- **Route** composable: gets the ViewModel, collects `state` with `collectAsStateWithLifecycle()`, collects effects, and passes plain values down.
- **Screen** composable: stateless, takes `state` and `onIntent: (Intent) -> Unit`. Previews and screenshot tests call it with fake state.
- **Leaf** composables take only the fields they need, not the whole state, so a change in an unrelated field does not reach them.

Two Compose specifics:

1. **Stability**: a state class containing `List<T>` is treated as unstable unless you use kotlinx immutable collections, a stability configuration file, or rely on strong skipping (the default since Kotlin 2.0.20, which compares unstable parameters by instance identity). Because MVI produces a new state object per change, passing sub-objects that keep their identity across copies gives cheap skipping.
2. **One callback**: `onIntent` is a single lambda. A method reference such as `viewModel::onIntent` is remembered by the Compose compiler (keyed on the receiver), so it does not cause recomposition. Many small lambdas (`onRetry`, `onLike`, `onShare`) are equally valid and some teams prefer them for readability; under strong skipping both are memoised.

### Libraries at a glance

| Library | Origin | Model | Notes |
| --- | --- | --- | --- |
| Orbit MVI | Community (originally Babylon Health) | `OrbitContainerHost` with `intent { reduce { } ; postSideEffect() }` | Light, coroutine-based, KMP support, a test module for state and side-effect assertions |
| Mavericks | Airbnb | `MavericksViewModel<S>`, `setState { copy() }`, `execute` with `Async<T>` | Mature, View-era roots, built-in `Async` loading model, state persistence helpers |
| Circuit | Slack | `Presenter` is a `@Composable` that returns `UiState`; `Ui` renders it; `eventSink` inside the state | Compose runtime used for presentation logic, built-in navigation, KMP |
| Molecule | Cash App | Runs a `@Composable` function to produce a `StateFlow` | Not an architecture, a tool: write presenters with `remember`, `LaunchedEffect` and `collectAsState` |
| Hand-rolled | Your team | 100 to 200 lines: a base store with reduce, intents and effects | No dependency, exactly your conventions, but you own the bugs |

> [!TIP]
> Before choosing a library, check its release activity and KMP and Compose support at the time you adopt it. A small, well-tested hand-rolled base class is often the better long-term choice for a large team, because MVI's core is a few dozen lines.

### Molecule and Circuit: presenters written with the Compose runtime

The Compose **runtime** is a general incremental computation engine, not only a UI toolkit. Molecule and Circuit use it to write presentation logic:

```kotlin
@Composable
fun profilePresenter(events: Flow<ProfileEvent>, repo: ProfileRepository): ProfileState {
    // Remember the flow: a new instance on each recomposition would restart the collection.
    val user by remember(repo) { repo.observeUser() }.collectAsState(initial = null)
    var editing by remember { mutableStateOf(false) }
    LaunchedEffect(events) {
        events.collect { event ->
            when (event) {
                ProfileEvent.EditClicked -> editing = true
                ProfileEvent.CancelClicked -> editing = false
            }
        }
    }
    return ProfileState(user = user, editing = editing)
}
```

This reads like imperative code but behaves like a reducer: whenever an observed value changes, the function re-runs and returns a new state. Combining five flows needs no `combine` with five type parameters. The trade-offs are that the team must understand recomposition semantics in non-UI code, and that state transitions are spread across `remember` blocks rather than being in one reducer you can unit test as a pure function.

### MVVM versus MVI

| Dimension | MVVM with UDF (Google's guidance) | MVI |
| --- | --- | --- |
| Entry points | Public functions: `onRefresh()`, `onLike(id)` | One: `onIntent(intent)` or `process(intent)` |
| State | Often one `StateFlow<UiState>`, sometimes several | One immutable state per screen |
| Transitions | Inside each function with `update { }` | In a reducer, pure and centralised |
| Effects | Ad hoc: state flags, Channel | Explicit effect type, often an effect handler |
| Testing | Call functions, assert state | Reducer tests with no coroutines, plus store tests |
| Ceremony | Low | Medium to high: intent, mutation, effect types |
| Best for | Most screens | Complex screens with many concurrent inputs, forms, editors, players, checkout flows |

The difference is smaller than the debate suggests. MVVM with one `StateFlow<UiState>` and `update {}` **is** UDF. MVI adds a closed set of inputs and a single place for transitions. The value of that grows with the number of inputs and their interactions, not with the number of screens.

## Code examples

### A minimal MVI store with sequential intents and an effect channel

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * A small base class: intents are processed one at a time in arrival order,
 * state changes go through a pure reducer, effects are delivered once.
 */
abstract class MviViewModel<S : Any, I : Any, E : Any>(initialState: S) : ViewModel() {

    private val _state = MutableStateFlow(initialState)
    val state: StateFlow<S> = _state.asStateFlow()

    // BUFFERED: effects queue while the UI is stopped instead of being dropped.
    private val _effects = Channel<E>(Channel.BUFFERED)
    val effects: Flow<E> = _effects.receiveAsFlow()

    private val intents = Channel<I>(Channel.UNLIMITED)

    init {
        viewModelScope.launch {
            // One consumer: intents are handled strictly in order.
            intents.consumeAsFlow().collect { intent -> handle(intent) }
        }
    }

    /** The single entry point from the UI. Never suspends, safe from click handlers. */
    fun onIntent(intent: I) {
        intents.trySend(intent)
    }

    /** Subclasses decide what work an intent triggers. Keep long work off this path. */
    protected abstract suspend fun handle(intent: I)

    /** Atomic state change. The lambda must be pure: it can run more than once. */
    protected fun setState(reducer: S.() -> S) = _state.update(reducer)

    protected val currentState: S get() = _state.value

    protected suspend fun sendEffect(effect: E) = _effects.send(effect)
}
```

`handle` is `suspend`, so a slow network call inside it would block every later intent. For work that should run in parallel or be cancelled by newer input, `handle` launches a child coroutine and returns, as the next example shows.

### A search screen: latest-wins work, pure reducer, effects

```kotlin
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.lifecycle.viewModelScope
import kotlin.coroutines.cancellation.CancellationException

data class SearchState(
    val query: String = "",
    val results: Results = Results.Idle,
) {
    sealed interface Results {
        data object Idle : Results
        data object Loading : Results
        data class Content(val items: List<Product>) : Results
        data object Empty : Results
        data class Error(val retryable: Boolean) : Results
    }
}

sealed interface SearchIntent {
    data class QueryChanged(val query: String) : SearchIntent
    data object RetryClicked : SearchIntent
    data class ProductClicked(val id: String) : SearchIntent
}

sealed interface SearchEffect {
    data class OpenProduct(val id: String) : SearchEffect
}

class SearchViewModel(
    private val repo: ProductRepository,
) : MviViewModel<SearchState, SearchIntent, SearchEffect>(SearchState()) {

    private var searchJob: Job? = null

    override suspend fun handle(intent: SearchIntent) {
        when (intent) {
            is SearchIntent.QueryChanged -> {
                setState { copy(query = intent.query) }
                startSearch(intent.query)
            }
            SearchIntent.RetryClicked -> startSearch(currentState.query)
            is SearchIntent.ProductClicked -> sendEffect(SearchEffect.OpenProduct(intent.id))
        }
    }

    private fun startSearch(query: String) {
        searchJob?.cancel()                       // latest wins: stale responses never land
        if (query.isBlank()) {
            setState { copy(results = SearchState.Results.Idle) }
            return
        }
        searchJob = viewModelScope.launch {
            delay(300)                            // debounce: cancelled by the next keystroke
            setState { copy(results = SearchState.Results.Loading) }
            val outcome = try {
                Result.success(repo.search(query))
            } catch (e: CancellationException) {
                throw e                           // never swallow cancellation
            } catch (e: Exception) {
                Result.failure(e)
            }
            setState { SearchReducer.onResult(this, query, outcome) }
        }
    }
}

/** Pure functions: trivially unit tested, no coroutines needed. */
object SearchReducer {
    fun onResult(state: SearchState, query: String, outcome: Result<List<Product>>): SearchState {
        if (query != state.query) return state    // guard: an old query's result is ignored
        return outcome.fold(
            onSuccess = { items ->
                state.copy(
                    results = if (items.isEmpty()) SearchState.Results.Empty
                    else SearchState.Results.Content(items),
                )
            },
            onFailure = { error ->
                // The repository reports offline, timeouts and 5xx responses as IOException.
                state.copy(results = SearchState.Results.Error(retryable = error is java.io.IOException))
            },
        )
    }
}
```

Two independent defences against stale results: cancelling the previous job, and the reducer ignoring a result whose query no longer matches. The second one protects you if the repository call is not cancellable (a blocking SDK, for example).

### Elm-style: the reducer returns state and effects

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class Next<S, F>(val state: S, val effects: List<F> = emptyList())

/** Everything the screen decides lives here. It is a pure function. */
fun interface Update<S, M, F> {
    fun update(state: S, msg: M): Next<S, F>
}

/** Runs effects and turns their outcomes back into messages. */
fun interface EffectHandler<F, M> {
    suspend fun handle(effect: F, dispatch: (M) -> Unit)
}

class Loop<S, M, F>(
    initial: S,
    private val updater: Update<S, M, F>,
    private val handler: EffectHandler<F, M>,
    private val scope: CoroutineScope,
) {
    private val _state = MutableStateFlow(initial)
    val state: StateFlow<S> = _state.asStateFlow()

    // Called on the main thread only, so reading and writing state here is sequential.
    fun dispatch(msg: M) {
        val next = updater.update(_state.value, msg)
        _state.value = next.state
        next.effects.forEach { effect ->
            scope.launch { handler.handle(effect, ::dispatch) }
        }
    }
}

// Example: a login form.
data class LoginState(
    val email: String = "",
    val password: String = "",
    val submitting: Boolean = false,
    val error: String? = null,
)

sealed interface LoginMsg {
    data class EmailChanged(val value: String) : LoginMsg
    data class PasswordChanged(val value: String) : LoginMsg
    data object SubmitClicked : LoginMsg
    data object LoginSucceeded : LoginMsg
    data class LoginFailed(val message: String) : LoginMsg
}

sealed interface LoginEffect {
    data class Authenticate(val email: String, val password: String) : LoginEffect
    data object GoHome : LoginEffect
}

val loginUpdate = Update<LoginState, LoginMsg, LoginEffect> { state, msg ->
    when (msg) {
        is LoginMsg.EmailChanged -> Next(state.copy(email = msg.value, error = null))
        is LoginMsg.PasswordChanged -> Next(state.copy(password = msg.value, error = null))
        LoginMsg.SubmitClicked ->
            if (state.submitting || state.email.isBlank() || state.password.isBlank()) Next(state)
            else Next(
                state.copy(submitting = true, error = null),
                listOf(LoginEffect.Authenticate(state.email, state.password)),
            )
        LoginMsg.LoginSucceeded -> Next(state.copy(submitting = false), listOf(LoginEffect.GoHome))
        is LoginMsg.LoginFailed -> Next(state.copy(submitting = false, error = msg.message))
    }
}
```

The double-submit guard (`if (state.submitting)`) is a business rule expressed in the pure function, so it is tested without a device, a dispatcher or a mock.

### Compose: route, stateless screen and lifecycle-safe effects

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext

/** Collects one-off effects only while STARTED, on Main.immediate so none are lost in a dispatch gap. */
@Composable
fun <T> ObserveAsEvents(flow: Flow<T>, key: Any? = null, onEvent: (T) -> Unit) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnEvent by rememberUpdatedState(onEvent) // the effect outlives this composition's lambda
    LaunchedEffect(lifecycleOwner.lifecycle, flow, key) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            withContext(Dispatchers.Main.immediate) {
                flow.collect { currentOnEvent(it) }
            }
        }
    }
}

@Composable
fun SearchRoute(
    viewModel: SearchViewModel,
    onOpenProduct: (String) -> Unit,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()

    ObserveAsEvents(viewModel.effects) { effect ->
        when (effect) {
            is SearchEffect.OpenProduct -> onOpenProduct(effect.id)
        }
    }

    SearchScreen(state = state, onIntent = viewModel::onIntent)
}

/** Stateless: previews and screenshot tests call this with any state. */
@Composable
fun SearchScreen(state: SearchState, onIntent: (SearchIntent) -> Unit) {
    SearchBar(query = state.query, onQueryChange = { onIntent(SearchIntent.QueryChanged(it)) })
    when (val results = state.results) {
        SearchState.Results.Idle -> SearchHint()
        SearchState.Results.Loading -> LoadingIndicator()
        SearchState.Results.Empty -> EmptyResults(query = state.query)
        is SearchState.Results.Error -> ErrorView(
            retryable = results.retryable,
            onRetry = { onIntent(SearchIntent.RetryClicked) },
        )
        is SearchState.Results.Content -> ProductList(
            items = results.items,
            onClick = { id -> onIntent(SearchIntent.ProductClicked(id)) },
        )
    }
}
```

`SearchBar`, `ProductList` and the other leaves are ordinary composables; each receives only what it renders, so a change to `results` does not recompose the search bar.

### Events as state: the variant Google recommends

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

data class UserMessage(val id: String = UUID.randomUUID().toString(), val text: String)

data class CheckoutState(
    val placing: Boolean = false,
    val completedOrderId: String? = null,        // "navigate to receipt" as state
    val messages: List<UserMessage> = emptyList(),
)

class CheckoutViewModel(private val orders: OrderRepository) : ViewModel() {
    private val _state = MutableStateFlow(CheckoutState())
    val state: StateFlow<CheckoutState> = _state.asStateFlow()

    fun placeOrder() {
        if (_state.value.placing) return
        _state.update { it.copy(placing = true) }
        viewModelScope.launch {
            orders.place() // sends one saved idempotency key per order, so a retry cannot pay twice
                .onSuccess { id -> _state.update { it.copy(placing = false, completedOrderId = id) } }
                .onFailure {
                    // Built outside update {}: the random id must not be generated in a retried lambda.
                    // After a timeout the outcome is unknown, so do not claim that the payment failed.
                    val message = UserMessage(text = "Order not confirmed yet. Try again to check it.")
                    _state.update { s -> s.copy(placing = false, messages = s.messages + message) }
                }
        }
    }

    /** The UI acknowledges: the event is cleared once handled and survives rotation until then. */
    fun onNavigatedToReceipt() = _state.update { it.copy(completedOrderId = null) }

    fun onMessageShown(id: String) = _state.update { s -> s.copy(messages = s.messages.filterNot { it.id == id }) }
}
```

```kotlin
@Composable
fun CheckoutRoute(vm: CheckoutViewModel, snackbar: SnackbarHostState, onReceipt: (String) -> Unit) {
    val state by vm.state.collectAsStateWithLifecycle()

    state.completedOrderId?.let { id ->
        LaunchedEffect(id) {
            onReceipt(id)
            vm.onNavigatedToReceipt()
        }
    }

    state.messages.firstOrNull()?.let { message ->
        LaunchedEffect(message.id) {
            snackbar.showSnackbar(message.text)   // suspends until dismissed
            vm.onMessageShown(message.id)
        }
    }

    CheckoutScreen(state = state, onPlaceOrder = vm::placeOrder)
}
```

If the user rotates while the snackbar is visible, the `LaunchedEffect` is cancelled before `onMessageShown` runs, so the message is still in state and is shown again after recreation. That is the correct behaviour: it was not acknowledged.

### Orbit MVI

```kotlin
import androidx.lifecycle.ViewModel
import org.orbitmvi.orbit.OrbitContainerHost
import org.orbitmvi.orbit.viewmodel.orbitContainer

data class CartState(val items: List<CartItem> = emptyList(), val total: Money = Money.ZERO)

sealed interface CartSideEffect {
    data class ShowError(val message: String) : CartSideEffect
}

class CartViewModel(
    private val cart: CartRepository,
) : ViewModel(), OrbitContainerHost<CartState, CartState, CartSideEffect> {

    // Orbit 12 names; before it: ContainerHost<State, SideEffect> and container(...).
    override val container = orbitContainer<CartState, CartSideEffect>(CartState()) {
        // onCreate: runs once when the container is first accessed
        cart.observe().collect { items ->
            reduce { state.copy(items = items, total = items.fold(Money.ZERO) { sum, item -> sum + item.price }) }
        }
    }

    fun remove(id: String) = intent {
        runCatching { cart.remove(id) }
            .onFailure { postSideEffect(CartSideEffect.ShowError("Could not remove item")) }
    }
}
```

Orbit gives you `intent {}` (a coroutine per intent), `reduce {}` (atomic, serialised state changes), `postSideEffect()` and a test module. Note `runCatching` here would also catch `CancellationException`; in production code use a helper that rethrows it.

### Molecule: a presenter as a composable inside a ViewModel

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.cash.molecule.RecompositionMode
import app.cash.molecule.launchMolecule
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.receiveAsFlow

class SettingsViewModel(private val prefs: SettingsRepository) : ViewModel() {
    private val events = Channel<SettingsEvent>(Channel.UNLIMITED)
    // One instance: receiveAsFlow() inside the lambda would restart LaunchedEffect(events)
    // on every recomposition and cancel an event that is still being handled.
    private val eventFlow = events.receiveAsFlow()

    // Immediate mode recomposes as soon as an input changes; no frame clock needed.
    val state: StateFlow<SettingsState> = viewModelScope.launchMolecule(RecompositionMode.Immediate) {
        settingsPresenter(eventFlow, prefs)
    }

    fun onEvent(event: SettingsEvent) { events.trySend(event) }
}

@Composable
fun settingsPresenter(events: Flow<SettingsEvent>, prefs: SettingsRepository): SettingsState {
    val settings by remember(prefs) { prefs.observe() }.collectAsState(initial = Settings.Default)
    var confirmingReset by remember { mutableStateOf(false) }

    LaunchedEffect(events) {
        events.collect { event ->
            when (event) {
                is SettingsEvent.ToggleDarkMode -> prefs.setDarkMode(event.enabled)
                SettingsEvent.ResetClicked -> confirmingReset = true
                SettingsEvent.ResetConfirmed -> { prefs.reset(); confirmingReset = false }
                SettingsEvent.ResetCancelled -> confirmingReset = false
            }
        }
    }
    return SettingsState(settings = settings, confirmingReset = confirmingReset)
}
```

Molecule's tests run the presenter function with `moleculeFlow(RecompositionMode.Immediate) { ... }` and assert emitted states with Turbine.

### Testing: pure reducer tests and store tests

```kotlin
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class LoginUpdateTest {
    @Test
    fun `submit with valid fields sets submitting and requests authentication`() {
        val start = LoginState(email = "a@b.c", password = "pw")
        val next = loginUpdate.update(start, LoginMsg.SubmitClicked)
        assertEquals(start.copy(submitting = true), next.state)
        assertEquals(listOf(LoginEffect.Authenticate("a@b.c", "pw")), next.effects)
    }

    @Test
    fun `second submit while submitting is ignored`() {
        val submitting = LoginState(email = "a@b.c", password = "pw", submitting = true)
        val next = loginUpdate.update(submitting, LoginMsg.SubmitClicked)
        assertEquals(Next<LoginState, LoginEffect>(submitting), next)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class SearchViewModelTest {
    @get:Rule val mainRule = MainDispatcherRule()   // sets Dispatchers.Main to a test dispatcher

    @Test
    fun `typing quickly only searches the last query`() = runTest {
        val repo = FakeProductRepository(results = mapOf("ca" to listOf(cat), "car" to listOf(car)))
        val vm = SearchViewModel(repo)

        vm.onIntent(SearchIntent.QueryChanged("ca"))
        advanceTimeBy(100)                            // still inside the debounce window
        vm.onIntent(SearchIntent.QueryChanged("car"))
        advanceUntilIdle()

        assertEquals(
            SearchState(query = "car", results = SearchState.Results.Content(listOf(car))),
            vm.state.value,
        )
        assertEquals(listOf("car"), repo.queries)     // "ca" never hit the repository
    }
}
```

Reducer tests are the bulk of the suite: they run in milliseconds and cover every business rule. Store tests cover wiring, timing (debounce, cancellation) and effects, and use a fake repository rather than mocks.

## Pitfalls and interview traps

> [!TRAP]
> **"MVI means one big state class for the whole app."** No. Redux on the web popularised a global store, but on Android MVI is normally per screen (or per feature flow). App-wide state (session, settings) lives in repositories exposed as Flows, which screens combine into their own state.

> [!TRAP]
> **Using `MutableSharedFlow()` with default parameters for navigation events.** `replay = 0` and no buffer means that with a subscriber `emit` suspends until it has received the value and `tryEmit` returns false. With no active subscriber (during rotation, while in the back stack) `emit` returns at once, `tryEmit` even returns true, and the event is lost. Use state with acknowledgement, or a buffered `Channel` collected on `Main.immediate` within the lifecycle.

> [!TRAP]
> **Side effects inside `update {}` or the reducer.** `MutableStateFlow.update` retries the lambda on contention, so a log call, analytics event or `send` inside it can run twice. Reducers return values; effects are emitted after the state change.

> [!TRAP]
> **`_state.value = _state.value.copy(...)` from several coroutines.** This read-modify-write is not atomic: two concurrent updates can each read the old value and one overwrites the other. Use `update {}`, or confine all writes to one thread or one sequential consumer.

> [!TRAP]
> **Thinking a single state means no out-of-order bugs.** A single state solves inconsistent rendering, not ordering. If a slow search for "ca" returns after a fast one for "car", the state shows the wrong results unless you cancel the previous job or check the query in the reducer.

> [!WARNING]
> **Navigation as state without acknowledgement.** If `completedOrderId` stays in state, returning to the screen (or recreating it) navigates again. Every edge-triggered field in state needs a consume call, or it must be cleared by the transition that triggered it.

> [!TRAP]
> **Storing `Throwable` or Android objects in state.** Exceptions are not data, are not stable for Compose, and cannot be saved. Map them to a domain error type or a message resource ID in the state holder.

> [!WARNING]
> **One state with everything leads to recomposition storms.** Passing the whole `state` to every child composable means every change reaches every child. Pass slices. Under strong skipping, unstable parameters are compared by instance, and `copy()` keeps unchanged sub-objects as the same instance, so slicing gives real skipping.

> [!TRAP]
> **"MVI makes the app testable."** Purity makes it testable. A "reducer" that calls a repository, reads the clock or generates IDs is not pure. Inject a clock and ID generator into the effect side, and pass their results in as data.

> [!WARNING]
> **Intent queue blocked by slow work.** With a sequential consumer, a `suspend` network call inside `handle` delays every later intent, including a "Cancel" tap. Run long work in launched child coroutines (or as effects) and keep the queue for fast decisions.

## Interview questions

### Q1. What is unidirectional data flow, and what problem does it solve?

UDF means state flows down from a single owner to the UI, and events flow up from the UI to that owner. The UI never changes state itself.

The problem it solves is inconsistency. With two-way binding or several objects writing to the UI, you get screens where a spinner and an error show at the same time, or where a value is updated in one place and not another. UDF gives one writer, one source of truth and a render function of state, so the screen is always a consistent snapshot.

On Android the usual shape is a ViewModel exposing `StateFlow<UiState>` and functions or an `onIntent` entry point. In Compose, the same idea appears as state hoisting: a stateless composable takes `value` and `onValueChange`.

### Q2. What are the parts of MVI? Explain each in one sentence.

- **Intent**: a value describing what the user or system wants (`QueryChanged("car")`).
- **Processing**: the code that turns an intent into work, usually coroutines in the ViewModel.
- **Reducer**: a pure function that computes the next state from the current state and a result.
- **State**: one immutable object describing everything the screen shows.
- **Side effects**: outputs that are not state, such as navigation or a haptic, handled outside the reducer.

The "Model" in MVI is the state, and the "View" renders it and emits intents. The defining property is the cycle: View emits intents, intents produce new state, View renders state.

### Q3. Why must a reducer be pure?

Because purity gives determinism, safe retries and trivial tests.

`MutableStateFlow.update {}` is a compare-and-set loop that may run your lambda more than once under contention, so an effect inside it may run twice. A pure reducer can be tested with `assertEquals(expected, reduce(state, input))`, no dispatchers and no mocks. And with pure transitions, logging the inputs is enough to replay a bug.

Things that look harmless but break purity: `System.currentTimeMillis()`, `UUID.randomUUID()`, reading a repository's cached value, logging. Generate those in the effect layer and pass them in as data on the result.

### Q4. How do you handle one-off events such as navigation or a snackbar in UDF?

My default is to model them as state and have the UI acknowledge them, which is also what Google's UI events guidance recommends. For example `completedOrderId: String?` in state; the UI navigates when it is non-null and then calls `onNavigated()`, which clears it. Messages are a list of `UserMessage(id, text)` and the UI calls `onMessageShown(id)`.

That survives configuration changes and, if saved in `SavedStateHandle`, process death, and it is testable as plain state.

For effects that have no meaningful state (a haptic, opening a system share sheet), I use `Channel(Channel.BUFFERED).receiveAsFlow()`, collected with `repeatOnLifecycle(STARTED)` on `Dispatchers.Main.immediate`. I avoid `SharedFlow(replay = 0)` for these because events emitted with no subscriber are dropped.

> [!SENIOR]
> Mention the trade-off explicitly: a Channel is durable across configuration change but not across process death, and it supports one collector. Events-as-state is durable but needs discipline: every edge-triggered field needs a clearing transition, and code review should check that.

### Q5. What is the difference between `Channel` and `SharedFlow` for events?

A `Channel` is a queue: each element is received by exactly one receiver, and with a buffer, elements wait until someone receives them. A `SharedFlow` is a broadcast: each element goes to every current subscriber, and with `replay = 0` it is not stored for future subscribers.

| | `Channel(BUFFERED)` | `MutableSharedFlow(replay = 0)` |
| --- | --- | --- |
| No collector at emit time | Buffered, delivered later | Dropped silently (`emit` returns, `tryEmit` returns true) |
| Two collectors | Elements split between them | Both receive every element |
| Survives rotation | Yes (lives in the ViewModel) | Only if a collector is active |
| Survives process death | No | No |

For UI events consumed by one screen, Channel semantics are what you want. For broadcasting to several observers that are always active (an analytics bus), SharedFlow fits.

### Q6. How does MVI differ from MVVM in practice?

MVVM with UDF already has a ViewModel exposing state and receiving events. MVI adds constraints: a closed sealed type for inputs with a single entry point, transitions in a pure reducer, and an explicit effect type.

In MVVM I write `fun onLike(id: String) { _state.update { ... } ; viewModelScope.launch { ... } }`. In MVI that becomes `onIntent(Like(id))`, a reducer case and an effect. The MVI version is more code but every transition is in one place and every input is a value you can log and replay.

I choose per screen. A settings screen with three toggles does not need intents, mutations and effects. A checkout, a video editor or a chat composer with many interacting inputs benefits from a reducer.

### Q7. How do you keep state updates thread-safe in a ViewModel?

Either make writes atomic or make them sequential.

Atomic: write only through `MutableStateFlow.update { it.copy(...) }`, which is a CAS loop, and keep the lambda pure. Sequential: route all intents through one `Channel` consumed by one coroutine, or confine writes to the main thread (ViewModel coroutines run on `Dispatchers.Main.immediate` by default).

The bug to avoid is `_state.value = _state.value.copy(...)` from coroutines on different dispatchers: a classic lost update. A second bug is reading `state.value` at the start of a long coroutine and writing a copy of it at the end, overwriting everything that changed in between. Always derive the new state from the current value inside `update`.

### Q8. Where should async work happen in MVI?

Outside the reducer. There are two clean options.

In the Redux style, the ViewModel's intent handler launches coroutines, calls repositories, and feeds results into the reducer as mutations. In the Elm style, the reducer returns effects as data (`Authenticate(email, password)`), and an effect handler runs them and dispatches result messages back.

The Elm style moves even the decision "should I call the network now?" into the pure function, which makes rules like "ignore submit while submitting" testable without coroutines. The cost is more types and an extra hop for every async operation.

### Q9. How do you prevent a stale response from overwriting newer state?

Cancel and check. For "latest wins" work like search, keep the `Job` and cancel it before launching a new one, or express the stream as `queries.debounce(300).mapLatest { repo.search(it) }` (`flatMapLatest` if the search returns a `Flow`). That handles cooperative, cancellable calls.

As a second line of defence, tag results with the request that produced them (query string, request ID, page number) and have the reducer ignore results that do not match the current state. That protects against non-cancellable work such as a blocking SDK call or a callback API that ignores cancellation.

For paginated lists, the same idea applies: ignore a page result whose page number is not the one currently loading.

### Q10. How do Compose and MVI fit together?

Compose is UDF by design, so MVI maps directly. The route composable collects `state` with `collectAsStateWithLifecycle()` and passes it to a stateless screen composable with `onIntent`. Leaf composables get only the fields they render.

Things to get right: collect effects inside the lifecycle (`repeatOnLifecycle` in a `LaunchedEffect`), keep state classes stable or rely on strong skipping with slices that keep their identity across `copy()`, and pass `viewModel::onIntent` (a stable method reference) rather than creating a new ViewModel-capturing lambda per item.

Also decide which state does **not** belong in the ViewModel: scroll position, text field selection, animation progress and focus are UI element state and live in `rememberSaveable` or state holders like `LazyListState`.

### Q11. How would you test an MVI screen?

In two layers.

Reducer tests are pure JUnit: given a state and an input, assert the next state (and effects for Elm style). These cover every business rule, run in milliseconds and need no coroutine test machinery.

Store or ViewModel tests use `runTest`, a `MainDispatcherRule`, fakes for repositories, virtual time, and Turbine on `state` and `effects` where the sequence of emissions matters. They cover wiring and timing: debounce with virtual time, cancellation of stale work, effect emission, and that the initial load happens once.

Screens are tested separately by calling the stateless composable with fixed states, in Compose UI tests or screenshot tests. Because the screen is a function of state, you can cover every visual state without the ViewModel.

### Q12. How do you handle process death with a single state object?

Decide which parts of the state are **source data** and which are **derived**. Only user input and navigation-relevant data needs saving: the query text, selected filters, a draft message, the ID of the item being edited. Loaded content is refetched from the repository (ideally from the local database).

I put those fields in `SavedStateHandle`, either via `savedStateHandle.getStateFlow("query", "")` combined into the state, or by writing them in the reducer's effect path. I do not serialise the whole state: it may contain large lists, it hits the Bundle size limit, and restored content would be stale anyway.

With events-as-state, a pending navigation or message saved in `SavedStateHandle` also survives process death, which a Channel cannot do.

### Q13. Compare Orbit, Mavericks, Circuit and Molecule. Which would you choose?

- **Orbit**: a lightweight container with `intent {}`, `reduce {}` and `postSideEffect()`, coroutine-based, with a test module. Closest to "MVI as a small library".
- **Mavericks**: Airbnb's framework with `setState { copy() }`, `withState`, and `Async<T>` for loading, uninitialised, success and fail. Mature, strong in View-based apps.
- **Circuit**: Slack's architecture where presenters are composables returning `UiState`, UIs are composables rendering it, events go through an `eventSink` in the state, and navigation is built in. Strongest when the whole app buys into it, KMP-friendly.
- **Molecule**: a tool, not an architecture. It turns a composable function into a `StateFlow`, so you write presenters with `remember` and `collectAsState`.

For a large team I usually start with a small in-house base store (intents, reducer, effects, about 150 lines with tests), because it has no lock-in and matches our conventions exactly. If the team wants a library, Orbit is the least invasive. Circuit is a bigger bet: excellent if you adopt it fully, awkward if half the app uses something else.

### Q14. What are the downsides of MVI?

Ceremony, indirection and some performance traps.

Every interaction needs an intent case, possibly a mutation and an effect, which is a lot for simple screens and slows new developers. Debugging requires following a value through the queue rather than a stack trace of direct calls. Large state classes copied on every keystroke create garbage (usually negligible) and, more importantly, broad recomposition if the UI does not slice the state.

Teams also over-apply it: putting scroll position or text field cursor state into the global screen state, causing lag in text fields. Text input in particular should use `TextFieldState` or local state, with the committed value sent as an intent.

> [!SENIOR]
> The lead-level answer is to define where MVI pays off (screens with many interacting inputs) and allow plain UDF MVVM elsewhere, with the shared rule being: one owner of state, immutable state, no logic in the UI. Consistency of principles matters more than consistency of boilerplate.

### Q15. How do you structure state for a complex screen, such as a feed with filters, pagination and inline actions?

Split by independence. The feed content is a sealed type (`Loading`, `Loaded(items, nextPage, appendState)`, `Failed`); filters are a separate data class; inline action status (a like in flight) is a map from item ID to pending action; transient UI messages are a list.

Then the screen state is a data class of those parts, and each section of the UI receives only its part. The ViewModel builds it by combining flows: `combine(filters, filters.flatMapLatest { repo.feed(it) }, pendingActions, messages) { ... }.stateIn(viewModelScope, WhileSubscribed(5_000), initial)`.

Optimistic actions live in the pending map and are reconciled when the repository Flow emits the server truth, which keeps the database as the source of truth rather than the ViewModel.

### Q16. When would you make the reducer return effects instead of launching coroutines from the intent handler?

When the decision to perform work depends on state in non-trivial ways and you want those rules tested purely. Examples: do not submit twice, only refresh if the cache is older than N minutes, retry once on a specific error, a multi-step wizard where each step's next action depends on all previous answers.

When the work is simple and unconditional ("load profile on start"), returning an effect only adds a hop. I mix: complex flows use effects as data, trivial ones launch directly.

A useful side effect of effects-as-data is that analytics become easy to verify: "submit was clicked and `Authenticate` was requested" is one assertion on the reducer's output.

### Q17. A screen built with MVI is slow when typing in a search field. What do you check?

First, whether every keystroke recomposes the whole screen: the route passes `state` to all children, and the list is recomposed on each query change. Fix by slicing parameters and giving `LazyColumn` items stable keys.

Second, whether the text field round-trips through the ViewModel. A `TextField(value = state.query, onValueChange = { onIntent(QueryChanged(it)) })` with an asynchronous queue in between can drop characters or move the cursor, because the field renders a value that lags behind the user's input. Use `TextFieldState` held by the UI (or by the ViewModel as a state object) and observe its text with `snapshotFlow` to send debounced intents.

Third, the reducer's cost: recomputing filtered or sorted lists on every keystroke on the main thread. Move derivation into the data flow on `Dispatchers.Default`, or memoise it.

Then confirm with Layout Inspector recomposition counts and a Perfetto trace rather than guessing.

### Q18. Your team is split between MVVM and MVI. How do you decide?

I make it an engineering decision with evidence, not a style debate.

I write down the problems we actually have: race conditions between inputs, events lost on rotation, ViewModels too hard to test, inconsistent state on screen. Then I check which of those MVI solves that disciplined UDF MVVM does not. Usually the shared core (one immutable `StateFlow<UiState>`, atomic updates, events as state) solves most of them. MVI's extra value is the closed input type and pure reducer for complex screens.

The outcome is typically an architecture decision record: UDF everywhere, MVI-style reducer for screens above a complexity threshold, one shared base class, a template in the feature module generator, and a lint or code review checklist (no `_state.value = _state.value.copy`, no `SharedFlow` for navigation). Then we revisit after a quarter with bug data.

## Problem solving

### Problem 1: Optimistic "like" with rollback

A feed shows posts with a like button. Tapping like should update the count immediately, call the server, and roll back with a message if the call fails. Rapid double taps must not send two requests for the same post. Write the state, the reducer functions and the ViewModel.

#### Solution

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlin.coroutines.cancellation.CancellationException

data class Post(val id: String, val liked: Boolean, val likes: Int)

data class FeedState(
    val posts: List<Post> = emptyList(),
    val inFlight: Set<String> = emptySet(),        // post IDs with a pending request
    val messages: List<UserMessage> = emptyList(),
)

object LikeReducer {
    /** Returns null when the tap should be ignored. */
    fun toggle(state: FeedState, id: String): FeedState? {
        if (id in state.inFlight) return null       // double tap guard
        val post = state.posts.firstOrNull { it.id == id } ?: return null
        val toggled = post.copy(liked = !post.liked, likes = post.likes + if (post.liked) -1 else 1)
        return state.copy(
            posts = state.posts.map { if (it.id == id) toggled else it },
            inFlight = state.inFlight + id,
        )
    }

    fun confirmed(state: FeedState, id: String): FeedState =
        state.copy(inFlight = state.inFlight - id)

    /** The message is passed in, because creating its random id here would make the reducer impure. */
    fun failed(state: FeedState, original: Post, message: UserMessage): FeedState = state.copy(
        posts = state.posts.map { post ->
            // Undo only our own change, so a count that moved meanwhile is kept.
            if (post.id == original.id && post.liked != original.liked) {
                post.copy(liked = original.liked, likes = post.likes + if (original.liked) 1 else -1)
            } else {
                post
            }
        },
        inFlight = state.inFlight - original.id,
        messages = state.messages + message,
    )
}

class FeedViewModel(private val api: PostApi) : ViewModel() {
    private val _state = MutableStateFlow(FeedState())
    val state: StateFlow<FeedState> = _state.asStateFlow()

    fun onLikeClicked(id: String) {
        var original: Post? = null
        var accepted = false
        _state.update { current ->
            original = current.posts.firstOrNull { it.id == id }
            val next = LikeReducer.toggle(current, id)
            accepted = next != null
            next ?: current
        }
        val before = original ?: return
        if (!accepted) return
        viewModelScope.launch {
            try {
                api.setLiked(id, liked = !before.liked)
                _state.update { LikeReducer.confirmed(it, id) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = UserMessage(text = "Could not update like")
                _state.update { LikeReducer.failed(it, before, message) }
            }
        }
    }
}
```

The local variables assigned inside `update` are overwritten on every retry, so after the loop they reflect the attempt that succeeded; the lambda itself still has no external side effects. Rollback undoes only this tap (the flag and its plus or minus one) on the current post rather than putting the old copy back, so a count that another source changed meanwhile is not overwritten. For a feed backed by a database, the better design writes the optimistic value to a local "pending likes" table and lets the repository Flow merge it, so it survives process death.

Complexity: each tap is O(n) over the visible posts for the `map`; with a `Map<String, Post>` or an index it is O(1), which only matters for very long in-memory lists.

### Problem 2: Design an effect channel that is never lost and never duplicated

Product reports that after a payment, the receipt screen sometimes does not open if the user rotates at the wrong moment, and QA once saw it open twice. Design event delivery that fixes both, and explain each failure.

#### Solution

The two bugs have different causes:

- **Not opened**: the event was sent through `MutableSharedFlow(replay = 0)` while no collector was active (the Activity was being recreated), so it was dropped. Or it went through a Channel collected on `Dispatchers.Main` and was lost in the gap between receive and dispatch when the lifecycle stopped.
- **Opened twice**: navigation was modelled as state (`navigateToReceipt = true`) and never cleared, so recreation or returning to the screen triggered it again.

Design:

```kotlin
data class PaymentState(
    val status: Status = Status.Idle,
) {
    sealed interface Status {
        data object Idle : Status
        data object Processing : Status
        data class Completed(val receiptId: String, val handled: Boolean = false) : Status
        data class Failed(val reason: String) : Status
    }
}

class PaymentViewModel(
    private val payments: PaymentRepository,
    private val handle: SavedStateHandle,
) : ViewModel() {
    private val _state = MutableStateFlow(
        PaymentState(
            status = handle.get<String>(KEY_RECEIPT)?.let { PaymentState.Status.Completed(it) }
                ?: PaymentState.Status.Idle,
        ),
    )
    val state: StateFlow<PaymentState> = _state.asStateFlow()

    fun pay() {
        val current = _state.value.status
        if (current is PaymentState.Status.Processing || current is PaymentState.Status.Completed) return
        // Set before the first send: a retry after a timeout reuses it and cannot charge twice.
        val key = handle.get<String>(KEY_ATTEMPT)
            ?: UUID.randomUUID().toString().also { handle[KEY_ATTEMPT] = it }
        _state.update { it.copy(status = PaymentState.Status.Processing) }
        viewModelScope.launch {
            payments.pay(idempotencyKey = key)
                .onSuccess { receipt ->
                    handle[KEY_RECEIPT] = receipt          // survives process death
                    _state.update { it.copy(status = PaymentState.Status.Completed(receipt)) }
                }
                .onFailure { e -> _state.update { it.copy(status = PaymentState.Status.Failed(e.message ?: "")) } }
        }
    }

    fun onReceiptOpened() {
        handle.remove<String>(KEY_RECEIPT)
        _state.update { s ->
            val status = s.status
            if (status is PaymentState.Status.Completed) s.copy(status = status.copy(handled = true)) else s
        }
    }

    private companion object {
        const val KEY_RECEIPT = "pending_receipt"
        const val KEY_ATTEMPT = "payment_attempt"
    }
}
```

```kotlin
@Composable
fun PaymentRoute(vm: PaymentViewModel, openReceipt: (String) -> Unit) {
    val state by vm.state.collectAsStateWithLifecycle()
    val status = state.status
    if (status is PaymentState.Status.Completed && !status.handled) {
        LaunchedEffect(status.receiptId) {
            openReceipt(status.receiptId)
            vm.onReceiptOpened()
        }
    }
    PaymentScreen(state = state, onPay = vm::pay)
}
```

Why it works: the event is state, so it cannot be dropped by a missing collector. `collectAsStateWithLifecycle` only collects while started, so a payment that completes while the app is stopped navigates when the user returns. The `handled` flag is set right after navigation in the same effect, so returning to this screen does not trigger it again. `SavedStateHandle` covers process death between success and navigation, and the saved idempotency key means that paying again after a timeout returns the first payment instead of charging twice (a definite decline should start a new key, a timeout must not). The handle is written out only when the app stops, so an order id created on the server first is safer still against a crash. The remaining narrow window (navigation done, process killed before `onReceiptOpened`) is acceptable if the receipt destination is idempotent: navigating with `launchSingleTop` or checking the back stack top prevents a duplicate.

### Problem 3: Write a generic, testable reducer store and prove ordering

Implement `Store<S, A>` where actions are applied strictly in the order they are dispatched, from any thread, and dispatch never blocks the caller. Show a test that dispatches 10,000 increments from several coroutines and asserts the final count.

#### Solution

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class Store<S, A>(
    initial: S,
    scope: CoroutineScope,
    private val reducer: (S, A) -> S,
) {
    private val _state = MutableStateFlow(initial)
    val state: StateFlow<S> = _state.asStateFlow()

    // UNLIMITED: trySend never fails while the channel is open, so dispatch never blocks.
    private val actions = Channel<A>(Channel.UNLIMITED)

    init {
        scope.launch {
            // Single consumer: the only writer of _state, so no CAS contention and strict order.
            for (action in actions) {
                _state.value = reducer(_state.value, action)
            }
        }
    }

    fun dispatch(action: A) {
        actions.trySend(action)
    }
}
```

```kotlin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Test

class StoreTest {
    sealed interface CounterAction { data object Inc : CounterAction }

    @Test
    fun `all actions are applied exactly once`() = runBlocking {
        val store = Store(0, this) { s: Int, _: CounterAction -> s + 1 }
        withContext(Dispatchers.Default) {
            repeat(10) { launch { repeat(1_000) { store.dispatch(CounterAction.Inc) } } }
        }
        assertEquals(10_000, store.state.first { it == 10_000 })
        coroutineContext.cancelChildren()               // stop the consumer loop
    }
}
```

Ordering: a `Channel` is FIFO and has exactly one consumer, so actions are reduced in the order they were enqueued; across threads that order is the order in which `trySend` calls linearised, which is the only meaningful order for concurrent producers. Each dispatch is O(1) amortised and the reducer runs once per action. The trade-off versus `update {}` is a hop through the channel (state changes become visible asynchronously), in exchange for no retries and a single writer.

## Recap

- UDF: state flows down from one owner, events flow up; the UI renders immutable snapshots and never writes state.
- MVI adds a closed intent type, a pure reducer and explicit side effects; Elm style returns `(state, effects)` from the reducer for maximum testability.
- Reducers must be pure because `MutableStateFlow.update` may retry the lambda; never log, send or read the clock inside it.
- Decide intent concurrency deliberately: sequential queue, atomic concurrent updates, or latest-wins with cancellation plus a stale-result guard.
- One-off events: prefer events as state with acknowledgement; use a buffered Channel on `Main.immediate` inside the lifecycle for stateless effects; avoid `SharedFlow(replay = 0)` for navigation.
- In Compose: route collects with `collectAsStateWithLifecycle`, stateless screen takes `state` and `onIntent`, leaves get slices; keep text, scroll and focus state in the UI.
- Orbit (light container), Mavericks (mature, `Async`), Circuit (composable presenters with navigation), Molecule (composable to StateFlow): choose by team buy-in, or a small in-house store.
- Test reducers as pure functions; test stores with `runTest`, fakes, virtual time and Turbine; test screens with fixed states.
- MVVM with UDF and MVI share the core; MVI pays off on screens with many interacting inputs, and is ceremony on simple ones.
