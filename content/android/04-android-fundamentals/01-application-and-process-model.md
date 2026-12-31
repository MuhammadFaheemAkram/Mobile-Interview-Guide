---
title: Application & Process Model
summary: How Android creates and kills app processes, what Zygote, the Application object and the main thread are, how the sandbox and Binder IPC work, how process importance decides who dies, what process death really means, and how ApplicationExitInfo tells you why your app died.
level: core
tags: [android, kotlin, process, zygote, application, binder, sandbox, low-memory-killer, process-death, applicationexitinfo]
checked: 2026-12-23
---

## Overview

An Android app is not a program that the user starts and stops. It is a set of components (activities, services, receivers, providers) that the system starts on demand inside a Linux process it creates for you, and that it kills whenever it needs the memory, often without calling a single callback. The user sees "the app"; the system sees a process with an importance score.

Interviewers ask about the process model because almost every hard Android bug touches it: state that disappears after the app was in the background, singletons that are `null` after a restore, an SDK initialised twice because of a second process, `TransactionTooLargeException` when saving state, ANRs from Binder calls on the main thread, and users reporting "the app restarted" with no crash in the dashboard. A senior engineer is expected to explain the path from a tap to `Application.onCreate`, why Zygote exists, how the sandbox isolates apps, what Binder is, how the system decides which process to kill, and what survives when it does.

This topic is the foundation of the Android Fundamentals section. Neighbouring topics go deeper on specific parts: ART, DEX & Compilation (how Zygote's preloaded runtime is built), App Startup & Initialization (cold start timing and initialisation strategies), Configuration Changes & Process Death (saving and restoring UI state, testing process death), Services & Foreground Services (bound services and AIDL), and Threads, Looper, Handler & the Main Thread (the message loop).

## How it works under the hood

### The big picture: Linux processes and one very important system process

Android runs on the Linux kernel. Every app runs in its own Linux process with its own Linux user ID. The pieces that matter for this topic:

- **init** starts native daemons, including **Zygote** (one for 64-bit and, on devices that still support it, one for 32-bit apps) and **lmkd**, the low memory killer daemon.
- **Zygote** starts the Android runtime, preloads framework classes and resources, then waits on a socket for requests to fork new processes.
- **system_server** is forked from Zygote at boot. It hosts the core system services: ActivityManagerService and ActivityTaskManagerService (processes, tasks and activities), PackageManagerService, WindowManagerService and many more.
- **App processes** are forked from Zygote on request from system_server, one per app (or several, if the app asks for it).
- **Binder** is the IPC mechanism connecting all of them. Every `startActivity` and `bindService`, and most calls on an object from `getSystemService(...)`, are Binder transactions to system_server or another process.

```mermaid
flowchart TD
  K["Linux kernel: binder driver, cgroups, SELinux"] --> I["init"]
  I --> Z["Zygote: ART plus preloaded framework"]
  I --> L["lmkd"]
  Z --> SS["system_server: AMS, ATMS, PMS, WMS"]
  Z --> A1["App process: com.example.shop"]
  Z --> A2["App process: com.example.shop:media"]
  Z --> A3["Other app processes"]
  SS <-->|"Binder"| A1
  SS <-->|"Binder"| A2
  L -->|"kills by importance"| A3
```

### From a tap to `Application.onCreate`

When the user taps your icon and your app has no running process (a cold start):

```mermaid
sequenceDiagram
  participant L as Launcher
  participant SS as SystemServer
  participant Z as Zygote
  participant App as AppProcess
  L->>SS: startActivity via Binder
  SS->>SS: resolve intent, create task and ActivityRecord
  SS->>Z: no process yet, request fork over socket
  Z->>App: fork, specialise uid, SELinux, seccomp
  App->>App: ActivityThread.main, prepare main Looper
  App->>SS: attachApplication via Binder
  SS->>App: bindApplication
  App->>App: create Application, attachBaseContext
  App->>App: install ContentProviders, then Application.onCreate
  SS->>App: launch activity transaction
  App->>App: Activity onCreate, onStart, onResume, first frame
```

The steps that matter in interviews:

1. **The system, not the launcher, decides.** The launcher only sends an intent. ActivityTaskManagerService resolves it, decides which task it belongs to and checks whether the target process exists.
2. **Fork, then specialise.** Zygote forks itself. The child sets its Linux UID and GIDs, its SELinux context, its seccomp filter, its process name and its target SDK specific behaviour, then calls `ActivityThread.main()`.
3. **`ActivityThread.main()`** prepares the main `Looper`, attaches to system_server through Binder, and enters `Looper.loop()`. From now on everything your app does on the main thread is a message handled by that loop.
4. **`bindApplication`** creates the app's `LoadedApk` and class loader, builds the `Application` instance, calls `attachBaseContext`, installs the app's `ContentProvider`s (calling each provider's `onCreate`), and only then calls `Application.onCreate()`.
5. **The activity launch** arrives as another transaction (a `ClientTransaction` with launch and resume items) and runs on the main thread after `Application.onCreate` returns.

Because providers are created before `Application.onCreate`, a library that initialises itself in a `ContentProvider` runs before your own initialisation code. That is why the App Startup library exists (one provider for all initialisers instead of one per library); App Startup & Initialization covers it.

### What Zygote gives you

Starting a Java runtime and loading the framework from scratch for every app would take seconds. Zygote does it once:

- It starts ART, loads the **boot image** (precompiled framework classes) and preloads commonly used classes, resources and shared libraries.
- `fork()` gives the child a **copy-on-write** view of all that memory. Pages are shared physically between Zygote and every app until someone writes to them. That is why framework code and resources cost each app very little RAM, and why memory tools attribute only a share of them to you (PSS).
- The child only has to load the app's own code and resources.

Variants you may hear about: the **unspecialised app process (USAP) pool**, an option (Android 10+) where Zygote forks a few processes in advance so a launch only has to specialise one; the **app zygote** (API 29+), which an app can declare to preload its own code for isolated services; and the **WebView zygote**, which forks WebView renderer processes.

A practical consequence: a process forked from Zygote has only the main thread running your code at first. Threads do not survive `fork()`, so Zygote is careful to be single-threaded at fork time, and your app starts its own pools from `Application.onCreate` or later.

### The `Application` object

There is exactly **one `Application` instance per process**, created before any other component of that process. Its lifecycle is the process lifecycle.

| Callback | When | Use it for |
| --- | --- | --- |
| Constructor | First step of `bindApplication` that runs your code | Nothing; the context is not ready |
| `attachBaseContext(base)` | Before providers | Wrapping the base context (locale), multidex on very old devices, crash reporter that must start earliest |
| `ContentProvider.onCreate` (each provider) | After `attachBaseContext`, before `Application.onCreate` | Library auto-initialisation (App Startup) |
| `onCreate()` | Before any activity, service or receiver of this process runs | Minimal, fast, process-aware initialisation: DI graph, crash reporting, strict mode in debug |
| `onConfigurationChanged` | Device configuration changed | Rarely needed at app level |
| `onTrimMemory(level)` | Memory pressure, UI hidden | Releasing caches (Garbage Collection & the Memory Model) |
| `onTerminate()` | **Never on a real device** | Nothing: it is only called in emulated process environments |

The application has no "on exit" callback you can rely on. A process is usually killed with a signal by lmkd or system_server, which runs no Java code at all.

`Application.onCreate` runs on the main thread before the first frame of any screen, and also before a `BroadcastReceiver` or a `Service` runs when the process starts for them. Heavy work here delays every cold start and every background wake-up, and can contribute to ANRs. Keep it fast and lazy (App Startup & Initialization covers the techniques).

### The main thread

The process's first thread becomes the **main thread** (also called the UI thread). It runs the main `Looper`, and the framework delivers **every component callback** on it: activity and fragment lifecycle, `Service.onCreate`/`onStartCommand`/`onBind`, `BroadcastReceiver.onReceive`, `ContentProvider.onCreate`, input events, drawing (`Choreographer` frames), and Compose recomposition. Only the methods of a `ContentProvider` called from another process (`query`, `insert`, `call`) run on Binder threads.

The system watches the main thread through **ANR** (Application Not Responding) timeouts. From the Android documentation (AOSP and Pixel defaults; manufacturers can change them):

| Condition | Timeout |
| --- | --- |
| Input event (touch, key) not handled | 5 seconds |
| `BroadcastReceiver` not finished | 10 seconds for a foreground-priority intent (`FLAG_RECEIVER_FOREGROUND`), 60 seconds for a background one; Android 14+ extends each up to double when the process is starved of CPU |
| `startForegroundService` without `startForeground` in the service | 5 seconds (newer versions crash the app with `ForegroundServiceDidNotStartInTimeException`) |
| `Service.onCreate` and `onStartCommand`/`onBind` not finished | 20 seconds foreground, 200 seconds background |
| `JobService.onStartJob`/`onStopJob` not returning | "a few seconds" (reported to apps targeting Android 14+) |

The Looper, `Handler`, `MessageQueue` and how `Dispatchers.Main` maps onto them belong to Threads, Looper, Handler & the Main Thread. The process-level point is: one thread runs your UI and your component callbacks, and blocking it for seconds gets the app an ANR dialog and a bad Android vitals score.

### The sandbox: one Linux user per app

Isolation between apps is enforced by the kernel, not by the Java runtime:

- **A UID per app**: at install time each app gets a Linux user ID (application UIDs start at 10000, `Process.FIRST_APPLICATION_UID`). On multi-user devices the effective UID also encodes the user. Files in the app's private directory (`/data/user/0/<package>`, the same as `/data/data/<package>` for the primary user) are owned by that UID and unreadable by others.
- **Permissions**: some low-level permissions (historically network and Bluetooth access) are mapped to supplementary Linux groups; most are checked by system services when you call them over Binder, using your UID as the caller identity.
- **SELinux**: every app runs in an SELinux domain (`untrusted_app` for normal apps). Since Android 9, apps targeting API 28+ also get per-app SELinux categories, so even a file you accidentally make world-readable cannot be read by another app.
- **seccomp-bpf**: since Android 8.0 app processes run with a system call filter, which blocks syscalls apps have no reason to make.
- **No shared UID**: `android:sharedUserId` (two apps from the same signer sharing a UID and data) is deprecated since API 29, and new apps should not use it; `android:sharedUserMaxSdkVersion` (API 33) lets an existing app migrate away from it.
- **Isolated processes**: a service declared with `android:isolatedProcess="true"` runs under a separate, temporary UID with no permissions and no access to the app's data. Browsers use this for renderers that parse untrusted content.

Two consequences: a native crash or a memory corruption bug in one app cannot touch another app's memory, and "root" or a debuggable build is what breaks these guarantees, not anything an app can do at runtime.

### Binder IPC

Processes cannot share memory directly, so Android uses **Binder**, a kernel driver plus user-space libraries, for almost all IPC.

How a call works:

1. The client holds a **proxy** (`BinderProxy`, or an AIDL-generated `Stub.Proxy`) for a remote object.
2. It writes arguments into a `Parcel` and calls `transact()`. The calling thread blocks for a synchronous call.
3. The Binder driver copies the data **once**, directly into a buffer the receiving process has memory-mapped. (Sockets and pipes copy twice: into the kernel and out again.)
4. A thread from the receiver's **Binder thread pool** (by default up to 15 extra threads per app process) runs `onTransact()` on the real object (the **stub**) and writes the reply.
5. The reply comes back the same way and the client thread resumes.

Features that make it more than a message pipe:

- **Caller identity**: the receiver can call `Binder.getCallingUid()` and `getCallingPid()`, filled in by the kernel and impossible to forge. This is how system services enforce permissions.
- **Object references**: you can pass a Binder object (a callback, a token) inside a transaction. The receiver gets a proxy that calls back into your process. Window tokens and activity tokens are Binder objects.
- **Death notifications**: `linkToDeath` tells you when the process hosting a remote object dies; calling a dead object throws `DeadObjectException`.
- **One-way calls**: an AIDL method marked `oneway` returns immediately without a reply and is queued at the receiver.

The limit everyone meets: the **Binder transaction buffer is 1 MB per process, shared by all transactions in progress**. A single large `Parcel` (a big `Bundle` in an `Intent`, a large saved instance state, a bitmap passed as an extra) throws `TransactionTooLargeException`. Since Android 7.0 (for apps targeting API 24+), an oversized saved state in `onSaveInstanceState` throws instead of failing silently.

```mermaid
sequenceDiagram
  participant App as AppMainThread
  participant Proxy as BinderProxy
  participant Drv as BinderDriver
  participant Pool as SystemServerBinderThread
  App->>Proxy: connectivityManager.getActiveNetwork
  Proxy->>Drv: transact with Parcel, thread blocks
  Drv->>Pool: copy once into receiver buffer
  Pool->>Pool: check calling uid, run service code
  Pool-->>Drv: reply Parcel
  Drv-->>App: unblock with result
```

Every call to a system service is a cross-process call that can take from microseconds to much longer if system_server is busy. Calls in loops or on the main thread during startup (`PackageManager` queries, `getRunningAppProcesses`, `AccountManager`) are a classic hidden cause of slow starts and ANRs. Services & Foreground Services covers bound services, `Messenger` and AIDL in detail.

### Process importance and who gets killed

The system ranks every process by importance, based on the state of the components running in it. The documented hierarchy, most important first:

| Category | Conditions (any of) | Killed when |
| --- | --- | --- |
| Foreground | Resumed activity the user interacts with; `BroadcastReceiver.onReceive` running; service executing `onCreate`, `onStart` or `onDestroy` | Last resort only |
| Visible | Activity visible but paused (behind a dialog, in multi-window); foreground service; service the system uses for a user-visible feature (live wallpaper, input method) | Only to keep foreground processes running |
| Service | A started service (`startService`) | Only when foreground and visible need the memory; long-running ones (for example 30 minutes or more) can be demoted to cached |
| Cached | Nothing currently needed; often a previously used app kept for fast switching | Freely, least recently used first, preferring large processes |

Internally, ActivityManagerService turns this into an **OOM adjustment score** per process (`oom_score_adj`, -1000 to 1000). AOSP uses values such as 0 for the foreground app, 100 for visible, 200 for perceptible (for example an app playing audio with a foreground service), 500 for services, 600 for the home app, 700 for the previous app and 900 to 999 for cached apps; system processes are negative and practically never killed.

A process's importance is the **highest** of its components, and it can be raised by clients: a process bound to by a foreground app with `BIND_AUTO_CREATE` gets an importance close to its client. That is how a media app's playback process stays alive while bound from the UI.

```mermaid
stateDiagram-v2
  state "Foreground (adj 0)" as FG
  state "Visible or FGS (adj 100 to 200)" as VIS
  state "Started service (adj 500)" as SVC
  state "Cached (adj 900 to 999)" as CACHED
  state "Frozen (no CPU)" as FROZEN
  state "Killed" as DEAD
  [*] --> FG
  FG --> VIS: activity paused or FGS
  VIS --> SVC: UI gone, service running
  SVC --> CACHED: service stops or is demoted
  VIS --> CACHED: no visible or active components
  CACHED --> FROZEN: about 10 s in cache on Android 14+
  FROZEN --> CACHED: lifecycle event such as an intent
  CACHED --> FG: user returns
  CACHED --> DEAD: lmkd or memory limiter
  FROZEN --> DEAD: lmkd
```

### The low memory killer, the freezer and the memory limiter

- **lmkd** is a userspace daemon (the old in-kernel low memory killer driver is gone). Since Android 10 it reacts to **pressure stall information (PSI)**, a kernel signal that measures how much time tasks are stalled waiting for memory, rather than to fixed free-memory thresholds. Under pressure it kills processes starting from the highest `oom_score_adj`, so cached apps die first and the foreground app last.
- The **cached apps freezer** (Android 11+, enabled through device configuration) moves cached processes into a frozen cgroup: they keep their memory but get **no CPU at all**. On Android 14 and later a cached process is frozen 10 seconds after it becomes cached, and unfrozen as soon as a lifecycle event (an intent, a resumed activity) arrives. Synchronous Binder calls to a frozen process get it killed; context-registered broadcasts are queued until it is unfrozen. A cached app therefore cannot rely on background threads, timers or coroutines continuing: they simply stop.
- The **Android 17 memory limiter** kills processes that exceed a limit derived from the device's total RAM, even when the device is not short of memory, aimed at leaks and outliers. The limit is lower for processes that are not visible, but a visible app can be killed too. Garbage Collection & the Memory Model covers it.

The design rule follows from the documentation's own advice: a cached process can be killed at any time, so it should stop all work when cached. Work that must continue needs a component that makes the process important (a foreground service with the right type) or a scheduled API that runs it later (WorkManager).

### Multiple processes

By default all components of an app run in one process named after the package. Any component can opt into another process with `android:process`:

```xml
<service
    android:name=".playback.PlaybackService"
    android:process=":playback"
    android:exported="false"
    android:foregroundServiceType="mediaPlayback" />
```

A name starting with `:` creates a process private to the app (`com.example.shop:playback`); a name starting with a lowercase letter creates a global process that other apps with the same signature and shared user could join (rare, legacy).

What every interviewer wants you to know: **each process is a separate VM with its own memory**. It has its own `Application` instance (and `Application.onCreate` runs again in it), its own statics and singletons, its own DI graph, its own caches and its own main thread. Nothing in memory is shared.

Why teams use extra processes:

- **Crash and memory isolation**: a native media or rendering library crashing takes down only its process. The heavy process's memory is accounted separately and can be killed without killing the UI.
- **Independent lifetime**: a playback or upload process can stay alive (with a foreground service) while the UI process is cached or killed.
- **Security**: isolated processes for untrusted content.

The cost:

- Startup cost for every extra process (another `Application.onCreate`, another runtime).
- Initialisation that runs in every process unless guarded (analytics SDKs uploading twice, two instances of a database connection pool).
- Cross-process data needs IPC (bound service with AIDL or `Messenger`, `ContentProvider`) and storage that supports multiple processes: `SharedPreferences` `MODE_MULTI_PROCESS` is deprecated and unreliable; DataStore offers `MultiProcessDataStoreFactory`; Room needs `enableMultiInstanceInvalidation()` for invalidation across processes; WorkManager has a separate multi-process artifact.

### What process death really means

Process death is the system killing your process, usually while it is cached and the user is in another app. It is normal, not an error, and it happens on every device, more often on low-RAM ones.

What happens:

- The kernel delivers `SIGKILL`. **No Java code runs**: no `onDestroy`, no `onStop` (it already ran when the app went to the background), no `finally` blocks, no `onCleared`.
- Everything in memory is gone: singletons, statics, `ViewModel`s, in-memory caches, running coroutines and threads, the DI graph.

What survives, because it is held by system_server or on disk:

| Survives | Held by |
| --- | --- |
| The task and its back stack (which activities, in which order) | system_server (`ActivityRecord`s) |
| Each activity's saved instance state `Bundle` (including Fragment state, `SavedStateHandle`, `rememberSaveable`) | system_server, as parcelled data |
| The `Intent` that started each activity | system_server |
| Files, databases, DataStore, `SharedPreferences` that were written | Disk |
| Scheduled work: WorkManager jobs, `JobScheduler` jobs, alarms | system_server and the job store |
| Posted notifications | system_server |

When the user returns, the system creates a **new process** (cold start, new `Application.onCreate`), then recreates only the **top activity** of the task with its saved state; activities below it are recreated later, when the user navigates back to them. Your code must be able to rebuild everything else from saved state and persistent storage. Singletons that were "initialised on the login screen" are the classic crash: the login screen is not in the restored stack, so the singleton is empty.

| Event | Process | Task and saved state | Scheduled work |
| --- | --- | --- | --- |
| Configuration change (recreating) | Same process | Activity recreated, `ViewModel` kept | Unaffected |
| Process death while cached | New process on return | Kept and restored | Kept |
| User removes the task from Recents | May be killed (OEM dependent) | Task and saved state discarded | Kept |
| Force stop (Settings or `adb shell am force-stop`) | Killed | Discarded | Alarms and jobs cancelled; app in "stopped" state, no broadcasts until the user opens it |
| App update | Killed | Task kept in Recents, but saved state is generally not restored across the update | Jobs kept |

Configuration Changes & Process Death covers saving the right state, Bundle size limits, and how to test with `adb shell am kill` (and why "Don't keep activities" is not enough).

### `ApplicationExitInfo`

Before Android 11 an app had no reliable way to learn why its previous process died. `ActivityManager.getHistoricalProcessExitReasons()` (API 30) returns recent `ApplicationExitInfo` records for your package, newest first, including:

| Field | Meaning |
| --- | --- |
| `reason` | `REASON_LOW_MEMORY`, `REASON_CRASH`, `REASON_CRASH_NATIVE`, `REASON_ANR`, `REASON_EXIT_SELF`, `REASON_SIGNALED`, `REASON_USER_REQUESTED`, `REASON_USER_STOPPED`, `REASON_EXCESSIVE_RESOURCE_USAGE`, `REASON_DEPENDENCY_DIED`, `REASON_FREEZER`, `REASON_OTHER` and more; `REASON_MEMORY_LIMITER` from API 37.2 |
| `description` | Free text from the system, for example `MemoryLimiter:AnonSwap` on Android 17.0 and 17 QPR1 |
| `importance` | The process importance at death (foreground, visible, cached...) |
| `pss`, `rss` | Memory at death, in KB |
| `timestamp`, `pid`, `processName` | When and which process |
| `getTraceInputStream()` | For ANRs, the thread dump; for native crashes (API 31+), the tombstone in protobuf format |
| `getProcessStateSummary()` | Up to 128 bytes your app stored earlier with `setProcessStateSummary()` |

`REASON_LOW_MEMORY` is reported only on devices where `ActivityManager.isLowMemoryKillReportSupported()` returns true, so compare rates per device model. This API is the only way to see kills, ANRs that the user never reported and Android 17 memory-limiter exits from inside the app.

## Code examples

### Observing whether the app is in the foreground

```kotlin
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner

/** App-level foreground/background, independent of individual activities. */
class SessionTimeoutObserver(private val onBackgrounded: () -> Unit) : DefaultLifecycleObserver {

    override fun onStart(owner: LifecycleOwner) {
        // First activity started: the app is visible again.
    }

    override fun onStop(owner: LifecycleOwner) {
        // Dispatched with a short delay (700 ms) after the last activity stops,
        // so a configuration change does not look like going to the background.
        onBackgrounded()
    }
}

// In Application.onCreate of the main process:
// ProcessLifecycleOwner.get().lifecycle.addObserver(SessionTimeoutObserver(::lockSensitiveScreens))
```

`ProcessLifecycleOwner` describes the UI state of the process, which is exactly what most "is the app in the foreground" questions mean. It does not tell you whether the process is about to be killed: there is no such signal.

### Checking the caller in code reachable over Binder

```kotlin
import android.content.ContentProvider
import android.content.ContentValues
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle

/** Exposes one method to the app's own signed companion apps; everything else is rejected. */
class SyncStatusProvider : ContentProvider() {

    override fun onCreate(): Boolean = true   // runs on the main thread before Application.onCreate: keep it trivial

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
        // Runs on a Binder thread when called from another process.
        val callingUid = Binder.getCallingUid()          // filled in by the kernel, cannot be forged
        val pm = requireNotNull(context).packageManager
        val sameSigner = pm.checkSignatures(callingUid, android.os.Process.myUid()) ==
            PackageManager.SIGNATURE_MATCH
        if (!sameSigner) throw SecurityException("Caller $callingUid is not trusted")

        return when (method) {
            "lastSync" -> Bundle().apply { putLong("timestamp", SyncStore.lastSyncMillis()) }
            else -> null
        }
    }

    override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, s: String?, a: Array<String>?): Int = 0
    override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<String>?): Int = 0
}

object SyncStore { fun lastSyncMillis(): Long = 0L }
```

In practice a signature-level custom permission on the provider (`android:permission` with `protectionLevel="signature"`) is the simpler declarative check; the point here is that Binder gives the receiver a trustworthy caller UID.

### Multi-process safe storage

```kotlin
import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.core.MultiProcessDataStoreFactory
import androidx.room.Room
import java.io.File

// Create each of these once per process (a DI singleton), never once per call site.

// Room: both processes open the same file; invalidation must cross processes.
fun buildDatabase(context: Context): AppDatabase =
    Room.databaseBuilder(context, AppDatabase::class.java, "shop.db")
        .enableMultiInstanceInvalidation()   // observers in the UI process see writes from :playback
        .build()

// DataStore: a typed store that more than one process reads and writes.
fun playbackStateStore(context: Context): DataStore<PlaybackState> =
    MultiProcessDataStoreFactory.create(
        serializer = PlaybackStateSerializer,
        produceFile = { File(context.filesDir, "playback_state.pb") },
    )

// SharedPreferences with MODE_MULTI_PROCESS is deprecated and does not give
// consistent reads across processes; do not use it for shared state.
```

`AppDatabase`, `PlaybackState` and `PlaybackStateSerializer` are the app's own Room database and DataStore `Serializer`. The single-process `DataStoreFactory` and `PreferenceDataStoreFactory` assume exactly one process writes the file; using them from two processes corrupts data or throws.

### Reporting why the previous process died

```kotlin
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.annotation.RequiresApi

data class ExitReport(
    val reason: Int,
    val description: String?,
    val importance: Int,
    val pssKb: Long,
    val stateSummary: String?,   // what we stored with setProcessStateSummary
    val anrTraceHead: String?,
)

@RequiresApi(Build.VERSION_CODES.R)
fun Context.lastExit(): ExitReport? {
    val am = getSystemService(ActivityManager::class.java)
    val info = am.getHistoricalProcessExitReasons(packageName, 0, 1).firstOrNull() ?: return null

    val trace = if (info.reason == ApplicationExitInfo.REASON_ANR) {
        // The dump starts with runtime statistics: skip to the main thread's stack.
        info.traceInputStream?.bufferedReader()?.useLines { lines ->
            lines.dropWhile { !it.startsWith("\"main\"") }.take(60).joinToString("\n")
        }
    } else null

    return ExitReport(
        reason = info.reason,
        description = info.description,
        importance = info.importance,
        pssKb = info.pss,
        stateSummary = info.processStateSummary?.toString(Charsets.UTF_8),
        anrTraceHead = trace,
    )
}

/** Call when something worth correlating with a later death changes. More than 128 bytes throws. */
@RequiresApi(Build.VERSION_CODES.R)
fun Context.recordProcessState(screen: String, sessionId: String) {
    val bytes = "$screen|$sessionId".toByteArray(Charsets.UTF_8)   // limit is in bytes, not characters
    getSystemService(ActivityManager::class.java)
        .setProcessStateSummary(bytes.copyOf(minOf(bytes.size, 128)))
}
```

Run `lastExit()` off the main thread after startup and send it with the app version and device model. Storing the current screen with `setProcessStateSummary` turns "killed by the memory limiter" into "killed by the memory limiter while on the video editor".

### Simulating process death from the command line

```bash
# Put the app in the background first (press Home), then kill it like lmkd would:
adb shell am kill com.example.shop

# Returning to the app from Recents now starts a new process and restores the top activity
# with its saved state. Compare with a force stop, which discards the task:
adb shell am force-stop com.example.shop

# Inspect the processes of the app and their current importance (oom_adj) and state:
adb shell dumpsys activity processes com.example.shop
```

`am kill` only kills processes that are safe to kill (in the background), which is the realistic scenario. Configuration Changes & Process Death covers a complete testing routine.

## Pitfalls and interview traps

> [!TRAP]
> **"`onDestroy` (or `Application.onTerminate`) is where I save data before the app is killed."** When the system kills a process for memory, no callback runs at all, and `onTerminate` is never called on real devices. Persist data when it changes or at `onStop`, and treat any in-memory state as disposable.

> [!TRAP]
> **"A singleton holds the logged-in user; it is set on the login screen."** After process death the user returns to a deep screen, a new process starts, the login screen is not recreated, and the singleton is empty. Singletons must restore themselves from persistent storage (or the screen must handle the empty case), never depend on a screen having run in this process.

> [!TRAP]
> **"`android:process` is a cheap way to give a feature more memory."** Each process is a full runtime with its own `Application`, statics and caches, plus another `Application.onCreate` on startup. Data sharing needs IPC and multi-process-safe storage. Use it for isolation or an independent lifetime, not for memory.

> [!WARNING]
> Third-party SDKs initialised unconditionally in `Application.onCreate` run in every process of the app, including processes created by other SDKs (for example a WebView or push process). Typical symptoms: analytics events doubled, a database opened from two processes, crash reporters registering twice. Guard initialisation by process name.

> [!TRAP]
> **"Swiping the app from Recents is the same as force stop."** It is not. Removing the task discards the task and its saved state and may kill the process, depending on the device; alarms, jobs and WorkManager work survive. A force stop puts the app in the stopped state: alarms and jobs are cancelled and it receives no broadcasts until the user launches it again.

> [!WARNING]
> Passing large data through Binder (a bitmap or a big list in `Intent` extras, a large saved state `Bundle`, a large result from a `ContentProvider.call`) hits the 1 MB per-process transaction buffer, shared by all in-flight transactions. It fails with `TransactionTooLargeException`, often only on the devices and screens with the most data. Pass identifiers and keep the data in a repository or file.

> [!TRAP]
> **"Background threads keep running when the app is cached, so I can finish work there."** Cached processes are frozen (no CPU) on modern devices and can be killed at any moment. Work that must finish belongs in WorkManager, or in a foreground service when the user is aware of it.

> [!TRAP]
> **"A `BroadcastReceiver` can start a thread and return."** Once `onReceive` returns the process may drop to cached importance and be killed, taking the thread with it. Use `goAsync()` for short work (with its own time limit) or enqueue WorkManager work.

## Interview questions

### Q1. What happens between tapping the app icon and `Application.onCreate`?

The launcher sends an intent to ActivityTaskManagerService in system_server through Binder. The system resolves the intent, picks or creates a task and an `ActivityRecord`, and sees that the app has no process. It asks Zygote over a local socket to fork one. Zygote forks itself; the child specialises (sets its UID and GIDs, SELinux context, seccomp filter and process name) and calls `ActivityThread.main()`, which prepares the main `Looper` and calls `attachApplication` on system_server.

system_server responds with `bindApplication`. The app creates its class loader and `Application` object, calls `attachBaseContext`, creates every `ContentProvider` declared for this process (calling their `onCreate`), and then calls `Application.onCreate()`. Only after that does the activity launch transaction run `Activity.onCreate`, `onStart` and `onResume` on the main thread, and the first frame is drawn.

The interview value is in the consequences: providers run before your `Application.onCreate` (library auto-init), everything is on the main thread (so all of it is on the critical path of cold start), and the process exists because the system decided to start a component, not because the user "opened the app".

### Q2. What is Zygote and why does Android fork it instead of starting each app from scratch?

Zygote is the process that starts the Android runtime once at boot, loads the boot image and preloads common framework classes, resources and libraries, and then forks a new process for every app (and for system_server).

Forking is faster and cheaper than starting fresh:

- **Speed**: the child inherits an already-initialised runtime and framework, so it only loads the app's own code. Starting a runtime and loading the framework per app would add a lot to every cold start.
- **Memory**: `fork()` shares pages copy-on-write. Framework code and preloaded data are physically shared by all apps until written, so each app pays only for its own pages. Memory tools report this fairly through PSS.

Trade-offs: Zygote must be single-threaded when it forks (threads are not copied by `fork()`), and everything it preloads costs boot time and RAM even for apps that never use it, so the preload list is tuned. Extensions include a pool of pre-forked unspecialised processes (USAP, Android 10+), an app zygote (API 29+) for apps that spawn many isolated processes, and a WebView zygote for renderers.

### Q3. What is the `Application` class for, and what should you avoid in `onCreate`?

`Application` is the base object for a process: one instance per process, created before any activity, service, receiver or provider of that process, and alive for the whole process lifetime. It provides the application `Context`, receives process-level callbacks (`onTrimMemory`, `onConfigurationChanged`) and is the natural root for the DI graph and process-wide services.

`onCreate()` runs on the main thread on every process start, including starts caused by a broadcast, a job or a push message with no UI at all. Anything slow here delays every cold start and every background wake-up and can contribute to ANRs. Avoid disk and network I/O, database migrations, eager initialisation of SDKs not needed for the first screen, and reflection-heavy setup. Keep crash reporting and the minimal DI setup; make everything else lazy, defer it until after the first frame, or move it to a background thread when it is safe.

The order to remember: constructor, `attachBaseContext`, every `ContentProvider.onCreate`, then `Application.onCreate`. `onTerminate()` is never called on real devices.

> [!SENIOR]
> I review `Application.onCreate` like a hot path: every line is justified by "the first screen or crash reporting needs it", and each SDK init is behind a lazy entry point or App Startup initializer. Then I measure startup with Macrobenchmark in CI so additions are visible in review, not in Play vitals a month later.

### Q4. How many `Application` instances can one app have?

One per process. Most apps run a single process, so one `Application`. If any component declares `android:process`, that process gets its own `Application` instance, its own `onCreate` call, its own statics and singletons and its own memory. Nothing in memory is shared between them.

This is a common source of bugs: SDKs initialised in `Application.onCreate` run in every process (including processes added by libraries, such as a push or WebView process), causing duplicate analytics, two database connections or two crash handlers. The fix is to check the process name (`Application.getProcessName()` on API 28+) and initialise each process for what it actually hosts.

### Q5. How does Android isolate apps from each other?

With kernel-level mechanisms, layered:

1. **A Linux UID per app** assigned at install (application UIDs start at 10000). The app's private data directory is owned by that UID, so other apps cannot read it, and processes cannot touch each other's memory.
2. **Permissions**: system services check the caller's UID (provided by Binder) before performing privileged operations; a few low-level permissions map to Linux groups.
3. **SELinux** mandatory access control: apps run in the `untrusted_app` domain, and since Android 9 apps targeting API 28+ get per-app SELinux categories, which blocks access to other apps' files even when file permissions are too open.
4. **seccomp-bpf** (Android 8.0+): a filter that blocks system calls apps have no reason to use.
5. **Isolated processes** for untrusted content: a separate temporary UID with no permissions or data access.

`sharedUserId`, which let apps from the same signer share a UID, is deprecated since API 29. The sandbox is why a native crash or exploit in one app does not directly compromise another app's data, and why security reviews focus on exported components and IPC surfaces rather than memory sharing.

### Q6. What is Binder, and why does Android use it instead of sockets or pipes?

Binder is Android's IPC mechanism: a kernel driver plus user-space libraries that let a process call methods on an object living in another process as if it were local. Clients hold a proxy; calls are marshalled into a `Parcel`, delivered by the driver, executed on a thread from the receiver's Binder thread pool, and the reply returns the same way.

Why not sockets or pipes:

- **One copy**: the driver copies the data directly into a buffer mapped into the receiver, instead of copying into and out of the kernel.
- **Trusted caller identity**: the kernel stamps every transaction with the caller's UID and PID, so the receiver can enforce permissions with `Binder.getCallingUid()`. A socket gives no identity per call; a Unix socket only exposes the peer's credentials for the connection.
- **Object references across processes**: Binder objects can be passed in calls; the receiver gets a proxy. Activity tokens, window tokens and callbacks rely on this.
- **Lifecycle**: `linkToDeath` notifies you when the remote process dies; calls on a dead object throw `DeadObjectException`.
- **Thread pool management** handled by the framework.

The costs: every system service call is a cross-process call that blocks the calling thread, the transaction buffer is limited (1 MB per process, shared), and a busy system_server makes your calls slow. So system service calls do not belong in tight loops or on the main thread during startup.

### Q7. What causes `TransactionTooLargeException`, and how do you fix it?

Every Binder transaction is copied into the receiving process's transaction buffer, which is 1 MB per process and shared by all transactions in progress. A single large `Parcel` (or many concurrent medium ones) exceeds it and the call fails with `TransactionTooLargeException`.

Common causes:

- Large `Intent` extras: a bitmap, a big list, a serialised object graph passed to `startActivity` or a `PendingIntent`.
- A large saved instance state: Fragment arguments plus view state plus a big list saved in `onSaveInstanceState`. Since Android 7.0, apps targeting API 24+ get the exception thrown when the saved state is sent to the system after `onSaveInstanceState`, instead of silent loss.
- Large results from a `ContentProvider.call` or AIDL method.

Fixes: pass identifiers, not data (an id, a URI, a file path), and keep the data in a repository, database or file; save only the minimum UI state needed to rebuild a screen (a query string, a selected id, a scroll position), not the content; for genuinely large IPC payloads use a `ContentProvider` with a file, `ParcelFileDescriptor`, `SharedMemory` (API 27+) or paging. Tools like `toolargetool` or simply logging `Bundle` parcel sizes in debug builds find the offenders.

### Q8. How does Android decide which process to kill when memory is low?

Each process gets an importance from the state of its components, turned into an OOM adjustment score. The documented categories, from most to least important: **foreground** (resumed activity, running `onReceive`, service executing a lifecycle callback), **visible** (visible but paused activity, foreground service, a service the system uses for a user-visible feature), **service** (a started service; long-running ones can be demoted), and **cached** (nothing needed right now).

The low memory killer daemon kills from the least important end: cached processes first, least recently used and larger processes preferred, then services, then visible, and the foreground process only as a last resort. A process's importance is the highest of its components and can be raised by its clients: a process bound with `BIND_AUTO_CREATE` by a foreground app inherits near-foreground importance.

What it means for design: when the user leaves your app, you are cached and will eventually be killed, with no callback. Anything that must keep running needs a component that justifies its importance (a typed foreground service the user can see) or should be scheduled with WorkManager.

### Q9. What is lmkd, and how does it decide when to kill?

lmkd is the userspace low memory killer daemon. It replaced the old in-kernel low memory killer driver. ActivityManagerService tells it each process's `oom_score_adj`, and lmkd kills processes from the highest score (cached apps around 900 to 999) downward when the system is under memory pressure.

Since Android 10 lmkd can use **pressure stall information (PSI)**, a kernel metric of how much time tasks spend stalled waiting for memory, instead of fixed free-memory thresholds. That makes kills a response to actual user-visible pressure (stalls, thrashing) rather than to a number that may not correlate with jank. Device makers tune its parameters.

From the app's side: lmkd kills arrive as `SIGKILL` with no callback, they are recorded as `REASON_LOW_MEMORY` in `ApplicationExitInfo` where the device supports reporting them, and the best defence is a small footprint when cached: trim caches on `TRIM_MEMORY_UI_HIDDEN` and `TRIM_MEMORY_BACKGROUND`, fix leaks, and avoid holding large native allocations in the background.

### Q10. What is the cached apps freezer, and what does it change for apps?

The cached apps freezer (Android 11+, enabled by device configuration) moves processes in the cached state into a frozen cgroup. Their memory stays, but their threads get no CPU. On Android 14 and later, a cached process is frozen 10 seconds after entering the cached state, and unfrozen immediately when a lifecycle event arrives (an intent, a resumed activity).

What changes:

- Background threads, coroutines, timers and `Handler` messages in a cached process stop making progress. "I'll just finish the upload on a background thread after the user leaves" silently stalls.
- A synchronous Binder call into a frozen process gets that process killed (the caller gets a `RemoteException`); one-way calls are buffered, and overflow also kills it.
- Context-registered broadcasts are queued and delivered after unfreezing; manifest-declared receivers unfreeze the app to deliver.

The positive side is less CPU and battery for cached apps and fewer reasons to kill them. The design rule is the same as for process death: when cached, stop working, and hand real background work to WorkManager or a visible foreground service.

### Q11. What does process death mean for an app, and how is it different from a configuration change?

Process death is the system killing the app's process, usually while the app is cached. No callback runs. Everything in memory disappears: `ViewModel`s, singletons, statics, caches, running coroutines. What survives is what system_server or disk holds: the task and its back stack, each activity's launching `Intent` and saved instance state `Bundle` (including `SavedStateHandle` and `rememberSaveable` data), persisted storage, scheduled jobs, alarms and notifications. When the user returns, a new process starts and the top activity is recreated with its saved state; activities below it are recreated when the user navigates back.

A configuration change (for activities that recreate on it) destroys and recreates the activity **inside the same process**: `ViewModel`s survive, singletons survive, only the activity and its views are new.

So the rule: `ViewModel` covers configuration changes, saved state covers process death for small UI state, and persistent storage covers data. Code that works across rotation can still crash after process death if it assumes a singleton was initialised by an earlier screen. Configuration Changes & Process Death covers the patterns and how to test.

> [!SENIOR]
> I add process death to the definition of done for any screen with user input or deep navigation: QA sends the app to the background, runs `adb shell am kill` and returns from recents, and we track restore crashes separately in the crash dashboard, since they are invisible in normal testing and common on low-RAM devices in emerging markets.

### Q12. What is the difference between process death, removing the app from Recents and force stop?

- **Process death (lmkd, memory limiter)**: the process is killed, but the task, its back stack and saved state stay in system_server. Returning restores the top activity with saved state. Scheduled work is unaffected.
- **Removing the task from Recents**: the task and its saved state are discarded, so returning starts from the launcher activity. Whether the process is killed immediately depends on the device and what is running (a foreground service keeps it alive on stock Android; some OEMs are more aggressive). Alarms, jobs and WorkManager work survive.
- **Force stop** (App info, or `adb shell am force-stop`): the process is killed, the task is discarded, and the app enters the **stopped state**: its alarms and jobs are cancelled and it receives no broadcasts until the user explicitly launches it again. `ApplicationExitInfo` reports it as a user-requested exit.

This matters when debugging "my scheduled notifications stopped": a force stop (or an OEM battery manager that behaves like one) cancels them, while a normal kill does not.

### Q13. When would you run part of an app in a separate process, and what are the pitfalls?

Good reasons:

- **Isolation of crashes and memory**: a media pipeline, map renderer or native SDK that can crash or use a lot of memory, so it cannot take the UI down with it, and its memory can be reclaimed separately.
- **Independent lifetime**: a playback or long upload process with a foreground service that stays alive while the UI process is cached or killed.
- **Security**: isolated processes for parsing untrusted content.

Pitfalls:

- Each process runs its own `Application.onCreate`, so initialisation must be process-aware.
- Memory is not shared: singletons, caches and DI graphs exist per process, and in-memory state silently diverges.
- Shared data needs IPC (bound service with AIDL or `Messenger`, `ContentProvider`) and multi-process-safe storage: `MultiProcessDataStoreFactory`, Room with `enableMultiInstanceInvalidation()`, not `SharedPreferences`.
- Extra startup cost and extra baseline memory (a whole runtime per process).
- Debugging and profiling are harder: you attach to the right process, logs interleave.

In 2026 most apps do not need a second process; Media3's `MediaSessionService` works fine in the main process. Reach for it with a specific crash, memory or lifetime problem in mind.

### Q14. What runs on the main thread, and what are the ANR thresholds?

The main thread runs the main `Looper`, and the framework delivers every component callback on it: activity and fragment lifecycles, `Service` callbacks, `BroadcastReceiver.onReceive`, `ContentProvider.onCreate`, input events, layout and drawing for each frame, and Compose recomposition. `ContentProvider` data methods called from other processes and AIDL methods run on Binder threads instead.

The system raises an ANR when the main thread does not respond in time. Documented thresholds: an input event not handled within 5 seconds; a `BroadcastReceiver` not finished within 10 seconds for a foreground-priority intent or 60 seconds for a background one (Android 14+ allows up to double when the process is starved of CPU); a service started with `startForegroundService` not calling `startForeground` within 5 seconds; `Service` lifecycle methods not returning within 20 seconds (200 in the background); `JobService.onStartJob`/`onStopJob` not returning within a few seconds.

Long before an ANR, any work over a frame's budget (about 16 ms at 60 Hz, 8 ms at 120 Hz) causes jank. Typical main-thread offenders are disk I/O, synchronous Binder calls to busy services, `SharedPreferences.commit()`, JSON parsing and lock contention with background threads. StrictMode in debug builds and Perfetto traces find them. Play Console's Android vitals treats a user-perceived ANR rate above 0.47% overall (or 8% on a single device model) as bad behaviour.

### Q15. What is `ApplicationExitInfo` and how would you use it in production?

`ActivityManager.getHistoricalProcessExitReasons()` (API 30) returns records describing why recent processes of your app ended: crash, native crash, ANR, low memory kill, user request, freezer, excessive resource use, dependency died, and from API 37.2 the Android 17 memory limiter. Each record has the reason, a system description, the importance at death (foreground or cached), PSS and RSS at death, a timestamp, and for ANRs and native crashes a trace stream (the thread dump or the tombstone).

In production I read it once per launch on a background thread, keep the last reported timestamp so each exit is reported once, and send it with app version and device model. It gives three things a crash reporter alone does not:

- ANRs as the system saw them, with the main thread stack, including those the user never reported.
- Low-memory and memory-limiter kills, which have no crash at all. Importance at death separates "killed while cached" (normal, watch the rate) from "killed in the foreground" (urgent).
- Context via `setProcessStateSummary()`: up to 128 bytes stored by the app before death, such as the current screen.

### Q16. Can you rely on any callback to run before your process is killed?

No. A process killed for memory (by lmkd or the memory limiter) or by force stop receives `SIGKILL`, which cannot be caught: no `onDestroy`, no `onCleared`, no `finally`, no shutdown hooks. `Application.onTerminate()` is documented as never being called on production devices.

What you do get: `onStop` (and `onSaveInstanceState` before or after it, depending on API level) when the activity goes to the background, which happens **before** the app becomes cached and killable. That is the last reliable point for UI-level work, and the reason the guidance is to persist user data as it changes or at `onStop`, and save UI state in `onSaveInstanceState`.

For work that must outlive the process, schedule it (WorkManager persists it and runs it in a new process if needed) rather than trying to finish it in a dying one.

### Q17. How do you know whether the app is in the foreground?

For your own app, observe `ProcessLifecycleOwner`: it moves to `STARTED` when the first activity starts and to `CREATED` when the last one stops, with a short delay so that configuration changes do not look like going to the background. Use it for session timeouts, locking sensitive screens, pausing global work.

For a single process's importance, `ActivityManager.getMyMemoryState(RunningAppProcessInfo)` fills in your process's current importance.

Two things not to do: poll `getRunningAppProcesses()` for other apps (it only returns your own processes on modern Android, and it is a Binder call), or treat "an activity is resumed" as the app's state (in multi-window two apps can be visible and only one resumed). And there is no signal for "about to be killed", so foreground detection is for behaviour, not for saving data.

### Q18. Design the initialisation and process strategy for a large app with many SDKs, push, and background playback.

Start from what each process needs and when.

**Processes**: keep UI, push handling and sync in the main process. Put playback in the main process too unless there is a measured reason (native crashes in the media stack, memory isolation); if separated, it gets its own `:playback` process with a foreground service of type `mediaPlayback`, a `MediaSession` as the only interface, and multi-process-safe storage for shared state. Third-party SDKs that create their own processes are audited.

**Initialisation tiers** in `Application.onCreate`, guarded by process name:

1. **Always, synchronously**: crash reporting, StrictMode in debug, the root of the DI graph (cheap: no eager singletons).
2. **Main process, before first frame, only what the first screen needs**: auth token read, feature flag defaults.
3. **After first frame or on first use**: analytics, ads, maps, image loader configuration, remote config refresh, via lazy DI providers or App Startup initializers that are not auto-run.
4. **Background-only process starts** (push, jobs): no UI-related init at all; the push handler gets a minimal graph.

**Guardrails**: a startup benchmark (Macrobenchmark cold start) in CI with a budget; a lint or review rule for new code in `Application.onCreate`; `ApplicationExitInfo` and startup traces in production; process-death testing for restore paths since a background start can be followed by a UI restore.

The trade-off: deferring initialisation makes the first screen faster but moves cost to the first interaction (the first analytics event, the first map), so I deliberately warm likely-next work on a background dispatcher after the first frame instead of paying it on first tap.

> [!SENIOR]
> The senior part of this answer is ownership: every SDK has an owner and a documented initialisation tier, and adding a line to `Application.onCreate` needs that owner to show the startup benchmark result. That stops the slow drift that makes cold start 30% worse over a year without any single bad change.

## Problem solving

### Problem 1: A singleton that crashes after process death

```kotlin
object Session {
    lateinit var user: User          // set by LoginActivity after login
}

class OrderDetailsActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "Orders for ${Session.user.name}"   // crashes in production only
    }
}
```

Crash reports show `UninitializedPropertyAccessException` on `OrderDetailsActivity`, never reproducible in QA. Explain and fix.

#### Solution

The user opens the app, logs in (so `Session.user` is set in this process), navigates to order details and switches to the camera. The app becomes cached and lmkd kills it. When the user returns, Android starts a new process and recreates `OrderDetailsActivity` from the saved task. `LoginActivity` is not part of the restored task (or is not on top), so nothing sets `Session.user` in the new process, and the `lateinit` property throws.

Fix by making the session restore itself from persistent storage and exposing it as state the UI observes, so no screen order is assumed:

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn

sealed interface SessionState {
    data object Loading : SessionState
    data object LoggedOut : SessionState
    data class LoggedIn(val user: User) : SessionState
}

class SessionRepository(
    storedUser: Flow<User?>,                // e.g. from DataStore, persisted at login
    appScope: CoroutineScope,               // application-lifetime scope from DI
) {
    val state: StateFlow<SessionState> = storedUser
        .map { user -> if (user == null) SessionState.LoggedOut else SessionState.LoggedIn(user) }
        .stateIn(appScope, SharingStarted.Eagerly, SessionState.Loading)
}

data class User(val id: String, val name: String)
```

The screen's ViewModel combines `SessionRepository.state` with its own data: `Loading` shows a placeholder, `LoggedOut` navigates to login, `LoggedIn` renders. The same code path works after a normal launch, a rotation, and a process death. Test it with "Don't keep activities" and `adb shell am kill` while on the details screen.

### Problem 2: `TransactionTooLargeException` when opening a gallery screen

```kotlin
fun openGallery(context: Context, photos: List<Bitmap>) {
    val intent = Intent(context, GalleryActivity::class.java)
        .putParcelableArrayListExtra("photos", ArrayList(photos))
    context.startActivity(intent)
}
```

It works with 2 small thumbnails and crashes with 10. Explain the mechanism and redesign it, including what the gallery should save for process death.

#### Solution

`startActivity` is a Binder call to system_server, and the `Intent` with all its extras is parcelled into the transaction. Each bitmap's pixels are copied into the parcel, and the activity's `Intent` is also kept by system_server and sent back to the app on launch and on restore. Ten 200 x 200 thumbnails in `ARGB_8888` (160,000 bytes each) already exceed the 1 MB per-process transaction buffer; one full-size photo does so alone. The same `Intent` is part of the activity record, so even if the launch succeeded, saving and restoring it would hit the limit later.

Redesign: pass identifiers, keep data where it belongs.

```kotlin
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel

private const val EXTRA_PHOTO_URIS = "photo_uris"

fun openGallery(context: Context, photoUris: List<Uri>) {
    // A few hundred bytes per URI instead of megabytes per bitmap.
    val intent = Intent(context, GalleryActivity::class.java)
        .putParcelableArrayListExtra(EXTRA_PHOTO_URIS, ArrayList(photoUris))
    context.startActivity(intent)
}

class GalleryViewModel(private val savedState: SavedStateHandle) : ViewModel() {
    // Intent extras are available in SavedStateHandle for the Activity's ViewModel.
    val photoUris: List<Uri> = savedState.get<ArrayList<Uri>>(EXTRA_PHOTO_URIS).orEmpty()

    // Only small UI state goes into saved state: which page is shown.
    val currentPage: Int get() = savedState[KEY_PAGE] ?: 0
    fun onPageChanged(page: Int) { savedState[KEY_PAGE] = page }

    private companion object { const val KEY_PAGE = "page" }
}

class GalleryActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // UI loads each URI with an image loader at display size (decoding off the main thread).
    }
}
```

If the photos only exist in memory (just captured, not saved), write them to the app's cache directory first and pass `content://` URIs from a `FileProvider`, or keep them in an application-scoped repository keyed by an id and pass the id, accepting that after process death the repository is empty and the screen must handle that case (show an error or reload from disk).

Trade-off summary: the `Intent` and saved state are a small, durable channel managed by system_server; anything big belongs in storage or a repository, referenced by id.

### Problem 3: Initialise an SDK exactly once per relevant process

A third-party push SDK starts its own `:push` process. After integrating it, analytics shows every app open counted twice and the local database occasionally reports `SQLiteDatabaseLockedException`. Explain and write the fix.

#### Solution

The SDK's service runs in `com.example.shop:push`. That process has its own `Application` instance, so `Application.onCreate` runs there too and initialises everything: the analytics SDK (which sends an "app open" event from both processes) and the database (opened by two processes with independent connection pools, contending for the same file).

```kotlin
import android.app.Application
import android.os.Build
import java.io.File

class ShopApplication : Application() {

    override fun onCreate() {
        super.onCreate()
        CrashReporter.install(this)                      // every process should report crashes

        val process = processName()
        val isMain = process == packageName
        if (isMain) {
            Analytics.init(this)                         // main process only: no double counting
            AppDatabase.init(this)                       // single writer process
            Images.init(this)
        }
        // The push process gets nothing else: the SDK hands messages to the main process
        // through its own IPC, or enqueues work with RemoteWorkManager (work-multiprocess).
    }

    private fun processName(): String =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) Application.getProcessName()
        else File("/proc/self/cmdline").readText().trimEnd('\u0000')
}

object CrashReporter { fun install(app: Application) {} }
object Analytics { fun init(app: Application) {} }
object AppDatabase { fun init(app: Application) {} }
object Images { fun init(app: Application) {} }
```

Points to mention:

- If the push process does need to write data, route it to the main process (a bound service, or `RemoteWorkManager` with the main process set as WorkManager's default process, since WorkManager's automatic initialisation runs only in the main process), or open the database with multi-process support (Room `enableMultiInstanceInvalidation()`), accepting the coordination cost.
- Content providers declared by libraries are created per process they are declared in; check the merged manifest for `android:process` attributes added by dependencies.
- Add a debug assertion or log that prints the process name in `Application.onCreate`, so a new process introduced by a dependency update is noticed in review rather than in analytics.

## Recap

- Apps run in Linux processes forked from Zygote on demand by system_server; the system starts components, the user never "starts the process".
- Cold start path: launcher intent, system_server, Zygote fork and specialisation, `ActivityThread.main`, `attachApplication`, `bindApplication`, `attachBaseContext`, every `ContentProvider.onCreate`, `Application.onCreate`, then the activity.
- Zygote preloads the runtime and framework once and shares it copy-on-write, which makes starts faster and framework memory cheap.
- One `Application` per process; `onCreate` runs on the main thread for every process start, so keep it minimal and process-aware; `onTerminate` never runs on devices.
- The main thread runs every component callback and every frame; ANR at 5 s for input and 10 s for foreground broadcasts, jank long before that.
- The sandbox is a UID per app, SELinux (per-app categories from API 28 targets), seccomp and isolated processes; `sharedUserId` is deprecated.
- Binder gives one-copy IPC with kernel-verified caller identity, cross-process object references and death notifications; the 1 MB per-process buffer causes `TransactionTooLargeException`.
- Importance (foreground, visible, service, cached) maps to an OOM score; lmkd (PSI-driven since Android 10) kills cached first; cached apps are frozen after 10 s on Android 14+; Android 17 adds a RAM-based memory limiter.
- Process death runs no callbacks and wipes memory; the task, saved state, intents, storage and scheduled work survive; the top activity is restored in a new process.
- `ApplicationExitInfo` (API 30) reports why each process died, with ANR traces, tombstones, memory at death and your own 128-byte state summary.
