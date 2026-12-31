---
title: State, Snapshots & State Hoisting
summary: How Compose state really works, from MutableState and the MVCC snapshot system to remember, rememberSaveable and retain, derivedStateOf and snapshotFlow, and how to decide where each piece of state should live.
level: advanced
tags: [android, kotlin, compose, state, snapshots, state-hoisting, remember, viewmodel]
checked: 2026-12-23
---

## Overview

On the packing screen of a travel app, tapping Passport, Charger and Towel seems to do nothing. Then the traveller types one letter in the search field, and all three appear in the list at once.

```kotlin
var query by remember { mutableStateOf("") }
val packed by remember { mutableStateOf(mutableListOf<String>()) }

Column {
    TextField(query, onValueChange = { query = it })
    matches(query).forEach { name ->
        TextButton(onClick = { packed.add(name) }) { Text(name) }
    }
    Text("In your bag: ${packed.joinToString()}")
}
```

The three taps did work. `packed.add` changed the content of an ordinary list, and Compose watches the `MutableState` around it, which still held the same list. The letter wrote to `query`, the function ran again, and only then was the new content read. So what exactly counts as a change?

Compose UI is a function of state: when state changes, Compose re-runs the functions that read it. Behind that sentence are three separate systems:

- **Observable state.** `mutableStateOf` and friends create snapshot state objects that record reads and writes, which is how Compose knows which scopes to recompose.
- **Memory across recompositions and beyond.** `remember` keeps a value while a call site stays in the composition. `retain` (Compose 1.10) keeps the same object across configuration changes. `rememberSaveable` survives activity recreation and process death by going through the saved instance state `Bundle`. A ViewModel holds state outside the composition.
- **Ownership.** State hoisting decides which composable or class owns a value and which ones only display it. Mistakes here give you two sources of truth that drift apart, or a ViewModel full of scroll positions.

Senior interviews ask about snapshots because they explain why writing state from a background thread is safe, why `count++` from two threads can still lose updates, and why reading a `StateFlow.value` in a composable never updates the screen.

## How it works under the hood

### `MutableState` is a snapshot state object

```kotlin
var count by mutableStateOf(0)
```

`mutableStateOf` returns a `SnapshotMutableState`. Internally it is a `StateObject`: an object that does not store one value, but a linked list of **state records**, each tagged with the id of the snapshot that wrote it. Reading `count` finds the record that is valid for the current snapshot. Writing creates or reuses a record for the current snapshot. Every read and write also calls the current snapshot's read or write observer, which is how Compose builds its dependency graph.

The same machinery backs every Compose state type:

| API | Notes |
| --- | --- |
| `mutableStateOf(value, policy)` | General purpose; the policy decides what counts as a change |
| `mutableIntStateOf`, `mutableLongStateOf`, `mutableFloatStateOf`, `mutableDoubleStateOf` | Primitive specialisations that avoid boxing on every write |
| `mutableStateListOf`, `mutableStateMapOf`, `mutableStateSetOf` | Observable collections backed by persistent data structures, so each snapshot sees a consistent version cheaply |
| `derivedStateOf { }` | A read-only state object that caches a computed value and its dependencies |
| `TextFieldState` | The state object behind the state-based `BasicTextField` and Material 3 `TextField` overloads |

### Mutation policies

A `SnapshotMutationPolicy` answers two questions: are two values equivalent (so a write is ignored), and how to merge conflicting writes from two snapshots.

| Policy | `equivalent` | Use |
| --- | --- | --- |
| `structuralEqualityPolicy()` (default) | `a == b` | Values with meaningful `equals`; writing an equal value does not invalidate readers |
| `referentialEqualityPolicy()` | `a === b` | Mutable objects where identity is the change signal |
| `neverEqualPolicy()` | Always false | Every write invalidates, even the same value; for "something happened" signals |

Custom policies can implement `merge` so that two concurrent, different changes combine instead of conflicting, for example adding 10 in one snapshot and 20 in another. `merge` is not called when both snapshots end with equivalent values.

### The snapshot system: MVCC for UI state

A snapshot is an isolated, consistent view of all state objects at a point in time, like a database transaction with multi-version concurrency control (MVCC).

- Every snapshot has an id and a set of ids it must treat as invalid (snapshots that were open or not yet applied when it was taken).
- **Read:** for a state object, pick the record with the highest snapshot id that is not newer than the current snapshot and not in its invalid set.
- **Write inside a mutable snapshot:** copy the readable record into a new record tagged with this snapshot's id (copy on write). Nobody else sees it yet.
- **Apply:** make the snapshot's records visible to the global snapshot. If another snapshot applied a different value to the same object in the meantime, call the policy's `merge`. If `merge` returns `null`, the apply fails and the snapshot's changes are discarded.

```mermaid
flowchart LR
  subgraph SO["State object: count"]
    R1["Record id 3, value 1"] --> R2["Record id 7, value 2"] --> R3["Record id 9, value 5"]
  end
  S8["Snapshot 8 reads"] -->|"newest id at most 8"| R2
  S10["Snapshot 10 reads"] -->|"id 9 applied, valid"| R3
  S9["Snapshot 9"] -->|"wrote, then applied"| R3
```

There is always a **global snapshot**. Code that is not inside an explicit snapshot (an event handler, a coroutine, a background thread) reads and writes the global snapshot. Writes to it are visible to later global reads immediately, but observers are only told about them when `Snapshot.sendApplyNotifications()` runs. On Android, Compose installs a global write observer the first time it is used: on the first write it schedules `sendApplyNotifications()` on the main thread, so many writes in the same frame are batched into one notification.

### How composition uses snapshots

```mermaid
sequenceDiagram
  participant BG as Background thread
  participant GS as Global snapshot
  participant RC as Recomposer
  participant CS as Composition snapshot
  BG->>GS: write query = "kot"
  GS->>RC: apply notification with changed objects
  RC->>RC: find scopes that read query, mark invalid
  RC->>CS: takeMutableSnapshot with read and write observers
  CS->>CS: re-run invalid scopes, record new reads
  BG->>GS: write query = "kotl" during composition
  Note over CS: composition still sees "kot", consistent
  RC->>CS: apply
  CS->>GS: composition writes become visible
  GS->>RC: next notification schedules another frame for "kotl"
```

Three properties follow from this, and they are worth saying in an interview:

- **Composition never sees torn state.** A background write during composition is invisible to it until the next frame. No locks are needed in your UI code.
- **Writing state from any thread is safe.** The write goes to the global snapshot; recomposition is scheduled on the frame clock. You do not need `withContext(Dispatchers.Main)` just to set a `mutableStateOf`.
- **Read-modify-write is not atomic.** `count++` from two threads in the global snapshot is a read followed by a write; both can read 5 and write 6. Use `Snapshot.withMutableSnapshot { }` (with a merging policy if conflicts are expected), or keep shared mutable state in a `MutableStateFlow` and use `update { }`.

> [!NOTE]
> Composition can be paused and resumed (pausable composition is used by lazy list prefetch since Compose 1.10). Each resumed slice runs in its own snapshot, state changes made while it is paused are tracked and recomposed before it finishes, and none of its UI changes or effects take effect until the finished composition is applied.

### Why `StateFlow.value` in a composable does not update

`StateFlow` is not a snapshot state object. Reading `viewModel.uiState.value` during composition calls no read observer, so no dependency is recorded, and when the flow emits nothing invalidates the scope. The screen shows whatever was there the last time something else caused a recomposition. Convert flows to state with `collectAsStateWithLifecycle()` (or `collectAsState()` outside Android lifecycles), which collects in an effect and writes each value into a `MutableState`.

### `remember`: positional memory

`remember { }` stores a value in the slot table at the current position of the composition. On later recompositions at the same position it returns the stored value without running the lambda. With keys, `remember(a, b) { }` re-runs the lambda when any key changes (by `equals`).

The stored value is forgotten when the call site leaves the composition: the `if` branch flips, the item is removed from a `LazyColumn`, the screen is popped, or the activity is recreated and the whole composition is rebuilt. If the stored object implements `RememberObserver`, it is told: `onRemembered` once the composition is applied, `onForgotten` when it leaves, and `onAbandoned` if the composition that created it was cancelled or failed (which is common with pausable composition, so never start work in a constructor).

### `rememberSaveable`: surviving recreation and process death

`rememberSaveable` behaves like `remember` while the composition lives. In addition, it registers a provider with the `SaveableStateRegistry`, which the Android host connects to the activity's `SavedStateRegistry`. When the activity saves instance state, every registered value is written into the `Bundle` under a key derived from its position in the composition. When the activity is recreated (configuration change or process death), the new composition finds the saved value for the same key and restores it.

- Types the `Bundle` accepts (primitives, `String`, `Parcelable`, `Serializable`, lists of these) are saved automatically.
- Other types need a `Saver`: `listSaver`, `mapSaver` or a custom `Saver<T, S>`. For `MutableState` holders, use the `stateSaver` parameter.
- `rememberSerializable` does the same for `@Serializable` types through kotlinx.serialization.
- Inside lazy lists, the list's `SaveableStateHolder` keeps the saveable state of items that scroll off screen, keyed by the item key.

Restored values are equal, not the same instance: they were serialised and rebuilt. Keep saved state small; the instance state `Bundle` travels through a Binder transaction with a process-wide buffer of about 1 MB, and Android's guidance is to keep saved state well below 50 KB. A `TransactionTooLargeException` when the app is stopped usually means somebody saved a list.

### `retain`: same instance across configuration changes

Compose 1.10 added `retain { }`. While the composition is alive it behaves like `remember`. When the activity is destroyed for a configuration change, retained values are kept in a `RetainedValuesStore` that the Android host carries across recreation (much as a `ViewModelStore` survives) instead of being dropped. When the new composition calls `retain` at the same position, it receives the **same instance** (`===`), not a copy. Values that are not picked up again after recreation are retired.

| | `remember` | `retain` | `rememberSaveable` | ViewModel |
| --- | --- | --- | --- | --- |
| Recomposition | Survives | Survives | Survives | Survives |
| Configuration change | Lost | Same instance | Equal copy | Same instance |
| Process death | Lost | Lost | Equal copy | Lost (except `SavedStateHandle`) |
| Value restrictions | None | Must not reference Activity, Context, View, Lifecycle | Bundle-able or with a `Saver` | Must not reference Activity, Context, View |
| Typical content | Scroll state, animation state, derived helpers | Caches, players, non-serialisable managers | User input, selection, expanded flags | Screen state, business logic, data loading |

Rules from the documentation: use the application context, never an activity context, inside a retained object; never retain something created by `remember` or `rememberSaveable`; keys passed to `retain` are kept as long as the value, so they must not hold short-lived objects; mark types that must never be retained with `@DoNotRetain`. Objects that need lifecycle callbacks implement `RetainObserver`, whose `onRetained` and `onRetired` mirror `onRemembered` and `onForgotten`, with `onUnused` playing the role of `onAbandoned`.

> [!TIP]
> `retain` is not a ViewModel replacement. It has no `viewModelScope`, no `SavedStateHandle`, no factory or DI integration, and no scoping to navigation entries unless you add it (Navigation 3 needs an entry decorator). It shines for UI-layer objects that are expensive to rebuild and pointless to serialise, such as an ExoPlayer instance in a reusable video component.

### `derivedStateOf`: fewer invalidations, not fewer computations

`derivedStateOf { }` creates a state object whose value is computed from other state. It records the state objects read during the calculation, caches the result, and recomputes lazily when it is read after one of those dependencies changed. Crucially, it only invalidates **its** readers when the new result differs from the old one (by its policy, structural equality by default).

That makes it valuable exactly when the input changes more often than the output: scroll offset changing every frame while "show the back-to-top button" changes once. It is wasted when the output changes as often as the inputs (`"$first $last"`), because you pay for dependency tracking and get no fewer recompositions.

Two rules people miss:

- In a composable, `derivedStateOf` must be wrapped in `remember`, or a new derived state is created on every recomposition.
- If the calculation uses a plain value that is not state (a parameter), that value must be a key of the `remember`, or the derived state keeps using the first value forever.

### `snapshotFlow`: from state to Flow

`snapshotFlow { }` is the bridge in the other direction. When collected, it runs the block, records which state objects it read, and registers an apply observer. Whenever an applied snapshot changed any of those objects, it re-runs the block and emits the result if it differs from the previous emission. It is cold, it conflates, and it behaves like `distinctUntilChanged`.

Use it to feed snapshot state into flow operators: debounce a search query held in `TextFieldState`, send analytics when a list scrolls past an item, persist a draft when the text stops changing.

### State hoisting

State hoisting moves state out of a composable into its caller, replacing it with two parameters: the current value and an event callback. The composable becomes **stateless**: it displays what it is given and reports what happened.

```mermaid
flowchart TD
  VM["ViewModel: screen UI state"] -->|"state flows down"| S["CheckoutScreen"]
  S -->|"value"| Q["QuantityStepper, stateless"]
  Q -->|"onValueChange event"| S
  S -->|"events flow up"| VM
  S -->|"remembered UI element state"| L["LazyListState"]
```

Benefits: a single source of truth, reusability (the same stepper works with any data source), testability (no internal state to set up), and interception (the caller can validate or clamp before accepting a change).

Where to hoist to: the **lowest common ancestor** of all composables that read the state, and at least as high as the **highest place that writes it**. Hoisting higher than that couples unrelated parts and widens recomposition for no benefit.

### Where state lives: three levels

| Kind of state | Example | Owner |
| --- | --- | --- |
| UI element state, internal to a component | Ripple, a tooltip's visibility, press state | The component itself (`remember`) |
| UI element state the caller may want to control | Scroll position, drawer open, text field contents, expanded item | A plain state holder class (`LazyListState`, `DrawerState`, `TextFieldState`) created with a `rememberXState()` function and hoisted as far as needed |
| Screen UI state produced by business logic | The list of orders, loading and error flags, form validation results | A ViewModel (or another screen-level state holder), exposed as `StateFlow<UiState>` |

The split follows the kind of logic: **UI logic** (how to show something: scroll to top, expand, animate) belongs with UI element state in the composition; **business logic** (what to show: load, validate, save) belongs in the ViewModel, which survives configuration changes, has a lifecycle-aware scope and can be unit tested without Compose.

> [!WARNING]
> Do not pass a ViewModel deep into reusable composables. Collect its state at the screen level (often called the route), and pass plain values and lambdas down. Composables that take a ViewModel are hard to preview and test and tie your design system to one screen.

## Code examples

### Snapshot isolation, in plain Kotlin

The snapshot API works outside composition, which makes it easy to demonstrate (and to unit test).

```kotlin
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot

fun snapshotIsolation() {
    val name = mutableStateOf("Ada")

    val snapshot = Snapshot.takeMutableSnapshot()
    snapshot.enter {
        name.value = "Grace"
        check(name.value == "Grace")      // inside: sees its own write
    }
    check(name.value == "Ada")            // outside: the write is invisible

    snapshot.apply().check()              // throws if the apply conflicted
    snapshot.dispose()
    check(name.value == "Grace")          // now visible globally
}

fun observeApplies() {
    val handle = Snapshot.registerApplyObserver { changed, _ ->
        println("Applied changes to ${changed.size} state objects")
    }
    val count = mutableStateOf(0)
    count.value = 1
    Snapshot.sendApplyNotifications()     // Compose's Android host schedules this for you
    handle.dispose()
}
```

### Atomic updates and merge policies

```kotlin
// Lost update: two threads read 5 and both write 6.
val likes = mutableIntStateOf(0)
fun likeUnsafe() { likes.intValue++ }

// Fix 1: make the read and the write one step.
private val likesLock = Any()
fun likeSafe() = synchronized(likesLock) { likes.intValue++ }

// Fix 2 (usual in app code): keep shared mutable state in the ViewModel
// as a MutableStateFlow and update atomically with compare-and-set.
class PostViewModel : ViewModel() {
    private val _ui = MutableStateFlow(PostUi(likes = 0))
    val ui: StateFlow<PostUi> = _ui.asStateFlow()
    fun like() = _ui.update { it.copy(likes = it.likes + 1) }
}
data class PostUi(val likes: Int)
```

`Snapshot.withMutableSnapshot { }` applies at the end of the block and throws `SnapshotApplyConflictException` if the apply fails. It is tempting to add a merge policy that returns `current + (applied - previous)` and call that an atomic counter, but it is not one. Two snapshots that both go from 5 to 6 hold equal values, so the runtime treats them as equivalent, never calls `merge`, and one like is lost.

### A stateless component and its stateful wrapper

```kotlin
// Stateless: displays value, reports changes. Reusable, previewable, testable.
@Composable
fun QuantityStepper(
    value: Int,
    onValueChange: (Int) -> Unit,
    modifier: Modifier = Modifier,
    range: IntRange = 1..99,
) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { onValueChange(value - 1) }, enabled = value > range.first) {
            Icon(Icons.Default.KeyboardArrowDown, contentDescription = "Decrease")
        }
        Text("$value", style = MaterialTheme.typography.titleMedium)
        IconButton(onClick = { onValueChange(value + 1) }, enabled = value < range.last) {
            Icon(Icons.Default.KeyboardArrowUp, contentDescription = "Increase")
        }
    }
}

// Stateful convenience overload for callers that do not care about the value yet.
@Composable
fun QuantityStepper(modifier: Modifier = Modifier, initial: Int = 1) {
    var value by rememberSaveable { mutableIntStateOf(initial) }
    QuantityStepper(value = value, onValueChange = { value = it }, modifier = modifier)
}

// The caller can intercept: clamp to stock before accepting.
@Composable
fun CartLine(line: CartLineUi, onQuantityChange: (String, Int) -> Unit) {
    QuantityStepper(
        value = line.quantity,
        onValueChange = { requested -> onQuantityChange(line.id, requested.coerceAtMost(line.stock)) },
    )
}
```

### A plain state holder with a `Saver`

UI element state that several composables share, with UI logic attached, belongs in a small class created by a `remember` function, following the pattern of `LazyListState`.

```kotlin
@Stable
class FaqState(initiallyExpanded: Set<String> = emptySet()) {
    var expandedIds: Set<String> by mutableStateOf(initiallyExpanded)
        private set

    fun isExpanded(id: String): Boolean = id in expandedIds

    fun toggle(id: String) {
        expandedIds = if (id in expandedIds) expandedIds - id else expandedIds + id
    }

    fun collapseAll() { expandedIds = emptySet() }

    companion object {
        val Saver: Saver<FaqState, Any> = listSaver(
            save = { state -> state.expandedIds.toList() },
            restore = { saved -> FaqState(saved.toSet()) },
        )
    }
}

@Composable
fun rememberFaqState(): FaqState = rememberSaveable(saver = FaqState.Saver) { FaqState() }

@Composable
fun FaqList(items: List<FaqItemUi>, state: FaqState = rememberFaqState()) {
    LazyColumn {
        items(items, key = { it.id }) { item ->
            FaqRow(
                item = item,
                expanded = state.isExpanded(item.id),
                onToggle = { state.toggle(item.id) },
            )
        }
    }
}
```

The default parameter means simple callers get a self-contained list, while a screen that needs a "Collapse all" button in its top bar hoists the state: `val faqState = rememberFaqState()` at the screen level, passed to both the list and the top bar.

### `retain` for an expensive, non-serialisable object

```kotlin
class SyntaxHighlighter(private val appContext: Context) {
    private val cache = LruCache<String, AnnotatedString>(200)
    fun highlight(code: String): AnnotatedString =
        cache[code] ?: buildHighlighted(code).also { cache.put(code, it) }
    private fun buildHighlighted(code: String): AnnotatedString = AnnotatedString(code) // parse, colour
}

@Composable
fun CodeBlock(code: String, modifier: Modifier = Modifier) {
    // Application context: a retained object must outlive the activity safely.
    val appContext = LocalContext.current.applicationContext
    // Same instance after rotation; its cache stays warm. Gone after process death,
    // which is fine because it is only a cache.
    val highlighter = retain { SyntaxHighlighter(appContext) }
    val highlighted = remember(code) { highlighter.highlight(code) }
    Text(highlighted, modifier = modifier, fontFamily = FontFamily.Monospace)
}
```

A retained object that holds resources needing release (a player, a socket) should implement `RetainObserver` and release them in `onRetired`, the counterpart of `onForgotten`, which runs when the value is dropped for good rather than on every configuration change.

### Bridging state and flows in a ViewModel

```kotlin
@OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
@HiltViewModel
class SearchViewModel @Inject constructor(private val repo: SearchRepository) : ViewModel() {

    // Snapshot state for the text field: the field edits it directly, no event round trip.
    val query = TextFieldState()

    val uiState: StateFlow<SearchUiState> =
        snapshotFlow { query.text.toString() }      // emits when the text changes
            .debounce(300)
            .map { it.trim() }
            .distinctUntilChanged()
            .mapLatest { q ->
                if (q.length < 2) SearchUiState.Idle
                else SearchUiState.Results(repo.search(q)) // must not throw: an exception here would crash the app
            }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SearchUiState.Idle)
}

sealed interface SearchUiState {
    data object Idle : SearchUiState
    data class Results(val items: List<ResultUi>) : SearchUiState
}

// Route: the only place that knows about the ViewModel.
@Composable
fun SearchRoute(viewModel: SearchViewModel = hiltViewModel()) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    SearchScreen(queryState = viewModel.query, uiState = state)
}

// Screen: plain inputs, previewable with fake data.
@Composable
fun SearchScreen(queryState: TextFieldState, uiState: SearchUiState) {
    Column {
        OutlinedTextField(state = queryState, label = { Text("Search") })
        when (uiState) {
            SearchUiState.Idle -> Text("Type at least two characters")
            is SearchUiState.Results -> ResultList(uiState.items)
        }
    }
}
```

`collectAsStateWithLifecycle()` collects only while the lifecycle is at least `STARTED` (the default `minActiveState`), so in the background the `WhileSubscribed` timeout eventually stops the upstream search pipeline.

## Pitfalls and interview traps

> [!TRAP]
> **"`remember` keeps state across rotation."** It does not. The activity is recreated, the composition is rebuilt from scratch and every remembered value is gone. Use `rememberSaveable` for small user-visible state, `retain` for non-serialisable objects that only need to survive configuration changes, and a ViewModel for screen state. (On Android 17, apps targeting API 37 are no longer recreated for some changes such as keyboard and navigation changes, but rotation and locale changes still recreate by default, and process death always rebuilds.)

> [!TRAP]
> **"`derivedStateOf` is how you combine state."** It is how you reduce invalidations when the output changes less often than the input. For a value that changes whenever its inputs do, a plain computation in the composable body (or `remember(keys)` if expensive) is cheaper and simpler.

> [!TRAP]
> **"`remember { derivedStateOf { items.filter { it.price < maxPrice } } }` is fine."** If `maxPrice` is a plain parameter rather than state, the derived state captured the first value and never sees changes. Make it a key: `remember(maxPrice) { derivedStateOf { ... } }`, or read it through `rememberUpdatedState`.

> [!TRAP]
> **"Writing a `mutableStateOf` from a background thread is unsafe."** Writes go to the global snapshot and are thread-safe; Compose schedules the recomposition on the main thread. What is unsafe is a non-atomic read-modify-write from several threads, which can lose updates.

> [!TRAP]
> **"Hoist everything to the ViewModel."** Scroll position, focus, expanded rows and animation state are UI element state. Putting them in the ViewModel adds plumbing, ties the ViewModel to presentation details and can make every scroll recompose the screen. Hoist to the lowest common ancestor that reads and writes it.

> [!TRAP]
> **"`mutableStateListOf` and a `List` in `mutableStateOf` are the same."** `mutableStateOf(listOf(...))` notifies only when you assign a new list; mutating an `ArrayList` stored in it notifies nobody. `mutableStateListOf` notifies on every add, remove and set, at the cost of observing a mutable collection. Prefer immutable lists replaced as a whole in UI state, and `SnapshotStateList` for local, frequently edited collections.

> [!WARNING]
> **Large `rememberSaveable` values crash on backgrounding.** Saving a list of loaded items or a bitmap pushes the instance state `Bundle` towards the Binder transaction limit, and the app crashes with `TransactionTooLargeException` when it goes to the background. Save ids and user input, and reload the rest.

> [!WARNING]
> **Retaining an activity-scoped object leaks the activity.** A retained object that captured `LocalContext.current` (an `Activity`), a `View`, or a `Lifecycle` keeps the old activity alive after rotation. Use `applicationContext` inside retained objects, and never retain a value produced by `remember`.

> [!TRAP]
> **"`collectAsState` and `collectAsStateWithLifecycle` are interchangeable."** `collectAsState` keeps collecting while the composable is in the composition, including when the app is in the background. `collectAsStateWithLifecycle` stops below `STARTED`, which lets `WhileSubscribed` upstreams stop and saves battery and network.

## Interview questions

### Q1. What does `mutableStateOf` return, and how does Compose know when it changes?

It returns a `MutableState<T>` implemented as a snapshot state object. The object keeps a chain of records, one per snapshot that wrote it, and every read and write goes through the current snapshot. During composition, the `Recomposer` runs each scope inside a snapshot with a read observer, so every `value` read is recorded against the current recompose scope.

When code writes the state, the write lands in a snapshot (usually the global one). When that snapshot's changes are applied and apply notifications are sent, the `Recomposer`'s apply observer receives the set of changed objects, finds the scopes that read them and schedules them for the next frame. So Compose does not watch your variables; the state objects report reads and writes to whoever is observing the current snapshot.

### Q2. Explain the snapshot system as if to a backend engineer.

It is multi-version concurrency control for in-memory UI state. Each state object stores multiple versions tagged by snapshot id. A snapshot is a transaction with an id and a set of ids it must ignore. Reads return the newest version visible to that snapshot. Writes in a mutable snapshot are copy-on-write and private until the snapshot is applied. Applying is a commit: if another snapshot committed a conflicting change to the same object, the object's mutation policy may merge the two values, otherwise the commit fails.

There is always a global snapshot that ordinary code writes to. Composition runs in its own mutable snapshot, so it sees a consistent view even while background threads keep writing, and it publishes its own writes atomically when it finishes.

> [!SENIOR]
> Connect it to features: snapshot isolation is what lets composition run while other threads keep writing state, and it is why Compose UI code needs no locks. Also be clear about the limit: the global snapshot gives isolation, not atomic read-modify-write.

### Q3. Is it safe to update Compose state from a background thread?

Writing is safe: the value goes into the global snapshot, apply notifications are batched onto the main thread, and recomposition happens on the frame clock. Composition already in progress keeps seeing the old value until the next frame.

What is not safe is concurrent read-modify-write, such as `count++` from two threads, which can lose an update. Options: guard the read and write with a lock, confine updates to one thread or one coroutine, or, in the usual architecture, keep the state in a ViewModel `MutableStateFlow` and use `update { }`, which is an atomic compare-and-set loop.

### Q4. What is the difference between `remember`, `rememberSaveable`, `retain` and a ViewModel?

They differ in lifetime and in what they can hold.

| | Survives | Holds |
| --- | --- | --- |
| `remember` | Recomposition, while the call site stays in the composition | Anything |
| `retain` | Also configuration changes, same instance | Non-serialisable objects without Activity, Context, View or Lifecycle references |
| `rememberSaveable` | Also configuration changes and process death, as an equal copy | Bundle-able values or values with a `Saver` |
| ViewModel | Configuration changes; scoped to an activity, fragment or navigation entry; process death only via `SavedStateHandle` | Screen state, business logic, coroutines in `viewModelScope` |

I choose by asking what happens if the value is lost. Recreatable from cheap inputs: `remember`. Expensive to rebuild but harmless to lose after process death: `retain`. User input the user would be annoyed to lose: `rememberSaveable`. Anything produced by business logic or shared across a screen: the ViewModel.

### Q5. What is `retain`, and when would you use it instead of a ViewModel?

`retain { }` arrived in Compose 1.10. It memoizes a value like `remember`, but when the activity is recreated for a configuration change the value is kept in a `RetainedValuesStore` and handed back to the new composition at the same position, as the same instance. It does not survive process death and does not serialise anything.

I use it for objects that belong to a UI component rather than a screen: a media player in a reusable video composable, a parser or highlighter cache, a heavy layout helper. A ViewModel would be the wrong shape there: it needs an owner and a key, it is scoped to the whole screen or navigation entry, and putting a component's player into the screen ViewModel couples unrelated layers.

The rules: never capture an activity, view or lifecycle (use `applicationContext`), do not retain something that came from `remember`, keep keys free of short-lived objects, and release resources in `RetainObserver.onRetired`.

### Q6. How does `rememberSaveable` work, and what are its limits?

It registers a value provider with the `SaveableStateRegistry`. On Android that registry is connected to the activity's `SavedStateRegistry`, so when the system asks the activity to save instance state, each provider's value is put into the `Bundle` under a key derived from its position in the composition. After recreation, the new composition reaches the same position, computes the same key and restores the value.

Limits: values must be storable in a `Bundle` or provided with a `Saver` (`listSaver`, `mapSaver`, or a `stateSaver` for `MutableState`), or be `@Serializable` and used with `rememberSerializable`. Restored values are copies. The whole `Bundle` crosses a Binder transaction, so large values risk `TransactionTooLargeException`; Android recommends keeping saved state well under 50 KB. Keys are positional, so if the composition structure changes between saving and restoring (different branch, different item order without keys), state can be restored to the wrong place or not at all.

### Q7. What does `derivedStateOf` do, and when is it the wrong tool?

It creates a state object whose value is computed from other state. It records which state objects the calculation read, caches the result, recalculates lazily when read after a dependency changed, and notifies its own readers only if the result actually changed.

The point is to convert a high-frequency input into a low-frequency output, so fewer scopes recompose:

```kotlin
val listState = rememberLazyListState()
val showScrollToTop by remember {
    derivedStateOf { listState.firstVisibleItemIndex > 3 }
}
```

`firstVisibleItemIndex` changes many times while scrolling; the boolean changes twice. It is the wrong tool when the output changes as often as the input (string concatenation, filtering a list that changes every time), because you pay for tracking and caching and gain nothing. It is a bug when it reads a non-state parameter without making it a `remember` key.

### Q8. Why does reading `viewModel.uiState.value` in a composable not update the UI?

Because `StateFlow` is not snapshot state. Reading its `value` triggers no read observer, so the scope has no dependency on it, and emissions invalidate nothing. You see the value from whenever the scope last ran for some other reason, which makes the bug intermittent.

Convert the flow to snapshot state with `collectAsStateWithLifecycle()`. It launches a collector in an effect tied to the lifecycle and writes each emission into a `MutableState`, which is tracked. For non-UI consumers such as tests, keep using the flow directly.

### Q9. What is `snapshotFlow` used for?

It turns snapshot state reads into a cold `Flow`. On collection it runs the block, records what it read, and re-runs the block whenever a snapshot apply changes any of those objects, emitting only distinct results.

Typical uses: debouncing a search query held in `TextFieldState`, sending an analytics event when a `LazyListState` scrolls past a threshold, saving a draft when typing pauses, or synchronising Compose state into a non-Compose system with flow operators. It runs inside a coroutine, usually in `LaunchedEffect` or in a ViewModel's scope.

```kotlin
LaunchedEffect(listState) {
    snapshotFlow { listState.firstVisibleItemIndex >= 10 }
        .filter { it }
        .first()                         // fire once
    analytics.log("feed_scrolled_past_10")
}
```

### Q10. What is state hoisting, and where should you hoist to?

Hoisting moves state from a composable to its caller and replaces it with a value parameter and an event callback, making the composable stateless. The caller becomes the single source of truth and can transform or validate changes.

Hoist to the lowest common ancestor of every composable that reads the state, and at least as high as the highest composable that writes it. Not higher: hoisting a text field's state into the ViewModel when only the field uses it adds plumbing, and hoisting scroll state to the screen root when only one list uses it widens the scope that recomposes. Often you offer both: a stateless overload and a stateful convenience overload that remembers its own state, like Material's components do.

### Q11. What is a plain state holder class, and when do you write one?

It is a regular class that groups related UI element state and the UI logic that operates on it, created and remembered by a `rememberXxxState()` function. `LazyListState`, `SheetState`, `DrawerState` and `TextFieldState` are examples. It is usually `@Stable`, holds `mutableStateOf` properties, exposes methods such as `toggle()` or `animateScrollToItem()`, and provides a `Saver` so `rememberSaveable` can persist it.

I write one when a composable's state grows beyond one or two values, when the caller needs to read or command it (a top bar button that collapses all expanded rows), or when the UI logic deserves unit tests. It differs from a ViewModel in scope and lifetime: it lives in the composition, has no business logic and can depend on Compose types.

### Q12. Where should each kind of state live in a screen?

I split it into three levels. Internal UI element state that nobody outside cares about stays inside the component with `remember`. UI element state the caller may need, such as scroll position or expanded rows, goes in a plain state holder, hoisted as far as needed. Screen UI state that comes from business logic (data, loading and error states, validation results) goes in the ViewModel, exposed as one `StateFlow<UiState>` or a few flows, and collected at the screen's route composable.

The rule of thumb is the kind of logic: UI logic (how to display) stays in the UI layer, business logic (what to display) goes to the ViewModel. User input sits in between: simple input can live in `rememberSaveable` or a `TextFieldState`; input that drives business logic (search, forms with server validation) is usually held in or mirrored to the ViewModel so it can be processed and saved with `SavedStateHandle`.

### Q13. How do mutation policies work, and when would you change the default?

A `SnapshotMutationPolicy` defines `equivalent`, which decides whether a write is a change at all, and `merge`, which decides how to combine conflicting writes from two snapshots. The default, structural equality, ignores writes of equal values and does not merge. Referential equality treats only a new instance as a change, useful for mutable objects. `neverEqualPolicy` invalidates on every write, useful for "pulse" signals where the same value written twice still means something.

I would write a custom policy with `merge` for values such as sets changed in several snapshots, where keeping both changes is the correct result. It is not a substitute for a lock: `merge` is skipped when both snapshots end with equivalent values, so two equal increments count once. In typical app code I change the policy rarely: if state is shared across threads, it usually belongs in a ViewModel flow instead.

### Q14. What is the difference between `mutableStateListOf` and `mutableStateOf(listOf())`?

`mutableStateOf(listOf(a, b))` holds a reference; readers are notified only when you assign a new list. It works well with immutable data: `items = items + c`. The common bug is storing a `MutableList` in it and calling `add`, which changes the content without a write, so nothing recomposes.

`mutableStateListOf()` returns a `SnapshotStateList`, a snapshot-aware mutable list: each `add`, `remove` or `set` is a tracked write and each read of an index or the size is a tracked read. Use it for local collections edited in place, such as a list of selected chips. For UI state coming from a ViewModel, prefer immutable lists replaced as a whole, which compare and debug more easily.

### Q15. A form loses its input when the user rotates the device or returns after a long time in the background. How do you fix it?

Rotation recreates the activity, and a long time in the background often means process death, so `remember` is not enough. For each field I decide where the truth lives. If the input is local to the UI (a comment box that is only sent on submit), `rememberSaveable` or `rememberTextFieldState()` (which is saveable) restores it after both events. If the input drives business logic (validation, a draft saved to the server), it lives in the ViewModel and is backed by `SavedStateHandle`, so it survives process death too.

I would test both paths: rotation in an instrumented test, and process death by killing the process with `adb shell am kill` while the app is in the background, then returning to it. "Don't keep activities" is a quick check of saved state, but it only destroys the activity, not the process.

> [!SENIOR]
> Point out what not to save: loaded data (reload it from the repository, which is the single source of truth) and anything large. Saved state is for user intent and identifiers, not for caches.

### Q16. How would you design state for a complex, reusable component such as a date range picker in a design system?

I would follow the Material pattern: a stateless `DateRangePicker(state: DateRangePickerState, ...)` plus `rememberDateRangePickerState(...)`. The state holder is a `@Stable` class with snapshot-backed properties for the selection, the displayed month and the input mode, methods for UI logic (select a day, move a month), validation rules passed in at construction (selectable dates, year range), and a `Saver` that stores only primitives (epoch days, mode).

The caller owns the holder, so a screen can read the selection, reset it, or drive it from a ViewModel by observing `snapshotFlow { state.selectedRange }`. The component never talks to a ViewModel. For tests, the holder is plain Kotlin and can be unit tested without a UI, and the composable is tested with a fake holder.

> [!SENIOR]
> Mention API evolution. A state holder class lets you add properties later without breaking callers, while a long parameter list of values and callbacks does not. That is why large component libraries use state objects for complex components and plain value plus callback pairs for simple ones.

### Q17. How does state survive in a `LazyColumn` when items scroll off screen?

`remember` state in an item is lost when the item leaves the composition, which happens when it scrolls far enough off screen (items may be kept briefly for reuse or prefetch, but you cannot rely on that). `rememberSaveable` state survives, because the lazy list wraps each item in a `SaveableStateHolder` keyed by the item key: when the item is disposed its saveable state is saved, and restored when an item with the same key comes back.

That only works with stable keys. With the default positional keys, inserting an item at the top shifts every position and state is restored to the wrong items. For anything important (expanded rows, a partially typed reply), the better answer is to hoist the state out of the item entirely, into a state holder or the ViewModel keyed by item id.

### Q18. What changed recently in Compose state APIs that a senior candidate should know?

A short list I would mention:

- `retain` in Compose 1.10, with `RetainObserver`, `RetainedEffect` and `@DoNotRetain`, filling the gap between `remember` and a ViewModel for configuration changes.
- State-based text fields: `TextFieldState` and `rememberTextFieldState()` with the Material 3 1.4 `TextField` overloads, which removed the value-plus-callback round trip that caused cursor jumps with asynchronous updates.
- `rememberSerializable` for kotlinx.serialization types alongside `rememberSaveable`.
- `SnapshotFlowManager` (Compose 1.11, experimental), an optional parameter to `snapshotFlow` that lets many flows share apply observers.
- Several snapshot and `derivedStateOf` correctness fixes in 1.11 and 1.12 (nested derived state invalidation, a derived state leak), which matter if you see odd behaviour on older versions.

## Problem solving

### Problem 1: Audit the state of a checkout screen

Classify each piece of state and say where it should live and with which API. Then fix the code.

```kotlin
@Composable
fun CheckoutScreen(viewModel: CheckoutViewModel) {
    val cart = viewModel.cart.value                          // StateFlow<CartUi>
    var promoCode by remember { mutableStateOf("") }
    var promoResult by remember { mutableStateOf<PromoResult?>(null) }
    var showSummary by remember { mutableStateOf(true) }
    val scrollState = rememberScrollState()
    val total = remember { cart.items.sumOf { it.price * it.quantity } }
    val context = LocalContext.current
    val paymentSheet = remember { PaymentSheetController(context) }
    // ...
}
```

#### Solution

| State | Kind | Problem | Fix |
| --- | --- | --- | --- |
| `cart` | Screen state from business logic | `StateFlow.value` read is not tracked: the screen never updates | `collectAsStateWithLifecycle()` at the route |
| `promoCode` | User input that drives business logic | Lost on rotation and process death | `TextFieldState` in the ViewModel, saved through `SavedStateHandle`, or `rememberTextFieldState()` if validation stays local |
| `promoResult` | Result of business logic (server validation) | Computed in the UI, lost on rotation | Part of the ViewModel's `CheckoutUiState` |
| `showSummary` | UI element state, user-visible | Lost on rotation | `rememberSaveable` |
| `scrollState` | UI element state | None: `rememberScrollState` is already saveable | Keep |
| `total` | Derived from screen state | `remember` without keys: stuck at the first cart forever | Compute in the ViewModel as part of the UI state (it is business logic: currency, discounts) |
| `paymentSheet` | Activity-bound controller | Captures the activity context in a `remember`; recreated on rotation | Create it at the activity or route level with the lifecycle it needs, or use an `ActivityResultLauncher`-based API; never `retain` it |

```kotlin
data class CheckoutUiState(
    val lines: List<CartLineUi> = emptyList(),
    val totalText: String = "",
    val promo: PromoUi = PromoUi.None,
    val isPlacingOrder: Boolean = false,
)

@HiltViewModel
class CheckoutViewModel @Inject constructor(
    private val savedState: SavedStateHandle,
    private val cartRepo: CartRepository,
    private val promoRepo: PromoRepository,
) : ViewModel() {

    val promoCode: TextFieldState = TextFieldState(savedState["promo"] ?: "")

    private val promo = MutableStateFlow<PromoUi>(PromoUi.None)

    val uiState: StateFlow<CheckoutUiState> =
        combine(cartRepo.observeCart(), promo) { cart, promo ->
            CheckoutUiState(
                lines = cart.lines.map { it.toUi() },
                totalText = cart.totalAfter(promo).format(),
                promo = promo,
            )
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), CheckoutUiState())

    init {
        viewModelScope.launch {
            snapshotFlow { promoCode.text.toString() }
                .collect { savedState["promo"] = it }   // survives process death
        }
    }

    private var promoJob: Job? = null

    fun applyPromo() {
        promoJob?.cancel()                      // an older check must not overwrite a newer one
        promoJob = viewModelScope.launch {
            promo.value = PromoUi.Checking
            // validate() returns network failures as a result, it does not throw
            promo.value = promoRepo.validate(promoCode.text.toString()).toUi()
        }
    }
}

@Composable
fun CheckoutRoute(viewModel: CheckoutViewModel = hiltViewModel()) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    var showSummary by rememberSaveable { mutableStateOf(true) }
    CheckoutScreen(
        state = state,
        promoCode = viewModel.promoCode,
        showSummary = showSummary,
        onToggleSummary = { showSummary = !showSummary },
        onApplyPromo = viewModel::applyPromo,
    )
}
```

The screen composable is now stateless apart from scroll state, previewable with a fake `CheckoutUiState`, and every value has one owner whose lifetime matches what the user expects.

### Problem 2: The filter that ignores the slider

A product list shows only items under a maximum price chosen on a slider in the parent. Users report that moving the slider does nothing. Explain and fix, and say whether `derivedStateOf` is the right tool.

```kotlin
@Composable
fun ProductList(products: List<ProductUi>, maxPrice: Int) {
    val visible by remember {
        derivedStateOf { products.filter { it.priceMinor <= maxPrice } }
    }
    LazyColumn {
        items(visible, key = { it.id }) { ProductRow(it) }
    }
}
```

#### Solution

`products` and `maxPrice` are plain parameters, not state objects. The `remember` has no keys, so the lambda (and the values it captured on first composition) is created once. `derivedStateOf` tracks only state reads, and there are none, so it never recomputes. The list is frozen at the first `maxPrice` and the first product list.

`derivedStateOf` is also the wrong tool: the output changes whenever an input changes, so there are no invalidations to save. The correct fix is to recompute when inputs change:

```kotlin
@Composable
fun ProductList(products: List<ProductUi>, maxPrice: Int) {
    val visible = remember(products, maxPrice) {
        products.filter { it.priceMinor <= maxPrice }
    }
    LazyColumn {
        items(visible, key = { it.id }) { ProductRow(it) }
    }
}
```

Better still, filtering is business logic: the slider value goes to the ViewModel, which combines it with the product flow, so filtering runs off the main thread and is unit tested.

`derivedStateOf` would be right if the slider state itself were read inside (for example a `SliderState` passed down) and the output changed less often than the input, such as "how many price buckets are visible", which changes only when the value crosses a bucket boundary. In that case read the state inside the lambda and key the `remember` on any plain parameters.

### Problem 3: Lost uploads count

Several upload workers report completion into a counter shown in a badge. The badge sometimes shows 9 after 10 uploads.

```kotlin
class UploadTracker {
    var completed by mutableIntStateOf(0)
        private set

    suspend fun upload(files: List<File>, api: Api) = coroutineScope {
        files.forEach { file ->
            launch(Dispatchers.IO) {
                api.upload(file)
                completed++          // called concurrently
            }
        }
    }
}
```

#### Solution

`completed++` is a read followed by a write in the global snapshot. Two coroutines on different IO threads can both read 8 and both write 9. Snapshot writes are thread-safe individually, but the pair is not atomic.

Three fixes, from most local to most architectural:

```kotlin
// 1. A lock around the read-modify-write.
class UploadTracker {
    private val lock = Any()
    var completed by mutableIntStateOf(0)
        private set

    fun onUploaded() {
        synchronized(lock) { completed++ }      // read and write are now one step
    }
}

// 2. Confine every update to one thread.
class MainThreadUploadTracker {
    var completed by mutableIntStateOf(0)
        private set

    suspend fun onUploaded() = withContext(Dispatchers.Main) { completed++ }
}

// 3. Usual app architecture: the ViewModel owns a MutableStateFlow and updates atomically.
class UploadViewModel : ViewModel() {
    private val _completed = MutableStateFlow(0)
    val completed: StateFlow<Int> = _completed.asStateFlow()
    fun onUploaded() = _completed.update { it + 1 }
}
```

A tempting variant of fix 1 is still wrong: `completed = atomicInteger.incrementAndGet()` makes the count atomic but not the write that follows it. Thread A gets 9, thread B gets 10 and writes first, then A writes 9, and the badge stays at 9. I would choose fix 3 in production: upload progress is business state, belongs in the ViewModel or a repository, and `MutableStateFlow.update` is atomic and easy to test with Turbine. The badge collects it with `collectAsStateWithLifecycle()`.

## Recap

- `mutableStateOf` returns a snapshot state object with versioned records; reads and writes are reported to the current snapshot's observers, which is how Compose builds dependencies.
- Snapshots are MVCC: isolated, copy-on-write, applied like commits, with mutation policies deciding equivalence and merges. Composition runs in its own snapshot and never sees torn state.
- Writing state from any thread is safe; read-modify-write is not atomic. Use a lock, one thread, or `MutableStateFlow.update`; a merge policy does not make increments atomic.
- `StateFlow.value` is not tracked in composition; convert with `collectAsStateWithLifecycle()`, which stops collecting below `STARTED`.
- `remember` survives recomposition; `retain` (Compose 1.10) also survives configuration changes as the same instance; `rememberSaveable` survives process death as a copy through the `Bundle`; the ViewModel owns screen state and business logic.
- Keep saved state small (ids and user input), never retain activity-bound objects, and give lazy items stable keys so saveable item state is restored correctly.
- `derivedStateOf` reduces invalidations when output changes less often than input; wrap it in `remember` and key it on plain parameters. `snapshotFlow` turns state reads into a distinct, cold `Flow`.
- Hoist state to the lowest common ancestor of its readers and writers; offer stateless components with stateful overloads, and group complex UI element state in `@Stable` holder classes with a `Saver`.
- UI logic and UI element state stay in the composition; business logic and screen UI state live in the ViewModel and are collected at the route.
