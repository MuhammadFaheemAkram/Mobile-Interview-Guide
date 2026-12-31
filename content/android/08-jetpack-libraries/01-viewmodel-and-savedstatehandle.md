---
title: ViewModel & SavedStateHandle
summary: How a ViewModel survives configuration changes through ViewModelStore and its owners, how scoping and clearing really work, factories and CreationExtras, viewModelScope, and what SavedStateHandle restores after process death and what it cannot.
level: core
tags: [android, kotlin, jetpack, viewmodel, savedstatehandle, lifecycle, process-death, architecture]
checked: 2026-12-23
---

## Overview

A school timetable has five tabs, Monday to Friday. The app opens on Monday, and every other tab shows Monday's lessons too.

```kotlin
HorizontalPager(state = pagerState) { page ->
    val vm: LessonsViewModel = viewModel { LessonsViewModel(days[page]) }
    LessonList(vm.lessons)
}
```

The code reads as if each page builds its own ViewModel. In fact the block in braces ran once, for Monday. `viewModel()` first looks in a store that belongs to the whole screen, under a key made from the class name. Tuesday asked with the same key and received Monday's object. One argument, `key = "day-$page"`, separates the tabs, and then all five objects live as long as the screen. Could a single page own its ViewModel instead?

`ViewModel` is the Jetpack class that holds screen state and logic outside the UI, so that it survives configuration changes such as rotation, resizing and theme switches. `SavedStateHandle` is the key-value store attached to a ViewModel that survives something a ViewModel cannot: **system-initiated process death**.

"ViewModel survives rotation" is the junior answer. Senior interviews go on to:

- **how** it survives: the `ViewModelStore` retained across the activity's recreation,
- **when** it is cleared, and in what order,
- the boundary between ViewModel, `SavedStateHandle`, `rememberSaveable`, `retain` and persistent storage,
- newer pieces: Kotlin Multiplatform, and scoping to Navigation 3 entries and arbitrary composables.

The Architecture section (MVVM, MVI) covers UI state and events inside a ViewModel, the Lifecycle topic covers `Lifecycle` and `LiveData`, and Android Fundamentals covers configuration changes and process death as platform behaviour. This page is about the mechanism and the API.

## How it works under the hood

### The three pieces: ViewModel, ViewModelStore, ViewModelStoreOwner

```mermaid
flowchart TD
  O["ViewModelStoreOwner: Activity, Fragment, NavBackStackEntry, Nav3 entry"] --> S["ViewModelStore: map of key to ViewModel"]
  S --> V1["DefaultKey:com.example.HomeViewModel"]
  S --> V2["DefaultKey:com.example.CartViewModel"]
  P["ViewModelProvider: owner store, factory, extras"] -->|"get key or create"| S
  F["Factory: create with modelClass and CreationExtras"] --> P
```

- A **`ViewModelStore`** is little more than a `MutableMap<String, ViewModel>` with a `clear()` method that clears every ViewModel in it.
- A **`ViewModelStoreOwner`** is anything that has a `viewModelStore` and decides when to clear it. `ComponentActivity`, `Fragment` and Navigation's `NavBackStackEntry` are owners. Navigation 3 entries become owners through `rememberViewModelStoreNavEntryDecorator()`, and since Lifecycle 2.11, `rememberViewModelStoreOwner()` makes any composable scope an owner.
- **`ViewModelProvider`** looks up a key in the owner's store. If a ViewModel of the right class is there, it returns it. Otherwise it asks the **factory** to create one, passing **`CreationExtras`**, and stores it. The default key is `"androidx.lifecycle.ViewModelProvider.DefaultKey:"` plus the class's canonical name, which is why two `by viewModels<HomeViewModel>()` calls in the same owner return the same instance.

So "a ViewModel survives rotation" really means: **the store survives the recreation of its owner, and the provider finds the existing instance in it.**

### How the store survives a configuration change

For an activity, the mechanism is the non-configuration instance, a hook that predates Jetpack:

1. On a configuration change, the system destroys and recreates the activity. Before destroying it, `ActivityThread` calls `onRetainNonConfigurationInstance()`. `ComponentActivity` implements it to return an object holding its `ViewModelStore`.
2. `ActivityThread` keeps that object in the `ActivityClientRecord` while the old activity is destroyed and the new instance is created **in the same process**.
3. The new activity's `getViewModelStore()` first checks `getLastNonConfigurationInstance()` and adopts the retained store.
4. When the old activity's lifecycle reaches `ON_DESTROY`, `ComponentActivity` clears the store **only if `isChangingConfigurations()` is false**, which means the activity is finishing or the system destroyed this instance without recreating it at once (the "Don't keep activities" developer option does this).

```mermaid
sequenceDiagram
  participant AT as ActivityThread
  participant A1 as OldActivity
  participant VS as ViewModelStore
  participant A2 as NewActivity
  AT->>A1: onRetainNonConfigurationInstance
  A1-->>AT: NonConfigurationInstances holding the store
  AT->>A1: onDestroy, isChangingConfigurations is true
  Note over A1,VS: store is not cleared
  AT->>A2: create with lastNonConfigurationInstances
  A2->>VS: getViewModelStore adopts the retained store
  A2->>VS: ViewModelProvider get HomeViewModel returns same instance
```

Two consequences interviewers like:

- The retained object lives in **process memory**. If the process dies, it is gone. That is why a ViewModel does not survive process death and why `SavedStateHandle` exists.
- If the activity handles a configuration change itself (`android:configChanges`, or the Android 17 default of no restart for keyboard, navigation, touchscreen and colour mode changes in apps targeting API 37), it is not recreated at all, and the ViewModel is simply untouched.

### Fragments and navigation destinations

Fragments and navigation entries do not have their own non-configuration hook. They piggyback on the activity's store:

- The `FragmentManager` keeps a `FragmentManagerViewModel`, itself a ViewModel stored in the **activity's** store (or the parent fragment's), which holds one child `ViewModelStore` per fragment, keyed by the fragment's internal id. A rotation keeps it all, because the activity's store is kept. When a fragment is really removed (not just its view destroyed, and not a configuration change), the manager clears that fragment's store.
- Navigation's `NavController` keeps a `NavControllerViewModel` in the host's store, holding one `ViewModelStore` per `NavBackStackEntry` id. The entry's store is cleared when the entry is popped off the back stack and its lifecycle reaches `DESTROYED`.
- Navigation 3's `rememberViewModelStoreNavEntryDecorator()` does the same for each entry in the back stack you own, clearing the entry's store when the key is removed from the back stack.

A fragment on the back stack keeps its ViewModels even though its view is destroyed. That is the right behaviour (coming back restores the screen's data), but it also means a deep back stack keeps every screen's ViewModel in memory.

### When a ViewModel is cleared, and in what order

| Owner | Store cleared when | Not cleared when |
| --- | --- | --- |
| Activity | Activity finishes (back, `finish()`, task removed while process alive) | Configuration change recreation |
| Fragment | Fragment removed or its host destroyed for good | Configuration change; fragment on back stack with view destroyed |
| Nav2 `NavBackStackEntry` | Entry popped and destroyed | Entry under another destination; configuration change |
| Nav3 entry (with decorator) | Key removed from the back stack | Key still in the back stack |
| `rememberViewModelStoreOwner` (2.11) | Composable leaves composition for good | Configuration change |

On clear, `ViewModel.clear()` runs the cleanup in a fixed order: closeables registered **with a key** (`addCloseable(key, closeable)`), then closeables registered without a key, then `onCleared()`. `viewModelScope` is itself registered as a keyed `AutoCloseable`, so its coroutines are cancelled before your `onCleared()` runs. After clearing, the ViewModel must not be used again; adding a closeable to a cleared ViewModel closes it immediately.

### Factories and CreationExtras

A ViewModel with constructor parameters needs a `ViewModelProvider.Factory`. Since Lifecycle 2.5, the factory method receives **`CreationExtras`**, a typed map that the owner fills with what the ViewModel might need:

| Key | Value | Provided by |
| --- | --- | --- |
| `APPLICATION_KEY` | The `Application` | Activity, Fragment, `NavBackStackEntry` |
| `SAVED_STATE_REGISTRY_OWNER_KEY` | The owner's `SavedStateRegistryOwner` | Owners that support saved state |
| `VIEW_MODEL_STORE_OWNER_KEY` | The owner itself | All owners |
| `DEFAULT_ARGS_KEY` | Intent extras, fragment arguments, navigation arguments as a `Bundle` | Activity, Fragment, `NavBackStackEntry` |
| `ViewModelProvider.VIEW_MODEL_KEY` | The key the ViewModel is stored under | `ViewModelProvider` |

The point of extras is that **factories became stateless and reusable**: one factory instance can create ViewModels for any owner, because everything owner-specific arrives in the extras at creation time. `createSavedStateHandle()` is an extension on `CreationExtras` that uses the saved state registry owner, the store owner and the default args to create a `SavedStateHandle` wired to the right owner. Lifecycle 2.9 and 2.10 made extras easier to work with (map-like operators such as `+`, and a `CreationExtras { }` builder), so you can add your own keys for custom dependencies.

Hilt hides all of this: `@HiltViewModel` classes are created by a Hilt factory that uses the extras to build the `SavedStateHandle` and injects the rest from the graph. Assisted injection (`@HiltViewModel(assistedFactory = ...)`) covers runtime parameters.

### `viewModelScope`

`viewModelScope` is a `CoroutineScope` tied to the ViewModel's lifetime:

- Its context is `SupervisorJob() + Dispatchers.Main.immediate`. `SupervisorJob` so one failed child does not cancel the others; `Main.immediate` so code that starts on the main thread runs without an extra dispatch.
- It is created lazily and registered as a keyed closeable, so `clear()` cancels it.
- On platforms without a main dispatcher (some Kotlin Multiplatform targets), the dispatcher part falls back to `EmptyCoroutineContext`; the `SupervisorJob` stays.
- Since Lifecycle 2.8, the scope can be passed to the `ViewModel` constructor, which lets you choose `Dispatchers.Main` instead of `Main.immediate` or pass `backgroundScope` from `runTest` in tests.

Uncaught exceptions in a `launch` inside `viewModelScope` go to the thread's uncaught exception handler and crash the app, because there is no `CoroutineExceptionHandler` installed by default. The Concurrency section covers exception handling.

### SavedStateHandle: from ViewModel to Bundle and back

`SavedStateHandle` is a map of keys to values that is saved through the owner's **`SavedStateRegistry`**, the same mechanism `onSaveInstanceState` uses.

```mermaid
flowchart LR
  VM["ViewModel writes handle query = shoes"] --> H["SavedStateHandle map"]
  H -->|"SavedStateProvider at onSaveInstanceState"| R["SavedStateRegistry Bundle"]
  R -->|"Binder"| SS["system_server keeps the Bundle with the activity record"]
  SS -->|"Process killed in background, user returns"| N["New process, new Activity"]
  N --> R2["SavedStateRegistry restored from Bundle"]
  R2 --> H2["New ViewModel gets a handle with query = shoes"]
```

1. When the ViewModel is created, `createSavedStateHandle()` looks in the owner's `SavedStateRegistry` for a bundle saved under this ViewModel's key. If one exists (after process death), the handle starts with those values; otherwise it starts with the default args (intent extras, fragment arguments or navigation arguments).
2. The handle registers a `SavedStateProvider` with the registry.
3. When the owner saves state (`onSaveInstanceState`, which on modern versions runs after `onStop`), the provider writes the handle's current map into the registry's `Bundle`, which goes to `system_server` with the activity record.
4. If the system kills the process while the app is in the background and the user returns, the activity is recreated in a new process with that `Bundle`, and step 1 restores the values.

What that implies:

- **Types**: values must be `Bundle`-compatible: primitives, `String`, `Parcelable`, `Serializable`, arrays and `ArrayList`s of them, `Bundle`, `Size`. For other types use `@Parcelize`, `setSavedStateProvider()`, the `saved { }` delegate with kotlinx.serialization (Lifecycle 2.9), or the Compose `saveable` delegate with a `Saver`.
- **Size**: the bundle travels over Binder. The Binder transaction buffer is about 1 MB shared by all in-flight transactions of the process, and since Android 7.0 an oversized saved state crashes with `TransactionTooLargeException` when the activity stops. Keep saved state small: ids, queries, selections, scroll anchors. Never lists of results, images or anything you can reload.
- **Timing**: values are captured when state is saved, around `onStop`. A write after that may not be captured if the process is killed before the next save.
- **Scope of survival**: saved state is tied to the task. It survives system-initiated process death, but not a user swiping the task away, a force stop or a reboot, which are "user-initiated dismissal" and start fresh by design.

### SavedStateHandle APIs

| API | Use |
| --- | --- |
| `get<T>(key)`, `set(key, value)`, `contains`, `remove`, `keys()` | Plain map access |
| `getStateFlow(key, initial)` | Read-only `StateFlow` that updates when the key is set |
| `getMutableStateFlow(key, initial)` (2.9) | Read and write; writing `.value` updates the handle. Not mixable with `getLiveData` on the same key |
| `getLiveData(key)` | `MutableLiveData` backed by the handle |
| `saved { }` delegate (2.9) | Lazy property for `@Serializable` classes via kotlinx.serialization; nullable support in 2.10 |
| `saveable { }` delegate (`lifecycle-viewmodel-compose`) | Store Compose `State` with a `Saver`, for example `TextFieldState` |
| `setSavedStateProvider(key, provider)` | Custom save logic for an object you cannot make `Bundle`-compatible |
| `toRoute<T>()` (Navigation) | Decode type-safe navigation arguments from the handle |

### What survives what

| Mechanism | Configuration change | System process death | User dismisses task | Good for |
| --- | --- | --- | --- | --- |
| `remember` | No | No | No | Transient UI objects |
| `retain` (Compose 1.10) | Yes | No | No | Non-serialisable UI-scoped objects (a player, a large bitmap) |
| `rememberSaveable` | Yes | Yes | No | Small UI element state (expanded, scroll, text) |
| `ViewModel` field | Yes | No | No | Screen state, in-flight work, caches |
| `SavedStateHandle` | Yes | Yes | No | Small state needed to rebuild the screen: ids, query, filters |
| Room, DataStore, files | Yes | Yes | Yes | Data the user would be upset to lose |

The senior summary: **the ViewModel holds the state, `SavedStateHandle` holds the minimum needed to rebuild it, and the database holds anything that must outlive the task.** After process death, the ViewModel is new, reads the id and query from the handle, and reloads the rest from the repository.

### ViewModel and Kotlin Multiplatform

Since Lifecycle 2.8, `ViewModel`, `ViewModelStore`, `ViewModelStoreOwner` and `ViewModelProvider` ship as Kotlin Multiplatform artifacts (`ViewModelProvider.create()` replaces the Android-only constructors in common code). `SavedStateHandle` and the testing artifacts followed in 2.9, and in 2.11 ViewModel Compose and ViewModel Navigation 3 support all KMP targets. On Android nothing changes; in shared code you can write ViewModels once and use them from Compose Multiplatform. On iOS, a ViewModel needs an owner and someone to call `clear()`, typically a small wrapper tied to a SwiftUI view's lifetime. The Kotlin Multiplatform topic covers sharing strategy.

### What never to hold in a ViewModel

| Never hold | Why | Instead |
| --- | --- | --- |
| `Activity`, `Fragment`, `View`, `Context` of an activity | The ViewModel outlives them across recreation: a leak of the whole destroyed hierarchy | Pass data in, expose state out; use `Application` only through DI when truly needed |
| `Lifecycle`, `LifecycleOwner`, `NavController` | Belong to a UI instance that will be recreated | Emit navigation as state or events handled by the UI |
| `Resources` or formatted strings | Configuration-dependent (locale, dark mode, font scale), stale after a change | Expose resource ids or a `UiText` type resolved in the UI |
| Callbacks or lambdas from the UI | Capture the activity or composable | Expose `StateFlow`; the UI calls ViewModel functions |
| Large bitmaps or unbounded caches | Survive as long as the screen is on the back stack | Image loader caches, bounded memory caches |
| Composable or UI element state (focus, scroll, animation) | Lives in composition | `remember`, `rememberSaveable`, state holders |

> [!NOTE]
> `AndroidViewModel` receives the `Application` and is safe from activity leaks, but it ties the ViewModel to Android and makes it harder to unit test. Prefer injecting the specific dependency (a repository, a `StringProvider`) over reaching for the `Application`.

## Code examples

### A screen ViewModel with saved query and reloaded data

```kotlin
@HiltViewModel
class SearchViewModel @Inject constructor(
    private val savedStateHandle: SavedStateHandle,
    private val repository: ProductRepository,
) : ViewModel() {

    // Small, essential, survives process death. Writing .value also writes the handle.
    private val query = savedStateHandle.getMutableStateFlow(KEY_QUERY, "")

    // Derived, potentially large: never saved, reloaded from the repository.
    @OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
    val uiState: StateFlow<SearchUiState> = query
        .debounce(300)
        .distinctUntilChanged()
        .flatMapLatest { q ->
            if (q.isBlank()) flowOf(SearchUiState.Idle)
            else repository.search(q)
                .map<List<Product>, SearchUiState> { SearchUiState.Results(q, it) }
                .onStart { emit(SearchUiState.Loading(q)) }
                .catch { emit(SearchUiState.Error(q, it.message)) }
        }
        .stateIn(
            scope = viewModelScope,
            // Keep upstream alive for 5 s after the last collector stops, so a
            // configuration change (collector gone for well under a second) does
            // not restart the search.
            started = SharingStarted.WhileSubscribed(5_000),
            initialValue = SearchUiState.Idle,
        )

    val currentQuery: StateFlow<String> = query.asStateFlow()

    fun onQueryChange(newQuery: String) {
        query.value = newQuery
    }

    private companion object {
        const val KEY_QUERY = "query"
    }
}
```

After rotation, the same instance is returned and `uiState` keeps its value. After process death, a new instance reads `"query"` from the restored handle and the search runs again, so the user sees the same results without the app saving them.

### A factory with CreationExtras, without a DI framework

```kotlin
class DetailViewModel(
    private val itemId: String,
    private val repository: ItemRepository,
    private val savedStateHandle: SavedStateHandle,
) : ViewModel() {

    companion object {
        // A custom key for a dependency that the owner does not provide.
        val REPOSITORY_KEY = object : CreationExtras.Key<ItemRepository> {}

        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                val handle = createSavedStateHandle() // owner, registry and default args from extras
                DetailViewModel(
                    itemId = checkNotNull(handle.get<String>("itemId")),
                    repository = checkNotNull(this[REPOSITORY_KEY]),
                    savedStateHandle = handle,
                )
            }
        }
    }
}

class DetailActivity : ComponentActivity() {
    private val viewModel: DetailViewModel by viewModels(
        factoryProducer = { DetailViewModel.Factory },
        extrasProducer = {
            // Default extras (application, saved state owner, intent extras) plus ours.
            defaultViewModelCreationExtras + MutableCreationExtras().apply {
                set(DetailViewModel.REPOSITORY_KEY, (application as App).container.itemRepository)
            }
        },
    )
}
```

The factory is a stateless singleton. Everything owner-specific, including `itemId` from the intent extras via `DEFAULT_ARGS_KEY`, arrives in the extras when the ViewModel is first created. On recreation the provider finds the existing instance and the factory is not called.

### Hilt, navigation arguments and assisted injection

```kotlin
// Type-safe Navigation Compose route.
@Serializable
data class ProductDetail(val productId: String)

@HiltViewModel
class ProductDetailViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    repository: ProductRepository,
) : ViewModel() {
    // Navigation puts the destination's arguments into the entry's SavedStateHandle.
    private val route = savedStateHandle.toRoute<ProductDetail>()

    val product: StateFlow<ProductUi?> = repository.observe(route.productId)
        .map { it?.toUi() }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)
}

// When the argument does not come from navigation (a dialog, a pager page,
// a Navigation 3 key), use assisted injection instead.
@HiltViewModel(assistedFactory = ReviewViewModel.Factory::class)
class ReviewViewModel @AssistedInject constructor(
    @Assisted private val reviewId: String,
    private val repository: ReviewRepository,
) : ViewModel() {

    @AssistedFactory
    interface Factory {
        fun create(reviewId: String): ReviewViewModel
    }
}

@Composable
fun ReviewScreen(reviewId: String) {
    val viewModel = hiltViewModel<ReviewViewModel, ReviewViewModel.Factory>(
        key = reviewId, // a different instance per review in the same owner
        creationCallback = { factory -> factory.create(reviewId) },
    )
    // ...
}
```

### Scoping: activity, fragment, nav graph and Compose

```kotlin
// Fragments sharing one ViewModel through the activity's store.
class CartFragment : Fragment(R.layout.fragment_cart) {
    private val sharedCart: CartViewModel by activityViewModels()
    private val own: CartScreenViewModel by viewModels() // this fragment's store
}

// Fragments sharing a ViewModel for the lifetime of a navigation graph.
class CheckoutAddressFragment : Fragment(R.layout.fragment_address) {
    private val checkout: CheckoutViewModel by navGraphViewModels(R.id.checkout_graph)
}
```

```kotlin
// Navigation Compose: a ViewModel scoped to a parent graph, shared by its screens.
@Serializable data object CheckoutGraph
@Serializable data object Address
@Serializable data object Payment

fun NavGraphBuilder.checkoutGraph(navController: NavController) {
    navigation<CheckoutGraph>(startDestination = Address) {
        composable<Address> { entry ->
            val parent = remember(entry) { navController.getBackStackEntry<CheckoutGraph>() }
            val checkout: CheckoutViewModel = hiltViewModel(parent)
            AddressScreen(checkout, onNext = { navController.navigate(Payment) })
        }
        composable<Payment> { entry ->
            val parent = remember(entry) { navController.getBackStackEntry<CheckoutGraph>() }
            val checkout: CheckoutViewModel = hiltViewModel(parent)
            PaymentScreen(checkout)
        }
    }
}
```

```kotlin
// Navigation 3: each entry in the back stack gets its own ViewModelStore.
NavDisplay(
    backStack = backStack,
    onBack = { backStack.removeLastOrNull() },
    entryDecorators = listOf(
        rememberSaveableStateHolderNavEntryDecorator(),
        rememberViewModelStoreNavEntryDecorator(), // cleared when the key leaves the back stack
    ),
    entryProvider = entryProvider {
        entry<ProductKey> { key ->
            val vm = hiltViewModel<ReviewViewModel, ReviewViewModel.Factory>(
                creationCallback = { it.create(key.id) },
            )
            ReviewContent(vm)
        }
    },
)
```

```kotlin
// Lifecycle 2.11: one ViewModel per pager page, cleared when the page leaves
// the composition (also when it is swiped far enough away), kept across
// configuration changes.
@Composable
fun StoriesPager(storyIds: List<String>) {
    val pagerState = rememberPagerState { storyIds.size }
    val provider = rememberViewModelStoreProvider()
    HorizontalPager(state = pagerState) { page ->
        val owner = rememberViewModelStoreOwner(key = storyIds[page], provider = provider)
        CompositionLocalProvider(LocalViewModelStoreOwner provides owner) {
            val vm: StoryViewModel = viewModel(factory = StoryViewModel.factory(storyIds[page]))
            StoryPage(vm)
        }
    }
}
```

### Saving non-primitive state: `saved`, `saveable` and a custom provider

```kotlin
@Serializable
data class FilterState(
    val categories: Set<String> = emptySet(),
    val maxPrice: Int? = null,
    val sort: Sort = Sort.Relevance,
)

class CatalogViewModel(private val handle: SavedStateHandle) : ViewModel() {

    // kotlinx.serialization-backed, lazy: nothing is written until first access.
    var filters by handle.saved { FilterState() }
        private set

    // Compose State with a Saver (lifecycle-viewmodel-compose).
    @OptIn(SavedStateHandleSaveableApi::class)
    val searchField: TextFieldState by handle.saveable(saver = TextFieldState.Saver) {
        TextFieldState()
    }

    fun applyFilters(update: FilterState.() -> FilterState) {
        filters = filters.update()
    }
}

// An object you cannot make Bundle-compatible: provide your own save logic.
class DrawingViewModel(handle: SavedStateHandle) : ViewModel() {
    private val strokes: StrokeList = handle.get<Bundle>("strokes")
        ?.let(StrokeList::fromBundle)
        ?: StrokeList()

    init {
        // Called when the owner saves state; keep the output small.
        handle.setSavedStateProvider("strokes") { strokes.toCompactBundle() }
    }
}
```

### Cleaning up resources and controlling the scope

```kotlin
class PlayerViewModel(
    private val playerFactory: PlayerFactory,
    // Lifecycle 2.8+: the scope is a constructor parameter. Default keeps the
    // standard behaviour; tests can pass runTest's backgroundScope.
    scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
) : ViewModel(scope) {

    // Released automatically on clear, before onCleared().
    private val player: Player = playerFactory.create().also { p ->
        addCloseable("player", AutoCloseable { p.release() })
    }

    fun play(url: String) {
        viewModelScope.launch { player.prepareAndPlay(url) } // the scope passed above
    }

    override fun onCleared() {
        // Coroutines and closeables are already gone here. Use this only for
        // things that are not AutoCloseable, such as unregistering a listener.
    }
}
```

### Testing configuration changes and process death

```kotlin
class SearchViewModelTest {

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule() // sets Dispatchers.Main to a test dispatcher

    @Test
    fun query_survivesProcessDeath() {
        val repo = FakeProductRepository()
        viewModelScenario { SearchViewModel(createSavedStateHandle(), repo) }.use { scenario ->
            scenario.viewModel.onQueryChange("shoes")

            // Saves state, clears the ViewModel, and creates a new one from the
            // saved state, like the system does after process death.
            scenario.recreate()

            assertEquals("shoes", scenario.viewModel.currentQuery.value)
        }
    }
}
```

`ViewModelScenario` lives in `androidx.lifecycle:lifecycle-viewmodel-testing` (Lifecycle 2.9) and works in plain JVM tests. Before it existed, teams tested process death by constructing `SavedStateHandle(mapOf(...))` by hand (the constructors are now `@VisibleForTesting`), and on a device with `adb shell am kill <package>` after sending the app to the background.

## Pitfalls and interview traps

> [!TRAP]
> **"ViewModel survives process death."** It does not. The `ViewModelStore` is retained in process memory across recreation only. After the system kills the process in the background, the ViewModel is new; only what was in `SavedStateHandle` (or on disk) comes back.

> [!TRAP]
> **"A ViewModel is cleared when its activity's `onDestroy` is called."** Only when the activity is not being recreated for a configuration change, normally because it is finishing. On a configuration change, `onDestroy` runs but `isChangingConfigurations()` is true and the store is kept. For a fragment, `onDestroyView` never clears it; a fragment on the back stack keeps its ViewModels.

> [!WARNING]
> **Holding an `Activity`, `View` or activity `Context`** in a ViewModel, directly or through a captured lambda or listener, leaks the whole destroyed view hierarchy after the first rotation, and later calls touch a dead UI. LeakCanary reports it as a leak through the ViewModel's field.

> [!TRAP]
> **"Creating the ViewModel with its constructor is fine in Compose: `remember { MyViewModel() }`."** That bypasses the store: the object is not retained across configuration changes, is never cleared (so `viewModelScope` is never cancelled), and gets no `SavedStateHandle`. Always obtain ViewModels through `viewModel()`, `hiltViewModel()`, `by viewModels()` or a provider.

> [!WARNING]
> **Putting lists, bitmaps or JSON into `SavedStateHandle`.** The bundle goes over Binder; large saved state throws `TransactionTooLargeException` when the activity stops (since Android 7.0), often only on screens where users loaded a lot of data, so it ships unnoticed. Save ids and queries, reload the data.

> [!TRAP]
> **"`viewModelScope` work always finishes."** It is cancelled when the ViewModel is cleared, for example when the user presses back during an upload. Work that must complete regardless of the screen (sending a message, syncing an edit) belongs in an application-scoped coroutine scope or WorkManager, triggered from the ViewModel.

> [!TRAP]
> **"`viewModel()` inside a `LazyColumn` item or a pager page gives each item its own ViewModel."** All items share the same owner (the destination), and the default key is the class name, so every item gets the **same** instance. Use a key per item, an owner per item (`rememberViewModelStoreOwner` in Lifecycle 2.11), or better, keep item state in the screen's ViewModel.

> [!TRAP]
> **"`SharingStarted.WhileSubscribed(5000)` is an arbitrary convention."** The timeout keeps the upstream flow alive across a configuration change, when the UI's collector stops and restarts within a fraction of a second, so data is not refetched on every rotation, while still stopping work a few seconds after the user leaves for the background.

## Interview questions

### Q1. What is a ViewModel for, and what is it not for?

A ViewModel holds a screen's state and the logic that produces it, outside the UI classes, so it survives configuration changes and can be unit tested without Android UI. It exposes state (usually a `StateFlow` of a UI state type), accepts user actions as function calls, and runs work in `viewModelScope` that is cancelled when the screen is gone for good. It is not a place for UI objects (views, contexts, navigation controllers), not a persistence mechanism (it dies with the process), not a general-purpose singleton (its lifetime is a screen or a flow of screens), and not a replacement for the domain and data layers: in a well-layered app it delegates to repositories and use cases and stays thin.

### Q2. How does a ViewModel survive a configuration change?

Through the activity's non-configuration instance. Before a configuration-change recreation, `ActivityThread` calls `onRetainNonConfigurationInstance()`; `ComponentActivity` returns an object that holds its `ViewModelStore`. The framework keeps it in memory while the old activity is destroyed, then gives it to the new activity, whose `getViewModelStore()` adopts the same store. The old activity's `ON_DESTROY` observer clears the store only if `isChangingConfigurations()` is false. When the new activity asks `ViewModelProvider` for `HomeViewModel`, the provider finds the existing instance under its key and returns it without calling the factory. Fragments and navigation entries get the same effect indirectly: their stores live inside ViewModels (`FragmentManagerViewModel`, `NavControllerViewModel`) in the activity's store.

### Q3. When exactly is a ViewModel cleared?

When its owner is gone for good. For an activity, when it is destroyed for any reason other than a configuration change, normally because it finishes; for a fragment, when it is removed or its host is finishing; for a Navigation `NavBackStackEntry`, when the entry is popped and destroyed; for a Navigation 3 entry with the ViewModel store decorator, when its key leaves the back stack; for an owner created with `rememberViewModelStoreOwner`, when that composable leaves composition permanently. It is not cleared on configuration changes or when a fragment's view is destroyed while it sits on the back stack. On clear, keyed closeables close first (including `viewModelScope`, so coroutines are cancelled), then unkeyed closeables, then `onCleared()`.

### Q4. A ViewModel survives configuration changes. Why do we also need SavedStateHandle?

Because the ViewModel lives in process memory, and Android kills background processes to reclaim memory. When the user returns, the system recreates the activity in a new process and expects the app to look the same, but every ViewModel is new and empty. `SavedStateHandle` is saved into the activity's saved-state `Bundle`, which the system keeps outside the app process, so its values come back in the new process. The division of labour is: ViewModel fields hold the full state for fast configuration changes; the handle holds the small essential pieces (the id being viewed, the search query, selected filters) needed to rebuild that state after process death; the database holds what must survive even the user closing the app.

### Q5. How does SavedStateHandle work internally?

When the ViewModel is created through a factory, `createSavedStateHandle()` uses the `CreationExtras` to find the owner's `SavedStateRegistry`. If the registry has a bundle saved under this ViewModel's key (after process death), the handle starts with those values; otherwise it starts with the default args, which are the intent extras, fragment arguments or navigation arguments. The handle registers a `SavedStateProvider`, so when the owner saves state, the handle's map is written into the registry bundle and sent to `system_server` with the activity record. Values must therefore be `Bundle` types, or adapted through `@Parcelize`, a custom provider, the kotlinx.serialization `saved` delegate or the Compose `saveable` delegate. Flows from `getStateFlow` and `getMutableStateFlow` are just observable views over the same map.

### Q6. What should go into SavedStateHandle, and what are the limits?

Small, essential, hard-to-recompute input: identifiers, the current query, selected tab, filter choices, the step in a flow, a draft text the user typed. Not results, lists, images or anything a repository can reload. The saved state of an activity goes over Binder, whose transaction buffer is about 1 MB shared across the process, and on Android 7.0 and later an oversized bundle throws `TransactionTooLargeException` when the activity stops. That crash typically appears only for heavy users, so it slips through testing. Also remember that saved state survives system-initiated process death but not the user swiping the task away or a reboot; anything the user would be upset to lose goes to disk.

> [!SENIOR]
> I set a team rule: saved state stores keys, never values that can be reloaded. And I add a debug-build check that logs the size of each saved bundle (for example with a `FragmentLifecycleCallbacks` or registry provider that measures the parcel size) so oversized state is caught in QA rather than in Play vitals.

### Q7. What is `ViewModelProvider.Factory`, and why were `CreationExtras` introduced?

A factory creates ViewModels that have constructor parameters. Before Lifecycle 2.5, factories were constructed with the owner-specific values they needed (the application, the arguments, the saved state owner), so you needed a new factory per owner, and `AbstractSavedStateViewModelFactory` existed only to thread the saved state owner through. `CreationExtras` moved those values into a typed map passed to `create(modelClass, extras)`. The owner fills it with the application, the saved state registry owner, the store owner and the default args. Factories became stateless and shareable, the `viewModelFactory { initializer { } }` DSL became possible, and custom dependencies can be added with your own `CreationExtras.Key`. DI frameworks such as Hilt use exactly this to build the `SavedStateHandle` for each ViewModel.

### Q8. How do you scope ViewModels, and how do you share one between screens?

The scope is the owner whose store you use. In Views: `by viewModels()` in a fragment for that fragment, `by activityViewModels()` for the activity, `by navGraphViewModels(R.id.graph)` for a navigation graph. In Compose: `viewModel()` or `hiltViewModel()` use `LocalViewModelStoreOwner`, which Navigation sets to the current `NavBackStackEntry`; to share across a flow, pass the parent graph's entry (`navController.getBackStackEntry<CheckoutGraph>()`). With Navigation 3, `rememberViewModelStoreNavEntryDecorator` gives each entry its own store, and sharing is done by passing state through a higher-level holder or a parent store. I pick the narrowest scope that covers the data's lifetime: activity scope makes a ViewModel effectively app-lifetime in a single-activity app, which leaks state between flows.

### Q9. What dispatcher and job does `viewModelScope` use, and what happens to running work when the user leaves?

It uses `SupervisorJob() + Dispatchers.Main.immediate`. The supervisor job means one failed child does not cancel the others or the scope, and `Main.immediate` avoids an extra dispatch when already on the main thread, which matters for updating state synchronously in response to UI events. When the ViewModel is cleared, the scope is cancelled, so any running coroutine gets a `CancellationException` at its next suspension point. That is right for loading screen data and wrong for work that must complete, such as sending a message or saving an edit. Those I hand to an application-scoped `CoroutineScope` injected into the repository, or to WorkManager if they must survive process death. Since Lifecycle 2.8 the scope can be injected through the `ViewModel` constructor, which simplifies tests.

### Q10. Why must a ViewModel never hold a `Context`, `View` or `Activity`, and what about `AndroidViewModel`?

The ViewModel outlives the activity across configuration changes. If it references the activity, a view, or anything holding them (an adapter, a listener, a lambda that captured `this@Activity`), the destroyed activity and its entire view tree cannot be garbage collected after a rotation, and code may later call into a UI that no longer exists. `Resources` and formatted strings are subtler: they are tied to a configuration, so after a locale or dark mode change they are stale. `AndroidViewModel` gets the `Application`, which lives as long as the process, so it is leak-free, but it couples the ViewModel to Android and makes JVM tests harder. I inject narrow abstractions instead, such as a `StringResolver` or the repository that needs the context.

### Q11. How should a ViewModel expose state, and why is `WhileSubscribed(5000)` so common?

Expose a read-only `StateFlow` of an immutable UI state type, built either from a private `MutableStateFlow` updated with `update { }`, or by combining repository flows and converting with `stateIn`. The UI collects it with `collectAsStateWithLifecycle()` in Compose or `repeatOnLifecycle(STARTED)` in Views, so collection stops in the background. `stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initial)` keeps the upstream active for five seconds after the last collector stops. During a configuration change the collector disappears for well under a second, so the upstream is not restarted and data is not refetched; if the user leaves the app, work stops after five seconds instead of running forever. `Eagerly` or `Lazily` would keep upstream work running as long as the ViewModel lives, even in the background.

### Q12. Can you create a ViewModel with its constructor, or inject it into another class?

You can construct it, and tests do, but in app code that object is not a managed ViewModel: it is not in any store, so it is not retained across configuration changes, `onCleared` and `viewModelScope` cancellation never happen, and it gets no `SavedStateHandle` wired to saved state. `remember { MyViewModel() }` in Compose is the common version of this bug. Injecting a ViewModel into another class (a repository, another ViewModel) is also wrong: it ties a long-lived object to a screen-scoped one, which either leaks the ViewModel or uses it after it is cleared. ViewModels are obtained from a `ViewModelProvider` by the UI layer only; shared logic goes into a plain class injected into both.

### Q13. How do navigation arguments reach a ViewModel?

In Navigation (Nav2), the destination's arguments are the `NavBackStackEntry`'s default args, so they are in the `CreationExtras` as `DEFAULT_ARGS_KEY`, and `createSavedStateHandle()` copies them into the handle. With type-safe routes you decode them with `savedStateHandle.toRoute<ProductDetail>()`. That means the ViewModel gets its id from the handle, the id survives process death automatically, and tests can construct a handle with the arguments. In Navigation 3, the back stack key is an object you own; the ViewModel store decorator does not put the key into the handle, so you pass it explicitly, typically with Hilt assisted injection or a factory that receives the key. Either way, I avoid passing arguments through a shared singleton, which breaks after process death.

### Q14. How does Hilt create ViewModels, and when do you need assisted injection?

`@HiltViewModel` plus an `@Inject` constructor registers the ViewModel in Hilt's `ViewModelComponent`. `by viewModels()`, `hiltViewModel()` and friends use a Hilt factory that reads the `CreationExtras`, creates the `SavedStateHandle` for this owner, and injects everything else from the graph, with bindings scoped to `@ViewModelScoped` living exactly as long as the ViewModel. Assisted injection, with `@HiltViewModel(assistedFactory = ...)` and an `@AssistedFactory` interface, covers runtime parameters that are not in the saved state, such as an id passed to a dialog, a pager page, or a Navigation 3 key. You obtain it with `hiltViewModel<VM, Factory>(creationCallback = { it.create(id) })`, and give a distinct `key` when several instances of the same class live in one owner.

### Q15. What changed with ViewModel and Kotlin Multiplatform?

Since Lifecycle 2.8, `ViewModel`, `ViewModelStore`, `ViewModelStoreOwner` and `ViewModelProvider` are published as Kotlin Multiplatform artifacts, with `ViewModelProvider.create()` as the common entry point and Android-only factories such as `AndroidViewModelFactory` kept in the Android source set. Lifecycle 2.9 made `SavedStateHandle` and the testing artifacts multiplatform, and 2.11 brought ViewModel Compose and ViewModel Navigation 3 to all KMP targets. In practice a team can write a ViewModel in shared code and use it from Compose Multiplatform screens on Android, desktop and iOS. `viewModelScope` runs without `Dispatchers.Main.immediate` where there is no main dispatcher. On iOS with SwiftUI, someone must own a `ViewModelStore` and call `clear()` when the screen goes away, which is usually a small wrapper per screen. I would share ViewModels only when the UI is also shared or the iOS team is happy with Kotlin-first state holders.

### Q16. `onCleared()` versus `addCloseable()`: which do you use for cleanup?

I prefer `addCloseable()`. It ties a resource's cleanup to the ViewModel at the point where the resource is created, works from constructors and from objects composed into the ViewModel (a use case can register its own cleanup), and with a key the resource can be retrieved with `getCloseable(key)`. The clearing order is fixed: keyed closeables (which include `viewModelScope`), then unkeyed closeables, then `onCleared()`. So by the time `onCleared()` runs, coroutines are already cancelled, and it is too late to launch work there. Since Lifecycle 2.11, `onCleared()` is annotated `@EmptySuper`, signalling there is nothing to call in the superclass. I keep `onCleared()` for the rare cleanup that is not naturally an `AutoCloseable`.

### Q17. How do you test a ViewModel, including process death?

As a plain JVM unit test: construct it with fakes for its repositories, replace `Dispatchers.Main` with a test dispatcher through a JUnit rule (or inject `backgroundScope` from `runTest` through the constructor scope parameter), drive it through its public functions and assert on its `StateFlow`, with Turbine when I need intermediate states. For process death I use `ViewModelScenario` from `lifecycle-viewmodel-testing`: `viewModelScenario { SearchViewModel(createSavedStateHandle(), repo) }`, change state, call `recreate()`, which saves the handle, clears the old ViewModel and creates a new one from the saved state, then assert that the essential state came back. On a device I verify the real path once per critical screen: background the app and run `adb shell am kill <package>`, then reopen it from recents.

### Q18. When do you use `retain`, `rememberSaveable`, a ViewModel or `SavedStateHandle`?

By lifetime and by what kind of state it is. `rememberSaveable` is for small UI element state owned by a composable: whether a card is expanded, a scroll position, a text field; it survives configuration changes and process death. `retain` (Compose 1.10) is for objects scoped to a composable that must survive configuration changes but cannot be serialised, such as a media player or a large decoded bitmap; it does not survive process death. A ViewModel is for screen state and business logic that should be testable without UI and shared by several composables. `SavedStateHandle` is the ViewModel's channel for the small subset of its state that must survive process death. A rule of thumb: if the state is about how the UI looks, it lives in composition; if it is about what the screen shows and does, it lives in the ViewModel.

### Q19. Design the state handling for a three-step checkout flow that must survive rotation and process death.

I would scope one `CheckoutViewModel` to the checkout navigation graph (or to the flow's parent entry in Navigation 3), so the address, delivery and payment screens share it and it is cleared when the flow is left. It holds the full flow state in a `StateFlow<CheckoutState>`. In `SavedStateHandle` I store only what is needed to rebuild: the cart id, the chosen address id, the chosen delivery option, the current step, and any free text the user typed, using `saved {}` for a small serialisable draft. Prices, availability and the payment session are reloaded from repositories after process death, because they can change and should be revalidated anyway. Sensitive data such as card numbers never goes into saved state; the payment SDK owns that. The order submission itself runs outside the ViewModel, in WorkManager or an application-scoped scope, with an idempotency key saved to disk before the first request. Leaving the screen does not cancel it, and after a process kill the app checks the order's status or retries with the same key, so the order is neither lost nor duplicated. Tests cover each step with `ViewModelScenario.recreate()` in the middle of the flow.

> [!SENIOR]
> The senior trade-off to name is revalidation versus restoration: restoring exactly what the user saw after process death is tempting, but stale prices or expired sessions are worse than a short reload. I restore intent (what the user chose) and recompute facts (what it costs now), and I make that rule explicit in the team's architecture guide.

## Problem solving

### Problem 1: The search screen that forgets

Users report that if they search, switch to another app for a while and come back, the search box is empty and the results are gone, though rotation works fine. The ViewModel:

```kotlin
class SearchViewModel(private val repo: ProductRepository) : ViewModel() {
    private val query = MutableStateFlow("")
    val results = MutableStateFlow<List<Product>>(emptyList())

    fun onQueryChange(q: String) {
        query.value = q
        viewModelScope.launch { results.value = repo.search(q) }
    }
}
```

Explain the behaviour and fix it.

#### Solution

Rotation works because the ViewModel instance is retained in memory. Coming back "after a while" means the system killed the background process; the activity is recreated in a new process with its saved instance state, but this ViewModel saves nothing, so it starts empty. There is also a race: each keystroke launches a new search, and a slow response for an older query can overwrite a newer one.

Fix: keep the query in `SavedStateHandle`, derive the results from it with `mapLatest` (cancelling stale searches) and do not save the results, which are reloaded:

```kotlin
class SearchViewModel(
    private val handle: SavedStateHandle,
    private val repo: ProductRepository,
) : ViewModel() {

    val query: StateFlow<String> = handle.getStateFlow(KEY_QUERY, "")

    @OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
    val results: StateFlow<List<Product>> = query
        .debounce(300)
        .distinctUntilChanged()
        // Assumes repo.search handles its own failures: an exception here would
        // crash viewModelScope. A real screen models an error state as well.
        .mapLatest { q -> if (q.isBlank()) emptyList() else repo.search(q) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun onQueryChange(q: String) {
        handle[KEY_QUERY] = q
    }

    private companion object { const val KEY_QUERY = "query" }
}
```

After process death the handle restores `"query"`, `results` re-runs the search, and the user sees the same screen. If the text field uses `TextFieldState`, store it with the `saveable` delegate and derive the query with `snapshotFlow`. Cost: one search request on restore, which is the right trade-off against saving a potentially large result list into a Binder transaction. Verify with `ViewModelScenario.recreate()` in a unit test and `adb shell am kill` on a device.

### Problem 2: One ViewModel per pager page

A stories screen shows a `HorizontalPager`. Each page should load and play its own story. The code below plays the same story on every page, and the previous story keeps playing after swiping.

```kotlin
@Composable
fun Stories(ids: List<String>) {
    val pager = rememberPagerState { ids.size }
    HorizontalPager(state = pager) { page ->
        val vm: StoryViewModel = viewModel()
        LaunchedEffect(Unit) { vm.load(ids[page]) }
        StoryPage(vm)
    }
}
```

#### Solution

`viewModel()` uses `LocalViewModelStoreOwner`, which is the screen's navigation entry for every page, and the default key is the class name. So all pages share one `StoryViewModel`, and each page's `load` overwrites the others. The previous story keeps playing because the shared ViewModel is never cleared while the screen is on screen.

There are three fixes, with different lifetimes:

1. **Key per page**: `viewModel(key = "story-${ids[page]}")`. Each page gets its own instance in the screen's store, but they are all cleared only when the screen is popped, so memory grows with every page visited.
2. **Owner per page (Lifecycle 2.11)**: each page gets its own store that is cleared when the page leaves composition, and kept across configuration changes. Swiping far enough away counts, so coming back to that page loads it again.
3. **No per-page ViewModel**: one screen ViewModel manages a small window of page states (current, previous, next) and a single player, which is often the best design for media.

```kotlin
@Composable
fun Stories(ids: List<String>) {
    val pager = rememberPagerState { ids.size }
    val provider = rememberViewModelStoreProvider()
    HorizontalPager(state = pager, beyondViewportPageCount = 1) { page ->
        val owner = rememberViewModelStoreOwner(key = ids[page], provider = provider)
        CompositionLocalProvider(LocalViewModelStoreOwner provides owner) {
            val vm: StoryViewModel = viewModel(factory = StoryViewModel.factory(ids[page]))
            val isCurrent = pager.currentPage == page
            LaunchedEffect(isCurrent) { if (isCurrent) vm.play() else vm.pause() }
            StoryPage(vm)
        }
    }
}
```

The story id now goes in through the factory, so the ViewModel loads in its constructor instead of in a `LaunchedEffect(Unit)` that runs again whenever the page re-enters composition. Playback follows the current page. With option 2, each ViewModel releases its player through `addCloseable` when its page is gone. For many pages and a single hardware decoder, option 3 is still better: one player owned by the screen ViewModel, re-pointed at the current story, avoids creating and releasing decoders on every swipe.

### Problem 3: A leak after rotation

LeakCanary reports `MainActivity` leaked after rotation, with this trace ending in `ProfileViewModel.listeners`:

```kotlin
class ProfileViewModel(private val sdk: AvatarSdk) : ViewModel() {
    val listeners = mutableListOf<(Bitmap) -> Unit>()

    fun loadAvatar() {
        sdk.load { bitmap -> listeners.forEach { it(bitmap) } }
    }
}

class MainActivity : ComponentActivity() {
    private val vm: ProfileViewModel by viewModels()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        val avatar = findViewById<ImageView>(R.id.avatar)
        vm.listeners.add { avatar.setImageBitmap(it) }
        vm.loadAvatar()
    }
}
```

#### Solution

The lambda added to `listeners` captures `avatar`, an `ImageView` whose `context` is the activity. After rotation the old activity is destroyed but the ViewModel is retained, and it still references the lambda, the view and therefore the whole old activity. Nothing ever removes a listener, so every rotation leaks one more activity and the next bitmap is set on every dead `ImageView`. The SDK callback also holds the ViewModel until the load completes, even after the user has left.

Fix: invert the dependency. The ViewModel exposes state; the UI observes it with lifecycle awareness; the SDK callback is bridged into a coroutine that is cancelled with the ViewModel.

```kotlin
class ProfileViewModel(private val sdk: AvatarSdk) : ViewModel() {
    private val _avatar = MutableStateFlow<Bitmap?>(null)
    val avatar: StateFlow<Bitmap?> = _avatar.asStateFlow()

    init {
        viewModelScope.launch { _avatar.value = sdk.loadSuspending() }
    }
}

// Bridge the callback API once, with cancellation support.
suspend fun AvatarSdk.loadSuspending(): Bitmap = suspendCancellableCoroutine { cont ->
    val request = load { bitmap -> cont.resume(bitmap) }
    cont.invokeOnCancellation { request.cancel() }
}

class MainActivity : ComponentActivity() {
    private val vm: ProfileViewModel by viewModels()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        val avatar = findViewById<ImageView>(R.id.avatar)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                vm.avatar.filterNotNull().collect(avatar::setImageBitmap)
            }
        }
    }
}
```

Now the ViewModel holds no reference to any UI object, the collection stops when the activity stops and ends when it is destroyed, the avatar loads once per ViewModel rather than once per rotation, and the SDK request is cancelled if the user leaves before it completes. In a production app the bitmap itself would come from an image loader with its own cache rather than being held in the ViewModel.

## Recap

- A ViewModel survives configuration changes because its owner's `ViewModelStore` is retained in memory (the activity's non-configuration instance) and the provider finds the existing instance by key.
- Fragments and navigation entries keep their stores inside ViewModels in the activity's store; Navigation 3 entries and, since Lifecycle 2.11, arbitrary composable scopes can be owners too.
- A ViewModel is cleared when its owner is gone for good, not on rotation: keyed closeables (including `viewModelScope`) first, then other closeables, then `onCleared()`.
- `CreationExtras` made factories stateless: the owner supplies the application, saved state owner, store owner and default args; `createSavedStateHandle()` and Hilt build on them.
- `viewModelScope` is `SupervisorJob() + Dispatchers.Main.immediate`, cancelled on clear; work that must finish goes to an app scope or WorkManager.
- ViewModels do not survive process death; `SavedStateHandle` does, through the saved-state `Bundle`, so it stores small essentials (ids, queries, filters) and the rest is reloaded.
- Keep saved state small: Binder limits cause `TransactionTooLargeException`; use `getStateFlow`, `getMutableStateFlow`, `saved {}` and `saveable` for typed access.
- Never hold activities, views, contexts, lifecycles, navigation controllers or configuration-dependent resources in a ViewModel; never construct one outside a provider in app code.
- Test with fakes, a main dispatcher rule or injected scope, and `ViewModelScenario.recreate()` for process death.
