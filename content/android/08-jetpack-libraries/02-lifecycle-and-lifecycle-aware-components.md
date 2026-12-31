---
title: Lifecycle & Lifecycle-Aware Components
summary: Lifecycle, LifecycleOwner and LifecycleRegistry internals, states versus events, observers, ProcessLifecycleOwner, LiveData semantics and its sticky-value trap, MediatorLiveData, LiveData versus Flow, lifecycle in Compose and how to write and test a lifecycle-aware component.
level: core
tags: [android, kotlin, jetpack, lifecycle, livedata, lifecycle-aware, processlifecycleowner, compose]
checked: 2026-12-23
---

## Overview

`androidx.lifecycle` turns the activity and fragment callbacks into an **observable object**. Instead of overriding `onStart` and `onStop` in every screen that uses a location tracker, the tracker observes a `Lifecycle` and starts and stops itself. The screen only says "here is my lifecycle".

The library has four parts you will be asked about:

- **`Lifecycle` and `LifecycleOwner`**: the observable state machine and anything that owns one (`ComponentActivity`, `Fragment`, a fragment's view, a `NavBackStackEntry`, `LifecycleService`, `ProcessLifecycleOwner`, a Compose scope created with `rememberLifecycleOwner`).
- **Observers**: `DefaultLifecycleObserver` and `LifecycleEventObserver`, the building blocks of lifecycle-aware components.
- **`LiveData`**: the original lifecycle-aware observable. New code uses `StateFlow`, but most large codebases still contain `LiveData` and interviewers still ask about its semantics, especially the sticky-value problem.
- **Lifecycle and coroutines/Compose**: `lifecycleScope`, `repeatOnLifecycle`, `collectAsStateWithLifecycle` and the `Lifecycle*Effect` composables.

Interviewers use this topic to check whether you understand **why** lifecycle awareness exists (leaks, crashes after `onSaveInstanceState`, wasted battery in the background), the difference between a state and an event, the exact ordering guarantees, and whether you can reason about `LiveData` bugs that still show up in production code.

> [!NOTE]
> Versions referenced on this page: Lifecycle 2.11.1 is the current stable line (November 2026), 2.12 is at release candidate. Lifecycle 2.10 raised `minSdk` to API 23. `lifecycle-common`, `lifecycle-runtime` and the ViewModel artifacts are Kotlin Multiplatform. The activity callbacks themselves are covered in the Android Fundamentals section; `repeatOnLifecycle` in depth is in Coroutines on Android; Compose effects in depth are in Side Effects & Effect Handlers.

## How it works under the hood

### States and events

A `Lifecycle` has five **states** and seven **events**. States are nodes of a graph, events are the edges between them. This is the single most useful picture to draw in an interview.

| State | Meaning | Activity equivalent |
| --- | --- | --- |
| `INITIALIZED` | Constructed, `onCreate` not finished yet | Constructor to `onCreate` |
| `CREATED` | Created, not visible | After `onCreate`, or after `onStop` |
| `STARTED` | Visible | After `onStart`, or after `onPause` |
| `RESUMED` | Visible and interactive (focused) | After `onResume` |
| `DESTROYED` | Terminal, no more events | Just before `onDestroy` |

Events are `ON_CREATE`, `ON_START`, `ON_RESUME`, `ON_PAUSE`, `ON_STOP`, `ON_DESTROY` and `ON_ANY` (matches all, only for event observers).

```mermaid
stateDiagram-v2
  INITIALIZED --> CREATED: ON_CREATE
  CREATED --> STARTED: ON_START
  STARTED --> RESUMED: ON_RESUME
  RESUMED --> STARTED: ON_PAUSE
  STARTED --> CREATED: ON_STOP
  CREATED --> DESTROYED: ON_DESTROY
```

Two consequences matter. First, there is **no `PAUSED` or `STOPPED` state**: after `ON_PAUSE` the lifecycle is back in `STARTED`, after `ON_STOP` it is back in `CREATED`. Second, states are **ordered** (`DESTROYED < INITIALIZED < CREATED < STARTED < RESUMED`), which is why the API is written in terms of `isAtLeast(STARTED)` rather than "is it started". The helpers `Lifecycle.Event.upTo(state)`, `downFrom(state)`, `upFrom(state)` and `downTo(state)` compute the event that crosses a boundary, and `event.targetState` gives the state an event leads to.

Since Lifecycle 2.9, `DESTROYED` is terminal: trying to move a `LifecycleRegistry` out of it throws `IllegalStateException`.

### `LifecycleOwner` and `LifecycleRegistry`

`LifecycleOwner` is a single-property interface: `val lifecycle: Lifecycle`. Almost every owner backs it with a `LifecycleRegistry`, the concrete implementation. Its important behaviour:

- **Observers are held in an ordered map** (`FastSafeIterableMap`) that tolerates adding and removing during iteration. Each entry wraps the observer with its own current state (`ObserverWithState`). Observers are adapted to `LifecycleEventObserver` once, when added.
- **Late observers catch up.** Adding an observer to a lifecycle that is already `RESUMED` immediately dispatches `ON_CREATE`, `ON_START` and `ON_RESUME` to it, in order, synchronously inside `addObserver`. Observers always see a legal sequence of events, never a jump.
- **Ordering invariant.** When moving up (towards `RESUMED`), observers are notified in the order they were added; when moving down, in reverse order. An observer added later never runs ahead of one added earlier, so a component that depends on another can register after it and rely on it being started first and stopped last.
- **Re-entrancy is handled.** If an observer adds another observer or triggers a new event while the registry is dispatching, the registry marks a new event as pending and re-runs its `sync()` loop instead of recursing.
- **The owner is held weakly.** The registry keeps a `WeakReference` to its owner, so a leaked registry (for example captured in a long-lived observer) does not by itself pin the activity.
- **Main thread only.** `addObserver`, `removeObserver` and state changes assert the main thread. `LifecycleRegistry.createUnsafe(owner)` skips the check for tests or single-threaded custom owners.

```mermaid
sequenceDiagram
  participant A as Activity
  participant R as LifecycleRegistry
  participant O1 as Observer1
  participant O2 as Observer2
  A->>R: handleLifecycleEvent ON_START
  R->>O1: onStart
  R->>O2: onStart
  A->>R: handleLifecycleEvent ON_STOP
  R->>O2: onStop
  R->>O1: onStop
```

### How an activity feeds its registry

`ComponentActivity` owns a `LifecycleRegistry`. Events reach it in two ways depending on the API level:

- On API 29 and above, it registers `Application.ActivityLifecycleCallbacks` on the activity itself and uses the `onActivityPost*` and `onActivityPre*` hooks.
- Below API 29, it injects an invisible `ReportFragment` whose own lifecycle callbacks report the events.

The documented timing guarantee is the same on both paths:

| Direction | Events | Dispatched |
| --- | --- | --- |
| Up | `ON_CREATE`, `ON_START`, `ON_RESUME` | **After** the owner's `onCreate`, `onStart`, `onResume` returns |
| Down | `ON_PAUSE`, `ON_STOP`, `ON_DESTROY` | **Before** the owner's `onPause`, `onStop`, `onDestroy` is called |

That symmetry means observers live strictly inside the window in which the owner is in that state: by the time an observer gets `ON_START`, the activity's own `onStart` has run; by the time the activity's `onStop` runs, observers have already stopped.

One more detail: `ComponentActivity.onSaveInstanceState` moves the registry to `CREATED` before saving. On the platform, `onSaveInstanceState` can run before `onStop` (it did before API 28), and moving to `CREATED` early stops lifecycle-aware components, including `LiveData` observers, from doing UI work such as fragment transactions after state has been saved.

### Fragments have two lifecycles

A `Fragment` is a `LifecycleOwner` whose lifecycle follows the fragment instance. Its view has a separate `viewLifecycleOwner`, created in `onCreateView` and destroyed in `onDestroyView`. When a fragment goes onto the back stack, its view is destroyed but the fragment stays `CREATED`. Anything that touches views must use `viewLifecycleOwner`; otherwise each return from the back stack adds a second observer while the old one still references destroyed views. The fragments topic covers this in depth; here it is the main reason the "owner" argument matters.

`NavBackStackEntry` is also a `LifecycleOwner`: in Navigation Compose its lifecycle is `RESUMED` only for the top destination, capped by the host's lifecycle, which is what scopes `collectAsStateWithLifecycle` per screen.

### Observers: three generations

| Style | How | Status |
| --- | --- | --- |
| `@OnLifecycleEvent` annotations on a `LifecycleObserver` | Reflection, or generated adapters from `lifecycle-compiler` | Deprecated since 2.4; `lifecycle-compiler` deprecated in 2.12 |
| `LifecycleEventObserver` | One `onStateChanged(source, event)` callback | Current; good for generic forwarding |
| `DefaultLifecycleObserver` | Default methods `onCreate(owner)` to `onDestroy(owner)` | Current; best for most components |

If a class implements both `DefaultLifecycleObserver` and `LifecycleEventObserver`, the `DefaultLifecycleObserver` methods are called first, then `onStateChanged`.

### `ProcessLifecycleOwner`

`ProcessLifecycleOwner.get()` (artifact `lifecycle-process`) gives a lifecycle for the **whole app process**, built from the activity lifecycles:

- `ON_CREATE` is dispatched once, when the process starts. `ON_DESTROY` is **never** dispatched, because there is no callback when a process is killed.
- `ON_START` and `ON_RESUME` are dispatched when the first activity moves through those events.
- `ON_PAUSE` and `ON_STOP` are dispatched **with a delay** (700 ms in the implementation, counted from the last activity's pause) after the last activity passes through them. The delay stops a configuration change, where one activity instance is destroyed and another created, from looking like "app went to background and came back".

It is initialised through App Startup (`ProcessLifecycleInitializer` inside `InitializationProvider`). If the team disables App Startup's provider in the manifest, `ProcessLifecycleOwner` silently stops working unless it is initialised manually with `AppInitializer`.

```mermaid
sequenceDiagram
  participant A1 as ActivityOld
  participant A2 as ActivityNew
  participant P as ProcessLifecycle
  A1->>P: last activity paused, start 700 ms timer
  A1->>P: last activity stopped
  A2->>P: activity resumed within 700 ms
  P->>P: cancel timer, no ON_PAUSE or ON_STOP sent
```

### `LiveData` internals

`LiveData<T>` holds one value and a version counter. Each observer is wrapped in an `ObserverWrapper` that remembers the last version it saw.

- **Active observers.** `observe(owner, observer)` wraps the observer in a `LifecycleBoundObserver`, which is itself a lifecycle observer. It is **active** when the owner is at least `STARTED`. Inactive observers receive nothing.
- **Delivery rule.** A value is delivered to an observer only if it is active and its last seen version is lower than the `LiveData` version. When an observer becomes active again (back from background), it receives the latest value if it missed one. Intermediate values are lost: `LiveData` is a state holder, not a stream.
- **Auto removal.** When the owner reaches `DESTROYED`, the wrapper removes itself. `observeForever` has no owner, is always active and must be removed manually.
- **`onActive` / `onInactive`.** Subclasses get `onActive()` when the number of active observers goes from 0 to 1 and `onInactive()` when it goes back to 0. This is how a `LiveData` wraps a sensor or a broadcast receiver and only listens while someone visible cares.
- **`setValue` vs `postValue`.** `setValue` must run on the main thread: it increments the version and dispatches synchronously. `postValue` can run on any thread: it stores the value in a pending field under a lock and posts one runnable to the main thread. If `postValue` is called again before that runnable runs, the pending value is **replaced**, so only the last one is delivered.
- **Stickiness.** A new observer starts at version -1. If the `LiveData` already has a value, the new observer receives it immediately on becoming active. That is correct for state and wrong for events.

```mermaid
flowchart TD
  S["setValue or postValue"] --> V["version + 1"]
  V --> D["dispatch to each observer"]
  D --> A{"observer active, owner at least STARTED"}
  A -->|"no"| W["wait, delivered later on activation"]
  A -->|"yes"| C{"lastVersion less than version"}
  C -->|"no"| X["skip"]
  C -->|"yes"| N["onChanged, lastVersion = version"]
```

### `MediatorLiveData` and transformations

`MediatorLiveData` observes other `LiveData` sources with `addSource(source) { value -> ... }` and only subscribes to them while it is itself active. The `map`, `switchMap` and `distinctUntilChanged` extension functions (formerly the `Transformations` class) are built on it. `switchMap` removes the previous inner source when the trigger changes, which is the `LiveData` equivalent of `flatMapLatest`.

The `liveData { }` builder (and `Flow.asLiveData()`) runs a coroutine while the `LiveData` is active. When it becomes inactive, it waits for a timeout (5 seconds by default) before cancelling the block, so a rotation does not restart the work. If the block was cancelled, it restarts on the next activation; if it completed, it does not.

### `LiveData` versus `Flow`

| Concern | `LiveData` | `StateFlow` / `Flow` |
| --- | --- | --- |
| Lifecycle awareness | Built in (`observe(owner)`) | Added by the collector (`repeatOnLifecycle`, `collectAsStateWithLifecycle`) |
| Threading | Main-thread delivery only | Any dispatcher; `flowOn` for upstream |
| Operators | `map`, `switchMap`, `distinctUntilChanged`, `MediatorLiveData` | Full operator set |
| Initial value | Optional, value can be "not set" | `StateFlow` always has one |
| Equal values | Delivered again on `setValue` | `StateFlow` skips equal values |
| Platform | Android only | Kotlin Multiplatform |
| Layers | Fine in UI, awkward below | Natural in repository and domain layers |

The Android guidance since 2021 has been: expose `Flow` from data and domain layers, `StateFlow` from the ViewModel, and collect with lifecycle awareness in the UI. `LiveData` remains supported and is not deprecated.

### Lifecycle and coroutines

The bridge APIs (covered in depth in Coroutines on Android):

- `lifecycleScope` (`lifecycle.coroutineScope`): a scope cancelled at `DESTROYED`, using `Dispatchers.Main.immediate`.
- `repeatOnLifecycle(STARTED) { }`: suspends the caller; launches the block each time the lifecycle reaches `STARTED`, cancels it when it drops below. This replaced the deprecated `launchWhenStarted`, which only **paused** the coroutine and kept upstream flows producing in the background.
- `withStarted { }`, `withResumed { }`, `withCreated { }`: suspend until the state is reached, then run a **non-suspending** block. Useful for "do this once, when visible", such as a fragment transaction.
- `lifecycle.currentStateFlow` (a `StateFlow<Lifecycle.State>`) and `lifecycle.eventFlow` (a `Flow<Lifecycle.Event>` that completes at `DESTROYED` since 2.9).

### Lifecycle in Compose

Compose code reads the nearest owner from `LocalLifecycleOwner` (now in `androidx.lifecycle.compose`; the old `androidx.compose.ui.platform` one is deprecated). The tools built on it:

- `collectAsStateWithLifecycle()`: collects a `Flow` only while the lifecycle is at least `STARTED` (configurable), using `repeatOnLifecycle` internally.
- `LifecycleEventEffect(event) { }`: runs a block when one event happens. Good for analytics on `ON_RESUME`.
- `LifecycleStartEffect(keys) { ...; onStopOrDispose { } }` and `LifecycleResumeEffect(keys) { ...; onPauseOrDispose { } }`: paired start/stop logic that also cleans up if the composable leaves composition while still started.
- `lifecycle.currentStateAsState()`: the current state as Compose `State`.
- `rememberLifecycleOwner(maxLifecycle = ..., parent = ...)` (Lifecycle 2.10): creates a child lifecycle capped at a maximum state, for example to keep off-screen pager pages at `STARTED` while only the visible page is `RESUMED`. Provide it with `CompositionLocalProvider(LocalLifecycleOwner provides owner)`.

Views find their owner through `findViewTreeLifecycleOwner()`. `ComponentActivity.setContentView` sets the view tree owners for you; a `ComposeView` added to a window you created yourself (an overlay from a service, a custom dialog window) needs them set manually or it throws on first composition.

## Code examples

### A lifecycle-aware component with `DefaultLifecycleObserver`

A component that owns a platform listener and manages it from the lifecycle. The screen adds one line.

```kotlin
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Listens to the light sensor only while its owner is visible.
 * Start in onStart and stop in onStop: the mirror-callback rule.
 */
class AmbientLightMonitor(
    private val sensorManager: SensorManager,
) : DefaultLifecycleObserver, SensorEventListener {

    private val _lux = MutableStateFlow<Float?>(null)
    val lux: StateFlow<Float?> = _lux.asStateFlow()

    private val sensor: Sensor? = sensorManager.getDefaultSensor(Sensor.TYPE_LIGHT)

    override fun onStart(owner: LifecycleOwner) {
        sensor?.let {
            sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL)
        }
    }

    override fun onStop(owner: LifecycleOwner) {
        sensorManager.unregisterListener(this)
    }

    override fun onSensorChanged(event: SensorEvent) {
        _lux.value = event.values.firstOrNull()
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
}

// In an Activity or Fragment (use viewLifecycleOwner in a Fragment if it drives views):
// lifecycle.addObserver(AmbientLightMonitor(getSystemService(SensorManager::class.java)))
```

The component never sees the activity, so it cannot leak it, and it cannot forget to unregister because the start and stop code sit next to each other.

### Observing raw events and the catch-up behaviour

```kotlin
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver

val logger = LifecycleEventObserver { source, event ->
    // source is the LifecycleOwner; event.targetState is the state after the event
    println("${source::class.simpleName}: $event -> ${event.targetState}")
}

// Added while the activity is RESUMED: prints ON_CREATE, ON_START, ON_RESUME
// immediately and synchronously, in that order.
lifecycle.addObserver(logger)

// Helpers for code that reasons about boundaries
check(Lifecycle.Event.upTo(Lifecycle.State.STARTED) == Lifecycle.Event.ON_START)
check(Lifecycle.Event.downFrom(Lifecycle.State.STARTED) == Lifecycle.Event.ON_STOP)
```

### App foreground and background with `ProcessLifecycleOwner`

```kotlin
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Single source of truth for "is any of our UI visible". */
class AppVisibility : DefaultLifecycleObserver {
    private val _isForeground = MutableStateFlow(false)
    val isForeground: StateFlow<Boolean> = _isForeground.asStateFlow()

    fun install() {
        // Must be called on the main thread, typically from Application.onCreate
        ProcessLifecycleOwner.get().lifecycle.addObserver(this)
    }

    override fun onStart(owner: LifecycleOwner) { _isForeground.value = true }

    // Arrives about 700 ms after the last activity pauses; a normal rotation is faster than that
    override fun onStop(owner: LifecycleOwner) { _isForeground.value = false }
}
```

Uses: pause polling or a WebSocket in the background, refresh a token on return, lock the app after inactivity, decide whether to show an in-app banner or a system notification for a push. Do not use it as a "process is dying" hook: there is no `ON_DESTROY`.

### A custom `LifecycleOwner` for a `ComposeView` in an overlay window

A `ComposeView` attached to a `WindowManager` window from a service has no activity above it, so no view tree owners. You provide them.

```kotlin
import android.view.View
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.savedstate.SavedStateRegistry
import androidx.savedstate.SavedStateRegistryController
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner

/** Owner for a floating window's content. Drive it from the service. */
class OverlayOwner : SavedStateRegistryOwner {
    private val registry = LifecycleRegistry(this)
    private val savedStateController = SavedStateRegistryController.create(this)

    override val lifecycle: Lifecycle get() = registry
    override val savedStateRegistry: SavedStateRegistry
        get() = savedStateController.savedStateRegistry

    fun attachTo(view: View) {
        // Attach and restore while still INITIALIZED, then create.
        savedStateController.performAttach()
        savedStateController.performRestore(null)
        registry.handleLifecycleEvent(Lifecycle.Event.ON_CREATE)
        view.setViewTreeLifecycleOwner(this)
        view.setViewTreeSavedStateRegistryOwner(this)
    }

    fun onShown() { registry.currentState = Lifecycle.State.RESUMED }   // dispatches ON_START, ON_RESUME
    fun onHidden() { registry.currentState = Lifecycle.State.CREATED }  // dispatches ON_PAUSE, ON_STOP
    fun onRemoved() { registry.currentState = Lifecycle.State.DESTROYED }
}
```

Setting `currentState` makes the registry dispatch every intermediate event, so observers still see a legal sequence. Without these owners, `ComposeView` throws "ViewTreeLifecycleOwner not found" on attach. For a plain service, `LifecycleService` (artifact `lifecycle-service`) already implements the lifecycle part.

### `LiveData`: a sensor-backed `LiveData`, `MediatorLiveData` and `switchMap`

Legacy code you will be asked to read or extend:

```kotlin
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import androidx.lifecycle.LiveData
import androidx.lifecycle.MediatorLiveData
import androidx.lifecycle.MutableLiveData
import androidx.lifecycle.ViewModel
import androidx.lifecycle.switchMap

/** Registers the callback only while at least one observer is STARTED. */
class ConnectivityLiveData(context: Context) : LiveData<Boolean>() {
    private val cm = context.getSystemService(ConnectivityManager::class.java)
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = postValue(true)  // not the main thread
        override fun onLost(network: Network) = postValue(false)
    }

    override fun onActive() {
        value = cm.activeNetwork != null   // with no network, no callback fires at registration
        cm.registerDefaultNetworkCallback(callback)
    }
    override fun onInactive() { cm.unregisterNetworkCallback(callback) }
}

class SearchViewModel(private val repo: SearchRepository) : ViewModel() {
    private val query = MutableLiveData("")

    // switchMap drops the previous source when the query changes (like flatMapLatest)
    val results: LiveData<List<Item>> = query.switchMap { q -> repo.search(q) }

    // Combine two sources: MediatorLiveData only observes them while it is active
    val showEmptyState = MediatorLiveData<Boolean>().apply {
        fun update() { value = query.value.orEmpty().isNotBlank() && results.value?.isEmpty() == true }
        addSource(query) { update() }
        addSource(results) { update() }
    }

    fun onQueryChanged(q: String) { query.value = q }
}

interface SearchRepository { fun search(query: String): LiveData<List<Item>> }
data class Item(val id: Long, val title: String)
```

Note the use of `postValue` in the callback, which runs on a background thread of `ConnectivityManager`, and that two quick `postValue` calls may deliver only the second, which is fine for connectivity state.

### Migrating a `LiveData` screen to `StateFlow` without a big bang

```kotlin
import androidx.lifecycle.LiveData
import androidx.lifecycle.ViewModel
import androidx.lifecycle.asFlow
import androidx.lifecycle.asLiveData
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

class ProfileViewModel(
    legacyUser: LiveData<User>,           // old repository still returns LiveData
    settingsRepository: SettingsRepository, // new repository returns Flow
) : ViewModel() {

    val uiState: StateFlow<ProfileUiState> =
        combine(legacyUser.asFlow(), settingsRepository.settings) { user, settings ->
            ProfileUiState(name = user.name, darkMode = settings.darkMode)
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ProfileUiState())

    // Bridge for an old Fragment that still observes LiveData; delete when it moves.
    val uiStateLiveData: LiveData<ProfileUiState> = uiState.asLiveData()
}

data class User(val name: String)
data class Settings(val darkMode: Boolean)
interface SettingsRepository { val settings: kotlinx.coroutines.flow.Flow<Settings> }
data class ProfileUiState(val name: String = "", val darkMode: Boolean = false)
```

`asFlow()` collects the `LiveData` on the main thread; `asLiveData()` uses the `liveData {}` builder with its 5 second timeout. The bridges let the data layer migrate first and screens migrate one at a time.

### Lifecycle in Compose

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Composable
fun PlayerScreen(viewModel: PlayerViewModel, player: VideoPlayer, analytics: Analytics) {
    // Collects only while the screen's lifecycle is at least STARTED
    val state by viewModel.uiState.collectAsStateWithLifecycle()

    // Paired start and stop, keyed on the player instance
    LifecycleStartEffect(player) {
        player.play()
        onStopOrDispose { player.pause() }   // runs on ON_STOP or when leaving composition
    }

    // One-shot on every resume
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        analytics.screenViewed("player")
    }

    PlayerContent(state)
}
```

`onStopOrDispose` is the important detail: a plain `DisposableEffect` only cleans up when the composable leaves composition, which does not happen when the app goes to the background.

### Testing a lifecycle-aware component

`lifecycle-runtime-testing` provides `TestLifecycleOwner`, which lets a plain JVM test drive the states.

```kotlin
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.testing.TestLifecycleOwner
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

class PollerTest {
    private val fakeApi = FakeApi()

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `polls only while started`() = runTest {
        val owner = TestLifecycleOwner(
            initialState = Lifecycle.State.CREATED,
            coroutineDispatcher = UnconfinedTestDispatcher(testScheduler),
        )
        val poller = Poller(fakeApi)
        owner.lifecycle.addObserver(poller)

        owner.currentState = Lifecycle.State.STARTED   // dispatches ON_START
        assertEquals(1, fakeApi.startCalls)

        owner.currentState = Lifecycle.State.CREATED   // dispatches ON_STOP
        assertEquals(1, fakeApi.stopCalls)
    }
}
```

`Poller` and `FakeApi` stand for the component under test and a fake that counts calls. The point is that the component is tested without Robolectric or an emulator, which is one of the main arguments for extracting logic out of activity callbacks.

## Pitfalls and interview traps

> [!TRAP]
> **"There is a `PAUSED` and a `STOPPED` state."** There are only five states. After `ON_PAUSE` the lifecycle is `STARTED` again, after `ON_STOP` it is `CREATED`. Code that checks `currentState == RESUMED` to mean "visible" is wrong in multi-window and PiP; use `isAtLeast(STARTED)` for visibility.

> [!TRAP]
> **"Observers added late miss the events that already happened."** The registry replays the missing up-events synchronously inside `addObserver`. A component added in `onResume` still receives `onCreate`, `onStart` and `onResume`, in order, before `addObserver` returns.

> [!TRAP]
> **"`ProcessLifecycleOwner` tells me when the process is killed."** It never sends `ON_DESTROY`. It tells you when the app's UI becomes visible or invisible, with a 700 ms delay on the way down. For "the process died" there is no callback; you learn about it on the next start through `ApplicationExitInfo`.

> [!TRAP]
> **"`LiveData` delivers every value I set."** It delivers the latest value to active observers. Values set while an observer is in the background are collapsed into one, and two `postValue` calls before the main thread runs deliver only the second. Use a `Flow` or `Channel` if every item matters.

> [!TRAP]
> **"`observe(this)` in a fragment is fine."** In `onViewCreated`, `this` is the fragment, whose lifecycle outlives the view. Every return from the back stack adds a new observer and the old ones keep touching a destroyed binding. Use `viewLifecycleOwner`; the `FragmentLiveDataObserve` lint check flags this.

> [!TRAP]
> **"A `SingleLiveEvent` fixes the sticky event problem."** It only works with one observer, and if several events are set while no observer is active, only the last one is delivered. The robust fixes are modelling the event as state that the UI consumes and clears, or a buffered `Channel` exposed with `receiveAsFlow` and collected with lifecycle awareness.

> [!TRAP]
> **"`launchWhenStarted` and `repeatOnLifecycle` are the same."** `launchWhenStarted` suspended the coroutine below `STARTED` but kept it alive, so an upstream `callbackFlow` kept running and buffering in the background. `repeatOnLifecycle` cancels the block and starts it again. The `launchWhenX` family is deprecated.

> [!TRAP]
> **"`DisposableEffect` stops my camera when the app goes to background."** `onDispose` only runs when the composable leaves composition. Going to the background stops the lifecycle but keeps the composition. Use `LifecycleStartEffect` or `LifecycleResumeEffect` for anything tied to visibility.

> [!WARNING]
> Calling `lifecycle.addObserver` from a background thread throws `IllegalStateException` ("Method addObserver must be called on the main thread"). This often surfaces when a DI module eagerly constructs a lifecycle-aware singleton on a background initialiser.

> [!WARNING]
> Disabling App Startup's `InitializationProvider` with `tools:node="remove"` to speed up startup also disables `ProcessLifecycleInitializer`. Foreground detection then silently never fires. Remove only the specific initialiser's `meta-data`, or initialise `ProcessLifecycleInitializer` manually.

> [!WARNING]
> `observeForever` from a repository or singleton without a matching `removeObserver` is a leak and a correctness bug: the observer keeps the `LiveData` active forever, so `onInactive` never runs and the underlying listener is never released.

## Interview questions

### Q1. What problem does the Lifecycle library solve?

It turns activity and fragment callbacks into an observable state machine so that components manage themselves. Before it, every screen that used a location client, a player or a sensor had to remember to start it in `onStart` and stop it in `onStop`, and forgetting one side caused leaks, battery drain or crashes after `onSaveInstanceState`.

With `Lifecycle`, the component implements `DefaultLifecycleObserver`, the screen calls `lifecycle.addObserver(component)` once, and acquire and release live in the same class. That also makes the component testable on the JVM with `TestLifecycleOwner`. The same abstraction is reused everywhere: fragments, fragment views, navigation entries, services, the whole process and Compose scopes, so a component written once works in all of them.

### Q2. What is the difference between a lifecycle state and a lifecycle event?

States are where the owner is: `INITIALIZED`, `CREATED`, `STARTED`, `RESUMED`, `DESTROYED`. Events are the transitions: `ON_CREATE`, `ON_START`, `ON_RESUME`, `ON_PAUSE`, `ON_STOP`, `ON_DESTROY`. There are no paused or stopped states: `ON_PAUSE` takes you from `RESUMED` back to `STARTED`, `ON_STOP` from `STARTED` back to `CREATED`.

States are ordered, which is why APIs ask "at least" questions: `isAtLeast(STARTED)` means visible, `repeatOnLifecycle(STARTED)` means "while visible". Use events when you need to react once to a moment (log a screen view on `ON_RESUME`), and states when you need a condition (collect while at least `STARTED`).

```kotlin
val visible = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
```

### Q3. `DefaultLifecycleObserver`, `LifecycleEventObserver` or `@OnLifecycleEvent`?

`DefaultLifecycleObserver` for almost everything: typed callbacks with the owner as a parameter, no reflection. `LifecycleEventObserver` when you want one callback for all events, for example to forward events to another system or to log them. `@OnLifecycleEvent` is deprecated: it used reflection or a code-generating annotation processor (`lifecycle-compiler`, itself deprecated in 2.12), which cost build time and startup.

If a class implements both interfaces, the `DefaultLifecycleObserver` method runs first, then `onStateChanged`.

### Q4. You add an observer to an activity that is already resumed. What does it receive?

`ON_CREATE`, `ON_START` and `ON_RESUME`, synchronously and in order, before `addObserver` returns. `LifecycleRegistry` computes a target state for the new observer and dispatches the up-events needed to reach it. The target is capped so that a new observer is never ahead of observers added earlier, which keeps the ordering invariant: on the way up observers are notified in insertion order, on the way down in reverse.

The practical consequence: a component can be added at any time and still see a consistent sequence, and if component B depends on A, adding B after A guarantees A starts first and stops last.

### Q5. When is an observer's `onStart` called relative to the activity's own `onStart`?

After it. Up-events (`ON_CREATE`, `ON_START`, `ON_RESUME`) are dispatched after the owner's callback returns; down-events (`ON_PAUSE`, `ON_STOP`, `ON_DESTROY`) are dispatched before the owner's callback is called. So observers live strictly inside the window in which the owner is in that state.

On API 29+ `ComponentActivity` gets these hooks from `ActivityLifecycleCallbacks` registered on itself (`onActivityPostStarted`, `onActivityPreStopped` and so on); on older versions an invisible `ReportFragment` provides them. That is why the ordering is the same on all API levels.

> [!SENIOR]
> Add the `onSaveInstanceState` detail: `ComponentActivity` moves its registry to `CREATED` before saving state. On older platforms that ran before `onStop`, so lifecycle-aware components and `LiveData` observers stop before any fragment transaction could be attempted after the state is saved, which is the classic `IllegalStateException`.

### Q6. Why does a fragment have two lifecycles, and which one do you observe with?

The fragment instance can outlive its view: on the back stack, the view is destroyed (`onDestroyView`) but the fragment stays `CREATED`. So `Fragment.lifecycle` follows the instance and `viewLifecycleOwner.lifecycle` follows the view, from `onCreateView` to `onDestroyView`.

Anything that updates views, observes `LiveData` for the UI or collects flows into views uses `viewLifecycleOwner`. Using the fragment itself adds a duplicate observer each time the view is recreated, and the old observers reference a dead binding, which is both a leak and a source of crashes. Work that belongs to the fragment and not its view, such as registering an activity result launcher, uses the fragment lifecycle.

### Q7. How does `ProcessLifecycleOwner` work, and why is there a delay?

It aggregates activity lifecycles into one process lifecycle. `ON_CREATE` is sent once at process start. `ON_START` and `ON_RESUME` are sent when the first activity passes through them. `ON_PAUSE` and `ON_STOP` are sent about 700 ms after the last activity pauses, and cancelled if an activity resumes within that window. `ON_DESTROY` is never sent.

The delay exists for configuration changes and activity transitions: during a rotation the old activity stops before the new one starts, and without the delay the app would report background then foreground in a few milliseconds, triggering session ends, socket disconnects and token refreshes. It is initialised by App Startup, so disabling App Startup's provider disables it.

```kotlin
ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
    override fun onStop(owner: LifecycleOwner) { socket.disconnectAfterGracePeriod() }
    override fun onStart(owner: LifecycleOwner) { socket.connect() }
})
```

### Q8. Explain `LiveData` semantics in one minute.

`LiveData` holds one value and notifies observers on the main thread. It is lifecycle-aware: an observer registered with `observe(owner, ...)` is active only while the owner is at least `STARTED`, gets the latest value when it becomes active, and is removed automatically at `DESTROYED`. Internally there is a version counter; each observer remembers the last version it saw, and delivery happens only to active observers that are behind.

Consequences: values set in the background are collapsed into the latest one (it is a state holder, not an event stream), a new observer immediately receives the current value (stickiness), and `onActive`/`onInactive` let a subclass connect to a data source only while someone visible is observing.

### Q9. What is the difference between `setValue` and `postValue`? What happens if you call `postValue` twice quickly?

`setValue` must be called on the main thread; it bumps the version and dispatches synchronously before returning. `postValue` can be called from any thread; it stores the value as pending under a lock and posts a single runnable to the main thread that calls `setValue` with whatever is pending at that moment.

If `postValue(a)` and `postValue(b)` happen before the runnable runs, only `b` is delivered. And `postValue(a)` followed by `setValue(b)` on the main thread can deliver `b` and then `a`, because the posted runnable runs later. So `postValue` is fine for state where only the latest matters and wrong for counting or event delivery.

```kotlin
liveData.postValue(1)
liveData.postValue(2)
// Observers see 2 only (if no main-thread frame ran in between)
```

### Q10. What is the "sticky event" problem with `LiveData`, and how do you solve it?

If a ViewModel exposes `LiveData<String>` for "show this snackbar", every **new** observer gets the current value: after rotation, and each time a fragment's view is recreated on return from another screen. The snackbar shows again. (An observer that only went to the background and came back does not get a value it has already seen.) Navigation events re-navigate, which is worse.

Historical fixes were the `Event<T>` wrapper with a `hasBeenHandled` flag and `SingleLiveEvent`. Both are fragile: the wrapper is per-value bookkeeping in the UI, `SingleLiveEvent` supports one observer and can drop events. Current guidance is to model it as UI state that the UI consumes and then tells the ViewModel it has handled (`userMessageShown(id)`), or, for fire-and-forget navigation, a buffered `Channel` exposed as `receiveAsFlow()` and collected with `repeatOnLifecycle`.

> [!SENIOR]
> Say why state is preferred: it survives process death through `SavedStateHandle`, it is testable as a plain value, and the UI cannot miss it because it stays until acknowledged. A channel can still lose an event if it is sent while the collector is cancelled at exactly the wrong moment; collecting on `Dispatchers.Main.immediate` narrows that window.

### Q11. What are `MediatorLiveData` and `switchMap` for?

`MediatorLiveData` combines several sources: `addSource(source) { ... }` registers a callback that runs when the source changes, and it only observes its sources while it is active itself, so lifecycle awareness propagates. `map` and `switchMap` are built on it. `switchMap` is the important one: when the trigger changes, it removes the old inner `LiveData` and observes the new one, so results from an old query cannot overwrite results from a new one. It is the `LiveData` version of `flatMapLatest`.

The typical shape is `query.switchMap { repo.search(it) }`. The Flow equivalent is `query.flatMapLatest { repo.search(it) }`, with `debounce` and `distinctUntilChanged` that `LiveData` only partly offers.

### Q12. `LiveData` or `StateFlow` in 2026?

For new code, `StateFlow` in the ViewModel and `Flow` below it. Reasons: Flow works in every layer and in Kotlin Multiplatform, it has a full operator set, it is not tied to the main thread, `StateFlow` always has a value and skips equal ones, and `collectAsStateWithLifecycle` integrates with Compose. `LiveData` is not deprecated and remains a fine choice in an existing View-based screen.

The one thing you must add when moving to Flow is lifecycle-aware collection: `LiveData.observe` gave it for free, a bare `lifecycleScope.launch { flow.collect {} }` does not. In Views that means `repeatOnLifecycle(STARTED)`; in Compose, `collectAsStateWithLifecycle`.

| Moving from | To | Watch out for |
| --- | --- | --- |
| `MutableLiveData` in ViewModel | `MutableStateFlow` | Needs an initial value |
| `observe(viewLifecycleOwner)` | `repeatOnLifecycle(STARTED)` | Use `viewLifecycleOwner.lifecycleScope` |
| `switchMap` | `flatMapLatest` | Opt-in, add `distinctUntilChanged` |
| `liveData {}` builder | `stateIn(WhileSubscribed(5_000))` | Same 5 second grace idea |

### Q13. Why was `launchWhenStarted` deprecated?

Because it paused the coroutine instead of cancelling it. Below `STARTED` the coroutine was suspended at its next suspension point, but everything it had started stayed alive: an upstream `callbackFlow` kept a location listener registered and buffered updates in the background, wasting battery and sometimes delivering a burst of stale values on return.

`repeatOnLifecycle(STARTED) { ... }` cancels the block when the lifecycle drops below `STARTED` and relaunches it when it comes back, so upstream producers are cancelled too. For one-shot "do X once the screen is started" there are `withStarted { }` and friends, which run a non-suspending block once the state is reached.

### Q14. How does lifecycle work in Compose?

Composition has its own lifetime (enter and leave composition) which is not the activity lifecycle. A composable can be on screen in a backgrounded app. To react to the hosting lifecycle, Compose reads `LocalLifecycleOwner.current`, which is the activity, the fragment's view or the `NavBackStackEntry` in Navigation Compose.

On top of that: `collectAsStateWithLifecycle()` collects only while at least `STARTED`; `LifecycleStartEffect` and `LifecycleResumeEffect` pair start/stop logic with cleanup on stop or on dispose; `LifecycleEventEffect` reacts to one event; `currentStateAsState()` exposes the state. Since Lifecycle 2.10, `rememberLifecycleOwner` creates a child lifecycle capped at a max state, for example to keep off-screen pager pages from being `RESUMED`.

> [!SENIOR]
> Point out the bug this prevents: a `DisposableEffect` that starts a camera preview cleans up only on dispose, so the camera stays open when the user presses home. `LifecycleStartEffect` with `onStopOrDispose` handles both paths in one place.

### Q15. Design a lifecycle-aware component. What makes it good?

It implements `DefaultLifecycleObserver`, acquires in one callback and releases in its mirror (`onStart`/`onStop`, `onResume`/`onPause`), never holds the owner or a context beyond what it needs, and exposes results as a `StateFlow` or callback rather than poking views. It is idempotent: a second `onStart` without an `onStop` must not double-register. It works with any owner, so it can be used from an activity, a fragment's view, a navigation entry or Compose via `LocalLifecycleOwner`.

Prefer `onStart`/`onStop` over `onResume`/`onPause` for anything visual because of multi-window, where a visible activity can be paused. And make it testable: inject the platform service so a fake can count registrations, and drive it with `TestLifecycleOwner`.

### Q16. When would you implement your own `LifecycleOwner`?

When you host UI or lifecycle-aware components somewhere that has no owner: a `ComposeView` in a `WindowManager` overlay from a service, a custom window, a page inside a custom pager where only the current page should be resumed, or an SDK component that runs its own screens. You create a `LifecycleRegistry(this)`, drive it with `handleLifecycleEvent` or by setting `currentState` (which dispatches the intermediate events), and, for Compose, also provide a `SavedStateRegistryOwner` and set both as view tree owners.

For services there is already `LifecycleService`. Inside Compose, `rememberLifecycleOwner` now covers the pager case without a custom class.

### Q17. How do you test code that depends on lifecycle?

Move logic out of the activity into observers and ViewModels, then drive them with `TestLifecycleOwner` from `lifecycle-runtime-testing` on the JVM: set `currentState` and assert what the component did. Pass a test dispatcher to `TestLifecycleOwner` because it changes state on its dispatcher. For `LiveData`, use `InstantTaskExecutorRule` (from `androidx.arch.core:core-testing`) so `postValue` runs synchronously, or convert to Flow and use Turbine. For real activities, `ActivityScenario.moveToState(Lifecycle.State.CREATED)` and `recreate()` cover background and configuration change paths.

### Q18. The app must disconnect a WebSocket when it goes to background and reconnect when it returns. How do you build it?

I would make connection management a process-level component observing `ProcessLifecycleOwner`: connect on `ON_START`, schedule a disconnect on `ON_STOP`. The built-in 700 ms delay already absorbs rotations; I would add a short grace period (say 10 to 30 seconds, product decision) so quick app switches do not reconnect, cancelled on the next `ON_START`. The connection state is exposed as a `StateFlow` that screens collect.

Trade-offs to mention: messages that arrive while disconnected come through push (FCM) instead, so the server must not rely on the socket for delivery; on return the client fetches missed messages with a cursor; and on Android 17, apps get stricter memory limits in the background, so holding sockets and buffers in background is doubly wasteful.

> [!SENIOR]
> Tie it to observability: log connect and disconnect with the reason (foreground, background, network), because "socket flaps" is a common battery complaint and you want to see it in metrics, not guess.

### Q19. A team wants to delete all `LiveData`. How would you plan it?

First decide whether it is worth it: `LiveData` is supported, so the business case is consistency, Kotlin Multiplatform sharing and fewer bridging bugs, not deprecation. If yes, migrate bottom-up: repositories and use cases return `Flow` first (with `asLiveData()` at the ViewModel boundary for untouched screens), then each ViewModel moves to `StateFlow` with `stateIn(WhileSubscribed(5_000))`, then the UI switches to `repeatOnLifecycle` or `collectAsStateWithLifecycle`. Each step is shippable on its own.

Guardrails: a lint rule or Detekt rule banning new `MutableLiveData`, a migration checklist that includes "event-like `LiveData` becomes state or a channel", and tests that cover rotation and back-stack return because that is where `LiveData`'s implicit behaviour (stickiness, lifecycle awareness) used to hide bugs.

## Problem solving

### Problem 1: Session timeout lock

The product wants a banking-style lock: if the app has been in the background for more than 2 minutes, show the PIN screen when it returns. Rotations, the camera intent and the system share sheet must not lock the app. Implement the core logic so it can be unit tested.

#### Solution

Use `ProcessLifecycleOwner` for "app visible or not" (it ignores rotations and activity-to-activity transitions thanks to its 700 ms delay), and an injected clock so the rule is testable.

```kotlin
import android.os.SystemClock
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlin.time.AbstractLongTimeSource
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.DurationUnit
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/** Keeps counting in deep sleep. TimeSource.Monotonic uses System.nanoTime(), which stops there. */
object SleepAwareTimeSource : AbstractLongTimeSource(DurationUnit.NANOSECONDS) {
    override fun read(): Long = SystemClock.elapsedRealtimeNanos()
}

class SessionLock(
    private val timeout: Duration = 2.minutes,
    private val timeSource: TimeSource = SleepAwareTimeSource,
) : DefaultLifecycleObserver {

    private var backgroundMark: TimeMark? = null

    private val _locked = MutableStateFlow(true)  // locked on cold start
    val locked: StateFlow<Boolean> = _locked.asStateFlow()

    override fun onStop(owner: LifecycleOwner) {
        backgroundMark = timeSource.markNow()
    }

    override fun onStart(owner: LifecycleOwner) {
        val mark = backgroundMark ?: return
        if (mark.elapsedNow() >= timeout) _locked.value = true
        backgroundMark = null
    }

    fun unlock() { _locked.value = false }
}
```

Test it with `TestTimeSource` and `TestLifecycleOwner`:

```kotlin
@Test
fun `locks after two minutes in background`() {
    val time = TestTimeSource()
    val lock = SessionLock(timeSource = time).apply { unlock() }
    val owner = TestLifecycleOwner(Lifecycle.State.RESUMED, UnconfinedTestDispatcher())
    owner.lifecycle.addObserver(lock)

    owner.currentState = Lifecycle.State.CREATED   // background
    time += 3.minutes
    owner.currentState = Lifecycle.State.RESUMED   // foreground
    assertTrue(lock.locked.value)
}
```

Use a clock based on `elapsedRealtime`: with `System.currentTimeMillis()` changing the device time could bypass the lock, and `System.nanoTime()` (which `TimeSource.Monotonic` uses) stops while the device is in deep sleep, so a phone left in a pocket overnight might not lock. Trade-off: the camera intent and share sheet open other apps' activities, so the process does go to background; if those flows must not lock, the caller sets a short "expected external flow" flag before launching them. The lock state itself should also be restored as locked after process death, which happens naturally because the initial value is `true`.

### Problem 2: The snackbar that comes back

A legacy fragment shows an old error snackbar again after rotation, and after returning from a detail screen twice, one new error triggers three snackbars. Code:

```kotlin
class FeedFragment : Fragment(R.layout.feed) {
    private val viewModel: FeedViewModel by viewModels()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        viewModel.error.observe(this) { message ->
            Snackbar.make(view, message, Snackbar.LENGTH_LONG).show()
        }
    }
}

class FeedViewModel : ViewModel() {
    val error = MutableLiveData<String>()
    fun load() { /* on failure */ error.value = "Could not load feed" }
}
```

Explain both bugs and fix them.

#### Solution

Bug 1, stickiness: `error` holds the last message, and every new observer receives it. Rotation creates a new view and a new observer, which gets the old error.

Bug 2, wrong owner: `observe(this)` uses the fragment's lifecycle, which survives `onDestroyView`. Each return from the back stack calls `onViewCreated` again and adds another observer; the old ones become active again with it and reference old views. Two returns mean three observers, so one new error runs three callbacks.

Fix by modelling the message as state with an explicit acknowledgement, and by collecting with the view lifecycle:

```kotlin
data class FeedUiState(
    val items: List<FeedItem> = emptyList(),
    val userMessage: UserMessage? = null,
)
data class UserMessage(val id: Long, val text: String)

class FeedViewModel : ViewModel() {
    private val _state = MutableStateFlow(FeedUiState())
    val state: StateFlow<FeedUiState> = _state.asStateFlow()

    fun onLoadFailed() = _state.update {
        it.copy(userMessage = UserMessage(System.nanoTime(), "Could not load feed"))
    }

    fun userMessageShown(id: Long) = _state.update {
        if (it.userMessage?.id == id) it.copy(userMessage = null) else it
    }
}

class FeedFragment : Fragment(R.layout.feed) {
    private val viewModel: FeedViewModel by viewModels()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.state.collect { state ->
                    state.userMessage?.let { msg ->
                        Snackbar.make(view, msg.text, Snackbar.LENGTH_LONG).show()
                        viewModel.userMessageShown(msg.id)
                    }
                }
            }
        }
    }
}
data class FeedItem(val id: Long)
```

The message is shown once because it is cleared after being shown, it survives a rotation that happens before it is shown, and `viewLifecycleOwner` guarantees exactly one active collector per view. If the team must stay on `LiveData` for now, the minimal fix is `observe(viewLifecycleOwner)` plus an `Event` wrapper, with a ticket to migrate.

### Problem 3: One connectivity component for Views and Compose

Write a connectivity monitor that a View-based screen and a Compose screen can both use, which registers the platform callback only while some UI is visible, and shares one registration between all screens.

#### Solution

Make the source a cold `callbackFlow` and share it with `stateIn(WhileSubscribed)`. Lifecycle awareness then comes from the collectors (`repeatOnLifecycle`, `collectAsStateWithLifecycle`), and sharing comes from `stateIn`: the callback is registered when the first visible screen subscribes and unregistered 5 seconds after the last one stops.

```kotlin
import android.net.ConnectivityManager
import android.net.Network
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.stateIn

class ConnectivityMonitor(
    private val cm: ConnectivityManager,
    appScope: CoroutineScope,           // application-level scope from DI
) {
    val isOnline: StateFlow<Boolean> = callbackFlow {
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { trySend(true) }
            override fun onLost(network: Network) { trySend(false) }
        }
        trySend(cm.activeNetwork != null)
        cm.registerDefaultNetworkCallback(callback)
        awaitClose { cm.unregisterNetworkCallback(callback) }
    }
        .distinctUntilChanged()
        .stateIn(appScope, SharingStarted.WhileSubscribed(5_000), initialValue = true)
}

// View-based screen
// viewLifecycleOwner.lifecycleScope.launch {
//     viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
//         monitor.isOnline.collect { binding.offlineBanner.isVisible = !it }
//     }
// }

// Compose screen
// val online by monitor.isOnline.collectAsStateWithLifecycle()
```

Why not a `DefaultLifecycleObserver` here: an observer is attached to one owner, but this resource is shared by many screens, so reference counting by subscribers is the right model. The `LiveData` equivalent is `onActive`/`onInactive`, which is the same idea. Complexity is O(1) per event; the trade-off is the 5 second tail, which avoids re-registering during rotation.

## Recap

- `Lifecycle` has five ordered states and six transition events (plus `ON_ANY`); there are no paused or stopped states, so ask "is at least `STARTED`".
- `LifecycleRegistry` replays missed up-events to late observers, notifies in insertion order going up and reverse order going down, holds the owner weakly and is main-thread only.
- Up-events are dispatched after the owner's callback returns, down-events before it is called; `onSaveInstanceState` moves the registry to `CREATED` early.
- Fragments have two lifecycles; anything touching views uses `viewLifecycleOwner`.
- `ProcessLifecycleOwner` reports app visibility with a 700 ms delay on the way down and never sends `ON_DESTROY`; it depends on App Startup.
- `LiveData` is a lifecycle-aware state holder: active at `STARTED`, version-based delivery, latest value only, sticky for new observers; `postValue` coalesces.
- Events are state that the UI acknowledges, or a buffered channel; not a sticky `LiveData`.
- New code: `Flow` below, `StateFlow` in the ViewModel, `repeatOnLifecycle` or `collectAsStateWithLifecycle` in the UI; `launchWhenX` is deprecated.
- In Compose, use `LifecycleStartEffect`/`LifecycleResumeEffect` for visibility-bound work; `DisposableEffect` alone misses backgrounding.
- Write components as `DefaultLifecycleObserver`s with mirrored acquire and release, inject platform services, and test with `TestLifecycleOwner`.
