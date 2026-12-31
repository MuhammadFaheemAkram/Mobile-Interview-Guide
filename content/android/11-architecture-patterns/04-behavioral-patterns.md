---
title: Behavioral Design Patterns
summary: Observer, strategy, state, command, chain of responsibility, template method, iterator, mediator, visitor and memento in Kotlin, shown on Flow and lifecycle observers, LayoutManagers and Arrangements, sealed state machines, WorkManager requests, OkHttp and touch dispatch, back handling, Lint visitors and saved state.
level: advanced
tags: [android, kotlin, design-patterns, behavioral, observer, strategy, state, command, chain-of-responsibility, visitor, memento]
checked: 2026-12-23
---

## Overview

**Behavioral patterns** are about responsibility and communication: who decides, who reacts, and how a request travels between objects without everything knowing about everything else. They are the patterns you meet most often in Android interviews, because the platform is built on them:

- **Observer**: click listeners, `LifecycleObserver`, `LiveData`, `Flow`, `ContentObserver`, Room's invalidation tracker.
- **Strategy**: `RecyclerView.LayoutManager`, animation interpolators, Compose `Arrangement`, `SharingStarted` in `stateIn`.
- **State**: the `Lifecycle` state machine, sealed UI states, media player and upload state machines.
- **Command**: `Runnable` and `Message` posted to a `Handler`, a `WorkRequest` persisted by WorkManager, a `PendingIntent` executed by another app.
- **Chain of responsibility**: touch dispatch through the View tree, OkHttp interceptors, `OnBackPressedDispatcher` callbacks.
- **Template method**: `View.measure()` calling your `onMeasure()`, `Worker.doWork()`, `PagingSource.load()`.
- **Iterator, mediator, visitor and memento**: `Cursor` and `Sequence`, the Fragment Result API, Android Lint and KSP visitors, and `onSaveInstanceState`, `SavedStateHandle` and `rememberSaveable`.

Kotlin changes how many of these patterns look. Function types replace most strategy and command classes, sealed hierarchies with exhaustive `when` replace most visitors and many state objects, and `Flow` is the observer pattern with cancellation built in. A senior answer shows both the classic shape and the idiomatic Kotlin shape, and knows when the full class is still worth it.

> [!NOTE]
> Flow and LiveData internals belong to **Concurrency & Coroutines** and **Jetpack Libraries**, OkHttp internals to **Networking & Data**, touch dispatch details to **The View System**, and reducers and one-off effects to **MVI & Unidirectional Data Flow**. This page shows each pattern's structure and its practical use.

## How it works under the hood

### Kotlin collapses several patterns into language features

| Pattern | Classic shape | Kotlin idiom | Keep the full class when |
| --- | --- | --- | --- |
| Strategy | Interface plus one class per algorithm | A function type or `fun interface`, or an enum with a lambda | The strategy has several methods, state or injected dependencies |
| Command | `Command` interface with `execute()` | `() -> Unit` or `suspend () -> Unit` | You need undo, serialisation, logging or retries |
| Observer | Listener interface plus registration list | `Flow`, `StateFlow`, `SharedFlow` | Interop with Java callers or a framework listener |
| State | One class per state with behaviour | Sealed hierarchy plus a transition function | States carry rich behaviour that differs a lot per state |
| Visitor | `accept(visitor)` and double dispatch | Sealed hierarchy plus exhaustive `when` | The hierarchy is open or not yours (Lint, KSP, compilers) |
| Iterator | Class implementing `Iterator<T>` | `sequence { yield() }`, `generateSequence`, `flow { emit() }` | You need a reusable iterator type with extra operations |
| Template method | Abstract base class with hooks | Higher-order function taking the varying steps | The framework requires a subclass (`View`, `Worker`) |

The trend is the same in every row: behaviour passed as values and closed hierarchies checked by the compiler replace inheritance and double dispatch. The classic shapes remain where frameworks need them.

### Observer: push, pull and who owns the subscription

An observer relationship has three questions: who pushes, who holds the list of subscribers, and who ends the subscription. Android's history is mostly about the third.

| Mechanism | Subscription ends when | Hot or cold | Typical leak |
| --- | --- | --- | --- |
| Listener interface (`setOnClickListener`, SDK callbacks) | You call `remove` or `unregister` | Hot | Forgetting to unregister, so the source holds a destroyed Activity |
| `LiveData.observe(owner, ...)` | The `LifecycleOwner` is destroyed; inactive below `STARTED` | Hot, replays latest | Using the Fragment instead of `viewLifecycleOwner` |
| `Flow.collect` in a coroutine | The collecting coroutine is cancelled | Cold, or hot for `StateFlow` and `SharedFlow` | Collecting in `lifecycleScope` without `repeatOnLifecycle` |
| `collectAsStateWithLifecycle` in Compose | The composable leaves composition or lifecycle drops below `STARTED` | As the source | Using plain `collectAsState` for work that should stop in background |

`Flow` turned observer into structured concurrency: a subscription is a coroutine, so it ends when its scope ends, and errors propagate through the same mechanism as everything else.

### Chain of responsibility: three chains you use every day

**Touch dispatch** passes a `MotionEvent` down the View tree and lets handlers consume it on the way back up:

```mermaid
flowchart TD
    A["Activity.dispatchTouchEvent"] --> W["Window and DecorView"]
    W --> G["ViewGroup.dispatchTouchEvent"]
    G --> I["onInterceptTouchEvent returns true?"]
    I -->|"yes"| GT["ViewGroup.onTouchEvent handles it"]
    I -->|"no"| C["Child dispatchTouchEvent"]
    C --> L["OnTouchListener or child onTouchEvent consumes DOWN?"]
    L -->|"yes"| T["Child becomes the touch target for the gesture"]
    L -->|"no"| GT
    GT -->|"not consumed"| AT["Activity.onTouchEvent"]
```

Parents get a chance to intercept on the way down; children get the first chance to consume on the way up. Whoever consumes `ACTION_DOWN` becomes the target for the rest of the gesture, and a parent that intercepts mid-gesture sends the child `ACTION_CANCEL`.

**OkHttp interceptors** form a chain where each link can modify the request, call `chain.proceed()` to pass it on, modify the response, or short-circuit by returning a response without proceeding:

```mermaid
sequenceDiagram
    participant App
    participant AI as AppInterceptors
    participant Core as RetryCacheConnect
    participant NI as NetworkInterceptors
    participant Server
    App->>AI: request
    AI->>Core: chain.proceed with modified request
    Core->>NI: per attempt, after redirects and cache
    NI->>Server: request on the wire
    Server-->>NI: response
    NI-->>Core: response
    Core-->>AI: response, possibly from cache
    AI-->>App: final response
```

Application interceptors run once per call and see the original request. OkHttp's own `RetryAndFollowUpInterceptor`, `BridgeInterceptor`, `CacheInterceptor` and `ConnectInterceptor` follow, then network interceptors run once per network attempt, then `CallServerInterceptor` talks to the socket.

**`OnBackPressedDispatcher`** keeps a list of `OnBackPressedCallback`s and offers the back event to the **most recently added enabled** callback; if none is enabled, the Activity's default behaviour runs. Callbacks registered with a `LifecycleOwner` are only in the chain while that owner is at least `STARTED` and are removed when it is destroyed.

> [!NOTE]
> Predictive back changes the contract. The system must know **before** the gesture finishes whether the app will handle back, so it reads whether an enabled callback exists. Deciding inside `handleOnBackPressed()` ("if no unsaved changes, call the default") breaks the back-to-home animation. Keep each callback's `isEnabled` in sync with state instead.

### Template method: the framework calls you

A template method is a fixed algorithm in a base class that calls hooks subclasses implement. Android's `View` is the textbook case:

| Final or framework method | Hooks it calls | What you must not do |
| --- | --- | --- |
| `View.measure(int, int)` (final) | `onMeasure` | Forget `setMeasuredDimension`, which throws |
| `View.layout(...)` | `onLayout` | Call `requestLayout` from inside layout |
| `View.draw(Canvas)` | `onDraw`, `dispatchDraw`, `onDrawForeground` | Allocate objects in `onDraw` |
| `Worker.startWork()` | `doWork` on a background executor | Block forever or ignore stops |
| `CoroutineWorker.startWork()` | `suspend doWork` | Catch `CancellationException` |
| `PagingSource` load machinery | `load`, `getRefreshKey` | Return overlapping pages without keys that identify them |

This is the "Hollywood principle" (don't call us, we'll call you). The framework owns the algorithm and the ordering; you own the variable steps. Lifecycle callbacks on `Activity` and `Fragment` are the same idea, which is why `@CallSuper` exists.

### State machines are everywhere in the platform

`Lifecycle` is an explicit state machine: states (`INITIALIZED`, `CREATED`, `STARTED`, `RESUMED`, `DESTROYED`) and events (`ON_CREATE`, `ON_START` and so on) that move between them. `StateListDrawable` chooses a drawable by view state (pressed, focused, checked). `MediaPlayer` documents a strict state diagram where calling a method in the wrong state throws or puts the player in the error state. Recognising "this is a state machine" is often the most valuable design move on a screen with complicated flags.

## Code examples

### Observer: a lifecycle-aware listener, then the Flow version

A listener-based SDK leaks if you forget to unregister. Making the observer lifecycle-aware puts registration and unregistration in one place:

```kotlin
class ConnectivityObserver(
    private val connectivityManager: ConnectivityManager,
    private val onChange: (online: Boolean) -> Unit,
) : DefaultLifecycleObserver {

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = onChange(true)
        override fun onLost(network: Network) = onChange(false)
    }

    override fun onStart(owner: LifecycleOwner) {
        // No callback arrives when the device is already offline, so report the current state first.
        onChange(connectivityManager.activeNetwork != null)
        // Without a Handler the callbacks run on a background thread, and onChange touches views.
        connectivityManager.registerDefaultNetworkCallback(callback, Handler(Looper.getMainLooper()))
    }

    override fun onStop(owner: LifecycleOwner) {
        connectivityManager.unregisterNetworkCallback(callback)
    }
}

// In a Fragment: subscription follows the view's lifecycle, not the Fragment's.
viewLifecycleOwner.lifecycle.addObserver(
    ConnectivityObserver(connectivityManager) { online -> binding.offlineBanner.isVisible = !online },
)
```

The modern version turns the listener into a `Flow` once, in the data layer, so every consumer gets cancellation and lifecycle handling for free:

```kotlin
class NetworkMonitor(private val connectivityManager: ConnectivityManager) {

    val isOnline: Flow<Boolean> = callbackFlow {
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { trySend(true) }
            override fun onLost(network: Network) { trySend(false) }
        }
        // The callback stays silent if the device starts offline, so send the current state first.
        trySend(connectivityManager.activeNetwork != null)
        connectivityManager.registerDefaultNetworkCallback(callback)
        // Called when the collector is cancelled: the observer unregisters itself.
        awaitClose { connectivityManager.unregisterNetworkCallback(callback) }
    }.distinctUntilChanged()
}

class FeedViewModel(networkMonitor: NetworkMonitor) : ViewModel() {
    // One upstream registration shared by all collectors, stopped 5 s after the last
    // collector leaves (long enough to survive a configuration change).
    val isOffline: StateFlow<Boolean> = networkMonitor.isOnline
        .map { !it }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initialValue = false)
}

@Composable
fun OfflineBanner(viewModel: FeedViewModel) {
    val offline by viewModel.isOffline.collectAsStateWithLifecycle()
    if (offline) Text("You are offline")
}
```

Three observer layers, each with a clear owner: the system callback is owned by `callbackFlow`, the shared subscription by `viewModelScope` through `stateIn`, and the UI subscription by the composable and its lifecycle.

> [!TIP]
> `LiveData` is still asked about. It is an observer with lifecycle awareness built in: observers are active only at `STARTED` or above, removed at `DESTROYED`, and receive the latest value when they become active. That replay is why it was misused for one-off events (the infamous "SingleLiveEvent").

### Strategy: function types, enums and injectable policies

The simplest strategy in Kotlin is a value of function type. A sort option is an enum that carries its strategy:

```kotlin
enum class SortOption(val label: Int, val comparator: Comparator<Product>) {
    Relevance(R.string.sort_relevance, compareByDescending { it.score }),
    PriceLowToHigh(R.string.sort_price_asc, compareBy { it.priceMinor }),
    PriceHighToLow(R.string.sort_price_desc, compareByDescending { it.priceMinor }),
    Newest(R.string.sort_newest, compareByDescending<Product> { it.listedAt }.thenBy { it.id }),
}

class ProductListViewModel(repo: ProductRepository) : ViewModel() {
    private val sort = MutableStateFlow(SortOption.Relevance)

    val products: StateFlow<List<Product>> =
        combine(repo.observeProducts(), sort) { items, option -> items.sortedWith(option.comparator) }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun onSortSelected(option: SortOption) { sort.value = option }
}
```

When the strategy has dependencies or several methods, an interface injected through the constructor is clearer:

```kotlin
fun interface RetryPolicy {
    /** Returns the delay before retry number [attempt] (1-based), or null to stop retrying. */
    fun delayBefore(attempt: Int, error: Throwable): Duration?
}

class ExponentialBackoff(
    private val base: Duration = 500.milliseconds,
    private val max: Duration = 30.seconds,
    private val maxRetries: Int = 5,
    private val random: Random = Random.Default,
) : RetryPolicy {
    override fun delayBefore(attempt: Int, error: Throwable): Duration? {
        // Retrofit's HttpException is not an IOException: retry only server errors.
        val transient = error is IOException || (error is HttpException && error.code() >= 500)
        if (attempt > maxRetries || !transient) return null
        val exp = base * (1 shl (attempt - 1).coerceAtMost(16))
        val capped = minOf(exp, max)
        return capped * random.nextDouble(0.5, 1.0) // jitter avoids synchronised retries
    }
}

val NoRetry = RetryPolicy { _, _ -> null }

suspend fun <T> retrying(policy: RetryPolicy, block: suspend () -> T): T {
    var attempt = 1
    while (true) {
        try {
            return block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val wait = policy.delayBefore(attempt, e) ?: throw e
            delay(wait)
            attempt++
        }
    }
}
```

The calling code never changes; tests pass `NoRetry` or a policy with zero delays.

The framework uses strategy constantly. The same `RecyclerView` adapter can be laid out by different `LayoutManager`s:

```kotlin
recyclerView.layoutManager =
    if (resources.configuration.screenWidthDp >= 600) GridLayoutManager(context, 3)
    else LinearLayoutManager(context)
```

In Compose, `Arrangement` is a strategy for placing children along an axis, and you can write your own:

```kotlin
// Packs items at the start, but pushes the last item to the end (a toolbar with a trailing action).
val PackedWithTrailingLast = object : Arrangement.Horizontal {
    override fun Density.arrange(
        totalSize: Int,
        sizes: IntArray,
        layoutDirection: LayoutDirection,
        outPositions: IntArray,
    ) {
        var x = 0
        sizes.forEachIndexed { index, size ->
            outPositions[index] = if (index == sizes.lastIndex) totalSize - size else x
            x += size
        }
        if (layoutDirection == LayoutDirection.Rtl) {
            // Mirror positions so the layout reads correctly in right-to-left languages.
            for (i in outPositions.indices) outPositions[i] = totalSize - outPositions[i] - sizes[i]
        }
    }
}

@Composable
fun ActionBar(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = PackedWithTrailingLast, content = content)
}
```

`SharingStarted` in `stateIn` and `shareIn` is another strategy: `Eagerly`, `Lazily` and `WhileSubscribed(5_000)` are interchangeable policies deciding when the upstream runs, all implementing one `command(subscriptionCount)` method.

### State: a sealed state machine with explicit transitions

The classic state pattern puts behaviour on state objects. In Kotlin, the idiomatic form is a sealed hierarchy plus one transition function, which makes illegal states unrepresentable and illegal transitions visible.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Preparing: Load
    Preparing --> Ready: Prepared
    Preparing --> Error: Failed
    Ready --> Playing: Play
    Playing --> Ready: Pause
    Playing --> Ended: Completed
    Ended --> Playing: Play
    Error --> Preparing: Retry
    Preparing --> Idle: Release
    Ready --> Idle: Release
    Playing --> Idle: Release
    Ended --> Idle: Release
    Error --> Idle: Release
```

```kotlin
sealed interface PlayerState {
    data object Idle : PlayerState
    data class Preparing(val mediaId: String, val failures: Int = 0) : PlayerState // carried through retries
    data class Ready(val mediaId: String, val positionMs: Long) : PlayerState
    data class Playing(val mediaId: String, val positionMs: Long) : PlayerState
    data class Ended(val mediaId: String) : PlayerState
    data class Error(val mediaId: String, val message: String, val failures: Int) : PlayerState
}

sealed interface PlayerEvent {
    data class Load(val mediaId: String) : PlayerEvent
    data object Prepared : PlayerEvent
    data class Failed(val message: String) : PlayerEvent
    data object Play : PlayerEvent
    data object Pause : PlayerEvent
    data class Progress(val positionMs: Long) : PlayerEvent
    data object Completed : PlayerEvent
    data object Retry : PlayerEvent
    data object Release : PlayerEvent
}

/** Pure transition function: no Android types, trivially unit-testable. */
fun PlayerState.on(event: PlayerEvent): PlayerState = when (this) {
    PlayerState.Idle -> when (event) {
        is PlayerEvent.Load -> PlayerState.Preparing(event.mediaId)
        else -> this
    }
    is PlayerState.Preparing -> when (event) {
        PlayerEvent.Prepared -> PlayerState.Ready(mediaId, positionMs = 0)
        is PlayerEvent.Failed -> PlayerState.Error(mediaId, event.message, failures + 1)
        PlayerEvent.Release -> PlayerState.Idle
        else -> this
    }
    is PlayerState.Ready -> when (event) {
        PlayerEvent.Play -> PlayerState.Playing(mediaId, positionMs)
        PlayerEvent.Release -> PlayerState.Idle
        else -> this
    }
    is PlayerState.Playing -> when (event) {
        PlayerEvent.Pause -> PlayerState.Ready(mediaId, positionMs)
        is PlayerEvent.Progress -> copy(positionMs = event.positionMs)
        PlayerEvent.Completed -> PlayerState.Ended(mediaId)
        PlayerEvent.Release -> PlayerState.Idle
        else -> this
    }
    is PlayerState.Ended -> when (event) {
        PlayerEvent.Play -> PlayerState.Playing(mediaId, positionMs = 0)
        PlayerEvent.Release -> PlayerState.Idle
        else -> this
    }
    is PlayerState.Error -> when (event) {
        PlayerEvent.Retry -> if (failures < 3) PlayerState.Preparing(mediaId, failures) else this
        PlayerEvent.Release -> PlayerState.Idle
        else -> this
    }
}
```

The difference from a pile of booleans (`isLoading`, `isPlaying`, `hasError`) is that impossible combinations such as "playing and errored" cannot be expressed, and adding a state forces every `when` to handle it. The ignored events (`else -> this`) are explicit decisions; in a stricter machine you would log them as illegal transitions in debug builds.

The classic form, with behaviour on each state, still pays when states differ in what they **do**, not just in what they hold:

```kotlin
// Camera shutter behaviour differs per mode, and each mode decides the next mode.
sealed interface CaptureMode {
    fun onShutter(camera: CameraActions): CaptureMode

    data object Photo : CaptureMode {
        override fun onShutter(camera: CameraActions): CaptureMode {
            camera.takePicture()
            return this
        }
    }

    data object VideoReady : CaptureMode {
        override fun onShutter(camera: CameraActions): CaptureMode {
            camera.startRecording()
            return VideoRecording
        }
    }

    data object VideoRecording : CaptureMode {
        override fun onShutter(camera: CameraActions): CaptureMode {
            camera.stopRecording()
            return VideoReady
        }
    }
}
```

Both are the state pattern. The first centralises transitions (easy to see the whole machine); the second distributes behaviour (easy to add a mode without touching others).

### Command: undoable edits, persisted work and messages

A command turns a request into an object you can store, queue, log, retry or undo. Lambdas cover "run this later"; a full command object is worth it when you need **undo** or **persistence**.

```kotlin
data class Canvas(val shapes: List<Shape> = emptyList())

sealed interface EditCommand {
    fun apply(canvas: Canvas): Canvas
    fun revert(canvas: Canvas): Canvas

    data class AddShape(val shape: Shape) : EditCommand {
        override fun apply(canvas: Canvas) = canvas.copy(shapes = canvas.shapes + shape)
        override fun revert(canvas: Canvas) = canvas.copy(shapes = canvas.shapes - shape)
    }

    data class MoveShape(val id: String, val dx: Float, val dy: Float) : EditCommand {
        override fun apply(canvas: Canvas) = canvas.mapShape(id) { it.translate(dx, dy) }
        override fun revert(canvas: Canvas) = canvas.mapShape(id) { it.translate(-dx, -dy) }
    }
}

private fun Canvas.mapShape(id: String, transform: (Shape) -> Shape) =
    copy(shapes = shapes.map { if (it.id == id) transform(it) else it })

class EditorHistory(private val limit: Int = 100) {
    private val undoStack = ArrayDeque<EditCommand>()
    private val redoStack = ArrayDeque<EditCommand>()

    fun execute(command: EditCommand, canvas: Canvas): Canvas {
        undoStack.addLast(command)
        if (undoStack.size > limit) undoStack.removeFirst()
        redoStack.clear() // a new edit invalidates the redo branch
        return command.apply(canvas)
    }

    fun undo(canvas: Canvas): Canvas =
        undoStack.removeLastOrNull()?.let { redoStack.addLast(it); it.revert(canvas) } ?: canvas

    fun redo(canvas: Canvas): Canvas =
        redoStack.removeLastOrNull()?.let { undoStack.addLast(it); it.apply(canvas) } ?: canvas

    val canUndo get() = undoStack.isNotEmpty()
    val canRedo get() = redoStack.isNotEmpty()
}
```

A `WorkRequest` is a command that survives process death: WorkManager stores the worker class name, input data and constraints in its own database and executes the command later, even after a reboot.

```kotlin
fun enqueuePhotoUpload(workManager: WorkManager, photoId: String) {
    val request = OneTimeWorkRequestBuilder<UploadPhotoWorker>()
        .setInputData(workDataOf("photoId" to photoId)) // Data is limited to 10 KB: pass ids, not payloads
        .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
        .build()

    // Unique work makes the command idempotent from the caller's side.
    workManager.enqueueUniqueWork("upload-$photoId", ExistingWorkPolicy.KEEP, request)
}
```

Lower down, a `Runnable` or `Message` posted to a `Handler` is a command queued on a `Looper`, and a `PendingIntent` is a command token you hand to another process (the notification system, AlarmManager) to perform later with your app's identity, which is why its mutability flag and an explicit target matter for security.

### Chain of responsibility: interceptors, touch interception and back handling

Each OkHttp interceptor decides whether to modify the request, pass it on, modify the response or answer itself:

```kotlin
class CommonHeadersInterceptor(private val appVersion: String) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request().newBuilder()
            .header("User-Agent", "ExampleApp/$appVersion (Android ${Build.VERSION.RELEASE})")
            .header("Accept-Language", Locale.getDefault().toLanguageTag())
            .build()
        return chain.proceed(request) // pass to the next link
    }
}

class OfflineCacheInterceptor(private val isOnline: () -> Boolean) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        // Ask the cache layer further down the chain to answer without the network.
        // A cache miss comes back as a 504. Writes are never cached, so let them fail normally.
        val adjusted = if (isOnline() || request.method != "GET") request
        else request.newBuilder().cacheControl(CacheControl.FORCE_CACHE).build()
        return chain.proceed(adjusted)
    }
}

// Debug-only: short-circuits the chain and never reaches the network.
class FakeBackendInterceptor(private val responses: Map<String, String>) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val body = responses[request.url.encodedPath] ?: return chain.proceed(request)
        return Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(200)
            .message("OK")
            .body(body.toResponseBody("application/json".toMediaType()))
            .build()
    }
}

fun ConnectivityManager.hasValidatedNetwork(): Boolean =
    getNetworkCapabilities(activeNetwork)
        ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true

val client = OkHttpClient.Builder()
    .addInterceptor(CommonHeadersInterceptor(BuildConfig.VERSION_NAME)) // application interceptors, in order
    .addInterceptor(OfflineCacheInterceptor(isOnline = { connectivityManager.hasValidatedNetwork() }))
    .apply { if (BuildConfig.DEBUG) addInterceptor(FakeBackendInterceptor(fixtures)) }
    .cache(Cache(File(context.cacheDir, "http"), 20L * 1024 * 1024))
    .build()
```

A parent `ViewGroup` takes over a gesture from its children only once it is sure the gesture is its own:

```kotlin
class SwipeToRevealLayout @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : FrameLayout(context, attrs) {

    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = when (ev.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
            downX = ev.x
            downY = ev.y
            false // let children see DOWN so taps still work
        }
        MotionEvent.ACTION_MOVE -> {
            val dx = abs(ev.x - downX)
            val dy = abs(ev.y - downY)
            // Intercept only a clearly horizontal drag; the child gets ACTION_CANCEL.
            dx > touchSlop && dx > dy
        }
        else -> false
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_MOVE -> getChildAt(0)?.translationX = (ev.x - downX).coerceAtMost(0f)
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> settle()
        }
        return true
    }

    private fun settle() {
        val content = getChildAt(0) ?: return
        val open = content.translationX < -width / 4f
        content.animate().translationX(if (open) -width / 3f else 0f).start()
    }
}
```

Back handling is a chain where the newest enabled callback wins:

```kotlin
class EditProfileFragment : Fragment(R.layout.fragment_edit_profile) {

    private val viewModel: EditProfileViewModel by viewModels()

    private val discardCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = showDiscardDialog()
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        // Tied to the view lifecycle: removed automatically when the view is destroyed.
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner, discardCallback)

        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                // Keep enabled state in sync, so predictive back knows in advance.
                viewModel.hasUnsavedChanges.collect { discardCallback.isEnabled = it }
            }
        }
    }

    private fun showDiscardDialog() { /* on confirm: discardCallback.isEnabled = false, then navigate up */ }
}

// Compose equivalent: BackHandler registers a callback for as long as it is composed.
@Composable
fun EditProfileScreen(hasUnsavedChanges: Boolean, onRequestDiscard: () -> Unit) {
    BackHandler(enabled = hasUnsavedChanges) { onRequestDiscard() }
    // ...
}
```

### Template method: framework hooks, and composition as the alternative

Every custom View is a template method exercise. The framework's `measure()` handles caching and validation, then calls your `onMeasure()`:

```kotlin
class SquareImageView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : AppCompatImageView(context, attrs) {

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        val size = measuredWidth
        setMeasuredDimension(size, size) // the hook's contract: must be called
    }
}
```

A base class for your own workers is the same pattern applied to app code. It is reasonable when every subclass truly shares the algorithm:

```kotlin
abstract class SyncWorker<T>(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    // The template: fixed order, fixed error policy. final so subclasses cannot break it.
    final override suspend fun doWork(): Result {
        if (runAttemptCount >= MAX_ATTEMPTS) return Result.failure()
        return try {
            val changes = fetchChanges()
            applyChanges(changes)
            onSynced(changes)
            Result.success()
        } catch (e: IOException) {
            Result.retry()
        } catch (e: HttpException) { // Retrofit's, not an IOException
            if (e.code() >= 500) Result.retry() else Result.failure()
        }
        // CancellationException is not caught: WorkManager stopping the worker must propagate.
    }

    protected abstract suspend fun fetchChanges(): T
    protected abstract suspend fun applyChanges(changes: T)
    protected open suspend fun onSynced(changes: T) = Unit // optional hook

    private companion object { const val MAX_ATTEMPTS = 5 }
}
```

The Kotlin alternative is to pass the varying steps as functions, so the policy is reusable without inheritance:

```kotlin
suspend fun <T> runSync(
    attempt: Int,
    fetch: suspend () -> T,
    apply: suspend (T) -> Unit,
    maxAttempts: Int = 5,
): ListenableWorker.Result {
    if (attempt >= maxAttempts) return ListenableWorker.Result.failure()
    return try {
        apply(fetch())
        ListenableWorker.Result.success()
    } catch (e: IOException) {
        ListenableWorker.Result.retry()
    } catch (e: HttpException) {
        if (e.code() >= 500) ListenableWorker.Result.retry() else ListenableWorker.Result.failure()
    }
}

// Constructor dependencies mean it is created by a WorkerFactory (or @HiltWorker).
class SyncArticlesWorker(
    context: Context,
    params: WorkerParameters,
    private val api: ArticleApi,
    private val dao: ArticleDao,
) : CoroutineWorker(context, params) {
    override suspend fun doWork() = runSync(
        attempt = runAttemptCount,
        fetch = { api.changes() },
        apply = { dao.upsertAll(it.toEntities()) },
    )
}
```

> [!TIP]
> Template method through inheritance is fine when the **framework** demands a subclass. For your own code, deep `BaseActivity` and `BaseFragment` hierarchies are a known anti-pattern: they mix unrelated concerns, force every screen to inherit things it does not need, and make order of `super` calls a source of bugs. Prefer composition: lifecycle observers, delegates and higher-order functions.

### Iterator: cursors, sequences and flows

`Cursor` is the platform's iterator over database rows. Adapting it to a Kotlin `Sequence` makes it composable, but the cursor's lifetime must contain the iteration:

```kotlin
fun Cursor.rows(): Sequence<Cursor> = generateSequence { if (moveToNext()) this else null }

fun ContentResolver.loadContactNames(): List<String> =
    query(
        ContactsContract.Contacts.CONTENT_URI,
        arrayOf(ContactsContract.Contacts.DISPLAY_NAME_PRIMARY),
        null, null, null,
    )?.use { cursor ->
        val nameIndex = cursor.getColumnIndexOrThrow(ContactsContract.Contacts.DISPLAY_NAME_PRIMARY)
        cursor.rows()
            .mapNotNull { it.getString(nameIndex) }
            .toList() // materialise INSIDE use: returning the Sequence would read a closed cursor
    }.orEmpty()
```

`sequence { }` builds an iterator from a block that `yield`s, using a restricted suspending function under the hood. It cannot call ordinary suspend functions, so for asynchronous iteration (pages from the network) the iterator is a `Flow`:

```kotlin
// Synchronous, lazy: a tree walk yielding nodes one by one.
fun Category.walk(): Sequence<Category> = sequence {
    yield(this@walk)
    for (child in children) yieldAll(child.walk())
}

// Asynchronous: pages pulled on demand. The collector controls the pace,
// and cancelling it stops the loop between pages.
fun FeedApi.allPages(): Flow<List<FeedItem>> = flow {
    var cursor: String? = null
    do {
        val page = feed(cursor = cursor)
        emit(page.items)
        cursor = page.nextCursor
    } while (cursor != null)
}
```

For a UI list you would use Paging 3 instead, which is an iterator with caching, invalidation and placeholders; this loop is right for background export or sync.

### Mediator: coordinating sections of a screen

A mediator centralises how a group of objects interact, so they talk to the mediator instead of to each other. On Android, a screen-level ViewModel often plays this role. In a checkout, the address section, the shipping options and the payment methods depend on each other:

```kotlin
class CheckoutViewModel(
    private val shipping: ShippingRepository,
    private val payments: PaymentMethodsRepository,
) : ViewModel() {

    private val address = MutableStateFlow<Address?>(null)
    private val selectedShipping = MutableStateFlow<ShippingOption?>(null)

    // The mediator: when the address changes, shipping options reload;
    // when shipping or country changes, available payment methods are filtered.
    private val shippingOptions: StateFlow<List<ShippingOption>> = address
        .filterNotNull()
        .map { it.country }
        .distinctUntilChanged()
        .mapLatest { country -> shipping.optionsFor(country) } // handles its own errors, returns a list
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList()) // one load, several collectors

    // Drops a choice that is no longer valid, for the UI and for the payment rules alike.
    private val validShipping: Flow<ShippingOption?> =
        combine(selectedShipping, shippingOptions) { chosen, options -> chosen?.takeIf { it in options } }

    private val paymentMethods: Flow<List<PaymentMethod>> =
        combine(address.filterNotNull(), validShipping) { addr, option ->
            payments.available(country = addr.country, cashOnDelivery = option?.allowsCash == true)
        }

    val state: StateFlow<CheckoutUiState> =
        combine(
            address,
            shippingOptions,
            validShipping,
            paymentMethods.onStart { emit(emptyList()) },
        ) { addr, options, chosen, methods ->
            CheckoutUiState(
                address = addr,
                shippingOptions = options,
                selectedShipping = chosen,
                paymentMethods = methods,
            )
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), CheckoutUiState())

    fun onAddressChanged(value: Address) { address.value = value }
    fun onShippingSelected(option: ShippingOption) { selectedShipping.value = option }
}
```

The address form composable knows nothing about payment methods; it calls `onAddressChanged`. The rules connecting sections live in one place.

The framework's own mediator between Fragments is the Fragment Result API: the `FragmentManager` holds results by key, so two Fragments communicate without references to each other.

```kotlin
// In the picker Fragment
setFragmentResult("date_request", bundleOf("date" to selectedDate.toString()))

// In the requesting Fragment, typically in onCreate
setFragmentResultListener("date_request") { _, bundle ->
    viewModel.onDatePicked(LocalDate.parse(bundle.getString("date")))
}
```

A ViewModel scoped to an Activity or navigation graph and shared by several screens is the other common mediator. `MediatorLiveData` is named for the pattern: it observes several sources and produces one combined value.

> [!WARNING]
> A global event bus (EventBus, a process-wide `SharedFlow` everyone posts to) looks like a mediator but is its opposite: there is no single place that knows the rules, any component can react to any event, and the flow of control becomes impossible to trace. Prefer a mediator scoped to the screen or flow that owns the interaction.

### Visitor: sealed `when`, and real visitors in Lint and KSP

The classic visitor adds operations to a fixed hierarchy without modifying it, using double dispatch (`element.accept(visitor)` calls `visitor.visitX(this)`). In Kotlin, a sealed hierarchy with exhaustive `when` usually does the same job with less code:

```kotlin
sealed interface Discount {
    data class Percentage(val percent: Int) : Discount
    data class FixedAmount(val minor: Long) : Discount
    data class BuyXGetY(val buy: Int, val free: Int) : Discount
    data class Bundle(val parts: List<Discount>) : Discount
}

// Operation 1: compute the saving. Adding a Discount subtype breaks compilation here until handled.
fun Discount.saving(line: CartLine): Long = when (this) {
    is Discount.Percentage -> line.totalMinor * percent / 100
    is Discount.FixedAmount -> minOf(minor, line.totalMinor)
    is Discount.BuyXGetY -> (line.quantity / (buy + free)) * free * line.unitMinor
    is Discount.Bundle -> parts.sumOf { it.saving(line) }.coerceAtMost(line.totalMinor)
}

// Operation 2: describe it for the receipt. A new operation touches no Discount class.
fun Discount.describe(): String = when (this) {
    is Discount.Percentage -> "$percent% off"
    is Discount.FixedAmount -> "${minor / 100.0} off"
    is Discount.BuyXGetY -> "Buy $buy, get $free free"
    is Discount.Bundle -> parts.joinToString(" + ") { it.describe() }
}
```

This is the **expression problem** in practice: with sealed types and `when`, adding operations is easy and adding types forces you to visit every `when` (the compiler lists them). With virtual methods on each subtype, adding types is easy and adding operations means editing every class.

Real visitors still appear wherever the hierarchy is open or owned by someone else. Android Lint walks the UAST tree of your code with handlers:

```kotlin
class LogcatInReleaseDetector : Detector(), SourceCodeScanner {

    override fun getApplicableUastTypes(): List<Class<out UElement>> =
        listOf(UCallExpression::class.java)

    override fun createUastHandler(context: JavaContext): UElementHandler =
        object : UElementHandler() {
            // Called for every call expression in the file: the visitor's visit method.
            override fun visitCallExpression(node: UCallExpression) {
                val method = node.resolve() ?: return
                if (method.containingClass?.qualifiedName == "android.util.Log") {
                    context.report(ISSUE, node, context.getLocation(node), "Use the app Logger instead of android.util.Log")
                }
            }
        }

    companion object {
        val ISSUE = Issue.create(
            id = "DirectLogcat",
            briefDescription = "Direct use of android.util.Log",
            explanation = "Logging must go through the app Logger so release builds can strip it.",
            category = Category.CORRECTNESS,
            priority = 5,
            severity = Severity.WARNING,
            implementation = Implementation(LogcatInReleaseDetector::class.java, Scope.JAVA_FILE_SCOPE),
        )
    }
}
```

KSP processors do the same with `KSVisitor` (`declaration.accept(visitor, data)`), and the Kotlin compiler's own IR transformations are visitors. When you write a custom lint rule or a code generator in a senior role, you are writing a visitor.

### Memento: saved instance state, custom views and `rememberSaveable`

A memento captures an object's state so it can be restored later without exposing its internals. Android's saved state system is a memento protocol: the system asks each component for an opaque `Bundle` or `Parcelable`, keeps it across process death, and hands it back.

A custom View owns its memento:

```kotlin
class RatingBarView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    var rating: Int = 0
        set(value) { field = value.coerceIn(0, 5); invalidate() }

    // The view decides what goes into the memento; nobody else reads its fields.
    override fun onSaveInstanceState(): Parcelable =
        bundleOf(KEY_SUPER to super.onSaveInstanceState(), KEY_RATING to rating)

    override fun onRestoreInstanceState(state: Parcelable?) {
        if (state is Bundle) {
            rating = state.getInt(KEY_RATING)
            super.onRestoreInstanceState(BundleCompat.getParcelable(state, KEY_SUPER, Parcelable::class.java))
        } else {
            super.onRestoreInstanceState(state)
        }
    }

    private companion object {
        const val KEY_SUPER = "super"
        const val KEY_RATING = "rating"
    }
}
```

View state is only saved for views with an `android:id`, and ids must be unique within the hierarchy that is saved, or restored state goes to the wrong view.

In Compose, `rememberSaveable` stores a memento in the `SaveableStateRegistry`, and a `Saver` defines how to turn your type into something a `Bundle` can hold:

```kotlin
data class FilterDraft(val query: String, val maxPriceMinor: Long?)

val FilterDraftSaver = listSaver<FilterDraft, Any?>(
    save = { listOf(it.query, it.maxPriceMinor) },
    restore = { FilterDraft(query = it[0] as String, maxPriceMinor = it[1] as Long?) },
)

@Composable
fun FilterSheet(onApply: (FilterDraft) -> Unit) {
    var draft by rememberSaveable(stateSaver = FilterDraftSaver) {
        mutableStateOf(FilterDraft(query = "", maxPriceMinor = null))
    }
    // ... fields update draft; survives rotation and process death
}
```

`SavedStateHandle` is the ViewModel's memento: a key-value store that the system saves with the Activity or Fragment's state, so input such as a search query or a selected tab survives process death. The same size rule applies to all of them: saved state goes through a Binder transaction, so keep it to ids and small inputs, never lists of loaded data.

## Pitfalls and interview traps

> [!TRAP]
> **Registering a listener in `onCreate` or `onStart` and never removing it.** The source (a system service, a singleton SDK) keeps a reference to the listener, which captures the Activity. Pair every registration with an unregistration at the mirrored lifecycle event, or wrap it in `callbackFlow` with `awaitClose` so cancellation unregisters.

> [!TRAP]
> **Deciding back handling inside `handleOnBackPressed()`.** With predictive back, the system needs to know beforehand whether the app will consume back. Keep `isEnabled` in sync with state (`BackHandler(enabled = ...)` in Compose) instead of handling back and then trying to forward it.

> [!WARNING]
> **Intercepting `ACTION_DOWN` in a parent.** If `onInterceptTouchEvent` returns `true` on `DOWN`, children never see the gesture, so buttons inside stop working. Intercept on `MOVE` once the slop is exceeded and the direction is clearly yours; children then receive `ACTION_CANCEL`.

> [!TRAP]
> **"State pattern means a class per state with a context object."** In Kotlin, a sealed hierarchy with a pure transition function is the idiomatic state pattern, and it makes illegal states unrepresentable. Booleans like `isLoading`, `isError` and `isEmpty` on one class are the anti-pattern it replaces.

> [!TRAP]
> **Catching `Exception` in a retry loop or template.** That swallows `CancellationException`, so a cancelled screen keeps retrying in the background. Rethrow `CancellationException` first, or catch only the specific exceptions you intend to retry, such as `IOException`.

> [!WARNING]
> **Returning a lazy `Sequence` over a `Cursor` from inside `use {}`.** The cursor is closed when `use` returns, and the sequence is evaluated later, causing `StaleDataException` or an illegal state. Materialise the results inside the block.

> [!TRAP]
> **Putting large data in saved state.** `onSaveInstanceState`, `SavedStateHandle` and `rememberSaveable` all end up in a Binder transaction. Large bundles throw `TransactionTooLargeException` when the app goes to the background. Save ids and user input; reload data from the repository.

> [!WARNING]
> **A global event bus as a mediator.** Any component can post and any can react, so the rules of interaction are scattered and ordering bugs appear. Scope coordination to a screen-level ViewModel, a navigation-graph-scoped ViewModel or the Fragment Result API.

> [!TRAP]
> **Undo that stores only the new state.** A command used for undo must be able to revert itself (store what it changed) or the history must store snapshots (memento). With immutable state, storing previous snapshots is simple and safe; with mutable state, a "snapshot" that shares mutable objects is not a snapshot.

## Interview questions

### Q1. Which behavioral patterns does the Android framework itself use? Give one example each.

Observer: click listeners, `LifecycleObserver`, `LiveData`, `ContentObserver`, and Room's invalidation tracker feeding `Flow` queries. Strategy: `RecyclerView.LayoutManager`, `TimeInterpolator`, Compose `Arrangement`, `SharingStarted`. State: the `Lifecycle` state machine and `StateListDrawable`. Command: `Runnable` and `Message` on a `Handler`, a `WorkRequest`, a `PendingIntent`. Chain of responsibility: touch dispatch, OkHttp interceptors, `OnBackPressedDispatcher`. Template method: `View.measure` calling `onMeasure`, `Worker.doWork`, `PagingSource.load`. Iterator: `Cursor`. Mediator: `FragmentManager`'s result API, `MediatorLiveData`. Visitor: Lint's `UElementHandler`, KSP's `KSVisitor`. Memento: `onSaveInstanceState` and `SavedStateHandle`.

The point of the answer is not the list. It is showing that you read framework APIs in terms of who decides and who reacts, which is what lets you extend them correctly.

### Q2. How is `Flow` an implementation of the observer pattern, and what does it fix compared with listeners?

A `Flow` is a source that pushes values to a collector, which is the observer relationship. The difference is that the subscription is a coroutine. Collecting is calling a suspend function inside a scope, so the subscription ends exactly when that scope is cancelled: no `removeListener` to forget, no leaked Activity. Errors propagate as exceptions through the same structured concurrency, and backpressure is natural because emission suspends until the collector is ready (or you choose `buffer` or `conflate`).

Hot flows (`StateFlow`, `SharedFlow`) add the "many observers of one source" shape, and `stateIn` or `shareIn` turn a cold source into a shared one with a policy for when it runs. Listener APIs still exist at the edges; the pattern is to adapt each one once with `callbackFlow` and `awaitClose`.

### Q3. `LiveData` versus `StateFlow`: how do they differ as observers?

Both hold a current value and give it to new observers. `LiveData` is lifecycle-aware by itself: `observe(owner)` only delivers at `STARTED` or above and removes the observer at `DESTROYED`. It always dispatches on the main thread, has no operators beyond a few transformations, and is Android-only. `StateFlow` is a Kotlin flow: it requires an initial value, conflates and uses equality to skip duplicates, works in pure Kotlin modules and KMP, and has the full Flow operator set, but needs lifecycle handling on the collecting side (`repeatOnLifecycle` or `collectAsStateWithLifecycle`).

I use `StateFlow` in new code because it keeps ViewModels and repositories free of Android types and composes with the rest of the coroutine stack. `LiveData` is fine to keep in existing code, and `asLiveData()` bridges when a Java or data binding consumer needs it.

### Q4. Explain the strategy pattern with Android examples. When is a lambda enough?

Strategy makes an algorithm a replaceable value behind a common interface, chosen at runtime by the client. `RecyclerView` delegates layout to a `LayoutManager`, so the same adapter shows a list or a grid. Compose rows and columns delegate placement to an `Arrangement`. `stateIn` delegates "when should upstream run" to a `SharingStarted`. Animations delegate easing to an interpolator.

A lambda or `fun interface` is enough when the strategy is one function with no state: a comparator, a filter predicate, a mapping. A named interface with classes pays when the strategy has several methods, carries configuration or injected dependencies, or must be named in DI and logs, as with a `RetryPolicy` or an image compression policy chosen by network type.

### Q5. How do you model a state machine in Kotlin? Why is that better than booleans?

A sealed interface for states, where each state carries only the data valid in that state, a sealed interface for events, and a pure function `State.on(event): State` with exhaustive `when`. Side effects (starting playback, uploading) are triggered by the new state or returned alongside it, not performed inside the transition.

Booleans fail because they allow impossible combinations: `isLoading && error != null && data != null` is representable, and every screen eventually renders one. Sealed states make illegal states unrepresentable, the compiler forces every new state to be handled, and the transition function is a unit test target with no Android dependencies. For a diagram-heavy flow (checkout, onboarding, media player), I draw the state diagram first and check that every arrow appears in the function.

> [!SENIOR]
> Add that you log unexpected events in debug builds (an event that a state ignores is often a bug), and that for complex machines a table-driven or library approach (or the MVI reducer pattern) keeps transitions reviewable as the team grows.

### Q6. What is the command pattern, and where does Android use it?

A command packages a request as an object, so it can be queued, stored, logged, retried or undone independently of who issued it. A `Runnable` posted to a `Handler` is a command queued on the `Looper`. A `WorkRequest` is a command WorkManager persists in its database and executes later under constraints, even after reboot. A `PendingIntent` is a command token another process (the notification system, AlarmManager) executes with your app's identity.

In app code, lambdas cover "do this later". A full command type is worth it for undo and redo (each command can revert itself), for an offline outbox (commands serialised to Room and replayed when online), and for analytics or audit logs of user actions.

### Q7. Implement undo and redo. Would you use command or memento?

Two stacks. With **command**, each edit is an object with `apply` and `revert`; executing pushes onto the undo stack and clears redo; undo pops, reverts and pushes onto redo. With **memento**, you push snapshots of the whole state and undo restores the previous snapshot.

With immutable state (data classes and persistent collections), memento is simple and very safe: a snapshot is a reference to an old value, and the parts that did not change are shared, so memory stays reasonable for small documents. Command wins when state is large (an image or a long document, where snapshots are expensive), when edits must be sent to a server or merged collaboratively (operations are the unit of sync), or when you need a readable history ("Moved shape", "Changed colour"). Either way I cap the history length and clear redo on a new edit.

### Q8. Explain touch event dispatch as a chain of responsibility.

The Activity receives the `MotionEvent` and passes it through the window to the root `ViewGroup`. Each `ViewGroup.dispatchTouchEvent` first asks `onInterceptTouchEvent` whether it wants the gesture (unless a child has called `requestDisallowInterceptTouchEvent(true)`). If not, it offers the event to children under the touch point, topmost first. A child's `OnTouchListener` gets the first chance, then its `onTouchEvent`. If no child consumes `ACTION_DOWN`, the parent's own `onTouchEvent` gets it, and if nobody consumes it, the Activity's `onTouchEvent` does.

Whoever consumes `ACTION_DOWN` becomes the touch target and receives the rest of the gesture directly. If a parent intercepts later (a scroll container detecting a drag), the child receives `ACTION_CANCEL` and the parent takes over. That is why scroll containers intercept on `MOVE` after the touch slop, never on `DOWN`.

### Q9. How does `OnBackPressedDispatcher` decide who handles back, and what changed with predictive back?

It keeps callbacks in the order they were added and offers back to the most recently added **enabled** one; if none is enabled, the Activity's fallback runs (finishing or the system default). Callbacks registered with a `LifecycleOwner` are active only while the owner is at least `STARTED` and are removed on destroy, so a Fragment's callback disappears with its view when registered with `viewLifecycleOwner`.

Predictive back needs to know before the gesture completes whether the app will intercept, so it can show either an in-app animation or the back-to-home preview. So callbacks must reflect state through `isEnabled` ahead of time. The old pattern of handling back and conditionally calling `super.onBackPressed()` or temporarily disabling and re-dispatching breaks the animation. Callbacks can also implement `handleOnBackStarted`, `handleOnBackProgressed` and `handleOnBackCancelled` to drive their own animation.

### Q10. OkHttp interceptors: how is the chain built, and what is the difference between application and network interceptors?

OkHttp builds a list: your application interceptors, then its own retry-and-follow-up, bridge (adds headers like `Content-Length` and handles gzip), cache and connect interceptors, then your network interceptors, then the call-server interceptor. Each interceptor receives a `Chain`, can modify the request, calls `chain.proceed()` to continue, and can modify the response on the way back. An application interceptor may short-circuit by returning its own response, or call `proceed()` again to retry (after closing the previous response). A network interceptor must call `proceed()` exactly once.

Application interceptors run once per call, see the request as the app built it, and see the final response even if it came from cache or after redirects. Network interceptors run once per network attempt, are skipped for cache hits, see redirects and retries individually, and see the request as sent on the wire, including headers OkHttp added. Logging that should reflect "what actually went over the network" belongs in network interceptors; adding auth headers to every logical call usually belongs in application interceptors, with token refresh in an `Authenticator`.

### Q11. What is the template method pattern? Where is it fine and where is it harmful on Android?

A base class defines an algorithm and calls abstract or open hooks for the steps that vary. `View.measure` is final and calls your `onMeasure`; `View.draw` calls `onDraw`; `CoroutineWorker` calls your `doWork`. That is fine and unavoidable: the framework owns the algorithm, and you fill in steps.

It is harmful as an app-level architecture tool: `BaseActivity` and `BaseFragment` chains that set up toolbars, analytics, loading dialogs and DI in `onCreate`. Every screen inherits all of it, order of `super` calls becomes significant, and you cannot combine two bases. Composition replaces it: lifecycle observers for lifecycle-bound behaviour, Kotlin delegation for shared implementations, and higher-order functions for shared algorithms.

### Q12. Kotlin's sealed classes and `when` versus the visitor pattern: which and when?

The visitor adds operations to a fixed hierarchy without editing the classes, using double dispatch. Sealed hierarchies with exhaustive `when` give the same benefit more directly: each operation is a function with a `when` over the subtypes, and the compiler tells you every `when` to update when a subtype is added. For your own closed domain models (discounts, UI states, events, AST nodes in a small DSL), sealed plus `when` is the right default.

The classic visitor still wins when the hierarchy is open or not yours, or when traversal itself is the service: Android Lint's `UElementHandler` and UAST visitors, KSP's `KSVisitor`, and compiler IR passes. There the framework does the walking and calls your `visitX` methods, and you choose which node types you care about.

### Q13. What is the mediator pattern? Give Android examples and a misuse.

A mediator centralises the interaction rules between a group of components, so they talk to it and not to each other. A screen ViewModel that combines address, shipping and payment sections is a mediator: sections report changes, the ViewModel applies the rules and publishes one state. A ViewModel scoped to a navigation graph shared by the screens of a flow is another. The Fragment Result API makes the `FragmentManager` a mediator for results between Fragments, and `MediatorLiveData` is named after the pattern.

The misuse is a global event bus: everything posts to a process-wide stream and anything can react. It looks decoupled, but the rules are now spread over every subscriber, ordering is implicit, and reasoning about "who reacts to this" needs a global search. A mediator should be scoped to the interaction it coordinates.

### Q14. How does Android implement the memento pattern for UI state? What are its limits?

The system asks components for an opaque snapshot and gives it back after recreation or process death: `onSaveInstanceState(Bundle)` for Activities and Fragments, `View.onSaveInstanceState()` returning a `Parcelable` for views with an id, `SavedStateHandle` for ViewModels, and `rememberSaveable` with a `Saver` in Compose. The component decides what goes in, and nobody else reads it, which is exactly the memento's encapsulation.

The limits: everything is parcelled and goes through Binder, so it must be small (the transaction buffer is about 1 MB shared across the process's in-flight transactions, and Android's guidance is to keep saved state far below that); views need unique ids; and only state that can be rebuilt from small inputs belongs there. Loaded data is reloaded from the repository, keyed by ids that were saved.

### Q15. You have a long chain of `if (feature A enabled) ... else if (B) ...` choosing how to render a promotion. Which patterns help?

First, identify what varies. If the variation is **which algorithm** renders or prices the promotion, that is strategy: define a `PromotionRenderer` interface, one implementation per variant, and choose it once (from remote config, through DI with a map multibinding keyed by variant). If the variation is **which handler accepts the case**, such as "a seasonal promo overrides a loyalty promo which overrides the default", that is a chain of responsibility: an ordered list of handlers, each returning a result or passing. If the decision depends on **where the user is in a flow**, it is a state machine.

The benefit is that each variant is testable alone and adding one does not touch the others. The risk is creating an abstraction for two cases that will never become three; with two simple branches, a `when` is fine.

### Q16. How would you design an offline outbox for user actions using these patterns?

Each user action that must reach the server becomes a **command**: a sealed `PendingAction` (like, comment, delete) serialised to a Room table with an id, payload, created time and attempt count. The UI applies the action optimistically to local state, which is the single source of truth. A WorkManager worker (itself a persisted command with network constraints and backoff) drains the outbox in order: for each action, call the API with the row's saved id as the idempotency key (the same key on every retry), delete the row on success, increment attempts and back off on transient failure, and mark it failed for permanent errors so the UI can show it.

The worker's per-action handling is a **strategy** keyed by action type. Observers of the outbox table (a Room `Flow`) show "sending" badges. A **state machine** per action (`Pending`, `Sending`, `Failed`, `Sent`) keeps retries and UI consistent.

> [!SENIOR]
> Call out ordering and conflicts: actions on the same entity must apply in order (one worker, or ordered per entity), the server must deduplicate by idempotency key because a request can succeed while the response is lost, and permanently failing actions need a user-visible path, not silent retries forever.

### Q17. A teammate proposes a `BaseViewModel` with abstract hooks for loading, errors and analytics. How do you respond?

I would ask which problem it solves, then usually propose composition. A base ViewModel is the template method pattern applied to app code. It tends to grow: loading state, error mapping, analytics, a `SingleLiveEvent`, permission helpers. Every ViewModel inherits all of it, abstract hooks force ViewModels to implement things they do not need, and testing a subclass means understanding the base.

Alternatives that give the same reuse: small helpers as extension functions (`viewModelScope.launchWithErrorHandling`), injected collaborators (`ErrorMapper`, `AnalyticsTracker`), Kotlin delegation for shared state holders (`class SearchViewModel(...) : ViewModel(), PagingDelegate by PagingDelegateImpl()`), and a shared `UiState` convention rather than a shared base class. If the team still wants a base, keep it tiny and free of abstract hooks.

### Q18. In a code review, how do you decide whether a pattern is justified?

I look for three things. Is there **actual variation now**, or only imagined future variation? A strategy with one implementation and no tests using a second one is ceremony. Does the pattern **match the change pattern**: if new payment methods arrive every quarter, a strategy or chain keyed by method makes those changes additive; if they never change, a `when` is clearer. And does it **match Kotlin**: a `Command` interface with one `execute()` and no undo is a lambda; a visitor over a sealed hierarchy you own is a `when`.

The comment I leave is concrete: "This interface has one implementation and the tests use the real class. Inline it; we can extract an interface when a second implementation exists." Patterns are vocabulary for explaining a design, not a checklist for adding classes.

## Problem solving

### Problem 1: Undo and redo for a text style editor, with a history limit

Design the undo and redo engine for a note editor where users apply styles (bold, italic, heading) to ranges and type text. Requirements: undo and redo for the last 50 edits, coalescing consecutive typing into one undo step, and state that survives process death for the current document (not for the history). Choose between command and memento and implement the core.

#### Solution

The document is immutable (`data class Doc(val text: String, val spans: List<StyleSpan>)`), so **memento** is the simplest correct choice: each history entry is a previous `Doc` reference. It keeps at most 50 old text strings alive and shares unchanged span lists, which is cheap for notes. Coalescing typing is a decision about **when** to push a snapshot.

```kotlin
data class StyleSpan(val start: Int, val end: Int, val style: Style)
enum class Style { Bold, Italic, Heading }
data class Doc(val text: String = "", val spans: List<StyleSpan> = emptyList())

class History(private val limit: Int = 50, private val clock: () -> Long) {
    private val undo = ArrayDeque<Doc>()
    private val redo = ArrayDeque<Doc>()
    private var lastTypingAt: Long? = null

    /** Records [before] as an undo point, unless this is continued typing. */
    fun record(before: Doc, isTyping: Boolean) {
        val now = clock()
        val last = lastTypingAt
        val coalesce = isTyping && last != null && now - last < 1_000 && undo.isNotEmpty()
        lastTypingAt = if (isTyping) now else null
        if (coalesce) return
        undo.addLast(before)
        if (undo.size > limit) undo.removeFirst()
        redo.clear()
    }

    // Both end the typing run: the next keystroke must record a new step and clear redo.
    fun undo(current: Doc): Doc? = undo.removeLastOrNull()?.also { redo.addLast(current); lastTypingAt = null }
    fun redo(current: Doc): Doc? = redo.removeLastOrNull()?.also { undo.addLast(current); lastTypingAt = null }
}

class EditorViewModel(
    private val savedState: SavedStateHandle,
    clock: () -> Long = System::currentTimeMillis,
) : ViewModel() {

    private val history = History(clock = clock)
    private val _doc = MutableStateFlow(restoreDoc())
    val doc: StateFlow<Doc> = _doc.asStateFlow()

    fun onTextChanged(newText: String) = edit(isTyping = true) { it.copy(text = newText) }

    fun onStyleApplied(start: Int, end: Int, style: Style) =
        edit(isTyping = false) { it.copy(spans = it.spans + StyleSpan(start, end, style)) }

    fun onUndo() { history.undo(_doc.value)?.let(::publish) }
    fun onRedo() { history.redo(_doc.value)?.let(::publish) }

    private inline fun edit(isTyping: Boolean, change: (Doc) -> Doc) {
        val before = _doc.value
        history.record(before, isTyping)
        publish(change(before))
    }

    private fun publish(doc: Doc) {
        _doc.value = doc
        // The current document only; the history is lost by design.
        savedState[KEY_TEXT] = doc.text
        savedState[KEY_SPANS] = doc.spans.flatMap { listOf(it.start, it.end, it.style.ordinal) }.toIntArray()
    }

    private fun restoreDoc() = Doc(
        text = savedState.get<String>(KEY_TEXT).orEmpty(),
        spans = savedState.get<IntArray>(KEY_SPANS)?.toList().orEmpty().chunked(3)
            .map { (start, end, style) -> StyleSpan(start, end, Style.entries[style]) },
    )

    private companion object {
        const val KEY_TEXT = "doc_text"
        const val KEY_SPANS = "doc_spans"
    }
}
```

Trade-offs to state: memento keeps one old text string per step, with no copying of unchanged parts; command would be better for very large documents or collaborative editing, where operations are what you sync. The history is deliberately not saved to `SavedStateHandle` (size limit); in production the document itself is persisted to Room on a debounce, and the saved state only holds the unsaved draft. A real editor must also shift span offsets when text is inserted or deleted before them; that belongs in `onTextChanged`. Each history operation is O(1); an edit costs the copy it makes.

### Problem 2: A deep link router as a chain of responsibility

Your app receives links for products, orders, promotions and a legacy URL format. Product links work for everyone, order links require sign-in, promotions may be disabled remotely, and legacy links must be rewritten. Today one 300-line `when` in the Activity handles all of it. Redesign it so each team can own its links.

#### Solution

Each handler decides whether it can handle a URI and either returns a destination or passes. The router walks the chain in priority order.

```kotlin
sealed interface RouteResult {
    data class Navigate(val destination: AppDestination) : RouteResult
    data class RequireSignIn(val then: AppDestination) : RouteResult
    data class Rewrite(val uri: Uri) : RouteResult
    data object NotHandled : RouteResult
}

fun interface LinkHandler {
    fun handle(uri: Uri): RouteResult
}

class LegacyLinkHandler : LinkHandler {
    override fun handle(uri: Uri): RouteResult =
        if (uri.path?.startsWith("/p.php") == true) {
            val id = uri.getQueryParameter("id") ?: return RouteResult.NotHandled
            RouteResult.Rewrite(Uri.parse("https://example.com/products/${Uri.encode(id)}"))
        } else RouteResult.NotHandled
}

class OrderLinkHandler(private val session: SessionState) : LinkHandler {
    override fun handle(uri: Uri): RouteResult {
        val segments = uri.pathSegments
        if (segments.size != 2 || segments[0] != "orders") return RouteResult.NotHandled
        val destination = AppDestination.OrderDetail(segments[1])
        return if (session.isSignedIn) RouteResult.Navigate(destination) else RouteResult.RequireSignIn(destination)
    }
}

class PromotionLinkHandler(private val flags: FeatureFlags) : LinkHandler {
    override fun handle(uri: Uri): RouteResult {
        if (uri.pathSegments.firstOrNull() != "promo" || !flags.isEnabled("promotions")) return RouteResult.NotHandled
        return RouteResult.Navigate(AppDestination.Promotion(uri.lastPathSegment.orEmpty()))
    }
}

class DeepLinkRouter(private val handlers: List<LinkHandler>, private val maxRewrites: Int = 3) {
    fun route(uri: Uri): AppDestination? = route(uri, rewritesLeft = maxRewrites)

    private fun route(uri: Uri, rewritesLeft: Int): AppDestination? {
        for (handler in handlers) {
            when (val result = handler.handle(uri)) {
                is RouteResult.Navigate -> return result.destination
                is RouteResult.RequireSignIn -> return AppDestination.SignIn(returnTo = result.then)
                is RouteResult.Rewrite -> return if (rewritesLeft > 0) route(result.uri, rewritesLeft - 1) else null
                RouteResult.NotHandled -> continue
            }
        }
        return null // caller falls back to the home screen
    }
}
```

Each team ships its handler in its feature module and contributes it to the router through DI (a multibinding with an explicit priority, or an ordered list assembled in the app module, since order matters). The rewrite limit prevents loops between handlers. Every handler is a pure function of a `Uri` and injected state, so it is unit-testable with Robolectric's `Uri` or by passing parsed segments. Cost is O(number of handlers) per link, which is negligible.

The design also clarifies security: handlers validate their own parameters, and `RequireSignIn` centralises the rule that protected destinations never open without a session.

### Problem 3: A file upload state machine with pause, resume and retry

An upload screen has `isUploading`, `isPaused`, `progress`, `error` and `retryCount` fields, and QA keeps finding impossible states (a progress bar and an error at the same time, "resume" shown after completion). Model it as a state machine and show how you test it.

#### Solution

```kotlin
sealed interface UploadState {
    data object Idle : UploadState
    data class Uploading(val fileId: String, val progress: Float, val retries: Int = 0) : UploadState
    data class Paused(val fileId: String, val progress: Float, val retries: Int = 0) : UploadState
    data class Failed(val fileId: String, val reason: String, val retries: Int) : UploadState
    data class Completed(val fileId: String, val url: String) : UploadState
}

sealed interface UploadEvent {
    data class Start(val fileId: String) : UploadEvent
    data class Progressed(val progress: Float) : UploadEvent
    data object Pause : UploadEvent
    data object Resume : UploadEvent
    data class Error(val reason: String) : UploadEvent
    data object Retry : UploadEvent
    data class Done(val url: String) : UploadEvent
}

const val MAX_RETRIES = 3

fun UploadState.on(event: UploadEvent): UploadState = when (this) {
    UploadState.Idle ->
        if (event is UploadEvent.Start) UploadState.Uploading(event.fileId, 0f) else this
    is UploadState.Uploading -> when (event) {
        is UploadEvent.Progressed -> copy(progress = event.progress.coerceIn(progress, 1f)) // never goes backwards
        UploadEvent.Pause -> UploadState.Paused(fileId, progress, retries)
        is UploadEvent.Error -> UploadState.Failed(fileId, event.reason, retries)
        is UploadEvent.Done -> UploadState.Completed(fileId, event.url)
        else -> this
    }
    is UploadState.Paused ->
        if (event == UploadEvent.Resume) UploadState.Uploading(fileId, progress, retries) else this
    is UploadState.Failed ->
        if (event == UploadEvent.Retry && retries < MAX_RETRIES) UploadState.Uploading(fileId, 0f, retries + 1)
        else this
    is UploadState.Completed -> this // terminal
}

// The UI renders from the state alone: no flag combinations to get wrong.
@Composable
fun UploadPanel(state: UploadState, onEvent: (UploadEvent) -> Unit) {
    when (state) {
        UploadState.Idle -> Text("Choose a file")
        is UploadState.Uploading -> Column {
            LinearProgressIndicator(progress = { state.progress })
            TextButton(onClick = { onEvent(UploadEvent.Pause) }) { Text("Pause") }
        }
        is UploadState.Paused -> TextButton(onClick = { onEvent(UploadEvent.Resume) }) { Text("Resume") }
        is UploadState.Failed -> Column {
            Text("Upload failed: ${state.reason}")
            if (state.retries < MAX_RETRIES) {
                TextButton(onClick = { onEvent(UploadEvent.Retry) }) { Text("Retry") }
            }
        }
        is UploadState.Completed -> Text("Uploaded")
    }
}
```

The retry count travels through `Uploading` and `Paused` into the next `Failed`, so the limit holds across attempts. Tests are plain JUnit, table-driven over (state, event, expected):

```kotlin
class UploadStateMachineTest {

    @Test
    fun `transitions follow the diagram`() {
        val cases = listOf(
            Triple(UploadState.Idle, UploadEvent.Start("f"), UploadState.Uploading("f", 0f)),
            Triple(UploadState.Uploading("f", 0.4f), UploadEvent.Pause, UploadState.Paused("f", 0.4f)),
            Triple(UploadState.Paused("f", 0.4f), UploadEvent.Resume, UploadState.Uploading("f", 0.4f)),
            Triple(UploadState.Uploading("f", 0.4f), UploadEvent.Progressed(0.2f), UploadState.Uploading("f", 0.4f)),
            Triple(UploadState.Failed("f", "timeout", 1), UploadEvent.Retry, UploadState.Uploading("f", 0f, retries = 2)),
            Triple(UploadState.Failed("f", "timeout", 3), UploadEvent.Retry, UploadState.Failed("f", "timeout", 3)),
            Triple(UploadState.Completed("f", "u"), UploadEvent.Start("g"), UploadState.Completed("f", "u")),
        )
        cases.forEach { (from, event, expected) ->
            assertEquals("$from + $event", expected, from.on(event))
        }
    }
}
```

The fix for QA's bugs is structural: "progress bar and error at once" is now unrepresentable, and "resume after completion" cannot be rendered because `Completed` has no resume branch. Side effects (starting the actual upload, cancelling it on pause) are performed by the ViewModel or a WorkManager worker reacting to state changes, keeping the transition function pure and O(1).

## Recap

- Behavioral patterns decide who decides and who reacts; Kotlin turns many of them into language features (function types, sealed `when`, `Flow`, `sequence`).
- Observer: adapt listeners once with `callbackFlow` and `awaitClose`, share with `stateIn(WhileSubscribed(5_000))`, collect with lifecycle awareness.
- Strategy: lambdas or enums with lambdas for one-function policies; interfaces for policies with dependencies. `LayoutManager`, `Arrangement` and `SharingStarted` are framework strategies.
- State: sealed states plus a pure transition function make illegal states unrepresentable and transitions testable.
- Command: lambdas for "run later"; full commands for undo, persistence and outboxes. `WorkRequest` and `PendingIntent` are commands with lifetimes beyond your process.
- Chain of responsibility: touch dispatch (consume `DOWN` to own the gesture, intercept on `MOVE`), OkHttp interceptors (application versus network), back callbacks (newest enabled wins; keep `isEnabled` in sync for predictive back).
- Template method is right for framework hooks (`onMeasure`, `doWork`); prefer composition over app-level base classes.
- Iterator: materialise cursor-backed sequences inside `use`; use `Flow` for asynchronous iteration.
- Mediator: a screen or flow-scoped ViewModel or the Fragment Result API, never a global event bus. Visitor: sealed `when` for your own types; real visitors in Lint and KSP.
- Memento: saved state is opaque, parcelled and small; save ids and input, reload data.
