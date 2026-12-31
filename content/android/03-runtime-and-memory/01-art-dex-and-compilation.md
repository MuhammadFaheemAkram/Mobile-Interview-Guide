---
title: ART, DEX & Compilation
summary: From Dalvik to ART, the DEX format and multidex, D8 and R8, how ART mixes interpretation, JIT and profile-guided AOT, cloud and Baseline Profiles, Zygote and app process creation, class loading and verification, method counts, and what all of it means for startup.
level: advanced
tags: [android, art, dex, d8, r8, jit, aot, baseline-profiles, zygote, class-loading, startup]
checked: 2026-12-23
---

## Overview

Android apps do not run on a JVM. Your Kotlin and Java code becomes JVM bytecode, then **DEX** bytecode, and runs on the **Android Runtime (ART)**, which interprets it, compiles hot code just in time, and compiles profiled code ahead of time in the background or at install. Every app process is forked from **Zygote**, a pre-warmed process that already holds the framework classes in memory.

Interviewers ask about this for practical reasons. It explains why the first launch after an update is slower than the tenth, why Baseline Profiles give large startup wins, why a sideloaded build benchmarks differently from a Play install, why apps once hit a 64K method limit, and why a `ClassNotFoundException` or `VerifyError` can appear only on certain devices. Senior candidates are expected to connect the runtime to performance work: which code is compiled when, what a Macrobenchmark `CompilationMode` simulates, and how a startup regression can come from the build pipeline rather than from code.

Scope: this page covers the runtime and the compilation pipeline. Garbage collection and memory limits are the next topic in this section. The step-by-step generation of Baseline Profiles and startup optimisation are in Performance (startup performance and Baseline Profiles). R8 keep rules and shrinking are in Build, Gradle & Modularization. The process lifecycle and the low memory killer are in Android Fundamentals.

## How it works under the hood

### From Dalvik to ART

```mermaid
flowchart LR
  A["Dalvik, Android 1 to 4.4: interpreter, JIT from 2.2"] --> B["ART preview in 4.4"]
  B --> C["ART default in 5.0: full AOT at install"]
  C --> D["7.0: interpreter plus JIT plus profile-guided AOT"]
  D --> E["9.0: cloud profiles from Play"]
  E --> F["12: ART updatable as a Mainline module"]
  F --> G["14: ART Service manages dexopt"]
```

| Era | How code ran | Trade-off |
| --- | --- | --- |
| Dalvik (to 4.4) | Register-based interpreter; a trace JIT from Android 2.2 compiled hot traces in memory each run | Small installs, but slow execution and repeated JIT work every launch |
| ART 5.0 and 6.0 | `dex2oat` compiled the **whole app** to native code at install | Fast execution, but slow installs, long "Optimizing apps" screens after OS updates, and large storage use |
| ART 7.0+ | Interpret first, JIT hot methods, record a **profile**, AOT-compile only profiled methods when the device is idle and charging | Fast installs and small output, but the first runs are slower until the profile exists |
| ART 9.0+ | Same, plus **cloud profiles** from Google Play used at install | Good performance from the first launch, if Play has enough data |
| ART 12+ | ART ships as a Mainline module updated through Google Play system updates | Runtime improvements and newer core libraries reach older OS versions |

Dalvik and ART both execute DEX, so apps did not have to change. What changed is when and how much code is compiled.

### The DEX format

A JVM `.class` file holds one class and a stack-based bytecode. A **DEX** file holds many classes in one file with **shared constant pools**: one table of strings, one of types, one of field references and one of method references for all classes in the file. Its bytecode is **register-based**: instructions name virtual registers (`add-int v0, v1, v2`) instead of pushing and popping an operand stack, which produces fewer instructions and maps better onto ARM's registers.

```text
dex file
  header        magic "dex\n" plus a format version, checksum, SHA-1, section sizes
  string_ids    every string used by any class, deduplicated
  type_ids      every type, as an index into string_ids
  proto_ids     method signatures
  field_ids     every field reference
  method_ids    every method reference (defined here OR called from here)
  class_defs    the classes defined in this file
  data          code items, annotations, debug info, maps
```

The method reference table is indexed by a **16-bit** value in the `invoke-*` instructions, so a single DEX file can reference at most **65,536 methods**. That is the "64K limit". It counts methods **referenced**, not only defined, so calling a library method counts even if the library lives in another DEX. Field and type references have similar limits.

### Multidex

When an app exceeds 64K references, the build splits code into `classes.dex`, `classes2.dex`, `classes3.dex` and so on.

- **API 21 and later**: ART loads all `classesN.dex` files natively, and `dex2oat` compiles them together. No library is needed. Since current minSdk values are well above 21, multidex is now automatic and invisible.
- **Before API 21**: Dalvik only loaded `classes.dex`; the `androidx.multidex` library extracted and installed the secondary DEX files at startup, slowly and with some risk of ANRs. This is history, but it explains why old codebases have `MultiDexApplication` and "main dex list" configuration.

Which classes land in the **primary** DEX still matters for performance: with a startup profile, R8 places classes used during startup in the first DEX file (**DEX layout optimisation**), so startup touches fewer pages of the APK.

### D8 and R8

| Tool | Role | Default since |
| --- | --- | --- |
| D8 | Dexer: class files to DEX, plus language desugaring (lambdas, default methods, records) | AGP 3.1 (replaced `dx`) |
| R8 | Shrinker, optimiser, obfuscator and dexer in one pass, plus desugaring; reads ProGuard-format keep rules | AGP 3.4 (replaced ProGuard plus D8 in release) |
| L8 | Dexes and shrinks the core library desugaring backport | With `isCoreLibraryDesugaringEnabled` |

Debug builds use D8 for fast, incremental dexing (often per class or per module, then merged). Release builds with `isMinifyEnabled = true` use R8 on the whole program, which removes unused classes and members, inlines, merges classes, removes unused code paths behind constant checks, and renames identifiers. All of that reduces method references, DEX size and class loading at runtime, which is why minified release builds start faster than debug builds independent of the debug-only overhead. AGP 9 turns on stricter R8 full-mode keep rule semantics and optimised resource shrinking by default; keep rules are covered in the R8 topic.

```mermaid
flowchart LR
  KT["Kotlin and Java sources"] --> CLS["class files"]
  LIBS["library JARs and AARs"] --> CLS
  CLS --> DBG["debug: D8, per module, desugar"]
  CLS --> REL["release: R8 whole program, shrink, optimise, obfuscate, desugar"]
  SP["startup profile"] --> REL
  DBG --> DEX1["classes.dex ... classesN.dex"]
  REL --> DEX2["classes.dex with startup classes first"]
  BP["baseline-prof.txt"] --> PROF["assets/dexopt/baseline.prof"]
  DEX2 --> APK["APK or App Bundle"]
  PROF --> APK
```

### How ART runs code: interpreter, JIT and AOT

On Android 7.0 and later, the same app can run code in three ways at the same time.

1. **Interpreter**: executes DEX bytecode directly. Recent ART versions use a fast interpreter (nterp) written largely in assembly, but interpretation is still much slower than compiled code.
2. **JIT compiler**: ART counts method invocations and loop iterations. When a method becomes hot, the JIT compiles it into a **JIT code cache** in memory, and long-running loops can switch to compiled code mid-execution (on-stack replacement). JIT code is lost when the process dies.
3. **AOT compiler (`dex2oat`)**: compiles DEX to native code on disk. While the app runs, ART records which methods and classes were used in a **profile** file. Later, when the device is idle and charging, a background dexopt job runs `dex2oat` with the `speed-profile` filter and compiles exactly the profiled methods.

```mermaid
stateDiagram-v2
  [*] --> Installed
  Installed --> Verified : install with no profile, filter verify
  Installed --> PartlyCompiled : install with Baseline or cloud profile, speed-profile
  Verified --> Running
  PartlyCompiled --> Running
  Running --> Running : interpret cold code, JIT hot code, record profile
  Running --> BackgroundDexopt : device idle and charging
  BackgroundDexopt --> PartlyCompiled : dex2oat speed-profile with merged profile
  PartlyCompiled --> Installed : app update resets compiled code
```

Compiler filters you will see in tools and benchmarks:

| Filter | What gets compiled | When it is used |
| --- | --- | --- |
| `verify` | Nothing; bytecode is only verified | Install without a profile; the app runs interpreted plus JIT |
| `speed-profile` | Methods in the profile, plus class loading optimisations for profiled classes | Install with a Baseline or cloud profile, background dexopt |
| `speed` | All methods | Some system apps; Macrobenchmark `CompilationMode.Full` |
| `everything` | All methods, even ones `speed` skips | Testing only |

`dex2oat` produces three artefacts per APK: a `.vdex` (verification metadata, sometimes with the DEX code), an `.odex` (the compiled native code, actually an ELF file), and an optional `.art` **app image** with pre-initialised classes and strings that speeds up startup. Since Android 14, an ART Service component manages this (before that, the package manager did).

### Profiles: local, cloud and Baseline

A profile is a list of methods ("hot", "startup", "post-startup") and classes. There are three sources:

- **Local profile**: written by ART on the device as the app runs. It only exists after real usage, so the first launches after install or update are interpreted plus JIT.
- **Cloud profile**: Google Play aggregates profiles from devices that ran the app, and ships them as a dex metadata (`.dm`) file with the install, so methods are AOT-compiled at install time. Supported on Android 9 (API 28) and above. It takes hours to days after a release for the aggregated profile to become available, and it only works well for apps with a large enough user base.
- **Baseline Profile**: a profile you ship inside the APK (`assets/dexopt/baseline.prof`, compiled from human-readable `baseline-prof.txt` rules). Play and the installer use it at install time, so profiled code is compiled from the **first** launch of a new version, before any cloud profile exists. On Android 7 to 8.1, the `androidx.profileinstaller` library writes it on first run and the code is compiled at the next background dexopt; on Android 9 and above, it is combined with cloud profiles. The Android documentation reports execution speed improvements of about 30% from the first launch for many apps.

A **startup profile** is a related but different artefact: it is not used on the device at all. R8 reads it at build time to put startup classes in the primary DEX file (DEX layout). Baseline Profiles are usually a superset of startup profiles, and both are generated with the Baseline Profile Gradle plugin and Macrobenchmark's `BaselineProfileRule`; how to generate and verify them belongs to the Performance section.

| Profile | Where it lives | Used by | Effect |
| --- | --- | --- | --- |
| Local | Device, per app | Background dexopt | Compiles what this user actually ran |
| Cloud | Google Play | Install-time `dex2oat` | Compiles what many users ran, from install |
| Baseline | Your APK | Install-time `dex2oat`, profileinstaller | Compiles your critical journeys, from the first launch on Android 9+ |
| Startup | Build only | R8 | Startup classes in the primary DEX |

Consequences worth saying in an interview: a debug build is not compiled this way and is also slowed by debuggability, so never judge performance on debug. A sideloaded release build without profiles runs interpreted plus JIT until background dexopt, which may not happen for days. And an app update throws away the previous compiled code, which is why a release without a Baseline Profile can regress startup for its first days in the wild even with no code change.

### Zygote and app process creation

Zygote is started early in boot (by `init`, through `app_process`). It loads the framework: it maps the **boot image** (precompiled framework classes and objects), preloads a list of common classes and resources, and then waits on a socket. To start an app, the system asks Zygote to **fork**. The child shares all of Zygote's memory pages copy-on-write, so the framework is already loaded and only the app's own code needs to start.

```mermaid
sequenceDiagram
  participant L as Launcher
  participant AMS as ActivityManager
  participant Z as Zygote
  participant P as AppProcess
  L->>AMS: startActivity for an app with no process
  AMS->>Z: socket request with uid, gids, SELinux label, ABI
  Z->>P: fork, then specialise uid, SELinux context and mount namespace
  P->>P: ActivityThread.main, main Looper
  P->>AMS: attachApplication
  AMS->>P: bindApplication
  P->>P: create LoadedApk and PathClassLoader for the APK
  P->>P: Application.attachBaseContext, then ContentProvider.onCreate
  P->>P: Application.onCreate
  AMS->>P: launch activity
  P->>P: Activity.onCreate, first frame
```

Facts that come up:

- Forking is fast because nothing is copied until written. Framework classes, the boot image and preloaded resources are shared between all apps, which saves memory across the system.
- Specialisation gives each app its own Linux user ID and an SELinux context (ordinary apps share the `untrusted_app` domain, separated by per-app categories), which is the basis of the sandbox.
- Android 10 introduced an optional pool of pre-forked "unspecialised app processes" (USAP) to take the fork off the critical path on devices that enable it.
- **Content providers are created before `Application.onCreate`**. Libraries that auto-initialise through a `ContentProvider` add their work to every cold start; the App Startup library (`androidx.startup`) merges them into one provider and supports lazy initialisation.
- 32-bit and 64-bit apps fork from different Zygotes (`zygote` and `zygote64`) on devices that support both.

### Class loading and verification

The app's code is loaded by a `PathClassLoader` created for the APK, whose parent is the `BootClassLoader` that owns framework classes. Loading follows parent delegation: the boot loader is asked first, which is why your app cannot replace `java.lang.String` or an `android.*` class.

Loading a class involves four steps, each with a cost at startup:

1. **Find** the class definition in one of the DEX files (or the compiled `.odex`).
2. **Verify** it: check that the bytecode is type-safe. If verification was done at install (the `verify` filter or better), the `.vdex` records the result and runtime verification is skipped. If it failed "softly" at install (for example the class references an API missing on this device), ART verifies the class at runtime and runs it in a slower mode.
3. **Link and initialise**: resolve references, run static initialisers (`<clinit>`, Kotlin `companion object` and top-level property initialisers).
4. Use the **app image** if present: classes already initialised in the `.art` file skip most of this.

This is why "number of classes touched at startup" and "heavy static initialisers" matter. It is also why R8 outlines calls to APIs newer than minSdk into separate synthetic classes: a reference to a missing API inside a commonly used class would otherwise cause that whole class to fail install-time verification and be verified again at every launch.

**Dynamic code loading** uses `DexClassLoader` (DEX or APK on disk) or `InMemoryDexClassLoader` (API 26+). Since Android 14, for apps targeting API 34+, dynamically loaded DEX and JAR files must be marked read-only, otherwise loading throws a `SecurityException`. Android 17 extends the same rule to native libraries loaded with `System.load()` for apps targeting API 37, which fail with `UnsatisfiedLinkError` if the file is writable. Google Play policy also restricts downloading executable code outside Play's mechanisms; dynamic feature modules through Play Feature Delivery are the sanctioned route.

Two more runtime rules are relevant to code that uses reflection: since Android 9, access to non-SDK (hidden) framework APIs is restricted and logged or blocked by target SDK, and on Android 17, for apps targeting API 37, changing a `static final` field through reflection throws `IllegalAccessException` and doing it through JNI crashes the app. Libraries that patched framework internals with reflection are the usual casualties.

### Method count and startup implications

Method count still matters, but for different reasons than in the multidex era:

- **DEX size and download size**: more referenced methods mean larger constant pools and more code.
- **Startup**: classes touched during startup must be found, loaded, verified and initialised; profiled AOT code helps execution but not the cost of loading too many classes.
- **Build time**: dexing and R8 scale with program size.

Typical sources of method bloat in Kotlin code: each lambda that is not inlined becomes a synthetic class or method, data classes generate `equals`, `hashCode`, `toString`, `copy` and `componentN` methods, `@JvmOverloads` generates one method per default argument combination, and large libraries pulled in for one function. R8 removes most unused generated members in release builds, which is why method counts should be compared on minified release builds only.

To inspect: the APK Analyzer in Android Studio shows DEX files, referenced and defined method counts per package; `apkanalyzer dex references` gives the same from the command line.

### Checking compilation state on a device

```bash
# Show the compilation filter and reason for each APK of a package (output format varies by release).
adb shell dumpsys package dexopt | grep -A 3 com.example.app

# Force full AOT compilation, like Macrobenchmark CompilationMode.Full.
adb shell cmd package compile -m speed -f com.example.app

# Compile with the current profile only, like the background dexopt job.
adb shell cmd package compile -m speed-profile -f com.example.app

# Reset to the freshly installed state: clears the local profile and the code compiled from it.
adb shell cmd package compile --reset com.example.app

# No AOT code at all, to measure the worst case (interpreted plus JIT).
adb shell cmd package compile -m verify -f com.example.app

# Run the idle-time background dexopt job now instead of waiting for overnight.
adb shell cmd package bg-dexopt-job
```

## Code examples

### Build configuration that affects the runtime

```kotlin
// app/build.gradle.kts
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.baselineprofile)      // androidx.baselineprofile Gradle plugin
}

android {
    defaultConfig {
        minSdk = 24        // with minSdk 21+, multidex is native: no MultiDexApplication needed
    }
    buildTypes {
        release {
            isMinifyEnabled = true            // R8: shrink, optimise, obfuscate, DEX layout
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
}

baselineProfile {
    // One generated profile for all variants instead of one per variant.
    // R8 uses the startup profile for DEX layout by default since AGP 8.3.
    mergeIntoMain = true
}

dependencies {
    implementation(libs.androidx.profileinstaller)   // writes the profile on Android 7 to 8.1, and for sideloaded builds
    baselineProfile(project(":baselineprofile"))      // the module with BaselineProfileRule tests
}
```

The Baseline Profile plugin wires generation, merging and packaging; the generator module and benchmark details are in the Performance section.

### What the Baseline Profile rules look like

```text
# baseline-prof.txt (human-readable rules; the build compiles them to baseline.prof)
# H = hot, S = used during startup, P = used after startup
HSPLcom/example/app/MainActivity;->onCreate(Landroid/os/Bundle;)V
HSPLcom/example/app/feed/FeedViewModel;-><init>(Lcom/example/app/feed/FeedRepository;)V
# Wildcards: every method of this class, any name and signature
HSPLcom/example/app/feed/FeedRepository;->**(**)**
# A class rule: load and initialise this class during startup
Lcom/example/app/feed/FeedItem;
# Class rules can use wildcards too
Lcom/example/app/feed/ui/**;
```

Libraries such as Compose, Navigation and Room ship their own Baseline Profile rules inside their AARs, and the build merges them into your app. That is one reason a release build of a Compose screen performs very differently from a debug build.

### Measuring the effect of compilation with Macrobenchmark

```kotlin
import androidx.benchmark.macro.BaselineProfileMode
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class StartupCompilationBenchmark {

    @get:Rule val rule = MacrobenchmarkRule()

    // Worst case: no AOT code at all, like a sideloaded install before any dexopt.
    @Test fun startupNoCompilation() = startup(CompilationMode.None())

    // What a Play install with your Baseline Profile looks like.
    @Test fun startupBaselineProfile() =
        startup(CompilationMode.Partial(baselineProfileMode = BaselineProfileMode.Require))

    // Upper bound: everything AOT-compiled with the speed filter.
    @Test fun startupFullAot() = startup(CompilationMode.Full())

    private fun startup(mode: CompilationMode) = rule.measureRepeated(
        packageName = "com.example.app",
        metrics = listOf(StartupTimingMetric()),
        compilationMode = mode,
        startupMode = StartupMode.COLD,          // new process, through Zygote fork
        iterations = 10,
    ) {
        pressHome()
        startActivityAndWait()
    }
}
```

Comparing the three tells you how much of your startup time is interpretation and JIT (the gap between `None` and `Partial`) versus work your code does regardless of compilation (what is left under `Full`). If `Partial` is close to `None`, the profile is not being applied or does not cover the startup path.

### Moving initialisation out of the critical path

```kotlin
// AndroidManifest: libraries register their initialisers here instead of their own ContentProviders.
// <provider android:name="androidx.startup.InitializationProvider"
//     android:authorities="${applicationId}.androidx-startup"
//     android:exported="false"
//     tools:node="merge">
//   <meta-data android:name="com.example.app.CrashReportingInitializer"
//       android:value="androidx.startup" />
// </provider>

import android.content.Context
import androidx.startup.Initializer

class CrashReportingInitializer : Initializer<CrashReporter> {
    override fun create(context: Context): CrashReporter =
        CrashReporter.install(context.applicationContext)   // must run early: catches startup crashes

    override fun dependencies(): List<Class<out Initializer<*>>> = emptyList()
}

class App : android.app.Application() {
    override fun onCreate() {
        super.onCreate()
        // Only what the first frame needs. Everything else is lazy or deferred.
        AppGraph.init(this)                       // cheap: builds factories, creates nothing heavy
    }
}

object CrashReporter { fun install(context: Context): CrashReporter = this }
object AppGraph { fun init(app: android.app.Application) = Unit }
```

Every `ContentProvider` in the merged manifest runs `onCreate` on the main thread before `Application.onCreate`, and each one loads and initialises its classes. Consolidating them, and making non-critical SDKs initialise lazily, is a direct startup win that no amount of AOT compilation gives you.

### Loading code dynamically under modern rules

```kotlin
import android.content.Context
import dalvik.system.DexClassLoader
import java.io.File

class PluginLoader(private val context: Context) {

    /** Loads a trusted plugin DEX that the app copied into its private storage. */
    fun load(pluginFile: File, className: String): Class<*> {
        require(pluginFile.canonicalFile.startsWith(context.codeCacheDir.canonicalFile)) {   // compares path segments
            "Plugins must live in private code cache"
        }
        // Since Android 14 (target 34+), a writable DEX file is rejected with SecurityException.
        check(pluginFile.setReadOnly()) { "Could not mark ${pluginFile.name} read-only" }

        val loader = DexClassLoader(
            pluginFile.absolutePath,
            context.codeCacheDir.absolutePath,   // optimised output location (ignored on newer releases)
            null,                                 // no native library path
            context.classLoader,                  // parent: the app's PathClassLoader
        )
        return loader.loadClass(className)
    }
}
```

Code loaded this way is not covered by the profiles used at install, so it starts interpreted. For anything shipped through Play, dynamic feature modules are the supported path, and Play policy forbids downloading executable code from other sources for most purposes.

## Pitfalls and interview traps

> [!TRAP]
> **"ART compiles the whole app ahead of time."** That was Android 5 and 6. Since Android 7, ART interprets, JIT-compiles hot code, and AOT-compiles only profiled methods, at install (from Baseline or cloud profiles) or later during idle background dexopt.

> [!TRAP]
> **"The 64K limit is about methods defined in my app."** It is about method **references** in one DEX file, indexed by 16 bits: 65,536. Calls to library and framework methods count. With minSdk 21+ the build splits into several DEX files automatically, so the limit is no longer a blocker, but method count still affects size, build time and class loading.

> [!WARNING]
> Benchmarking a debug build, or a release build installed with `adb install` without profiles, measures interpretation and JIT plus debug overhead, not what users see. Use a release-like build, Macrobenchmark, and an explicit `CompilationMode`.

> [!TRAP]
> **"Cloud profiles make Baseline Profiles unnecessary."** Cloud profiles need Android 9+, a large user base, and hours to days after each release to be aggregated and shipped. Until then, every new version starts with no compiled code. A Baseline Profile in the APK covers critical journeys from the first launch of every version, including for small apps and other stores.

> [!TRAP]
> **"Startup profiles and Baseline Profiles are the same file."** Baseline Profiles are shipped in the APK and used on the device to decide what to AOT-compile. Startup profiles are consumed by R8 at build time to lay out the primary DEX file. They are usually generated together, and the Baseline Profile is typically a superset.

> [!WARNING]
> Libraries that initialise through their own `ContentProvider` run on the main thread before `Application.onCreate`, on every cold start, including when the process is started for a broadcast or a job. Audit the merged manifest and move them into App Startup or lazy initialisation.

> [!TRAP]
> **"Zygote copies the framework into each app."** Zygote forks, and the child shares memory pages copy-on-write. The framework classes, the boot image and preloaded resources stay shared until something writes to them. That is why app startup is fast relative to starting a JVM and why preloading too many classes wastes memory system-wide.

> [!WARNING]
> Reflection into framework internals is increasingly fragile: hidden API restrictions since Android 9, the lock-free `MessageQueue` on Android 17 that breaks reflection on its private fields, and `IllegalAccessException` on Android 17 when an app targeting API 37 tries to write a `static final` field. Treat any such reflection in a dependency as a blocker before raising `targetSdk`.

> [!TRAP]
> **"DEX is just Java bytecode in one file."** DEX is register-based, not stack-based, and shares string, type, field and method tables across all classes in the file. That is why D8 has to translate, not copy, and why DEX is generally smaller than the equivalent JAR.

## Interview questions

### Q1. What is the difference between Dalvik and ART?

Both execute DEX bytecode, so apps did not need to change. Dalvik, up to Android 4.4, was an interpreter with a trace-based JIT from Android 2.2: it compiled hot traces in memory on every run and threw them away when the process died. ART became the default in Android 5.0 and originally compiled the entire app to native code at install with `dex2oat`, which made execution fast but installs and OS updates slow and storage-hungry.

Since Android 7, ART uses a hybrid: interpreter plus JIT for code that has not been compiled, profiles recording which code is actually used, and profile-guided AOT compilation in the background and at install from Baseline and cloud profiles. ART also brought better garbage collectors and, since Android 12, updates through Google Play system updates as a Mainline module.

### Q2. What is a DEX file and how does it differ from a JAR?

A JAR is a zip of `.class` files, one per class, each with its own constant pool and stack-based bytecode. A DEX file contains many classes with shared, deduplicated tables of strings, types, prototypes, fields and method references, and register-based bytecode that maps more directly to CPU registers. The result is usually smaller than the equivalent JAR and faster to interpret.

D8 converts class files to DEX and desugars newer language features at the same time. An APK can contain several DEX files (`classes.dex`, `classes2.dex`, ...).

### Q3. What is the 64K method limit and is it still relevant?

Method references inside a DEX file are indexed with 16 bits, so one DEX can reference at most 65,536 methods, counting calls to methods in libraries and the framework, not only methods you define. Large apps exceeded this and had to use multidex.

On API 21 and later, ART loads multiple DEX files natively, so with today's minSdk values the build simply produces more DEX files and you never notice. It is still relevant indirectly: more referenced code means larger downloads, longer builds and more classes loaded at startup. And which classes are in the primary DEX file matters for startup, which R8 optimises with a startup profile.

### Q4. What are D8 and R8?

D8 is the dexer: it converts JVM class files into DEX and performs language desugaring (lambdas, default methods, records). It replaced `dx` and is used for debug builds, where speed and incremental builds matter.

R8 is a whole-program shrinker, optimiser, obfuscator and dexer in one step, reading ProGuard-format keep rules. It removes unused classes and members, inlines and merges classes, propagates constants, renames identifiers, outlines calls to newer APIs, and lays out DEX files using a startup profile. It replaced ProGuard plus D8 for release builds. AGP 9 enables stricter full-mode keep rule semantics and optimised resource shrinking by default.

> [!SENIOR]
> What a senior engineer adds: R8 is a runtime performance tool, not only a size tool. Fewer classes and methods mean less to load and verify at startup, and DEX layout puts startup code together. That is why "we disabled R8 for the internal build" can make performance work misleading, and why keep rules that are too broad (`-keep class com.example.** { *; }`) cost both size and startup. Reviewing keep rules belongs in the performance budget.

### Q5. How does ART decide which code to compile and when?

On first run after install without a profile, the app is only verified, so code is interpreted. ART counts method calls and loop back-edges; hot methods are JIT-compiled into an in-memory code cache, and running loops can switch to compiled code through on-stack replacement. Meanwhile ART writes a profile of used methods and classes.

When the device is idle and charging, the background dexopt job merges profiles and runs `dex2oat` with the `speed-profile` filter, which compiles the profiled methods to native code on disk and creates an app image of startup classes. On the next launch those methods run compiled immediately.

If the install came with a Baseline Profile or a cloud profile, that profile is used at install time, so compiled code exists from the first launch. An app update discards previously compiled code and the cycle starts again for the new version.

### Q6. What are compiler filters such as `verify`, `speed-profile` and `speed`?

They tell `dex2oat` how much to compile. `verify` only verifies bytecode and compiles nothing; the app runs interpreted plus JIT. `speed-profile` compiles the methods listed in the profile and optimises class loading for profiled classes; this is the normal state of an app after install with profiles or after background dexopt. `speed` compiles all methods, which gives the best steady-state speed but more storage and install time; some system apps use it. `everything` compiles even more and is used for testing.

You can force them with `adb shell cmd package compile -m <filter> -f <package>`, and Macrobenchmark's `CompilationMode.None`, `Partial` and `Full` correspond to no AOT, profile-based AOT, and `speed`.

### Q7. What is a Baseline Profile and why does it help?

A Baseline Profile is a list of methods and classes, generated by running your critical user journeys (startup, scrolling the main feed, opening a detail screen) with Macrobenchmark's `BaselineProfileRule`, compiled into `assets/dexopt/baseline.prof` and shipped in the APK. At install, ART AOT-compiles those methods, so they run as native code from the first launch instead of being interpreted and JIT-compiled.

It helps because the slowest experience on Android is the first launches after an install or update, when no local or cloud profile exists yet. The Android documentation reports around 30% faster code execution from the first launch for many apps. Libraries like Compose ship their own rules, which the build merges in.

How it reaches older devices: on Android 7 to 8.1, `androidx.profileinstaller` writes the profile on first run and background dexopt compiles it later, so the very first launch is not faster; on Android 9+, it works together with cloud profiles.

### Q8. What are cloud profiles and what are their limits?

Google Play collects anonymised ART profiles from devices running your app, aggregates them, and ships the aggregate as dex metadata with future installs of that version, so the installer AOT-compiles commonly used code. They require Android 9 or later and installation through Play.

Limits: aggregation needs enough users, so small apps and new versions may never get a useful profile; it takes hours to days after a release for the profile to be available, so early adopters of every release run uncompiled; and they reflect average usage, not the specific journeys you care most about. Baseline Profiles fill exactly those gaps.

### Q9. What is the difference between a Baseline Profile and a startup profile?

A Baseline Profile is shipped inside the APK and used **on the device** at install time to decide what to AOT-compile. A startup profile is used **at build time** by R8 to put the classes needed during startup into the primary DEX file, so startup reads fewer pages and loads classes from one place. The Baseline Profile Gradle plugin generates both from the same Macrobenchmark journeys (startup journeys are marked with `includeInStartupProfile = true`), and the Baseline Profile is generally a superset. DEX layout only happens in an R8-minified release build.

### Q10. What is Zygote and why does Android use it?

Zygote is a process started at boot that loads the Android framework once: it maps the boot image of precompiled framework code, preloads common classes and resources, then waits for requests. Every app process is created by forking Zygote and then specialising the child with the app's Linux user ID, SELinux context and other settings.

Forking is fast and memory-efficient because the child shares Zygote's pages copy-on-write. All apps share one copy of the framework classes and preloaded resources in physical memory until a page is written. Without Zygote, every app would start a runtime and load the framework from scratch, making cold starts much slower and memory use much higher.

### Q11. Walk me through what happens between tapping an app icon and the first `Activity.onCreate`.

The launcher calls `startActivity`. The ActivityManager sees there is no process for the app and asks Zygote over a socket to fork one. The child specialises (UID, SELinux, mount namespace), starts `ActivityThread.main`, creates the main `Looper` and attaches to the ActivityManager. The system replies with `bindApplication`: the process creates the `PathClassLoader` for the APK, instantiates the `Application`, calls `attachBaseContext`, then creates and calls `onCreate` on every `ContentProvider` in the manifest, then `Application.onCreate`. Then the system asks it to launch the activity: the activity class is loaded, `onCreate`, `onStart` and `onResume` run, and the first frame is drawn.

The app's own callbacks from `attachBaseContext` to the first frame run on the main thread, so startup work in providers, the `Application` and the first activity directly adds to cold start time. Code in that path is interpreted unless it was AOT-compiled from a profile, which is why Baseline Profiles and reducing startup work are complementary.

> [!SENIOR]
> A senior answer splits cold start into the parts you control and the parts you do not: process fork and runtime setup (system), class loading and verification (reduced by R8 and DEX layout), interpretation versus compiled code (profiles), and your own work on the main thread (providers, DI graph, first screen data). Then it names how to measure each in a Perfetto trace: `bindApplication`, `activityStart`, class loading slices, and the time to first frame from Macrobenchmark's `StartupTimingMetric`.

### Q12. How does class loading work in an Android app?

The app's classes are loaded by a `PathClassLoader` pointing at the APK's DEX files, with the `BootClassLoader` as its parent for framework and core library classes. Loading delegates to the parent first, so an app cannot override framework classes. Loading a class means finding its definition, verifying the bytecode (skipped at runtime if install-time verification succeeded and was recorded in the `.vdex`), linking, and running static initialisers on first use.

The costs show up at startup: many classes touched, classes that failed install-time verification and must be verified at runtime, and heavy static initialisers such as large `companion object` setup. App images from `speed-profile` compilation pre-initialise startup classes and reduce that cost.

For dynamic loading there is `DexClassLoader` and, from API 26, `InMemoryDexClassLoader`. Apps targeting API 34+ must mark dynamically loaded DEX files read-only, and on API 37 the same applies to native libraries loaded with `System.load()`.

### Q13. Why can calling a newer API make an older class slow to load, and what does R8 do about it?

If a class references a method or class that does not exist on the device, verification at install time fails softly for that class. ART then verifies it at runtime and may run it in a slower mode, even if the code path that calls the new API is guarded by `SDK_INT` and never executes. If that class is used at startup, every launch pays the cost.

R8 mitigates this by outlining calls to APIs newer than minSdk into separate synthetic classes, so the main class verifies cleanly and only the small outlined class is affected. In source code, the same effect comes from putting newer API calls in a separate class or method annotated with `@RequiresApi`.

### Q14. Your startup time regressed by a noticeable amount in production right after a release, but Macrobenchmark on the release candidate shows no change. What could explain it?

Most likely the runtime state differs, not the code. Candidates: the release shipped without a Baseline Profile or with a profile that no longer matches the code (renamed classes after a refactor, the profile generation step skipped in CI, or the `profileinstaller` dependency removed), so users run interpreted until cloud profiles arrive or background dexopt happens. Cloud profiles for the new version take hours to days, so the first days of every release are worse if you rely on them. Or a new library added a `ContentProvider` initialiser that runs at every process start, including starts for broadcasts and jobs that the benchmark does not exercise.

To check: compare startup by app version and days since release in production metrics, benchmark with `CompilationMode.Partial(BaselineProfileMode.Require)` to make a missing profile fail loudly, inspect the release APK for `assets/dexopt/baseline.prof`, and diff the merged manifest for new providers.

### Q15. What is the difference between an app's `.odex`, `.vdex` and `.art` files?

They are the outputs of `dex2oat`. The `.vdex` contains verification metadata (and sometimes the DEX code), so classes do not need to be verified again at runtime. The `.odex` is an ELF file with the AOT-compiled native code for the compiled methods. The `.art` file is an optional app image containing pre-initialised classes, strings and other objects that ART maps at startup so those classes do not have to be loaded and initialised from scratch. With the `verify` filter you get essentially a `.vdex`; with `speed-profile` you get all three for the profiled code.

### Q16. How does Kotlin code affect DEX size and method count, and what reduces it?

Kotlin generates extra methods and classes for its features: non-inline lambdas become synthetic classes or `invokedynamic` call sites that D8 desugars into classes, data classes generate `equals`, `hashCode`, `toString`, `copy` and `componentN`, properties generate getters and setters, default arguments generate `$default` bridges, `@JvmOverloads` generates one method per combination, and `companion object` adds a class. None of that is a problem in itself.

R8 removes unused generated members, inlines trivial accessors and merges classes in release builds, so real cost should be measured on a minified build with the APK Analyzer. In source, use `inline` for small higher-order utilities, avoid `@JvmOverloads` where Java callers do not need it, and be selective about large dependencies pulled in for a single function.

### Q17. How has ART becoming a Mainline module changed things for app developers?

Since Android 12, ART and its core libraries ship as a module updated through Google Play system updates, independent of OS releases. Runtime improvements (compiler, garbage collector, interpreter) and newer OpenJDK-aligned core library code reach devices running Android 12 and later without waiting for the manufacturer.

For app developers, it means performance characteristics can change on old OS versions without an OS update, so production metrics are the source of truth, not assumptions per OS version. It does not change API availability rules: you still code against the API levels the SDK documents and guard newer calls. And on Android 14+, dexopt is managed by ART Service, which is part of the same module.

### Q18. As a lead, how would you build a process to keep startup fast as the app grows?

Treat startup as a budget with automated measurement. In CI, run a Macrobenchmark startup test on a fixed physical device or a stable device farm with `CompilationMode.Partial` requiring the Baseline Profile, and fail the build on a significant regression against a rolling baseline. Generate Baseline and startup profiles on every release branch with the Gradle plugin so they never go stale. Track cold and warm start in production by version and device class, and look at the first days after release separately.

In code: a review rule that nothing new runs in `Application.onCreate` or in a `ContentProvider` without a startup owner's approval, App Startup or lazy initialisation for SDKs, R8 enabled for every build used for performance work, and a periodic audit of the merged manifest and the startup trace. The runtime does a lot for you only if the build pipeline gives it profiles and you keep main-thread work out of the critical path.

> [!SENIOR]
> The lead-level point is ownership: one team or person owns the startup budget and the tooling, product teams own their features' contribution, and regressions are visible per pull request. Without that, startup degrades a little with each feature and nobody can say when or why.

## Problem solving

### Problem 1: Explain a benchmark result

Your Macrobenchmark cold startup results on a mid-range device are: `CompilationMode.None` median 1,240 ms, `CompilationMode.Partial` (Baseline Profile required) median 1,180 ms, `CompilationMode.Full` median 760 ms. Interpret this and say what you would do.

#### Solution

`Full` shows that when everything is AOT-compiled, startup can be about 480 ms faster than with no compilation, so a large part of startup is execution of your code, not unavoidable system work. `Partial` is barely better than `None`, so the Baseline Profile is not covering the code that runs at startup. Likely causes:

- The profile was generated from a journey that does not match the real startup (for example a benchmark that started a different activity, or skipped the code path behind a feature flag or login).
- The profile is stale: classes were renamed or moved, so its rules match nothing. Rules are written against unobfuscated names and rewritten by R8; a broken generation step leaves rules for classes that no longer exist.
- Large chunks of startup code live in a dynamic feature, in dynamically loaded code, or in a library whose rules were not merged.

Actions: regenerate the profile with the Baseline Profile Gradle plugin from a journey that matches the production startup (logged-in state, real feature flags), check the generated `baseline-prof.txt` for your startup classes, verify the APK contains `assets/dexopt/baseline.prof`, and rerun. A healthy result usually brings `Partial` much closer to `Full`. Then look at what remains under `Full`, which is real work your code does on the main thread, with a Perfetto trace.

### Problem 2: A plugin system breaks after a targetSdk upgrade

An enterprise app downloads signed analytics "rules" packaged as DEX files from its own server into `filesDir` and loads them with `DexClassLoader`. After raising `targetSdk` to 34, loading fails with `SecurityException` on Android 14 devices. The team also plans to ship a native helper library the same way. What is happening and what do you recommend?

#### Solution

Since Android 14, apps targeting API 34+ must mark dynamically loaded DEX and JAR files read-only before loading them; a writable file is rejected with `SecurityException`. The immediate fix is to verify the signature, create the file, call `file.setReadOnly()` before writing the content through the open stream, and then load it, keeping it in private storage (`codeCacheDir` or `noBackupFilesDir`) and never in shared storage.

```kotlin
fun installRuleBundle(bytes: ByteArray, expectedSha256: String, dir: File): File {
    val target = File(dir, "rules-${expectedSha256.take(12)}.dex")
    val actual = java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it) }
    require(actual == expectedSha256) { "Bundle hash mismatch" }   // plus a real signature check in production
    target.delete()                                                 // an earlier copy is read-only: cannot be overwritten
    target.outputStream().use { out ->
        check(target.setReadOnly()) { "Cannot mark bundle read-only" }  // required for targetSdk 34+; the open stream can still write
        out.write(bytes)
    }
    return target
}
```

For the native helper, the same rule applies to `System.load()` for apps targeting API 37: the `.so` must be read-only or loading fails with `UnsatisfiedLinkError`.

The bigger recommendation is architectural. Downloading executable code is restricted by Google Play policy for apps distributed on Play, it bypasses your app's profile-guided compilation (the code starts interpreted), and it is a code injection risk. If the "rules" are really data, express them as data (JSON or a small expression language evaluated by code already in the app). If they must be code, ship them as Play Feature Delivery modules, or as part of the app. Keep the dynamic loader only for enterprise distribution channels where policy and threat model allow it.

### Problem 3: Cut cold start work from a provider-heavy app

A merged manifest shows 9 `ContentProvider` entries from libraries (crash reporting, analytics, remote config, an image library, a feature flag SDK, WorkManager, Lifecycle process owner, Emoji2 and App Startup). A Perfetto trace shows 340 ms between `bindApplication` start and `Application.onCreate` start on a low-end device. Reduce it without breaking anything.

#### Solution

Plan in three passes.

1. **Classify**: for each provider, decide if it must run before the first frame. Crash reporting usually must (to capture startup crashes). Analytics, remote config, the image library and feature flags usually do not need to block the first frame; their first use can trigger initialisation.
2. **Consolidate**: libraries that support App Startup (WorkManager, Lifecycle `ProcessLifecycleOwner`, Emoji2 and others) register in the single `InitializationProvider` in current versions, so separate providers mean outdated versions: update them. Those you want lazy can be removed from it with `tools:node="remove"` and initialised on first use with `AppInitializer.getInstance(context).initializeComponent(...)`. For third-party SDKs with their own providers, remove the provider in the manifest with `tools:node="remove"` if the SDK documents manual initialisation, and call it from your own initialiser.

```xml
<provider
    android:name="androidx.startup.InitializationProvider"
    android:authorities="${applicationId}.androidx-startup"
    android:exported="false"
    tools:node="merge">
    <!-- Keep: needed before the first frame -->
    <meta-data android:name="com.example.app.CrashReportingInitializer" android:value="androidx.startup" />
    <!-- Remove from eager startup: WorkManager is initialised on first use with a custom Configuration -->
    <meta-data android:name="androidx.work.WorkManagerInitializer" android:value="androidx.startup" tools:node="remove" />
</provider>
```

3. **Defer**: for work that is needed soon but not for the first frame (remote config fetch, analytics session start), schedule it after the first frame, for example from the first activity once it has drawn, on a background dispatcher.

Then verify with the same trace and a Macrobenchmark cold start, on the low-end device. Trade-offs: deferring analytics can lose the earliest events unless the SDK buffers them, and lazy initialisation moves cost to the first use, which must not be a latency-critical interaction. WorkManager with on-demand initialisation needs `Configuration.Provider` on the `Application`. Combine with the Baseline Profile so the code that still runs at startup is compiled.

## Recap

- Dalvik interpreted with a trace JIT; ART 5.0 compiled everything at install; since 7.0 ART mixes interpreter, JIT and profile-guided AOT; since 12 it updates as a Mainline module.
- DEX is register-based with shared tables; 65,536 method references per DEX; multidex is native from API 21.
- D8 dexes and desugars for debug; R8 shrinks, optimises, obfuscates, outlines newer API calls and lays out startup classes for release.
- Compiler filters: `verify`, `speed-profile`, `speed`; output is `.vdex`, `.odex` and an optional `.art` app image; updates discard compiled code.
- Profiles: local (device usage), cloud (Play, Android 9+, needs time and users), Baseline (in the APK, from first launch on 9+, through profileinstaller on 7 to 8.1); startup profiles drive DEX layout at build time.
- Zygote preloads the framework and forks every app with copy-on-write sharing; content providers run before `Application.onCreate`.
- Class loading: `PathClassLoader` over `BootClassLoader`, verification ideally at install, static initialisers on first use; references to missing APIs force runtime verification.
- Dynamic code must be read-only (DEX on API 34+, native libraries on API 37+); avoid reflection into framework internals.
- Measure with Macrobenchmark `CompilationMode.None`, `Partial` and `Full` on release builds, never on debug.
