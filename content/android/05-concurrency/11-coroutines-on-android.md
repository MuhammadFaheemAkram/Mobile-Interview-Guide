---
title: Coroutines on Android
summary: How coroutines plug into the Android lifecycle (viewModelScope, lifecycleScope, repeatOnLifecycle, flowWithLifecycle, collectAsStateWithLifecycle), why launchWhenStarted was deprecated, main-safety, coroutines in Room, Retrofit, WorkManager, services and receivers, choosing the right scope for work that outlives a screen, and the layering that keeps it all leak-free.
level: advanced
tags: [android, kotlin, coroutines, lifecycle, viewmodelscope, repeatonlifecycle, workmanager, room, retrofit]
checked: 2026-12-23
---

## Overview

Kotlin coroutines are a general library; Android supplies the scopes and the lifecycle glue. The interview questions in this topic are rarely about coroutine theory. They are about **which scope owns which work** and **when collection should stop**: why a Fragment must collect with `viewLifecycleOwner`, why `launchWhenStarted` was deprecated, why `repeatOnLifecycle(STARTED)` is the default, why a "save" call launched in `viewModelScope` might never reach the server, and how Room, Retrofit and WorkManager make suspend functions main-safe for you.

The mental model a senior answer uses:

| Lifetime of the work | Scope or mechanism |
| --- | --- |
| While a composable is in composition | `LaunchedEffect`, `rememberCoroutineScope` |
| While the UI is visible (STARTED) | `repeatOnLifecycle`, `collectAsStateWithLifecycle` |
| While a Fragment's view exists | `viewLifecycleOwner.lifecycleScope` |
| While the screen's logical state exists (survives rotation) | `viewModelScope` |
| While the process is alive, beyond any screen | Injected application scope |
| Must finish even if the process dies | WorkManager (`CoroutineWorker`) |
| User-visible ongoing work (playback, navigation, a call) | Foreground service with its own scope |

Pick the shortest lifetime that still lets the work finish meaningfully. Too short loses work; too long leaks memory, battery and data.

## How it works under the hood

### `viewModelScope`

`viewModelScope` is an extension property on `ViewModel`. It is created lazily on first access and stored in the ViewModel as a closeable, so it is cancelled when the ViewModel is cleared, before `onCleared()` runs. Its context is:

```kotlin
SupervisorJob() + Dispatchers.Main.immediate
```

- **`SupervisorJob`**: one failed child does not cancel the others or the scope. An uncaught exception in a `launch` still reaches the thread's uncaught exception handler, which crashes an Android app. Supervision is not error handling (the Exception Handling topic covers this).
- **`Dispatchers.Main.immediate`**: a `launch` from the main thread runs synchronously until its first suspension, with no extra `Handler.post`, so state set at the start of a launch is visible in the same frame.
- **Clearing**: the ViewModel is cleared when its owner is finished for good (Activity finishing, Fragment removed, navigation entry popped), not on configuration change. That is why `viewModelScope` is the right home for loading a screen's data: rotation does not restart it.

Since Lifecycle 2.8.0, the scope can be passed through the `ViewModel` constructor, which is useful for tests and for changing the default dispatcher:

```kotlin
class FeedViewModel(
    private val repo: FeedRepository,
    viewModelScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
) : ViewModel(viewModelScope)

// In a test: FeedViewModel(fakeRepo, backgroundScope) inside runTest
```

### `lifecycleScope`

`LifecycleOwner.lifecycleScope` (Activity, Fragment, `LifecycleService`, `ProcessLifecycleOwner`) has the same context, `SupervisorJob() + Dispatchers.Main.immediate`, and is cancelled when the lifecycle reaches `DESTROYED`. If you access it after destruction, launches are cancelled immediately.

A Fragment has **two** lifecycles. `Fragment.lifecycleScope` lives as long as the Fragment instance, which survives on the back stack while its view is destroyed and recreated. `viewLifecycleOwner.lifecycleScope` lives as long as the view. Anything that touches views or bindings must use the view lifecycle, otherwise coroutines keep running against a destroyed view and hold it in memory.

```mermaid
stateDiagram-v2
  [*] --> INITIALIZED
  INITIALIZED --> CREATED: ON_CREATE
  CREATED --> STARTED: ON_START
  STARTED --> RESUMED: ON_RESUME
  RESUMED --> STARTED: ON_PAUSE
  STARTED --> CREATED: ON_STOP
  CREATED --> DESTROYED: ON_DESTROY
  DESTROYED --> [*]
```

### `repeatOnLifecycle`

```kotlin
suspend fun LifecycleOwner.repeatOnLifecycle(state: Lifecycle.State, block: suspend CoroutineScope.() -> Unit)
```

It is a suspend function that:

1. Returns immediately if the lifecycle is already `DESTROYED`. Throws `IllegalArgumentException` if `state` is `INITIALIZED`.
2. Registers a `LifecycleEventObserver` on the main thread.
3. Every time the lifecycle moves **up** to `state` (for `STARTED`, on `ON_START`), it **launches** `block` in a new child coroutine.
4. Every time the lifecycle moves **down** below `state` (on `ON_STOP`), it **cancels** that coroutine.
5. When the lifecycle reaches `DESTROYED`, it removes the observer and **returns**. Code after `repeatOnLifecycle` therefore runs only once the owner is destroyed, which surprises people.

The essential property is that `block` is **cancelled**, not paused, when the app goes to the background. Cancelling a `collect` cancels the upstream flow: a `callbackFlow` unregisters its listener, a `stateIn(WhileSubscribed)` loses a subscriber and can stop its upstream after the timeout. When the user returns, `block` runs again from the top and collects afresh; a `StateFlow` gives the current value immediately.

```kotlin
override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
    viewLifecycleOwner.lifecycleScope.launch {
        viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            launch { viewModel.uiState.collect(::render) }
            launch { viewModel.effects.collect(::handleEffect) }
        }
        // Reached only after the view lifecycle is DESTROYED.
    }
}
```

### `flowWithLifecycle`

`flowWithLifecycle` is a one-flow convenience built on the same mechanism:

```kotlin
fun <T> Flow<T>.flowWithLifecycle(
    lifecycle: Lifecycle,
    minActiveState: Lifecycle.State = Lifecycle.State.STARTED,
): Flow<T> = callbackFlow {
    lifecycle.repeatOnLifecycle(minActiveState) {
        this@flowWithLifecycle.collect { send(it) }
    }
    close()
}
```

Use it when you collect a single flow; with several flows, one `repeatOnLifecycle` with several `launch` calls is cheaper and clearer. Because it goes through a channel, place it last in the chain, after operators whose work you want stopped in the background.

### `collectAsStateWithLifecycle`

In Compose, `collectAsStateWithLifecycle()` (artifact `lifecycle-runtime-compose`) collects a flow into Compose `State` only while the `LocalLifecycleOwner`'s lifecycle is at least `minActiveState` (default `STARTED`). Internally it is a `produceState` whose producer runs `repeatOnLifecycle`. For a `StateFlow` the initial value is `stateFlow.value`, so the first frame already has data.

Plain `collectAsState()` collects for as long as the composable is in composition, which on Android includes time when the Activity is stopped but not destroyed. That keeps upstream work (location, sockets, database observers) running in the background. On Android, `collectAsStateWithLifecycle` is the default choice; `collectAsState` is for multiplatform code without a lifecycle.

### Why `launchWhenStarted` was deprecated

`lifecycleScope.launchWhenStarted { }` (and `launchWhenCreated`, `launchWhenResumed`, and the `whenStarted` family) ran the block on a **pausing dispatcher**: when the lifecycle dropped below the state, the dispatcher stopped running the coroutine's continuations, but the coroutine was **not cancelled**. A `collect` inside it stayed subscribed. Upstream producers kept producing: a location `callbackFlow` kept GPS on, a `Channel` buffered events, `stateIn(WhileSubscribed)` still saw a subscriber and never stopped. The work was invisible, not stopped.

Lifecycle 2.6.0 deprecated these APIs for that reason, recommending `repeatOnLifecycle`. The migration is mechanical, but the behaviour changes: blocks are now restarted on each return to the foreground, so code inside must be safe to run more than once (collecting a `StateFlow` is; a one-shot "load data" call is not, and belongs in the ViewModel).

```mermaid
sequenceDiagram
  participant L as Lifecycle
  participant P as launchWhenStarted
  participant R as repeatOnLifecycle
  participant U as Upstream
  L->>P: ON_START, run
  L->>R: ON_START, launch block
  R->>U: subscribe
  P->>U: subscribe
  L->>P: ON_STOP, pause dispatcher only
  L->>R: ON_STOP, cancel block
  R->>U: unsubscribe, upstream can stop
  Note over P,U: paused collector is still subscribed, upstream keeps working in background
  L->>R: ON_START again, launch block again
  R->>U: subscribe and receive the current value
```

### Main-safety

The Android convention is that **a suspend function is safe to call from the main thread**. The function that does blocking or CPU-heavy work is responsible for moving it off main, usually with `withContext(ioDispatcher)` inside the data layer. Callers (ViewModels, composables) never wrap calls in `withContext` themselves.

The big libraries already follow the convention:

| Library | What its suspend or Flow API does |
| --- | --- |
| Retrofit (suspend since 2.6.0) | Enqueues the OkHttp `Call` asynchronously and suspends with `suspendCancellableCoroutine`; cancelling the coroutine cancels the `Call`. Safe on main; no `withContext` needed |
| Room 2.x | Suspend DAO methods switch to Room's query or transaction executor internally; `Flow` queries run on Room's executor and re-query when the `InvalidationTracker` reports a write to the observed tables |
| Room 3.0 (`androidx.room3`) | Coroutine-only APIs; the same main-safety rule, built on the SQLite driver with suspend connection access |
| DataStore | `data` is a `Flow`, `updateData` and `edit` are suspend, I/O on its own scope |
| WorkManager | `CoroutineWorker.doWork` runs on a background dispatcher |
| Paging 3 | Diffing runs off main, but `PagingSource.load` runs in the context that collects or caches the pager flow (main for `cachedIn(viewModelScope)`), so what you call inside it must be main-safe; Room's and Retrofit's calls are |

What is **not** main-safe: your own blocking code (file I/O, `SharedPreferences.commit`, bitmap decoding, JSON parsing of a large payload, crypto, `ContentResolver` queries). Those need an explicit dispatcher in the class that owns them.

### Room and transactions

A suspend DAO call is already off main, but a **sequence** of DAO calls is not atomic. Room's `withTransaction {}` (room-ktx in Room 2.x) runs a suspend block inside one database transaction. It confines the block to a thread taken from Room's transaction executor (a transaction is bound to a connection), and DAO calls made inside the block are routed to that same transaction. Do not switch dispatchers to do unrelated slow work inside a transaction: you hold the write connection for the whole time.

```kotlin
suspend fun moveToArchive(id: Long) = db.withTransaction {
    val note = noteDao.get(id) ?: return@withTransaction
    archiveDao.insert(note.toArchived())
    noteDao.delete(id)
}
```

Room 3.0 replaces these APIs with connection-scoped ones; the Room topic covers them. The concurrency rule is the same: one write transaction at a time, kept short.

### Retrofit and cancellation

Retrofit's suspend support wraps `Call.enqueue` in `suspendCancellableCoroutine` and registers `invokeOnCancellation { call.cancel() }`. So when `viewModelScope` is cancelled, in-flight requests are cancelled at the socket level, not just ignored. Two consequences:

- Returning `Response<T>` instead of `T` gives you HTTP errors as values; returning `T` throws `HttpException` for non-2xx codes and `IOException` for network failures.
- A cancelled request can still have reached the server. Cancellation is a client-side decision. For non-idempotent operations (payments, sends), design for "the request may have succeeded" with idempotency keys and an outbox, rather than relying on cancellation semantics.

### Work that must outlive the screen

`viewModelScope` is cancelled when the user leaves the screen. If the user taps "Send" and immediately presses back, a send launched in `viewModelScope` may be cancelled before it completes. Options, from shortest to longest lifetime:

| Option | Survives screen exit | Survives process death | Use for |
| --- | --- | --- | --- |
| `viewModelScope` | No | No | Loading and refreshing screen data |
| Application scope (injected, `SupervisorJob`) | Yes | No | Short follow-up work: write-through to cache, analytics flush, completing a save that takes a second |
| `NonCancellable` around the critical part | Yes, for that block | No | Finishing a short cleanup or local write after cancellation |
| WorkManager | Yes | Yes, with constraints and retry | Uploads, sync, sends that must eventually happen |
| Foreground service | Yes, while running | No (restartable) | User-visible ongoing work: media, navigation, calls |

The application scope is created once and injected, never `GlobalScope`:

```kotlin
@Qualifier annotation class ApplicationScope

@Module
@InstallIn(SingletonComponent::class)
object CoroutinesModule {
    @Provides @Singleton @ApplicationScope
    fun applicationScope(): CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
}
```

It is never cancelled in production (the process ending is its end), but it is a real `CoroutineScope` you can replace in tests, which is the main difference from `GlobalScope`.

### `CoroutineWorker`

`CoroutineWorker` is the WorkManager base class for suspend code. `doWork()` is a suspend function that runs on `Dispatchers.Default` by default; since WorkManager 2.10, `Configuration.workerCoroutineContext` lets you set the context used for all `CoroutineWorker`s (for example to use your own dispatcher everywhere). When WorkManager stops the work (constraints no longer met, cancellation by the app, the system's execution time limit), the coroutine is **cancelled**, so `doWork` must be cooperative and use `finally` for cleanup. The returned `Result` of a stopped worker is ignored.

Long-running work calls `setForeground(getForegroundInfo())` to run as a foreground service; expedited work must override `getForegroundInfo()` for devices where expedited jobs are implemented as foreground services. Progress goes out through `setProgress(workDataOf(...))`. The WorkManager topic owns scheduling, constraints and chaining; the coroutine points are cooperation with cancellation and choosing dispatchers inside `doWork`.

### Services and broadcast receivers

A plain `Service` has no scope. Either extend `LifecycleService` (artifact `lifecycle-service`) and use its `lifecycleScope`, or create a scope in `onCreate` and cancel it in `onDestroy`. A foreground service's work belongs in that scope, so stopping the service cancels it.

`BroadcastReceiver.onReceive` runs on the main thread and must return quickly. For short async work, `goAsync()` returns a `PendingResult` that keeps the broadcast alive until you call `finish()`; the platform's broadcast timeout still applies, so anything longer goes to WorkManager.

```kotlin
@AndroidEntryPoint
class LocaleChangedReceiver : BroadcastReceiver() {
    @Inject @ApplicationScope lateinit var appScope: CoroutineScope
    @Inject lateinit var catalog: CatalogRepository

    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        appScope.launch {
            try {
                withTimeout(8_000) { catalog.refreshLocalisedStrings() }
            } catch (e: IOException) {
                // offline: the next sync refreshes them; uncaught, this would crash the app
            } finally {
                pending.finish()               // always, or the broadcast is held until it times out
            }
        }
    }
}
```

### Layering: who exposes what

```mermaid
flowchart LR
  A["Retrofit service: suspend fun"] --> C["Repository"]
  B["Room DAO: Flow and suspend fun"] --> C
  C -->|"Flow of domain models, suspend commands"| D["Use cases, optional"]
  D --> E["ViewModel"]
  E -->|"StateFlow of UiState via stateIn"| F["UI: collectAsStateWithLifecycle or repeatOnLifecycle"]
  F -->|"events: plain function calls"| E
```

| Layer | Exposes | Owns a scope? |
| --- | --- | --- |
| Data sources | `suspend fun` for one-shot calls, `Flow` for observable data | No (except app-scoped caches) |
| Repository | `Flow<Domain>` for reads, `suspend fun` for writes, main-safe | Only an injected application scope for work that must outlive callers |
| ViewModel | `StateFlow<UiState>` (from `stateIn(viewModelScope, WhileSubscribed(5_000), initial)`), plain functions for events | `viewModelScope` |
| UI | Nothing; collects and calls functions | Lifecycle-bound collection only |

The ViewModel exposes plain (non-suspend) functions for user events, such as `fun onRefresh()`, and launches internally. Suspend functions on a ViewModel push scope decisions into the UI, where they are usually wrong (a `rememberCoroutineScope` launch is cancelled when the composable leaves).

### Configuration changes and Android 17

Rotation recreates the Activity: `lifecycleScope` and `viewLifecycleOwner.lifecycleScope` are cancelled and recreated, `viewModelScope` is untouched, and `repeatOnLifecycle` collectors restart and receive the current `StateFlow` value. For apps targeting API 37, Android 17 no longer restarts activities by default for keyboard, navigation, touchscreen and colour-mode (HDR and wide-gamut) changes (they receive `onConfigurationChanged` instead; `android:recreateOnConfigChanges` opts back in). Rotation and dark theme still recreate. Code that relied on recreation to restart lifecycle-scoped coroutines after, say, a keyboard being attached must now react to the configuration change itself, typically by observing it in the UI layer.

### Leaks: what actually leaks

A coroutine leaks memory when it outlives the object it references and keeps it reachable. The common forms:

- A coroutine in an application scope or `GlobalScope` capturing an `Activity`, `View`, `Fragment` or binding.
- Collecting in `Fragment.lifecycleScope` and touching `binding`, so the old view hierarchy stays reachable while the Fragment is on the back stack.
- A `callbackFlow` or listener registration without unregistering in `awaitClose`.
- A `Job` stored in a singleton and never cancelled.
- A suspend callback (`suspendCancellableCoroutine`) whose SDK never calls back, holding the continuation (and through it the caller's state) forever. Always add a timeout around such SDK calls and `invokeOnCancellation` to unregister.

LeakCanary catches most of these as retained Activities, Fragments and Views; `DebugProbes` does not work on the Android runtime, so for coroutines that hold no UI object, assert in a unit test that clearing the ViewModel cancels its jobs and stops its upstream.

## Code examples

### A complete screen: repository, ViewModel, Compose UI

```kotlin
// Data layer: main-safe, exposes Flow for reads and suspend for commands.
class ArticlesRepository @Inject constructor(
    private val api: ArticlesApi,                 // Retrofit: suspend fun latest(): List<ArticleDto>
    private val dao: ArticleDao,                  // Room: fun observeAll(): Flow<List<ArticleEntity>>
    @IoDispatcher private val io: CoroutineDispatcher,
) {
    val articles: Flow<List<Article>> = dao.observeAll()
        .map { rows -> rows.map(ArticleEntity::toDomain) }
        .flowOn(io)                               // mapping off main; Room is already off main

    suspend fun refresh() {
        val remote = api.latest()                 // Retrofit is main-safe
        withContext(io) {                         // mapping a large list: our own work, our dispatcher
            dao.replaceAll(remote.map(ArticleDto::toEntity))
        }
    }
}

// ViewModel: one StateFlow out, plain functions in.
@HiltViewModel
class ArticlesViewModel @Inject constructor(
    private val repo: ArticlesRepository,
) : ViewModel() {

    private val refreshing = MutableStateFlow(false)
    private val error = MutableStateFlow<String?>(null)

    val uiState: StateFlow<ArticlesUiState> =
        combine(repo.articles, refreshing, error) { list, isRefreshing, message ->
            ArticlesUiState(list, isRefreshing, message)
        }.stateIn(
            scope = viewModelScope,
            started = SharingStarted.WhileSubscribed(5_000),   // survives rotation, stops in background
            initialValue = ArticlesUiState(),
        )

    init { onRefresh() }

    fun onRefresh() {
        if (refreshing.value) return                  // set synchronously below: no double refresh
        refreshing.value = true
        viewModelScope.launch {
            try {
                repo.refresh()
                error.value = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: IOException) {
                error.value = "You are offline"
            } catch (e: HttpException) {              // non-2xx: uncaught, it would crash the app
                error.value = "Something went wrong, try again"
            } finally {
                refreshing.value = false
            }
        }
    }
}

// UI: collects only while STARTED.
@Composable
fun ArticlesRoute(viewModel: ArticlesViewModel = hiltViewModel()) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    ArticlesScreen(state = state, onRefresh = viewModel::onRefresh)
}
```

Note the guard in `onRefresh`: because `viewModelScope` uses `Main.immediate` and `onRefresh` is called on main, the flag is set before any suspension, so a double tap cannot start two refreshes.

### Collecting safely in a Fragment

```kotlin
@AndroidEntryPoint
class ArticlesFragment : Fragment(R.layout.fragment_articles) {
    private val viewModel: ArticlesViewModel by viewModels()
    private var _binding: FragmentArticlesBinding? = null
    private val binding get() = checkNotNull(_binding)

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        _binding = FragmentArticlesBinding.bind(view)

        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { viewModel.uiState.collect { render(it) } }
                launch {
                    viewModel.effects.collect { effect ->       // Channel.receiveAsFlow
                        when (effect) {
                            is ArticlesEffect.OpenArticle ->
                                findNavController().navigate(ArticlesFragmentDirections.open(effect.id))
                        }
                    }
                }
            }
        }
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }

    private fun render(state: ArticlesUiState) { /* update binding */ }
}
```

`viewLifecycleOwner` everywhere, never `this`, because the Fragment outlives its view on the back stack.

### `flowWithLifecycle` for a single flow

```kotlin
override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(R.layout.activity_tracker)

    lifecycleScope.launch {
        locationRepository.locations                         // callbackFlow over a location client
            .flowWithLifecycle(lifecycle, Lifecycle.State.STARTED)
            .collect { location -> renderLocation(location) }
    }
    // When the Activity stops, collection is cancelled and the callbackFlow's
    // awaitClose removes the location listener: GPS stops in the background.
}
```

### Effects in Compose that need a scope

```kotlin
@Composable
fun ComposerScreen(viewModel: ComposerViewModel) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()                 // lives as long as this composable

    // One-off effects from the ViewModel, collected only while STARTED.
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(viewModel, lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            viewModel.effects.collect { effect ->
                if (effect is ComposerEffect.ShowError) snackbar.showSnackbar(effect.message)
            }
        }
    }

    Scaffold(snackbarHost = { SnackbarHost(snackbar) }) { padding ->
        ComposerContent(
            state = state,
            modifier = Modifier.padding(padding),
            onSend = viewModel::onSend,                  // business work: ViewModel launches it
            onHintDismissed = {
                scope.launch { snackbar.showSnackbar("Hint hidden") }     // UI-only work: UI scope
            },
        )
    }
}
```

The split matters: UI-only work (animations, snackbars, scrolling) can use a composition scope; business work must be launched by the ViewModel so it survives recomposition and rotation. `LocalLifecycleOwner` here is the one from `androidx.lifecycle.compose`.

### Work that must outlive the screen

```kotlin
class DraftRepository @Inject constructor(
    private val dao: DraftDao,
    private val workManager: WorkManager,
    @ApplicationScope private val appScope: CoroutineScope,
) {
    /** Persist locally right away; schedule the upload so it survives process death. */
    suspend fun send(draft: Draft) {
        val request = OneTimeWorkRequestBuilder<SendDraftWorker>()
            .setInputData(workDataOf(SendDraftWorker.KEY_ID to draft.id))
            .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()

        // Write and enqueue together: if the caller's screen closes mid-way, both still happen.
        appScope.async {
            dao.markQueued(draft.toEntity())
            workManager.enqueueUniqueWork("send-${draft.id}", ExistingWorkPolicy.KEEP, request)
        }.await()
    }
}

@HiltWorker
class SendDraftWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val dao: DraftDao,
    private val api: MessagesApi,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val id = inputData.getString(KEY_ID) ?: return Result.failure()
        val draft = dao.get(id) ?: return Result.success()      // already sent or deleted
        return try {
            api.send(draft.toRequest(idempotencyKey = draft.id)) // server de-duplicates retries
            dao.markSent(id)
            Result.success()
        } catch (e: IOException) {
            retryOrGiveUp(id)
        } catch (e: HttpException) {
            if (e.code() >= 500) retryOrGiveUp(id) else giveUp(id)   // 4xx: retrying cannot help
        }
        // CancellationException is not caught: a stopped worker unwinds and WorkManager reschedules.
    }

    private suspend fun retryOrGiveUp(id: String) = if (runAttemptCount < 5) Result.retry() else giveUp(id)

    private suspend fun giveUp(id: String): Result {
        dao.markNotConfirmed(id)        // the UI offers a manual retry, with the same id as key
        return Result.failure()
    }

    companion object { const val KEY_ID = "draft_id" }
}
```

`appScope.async { ... }.await()` is a small but important idiom: the caller still waits, and a failed write is thrown to it, but if the caller is cancelled, only its `await` is cancelled, and the block completes in the application scope. (With `launch { }.join()` a failed write would go to the uncaught exception handler instead of the caller.) Each draft is its own unique work here, so two drafts can be sent in any order; for a chat, use one unique work per conversation that drains its queue in order.

### A service with its own scope

```kotlin
@AndroidEntryPoint
class RecordingService : LifecycleService() {

    @Inject lateinit var recorder: AudioRecorder
    private var recording: Job? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        startForeground(NOTIFICATION_ID, buildNotification())   // with the right foreground service type

        if (recording?.isActive == true) return START_NOT_STICKY   // started again: one recording only
        recording = lifecycleScope.launch {
            try {
                recorder.levels().collect { level -> updateNotification(level) }
            } finally {
                withContext(NonCancellable) { recorder.stopAndFlush() }   // suspending cleanup
            }
        }
        return START_NOT_STICKY
    }
    // onDestroy -> lifecycle DESTROYED -> lifecycleScope cancelled -> finally runs.
}
```

### A main-dispatcher rule for unit tests

```kotlin
class MainDispatcherRule(
    val dispatcher: TestDispatcher = StandardTestDispatcher(),
) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(dispatcher)
    override fun finished(description: Description) = Dispatchers.resetMain()
}

class ArticlesViewModelTest {
    @get:Rule val mainRule = MainDispatcherRule()

    @Test
    fun refreshFailureShowsOfflineMessage() = runTest(mainRule.dispatcher) {
        // Assumes ArticlesRepository has been extracted to an interface, so a fake can replace it.
        val vm = ArticlesViewModel(FakeArticlesRepository(failRefresh = true))
        backgroundScope.launch { vm.uiState.collect {} }      // activate WhileSubscribed
        advanceUntilIdle()
        assertEquals("You are offline", vm.uiState.value.error)
    }
}
```

`viewModelScope` uses `Dispatchers.Main`, which does not exist on the JVM unit-test classpath, so tests replace it with `Dispatchers.setMain`. Sharing the same `TestDispatcher` between `setMain` and `runTest` puts everything on one virtual clock. The Testing section covers this in depth.

## Pitfalls and interview traps

> [!TRAP]
> **"`lifecycleScope.launch { flow.collect { } }` in `onCreate` is lifecycle-aware."** The scope is lifecycle-aware only for destruction. The collector keeps running while the Activity is stopped, keeping upstream work alive in the background and updating invisible UI. Wrap the collection in `repeatOnLifecycle(STARTED)`.

> [!TRAP]
> **"`launchWhenStarted` and `repeatOnLifecycle` are equivalent."** `launchWhenStarted` paused the coroutine but kept it subscribed, so upstream producers kept working. `repeatOnLifecycle` cancels and restarts. That is why the former was deprecated in Lifecycle 2.6.0.

> [!TRAP]
> **"Collecting in a Fragment with `lifecycleScope` is fine."** The Fragment outlives its view on the back stack. Use `viewLifecycleOwner.lifecycleScope` and `viewLifecycleOwner.repeatOnLifecycle`, or you leak the old view hierarchy and can crash touching a null binding.

> [!TRAP]
> **"Code after `repeatOnLifecycle` runs when the screen stops."** `repeatOnLifecycle` suspends until the lifecycle is `DESTROYED`. Code after it runs once, at destruction. Put per-start setup inside the block.

> [!TRAP]
> **"I'll make the ViewModel function `suspend` so the UI can await it."** The UI then owns the scope, typically `rememberCoroutineScope`, which is cancelled when the composable leaves composition, and the work is lost on rotation. ViewModels expose plain functions and launch in `viewModelScope`; results come back through state.

> [!TRAP]
> **"I wrap Retrofit and Room calls in `withContext(Dispatchers.IO)` to be safe."** They are already main-safe. The extra switch is harmless but noisy, and it hides the real rule: the class that does blocking work picks the dispatcher. Wrap your own blocking code, not libraries that already suspend.

> [!WARNING]
> **Saving in `viewModelScope` when the user leaves.** `viewModelScope` is cancelled when the screen is popped, possibly before the write or request completes, and a cancelled Retrofit call may or may not have reached the server. For user data that must persist, write locally in an application scope or `NonCancellable` block, and send with WorkManager using an idempotency key.

> [!WARNING]
> **`collectAsState()` on Android.** It keeps collecting while the Activity is stopped. With a location or WebSocket upstream, that is background battery drain and possibly a policy problem. Use `collectAsStateWithLifecycle()`.

> [!WARNING]
> **Forgetting `pending.finish()` after `goAsync()`.** The broadcast stays pending until the platform's timeout, which can show up as ANRs attributed to your receiver. Always call it in `finally`.

## Interview questions

### Q1. What are `viewModelScope` and `lifecycleScope`, and how do they differ?

Both are `CoroutineScope`s with `SupervisorJob() + Dispatchers.Main.immediate`, provided by the Lifecycle libraries. They differ in what ends them. `viewModelScope` belongs to a ViewModel and is cancelled when the ViewModel is cleared, which happens when its owner is finished for good, not on configuration changes. `lifecycleScope` belongs to a `LifecycleOwner` (Activity, Fragment, `LifecycleService`) and is cancelled when that lifecycle reaches `DESTROYED`, which for an Activity includes every rotation.

So data loading and business logic go in `viewModelScope`, where rotation does not restart them. `lifecycleScope` is for UI-side work tied to that particular instance, almost always combined with `repeatOnLifecycle` so it only runs while visible.

### Q2. Why `SupervisorJob` and `Main.immediate` in these scopes?

`SupervisorJob` so that one failing coroutine does not cancel the whole scope: a failed refresh should not kill the coroutine collecting the database. Note it does not catch the exception; an uncaught exception in a `launch` still goes to the thread's handler and crashes the app.

`Main.immediate` because these scopes are mostly used from the main thread. When already on main, `immediate` runs the coroutine body synchronously until it first suspends, instead of posting it to the next loop iteration. That removes a frame of latency (state set at the start of a launch is rendered in the current frame) and avoids ordering surprises, for example a `SharedFlow` collector is subscribed before `launch` returns, so it does not miss an event emitted right after.

### Q3. What does `repeatOnLifecycle` do exactly?

It is a suspend function that launches its block every time the lifecycle reaches the target state, cancels the block every time the lifecycle drops below it, and returns when the lifecycle is destroyed. With `STARTED`, the block starts on `ON_START` and is cancelled on `ON_STOP`, then runs again from the top on the next `ON_START`.

```kotlin
viewLifecycleOwner.lifecycleScope.launch {
    viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
        viewModel.uiState.collect(::render)
    }
}
```

Cancelling the block cancels `collect`, which cancels the upstream: listeners unregister, `WhileSubscribed` sees zero subscribers. The block must be safe to rerun; collecting a `StateFlow` is, one-time actions are not.

### Q4. Why was `launchWhenStarted` deprecated?

Because it paused instead of cancelling. It used a pausing dispatcher: below `STARTED`, continuations were held back, but the coroutine stayed alive and subscribed. Upstream flows kept producing in the background, so GPS stayed on, sockets stayed open, channel buffers filled, and `stateIn(WhileSubscribed)` never stopped because a subscriber was still counted. Lifecycle 2.6.0 deprecated the `launchWhenX` and `whenX` APIs and recommends `repeatOnLifecycle`, which cancels and restarts.

> [!SENIOR]
> Mention the migration risk: code inside a `launchWhenStarted` block ran once; inside `repeatOnLifecycle` it runs on every return to the foreground. When migrating a large app, audit each block for one-shot side effects (logging an impression, starting a load) and move those into the ViewModel before swapping the API.

### Q5. `repeatOnLifecycle` versus `flowWithLifecycle`: when do you use each?

They share a mechanism. `flowWithLifecycle` turns one flow into a lifecycle-aware flow using `repeatOnLifecycle` inside a `callbackFlow`, so it is convenient for one flow: `flow.flowWithLifecycle(lifecycle).collect { }`. For several flows, one `repeatOnLifecycle` block with several `launch` calls is better: one lifecycle observer, no extra channel per flow, and all collectors start and stop together. Place `flowWithLifecycle` at the end of a chain, because operators after it keep running when the lifecycle drops.

### Q6. What is `collectAsStateWithLifecycle` and why prefer it over `collectAsState` on Android?

It collects a flow into Compose `State` only while the lifecycle is at least `STARTED` (configurable), using `repeatOnLifecycle` under the hood, and for a `StateFlow` it starts from `.value`. `collectAsState` collects for as long as the composable is in composition, and a composable stays in composition while its Activity is stopped in the background. So `collectAsState` keeps upstream work running when the user cannot see the screen. On Android, use the lifecycle version; `collectAsState` is fine in multiplatform UI without a lifecycle owner.

### Q7. What does main-safe mean, and whose responsibility is it?

A main-safe suspend function can be called from the main thread without blocking it. The responsibility lies with the function that does the blocking work: it switches dispatcher internally (`withContext(io)`), so callers never need to know. ViewModels then call repositories directly from `viewModelScope` on main.

Retrofit, Room and DataStore are already main-safe, so wrapping their calls is redundant. Your own blocking work (files, bitmaps, crypto, large parsing, `ContentResolver`) needs an explicit, injected dispatcher in the class that does it. Injecting the dispatcher also makes the class testable with a `TestDispatcher`.

### Q8. How do Retrofit's suspend functions work, and what happens on cancellation?

Retrofit generates a call that enqueues the OkHttp `Call` asynchronously and suspends with `suspendCancellableCoroutine`, resuming from OkHttp's callback with the body or an exception. It registers a cancellation handler that calls `call.cancel()`. So cancelling the coroutine cancels the network request (OkHttp closes the stream), it does not just ignore the response.

Errors: a `T` return type throws `HttpException` on non-2xx and `IOException` on connectivity problems; `Response<T>` returns HTTP errors as values. And cancellation is not a rollback: a POST cancelled after the bytes were sent may still be processed by the server, so non-idempotent operations need idempotency keys.

### Q9. How does a Room `Flow` query work with coroutines?

The generated DAO creates a flow that registers an observer with Room's `InvalidationTracker` for the tables the query reads, runs the query on Room's executor and emits the result. Whenever any write commits to one of those tables, the tracker notifies the flow, which re-runs the query and emits again. It is table-level, not row-level, so a write to an unrelated row of the same table re-emits an equal list; adding `distinctUntilChanged()` stops redundant UI work. Cancelling collection removes the observer. Because the query runs on Room's executor, the flow is main-safe; heavy mapping of the result should use `flowOn` or happen in the repository.

### Q10. A user taps "Save" and immediately presses back. The save sometimes does not happen. Why, and how do you fix it?

The save was launched in `viewModelScope`. Pressing back pops the screen, the ViewModel is cleared, the scope is cancelled, and the save coroutine is cancelled at its next suspension point, possibly before the database write or the request completes.

The fix depends on what "save" means. A local write that must complete: run it in an injected application scope and `join` it from the ViewModel (`appScope.async { dao.save(x) }.await()`), or wrap just the write in `withContext(NonCancellable)`. A server call that must eventually happen: persist it locally (an outbox row) and enqueue unique WorkManager work with network constraints and an idempotency key. I would not use `GlobalScope`: it cannot be replaced in tests and has no structure.

> [!SENIOR]
> The senior addition is the product framing: "must this survive the screen, the process, or neither?" is a product decision per action. I would classify actions in a table (refresh: screen; save draft: process; send message: guaranteed delivery) and give each class a standard mechanism, so engineers do not choose ad hoc.

### Q11. How do you inject and use an application scope, and why not `GlobalScope`?

Provide one `CoroutineScope(SupervisorJob() + Dispatchers.Default)` as a singleton with a qualifier (`@ApplicationScope`) and inject it where work must outlive callers: repositories that write through caches, analytics, a session manager. It behaves like `GlobalScope` in production (never cancelled), but it is a dependency: tests inject a `TestScope` or `backgroundScope` and can wait for or cancel the work, and you can add a `CoroutineExceptionHandler` for logging in one place. `GlobalScope` is a hidden global with no job, so nothing can wait for or cancel its work as a whole, and its failures go straight to the default handler.

### Q12. How does `CoroutineWorker` handle threading and cancellation?

`doWork()` is a suspend function. By default it runs on `Dispatchers.Default`; since WorkManager 2.10 you can set `Configuration.workerCoroutineContext` to choose the context for all coroutine workers. Inside, you call suspend APIs (Retrofit, Room) or switch to an injected IO dispatcher for blocking work.

When WorkManager stops the worker (constraints lost, work cancelled, execution time limit reached), it cancels the coroutine. The worker must cooperate: use suspend calls or `ensureActive()` in loops, and clean up in `finally`. Do not catch `CancellationException` broadly, or the worker keeps running after the system asked it to stop. The result of a stopped worker is ignored; if the system stopped it, WorkManager runs the work again later, and if the app cancelled it, it does not.

### Q13. How do you run coroutines in a `Service` or a `BroadcastReceiver`?

In a service, use `LifecycleService` and its `lifecycleScope`, or create `CoroutineScope(SupervisorJob() + Dispatchers.Main)` in `onCreate` and cancel it in `onDestroy`. Stopping the service then cancels its work, and suspending cleanup goes in `finally` with `NonCancellable`. For foreground services, call `startForeground` promptly with the correct service type.

A receiver's `onReceive` runs on main and the receiver is considered finished when it returns. For short async work, call `goAsync()`, launch in an application scope, bound it with a timeout, and call `finish()` in `finally`. Anything longer than a few seconds should be handed to WorkManager instead.

### Q14. How should layers expose coroutines in a well-structured app?

Data sources and repositories expose `suspend fun` for one-shot operations and `Flow` for observable data, and they are main-safe. They do not own scopes, except an injected application scope for work that must outlive callers. The ViewModel combines flows into one `StateFlow<UiState>` with `stateIn(viewModelScope, WhileSubscribed(5_000), initial)`, and exposes plain functions for events that launch in `viewModelScope`. The UI collects with `collectAsStateWithLifecycle` or `repeatOnLifecycle` and calls functions.

This keeps cancellation correct by construction: the UI's collection stops in the background, the ViewModel's work stops when the screen is gone, and only explicitly long-lived work uses the application scope or WorkManager.

### Q15. Why `WhileSubscribed(5_000)` for `stateIn` in a ViewModel, in Android terms?

Because the UI's subscription disappears in two situations that should be treated differently. On rotation, the old Activity stops collecting and the new one starts within a second or so; a five-second grace period keeps the upstream (Room query, socket) running so there is no reload. When the app goes to the background, `repeatOnLifecycle` cancels collection and after five seconds the upstream stops, saving resources; on return, the `StateFlow` still holds the last value, shows it immediately, and the upstream restarts. `Eagerly` would keep the upstream running in the background for as long as the ViewModel lives; `Lazily` never stops it once started.

### Q16. What kinds of memory leaks do coroutines cause on Android, and how do you find them?

A coroutine leaks when it outlives what it references. Typical cases: a long-lived scope capturing an Activity, View or binding; collecting with `Fragment.lifecycleScope` instead of the view lifecycle; a `callbackFlow` without `awaitClose { unregister() }`, so the listener (and its captured objects) stays registered; a suspended continuation waiting for an SDK callback that never comes; a `Job` in a singleton that is never cancelled.

To find them: LeakCanary reports retained Activities, Fragments and Views and shows the reference chain, which often goes through a continuation or a lambda in a coroutine. `DebugProbes` can list live coroutines, but only in JVM tests, not on a device. Structurally, prevention is choosing the right scope and never storing UI objects in anything longer-lived than the UI.

### Q17. You see ANRs from a screen that "does everything with coroutines". What do you look for?

Coroutines do not make work asynchronous by themselves; `viewModelScope` runs on main. I look for blocking calls inside main-dispatched coroutines: `runBlocking`, synchronous file or `SharedPreferences.commit` I/O, `ContentResolver` queries, large JSON parsing, bitmap decoding, or a non-main-safe SDK, none of which suspend. Also `synchronized` or locks shared with a background repository, where main waits for a lock held during I/O. And CPU-heavy loops in `Main.immediate` coroutines that never suspend.

Tools: StrictMode in debug builds flags disk and network on main; Perfetto or a system trace shows what the main thread was doing; `ApplicationExitInfo` gives ANR traces from production. Fixes: move the blocking code into a main-safe function with an injected dispatcher, and for CPU work add `ensureActive()` or `yield()` so it is cancellable.

> [!SENIOR]
> Tie it to metrics: Play Console's user-perceived ANR rate threshold is 0.47%, so a single main-thread blocking call on a hot path can put an app over it. I would add a lint rule or detekt check for `runBlocking` in app code and StrictMode with `penaltyDeath` in debug builds so regressions fail fast.

### Q18. How do Android 17's configuration-change changes affect lifecycle-scoped coroutines?

For apps targeting API 37, activities are no longer recreated by default for keyboard, navigation, touchscreen and colour-mode changes; they receive `onConfigurationChanged` instead. Colour mode here means HDR and wide colour gamut; UI mode is included only for entering or leaving desk mode, so dark theme still recreates. Rotation and other changes still recreate unless handled. For coroutines this means `lifecycleScope` and `repeatOnLifecycle` collectors are **not** cancelled and restarted on those changes any more. That is usually good (less work), but code that relied on recreation, for example checking once in `onCreate` whether a hardware keyboard is attached, or reloading `-keyboard` resources in a block that ran on recreation, must now observe the configuration explicitly. `viewModelScope` behaviour is unchanged because it never depended on recreation. Apps can opt back in with `android:recreateOnConfigChanges`.

## Problem solving

### Problem 1: Location updates only while the map is visible

A map screen shows the user's live location. Requirements: GPS must stop within a few seconds of the app going to the background, a rotation must not restart the location client, and the UI must show the last known location immediately on return.

#### Solution

```kotlin
// Data layer: wrap the callback API once, unregister in awaitClose.
class LocationRepository @Inject constructor(
    private val client: FusedLocationProviderClient,
) {
    @SuppressLint("MissingPermission")     // caller checks permission before collecting
    fun locations(intervalMs: Long = 5_000): Flow<Location> = callbackFlow {
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, intervalMs).build()
        val callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                result.lastLocation?.let { trySend(it) }
            }
        }
        client.requestLocationUpdates(request, callback, Looper.getMainLooper())
            .addOnFailureListener { close(it) }
        awaitClose { client.removeLocationUpdates(callback) }
    }.conflate()                            // the UI only cares about the latest fix
}

// ViewModel: share one upstream, keep it through rotation, stop it in the background.
@HiltViewModel
class MapViewModel @Inject constructor(repo: LocationRepository) : ViewModel() {
    val location: StateFlow<Location?> = repo.locations()
        .catch { }                       // permission revoked: keep the last fix; the next subscription tries again
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initialValue = null)
}

// UI: collect only while STARTED.
@Composable
fun MapRoute(viewModel: MapViewModel = hiltViewModel()) {
    val location by viewModel.location.collectAsStateWithLifecycle()
    MapScreen(location)
}
```

How each requirement is met:

- **Stops in the background**: `collectAsStateWithLifecycle` cancels collection on `ON_STOP`; after five seconds with no subscribers, `WhileSubscribed` cancels the upstream, which runs `awaitClose` and removes the location callback.
- **Rotation does not restart**: the ViewModel survives; the new Activity subscribes within the five-second window, so the upstream never stops.
- **Immediate value on return**: the `StateFlow` keeps the last location while the upstream is stopped, and `collectAsStateWithLifecycle` starts from `.value`.

Trade-offs to mention: if the app must keep tracking in the background (a run tracker), this is the wrong design; that needs a foreground service with the `location` type and its own scope. `conflate()` drops intermediate fixes, which is right for a map but wrong for recording a route. And the permission check belongs in the UI flow before collection begins; the `catch` only keeps a revoked permission from crashing.

### Problem 2: Fix this Fragment

```kotlin
class ProfileFragment : Fragment(R.layout.fragment_profile) {
    private val viewModel: ProfileViewModel by viewModels()
    private lateinit var binding: FragmentProfileBinding

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        binding = FragmentProfileBinding.bind(view)

        lifecycleScope.launchWhenStarted {
            viewModel.profile.collect { binding.name.text = it.name }
        }
        lifecycleScope.launch {
            viewModel.events.collect { showToast(it) }
        }
        GlobalScope.launch {
            val avatar = BitmapFactory.decodeFile(viewModel.avatarPath)
            binding.avatar.setImageBitmap(avatar)
        }
        binding.save.setOnClickListener {
            lifecycleScope.launch { viewModel.save() }          // suspend fun save()
        }
    }
}
```

#### Solution

Problems:

1. `lifecycleScope` instead of `viewLifecycleOwner.lifecycleScope`: collectors survive `onDestroyView` while the Fragment is on the back stack, leak the old binding and add a second collector each time the view is recreated.
2. `launchWhenStarted` is deprecated and keeps the upstream subscribed in the background.
3. The `events` collector has no lifecycle gating at all: toasts can fire while stopped, and each view recreation adds a duplicate collector.
4. `GlobalScope` with no dispatcher runs on `Dispatchers.Default` and touches views off the main thread (crash), decodes a full-size bitmap without sampling, and leaks the Fragment's binding through the lambda.
5. `save()` is a suspend function launched in the Fragment's scope: leaving the screen or rotating cancels it.
6. `lateinit var binding` is never cleared, so the view hierarchy is retained after `onDestroyView`.

Fixed version:

```kotlin
@AndroidEntryPoint
class ProfileFragment : Fragment(R.layout.fragment_profile) {
    private val viewModel: ProfileViewModel by viewModels()
    private var _binding: FragmentProfileBinding? = null
    private val binding get() = checkNotNull(_binding)

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        _binding = FragmentProfileBinding.bind(view)
        binding.save.setOnClickListener { viewModel.onSave() }       // plain function

        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { viewModel.uiState.collect(::render) }
                launch { viewModel.events.collect(::showToast) }
            }
        }
    }

    private fun render(state: ProfileUiState) {
        binding.name.text = state.name
        binding.avatar.setImageBitmap(state.avatar)                 // decoded off main by the ViewModel
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }
}

@HiltViewModel
class ProfileViewModel @Inject constructor(
    private val repo: ProfileRepository,
    private val images: AvatarDecoder,           // main-safe: decodes with inSampleSize on its own dispatcher
) : ViewModel() {
    // uiState combines the profile flow with the decoded avatar (stateIn, WhileSubscribed)...

    fun onSave() {
        viewModelScope.launch {
            repo.save(currentDraft())            // repository runs the write in its application scope
        }
    }
}
```

In practice I would load the avatar with an image library (Coil) rather than decode by hand, which also handles sizing and caching. The general lesson for reviews: every `launch` in UI code should answer "which lifecycle ends this?", and the answer is almost always "the view's, and only while started".

### Problem 3: Choose the mechanism

For each feature, choose the scope or mechanism and justify it in one or two sentences: (a) pull-to-refresh on a feed; (b) uploading a 200 MB video the user just recorded; (c) marking a notification as read when the user taps it from the shade; (d) live order tracking while the tracking screen is open; (e) a podcast that keeps playing with the screen off.

#### Solution

| Feature | Mechanism | Why |
| --- | --- | --- |
| (a) Pull-to-refresh | `viewModelScope` | Only meaningful while the feed exists; survives rotation; cancelling on exit is correct and frees the connection |
| (b) Video upload | WorkManager `CoroutineWorker`, long-running with `setForeground`, network constraint, resumable upload protocol | Must survive the screen and process death, needs retries and user-visible progress |
| (c) Mark notification read | `goAsync` in the notification action's receiver, launching in the application scope with a short timeout, falling back to WorkManager | It is a single small request triggered outside any screen; WorkManager guarantees it if the device is offline |
| (d) Live tracking | `callbackFlow` or polling flow in the repository, `stateIn(viewModelScope, WhileSubscribed(5_000))`, collected with `collectAsStateWithLifecycle` | Should run only while visible, survive rotation, and stop in the background |
| (e) Podcast playback | Media3 `MediaSessionService` (a foreground service) with its own scope | User-visible ongoing work that must continue with no UI; the system expects a media session and a foreground service |

The pattern behind the table is the one from the Overview: pick the shortest lifetime that still lets the work finish meaningfully, and make the longer-lived options (application scope, WorkManager, foreground service) explicit, injected and reviewed.

## Recap

- `viewModelScope` and `lifecycleScope` both use `SupervisorJob() + Dispatchers.Main.immediate`; the first ends when the ViewModel is cleared, the second at `DESTROYED` (every rotation for an Activity).
- In Fragments, always use `viewLifecycleOwner` for scopes and collection.
- `repeatOnLifecycle(STARTED)` launches on start, cancels on stop, and returns only at destruction; cancelling collection is what stops upstream work.
- `launchWhenStarted` paused instead of cancelling, keeping upstreams alive; deprecated in Lifecycle 2.6.0.
- In Compose, `collectAsStateWithLifecycle` is the Android default; `collectAsState` keeps collecting in the background.
- Main-safety: the class doing blocking work picks the dispatcher. Retrofit, Room and DataStore are already main-safe.
- Retrofit cancellation cancels the OkHttp call, but a cancelled request may still have been processed: use idempotency keys.
- Work that must outlive the screen: application scope (`async { }.await()`), `NonCancellable` for short writes, WorkManager for guaranteed work, foreground services for user-visible ongoing work.
- `CoroutineWorker` runs on `Dispatchers.Default` by default (configurable via `Configuration.workerCoroutineContext` since 2.10) and is cancelled when stopped; do not swallow cancellation.
- Layering: data exposes `suspend` and `Flow`, ViewModel exposes one `StateFlow` and plain functions, UI collects with lifecycle awareness.
