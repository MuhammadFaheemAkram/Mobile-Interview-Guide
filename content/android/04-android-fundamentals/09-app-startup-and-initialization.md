---
title: App Startup & Initialization
summary: Cold, warm and hot starts, everything that happens from a launcher tap to the first frame, the cost of Application.onCreate and content providers, the App Startup library, lazy initialisation with DI, the SplashScreen API, TTID and TTFD, and how to measure startup in the lab and in production.
level: advanced
tags: [android, kotlin, startup, app-startup, splash-screen, ttid, ttfd, performance, initialization]
checked: 2026-12-23
---

## Overview

Startup is the first thing a user experiences and the metric most product teams track. It is also where architecture decisions show up as milliseconds: every SDK initialised in `Application.onCreate`, every content provider a library ships, every eager singleton in the DI graph and every synchronous disk read runs before the first frame.

Interviewers ask about startup at three depths:

1. **Vocabulary**: cold, warm and hot starts, TTID versus TTFD, what Android vitals flags as excessive.
2. **Mechanism**: what the system and your process do between the tap and the first frame, in which order, and on which thread.
3. **Engineering**: how you would take a 2.5-second cold start to under one second in a 30-module app, and keep it there.

This topic covers the startup pipeline, initialisation patterns (content providers, App Startup, lazy DI), the SplashScreen API and measurement. The Performance section owns Baseline Profiles, Macrobenchmark setup and Perfetto analysis in depth; ART, DEX & Compilation covers how compilation state affects startup.

## How it works under the hood

### The three kinds of start

| Start | Process exists? | Activity exists? | What runs | Android vitals "excessive" |
| --- | --- | --- | --- | --- |
| Cold | No | No | Process fork, `Application` creation, content providers, `Application.onCreate`, activity creation, first frame | 5 seconds or longer |
| Warm | Yes (or recreated from saved state) | No | Activity creation (possibly with a saved `Bundle`), first frame | 2 seconds or longer |
| Hot | Yes | Yes, in memory | Activity brought to front, `onStart`/`onResume`, possibly re-layout | 1.5 seconds or longer |

Android vitals measures all three using **time to initial display (TTID)**. Optimise for cold start: it is the worst case and it bounds the others. A warm start happens when the user backs out of the app (destroying the activity) and returns while the process is still alive, or when the process was killed and the activity is recreated from saved state (in that case the process is created too, so it looks like a cold start plus a `Bundle`).

### From tap to first frame

```mermaid
sequenceDiagram
  participant L as Launcher
  participant SS as SystemServer
  participant Z as Zygote
  participant App as AppProcess
  participant SF as SurfaceFlinger
  L->>SS: startActivity for the launcher intent
  SS->>SS: resolve intent, create task and ActivityRecord
  SS->>SF: show starting window from the theme or SplashScreen
  SS->>Z: request a new process for the uid
  Z->>App: fork, ActivityThread.main runs
  App->>SS: attachApplication
  SS->>App: bindApplication
  App->>App: LoadedApk, ClassLoader, Application.attachBaseContext
  App->>App: install ContentProviders, then Application.onCreate
  SS->>App: launch activity transaction
  App->>App: Activity.onCreate, onStart, onResume
  App->>App: first traversal: measure, layout, draw or first composition
  App->>SF: first frame queued by RenderThread
  SF->>SS: first frame drawn, starting window removed
```

Step by step, and what each costs:

1. **Intent resolution and the starting window** happen in `system_server`, before your code exists in memory. The starting window is drawn from your launch activity's theme (on Android 12+ it is always the system splash screen). This is why a theme with a heavy `windowBackground` drawable costs time even with an empty `onCreate`.
2. **Process creation**: Zygote forks a new process. Zygote has already preloaded the framework classes and resources, so the child starts with them shared copy-on-write. Your app's classes are not preloaded.
3. **`bindApplication`** on the main thread: open the APK, create the class loader, load DEX (or the AOT-compiled OAT/VDEX), create the `Application` via `AppComponentFactory`, call `attachBaseContext`.
4. **Content providers**: every provider declared in the merged manifest for this process is instantiated and its `onCreate` runs, on the main thread, **before** `Application.onCreate`. Libraries have used this for years as a "free" init hook.
5. **`Application.onCreate`**, main thread.
6. **Activity launch**: `Activity.onCreate` (inflate views or `setContent`), `onStart`, `onResume`.
7. **First frame**: the first `Choreographer` frame runs measure, layout and draw (or composition, layout and drawing in Compose), the RenderThread issues GPU commands, SurfaceFlinger composes. When the first frame is presented, the system removes the starting window. That moment is TTID, reported by the system as the `Displayed` log line.

Everything in steps 3 to 7 is on the **main thread**, serially. Work you move to another thread in step 5 overlaps with steps 6 and 7, unless step 6 then blocks waiting for it.

### Where cold start time actually goes

| Cost | Typical cause | Remedy |
| --- | --- | --- |
| Class loading and verification | Large DI graphs, reflection-heavy libraries, code not in the profile | Baseline and startup profiles, R8, fewer classes on the critical path |
| Interpreted or JIT code | No AOT compilation for startup code on a fresh install | Baseline Profile so ART compiles startup paths at install |
| Disk I/O on the main thread | SharedPreferences first read, reading a JSON config, opening a database | Move off main, read lazily, DataStore |
| Binder calls | Repeated `PackageManager`, `getSystemService`, `ConnectivityManager` queries | Cache, defer, call once |
| SDK initialisation | Analytics, crash reporting, ads, feature flags, maps | Defer all but crash reporting, init on a background thread, init on first use |
| Content providers from libraries | Each provider is a class load plus an `onCreate` | Merge into App Startup, remove with `tools:node="remove"` |
| DI graph construction | Eager singletons created when the component is built | `Lazy`/`Provider`, avoid work in constructors |
| First layout or composition | Deep hierarchies, large first screens, synchronous image decode | Simpler first screen, placeholders, async loading |
| Lock contention | Main thread waiting for a background init holding a lock | Avoid sharing locks between startup threads, measure in Perfetto |

### Application and the many reasons a process starts

`Application.onCreate` runs every time **a process** of your app starts, for any reason: a launcher tap, an FCM message, a WorkManager job, an alarm, a broadcast, a bound service, a content provider query from another app. In apps with several processes (`android:process` on a component), it runs once per process.

That changes what belongs there. Initialising your UI image loader, remote config fetch or analytics session in `Application.onCreate` means paying for them on every push message delivered while the app is in the background, which wastes battery and makes background work slower to finish within its window.

Android 15 (API 35) added `ApplicationStartInfo`: `ActivityManager.getHistoricalProcessStartReasons` returns recent starts with the reason (launcher, push, job, alarm, broadcast, service, content provider and others), the start type (cold, warm, hot) and timestamps for milestones such as `Application.onCreate` and first frame. `addApplicationStartInfoCompletionListener` delivers the record for the current start once its first frame is drawn, and `addStartInfoTimestamp` lets you add your own milestones. This is the production replacement for guessing why a process was started.

### Content providers as init hooks, and why App Startup exists

A library that needs a `Context` at startup can declare a provider in its manifest:

```xml
<provider
    android:name="com.example.sdk.SdkInitProvider"
    android:authorities="${applicationId}.sdk-init"
    android:exported="false" />
```

The manifest merger adds it to your app, the system creates it before `Application.onCreate`, and the library initialises itself with `context` in `onCreate()`. No code from the app developer. The cost: each provider is a class load, an object, an `attachInfo` call and an `onCreate`, all on the main thread, in an order you do not control, and impossible to defer.

**Jetpack App Startup** (`androidx.startup`) replaces N providers with one: `InitializationProvider`. Libraries and apps implement `Initializer<T>` and register it as `<meta-data>` under that provider. At startup the provider reads the meta-data, builds the dependency graph from each initializer's `dependencies()`, and runs them in topological order, once each.

```mermaid
flowchart TD
  IP["InitializationProvider.onCreate"] --> R["Read meta-data entries"]
  R --> C["CrashReportingInitializer"]
  R --> W["WorkManagerInitializer"]
  R --> A["AnalyticsInitializer"]
  A -->|"depends on"| L["LoggerInitializer"]
  W --> D
  L --> D["Run in dependency order on the main thread"]
  D --> AP["Application.onCreate"]
```

What App Startup gives you:

- **One provider** instead of many, so less fixed cost per library.
- **Explicit ordering** through `dependencies()`, with cycle detection.
- **Lazy initialisation**: remove an initializer's meta-data with `tools:node="remove"` and call `AppInitializer.getInstance(context).initializeComponent(X::class.java)` when the feature first needs it. Dependencies are initialised too, once.
- **Opt-out**: remove the whole `InitializationProvider` and initialise manually.

What it does not give you: it runs on the main thread, synchronously, before `Application.onCreate`. App Startup reduces overhead and adds control; it does not make slow initialisation fast. Many popular SDKs (Firebase uses its own `FirebaseInitProvider`, for example) still ship their own providers.

### Lazy initialisation with DI

The goal is that the first screen only constructs what it uses. In Hilt or Dagger:

- Bindings are created on first request, but `@Singleton` objects requested by the first screen's ViewModel are created during that ViewModel's construction, on the main thread.
- Inject `dagger.Lazy<T>` or `Provider<T>` for dependencies that are not needed on the first frame. Construction happens on `get()`.
- Keep constructors free of I/O. A repository that opens a database or reads a file in `init` turns every injection into startup cost.
- `@HiltAndroidApp` generates the component at `Application.onCreate`; constructing the component is cheap, the objects inside it are what cost.
- Field injection in `Application` (an `@Inject lateinit var analytics: Analytics`) forces those objects to be created in `Application.onCreate`. Inject a `Lazy` there, or start them from an initializer.

### Ordering background initialisation

A common production structure:

| Phase | Thread | Examples |
| --- | --- | --- |
| Before first frame, blocking | Main | Crash reporting, strict minimum DI, theme and locale, anything the first screen needs synchronously |
| Before first frame, parallel | Background | Prefetch first screen data, warm a database connection, read feature flags from disk |
| After first frame | Background, or main when idle | Analytics, remote config fetch, ads SDK, image cache warmup, deferred feature modules |
| On first use | Caller's choice | Maps, payments SDK, chat, camera |

"After first frame" can be implemented with `Looper.myQueue().addIdleHandler { ...; false }` posted from the first activity, with `View.post` after `onResume`, or with a coroutine on an application scope that waits for a "first frame drawn" signal. WorkManager is the wrong tool for this: it is for work that must survive process death, not for "a bit later".

### The SplashScreen API

From Android 12 the system shows a splash screen for every app on cold and warm start: the app icon centred on a background colour, animated into your first frame. You cannot disable it, so the old pattern of a separate `SplashActivity` now shows two splash screens and adds an activity launch to TTID.

The `androidx.core:core-splashscreen` library brings the same API back to API 23:

- A splash theme with `windowSplashScreenBackground`, `windowSplashScreenAnimatedIcon` (an adaptive icon or an animated vector drawable), optional `windowSplashScreenIconBackgroundColor` and `postSplashScreenTheme`.
- `installSplashScreen()` in the launch activity, **before** `super.onCreate()`. It swaps to `postSplashScreenTheme`.
- `setKeepOnScreenCondition { ... }` keeps the splash while a condition holds. It is polled before each frame, so it must be cheap and non-blocking (read a `StateFlow` value).
- `setOnExitAnimationListener { provider -> ... }` replaces the default exit animation with your own.

Icon sizing: with an icon background, the icon is 240 by 240 dp and must fit in a 160 dp circle; without one, 288 by 288 dp fitting in a 192 dp circle. Keep any animated icon short; the platform guidance is to stay within 1000 ms.

The key judgement: keeping the splash on screen until data arrives holds back the first frame, so TTID grows and the user looks at a logo for longer. Keep it only for a short, bounded wait (reading a cached session from disk to decide between login and home), never for a network call.

### TTID and TTFD

- **TTID (time to initial display)**: time until the first frame of the launched activity is drawn. Reported automatically (`Displayed` in Logcat, Android vitals, Macrobenchmark `timeToInitialDisplayMs`).
- **TTFD (time to full display)**: time until the app is usable with the content the user came for. The system cannot know this, so you signal it with `Activity.reportFullyDrawn()`. Logcat then prints `Fully drawn`. If you never call it, no TTFD is reported. If you call it before TTID, both are reported as the same value.

`ComponentActivity.fullyDrawnReporter` coordinates several sources: each async load calls `addReporter()` before it starts and `removeReporter()` when it finishes, and `reportFullyDrawn()` fires when the count reaches zero. Compose wraps this as `ReportDrawn()`, `ReportDrawnWhen { predicate }` and `ReportDrawnAfter { suspend block }`.

TTFD is the more honest metric. A team that optimises TTID only can "win" by showing an empty shell faster while the content arrives no sooner. Track both, and make TTFD the one product cares about.

### Measuring

| Where | Tool | What it gives |
| --- | --- | --- |
| Quick local check | `adb shell am start-activity -W -S -n pkg/.MainActivity` | `TotalTime` (roughly TTID) for a forced cold start |
| Logcat | `Displayed` and `Fully drawn` lines from `ActivityTaskManager`/`ActivityManager` | TTID and TTFD per launch, system-reported (disable app-only filters) |
| Lab, CI | Macrobenchmark `StartupTimingMetric` with `CompilationMode` | Repeatable TTID and TTFD percentiles on a real device, release-like build |
| Deep dive | Perfetto system trace with custom `trace("name") { }` sections | Main thread states, binder calls, lock contention, class loading, I/O |
| Production | Android vitals, `ApplicationStartInfo` (API 35+), your own timestamps from `Process.getStartUptimeMillis()` | Real users, real devices, by start type and reason |

Rules for measuring correctly: measure **release** builds with R8 and a Baseline Profile (debuggable builds run without ahead-of-time compiled code and with extra checks), on a **low-to-mid range device**, with the process killed and, for a true cold start, caches dropped. Compare percentiles (P50 and P90), not single runs.

## Code examples

### A lean Application with phased initialisation

```kotlin
@HiltAndroidApp
class App : Application() {

    // Lazy: nothing is constructed here.
    @Inject lateinit var analytics: dagger.Lazy<Analytics>
    @Inject lateinit var remoteConfig: dagger.Lazy<RemoteConfig>
    @Inject @ApplicationScope lateinit var appScope: CoroutineScope

    override fun onCreate() {
        super.onCreate() // Hilt injects here
        trace("App.onCreate") {
            // Phase 0: must be first, must be synchronous.
            CrashReporter.init(this)

            if (!isMainProcess()) return@trace // ":sync" process needs nothing else

            // Phase 1: parallel, off the main thread, does not block first frame.
            appScope.launch(Dispatchers.IO) {
                traceAsync("prefetch", cookie = 0) { remoteConfig.get().loadCachedValues() }
            }
        }
    }

    // Phase 2 is triggered by the first activity after its first frame.
    fun onFirstFrameDrawn() {
        appScope.launch(Dispatchers.Default) {
            analytics.get().startSession()
            remoteConfig.get().fetchAndActivate()
        }
    }

    private fun isMainProcess(): Boolean =
        if (Build.VERSION.SDK_INT >= 28) getProcessName() == packageName else true
}
```

`trace` comes from `androidx.tracing` and creates a named section visible in Perfetto and in Macrobenchmark traces. Around suspending code use `traceAsync`, because a plain section must begin and end on the same thread. Leave these sections in release builds: they are cheap when tracing is off.

### App Startup initializers with dependencies

```kotlin
class LoggerInitializer : Initializer<Logger> {
    override fun create(context: Context): Logger =
        Logger.install(context, minLevel = if (BuildConfig.DEBUG) Log.DEBUG else Log.WARN)

    override fun dependencies(): List<Class<out Initializer<*>>> = emptyList()
}

class AnalyticsInitializer : Initializer<Analytics> {
    override fun create(context: Context): Analytics =
        Analytics.create(context, logger = Logger.instance)

    // Guaranteed to run after LoggerInitializer, once.
    override fun dependencies(): List<Class<out Initializer<*>>> =
        listOf(LoggerInitializer::class.java)
}

class MapsInitializer : Initializer<Unit> {
    override fun create(context: Context) {
        MapsSdk.initialize(context) // expensive: only when the user opens the map
    }
    override fun dependencies(): List<Class<out Initializer<*>>> =
        listOf(LoggerInitializer::class.java)
}
```

```xml
<provider
    android:name="androidx.startup.InitializationProvider"
    android:authorities="${applicationId}.androidx-startup"
    android:exported="false"
    tools:node="merge">

    <!-- Eager: runs at startup. LoggerInitializer is discovered through dependencies(). -->
    <meta-data
        android:name="com.example.app.init.AnalyticsInitializer"
        android:value="androidx.startup" />

    <!-- Lazy: ensure it is not run at startup, even if a library registered it. -->
    <meta-data
        android:name="com.example.app.init.MapsInitializer"
        tools:node="remove" />
</provider>
```

```kotlin
// Inside the map feature, on first use.
fun Context.ensureMaps() {
    AppInitializer.getInstance(this).initializeComponent(MapsInitializer::class.java)
}
```

`initializeComponent` is idempotent and thread-safe: the second call returns the cached result. Call it from a background thread if the SDK allows, because it runs `create` on the calling thread.

### Custom WorkManager configuration without the default initializer

WorkManager registers its own initializer through App Startup. To provide a `HiltWorkerFactory` or a custom executor, remove it and implement `Configuration.Provider`; WorkManager then initialises lazily on the first `WorkManager.getInstance(context)` call.

```xml
<provider
    android:name="androidx.startup.InitializationProvider"
    android:authorities="${applicationId}.androidx-startup"
    tools:node="merge">
    <meta-data
        android:name="androidx.work.WorkManagerInitializer"
        android:value="androidx.startup"
        tools:node="remove" />
</provider>
```

```kotlin
@HiltAndroidApp
class App : Application(), Configuration.Provider {
    @Inject lateinit var workerFactory: HiltWorkerFactory

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder()
            .setWorkerFactory(workerFactory)
            .setMinimumLoggingLevel(if (BuildConfig.DEBUG) Log.DEBUG else Log.ERROR)
            .build()
}
```

A side benefit: WorkManager's database is no longer opened at every process start.

### SplashScreen with a bounded keep condition

```kotlin
@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    private val viewModel: LaunchViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen() // before super.onCreate
        super.onCreate(savedInstanceState)

        // Polled before each frame: must be a cheap read.
        splash.setKeepOnScreenCondition { viewModel.launchState.value == LaunchState.Loading }

        enableEdgeToEdge()
        setContent {
            AppTheme {
                when (val state = viewModel.launchState.collectAsStateWithLifecycle().value) {
                    LaunchState.Loading -> Unit // splash still visible
                    LaunchState.SignedOut -> LoginScreen()
                    is LaunchState.SignedIn -> HomeScreen(state.userId)
                }
            }
        }
    }
}

@HiltViewModel
class LaunchViewModel @Inject constructor(
    session: SessionStore, // DataStore-backed, reads a small file
) : ViewModel() {
    val launchState: StateFlow<LaunchState> = session.currentUserId
        .map { id -> if (id == null) LaunchState.SignedOut else LaunchState.SignedIn(id) }
        .withFallbackAfter(400.milliseconds, fallback = LaunchState.SignedOut)
        .stateIn(viewModelScope, SharingStarted.Eagerly, LaunchState.Loading)
}

sealed interface LaunchState {
    data object Loading : LaunchState
    data object SignedOut : LaunchState
    data class SignedIn(val userId: String) : LaunchState
}

// Emits the fallback if the first value takes too long. The real value still follows
// when it arrives, so a slow read corrects itself instead of signing the user out.
fun <T> Flow<T>.withFallbackAfter(timeout: Duration, fallback: T): Flow<T> = channelFlow {
    val timer = launch {
        delay(timeout)
        send(fallback)
    }
    collect { value ->
        timer.cancelAndJoin() // no fallback after a real value
        send(value)
    }
}
```

```xml
<style name="Theme.App.Starting" parent="Theme.SplashScreen">
    <item name="windowSplashScreenBackground">@color/splash_background</item>
    <item name="windowSplashScreenAnimatedIcon">@drawable/ic_launcher_foreground</item>
    <item name="postSplashScreenTheme">@style/Theme.App</item>
</style>
```

The timeout is the important part: a corrupted or slow session file must not leave the user staring at a logo.

### TTFD with FullyDrawnReporter in Views and Compose

```kotlin
// Views: two independent loads must both finish.
class FeedActivity : AppCompatActivity() {
    private val viewModel: FeedViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_feed)

        fullyDrawnReporter.addReporter() // header
        fullyDrawnReporter.addReporter() // first page of the feed

        lifecycleScope.launch {
            viewModel.header.filterNotNull().first()
            fullyDrawnReporter.removeReporter()
        }
        lifecycleScope.launch {
            viewModel.items.first { it.isNotEmpty() }
            fullyDrawnReporter.removeReporter()
        }
    }
}
```

```kotlin
// Compose: report when the list has content.
@Composable
fun FeedScreen(viewModel: FeedViewModel = hiltViewModel()) {
    val items by viewModel.items.collectAsStateWithLifecycle()
    ReportDrawnWhen { items.isNotEmpty() }
    LazyColumn {
        items(items, key = { it.id }) { FeedRow(it) }
    }
}
```

Report on the **user-visible** condition (the first page is on screen), not on "the network call returned". If the feed is served from a Room cache first, TTFD reflects the cache, which is exactly the improvement you want to measure.

### Reading ApplicationStartInfo in production (API 35+)

```kotlin
class StartupReporter(private val context: Context, private val metrics: Metrics) {

    fun install() {
        if (Build.VERSION.SDK_INT < 35) return
        val am = context.getSystemService(ActivityManager::class.java)
        // One-shot, and fires once the first frame is drawn: it covers UI starts only.
        am.addApplicationStartInfoCompletionListener(context.mainExecutor) { info ->
            val ts = info.startupTimestamps
            val launch = ts[ApplicationStartInfo.START_TIMESTAMP_LAUNCH]
            val firstFrame = ts[ApplicationStartInfo.START_TIMESTAMP_FIRST_FRAME]
            val appOnCreate = ts[ApplicationStartInfo.START_TIMESTAMP_APPLICATION_ONCREATE]

            metrics.record(
                name = "app_start",
                attributes = mapOf(
                    "type" to info.startType.toString(),   // cold, warm, hot
                    "reason" to info.reason.toString(),    // launcher, push, job...
                ),
                valuesMs = buildMap {
                    if (launch != null && firstFrame != null) {
                        put("ttid", (firstFrame - launch) / 1_000_000)
                    }
                    if (launch != null && appOnCreate != null) {
                        put("to_app_oncreate", (appOnCreate - launch) / 1_000_000)
                    }
                },
            )
        }
    }
}
```

Timestamps are in nanoseconds. A process started by a push or a job never draws a frame, so this listener does not report it: read `getHistoricalProcessStartReasons` on the next launch and segment by `reason` to see how many of your cold starts are background ones, which changes what you optimise. Older devices can fall back to `Process.getStartUptimeMillis()` and your own first-frame timestamp.

### Deferring work until after the first frame

```kotlin
class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { AppRoot() }

        // Runs after the first frame has been drawn and the queue is idle.
        window.decorView.post {
            Looper.myQueue().addIdleHandler {
                (application as App).onFirstFrameDrawn()
                false // remove the handler after one run
            }
        }
    }
}
```

An idle handler runs only when the main thread's queue is empty, so it naturally waits for the startup frames. Keep what it does on the main thread tiny and launch the rest on a background dispatcher.

## Pitfalls and interview traps

> [!TRAP]
> **"Moving init to a background thread always helps."** Only if the main thread does not wait for it. A background SDK init that takes a lock the first screen also needs, or a `runBlocking` in `onCreate` to get a value from it, turns parallel work into serial work plus thread overhead. Perfetto shows this as the main thread in `S` (sleeping) state on a monitor.

> [!TRAP]
> **"App Startup makes initialisation asynchronous."** It does not. Initializers run synchronously on the main thread inside `InitializationProvider.onCreate`, before `Application.onCreate`. App Startup reduces provider overhead and gives ordering and lazy init; slow initializers are still slow.

> [!TRAP]
> **"`Application.onCreate` runs when the user opens the app."** It runs whenever any process of the app starts: push messages, jobs, alarms, broadcasts, providers, bound services, and once per process in multi-process apps. Heavy UI-oriented init there wastes battery in background starts.

> [!WARNING]
> Keeping the splash screen on until a network response arrives turns a fast TTID into a long logo screen, and with no timeout a slow or failed request leaves users stuck. Keep it only for fast, local, bounded checks.

> [!TRAP]
> **"Measure startup on the debug build from Android Studio."** Debug builds are not R8-optimised, run without ahead-of-time compiled code and with debug checks, and launching from the IDE attaches a debugger and can disable compilation. Measure release-like builds with Macrobenchmark on a physical device.

> [!TRAP]
> **"TTID is the startup metric."** TTID is what Android vitals reports, but users care about TTFD. An app that shows a blank shell in 400 ms and content at 2.5 s has a good TTID and a bad experience. Call `reportFullyDrawn` correctly and track both.

> [!WARNING]
> A `SplashActivity` that routes to `MainActivity` adds a full extra activity launch, and on Android 12+ shows after the system splash, so users see two. Use the SplashScreen API in the real launch activity.

> [!TRAP]
> **"Content providers are free init hooks."** Each one costs a class load, an instance and a main-thread `onCreate`, before your code can run, in an order you do not control. Audit the merged manifest for providers and remove or merge the ones you can.

> [!WARNING]
> Reading SharedPreferences on the main thread at startup blocks on the first load of the whole XML file. One "is onboarding done" flag in a 200 KB preferences file is a classic hidden cost. Split files, move to DataStore and read asynchronously.

## Interview questions

### Q1. What are cold, warm and hot starts?

A **cold start** begins with no process: the system forks a process from Zygote, creates the `Application`, runs content providers and `Application.onCreate`, then creates the activity and draws the first frame. A **warm start** has some of that already: the process is alive but the activity must be created (for example, the user pressed Back and relaunched), or the process is recreated and the activity restored from a saved `Bundle`. A **hot start** brings an existing activity back to the foreground: `onStart`, `onResume` and a redraw.

Android vitals flags starts as excessive at 5 seconds or more for cold, 2 seconds or more for warm and 1.5 seconds or more for hot, measured as TTID. I optimise for cold start: it is the worst case, it is what new users see, and improvements there usually carry over.

### Q2. Walk me through what happens from tapping the icon to the first frame.

The launcher calls `startActivity`. In `system_server`, the activity task manager resolves the intent, creates the task and activity record, and immediately shows a **starting window** (the splash screen on Android 12+) built from the launch theme. It asks Zygote to fork a process. In the new process `ActivityThread.main` starts the main looper and attaches to `system_server`, which sends `bindApplication`.

On the main thread the app loads its APK and class loader, creates the `Application`, calls `attachBaseContext`, installs every content provider in the manifest (calling each `onCreate`), then calls `Application.onCreate`. Next the system sends the launch-activity transaction: `Activity.onCreate`, `onStart`, `onResume`. The first `Choreographer` frame runs measure, layout and draw (or composition, layout and drawing), the RenderThread submits it, and SurfaceFlinger presents it. The system then removes the starting window. That moment is TTID.

The important part for optimisation: steps from `bindApplication` to the first frame are serial on the main thread, so anything added there adds directly to TTID.

### Q3. In what order are `attachBaseContext`, content provider `onCreate` and `Application.onCreate` called?

`Application.attachBaseContext` first, then every content provider's `onCreate` for that process, then `Application.onCreate`. Providers run before `Application.onCreate` so that the app's own code can use them during its initialisation.

Consequences: a library's init provider runs before your code, so you cannot configure it from `Application.onCreate` unless you disable its provider. Code in a provider's `onCreate` cannot rely on anything set up in `Application.onCreate`. And a crash reporter initialised in `Application.onCreate` misses crashes in providers; initialise it from `attachBaseContext` or as the first App Startup initializer if that matters.

### Q4. What is the App Startup library and what problem does it solve?

It replaces the "one content provider per library" pattern with a single `InitializationProvider`. Each component implements `Initializer<T>` with `create(context)` and `dependencies()`, and registers itself as `<meta-data>` under the provider. At startup the provider discovers initializers from meta-data, resolves their dependency graph and runs each once in order.

It solves three problems: the per-provider overhead, the lack of ordering between libraries, and the inability to defer. To make an initializer lazy you remove its meta-data with `tools:node="remove"` and call `AppInitializer.initializeComponent` on first use.

It does not make init asynchronous: initializers still run on the main thread before `Application.onCreate`. Many SDKs still ship their own providers, so you also audit the merged manifest.

### Q5. How do you decide what to initialise at startup and what to defer?

I classify every initialisation by when it is first needed:

| Bucket | Rule | Examples |
| --- | --- | --- |
| Synchronous, first | Needed to capture failures or render anything at all | Crash reporting, minimal DI |
| Parallel before first frame | Needed for the first screen, can load in parallel | Cached data for the home screen, feature flags from disk |
| After first frame | Needed soon but not for the first frame | Analytics session, remote config fetch, ad SDK |
| On first use | Only some users or screens need it | Maps, payments, chat, video player |

Then I check process reasons: anything not needed in a push or job process is skipped there. The criterion is user-visible: does the first meaningful frame need it? If not, it does not belong on the critical path.

> [!SENIOR]
> In a large app the hard part is governance, not the code. I would add a startup budget to CI using Macrobenchmark on a fixed device, require a trace section around every new initializer, and make "what does this add to cold start?" a standard question when a team proposes a new SDK. Without that, startup regresses a few milliseconds per release until someone schedules a rewrite.

### Q6. What is the SplashScreen API and how should you use it?

From Android 12 every app gets a system splash screen on cold and warm starts: the app icon on a background colour, shown by `system_server` before your process exists, then animated into your first frame. `androidx.core:core-splashscreen` backports the API to API 23.

Usage: a starting theme with `windowSplashScreenBackground`, `windowSplashScreenAnimatedIcon` and `postSplashScreenTheme`; `installSplashScreen()` in the launch activity before `super.onCreate()`; optionally `setKeepOnScreenCondition` to hold it while a cheap, bounded condition is true, and `setOnExitAnimationListener` for a custom exit.

What to avoid: a separate `SplashActivity` (extra activity launch, double splash on 12+), keeping the splash for network calls, and keep conditions that block (the condition is polled each frame).

### Q7. What is the difference between TTID and TTFD, and how do you report TTFD?

TTID is the time to the first frame of the launched activity, reported automatically by the system. TTFD is the time until the app shows the content the user came for and is usable; the app signals it by calling `reportFullyDrawn()`.

With several async sources I use `fullyDrawnReporter`: `addReporter()` before each load, `removeReporter()` when its content is on screen; it calls `reportFullyDrawn()` when all are released. In Compose, `ReportDrawnWhen { list.isNotEmpty() }` or `ReportDrawnAfter { ... }`. If you call it before TTID, the two values are reported as equal; if you never call it, there is no TTFD.

I treat TTFD as the product metric and TTID as the platform metric, because it is easy to improve TTID by drawing an empty shell sooner without showing content any earlier.

### Q8. How do you measure startup reliably?

Locally for a quick check, `adb shell am start-activity -W -S` gives a forced cold start's total time, and Logcat's `Displayed` line gives TTID. For decisions I use **Macrobenchmark** with `StartupTimingMetric` and `StartupMode.COLD` on a physical mid-range device, against a release-like build with R8, running enough iterations to compare medians and P90. I compare compilation modes (none, partial with a Baseline Profile, full) to see what the profile buys.

For diagnosis I capture a **Perfetto** trace with custom trace sections around initialisation and look at the main thread: running versus sleeping, binder transactions, lock contention, class loading, I/O. In production I watch Android vitals, and on API 35+ record `ApplicationStartInfo` with start type and reason.

> [!SENIOR]
> A senior answer separates "is it slower" (Macrobenchmark in CI, statistically compared against a baseline) from "why is it slower" (a trace from the same run). I would wire the benchmark into a nightly job with a regression threshold and keep the traces as artifacts, so a regression comes with its explanation.

### Q9. Why are Baseline Profiles important for startup? (brief)

On a fresh install, without a profile, ART runs startup code in the interpreter and JIT until the device has collected a profile and compiled it in the background, which takes days. A Baseline Profile ships the list of hot classes and methods with the app, so ART compiles them ahead of time at install. A startup profile additionally lets R8 lay out the DEX so startup classes sit together, reducing page faults. The improvement on cold start for an unoptimised app is commonly substantial, which is why it is the first thing to check. Cloud profiles from Play give a similar effect after the app has some installs, but not on day one of a release. Generation and verification are covered in the Performance section.

### Q10. Your app's cold start TTID is 2.8 seconds on a mid-range device. How do you approach it?

First, make sure the number is real: release build, Baseline Profile present, Macrobenchmark cold start median and P90. Then capture a trace and split the time into system work before `bindApplication`, `bindApplication` (class loading, providers), `Application.onCreate`, activity creation and first frame.

Typical findings and fixes, in the order I would check:

1. **No or stale Baseline Profile**: add or regenerate it, verify with `CompilationMode.Partial`.
2. **Providers and SDK init**: list providers in the merged manifest, remove or defer; move SDK init after first frame or to first use.
3. **Main thread I/O and binder calls**: SharedPreferences reads, database opens, `PackageManager` queries; move them, cache them, or make them lazy.
4. **DI graph**: eager singletons created for the first screen; switch to `Lazy` and remove I/O from constructors.
5. **First screen**: heavy layouts, synchronous image decode, a first composition with too much content; show a lighter first frame and load progressively.

Then lock the gains in with a CI benchmark and trace sections around anything new.

### Q11. Why is `Application.onCreate` sometimes called without any UI showing?

Because a process can be started for any component: an FCM message delivered to `FirebaseMessagingService`, a WorkManager job, an alarm, a broadcast receiver, a bound service, or another app querying your content provider. Every process start creates the `Application` and calls `onCreate`. In multi-process apps it is called once per process, each with its own memory.

So `Application.onCreate` should contain only what every process needs. UI-oriented work (image loader warmup, analytics screen session, remote config fetch) should be triggered by the first activity, or guarded by process name. On API 35+ `ApplicationStartInfo` tells you why the process started, which makes it measurable how much of your startup cost is spent on background starts.

### Q12. How does DI affect startup, and how do you keep Hilt from slowing it down?

Constructing the Hilt component is cheap; what costs is creating the objects in it. When the first activity's ViewModel is injected, every transitive dependency that does not exist yet is constructed on the main thread at that moment, except those behind `Lazy` or `Provider`. If those constructors open databases, read files, build OkHttp clients with interceptors or initialise SDKs, that is startup time.

Fixes: inject `Lazy<T>` or `Provider<T>` for dependencies not needed on the first frame; keep constructors free of I/O and move initialisation into suspend functions called on a background dispatcher; avoid field injection of heavy objects in `Application`; split rarely used features into their own components or feature modules. Use KSP for Dagger and Hilt to speed up builds, but note that it does not change runtime cost; runtime cost comes from what you construct and when.

### Q13. What is a startup trace section, and why add them in release builds?

A trace section is a named interval written to the system trace: `androidx.tracing.trace("Analytics.init") { ... }` (or `Trace.beginSection`/`endSection`). In Perfetto and in Macrobenchmark traces it appears as a labelled slice on the thread that ran it.

They are nearly free when tracing is not active: the check is a cheap flag read. Keeping them in release builds means your benchmark and any field trace (for example from `ProfilingManager`) show exactly which initializer cost what, without rebuilding with instrumentation. I add one around every initializer and every significant step of the first screen's loading.

### Q14. How do you handle a first screen that needs data before it can show anything useful?

Avoid the network on the critical path. Show a usable first frame from local data: a Room or DataStore cache rendered immediately, then refreshed. If there is no cache (first launch), show a skeleton layout that matches the final layout, so the first frame is fast and the transition does not jump. Keep the splash only for local, bounded decisions such as "is a user signed in".

Measure TTFD as "the first page from cache is on screen", which rewards offline-first design. Start the network request as early as possible, in parallel: kick it off from the ViewModel at creation or prefetch from `Application.onCreate` on a background dispatcher for launcher starts only, but never block the first frame on it.

### Q15. What is in a Perfetto startup trace that tells you the main thread is waiting rather than working?

The thread state track. Running means it is on a CPU and working; `R` (runnable) means it is ready but waiting for a free CPU, a sign of too many busy threads; `S` (sleeping) means it is blocked, typically on a lock, a binder reply or a `Future.get()`; `D` (uninterruptible sleep) usually means disk I/O, often a page fault reading code or resources from the APK.

Long `S` slices next to a `binder transaction` slice mean a synchronous IPC to a system service. `S` on a monitor (shown as `Lock contention on ...` slices) means the main thread is waiting for another thread holding a lock, the classic case being a background SDK init. Many short `D` slices during class loading suggest the code is not in a profile or the DEX layout is poor, which is what startup profiles address.

### Q16. How would you design initialisation for a modular app with 30 feature modules?

Principle: features must not add startup cost unless the first screen uses them.

- Each feature exposes its initialisation as an App Startup `Initializer` or a DI multibinding of a `FeatureInitializer` interface with a declared phase (`BeforeFirstFrame`, `AfterFirstFrame`, `OnFirstUse`).
- The app module runs phases: a small fixed set before the first frame, the rest after the first frame on a background dispatcher, and `OnFirstUse` through the feature's entry point.
- A CI check fails the build if a module adds a `<provider>` or an initializer in the `BeforeFirstFrame` phase without an approved owner.
- Each initializer is wrapped in a trace section with its module name, so Macrobenchmark traces attribute cost per team.

```kotlin
enum class InitPhase { BeforeFirstFrame, AfterFirstFrame, OnFirstUse }

interface FeatureInitializer {
    val name: String // explicit: class names are obfuscated by R8
    val phase: InitPhase
    suspend fun initialize()
}

class StartupOrchestrator @Inject constructor(
    private val initializers: Set<@JvmSuppressWildcards FeatureInitializer>,
    @ApplicationScope private val scope: CoroutineScope,
) {
    fun runAfterFirstFrame() = scope.launch(Dispatchers.Default) {
        initializers.filter { it.phase == InitPhase.AfterFirstFrame }
            .map { init -> async { traceAsync(init.name, cookie = 0) { init.initialize() } } }
            .awaitAll()
    }
}
```

> [!SENIOR]
> The organisational point: a shared startup budget with per-module attribution turns startup from a periodic emergency into a reviewed resource, like APK size. Teams see their own cost in the nightly report and can trade it off themselves.

## Problem solving

### Problem 1: Fix this Application

Review the code and restructure it. The app shows a home feed. Push messages wake it often.

```kotlin
class App : Application() {
    lateinit var db: AppDatabase
    override fun onCreate() {
        super.onCreate()
        CrashReporter.init(this)
        db = Room.databaseBuilder(this, AppDatabase::class.java, "app.db")
            .allowMainThreadQueries().build()
        val prefs = getSharedPreferences("settings", MODE_PRIVATE)
        Locale.setDefault(Locale(prefs.getString("lang", "en")!!))
        Analytics.init(this)
        Ads.init(this)
        MapsSdk.initialize(this)
        runBlocking { RemoteConfig.fetch() }
        ImageLoader.warmUp(this)
    }
}
```

#### Solution

Problems, in order of impact:

1. `runBlocking { RemoteConfig.fetch() }` blocks the main thread on the network at every process start, including push starts. Worst offender: unbounded and network-dependent.
2. `allowMainThreadQueries()` hides main-thread database access everywhere, not just here.
3. Maps, ads, analytics and image loader warmup run for every process start, including pushes, and before the first frame.
4. SharedPreferences read on the main thread to set the locale; and `Locale.setDefault` is the wrong mechanism (per-app language should use `AppCompatDelegate.setApplicationLocales`, which persists and applies per app).

```kotlin
@HiltAndroidApp
class App : Application() {

    @Inject lateinit var remoteConfig: dagger.Lazy<RemoteConfig>
    @Inject lateinit var analytics: dagger.Lazy<Analytics>
    @Inject @ApplicationScope lateinit var appScope: CoroutineScope

    override fun onCreate() {
        super.onCreate()
        CrashReporter.init(this) // stays first and synchronous

        // Database: provided by Hilt as a lazy @Singleton, opened on first use
        // from a background dispatcher. No allowMainThreadQueries.

        // Locale: per-app language is persisted by AppCompat (autoStoreLocales)
        // and applied before the first activity is created. Nothing to do here.

        // Remote config: use cached values now, fetch in the background.
        appScope.launch(Dispatchers.IO) { remoteConfig.get().activateCached() }
    }

    fun onFirstFrameDrawn() {
        appScope.launch(Dispatchers.Default) {
            analytics.get().startSession()
            remoteConfig.get().fetchAndActivate() // takes effect next session
            ImageLoader.warmUp(this@App)
        }
    }
}
// Ads: initialised by the ads feature when its first placement is composed.
// Maps: AppInitializer.initializeComponent(MapsInitializer::class.java) in the map feature.
```

Trade-offs to state: remote config values fetched in the background apply on the next session, which is the usual policy and avoids flicker; if a flag must apply immediately (a kill switch), cache it with a short TTL and read the cache synchronously, which is a fast local read. Push starts now pay for crash reporting and a background cache read only.

### Problem 2: Bounded splash with a session check

On launch, decide between login and home by reading a stored session. Reading is usually 20 ms but occasionally slow on old devices. The splash must never stay longer than 500 ms, and the choice must survive rotation.

#### Solution

Keep the decision in a ViewModel as a `StateFlow` (survives rotation), bound the wait with a timeout, and have the splash read only the current value.

```kotlin
@HiltViewModel
class LaunchViewModel @Inject constructor(
    private val sessions: SessionStore,
) : ViewModel() {

    private val _destination = MutableStateFlow<Destination?>(null)
    val destination: StateFlow<Destination?> = _destination

    init {
        viewModelScope.launch {
            // Wrapped, so "no session" (null inside) differs from "timed out" (null result).
            val read = withTimeoutOrNull(500.milliseconds) { SessionRead(sessions.current()) }
            val session = read?.session
            _destination.value = when {
                read == null -> Destination.Login(reason = "timeout")
                session == null -> Destination.Login(reason = "signed_out")
                session.isExpired -> Destination.Login(reason = "expired")
                else -> Destination.Home(session.userId)
            }
        }
    }

    private class SessionRead(val session: Session?)
}

sealed interface Destination {
    data class Login(val reason: String) : Destination
    data class Home(val userId: String) : Destination
}

// In MainActivity.onCreate, before super.onCreate:
// val splash = installSplashScreen()
// splash.setKeepOnScreenCondition { viewModel.destination.value == null }
```

Notes: `SessionStore.current()` must run its I/O on `Dispatchers.IO` (DataStore does). A timeout routes to login with a reason so you can measure how often it happens; the login screen should keep observing the session and skip ahead once it loads, so a slow read degrades gracefully instead of logging the user out. On rotation the ViewModel survives, so the decision is not repeated; after process death the check runs again, which is correct.

### Problem 3: Report TTFD for a screen with three async sections

A dashboard shows a profile card, a balance and a list of recent transactions, each loaded independently, some from cache. Report TTFD when all three show content (cached or fresh) and make it robust to one source failing.

#### Solution

TTFD should mean "the user can use the screen", so a failed section that shows an error state with a retry also counts as drawn. Model each section's state and report when none is loading.

```kotlin
sealed interface SectionState<out T> {
    data object Loading : SectionState<Nothing>
    data class Content<T>(val value: T) : SectionState<T>
    data class Error(val retry: () -> Unit) : SectionState<Nothing>
}

data class DashboardUi(
    val profile: SectionState<Profile>,
    val balance: SectionState<Money>,
    val transactions: SectionState<List<Transaction>>,
) {
    val settled: Boolean
        get() = listOf(profile, balance, transactions).none { it is SectionState.Loading }
}

@Composable
fun DashboardScreen(viewModel: DashboardViewModel = hiltViewModel()) {
    val ui by viewModel.ui.collectAsStateWithLifecycle()
    ReportDrawnWhen { ui.settled }
    DashboardContent(ui)
}
```

Why not three reporters: with `fullyDrawnReporter` you would have to remember to release in every failure path, which is easy to miss and leaves TTFD unreported. A derived `settled` flag in the UI state has one rule and is unit-testable. Add an analytics attribute for "settled with errors" so a fast TTFD caused by failures does not look like a win. `ReportDrawnWhen` reports once; later refreshes do not change the startup metric.

## Recap

- Cold start creates the process, `Application`, providers and activity; warm creates the activity; hot resumes it. Vitals flags 5 s, 2 s and 1.5 s TTID respectively. Optimise cold.
- Tap to frame: starting window from the theme, Zygote fork, `bindApplication`, `attachBaseContext`, providers, `Application.onCreate`, activity callbacks, first traversal, first frame; all on the main thread, in series.
- `Application.onCreate` runs for every process start (push, job, alarm, broadcast) and per process; keep it minimal and process-aware. `ApplicationStartInfo` (API 35) gives start reason, type and timestamps.
- Content providers run before `Application.onCreate`; App Startup merges them into one provider with ordered, optionally lazy initializers, but still on the main thread.
- Defer by phase: crash reporting first, parallel prefetch, after first frame (idle handler), on first use; use `Lazy`/`Provider` in DI and keep constructors free of I/O.
- SplashScreen API: `installSplashScreen()` before `super.onCreate()`, cheap and bounded keep conditions, no separate splash activity.
- TTID is automatic; TTFD needs `reportFullyDrawn`, `fullyDrawnReporter` or `ReportDrawnWhen`. Report on user-visible content.
- Measure release builds with Macrobenchmark, diagnose with Perfetto trace sections, watch vitals and start reasons in production; Baseline Profiles (Performance section) are usually the biggest single win.
