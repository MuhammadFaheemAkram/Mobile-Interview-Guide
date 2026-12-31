---
title: Memory Leaks & LeakCanary
summary: What a leak really is on Android, the classic leaks from static Context to coroutine scopes, how LeakCanary detects and analyses them with Shark, how to read a leak trace, and how to find and prevent leaks with Android Studio and good design.
level: advanced
tags: [android, kotlin, memory-leak, leakcanary, shark, heap-dump, profiler, lifecycle, coroutines]
checked: 2026-12-23
---

## Overview

Shoppers go from a product to a related product, and from there to the next. After nine products the app is slow, and LeakCanary reports fragment views that should be gone. The ticket is closed with a comment: "Not a leak. The fragments are on the back stack, so they are supposed to be alive."

```kotlin
class ProductFragment : Fragment(R.layout.fragment_product) {
    private lateinit var binding: FragmentProductBinding

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        binding = FragmentProductBinding.bind(view)
    }
}
```

The comment is right about the fragments and wrong about the leak. When a fragment goes on the back stack, its view is destroyed, and going back builds a new one. The `binding` field still holds the old view tree, for every product in the chain.

A memory leak on Android is an object whose lifecycle has ended (a destroyed `Activity`, a `Fragment` view after `onDestroyView`, a cleared `ViewModel`) that is still reachable from a GC root, so the garbage collector cannot free it. ART is a tracing collector, so cycles are never the problem. The problem is always a **long-lived holder** pointing at a **short-lived object**.

Leaks matter more than their size suggests. A leaked `Activity` holds its window, its whole view or composition tree and every bitmap those views reference, and each rotation can leak another copy. The result is more frequent collections, `OutOfMemoryError` on low-end devices, more background kills, and from Android 17 kills by the new memory limiter, which targets this kind of steady growth.

A junior answer lists "static context, handlers, listeners". A senior answer explains the reference chain for each, reads a LeakCanary trace fluently, knows how its heap analyser Shark works, and describes how to stop leaks from coming back across a team.

This topic builds on Garbage Collection & the Memory Model (GC roots, reference types). Activity and Fragment lifecycles are in the Android Fundamentals section; coroutine scopes are in Coroutines on Android.

## How it works under the hood

### Leak, growth and "just a lot of memory"

Three different problems are often called "a leak":

| Problem | What you see | Tool that finds it |
| --- | --- | --- |
| **Leak**: object with an ended lifecycle is still reachable | Instance count of a screen class grows as you navigate | LeakCanary, Profiler "Activity/Fragment leaks" filter, `dumpsys meminfo` Activities count |
| **Unbounded growth**: a reachable structure keeps growing (cache without limit, list of all events, in-memory log) | Heap baseline climbs over a long session with no destroyed objects retained | Heap dumps compared over time, LeakCanary 3 heap growth detection |
| **Large working set**: nothing is wrong per se, the app just holds a lot at once | High but stable memory, OOMs on low-end devices | Profiler retained size, `dumpsys meminfo`, budget review |

Only the first is a leak in LeakCanary's sense. Saying this distinction out loud in an interview is a strong signal, because the fixes differ: a leak is a lifecycle bug, growth is a missing bound, a large working set is a budget decision.

### Every leak is a lifetime mismatch

Each object on Android has an expected lifetime. A leak happens when a reference goes from a longer lifetime to a shorter one and nobody clears it when the shorter lifetime ends.

| Owner | Lives for |
| --- | --- |
| Static fields, `object`, `companion object`, DI singletons | The whole process |
| `Application` | The whole process |
| `ViewModel` | Until its `ViewModelStoreOwner` is finished for good (survives configuration changes) |
| `Activity` | Until `onDestroy`, which includes every configuration change that recreates it |
| `Fragment` | Until `onDestroy`, but its **view** only until `onDestroyView` |
| Composable `remember` state | While the composable stays in the composition |
| A coroutine | Until it completes or its scope is cancelled |

```mermaid
flowchart LR
  P["Process: singletons, statics, Application"] --> VM["ViewModel"]
  VM --> A["Activity instance"]
  A --> FV["Fragment view and binding"]
  FV --> V["Views, bitmaps"]
  P -. "safe direction: long-lived holds nothing short-lived" .-> OK["Application context, Flows, data"]
```

The first three arrows in the main chain are leaks: each points from a longer lifetime to a shorter one, and the last shows what is retained with them. The safe pattern is the opposite: short-lived objects reference long-lived ones (an Activity holds its ViewModel, a ViewModel holds a repository), and long-lived objects expose data (a `Flow`) that short-lived objects observe with lifecycle awareness.

### Why leaking an Activity is so expensive

An `Activity` instance references its `Window`, which references the `DecorView`, which is the root of every view in the screen. Views reference their `Context` (the Activity), their drawables and bitmaps, adapters and their data. In a Compose screen the `ComposeView` references the `Composition`, its slot table and every piece of remembered state. Leaking any one of those objects, even a single `View`, leaks the Activity through `View.mContext`, and with it everything above.

Configuration changes multiply the cost. Rotation destroys and recreates the Activity; if something holds the old instance, the app now has two full screens in memory, and three after the next rotation. On Android 17 fewer configuration changes recreate the Activity by default (keyboard, navigation, touchscreen and colour mode now call `onConfigurationChanged` for apps targeting API 37), but rotation, locale and size changes still do, and leaks still accumulate across navigation.

### The classic leaks and their reference chains

| Leak | Reference chain from the GC root | Fix |
| --- | --- | --- |
| Static or `companion` field holding a `Context`, `View` or `Activity` | static field -> Activity | Hold the `Application` context, or no context at all; never store Views statically |
| Delayed `Handler` message from an inner class or lambda | main `Looper` -> `MessageQueue` -> `Message` -> `Handler`/`Runnable` -> Activity | Remove callbacks in `onDestroy`, or use a lifecycle-scoped coroutine |
| Listener registered with a singleton or system service and never removed | singleton or JNI global -> listener -> Activity | Unregister in the symmetric callback, or use lifecycle-aware registration |
| Fragment `binding` kept after `onDestroyView` | Fragment (alive on back stack) -> binding -> view tree -> Activity context | Null the binding in `onDestroyView`, or scope it to `viewLifecycleOwner` |
| `ViewModel` holding an `Activity`, `View`, `Fragment` or a lambda capturing them | `ViewModelStore` (survives rotation) -> ViewModel -> old Activity | Pass data and events, not UI objects; use `Application` or `SavedStateHandle` |
| Coroutine in `GlobalScope` or an uncancelled custom scope capturing a screen | worker thread stack or suspended continuation -> lambda -> Activity | Use `viewModelScope`, `lifecycleScope`, `repeatOnLifecycle`; cancel custom scopes |
| `callbackFlow` without `awaitClose { unregister }` | system service -> callback -> producer scope -> downstream collector | Always `awaitClose` and unregister in it |
| Thread or executor task still running with captured UI | running thread -> `Runnable` -> Activity | Cancel the work on lifecycle end, capture data rather than UI |
| Bound service not unbound | system -> `ServiceConnection` -> Activity | `unbindService` in the symmetric callback |
| Third-party SDK holding the first Activity it was given | SDK static -> Activity | Pass `applicationContext`; report as a library leak if you cannot |

### Handlers and the main thread message queue

The Handler leak is the one interviewers love because it combines threading and lifecycles. The main `Looper` is referenced statically by the framework, it owns a `MessageQueue`, and every `Message` in the queue references its target `Handler` and, for `post`, a `Runnable` callback. A `postDelayed(runnable, 60_000)` from an Activity keeps that runnable, and everything it captures, reachable for a minute. If the runnable is a lambda that calls an Activity method, or the Handler is an inner class of the Activity, the Activity is retained until the message runs.

In Java, non-static inner and anonymous classes always hold `this$0`, the outer instance. In Kotlin a nested class is static by default and only an `inner class` holds the outer instance; lambdas capture the enclosing instance when their body uses a member. So the Kotlin version is less likely, but `handler.postDelayed({ updateUi() }, 60_000)` inside an Activity still captures the Activity.

The modern fix is not a `WeakReference` dance but scoping: `lifecycleScope.launch { delay(60_000); updateUi() }` is cancelled at `onDestroy`, and `repeatOnLifecycle` restarts work only while the screen is visible.

### Coroutine and Flow leaks

A suspended coroutine is not a GC root by itself, but its continuation is referenced by whatever it is waiting on: a `delay` is referenced by the dispatcher's timer queue, a `withContext(Dispatchers.IO)` by the worker thread running the block, a `Flow.collect` on a `SharedFlow` by the flow's subscriber list. Everything the coroutine captured (including `this` of an Activity whose method launched it) stays alive as long as that wait lasts.

So a coroutine leaks when:

- it runs in a scope that outlives the screen (`GlobalScope`, an `Application`-level scope, a hand-made `CoroutineScope(Dispatchers.Main)` that is never cancelled) **and** captures the screen,
- it collects an infinite flow (a `SharedFlow`, a `StateFlow`, a `callbackFlow` from a sensor) in such a scope,
- a `callbackFlow` registers a callback with a long-lived system service and never unregisters it, because `awaitClose` was omitted.

`viewModelScope` is cancelled when the ViewModel is cleared, `lifecycleScope` at `onDestroy`, and `repeatOnLifecycle(STARTED)` cancels the collection on `onStop`, so code that uses them correctly does not leak. Collecting in `lifecycleScope.launch { flow.collect { } }` without `repeatOnLifecycle` does not leak the Activity (it stops at `onDestroy`), but it keeps upstream work running while the app is in the background, which is a resource problem rather than a leak.

### How LeakCanary detects a retained object

LeakCanary is a debug-only library from Square. Adding the dependency is enough: it installs itself in the main process through a `ContentProvider`, so it runs before `Application.onCreate` with no code.

1. **Watching**: it hooks lifecycle callbacks to learn when objects should die. It watches destroyed Activities, destroyed Fragments, Fragment views after `onDestroyView`, cleared ViewModels, detached root views (toasts, tooltips and other windows; dismissed dialogs only if you switch that on) and destroyed Services. You can also watch your own objects.
2. **Weak references**: each watched object is wrapped in a `KeyedWeakReference` (a `WeakReference` with a unique key and a watch timestamp) registered with a `ReferenceQueue`, and stored in the `ObjectWatcher`.
3. **Waiting**: after 5 seconds, it removes every reference that the GC has already enqueued. Whatever remains is **retained** (it might still be on its way out).
4. **Confirming**: when retained objects exist, it triggers a GC (`Runtime.gc()`, a short wait, finalisation) and checks again.
5. **Threshold**: it dumps the heap when the retained count reaches 5 while the app is visible, or 1 when it is not, to avoid freezing the app for every transient retention. Tapping the notification forces a dump.
6. **Dumping**: it calls `Debug.dumpHprofData` to write an `.hprof` file. The app freezes for the duration of the dump, and a toast tells you.
7. **Analysing**: it parses the dump with **Shark** in a background worker (or a separate process when configured), computes a leak trace for each retained object, groups traces by signature and shows them in the Leaks app with a notification.

```mermaid
sequenceDiagram
  participant LC as Lifecycle
  participant OW as ObjectWatcher
  participant Q as ReferenceQueue
  participant HD as HeapDumpTrigger
  participant SH as Shark
  LC->>OW: Activity destroyed, watch it
  OW->>OW: wrap in KeyedWeakReference
  Note over OW,Q: wait 5 seconds
  Q-->>OW: enqueued refs are removed
  OW->>HD: some objects still retained
  HD->>HD: run GC, count retained, compare threshold
  HD->>SH: dump heap to hprof file
  SH->>SH: index, find KeyedWeakReference instances
  SH-->>LC: leak traces grouped by signature
```

### How Shark builds a leak trace

Shark is LeakCanary's heap analysis library, written in Kotlin to be fast and memory-light enough to run on a phone.

1. **Parse and index**: it reads the hprof file once and builds a compact index of object ids, classes and record positions, so it can read objects on demand instead of loading the whole dump.
2. **Find the leaking objects**: it locates all `KeyedWeakReference` instances whose watch time shows they are retained, and takes their referents as the leaking objects.
3. **Shortest path from GC roots**: it runs a breadth-first search from all GC roots, following strong references and preferring paths that do not go through references it has been told to ignore. The first path that reaches a leaking object is the shortest strong path. Shortest is chosen because it is the most likely to contain the bug, and it is deterministic.
4. **Reference matchers**: known references are handled specially. Some are **ignored** (for example references that are weak in practice), and some mark the trace as a **library leak**, a known bug in the Android framework or a library, matched by class and field name.
5. **Object inspectors**: for each node on the path, inspectors look at the object's state and label it. An `Activity` with `mDestroyed = true` is leaking, a `View` whose `mContext` is a destroyed Activity is leaking, an `Application` is never leaking, a class object is never leaking.
6. **Narrowing the suspects**: if a node is not leaking, everything before it is not leaking either; if a node is leaking, everything after it is leaking too. The references between the last "NO" and the first "YES" are the **suspect references**, underlined with `~~~`. The bug is one of them.
7. **Signature and retained size**: the suspect references are hashed into a **leak signature**, so the same bug found 30 times shows as one group. Shark can also compute the retained size of each leak.

### Reading a leak trace

```text
┬───
│ GC Root: System class
│
├─ com.example.analytics.ScreenTracker class
│    Leaking: NO (a class is never leaking)
│    ↓ static ScreenTracker.listeners
│                          ~~~~~~~~~
├─ java.util.ArrayList instance
│    Leaking: UNKNOWN
│    ↓ ArrayList[0]
│               ~~~
├─ com.example.checkout.CheckoutActivity$onCreate$1 instance
│    Leaking: UNKNOWN
│    Anonymous class implementing com.example.analytics.ScreenListener
│    ↓ CheckoutActivity$onCreate$1.this$0
│                                  ~~~~~~
╰→ com.example.checkout.CheckoutActivity instance
     Leaking: YES (Activity#mDestroyed is true)
     Retaining 4.2 MB in 31211 objects
```

How to read it:

- **Top**: the GC root. "System class" means a class the runtime keeps loaded, whose static fields are always reachable. For your own classes the trace often starts one step earlier, at the `PathClassLoader` held from native code, and then reaches the class and its static field: the most common start of an app leak.
- **Each node**: an object, its leak status with the reason, and the reference (`↓`) to the next node.
- **Bottom**: the leaking object, here a destroyed Activity.
- **Suspects**: the underlined references. `listeners` is a static list that keeps growing; `[0]` is the element; `this$0` is the anonymous listener's reference to its outer Activity.

The fix is at one of the suspects: unregister the listener in the symmetric callback (most likely), make the tracker hold listeners weakly (a patch), or stop letting a process-wide singleton know about screens (the design fix).

### Application leaks and library leaks

LeakCanary splits results into two groups:

- **Application leaks**: the suspect references are in your code. Fix them.
- **Library leaks**: the trace matches a known pattern in the Android framework or a third-party library (old `InputMethodManager` and `TextLine` leaks on some API levels, a manufacturer-specific bug in some devices' framework). You usually cannot fix the root cause; you can work around it, avoid the API, or ignore it if it is small and bounded.

LeakCanary cannot know whether a leak is a library leak until it has analysed the heap, so library leaks still cause a heap dump. You can add your own patterns, for example for an SDK you depend on and have reported upstream.

### Versions and tooling in 2026

- **LeakCanary 2.14** (April 2024) is the latest stable release. The 3.0 line is in alpha (alpha 9 in June 2026), with heap growth detection for unbounded growth (comparing heap dumps across repeated scenarios in instrumentation and UI Automator tests) and a minimum SDK raised to 26.
- **Android Studio Profiler**: the "Analyze Memory Usage (Heap Dump)" task shows instance counts, shallow size, retained size, native size, depth from GC roots and the reference chain for each instance. The "Activity/Fragment leaks" filter lists destroyed Activities and Fragments still in memory; the "Duplicate Bitmaps" filter finds identical bitmaps decoded twice.
- **LeakCanary in the Profiler**: Android Studio Quail 2 (July 2026) adds a dedicated LeakCanary task in the Profiler that moves the analysis from the device to the development machine, so it is much faster than on-device analysis, and links leak traces to source with go to declaration.
- **Perfetto heap dump explorer**: opens a heap dump in the Perfetto UI, with retained sizes and paths from GC roots.
- **Command line**: `adb shell am dumpheap <package> /data/local/tmp/app.hprof` captures a dump from a debuggable app; `hprof-conv` converts Android hprof files to the standard format for Eclipse MAT.
- **Production**: `ProfilingManager` (API 35+) can capture heap dumps from real users. On Android 17 it can do so automatically at an `OutOfMemoryError` (`TRIGGER_TYPE_OOM`) and on memory anomalies just before the system kills the app (`TRIGGER_TYPE_ANOMALY`).

### Preventing leaks by design

Most leaks disappear when the architecture makes ownership explicit:

1. **Data flows down, events flow up, references point upward in lifetime.** UI observes `StateFlow` from a `ViewModel`; the `ViewModel` observes repositories. Nothing long-lived holds UI.
2. **No `Context`, `View`, `Activity` or `Fragment` in a `ViewModel` or singleton.** Resources that need a context are resolved in the UI layer, or through the `Application` context injected by DI.
3. **Lifecycle-aware registration.** Register and unregister in symmetric callbacks (`onStart`/`onStop`, `onResume`/`onPause`), or in a `DefaultLifecycleObserver`, or with `DisposableEffect` in Compose.
4. **Scoped concurrency.** `viewModelScope`, `lifecycleScope` with `repeatOnLifecycle`, `collectAsStateWithLifecycle`. No `GlobalScope`, no unowned `CoroutineScope(...)` objects.
5. **Bounded caches.** Every cache has a size limit and an owner.
6. **Automated detection.** LeakCanary in debug builds for everyone, leak assertions in instrumentation tests, a memory metric in production.

## Code examples

### Handler leak and the modern fix

```kotlin
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class OfferActivity : AppCompatActivity() {

    private val handler = Handler(Looper.getMainLooper())

    // LEAKS for 60 s after rotation or back:
    // main Looper -> MessageQueue -> Message -> Runnable (lambda) -> this Activity
    private fun startLeaky() {
        handler.postDelayed({ showExpiryBanner() }, 60_000)
    }

    // Fix 1: remove pending callbacks at the end of the lifecycle.
    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)   // null token removes everything this handler posted
        super.onDestroy()
    }

    // Fix 2 (preferred): lifecycle-scoped coroutine, cancelled at onDestroy automatically.
    private fun startScoped() {
        lifecycleScope.launch {
            delay(60_000)
            showExpiryBanner()
        }
    }

    // Fix 3: periodic UI work only while visible.
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {   // cancelled on onStop, restarted on onStart
                while (true) {
                    refreshCountdown()
                    delay(1_000)
                }
            }
        }
    }

    private fun showExpiryBanner() {}
    private fun refreshCountdown() {}
}
```

### Fragment view binding

```kotlin
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.fragment.app.Fragment
import com.example.databinding.FragmentProfileBinding

class ProfileFragment : Fragment() {

    // The Fragment can outlive its view (back stack, ViewPager offscreen pages).
    private var _binding: FragmentProfileBinding? = null
    private val binding get() = checkNotNull(_binding) { "Accessed binding outside the view lifecycle" }

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, state: Bundle?): View {
        _binding = FragmentProfileBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        binding.name.text = "..."
        // Observers tied to the VIEW lifecycle, not the fragment lifecycle:
        // viewLifecycleOwner.lifecycleScope.launch { ... }
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null   // without this: Fragment on back stack -> binding -> views -> Activity context
    }
}
```

The same rule applies to an adapter stored as a Fragment field: `RecyclerView` holds the adapter and the adapter often holds a reference back to views or listeners, so either recreate it per view or set `recyclerView.adapter = null` in `onDestroyView`.

### Lifecycle-aware listener registration and `callbackFlow`

```kotlin
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow

/** Exposes accelerometer readings as a Flow. Registration lives exactly as long as collection. */
fun Context.accelerometer(): Flow<FloatArray> = callbackFlow {
    val manager = getSystemService(SensorManager::class.java)
    val sensor = manager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: run { close(); return@callbackFlow }

    val listener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) { trySend(event.values.clone()) }
        override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit
    }
    manager.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_UI)

    // Without awaitClose the block returns and callbackFlow throws IllegalStateException;
    // without unregistering, the system service keeps the listener and everything it captures.
    awaitClose { manager.unregisterListener(listener) }
}

// In the UI, collection (and so registration) stops when the screen stops:
// lifecycleScope.launch {
//     repeatOnLifecycle(Lifecycle.State.STARTED) { applicationContext.accelerometer().collect(::render) }
// }
```

Calling `accelerometer()` on the `Application` context means the flow never references the Activity at all, even while registered.

### A ViewModel that needs no UI references

```kotlin
import androidx.lifecycle.SavedStateHandle
import com.example.R
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

sealed interface CheckoutEvent {
    data object OpenPayment : CheckoutEvent
    data class ShowError(val messageRes: Int) : CheckoutEvent   // a resource id, not a resolved String
}

data class CheckoutState(val total: Long = 0, val loading: Boolean = false)

class CheckoutViewModel(
    private val savedState: SavedStateHandle,   // survives process death, holds no UI
    private val repository: CheckoutRepository, // long-lived, injected
) : ViewModel() {

    private val _state = MutableStateFlow(CheckoutState())
    val state: StateFlow<CheckoutState> = _state.asStateFlow()

    private val _events = Channel<CheckoutEvent>(Channel.BUFFERED)
    val events = _events.receiveAsFlow()

    // NOT: var activity: Activity? or var onDone: (() -> Unit)? set from the UI.
    // Both would keep the first Activity alive after rotation, because the ViewModel survives it.

    fun pay() {
        val cartId = savedState.get<String>("cartId") ?: return
        viewModelScope.launch {                    // cancelled when the ViewModel is cleared
            _state.update { it.copy(loading = true) }
            val ok = repository.pay(cartId)
            _state.update { it.copy(loading = false) }
            _events.send(if (ok) CheckoutEvent.OpenPayment else CheckoutEvent.ShowError(R.string.payment_failed))
        }
    }
}

interface CheckoutRepository { suspend fun pay(cartId: String): Boolean }
```

If the ViewModel truly needs a `Context` (for example to read a system service), inject the `Application` context or use `AndroidViewModel`, whose `getApplication()` returns the process-lifetime `Application`.

### Scopes that cannot leak

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

// A component with its own lifetime owns its scope and cancels it.
class UploadSession(private val api: UploadApi) : AutoCloseable {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun start(files: List<String>) {
        files.forEach { file -> scope.launch { api.upload(file) } }
    }

    override fun close() = scope.cancel()   // without this the scope and its work outlive the session
}

interface UploadApi { suspend fun upload(path: String) }

// Anti-pattern: GlobalScope.launch { delay(10_000); activity.toast("done") }
// GlobalScope has no owner, so nothing ever cancels it, and the lambda keeps the Activity alive.
// For work that must outlive the screen, use WorkManager or an injected application scope,
// and pass it data (ids, file paths), never UI objects.
```

### Compose: register and unregister with `DisposableEffect`

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

@Composable
fun OnScreenResumed(onResumed: () -> Unit) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnResumed by rememberUpdatedState(onResumed)   // latest lambda, no re-registration

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) currentOnResumed()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }   // runs on leave or key change
    }
}
```

Compose leaks usually come from passing composition objects (a `Context` from `LocalContext`, a `NavController`, a lambda capturing state) into something that outlives the composition, such as a singleton or a `ViewModel` field. `DisposableEffect`, `LaunchedEffect` and `collectAsStateWithLifecycle` keep registrations tied to the composition.

### Setting up and extending LeakCanary

```kotlin
// build.gradle.kts (app)
dependencies {
    debugImplementation("com.squareup.leakcanary:leakcanary-android:2.14")
    androidTestImplementation("com.squareup.leakcanary:leakcanary-android-instrumentation:2.14")
}
```

```kotlin
import android.app.Application
import leakcanary.AppWatcher
import leakcanary.LeakCanary
import shark.AndroidReferenceMatchers
import shark.LibraryLeakReferenceMatcher
import shark.ReferencePattern

// In a debug-only source set (src/debug/kotlin), so release builds never reference LeakCanary.
class DebugApp : Application() {
    override fun onCreate() {
        super.onCreate()
        LeakCanary.config = LeakCanary.config.copy(
            retainedVisibleThreshold = 3,   // dump sooner while the app is visible (default 5)
            referenceMatchers = AndroidReferenceMatchers.appDefaults +
                LibraryLeakReferenceMatcher(
                    pattern = ReferencePattern.StaticFieldPattern("com.vendor.sdk.Tracker", "lastActivity"),
                    description = "Vendor SDK keeps the last Activity; reported upstream",
                ),
        )
    }
}

// Watch any object whose lifetime you know has ended, for example a closed session:
fun onSessionClosed(session: Any) {
    AppWatcher.objectWatcher.expectWeaklyReachable(session, "Session was closed")
}
```

### Failing UI tests on leaks

```kotlin
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import leakcanary.DetectLeaksAfterTestSuccess
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CheckoutFlowTest {

    // Order matters: leak detection runs after the Activity rule has finished the Activity.
    @get:Rule
    val rules: RuleChain = RuleChain.outerRule(DetectLeaksAfterTestSuccess())
        .around(ActivityScenarioRule(CheckoutActivity::class.java))

    @Test
    fun payAndGoBack() {
        // drive the UI with Espresso or Compose test APIs...
        // If the test passes but leaves a retained object, the rule fails it with the leak trace.
    }
}
```

`LeakAssertions.assertNoLeaks()` does the same check at a specific point in a test. Heap dumps in tests are slow (seconds each), so teams usually run them on a subset of navigation-heavy tests or a nightly job rather than on every pull request.

## Pitfalls and interview traps

> [!TRAP]
> **"Android leaks are caused by reference cycles."** ART is a tracing collector; unreachable cycles are collected. A leak is an object that is still **reachable from a GC root**. Every leak trace starts at a root: a static field, a running thread, a JNI global reference, the main `MessageQueue`.

> [!TRAP]
> **"Use `applicationContext` everywhere and leaks go away."** The `Application` context is safe to store in long-lived objects, but it has no theme and no window. Inflating views, showing dialogs or resolving themed attributes with it gives wrong styling or crashes. Use the Activity context for UI, the `Application` context for long-lived services, and never store the Activity context in something long-lived.

> [!TRAP]
> **"Wrap the Activity in a `WeakReference` and the problem is solved."** It stops the leak, but leaves a long-lived object that knows about screens and silently does nothing when the reference is cleared. The design fix is to invert the dependency: expose a `Flow` or a callback registration that the screen subscribes to and cancels with its lifecycle.

> [!TRAP]
> **"`lifecycleScope.launch { flow.collect {} }` leaks the Activity."** It does not: `lifecycleScope` is cancelled at `onDestroy`. It does keep collecting while the app is in the background (stopped but not destroyed), which wastes battery and data. Use `repeatOnLifecycle(STARTED)` or `collectAsStateWithLifecycle`.

> [!TRAP]
> **"LeakCanary only finds Activity leaks."** It watches Activities, Fragments, Fragment views, ViewModels, detached root views and Services automatically, and any object you pass to `expectWeaklyReachable`. It does not find unbounded growth of reachable objects in 2.x; that is what the heap growth detection in the 3.0 alphas targets.

> [!WARNING]
> Do not ship `leakcanary-android` in a release build. By default it throws at startup in a non-debuggable app, and if you override that check it freezes the app on user devices to dump the heap and writes files with user data. Keep it in `debugImplementation`, keep any configuration in a debug source set, and use a dedicated release integration or `ProfilingManager` if you want production data.

> [!TRAP]
> **"A Fragment leak means the Fragment instance is leaked."** Most Fragment leaks are of the **view**: the Fragment is legitimately alive on the back stack, but its binding or adapter still references the destroyed view tree. LeakCanary reports these as Fragment view leaks after `onDestroyView`.

> [!WARNING]
> A leak that LeakCanary flags as a library leak is still a leak. If it is in your hot path (every screen open), it can still grow memory and trigger Android 17 memory-limiter kills. Measure the retained size before ignoring it.

## Interview questions

### Q1. What is a memory leak on Android?

A memory leak is an object that is no longer needed (its lifecycle has ended) but is still reachable from a GC root through strong references, so the garbage collector cannot free it. Typical examples are a destroyed `Activity`, a `Fragment`'s view after `onDestroyView`, or a cleared `ViewModel` that something still references.

It is different from two related problems: unbounded growth (a cache or list that is reachable and keeps growing, but nothing has "ended") and a large working set (high but stable memory). LeakCanary finds the first, heap comparisons find the second, a memory budget review addresses the third.

The cost is not only RAM: a leaked screen often keeps running work (listeners, coroutines), makes GC slower, increases background kills and, on Android 17, can trigger the RAM-based memory limiter, which kills the process with no stack trace.

### Q2. Why is leaking an Activity so much worse than leaking a small object?

Because of what it retains. The Activity references its `Window`, the `DecorView` and the entire view hierarchy, which reference drawables, bitmaps, adapters and their data. In Compose, the `ComposeView` holds the composition with all remembered state. The Activity is also the `Context` of every view, so leaking a single `View` leaks the Activity and everything under it.

Configuration changes make it accumulate. Each rotation creates a new Activity; if the old one is held by a singleton or a ViewModel, every rotation adds another full screen. A leak that retains 5 MB per instance becomes 50 MB after ten rotations, which is enough to push a low-end device into OOMs or background kills.

In a heap dump the leaked Activity's **shallow** size is small; its **retained** size is what shows the real cost, which is why you sort by retained size.

### Q3. Explain the Handler leak. Is it still relevant in Kotlin?

The main `Looper` is a framework static, it owns the main `MessageQueue`, and every queued `Message` references its target `Handler` and its `Runnable`. If an Activity posts a delayed runnable that captures the Activity (a Java anonymous class or inner class, or a Kotlin lambda that calls an Activity method), the chain is: static `Looper` -> `MessageQueue` -> `Message` -> `Runnable` -> Activity. The Activity cannot be collected until the message runs. A repeating runnable that reposts itself keeps it forever.

In Java, inner and anonymous classes always hold the outer instance (`this$0`). In Kotlin, nested classes are static by default and only `inner` classes hold the outer instance; lambdas capture the enclosing instance only when they use one of its members. So Kotlin reduces the risk but does not remove it: `handler.postDelayed({ refresh() }, 30_000)` inside an Activity still captures it.

Fixes: `removeCallbacksAndMessages(null)` in `onDestroy`; better, replace the handler with `lifecycleScope.launch { delay(...) }` or `repeatOnLifecycle`, which cancel automatically. The old "static Handler with a `WeakReference` to the Activity" pattern works but is a workaround from before lifecycle-aware coroutines.

### Q4. Why is storing a `Context` in a singleton dangerous, and when is it fine?

A singleton lives for the whole process. If it stores an Activity context (passed from `onCreate` "just once"), it keeps that Activity, and its whole view tree, alive forever, and after rotation it holds a dead Activity while a new one is on screen.

It is fine to store the `Application` context, because the `Application` lives as long as the process. A safe pattern is to call `context.applicationContext` in the singleton's constructor so that callers cannot leak by mistake:

```kotlin
class ImageStore private constructor(context: Context) {
    private val appContext = context.applicationContext   // never the Activity
    companion object {
        @Volatile private var instance: ImageStore? = null
        fun get(context: Context) = instance ?: synchronized(this) {
            instance ?: ImageStore(context).also { instance = it }
        }
    }
}
```

With dependency injection, `@ApplicationContext` in Hilt makes the intent explicit. The caveat: the `Application` context has no theme and no window, so it must not be used to inflate views or show dialogs.

### Q5. How does a Fragment leak its view, and why do Activities not have the same problem?

A Fragment has two lifecycles: the Fragment itself (until `onDestroy`) and its view (from `onCreateView` to `onDestroyView`). When you navigate forward and the Fragment goes on the back stack, its view is destroyed but the Fragment instance stays alive to be shown again later. If the Fragment keeps a field pointing at the old view tree (a binding, a view reference, an adapter that holds views), that whole tree is retained, including its reference to the Activity context.

The fix is to clear view references in `onDestroyView` (`_binding = null`), and to tie view-related work to `viewLifecycleOwner` rather than the Fragment's own lifecycle (`viewLifecycleOwner.lifecycleScope`, `viewLifecycleOwner` for LiveData observers).

An Activity does not have a separate view lifecycle: its views are created and destroyed with it, so a field on the Activity pointing at its own views is fine. LeakCanary watches Fragment views specifically after `onDestroyView`, which is how it catches this.

### Q6. Why must a ViewModel never hold an Activity, View or Fragment?

A `ViewModel` survives configuration changes: it is stored in the `ViewModelStore`, which the framework carries from the old Activity instance to the new one. Anything the ViewModel references survives with it. If it holds the Activity (directly, through a `View`, through a `Fragment`, or through a lambda the UI passed in that captures them), it keeps the **old** Activity alive after rotation, and the new Activity is on screen while the ViewModel talks to a dead one.

The ViewModel should expose state (`StateFlow`) and one-off events (a `Channel` or state flags) that the UI observes, and receive user intents through method calls. Things that need a `Context` belong in the UI layer (resolving strings, starting activities) or in injected application-scoped classes. If a resource is needed, pass a resource id or a `UiText` model and resolve it in the UI.

> [!SENIOR]
> I enforce this with a lint check or a Detekt rule that flags `Context`, `Activity`, `View` and `Fragment` types in ViewModel constructors and fields. It is cheap, catches the leak at review time, and keeps ViewModels unit-testable without Robolectric.

### Q7. How can coroutines cause leaks?

A coroutine keeps everything it captured alive until it completes or is cancelled, because its continuation is referenced by whatever it is suspended on (a dispatcher's timer, a worker thread, a flow's subscriber list). So a coroutine leaks when it captures a short-lived object and runs in a scope that outlives that object:

- `GlobalScope.launch { ... activity ... }`: no owner, nothing cancels it.
- A hand-made `CoroutineScope(Dispatchers.Main)` stored in a singleton or a long-lived object and never cancelled.
- Collecting an infinite flow (`StateFlow`, `SharedFlow`, `callbackFlow`) in such a scope.
- A `callbackFlow` without `awaitClose { unregister() }`: the system service keeps the callback.
- `stateIn` or `shareIn` with an application scope on a flow whose upstream captures a screen.

The rules: launch UI work in `viewModelScope` or `lifecycleScope`; collect UI flows with `repeatOnLifecycle` or `collectAsStateWithLifecycle`; any custom scope has an owner that cancels it; work that must outlive the screen goes to WorkManager or an injected application scope and receives data, never UI objects.

### Q8. A listener registered with a system service leaks. Why, and how do you structure registration?

System services such as `SensorManager`, `LocationManager`, `ConnectivityManager` or the clipboard keep your listener so they can call it, often through a JNI global reference or a Binder-side registration that acts as a GC root. If the listener is an anonymous object or lambda in the Activity, it references the Activity. Forgetting to unregister leaks the screen and keeps the system doing work on your behalf (sensors are a battery problem too).

Structure registration symmetrically and let the lifecycle drive it:

- `onStart`/`onStop` or `onResume`/`onPause` pairs for visible-only work.
- A `DefaultLifecycleObserver` that registers in `onStart` and unregisters in `onStop`, so the screen code only adds the observer.
- A `callbackFlow` with `awaitClose { unregister() }`, collected with `repeatOnLifecycle`. Registration then lives exactly as long as collection.
- In Compose, `DisposableEffect` with the unregister in `onDispose`.

Registering on the `Application` context helps (the listener no longer needs the Activity), but you still need to unregister to stop the work.

### Q9. Do Kotlin lambdas leak more or less than Java anonymous classes?

Less by default, but they can. A Java anonymous class or non-static inner class always holds a reference to the enclosing instance. A Kotlin lambda captures only what its body uses: if it references a member of the enclosing class (a method, a property, `this`), it captures the enclosing instance; if it only uses parameters and local values, it does not. A non-capturing lambda is compiled to a singleton instance.

A Kotlin `inner class` always holds the outer instance, like Java; a plain nested class does not. Captured mutable locals are wrapped in `Ref` objects, which does not cause leaks by itself but keeps those values alive with the lambda.

So the leak question for a lambda is: does it touch a member of a short-lived class, and is it stored somewhere long-lived? If both, it leaks. The bytecode viewer ("Show Kotlin Bytecode", then decompile) shows exactly what is captured when you are unsure.

### Q10. How does LeakCanary detect that an object leaked?

It works in stages:

1. **Watch**: it hooks lifecycle callbacks and starts watching objects when their lifecycle ends: destroyed Activities and Fragments, Fragment views after `onDestroyView`, cleared ViewModels, detached root views, destroyed Services. It installs automatically through a `ContentProvider` in debug builds.
2. **Weakly reference**: each watched object is wrapped in a `KeyedWeakReference` registered with a `ReferenceQueue`.
3. **Wait and check**: after 5 seconds, references the GC has enqueued are removed. Anything left is retained.
4. **Confirm**: it runs a GC and checks again, to rule out objects that were simply not collected yet.
5. **Threshold**: once 5 objects are retained while the app is visible (1 when it is not), it dumps the heap with `Debug.dumpHprofData`.
6. **Analyse**: Shark parses the dump, finds the retained objects, computes the shortest strong path from GC roots to each, labels each node as leaking or not, and groups traces by signature.

The thresholds exist because a heap dump freezes the app for seconds; dumping for every single retained object while you use the app would make it unusable.

### Q11. How does Shark find the leak trace and decide which references are suspect?

Shark indexes the hprof file so it can read objects lazily, then finds the `KeyedWeakReference` instances that LeakCanary created and takes their referents as leaking objects. It runs a breadth-first search from all GC roots along strong references, so the first path that reaches a leaking object is the **shortest** one. Shortest paths are deterministic and usually contain the bug; reference matchers make the search skip references known to be irrelevant and tag paths that match known framework or library bugs.

Then object inspectors label each node: `Leaking: YES` when the object's state proves its lifecycle is over (an Activity with `mDestroyed` true, a View attached to a destroyed Activity), `Leaking: NO` when it is known to be long-lived (a class, the `Application`, a view still attached to a live window), `UNKNOWN` otherwise. Leak status propagates: before a NO everything is not leaking, after a YES everything is leaking. The references between the last NO and the first YES are the suspects, underlined with `~~~`, and their hash is the leak signature used to group duplicates.

### Q12. Here is a leak trace. Walk me through it and propose a fix.

```text
├─ com.example.app.SessionManager instance
│    Leaking: NO (a custom inspector marks it as a singleton)
│    ↓ SessionManager.callbacks
│                     ~~~~~~~~~
├─ java.util.ArrayList instance
│    Leaking: UNKNOWN
│    ↓ ArrayList[2]
│               ~~~
├─ com.example.app.home.HomeFragment$onViewCreated$1 instance
│    Leaking: UNKNOWN
│    ↓ HomeFragment$onViewCreated$1.this$0
│                                    ~~~~~~
╰→ com.example.app.home.HomeFragment instance
     Leaking: YES (Fragment#mFragmentManager is null)
```

Read it from the top. `SessionManager` is a long-lived singleton, so not leaking. It has a `callbacks` list; element 2 is an anonymous object created in `HomeFragment.onViewCreated`, which holds the Fragment as `this$0`. The Fragment has been removed (its `FragmentManager` is null), so it is leaking.

The suspects are `callbacks`, `[2]` and `this$0`. The bug is almost certainly that `HomeFragment` registers a callback in `onViewCreated` and never unregisters it. Note that a new callback is added every time the view is recreated, so the list also grows.

Fixes, best first: replace the callback list with a `StateFlow` or `SharedFlow` that the Fragment collects with `viewLifecycleOwner.repeatOnLifecycle`, so there is nothing to unregister; or unregister in `onDestroyView` (symmetric with `onViewCreated`). Making `SessionManager` hold callbacks weakly would stop the leak but hide the growth and the missing ownership.

### Q13. What is a library leak, and what do you do about one?

A library leak is a leak whose suspect references are inside code you do not control: the Android framework (historic `InputMethodManager` leaks, `TextLine` caches, manufacturer-specific framework bugs) or a third-party SDK that stores the Activity it was given. LeakCanary recognises known ones by matching class and field names against a built-in list and shows them in a separate group.

What to do:

1. **Measure**: check the retained size and whether it accumulates. A one-off small leak may be acceptable; one per screen open is not.
2. **Work around**: pass `applicationContext` instead of the Activity to the SDK; initialise the SDK once in `Application`; clear the field it holds through its API when the screen closes.
3. **Avoid**: some leaks only occur through a specific API; use another one.
4. **Report upstream** with the leak trace, and add a `LibraryLeakReferenceMatcher` so your team sees it as known rather than rediscovering it.
5. **Re-check** when you update the library or raise `minSdk`, since many framework leaks only exist on old API levels.

### Q14. When do you use LeakCanary and when the Android Studio Profiler?

They answer different questions. **LeakCanary** runs all the time in debug builds, watches lifecycle ends automatically and tells you, with a trace, that something leaked while you were doing something else. It is the detector. **The Profiler** is the investigation tool: you choose the moment, capture a heap dump, and browse instances, shallow and retained sizes, native sizes, depth from GC roots and full reference chains. Its "Activity/Fragment leaks" filter gives a quick list of destroyed screens still in memory, and its "Duplicate Bitmaps" filter finds images decoded twice.

Since Android Studio Quail 2 (July 2026) the Profiler also has a LeakCanary task that runs LeakCanary's analysis on the development machine instead of the device, which is much faster and links traces to source. For unbounded growth, compare heap dumps taken after repeating a scenario several times (or use the heap growth detection in LeakCanary 3 alphas); for "what is using memory right now", use the Profiler and `dumpsys meminfo`.

Typical workflow: LeakCanary notifies a leak, you read the trace, if the trace is not obvious you reproduce with the Profiler and inspect the objects around the suspect references, you fix, then you add a test that would have caught it.

### Q15. What leaks are specific to Jetpack Compose?

Compose removes many View-era leaks (no bindings to clear, no adapters holding views), but adds its own:

- **Passing composition objects outward**: storing `LocalContext.current` (the Activity), a `NavController` or a lambda capturing remembered state in a ViewModel or singleton. The ViewModel survives rotation, the composition does not.
- **Registrations without `onDispose`**: adding a lifecycle observer, a broadcast receiver or a listener in a `SideEffect` or `LaunchedEffect` with no removal. Use `DisposableEffect` and unregister in `onDispose`.
- **Remembering long-lived objects with the wrong key**: `remember { HeavyController(context) }` without the context as a key keeps a controller bound to a stale context after the context changes.
- **Leaking the host Activity**: in a single-Activity Compose app, leaking the Activity retains the entire composition and all state trees, which is why the Profiler documentation calls Activity leak detection critical for Compose apps.

Collecting flows with `collectAsStateWithLifecycle` and using `LaunchedEffect`, `DisposableEffect` and `rememberUpdatedState` correctly keeps every registration bounded by the composition.

### Q16. How do you catch leaks automatically before release?

Three layers:

1. **LeakCanary in every debug build**, so developers and QA see leaks during normal use. Pair it with a team rule that leak notifications are bugs, not noise.
2. **Instrumentation tests that fail on leaks**: the `leakcanary-android-instrumentation` artifact provides `DetectLeaksAfterTestSuccess` (a JUnit rule) and `LeakAssertions.assertNoLeaks()`. Put them on navigation-heavy flows (open screen, rotate, go back) and run them on a nightly job or a dedicated CI shard, since each heap dump takes seconds.
3. **Growth detection**: repeat a scenario N times in a UI Automator or instrumentation test and compare heap dumps; the LeakCanary 3 alphas ship APIs for this (heap diffing across scenario loops). It catches unbounded caches that LeakCanary 2 cannot see.

Add a cheap fourth layer in review: lint or Detekt rules for `GlobalScope`, `Context` in ViewModels, and static fields of type `Context`, `View` or `Activity`.

### Q17. How would you detect leaks in production, where LeakCanary is not installed?

You cannot ship debug LeakCanary, but you can measure symptoms and sample causes:

- **Exit reasons**: on each start, read `ApplicationExitInfo` and report low-memory kills and, on Android 17, memory-limiter kills (`MemoryLimiter:AnonSwap` in the description on 37.0 and 37.1, also `REASON_MEMORY_LIMITER` from 37.2) with the `pss` and `rss` at death.
- **Session memory metrics**: sample PSS or Java heap usage at the end of key journeys and plot by app version. A leak introduced in a release shows as a step change.
- **Lightweight retained-screen counter**: in release builds, watch destroyed Activities with weak references and report how many are still reachable a while later (no heap dump, just a count and class names). It is cheap and points at the screen.
- **Heap dumps from real users**: `ProfilingManager` (API 35+) can collect heap dumps on request and, on Android 17, through system-side triggers: on `OutOfMemoryError` and on memory anomalies just before the kill. Sample a small percentage, strip or analyse on device, and respect privacy since dumps contain user data.

> [!SENIOR]
> I treat memory like crash rate: a release gate on the Android vitals and exit-reason dashboards. The retained-screen counter is the highest-value piece, because it turns "memory is up 15%" into "`CheckoutActivity` is retained after close on 3% of sessions", which a single engineer can fix in a day.

### Q18. How would you make a large team stop introducing leaks?

Treat leaks as an engineering-system problem, not a series of fixes:

1. **Architecture rules**: no UI types in ViewModels or singletons; long-lived components expose `Flow`s; all concurrency is scoped (`viewModelScope`, `lifecycleScope` with `repeatOnLifecycle`, WorkManager for work that outlives screens); every cache has a bound and an owner. Write these down in the architecture guide.
2. **Static analysis**: Detekt or lint rules for `GlobalScope`, `Context` fields in ViewModels and singletons, static `View` or `Activity` fields, `Handler.postDelayed` in Activities without matching removal.
3. **Tooling by default**: LeakCanary in all debug and QA builds, with the leak notifications routed into the bug tracker by QA.
4. **Tests**: leak-detecting instrumentation tests on core navigation flows in a nightly job; memory benchmarks (PSS after N iterations of a journey) in Macrobenchmark.
5. **Production gates**: exit reasons, memory-limiter kills and a retained-screen metric per release, reviewed like crash rate.
6. **Ownership**: library leaks have an owner who tracks the upstream issue and the workaround.

The trade-off to state: heap-dump-based tests are slow and can be flaky on shared emulators, so they run nightly and on a curated set of flows, while lint and review guidance catch most leaks at almost zero cost.

## Problem solving

### Problem 1: Find and fix every leak in this screen

```kotlin
class LiveScoreActivity : AppCompatActivity() {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var binding: ActivityLiveScoreBinding

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityLiveScoreBinding.inflate(layoutInflater)
        setContentView(binding.root)

        ScoreFeed.instance.addListener(object : ScoreListener {   // process-wide singleton
            override fun onScore(score: String) { binding.score.text = score }
        })

        GlobalScope.launch(Dispatchers.Main) {
            while (true) {
                binding.clock.text = currentMinute()
                delay(60_000)
            }
        }

        handler.postDelayed({ showRatingPrompt() }, 120_000)
        AnalyticsHelper.screen = this                               // static field "for later"
    }

    private fun currentMinute() = "..."
    private fun showRatingPrompt() {}
}
```

#### Solution

Four leaks, each with a different GC root:

1. `ScoreFeed.instance` (static) -> listener list -> anonymous `ScoreListener` -> Activity (through `binding`, which the object uses, so it captures the Activity).
2. `GlobalScope` coroutine with an infinite loop: the main dispatcher's delayed task -> continuation -> lambda -> Activity. It never ends.
3. Main `MessageQueue` -> delayed `Message` -> lambda -> Activity, for two minutes.
4. `AnalyticsHelper.screen` static field -> Activity, forever.

```kotlin
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class LiveScoreActivity : AppCompatActivity() {
    private lateinit var binding: ActivityLiveScoreBinding

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityLiveScoreBinding.inflate(layoutInflater)
        setContentView(binding.root)

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                // 1 and 2: the feed is a Flow and the clock a loop, both stopped on onStop
                // and cancelled for good on onDestroy. Nothing to unregister by hand.
                launch { ScoreFeed.instance.scores.collect { binding.score.text = it } }
                launch {
                    while (true) {
                        binding.clock.text = currentMinute()
                        delay(60_000)
                    }
                }
            }
        }

        // 3: delayed one-off work tied to the Activity's lifecycle.
        lifecycleScope.launch {
            delay(120_000)
            showRatingPrompt()
        }

        // 4: analytics receives a value, not the Activity.
        AnalyticsHelper.trackScreen(name = "live_score")
    }

    private fun currentMinute() = "..."
    private fun showRatingPrompt() {}
}
```

This assumes `ScoreFeed` exposes `scores: Flow<String>` (a `callbackFlow` with `awaitClose` around its old listener API, or a `SharedFlow`). Bonus behaviour fixes worth mentioning: the clock and the feed no longer run while the app is in the background, and the rating prompt can no longer appear on a destroyed screen.

### Problem 2: A release-safe retained Activity monitor

Write a small component for release builds that reports Activities still reachable some time after `onDestroy` (including one caused by a configuration change), without heap dumps. It must not itself keep Activities alive.

#### Solution

```kotlin
import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import java.lang.ref.WeakReference

class RetainedActivityMonitor(
    private val delayMillis: Long = 10_000,
    private val report: (className: String, retainedCount: Int) -> Unit,
) : Application.ActivityLifecycleCallbacks {

    private val handler = Handler(Looper.getMainLooper())
    private val retained = mutableListOf<WeakReference<Activity>>()  // main thread only

    override fun onActivityDestroyed(activity: Activity) {
        // Watch configuration-change destroys too: the old instance must still die, and
        // a ViewModel or singleton holding it is exactly the leak this should catch.
        val ref = WeakReference(activity)
        val className = activity.javaClass.name                       // capture the name, not the Activity
        handler.postDelayed({ check(ref, className) }, delayMillis)
    }

    private fun check(ref: WeakReference<Activity>, className: String) {
        retained.removeAll { it.get() == null }                      // prune collected entries
        if (ref.get() != null) {
            // Still reachable after the delay. Not proof (no GC may have run), so report as a signal
            // and rely on aggregate rates, not individual events.
            retained += ref
            report(className, retained.size)
        }
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
}

// Application.onCreate: registerActivityLifecycleCallbacks(RetainedActivityMonitor(report = analytics::retained))
```

Design points:

- The posted lambda captures the `WeakReference` and a `String`, never the Activity, so the monitor cannot cause the leak it measures.
- Without forcing a GC, "still reachable" can be a false positive if no collection has run. Forcing `Runtime.gc()` in production is not acceptable, so the monitor reports rates per class and per app version; a real leak shows as a class whose rate is far above the others and jumps in one release.
- Cost: one weak reference and one delayed message per destroyed Activity. O(n) pruning over a list that stays tiny.
- The same pattern works for Fragments with `FragmentManager.FragmentLifecycleCallbacks` (`onFragmentViewDestroyed` for view leaks).

### Problem 3: Diagnose a leak from symptoms

QA reports: "Memory grows by about 8 MB every time I open and close the product details screen; after 20 times the app is killed in the background." LeakCanary shows nothing. What is going on and how do you find it?

#### Solution

LeakCanary showing nothing while memory grows per open/close points away from a classic lifecycle leak (LeakCanary would catch a retained Activity, Fragment, view or ViewModel) and toward one of these:

1. **Unbounded reachable growth**: something long-lived accumulates per visit, such as an image cache with no byte limit keyed by URL and size, a list of "recently viewed" objects holding full models with bitmaps, or a `MutableStateFlow<List<...>>` in an application-scoped repository that only ever appends.
2. **Native memory**: bitmaps (API 26+), video players, WebViews or a native SDK allocating per screen and never released. LeakCanary analyses the Java heap graph; native growth only shows indirectly.
3. **A library leak filtered as known**, or a retained object that LeakCanary does not watch automatically (a custom controller or a player instance).

Investigation:

1. `adb shell dumpsys meminfo <package>` before and after 10 open/close cycles. Compare Java Heap, Native Heap and Graphics, and the object counts (Activities, Views, ViewRootImpl). If native grows and Activities stay at 1, it is native or a cache.
2. Profiler heap dump after 1 cycle and after 10 cycles. Sort classes by retained size and look for counts that grow linearly with cycles (`Bitmap`, your model classes, `ExoPlayer` internals). Use the duplicate bitmap filter.
3. For native growth, record native allocations in the Profiler (or Perfetto heapprofd) across a few cycles and look at unreleased allocations by call stack.
4. Watch the suspect objects explicitly with `AppWatcher.objectWatcher.expectWeaklyReachable(player, "player released")` once you know their lifecycle, so LeakCanary covers them from now on.

Typical fixes: bound the cache in bytes, release the player in `onStop` or `onDispose`, call `WebView.destroy()` after removing it from the hierarchy, store ids instead of full models in "recently viewed". Then add a growth test that repeats the scenario and compares heap and PSS, so the bug cannot return silently.

## Recap

- A leak is an object whose lifecycle has ended but which is still reachable from a GC root; cycles are not the problem on ART.
- Every leak is a lifetime mismatch: a long-lived holder (static, singleton, ViewModel, running coroutine, system service, `MessageQueue`) referencing a short-lived object (Activity, Fragment view, View, composition objects).
- Classic leaks: static `Context`, delayed `Handler` messages, listeners not unregistered, Fragment bindings after `onDestroyView`, ViewModels holding UI, `GlobalScope` and uncancelled scopes, `callbackFlow` without `awaitClose`.
- Leaking one `View` leaks its Activity; rotation multiplies leaked Activities; retained size, not shallow size, shows the cost.
- LeakCanary watches lifecycle ends with `KeyedWeakReference`s, waits 5 seconds, runs a GC, dumps the heap at 5 retained objects (1 in the background), and Shark computes the shortest strong path from GC roots.
- Read traces from the root down; the bug is in the `~~~` suspect references between the last `Leaking: NO` and the first `Leaking: YES`.
- Library leaks are still leaks; measure, work around, report upstream and register a matcher.
- Tools: LeakCanary 2.14 (3.0 alphas add heap growth detection), the Profiler heap dump with leak and duplicate bitmap filters, the LeakCanary Profiler task (Quail 2), Perfetto, `dumpsys meminfo` object counts.
- Prevent by design: data flows to the UI through `Flow`s, scoped concurrency with lifecycle awareness, symmetric registration, bounded caches, leak tests in CI and memory metrics in production.
