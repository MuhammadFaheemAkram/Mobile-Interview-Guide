---
title: Startup Performance & Baseline Profiles
summary: How to make and keep cold start fast as an engineering discipline, from startup budgets and where the milliseconds go, through generating Baseline and startup profiles with the Gradle plugin and BaselineProfileRule, to verifying them, measuring the gain honestly and cutting main-thread work.
level: senior
tags: [android, kotlin, performance, startup, baseline-profiles, macrobenchmark, art, r8, dex-layout]
checked: 2026-12-23
---

## Overview

On the office Wi-Fi the app opens in one second. Customers with a weak signal wait four. The team adds a Baseline Profile, wins 200 ms, and the complaints continue. A trace shows the main thread asleep, inside this method:

```kotlin
override fun onCreate() {                  // Application
    super.onCreate()
    CrashReporter.init(this)
    PaymentSdk.init(this)                  // used on one screen
    Experiments.init(this)
    runBlocking { remoteConfig.fetch() }   // waits for the network
}
```

A profile makes code run faster. It cannot shorten a wait. The last line arrived in a small pull request, was tested at a desk, and has held back every cold start since.

Startup is the metric that product teams watch most closely, and the one where small habits add up fastest. Every new SDK, eager singleton and synchronous read in the launch path costs a few milliseconds, and nobody notices until the cold start on a mid-range phone has drifted past two seconds.

The App Startup & Initialization topic explains the launch pipeline, the App Startup library, the SplashScreen API and TTID versus TTFD; the ART, DEX & Compilation topic explains what profiles are and how ART uses them. Here the focus is on what a senior engineer does with that knowledge:

- Set a startup **budget** and know which metric it is measured in.
- Find where the time goes in a cold start trace.
- **Generate** Baseline Profiles and startup profiles with the Baseline Profile Gradle plugin and `BaselineProfileRule`, keep them fresh, and **verify** they are applied.
- **Measure** an improvement so that it survives a sceptical reviewer: compilation modes, iterations, percentiles and device choice.
- Reduce main-thread work at startup without simply moving the problem somewhere else.

Expect questions such as "you added a Baseline Profile and the benchmark shows no change, why?" or "how do you stop startup from regressing in a 40-module app?".

## How it works under the hood

### Budgets and the metrics they are measured in

A budget is only useful if everyone agrees what is measured, on what device and in which build.

| Metric | Where it comes from | What it includes | Typical use |
| --- | --- | --- | --- |
| TTID | System (`Displayed` log line, Android vitals, Macrobenchmark `timeToInitialDisplayMs`) | Process start (cold), activity creation, first frame | Play-visible metric, regression gate |
| TTFD | Your `reportFullyDrawn()` (Macrobenchmark `timeToFullDisplayMs`) | TTID plus the work until useful content is drawn | The metric users feel, product budget |
| Vitals slow start | Android vitals | Cold 5 s or longer, warm 2 s or longer, hot 1.5 s or longer, measured as TTID | External quality bar, not a target |
| Custom trace sections | `trace("name")` in your code, read with Perfetto or `TraceSectionMetric` | Exactly the block you wrap | Attributing cost to a component |

The vitals thresholds are a floor, not a goal. A healthy app on a mid-range device usually aims for a cold TTID well under one second and a TTFD that the product team signs off, for example "feed visible in under 1.5 s at P90 on the reference device". Write the budget down with the device, build type and percentile, otherwise every discussion turns into an argument about methodology.

> [!NOTE]
> Hot and warm starts are bounded by cold start: if cold start is fast, the others usually are too. A notable exception is a warm start after process death with a large saved state `Bundle`, which also pays process creation. Optimise cold start first and watch the warm start numbers for state restoration costs.

### Where cold start time goes

A cold start is a chain of work, most of it on the main thread. In a Perfetto trace of a cold start, the slices you will see on the app's main thread, in order, look like this:

```mermaid
flowchart LR
  A["Process fork from Zygote"] --> B["bindApplication"]
  B --> C["Content providers and Application.onCreate"]
  C --> D["activityStart: onCreate, inflate or setContent"]
  D --> E["activityResume"]
  E --> F["Choreographer doFrame: first measure, layout, draw"]
  F --> G["RenderThread DrawFrame"]
  G --> H["TTID"]
  H --> I["Data, images, second frames"]
  I --> J["reportFullyDrawn: TTFD"]
```

Inside those slices the cost falls into a small number of buckets. Naming the bucket is most of the diagnosis.

| Bucket | How it shows in a trace | Typical cause | Typical fix |
| --- | --- | --- | --- |
| Interpreted and JIT code | Long slices with no obvious child, many `JIT compiling` slices on the JIT thread | No Baseline Profile, or a profile that misses the startup journey | Generate and verify a profile |
| Class loading and verification | `OpenDexFilesFromOat`, `VerifyClass`, many short class-init slices | Large startup class set spread over many DEX files, reflection-heavy libraries | Startup profile (DEX layout), fewer classes on the path |
| Disk I/O | Main thread in "Uninterruptible Sleep" (`D` state), `SharedPreferences` or database open | Synchronous reads of preferences, files, databases on the main thread | Move off the main thread, read asynchronously, defer |
| Lock contention | `Lock contention on ...` slices, main thread "Sleeping" while a worker runs | Main thread waits for a monitor held by a background initialiser | Do not share locks across the startup path, or make the main thread never wait |
| Binder calls | `binder transaction` slices with the main thread sleeping | Many system service calls (package manager, account manager, telephony) | Cache, batch or defer them |
| Layout and first frame | Long `inflate`, `Choreographer#doFrame`, `Compose:recompose` | Deep View hierarchies, heavy first composition, large images decoded on the main thread | Simpler first screen, Baseline Profile covering it, async image decode |
| Work that should not be there | Your own trace sections in `Application.onCreate` | Eager SDK init, DI graph building, analytics setup, remote config fetch | Lazy or deferred initialisation |

The thread state is the key signal. A main thread that is **Running** is doing work you can make cheaper or move. A main thread that is **Sleeping** or in **Uninterruptible Sleep** is waiting, and the fix is to find what it waits for, not to optimise the code around it.

### Why the first launch after an install or update is the slowest

On a fresh install or an update, ART has no local profile for the new code. Without help, the app runs interpreted plus JIT until background dexopt compiles it, which happens only when the device is idle and charging, often a day or more later. Every user who opens the app right after an update gets the worst version of your startup.

Three things change that:

- **Cloud profiles**: Play aggregates profiles from early users and ships them with later installs of the same version. They need time and volume, so the first users of every release do not get them.
- **Baseline Profiles**: rules you ship in the APK, so the installer compiles the listed code from the first launch.
- **Startup profiles**: a build-time input to R8 that puts the classes needed at startup into the primary DEX file, so class loading touches fewer pages.

The ART topic covers how each profile type is consumed. What matters here is the operational consequence: **startup performance is partly a property of your release process**. A release that ships without a current profile can regress startup for days with no code change, and your dashboards will show it as a step change on release day that slowly recovers.

### From a test to a compiled method

```mermaid
flowchart TD
  A["BaselineProfileRule test runs journeys"] --> B["Device writes profile, test pulls it"]
  B --> C["Human-readable rules: baseline-prof.txt and startup-prof.txt"]
  C --> D["Saved in src/variant/generated/baselineProfiles"]
  D --> E["AGP merges app rules with library rules"]
  E --> F["R8 rewrites rules for obfuscated names and lays out DEX"]
  F --> G["baseline.prof and baseline.profm packaged in the APK or bundle"]
  G --> H["Play install: dex2oat compiles listed methods"]
  G --> I["Sideload on older paths: profileinstaller writes the profile for later dexopt"]
```

A few details in this pipeline cause most real-world failures:

- **Generation runs against a non-minified build.** The Baseline Profile Gradle plugin creates extra build types for this (a non-minified copy of your release type for generation and a `benchmark` copy for measurement), so rules are captured with real class names. R8 then rewrites them to the obfuscated names when it builds the release. If you generate against a minified build by hand, the rules match nothing.
- **Libraries contribute rules.** Libraries such as Compose ship their own `baseline-prof.txt` inside the AAR, and AGP merges them. Your profile adds the app's own code and the specific library paths your journeys use.
- **Rules are method and class level.** A rule such as `HSPLcom/example/feed/FeedViewModel;-><init>(Lcom/example/data/FeedRepository;)V` marks a method as hot (`H`), used at startup (`S`) and after startup (`P`). Class rules (`Lcom/example/feed/FeedScreenKt;`) ask for the class to be preloaded. You almost never edit these by hand; you regenerate them.
- **Installation path matters for testing.** Play applies the profile at install. Android Studio and Gradle installs also compile it (AGP 8.4+). When you sideload a release build another way, `androidx.profileinstaller` writes the profile on first launch and compilation happens at the next background dexopt, unless you force it. Macrobenchmark's `CompilationMode` does that forcing for you, which is why benchmarks and manual testing can disagree.

### Startup profiles and DEX layout

A Baseline Profile decides **what is compiled**. A startup profile decides **where classes live**. R8 reads `startup-prof.txt` at build time and places the listed classes in `classes.dex`, so loading them reads a compact set of pages instead of jumping across several DEX files.

Facts worth knowing:

- Only rules from generator tests that pass `includeInStartupProfile = true` go into the startup profile.
- R8 must be enabled for the release build; DEX layout is a minification-time optimisation.
- With AGP 8.3 and later, DEX layout optimisation is on by default once a startup profile exists. AGP 8.1 and 8.2 needed `dexLayoutOptimization = true` in the `baselineProfile` block.
- Libraries cannot contribute startup profiles; only the app can.
- The documentation reports startup profiles typically making startup 15% to 30% faster than Baseline Profiles alone. Treat it as a reason to try, then measure your own app.
- Keep the startup journey small. If startup classes overflow `classes.dex`, the benefit drops. A startup profile that includes the feed scroll and the settings screen defeats its own purpose.

### The generation infrastructure

The recommended setup is a separate `com.android.test` module (conventionally `:baselineprofile`) that targets the app module, plus the `androidx.baselineprofile` plugin applied to both.

```mermaid
flowchart LR
  P[":baselineprofile module: generator tests"] -->|"targetProjectPath"| A[":app module"]
  A -->|"baselineProfile dependency"| P
  P --> D["Gradle Managed Device with aosp image, or rooted or API 33+ device"]
  D --> O["Rules copied to app src/release/generated/baselineProfiles"]
  O --> R["Committed and reviewed like code"]
```

Device requirements: a rooted device or emulator, a Gradle Managed Device with the `aosp` system image (root is available there), or a non-rooted device running Android 13 (API 33) or higher. Gradle Managed Devices are the best choice for CI because the device definition lives in the build and is reproducible.

Useful consumer-side options in the app module's `baselineProfile` block:

| Option | What it does | Senior advice |
| --- | --- | --- |
| `saveInSrc` | Store rules in `src/<variant>/generated/baselineProfiles` | Keep on, commit the files, review diffs |
| `automaticGenerationDuringBuild` | Regenerate on every release assembly | Usually off locally (it runs instrumented tests), on in a dedicated CI job |
| `mergeIntoMain` | One profile for all variants instead of one per variant | Default is `false` for apps and `true` for libraries; merge unless flavours run different code |
| `filter { include(...) exclude(...) }` | Keep or drop rules by package | Useful in library modules and to exclude debug-only code |
| `variants { ... }` | Per flavour, build type or variant overrides | For apps with genuinely different flavours |

### What a good generator journey looks like

A profile is only as good as the journeys that produced it. The rules capture code that **ran**, so a journey that skips the real first screen produces a profile that does not help.

- Cover every common **entry point**: launcher start, deep links, notification taps, widgets and share targets if they matter.
- Cover the **critical user journeys** after startup: scrolling the main feed, opening a detail screen, the search screen. These go into the Baseline Profile but not the startup profile.
- **Wait for real content**: if the journey returns before the feed has loaded and rendered, the feed's code is missing from the profile.
- Use **stable selectors**. In Compose, enable `testTagsAsResourceId` on the root so UiAutomator can find nodes by test tag.
- Avoid **network flakiness**: a fake backend or a recorded responses flavour makes generation deterministic. Logged-in journeys need a test account or a debug-only login shortcut that also exists in the generation build.
- Keep journeys **representative, not exhaustive**. Profiling every screen inflates the profile, slows install-time compilation, increases install size and gives diminishing returns.

### Measuring an improvement honestly

Startup numbers are noisy. Thermal state, CPU frequency, background dexopt, other apps and storage caches all move them. An improvement claim needs:

1. **The right build**: release-like, minified, non-debuggable. Debug builds run with debuggability overhead and without the same compilation.
2. **Controlled compilation state**: Macrobenchmark's `CompilationMode` resets and compiles the app the same way before each measurement. Compare `CompilationMode.None()` (worst case, no profile), `CompilationMode.Partial()` with the profile required (your shipped behaviour) and optionally `CompilationMode.Full()` (an upper bound).
3. **Enough iterations**: at least 10, more for small effects. Compare the median and P90, not the minimum and not one run.
4. **The right device**: a low-to-mid range physical device that matches your user base. A flagship hides problems. An emulator is fine for generating profiles but not for timing.
5. **Repeatability**: run the before and after builds on the same device, in the same session, more than once. If the difference between two runs of the same build is as large as your improvement, you have not shown anything.

| Mode | What it simulates | Use |
| --- | --- | --- |
| `CompilationMode.None()` | Fresh install with no profile at all | Shows the worst case, and the size of the profile's effect |
| `CompilationMode.Partial(BaselineProfileMode.Require)` | Install with your Baseline Profile | Your real first-launch behaviour, the number to track |
| `CompilationMode.Partial(baselineProfileMode = BaselineProfileMode.Disable, warmupIterations = N)` | Profile built from N warm-up runs | Approximates a mature local or cloud profile |
| `CompilationMode.Full()` | Everything compiled ahead of time | Upper bound; not representative of real installs |

In the field, the effect of a profile shows up when you **segment startup by install age**: the first launches after an update are where a missing or stale profile hurts. If your telemetry records whether a launch is the first since the app was updated, you can compare that cohort across releases. Android vitals, `ApplicationStartInfo` on API 35+ and your own TTFD events are the field sources; the Benchmarking & Profiling Tools topic covers regression gates and production tracing in depth.

### Reducing main-thread work, without just moving it

The App Startup topic covers lazy initialisation patterns and App Startup initializers. From a performance angle, the rules are:

- **Delete before you defer.** The cheapest work is work you do not do: an SDK the product no longer uses, a feature flag read for a screen that is not on the startup path.
- **Defer what the first frame does not need** until after the first frame, and what the first minute does not need until the app is idle or a feature is opened.
- **Move what must happen early to a background thread**, but only if the main thread does not immediately wait for it. A background initialiser that the first screen's ViewModel then `runBlocking`-waits on is worse than doing it inline, because it adds a thread switch and lock contention.
- **Warm up in parallel.** Constructing an `OkHttpClient`, opening a Room database or creating a `Json` instance on a background thread while the main thread inflates the UI moves class loading and verification off the critical path too.
- **Avoid reflection on the critical path.** Reflection-based JSON adapters, Kotlin reflection (`kotlin-reflect`) and `ServiceLoader` scans load many classes and are hard for R8 to optimise. Code-generated adapters and kotlinx.serialization avoid most of this.
- **Keep the first screen simple.** A first frame that shows a skeleton of the real layout, then fills in, gives a good TTID without lying about TTFD as long as `reportFullyDrawn` is honest.
- **Watch multi-process apps.** Every process runs `Application.onCreate`. A `:sync` or `:media` process that initialises the full app graph pays a cold start every time it is spawned.

> [!WARNING]
> Moving work to `Dispatchers.Default` at startup is not free. On a phone with few big cores, a cold start already saturates the CPU: the main thread, RenderThread, the JIT thread and binder threads all compete. Launching ten background initialisers at once can slow the main thread down through CPU contention. Stagger them, or start them after the first frame.

## Code examples

### Version catalog and the producer module

```toml
# gradle/libs.versions.toml
[versions]
agp = "9.3.3"
benchmark = "1.5.0"
profileinstaller = "1.4.1"
androidxJunit = "1.2.1"

[libraries]
androidx-profileinstaller = { module = "androidx.profileinstaller:profileinstaller", version.ref = "profileinstaller" }
androidx-benchmark-macro-junit4 = { module = "androidx.benchmark:benchmark-macro-junit4", version.ref = "benchmark" }
androidx-junit = { module = "androidx.test.ext:junit", version.ref = "androidxJunit" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
android-test = { id = "com.android.test", version.ref = "agp" }
baselineprofile = { id = "androidx.baselineprofile", version.ref = "benchmark" }
```

```kotlin
// baselineprofile/build.gradle.kts: the producer, a com.android.test module
plugins {
    alias(libs.plugins.android.test)
    alias(libs.plugins.baselineprofile)
}

android {
    namespace = "com.example.baselineprofile"
    compileSdk = 37

    defaultConfig {
        minSdk = 28
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    // The module whose code the profile describes.
    targetProjectPath = ":app"

    testOptions.managedDevices.localDevices {
        create("pixel6Api34") {
            device = "Pixel 6"
            apiLevel = 34
            // The aosp image gives the root access generation needs.
            systemImageSource = "aosp"
        }
    }
}

baselineProfile {
    // Generate on the managed device only, so CI and laptops produce the same rules.
    managedDevices += "pixel6Api34"
    useConnectedDevices = false
}

dependencies {
    implementation(libs.androidx.junit)
    implementation(libs.androidx.benchmark.macro.junit4)
}
```

```kotlin
// app/build.gradle.kts: the consumer
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.baselineprofile)
}

android {
    buildTypes {
        release {
            // R8 is required for startup profiles (DEX layout) and rule rewriting.
            isMinifyEnabled = true
            isShrinkResources = true
        }
    }
}

baselineProfile {
    // Commit the rules so changes are reviewed like code.
    saveInSrc = true
    // A dedicated CI job regenerates; normal release builds use the committed file.
    automaticGenerationDuringBuild = false
    // One profile for all variants: our flavours share the startup path.
    mergeIntoMain = true
    filter {
        // Exclude only: an include("com.example.**") here would also drop the Compose
        // and AndroidX code our journeys run, including from the startup profile.
        exclude("com.example.debugtools.**")
    }
}

dependencies {
    // Installs the profile on sideloaded and older-platform installs.
    implementation(libs.androidx.profileinstaller)
    baselineProfile(project(":baselineprofile"))
}
```

Run `./gradlew :app:generateBaselineProfile` (or the variant task when profiles are not merged). The rules land in `app/src/main/generated/baselineProfiles/` as `baseline-prof.txt` and, if any journey opts in, `startup-prof.txt`.

### A generator with startup and post-startup journeys

```kotlin
package com.example.baselineprofile

import android.content.Intent
import android.net.Uri
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.benchmark.macro.junit4.BaselineProfileRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.Until
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

private const val PACKAGE = "com.example.app"

@RunWith(AndroidJUnit4::class)
@LargeTest
class BaselineProfileGenerator {

    @get:Rule
    val rule = BaselineProfileRule()

    // Cold start from the launcher to a feed with real content.
    // Only this journey feeds the startup profile, so classes.dex stays focused.
    @Test
    fun launcherStartup() = rule.collect(
        packageName = PACKAGE,
        includeInStartupProfile = true,
    ) {
        pressHome()
        startActivityAndWait()
        waitForFeedContent()
    }

    // Notification and deep link entry points start on a different screen,
    // so they load different classes at startup.
    @Test
    fun deepLinkStartup() = rule.collect(
        packageName = PACKAGE,
        includeInStartupProfile = true,
    ) {
        pressHome()
        startActivityAndWait(
            Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/item/42"))
                .setPackage(PACKAGE),
        )
        check(device.wait(Until.hasObject(By.res("item_detail")), 5_000)) { "Detail never opened" }
    }

    // Post-startup critical journeys: Baseline Profile only.
    @Test
    fun feedScrollAndDetail() = rule.collect(
        packageName = PACKAGE,
        // Stop early once two consecutive iterations produce the same profile.
        maxIterations = 10,
        stableIterations = 2,
    ) {
        pressHome()
        startActivityAndWait()
        waitForFeedContent()
        scrollFeed()
        device.findObject(By.res("feed_item")).click()
        check(device.wait(Until.hasObject(By.res("item_detail")), 5_000)) { "Detail never opened" }
        device.pressBack()
    }
}

private fun MacrobenchmarkScope.waitForFeedContent() {
    // Returning before content renders would leave the feed's code out of the profile.
    check(device.wait(Until.hasObject(By.res("feed_item")), 10_000)) {
        "Feed never showed content; check the fake backend for the generation build"
    }
}

private fun MacrobenchmarkScope.scrollFeed() {
    val list = device.findObject(By.res("feed_list"))
    // Keep the gesture away from the system back and home gesture areas.
    list.setGestureMargin(device.displayWidth / 5)
    repeat(3) {
        list.fling(Direction.DOWN)
        device.waitForIdle()
    }
}
```

For Compose screens, expose test tags to UiAutomator once, at the root:

```kotlin
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun AppRoot(content: @Composable () -> Unit) {
    Box(
        Modifier
            .fillMaxSize()
            // Makes Modifier.testTag("feed_list") visible as a resource id to UiAutomator.
            .semantics { testTagsAsResourceId = true },
    ) { content() }
}
```

### A startup benchmark that proves the profile works

```kotlin
package com.example.benchmark

import androidx.benchmark.macro.BaselineProfileMode
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@LargeTest
class ColdStartupBenchmark {

    @get:Rule
    val rule = MacrobenchmarkRule()

    // Worst case: what a user gets with no profile at all.
    @Test
    fun noCompilation() = startup(CompilationMode.None())

    // What users get from Play with our Baseline Profile.
    // Require makes the test fail if the profile is missing, instead of silently measuring None.
    @Test
    fun baselineProfile() = startup(
        CompilationMode.Partial(baselineProfileMode = BaselineProfileMode.Require),
    )

    private fun startup(mode: CompilationMode) = rule.measureRepeated(
        packageName = "com.example.app",
        metrics = listOf(StartupTimingMetric()),
        compilationMode = mode,
        startupMode = StartupMode.COLD,
        iterations = 15,
        setupBlock = { pressHome() },
    ) {
        startActivityAndWait()
        // Waiting for content makes timeToFullDisplayMs meaningful when the app reports it.
        device.wait(Until.hasObject(By.res("feed_item")), 10_000)
    }
}
```

The output reports `timeToInitialDisplayMs` and, if the app calls `reportFullyDrawn`, `timeToFullDisplayMs`, each with minimum, median and maximum. Compare medians between `noCompilation` and `baselineProfile`. A small or zero difference usually means the journey that generated the profile does not match the one being measured, or the profile was not packaged.

### Verifying in a real install with ProfileVerifier

Benchmarks prove the profile can work. This proves it **did** work on users' devices, which is what catches a broken release pipeline.

```kotlin
import android.util.Log
import androidx.profileinstaller.ProfileVerifier
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class ProfileStatusReporter(
    private val scope: CoroutineScope,
    private val analytics: Analytics,
) {
    // Call after the first frame, never on the startup path.
    fun reportOnce() {
        scope.launch(Dispatchers.IO) {
            // getCompilationStatusAsync returns a ListenableFuture; get() is fine off the main thread.
            val status = ProfileVerifier.getCompilationStatusAsync().get()
            val state = when {
                status.isCompiledWithProfile -> "compiled_with_profile"
                status.hasProfileEnqueuedForCompilation() -> "profile_enqueued"
                // Some Android versions cannot report a status: do not count them as "no profile".
                status.profileInstallResultCode ==
                    ProfileVerifier.CompilationStatus.RESULT_CODE_ERROR_UNSUPPORTED_API_VERSION ->
                    "unsupported"
                else -> "no_profile"
            }
            Log.d("ProfileStatus", "state=$state code=${status.profileInstallResultCode}")
            analytics.event(
                name = "art_profile_status",
                params = mapOf("state" to state, "code" to status.profileInstallResultCode),
            )
        }
    }
}

interface Analytics {
    fun event(name: String, params: Map<String, Any>)
}
```

Read the distribution per app version: a release where most installs report `no_profile` has lost its profile somewhere between the repo and the store.

### Warming up dependencies in parallel, without making the main thread wait

```kotlin
import androidx.tracing.trace
import dagger.Lazy
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient

@Singleton
class StartupWarmer @Inject constructor(
    // Lazy: nothing is constructed until get() is called, and only once.
    private val okHttp: Lazy<OkHttpClient>,
    private val json: Lazy<Json>,
    private val database: Lazy<AppDatabase>,
    private val appScope: CoroutineScope,
) {
    // Called from the first Activity's onCreate, after setContent.
    // The main thread keeps inflating and composing while these run.
    fun warmUp() {
        appScope.launch(Dispatchers.Default) {
            // Each get() loads, verifies and initialises the class graph off the main thread.
            // When the feed later calls get(), it receives the already built instance.
            trace("warm:okhttp") { okHttp.get() }
            trace("warm:json") { json.get() }
        }
        appScope.launch(Dispatchers.IO) {
            // Opening Room creates the helper and may run migrations: disk I/O.
            trace("warm:db") { database.get().openHelper.writableDatabase }
        }
    }
}

// Placeholder for the app's RoomDatabase subclass.
abstract class AppDatabase : androidx.room.RoomDatabase()
```

The point is not that these objects are faster to build in the background. It is that the first screen's ViewModel, which needs them a few hundred milliseconds later, finds them ready instead of paying for them on the main thread. If it asks before the warm-up has finished, it waits on the lock Dagger holds while building the instance, so start early and check the trace. Two launches, not ten, keeps CPU contention with the main thread low.

### A CI job that regenerates the profile and fails on large drift

```bash
#!/usr/bin/env bash
# Regenerate the Baseline Profile on a Gradle Managed Device and summarise the change.
set -euo pipefail

./gradlew :app:generateBaselineProfile \
  -Pandroid.testoptions.manageddevices.emulator.gpu=swiftshader_indirect

PROFILE=app/src/main/generated/baselineProfiles/baseline-prof.txt
STARTUP=app/src/main/generated/baselineProfiles/startup-prof.txt

added=$(git diff --numstat -- "$PROFILE" | awk '{print $1}')
removed=$(git diff --numstat -- "$PROFILE" | awk '{print $2}')
total=$(wc -l < "$PROFILE")
echo "Baseline profile: $total rules, +${added:-0} -${removed:-0}"
echo "Startup profile: $(wc -l < "$STARTUP") rules"

# A sudden drop usually means a journey failed early (login wall, missing test tag).
if [ "${removed:-0}" -gt $(( total / 4 )) ]; then
  echo "More than 25% of rules removed. Check the generator journeys before merging."
  exit 1
fi
```

The job opens a pull request with the regenerated files. A human reviews the diff, the same as any other code change.

## Pitfalls and interview traps

> [!TRAP]
> **"We added a Baseline Profile, so startup is solved."** A profile removes interpretation and JIT cost for the code it lists. It does nothing for disk I/O on the main thread, lock contention, binder calls or eager SDK initialisation. If a trace shows the main thread sleeping, a profile will not help.

> [!TRAP]
> **Measuring startup in a debug build or with `CompilationMode.Full()`.** Debug builds carry debuggability overhead and are not compiled the same way. `Full` compiles everything, which no real user gets. Measure a minified release-like build with `CompilationMode.Partial(BaselineProfileMode.Require)` and compare it to `None()`.

> [!TRAP]
> **Generating the profile against a minified build.** Rules are captured with real class names and R8 rewrites them during the release build. Rules generated from an obfuscated build match nothing. The Baseline Profile plugin's generated non-minified build type exists to prevent this.

> [!TRAP]
> **Putting every journey in the startup profile.** The startup profile decides what goes into `classes.dex`. Including feed scrolling and settings screens pushes real startup classes into later DEX files and reduces the DEX layout benefit. Only launch journeys opt in with `includeInStartupProfile = true`.

> [!TRAP]
> **A journey that ends before content appears.** If `startActivityAndWait()` returns at the first frame and the test ends, the code that loads and renders the feed is not in the profile. Wait for a real content node, and fail the generation if it never appears.

> [!TRAP]
> **Trusting a sideloaded release build on your own phone.** A sideloaded build may run interpreted for a long time, because `profileinstaller` only writes the profile and compilation waits for background dexopt (installs from Android Studio or Gradle with AGP 8.4+ do compile it). Use Macrobenchmark, or force compilation with `adb shell cmd package compile -f -m speed-profile <package>`, before drawing conclusions.

> [!TRAP]
> **Moving everything to background threads.** A background initialiser that the main thread later waits on, through `runBlocking`, a `synchronized` block or a blocking `get()`, adds contention and thread switching on top of the original cost. Check the trace for the main thread sleeping on a lock after your change.

> [!WARNING]
> A stale profile silently degrades. When a refactor renames packages or replaces a screen, the old rules match nothing and the new code is interpreted on first launch. Regenerate as part of the release train and watch the `ProfileVerifier` status and the rule count in CI.

> [!WARNING]
> A splash screen held until "everything is ready" delays the first frame, so TTID grows and users look at a logo for longer. `setKeepOnScreenCondition` with an unbounded condition (a network call, a remote config fetch) can turn a slow backend into an app that appears frozen. Bound it with a timeout and show cached content.

## Interview questions

### Q1. What startup metrics do you track, and which one do you put in the budget?

I track TTID and TTFD for cold starts, with warm and hot starts as secondary. TTID is the system-measured time to the first frame: it is what Android vitals uses and what Macrobenchmark reports as `timeToInitialDisplayMs`. TTFD is the time until the content the user came for is drawn, which only exists if the app calls `reportFullyDrawn()` honestly.

The budget goes on TTFD at P90, on a named reference device, for a release-like build, because that is what users feel. TTID gets its own regression gate because it is cheap, stable and visible in Play. The vitals thresholds (5 s cold, 2 s warm, 1.5 s hot) are the outer limit, not the target.

> [!SENIOR]
> A senior answer pins down methodology in the budget itself: device, build type, compilation mode, percentile and network conditions. Without that, a budget becomes an argument every time a number moves.

### Q2. Walk me through how you would find where cold start time goes.

I start with a Perfetto system trace of a cold start on a mid-range device with a release build, either from Android Studio's system trace or Macrobenchmark's trace output. On the app's main thread I look at the large slices in order: `bindApplication`, then `activityStart`, `activityResume`, and the first `Choreographer#doFrame`.

For each slice I check the thread state first. Running means CPU work, which I then attribute with custom trace sections. Sleeping or Uninterruptible Sleep means waiting: I look for `Lock contention` slices, binder transactions and disk I/O. Then I check the JIT thread: lots of `JIT compiling` activity during startup suggests the profile is missing or does not cover this path. Many `VerifyClass` or class loading slices suggest a large class set, which DEX layout and fewer classes on the path help with.

### Q3. Why is the first launch after an install or update usually the slowest?

Because the new code has no compilation state. ART compiles methods ahead of time based on profiles; after an install or update there is no local profile, and Play's cloud profile for the new version takes time and enough users to appear. Until then the app is interpreted and JIT-compiled, and class verification may also happen at runtime.

A Baseline Profile fixes exactly this window: the rules are in the APK, so the installer compiles the listed methods before the first launch. That is why a release without a current profile can show a startup regression on release day that recovers over the following days as profiles accumulate.

### Q4. How do you generate a Baseline Profile in a modern project?

With the Baseline Profile Gradle plugin and a separate `com.android.test` producer module:

1. Apply `androidx.baselineprofile` to the producer module and the app module.
2. Set `targetProjectPath = ":app"` in the producer and add `baselineProfile(project(":baselineprofile"))` in the app's dependencies.
3. Write generator tests with `BaselineProfileRule.collect { }` that run the critical journeys.
4. Run `./gradlew :app:generateBaselineProfile` on a Gradle Managed Device with the `aosp` image, a rooted device, or a device on API 33 or higher.
5. The plugin copies `baseline-prof.txt` (and `startup-prof.txt` if any test opted in) into `src/<variant>/generated/baselineProfiles`, and AGP packages them.

I keep `saveInSrc = true` so the rules are committed and reviewed, and regenerate in a CI job rather than on every local release build.

### Q5. What does `BaselineProfileRule.collect` actually do?

It installs and launches the target app repeatedly, runs your `profileBlock` journey each time, then asks the app's processes to dump the profile ART recorded and pulls it from the device. It repeats until the profile is stable across `stableIterations` runs or `maxIterations` is reached. It then converts the binary profile into human-readable rules and writes them as test output, which the Gradle plugin collects.

The important parameters are `packageName`, `includeInStartupProfile` (whether these rules also go into the startup profile), `maxIterations`, `stableIterations` and a `filterPredicate` to drop rules. Recent versions also collect from multi-process apps.

### Q6. What is the difference between a Baseline Profile and a startup profile, in terms of effect?

A Baseline Profile changes **what is compiled**: listed methods are compiled ahead of time at install. A startup profile changes **where classes are placed**: R8 puts the startup classes in the primary DEX file at build time, so loading them reads fewer, contiguous pages. The first removes interpretation and JIT; the second reduces class loading and page faults.

They are generated by the same tests. Only journeys with `includeInStartupProfile = true` feed the startup profile, and only the app, not libraries, can contribute one. R8 must be enabled. The documentation reports startup profiles typically adding 15% to 30% on top of Baseline Profiles; I would still measure it on our app.

### Q7. You added a Baseline Profile and the startup benchmark shows no improvement. What do you check?

In order:

1. **Is the profile in the artefact?** Look for `assets/dexopt/baseline.prof` in the APK, or `BUNDLE-METADATA/com.android.tools.build.profiles/baseline.prof` in the App Bundle. A misconfigured module or variant can drop it.
2. **Does the benchmark use it?** Use `CompilationMode.Partial(BaselineProfileMode.Require)`, which fails if the profile is missing, and compare against `CompilationMode.None()`. Comparing against `Full()` or a warmed-up mode can hide the difference.
3. **Do the journeys match?** If the generator starts on a different screen (a test login shortcut, a different flavour) the rules cover code the benchmark never runs.
4. **Was it generated against the right build?** Rules from a minified build match nothing.
5. **Is the bottleneck compilation at all?** If the trace shows the main thread waiting on I/O, locks or binder calls, no profile will help.

> [!SENIOR]
> I also check that the benchmark has enough iterations and runs on a physical mid-range device. On a fast flagship, a startup that is already 400 ms may only improve by a few tens of milliseconds, which is within noise for five iterations.

### Q8. How do you verify that users actually get the profile?

Two layers. In CI, the startup benchmark with `BaselineProfileMode.Require` proves the build contains a usable profile. In production, `ProfileVerifier.getCompilationStatusAsync()` from `androidx.profileinstaller` tells the app whether it was compiled with the profile, has a profile waiting for compilation, or has none. I report that once per version, off the startup path, and chart the distribution per release.

If a release suddenly shows mostly "no profile", the packaging pipeline broke. That signal arrives in hours, long before the startup percentiles have enough data to show a regression.

### Q9. How do Macrobenchmark's compilation modes differ, and which do you compare?

`None()` resets compilation state and runs with nothing compiled ahead of time, simulating a fresh install without profiles. `Partial()` compiles with a Baseline Profile (`BaselineProfileMode.Require` fails if missing), optionally adding warm-up iterations to simulate a profile built from usage. `Full()` compiles everything, an upper bound no user gets. `Ignore()` leaves the current state alone, useful for manual experiments.

For a profile's effect I compare `None()` with `Partial(Require)`. For "how much more could we gain from better coverage" I compare `Partial(Require)` with a warmed-up `Partial` or `Full()`. I never report `Full()` numbers as the app's startup time.

### Q10. What makes a good Baseline Profile journey?

It mirrors how real users start and use the app. Cover every common entry point (launcher, deep links, notifications), wait for real content before ending, and include the critical post-startup journeys such as scrolling the main feed and opening a detail screen. It must be deterministic: stable selectors (test tags exposed with `testTagsAsResourceId` in Compose), a fake or recorded backend, and a way past login that exists in the generation build.

It should not be exhaustive. Profiling every screen inflates install-time compilation and app size with little benefit, and in the startup profile it actively hurts because startup classes overflow the primary DEX file.

### Q11. How do you keep the profile from going stale?

Treat it as generated code with an owner. A CI job regenerates it on a schedule or on every release branch cut, opens a pull request with the diff, and fails if the rule count drops sharply (a sign a journey broke early). The startup benchmark runs with `BaselineProfileMode.Require` as part of the release checks. In production, the `ProfileVerifier` status per version catches packaging failures.

When a large refactor lands, such as a package rename or a screen rewritten in Compose, I regenerate in the same pull request, because the old rules will match nothing.

### Q12. How do cloud profiles and Baseline Profiles work together?

On Android 9 and later, Play ships a cloud profile aggregated from users of that version alongside the install, and combines it with the Baseline Profile from the APK. The Baseline Profile covers the first users of every release and the critical journeys you chose; the cloud profile adds what real users actually run, once enough data exists.

The practical consequence: a small app, a new app or the first days of each release rely almost entirely on the Baseline Profile. A large app with many daily users still benefits most on release day, which is exactly when a regression would be noticed.

### Q13. What startup work would you move off the main thread, and what would you not?

I move work that is CPU or I/O heavy and that the first frame does not need to block on: building the HTTP client, opening the database, reading caches, initialising analytics. I start it in parallel with UI inflation so it is ready by the time the first screen asks.

I do not move work that the main thread will immediately wait for, because a blocking wait adds contention and a thread switch on top of the cost. I also do not move UI work: inflation and composition must happen on the main thread, and the fix there is a simpler first screen and a profile that covers it. And I avoid launching many initialisers at once, because they compete with the main thread for a few big cores.

### Q14. How does Compose affect startup, and what do you do about it?

Compose is a library, so its code is not part of the platform image and is not precompiled on the device. Without a profile, the first composition runs a lot of interpreted code, which makes Compose apps more sensitive to missing profiles than View apps. Compose ships its own Baseline Profile rules in its AARs, which AGP merges, but your own composables and the paths you use still need your profile.

So for Compose apps: always ship a Baseline Profile that covers the first screen and main journeys, keep the first composition light (avoid heavy work in composition, defer offscreen content), and measure in release builds only. The Compose Performance topic covers recomposition and state-read costs after startup.

### Q15. A product manager wants a full-screen splash for two seconds for branding. How do you respond?

I explain that the SplashScreen API already shows the brand while the process starts, and that holding it longer adds the hold time to every launch, warm and hot included. If branding needs more, an animated icon that runs within the normal startup time is the right tool, and `setKeepOnScreenCondition` should only cover genuinely required work, bounded by a timeout.

I would also offer data: our TTFD today, the vitals thresholds, and what two seconds on every start means for the slow-start rate. Usually the conversation ends with a short animated icon and a faster app.

### Q16. How would you measure the field impact of a startup improvement?

Ship it behind a staged rollout and compare cohorts. The field sources are Android vitals (TTID by start type), `ApplicationStartInfo` on API 35 and later (start type, reason and timestamps for each start), and our own TTFD event. I segment by device tier and by "first launch after update" versus later launches, because profile-related improvements mostly show in the first cohort and device-tier effects in the low end.

I compare P50 and P90 between versions over the same days of the week, and I expect the first days after release to look worse than the steady state as cloud profiles accumulate.

> [!SENIOR]
> The senior addition is to connect the metric to an outcome: if the product tracks session starts or onboarding completion, a startup improvement on low-end devices often shows there too, which is what justifies the next round of investment.

### Q17. Startup regressed 150 ms at P50 in a release. How do you find the cause?

First, confirm it is real and attribute it: does the startup benchmark in CI reproduce it on the release commit versus the previous one? If yes, bisect with the benchmark. If the benchmark shows nothing, the cause is probably in the release pipeline or the field: a missing or stale profile (check `ProfileVerifier` status by version), a remote config flag that turned on an SDK, or a server change that slows a request inside the TTFD window.

Once I have a reproducing commit range, I take traces from both builds and diff the main thread: a new trace section, more class loading, a new lock contention, or a new binder call usually stands out.

### Q18. How would you stop startup from regressing in a 40-module app with many teams?

I make startup cost visible and owned:

- **A startup budget per stage** (Application, first Activity, first frame, TTFD), with custom trace sections around each module's initialiser so cost is attributable.
- **A CI gate**: a Macrobenchmark cold start test on a physical reference device or a device lab, run on every merge to main or nightly, with a statistical comparison that flags step changes rather than single noisy runs.
- **An initialisation contract**: modules cannot add work to `Application.onCreate` directly. They register initialisers with a declared phase (before first frame, after first frame, on idle, on feature open), and review requires a justification for "before first frame".
- **Profile hygiene**: regenerate Baseline and startup profiles on every release branch, verify with `BaselineProfileMode.Require` and field `ProfileVerifier` data.
- **Field dashboards** by version and device tier, reviewed in the release train meeting.

> [!SENIOR]
> The cultural part matters as much as the tooling: a regression gate that is noisy gets ignored. Invest in stable devices and statistics before making the gate blocking, and give teams the trace sections to find their own cost.

## Problem solving

### Problem 1: Read this cold start trace summary

A cold start trace on a mid-range device shows the main thread timeline below (release build, sideloaded, launched twice after install). TTID is 1,850 ms. Explain what you see and propose fixes in priority order.

```text
bindApplication                         620 ms
  ContentProvider: AnalyticsInitProvider   140 ms   (Running)
  Application.onCreate                    430 ms
    DI graph: SingletonComponent           90 ms   (Running)
    RemoteConfig.fetchAndActivateBlocking 230 ms   (Sleeping, binder + network wait)
    Prefs.load                             60 ms   (Uninterruptible Sleep)
activityStart                            760 ms   (Running, JIT thread busy throughout)
  setContent: first composition          690 ms
Choreographer#doFrame                    310 ms
  Lock contention on AppDatabase          180 ms   (Sleeping)
```

#### Solution

Read it bucket by bucket:

1. **`RemoteConfig.fetchAndActivateBlocking` (230 ms, sleeping)**: a network wait on the main thread inside `Application.onCreate`. This is the worst item because it depends on the network, so in the field it can be seconds. Fix: activate the last fetched values synchronously from cache (or use defaults), fetch in the background, and apply new values on the next launch or at a safe point.
2. **First composition 690 ms with the JIT thread busy**: the code is being interpreted and JIT-compiled. The build is sideloaded, so either there is no profile or it has not been compiled yet. Fix: verify with Macrobenchmark `CompilationMode.Partial(BaselineProfileMode.Require)` versus `None()`. If the profile exists but does not cover this screen, fix the generator journey. Expect this slice to drop substantially once compiled.
3. **Lock contention on `AppDatabase` (180 ms) inside the first frame**: the main thread waits for a monitor held by a background thread that is opening or migrating the database. Something on the main thread touches the database during the first frame. Fix: make the first screen read from a Flow collected off the main thread, and show a placeholder until the first emission; never touch Room from the main thread.
4. **`AnalyticsInitProvider` (140 ms)**: a library content provider running before `Application.onCreate`. Fix: remove it with a manifest `tools:node="remove"` merge rule and initialise analytics after the first frame.
5. **`Prefs.load` (60 ms, uninterruptible sleep)**: synchronous disk read. Fix: move to DataStore read asynchronously, or at least read in the background warm-up.
6. **DI graph (90 ms)**: likely eager singletons. Fix: `Lazy`/`Provider` for anything not needed for the first frame.

Expected result: removing the network wait and the lock contention alone is roughly 400 ms of main-thread time, and a working profile should cut much of the composition slice. Then measure again: fixes interact, and the next bottleneck only appears once these are gone.

### Problem 2: Design the profile generation journeys for a news app

The app has a launcher start to a feed, deep links to articles from notifications, a login wall for new users, a video tab and a settings screen. Design the generator tests, decide which go into the startup profile and how you make them deterministic.

#### Solution

Journeys:

| Test | Steps | Startup profile? |
| --- | --- | --- |
| `launcherToFeed` | Cold start, wait for first article card | Yes |
| `notificationToArticle` | Cold start with the article deep link intent, wait for article body | Yes |
| `firstRunLogin` | Fresh data, start, wait for the login screen | Yes, only if many new users start here |
| `feedScrollAndArticle` | Start, scroll the feed three flings, open an article, back | No |
| `videoTab` | Start, open video tab, wait for the player surface | No |

Settings is left out: rarely used, so its compilation cost is not worth install time.

Determinism:

- A `benchmark` or generation build flavour that points at a fake backend with recorded responses, so content is the same every run and generation does not depend on the network.
- A debug-only login bypass compiled into that flavour, gated by a build config field, so logged-in journeys start directly on the feed.
- Test tags on key nodes with `testTagsAsResourceId` so UiAutomator selectors are stable.
- Each test checks that its content node appears and fails otherwise, so a broken journey produces a red CI job instead of a silently smaller profile.

Trade-off to mention: the fake backend means the generation build differs slightly from production. Keep the difference at the data source only, so every class on the UI path is the same code the user runs.

### Problem 3: Decide whether a startup change is real

A pull request claims a 70 ms cold start improvement. The author ran the startup benchmark five times on their own flagship phone, once before and once after the change, with `CompilationMode.Full()`. The medians were 612 ms and 542 ms. Would you accept it? What would you ask for?

#### Solution

Not yet. Four problems with the evidence:

1. **`Full()` is not what users get.** It hides profile coverage issues and can exaggerate or hide CPU-bound changes. Re-run with `Partial(BaselineProfileMode.Require)`, the shipped configuration.
2. **Five iterations, one run each.** Startup variance on a phone is often tens of milliseconds between runs of the same build. Ask for at least 15 iterations, and repeat the before and after runs alternately (A, B, A, B) in the same session so thermal state and background activity affect both equally.
3. **A flagship device.** The user base is mostly mid-range. Run on the reference device; a change that saves 70 ms on a flagship may save more or nothing on a slower device depending on whether it removed CPU work or waiting.
4. **No attribution.** Ask for a trace from both builds showing which slice shrank. If the claimed saving cannot be located in a trace, it is probably noise.

If the repeated, alternated runs on the reference device show the median and P90 both improved, and the difference is larger than the spread between repeated runs of the same build, accept it. A useful rule of thumb for the team: report the run-to-run spread of the unchanged build alongside any claimed improvement.

## Recap

- Put the budget on TTFD at P90, on a named reference device, in a release-like build; gate TTID too. Vitals thresholds (5 s cold, 2 s warm, 1.5 s hot TTID) are a floor.
- Diagnose cold start from a trace by bucket: interpreted code, class loading, disk I/O, lock contention, binder, layout, or work that should not be there. Thread state tells you whether to optimise or to find the wait.
- The first launch after install or update is the slowest because no profile exists yet. Baseline Profiles cover that window; cloud profiles arrive later and need volume.
- Generate with the `androidx.baselineprofile` plugin, a `com.android.test` producer module and `BaselineProfileRule.collect`, on a Gradle Managed Device with the `aosp` image, a rooted device or API 33+. Commit the rules with `saveInSrc`.
- Startup profiles (`includeInStartupProfile = true`) let R8 place startup classes in `classes.dex`; R8 must be on, libraries cannot contribute, and the journey must stay small.
- Prove the effect with Macrobenchmark: `None()` versus `Partial(BaselineProfileMode.Require)`, 15 or more iterations, medians and P90, physical mid-range device. Verify the field with `ProfileVerifier`.
- Cut main-thread work by deleting, deferring and warming up in parallel; never move work the main thread will then wait for, and do not flood the CPU at startup.
- Keep it from regressing with per-stage trace sections, an initialisation contract, a statistical CI gate and profile regeneration on every release branch.
