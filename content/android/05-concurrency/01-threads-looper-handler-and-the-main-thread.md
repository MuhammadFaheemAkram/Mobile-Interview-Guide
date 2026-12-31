---
title: Threads, Looper, Handler & the Main Thread
summary: How the Android main thread runs on a Looper and MessageQueue, how Handlers post work, how Choreographer fits in, why blocking causes jank and ANRs, and how Dispatchers.Main sits on top of it all.
level: core
tags: [android, kotlin, concurrency, looper, handler, main-thread, messagequeue, choreographer, strictmode]
checked: 2026-12-23
---

## Overview

Every Android app process has one thread that owns the UI: the **main thread**. It is not special because of its name. It is special because it runs a **Looper**, an endless loop that takes **Messages** from a **MessageQueue** and hands each one to the **Handler** that posted it. Activity lifecycle callbacks, view traversals (measure, layout, draw), broadcast `onReceive`, service callbacks and every `Dispatchers.Main` coroutine resumption are messages on that one queue. Input events reach the same loop through a file descriptor it polls, so they wait their turn too.

That single fact explains most of what interviewers probe here:

- **Jank**: if one message takes longer than the frame budget (16.7 ms at 60 Hz, 8.3 ms at 120 Hz), the next frame's traversal message runs late and a frame is dropped.
- **ANRs**: if the main thread cannot handle an input event within 5 seconds, the system shows "Application Not Responding".
- **Ordering**: `post {}` does not run "now"; it runs after everything already queued.
- **Leaks**: a delayed message holds its Handler, which can hold an Activity.
- **Coroutines**: `Dispatchers.Main` is a thin `CoroutineDispatcher` over a Handler on the main Looper, so everything here still applies when you write `withContext(Dispatchers.Main)`.

Interviewers ask this topic to check that you understand the machine under the frameworks. A senior answer can say what happens between `handler.post(runnable)` and `runnable.run()`, why `Dispatchers.Main.immediate` exists, why AsyncTask was deprecated, and what changed in Android 17 when the MessageQueue went lock-free.

## How it works under the hood

### Threads in an app process

When you tap an app icon, the system forks the **Zygote** process, and the child becomes your app process. The thread that starts in the child calls `ActivityThread.main()`, which becomes the main thread. A typical process also has:

| Thread | Purpose |
| --- | --- |
| `main` | Runs the main Looper: lifecycle, input, traversals, your UI code |
| `RenderThread` | Replays display lists on the GPU so the main thread can move on (hardware acceleration) |
| `Binder:...` threads | Receive incoming IPC from system services and other apps; most calls are forwarded to the main thread as messages |
| `HeapTaskDaemon`, `FinalizerDaemon`, `ReferenceQueueDaemon` | ART garbage collection and reference processing |
| `Jit thread pool` | ART JIT compilation |
| `DefaultDispatcher-worker-N` | Kotlin coroutine `Dispatchers.Default` and `Dispatchers.IO` workers, once you use them |
| `OkHttp ...`, `arch_disk_io_N` and others | Library thread pools |

You will see all of these in a Perfetto trace or the Android Studio CPU profiler. The rule is simple: only the main thread may touch the View hierarchy (the framework enforces it with `CalledFromWrongThreadException` in `ViewRootImpl.checkThread()`), and the main thread must never block.

### How the main thread starts its loop

`ActivityThread.main()` does roughly this (simplified from AOSP):

```java
public static void main(String[] args) {
    Looper.prepareMainLooper();           // create the Looper and MessageQueue for this thread
    ActivityThread thread = new ActivityThread();
    thread.attach(false, startSeq);       // Binder call to ActivityManagerService: "I am alive"
    Looper.loop();                        // never returns while the process lives
    throw new RuntimeException("Main thread loop unexpectedly exited");
}
```

After `attach`, the system sends transactions over Binder: bind the application, launch an activity, resume it. Binder threads receive those and post them to the main thread through an internal Handler (`ActivityThread.H`, which executes `ClientTransaction` messages on modern versions). That is why `onCreate` and `onResume` run on the main thread even though the request arrived on a Binder thread.

### Looper, MessageQueue, Message, Handler

```mermaid
flowchart LR
  T1["Any thread: handler.post"] -->|"enqueueMessage"| Q["MessageQueue sorted by when"]
  T2["Binder thread: launch activity"] -->|"enqueueMessage"| Q
  V["Choreographer VSYNC"] -->|"async message"| Q
  Q -->|"next: blocks in epoll until due"| L["Looper.loop on main thread"]
  L -->|"msg.target.dispatchMessage"| H["Handler"]
  H --> R["Runnable.run or handleMessage"]
```

The four types:

| Type | Role |
| --- | --- |
| `Looper` | One per thread at most, stored in a `ThreadLocal`. `Looper.prepare()` creates it, `Looper.loop()` runs it, `quit()` ends it |
| `MessageQueue` | The queue owned by a Looper. Messages are ordered by their `when` timestamp (`SystemClock.uptimeMillis()` based) |
| `Message` | A small object: `what`, `arg1`, `arg2`, `obj`, `when`, `target` (the Handler), `callback` (a Runnable). Pooled, so use `Message.obtain()` |
| `Handler` | Bound to one Looper. Enqueues messages into that Looper's queue and is the `target` that later processes them |

The loop itself, simplified:

```java
for (;;) {
    Message msg = queue.next();     // may block in native epoll until a message is due
    if (msg == null) return;        // queue is quitting
    msg.target.dispatchMessage(msg);
    msg.recycleUnchecked();         // back to the Message pool
}
```

`MessageQueue.next()` computes how long until the next message is due and calls `nativePollOnce(ptr, timeoutMillis)`, which waits on Linux `epoll`. When another thread enqueues a message that should run earlier than the current head, it calls `nativeWake`, which writes to an `eventfd` and wakes the poll. An idle main thread therefore uses no CPU; it sleeps in the kernel.

`Handler.dispatchMessage` picks the handling path in a fixed order:

1. If `msg.callback` (a Runnable from `post`) is set, run it.
2. Else, if the Handler was created with a `Handler.Callback` that returns `true`, stop there.
3. Else call `handleMessage(msg)`.

### Timing: `post`, `postDelayed`, `postAtTime`, `postAtFrontOfQueue`

| Call | `when` value | Notes |
| --- | --- | --- |
| `post(r)` | `uptimeMillis()` now | Runs after everything already due |
| `postDelayed(r, ms)` | now + `ms` | A lower bound, not a deadline: it runs when it is due and the loop reaches it |
| `postAtTime(r, uptime)` | the given uptime | Same clock as above |
| `postAtFrontOfQueue(r)` | 0 | Jumps the queue; documented as rarely appropriate because it can starve other messages and break ordering |
| `sendMessage...` variants | same rules | For `Message` objects instead of Runnables |

Two subtleties interviewers like:

- **The clock is `uptimeMillis`**, which does not advance while the CPU is in deep sleep. A `postDelayed` of one hour on a phone that sleeps for 50 minutes of that hour fires roughly 50 minutes late. For wall-clock scheduling use `AlarmManager` or WorkManager.
- **`postDelayed(r, 0)` is the same as `post(r)`**, not "immediately". It still waits for the current message to finish and for everything ahead of it.

### Sync barriers and asynchronous messages

A **sync barrier** is a special message with no target. While a barrier sits at the head, `next()` skips ordinary ("synchronous") messages and only returns messages marked **asynchronous** (`Message.setAsynchronous(true)`, or a Handler created with `Handler.createAsync(looper)` on API 28+).

The framework uses this for frames. When a view calls `requestLayout()` or `invalidate()`, `ViewRootImpl.scheduleTraversals()` posts a barrier and asks `Choreographer` for the next VSYNC. The VSYNC callback arrives as an asynchronous message, so it runs ahead of any ordinary messages your code posted meanwhile. The traversal then removes the barrier. The effect: rendering work is prioritised over app messages that were queued after the frame was requested.

The barrier API (`postSyncBarrier`) is hidden from apps. You only need to know that it exists and why.

### Idle handlers

`MessageQueue.addIdleHandler(IdleHandler)` registers a callback that runs when the queue has nothing due right now. Return `true` to stay registered, `false` to run once. It suits "do this after the first frame settles" work, and the framework itself uses one to trigger a garbage collection when the main thread goes idle. It is a useful tool for deferring non-urgent startup work, but there is no guarantee it ever runs on a busy queue.

### Choreographer and frames

`Choreographer` is a per-Looper object (also stored in a `ThreadLocal`) that coordinates work with the display's VSYNC signal. On each VSYNC it runs callbacks in a fixed order: input, animation, insets animation, traversal (measure, layout, draw), commit. `Choreographer.getInstance().postFrameCallback { frameTimeNanos -> ... }` lets you run code at the start of the next frame, which is how property animators and Compose's frame clock are driven.

```mermaid
sequenceDiagram
  participant App as App code
  participant VRI as ViewRootImpl
  participant Ch as Choreographer
  participant MQ as MainQueue
  participant RT as RenderThread
  App->>VRI: invalidate or requestLayout
  VRI->>MQ: post sync barrier
  VRI->>Ch: postCallback TRAVERSAL
  Ch->>Ch: wait for VSYNC
  Ch->>MQ: async frame message
  MQ->>Ch: doFrame
  Ch->>VRI: run TRAVERSAL callback
  VRI->>MQ: remove barrier
  VRI->>VRI: performTraversals measure layout draw
  VRI->>RT: sync display list
  RT->>RT: issue GPU commands
```

The frame budget is the VSYNC period: 16.67 ms at 60 Hz, 11.1 ms at 90 Hz, 8.33 ms at 120 Hz. Everything the main thread does between two VSYNCs, including your own messages, competes with that frame's input, animation and traversal. The View system section owns the full rendering pipeline; here the point is that a frame is just another message on the main queue.

### Why blocking the main thread causes jank and ANRs

A Looper processes one message at a time. If your message takes 120 ms (a synchronous disk read, a large JSON parse, a lock held by a background thread), every frame due in those 120 ms is missed. At 120 Hz that is about 14 dropped frames, visible as a stutter.

If the stall is long enough, the system declares an ANR. The thresholds (from AOSP, and the Performance section covers diagnosis):

| Trigger | Threshold |
| --- | --- |
| Input event not handled (key or touch dispatch) | 5 seconds |
| `BroadcastReceiver.onReceive` | 10 s for foreground broadcasts, 60 s for background; on Android 14+ up to double that if the process was starved of CPU |
| Service lifecycle callbacks | 20 s foreground, 200 s background |
| `startForeground()` after `startForegroundService()` | 5 seconds (documented value) |

Play Console flags apps whose user-perceived ANR rate exceeds 0.47% overall (8% on any single device model). Many ANRs are not caused by obvious heavy work but by **lock contention**: the main thread waits on a monitor held by a background thread doing I/O. A trace shows the main thread in state "S" (sleeping) on a lock, not "R" (running).

### StrictMode

`StrictMode` catches accidental main-thread I/O during development. A **ThreadPolicy** detects disk reads and writes, network, slow calls (code wrapped in `StrictMode.noteSlowCall`), resource mismatches and unbuffered I/O on the thread where it is set. A **VmPolicy** detects process-wide problems: leaked closeables, leaked activities, leaked registration objects, cleartext network, unsafe intent launches, `FileUriExposure`. Penalties include log, dialog, flash screen, death, and a `penaltyListener` that gives you a `Violation` object you can send to your own logging. Enable it only in debug builds.

### HandlerThread

`HandlerThread` is a `Thread` subclass that calls `Looper.prepare()` and `Looper.loop()` in its `run()`. It gives you a background thread with a queue, so work posted to it runs serially in order. Before coroutines, it was the standard way to get a single-threaded background executor with delayed posting (camera callbacks, sensor listeners and `MediaCodec` still accept a Handler for the thread to call you on).

- `quit()` drops all pending messages immediately.
- `quitSafely()` (API 18) delivers messages already due, drops delayed ones, then stops.
- A `HandlerThread` you never quit is a thread leak: it sleeps forever, holding its stack and anything its pending messages reference.

### `View.post`, `runOnUiThread` and friends

| API | Behaviour |
| --- | --- |
| `Activity.runOnUiThread(r)` | If already on the UI thread, runs `r` **synchronously right now**; otherwise posts it |
| `View.post(r)` | If the view is attached, posts to the main Handler. If not yet attached, stores `r` in a run queue and posts it when the view attaches. Handy for "after layout" reads of size |
| `View.postOnAnimation(r)` | Runs on the next frame's animation callbacks through Choreographer |
| `Handler(Looper.getMainLooper()).post(r)` | Always posts, even if already on the main thread |
| `Looper.getMainLooper().isCurrentThread` | API 23+, the cheap "am I on main?" check |

The `runOnUiThread` difference matters: code that assumes "this runs later, after my current method returns" breaks when the caller happens to be on the main thread already.

### `Dispatchers.Main` is a Handler

`kotlinx-coroutines-android` provides `Dispatchers.Main` through a `ServiceLoader`-discovered `MainDispatcherFactory` (`AndroidDispatcherFactory`). The dispatcher is a `HandlerContext` wrapping `Looper.getMainLooper().asHandler(async = true)`.

- **`dispatch(context, block)`** calls `handler.post(block)`. Resuming a coroutine on Main is literally posting a Runnable.
- **`async = true`** makes its messages asynchronous, so a pending traversal sync barrier does not hold back coroutine resumptions. (On API 28+ this uses `Handler.createAsync`; on older versions a hidden `Handler` constructor.)
- **`delay(ms)`** on Main becomes `handler.postDelayed(...)`, and cancellation removes the callback with `removeCallbacks`.
- **`Dispatchers.Main.immediate`** overrides `isDispatchNeeded` to return `false` when `Looper.myLooper() == handler.looper`. If you are already on the main thread, the coroutine continues inline instead of posting and waiting a turn. (One exception: a coroutine launched from inside another one that is itself running inline is queued until that one suspends or finishes.) `viewModelScope` and `lifecycleScope` use `Dispatchers.Main.immediate`.
- `Handler.asCoroutineDispatcher()` turns any Handler (for example a `HandlerThread`'s) into a dispatcher.

```mermaid
flowchart TD
  C["coroutine resumes with Dispatchers.Main"] --> D{"isDispatchNeeded"}
  D -->|"Main: always true"| P["handler.post block"]
  D -->|"Main.immediate and already on main"| I["run inline now"]
  D -->|"Main.immediate from another thread"| P
  P --> Q["MainQueue as async message"]
  Q --> R["Looper runs block on main thread"]
```

The coroutines section covers dispatchers in depth (Dispatchers & Thread Switching). What matters here: coroutines did not replace the Looper; they sit on top of it. A coroutine that does 200 ms of CPU work on `Dispatchers.Main` blocks the Looper exactly as a 200 ms Runnable would.

### Android 17: the lock-free MessageQueue

For apps targeting API 37, Android 17 replaces the `MessageQueue` implementation with a lock-free design that Google describes as **DeliQueue**. The legacy queue was a linked list sorted by `when`, guarded by one monitor (`synchronized (this)` in `enqueueMessage` and `next`). A background thread enqueueing could hold that lock while the main thread wanted it, which showed up as main-thread lock contention and missed frames.

The new design, as described on the Android Developers Blog:

- Producers push messages onto a lock-free **Treiber stack** using a compare-and-swap loop, so any thread can enqueue in O(1) without contention.
- The Looper thread drains that stack into a **deadline-ordered min-heap** that only it owns, so it needs no locks.
- Removal marks messages as logically removed (a tombstone flag) and the Looper unlinks them later.

Google reported fewer missed frames and less main-thread time in lock contention in beta testing. The interview-relevant part is the behaviour change:

- Code that reflects on `MessageQueue` private fields breaks. `mMessages` still exists for binary compatibility but **is always null** under the new implementation.
- Old test tooling that peeked inside the queue breaks: update to Espresso 3.7.0 or later (it uses `TestLooperManager`) and Robolectric 4.17 or later, and move from `@LooperMode(LEGACY)` to `PAUSED`.
- You can test a debuggable build before raising `targetSdk`: `adb shell am compat enable USE_NEW_MESSAGEQUEUE <package>` (and `disable` to go back), or the App Compatibility Changes screen in Developer Options.

Public APIs (`post`, `sendMessage`, `removeCallbacks`, `addIdleHandler`, `isIdle`) keep working. Anything that hooked the queue through reflection (some ANR watchdogs, "main thread monitor" libraries, old test idling resources) needs checking.

### AsyncTask, and why it is gone

`AsyncTask` was the original helper: `doInBackground` on a worker, `onPostExecute` on the main thread through an internal main Handler. It was **deprecated in API 30 (Android 11)**. The class still exists in the framework, but no new code should use it, and the reasons are a good interview answer because they are exactly what structured concurrency fixes:

1. **Leaks and crashes on configuration change**: a non-static `AsyncTask` inner class captured the Activity. Rotation destroyed the Activity, but the task kept it alive and then called `onPostExecute` on a dead UI.
2. **No lifecycle ownership**: nothing cancelled it automatically. `cancel(true)` only interrupted the thread and set a flag that the task had to check.
3. **Inconsistent execution**: tasks run one at a time by default since API 11 (`SERIAL_EXECUTOR`), but ran in parallel on API 4 to 10. One slow task blocked every other `execute()` in the app unless you used `executeOnExecutor(THREAD_POOL_EXECUTOR)`.
4. **Exceptions in `doInBackground`** crashed the app rather than flowing to a result callback; error handling was ad hoc.
5. **Callbacks on the main thread only**, with an API (`Params, Progress, Result`) that composed poorly.

Its replacements: coroutines with `viewModelScope` for UI-scoped work, WorkManager for work that must survive the process, and `java.util.concurrent` executors where Java is still in play.

## Code examples

### A background Looper with HandlerThread

```kotlin
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process

/**
 * A serial background executor with delayed posting.
 * Typical use: callbacks from APIs that take a Handler (camera, sensors, MediaCodec).
 */
class SerialWorker(name: String) : AutoCloseable {

    private val thread = HandlerThread(name, Process.THREAD_PRIORITY_BACKGROUND).apply { start() }

    // Safe after start(): getLooper() blocks until the thread has prepared its Looper.
    val handler: Handler = Handler(thread.looper)

    fun post(block: () -> Unit) {
        handler.post(block)
    }

    fun postDelayed(delayMillis: Long, block: () -> Unit) {
        handler.postDelayed(block, delayMillis)
    }

    override fun close() {
        handler.removeCallbacksAndMessages(null) // drop everything still queued, due or delayed
        thread.quitSafely()                      // let the running message finish, then stop
    }
}

fun mainHandler(): Handler = Handler(Looper.getMainLooper())
```

`Handler()` with no Looper argument is deprecated since API 30, because it silently picks the current thread's Looper and crashes (or worse, picks the wrong thread) when called from a thread without one. Always pass the Looper explicitly.

### Message passing with `what`, and a leak-free Handler

```kotlin
import android.os.Handler
import android.os.Looper
import android.os.Message
import java.lang.ref.WeakReference

class TimerPresenter(view: TimerView) {

    private companion object {
        const val MSG_TICK = 1
    }

    // Holds the view weakly: a pending delayed message can never keep the screen alive.
    private val viewRef = WeakReference(view)
    private var seconds = 0

    private val handler = Handler(Looper.getMainLooper()) { msg ->
        when (msg.what) {
            MSG_TICK -> {
                seconds++
                viewRef.get()?.render(seconds)
                scheduleTick()
                true
            }
            else -> false
        }
    }

    private fun scheduleTick() {
        handler.sendMessageDelayed(Message.obtain(handler, MSG_TICK), 1_000)
    }

    fun start() = scheduleTick()

    fun stop() {
        handler.removeMessages(MSG_TICK) // the real fix: remove pending work when the owner stops
    }
}

fun interface TimerView {
    fun render(seconds: Int)
}
```

The weak reference is a safety net. The real fix is calling `stop()` from the owner's lifecycle. In new code the whole class is a coroutine loop in `viewModelScope` or a `LaunchedEffect`, which cancels itself.

### The same timer with coroutines

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

class TimerViewModel : ViewModel() {
    private val _seconds = MutableStateFlow(0)
    val seconds: StateFlow<Int> = _seconds.asStateFlow()

    private var ticker: Job? = null

    fun start() {
        if (ticker?.isActive == true) return
        ticker = viewModelScope.launch {     // Dispatchers.Main.immediate under the hood
            while (isActive) {
                delay(1_000)                 // handler.postDelayed under the hood
                _seconds.value += 1
            }
        }
    }

    fun stop() {
        ticker?.cancel()                     // removes the pending delayed callback
    }
}
```

The mechanism is identical: `delay` posts a delayed message on the main Handler. The difference is ownership: the ViewModel's scope cancels the loop when the ViewModel is cleared, so there is nothing to forget.

### `post` versus `Main.immediate` ordering

```kotlin
import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

// Call from the main thread, for example in onCreate.
fun demonstrateOrdering(scope: CoroutineScope) {
    val main = Handler(Looper.getMainLooper())

    Log.d("Order", "1 start")
    main.post { Log.d("Order", "4 handler.post") }
    scope.launch(Dispatchers.Main) { Log.d("Order", "5 Dispatchers.Main") }
    scope.launch(Dispatchers.Main.immediate) { Log.d("Order", "2 Main.immediate") }
    Log.d("Order", "3 end")
}
// Prints 1, 2, 3, 4, 5.
// Main.immediate runs inline until its first suspension because we are already on main.
// Main and post both enqueue; they run in FIFO order after the current message returns.
```

### Running code at the next frame and after idle

```kotlin
import android.os.Looper
import android.os.MessageQueue
import android.view.Choreographer

/** Run [block] at the start of the next frame, aligned to VSYNC. */
fun onNextFrame(block: (frameTimeNanos: Long) -> Unit) {
    Choreographer.getInstance().postFrameCallback { frameTimeNanos -> block(frameTimeNanos) }
}

/** Run [block] once, the next time the main queue has nothing due. Call on the main thread. */
fun onMainIdle(block: () -> Unit) {
    Looper.getMainLooper().queue.addIdleHandler(MessageQueue.IdleHandler {
        block()
        false // false = remove after one call
    })
}
```

`Looper.getQueue()` is API 23+. A typical use: warm a cache or initialise an analytics SDK after the first screen is drawn and idle, rather than in `Application.onCreate`.

### StrictMode for debug builds

```kotlin
import android.app.Application
import android.os.StrictMode
import android.util.Log
import java.util.concurrent.Executors

class App : Application() {
    override fun onCreate() {
        if (BuildConfig.DEBUG) enableStrictMode()
        super.onCreate()
    }

    private fun enableStrictMode() {
        val listenerExecutor = Executors.newSingleThreadExecutor()
        StrictMode.setThreadPolicy(
            StrictMode.ThreadPolicy.Builder()
                .detectDiskReads()
                .detectDiskWrites()
                .detectNetwork()
                .detectCustomSlowCalls()
                .penaltyLog()
                .penaltyListener(listenerExecutor) { violation ->  // API 28+
                    Log.w("StrictMode", "Thread policy violation", violation)
                }
                .build()
        )
        StrictMode.setVmPolicy(
            StrictMode.VmPolicy.Builder()
                .detectLeakedClosableObjects()
                .detectActivityLeaks()
                .detectLeakedRegistrationObjects()
                .penaltyLog()
                .build()
        )
    }
}
```

`BuildConfig` needs `buildFeatures { buildConfig = true }` in recent AGP versions. Teams often whitelist known third-party violations in the listener rather than turning detection off.

### A tiny Looper built from scratch (to explain the idea)

```kotlin
import java.util.PriorityQueue
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** Teaching model of Looper + MessageQueue: one thread, a time-ordered queue, blocking wait. */
class MiniLooper : Thread("mini-looper") {

    private data class Task(val whenMs: Long, val seq: Long, val block: () -> Unit)

    private val lock = ReentrantLock()
    private val hasWork = lock.newCondition()
    private val queue = PriorityQueue(compareBy<Task>({ it.whenMs }, { it.seq }))
    private var seq = 0L
    @Volatile private var quitting = false

    fun post(delayMs: Long = 0, block: () -> Unit) = lock.withLock {
        queue += Task(System.nanoTime() / 1_000_000 + delayMs, seq++, block)
        hasWork.signal()                         // like nativeWake: the head may have changed
    }

    fun quit() = lock.withLock {
        quitting = true
        hasWork.signal()
    }

    override fun run() {
        while (true) {
            val task = next() ?: return          // null means quit, like Looper.loop()
            task.block()                         // run outside the lock, one at a time
        }
    }

    /** Like MessageQueue.next(): block until the head is due, or return null when quitting. */
    private fun next(): Task? = lock.withLock {
        while (!quitting) {
            val head = queue.peek()
            val now = System.nanoTime() / 1_000_000
            when {
                head == null -> hasWork.await()                                  // idle: sleep
                head.whenMs > now -> hasWork.awaitNanos((head.whenMs - now) * 1_000_000)
                else -> return queue.poll()
            }
        }
        null
    }
}
```

The `seq` tie-breaker keeps FIFO order for tasks due at the same millisecond, which is the guarantee `post` gives. This single-lock design is exactly what Android 17 moved away from for the real queue.

## Pitfalls and interview traps

> [!TRAP]
> **"`post {}` runs immediately if I am already on the main thread."** No. `Handler.post` always enqueues; the Runnable runs after the current message (your current method and everything up the stack) returns and after every message already due. `Activity.runOnUiThread` and `Dispatchers.Main.immediate` are the ones that run inline when already on main.

> [!TRAP]
> **"`postDelayed(r, 1000)` runs in exactly one second."** It runs no earlier than one second of `uptimeMillis`. If the main thread is busy, it runs late. If the device enters deep sleep, uptime stops and it runs much later. Use WorkManager or AlarmManager for anything tied to wall-clock time.

> [!TRAP]
> **"A Handler inner class leaks because Handlers are evil."** The chain is the problem: a pending `Message` holds `target` (the Handler), the inner Handler holds the outer Activity, and the main `MessageQueue` holds the Message, while the main thread is a GC root. The leak lasts as long as the delayed message is pending. Remove callbacks in the lifecycle callback, or use a lifecycle-aware coroutine scope.

> [!WARNING]
> **Main-thread lock contention.** `synchronized` blocks or a `Mutex`-like Java lock shared between a background repository and UI code will freeze the main thread whenever the background side holds it during I/O. This is one of the most common real ANR causes, and it does not appear as "heavy work" in a profiler: the main thread is sleeping. Keep locks out of main-thread paths or make the critical section tiny and I/O-free.

> [!TRAP]
> **"Coroutines run off the main thread, so they cannot cause ANRs."** A coroutine runs on its dispatcher. `viewModelScope.launch { parseHugeJson() }` runs the parse on `Dispatchers.Main.immediate`, blocking the Looper. Suspend functions are only main-safe if they switch dispatchers internally (`withContext(Dispatchers.Default)`).

> [!WARNING]
> **Reflection on `MessageQueue` breaks on API 37.** ANR watchdogs, "slow message" monitors and old test idling code that read `mMessages` or call private methods see `null` or fail once you target Android 17. Search dependencies for this before raising `targetSdk`, update Espresso to 3.7.0+ and Robolectric to 4.17+, and test with `am compat enable USE_NEW_MESSAGEQUEUE`.

> [!TRAP]
> **"`Looper.prepare()` on a pool thread gives me a queue."** It does, but `Looper.loop()` then blocks that thread forever, so you have stolen a worker from the pool. Use a dedicated `HandlerThread`, or better, a coroutine dispatcher.

> [!TRAP]
> **"AsyncTask was removed from Android."** It was deprecated in API 30. The class is still in the framework for compatibility. The right answer is why it was deprecated (lifecycle leaks, serial default executor, weak cancellation) and what replaces it (coroutines in a lifecycle scope, WorkManager).

## Interview questions

### Q1. What is the main thread on Android and what runs on it?

The main thread is the thread the app process starts with; `ActivityThread.main()` turns it into a Looper thread and never returns from `Looper.loop()`. It is also called the UI thread because the View system only allows the thread that created a view hierarchy (in practice, the main thread) to touch it.

Almost everything the framework calls you with runs there as a message: Application and Activity lifecycle callbacks, Fragment callbacks, input events, view measure, layout and draw, `BroadcastReceiver.onReceive`, `Service.onStartCommand` and `onBind`, ContentProvider `onCreate`, Choreographer frame callbacks, and every coroutine resumed on `Dispatchers.Main`. Binder calls from the system arrive on Binder threads and are forwarded to the main thread through an internal Handler.

Consequence: anything slow you do in any of those callbacks delays every other one, including the next frame.

### Q2. Explain Looper, MessageQueue, Handler and Message, and how they work together.

A **Looper** is a per-thread loop stored in a `ThreadLocal`. `Looper.prepare()` creates it together with its **MessageQueue**; `Looper.loop()` repeatedly calls `queue.next()` and dispatches each **Message** to its target **Handler**.

A Handler is bound to one Looper. `handler.post(runnable)` wraps the Runnable in a Message (`callback = runnable`, `target = this`, `when = now`) and inserts it into that Looper's queue. `sendMessage` does the same for a `Message` with `what` and arguments. When the Looper reaches it, it calls `handler.dispatchMessage(msg)`, which runs the Runnable or calls `handleMessage`.

The queue is ordered by `when`, an `uptimeMillis` timestamp. `next()` sleeps in native `epoll` until the head is due, and enqueuing an earlier message wakes it. So the threads that post never run the work; the Looper thread does, one message at a time, in time order.

```kotlin
val handler = Handler(Looper.getMainLooper())
handler.post { /* runs later on the main thread */ }
```

### Q3. What is the difference between `post`, `postDelayed`, `postAtFrontOfQueue` and `runOnUiThread`?

- `post(r)`: enqueue with `when = now`. Runs after everything already due.
- `postDelayed(r, ms)`: enqueue with `when = now + ms`. A minimum delay, not a deadline, measured in uptime that pauses in deep sleep.
- `postAtFrontOfQueue(r)`: `when = 0`, so it runs next. The docs warn it can starve the queue and cause ordering problems; legitimate uses are rare.
- `Activity.runOnUiThread(r)`: if the caller is already on the UI thread, runs `r` synchronously right now; otherwise posts it.

The behavioural difference between `runOnUiThread` and `post` from the main thread is a common source of re-entrancy bugs: with `runOnUiThread` the work runs before your current method finishes.

### Q4. How does a Looper wait for messages without burning CPU?

`MessageQueue.next()` calculates the time until the head message is due (or infinite if empty) and calls `nativePollOnce(ptr, timeout)`. The native side waits on Linux `epoll` over an `eventfd` (and any file descriptors registered with `addOnFileDescriptorEventListener`). The thread is descheduled by the kernel until the timeout passes or something writes to the eventfd.

When another thread enqueues a message that becomes the new head (or the queue was blocked), `enqueueMessage` calls `nativeWake`, which writes to the eventfd and wakes the poll. In a trace, an idle main thread shows as sleeping in `nativePollOnce`. If you see an ANR trace with the main thread in `nativePollOnce`, the main thread was idle at dump time; the cause is elsewhere (often the system was slow, or the input dispatch targeted a window that was not ready).

### Q5. Why does blocking the main thread cause jank, and when does it become an ANR?

Rendering is also a main-thread message. Each VSYNC, Choreographer runs input, animation and traversal callbacks on the main Looper. If your message is still running when the VSYNC arrives, that frame's work waits, the frame misses its deadline and the display repeats the previous frame. At 60 Hz the budget is 16.7 ms per frame, at 120 Hz 8.3 ms, and that budget is shared with the framework's own work.

An ANR is the extreme case: the system's input dispatcher waits up to 5 seconds for the focused window to finish handling an input event. Receivers (10 s foreground, 60 s background, longer on Android 14+ when the process is starved of CPU) and services (20 s foreground, 200 s background) have their own timeouts. When one expires, the system dumps thread stacks to `/data/anr` and shows the dialog or kills the app.

Typical causes: synchronous disk or database access, network on main (blocked by `NetworkOnMainThreadException` since API 11 but still possible through wrappers), heavy JSON parsing, synchronous `SharedPreferences.commit`, lock contention with background threads, Binder calls to a slow system service, and long `Application.onCreate`.

> [!SENIOR]
> Separate jank from ANR and mention measurement: jank is per-frame (JankStats, Macrobenchmark frame timing, Perfetto frame timeline); ANRs are tracked as a user-perceived rate in Play vitals with a 0.47% bad-behaviour threshold. Then name the non-obvious cause: lock contention and Binder calls, where the main thread is waiting rather than working.

### Q6. What are sync barriers and asynchronous messages, and why do they exist?

A sync barrier is a target-less message that blocks ordinary messages behind it. While a barrier is at the head, `MessageQueue.next()` only returns messages flagged asynchronous. The barrier API is hidden; the framework uses it for rendering.

When the UI needs a new frame, `ViewRootImpl.scheduleTraversals()` posts a barrier and registers a traversal callback with Choreographer. The VSYNC signal arrives as an asynchronous message, so the frame runs before any normal messages posted after the request. Once traversal runs, the barrier is removed and normal messages flow again. This gives rendering priority over app work without a separate thread.

Apps can create asynchronous Handlers with `Handler.createAsync(looper)` (API 28). `Dispatchers.Main` uses an async Handler for the same reason: coroutine resumptions should not be held back by a pending traversal barrier.

### Q7. What is Choreographer?

Choreographer is a per-Looper scheduler that aligns work with the display's VSYNC. It receives VSYNC from SurfaceFlinger through a `DisplayEventReceiver`, posts an asynchronous message to its Looper, and in `doFrame` runs its callback queues in order: input, animation, insets animation, traversal, commit.

Apps use it through `Choreographer.getInstance().postFrameCallback`, `View.postOnAnimation`, `ValueAnimator` (driven by `AnimationHandler` on Choreographer) and Compose's `MonotonicFrameClock`, which on Android is backed by Choreographer (`AndroidUiFrameClock`). Choreographer also logs "Skipped N frames! The application may be doing too much work on its main thread." when a frame starts late by more than a threshold (30 frames by default, configurable via a system property).

### Q8. How does a Handler leak an Activity, and how do you prevent it?

The reference chain: the main thread (GC root) owns the main Looper, which owns the MessageQueue, which holds pending Messages. Each Message has `target`, the Handler. If the Handler is an anonymous or inner class (or a lambda capturing `this`), it references the Activity. A `postDelayed(runnable, 60_000)` from an Activity that is then rotated keeps the old Activity and its entire view tree alive for a minute, and the Runnable then touches dead views.

Fixes, in order of preference:

1. Do not hand-roll timers on Handlers in UI code: use a coroutine in `viewModelScope`, `lifecycleScope` or a Compose effect, which cancels automatically.
2. If you must use a Handler, remove pending work in the matching lifecycle callback: `handler.removeCallbacksAndMessages(null)` in `onDestroy` or `onStop`.
3. Make the Handler not capture the Activity: a top-level class or a `Handler.Callback` with a `WeakReference`.

LeakCanary shows exactly this chain (on the legacy queue: `MessageQueue.mMessages` ... `Message.target` ... `MyActivity$1.this$0`), which makes it easy to recognise in interviews.

### Q9. What is a HandlerThread and when would you still use one?

A `HandlerThread` is a Thread that prepares a Looper and loops, giving you a serial background queue with delayed posting. Create it, `start()` it, build `Handler(thread.looper)`, and post to it. Stop it with `quitSafely()`.

Use cases in 2026 are mostly APIs that want a Handler to know which thread to call you back on: Camera2 (`CameraDevice.StateCallback` with a Handler), `SensorManager.registerListener(..., handler)`, `MediaCodec.setCallback(callback, handler)`, `LocationManager` legacy overloads, `ContentObserver(handler)`. You can bridge that thread into coroutines with `handler.asCoroutineDispatcher()`.

For general background work, a coroutine dispatcher is better: `Dispatchers.IO.limitedParallelism(1)` runs one block at a time without dedicating a thread and with structured cancellation (a coroutine that suspends lets the next one in, so it is not a lock across suspension points).

### Q10. Why was AsyncTask deprecated?

AsyncTask was deprecated in API 30 because its design caused bugs that most apps could not avoid:

- It encouraged non-static inner classes that captured the Activity, causing leaks and `onPostExecute` on destroyed UIs after rotation.
- It had no lifecycle owner, so nothing cancelled it; `cancel(true)` only interrupted the thread and the task had to poll `isCancelled()`.
- Execution semantics changed across versions: parallel on API 4 to 10, one task at a time from API 11 onwards. A single slow task blocked all others app-wide.
- Error handling was not part of the API.

The replacements map directly: `viewModelScope.launch` with `withContext(Dispatchers.IO)` for UI-driven work (cancelled with the ViewModel), WorkManager for deferrable guaranteed work, and executors for legacy Java.

### Q11. How does `Dispatchers.Main` work on Android, and what is `Dispatchers.Main.immediate`?

`Dispatchers.Main` comes from `kotlinx-coroutines-android`, discovered through `ServiceLoader` as `AndroidDispatcherFactory`. It is a `HandlerContext` around an asynchronous Handler on `Looper.getMainLooper()`. `dispatch` posts the continuation as a Runnable; `delay` uses `postDelayed` and cancellation removes the callback.

`Dispatchers.Main.immediate` is the same dispatcher with `isDispatchNeeded` returning `false` when the current thread's Looper is the main Looper. So when a coroutine starts or resumes and you are already on main, it runs inline instead of waiting a queue turn.

Why it matters: with plain `Main`, updating UI state from a coroutine started on the main thread costs at least one extra message, which can mean an extra frame of latency or a flash of stale UI. `viewModelScope` and `lifecycleScope` default to `Main.immediate` for that reason. The trade-off is ordering: immediate code runs before previously posted work, which can surprise code that expects FIFO.

```kotlin
// In a plain main-thread callback such as onCreate, not inside another coroutine:
scope.launch(Dispatchers.Main) { println("B") }
scope.launch(Dispatchers.Main.immediate) { println("A") }
println("C")
// Prints A, C, B
```

### Q12. What does StrictMode detect and how do you use it in a team?

StrictMode has two policies. The **ThreadPolicy** applies to the thread you set it on (normally main) and detects disk reads and writes, network calls, custom slow calls, resource type mismatches and unbuffered I/O. The **VmPolicy** applies process-wide and detects leaked closeables (unclosed cursors, streams), leaked SQLite objects, Activity leaks, leaked receivers and service connections, cleartext traffic, file URI exposure, unsafe intent launches and non-SDK API usage.

Penalties: log, dialog, death, flash screen, drop box, and since API 28 `penaltyListener`, which hands you a `Violation` with a stack trace.

In a team, enable it in debug builds only, route violations through the listener into your logging so they show in QA builds, keep an allowlist for known third-party violations with a ticket for each, and treat new violations in your own code as failing a code review. Some teams fail instrumented tests on new main-thread disk violations.

### Q13. What changed in Android 17 with MessageQueue?

For apps targeting API 37, `android.os.MessageQueue` is replaced with a lock-free implementation. The legacy queue used a single monitor for enqueueing and dequeueing, so a background thread posting at the wrong moment could make the main thread wait on a lock, costing frames. The new design lets producers push onto a lock-free stack with compare-and-swap, while the Looper thread alone moves messages into a deadline-ordered heap it owns, so neither side blocks the other. Google reported reduced main-thread lock contention and fewer missed frames from it.

The compatibility impact is on reflection. The internal fields are gone or meaningless; `mMessages` is kept but always null. Libraries that inspected the queue (old Espresso idling, Robolectric legacy looper mode, some ANR and jank monitors) need updates: Espresso 3.7.0+, Robolectric 4.17+ with `LooperMode.PAUSED`. You can enable the new queue early on a debuggable build with `adb shell am compat enable USE_NEW_MESSAGEQUEUE <package>`.

> [!SENIOR]
> Treat it as a dependency audit item in the `targetSdk` 37 migration plan: grep the dependency tree for reflection on `MessageQueue`, check APM and ANR SDK versions, and run the instrumented suite with the compat flag on before the bump. That is the lead-level framing: a platform change that is invisible in your own code but breaks your tooling.

### Q14. How would you detect main-thread stalls in production?

Several layers:

1. **Play vitals and `ApplicationExitInfo`**: ANR rate per version and device; on API 30+, `ActivityManager.getHistoricalProcessExitReasons` returns `REASON_ANR` entries with a trace (`getTraceInputStream`) you can upload on next launch.
2. **Frame metrics**: JankStats (AndroidX) or `Window.addOnFrameMetricsAvailableListener` report per-frame durations with UI state labels, so you know which screen janks.
3. **Main-thread watchdog**: a background thread posts a no-op to the main Handler and checks whether it ran within a threshold (say 2 seconds); if not, it captures `Looper.getMainLooper().thread.stackTrace`. This uses only public API and survives the Android 17 change.
4. **Looper message logging**: `Looper.setMessageLogging(printer)` receives ">>>>> Dispatching" and "<<<<< Finished" lines around every message, so you can time each one. Cheap enough for sampling, not for always-on in all users because it builds strings per message.
5. **Profiling in the field**: `ProfilingManager` (API 35+) can capture traces, and Android 17 adds anomaly triggers.

> [!SENIOR]
> Explain sampling and privacy: you cannot capture stacks for every user. Sample a percentage, aggregate by stack signature, and connect to release health dashboards so a regression is caught in a staged rollout.

### Q15. Can a background thread have a Looper? What happens if you create a Handler on a thread without one?

Yes. Any thread can call `Looper.prepare()` then `Looper.loop()`; `HandlerThread` does exactly that. Until `prepare()` is called, `Looper.myLooper()` returns null.

`Handler()` with no arguments uses `Looper.myLooper()`, and on a thread without a Looper it throws `RuntimeException: Can't create handler inside thread ... that has not called Looper.prepare()`. Worse, on a thread that happens to have one, it silently binds to the wrong thread. That is why the no-arg constructors were deprecated in API 30: always pass a Looper, usually `Looper.getMainLooper()` or a HandlerThread's looper.

A related trap: APIs you call without a Handler each pick their own thread. `SensorManager` delivers on the main Looper, `MediaPlayer` uses the creating thread's Looper or falls back to main, and the older `LocationManager` overloads need the calling thread to have a Looper. So registering from a coroutine on `Dispatchers.IO` can deliver callbacks somewhere unexpected, or throw.

### Q16. What is the difference between `View.post` and `Handler(Looper.getMainLooper()).post`?

Both end up on the main queue, but `View.post` is tied to the view's attachment. If the view is attached, it uses the view's `AttachInfo` handler and posts immediately. If it is not attached yet, the Runnable is stored in the view's `HandlerActionQueue` and posted when the view attaches to a window. Since the attach happens during the first traversal, a Runnable posted in `onCreate` via `View.post` runs after the first layout, which is why `view.post { view.width }` returns a real width while reading `view.width` in `onCreate` returns 0.

`removeCallbacks` on the view cancels them, and pending actions for views that never attach are simply never run. For "after layout" in new code, `doOnLayout` or `doOnPreDraw` (core-ktx) are clearer, and in Compose you use `onGloballyPositioned` or layout modifiers.

### Q17. How do coroutines relate to Looper and Handler? Did coroutines replace them?

No. Coroutines are a language-level way of writing asynchronous code; they still need threads to run on, and on Android the UI thread is a Looper thread. `Dispatchers.Main` posts continuations to the main Handler. A coroutine suspended on `delay` on Main is a pending delayed Message. A coroutine resumed from a callback is a Runnable on the queue.

What coroutines replace is the **programming model**: instead of chaining Handler callbacks and remembering to remove them, you write sequential code inside a scope that is cancelled with the owner. Cancellation removes the pending messages for you.

Two practical consequences: blocking work inside a Main coroutine still blocks the Looper, and tests that use `Dispatchers.setMain(testDispatcher)` replace exactly this Handler-backed dispatcher with a controllable one, which is why ViewModel tests do not need a real Looper.

### Q18. You see "Skipped 87 frames" in logcat on app start. How do you approach it?

That message means the main thread was busy for about 87 VSYNC periods (around 1.45 s at 60 Hz) during startup. Approach:

1. **Reproduce in a release-like build** (R8, non-debuggable, Baseline Profile installed). Debug builds are far slower and mislead.
2. **Capture a trace**: a Macrobenchmark startup run or a Perfetto system trace with app tracing, and look at the main thread between `bindApplication` and the first `Choreographer#doFrame`.
3. **Classify each slice**: CPU work (class loading, DI graph creation, JSON parsing), I/O (SharedPreferences load, database open), Binder calls, lock waits, or inflation.
4. **Fix by moving or deferring**: lazy SDK initialisation, App Startup with lazy initialisers, move I/O to `Dispatchers.IO`, pre-warm off-thread, defer non-critical work to an idle handler or until after first frame, add a Baseline Profile.
5. **Guard the result** with a Macrobenchmark in CI.

> [!SENIOR]
> Mention that some of the cost is not yours: content providers from libraries initialise before `Application.onCreate`. Audit the merged manifest for providers and move them to App Startup or remove them with `tools:node="remove"`. Then set a team budget for startup and enforce it in CI.

## Problem solving

### Problem 1: A main-thread watchdog using only public API

Write a watchdog that detects when the main thread has not processed a message for longer than a threshold and reports the main thread's stack once per stall. It must not use reflection (so it works with the Android 17 MessageQueue) and must stop cleanly.

#### Solution

```kotlin
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.atomic.AtomicLong

class MainThreadWatchdog(
    private val thresholdMs: Long = 2_000,
    private val checkIntervalMs: Long = 500,
    private val onStall: (durationMs: Long, stack: Array<StackTraceElement>) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val lastTick = AtomicLong(SystemClock.uptimeMillis())
    @Volatile private var running = false
    private var thread: Thread? = null

    // Posted to main; if it runs, the main thread is alive.
    private val tick = Runnable { lastTick.set(SystemClock.uptimeMillis()) }

    fun start() {
        if (running) return
        running = true
        lastTick.set(SystemClock.uptimeMillis())  // measure from now, not from construction
        thread = Thread({ loop() }, "main-watchdog").apply {
            isDaemon = true
            start()
        }
    }

    fun stop() {
        running = false
        thread?.interrupt()
        mainHandler.removeCallbacks(tick)
    }

    private fun loop() {
        var reportedForCurrentStall = false
        while (running) {
            mainHandler.post(tick)
            try {
                Thread.sleep(checkIntervalMs)
            } catch (e: InterruptedException) {
                return
            }
            val stalledFor = SystemClock.uptimeMillis() - lastTick.get()
            if (stalledFor >= thresholdMs) {
                if (!reportedForCurrentStall) {
                    reportedForCurrentStall = true
                    onStall(stalledFor, Looper.getMainLooper().thread.stackTrace)
                }
            } else {
                reportedForCurrentStall = false   // main recovered: arm for the next stall
            }
        }
    }
}
```

How it works: the watchdog thread posts a tiny Runnable to the main queue every interval. If the main Looper is healthy, it runs within milliseconds and refreshes `lastTick`. If the main thread is stuck in one long message, `lastTick` stops moving and the watchdog captures the stack. One report per stall avoids flooding.

Trade-offs: the stack is a snapshot at detection time, not necessarily the cause of the stall (the main thread may have moved on to a second slow call). Sampling the stack several times during a stall and reporting the most frequent frame gives better signal. Posting every 500 ms has negligible cost. Using `uptimeMillis` means deep sleep does not cause false positives, but the cached-app freezer can: when the process thaws, `lastTick` is old, so discard a check where the watchdog's own sleep took far longer than `checkIntervalMs`. Do not make network calls from the callback; write to disk and upload later.

### Problem 2: Debounce text input with a Handler, then with coroutines

A search field should trigger a query only after the user has stopped typing for 300 ms. Implement it with a Handler, then with a coroutine, and compare.

#### Solution

```kotlin
import android.os.Handler
import android.os.Looper

class HandlerDebouncer(
    private val delayMs: Long = 300,
    private val action: (String) -> Unit,
) {
    private val handler = Handler(Looper.getMainLooper())
    private var pending: Runnable? = null

    fun onTextChanged(text: String) {
        pending?.let(handler::removeCallbacks)        // cancel the previous scheduled run
        val runnable = Runnable { action(text) }
        pending = runnable
        handler.postDelayed(runnable, delayMs)
    }

    fun clear() {
        pending?.let(handler::removeCallbacks)        // must be called from the owner's lifecycle
        pending = null
    }
}
```

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.flow.stateIn

class SearchViewModel(private val repository: SearchRepository) : ViewModel() {
    private val query = MutableStateFlow("")

    @OptIn(FlowPreview::class, kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val results: StateFlow<List<String>> = query
        .debounce(300)                     // delay-based: a postDelayed on Main underneath
        .distinctUntilChanged()
        .mapLatest { repository.search(it) } // a new query cancels the in-flight search
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun onTextChanged(text: String) {
        query.value = text
    }
}

interface SearchRepository {
    // Returns an empty list on failure: an exception thrown here would end the flow and crash the app.
    suspend fun search(query: String): List<String>
}
```

Both use the same primitive underneath: a delayed message that is removed when a newer keystroke arrives. The Handler version only debounces; it does not cancel an in-flight search, and a pending action still fires after the screen is gone unless `clear()` is called. The Flow version gets cancellation of stale searches (`mapLatest`), deduplication and lifecycle ownership for free. The cost per keystroke is trivial in both.

### Problem 3: Predict the output

Called from `onCreate` on the main thread. What prints, and in what order?

```kotlin
override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val handler = Handler(Looper.getMainLooper())
    handler.postDelayed({ log("A") }, 0)
    runOnUiThread { log("B") }
    handler.post { log("C") }
    lifecycleScope.launch { log("D") }
    lifecycleScope.launch(Dispatchers.Main) { log("E") }
    handler.postAtFrontOfQueue { log("F") }
    window.decorView.post { log("G") }
    log("H")
}
```

#### Solution

Output: **B, D, H, F, A, C, E, G**.

- `B`: `runOnUiThread` on the UI thread runs synchronously.
- `D`: `lifecycleScope` uses `Dispatchers.Main.immediate`, and `CoroutineStart.DEFAULT` with an immediate dispatcher on the main thread runs the body inline until its first suspension.
- `H`: the rest of `onCreate`.
- After `onCreate` returns (and the rest of the current launch transaction, which also runs `onStart` and `onResume` in the same message on modern versions), the queue runs in `when` order:
  - `F` first: `postAtFrontOfQueue` set `when = 0`.
  - `A`, `C`, `E` in FIFO order: `postDelayed(..., 0)` and `post` both have `when = now`; `Dispatchers.Main` posts the coroutine's first dispatch. Each `when` is equal to or later than the one before, and ties keep insertion order. (Strictly, `E` is an asynchronous message, but asynchronous messages only jump ahead when a sync barrier is present.)
  - `G`: the decor view is not attached yet in `onCreate`, so `View.post` stores the Runnable and posts it when the view attaches during the first traversal, which comes after the messages above.

The senior detail: `onResume` (still inside the same message) adds the window, which calls `requestLayout` and posts a traversal sync barrier. Could that barrier hold back `A` and `C` while letting the asynchronous `E` through? No: `postSyncBarrier` inserts the barrier after every message whose `when` is not later than its own, and `F`, `A`, `C` and `E` were all posted earlier. They run before the barrier is reached; the traversal follows, and `G` after it. A message posted with a longer delay, one not yet due when the barrier is posted, would land behind the barrier, and an asynchronous one could overtake it.

## Recap

- The main thread is a Looper thread: one queue, one message at a time, ordered by `uptimeMillis`. Lifecycle callbacks, input, frames and `Dispatchers.Main` coroutines are all messages on it.
- A Handler is bound to one Looper; `post` enqueues, the Looper thread runs. `postDelayed` is a minimum delay in uptime, which pauses in deep sleep.
- `Looper` sleeps in native `epoll` when idle; enqueueing an earlier message wakes it.
- Sync barriers plus asynchronous messages give Choreographer's VSYNC frame work priority; `Dispatchers.Main` uses an async Handler.
- Frame budget is the VSYNC period (16.7, 11.1, 8.3 ms). ANR thresholds: 5 s input, 10/60 s receivers (longer on Android 14+ under CPU starvation), 20/200 s services. Lock contention is a common hidden ANR cause.
- Handler leaks come from pending Messages holding a Handler that holds an Activity; remove callbacks with the owner's lifecycle or use lifecycle-aware coroutine scopes.
- `Dispatchers.Main.immediate` runs inline when already on main; `viewModelScope` and `lifecycleScope` use it.
- Android 17 (API 37 target) uses a lock-free MessageQueue; reflection on its internals breaks (`mMessages` is always null). Update Espresso to 3.7.0+ and Robolectric to 4.17+.
- AsyncTask was deprecated in API 30 for leaks, missing lifecycle ownership, a serial default executor and weak cancellation; coroutines and WorkManager replace it.
- StrictMode (ThreadPolicy and VmPolicy) belongs in every debug build, with violations routed to logging.
