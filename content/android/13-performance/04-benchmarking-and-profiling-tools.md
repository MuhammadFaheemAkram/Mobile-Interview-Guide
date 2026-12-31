---
title: Benchmarking & Profiling Tools
summary: Macrobenchmark and Microbenchmark from the inside, Android Studio profilers, Perfetto traces and custom sections, ProfilingManager and its triggers, production monitoring with Play vitals and Firebase Performance, and how to build a performance regression gate in CI.
level: advanced
tags: [android, performance, macrobenchmark, microbenchmark, perfetto, profiler, profilingmanager, ci]
checked: 2026-12-23
---

## Overview

Performance work on Android is a loop: **measure in the lab, find the cause with a profiler or trace, fix, prove the fix with a benchmark, and watch the real numbers in production**. Each step has its own tool, and a senior engineer knows which tool answers which question:

| Question | Tool |
| --- | --- |
| "Did startup or scrolling get slower in this PR?" | Macrobenchmark, run in CI on a real device |
| "Is this function faster with a `HashMap` or an `ArrayMap`?" | Microbenchmark |
| "Why is this frame 40 ms?" | A system trace in Perfetto or the Android Studio profiler |
| "Where does the CPU time go inside my code?" | Callstack sampling or method tracing |
| "What are real users seeing?" | Play Console Android vitals, Firebase Performance or another RUM tool, JankStats |
| "What happened on that user's device before the ANR?" | `ProfilingManager` trigger-based traces, `ApplicationExitInfo` |

Interviewers ask this topic because it separates people who "optimised something once" from people who can prove an improvement, keep it from regressing and explain the numbers. Typical prompts: "How would you measure cold start?", "Why are your benchmark numbers different on your laptop's emulator?", "What is `CompilationMode` and why does it matter?", "Walk me through reading a Perfetto trace", and, for leads, "Design a performance regression gate for a 40-engineer app".

This page owns the tools. Startup optimisation and Baseline Profile generation live in *Startup Performance & Baseline Profiles*, jank and ANR diagnosis in *Jank, Rendering & ANRs*, and memory and battery in *Memory, Battery & Network Performance*.

## How it works under the hood

### Lab versus field data

Two kinds of data, and you need both:

- **Lab data** (benchmarks, local traces) is controlled: same device, same build, same steps. It is good for comparing two versions and for finding causes. It is bad at telling you what users experience, because your lab device, network and data set are not theirs.
- **Field data** (Play vitals, RUM, in-app metrics) is real but noisy and aggregated. It tells you *that* something is slow for 5% of users on low-end devices, rarely *why*.

The senior habit is to turn a field signal into a lab reproduction ("p90 cold start on 3 GB devices regressed after 8.14, reproduce on a low-end device with Macrobenchmark"), fix it in the lab, and confirm the fix in the field.

```mermaid
flowchart LR
  F["Field signal: vitals, RUM, ProfilingManager"] --> R["Reproduce in the lab: Macrobenchmark"]
  R --> T["Find the cause: Perfetto trace, profiler"]
  T --> X["Fix"]
  X --> B["Prove it: benchmark before and after"]
  B --> G["Guard it: CI regression gate"]
  G --> F
```

### Macrobenchmark: an instrumented test that drives another app

Macrobenchmark (`androidx.benchmark:benchmark-macro-junit4`) measures **end-user interactions** of a real, release-like build: startup, scrolling, navigation, animations. The key design point is that the benchmark runs in a **separate test APK** (a `com.android.test` module) that controls your app from the outside through UiAutomator and shell commands. Your app is a separate process that it kills, starts and inspects.

Macrobenchmark works in this order; step 1 happens once per test, steps 2 to 4 repeat for every iteration:

1. Prepares the compilation state of the target app according to `CompilationMode` (it can reset ART profiles and recompile with `cmd package compile`).
2. Runs your `setupBlock` (for example, pressing home or killing the process for a cold start). Setup is not measured.
3. Starts a **Perfetto system trace**, runs your `measureBlock` (start the activity, scroll a list), and stops the trace.
4. Runs a **trace processor** query over the trace for each metric you asked for, and records the numbers.

So the metrics are not stopwatch timings taken inside your process: they are extracted from a system trace. That is why they include work your code cannot time itself (process fork from Zygote, bind application, the first frame on the render thread), and why every iteration leaves a `.perfetto-trace` file you can open in Android Studio to see *why* an iteration was slow.

```mermaid
sequenceDiagram
  participant Test as Benchmark APK
  participant Shell as Shell and ART
  participant App as Target app
  participant P as Perfetto
  Test->>Shell: compile target per CompilationMode
  loop each iteration
    Test->>Shell: setupBlock, for example kill process
    Test->>P: start system trace
    Test->>App: measureBlock, start activity and scroll
    App-->>P: trace sections, frames, process events
    Test->>P: stop trace
    Test->>Test: trace processor queries give metrics
  end
  Test->>Test: write JSON results and trace files
```

Since 1.5, `MacrobenchmarkScope` extends UiAutomator's `UiAutomatorTestScope`, so the newer UiAutomator 2.4 style (`onElement { ... }.click()`) works directly inside a measure block. The older `device.findObject(By.res(...))` style still works.

### The metrics

| Metric | What it extracts | Notes |
| --- | --- | --- |
| `StartupTimingMetric` | `timeToInitialDisplayMs`, `timeToFullDisplayMs` | TTFD only if the app calls `reportFullyDrawn` (or Compose `ReportDrawn*`) |
| `FrameTimingMetric` | `frameDurationCpuMs`, `frameOverrunMs` as percentiles, plus `frameCount` | `frameOverrunMs` (time past the deadline, negative means headroom) needs API 31+ |
| `TraceSectionMetric` | Duration of a named trace section you added | Mode `Sum` (default since 1.3), `First`, `Min`, `Max`, `Average`, `Count`; experimental, needs `@OptIn(ExperimentalMetricApi::class)` |
| `ArtMetric` | JIT activity and classes loaded without verification | Good for proving a Baseline Profile covers a journey (added in 1.4) |
| `PowerMetric` | Energy or power per subsystem, for the whole device | Needs a device with on-device power rails (for example recent Pixels); experimental |
| `MemoryUsageMetric` | Memory counters from the trace | Experimental |

`FrameTimingMetric` deserves care. `frameDurationCpuMs` is how long the UI thread and render thread spent on the frame. `frameOverrunMs` is how far past its deadline the frame finished, which is what users perceive as jank. A frame can take 12 ms of CPU and still overrun if it started late.

### `CompilationMode`: why the same build gives three different answers

On Android, how fast your code runs depends on **how ART compiled it**, which depends on install source, profiles and time since install. Macrobenchmark makes that state explicit:

| Mode | State of the target app | Represents |
| --- | --- | --- |
| `CompilationMode.None()` | Profiles reset, nothing AOT compiled; JIT still runs | Worst case: first run after a fresh install without any profile |
| `CompilationMode.Partial()` (default `BaselineProfileMode.Require`) | AOT compiled using the Baseline Profile shipped in the APK | A Play install with your Baseline Profile, before cloud profiles arrive |
| `CompilationMode.Partial(BaselineProfileMode.Disable, warmupIterations = N)` | Compiled from a profile gathered by running the journey N times (without `Disable`, on top of the Baseline Profile) | Roughly a "warmed" device with JIT profile data |
| `CompilationMode.Full()` | Whole app compiled with the `speed` filter | Best case; not what users get, useful as an upper bound |
| `CompilationMode.Ignore()` | Leave whatever state the app is in | Debugging only |

The classic Baseline Profile proof is to run the same startup benchmark with `None()` and `Partial()` and compare. If `Partial()` is not better, the profile does not cover the code that runs at startup. A profile that is missing or cannot be installed (no `profileinstaller` dependency) shows up earlier: the default `BaselineProfileMode.Require` fails the run instead of silently producing misleading numbers.

### `StartupMode`

- `COLD`: the process is killed before each iteration. Measures process creation, `Application.onCreate`, the first activity and the first frame.
- `WARM`: the process stays alive but the activity is destroyed and recreated.
- `HOT`: the activity is brought back to the foreground; usually only the first frame after resume.

Play vitals treats a cold start of **5 s or more**, a warm start of **2 s or more** and a hot start of **1.5 s or more** as excessive, measured as time to initial display. Those are the "bad" lines, not targets; most teams aim far below them.

### Microbenchmark: measuring code, not journeys

Microbenchmark (`androidx.benchmark:benchmark-junit4`) runs **inside the process under test** as an instrumented test. `BenchmarkRule.measureRepeated {}` runs your block many times and reports the minimum, median and maximum time per iteration plus allocation counts.

What it does to make a tiny measurement trustworthy:

- **Warm-up** until timings stabilise, so JIT compilation is done before measuring.
- **Clock locking**: on a rooted device `./gradlew lockClocks` pins CPU frequencies so thermal throttling and frequency scaling do not distort results. On an unrooted device it falls back to sustained performance mode or warns.
- **Configuration checks**: it fails the run (with errors such as debuggable build, emulator, low battery or unlocked clocks) unless you suppress them with `androidx.benchmark.suppressErrors`. The point is to stop you publishing a number from a debuggable build, where ART disables many optimisations.
- **Method tracing as a separate phase** (on by default since 1.3) after the measurement, so you get a trace without its overhead polluting the timing.
- **`runWithMeasurementDisabled {}`** (1.4, replacing `runWithTimingDisabled`) to exclude per-iteration setup from timing.
- **`measureRepeatedOnMainThread`** for code that must run on the UI thread, such as View inflation.

Micro results are precise for what they measure, but they are synthetic: data is hot in CPU caches, code is fully JIT compiled, and nothing else competes for the CPU. Use them to compare implementations and to guard hot paths (a JSON parser, a diffing algorithm), not to predict what a user sees.

### Android Studio profilers

The Profiler is organised as **tasks** you choose before recording:

| Task | Use it for | Build needed |
| --- | --- | --- |
| Record a system trace (CPU) | Frames, thread states, scheduling, lock contention, binder calls | Profileable |
| Sample the callstack | Where CPU time goes, low overhead | Profileable |
| Record Java/Kotlin methods | Exact call counts and durations, high overhead | Debuggable for full data |
| Capture a heap dump | Retained objects, leaks, bitmap memory | Debuggable |
| Record Java/Kotlin allocations | Allocation churn in a scenario | Debuggable |
| Record native allocations | Native heap growth (C/C++, some libraries) | Profileable |
| Inspect power usage | Power rails on supported devices | Profileable |
| Inspect your app live | Quick overview of CPU, memory and events | Either |

The critical distinction is **profileable versus debuggable**:

- A **debuggable** build disables many ART optimisations and adds JDWP overhead. Timing measured on it can be several times worse than release and, worse, *distorted*: code that is slow in debug can be fine in release and vice versa. Use it only for heap dumps and allocation tracking, where you need full introspection.
- A **profileable** build is release-like (minified, optimised) but lets the profiler and Perfetto attach. You declare `<profileable android:shell="true" />` in the manifest of the build you profile. Studio's "Profile with low overhead" uses a profileable build; "Profile with complete data" uses a debuggable one.

The profiler needs API 29+ for profileable apps. For timing questions, always profile a profileable release build on a real device.

### Perfetto and system traces

Perfetto is the platform tracing system. A system trace records, with very low overhead, kernel scheduling (which thread ran on which CPU, and why a thread was not running), atrace sections from the framework (`Choreographer#doFrame`, `RV Scroll`, `inflate`, `Compose:recompose`), binder transactions, frame timelines, and any **custom sections** your app adds.

You can record one from Android Studio, from the on-device **System Tracing** app in developer options, from Macrobenchmark automatically, or from the command line with the `perfetto` binary. You open it in Studio or in the Perfetto UI, which also lets you query the trace with SQL through trace processor (the same engine Macrobenchmark uses, published separately as `benchmark-traceprocessor` since 1.4, so you can write your own analysis on a desktop JVM).

How to read one, in the order a senior engineer actually does it:

1. Find the **app process** and its **main thread** and **RenderThread**.
2. Look at the **frame timeline** (Expected versus Actual timeline) for frames marked as janky, and pick the worst.
3. Inside that frame, read the main thread slices top down: `Choreographer#doFrame`, then `traversal`, `measure`, `layout`, `draw` or Compose's `Recomposer` and composable sections.
4. Check **thread state** under the slice: *Running* means CPU work (optimise it), *Runnable* means waiting for a CPU (contention, too many threads, low-priority work hogging cores), *Sleeping* or *Uninterruptible sleep* means waiting on a lock, I/O or binder (look at what it waits for).
5. Follow binder transactions and lock contention slices (`monitor contention with owner ...`) to the other thread or process.

```mermaid
flowchart TD
  J["Janky frame in Actual timeline"] --> M["Main thread slice: Choreographer doFrame"]
  M --> S{"Thread state under the slice"}
  S -->|"Running"| C["CPU work: expensive layout, recomposition, parsing"]
  S -->|"Runnable"| R["CPU contention: background threads, low priority"]
  S -->|"Sleeping"| L["Waiting: lock, binder, disk I/O on main"]
  C --> F["Fix the code, add custom sections to narrow it"]
  R --> F2["Reduce parallel work, check thread priorities"]
  L --> F3["Move I/O off main, remove the lock"]
```

### Custom trace sections

Framework sections tell you that `doFrame` took 40 ms; custom sections tell you it was your `PriceFormatter`. Add them on code you care about:

- `android.os.Trace.beginSection(name)` and `endSection()`: synchronous, must begin and end **on the same thread**, nest like a stack. Names are limited to 127 characters.
- `Trace.beginAsyncSection(name, cookie)` and `endAsyncSection`: for work that starts on one thread and ends on another, such as a network request across coroutines.
- `Trace.setCounter(name, value)`: plot a value over time (queue length, cache size).
- AndroidX `androidx.tracing` wraps these: `trace("name") { ... }` is an inline function that always calls `endSection` in a `finally`, and `traceAsync` does the same for suspend blocks.
- For Compose, the `runtime-tracing` artifact adds composable names to system traces, so recompositions show up as named sections instead of anonymous `Compose:recompose` slices.

Sections are cheap when tracing is off (an `isEnabled` check), but do not put them in a loop that runs a million times: the cost is in the trace buffer when tracing is on, and the noise makes traces unreadable.

### ProfilingManager: traces from real users

`ProfilingManager` (Android 15, API 35) lets an app **request a profile of itself on a user's device** and receive the file: a system trace, a Java heap dump, a native heap profile or a callstack sample. The system enforces privacy (only your process), rate limits per app and per device, and redaction. AndroidX `core` exposes builders (`SystemTraceRequestBuilder`, `JavaHeapDumpRequestBuilder`, `HeapProfileRequestBuilder`, `StackSamplingRequestBuilder`) and a `requestProfiling` function.

App-driven requests have a weakness: you have to know in advance that something bad is about to happen. **Trigger-based profiling** (Android 16, API 36) fixes that. The system runs background traces at random intervals into a ring buffer, and when a registered trigger fires, it saves a snapshot that contains the activity *leading up to* the event. Triggers:

| Trigger | API | Capture |
| --- | --- | --- |
| `TRIGGER_TYPE_ANR` | 36 | Snapshot of the running background trace |
| `TRIGGER_TYPE_APP_FULLY_DRAWN` | 36 | Snapshot, fired by `reportFullyDrawn` |
| `TRIGGER_TYPE_APP_REQUEST_RUNNING_TRACE`, `KILL_FORCE_STOP`, `KILL_RECENTS`, `KILL_TASK_MANAGER` | 36.1 | Snapshot |
| `TRIGGER_TYPE_KILL_EXCESSIVE_CPU_USAGE` | 37 | Snapshot |
| `TRIGGER_TYPE_COLD_START`, `TRIGGER_TYPE_OOM` | 37 | Starts a new capture |
| `TRIGGER_TYPE_ANOMALY`, `TRIGGER_TYPE_APP_COMPAT` | 37 | Depends on the anomaly the system detected |

Important behaviour:

- Snapshot triggers only produce a profile if a background trace happened to be running and quota is available. You get a **sample** of events, never every ANR.
- Triggers **persist across restarts and reboots**; register them once and remove them (`removeProfilingTriggersByType`, `clearProfilingTriggers`) when a cohort or remote flag ends.
- Trigger results go only to the global listener from `registerForAllProfilingResults`. For triggers that usually precede process death (ANR, OOM, kill from recents), the result is queued and delivered on the next launch when you register the callback, for up to 7 days.
- `setRateLimitingPeriodHours` adds a per-trigger cooldown so a frequent trigger does not burn the app's quota.

This closes the loop from "the vitals ANR rate went up" to "here are 30 traces from real devices showing the main thread blocked on a `SharedPreferences.commit` during the ANR".

### Production monitoring

| Source | What you get | Limits |
| --- | --- | --- |
| Play Console Android vitals | Crash and ANR rates (core vitals with bad-behaviour thresholds of 1.09% and 0.47% overall, 8% per phone model), startup time, slow rendering (frames over 16 ms) and frozen frames (over 700 ms), excessive partial wake locks, memory | Only users who opted in to sharing usage data, aggregated, about a day of delay, no custom journeys |
| Firebase Performance Monitoring | Automatic app start, foreground and background traces, screen rendering (slow and frozen frames per screen), HTTP requests (with the Gradle plugin), custom traces with metrics and attributes | Sampling and dashboards are coarse; adds a dependency and bytecode instrumentation for network |
| JankStats (`androidx.metrics:metrics-performance`) | Per-frame jank callbacks with your own UI state tags, reported to your analytics | You build the pipeline and dashboards |
| `ApplicationExitInfo` (API 30) | Why the previous process died: ANR (with a trace), crash, low memory, user kill, Android 17 memory limiter (`MemoryLimiter:AnonSwap`) | Read on next launch, per device |
| `ProfilingManager` | Real traces and heap dumps from users | Rate limited, API 35+ |
| Third-party RUM | Startup, screen load, network, sessions, often with traces | Cost, privacy review, SDK overhead |

A mature team watches vitals for the headline numbers that affect Play visibility, uses its own RUM or Firebase custom traces for **business journeys** (time to first search result, checkout screen ready), and uses `ApplicationExitInfo` and `ProfilingManager` to get diagnosable evidence.

### Building a regression gate

The hard part of a CI gate is not running benchmarks, it is **noise**. Even on a locked device, startup varies by a few percent between runs, and different devices of the same model differ. A gate that fails on noise gets disabled within a month.

Principles that work:

1. **Real devices, always the same ones.** Emulators are fine for functional tests and Baseline Profile generation, not for timing. Macrobenchmark fails with an `EMULATOR` error there unless you suppress it.
2. **Release-like build**: minified, non-debuggable, profileable, signed with the debug key so CI can install it.
3. **Enough iterations** (say 10 to 20 for startup) and compare **medians**, with a look at p90 for frame metrics.
4. **Compare against history, not one previous run.** Keep results in a time series (a database, BigQuery, even CSVs in a bucket) and detect *step changes* rather than reacting to every point. AndroidX's own benchmark CI uses step-fitting over history for this reason.
5. **Two tiers.** Pre-merge: a small, fast set (cold start, one scroll) with a generous threshold, such as fail above 10% regression. Post-merge or nightly: the full suite with tighter thresholds and automatic bisection or an alert that names the commit range.
6. **Deterministic metrics gate harder.** Allocation counts from Microbenchmark and APK size or method count barely vary, so they can fail a PR on a small change. Timing metrics alert, then a human confirms.

```mermaid
flowchart LR
  PR["Pull request"] --> B["Build benchmark variant"]
  B --> D["Run small suite on fixed real device"]
  D --> C{"Median vs baseline over threshold?"}
  C -->|"No"| OK["Pass, store results"]
  C -->|"Yes"| RR["Rerun once to rule out noise"]
  RR --> C2{"Still regressed?"}
  C2 -->|"No"| OK
  C2 -->|"Yes"| FAIL["Fail with trace links and diff"]
  OK --> TS["Time series store"]
  TS --> N["Nightly full suite and step detection"]
```

## Code examples

### Setting up a Macrobenchmark module

The Baseline Profile Gradle plugin creates the right variants for you (`benchmarkRelease`, `nonMinifiedRelease`), which is the simplest setup in 2026 and works with AGP 9 without extra flags since benchmark 1.5. A plain setup without that plugin looks like this:

```kotlin
// benchmark/build.gradle.kts
plugins {
    id("com.android.test")
    // AGP 9 has built-in Kotlin support, no separate Kotlin Android plugin needed.
}

android {
    namespace = "com.example.benchmark"
    compileSdk = 37

    defaultConfig {
        minSdk = 28
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        // Must match a build type in :app with the same name.
        create("benchmark") {
            isDebuggable = true                     // the test APK, not the app
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
        }
    }

    targetProjectPath = ":app"
    experimentalProperties["android.experimental.self-instrumenting"] = true
}

dependencies {
    implementation("androidx.test.ext:junit:1.3.0")
    implementation("androidx.benchmark:benchmark-macro-junit4:1.5.0")
}
```

```kotlin
// app/build.gradle.kts (excerpt)
android {
    buildTypes {
        create("benchmark") {
            initWith(getByName("release"))          // minified, optimised
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
            isDebuggable = false                    // timing must be release-like
        }
    }
}
```

```xml
<!-- app/src/benchmark/AndroidManifest.xml or main manifest -->
<application>
    <!-- Lets the shell, Perfetto and Macrobenchmark profile a non-debuggable build -->
    <profileable android:shell="true" />
</application>
```

### A startup benchmark across compilation modes

```kotlin
@OptIn(ExperimentalMetricApi::class)        // for TraceSectionMetric
@RunWith(AndroidJUnit4::class)
class StartupBenchmark {

    @get:Rule
    val rule = MacrobenchmarkRule()

    @Test fun startupNoCompilation() = startup(CompilationMode.None())

    @Test fun startupBaselineProfile() = startup(
        CompilationMode.Partial(baselineProfileMode = BaselineProfileMode.Require)
    )

    private fun startup(mode: CompilationMode) = rule.measureRepeated(
        packageName = "com.example.app",
        metrics = listOf(
            StartupTimingMetric(),
            TraceSectionMetric("HomeRepository.load", TraceSectionMetric.Mode.Sum),
        ),
        compilationMode = mode,
        startupMode = StartupMode.COLD,
        iterations = 15,
        setupBlock = {
            pressHome()                         // not measured
        },
    ) {
        startActivityAndWait()                  // waits for the first frame
        // Wait for content so TTFD (reportFullyDrawn) lands inside the trace.
        device.wait(Until.hasObject(By.res("feed_list")), 5_000)
    }
}
```

Reading the output: Studio shows `timeToInitialDisplayMs` and `timeToFullDisplayMs` with min, median and max, each linking to the iteration's trace. The JSON report under `build/outputs/connected_android_test_additional_output/` is what CI parses. If the `Partial` median is not clearly better than `None`, the Baseline Profile is not doing its job.

### A scrolling benchmark with frame timing

```kotlin
@Test
fun scrollFeed() = rule.measureRepeated(
    packageName = "com.example.app",
    metrics = listOf(FrameTimingMetric()),
    compilationMode = CompilationMode.Partial(),
    startupMode = StartupMode.WARM,
    iterations = 10,
    setupBlock = {
        startActivityAndWait()
        device.wait(Until.hasObject(By.res("feed_list")), 5_000)
    },
) {
    val list = device.findObject(By.res("feed_list"))
    // Keep the gesture away from the system gesture areas at the edges.
    list.setGestureMargin(device.displayWidth / 5)
    repeat(3) {
        list.fling(Direction.DOWN)
        device.waitForIdle()
    }
}
```

For Compose, `By.res("feed_list")` finds the node only if the tree exposes test tags as resource IDs: set `Modifier.semantics { testTagsAsResourceId = true }` near the root of the screen in the benchmark build.

Look at `frameOverrunMs` P90 and P99 rather than the median: the median frame is almost always fine, and users notice the tail.

### A Microbenchmark with setup excluded from timing

```kotlin
@RunWith(AndroidJUnit4::class)
class PriceParserBenchmark {

    @get:Rule
    val benchmarkRule = BenchmarkRule()

    private val json = loadFixture("prices_500.json")   // read once, outside the loop

    @Test
    fun parseWithKotlinxSerialization() {
        benchmarkRule.measureRepeated {
            val input = runWithMeasurementDisabled {
                json.copyOf()                           // per-iteration setup, not timed
            }
            val prices = PriceParser.parse(input)
            check(prices.size == 500)                   // use the result so it is not optimised away
        }
    }

    private fun loadFixture(name: String): ByteArray =
        InstrumentationRegistry.getInstrumentation().context.assets
            .open(name).use { it.readBytes() }
}
```

The microbenchmark module applies the `androidx.benchmark` Gradle plugin, depends on `benchmark-junit4`, and its tests run with `./gradlew :microbenchmark:connectedReleaseAndroidTest` (or the benchmark build type you configured). Lock clocks first on a rooted device: `./gradlew lockClocks`.

### Custom trace sections in Kotlin

```kotlin
import androidx.tracing.trace
import androidx.tracing.traceAsync

class HomeRepository(
    private val api: HomeApi,
    private val dao: HomeDao,
) {
    // Synchronous section: begins and ends on the same thread.
    fun mapSections(raw: List<RawSection>): List<Section> = trace("HomeRepository.map") {
        raw.map { it.toDomain() }
    }

    // Suspending work may resume on another thread, so use an async section.
    suspend fun load(): List<Section> = traceAsync("HomeRepository.load", cookie = 1) {
        val raw = api.fetchHome()
        val sections = mapSections(raw)
        dao.replaceAll(sections)
        sections
    }
}
```

The `TraceSectionMetric("HomeRepository.load")` in the startup benchmark above reads this section from the trace. Async sections with the same name need distinct cookies if they can overlap.

### Recording a system trace from the command line

```bash
# Record 10 s of a system trace with common categories for app work.
# -a turns on your app's own custom sections; without it they are missing.
adb shell perfetto -o /data/misc/perfetto-traces/trace.perfetto-trace -t 10s \
  -a com.example.app \
  sched freq idle am wm gfx view binder_driver hal dalvik input res memory

adb pull /data/misc/perfetto-traces/trace.perfetto-trace .
# Open the file in Android Studio (File > Open) or in the Perfetto UI.
```

### Querying a trace with SQL

```sql
-- Top 10 longest slices on the app's main thread
SELECT s.name, s.dur / 1e6 AS dur_ms, s.ts
FROM slice s
JOIN thread_track tt ON s.track_id = tt.id
JOIN thread t USING (utid)
JOIN process p USING (upid)
WHERE p.name = 'com.example.app'
  AND t.is_main_thread = 1
ORDER BY s.dur DESC
LIMIT 10;
```

Queries like this, run through trace processor over many Macrobenchmark traces, turn "the benchmark got slower" into "`HomeRepository.map` doubled".

### Trigger-based profiling with ProfilingManager

```kotlin
@RequiresApi(Build.VERSION_CODES.BAKLAVA) // API 36
class ProfilingSetup(private val context: Context) {

    private val executor: Executor = Executors.newSingleThreadExecutor()

    fun register() {
        val manager = context.getSystemService(ProfilingManager::class.java) ?: return

        // Results for triggers arrive only through the global listener,
        // including results queued from a previous process that died.
        manager.registerForAllProfilingResults(executor) { result ->
            if (result.errorCode == ProfilingResult.ERROR_NONE) {
                ProfileUploadWorker.enqueue(
                    context,
                    path = result.resultFilePath,
                    tag = "trigger-${result.triggerType}",
                )
            }
        }

        val triggers = listOf(
            ProfilingTrigger.Builder(ProfilingTrigger.TRIGGER_TYPE_ANR)
                .setRateLimitingPeriodHours(24)
                .build(),
            ProfilingTrigger.Builder(ProfilingTrigger.TRIGGER_TYPE_APP_FULLY_DRAWN)
                .setRateLimitingPeriodHours(24)
                .build(),
        )
        // Triggers persist across restarts, so registering once is enough;
        // registering again is harmless.
        manager.addProfilingTriggers(triggers)
    }
}
```

Call `register()` after startup has finished, on a background thread, and only for a cohort controlled by a remote flag. Upload with WorkManager on unmetered network, because traces can be several megabytes, and delete the file afterwards.

### An app-driven trace around a suspect journey

```kotlin
// androidx.core:core 1.15+ helpers for ProfilingManager (API 35+)
fun traceCheckout(context: Context, stop: CancellationSignal) {
    val request = SystemTraceRequestBuilder()
        .setTag("checkout")
        .setDurationMs(30_000)
        .setBufferFillPolicy(BufferFillPolicy.RING_BUFFER)
        .setCancellationSignal(stop)            // cancel to stop early and keep the result
        .build()

    // Only logging here; hand real work (an upload) to WorkManager.
    requestProfiling(context, request, context.mainExecutor) { result ->
        if (result.errorCode == ProfilingResult.ERROR_NONE) {
            Log.i("Perf", "Trace at ${result.resultFilePath}")
        }
    }
}
```

### Firebase Performance custom trace for a business journey

```kotlin
class SearchViewModel(
    private val repo: SearchRepository,
    private val perf: FirebasePerformance,
) : ViewModel() {

    private var searchJob: Job? = null

    fun search(query: String) {
        searchJob?.cancel()                         // an older search must not overwrite this one
        searchJob = viewModelScope.launch {
            val trace = perf.newTrace("search_to_first_result")
            trace.putAttribute("source", "home_bar")    // low cardinality only
            trace.start()
            val results = repo.search(query)
            trace.putMetric("result_count", results.size.toLong())
            trace.stop()                            // never reached on failure or cancel: nothing is reported
            _state.value = SearchState.Results(results)
        }
    }
}
```

Attributes must be low cardinality (a source, a variant, never a user ID or the query itself), both for privacy and because dashboards group by them.

## Pitfalls and interview traps

> [!TRAP]
> **"I measured startup in a debug build and it went from 1.8 s to 1.2 s."** Debug builds disable ART optimisations, include no R8 and add debugger overhead. The numbers are not just bigger, they are differently shaped, so an improvement there may not exist in release. Measure a minified, non-debuggable, profileable build on a real device.

> [!TRAP]
> **"Benchmarks run fine on the CI emulator."** An emulator shares a host CPU with other jobs, has no thermal behaviour like a phone and a different GPU path. It is fine for functional tests and Baseline Profile generation, not for timing. Use a fixed physical device for numbers.

> [!TRAP]
> **"`CompilationMode.Full()` shows the real performance."** It compiles everything ahead of time, which no Play install does. `None()` is the first-run worst case, `Partial()` with your Baseline Profile is closer to a typical fresh install. Report the mode with every number.

> [!TRAP]
> **"The average frame time is 9 ms, so scrolling is smooth."** Jank lives in the tail. Look at `frameOverrunMs` P90 and P99 and at the count of frames that missed their deadline. A median of 9 ms can hide one 200 ms frame per scroll.

> [!TRAP]
> **"`timeToFullDisplayMs` is missing, so the metric is broken."** TTFD only exists if the app calls `reportFullyDrawn()` (or Compose `ReportDrawn`, `ReportDrawnWhen`, `ReportDrawnAfter`). Without it you only get TTID, which may be a splash or skeleton, not usable content.

> [!TRAP]
> **"Method tracing shows `formatPrice` takes 30% of the time."** Instrumented method tracing adds overhead to every call, so small functions called often look far more expensive than they are. Use callstack sampling or a system trace with a few custom sections to confirm before optimising.

> [!TRAP]
> **"`Trace.beginSection` in a suspend function is fine."** After a suspension point the coroutine may resume on another thread, and `endSection` on a different thread closes whatever section is open there, corrupting both. Use async sections (`traceAsync` or `beginAsyncSection` with a cookie) across suspension points.

> [!WARNING]
> A performance gate that fails on noise gets ignored, then disabled. Rerun before failing, compare medians against a history rather than one run, and gate hard only on deterministic metrics such as allocation counts, APK size and method count.

> [!TRAP]
> **"ProfilingManager will give me a trace for every ANR."** Snapshot triggers only capture if a background trace was running at that moment and the rate limiter allows it. You get a sample, which is exactly what you need for diagnosis, but it is not a counter. Count ANRs with vitals or `ApplicationExitInfo`.

> [!WARNING]
> Custom traces and RUM attributes that include user IDs, search queries or email addresses send personal data to a third party. Keep attribute values to a small fixed set and review performance SDKs in the privacy review like any other data flow.

## Interview questions

### Q1. What is the difference between Macrobenchmark and Microbenchmark?

Macrobenchmark measures **user journeys of a whole app**: cold, warm and hot startup, scrolling, navigation, animations. It runs from a separate test APK that drives the real app through UiAutomator and shell commands, records a Perfetto system trace each iteration and extracts metrics such as TTID, TTFD and frame overruns from it.

Microbenchmark measures **a piece of code** in a tight loop inside the process: a parser, a diff algorithm, a serialiser. It warms up until JIT is done, locks clocks where possible, and reports time and allocations per iteration with very low noise.

Trade-off: macro numbers are realistic but noisier and slower to run, so you use them for headline metrics and CI gates on journeys. Micro numbers are precise but synthetic (hot caches, fully compiled), so you use them to choose between implementations and to guard hot paths. In practice: if a cold start regression appears in macro, the trace points to a function, and a microbenchmark helps you choose its fix.

### Q2. How do you measure cold start properly?

With Macrobenchmark, `StartupTimingMetric`, `StartupMode.COLD`, on a real mid-range or low-end device, using a non-debuggable minified build that is profileable, with enough iterations (say 10 to 20), and report the median and the spread together with the `CompilationMode`.

Two numbers matter. **TTID** is the first frame, which is what Play vitals uses (bad above 5 s for cold starts). **TTFD** is when the screen is usable, which you define by calling `reportFullyDrawn` (or `ReportDrawnWhen` in Compose) when real content is shown. Optimising TTID by showing an empty skeleton faster while TTFD gets worse is not a win.

In the field, compare with vitals startup data and a custom RUM metric for "home ready". `adb shell am start -W` and the `Displayed` log line are fine for a quick check but are one sample on one compilation state.

> [!SENIOR]
> Mention running with `CompilationMode.None()` and `Partial()` to prove the Baseline Profile works, and adding a `TraceSectionMetric` for your own startup work (DI graph, first repository load) so a regression is attributed to a component, not just "startup got slower".

### Q3. What does `CompilationMode` control and why does it matter?

It controls the ART compilation state of the target app before measurement. ART runs code through an interpreter, JIT and ahead-of-time compiled code, and what is AOT compiled depends on profiles: the Baseline Profile in your APK, cloud profiles from Play, and local JIT profiles collected over days of use.

`None()` resets everything, so measurement reflects a fresh install without profiles. `Partial()` compiles with your Baseline Profile (or with a profile from warm-up iterations). `Full()` compiles everything. In startup-heavy journeys the difference between modes is often larger than the change you are trying to measure, so a number without a compilation mode is meaningless.

In CI I gate on `Partial()` (what most users get shortly after install) and keep a `None()` run to track the worst case and to prove the profile still helps.

### Q4. Why should you never profile timing on a debuggable build?

Because `android:debuggable` changes how ART runs your code. Many JIT and AOT optimisations are disabled, extra checks are added for the debugger, and R8 is usually off, so method inlining, class merging and dead code removal do not happen. The result is not a uniformly slower app: some paths get much slower than others, so the profile points at the wrong hotspots.

The answer is a **profileable** release-like build: `<profileable android:shell="true" />` in the manifest, minified and non-debuggable. Studio's low-overhead profiling and Perfetto work with it. Keep debuggable builds for what needs them: heap dumps and allocation tracking.

### Q5. How do you read a Perfetto trace to find why a frame was slow?

Start from the symptom: find the janky frame in the app's frame timeline (Expected versus Actual). Then look at the main thread and RenderThread during that frame. The main thread slices tell you which phase was long: `Choreographer#doFrame`, input handling, animation, `measure` and `layout`, `draw`, or for Compose the recomposition sections.

Then check the **thread state** under the long slice. Running means CPU work in that slice: narrow it with custom sections or a callstack sample. Runnable means the thread wanted a CPU but did not get one: too many busy background threads or a low priority. Sleeping means it was blocked: look for `monitor contention` slices, binder transactions to another process, or disk I/O.

For example, a 60 ms frame where the main thread is Sleeping inside `binder transaction` to `system_server` points to a synchronous system call on the main thread, such as a `PackageManager` query in `onBindViewHolder`.

### Q6. How do you add custom trace sections, and what are the rules?

Use `androidx.tracing`'s `trace("name") { }` for synchronous code, which wraps `Trace.beginSection` and `endSection` in try-finally, or the platform calls directly. Sections must begin and end on the same thread and nest like a stack, and names are limited to 127 characters.

For work that spans threads or suspension points, use async sections (`traceAsync` or `Trace.beginAsyncSection(name, cookie)`) with a cookie that distinguishes concurrent instances. `Trace.setCounter` plots values over time.

They are cheap when tracing is off and appear in every system trace when on, including Macrobenchmark traces, where `TraceSectionMetric` can turn them into metrics. Put them on boundaries you reason about (repository loads, DI initialisation, image decode), not in inner loops.

### Q7. What does `FrameTimingMetric` report, and which number do you look at?

It reports per-frame values as percentiles (P50, P90, P95, P99): `frameDurationCpuMs`, the CPU time spent on the frame on the UI and render threads; `frameOverrunMs` (API 31+), how far past its deadline the frame was presented, where negative means it finished with time to spare; and `frameCount`.

I look at `frameOverrunMs` P90 and P99, because overrun is what users see as a dropped frame and the tail is where jank lives. `frameDurationCpuMs` helps tell CPU-bound frames from frames that started late or waited on the GPU. On a 120 Hz device the budget is about 8 ms, so a CPU duration that looks fine on 60 Hz may overrun there.

### Q8. What can the Android Studio profiler do, and how do you choose a task?

It records a system trace, samples callstacks, traces Java and Kotlin methods, captures heap dumps, records Java/Kotlin and native allocations, inspects power on supported devices, and shows a live overview.

Choice by question: "why is this frame or interaction slow" is a system trace. "Where does CPU time go in my code" is callstack sampling, which has low overhead. "Exactly how many times is this called" is method tracing, accepting its distortion. "What is holding memory" is a heap dump. "What creates garbage while scrolling" is allocation recording. Timing tasks on a profileable build, memory tasks on a debuggable one.

### Q9. When do you use a Microbenchmark, and what makes its numbers trustworthy?

When I need to compare implementations of a hot function or guard it against regression: parsing, sorting, diffing, a custom layout's measure pass, image transformations.

Trustworthiness comes from what the library enforces: warm-up until JIT stabilises, locked clocks on rooted devices to remove frequency scaling and thermal effects, failing the run on a debuggable build or emulator unless you explicitly suppress it, method tracing in a separate phase so it does not affect timing, and allocation counting. Since 1.5 it also requires AOT compilation by default (`requireAot`).

What it cannot tell you is how the code behaves in the app, with cold caches and competing threads. A 2x micro win can be invisible in a journey, so confirm with a macro measurement when the change is meant to help users.

### Q10. What is ProfilingManager and what problem does it solve?

It is a platform API (Android 15, API 35) that lets an app request a profile of its own process on a real user device: system trace, Java heap dump, native heap profile or callstack sample. The system handles permissions, privacy and rate limiting, and gives the app a file to upload.

It solves the "cannot reproduce" problem. Vitals tell you the ANR rate went up on a specific device model; a lab device does not reproduce it. With ProfilingManager, a cohort of users produces real traces.

Android 16 added **triggers**, which are the bigger deal: the system keeps a background trace ring buffer and snapshots it when an ANR or `reportFullyDrawn` happens, so you see what led up to the event. Android 17 adds triggers such as cold start, OOM, excessive CPU and anomalies. Results that precede process death are delivered on the next launch.

> [!SENIOR]
> Treat it as a diagnostic pipeline, not a feature: a remote flag for the cohort, registration after startup on a background executor, per-trigger cooldowns, WorkManager upload on unmetered network, server-side symbolisation and storage with retention, and removal of triggers when the investigation ends. Say who looks at the traces, or nobody will.

### Q11. What production performance data do you rely on, and what are its limits?

Play vitals for the numbers that affect store visibility: user-perceived crash and ANR rates against their thresholds (1.09% and 0.47% overall, 8% on any phone model), plus startup time, slow and frozen frames, excessive wake locks and memory. Its limits: only opted-in users, aggregated, delayed, and no custom journeys.

For journeys I use custom traces in Firebase Performance or our RUM tool: "home ready", "search to first result", "checkout ready", with low-cardinality attributes such as device tier and app version. JankStats gives per-frame jank with UI state, so we know which screen and which state janks. `ApplicationExitInfo` explains deaths, including Android 17 memory limiter kills, and ProfilingManager gives traces.

The rule I follow: every field metric must map to a lab benchmark, so a regression in the field can be reproduced and a fix can be proven before release.

### Q12. Why are your benchmark numbers noisy, and how do you reduce noise?

Sources: CPU frequency scaling and thermal throttling, background work on the device (Play updates, sync), different compilation states, other apps, battery level, and for startup, disk cache state. Between devices of the same model, silicon and storage vary.

Reduction: lock clocks for microbenchmarks; use the same dedicated devices, plugged in, with screen on, airplane mode where possible and background updates disabled; set compilation mode explicitly; run enough iterations and compare medians; let the device cool between suites; and keep the benchmark's own setup out of measurement.

And accept residual noise in the gate design: compare against a history, rerun before failing, and treat a single bad run as a signal to look, not a verdict.

### Q13. How would you prove that a Baseline Profile actually improved startup?

Run the same cold startup benchmark with `CompilationMode.None()` and `CompilationMode.Partial(BaselineProfileMode.Require)` on a real device and compare TTID and TTFD medians. `Require` fails if the profile is not there, which also catches a missing `profileinstaller` dependency.

Add `ArtMetric` to see JIT compilations and classes loaded without verification during startup: with a good profile both drop sharply. If `Partial()` is not better, check that the profile includes the startup path (rules for your DI, first screen and libraries) and that it was regenerated after big code changes.

In the field, compare startup percentiles in vitals and RUM for the release with the profile against the previous one, segmented by install age, because cloud profiles eventually help older installs too.

### Q14. Design a performance regression gate in CI for a large app.

Two tiers. On every PR, a small suite on a fixed physical device: cold start with `Partial()`, one critical scroll, maybe one navigation, 10 to 15 iterations each, plus deterministic checks (APK size, DEX method count, microbenchmark allocation counts). The timing gate compares the median to a rolling baseline from `main` on the same device model, reruns on a breach, and fails only on a large, repeated regression such as 10%. The deterministic checks fail on small increases because they do not drift.

Nightly or post-merge, the full suite on several device tiers with tighter thresholds. Results go to a time series store, and step detection (rather than point comparison) opens an issue naming the commit range, with links to the traces of the slow iterations.

Supporting pieces: a benchmark build type that is minified, non-debuggable and profileable; a device pool managed so benchmarks do not run beside other jobs; dashboards per metric; and an owner rota who triages alerts within a day.

> [!SENIOR]
> What separates a lead answer: the cost and ownership model (who maintains devices, who triages), avoiding alert fatigue with step detection and reruns, keeping the PR tier under about 15 minutes so engineers do not bypass it, and a policy for intentional regressions (a feature that legitimately costs 50 ms is accepted with sign-off and the baseline is reset).

### Q15. What is the difference between callstack sampling and method tracing?

Sampling interrupts the thread at a fixed interval (for example every millisecond) and records the current stack. Time per function is estimated from how often it appears. Overhead is low and roughly constant, so the timing shape is close to reality, but very short or rarely called functions can be missed.

Method tracing (instrumentation) records an entry and exit for every method call. It gives exact call counts and complete call trees, but adds overhead to each call, so code with many small calls is inflated and the profile shifts towards it.

Use sampling first to find where time goes, then tracing when you need counts ("this is called 4,000 times per scroll") or a complete call tree, and confirm any optimisation with a benchmark.

### Q16. A product manager says "the app feels slow since the last release". How do you investigate?

First make "slow" measurable: which journey, which users, since which version. Check vitals and RUM by version: startup TTID and TTFD percentiles, slow and frozen frame rates, ANR rate, segmented by device tier and Android version. Often a regression is concentrated, for example low-RAM devices or one screen.

Then reproduce in the lab: run the matching Macrobenchmark on both versions on a device from the affected tier. If it reproduces, compare traces of slow iterations side by side and look for new or longer sections. If it does not, the cause may be data or environment dependent: use ProfilingManager traces from the affected cohort, or a field metric with more attributes.

Once the cause is found, fix it, prove it with the benchmark, add a trace section and a metric for that path, and extend the CI suite so the same class of regression is caught pre-merge next time.

### Q17. How would you track jank in production?

Three layers. Vitals gives slow rendering (frames over 16 ms) and frozen frames (over 700 ms) aggregated per app, useful as a headline. Firebase Performance gives slow and frozen frames per screen. JankStats (`androidx.metrics:metrics-performance`) gives a callback per frame with whether it was janky and the UI state you registered through `PerformanceMetricsState` (screen name, "scrolling", list type), which you aggregate and send to analytics.

With JankStats the useful metric is a jank percentage per screen and state, for example "home feed while flinging: 4% janky frames on low tier", tracked by release. Sample users, aggregate on device and send summaries rather than every frame. The jank topic covers the frame pipeline itself.

### Q18. What changed for profiling on Android 17?

ProfilingManager gained new triggers for apps on API 37: cold start and OOM, which start a new capture, excessive CPU usage kills, and anomaly and app-compatibility triggers whose capture depends on the anomaly. The OOM trigger covers a Java `OutOfMemoryError`. Android 17's new memory limiter is a different death: it kills a process that exceeds a RAM-based limit without throwing anything, and `ApplicationExitInfo` shows `REASON_OTHER` with a description containing `MemoryLimiter:AnonSwap` (a dedicated `REASON_MEMORY_LIMITER` from API 37.2). For that one, the anomaly trigger is the practical way to get a heap dump from just before the kill.

ART on Android 17 uses a generational Concurrent Mark-Compact collector, which changes GC pause patterns in traces. And Android Studio now integrates LeakCanary-style leak detection, which the memory topics cover.

## Problem solving

### Problem 1: The benchmark that proves nothing

A teammate opens a PR claiming that replacing Gson with kotlinx.serialization made startup 40% faster. Their evidence:

```kotlin
@Test
fun startup() = rule.measureRepeated(
    packageName = "com.example.app",
    metrics = listOf(StartupTimingMetric()),
    compilationMode = CompilationMode.Full(),
    startupMode = StartupMode.WARM,
    iterations = 3,
) {
    pressHome()
    startActivityAndWait()
}
```

They ran it on the CI emulator, on the `debug` build type, before and after the change. Review it.

#### Solution

Five problems, each enough to invalidate the result:

1. **Debug build.** Timing on a debuggable, unminified build does not represent release. Use a `benchmark` build type that inherits `release`, is non-debuggable and profileable.
2. **Emulator.** Shared host CPU, no device thermal behaviour. Use a real device, the same one for both runs.
3. **`StartupMode.WARM`** does not measure cold start, where JSON setup cost (reflection, adapters) typically lands. Use `COLD`.
4. **`CompilationMode.Full()`** hides exactly the effect being claimed: reflection-heavy code that is slow to interpret and JIT looks better when everything is AOT compiled. Measure with `None()` and `Partial()`.
5. **3 iterations** and **`pressHome()` inside the measure block**. Too few samples to separate signal from noise, and setup should be in `setupBlock` so it is not measured.

A fixed version:

```kotlin
@OptIn(ExperimentalMetricApi::class)
@Test
fun coldStartup() = rule.measureRepeated(
    packageName = "com.example.app",
    metrics = listOf(
        StartupTimingMetric(),
        TraceSectionMetric("ConfigRepository.parse"),   // isolate the changed code
    ),
    compilationMode = CompilationMode.Partial(),
    startupMode = StartupMode.COLD,
    iterations = 15,
    setupBlock = { pressHome() },
) {
    startActivityAndWait()
}
```

Then run before and after on the same physical device, compare medians and P90 with the spread, and look at the custom section: if the parse section shrank by 80 ms and TTID by 90 ms, the claim is credible. A useful sanity check is a microbenchmark of just the parse step, which isolates the library swap from everything else.

### Problem 2: Diagnose a slow scroll from a trace description

A Macrobenchmark shows `frameOverrunMs` P90 of 22 ms on the product list. In the trace of a slow iteration, the long frames show this on the main thread:

- `Choreographer#doFrame` 38 ms
- inside it, one `RV onBindViewHolder type=0x0` slice of 31 ms (`RV OnBindView` before RecyclerView 1.4)
- under that slice, thread state is mostly **Sleeping**, with a slice `monitor contention with owner DefaultDispatcher-worker-3`

What is happening, and how do you fix and verify it?

#### Solution

The main thread is blocked in `onBindViewHolder` waiting for a lock held by a background coroutine thread. Sleeping (not Running) means it is not doing CPU work, and the monitor contention slice names the owner: a `Dispatchers.Default` worker holds a `synchronized` lock the binder needs. A typical cause is a shared formatter or cache guarded by `synchronized`, such as a price formatting cache that a background prefetch fills while the UI reads it.

```kotlin
// Before: UI thread and background prefetch share one lock.
object PriceCache {
    private val map = HashMap<String, String>()
    @Synchronized fun get(id: String): String? = map[id]
    @Synchronized fun fill(items: List<Product>) {
        items.forEach { map[it.id] = expensiveFormat(it) }  // holds the lock for the whole batch
    }
}
```

Fixes, in order of preference:

1. Do not read shared mutable state in bind at all: compute display strings in the ViewModel or repository and give the adapter immutable UI models.
2. If a cache is needed, use `ConcurrentHashMap` and do the expensive formatting **outside** any lock, so writers never block readers for long.

```kotlin
object PriceCache {
    private val map = ConcurrentHashMap<String, String>()
    fun get(id: String): String? = map[id]
    fun fill(items: List<Product>) {
        items.forEach { map[it.id] = expensiveFormat(it) }   // no global lock held
    }
}
```

Verify by adding a `trace("ProductAdapter.bind")` section, rerunning the scroll benchmark, and checking that `frameOverrunMs` P90 dropped and the contention slices are gone from the traces. Add the scroll benchmark to the nightly suite so the regression cannot come back unnoticed.

### Problem 3: Design the results check for a CI gate

You have JSON results from Macrobenchmark for a PR and a list of the last 20 medians from `main` for the same metric and device. Write the decision logic: fail only on a real regression, tolerate noise, and explain the trade-offs.

#### Solution

```kotlin
data class GateResult(val pass: Boolean, val reason: String)

/**
 * @param prMedians medians from two independent PR runs (the second run happens
 *        only if the first one breached the threshold).
 * @param history recent medians from main, oldest first.
 */
fun evaluate(
    prMedians: List<Double>,
    history: List<Double>,
    relativeThreshold: Double = 0.10,     // fail above +10%
    minAbsoluteMs: Double = 15.0,         // ignore tiny absolute changes
): GateResult {
    require(prMedians.isNotEmpty() && history.size >= 5)

    // Robust baseline: median of recent main results, not the last single run.
    val baseline = history.takeLast(10).sorted().let { it[it.size / 2] }

    // Noise estimate from history: median absolute deviation.
    val mad = history.takeLast(10).map { kotlin.math.abs(it - baseline) }
        .sorted().let { it[it.size / 2] }

    val limit = maxOf(
        baseline * (1 + relativeThreshold),
        baseline + minAbsoluteMs,
        baseline + 3 * mad,               // never stricter than the observed noise
    )

    // Every run must breach, so one noisy run cannot fail the PR.
    val regressed = prMedians.all { it > limit }
    return if (regressed) {
        GateResult(false, "median ${prMedians.last()} ms > limit $limit ms (baseline $baseline)")
    } else {
        GateResult(true, "within limit $limit ms (baseline $baseline)")
    }
}
```

Design notes:

- **Baseline as a median of history** absorbs a single noisy `main` run. Comparing against "the last run" makes the gate flap.
- **Three limits, take the loosest**: a relative threshold catches real regressions on slow metrics, an absolute floor avoids failing on 3 ms changes in a 25 ms metric, and a noise-based limit (3 times the median absolute deviation) adapts to metrics that are naturally noisy.
- **Require both runs to breach**: if noise alone breaches 5% of the time, two independent runs both breach about 0.25% of the time, at the cost of a few minutes only when the first run breached.
- **Trade-off**: a looser gate misses small regressions (2% per PR adds up over a quarter). That is why the nightly suite stores every result and runs step detection over the series, catching slow drift that no single PR gate would.
- **Complexity** is trivial (sorting 10 values); the real cost is device time, so keep the PR suite small.

## Recap

- Lab data (benchmarks, traces) finds and proves; field data (vitals, RUM, ProfilingManager) tells you what users see. Map every field metric to a lab benchmark.
- Macrobenchmark drives a release-like app from a separate test APK, records a Perfetto trace per iteration and extracts TTID, TTFD, frame overrun and custom section metrics from it.
- Always state `CompilationMode` and `StartupMode`: `None()` versus `Partial()` proves a Baseline Profile; `Full()` is an upper bound nobody ships.
- Microbenchmark compares implementations with warm-up, locked clocks and allocation counts; it is precise but synthetic.
- Time on profileable release builds on real devices; use debuggable builds only for heap dumps and allocation tracking.
- Read traces from the janky frame down: main thread slices, then thread state (Running, Runnable, Sleeping), then locks and binder.
- Custom sections: `trace {}` on the same thread, async sections across suspension points, no sections in inner loops.
- ProfilingManager (API 35) brings real traces from users; triggers (API 36, more in 37) capture what led up to ANRs, OOMs and slow starts, rate limited and delivered after restart.
- A CI gate must be designed around noise: fixed real devices, medians against history, rerun before failing, hard gates only on deterministic metrics, step detection nightly.
