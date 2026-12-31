---
title: Android Live Coding Exercises
summary: Six timed Android live-coding exercises (debounced search, a paginated list with retry, an offline cached detail screen with Room, a countdown that survives rotation and process death, an image grid with a memory cache, and a validated sign-up form with unidirectional data flow), each with requirements, scoring points, a full Compose and ViewModel solution, tests and follow-ups.
level: senior
tags: [android, kotlin, compose, viewmodel, live-coding, coroutines, flow, testing, room]
checked: 2026-12-23
---

## Overview

An Android live-coding round asks you to build a small, realistic feature in 45 to 60 minutes: a search screen, a paged list, a detail screen that works offline, a timer, an image grid, a form. You usually share your screen in Android Studio, sometimes with a starter project that already has a fake API. The interviewer is not checking whether you remember every modifier. They are checking whether the code would survive production: state modelled explicitly, coroutines scoped and cancelled, stale results discarded, rotation and process death handled, the UI honest about loading and failure, and the logic testable without a device.

Each exercise below has the brief, the requirements, what the interviewer is scoring, a timed plan, a complete solution with tests, and the follow-ups to expect. The solutions are close to what you can type in the time: a ViewModel, a screen, a fake, a test, and no libraries beyond Jetpack and kotlinx.coroutines.

The code assumes Kotlin 2.x, a recent Compose BOM with Material 3, Lifecycle 2.8 or later (`collectAsStateWithLifecycle`, `viewModelScope`, `SavedStateHandle`), kotlinx-coroutines-test, and JUnit 4 rules for the main dispatcher. Exercise 3 uses Room 2.x syntax; Room 3.0 keeps the same annotations under `androidx.room3`. `debounce` and `flatMapLatest` need opt-ins (`FlowPreview`, `ExperimentalCoroutinesApi`), shown once at the top of each file.

## How live-coding rounds are run

Most companies use one of three formats.

| Format | What you get | What to prioritise |
| --- | --- | --- |
| Blank project | A brief and an empty Compose activity | A working feature first, then structure and tests |
| Starter project | Models, a fake API, maybe Hilt and a nav graph | Read the code for two minutes and follow its conventions |
| Bug hunt or review | A working but flawed screen | Name each bug, its symptom and the fix before typing |

A strong round has the same shape whatever the format:

1. **Clarify for 3 to 5 minutes.** States (empty, loading, error), Compose or Views, minimum SDK, whether rotation and process death matter, whether tests are expected, whether you may add libraries.
2. **Model state before UI.** Write the `UiState` type and the ViewModel's public functions first, and say it out loud: "the screen has five states and three user intents".
3. **Build the happy path end to end** with a fake data source. A working rough feature beats a perfect half-feature.
4. **Close the gaps:** cancellation, stale results, double taps, configuration changes, process death, accessibility labels.
5. **Test or describe tests.** One ViewModel test with virtual time is worth more than another composable.

```mermaid
flowchart LR
  A["Clarify states and scope"] --> B["UiState and ViewModel API"]
  B --> C["Happy path with a fake"]
  C --> D["Loading, empty, error"]
  D --> E["Cancellation, rotation, process death"]
  E --> F["ViewModel test with virtual time"]
```

> [!SENIOR]
> Narrate decisions, not keystrokes. "I keep the debounce in the ViewModel, not in a `LaunchedEffect`, so I can test it with virtual time" tells the interviewer more than ten minutes of silent typing. Seniors also say what they are leaving out and why: "with more time I would move this into a repository, add Hilt, and write a Compose UI test for the error state".

## How it works under the hood

Six mechanisms carry most of these solutions. Interviewers probe them with follow-up questions, so know why each one behaves as it does.

**ViewModel scope and the main thread.** `viewModelScope` is a `SupervisorJob` plus `Dispatchers.Main.immediate`, cancelled when the ViewModel is cleared (the screen leaves the back stack for good, not on rotation). `Main.immediate` means a `launch` from a click handler on the main thread starts running at once, without posting, so the first state update before a suspension is visible in the same frame. One child failing does not cancel its siblings, but an uncaught exception still crashes the app, so catch expected failures inside each `launch`.

**StateFlow, stateIn and lifecycle-aware collection.** A ViewModel exposes `StateFlow<UiState>`: it always has a value, conflates updates and skips values equal to the current one. `stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initial)` runs the upstream only while someone collects, and keeps it alive for 5 seconds after the last collector leaves, which is longer than a configuration change and shorter than a trip to the home screen. In Compose, `collectAsStateWithLifecycle()` collects only while the lifecycle is at least `STARTED`, so a backgrounded screen stops its upstream work.

**What survives what.**

| Holder | Rotation and other recreation | Process death | Typical content |
| --- | --- | --- | --- |
| `remember` | No | No | Animation and scroll helpers derived from other state |
| `rememberSaveable`, `rememberTextFieldState` | Yes | Yes, via the saved-state Bundle | Text being typed, selected tab, expanded flags |
| ViewModel fields | Yes | No | Loaded data, in-flight jobs, caches |
| `SavedStateHandle` | Yes | Yes, via the saved-state Bundle | Ids, queries, timer deadlines: small keys to rebuild from |
| Room, DataStore, files | Yes | Yes | The source of truth for data |

The saved-state Bundle travels through Binder, so keep it small (ids and short strings, never lists of items); a large Bundle can fail with `TransactionTooLargeException`. "Don't keep activities" only destroys the activity (and its ViewModels) while the process lives on, so it is not a process-death test. For real process death, send the app to the background and run `adb shell am kill <package>`.

**Cancellation is how you prevent stale results.** `flatMapLatest` and `collectLatest` cancel the previous inner work when a new value arrives and wait for it to finish before starting the next. A `Job` kept in a field and cancelled before a new `launch` does the same imperatively. Cancellation is cooperative: Retrofit's `suspend` functions cancel the OkHttp call, `delay` throws, and your own loops must check `isActive`. Never swallow `CancellationException` in a broad `catch`.

**Unidirectional data flow.** State flows down from the ViewModel to composables as immutable values; events flow up as function calls (`onQueryChange`, `onRetry`). Composables hold no business logic and no `MutableStateFlow`. That split is what makes the ViewModel testable without UI and the UI previewable without a ViewModel.

```mermaid
sequenceDiagram
  participant UI as Composable
  participant VM as ViewModel
  participant Repo as Repository
  UI->>VM: onQueryChange with new text
  VM->>VM: debounce, then cancel previous search
  VM->>Repo: suspend search
  Repo-->>VM: results or exception
  VM->>VM: map to an immutable UiState
  VM-->>UI: StateFlow emits, Compose recomposes readers
```

**Virtual time in tests.** `kotlinx-coroutines-test` runs coroutines on a `TestCoroutineScheduler` with a virtual clock. `StandardTestDispatcher` queues work until the test advances it; `advanceTimeBy(300)` instantly runs everything scheduled before the 300th virtual millisecond (a task due at exactly 300 needs a further `runCurrent()`), and `advanceUntilIdle()` runs until no work is left outside `backgroundScope`. Replacing `Dispatchers.Main` with a test dispatcher (`Dispatchers.setMain`) makes `viewModelScope` use the same scheduler, so `debounce`, `delay` and timeouts in a ViewModel become deterministic and instant. Collect `stateIn` flows in `backgroundScope` so they are cancelled when the test ends.

```kotlin
// Shared by every test on this page.
class MainDispatcherRule(
    val dispatcher: TestDispatcher = StandardTestDispatcher(),
) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(dispatcher)
    override fun finished(description: Description) = Dispatchers.resetMain()
}
```

`runTest` picks up the scheduler of the `TestDispatcher` installed as `Main`, so the test body, `viewModelScope` and every `delay` share one virtual clock.

## Pitfalls and interview traps

> [!TRAP]
> **Collecting with `collectAsState()` or `launchWhenStarted`.** `collectAsState()` keeps collecting while the app is in the background, and the `launchWhen*` functions are deprecated because they only paused the coroutine. Use `collectAsStateWithLifecycle()` in Compose and `repeatOnLifecycle(Lifecycle.State.STARTED)` in Views.

> [!TRAP]
> **Holding `TextField` text in a `StateFlow` that is updated asynchronously.** If the text a field shows lags behind what was typed by even one frame, the cursor jumps and characters are lost. Keep the field's text in synchronous state (`rememberTextFieldState()`, or a `mutableStateOf` updated directly in `onValueChange`) and derive the search pipeline from it.

> [!TRAP]
> **Booleans instead of states.** `isLoading`, `error` and `items` as independent fields allow impossible combinations (loading and error at once). Use a sealed interface for whole-screen states, and a data class with one sealed load-state field when content and status coexist, as in a paged list.

> [!TRAP]
> **Catching `Exception` around a suspending call.** It catches `CancellationException`, so a cancelled search writes an error state for a request nobody wants. Rethrow cancellation first, or catch only `IOException` and `HttpException`.

> [!TRAP]
> **Starting work in a composable body or in `init` of a composable-scoped object.** Composition can run many times and on many frames. Start work in the ViewModel (from `init` or an intent) or in `LaunchedEffect` keyed on what it depends on.

> [!TRAP]
> **Sending one-off events through a no-replay `SharedFlow`.** An event emitted while no collector is active (during rotation) is dropped. Model the outcome as state (`isRegistered = true`) that the UI reacts to, or use a `Channel` received in a lifecycle-aware collector, and know the trade-offs of each.

> [!WARNING]
> Every coroutine, ticker and collector you start needs an owner that ends it. Interviewers often ask "what happens if the user rotates, backgrounds the app or leaves the screen while this is running?" Have an answer for every piece of async work: which scope owns it, when it is cancelled, and what state the user returns to.

## Interview questions

### Q1. How do you use the first five minutes of a live-coding round?

Clarify scope and states before writing code. Ask whether they want Compose or Views, the minimum SDK, whether there is a real API or a fake, whether rotation and process death are in scope, whether tests are expected, and what "done" looks like. Then say the plan in two sentences: "I will define the API interface and a fake, a ViewModel exposing a `StateFlow` of a sealed `UiState`, then the screen. If there is time, a test for the race with virtual time." Writing the state type and the ViewModel's public functions first gives the interviewer a skeleton to follow and surfaces misunderstandings while they are cheap to fix.

### Q2. Compose or Views, when the interviewer lets you choose?

Compose, unless the starter project is in Views or the role is mostly View maintenance. Compose is the default for new Android UI, it needs less code for lists and state-driven screens, and it makes the state model visible. Say what you would do differently in Views: a `ListAdapter` with `DiffUtil` and stable ids instead of a `LazyColumn`, `viewLifecycleOwner.repeatOnLifecycle(STARTED)` in `viewLifecycleOwner.lifecycleScope` instead of `collectAsStateWithLifecycle`, and view binding cleared in `onDestroyView`. Many production apps still contain both, so showing you know where each one bites is worth a sentence.

### Q3. Where should async work live: in a composable, the ViewModel or a repository?

Business logic and anything that must survive a configuration change belong in the ViewModel, launched in `viewModelScope`: searches, pagination, form submission, timers. Data access belongs in a repository or data source with `suspend` functions and `Flow`s, main-safe by switching to `Dispatchers.IO` inside. Composables use `LaunchedEffect` only for UI-scoped work: scrolling to an item, showing a snackbar, requesting focus, or reporting a UI-derived signal such as "near the end of the list" to the ViewModel. Work started in a composable is cancelled on rotation and restarted, which is wrong for a network request and right for an animation.

### Q4. How do you model a screen's state?

As one immutable type exposed through one `StateFlow`. When the states are mutually exclusive (idle, loading, results, empty, error), use a sealed interface so impossible combinations cannot be represented and the `when` in the UI is exhaustive. When content and a status coexist (a paged list that shows items while loading the next page, a detail screen that shows cached content while refreshing), use a data class with the content plus a sealed status field. Keep raw inputs (the query, the form fields) separate from derived output, and derive validation errors and button enablement from inputs instead of storing them.

### Q5. How do you expose state from a ViewModel?

A private `MutableStateFlow` with a public `asStateFlow()` when the ViewModel computes state imperatively, or a cold pipeline turned hot with `stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initial)` when state is derived from other flows. `WhileSubscribed(5_000)` stops the upstream five seconds after the last collector leaves, which survives rotation and stops database or network work in the background. Update with `_state.update { it.copy(...) }`, which is atomic, rather than reading `value` and writing it back. In Compose, read it with `collectAsStateWithLifecycle()`.

### Q6. How do you handle one-off events such as navigation and snackbars?

The current guidance is to model them as state where you can: `isRegistered = true` in the state, the UI navigates in a `LaunchedEffect` keyed on it, and calls back (`onNavigated()`) if the ViewModel must reset it. State survives rotation and cannot be lost. A `Channel` with `receiveAsFlow()` collected under `repeatOnLifecycle` or `LaunchedEffect` also works and is common in codebases, but delivery is not guaranteed: a buffered event dies with the process, an event can be lost if the collector is cancelled just as it is received, and a plain `LaunchedEffect` collector keeps receiving while the UI is not visible. A no-replay `SharedFlow` is the weakest option: events emitted with no collector are dropped. Say which one you chose and why.

### Q7. How do you stop a slow, stale response from overwriting newer results?

By making the newer request cancel the older one, and by never writing state from a cancelled coroutine. In a flow pipeline, `flatMapLatest` (or `mapLatest`, `collectLatest`) cancels the previous inner flow and waits for it before starting the next. Imperatively, keep the `Job` in a field and cancel it before launching the next one. In a flow pipeline, a cancelled inner flow cannot emit, so a late result never reaches the state even if the data source ignores cancellation. In imperative code, a plain `_state.update` after a call that ignored cancellation would still run, so call `ensureActive()` before writing, or compare a request id when work runs outside structured concurrency.

### Q8. What survives rotation and what survives process death, and how do you test it?

ViewModel fields survive rotation, not process death. `rememberSaveable`, `rememberTextFieldState` and `SavedStateHandle` survive both, through the saved-state Bundle, which should hold small keys such as ids, the query and a timer deadline, never loaded data. Persistent data belongs in Room or DataStore. Test recreation with "Don't keep activities" or `ActivityScenario.recreate()`, and process death by backgrounding the app and running `adb shell am kill <package>`, then returning from Recents. In a unit test, construct a new ViewModel with a `SavedStateHandle` holding the saved values, which is exactly what the system does after process death.

### Q9. How do you make a ViewModel testable in a live round?

Constructor injection of interfaces (`ProductApi`, `ArticleRepository`) with fakes in the test, an injected clock (`() -> Long`) for anything time-based, and `SavedStateHandle` passed in. Do not create `Retrofit` or Room inside the ViewModel. For production wiring without Hilt, a `viewModelFactory { initializer { SearchViewModel(appContainer.productApi) } }` is three lines. With Hilt in the starter project, `@HiltViewModel` and `@Inject constructor` with `hiltViewModel()` in the composable. Keep pure logic (validation, reducers, formatting) in top-level functions that need no coroutines to test.

### Q10. How do you test coroutines and time?

Install a `StandardTestDispatcher` as `Main` with a JUnit rule, run the test body in `runTest`, and drive virtual time with `advanceTimeBy` and `advanceUntilIdle`. Debounces and delays take no real time. Start a collector of a `stateIn` flow in `backgroundScope` so the upstream runs and is cleaned up automatically; or use Turbine's `test { awaitItem() }` to assert a sequence of emissions. Assert on the latest `uiState.value` for end states and on the fake's recorded calls for behaviour such as "one request for five keystrokes". Avoid `Thread.sleep` and real dispatchers in unit tests: they make tests slow and flaky.

### Q11. How do you build lists in Compose so they perform in a live round?

`LazyColumn` or `LazyVerticalGrid` with `items(list, key = { it.id })`, so item state and scroll position follow the item rather than the index when the list changes. Pass immutable models (data classes with `val`s and read-only collections) so the compiler can skip unchanged items; strong skipping mode is the default, but stable inputs still decide whether skipping helps. Pass item callbacks that take an id (`onClick: (Long) -> Unit`) rather than building a new lambda per item that captures the whole model. Derive "near the end" with `derivedStateOf` over `LazyListState` so scrolling does not recompose the whole screen on every pixel.

### Q12. What changes when the exercise is in Views?

The ViewModel and tests stay the same; only the rendering changes. Use a `ListAdapter` with a `DiffUtil.ItemCallback` comparing ids in `areItemsTheSame` and content in `areContentsTheSame`, and submit new lists rather than mutating the old one. Collect state in `viewLifecycleOwner.lifecycleScope.launch { viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) { viewModel.state.collect(::render) } }` (a bare `repeatOnLifecycle` in a Fragment would use the Fragment's own lifecycle). Null out view binding in `onDestroyView` because the Fragment outlives its view. For pagination, add a `RecyclerView.OnScrollListener` that checks `findLastVisibleItemPosition()`. Image requests in recycled rows must be cancelled when the row is rebound.

### Q13. What do you do when you are running out of time?

Stop adding features and make what exists correct and explained. Finish the state that is half-written, remove dead code, and say aloud the gaps and how you would close them: "the retry is missing for page two; it would call the same `loadNextPage` that is already guarded", "I would add a test for process death by creating a new ViewModel with the saved handle". Interviewers score a working, honest 80% above a broken 100%. If you must cut, cut UI polish before cancellation and state correctness.

### Q14. How do you handle a requirement change in the middle of the round?

Restate it, find where it lands in your state model, and change that first. A good state model makes most changes local: "show cached results while refreshing" becomes a status field next to the content; "debounce only for long queries" becomes the lambda form of `debounce`. If the change conflicts with an earlier choice, say so and pick the smallest correct change rather than a rewrite. The interviewer often introduces the change to see whether you can extend your own design; a design that absorbs it is the point being scored.

### Q15. What do senior candidates do differently in live coding?

They lead with the state model and the ownership of async work, so cancellation, rotation and process death are handled by design instead of patched at the end. They name trade-offs without being asked (state versus channel for events, offset versus cursor pagination, memory cache size), write one meaningful test with virtual time, and keep the code shaped for a team: an interface at the data boundary, pure functions for logic, previews possible because composables take state and lambdas. They also say what they would do in production that they did not do in 45 minutes, which shows the gap is a choice, not a blind spot.

> [!SENIOR]
> In the debrief, connect each choice to a production failure you have seen: "`WhileSubscribed(5_000)` because an always-on `Eagerly` flow kept polling in the background", "the guard on `loadNextPage` because duplicate page requests produced duplicated rows". That turns a coding exercise into evidence of judgement.

## Problem solving

### Problem 1: Debounced search with cancellation

Build a product search screen. Query the API only after 300 ms without typing and only for two or more characters. Show idle, loading, results, empty and error states with a retry. A slow response to an old query must never replace the results of a newer one, and the query must survive rotation and process death.

**Requirements**

- Debounce of 300 ms, configurable for tests; queries shorter than two characters show the idle state at once.
- Each new query cancels the search in flight.
- Retry repeats the current query.
- The text field keeps its content across rotation and process death.

**What the interviewer looks for**

- The pipeline in the ViewModel, built from `debounce`, `distinctUntilChanged` and `flatMapLatest`, not timers in a composable.
- A sealed state type, including an explicit empty state.
- `CancellationException` never turned into an error state.
- Text field state that is synchronous, and tests that run in virtual time.

**Timed plan (40 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 4 | Clarify minimum length, empty and error copy, process death |
| 4 to 16 | `ProductApi`, `SearchUiState`, `SearchViewModel` pipeline |
| 16 to 26 | Screen with a text field and the state `when` |
| 26 to 36 | Tests: one request for rapid typing, stale search cancelled, retry |
| 36 to 40 | Follow-ups |

#### Solution

```kotlin
@file:OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)

data class Product(val id: Long, val name: String)

interface ProductApi {
    suspend fun search(query: String): List<Product>
}

sealed interface SearchUiState {
    data object Idle : SearchUiState
    data object Loading : SearchUiState
    data class Results(val products: List<Product>) : SearchUiState
    data class Empty(val query: String) : SearchUiState
    data class Error(val message: String) : SearchUiState
}

class SearchViewModel(
    private val api: ProductApi,
    private val debounceMillis: Long = 300,
) : ViewModel() {

    private val query = MutableStateFlow("")
    private val retries = MutableStateFlow(0)

    val uiState: StateFlow<SearchUiState> = query
        .map { it.trim() }
        .debounce { q -> if (q.length < MIN_QUERY_LENGTH) 0L else debounceMillis } // Clear at once.
        .distinctUntilChanged()
        .combine(retries) { q, attempt -> q to attempt } // A retry re-emits the same query.
        .flatMapLatest { (q, _) -> search(q) }           // Cancels the previous search.
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SearchUiState.Idle)

    fun onQueryChange(text: String) {
        query.value = text
    }

    fun retry() {
        retries.update { it + 1 }
    }

    private fun search(q: String): Flow<SearchUiState> =
        if (q.length < MIN_QUERY_LENGTH) {
            flowOf(SearchUiState.Idle)
        } else {
            flow {
                emit(SearchUiState.Loading)
                val result = try {
                    val products = api.search(q)
                    if (products.isEmpty()) SearchUiState.Empty(q) else SearchUiState.Results(products)
                } catch (e: CancellationException) {
                    throw e // A newer query or the screen leaving: not an error.
                } catch (e: Exception) {
                    SearchUiState.Error("Search failed. Check your connection and try again.")
                }
                emit(result) // Emit outside try: never catch exceptions thrown downstream.
            }
        }

    companion object {
        const val MIN_QUERY_LENGTH = 2
    }
}
```

The screen owns the text with `rememberTextFieldState()`, which is saved across rotation and process death, and reports changes to the ViewModel through `snapshotFlow`. The text the field shows never waits for a flow, so the cursor cannot jump.

```kotlin
@Composable
fun SearchRoute(viewModel: SearchViewModel) {
    val queryState = rememberTextFieldState()
    LaunchedEffect(queryState) {
        snapshotFlow { queryState.text.toString() }.collect(viewModel::onQueryChange)
    }
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    SearchScreen(queryState = queryState, uiState = uiState, onRetry = viewModel::retry)
}

@Composable
fun SearchScreen(
    queryState: TextFieldState,
    uiState: SearchUiState,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.fillMaxSize().padding(16.dp)) {
        OutlinedTextField(
            state = queryState,
            label = { Text("Search products") },
            lineLimits = TextFieldLineLimits.SingleLine,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(16.dp))
        when (uiState) {
            SearchUiState.Idle -> Text("Type at least two characters")
            SearchUiState.Loading -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
            is SearchUiState.Empty -> Text("No products match \"${uiState.query}\"")
            is SearchUiState.Error -> Column {
                Text(uiState.message)
                Button(onClick = onRetry) { Text("Retry") }
            }
            is SearchUiState.Results -> LazyColumn {
                items(uiState.products, key = { it.id }) { product ->
                    Text(product.name, Modifier.fillMaxWidth().padding(vertical = 12.dp))
                }
            }
        }
    }
}
```

The state-based `OutlinedTextField(state = ...)` overload is in Material 3 1.4 and later. On an older version, keep the text in a `mutableStateOf` inside the ViewModel, set it directly in `onValueChange`, and feed the pipeline from it; do not round-trip the visible text through an asynchronous `StateFlow`.

```kotlin
class FakeProductApi(private val latencyMillis: Long = 0) : ProductApi {
    val requested = mutableListOf<String>()
    var failure: Exception? = null

    override suspend fun search(query: String): List<Product> {
        requested += query
        delay(latencyMillis)
        failure?.let { throw it }
        return listOf(Product(1, "Result for $query"))
    }
}

class SearchViewModelTest {
    @get:Rule
    val mainRule = MainDispatcherRule()

    private fun TestScope.startCollecting(vm: SearchViewModel) {
        backgroundScope.launch { vm.uiState.collect {} } // Keeps WhileSubscribed upstream running.
    }

    @Test
    fun rapidTypingSendsOneRequest() = runTest {
        val api = FakeProductApi()
        val vm = SearchViewModel(api)
        startCollecting(vm)
        for (text in listOf("p", "ph", "pho", "phon", "phone")) {
            vm.onQueryChange(text)
            advanceTimeBy(100) // Faster than the debounce.
        }
        advanceUntilIdle()
        assertEquals(listOf("phone"), api.requested)
        assertEquals(SearchUiState.Results(listOf(Product(1, "Result for phone"))), vm.uiState.value)
    }

    @Test
    fun newQueryCancelsSlowSearch() = runTest {
        val api = FakeProductApi(latencyMillis = 1_000)
        val vm = SearchViewModel(api)
        startCollecting(vm)
        vm.onQueryChange("tv")
        advanceTimeBy(500) // Debounced at 300 ms, request in flight.
        assertEquals(SearchUiState.Loading, vm.uiState.value)
        vm.onQueryChange("radio")
        advanceUntilIdle()
        assertEquals(listOf("tv", "radio"), api.requested)
        assertEquals(SearchUiState.Results(listOf(Product(1, "Result for radio"))), vm.uiState.value)
    }

    @Test
    fun errorThenRetry() = runTest {
        val api = FakeProductApi().apply { failure = IOException("offline") }
        val vm = SearchViewModel(api)
        startCollecting(vm)
        vm.onQueryChange("tv")
        advanceUntilIdle()
        assertTrue(vm.uiState.value is SearchUiState.Error)
        api.failure = null
        vm.retry()
        advanceUntilIdle()
        assertTrue(vm.uiState.value is SearchUiState.Results)
    }
}
```

`debounce` and `delay` run on the test scheduler because `viewModelScope` uses `Dispatchers.Main`, which the rule replaced. The second test proves the race is handled: the `tv` search is still in its one-second delay when `radio` arrives, `flatMapLatest` cancels it, and its result never reaches the state.

#### Follow-up extensions

- **Keep old results while loading** a refined query: make the state a data class with `products` plus a status, so the list does not flash empty on every keystroke.
- **Recent searches** in DataStore, shown in the idle state, and written only when a result is tapped, not on every debounced query.
- **Paging** for large result sets: `flatMapLatest { q -> Pager(...) { SearchPagingSource(api, q) }.flow }.cachedIn(viewModelScope)`.

### Problem 2: Paginated list with retry

Show an endless list of articles from a paged API (`page`, `pageSize`, returns items and the next page number or `null`). Load the first page on open, load the next page when the user nears the end, show a footer spinner while loading, a retry button when a page fails, and an end-of-list message. A failed page must keep the items already loaded.

**Requirements**

- First-page loading, error and empty states fill the screen; later pages report status in a footer.
- Never request the same page twice concurrently, and never request past the end.
- Retry repeats the failed page; pull to refresh is a follow-up.

**What the interviewer looks for**

- A data class state with the items plus one sealed load-state field.
- A guard against duplicate loads, and a `Job` that refresh can cancel.
- The "near the end" signal computed with `derivedStateOf`, not on every scroll pixel.
- Stable keys in the `LazyColumn` and de-duplication when pages overlap.

**Timed plan (45 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify page size, end detection, first-page versus next-page errors |
| 5 to 18 | State types and `FeedViewModel` with the guard |
| 18 to 32 | `LazyColumn`, footer and the load-more trigger |
| 32 to 42 | Tests: duplicate calls ignored, failed page retried, end reached |
| 42 to 45 | Follow-ups: Paging 3, refresh, offline |

#### Solution

```kotlin
data class Article(val id: Long, val title: String)
data class Page(val items: List<Article>, val nextPage: Int?) // nextPage is null on the last page.

interface ArticleApi {
    suspend fun articles(page: Int, pageSize: Int): Page
}

sealed interface LoadState {
    data object Idle : LoadState
    data object Loading : LoadState
    data class Error(val message: String) : LoadState
    data object EndReached : LoadState
}

data class FeedUiState(
    val items: List<Article> = emptyList(),
    val loadState: LoadState = LoadState.Idle,
)

class FeedViewModel(
    private val api: ArticleApi,
    private val pageSize: Int = 20,
) : ViewModel() {

    private val _state = MutableStateFlow(FeedUiState())
    val state: StateFlow<FeedUiState> = _state.asStateFlow()

    private var nextPage: Int? = 1
    private var loadJob: Job? = null

    init {
        loadNextPage()
    }

    fun loadNextPage() {
        val page = nextPage ?: return          // End reached.
        if (loadJob?.isActive == true) return  // A page is already loading.
        loadJob = viewModelScope.launch {
            _state.update { it.copy(loadState = LoadState.Loading) }
            try {
                val result = api.articles(page, pageSize)
                ensureActive() // Refresh may have cancelled us while the call ignored cancellation.
                nextPage = result.nextPage
                _state.update { current ->
                    current.copy(
                        items = (current.items + result.items).distinctBy { it.id }, // Pages can overlap.
                        loadState = if (result.nextPage == null) LoadState.EndReached else LoadState.Idle,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ensureActive() // A cancelled load must not overwrite the refresh that replaced it.
                _state.update { it.copy(loadState = LoadState.Error("Could not load articles")) }
            }
        }
    }

    fun retry() = loadNextPage()

    fun refresh() {
        loadJob?.cancel()
        nextPage = 1
        _state.value = FeedUiState()
        loadNextPage()
    }
}
```

All mutation happens on the main thread (`viewModelScope` uses `Dispatchers.Main.immediate`), so the `loadJob` check and the `nextPage` field need no lock. `nextPage` is private state, not part of the UI state, because the UI has no use for it.

```kotlin
private const val PREFETCH_DISTANCE = 5

@Composable
fun FeedScreen(
    state: FeedUiState,
    onLoadMore: () -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val loadState = state.loadState
    when {
        state.items.isEmpty() && loadState is LoadState.Loading ->
            Box(modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        state.items.isEmpty() && loadState is LoadState.Error ->
            Column(modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center) {
                Text(loadState.message)
                Button(onClick = onRetry) { Text("Retry") }
            }
        state.items.isEmpty() && loadState == LoadState.EndReached ->
            Text("No articles yet", modifier.padding(24.dp))
        else -> {
            val listState = rememberLazyListState()
            val nearEnd by remember(listState) {
                derivedStateOf {
                    val info = listState.layoutInfo
                    val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: -1
                    // Nothing is measured before the first layout: without this check, page 2 loads at once.
                    info.totalItemsCount > 0 && lastVisible >= info.totalItemsCount - PREFETCH_DISTANCE
                }
            }
            // Keyed on the size too: a short first page keeps nearEnd true, and must still load page 2.
            LaunchedEffect(nearEnd, state.items.size) {
                if (nearEnd) onLoadMore()
            }
            LazyColumn(state = listState, modifier = modifier.fillMaxSize()) {
                items(state.items, key = { it.id }) { article ->
                    Text(article.title, Modifier.fillMaxWidth().padding(16.dp))
                }
                item(key = "footer") { Footer(loadState, onRetry) }
            }
        }
    }
}

@Composable
private fun Footer(loadState: LoadState, onRetry: () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
        when (loadState) {
            LoadState.Loading -> CircularProgressIndicator()
            is LoadState.Error -> Button(onClick = onRetry) { Text("Retry loading more") }
            LoadState.EndReached -> Text("You are all caught up")
            LoadState.Idle -> Unit
        }
    }
}
```

`derivedStateOf` turns a value that changes on every scroll frame (`layoutInfo`) into a Boolean that changes rarely, so the effect restarts only when crossing the threshold. After a failed page, `nearEnd` stays `true` and the size does not change, so nothing retries in a loop; the user taps Retry, or scrolls away and back.

```kotlin
class FakeArticleApi(private val totalPages: Int = 3) : ArticleApi {
    val requestedPages = mutableListOf<Int>()
    var failNextRequest = false

    override suspend fun articles(page: Int, pageSize: Int): Page {
        requestedPages += page
        delay(100)
        if (failNextRequest) {
            failNextRequest = false
            throw IOException("timeout")
        }
        val items = List(pageSize) { i -> Article(((page - 1) * pageSize + i).toLong(), "Article $page.$i") }
        return Page(items, nextPage = if (page < totalPages) page + 1 else null)
    }
}

class FeedViewModelTest {
    @get:Rule
    val mainRule = MainDispatcherRule()

    @Test
    fun duplicateLoadRequestsAreIgnored() = runTest {
        val api = FakeArticleApi()
        val vm = FeedViewModel(api, pageSize = 2)
        advanceUntilIdle() // Page 1 from init.
        vm.loadNextPage()
        vm.loadNextPage()  // Page 2 is still loading: ignored.
        advanceUntilIdle()
        assertEquals(listOf(1, 2), api.requestedPages)
        assertEquals(4, vm.state.value.items.size)
    }

    @Test
    fun failedPageKeepsItemsAndCanBeRetriedUntilTheEnd() = runTest {
        val api = FakeArticleApi(totalPages = 2)
        val vm = FeedViewModel(api, pageSize = 2)
        advanceUntilIdle()
        api.failNextRequest = true
        vm.loadNextPage()
        advanceUntilIdle()
        assertTrue(vm.state.value.loadState is LoadState.Error)
        assertEquals(2, vm.state.value.items.size)
        vm.retry()
        advanceUntilIdle()
        assertEquals(LoadState.EndReached, vm.state.value.loadState)
        vm.loadNextPage() // Past the end: no request.
        advanceUntilIdle()
        assertEquals(listOf(1, 2, 2), api.requestedPages)
    }
}
```

A coroutine started with the default start mode is active as soon as `launch` returns, even before it runs, which is why the second `loadNextPage()` sees an active job and returns.

#### Follow-up extensions

- **Paging 3:** a `PagingSource` with `load(params)`, `Pager(PagingConfig(pageSize = 20)).flow.cachedIn(viewModelScope)`, and `collectAsLazyPagingItems()`; its `LoadState` for refresh, prepend and append replaces the hand-written one.
- **Pull to refresh** with Material 3's `PullToRefreshBox`, calling a `refresh()` that keeps the old items until the new first page arrives, so the indicator sits above the list instead of a full-screen spinner.
- **Cursor pagination:** with offset pages, inserts on the server shift items between pages; a cursor (`after = lastId`) avoids duplicates and gaps, and the `distinctBy` becomes a safety net.
- **Offline:** write pages into Room and let the UI observe the database (Paging's `RemoteMediator`), so the list survives process death and works without a network.

### Problem 3: Offline cached detail screen with Room

Build an article detail screen that shows the cached copy immediately (also offline), refreshes from the network when the cache is older than 15 minutes, shows a small "updating" indicator during the refresh, and reports a failed refresh without hiding the cached content. With no cache and no network, show a full-screen error with retry.

**Requirements**

- Room is the single source of truth: the UI observes the database, the network only writes into it.
- Staleness is decided from a stored fetch time and an injected clock.
- A failed refresh with a cached copy shows the content plus a snackbar; without a cache, a full error.
- The article id comes from navigation arguments and survives process death.

**What the interviewer looks for**

- A `Flow` query from the DAO, mapped to a domain model, and `@Upsert` for writes.
- Refresh status kept apart from content, combined into one state.
- A testable repository: DAO and API behind interfaces, clock injected.
- A clear answer to "what does the user see offline on first launch?"

**Timed plan (50 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify freshness rule, offline first launch, error copy |
| 5 to 18 | Entity, DAO, repository with `refreshIfStale` |
| 18 to 30 | ViewModel combining the cached article with refresh status |
| 30 to 40 | Screen with snackbar for refresh errors |
| 40 to 50 | Tests with a fake DAO: cache shown when offline, stale refresh |

#### Solution

```kotlin
// Room 2.x syntax. In Room 3.0 the same annotations live in androidx.room3.
@Entity(tableName = "articles")
data class ArticleEntity(
    @PrimaryKey val id: Long,
    val title: String,
    val body: String,
    val fetchedAtMillis: Long,
)

@Dao
interface ArticleDao {
    @Query("SELECT * FROM articles WHERE id = :id")
    fun observe(id: Long): Flow<ArticleEntity?>   // Re-emits whenever the table changes.

    @Query("SELECT fetchedAtMillis FROM articles WHERE id = :id")
    suspend fun fetchedAt(id: Long): Long?

    @Upsert
    suspend fun upsert(article: ArticleEntity)
}

data class ArticleDto(val id: Long, val title: String, val body: String)

interface ArticleDetailApi {
    suspend fun article(id: Long): ArticleDto
}

data class ArticleDetail(val id: Long, val title: String, val body: String)

class ArticleRepository(
    private val dao: ArticleDao,
    private val api: ArticleDetailApi,
    private val nowMillis: () -> Long = System::currentTimeMillis, // Wall clock: the age must survive reboots.
    private val maxAgeMillis: Long = 15 * 60 * 1_000L,
) {
    fun observe(id: Long): Flow<ArticleDetail?> =
        dao.observe(id)
            .map { entity -> entity?.let { ArticleDetail(it.id, it.title, it.body) } }
            .distinctUntilChanged() // Room re-emits on any write to the table, even to other rows.

    /** Fetches from the network only when the cached copy is missing or older than maxAgeMillis. */
    suspend fun refreshIfStale(id: Long, force: Boolean = false) {
        val fetchedAt = dao.fetchedAt(id)
        // A negative age means the device clock was moved back: treat the copy as stale.
        if (!force && fetchedAt != null && nowMillis() - fetchedAt in 0 until maxAgeMillis) return
        val dto = api.article(id)
        dao.upsert(ArticleEntity(dto.id, dto.title, dto.body, fetchedAtMillis = nowMillis()))
    }
}
```

`Room` makes `suspend` DAO functions and `Flow` queries main-safe by running them on its own executors, so the repository needs no `withContext`. A `Flow` query is backed by the invalidation tracker: any write to `articles` re-runs the query, which is why the `distinctUntilChanged` is there.

```kotlin
sealed interface RefreshStatus {
    data object Idle : RefreshStatus
    data object Refreshing : RefreshStatus
    data class Failed(val message: String) : RefreshStatus
}

data class DetailUiState(
    val article: ArticleDetail? = null,
    val refresh: RefreshStatus = RefreshStatus.Refreshing,
    val cacheChecked: Boolean = false, // False until the database has answered once.
)

class ArticleDetailViewModel(
    savedStateHandle: SavedStateHandle,
    private val repository: ArticleRepository,
) : ViewModel() {

    private val articleId: Long = checkNotNull(savedStateHandle["articleId"]) // Restored after process death.
    private val refreshStatus = MutableStateFlow<RefreshStatus>(RefreshStatus.Idle)
    private var refreshJob: Job? = null

    val uiState: StateFlow<DetailUiState> =
        combine(repository.observe(articleId), refreshStatus) { article, status ->
            DetailUiState(article = article, refresh = status, cacheChecked = true)
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), DetailUiState())

    init {
        refresh(force = false)
    }

    fun refresh(force: Boolean = true) {
        if (refreshJob?.isActive == true) return
        refreshJob = viewModelScope.launch {
            refreshStatus.value = RefreshStatus.Refreshing
            refreshStatus.value = try {
                repository.refreshIfStale(articleId, force)
                RefreshStatus.Idle
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                RefreshStatus.Failed("Could not update the article")
            }
        }
    }

    fun onRefreshErrorShown() {
        if (refreshStatus.value is RefreshStatus.Failed) refreshStatus.value = RefreshStatus.Idle
    }
}
```

```kotlin
@Composable
fun ArticleDetailScreen(
    state: DetailUiState,
    onRetry: () -> Unit,
    onRefreshErrorShown: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val snackbarHostState = remember { SnackbarHostState() }
    val failure = state.refresh as? RefreshStatus.Failed
    // Only a failed refresh over cached content becomes a snackbar.
    LaunchedEffect(failure, state.article != null) {
        if (failure != null && state.article != null) {
            snackbarHostState.showSnackbar("${failure.message}. Showing the saved copy.")
            onRefreshErrorShown()
        }
    }
    Scaffold(modifier = modifier, snackbarHost = { SnackbarHost(snackbarHostState) }) { padding ->
        val article = state.article
        Box(Modifier.fillMaxSize().padding(padding)) {
            when {
                article != null -> Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                    if (state.refresh == RefreshStatus.Refreshing) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                    }
                    Text(article.title, style = MaterialTheme.typography.headlineSmall)
                    Spacer(Modifier.height(12.dp))
                    Text(article.body, style = MaterialTheme.typography.bodyLarge)
                }
                failure != null && state.cacheChecked -> Column(
                    Modifier.align(Alignment.Center).padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text("Could not load this article.") // Offline or a server error: do not guess.
                    Button(onClick = onRetry) { Text("Retry") }
                }
                else -> CircularProgressIndicator(Modifier.align(Alignment.Center))
            }
        }
    }
}
```

The test fakes the DAO with a `MutableStateFlow` of rows, which behaves like Room's invalidation for this purpose. An in-memory Room database (`Room.inMemoryDatabaseBuilder`) in a Robolectric or instrumented test is the next layer up and is worth naming.

```kotlin
class FakeArticleDao : ArticleDao {
    val rows = MutableStateFlow<Map<Long, ArticleEntity>>(emptyMap())
    override fun observe(id: Long): Flow<ArticleEntity?> = rows.map { it[id] }
    override suspend fun fetchedAt(id: Long): Long? = rows.value[id]?.fetchedAtMillis
    override suspend fun upsert(article: ArticleEntity) = rows.update { it + (article.id to article) }
}

class FakeDetailApi : ArticleDetailApi {
    var calls = 0
    var offline = false
    override suspend fun article(id: Long): ArticleDto {
        calls++
        delay(200)
        if (offline) throw IOException("offline")
        return ArticleDto(id, "Fresh title", "Fresh body")
    }
}

class ArticleDetailViewModelTest {
    @get:Rule
    val mainRule = MainDispatcherRule()

    private val dao = FakeArticleDao()
    private val api = FakeDetailApi()

    private fun TestScope.viewModel(): ArticleDetailViewModel {
        val repository = ArticleRepository(dao, api, nowMillis = { testScheduler.currentTime })
        return ArticleDetailViewModel(SavedStateHandle(mapOf("articleId" to 7L)), repository)
            .also { vm -> backgroundScope.launch { vm.uiState.collect {} } }
    }

    @Test
    fun offlineWithCacheShowsCachedArticleAndFailure() = runTest {
        dao.rows.value = mapOf(7L to ArticleEntity(7, "Cached", "Old body", fetchedAtMillis = 0))
        advanceTimeBy(20 * 60 * 1_000L) // Cache is now 20 minutes old: stale.
        api.offline = true
        val vm = viewModel()
        advanceUntilIdle()
        assertEquals("Cached", vm.uiState.value.article?.title)
        assertTrue(vm.uiState.value.refresh is RefreshStatus.Failed)
    }

    @Test
    fun freshCacheSkipsTheNetwork() = runTest {
        dao.rows.value = mapOf(7L to ArticleEntity(7, "Cached", "Body", fetchedAtMillis = 0))
        val vm = viewModel()
        advanceUntilIdle()
        assertEquals(0, api.calls)
        assertEquals(RefreshStatus.Idle, vm.uiState.value.refresh)
    }

    @Test
    fun missingCacheFetchesAndStores() = runTest {
        val vm = viewModel()
        advanceUntilIdle()
        assertEquals("Fresh title", vm.uiState.value.article?.title)
        assertEquals(1, api.calls)
    }
}
```

#### Follow-up extensions

- **Retry when connectivity returns:** observe `ConnectivityManager.registerDefaultNetworkCallback` as a `callbackFlow` and refresh once when the network comes back, if the last refresh failed. Treat the request result, not connectivity, as the truth.
- **Background freshness:** a periodic `WorkManager` job with a network constraint that refreshes recently viewed articles, so the cache is warm when the user opens the app offline.
- **Conflicts:** if the article is editable offline, add a `pendingSync` column and an outbox table, detect conflicts with a base version rather than device clocks, and decide the merge rule (server wins, ask the user, or field-level merge).

### Problem 4: Countdown timer that survives rotation and process death

Build a countdown from five minutes that shows `mm:ss` and can start, pause, resume and reset. It must stay correct across rotation, after the process is killed in the background and restored, and while the screen is off. When it reaches zero, the screen shows "Done" and plays one alert, exactly once, even if the user rotates afterwards.

**Requirements**

- Time is computed from a deadline, never by counting ticks.
- The deadline and status are stored in `SavedStateHandle`, so a restored process resumes correctly, or finishes if the deadline passed while it was dead.
- Updates once per second, aligned to the second boundary of the remaining time, with no drift.
- The completion alert is not repeated by rotation.

**What the interviewer looks for**

- `SystemClock.elapsedRealtime()` (monotonic, counts deep sleep) injected as a clock, not `System.currentTimeMillis()`.
- A single ticker job owned by the ViewModel, cancelled on pause and reset.
- The one-off alert modelled as state that the UI acknowledges.
- Tests in virtual time, including a simulated restore.

**Timed plan (45 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify behaviour after process death and in the background |
| 5 to 22 | State, saved keys, start, pause, reset, ticker |
| 22 to 30 | Screen and the alert acknowledgement |
| 30 to 42 | Tests: countdown, pause, restore after process death, finish once |
| 42 to 45 | Follow-ups: alarm when the process is dead |

#### Solution

```kotlin
enum class TimerStatus { Idle, Running, Paused, Finished }

data class TimerUiState(
    val remainingMillis: Long,
    val status: TimerStatus,
    val alertPending: Boolean = false,
) {
    /** Rounds up, so 4.2 seconds left shows 00:05 and the display reaches 00:00 only at the end. */
    val label: String
        get() {
            val totalSeconds = (remainingMillis + 999) / 1_000
            return "%02d:%02d".format(totalSeconds / 60, totalSeconds % 60)
        }
}

class TimerViewModel(
    private val savedState: SavedStateHandle,
    private val now: () -> Long = SystemClock::elapsedRealtime, // Survives process death, not reboot.
    private val durationMillis: Long = 5 * 60 * 1_000L,
) : ViewModel() {

    private val _state = MutableStateFlow(restore())
    val state: StateFlow<TimerUiState> = _state.asStateFlow()
    private var ticker: Job? = null

    init {
        if (_state.value.status == TimerStatus.Running) startTicker()
    }

    fun start() {
        val current = _state.value
        if (current.status == TimerStatus.Running || current.status == TimerStatus.Finished) return
        val remaining = if (current.status == TimerStatus.Idle) durationMillis else current.remainingMillis
        savedState[KEY_DEADLINE] = now() + remaining
        save(TimerStatus.Running, remaining)
        startTicker()
    }

    fun pause() {
        if (_state.value.status != TimerStatus.Running) return
        ticker?.cancel()
        save(TimerStatus.Paused, remainingUntilDeadline())
    }

    fun reset() {
        ticker?.cancel()
        save(TimerStatus.Idle, durationMillis)
    }

    fun onAlertShown() {
        savedState[KEY_ALERT] = false
        _state.update { it.copy(alertPending = false) }
    }

    private fun startTicker() {
        ticker?.cancel()
        ticker = viewModelScope.launch {
            while (true) {
                val remaining = remainingUntilDeadline()
                if (remaining <= 0) {
                    save(TimerStatus.Finished, 0, alertPending = true)
                    return@launch
                }
                _state.update { it.copy(remainingMillis = remaining) }
                // Wake exactly when the displayed second changes: no drift, no wasted frames.
                val untilNextSecond = remaining % 1_000
                delay(if (untilNextSecond == 0L) 1_000 else untilNextSecond)
            }
        }
    }

    private fun remainingUntilDeadline(): Long =
        (checkNotNull(savedState.get<Long>(KEY_DEADLINE)) - now()).coerceAtLeast(0)

    private fun save(status: TimerStatus, remaining: Long, alertPending: Boolean = false) {
        savedState[KEY_STATUS] = status.name
        savedState[KEY_REMAINING] = remaining
        savedState[KEY_ALERT] = alertPending // Also cleared by reset.
        _state.value = TimerUiState(remaining, status, alertPending)
    }

    /** Rebuilds state from the saved keys: new screen, rotation, or a restored process. */
    private fun restore(): TimerUiState {
        val status = savedState.get<String>(KEY_STATUS)?.let(TimerStatus::valueOf) ?: TimerStatus.Idle
        val alert = savedState.get<Boolean>(KEY_ALERT) ?: false
        return when (status) {
            TimerStatus.Running -> TimerUiState(remainingUntilDeadline(), TimerStatus.Running)
            else -> TimerUiState(savedState.get<Long>(KEY_REMAINING) ?: durationMillis, status, alert)
        }
    }

    private companion object {
        const val KEY_STATUS = "timer_status"
        const val KEY_REMAINING = "timer_remaining"
        const val KEY_DEADLINE = "timer_deadline"
        const val KEY_ALERT = "timer_alert_pending"
    }
}
```

A restored `Running` timer whose deadline has passed reports zero remaining; the ticker's first iteration then finishes it and raises the alert once. The status is saved as a `String` because it is trivially safe in a Bundle; an enum (which is `Serializable`) also works.

```kotlin
@Composable
fun TimerScreen(
    state: TimerUiState,
    onStart: () -> Unit,
    onPause: () -> Unit,
    onReset: () -> Unit,
    onAlertShown: () -> Unit,
) {
    val haptics = LocalHapticFeedback.current
    LaunchedEffect(state.alertPending) {
        if (state.alertPending) {
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            onAlertShown() // Acknowledge, so rotation does not repeat the alert.
        }
    }
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = if (state.status == TimerStatus.Finished) "Done" else state.label,
            style = MaterialTheme.typography.displayLarge,
            // Announce only the end: a live region on a ticking label makes TalkBack read every second.
            modifier = Modifier.semantics {
                if (state.status == TimerStatus.Finished) liveRegion = LiveRegionMode.Polite
            },
        )
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            when (state.status) {
                TimerStatus.Running -> Button(onClick = onPause) { Text("Pause") }
                TimerStatus.Finished -> Unit
                else -> Button(onClick = onStart) {
                    Text(if (state.status == TimerStatus.Paused) "Resume" else "Start")
                }
            }
            OutlinedButton(onClick = onReset) { Text("Reset") }
        }
    }
}
```

```kotlin
class TimerViewModelTest {
    @get:Rule
    val mainRule = MainDispatcherRule()

    private fun TestScope.timer(handle: SavedStateHandle = SavedStateHandle()) =
        TimerViewModel(handle, now = { testScheduler.currentTime }, durationMillis = 5_000)

    @Test
    fun countsDownFromTheDeadline() = runTest {
        val vm = timer()
        vm.start()
        advanceTimeBy(1_500)
        assertEquals("00:04", vm.state.value.label)
        vm.pause()
        advanceTimeBy(10_000) // Paused: time passes, the timer does not.
        assertEquals(TimerStatus.Paused, vm.state.value.status)
        assertEquals("00:04", vm.state.value.label)
    }

    @Test
    fun restoredProcessResumesFromTheSavedDeadline() = runTest {
        advanceTimeBy(1_000) // The clock is at 1,000 ms when the "new process" starts.
        val restored = SavedStateHandle(
            mapOf("timer_status" to "Running", "timer_deadline" to 4_000L, "timer_remaining" to 5_000L),
        )
        val vm = timer(restored)
        assertEquals("00:03", vm.state.value.label)
        advanceUntilIdle()
        assertEquals(TimerStatus.Finished, vm.state.value.status)
        assertTrue(vm.state.value.alertPending)
    }

    @Test
    fun alertIsRaisedOnceAndNotRepeatedAfterAcknowledgement() = runTest {
        val handle = SavedStateHandle()
        val vm = timer(handle)
        vm.start()
        advanceUntilIdle()
        assertTrue(vm.state.value.alertPending)
        vm.onAlertShown()
        val afterRotation = timer(handle) // Same handle, as after recreation or process death.
        assertEquals(TimerStatus.Finished, afterRotation.state.value.status)
        assertFalse(afterRotation.state.value.alertPending)
    }
}
```

The clock in the tests is the virtual clock of the test scheduler, so five minutes of countdown take no real time, and the restore test simulates process death by handing a fresh ViewModel the values a real `SavedStateHandle` would contain.

#### Follow-up extensions

- **Alert when the process is dead:** a ViewModel cannot run then. Schedule an exact alarm (`AlarmManager.setExactAndAllowWhileIdle`, which needs the exact-alarm permission on recent versions) or post a notification from a foreground service of an appropriate type while the timer runs; cancel it on pause and reset.
- **Reboot:** `elapsedRealtime` restarts at boot, so a deadline saved before a reboot is meaningless. Persist a wall-clock end time in DataStore as well, and reconcile on boot with `ACTION_BOOT_COMPLETED` if the product needs it.
- **Battery:** the ticker stops when the ViewModel is cleared, but it keeps waking once a second while the activity is stopped. Expose a `StateFlow` built with `WhileSubscribed` around the ticker, so it pauses when nobody watches, and compute the label on resume.

### Problem 5: Image grid with a memory cache

Show a grid of photo thumbnails from URLs without an image library. Images must not be downloaded twice when several cells (or a fast scroll back and forth) request the same URL at once, decoded bitmaps must be cached in memory within a budget, large images must be downsampled to the cell size, and a cell that scrolls away must stop waiting for its image.

**Requirements**

- A memory cache bounded in bytes, not in entries.
- One download per URL and size at a time, shared by every waiter.
- Decoding with `inSampleSize` so a 4,000-pixel photo does not become a 48 MB bitmap in a 300-pixel cell.
- A placeholder while loading, an error marker on failure, and no flash of the placeholder on a cache hit.

**What the interviewer looks for**

- `LruCache` with `sizeOf` returning the bitmap's byte count.
- In-flight deduplication that cannot leak entries or start the same work twice.
- Clear ownership: the loader is app-wide, the composable only awaits.
- Knowing when to say "in production I would use Coil", and why the exercise exists anyway.

**Timed plan (45 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify cache budget, disk cache in or out, error display |
| 5 to 22 | `ImageLoader`: cache, in-flight map, decode with sampling |
| 22 to 34 | `RemoteImage` composable and the grid |
| 34 to 42 | Tests: one download for concurrent requests, sample size |
| 42 to 45 | Follow-ups: disk cache, cancellation when nobody waits |

#### Solution

```kotlin
class ImageLoader(
    private val fetch: suspend (url: String) -> ByteArray,              // For example an OkHttp call.
    private val decode: (bytes: ByteArray, targetPx: Int) -> Bitmap = ::decodeSampled,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val decodeDispatcher: CoroutineDispatcher = Dispatchers.Default,
    maxMemoryBytes: Int = (Runtime.getRuntime().maxMemory() / 8).toInt(),
) {
    private val memory = object : LruCache<String, Bitmap>(maxMemoryBytes) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
    }
    private val inFlight = HashMap<String, Deferred<Bitmap>>()

    /** Synchronous memory lookup, so a composable can show a cached image on its first frame. */
    fun cached(url: String, targetPx: Int): Bitmap? = memory.get(key(url, targetPx))

    suspend fun load(url: String, targetPx: Int): Bitmap {
        val key = key(url, targetPx)
        memory.get(key)?.let { return it }
        val request = synchronized(inFlight) {
            memory.get(key)?.let { return it } // Another request may have finished meanwhile.
            inFlight.getOrPut(key) {
                // LAZY: the work cannot finish, and remove itself, before it is in the map.
                scope.async(start = CoroutineStart.LAZY) {
                    try {
                        val bytes = fetch(url)
                        withContext(decodeDispatcher) { decode(bytes, targetPx) }.also { memory.put(key, it) }
                    } finally {
                        synchronized(inFlight) { inFlight.remove(key) }
                    }
                }
            }
        }
        request.start()        // Idempotent; called outside the lock.
        return request.await() // Cancelling the caller cancels only its wait, not the shared download.
    }

    private fun key(url: String, targetPx: Int) = "$url@$targetPx"
}

/** Decodes bounds first, then decodes at the largest power-of-two reduction that stays >= targetPx. */
fun decodeSampled(bytes: ByteArray, targetPx: Int): Bitmap {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val options = BitmapFactory.Options().apply {
        inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, targetPx)
    }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        ?: throw IOException("Unsupported or corrupt image")
}

fun sampleSize(width: Int, height: Int, targetPx: Int): Int {
    val target = targetPx.coerceAtLeast(1) // A cell measured at zero would overflow the loop and crash.
    var sample = 1
    while (width / (sample * 2) >= target && height / (sample * 2) >= target) sample *= 2
    return sample
}
```

The `return` inside `synchronized` is a non-local return, legal because `synchronized` is inline. The lock is a plain monitor, which is fine because nothing inside it suspends. A failed download removes itself from the map in `finally`, so the next request retries instead of receiving a cached failure.

```kotlin
data class Photo(val id: Long, val title: String, val thumbnailUrl: String)

private sealed interface ImageResult {
    data object Loading : ImageResult
    data class Success(val image: ImageBitmap) : ImageResult
    data object Error : ImageResult
}

@Composable
fun RemoteImage(url: String, loader: ImageLoader, contentDescription: String?, modifier: Modifier = Modifier) {
    BoxWithConstraints(modifier.background(MaterialTheme.colorScheme.surfaceVariant)) {
        val targetPx = constraints.maxWidth
        val cached = remember(url, targetPx) { loader.cached(url, targetPx)?.asImageBitmap() }
        val result by produceState(
            initialValue = if (cached != null) ImageResult.Success(cached) else ImageResult.Loading,
            url, targetPx,
        ) {
            val hit = loader.cached(url, targetPx)
            if (hit != null) {
                value = ImageResult.Success(hit.asImageBitmap())
                return@produceState
            }
            value = ImageResult.Loading
            value = try {
                ImageResult.Success(loader.load(url, targetPx).asImageBitmap())
            } catch (e: CancellationException) {
                throw e // The cell left the screen: stop waiting, keep the shared download going.
            } catch (e: Exception) {
                ImageResult.Error
            }
        }
        when (val r = result) {
            ImageResult.Loading -> Unit // The background colour is the placeholder.
            is ImageResult.Success ->
                Image(r.image, contentDescription, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
            ImageResult.Error ->
                Text("Image unavailable", Modifier.align(Alignment.Center).padding(4.dp), style = MaterialTheme.typography.labelSmall)
        }
    }
}

@Composable
fun PhotoGrid(photos: List<Photo>, loader: ImageLoader, onPhotoClick: (Long) -> Unit, modifier: Modifier = Modifier) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = 112.dp),
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        items(photos, key = { it.id }) { photo ->
            RemoteImage(
                url = photo.thumbnailUrl,
                loader = loader,
                contentDescription = photo.title,
                modifier = Modifier
                    .aspectRatio(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .clickable { onPhotoClick(photo.id) },
            )
        }
    }
}
```

`produceState` runs its producer in a coroutine tied to the cell's composition, so scrolling a cell away cancels its wait. The loader is created once for the app (in an `Application`-level container or through DI) and passed down; creating it in a composable would throw the cache away on every recreation. `BoxWithConstraints` gives the cell's pixel size for downsampling; in a hot grid, passing a fixed pixel size computed once from the column width avoids its subcomposition cost.

```kotlin
@RunWith(RobolectricTestRunner::class) // Real Bitmap and LruCache in a local test.
class ImageLoaderTest {
    private fun bitmap() = Bitmap.createBitmap(10, 10, Bitmap.Config.ARGB_8888)

    // A supervisor scope on the test scheduler: a failed download must not fail the test's own job.
    private fun TestScope.loaderScope() = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))

    @Test
    fun concurrentRequestsShareOneDownload() = runTest {
        var downloads = 0
        val loader = ImageLoader(
            fetch = { downloads++; delay(100); ByteArray(1) },
            decode = { _, _ -> bitmap() },
            scope = loaderScope(),
            decodeDispatcher = StandardTestDispatcher(testScheduler),
        )
        val results = List(5) { async { loader.load("https://example.com/a.jpg", 100) } }.awaitAll()
        assertEquals(1, downloads)
        assertTrue(results.all { it === results[0] })
        loader.load("https://example.com/a.jpg", 100) // Memory hit.
        assertEquals(1, downloads)
    }

    @Test
    fun failedDownloadIsRetriedOnTheNextRequest() = runTest {
        var attempts = 0
        val loader = ImageLoader(
            fetch = { if (++attempts == 1) throw IOException("timeout") else ByteArray(1) },
            decode = { _, _ -> bitmap() },
            scope = loaderScope(),
            decodeDispatcher = StandardTestDispatcher(testScheduler),
        )
        assertFailsWith<IOException> { loader.load("https://example.com/b.jpg", 100) }
        loader.load("https://example.com/b.jpg", 100)
        assertEquals(2, attempts)
    }

    @Test
    fun sampleSizeStopsAtTheTarget() {
        assertEquals(8, sampleSize(width = 4_000, height = 3_000, targetPx = 300))
        assertEquals(1, sampleSize(width = 200, height = 200, targetPx = 300))
    }
}
```

The loader's scope runs on the test scheduler, so the delay inside `fetch` takes no real time. It is a supervisor scope, as in production, so the first download's failure reaches only the callers awaiting it.

#### Follow-up extensions

- **Disk cache:** store the downloaded bytes under a hashed file name in `cacheDir`, with a size limit and LRU eviction by last-modified time; check memory, then disk, then network. Respect HTTP caching headers if you use OkHttp's `Cache` instead.
- **Cancel when nobody waits:** count waiters per in-flight entry and cancel the shared download when the count reaches zero, for very fast flings through large images.
- **Memory pressure:** implement `ComponentCallbacks2.onTrimMemory` and call `memory.trimToSize(...)` or `evictAll()` on `TRIM_MEMORY_UI_HIDDEN` and `TRIM_MEMORY_BACKGROUND`, the only levels delivered since Android 14.
- **Why Coil in production:** Coil 3 already does memory and disk caching, downsampling to the layout size, lifecycle-aware cancellation, transformations and Compose integration through `AsyncImage`. Sharing one download between simultaneous requests is not its default: that is opt-in, since Coil 3.4. The exercise tests whether you understand what the library does for you.

### Problem 6: Sign-up form with validation and unidirectional data flow

Build a sign-up form with email, username and password. Errors appear for a field once the user leaves it, or for every field after a submit attempt. The username is checked for availability against the server 400 ms after the user stops typing, and stale checks must never overwrite newer ones. Submit shows progress, cannot be sent twice, reports failure, and navigates on success.

**Requirements**

- Validation rules are pure functions; the screen state is derived, not stored twice.
- Every user interaction is an action handled in one place.
- The availability check is debounced and cancelled when the username changes.
- A double tap on submit sends one request; navigation happens once.

**What the interviewer looks for**

- A clear split between raw input, derived errors and asynchronous status.
- Text field state updated synchronously, so typing never lags.
- Error visibility rules (touched, submit attempted) instead of shouting at the user on the first keystroke.
- Tests of the rules without UI, and of the debounce and double submit in virtual time.

**Timed plan (50 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify rules, when errors appear, the availability API |
| 5 to 15 | Form, actions, `reduce` and validation functions |
| 15 to 28 | ViewModel: username check, submit, state |
| 28 to 40 | Screen with fields, focus tracking and the submit button |
| 40 to 50 | Tests: rules, debounce, taken name, double submit |

#### Solution

```kotlin
enum class Field { Email, Username, Password }

data class SignUpForm(
    val email: String = "",
    val username: String = "",
    val password: String = "",
    val touched: Set<Field> = emptySet(),
    val submitAttempted: Boolean = false,
)

sealed interface SignUpAction {
    data class EmailChanged(val value: String) : SignUpAction
    data class UsernameChanged(val value: String) : SignUpAction
    data class PasswordChanged(val value: String) : SignUpAction
    data class FieldLeft(val field: Field) : SignUpAction
    data object Submit : SignUpAction
}

/** Pure: no coroutines, no Android, trivially testable. */
fun reduce(form: SignUpForm, action: SignUpAction): SignUpForm = when (action) {
    is SignUpAction.EmailChanged -> form.copy(email = action.value)
    is SignUpAction.UsernameChanged -> form.copy(username = action.value)
    is SignUpAction.PasswordChanged -> form.copy(password = action.value)
    is SignUpAction.FieldLeft -> form.copy(touched = form.touched + action.field)
    SignUpAction.Submit -> form.copy(submitAttempted = true)
}

private val emailPattern = Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")

fun emailError(email: String): String? = when {
    email.isBlank() -> "Enter your email"
    !emailPattern.matches(email.trim()) -> "Enter a valid email"
    else -> null
}

fun usernameError(name: String): String? = when {
    name.length < 3 -> "Use at least 3 characters"
    !name.all { it.isLetterOrDigit() || it == '_' } -> "Use letters, digits and _ only"
    else -> null
}

fun passwordError(password: String): String? = when {
    password.length < 8 -> "Use at least 8 characters"
    password.none(Char::isDigit) || password.none(Char::isLetter) -> "Use letters and digits"
    else -> null
}

enum class UsernameCheck { Idle, Checking, Available, Taken, Failed }

data class SignUpUiState(
    val form: SignUpForm = SignUpForm(),
    val usernameCheck: UsernameCheck = UsernameCheck.Idle,
    val isSubmitting: Boolean = false,
    val submitError: String? = null,
    val isRegistered: Boolean = false,
) {
    private fun visible(field: Field, error: String?) =
        error.takeIf { field in form.touched || form.submitAttempted }

    val emailError: String? get() = visible(Field.Email, emailError(form.email))
    val usernameError: String? get() = when {
        usernameCheck == UsernameCheck.Taken -> "That username is taken" // Shown at once: it is news.
        else -> visible(Field.Username, usernameError(form.username))
    }
    val passwordError: String? get() = visible(Field.Password, passwordError(form.password))

    val canSubmit: Boolean get() =
        !isSubmitting && usernameCheck == UsernameCheck.Available &&
            emailError(form.email) == null && usernameError(form.username) == null &&
            passwordError(form.password) == null
}
```

The ViewModel holds the state in Compose snapshot state, so the text fields read it synchronously and typing can never lag behind the UI. Everything else is ordinary coroutine code.

```kotlin
interface AccountApi {
    suspend fun isUsernameAvailable(username: String): Boolean
    suspend fun register(email: String, username: String, password: String)
}

class SignUpViewModel(
    private val api: AccountApi,
    private val checkDebounceMillis: Long = 400,
) : ViewModel() {

    var uiState by mutableStateOf(SignUpUiState())
        private set

    private var usernameCheckJob: Job? = null

    fun onAction(action: SignUpAction) {
        val previous = uiState
        val form = reduce(previous.form, action)
        val usernameChanged = form.username != previous.form.username
        uiState = previous.copy(
            form = form,
            submitError = null,
            usernameCheck = if (usernameChanged) UsernameCheck.Idle else previous.usernameCheck,
        )
        if (usernameChanged) scheduleUsernameCheck(form.username)
        if (action == SignUpAction.Submit) submit()
    }

    private fun scheduleUsernameCheck(name: String) {
        usernameCheckJob?.cancel() // A newer name makes the old check irrelevant.
        if (usernameError(name) != null) return
        usernameCheckJob = viewModelScope.launch {
            delay(checkDebounceMillis)
            uiState = uiState.copy(usernameCheck = UsernameCheck.Checking)
            val result = try {
                if (api.isUsernameAvailable(name)) UsernameCheck.Available else UsernameCheck.Taken
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                UsernameCheck.Failed
            }
            ensureActive() // A stale check must not write, even if the call ignored cancellation.
            uiState = uiState.copy(usernameCheck = result)
        }
    }

    private fun submit() {
        val current = uiState
        if (!current.canSubmit) return // submitAttempted is now true, so every error is visible.
        uiState = current.copy(isSubmitting = true)
        viewModelScope.launch {
            uiState = try {
                api.register(current.form.email.trim(), current.form.username, current.form.password)
                uiState.copy(isSubmitting = false, isRegistered = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                uiState.copy(isSubmitting = false, submitError = "Could not create your account. Try again.")
            }
        }
    }
}
```

```kotlin
@Composable
fun SignUpRoute(viewModel: SignUpViewModel, onRegistered: () -> Unit) {
    val state = viewModel.uiState
    LaunchedEffect(state.isRegistered) {
        // State, not an event: cannot be lost on rotation. onRegistered must pop this screen from the
        // back stack, or coming back to it would navigate again.
        if (state.isRegistered) onRegistered()
    }
    SignUpScreen(state, viewModel::onAction)
}

@Composable
fun SignUpScreen(state: SignUpUiState, onAction: (SignUpAction) -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        FormField("Email", state.form.email, state.emailError, Field.Email, onAction, KeyboardType.Email) {
            SignUpAction.EmailChanged(it)
        }
        val usernameHint = when (state.usernameCheck) {
            UsernameCheck.Checking -> "Checking availability"
            UsernameCheck.Available -> "Available"
            UsernameCheck.Failed -> "Could not check availability. Edit the name to try again."
            else -> null
        }
        FormField("Username", state.form.username, state.usernameError, Field.Username, onAction,
            KeyboardType.Text, hint = usernameHint) { SignUpAction.UsernameChanged(it) }
        FormField("Password", state.form.password, state.passwordError, Field.Password, onAction,
            KeyboardType.Password, isPassword = true) { SignUpAction.PasswordChanged(it) }
        state.submitError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Button(
            onClick = { onAction(SignUpAction.Submit) },
            enabled = !state.isSubmitting, // Enabled when invalid: a tap reveals what is missing.
            modifier = Modifier.fillMaxWidth(),
        ) {
            if (state.isSubmitting) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            else Text("Create account")
        }
    }
}

@Composable
private fun FormField(
    label: String,
    value: String,
    error: String?,
    field: Field,
    onAction: (SignUpAction) -> Unit,
    keyboardType: KeyboardType,
    isPassword: Boolean = false,
    hint: String? = null,
    toAction: (String) -> SignUpAction,
) {
    var hadFocus by remember { mutableStateOf(false) }
    val message = error ?: hint
    OutlinedTextField(
        value = value,
        onValueChange = { onAction(toAction(it)) },
        label = { Text(label) },
        isError = error != null,
        supportingText = if (message != null) { { Text(message) } } else null,
        singleLine = true,
        // Deprecated in recent Compose: OutlinedSecureTextField(state = ...) is the replacement for passwords.
        visualTransformation = if (isPassword) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        modifier = Modifier.fillMaxWidth().onFocusChanged { focus ->
            if (focus.isFocused) hadFocus = true
            else if (hadFocus) onAction(SignUpAction.FieldLeft(field))
        },
    )
}
```

A failed availability check blocks submit, because `canSubmit` requires `Available`. Whether to block, or to submit and let the server decide, is a product decision worth asking about; the copy must match whichever you choose.

```kotlin
class SignUpRulesTest {
    @Test
    fun errorsAppearOnlyAfterLeavingTheFieldOrSubmitting() {
        var state = SignUpUiState()
        state = state.copy(form = reduce(state.form, SignUpAction.EmailChanged("ana@")))
        assertNull(state.emailError)
        state = state.copy(form = reduce(state.form, SignUpAction.FieldLeft(Field.Email)))
        assertEquals("Enter a valid email", state.emailError)
        assertNull(state.passwordError)
        state = state.copy(form = reduce(state.form, SignUpAction.Submit))
        assertEquals("Use at least 8 characters", state.passwordError)
    }
}

class FakeAccountApi : AccountApi {
    val checked = mutableListOf<String>()
    var registrations = 0
    val taken = setOf("admin")
    override suspend fun isUsernameAvailable(username: String): Boolean {
        checked += username
        delay(200)
        return username !in taken
    }
    override suspend fun register(email: String, username: String, password: String) {
        registrations++
        delay(500)
    }
}

class SignUpViewModelTest {
    @get:Rule
    val mainRule = MainDispatcherRule()

    private fun SignUpViewModel.type(email: String, username: String, password: String) {
        onAction(SignUpAction.EmailChanged(email))
        onAction(SignUpAction.UsernameChanged(username))
        onAction(SignUpAction.PasswordChanged(password))
    }

    @Test
    fun onlyTheLastUsernameIsChecked() = runTest {
        val api = FakeAccountApi()
        val vm = SignUpViewModel(api)
        for (name in listOf("ana", "ana_", "ana_k")) {
            vm.onAction(SignUpAction.UsernameChanged(name))
            advanceTimeBy(100)
        }
        advanceUntilIdle()
        assertEquals(listOf("ana_k"), api.checked)
        assertEquals(UsernameCheck.Available, vm.uiState.usernameCheck)
    }

    @Test
    fun takenUsernameShowsAnErrorAndBlocksSubmit() = runTest {
        val api = FakeAccountApi()
        val vm = SignUpViewModel(api)
        vm.type("ana@example.com", "admin", "secret123")
        advanceUntilIdle()
        assertEquals("That username is taken", vm.uiState.usernameError)
        vm.onAction(SignUpAction.Submit)
        advanceUntilIdle()
        assertEquals(0, api.registrations)
    }

    @Test
    fun doubleSubmitSendsOneRequestAndRegisters() = runTest {
        val api = FakeAccountApi()
        val vm = SignUpViewModel(api)
        vm.type("ana@example.com", "ana_k", "secret123")
        advanceUntilIdle()
        vm.onAction(SignUpAction.Submit)
        vm.onAction(SignUpAction.Submit) // Second tap while the first is in flight.
        advanceUntilIdle()
        assertEquals(1, api.registrations)
        assertTrue(vm.uiState.isRegistered)
    }
}
```

The ViewModel reads and writes snapshot state from the main thread only, so these local tests need nothing beyond the Compose runtime on the test classpath; there is no `snapshotFlow` to drive, because the debounce is a plain `delay` in a cancellable job.

#### Follow-up extensions

- **Process death:** save email and username in `SavedStateHandle` (never the password) and restore them in the ViewModel's initial state; recheck the username on restore.
- **Accessibility:** error text is read by TalkBack because it is the supporting text of the field; move focus to the first invalid field after a failed submit with a `FocusRequester`.
- **A `StateFlow` instead of snapshot state:** possible for everything except the visible text; if the team standardises on flows, keep each field's text in `rememberTextFieldState()` and send changes up as actions.

## Recap

- Clarify states, rotation and process death first; write the `UiState` and the ViewModel API before any composable.
- Expose one immutable state: a sealed type for exclusive states, a data class with a sealed status when content and status coexist; derive errors and enablement instead of storing them.
- Debounce and cancel in the ViewModel: `debounce` plus `flatMapLatest` in pipelines, a stored `Job` cancelled before relaunching in imperative code; rethrow `CancellationException` in every broad `catch`.
- Guard duplicate work (`loadJob?.isActive`, `isSubmitting`) on the main thread, and de-duplicate shared work across callers with an in-flight map of `Deferred`s.
- Use the database as the source of truth for offline screens, with refresh status separate from cached content and a clock injected for staleness.
- Compute time from a saved deadline on `elapsedRealtime`, never by counting ticks; save small keys in `SavedStateHandle` and rebuild everything else.
- Keep text field state synchronous (`rememberTextFieldState` or snapshot state), and model one-off outcomes such as navigation and alerts as state the UI acknowledges.
- Collect with `collectAsStateWithLifecycle`, key lists by id, and turn scroll positions into rare signals with `derivedStateOf`.
- Test ViewModels with fakes, a `StandardTestDispatcher` as `Main`, `runTest` and virtual time; collect `stateIn` flows in `backgroundScope`.
- Finish by naming what production would add: Paging 3, Coil, WorkManager, Hilt, UI tests, and the failure each one prevents.
