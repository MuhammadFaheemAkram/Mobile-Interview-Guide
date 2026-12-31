---
title: MVC, MVP & MVVM
summary: How Android presentation architecture moved from god Activities through MVP to MVVM with Jetpack ViewModel and StateFlow, one feature built in each pattern, testability, UI state modelling with one state or several flows, events, and the mistakes that make ViewModels fat or Android-dependent.
level: advanced
tags: [android, kotlin, architecture, mvc, mvp, mvvm, viewmodel, stateflow, compose, testing]
checked: 2026-12-23
---

## Overview

MVC, MVP and MVVM are **presentation patterns**. They answer a narrow question: where does the code live that turns data into something on screen and turns user input into actions? None of them says anything about networking, persistence or caching, which is why every serious Android codebase pairs one of them with a data layer (repositories, data sources) and often a domain layer.

Interviewers ask about them for three reasons:

- **History and vocabulary.** Can you explain why early Android code put everything in the `Activity`, what MVP fixed and what it broke, and why the industry settled on MVVM after Architecture Components arrived?
- **Practical judgement.** Can you write a ViewModel that exposes one consistent state, survives configuration changes, has no `Context`, is trivially testable, and does not grow into a 2,000-line god object?
- **Modern fluency.** Do you know how MVVM looks with `StateFlow`, `collectAsStateWithLifecycle` and Compose, how it relates to unidirectional data flow, and where events, formatting and navigation belong?

This page builds **one feature, an order history screen**, in MVC, MVP and MVVM so you can compare them line by line. The screen loads orders, shows loading, empty and error states with retry, lets the user filter by status, and opens an order when tapped.

> [!NOTE]
> ViewModel internals (the `ViewModelStore`, scoping, `SavedStateHandle` mechanics) are in **Jetpack Libraries**. MVI, reducers and the full one-off events debate are on **MVI & Unidirectional Data Flow**. Layers and modules are on **Clean Architecture & Modern App Architecture**.

## How it works under the hood

### A short history of Android presentation architecture

| Period | What most apps did | What changed it |
| --- | --- | --- |
| 2008 to about 2013 | Everything in the `Activity`: networking in `AsyncTask`, parsing, adapters, navigation. Loaders (API 11) to survive rotation | Untestable god Activities, leaks from `AsyncTask` holding the Activity, crashes after rotation |
| About 2014 to 2017 | **MVP**: a presenter with no Android dependencies talks to a view interface the Activity implements. Libraries such as Mosby; Google's Architecture Blueprints samples (2016) started with MVP | Presenter lifecycle and configuration changes were the team's problem; view interfaces grew large |
| 2015 | Data Binding library: XML expressions bound to observable fields, the first widespread **MVVM** on Android | Two-way binding and logic in XML were hard to debug |
| 2017 | **Architecture Components** at Google I/O: `ViewModel`, `LiveData`, `Lifecycle`, Room. Kotlin officially supported | ViewModel survives configuration changes for free, so MVVM became the default |
| 2019 to 2021 | Kotlin-first, `viewModelScope`, `StateFlow` and then `SharedFlow` (kotlinx.coroutines 1.3.6 and 1.4, both 2020), Compose 1.0 (2021), a rewritten Guide to app architecture centred on UI state and unidirectional data flow | MVVM became "ViewModel as screen state holder, state down and events up" |
| 2022 onwards | One `StateFlow<UiState>` per screen, `collectAsStateWithLifecycle`, Now in Android as the reference sample. Views in maintenance mode since 2026 | Debate moved from MVP versus MVVM to MVVM versus MVI |

The thread running through all of it is two problems Android has that other platforms have less of: **the system destroys and recreates your UI objects** (configuration changes, process death), and **the UI classes are framework classes you cannot construct in a unit test**. Every pattern is an answer to "where can logic live so it survives recreation and can be tested on the JVM?"

### MVC on Android: the Activity is both view and controller

In classic MVC the controller interprets input, the model holds data and rules, and the view renders the model. On Android there is no natural place for a separate controller: the `Activity` receives input callbacks, owns the views, has the lifecycle, and is the only object the system gives you. So "MVC" in practice meant the Activity was the controller **and** most of the view, and the model was whatever classes you fetched data with.

```mermaid
flowchart LR
    XML["XML layout and Views"] -->|"click listeners"| A["Activity: controller and view"]
    A -->|"findViewById, setText"| XML
    A -->|"calls"| M["Model: API client, DB helper"]
    M -->|"callbacks"| A
```

The result was the **god Activity**: networking, parsing, formatting, validation, adapters, navigation and lifecycle handling in one class, destroyed on every rotation, with nothing testable without an emulator or Robolectric.

### MVP: a presenter behind a view interface

MVP moves presentation logic into a **presenter**, a plain class that talks to the view only through an interface. The Activity or Fragment implements that interface and becomes a **passive view**: it forwards input to the presenter and does what the presenter tells it (`showLoading()`, `showOrders(rows)`).

```mermaid
flowchart LR
    V["Activity implements OrdersView"] -->|"onRetry, onOrderClicked"| P["OrdersPresenter"]
    P -->|"showLoading, showOrders, showError"| V
    P -->|"suspend calls"| R["Repository"]
```

What MVP fixed: the presenter has no Android types, so it runs in a plain JUnit test with a fake view. What it broke or left open:

- **Lifecycle is manual.** The presenter holds a reference to the view, so you must `attach` and `detach`, null-check the view on every callback, and cancel work on detach.
- **Configuration changes are yours to solve.** When the Activity is recreated, either the presenter is recreated (and the request restarts) or you keep it somewhere (a retained fragment, a static cache, a loader, Mosby's presenter manager) and re-attach.
- **Imperative rendering.** The presenter calls many view methods in sequence; the view's actual state is the sum of those calls, and restoring it after re-attach means replaying them or caching the last state.
- **Interface explosion.** Each screen gets a `Contract` with a `View` and `Presenter` interface, which is ceremony for a small screen.

### MVVM: the view observes, the ViewModel does not know the view

In MVVM the **ViewModel** exposes observable state, and the **view** observes it and renders. The ViewModel never references the view. This one change removes most of MVP's lifecycle problems: there is nothing to detach, because the ViewModel holds no reference to anything that can be destroyed.

```mermaid
flowchart LR
    UI["Fragment or composable"] -->|"events: onRetry, onFilterSelected"| VM["OrdersViewModel"]
    VM -->|"StateFlow of OrdersUiState"| UI
    VM -->|"Flow and suspend calls"| R["OrderRepository"]
    R --> DB["Room"]
    R --> API["Retrofit"]
```

Jetpack's `ViewModel` adds the piece Android needed: the instance lives in a `ViewModelStore` that survives configuration changes, and it is cleared only when its owner is finished for good. So the ViewModel can hold the in-flight request and the latest state across a rotation, and a new Activity simply starts observing again.

| Concern | MVC (Android) | MVP | MVVM (Jetpack) |
| --- | --- | --- | --- |
| Presentation logic lives in | Activity | Presenter | ViewModel |
| Logic knows the view | It **is** the view | Yes, through an interface | No |
| Rendering style | Imperative | Imperative, driven by the presenter | Declarative: render the latest state |
| Survives rotation | No (unless Loaders or manual retention) | Only with manual retention | Yes, `ViewModelStore` |
| Survives process death | `onSaveInstanceState` only | Same | `SavedStateHandle` for inputs, reload data |
| JVM unit tests | Hardly | Presenter with a fake view | ViewModel with fake repositories |
| Ceremony | Low, until it collapses | High: contract interfaces, attach and detach | Low to medium |

### Jetpack `ViewModel` is not the same thing as the MVVM pattern

The name is a source of confusion in interviews. The **MVVM ViewModel** is a role: an object that exposes presentation state and commands for a view. Jetpack's **`ViewModel`** is a lifecycle mechanism: a class whose instances are kept across configuration changes and given a `viewModelScope`. You can implement MVP with a Jetpack `ViewModel` as a retained presenter, and you can implement MVVM with plain classes (state holders) that are not Jetpack ViewModels at all.

Google's architecture guide avoids the pattern debate by calling the ViewModel a **screen-level state holder** and describing the contract as unidirectional data flow: state flows down from the ViewModel to the UI, events flow up from the UI to the ViewModel. Modern Android MVVM is therefore much closer to UDF than to the two-way-binding MVVM of the original Microsoft pattern.

### How state reaches the UI without leaks

The modern binding mechanism is a `StateFlow` collected with lifecycle awareness:

- In Views: `repeatOnLifecycle(Lifecycle.State.STARTED)` inside `viewLifecycleOwner.lifecycleScope` starts collecting when the view is visible and cancels when it is stopped.
- In Compose: `collectAsStateWithLifecycle()` does the same and turns the flow into Compose `State`.
- In the ViewModel: `stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initial)` turns upstream flows into one shared `StateFlow`. Upstream stops 5 seconds after the last collector leaves, which is long enough to ride out a configuration change but stops database and network observation when the app is in the background.

```mermaid
sequenceDiagram
    participant UI as Composable
    participant VM as ViewModel
    participant Repo as Repository
    participant DB as Room
    UI->>VM: collectAsStateWithLifecycle starts at STARTED
    VM->>Repo: stateIn subscribes upstream
    Repo->>DB: observe query
    DB-->>Repo: rows
    Repo-->>VM: domain models
    VM-->>UI: OrdersUiState
    UI->>VM: onFilterSelected
    VM-->>UI: new OrdersUiState
    Note over UI,VM: On rotation the UI restarts within 5 s and upstream keeps running
```

## Code examples

The shared model for all versions:

```kotlin
enum class OrderStatus { Pending, Shipped, Delivered, Cancelled }
enum class OrderFilter { All, Active, Delivered }

data class Order(
    val id: String,
    val placedAt: Instant,
    val totalMinor: Long,
    val currency: String,
    val status: OrderStatus,
    val itemCount: Int,
)

// Test fixture used in the examples below.
fun order(id: String, status: OrderStatus) =
    Order(id, Instant.EPOCH, totalMinor = 1_000, currency = "EUR", status = status, itemCount = 1)
```

### 1. MVC: everything in the Activity

This is the shape many legacy codebases still contain. It works, and it is worth being able to say precisely why it does not scale.

```kotlin
class OrdersActivity : AppCompatActivity() {

    private lateinit var binding: ActivityOrdersBinding
    private val adapter = OrdersAdapter { order -> openOrder(order.id) }
    private var filter = OrderFilter.All

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityOrdersBinding.inflate(layoutInflater)
        setContentView(binding.root)
        binding.list.adapter = adapter
        binding.retry.setOnClickListener { load() }
        binding.filterGroup.setOnCheckedStateChangeListener { _, ids ->
            filter = when (ids.firstOrNull()) {
                R.id.chip_active -> OrderFilter.Active
                R.id.chip_delivered -> OrderFilter.Delivered
                else -> OrderFilter.All
            }
            load()
        }
        load() // runs again on every rotation
    }

    private fun load() {
        binding.progress.isVisible = true
        binding.error.isVisible = false
        lifecycleScope.launch {
            try {
                // Networking, filtering and formatting all live here.
                val orders = ApiClient.orders.list()
                val visible = orders.filter { order ->
                    when (filter) {
                        OrderFilter.All -> true
                        OrderFilter.Active -> order.status == OrderStatus.Pending || order.status == OrderStatus.Shipped
                        OrderFilter.Delivered -> order.status == OrderStatus.Delivered
                    }
                }
                val format = NumberFormat.getCurrencyInstance()
                adapter.submitList(visible.map { it.toRow(format, this@OrdersActivity) })
                binding.empty.isVisible = visible.isEmpty()
            } catch (e: IOException) { // an HTTP error (Retrofit's HttpException) still crashes the app
                binding.error.isVisible = true
                binding.errorText.text = getString(R.string.error_network)
            } finally {
                binding.progress.isVisible = false
            }
        }
    }

    private fun openOrder(id: String) =
        startActivity(Intent(this, OrderDetailActivity::class.java).putExtra("id", id))
}
```

Problems to name in an interview:

- **Rotation restarts the request** and resets the `filter` field. It comes back only if the chips restore their own checked state and fire the listener, which then loads a second time.
- **Nothing is testable on the JVM**: the filter rule and error handling are inside an Activity, tied to a global `ApiClient`.
- **Rendering is scattered**: visibility of `progress`, `error` and `empty` is set in several places, so combinations such as "error and empty both visible" are easy to produce.
- **Every new concern lands here**: pagination, pull to refresh, analytics, a second data source.

### 2. MVP: contract, presenter and passive view

```kotlin
interface OrdersContract {
    interface View {
        fun showLoading()
        fun showOrders(rows: List<OrderRow>)
        fun showEmpty()
        fun showError(message: String)
        fun navigateToOrder(id: String)
    }

    interface Presenter {
        fun attach(view: View)
        fun detach()
        fun onFilterSelected(filter: OrderFilter)
        fun onRetry()
        fun onOrderClicked(id: String)
    }
}

data class OrderRow(val id: String, val title: String, val subtitle: String, val total: String)

class OrdersPresenter(
    private val service: OrderService,           // suspend fun fetchOrders(); any failure, HTTP too, is an IOException
    private val formatter: OrderRowFormatter,    // turns Order into display strings
    private val mainDispatcher: CoroutineDispatcher = Dispatchers.Main,
) : OrdersContract.Presenter {

    private var view: OrdersContract.View? = null
    private var scope: CoroutineScope? = null
    private var filter = OrderFilter.All
    private var lastOrders: List<Order>? = null  // a manual cache, so re-attach does not refetch

    override fun attach(view: OrdersContract.View) {
        this.view = view
        scope = CoroutineScope(SupervisorJob() + mainDispatcher)
        val cached = lastOrders
        if (cached != null) render(cached) else load()
    }

    override fun detach() {
        scope?.cancel() // in-flight work is lost, even in a retained presenter: the next attach loads again
        scope = null
        view = null
    }

    override fun onFilterSelected(filter: OrderFilter) {
        this.filter = filter
        lastOrders?.let(::render)
    }

    override fun onRetry() = load()

    override fun onOrderClicked(id: String) {
        view?.navigateToOrder(id)
    }

    private fun load() {
        view?.showLoading()
        scope?.launch {
            try {
                val orders = service.fetchOrders()
                lastOrders = orders
                render(orders)
            } catch (e: IOException) {
                view?.showError(formatter.networkError())
            }
        }
    }

    private fun render(orders: List<Order>) {
        val visible = orders.filter { it.matches(filter) }
        val v = view ?: return // the view may have gone while we were loading
        if (visible.isEmpty()) v.showEmpty() else v.showOrders(visible.map(formatter::toRow))
    }
}

fun Order.matches(filter: OrderFilter): Boolean = when (filter) {
    OrderFilter.All -> true
    OrderFilter.Active -> status == OrderStatus.Pending || status == OrderStatus.Shipped
    OrderFilter.Delivered -> status == OrderStatus.Delivered
}
```

The Activity becomes a passive view:

```kotlin
class OrdersActivity : AppCompatActivity(), OrdersContract.View {

    private lateinit var binding: ActivityOrdersBinding
    private lateinit var presenter: OrdersContract.Presenter
    private val adapter = OrdersAdapter { row -> presenter.onOrderClicked(row.id) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityOrdersBinding.inflate(layoutInflater)
        setContentView(binding.root)
        binding.list.adapter = adapter
        binding.retry.setOnClickListener { presenter.onRetry() }
        // Surviving rotation needs the presenter to be kept somewhere: here, a
        // Jetpack ViewModel used purely as a retained holder.
        presenter = ViewModelProvider(this)[PresenterHolder::class.java].presenter
    }

    override fun onStart() { super.onStart(); presenter.attach(this) }
    override fun onStop() { presenter.detach(); super.onStop() }

    override fun showLoading() = render(progress = true)
    override fun showEmpty() = render(empty = true)
    override fun showError(message: String) { render(error = true); binding.errorText.text = message }
    override fun showOrders(rows: List<OrderRow>) { render(); adapter.submitList(rows) }
    override fun navigateToOrder(id: String) =
        startActivity(Intent(this, OrderDetailActivity::class.java).putExtra("id", id))

    private fun render(progress: Boolean = false, empty: Boolean = false, error: Boolean = false) {
        binding.progress.isVisible = progress
        binding.empty.isVisible = empty
        binding.error.isVisible = error
        binding.list.isVisible = !progress && !empty && !error
    }
}
```

And the reason teams adopted MVP, a fast JVM test with a fake view:

```kotlin
class RecordingOrdersView : OrdersContract.View {
    val events = mutableListOf<String>()
    override fun showLoading() { events += "loading" }
    override fun showOrders(rows: List<OrderRow>) { events += "orders:${rows.size}" }
    override fun showEmpty() { events += "empty" }
    override fun showError(message: String) { events += "error" }
    override fun navigateToOrder(id: String) { events += "open:$id" }
}

class OrdersPresenterTest {

    @Test
    fun `shows loading then filtered orders`() = runTest {
        val service = FakeOrderService(orders = listOf(order("1", OrderStatus.Shipped), order("2", OrderStatus.Delivered)))
        val presenter = OrdersPresenter(service, FakeFormatter(), StandardTestDispatcher(testScheduler))
        val view = RecordingOrdersView()

        presenter.attach(view)
        advanceUntilIdle()
        presenter.onFilterSelected(OrderFilter.Delivered)

        assertEquals(listOf("loading", "orders:2", "orders:1"), view.events)
    }
}
```

The test is fast, but it asserts a **sequence of calls**, which couples it to how the presenter renders rather than to what the screen shows. That is the practical weakness of imperative rendering.

### 3. MVVM: one state, observed

The ViewModel exposes one `StateFlow<OrdersUiState>` built from its inputs. The repository is offline-first (Room is the source of truth), so the ViewModel observes it and triggers refreshes.

```kotlin
sealed interface UiText {
    data class Raw(val value: String) : UiText
    data class Res(@StringRes val id: Int, val args: List<Any> = emptyList()) : UiText
}

data class OrderRowUi(
    val id: String,
    val placedAt: Instant,      // formatted by the UI in the current locale
    val totalMinor: Long,
    val currency: String,
    val status: OrderStatus,
    val itemCount: Int,
)

data class OrdersUiState(
    val filter: OrderFilter = OrderFilter.All,
    val content: Content = Content.Loading,
    val isRefreshing: Boolean = false,
    val message: UiText? = null,  // a transient error shown over existing content
) {
    sealed interface Content {
        data object Loading : Content
        data object Empty : Content
        data class Loaded(val rows: List<OrderRowUi>) : Content
        data class Failed(val message: UiText) : Content
    }
}

interface OrderRepository {
    fun observeOrders(): Flow<List<Order>?> // null until the first sync has completed
    suspend fun refresh() // throws IOException on any sync failure (HTTP errors are mapped to it)
}

@HiltViewModel
class OrdersViewModel @Inject constructor(
    private val repository: OrderRepository,
    private val savedStateHandle: SavedStateHandle,
) : ViewModel() {

    // Input that must survive process death lives in SavedStateHandle.
    private val filter: StateFlow<OrderFilter> = savedStateHandle.getStateFlow(KEY_FILTER, OrderFilter.All)
    private val refreshing = MutableStateFlow(false)
    private val refreshError = MutableStateFlow<UiText?>(null)
    private var refreshJob: Job? = null

    val uiState: StateFlow<OrdersUiState> = combine(
        filter,
        repository.observeOrders(),
        refreshing,
        refreshError,
    ) { filter, orders, refreshing, error ->
        val content = when {
            orders == null && error != null -> OrdersUiState.Content.Failed(error)
            orders == null -> OrdersUiState.Content.Loading
            else -> orders.filter { it.matches(filter) }.let { visible ->
                if (visible.isEmpty()) OrdersUiState.Content.Empty
                else OrdersUiState.Content.Loaded(visible.map(Order::toRowUi))
            }
        }
        OrdersUiState(
            filter = filter,
            content = content,
            isRefreshing = refreshing && orders != null,
            message = error.takeIf { orders != null }, // with cached data, an error is a message, not a screen
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), OrdersUiState())

    init {
        refresh() // once per ViewModel, not once per rotation
    }

    fun onFilterSelected(value: OrderFilter) {
        savedStateHandle[KEY_FILTER] = value
    }

    fun refresh() {
        if (refreshJob?.isActive == true) return // ignore double taps
        refreshJob = viewModelScope.launch {
            refreshing.value = true
            refreshError.value = null
            try {
                repository.refresh()
            } catch (e: IOException) {
                refreshError.value = UiText.Res(R.string.error_network)
            } finally {
                refreshing.value = false
            }
        }
    }

    fun onMessageShown() {
        refreshError.value = null
    }

    private companion object { const val KEY_FILTER = "filter" }
}

private fun Order.toRowUi() = OrderRowUi(id, placedAt, totalMinor, currency, status, itemCount)
```

Points to say out loud:

- **No reference to the view, no Android UI types.** Strings come out as `UiText` and dates and money as raw values, resolved by the UI in the current locale.
- **One `StateFlow`** gives the UI a consistent snapshot: filter, content and refresh indicator always belong together.
- **Inputs versus data.** The filter is saved in `SavedStateHandle` (small, user-chosen); the orders are reloaded from Room after process death.
- **The filter is applied in the ViewModel**, so the rule is unit-tested without a UI.

### 4. MVVM with Compose: route and stateless screen

```kotlin
@Composable
fun OrdersRoute(
    onOpenOrder: (String) -> Unit,
    viewModel: OrdersViewModel = hiltViewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    OrdersScreen(
        state = state,
        onFilterSelected = viewModel::onFilterSelected,
        onRefresh = viewModel::refresh,
        onMessageShown = viewModel::onMessageShown,
        onOrderClick = onOpenOrder, // pure navigation needs no ViewModel round trip
    )
}

@Composable
fun OrdersScreen(
    state: OrdersUiState,
    onFilterSelected: (OrderFilter) -> Unit,
    onRefresh: () -> Unit,
    onMessageShown: () -> Unit,
    onOrderClick: (String) -> Unit,
) {
    val snackbarHostState = remember { SnackbarHostState() }
    val message = state.message?.asString()
    LaunchedEffect(message) {
        if (message != null) {
            snackbarHostState.showSnackbar(message)
            onMessageShown()
        }
    }

    Scaffold(snackbarHost = { SnackbarHost(snackbarHostState) }) { padding ->
        Column(Modifier.padding(padding)) {
            FilterChips(selected = state.filter, onSelected = onFilterSelected)
            PullToRefreshBox(isRefreshing = state.isRefreshing, onRefresh = onRefresh) {
                when (val content = state.content) {
                    OrdersUiState.Content.Loading -> FullScreenLoading()
                    OrdersUiState.Content.Empty -> EmptyOrders()
                    is OrdersUiState.Content.Failed -> ErrorWithRetry(content.message.asString(), onRetry = onRefresh)
                    is OrdersUiState.Content.Loaded -> LazyColumn {
                        items(content.rows, key = { it.id }) { row ->
                            OrderRow(row, onClick = { onOrderClick(row.id) })
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun UiText.asString(): String = when (this) {
    is UiText.Raw -> value
    is UiText.Res -> stringResource(id, *args.toTypedArray())
}
```

`OrdersScreen` takes state and lambdas only, so it renders in previews and screenshot tests with any state, and the Compose UI test can drive it without a ViewModel. Only `OrdersRoute` knows the ViewModel exists.

### 5. MVVM with Views: the same ViewModel in a Fragment

The ViewModel does not change for a View-based screen. Only the collector does:

```kotlin
@AndroidEntryPoint
class OrdersFragment : Fragment(R.layout.fragment_orders) {

    private val viewModel: OrdersViewModel by viewModels()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        val binding = FragmentOrdersBinding.bind(view)
        val adapter = OrdersAdapter { row -> findNavController().navigate(OrdersFragmentDirections.openOrder(row.id)) }
        binding.list.adapter = adapter
        binding.retry.setOnClickListener { viewModel.refresh() }
        binding.swipeRefresh.setOnRefreshListener { viewModel.refresh() }

        viewLifecycleOwner.lifecycleScope.launch {
            // Collect only while the view is visible; restart after returning from background.
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.uiState.collect { state -> render(binding, adapter, state) }
            }
        }
    }

    // One render function for the whole state: no partial updates to keep in sync.
    private fun render(binding: FragmentOrdersBinding, adapter: OrdersAdapter, state: OrdersUiState) {
        val content = state.content
        binding.progress.isVisible = content is OrdersUiState.Content.Loading
        binding.empty.isVisible = content is OrdersUiState.Content.Empty
        binding.errorGroup.isVisible = content is OrdersUiState.Content.Failed
        binding.list.isVisible = content is OrdersUiState.Content.Loaded
        binding.swipeRefresh.isRefreshing = state.isRefreshing
        if (content is OrdersUiState.Content.Loaded) adapter.submitList(content.rows)
        if (content is OrdersUiState.Content.Failed) binding.errorText.text = content.message.asString(requireContext())
        // Left out: show state.message in a Snackbar, then call viewModel.onMessageShown().
    }
}

fun UiText.asString(context: Context): String = when (this) {
    is UiText.Raw -> value
    is UiText.Res -> context.getString(id, *args.toTypedArray())
}
```

`ListAdapter.submitList` diffs on a background thread, so re-rendering the whole state on each emission is cheap. That is what makes "render everything from one state" practical in Views.

### 6. The data binding era, for reading legacy code

Before Compose, MVVM on Android often meant the Data Binding library, with expressions in XML bound to the ViewModel:

```xml
<layout xmlns:android="http://schemas.android.com/apk/res/android">
    <data>
        <import type="android.view.View" />
        <variable name="vm" type="com.example.orders.LegacyOrdersViewModel" />
    </data>

    <FrameLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent">

        <ProgressBar
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:visibility="@{vm.isLoading ? View.VISIBLE : View.GONE}" />

        <EditText
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:text="@={vm.query}" />
    </FrameLayout>
</layout>
```

`@{}` is one-way binding and `@={}` is two-way: the generated binding class observes `vm.isLoading` (an `ObservableBoolean`, `LiveData` or `StateFlow` with a lifecycle owner set on the binding) and writes edits back to `vm.query`. It was the closest Android came to classic MVVM. The costs were logic hidden in XML, generated code that slowed builds (it needed kapt), confusing compile errors, and hard-to-debug two-way loops. In 2026 data binding is a migration target, not a choice for new code; View Binding plus an explicit `render(state)` function, or Compose, replaced it.

### 7. One state or several flows?

There are two ways to expose state from a ViewModel, and a senior answer knows when each is right.

```kotlin
// Option A: several independent flows. The UI collects each.
class ProfileViewModelA(repo: ProfileRepository) : ViewModel() {
    val user: StateFlow<User?> = repo.user.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)
    val isFollowing: StateFlow<Boolean> = repo.isFollowing.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), false)
    val posts: StateFlow<List<Post>> = repo.posts.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
}

// Option B: private sources, one public state built with combine.
class ProfileViewModelB(repo: ProfileRepository) : ViewModel() {
    val state: StateFlow<ProfileUiState> =
        combine(repo.user, repo.isFollowing, repo.posts) { user, following, posts ->
            if (user == null) ProfileUiState.Loading
            else ProfileUiState.Ready(user, following, canMessage = following && user.acceptsMessages, posts)
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ProfileUiState.Loading)
}
```

| | Several flows | One combined state |
| --- | --- | --- |
| Consistency | Each flow updates on its own, so the UI can render a frame where `user` is new and `isFollowing` is old | One snapshot per emission; derived values like `canMessage` are always computed from matching inputs |
| Derived state | Computed in the UI, often duplicated | Computed once in the ViewModel and unit-tested |
| Recomposition and rendering | Only the part reading a changed flow updates | The whole state is a new object, but Compose skips unchanged parts when the types are stable, and `ListAdapter` diffs |
| Testing | Assert several flows | Assert one value |
| When it fits | Truly independent sections (a header and an unrelated feed), or a large screen split into child state holders | Most screens, and any screen with rules that span several inputs |

My default is option B for a screen, and independent flows only for sections that are genuinely independent, each from its own state holder.

> [!TIP]
> `combine` emits only after every source has emitted once. If one source is slow (a network call), the combined state stays at its initial value until it arrives. Give slow sources an initial value with `onStart { emit(...) }` or make them `StateFlow`s with initial values.

### 8. Events: navigation, messages and effects

MVVM needs an answer for things that happen once: navigate after a successful save, show a snackbar, trigger a haptic. The order of preference:

1. **Do not route it through the ViewModel when no logic is involved.** A tap that opens an order calls `onOrderClick(id)` in the UI directly, as in the route above.
2. **Model it as state when it is the result of logic.** "Save succeeded" is `state.savedOrderId`; the UI navigates when it sees it and calls `onNavigated()` to clear it. The snackbar in the example is `state.message` cleared by `onMessageShown()`. It survives configuration changes and is testable as state.
3. **Use a `Channel` received as a flow for true fire-and-forget effects** (haptics, opening a share sheet), collected on `Dispatchers.Main.immediate` within the lifecycle, accepting it is not saved across process death.

The trade-offs of each, and why `SharedFlow` without replay drops events during rotation, are covered in depth on **MVI & Unidirectional Data Flow**.

### 9. Testing the ViewModel

A ViewModel test fakes the repository, sets the main dispatcher, and asserts state. No view, no call sequence.

```kotlin
class MainDispatcherRule(
    val dispatcher: TestDispatcher = UnconfinedTestDispatcher(),
) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(dispatcher)
    override fun finished(description: Description) = Dispatchers.resetMain()
}

class FakeOrderRepository : OrderRepository {
    val orders = MutableStateFlow<List<Order>?>(null)
    var refreshFailure: IOException? = null
    override fun observeOrders(): Flow<List<Order>?> = orders
    override suspend fun refresh() {
        refreshFailure?.let { throw it }
        orders.value = orders.value ?: emptyList()
    }
}

class OrdersViewModelTest {

    @get:Rule val mainRule = MainDispatcherRule()

    @Test
    fun `filters delivered orders and keeps the filter in saved state`() = runTest {
        val repo = FakeOrderRepository()
        val handle = SavedStateHandle()
        val vm = OrdersViewModel(repo, handle)
        // WhileSubscribed needs a subscriber; an unconfined dispatcher starts it immediately.
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.uiState.collect {} }

        repo.orders.value = listOf(order("1", OrderStatus.Shipped), order("2", OrderStatus.Delivered))
        vm.onFilterSelected(OrderFilter.Delivered)

        val content = vm.uiState.value.content as OrdersUiState.Content.Loaded
        assertEquals(listOf("2"), content.rows.map { it.id })
        assertEquals(OrderFilter.Delivered, handle.get<OrderFilter>("filter"))
    }

    @Test
    fun `network failure before any data shows the error screen`() = runTest {
        val repo = FakeOrderRepository().apply { refreshFailure = IOException("offline") }
        val vm = OrdersViewModel(repo, SavedStateHandle())
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.uiState.collect {} }

        assertEquals(
            OrdersUiState.Content.Failed(UiText.Res(R.string.error_network)),
            vm.uiState.value.content,
        )
    }
}
```

Compared with the MVP test, this asserts **what the user sees**, not how it was drawn, so refactoring the rendering never breaks it. Testing coroutines and flows (virtual time, Turbine, `StandardTestDispatcher`) is covered in the **Testing** section.

### 10. Splitting a fat ViewModel

A product detail ViewModel that handles the product, reviews, recommendations, cart and wishlist grows past a thousand lines and twenty dependencies. Split by responsibility into **child state holders**: plain classes that take a `CoroutineScope` and own one section's state.

```kotlin
class ReviewsStateHolder(
    scope: CoroutineScope,
    private val reviews: ReviewRepository,
    private val productId: String,
) {
    private val sort = MutableStateFlow(ReviewSort.MostHelpful)

    val state: StateFlow<ReviewsUiState> = sort
        .flatMapLatest { selected ->
            // Map inside, so each list is always paired with the sort that produced it.
            reviews.observe(productId, selected).map { list -> ReviewsUiState(sort = selected, reviews = list) }
        }
        .stateIn(scope, SharingStarted.WhileSubscribed(5_000), ReviewsUiState())

    fun onSortChanged(value: ReviewSort) { sort.value = value }
}

class AddToCartStateHolder(
    private val scope: CoroutineScope,
    private val addToCart: AddToCartUseCase, // business rules (stock, limits) live in the use case
) {
    private val _state = MutableStateFlow(AddToCartUiState())
    val state: StateFlow<AddToCartUiState> = _state.asStateFlow()

    fun onAdd(productId: String, quantity: Int) {
        if (_state.value.inProgress) return // a double tap must not add twice
        scope.launch {
            _state.update { it.copy(inProgress = true) }
            val result = addToCart(productId, quantity)
            _state.update { it.copy(inProgress = false, lastResult = result) }
        }
    }
}

@HiltViewModel
class ProductDetailViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    products: ProductRepository,
    reviewRepository: ReviewRepository,
    addToCartUseCase: AddToCartUseCase,
) : ViewModel() {
    private val productId: String = checkNotNull(savedStateHandle["productId"])

    val product: StateFlow<ProductUiState> = products.observe(productId)
        .map(ProductUiState::from)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ProductUiState.Loading)

    // Sections are independent, so they are exposed as separate state holders.
    val reviews = ReviewsStateHolder(viewModelScope, reviewRepository, productId)
    val cart = AddToCartStateHolder(viewModelScope, addToCartUseCase)
}
```

Each holder is tested on its own with `TestScope`; the screen ViewModel becomes wiring. The Compose screen passes `viewModel.reviews.state` to the reviews section and `viewModel.reviews::onSortChanged` as its callback, so sections do not know about each other.

## Pitfalls and interview traps

> [!TRAP]
> **"MVVM means using Jetpack's ViewModel class."** The pattern is about the view observing state from an object that does not reference it. Jetpack's `ViewModel` is a retention mechanism. You can do MVP with a Jetpack ViewModel as the presenter holder, and MVVM with plain state holders. Interviewers like candidates who separate the two.

> [!TRAP]
> **Holding a `Context`, `View`, `Activity` or `Resources` in a ViewModel.** The ViewModel outlives the Activity across configuration changes, so it leaks the old one. Text resolved in the ViewModel also goes stale: a locale change does not recreate the ViewModel, so strings already built there stay in the old language. Expose `UiText` or raw values and resolve them in the UI.

> [!TRAP]
> **Exposing `MutableStateFlow` publicly.** Any caller can then write state, which breaks unidirectional flow and makes bugs untraceable. Keep `private val _state = MutableStateFlow(...)` and expose `val state = _state.asStateFlow()`, or build the public `StateFlow` with `stateIn`.

> [!WARNING]
> **Collecting in `lifecycleScope.launch` without `repeatOnLifecycle`.** The collector keeps running while the app is in the background, so upstream database and network observation never stops, and the UI updates views that are not visible. Use `repeatOnLifecycle(STARTED)` in Views and `collectAsStateWithLifecycle()` in Compose.

> [!TRAP]
> **Several `MutableStateFlow`s updated one after another for one logical change.** The UI can observe the intermediate frame, such as the new item count with the old list. Put values that change together in one state and update it atomically with `update { it.copy(...) }`, or derive them with `combine`.

> [!WARNING]
> **Launching collection in `init` and storing results in `var` fields.** `init { viewModelScope.launch { repo.flow.collect { items = it } } }` runs forever even when no UI is visible, and the `var` is not observable. Use `stateIn(viewModelScope, WhileSubscribed(5_000), initial)` so collection follows subscribers.

> [!TRAP]
> **Passing the ViewModel down into every composable.** Child composables that take a ViewModel cannot be previewed or reused and recompose on every state change they read through it. Pass state and lambdas down; only the route-level composable obtains the ViewModel.

> [!TRAP]
> **MVP presenter callbacks after the view is gone.** A presenter that resumes after `detach` and calls `view!!.showOrders()` crashes, and one that keeps a strong reference to the view leaks the Activity. Cancel the presenter's scope on detach and null-check the view, or use MVVM where there is no view reference to manage.

> [!WARNING]
> **Large data in `SavedStateHandle`.** It is written into the saved state `Bundle` and sent through Binder when the app goes to the background. Lists of orders can throw `TransactionTooLargeException`. Save the filter and ids; reload data from the repository.

## Interview questions

### Q1. What are MVC, MVP and MVVM, and what problem do they solve on Android?

They are presentation patterns: they decide where the logic lives that turns data into UI and user input into actions. On Android they are answers to two platform-specific problems. UI objects (`Activity`, `Fragment`, views) are destroyed and recreated by the system on configuration changes and lost on process death, and they are framework classes that cannot be constructed in a plain unit test. So the patterns move logic out of those classes into objects that can survive recreation and run on the JVM.

None of them covers data access, caching or navigation architecture, which is why they are combined with a data layer of repositories and, in larger apps, a domain layer.

### Q2. What did MVC look like on Android, and why did Activities become god objects?

There was no separate controller object. The `Activity` received input callbacks, owned the views, had the lifecycle and was the only component the system created, so it became controller and most of the view at once. The model was the API client or database helper it called. Every new concern (networking with `AsyncTask`, parsing, formatting, validation, adapters, navigation) landed in the Activity because that was the only place with access to everything.

The consequences were classes of thousands of lines, `AsyncTask`s leaking destroyed Activities, requests restarted or crashing after rotation, and nothing testable without a device or Robolectric. The god Activity was a consequence of the framework's shape, not just of poor discipline.

### Q3. Explain MVP on Android: the contract, the presenter's lifecycle and the passive view.

A screen defines a contract: a `View` interface (`showLoading`, `showOrders`, `showError`, `navigateToOrder`) and a `Presenter` interface (`attach`, `detach`, `onRetry`, `onOrderClicked`). The Activity or Fragment implements the view, forwards every input to the presenter, and does exactly what the presenter tells it, which is a passive view. The presenter is a plain Kotlin class with injected dependencies, holds a nullable reference to the view, attaches in `onStart` or `onCreate`, detaches and cancels its work in `onStop` or `onDestroy`, and null-checks the view on every callback.

The win is testability: the presenter runs in JUnit with a fake view. The costs are manual lifecycle management, configuration changes that either restart work or need a retained presenter, an interface pair per screen, and imperative rendering where the view's state is the accumulation of calls.

### Q4. How did MVP apps survive configuration changes, and why was it painful?

The presenter had to outlive the Activity, but the presenter held a reference to the Activity. Teams kept presenters in a retained headless Fragment, in a static map keyed by an id saved in the `Bundle`, in a Loader, or via a library such as Mosby, and re-attached the new Activity after rotation. The presenter then had to re-render the current state into the new view, so it cached the last state or replayed the last calls.

Each approach had edge cases: callbacks arriving between detach and re-attach, leaks when detach was missed, and process death, which destroyed the retained presenter anyway, so `onSaveInstanceState` handling was still needed. Jetpack's `ViewModel` solved the retention part in an official library, which is a big reason MVVM won.

### Q5. What is the one difference between MVP and MVVM that matters most?

In MVP the presenter **knows the view** and calls it; in MVVM the ViewModel **does not know the view** and exposes state the view observes.

Everything else follows. With no view reference there is nothing to attach, detach or null-check, and nothing to leak. Rendering becomes declarative (render the latest state) instead of imperative (a sequence of commands), so a recreated view just renders the current value. Tests assert state rather than call sequences. And the same ViewModel can back a Fragment, a composable, or two different screens, because it does not depend on a view interface.

### Q6. Is Jetpack's `ViewModel` the MVVM ViewModel?

Not by definition. The MVVM ViewModel is a role: presentation state and commands for a view, without a reference to it. Jetpack's `ViewModel` is a lifecycle mechanism: instances stored in a `ViewModelStore` that survives configuration changes, cleared when the owner finishes, with a `viewModelScope` cancelled on clear.

They are usually the same object in practice, but not necessarily. Some teams used Jetpack ViewModels as retained MVP presenters, and modern code uses plain state holders (child classes, Compose state holders, Molecule or Circuit presenters) that are not Jetpack ViewModels. Google's guide calls the Jetpack ViewModel a "screen-level state holder", which is the clearer term.

### Q7. How should a ViewModel expose state?

As a read-only `StateFlow` of an immutable UI state type. Build it either from a private `MutableStateFlow` exposed with `asStateFlow()` and updated with `update { it.copy(...) }`, or from upstream flows with `combine(...).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initial)`. Expose functions for events (`onFilterSelected`, `refresh`).

The reasons: `StateFlow` always has a value, so the UI renders immediately; it conflates and skips equal values; immutability makes each emission a consistent snapshot; read-only exposure keeps unidirectional flow. `WhileSubscribed(5_000)` keeps upstream alive across a rotation (the UI resubscribes within milliseconds) but stops database and network observation when the app has been in the background for 5 seconds. The UI collects with `repeatOnLifecycle` or `collectAsStateWithLifecycle`.

> [!SENIOR]
> Mention that `WhileSubscribed` with a timeout is a policy choice, not magic: for state that is expensive to recompute and cheap to keep, `Lazily` may be better; for a ViewModel test you need an active collector (for example in `backgroundScope`) or the state never updates.

### Q8. One `UiState` or several flows: how do you decide?

One combined state for anything that must be consistent or has rules spanning several inputs, which is most screens. Each emission is a snapshot where derived values (`canMessage = isFollowing && user.acceptsMessages`) are computed from matching inputs, and tests assert one value. Several flows produce frames where one input is new and another is old, and push derivation into the UI.

Several flows, or better several child state holders, fit when sections are genuinely independent, such as a product header and a reviews section with its own sort and paging. Then one giant state couples unrelated parts and makes every section's change rebuild the whole object. The performance worry about one state is usually unfounded: Compose skips composables whose inputs are equal and stable, and `ListAdapter` diffs lists.

### Q9. How do you collect ViewModel state safely in Views and in Compose?

In a Fragment: `viewLifecycleOwner.lifecycleScope.launch { viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) { vm.state.collect(::render) } }`. Use the view lifecycle, not the Fragment's, because the Fragment outlives its view on the back stack. `repeatOnLifecycle` cancels the collection when the view drops below `STARTED` and restarts it when it comes back, which is what lets `WhileSubscribed` stop upstream work.

In Compose: `val state by vm.state.collectAsStateWithLifecycle()` at the route level, which collects only while the lifecycle is at least `STARTED`. Plain `collectAsState()` keeps collecting in the background. The deprecated `launchWhenStarted` only suspended the collector instead of cancelling it, so upstream kept producing into a paused consumer.

### Q10. How do you handle navigation and snackbars in MVVM?

In order of preference: do not route it through the ViewModel if no logic decides it (a row tap calls the navigation lambda directly); model it as state if logic produces it (`state.savedOrderId` or `state.message`, which the UI acts on and then acknowledges with `onNavigated()` or `onMessageShown()`); and use a `Channel` received as a flow, collected on `Dispatchers.Main.immediate` inside the lifecycle, for true fire-and-forget effects such as haptics.

The reasoning is that state is level-triggered and survives configuration changes, while events are edge-triggered and can be lost (a `SharedFlow` with no replay drops emissions with no subscriber, for example during rotation) or duplicated (`LiveData` replays the latest value to a new observer, which is why "SingleLiveEvent" existed).

### Q11. Why must a ViewModel not hold a `Context` or `Resources`? How do you produce localised text?

Because the ViewModel outlives the Activity: holding an Activity context, view or anything referencing them leaks the destroyed Activity after every rotation. The application context does not leak, but text resolved with it still goes stale: a locale or font scale change is a configuration change the ViewModel survives, so strings or dimensions already resolved there keep the old configuration. The application context also does not carry the Activity's theme. And a ViewModel with Android types needs Robolectric to test.

So the ViewModel exposes meaning, not text: a `UiText` (a raw string or a resource id with arguments), enums, and raw values (an `Instant`, an amount in minor units with a currency). The UI resolves them with `stringResource` or `context.getString`, and formats dates and money in the current locale. `AndroidViewModel` exists, but I treat its use as a smell to discuss in review.

### Q12. Should a ViewModel start work in `init`?

It is acceptable for a screen's initial load: `init` runs once per ViewModel, not on rotation, so it does not repeat work. The downsides are that construction now starts side effects (tests must set the main dispatcher before creating it, and the work starts even if nobody observes), and errors happen before anyone collects.

Alternatives: make loading part of the state pipeline so it starts on first subscription (`flow { emit(load()) }` or `onStart { refresh() }` before `stateIn` with `WhileSubscribed`; note that it then runs again when the user returns after the timeout), or trigger it from the UI with a `LaunchedEffect(Unit)` and make the ViewModel method idempotent. For observing data, `stateIn` is always better than launching a collector in `init`. Whatever the choice, the team should pick one convention.

### Q13. How do you test an MVP presenter versus an MVVM ViewModel?

An MVP presenter is tested with a fake or mock view that records calls: attach, advance coroutines, assert `showLoading` then `showOrders` were called with the right rows. It is fast and JVM-only, but it asserts the rendering sequence, so changing how the presenter renders (combining two calls) breaks tests without changing behaviour.

An MVVM ViewModel is tested by faking repositories, setting `Dispatchers.Main` to a test dispatcher (a `MainDispatcherRule`), keeping a collector active for `WhileSubscribed` state, calling event functions and asserting `state.value` or the sequence of states with Turbine. Tests describe what the user sees, so they survive rendering refactors. `SavedStateHandle` is constructed directly to test process death inputs.

### Q14. What was data binding MVVM, and would you use it in 2026?

The Data Binding library let XML layouts bind to ViewModel properties with expressions: `@{vm.isLoading ? View.VISIBLE : View.GONE}` one-way and `@={vm.query}` two-way, with generated binding classes observing `ObservableField`, `LiveData` or `StateFlow`. It was the closest Android came to classic two-way-binding MVVM.

I would not choose it for new code. Logic hidden in XML is hard to test and review, two-way bindings can loop, build times suffered from annotation processing, and errors were confusing. Compose replaces it for new UI, and for View code, View Binding plus an explicit `render(state)` function is simpler. In a legacy codebase I would migrate screens away from it as they are touched rather than in one project.

### Q15. What are the most common MVVM mistakes you see in code review?

- Android types in the ViewModel: `Context`, `Resources`, views, `Activity`, `Intent`s.
- Public `MutableStateFlow` or `MutableLiveData`.
- Several mutable flows updated in sequence for one change, producing inconsistent frames.
- Collecting in `init` into `var`s instead of `stateIn`.
- Collecting without lifecycle awareness in the UI.
- One-off events through `SharedFlow` with no replay (lost) or `LiveData` (replayed).
- Business rules in the ViewModel that several screens need, which belong in a use case or repository.
- The ViewModel passed into child composables.
- A huge ViewModel with dozens of dependencies.
- Hard-coded `Dispatchers.IO` that tests cannot replace.

> [!SENIOR]
> The senior part is turning these into team guardrails rather than repeating them in review: a Lint or Konsist rule against `android.content.Context` imports in ViewModels, a module structure where ViewModels cannot see framework APIs, a short "screen template" in the docs, and a shared test rule.

### Q16. How do you split a fat ViewModel?

First find the axis of growth. If it is **business rules** (pricing, validation, stock checks), move them into use cases or repositories, which also lets other screens reuse them. If it is **independent sections** of the screen (reviews, recommendations, cart), extract **child state holders**: plain classes that take the ViewModel's `CoroutineScope`, own one section's state and events, and are tested alone; the ViewModel composes them. If it is **cross-cutting mechanics** (pagination, selection mode), extract a reusable delegate and use Kotlin class delegation or composition.

What I avoid is splitting by technical layer inside the ViewModel (a "helper" class that holds half the fields) or introducing a base ViewModel class. After the split, the ViewModel should read like wiring: inputs from `SavedStateHandle`, the holders, and maybe a combined state.

### Q17. Where do ViewModels live in a Compose app? Should every composable have one?

One ViewModel per screen (per navigation destination), obtained at the route-level composable with `hiltViewModel()` or `viewModel()`, scoped to the navigation entry so it is cleared when the destination leaves the back stack. The route collects state and passes **state and lambdas** to a stateless screen composable, which passes smaller pieces of state to its children.

Not every composable should have one: component-level UI state (an expanded flag, a scroll position, text field state for a single input) belongs in `remember` or `rememberSaveable`, or in a plain state holder class remembered in composition. Passing a ViewModel into leaf composables breaks previews and reuse. A ViewModel shared by several destinations is scoped to a navigation graph or an Activity deliberately, for flows such as checkout.

### Q18. You inherit a large app with 200 MVP screens. How do you move to MVVM and Compose?

Incrementally, because a rewrite stops feature work and rarely finishes. I would agree on the target pattern (screen ViewModel with one `StateFlow<UiState>`, stateless screen composables, UDF), document it with one reference screen, and set the rule that new screens use it. Existing screens migrate when they are significantly touched, highest-traffic and most-changed first.

Per screen, the path is mechanical: the presenter's logic moves into a ViewModel; the sequence of `view.showX()` calls becomes a `UiState` type and `update {}` calls; the View interface disappears; the Activity or Fragment renders state (still in Views at first, since the ViewModel does not care); then the UI moves to Compose with `ComposeView` inside the existing Fragment. Presenter tests are rewritten as state tests.

> [!SENIOR]
> Add how you track and protect it: a count of remaining presenters on a dashboard, a lint rule preventing new `Contract` interfaces, pairing sessions for the first migrations, and no mixed half-migrated screens (a presenter and a ViewModel both owning state), which are worse than either pattern alone.

### Q19. MVVM or MVI for a new app in 2026?

MVVM with UDF (one immutable state per screen, events as functions, state updated with `update {}`) as the default, because it is what the platform guidance, samples and most hiring pools assume, and it has little ceremony. I would adopt MVI on screens where many inputs interact, such as editors, checkout and media players, where a closed intent type and a pure reducer pay for themselves in testability and reasoning about ordering.

The distinction is smaller than the debate suggests: MVVM with a single `StateFlow<UiState>` already is unidirectional data flow, and MVI adds a single entry point and centralised transitions. The comparison and the MVI machinery are on **MVI & Unidirectional Data Flow**.

## Problem solving

### Problem 1: Migrate an MVP presenter to a ViewModel without breaking the screen

Take the `OrdersPresenter` and `OrdersActivity` from the MVP example. Migrate the screen to MVVM in steps that can each be shipped, keeping the existing XML layout for now.

#### Solution

Step 1: introduce the state type that the view methods were implicitly building.

```kotlin
data class LegacyOrdersUiState(
    val isLoading: Boolean = false,
    val rows: List<OrderRow> = emptyList(),
    val isEmpty: Boolean = false,
    val error: String? = null,
)
```

(It mirrors the old view methods; the sealed `Content` shape comes in step 4, once the behaviour is pinned down by tests.)

Step 2: move the presenter's logic into a ViewModel that updates state instead of calling the view.

```kotlin
class OrdersMigratedViewModel(
    private val service: OrderService,
    private val formatter: OrderRowFormatter,
    private val savedStateHandle: SavedStateHandle,
) : ViewModel() {

    private val _state = MutableStateFlow(LegacyOrdersUiState(isLoading = true))
    val state: StateFlow<LegacyOrdersUiState> = _state.asStateFlow()

    private var orders: List<Order>? = null // null until a load has succeeded
    private var filter: OrderFilter = savedStateHandle["filter"] ?: OrderFilter.All

    init { load() }

    fun onRetry() = load()

    fun onFilterSelected(value: OrderFilter) {
        filter = value
        savedStateHandle["filter"] = value
        render()
    }

    private fun load() {
        _state.update { it.copy(isLoading = true, error = null) }
        viewModelScope.launch {
            try {
                orders = service.fetchOrders()
                render()
            } catch (e: IOException) {
                _state.update { it.copy(isLoading = false, error = formatter.networkError()) }
            }
        }
    }

    private fun render() {
        val loaded = orders ?: return // a filter tap while loading must not show the empty state
        val visible = loaded.filter { it.matches(filter) }
        _state.update {
            it.copy(isLoading = false, rows = visible.map(formatter::toRow), isEmpty = visible.isEmpty(), error = null)
        }
    }
}
```

Step 3: the Activity stops implementing the view interface and renders the state.

```kotlin
lifecycleScope.launch {
    repeatOnLifecycle(Lifecycle.State.STARTED) {
        viewModel.state.collect { state ->
            binding.progress.isVisible = state.isLoading
            binding.empty.isVisible = state.isEmpty && !state.isLoading
            binding.error.isVisible = state.error != null
            binding.errorText.text = state.error
            adapter.submitList(state.rows)
        }
    }
}
```

Step 4: port the presenter tests to state tests, then refine the state into the sealed `Content` shape so impossible combinations disappear, and replace `formatter.networkError()` (a `String` built with resources) with `UiText`. Step 5, in a later release: replace the XML with Compose inside the same Activity or Fragment, reusing the ViewModel unchanged.

Each step is shippable: step 2 and 3 land together, step 4 is a refactor protected by tests, step 5 is UI only. What disappears along the way: the contract interfaces, attach and detach, the retained-presenter holder, view null checks, and the replay logic for re-attaching after rotation. The filter now survives process death through `SavedStateHandle`, which the MVP version never handled.

### Problem 2: Remove Android types from a ViewModel

This ViewModel builds display strings with `Context`. Rewrite it so it is free of Android UI types, correct after a locale change, and testable on the JVM.

```kotlin
class CartViewModel(private val app: Application, private val cart: CartRepository) : AndroidViewModel(app) {
    val summary: StateFlow<String> = cart.items.map { items ->
        val total = NumberFormat.getCurrencyInstance().format(items.sumOf { it.priceMinor } / 100.0)
        app.resources.getQuantityString(R.plurals.cart_summary, items.size, items.size, total)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")
}
```

#### Solution

The ViewModel exposes the facts; the UI turns them into text.

```kotlin
data class Money(val minor: Long, val currency: String)

data class CartSummaryUi(val itemCount: Int, val total: Money)

class CartViewModel(cart: CartRepository) : ViewModel() {
    val summary: StateFlow<CartSummaryUi> = cart.items
        .map { items ->
            CartSummaryUi(
                itemCount = items.size,
                total = Money(items.sumOf { it.priceMinor }, currency = items.firstOrNull()?.currency ?: "EUR"),
            )
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), CartSummaryUi(0, Money(0, "EUR")))
}

@Composable
fun Money.format(): String {
    // Recomputed when the configuration (and therefore the locale) changes.
    val locale = LocalConfiguration.current.locales[0]
    return remember(this, locale) {
        val iso = Currency.getInstance(currency)
        NumberFormat.getCurrencyInstance(locale).apply {
            currency = iso
            // Setting the currency keeps the locale's digits, so use the currency's own (JPY 0, KWD 3).
            minimumFractionDigits = iso.defaultFractionDigits
            maximumFractionDigits = iso.defaultFractionDigits
        }.format(BigDecimal.valueOf(minor, iso.defaultFractionDigits))
    }
}

@Composable
fun CartSummary(summary: CartSummaryUi) {
    Text(pluralStringResource(R.plurals.cart_summary, summary.itemCount, summary.itemCount, summary.total.format()))
}
```

Why this is better:

- **Locale correctness.** The old version resolved strings and currency format once in the ViewModel, which survives a locale change, so the summary stayed in the old language. Resolving in composition reacts to the new configuration.
- **Money correctness.** Dividing by `100.0` assumes two fraction digits and uses floating point; `BigDecimal.valueOf(minor, fractionDigits)` with the currency's digits does not (the Japanese yen has none). The formatter needs the same digits: `setCurrency` alone would print yen as ¥1,500.00 in a US locale.
- **Testability.** The ViewModel test asserts `CartSummaryUi(itemCount = 2, total = Money(1500, "EUR"))` with no Robolectric; formatting gets its own small test or screenshot test.

The trade-off is that formatting now runs in the UI. It is cheap, and `remember` keyed on the value and locale avoids recomputing it on every recomposition.

### Problem 3: Design the state for a search screen with filters and a selection mode

A product search screen has a query field, category filters, sort order, results that load as the user types, a "select items to compare" mode (up to three items), and a banner when offline. Design the ViewModel's public API and state, and say which parts are saved across process death.

#### Solution

Separate **inputs** (what the user chose), **data** (what was loaded) and **derived state** (what the UI shows):

```kotlin
data class SearchInputs(
    val query: String = "",
    val categories: Set<String> = emptySet(),
    val sort: SortOption = SortOption.Relevance,
)

data class SearchUiState(
    val inputs: SearchInputs = SearchInputs(),
    val results: Results = Results.Idle,
    val selection: Set<String> = emptySet(),
    val isOffline: Boolean = false,
) {
    val isSelecting: Boolean get() = selection.isNotEmpty()
    val canCompare: Boolean get() = selection.size in 2..MAX_COMPARE

    sealed interface Results {
        data object Idle : Results                           // empty query
        data object Loading : Results
        data class Loaded(val items: List<ProductCardUi>) : Results
        data object NoMatches : Results
        data class Failed(val message: UiText) : Results
    }

    companion object { const val MAX_COMPARE = 3 }
}

@HiltViewModel
class SearchViewModel @Inject constructor(
    private val search: SearchProductsUseCase,
    networkMonitor: NetworkMonitor,
    private val savedStateHandle: SavedStateHandle,
) : ViewModel() {

    // Saved: small, user-entered. Restored after process death.
    private val query = savedStateHandle.getStateFlow("query", "")
    private val sort = savedStateHandle.getStateFlow("sort", SortOption.Relevance)
    private val categories = savedStateHandle.getStateFlow("categories", arrayListOf<String>())
    private val selection = savedStateHandle.getStateFlow("selection", arrayListOf<String>())

    private val inputs: Flow<SearchInputs> =
        combine(query, categories, sort) { q, c, s -> SearchInputs(q, c.toSet(), s) }

    private val results: Flow<SearchUiState.Results> = inputs
        .debounce { if (it.query.isBlank()) 0L else 300L }
        .distinctUntilChanged()
        .flatMapLatest { input ->
            if (input.query.isBlank()) flowOf(SearchUiState.Results.Idle)
            else flow {
                emit(SearchUiState.Results.Loading)
                val items = search(input) // cancelled when the inputs change; HTTP errors arrive as IOException
                emit(if (items.isEmpty()) SearchUiState.Results.NoMatches else SearchUiState.Results.Loaded(items))
            }.catch { e ->
                if (e is IOException) emit(SearchUiState.Results.Failed(UiText.Res(R.string.error_network)))
                else throw e
            }
        }

    val state: StateFlow<SearchUiState> = combine(
        inputs, results, selection, networkMonitor.isOnline,
    ) { inputs, results, selection, online ->
        SearchUiState(inputs, results, selection.toSet(), isOffline = !online)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SearchUiState())

    fun onQueryChanged(value: String) { savedStateHandle["query"] = value }
    fun onSortChanged(value: SortOption) { savedStateHandle["sort"] = value }

    fun onCategoryToggled(id: String) {
        val current = categories.value
        savedStateHandle["categories"] = ArrayList(if (id in current) current - id else current + id)
    }

    fun onItemLongPressed(id: String) = toggleSelection(id)
    fun onClearSelection() { savedStateHandle["selection"] = arrayListOf<String>() }

    private fun toggleSelection(id: String) {
        val current = selection.value
        val next = when {
            id in current -> current - id
            current.size < SearchUiState.MAX_COMPARE -> current + id
            else -> current // the UI shows the limit; no state change
        }
        savedStateHandle["selection"] = ArrayList(next)
    }
}
```

Design decisions:

- **Saved:** query, categories, sort and selected ids, because they are small and user-entered. **Not saved:** results and the offline flag, which are reloaded or re-observed.
- **One public state**, because selection, results and inputs interact (a selected id may disappear from new results; the UI can intersect or the ViewModel can prune). Derived flags (`isSelecting`, `canCompare`) are computed properties of the state, so they can never disagree with `selection`.
- **Cancellation of stale searches** comes from `flatMapLatest`; debouncing is skipped for an empty query so clearing the field is instant.
- **Events are functions**, the UI holds no logic beyond rendering, and every rule (selection limit, debounce, error mapping) is testable with virtual time.

A real implementation would keep the text field's editing state in the UI (Compose `TextFieldState`) and push the text to the ViewModel, so typing never waits for a state round trip, and add an `onRetry` that re-runs a failed search; that detail and the debounce tests are covered in the live coding and testing sections.

## Recap

- MVC, MVP and MVVM are presentation patterns; on Android they exist to move logic out of framework classes that are recreated by the system and hard to test.
- Android MVC meant the Activity was controller and view at once, producing god Activities that restarted work on rotation.
- MVP moved logic to a presenter behind a view interface: testable on the JVM, but with manual attach and detach, retained presenters for rotation, and imperative rendering.
- MVVM's key difference is that the ViewModel never references the view; Jetpack's `ViewModel` adds retention across configuration changes, which made MVVM the default.
- Expose one read-only `StateFlow<UiState>` built with `combine` and `stateIn(WhileSubscribed(5_000))`; collect with `repeatOnLifecycle` or `collectAsStateWithLifecycle`.
- Use one combined state for anything with cross-input rules; independent sections can be separate child state holders.
- Prefer state for results of logic (acknowledged by the UI), direct UI callbacks for pure navigation, and a lifecycle-aware `Channel` only for true fire-and-forget effects.
- No `Context`, `Resources` or views in a ViewModel: expose `UiText` and raw values and format in the UI, which also stays correct after a locale change.
- Split fat ViewModels into use cases for business rules and child state holders for independent sections; avoid base ViewModel classes.
- Save inputs (query, filter, selected ids) in `SavedStateHandle`; reload data from the repository.
