---
title: Jank, Rendering & ANRs
summary: How to measure, read and fix dropped frames and ANRs on Android, from frame timing, FrameTimeline jank types and JankStats in production, through reading Perfetto traces and the common jank causes in Views and Compose, to every ANR type, how the system detects them, reading ANR traces, Play vitals thresholds and StrictMode as a team guardrail.
level: senior
tags: [android, kotlin, performance, jank, perfetto, jankstats, anr, strictmode, rendering]
checked: 2026-12-23
---

## Overview

"Please use `apply()` here, `commit()` blocks the main thread." The review comment was correct, and the change was merged. Two releases later, Play Console shows ANRs from people who were leaving the settings screen:

```text
at android.app.SharedPreferencesImpl.writeToFile
...
at android.app.QueuedWork.waitToFinish
at android.app.ActivityThread.handleStopActivity
```

`apply()` queues the disk write and returns at once. But when an activity stops, the framework makes the main thread finish every write that is still queued. With a large file on slow storage, that takes seconds, and the next tap gets no answer. Could you name the cause from those three frames?

Jank and ANRs are the same problem at two scales. A frame that misses its deadline by 10 ms is a stutter. A main thread that does not respond to input for 5 seconds is an ANR, a dialog and a hit to Play visibility. Both come from work on the wrong thread, work that is too expensive, or a thread that waits for something it should not.

Choreographer, RenderThread and SurfaceFlinger are explained in the rendering pipeline topic, Looper and MessageQueue in the main thread topic, and recomposition in the Compose performance topic. This topic is about **diagnosis and production practice**:

- How frame timing is defined and measured, in the lab and in the field.
- How to read a Perfetto trace for a janky frame and name the cause.
- The common jank causes in Views and Compose, and how to tell them apart.
- Every ANR type, its threshold, what the system does when it fires, and how to read the trace.
- How Play vitals counts ANRs and slow rendering, and how a team keeps both down.

Senior interviewers rarely ask "what is an ANR". They hand you a trace or a symptom ("ANR rate doubled on one device model after the last release") and watch how you reason.

## How it works under the hood

### Frame deadlines and what "janky" means

Each display refresh opens a window in which the app must produce a frame. At 60 Hz that is about 16.7 ms, at 90 Hz about 11.1 ms, at 120 Hz about 8.3 ms. The app's main thread (input, animation, measure, layout, record display lists) and RenderThread (sync, issue GPU commands, swap buffers) are pipelined, so the deadline is for the frame to be ready for SurfaceFlinger when it composes.

When a frame is late, it is not shown 2 ms late. The previous frame stays on screen for one more refresh, and the user sees a stutter. Android tracks three severities:

| Category | Definition | Where it is used |
| --- | --- | --- |
| Slow frame | Render time above 16 ms | Android vitals slow rendering: sessions with more than 50% slow frames |
| Frozen frame | Render time above 700 ms | Android vitals frozen frames: sessions with more than 0.1% frozen frames |
| ANR | Input not handled within 5 seconds | Android vitals user-perceived ANR rate, a core vital |

The vitals slow-frame definition uses a fixed 16 ms, but on a 120 Hz display a frame of 12 ms is already a missed deadline. Lab and in-app measurement should use the device's actual frame interval.

### Frame timing sources

| Source | Level | What you get | Use |
| --- | --- | --- | --- |
| `FrameTimingMetric` in Macrobenchmark | Lab | `frameDurationCpuMs` and `frameOverrunMs` (Android 12+) percentiles for a journey | Regression tests for scroll and animation |
| Perfetto FrameTimeline (Android 12+) | Lab, deep | Expected and actual timeline per frame, jank type, which layer was late | Root-causing a specific janky frame |
| `FrameMetrics` (`Window.addOnFrameMetricsAvailableListener`, API 24+) | In-app | Per-frame durations by stage (input, animation, layout, draw, sync, GPU) | Building your own telemetry |
| JankStats (`androidx.metrics:metrics-performance`) | In-app, production | Per-frame duration, a jank flag, and the UI state you tagged | Field jank by screen and interaction |
| Android vitals | Production | Slow and frozen frame session rates | External view, by version and device |

Frame overrun is the most useful single number on recent Android: how far past the deadline the frame finished. A positive overrun is a missed frame; a negative one shows how much headroom you had.

### FrameTimeline and jank types

From Android 12, SurfaceFlinger records for each frame when it was **expected** and when it **actually** presented, and classifies a late frame by its cause. Perfetto shows two tracks per app layer: Expected Timeline and Actual Timeline. Colour and the jank type field tell you whose fault it was.

| Jank type | Meaning | Usually means |
| --- | --- | --- |
| App Deadline Missed | The app's frame was not ready in time | Main thread or RenderThread work too long: your problem |
| Buffer Stuffing | The app sent frames faster than they were consumed, so later frames queued | Often follows an earlier late frame; fix the first one |
| SurfaceFlinger CPU or GPU Deadline Missed | The compositor itself was late | System or other layers; rarely your code, unless you have many or large layers |
| Display HAL | The display hardware path was late | Device or driver issue |
| Prediction Error | The scheduler mispredicted the present time | Platform scheduling, not app work |
| Unknown | Could not attribute | Look at surrounding frames |

The skill interviewers look for is to start from the Actual Timeline, pick a frame marked App Deadline Missed, and follow it down to the main thread and RenderThread slices of that frame.

### Reading a janky frame in Perfetto

```mermaid
flowchart TD
  A["Actual Timeline: frame marked App Deadline Missed"] --> B["Main thread: Choreographer doFrame for that vsync"]
  B --> C["Main thread state"]
  C -->|"Running"| D["Look at child slices: input, animation, traversal, measure, layout, draw, Compose recompose"]
  C -->|"Sleeping"| E["Find the waker: lock contention slice, binder reply, another thread"]
  C -->|"Uninterruptible Sleep"| F["Disk I/O or page fault: file, database, class loading"]
  C -->|"Runnable"| G["CPU starved: other threads or processes on the cores"]
  B --> H["RenderThread: DrawFrame, syncFrameState, queueBuffer"]
  H --> I["Long GPU or upload work?"]
  I -->|"yes"| J["Large bitmaps uploaded, complex paths, many layers, overdraw"]
```

Thread states are the heart of it:

| State | What it means | What to look for |
| --- | --- | --- |
| Running | On a CPU, executing | Your code; add trace sections to attribute it |
| Runnable (and Runnable Preempted) | Ready but no CPU free | Too many busy threads, a background thread pool saturating cores, thermal throttling with fewer cores online |
| Sleeping | Waiting voluntarily | A monitor (`Lock contention on ...`), a binder transaction, a `Future.get()`, `runBlocking` |
| Uninterruptible Sleep | Blocked in the kernel, usually I/O | `SharedPreferences` load, database, file read, page faults from code not yet in memory |

Other slices worth recognising: `Lock contention on a monitor lock (owner tid: N)` tells you which thread holds the lock; `binder transaction` paired with `binder reply` in another process tells you which system service you waited for; GC slices on `HeapTaskDaemon` and `WaitForGcToComplete` on your thread tell you allocation pressure stopped you; `Compose:recompose` and composable names appear when composition tracing is enabled.

### Common jank causes

Most jank falls into a short list. Matching the symptom to the list is faster than reading code.

| Cause | Typical symptom in a trace | Views example | Compose example |
| --- | --- | --- | --- |
| Expensive work on the main thread | Long Running slice under `doFrame` with your own code | JSON parsing or sorting in `onBindViewHolder` | Sorting or formatting inside a composable body |
| Inflation and first-time binding | `inflate`, `RV onBindViewHolder`, `RV onCreateViewHolder` slices during scroll | New view types created mid-scroll, deep XML | Heavy item composition when a new item scrolls in |
| Layout storms | Repeated `measure` and `layout`, `requestLayout` in a loop | `wrap_content` text in a list item changing size each bind, nested weights | Reading scroll state in composition, backwards writes, `SubcomposeLayout` in items |
| Image decode and upload | Decode slices on main, long `Upload` or texture work on RenderThread | Decoding full-size bitmaps synchronously | Images loaded without a size, so full-resolution decode |
| Waiting | Main thread Sleeping on a lock or binder | Synchronous `ContentResolver.query` in an adapter | `runBlocking` in a ViewModel getter |
| GC | GC slices, `WaitForGcToComplete` | Allocating `Paint` or `Rect` in `onDraw` | Allocating per frame in `drawBehind` or `graphicsLayer` blocks |
| Uncompiled code | Long slices only on first use, JIT thread busy | First scroll after install | Compose without a Baseline Profile |
| CPU starvation | Main thread Runnable, many busy worker threads | An unbounded executor running image work | Too many `Dispatchers.Default` jobs during scroll |
| GPU and composition | RenderThread long, Display or SurfaceFlinger types | Overdraw, many hardware layers | Many `graphicsLayer` with shadows and clips |

> [!NOTE]
> A useful first split is "always janky" versus "janky the first time". If the first fling after install janks and later flings are smooth, the problem is compilation, first-time inflation or cold caches, and the fixes are a Baseline Profile covering the journey, RecyclerView prefetch or view pools, and warming caches. If every fling janks, it is per-frame work.

### How the system detects ANRs

An ANR is the system deciding that your app is not making progress on something it promised to finish. Different components detect different ANR types:

| ANR type | Detected by | Threshold (documentation and AOSP defaults) | User sees a dialog? |
| --- | --- | --- | --- |
| Input dispatching timed out | `InputDispatcher` in system_server | No response to an input event within 5 s | Yes, if the app is in the foreground |
| No focused window | `InputDispatcher` | An input event arrives, the app is focused but has no focused window for 5 s, typically a slow activity start | Yes |
| Broadcast receiver | ActivityManager broadcast queue | `onReceive` not finished: 10 s for an intent sent with `FLAG_RECEIVER_FOREGROUND`, 60 s for other intents; from Android 14 each can stretch to double when the process is starved of CPU | Background: usually not; the process is killed |
| Executing service | ActivityManager | `onCreate`, `onStartCommand` or `onBind` not finished within "a few seconds" (AOSP: 20 s foreground, 200 s background) | Depends on perceptibility |
| Foreground service start | ActivityManager | `startForeground` not called within 5 s of `startForegroundService` (documented value) | ANR, and the app is crashed |
| Job | JobScheduler | `onStartJob` or `onStopJob` not returning within a few seconds; user-initiated job not calling `setNotification` in time | Silent for apps targeting 13 and lower; explicit from targeting 14 |

The input ANR is the one users see and the only one Play counts as **user-perceived**. It is also the one most apps have the most of.

```mermaid
sequenceDiagram
  participant U as User
  participant ID as InputDispatcher
  participant MT as MainThread
  participant AM as ActivityManager
  U->>ID: touch
  ID->>MT: dispatch MotionEvent
  Note over MT: Busy: long message, lock wait or binder call
  ID->>ID: wait 5 seconds for finish signal
  ID->>AM: report input ANR
  AM->>MT: SIGQUIT to dump all thread stacks
  AM->>AM: collect traces, CPU usage, write ANR report
  AM->>U: show App isn't responding dialog
```

When an ANR fires, the system asks the app's runtime to dump all Java thread stacks (via `SIGQUIT`), records CPU usage, writes the report (visible in a bug report, Play vitals and, from API 30, through `ApplicationExitInfo`), and either shows the dialog or, for a background process, typically kills it.

### Reading an ANR trace

The dump is a snapshot taken **after** the timeout, not at the moment the problem started. That has consequences:

- **The main thread is often in `nativePollOnce`** (idle in the Looper). Often the slow message finished just before the dump, or the ANR was a broadcast or service ANR caused by a slow message that has since completed. It can also mean that the whole phone was overloaded, so the thread got no CPU time. Look at other threads, at "Cpu usage" in the report, and at your own breadcrumbs.
- **Blocked on a monitor**: the stack shows `waiting to lock <0x0a1b2c3d> held by thread 47`. Find thread 47 in the same dump; its stack shows what it does while holding the lock (usually I/O or network). The fix is to stop holding that lock across slow work, or stop the main thread from needing it.
- **In a binder call**: the main thread's top frames are `BinderProxy.transactNative`. The app waited for another process (a system service or another app's provider). Identify which interface from the frames below.
- **In your code, Running**: a genuine long computation on the main thread. Rare in practice but easy to fix.
- **`QueuedWork.waitToFinish`** under `handleStopActivity`, `handleServiceArgs` or `handleStopService`: the main thread waits for pending `SharedPreferences.apply()` writes to reach disk. `apply` is asynchronous, but the framework flushes pending writes at these lifecycle points on the main thread.

Thread states in the dump (`Runnable`, `Native`, `Waiting`, `TimedWaiting`, `Blocked`, `Sleeping`) map to what the thread was doing; `Blocked` is the one that points at lock contention.

### Play vitals and how ANRs are counted

| Metric | Definition | Bad behaviour threshold |
| --- | --- | --- |
| ANR rate | Share of daily active users with any ANR | Not a core vital, but watch it |
| User-perceived ANR rate | Share of daily active users with at least one `Input dispatching timed out` ANR | 0.47% overall, 8% on any single device model (core vital) |
| Slow rendering | Sessions where more than 50% of frames took over 16 ms | Reported, not a core vital |
| Frozen frames | Sessions where more than 0.1% of frames took over 700 ms | Reported, not a core vital |

Crossing a core vital threshold can reduce the app's visibility on Play and can show a warning on the store listing for affected devices. The per-device threshold matters: a single popular low-end model with an 8% user-perceived ANR rate is enough to trigger it, even if the overall rate is fine.

### StrictMode as a guardrail

StrictMode catches the causes of jank and ANRs before they reach users: disk and network I/O on the main thread, slow calls you mark, unbuffered I/O, and process-wide issues such as leaked closeables. The main thread topic explains the policies. The team-level questions are:

- **Where it runs**: debug builds and instrumented tests, never release (penalties are expensive and some, such as `penaltyDeath`, are destructive).
- **What happens on a violation**: `penaltyListener` (API 28+) hands you the `Violation`, so you can log it with a stack signature, count it, and fail a test run on new violations instead of crashing every developer's app.
- **Allow-listing**: some violations come from libraries or unavoidable startup reads. An allow-list by stack signature keeps the signal useful. Untracked violations are the real problem: a StrictMode that everyone ignores is worse than none.

## Code examples

### JankStats in production, tagged by screen and interaction

```kotlin
import android.app.Activity
import android.os.Build
import android.view.View
import androidx.metrics.performance.FrameData
import androidx.metrics.performance.JankStats
import androidx.metrics.performance.PerformanceMetricsState
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

// Aggregates per state instead of shipping every frame: cheap and privacy friendly.
class JankAggregator {
    private class Counter {
        val frames = AtomicLong()
        val janky = AtomicLong()
        val frozen = AtomicLong()
    }

    private val counters = ConcurrentHashMap<String, Counter>()

    fun record(frame: FrameData) {
        // States are key:value pairs we put on the holder, for example "screen:Feed".
        val key = frame.states.joinToString("|") { "${it.key}:${it.value}" }.ifEmpty { "none" }
        val c = counters.getOrPut(key) { Counter() }
        c.frames.incrementAndGet()
        if (frame.isJank) c.janky.incrementAndGet()
        if (frame.frameDurationUiNanos > 700_000_000L) c.frozen.incrementAndGet()
    }

    // Called when the app goes to the background; the caller uploads and resets.
    fun drain(): Map<String, Triple<Long, Long, Long>> =
        counters.mapValues { (_, c) ->
            Triple(c.frames.getAndSet(0), c.janky.getAndSet(0), c.frozen.getAndSet(0))
        }
}

class JankTracker(private val aggregator: JankAggregator) {
    private var jankStats: JankStats? = null

    fun attach(activity: Activity, sampled: Boolean) {
        if (!sampled) return // e.g. 10% of sessions, decided once per session
        // Call after setContentView or setContent: the window needs a decor view.
        // The listener is called for every frame: keep it cheap and allocation-light.
        val stats = JankStats.createAndTrack(activity.window) { frame ->
            aggregator.record(frame)
        }
        // A frame counts as jank when it takes longer than twice the frame interval (the default).
        stats.jankHeuristicMultiplier = 2f
        jankStats = stats
    }

    fun setTracking(enabled: Boolean) {
        // Pause while the activity is not visible, for example from onPause and onResume.
        jankStats?.isTrackingEnabled = enabled
    }

    companion object {
        fun putScreen(view: View, screen: String) {
            PerformanceMetricsState.getHolderForHierarchy(view).state?.putState("screen", screen)
        }

        fun putInteraction(view: View, interaction: String?) {
            val state = PerformanceMetricsState.getHolderForHierarchy(view).state ?: return
            if (interaction == null) state.removeState("interaction")
            else state.putState("interaction", interaction)
        }
    }
}
```

`isJank` uses the heuristic multiplier against the device's frame interval, so the same code is correct on 60 Hz and 120 Hz devices. Report janky frame percentage per state per app version, and look at the worst states, not the global average.

### Tagging state from Compose

```kotlin
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalView
import androidx.metrics.performance.PerformanceMetricsState

@Composable
fun TrackScreen(name: String) {
    val view = LocalView.current
    LaunchedEffect(view, name) {
        // The next screen overwrites the value. Removing it on dispose would be a bug: the old
        // screen leaves after the transition and would erase the new screen's tag.
        PerformanceMetricsState.getHolderForHierarchy(view).state?.putState("screen", name)
    }
}

@Composable
fun TrackScrolling(listState: LazyListState, listName: String) {
    val view = LocalView.current
    LaunchedEffect(listState, listName) {
        val holder = PerformanceMetricsState.getHolderForHierarchy(view)
        // snapshotFlow reads scroll state outside composition: no recomposition per frame.
        try {
            snapshotFlow { listState.isScrollInProgress }.collect { scrolling ->
                if (scrolling) holder.state?.putState("scrolling", listName)
                else holder.state?.removeState("scrolling")
            }
        } finally {
            holder.state?.removeState("scrolling") // the list left the screen mid-scroll
        }
    }
}
```

Now a janky frame is reported as `screen:Feed|scrolling:FeedList`, which is exactly what you need to decide where to look.

### Removing lock contention between the main thread and a worker

```kotlin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers

// Before: the main thread calls current() while refresh() holds the lock during network I/O.
class SessionStoreBefore(private val api: SessionApi) {
    private val lock = Any()
    private var session: Session? = null

    fun current(): Session? = synchronized(lock) { session } // main thread blocks here

    fun refresh() = synchronized(lock) {
        session = api.fetchBlocking() // lock held for the whole network call
    }
}

// After: readers never take a lock; the slow work happens outside any shared monitor.
class SessionStore(private val api: SessionApi) {
    private val _session = MutableStateFlow<Session?>(null)
    val session: StateFlow<Session?> = _session.asStateFlow()

    // StateFlow.value is a volatile read: safe and non-blocking on the main thread.
    fun current(): Session? = _session.value

    suspend fun refresh() {
        val fresh = withContext(Dispatchers.IO) { api.fetchBlocking() }
        _session.value = fresh // publish atomically, no lock held during I/O
    }
}

data class Session(val token: String)
interface SessionApi { fun fetchBlocking(): Session }
```

This is the most common hidden ANR pattern: nothing on the main thread looks slow, but it shares a monitor with a thread doing I/O.

### Replacing SharedPreferences writes that block lifecycle transitions

```kotlin
import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

// One DataStore instance per file per process, declared at top level.
private val Context.uiPrefs by preferencesDataStore(name = "ui_prefs")

private val LAST_SEEN = longPreferencesKey("last_seen_ms")

class LastSeenRepository(private val context: Context) {
    // Before: prefs.edit().putLong(...).apply() in onStop. apply() is async, but
    // ActivityThread waits for pending apply() writes in QueuedWork when the activity stops,
    // on the main thread. Many or large writes there produce ANRs on slow storage.

    // After: DataStore writes on its own coroutine scope; lifecycle callbacks never wait for it.
    suspend fun markSeen(nowMs: Long) {
        context.uiPrefs.edit { it[LAST_SEEN] = nowMs }
    }

    val lastSeen = context.uiPrefs.data.map { it[LAST_SEEN] ?: 0L }

    suspend fun lastSeenOnce(): Long = lastSeen.first()
}
```

### Collecting ANR traces from ApplicationExitInfo on the next launch

```kotlin
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.core.content.edit

@RequiresApi(Build.VERSION_CODES.R)
class AnrReporter(
    private val context: Context,
    private val uploader: (signature: String, mainThread: String, timestamp: Long) -> Unit,
) {
    private val prefs = context.getSharedPreferences("anr_reporter", Context.MODE_PRIVATE)

    // Run on a background thread after startup.
    fun reportNewAnrs() {
        val am = context.getSystemService(ActivityManager::class.java)
        val lastReported = prefs.getLong("last_ts", 0L)
        val anrs = am.getHistoricalProcessExitReasons(context.packageName, 0, 10)
            .filter { it.reason == ApplicationExitInfo.REASON_ANR && it.timestamp > lastReported }

        for (info in anrs) {
            val trace = info.traceInputStream?.bufferedReader()?.use { it.readText() } ?: continue
            val main = extractMainThread(trace)
            uploader(signatureOf(main), main, info.timestamp)
        }
        anrs.maxOfOrNull { it.timestamp }?.let { ts -> prefs.edit { putLong("last_ts", ts) } }
    }

    // The dump lists threads as blocks starting with a quoted name; "main" is the UI thread.
    private fun extractMainThread(trace: String): String =
        trace.split("\n\n").firstOrNull { it.startsWith("\"main\"") } ?: "main thread not found"

    // Group ANRs by the top frames and lock lines. Lock addresses and thread ids differ in
    // every dump, so strip them or identical ANRs would never share a signature.
    private fun signatureOf(mainThread: String): String =
        mainThread.lineSequence()
            .map { it.trim() }
            .filter { it.startsWith("at ") || it.startsWith("- waiting to lock") }
            .take(6)
            .joinToString(" > ") { it.replace(lockIds, "") }

    private val lockIds = Regex("<0x[0-9a-f]+>|held by thread \\d+")
}
```

The signature includes the "waiting to lock" line without its address and thread id, so contention ANRs on the same code cluster together. When the main thread is in `nativePollOnce`, flag the report separately: the main thread was idle when the dump was taken, so its stack doesn't show the culprit.

### StrictMode wired for a team

```kotlin
import android.app.Application
import android.os.Build
import android.os.StrictMode
import android.os.strictmode.Violation
import android.util.Log
import java.util.concurrent.Executors

class DebugApp : Application() {

    override fun onCreate() {
        if (BuildConfig.DEBUG && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val executor = Executors.newSingleThreadExecutor()
            StrictMode.setThreadPolicy(
                StrictMode.ThreadPolicy.Builder()
                    .detectDiskReads()
                    .detectDiskWrites()
                    .detectNetwork()
                    .detectCustomSlowCalls()
                    .detectUnbufferedIo()
                    .penaltyListener(executor, ::onViolation)
                    .build(),
            )
            StrictMode.setVmPolicy(
                StrictMode.VmPolicy.Builder()
                    .detectLeakedClosableObjects()
                    .detectActivityLeaks()
                    .penaltyListener(executor, ::onViolation)
                    .build(),
            )
        }
        super.onCreate()
    }

    private fun onViolation(v: Violation) {
        // The top frames are always StrictMode and file APIs: skip them to reach the caller.
        val signature = v.stackTrace
            .filterNot { f -> listOf("android.", "java.", "libcore.").any(f.className::startsWith) }
            .take(8)
            .joinToString(" > ") { "${it.className}.${it.methodName}" }
        if (StrictModeAllowList.matches(signature)) return
        Log.w("StrictMode", "${v.javaClass.simpleName}: $signature", v)
        // Instrumented test runs read this registry and fail on new signatures.
        StrictModeRegistry.record(signature)
    }
}

object StrictModeAllowList {
    // Reviewed entries only, each with an owner and a ticket in the comment.
    private val known = listOf("com.thirdparty.sdk.Init.loadConfig")
    fun matches(signature: String) = known.any { signature.contains(it) }
}

object StrictModeRegistry {
    private val seen = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    fun record(signature: String) { seen += signature }
    fun snapshot(): Set<String> = seen.toSet()
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"The main thread is in `nativePollOnce`, so the ANR is a system bug."** The dump is taken after the timeout. An idle main thread often means the slow work already finished, or the ANR type was a broadcast or service timeout caused by earlier slow messages. An overloaded phone is possible too, but it is the last thing to blame. Look at the ANR type, other threads, CPU usage in the report and your breadcrumbs.

> [!TRAP]
> **"`apply()` is asynchronous, so SharedPreferences cannot cause ANRs."** The framework waits for pending `apply()` writes on the main thread when an activity stops, a service handles a command or a service stops. Slow storage plus many writes produces ANRs whose stacks show `QueuedWork.waitToFinish`. Move to DataStore or write less often.

> [!TRAP]
> **Treating every ANR type as user-perceived.** Play's user-perceived ANR rate counts only `Input dispatching timed out`. Broadcast and service ANRs still matter (they kill work and often the process), but the core vital moves with input ANRs, so prioritise those first.

> [!TRAP]
> **Measuring jank in a debug build.** Debug builds skip R8 and run less optimised code with extra checks, and Compose in debug is much slower than in release. Jank findings from a debug build are often fiction. Use a minified release-like build with a Baseline Profile.

> [!TRAP]
> **Using a fixed 16 ms threshold on a 120 Hz device.** At 120 Hz the deadline is about 8.3 ms. FrameTimeline uses the real deadline; a homegrown "frame > 16 ms" counter misses every late frame between 8.3 and 16 ms. JankStats starts from the real interval too, but its default multiplier of 2 also flags only frames over about 16.7 ms at 120 Hz, so lower `jankHeuristicMultiplier` if you want to count single missed deadlines.

> [!TRAP]
> **Fixing Buffer Stuffing frames.** Buffer Stuffing is usually a consequence of an earlier late frame. Find the first App Deadline Missed frame in the sequence and fix that.

> [!WARNING]
> A watchdog or ANR detector that reads `MessageQueue` internals by reflection breaks on Android 17's lock-free MessageQueue for apps targeting API 37. Use public signals: posting to the main Handler from a background thread and timing it, `Looper.setMessageLogging`, `ApplicationExitInfo` and `ProfilingManager`.

> [!WARNING]
> An unbounded background thread pool can cause jank without ever touching the main thread: it starves the main thread and RenderThread of CPU, which shows as Runnable time. Bound image and parsing pools, and lower the priority of bulk work.

## Interview questions

### Q1. What is jank, precisely, and how is it measured?

Jank is a frame that misses its presentation deadline, so the previous frame stays on screen for an extra refresh. The deadline depends on the refresh rate: about 16.7 ms at 60 Hz and 8.3 ms at 120 Hz.

It is measured at several levels: Macrobenchmark's `FrameTimingMetric` in the lab (frame CPU duration and overrun percentiles), Perfetto's FrameTimeline for individual frames with a jank type, JankStats or `FrameMetrics` in the app for field data tagged with UI state, and Android vitals for slow frames (over 16 ms in more than half of a session's frames) and frozen frames (over 700 ms in more than 0.1%).

### Q2. What does a frame's lifecycle look like between the main thread and RenderThread, and where can it be late?

On vsync, Choreographer runs input, animation and traversal callbacks on the main thread: measure, layout, and recording display lists (or Compose's composition, layout and draw phases). Then the main thread syncs the frame state to RenderThread, which issues GPU commands and queues the buffer; SurfaceFlinger composes it on a later vsync.

It can be late on the main thread (too much work, waiting on a lock or I/O), on RenderThread (texture uploads, complex paths, many layers), on the GPU, or in composition. FrameTimeline's jank type tells you which side: App Deadline Missed is yours, SurfaceFlinger and Display HAL types usually are not.

### Q3. How do you read a janky frame in a Perfetto trace?

I open the app's Actual Timeline, find a frame marked App Deadline Missed, and line it up with the main thread's `Choreographer#doFrame` for that vsync and RenderThread's `DrawFrame`. Then I look at thread states before slices. Running: attribute with child slices and my own trace sections. Sleeping: find the `Lock contention` slice and its owner thread, or the binder transaction and which service replied. Uninterruptible Sleep: I/O or page faults. Runnable: CPU starvation, so I look at what else was running.

> [!SENIOR]
> The senior habit is to check several janky frames before concluding. One frame can be an outlier; a pattern across ten frames in the same journey is a cause.

### Q4. What is FrameTimeline, and what do its jank types tell you?

From Android 12, SurfaceFlinger records the expected and actual present time of every frame per layer, and classifies late frames. App Deadline Missed means the app was late. Buffer Stuffing means frames queued up, usually after an earlier late frame. SurfaceFlinger CPU or GPU Deadline Missed and Display HAL point at the compositor or hardware. Prediction Error is a scheduling misprediction.

It changes triage: instead of guessing whether the app or the system was at fault, I filter for App Deadline Missed frames and only investigate those.

### Q5. How do you measure jank in production?

JankStats from AndroidX. It reports per-frame durations and an `isJank` flag computed against the device's real frame interval, plus the UI state I tag through `PerformanceMetricsState` (screen, scrolling list, running animation). I aggregate in the app (frames, janky frames, frozen frames per state), sample a share of sessions, and upload counters when the app goes to the background.

The output is "janky frame percentage by screen and interaction, by version and device tier". Android vitals gives the external view, but it cannot tell me which screen; JankStats can.

### Q6. Name the most common causes of jank in a RecyclerView, and how you would confirm each.

- **Expensive binding**: formatting, parsing or diffing in `onBindViewHolder`. Confirmed by long `RV onBindViewHolder` slices (`RV OnBindView` before RecyclerView 1.4). Fix by precomputing in the ViewModel and using `DiffUtil` off the main thread (`ListAdapter`).
- **Inflation during scroll**: `RV onCreateViewHolder` slices when new view types appear. Fix with fewer view types, a shared `RecycledViewPool` for nested lists, and relying on RecyclerView's prefetch.
- **Layout storms**: `wrap_content` items that change size on bind, causing `requestLayout` up the tree. Fix with fixed sizes where possible and `setHasFixedSize(true)` when the list's size does not depend on its content.
- **Image decode**: full-size decodes or decodes on the main thread. Fix with an image library loading at the target size.
- **Allocation churn**: GC slices during scroll. Fix by avoiding per-bind allocations.

### Q7. What are the Compose-specific causes of jank, briefly?

Reading fast-changing state (scroll offset, animation value) in composition instead of layout or draw, which recomposes every frame; unstable parameters that stop skipping; heavy work in composable bodies; backwards writes; missing keys and content types in lazy lists, so items are not reused well; and running without a Baseline Profile, which makes first composition slow. The Compose Performance topic covers each in depth; in a trace, enabling composition tracing shows which composables recompose and how long they take.

### Q8. What ANR types exist, and what are their thresholds?

- **Input dispatching timed out**: no response to a key or touch within 5 s. Includes the "no focused window" case, where the app is focused but its window is not ready, often a slow activity start.
- **Broadcast receiver**: `onReceive` not finished in time (AOSP defaults): 10 s for foreground-priority intents (`FLAG_RECEIVER_FOREGROUND`), 60 s for the rest. From Android 14 each can stretch to double when the process is starved of CPU.
- **Executing service**: `onCreate`, `onStartCommand` or `onBind` not finishing in time (AOSP defaults of 20 s foreground and 200 s background).
- **Foreground service start**: `startForeground` not called within 5 s of `startForegroundService`, which also crashes the app.
- **Job**: `onStartJob` or `onStopJob` not returning within a few seconds, or a user-initiated job not calling `setNotification` in time. Explicit for apps targeting Android 14 and higher.

Only input ANRs count toward Play's user-perceived ANR rate.

### Q9. What happens inside the system when an ANR fires?

The detecting component (InputDispatcher or ActivityManager) reports it to ActivityManager, which sends `SIGQUIT` to the app so ART dumps every thread's stack, collects CPU usage for the app and system, and writes the ANR report. For a foreground or perceptible app it shows the "isn't responding" dialog; for a background process it usually kills it without a dialog. The report reaches Play vitals and, from API 30, the app itself through `ApplicationExitInfo` with `REASON_ANR` and a trace stream.

### Q10. Walk me through reading an ANR trace.

First the ANR type and timestamp, because that tells me which callback or event timed out. Then the main thread's stack:

- In my code and Runnable: a long computation. Fix by moving it off.
- `Blocked`, `waiting to lock <0x...> held by thread N`: find thread N's stack and see what it does while holding the lock.
- In `BinderProxy.transactNative`: a cross-process call. Identify the service and move the call off the main thread or cache its result.
- In `QueuedWork.waitToFinish`: pending `SharedPreferences.apply()` writes.
- In `nativePollOnce`: idle at dump time. Often the culprit just finished, but the phone may be overloaded or another thread responsible, so I look at CPU usage, other threads and breadcrumbs.

Then I group by signature across many reports, because one trace can be misleading but a cluster of 300 with the same top frames is a cause.

### Q11. Why can an ANR show the main thread idle, and what do you do?

Because the stack is captured after the timeout. If a long message ran for 6 seconds and then finished, the input ANR fired at 5 seconds but the dump, a moment later, shows the Looper waiting. It also happens for broadcast and service ANRs, where the timed-out callback may be queued behind earlier slow messages that have since completed.

So I add context: main-thread message timing with `Looper.setMessageLogging` sampled in a share of sessions, breadcrumbs of recent lifecycle events, and, where available, `ProfilingManager` traces. These show what ran in the seconds before the dump.

### Q12. How does lock contention cause ANRs, and how do you design it away?

The main thread calls something innocent, such as a getter on a repository, which takes a monitor. A background thread holds that monitor while doing network or disk I/O. The main thread sleeps until the I/O finishes; on a slow network that exceeds 5 seconds.

Design rules: never hold a lock across I/O; give readers a lock-free view of state (an immutable snapshot in a `StateFlow` or `@Volatile` reference) and let writers publish atomically; prefer confinement (one coroutine or actor owns the state) to shared locks; and review any `synchronized` reachable from the main thread.

> [!SENIOR]
> I look for this class of bug in code review by asking "can the main thread reach this lock, and can anyone hold it across I/O?" It finds more ANRs than profiling does.

### Q13. What are Play's ANR and rendering thresholds, and why does the per-device threshold matter?

User-perceived ANR rate, a core vital, has a bad behaviour threshold of 0.47% of daily active users overall and 8% on any single device model. Slow rendering (sessions with more than half their frames over 16 ms) and frozen frames (sessions with more than 0.1% of frames over 700 ms) are reported but not core vitals.

The per-device threshold matters because a single popular low-end model can cross it while the overall rate looks healthy, and that can affect visibility and show a warning to users of that device. I review ANR rate by device model, not just the average.

### Q14. How do you use StrictMode in a team without it becoming noise?

Enable it in debug builds and instrumented tests with `penaltyListener` rather than `penaltyDeath`, so violations are logged with a stack signature and counted. Keep a reviewed allow-list for known library violations, each with an owner. In CI, instrumented tests fail on new signatures not on the list. That turns StrictMode from a log nobody reads into a regression gate for main-thread I/O.

### Q15. A user-perceived ANR rate doubled on one device model after a release. How do you investigate?

1. Confirm the scope in vitals: one model, this version only, which ANR clusters grew.
2. Read the cluster's traces: what is the main thread doing? If it is a binder call, it may be a vendor service slow on that model. If it is I/O, that model may have slow storage or a full disk. If it is a lock, find the holder.
3. Diff the release for changes on that path: a new SDK, a new database query on startup, a new broadcast receiver.
4. Reproduce on that model or a similar one, with a trace.
5. Mitigate quickly if needed: a remote flag to disable the new feature on that model, or halt the staged rollout.

The common root cause for one-model regressions is a code path that was always marginal (synchronous I/O or binder on the main thread) and became an ANR on hardware that is slower at that one thing.

### Q16. How would you detect main-thread stalls shorter than an ANR in production?

JankStats gives frozen frames tagged by state, which catches stalls over 700 ms during visible UI. For stalls outside frames (between a tap and the next screen), a sampled main-thread watchdog that posts to the main Looper and measures latency catches anything over a threshold, say 1 second, and captures the main thread's stack at that moment. `ProfilingManager` (API 35+) can capture system traces on request, and Android 17 adds anomaly triggers. All of these are sampled, because capturing stacks for every user is costly.

### Q17. When is moving work off the main thread not enough to fix jank?

When the problem is CPU starvation or GPU work. If a background pool saturates every core during scroll, the main thread spends time Runnable even though its own work is small. If RenderThread is slow uploading large textures or drawing complex paths, the main thread may be idle while frames are late. And if the main thread waits for the background result synchronously, nothing improved. The fixes there are bounding pools, lowering background priority during interactions, smaller bitmaps or hardware bitmaps, and making the main thread never wait.

### Q18. How would you run an ANR and jank reduction programme for a large app?

- **Visibility**: user-perceived ANR rate and slow and frozen frame rates by version and device model in the release dashboard; JankStats by screen; ANR clusters from vitals and `ApplicationExitInfo`.
- **Triage**: rank clusters by affected users, assign owners by code area, and fix the top five clusters each cycle. A few clusters usually account for most ANRs.
- **Prevention**: StrictMode as a CI gate, lint rules for main-thread I/O and `runBlocking` on the main thread, review guidelines on locks and binder calls, and Macrobenchmark frame timing tests for key journeys.
- **Release safety**: staged rollouts with ANR rate as a halt criterion, and remote flags for risky features.

> [!SENIOR]
> The senior framing is that ANRs are mostly architecture, not hot spots: shared locks, synchronous repositories and work scheduled on the main Looper by default. A programme that only fixes clusters will see new ones every release; one that changes the defaults (suspend APIs, state snapshots, no I/O reachable from the main thread) gets the rate down and keeps it there.

## Problem solving

### Problem 1: Diagnose this ANR

An ANR report from vitals, user-perceived, appears on many devices after a release that added "sync on resume". The main thread stack (trimmed):

```text
"main" prio=5 tid=1 Blocked
  at com.example.data.AccountRepository.currentAccount(AccountRepository.kt:41)
  - waiting to lock <0x0b3a9c2e> (a java.lang.Object) held by thread 38
  at com.example.home.HomeViewModel.onResume(HomeViewModel.kt:77)
  at com.example.home.HomeFragment.onResume(HomeFragment.kt:52)
  ...
"DefaultDispatcher-worker-3" prio=5 tid=38 Native
  at java.net.SocketInputStream.socketRead0(Native method)
  ...
  at okhttp3.internal.connection.RealCall.execute(RealCall.kt:154)
  at com.example.data.AccountRepository.syncBlocking(AccountRepository.kt:63)
  - locked <0x0b3a9c2e> (a java.lang.Object)
  at com.example.data.SyncOnResume$run$1.invokeSuspend(SyncOnResume.kt:22)
```

Explain the ANR and fix the design.

#### Solution

The main thread, in `onResume`, calls `AccountRepository.currentAccount()`, which needs a monitor. Thread 38 (a `Dispatchers.Default` worker) holds that monitor inside `syncBlocking` while it waits for a socket read. When the network is slow, the main thread waits longer than 5 seconds for the lock, and the next touch event times out: an input ANR.

Three problems to fix:

1. **A lock held across network I/O.** Do the network call without the lock, then publish the result atomically.
2. **The main thread takes a lock at all.** Readers should get a snapshot: expose `StateFlow<Account?>` and read `.value`, or collect it in the ViewModel.
3. **Blocking network on `Dispatchers.Default`.** Blocking I/O belongs on `Dispatchers.IO`, or better, a suspend API.

```kotlin
class AccountRepository(private val api: AccountApi) {
    private val _account = MutableStateFlow<Account?>(null)
    val account: StateFlow<Account?> = _account.asStateFlow()

    // Non-blocking read for any thread.
    fun currentAccount(): Account? = _account.value

    // One sync at a time: a caller that finds one running skips instead of queueing.
    private val syncMutex = Mutex()

    suspend fun sync() {
        if (!syncMutex.tryLock()) return // a sync is already running
        try {
            val fresh = api.fetchAccount() // suspend, Retrofit
            _account.value = fresh
        } finally {
            syncMutex.unlock()
        }
    }
}
```

The `Mutex` here guards only "is a sync running", never a value the main thread reads, and a suspended coroutine does not block any thread. Complexity is unchanged; the ANR disappears because the main thread no longer waits for anything.

### Problem 2: The feed janks only on the first scroll

On a mid-range device, the first fling through the feed after a fresh install drops many frames; later flings are smooth. Release build, Compose `LazyColumn`, images through Coil. A trace of the first fling shows long `Compose:recompose` slices for new items, the JIT thread busy, and some `Lock contention` on the image disk cache. What do you do?

#### Solution

"Only the first time" points at cold state rather than per-frame work:

1. **Uncompiled code**: the JIT thread being busy during the first fling means item composition runs interpreted. Check that the Baseline Profile journey actually scrolls the feed. If the generator only does startup, add a scroll journey (it belongs in the Baseline Profile, not the startup profile). Verify with a Macrobenchmark scroll test using `FrameTimingMetric` under `CompilationMode.None()` versus `Partial(BaselineProfileMode.Require)`.
2. **First-time composition of new item types**: make sure items have `contentType` so composition can be reused across items, and check that pausable composition in prefetch is doing its job by not making each item's first composition too heavy (precompute display strings in the ViewModel).
3. **Disk cache contention**: the image library opening its disk cache lazily on the first request. Warm the image loader (create the shared `ImageLoader`, touch the disk cache) in the background after startup, so the first fling does not pay for it.

Then measure: P90 `frameOverrunMs` for the first fling in a cold-install benchmark before and after. The expectation is that the profile fix moves the most.

### Problem 3: Design an in-app ANR early warning

Play vitals data arrives with a delay. Design a client-side mechanism that tells you within hours of a staged rollout starting that ANRs are rising, without hurting performance or privacy.

#### Solution

Components:

- **Collector**: on each launch, on a background thread after the first frame, read `getHistoricalProcessExitReasons` (API 30+) for `REASON_ANR` entries newer than the last reported timestamp. Extract the main thread's stack from `traceInputStream` and compute a signature from the top app frames and any "waiting to lock" line.
- **Payload**: version code, device model, Android version, ANR signature, whether the app was in the foreground at the time if known, and timestamp. No user data, no full trace by default; full traces for a small sample, scrubbed of thread names that could contain user content.
- **Rate**: the denominator is sessions per version per device model, which the app already reports. The backend computes ANRs per thousand sessions per version.
- **Alerting**: compare the new version's rate to the previous version over the same rollout cohort size, with a minimum session count before alerting. Alert per top signature as well as overall, so one new cluster is visible even if the total moves little.
- **Action**: the alert links to the cluster's sample traces, and the rollout tooling can halt the staged rollout.

Cost: one system call and a small read per launch, off the main thread. The trade-off is completeness: exits recorded for processes that were killed before the next launch are still captured (the system keeps a bounded history), but users who never relaunch are not, which is why vitals stays the source of truth and this is an early warning.

## Recap

- A frame is janky when it misses its deadline for the device's refresh rate (8.3 ms at 120 Hz). Vitals counts slow frames (over 16 ms in more than 50% of a session's frames) and frozen frames (over 700 ms in more than 0.1%).
- In Perfetto, start from FrameTimeline's App Deadline Missed frames, then read thread states: Running is work, Sleeping is a wait, Uninterruptible Sleep is I/O, Runnable is starvation.
- JankStats in production with state tags (screen, interaction) tells you where users see jank; aggregate in the app and sample.
- Common jank causes: main-thread work, inflation or first composition, layout storms, image decode, waiting on locks or binder, GC churn, uncompiled code, CPU starvation, GPU-heavy layers. "Only the first time" points at compilation and cold caches.
- ANR types: input (5 s, the only user-perceived type), broadcast (10 s for foreground-priority intents, 60 s otherwise), service (20 s foreground, 200 s background), foreground service start (5 s), jobs. Background ANRs usually kill the process silently.
- ANR traces are taken after the timeout: `nativePollOnce` means the main thread was idle by then, often because the culprit just finished; `waiting to lock ... held by thread N` means find thread N; `QueuedWork.waitToFinish` means `SharedPreferences.apply()`.
- User-perceived ANR rate thresholds: 0.47% overall, 8% per device model. Review by device model.
- StrictMode belongs in debug builds and CI with `penaltyListener`, signatures and an allow-list. Design rules (no locks across I/O, lock-free reads on the main thread) prevent more ANRs than any profiler.
