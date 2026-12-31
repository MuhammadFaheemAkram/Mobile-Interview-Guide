---
title: Observability, Crash Reporting & Vitals
summary: How crashes, native crashes, ANRs and silent process deaths are captured and symbolicated, Play Console Android vitals and their bad behaviour thresholds, ApplicationExitInfo, logging and analytics design, tracing in production, health dashboards, alerting and on-call for a mobile app.
level: senior
tags: [android, kotlin, observability, crashlytics, anr, ndk, android-vitals, applicationexitinfo, logging, analytics, tracing, profilingmanager, on-call]
checked: 2026-12-23
---

## Overview

A backend team can SSH into a server, tail logs and roll back in minutes. A mobile team ships a binary to millions of devices it will never touch, across thousands of device models and OS versions, and cannot roll back: a bad release lives on phones until users update. **Observability** is how you find out what is happening on those devices: crashes, ANRs, silent process deaths, slow starts, failed requests, broken funnels, and how each release changes them.

Interviewers ask this at senior level because it shows whether you have run an app in production. They expect you to know how a crash report is produced and deobfuscated, why native crashes need symbols, how ANRs are detected and why they are harder than crashes, what Play Console's Android vitals measure and where the bad behaviour thresholds are (user-perceived crash rate 1.09%, ANR rate 0.47%, 8% per phone model, plus the excessive wake lock metric enforced since March 2026), what `ApplicationExitInfo` adds, and how you turn signals into dashboards, release gates and an on-call rotation that does not burn people out.

> [!NOTE]
> The Performance section owns the profiling tools in depth (Perfetto, Macrobenchmark, `ProfilingManager` usage, Baseline Profiles), and Jank, Rendering & ANRs owns diagnosing a specific ANR from a trace. Release Management & Staged Rollouts owns halting a rollout. This page covers how the signals reach you and what you do with them.

## How it works under the hood

### The signals and where they come from

| Signal | How it is produced | Typical tools |
| --- | --- | --- |
| JVM crash | Uncaught exception reaches `Thread.getDefaultUncaughtExceptionHandler` | Crashlytics, Sentry, Bugsnag, Play vitals |
| Native crash | Signal (`SIGSEGV`, `SIGABRT`) in C or C++ code; `debuggerd` writes a tombstone | Crashlytics NDK, Sentry Native, Play vitals, `ApplicationExitInfo` |
| ANR | `system_server` detects an unresponsive main thread or a slow component, dumps stacks and kills or offers to close the app | Play vitals, Crashlytics and Sentry through `ApplicationExitInfo` |
| Silent death | Low memory killer, memory limit, user swipe, OS update, permission change | `ApplicationExitInfo`, Play vitals LMK metric |
| Non-fatal error | Caught exception or failure you choose to report | Crashlytics `recordException`, Sentry events |
| Logs and breadcrumbs | Your logging facade | Crash SDK breadcrumbs, a log upload pipeline |
| Product analytics | Typed events you emit | Firebase Analytics, Amplitude, Mixpanel, your own pipeline |
| Performance | Startup times, frame timing, traces of user flows, network timings | Play vitals, Firebase Performance, OpenTelemetry, `ProfilingManager` traces |
| Battery | Wake lock durations, wakeups, background work | Play vitals excessive wake lock metric, Battery Historian, `JobDebugInfo` (Android 17) |

```mermaid
flowchart LR
  A["Device: app SDKs, system crash and exit records"] --> B["Local buffer on disk"]
  B -->|"next launch or background upload"| C["Ingestion: crash backend, analytics, telemetry"]
  D["Play Console: system-collected vitals from opted-in users"] --> E["Dashboards per release, device, OS"]
  C --> F["Symbolication: R8 mapping and NDK symbols"]
  F --> E
  E --> G["Alerts and release gates"]
  G --> H["On-call: triage, halt rollout, kill switch, hotfix"]
```

Two independent pipelines matter: **your SDKs** (rich context, your own definitions, needs the process to survive long enough to write) and **the system** (Play vitals and `ApplicationExitInfo`, which see deaths your SDK cannot, but with less context). Mature teams reconcile both.

### How a JVM crash is captured

When an exception escapes a thread's `run`, the JVM calls the thread's uncaught exception handler, falling back to the default handler. Android's default handler (installed by `RuntimeInit`) logs the crash, tells `ActivityManager` (which records it for Play vitals and shows the "app keeps stopping" dialog where applicable) and kills the process.

Crash SDKs install their own **default handler** that wraps the previous one:

1. The SDK's handler runs on the crashing thread, serialises the stack trace, thread states, custom keys and breadcrumbs **to disk** (the network is not safe in a dying process).
2. It then calls the **previous** handler, so the system records the crash and kills the process.
3. On the next launch the SDK uploads the stored report.

Consequences interviewers like:

- **Initialise early.** A crash in `Application.onCreate` before the SDK starts is invisible to it (Play vitals still sees it). Crashlytics initialises through a `ContentProvider` before `Application.onCreate` for this reason.
- **Chain, do not replace.** A handler that does not call the previous one breaks every SDK installed before it, and may leave the process alive in a broken state.
- **Crash loops** at startup delay or prevent uploads. Some SDKs detect them and send synchronously on the next launch; build a "safe mode" for crash loops caused by bad cached data or config.
- **Coroutines**: an uncaught exception in a `launch` without a `CoroutineExceptionHandler` goes to the thread's uncaught handler, so it is reported as a crash, with a stack trace that goes back only to the last resumption, not to the code that launched the coroutine. `DebugProbes` does not work on Android, and R8 builds switch coroutine debug mode and stack recovery off, so in production rely on a `CoroutineName` in the context and on breadcrumbs.

### Deobfuscation

Release builds are shrunk and obfuscated by R8, so a raw stack trace reads `a.b.c.d(SourceFile:12)`. R8 writes a **mapping file** (`mapping.txt`) per build that maps obfuscated names and line numbers back to source. Every crash backend needs the mapping for the exact build:

- **Play Console** reads the mapping included in the App Bundle automatically (or one uploaded per version).
- **Crashlytics**: the Gradle plugin uploads it at build time (`mappingFileUploadEnabled`), keyed by a build ID the SDK embeds in the APK.
- **Others**: upload in CI with the vendor's Gradle plugin or CLI, keyed by version and build ID.
- Locally, `retrace` (from R8) deobfuscates a pasted stack trace.

Keep mapping files as build artifacts for every release; a mapping you did not keep makes that version's crashes unreadable forever. R8 can also keep line numbers useful while obfuscating source file names (`-keepattributes LineNumberTable,SourceFile` with `-renamesourcefileattribute SourceFile`).

### Native crashes and symbols

C and C++ code (your NDK code, game engines, media codecs, many third-party SDKs) crashes with a **signal**. The kernel delivers it; `debuggerd` captures registers and the stack of every thread and writes a **tombstone** to `/data/tombstones`, unreadable for apps. Crash SDKs install a signal handler (often running a small out-of-process helper) that records the native stack as raw addresses inside each `.so`.

Addresses become function names and lines only with **symbols**: the unstripped `.so` files (with debug info) from the exact build. Release `.so` files in the APK are stripped to save space.

| Backend | How to give it symbols |
| --- | --- |
| Play Console | `ndk { debugSymbolLevel = "SYMBOL_TABLE" }` (function names) or `"FULL"` (also lines) in the build type; AGP puts native debug metadata in the bundle |
| Crashlytics | `firebase-crashlytics-ndk` dependency and `nativeSymbolUploadEnabled = true`; run the `uploadCrashlyticsSymbolFile<Variant>` task in the release job (it does not run as part of the build by itself) |
| Prebuilt third-party `.so` | Ask the vendor for symbols per version, or accept unsymbolicated frames for their library |

Since Android 12 (API 31), `ApplicationExitInfo` with `REASON_CRASH_NATIVE` exposes the **tombstone** to the app itself on the next launch through `getTraceInputStream()`, as a protobuf, so SDKs can report native crashes even when their own signal handler did not run.

### ANRs: detection and why they are hard

An ANR (Application Not Responding) is raised by `system_server`, not by your app. Common triggers and timeouts:

| Trigger | Timeout |
| --- | --- |
| Input event not handled (key or touch dispatch) | 5 seconds |
| `BroadcastReceiver.onReceive` | 10 seconds for foreground-priority intents (`FLAG_RECEIVER_FOREGROUND`), 60 seconds for others; Android 14+ extends each to at most double when the process is starved of CPU |
| Service lifecycle callbacks | 20 seconds foreground, 200 seconds background |
| Foreground service, content provider and job callbacks | Their own, shorter or longer, timeouts (see Jank, Rendering & ANRs) |

When it fires, the system dumps the stack of the main thread (and other threads) to a trace file, records the ANR, and for foreground input ANRs shows the "isn't responding" dialog. Play vitals counts a **user-perceived ANR** for input dispatch timeouts that happened while the user was interacting.

Why they are harder than crashes:

- The app does not throw anything; the SDK must infer the ANR. Old SDKs ran a **watchdog thread** that posted to the main thread and checked whether it ran within a few seconds. That produces false positives (a slow frame that recovered) and misses ANRs from receivers and services.
- Modern SDKs read `ApplicationExitInfo` with `REASON_ANR` on the next launch (API 30+), which includes the **system's** ANR trace via `getTraceInputStream()`: the real stack the system saw.
- The trace shows where the main thread **was** at the deadline, not what caused the delay. A main thread waiting for a monitor shows as `Blocked` with "waiting to lock ... held by thread N"; the culprit is the thread holding the lock, which is why the full thread dump matters. Many ANRs are "death by a thousand cuts": several medium tasks queued on the main thread.
- ANRs cluster by device: slow storage, low RAM and aggressive OEM schedulers make the same code ANR on one model and not another. Hence the per-device-model threshold.

### `ApplicationExitInfo`

Added in Android 11 (API 30), `ActivityManager.getHistoricalProcessExitReasons(packageName, pid, maxNum)` returns the recent reasons your processes died, newest first. It is how the app itself learns about deaths that left no chance to run code.

| Reason constant | Meaning | What to do with it |
| --- | --- | --- |
| `REASON_CRASH` | JVM crash | Cross-check your crash SDK's counts |
| `REASON_CRASH_NATIVE` | Native crash; tombstone available on API 31+ | Report with the tombstone |
| `REASON_ANR` | ANR; trace available | Report with the system trace |
| `REASON_LOW_MEMORY` | Killed by the low memory killer (when `isLowMemoryKillReportSupported()` is true) | Memory work, especially if `importance` was foreground |
| `REASON_EXCESSIVE_RESOURCE_USAGE` | Killed for excessive CPU or similar | Investigate background work |
| `REASON_SIGNALED` | Killed by an OS signal such as `SIGKILL`; on devices where low memory kills cannot be reported, they show up here | Read with `importance` and `status` (the signal) |
| `REASON_PACKAGE_UPDATED` (API 34+) | The app was updated | Benign |
| `REASON_USER_REQUESTED` | User force-stopped the app or removed it from recents | Benign but useful context |
| `REASON_USER_STOPPED` | The device user (profile) the app ran under was stopped | Benign |
| `REASON_PERMISSION_CHANGE` | User revoked a permission | Expected; restore state |
| `REASON_EXIT_SELF`, `REASON_INITIALIZATION_FAILURE`, `REASON_DEPENDENCY_DIED`, `REASON_OTHER` | Self exit, startup failure, a dependency process died, other | Case by case |

Each record also carries `importance` at death (foreground, visible, service, cached), `pss` and `rss`, a timestamp, a `description` string and your own **process state summary**: up to 128 bytes you set with `ActivityManager.setProcessStateSummary()` while running, for example a session ID and current screen, so a later report can be joined with your logs and analytics for that session.

On Android 17, apps can be killed for exceeding per-device memory limits; the exit record has `REASON_OTHER` and a `description` containing `"MemoryLimiter"` (API 37.2 adds `REASON_MEMORY_LIMITER`), which lets you separate these kills from ordinary LMK kills. Android 17's `ProfilingManager` anomaly trigger can capture a heap dump just before such enforcement.

### Play Console Android vitals

Android vitals are collected by the **system** from users who opted in to share usage and diagnostics data, and reported per **daily active user**, not per session. Google uses the **core vitals** in Play's discovery: an app above a bad behaviour threshold may be less visible in the store and may show a warning on its listing.

| Core vital | Overall threshold | Per phone model | Per watch model |
| --- | --- | --- | --- |
| User-perceived crash rate | 1.09% | 8% | 4% |
| User-perceived ANR rate | 0.47% | 8% | 5% |
| Excessive partial wake locks | 5% | Not applicable | Not applicable |
| Excessive battery usage (Wear OS watch faces) | 1% | Not applicable | 1% |

- **User-perceived crash rate**: the percentage of daily active users who had at least one crash while actively using the app (for example with a foreground activity), averaged over 28 days.
- **User-perceived ANR rate**: the percentage of daily active users who had at least one user-perceived ANR (currently input dispatch ANRs).
- **Excessive partial wake locks**: the percentage of user sessions in which cumulative non-exempt partial wake lock time exceeded 2 hours in a 24-hour session; the threshold is 5% of sessions over 28 days, and Play started applying it to store visibility on 1 March 2026. Wake locks held by the system for clear user benefit (audio playback, location, user-initiated data transfer jobs) are exempt. Locks held for WorkManager and other JobScheduler jobs, expedited ones included, do count.

Other vitals, useful even where they carry no threshold:

| Metric | Definition |
| --- | --- |
| Excessive startup times | Cold start 5 s or longer, warm 2 s or longer, hot 1.5 s or longer, measured as time to initial display |
| Slow rendering | Frames slower than 16 ms |
| Frozen frames | Frames slower than 700 ms |
| User-perceived LMK rate | Percentage of daily active users killed by the low memory killer while in the foreground (Android 12+); informational, no threshold |
| Memory and bitmap memory usage | Anonymous RSS plus swap, and bitmap memory, per RAM tier and process state; Google has announced possible visibility impact for apps over these thresholds from 15 February 2027 |

The crash and ANR reports also appear in **Android Studio's App Quality Insights** window, and the **Play Developer Reporting API** exposes vitals metrics and error clusters, so you can pull them into your own dashboards and release gates.

> [!WARNING]
> Vitals and your crash SDK will not agree, and should not be expected to. Vitals counts per daily active user over 28 days, includes deaths your SDK never saw (startup crashes, native crashes in other libraries) and only covers opted-in users; Crashlytics counts crash-free **users** or **sessions** over the window you pick, only from processes where its SDK started. Track both, and explain the difference before someone in a meeting does.

### Logging strategy

Logcat is for development. In production, logs are useful only if they reach you and do not leak data:

- **A facade** (`Logger` interface, Timber trees) so call sites do not depend on the backend, debug logs compile away in release, and every sink applies redaction.
- **Levels with meaning**: debug never ships; info for state transitions that explain a session (screen viewed, sync started); warn for recoverable problems; error for failures worth a non-fatal report.
- **Breadcrumbs**: the last N info-level events are attached to crash reports by the crash SDK. They answer "what was the user doing", which a stack trace rarely does.
- **Structured fields** rather than prose: `event=sync_failed reason=timeout attempt=3`, so they can be filtered and counted.
- **On-demand upload**: a local ring buffer (a few megabytes on disk) uploaded when the user sends feedback, a support agent requests it, or a remote flag targets a cohort.
- **No PII or secrets**: tokens, emails, phone numbers, precise locations, message text. Redact in the facade, not at every call site, and keep it consistent with the Data safety form.

### Analytics events as a product, not a side effect

Analytics events drive product decisions, experiments and funnels, so they need the same care as an API:

- **A taxonomy**: `object_action` names (`checkout_started`, `payment_failed`), consistent parameter names, documented owners. Vendors limit distinct event names and parameters, so free-form names quickly exhaust them.
- **Typed events** in code (a sealed hierarchy) so a typo cannot create a new event, and parameters are checked at compile time.
- **Separate diagnostics from product analytics**: different retention, access and consent. A crash report is not a funnel event.
- **Consent and privacy**: respect the user's choices before collecting, no PII in parameters, and keep the Data safety form accurate.
- **Validation in CI and QA**: debug views of the vendor, tests that assert events fire at the right moment, and schema checks on the backend that reject unknown events.

### Tracing and performance in production

Local tools (Perfetto, Android Studio profilers, Macrobenchmark) do not see your users' devices. Production options, from cheapest to richest:

- **Vitals startup and rendering metrics**: free, aggregate only.
- **Custom timings**: measure TTID and TTFD yourself (`reportFullyDrawn`), key flows (search to results, tap to checkout loaded), and API latency and error rates as seen by the client. Send percentiles per release, not averages.
- **Distributed tracing**: Firebase Performance Monitoring traces, or OpenTelemetry Android spans exported to your backend, so a slow screen can be followed into the server request that caused it (propagate a trace header).
- **Frame metrics**: `JankStats` in production with sampling, tagged with UI state, to find the screens that jank.
- **System traces from users**: `ProfilingManager` (API 35+) lets the app request Perfetto system traces, heap profiles and heap dumps on real devices, rate-limited by the system; Android 16 added **triggers** such as app fully drawn and ANR, and Android 17 adds an **anomaly** trigger that fires on excessive binder calls or memory use before the system enforces limits. Results come back to the app to upload.

Sampling is essential: trace a small percentage of sessions, upload on Wi-Fi, and cap volume per device. Observability must not become the battery and data problem it is meant to detect.

### Health dashboards

A useful app health dashboard answers "is this release healthy compared with the last one?" in a minute. Core panels:

| Panel | Measure | Cut by |
| --- | --- | --- |
| Stability | Crash-free users and sessions, user-perceived crash and ANR rate | App version, OS version, device model, ABI |
| Exits | `ApplicationExitInfo` reasons, especially foreground LMK and memory-limit kills | Version, RAM tier |
| Startup | TTID and TTFD p50 and p90, cold start share | Version, device class |
| Responsiveness | Slow and frozen frame rates on top screens | Screen, version |
| Network | Client-side error rate and latency for top endpoints | Endpoint, network type, country |
| Business funnels | Login, checkout, key flow completion | Version, platform |
| Adoption | Share of users on each version | Version |

Compare **release against release at the same age and rollout percentage**; raw totals are dominated by the old version until the new one is widely installed. Define **SLOs** for the few metrics that matter (for example crash-free users at least 99.8% for a given product, chosen by the team), and treat a burn faster than expected as an incident.

### Alerting and on-call for mobile

Mobile incidents differ from backend ones: you usually cannot roll back, fixes take hours to days to reach users, and the levers are different.

```mermaid
stateDiagram-v2
  state "Alert fires" as Alert
  state "Triage: scope and severity" as Triage
  state "Server-side mitigation: flag, config, backend fix" as Mitigate
  state "Halt staged rollout" as Halt
  state "Hotfix build and expedited review" as Hotfix
  state "Monitor recovery and write postmortem" as Monitor
  [*] --> Alert
  Alert --> Triage
  Triage --> Mitigate: caused by config, flag or API
  Triage --> Halt: caused by new binary
  Halt --> Hotfix
  Mitigate --> Monitor
  Hotfix --> Monitor
  Monitor --> [*]
```

What good looks like:

- **Few, actionable alerts**: a new issue introduced in the latest release above a user threshold, a velocity alert on a regressed or trending issue, crash or ANR rate of the newest version over its budget at the current rollout stage, a spike in a specific `ApplicationExitInfo` reason, a drop in a critical funnel, a spike in client-side errors for one endpoint.
- **Levers ready before the incident**: feature flags and remote config for every risky feature, kill switches that work even if the feature crashes on startup (read them early, cache them), staged rollouts with halt criteria, forced or flexible in-app update flows for the worst cases.
- **Runbooks**: where dashboards live, how to halt a rollout, who can approve an expedited release, how to turn off a feature, how to message users.
- **A rotation with clear scope**: mobile on-call watches releases and app health during business hours plus the first days of each rollout, with escalation to backend on-call for API issues. Alerts that page at night must be ones a mobile engineer can act on at night.

## Code examples

### Chaining an uncaught exception handler with breadcrumbs

```kotlin
import android.os.Process
import java.io.File
import kotlin.system.exitProcess

/**
 * Writes a minimal crash record to disk, then delegates to the previous handler so
 * crash SDKs and the system still see the crash. Shows the mechanism SDKs use.
 */
class CrashRecorder(private val dir: File, private val breadcrumbs: Breadcrumbs) :
    Thread.UncaughtExceptionHandler {

    private val previous: Thread.UncaughtExceptionHandler? = Thread.getDefaultUncaughtExceptionHandler()

    fun install() = Thread.setDefaultUncaughtExceptionHandler(this)

    override fun uncaughtException(thread: Thread, throwable: Throwable) {
        try {
            // Disk only: no network, and no lock that another stuck thread could hold for long.
            File(dir, "crash-${System.currentTimeMillis()}.txt").writeText(
                buildString {
                    appendLine("thread=${thread.name}")
                    appendLine(throwable.stackTraceToString())
                    breadcrumbs.snapshot().forEach { appendLine("crumb=$it") }
                },
            )
        } catch (_: Throwable) {
            // Never throw from a crash handler.
        } finally {
            val next = previous
            if (next != null) {
                next.uncaughtException(thread, throwable) // system dialog, vitals, other SDKs
            } else {
                Process.killProcess(Process.myPid())
                exitProcess(10)
            }
        }
    }
}

/** A small thread-safe ring buffer of recent events. */
class Breadcrumbs(private val capacity: Int = 50) {
    private val items = ArrayDeque<String>(capacity)

    @Synchronized
    fun add(event: String) {
        if (items.size == capacity) items.removeFirst()
        items.addLast("${System.currentTimeMillis()} $event")
    }

    @Synchronized
    fun snapshot(): List<String> = items.toList()
}
```

You rarely write this yourself; the point is to explain what the SDK does and why order of installation matters.

### Crashlytics with mapping and NDK symbol upload, custom keys and non-fatals

```kotlin
// app/build.gradle.kts
import com.google.firebase.crashlytics.buildtools.gradle.CrashlyticsExtension

plugins {
    id("com.android.application")
    id("com.google.gms.google-services")
    id("com.google.firebase.crashlytics")
}

android {
    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
            ndk { debugSymbolLevel = "FULL" } // native symbols in the bundle for Play Console
            configure<CrashlyticsExtension> {
                mappingFileUploadEnabled = true   // R8 mapping for deobfuscation
                // Enables uploadCrashlyticsSymbolFileRelease: CI must run that task itself.
                nativeSymbolUploadEnabled = true
            }
        }
    }
}

dependencies {
    implementation(platform("com.google.firebase:firebase-bom:<version>"))
    implementation("com.google.firebase:firebase-crashlytics")
    implementation("com.google.firebase:firebase-crashlytics-ndk")
}
```

```kotlin
import com.google.firebase.Firebase
import com.google.firebase.crashlytics.crashlytics
import com.google.firebase.crashlytics.recordException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler

object CrashReporting {

    fun configure(userIdHash: String?, appVariant: String, consentGiven: Boolean) {
        val crashlytics = Firebase.crashlytics
        // For opt-in consent, also set firebase_crashlytics_collection_enabled=false in the manifest.
        crashlytics.isCrashlyticsCollectionEnabled = consentGiven
        // A stable pseudonymous ID, never an email or phone number.
        crashlytics.setUserId(userIdHash.orEmpty())
        crashlytics.setCustomKey("variant", appVariant)
    }

    fun onScreen(name: String) {
        Firebase.crashlytics.setCustomKey("screen", name)
        Firebase.crashlytics.log("screen=$name") // breadcrumb attached to the next report
    }

    /** Non-fatal for failures we handle but want to count and see grouped. */
    fun nonFatal(error: Throwable, context: Map<String, String> = emptyMap()) {
        if (error is CancellationException) return // cancellation is control flow, not an error
        // Keys for this event only; setCustomKey would stick to every later report too.
        Firebase.crashlytics.recordException(error) {
            context.forEach { (k, v) -> key(k, v) }
        }
    }

    /** For root scopes that must not crash the app but must still be visible. */
    val coroutineHandler = CoroutineExceptionHandler { _, throwable -> nonFatal(throwable) }
}
```

Report non-fatals sparingly: every caught `IOException` for a flaky network is noise that hides real problems. Report failures that indicate a bug or a broken contract (an unexpected server response shape, an impossible state), and count expected failures as metrics instead.

### Reading `ApplicationExitInfo` on startup

```kotlin
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.annotation.RequiresApi
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

data class ExitReport(
    val reason: Int,
    val importance: Int,
    val timestamp: Long,
    val description: String?,
    val sessionId: String?,
    val pssKb: Long,
    val trace: ByteArray?, // ANR text trace, or native tombstone protobuf on API 31+
)

class ExitReasonCollector(
    private val context: Context,
    private val lastSeen: LastSeenStore,   // persists the newest timestamp already handed over
    private val io: CoroutineDispatcher,
) {
    private val am = context.getSystemService(ActivityManager::class.java)

    /** Call early in the process and when the screen changes: joins a later exit with this session. */
    @RequiresApi(Build.VERSION_CODES.R)
    fun tagCurrentSession(sessionId: String, screen: String) {
        // More than 128 bytes (not characters) throws IllegalArgumentException.
        val bytes = "$sessionId|$screen".encodeToByteArray()
        am.setProcessStateSummary(bytes.copyOf(minOf(bytes.size, 128)))
    }

    suspend fun collectNew(): List<ExitReport> = withContext(io) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return@withContext emptyList()
        val since = lastSeen.get()
        am.getHistoricalProcessExitReasons(context.packageName, 0, 16)
            .filter { it.timestamp > since }
            .map { it.toReport() }
    }

    /** Call after the reports are safely queued: marking them earlier would lose them on a crash. */
    suspend fun markReported(reports: List<ExitReport>) = withContext(io) {
        reports.maxOfOrNull { it.timestamp }?.let(lastSeen::set)
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun ApplicationExitInfo.toReport(): ExitReport {
        val wantsTrace = reason == ApplicationExitInfo.REASON_ANR ||
            (reason == ApplicationExitInfo.REASON_CRASH_NATIVE && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
        return ExitReport(
            reason = reason,
            importance = importance,
            timestamp = timestamp,
            description = description, // on Android 17, REASON_OTHER with "MemoryLimiter" here is a memory-limit kill
            sessionId = processStateSummary?.decodeToString()?.substringBefore('|'),
            pssKb = pss,
            // An unreadable trace must not lose the whole report.
            trace = if (wantsTrace) runCatching { traceInputStream?.use { it.readBytes() } }.getOrNull() else null,
        )
    }
}

interface LastSeenStore {
    fun get(): Long
    fun set(value: Long)
}
```

Upload these from a `CoroutineWorker` with network constraints, passing file paths rather than the traces (WorkManager's `Data` is limited to 10 KB). A foreground `REASON_LOW_MEMORY` count per thousand sessions, by RAM tier, is one of the most useful and least watched charts in Android.

### A logging facade with redaction and an on-disk ring buffer

```kotlin
import java.io.File
import java.util.concurrent.Executors

enum class Level { DEBUG, INFO, WARN, ERROR }

interface LogSink {
    fun write(level: Level, tag: String, message: String, fields: Map<String, String>)
}

object Log {
    @Volatile private var sinks: List<LogSink> = emptyList()
    @Volatile var minLevel: Level = Level.INFO

    fun install(vararg newSinks: LogSink) { sinks = newSinks.toList() }

    /** Lazy message: no string building when the level is filtered out. */
    inline fun i(tag: String, fields: Map<String, String> = emptyMap(), message: () -> String) =
        emit(Level.INFO, tag, fields, message)

    inline fun w(tag: String, fields: Map<String, String> = emptyMap(), message: () -> String) =
        emit(Level.WARN, tag, fields, message)

    inline fun emit(level: Level, tag: String, fields: Map<String, String>, message: () -> String) {
        if (level < minLevel) return
        val clean = Redactor.redact(message())
        val cleanFields = fields.mapValues { Redactor.redact(it.value) }
        dispatch(level, tag, clean, cleanFields)
    }

    fun dispatch(level: Level, tag: String, message: String, fields: Map<String, String>) {
        sinks.forEach { it.write(level, tag, message, fields) }
    }
}

object Redactor {
    private val email = Regex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
    private val bearer = Regex("(?i)bearer\\s+[A-Za-z0-9._~+/=-]+")
    private val longDigits = Regex("\\b\\d{9,}\\b") // unspaced card, phone and account numbers

    fun redact(text: String): String = text
        .replace(email, "<email>")
        .replace(bearer, "Bearer <token>")
        .replace(longDigits, "<digits>")
}

/** Keeps the last few files of logs on disk; uploaded only on request or with a bug report. */
class RingFileSink(private val dir: File, private val maxBytes: Long = 2_000_000) : LogSink {
    private val writer = Executors.newSingleThreadExecutor() // never block the caller on disk

    override fun write(level: Level, tag: String, message: String, fields: Map<String, String>) {
        val line = buildString {
            append(System.currentTimeMillis()).append(' ').append(level).append(' ').append(tag)
            fields.forEach { (k, v) -> append(' ').append(k).append('=').append(v) }
            append(" msg=").append(message).append('\n')
        }
        writer.execute {
            val current = File(dir, "log-current.txt")
            if (current.length() > maxBytes / 2) current.renameTo(File(dir, "log-previous.txt"))
            current.appendText(line)
        }
    }
}
```

Usage: `Log.i("sync", mapOf("attempt" to "3")) { "sync retry scheduled" }`. Redaction by regex is a safety net, not a policy: the primary control is not passing PII to the logger at all, enforced in code review.

### Typed analytics events with consent and multiple sinks

```kotlin
sealed interface AnalyticsEvent {
    val name: String
    val params: Map<String, Any>

    data class CheckoutStarted(val itemCount: Int, val cartValueMinor: Long, val currency: String) : AnalyticsEvent {
        override val name = "checkout_started"
        override val params = mapOf("item_count" to itemCount, "value_minor" to cartValueMinor, "currency" to currency)
    }

    data class PaymentFailed(val method: String, val errorCode: String) : AnalyticsEvent {
        override val name = "payment_failed"
        override val params = mapOf("method" to method, "error_code" to errorCode)
    }

    data class ScreenViewed(val screen: String) : AnalyticsEvent {
        override val name = "screen_viewed"
        override val params = mapOf("screen" to screen)
    }
}

interface AnalyticsSink { fun track(event: AnalyticsEvent) }

class Analytics(
    private val sinks: List<AnalyticsSink>,
    private val consent: () -> Boolean,
) {
    fun track(event: AnalyticsEvent) {
        if (!consent()) return
        sinks.forEach { sink ->
            // One failing vendor SDK must not break the others or the app.
            runCatching { sink.track(event) }
        }
    }
}
```

Tests assert that the ViewModel emits `CheckoutStarted` exactly once when checkout opens, using a fake sink. Adding a new event means adding a class, which goes through code review and the taxonomy owner.

### Requesting a system trace when the app is in trouble (Android 17)

```kotlin
import android.content.Context
import android.os.ProfilingManager
import android.os.ProfilingResult
import android.os.ProfilingTrigger
import androidx.annotation.RequiresApi
import java.util.concurrent.Executors

@RequiresApi(37)
class AnomalyProfiling(private val context: Context, private val upload: (String) -> Unit) {

    fun register() {
        val manager = context.getSystemService(ProfilingManager::class.java) ?: return
        val executor = Executors.newSingleThreadExecutor()

        manager.registerForAllProfilingResults(executor) { result: ProfilingResult ->
            if (result.errorCode == ProfilingResult.ERROR_NONE) {
                // Path to a trace or heap dump captured by the system; upload later on Wi-Fi.
                result.resultFilePath?.let(upload)
            }
        }

        val triggers = listOf(
            // Fires on excessive binder calls or memory use, before the system enforces limits.
            ProfilingTrigger.Builder(ProfilingTrigger.TRIGGER_TYPE_ANOMALY).build(),
        )
        manager.addProfilingTriggers(triggers)
    }
}
```

The system rate-limits profiling, so this costs little when nothing is wrong. On Android 15 and 16 the same manager supports explicit `requestProfiling` calls and the Android 16 triggers; the Performance section covers trace analysis.

### Release alert rules as code

```yaml
# alerts/mobile-release.yaml: evaluated by the monitoring system every 15 minutes
alerts:
  - name: new-release-crash-budget
    query: crash_free_users{platform="android", version="$latest"}
    condition: "< 99.5 for 30m and rollout_users > 5000"
    severity: page
    runbook: runbooks/halt-android-rollout.md
  - name: new-issue-in-latest
    query: new_crash_issue{platform="android", version="$latest"}
    condition: "affected_users > 200 within 1h"
    severity: ticket
  - name: foreground-lmk-spike
    query: exit_reason_rate{reason="LOW_MEMORY", importance="foreground", version="$latest"}
    condition: "> 1.5 * baseline(version=$previous) for 2h"
    severity: ticket
  - name: checkout-funnel-drop
    query: funnel_completion{flow="checkout", platform="android"}
    condition: "< 0.8 * baseline(7d) for 30m"
    severity: page
```

The thresholds here are examples to tune per app. The structure matters: each alert has a severity, a minimum population so tiny samples do not page, a baseline instead of a fixed number where the metric varies, and a runbook link.

## Pitfalls and interview traps

> [!TRAP]
> **"Our crash-free rate is 99.9%, so we are fine."** Crash-free sessions hides users who crash every day, crash SDKs miss crashes that happen before they start, native crashes when their NDK part is not installed and most ANRs below API 30, and LMK kills look like crashes to users but appear in no crash report. Pair crash-free users with Play vitals, ANR rate, foreground exit reasons and funnels.

> [!TRAP]
> **"ANRs are detected by a watchdog thread in the app."** That was the old approach and it produces false positives and misses. The system decides what is an ANR; on API 30+ read `ApplicationExitInfo` with `REASON_ANR` and its trace, which is what modern SDKs and Play vitals rely on.

> [!TRAP]
> **"The ANR trace shows the bug."** It shows where the main thread was when the deadline passed. The cause can be a lock held by another thread, or many medium tasks before it. Read all threads, look for lock owners, and correlate with breadcrumbs and slow-operation metrics.

> [!TRAP]
> **"Vitals and Crashlytics disagree, so one is broken."** They measure different things: per daily active user over 28 days from system data versus per user or session from in-process SDK data, with different coverage. Explain the definitions; do not reconcile them to one number.

> [!TRAP]
> **"Log everything at debug level and filter later."** Debug logs in release cost CPU, disk and battery, can leak PII and drown signal. Keep debug out of release builds, log structured info events, and upload on demand.

> [!WARNING]
> **Missing mapping or symbol files make a release's crashes unreadable forever.** A CI job that builds the release bundle without uploading the R8 mapping and native symbols (for example after an AGP or plugin upgrade changed task names) leaves you with `a.b.c` traces during an incident. Make the upload a required, verified CI step and archive the files.

> [!WARNING]
> **A kill switch that is read after the crash does not help.** If a feature crashes on startup, a remote flag fetched later never takes effect. Read cached flags before initialising risky features, and include "crash at startup" in the runbook test.

> [!WARNING]
> **Observability SDKs are themselves a source of ANRs, startup cost and privacy incidents.** Initialising five SDKs on the main thread in `Application.onCreate`, session replay capturing sensitive screens, or analytics recording raw search text are all common. Budget their startup time, review what they collect and sample heavy telemetry.

## Interview questions

### Q1. Walk me through what happens when a Kotlin exception crashes an Android app, up to the report in the dashboard.

The exception escapes the thread and the JVM calls the default uncaught exception handler. A crash SDK installed its handler earlier, wrapping Android's: it writes the stack trace, thread information, custom keys and breadcrumbs to disk, then delegates to the previous handler. Android's handler logs the crash, informs `ActivityManager` (which records it for Play vitals and may show the "keeps stopping" dialog) and kills the process.

On the next launch, the SDK uploads the stored report. The backend deobfuscates it with the R8 mapping file uploaded for that exact build and groups it into an issue by the top frames. The dashboard then shows it by version, device and OS, with the breadcrumbs that explain what the user did.

> [!SENIOR]
> Add the failure modes: crashes before SDK initialisation, crash loops that prevent upload, handlers that do not chain, missing mappings. Those are what actually go wrong in production.

### Q2. Why do native crashes need symbol files, and how do you provide them?

Native code crashes with a signal; the stack is captured as raw program counter addresses inside each `.so`. Release libraries are stripped, so turning addresses into function names and lines needs the unstripped libraries (with debug info) from the exact same build. Without them you see `libfoo.so+0x1a2b3c`.

Provide them by archiving unstripped libraries in CI and uploading per build: `ndk.debugSymbolLevel` (`SYMBOL_TABLE` or `FULL`) puts native debug metadata into the App Bundle for Play Console; Crashlytics needs the NDK artifact and `nativeSymbolUploadEnabled`, plus an explicit run of `uploadCrashlyticsSymbolFile<Variant>` in the release job. For prebuilt third-party libraries, get symbols from the vendor per version. On API 31+, `ApplicationExitInfo` also exposes native tombstones to the app on the next launch.

### Q3. How are ANRs detected, and why are they harder to debug than crashes?

The system, not the app, detects them: `system_server` tracks deadlines for input dispatch (5 seconds), broadcast receivers (10 seconds for foreground-priority intents, 60 for others, and Android 14+ allows up to double when the process is starved of CPU), service callbacks (20 and 200 seconds) and other components. When one passes, it dumps thread stacks to a trace file, records the ANR and, for foreground input ANRs, shows the dialog.

They are harder because nothing is thrown in the app; the trace is a snapshot of where the main thread was at the deadline, not what consumed the time; the culprit may be another thread holding a lock, or many small tasks; and they depend heavily on device speed, storage and memory. On API 30+ the reliable source is `ApplicationExitInfo` with `REASON_ANR` and its trace, read on the next launch, which modern SDKs use instead of in-app watchdogs.

### Q4. What is `ApplicationExitInfo`, and what would you build with it?

An API from Android 11 (`ActivityManager.getHistoricalProcessExitReasons`) that tells the app why its previous processes died: crash, native crash (with tombstone on API 31+), ANR (with the system trace), low memory kill, excessive resource use, user stop, permission change and others, with the process importance at death, memory figures, a description and a 128-byte state summary the app set while running.

I build a collector that runs early on each start, reads new records since the last one reported, attaches the session ID from the state summary, and uploads them in the background. That gives me the deaths crash SDKs cannot see: foreground LMK kills by RAM tier (a memory problem users experience as crashes), Android 17 memory-limit kills (`REASON_OTHER` with "MemoryLimiter" in the description), ANR traces for receivers and services, and native crashes in third-party libraries.

### Q5. What are the Android vitals bad behaviour thresholds, and what happens if you exceed them?

The core vitals: user-perceived crash rate above 1.09% of daily active users overall, or 8% on a single phone model; user-perceived ANR rate above 0.47% overall or 8% per phone model; excessive partial wake locks in more than 5% of user sessions (sessions with more than 2 hours of non-exempt partial wake lock time in 24 hours), enforced since 1 March 2026. Wear OS has its own per-watch thresholds and a watch face battery metric.

Exceeding them can reduce the app's visibility in Play (recommendations, search) and can add a warning to the store listing for affected devices. Rates are 28-day averages from opted-in users, so a bad release shows up gradually and also recovers gradually after a fix, which is why you watch the daily trend during a rollout.

> [!SENIOR]
> Also mention the per-device threshold: an app can be healthy overall and over 8% on one popular low-end model, where it then loses visibility. That is why device-level cuts belong on the release dashboard.

### Q6. Crash-free users versus crash-free sessions versus Play's user-perceived crash rate: which do you use?

All three, for different questions. **Crash-free sessions** is sensitive to frequent short sessions and good for spotting regressions quickly. **Crash-free users** reflects how many people had a bad experience, and is closer to Play's metric. **User-perceived crash rate** is Play's per-daily-active-user rate over 28 days from system data, the one that affects store visibility.

I set the team's SLO on crash-free users from the crash SDK (fast, rich, per version), gate rollouts on it, and watch Play vitals as the external, authoritative check. When they diverge, the cause is usually crashes outside the SDK's view (startup, native, other processes) or the opted-in population.

### Q7. How do you make sure every release's crashes are deobfuscated?

The mapping and symbol upload is part of the release pipeline, not a developer's laptop: the release job builds the bundle with R8, uploads the mapping (the Crashlytics plugin or the vendor CLI) and native symbols, archives `mapping.txt` and unstripped libraries with the build artifacts, and fails if the upload fails. Play Console takes the mapping from the bundle automatically.

I also verify it: a smoke test build that throws a test crash in an internal track and checks that the backend shows a readable stack trace, run after plugin or AGP upgrades. Keeping `LineNumberTable` and a renamed `SourceFile` attribute keeps line numbers useful.

### Q8. What do you log in production, and what must you never log?

I log structured, info-level state transitions that explain a session (screen viewed, sync started and finished, payment step reached), warnings for recoverable problems, and errors that are reported as non-fatals. Debug logs never ship. Logs go through a facade that applies redaction and routes to sinks: crash SDK breadcrumbs, an on-device ring buffer uploaded on request, and occasionally a sampled remote sink.

Never: tokens, passwords, one-time codes, full card or account numbers, emails and phone numbers, precise location, message or search text, health data. Logcat is readable through bug reports and on rooted devices, and logs uploaded to vendors are covered by privacy law and your Data safety declaration.

### Q9. How do you design analytics events so they stay trustworthy?

Treat events as an API. A documented taxonomy with `object_action` names and consistent parameters, an owner per event, and a schema the backend validates. In code, typed events (a sealed hierarchy) so a typo cannot create a new event, emitted from ViewModels or use cases rather than scattered UI callbacks, behind an `Analytics` interface so tests can assert them with a fake sink. Consent is checked before anything leaves the device, and parameters never contain PII.

Keep product analytics separate from diagnostics: different retention, access and purposes. And add data quality monitoring: a sudden drop to zero for an event after a release is a bug in tracking, not a product change, and should alert.

### Q10. How do you measure performance in production rather than in the lab?

Start with free aggregate data: Play vitals startup (cold 5 s, warm 2 s, hot 1.5 s thresholds for "excessive"), slow (more than 16 ms) and frozen (more than 700 ms) frames. Then add your own metrics: time to initial display and time to full display (`reportFullyDrawn`) by device class, key flow timings, client-observed API latency and error rates, all as percentiles per release.

For deeper diagnosis, sample: `JankStats` with UI state on a percentage of sessions, OpenTelemetry or Firebase Performance traces that propagate a trace ID to the backend, and `ProfilingManager` system traces and heap dumps on real devices, with Android 16 triggers and the Android 17 anomaly trigger capturing data exactly when things go wrong. Every collector is sampled and rate-limited so observability does not cost battery.

### Q11. What would you put on an app health dashboard for a large app?

One view per release that answers "is the new version worse than the previous one at the same rollout stage?": crash-free users and ANR rate by version, top new issues, foreground exit reasons by RAM tier, TTID and TTFD percentiles, slow and frozen frames on top screens, client API error rate and latency for the main endpoints, completion of the critical funnels (login, checkout), and version adoption. Every panel can be cut by device model, OS version, country and network type.

The important design choices: compare like with like (same age, same rollout percentage), show minimum populations, put Play vitals beside SDK metrics, and link each panel to the runbook action it supports.

### Q12. A release is out at 10% and the crash rate doubles. What do you do?

First scope it: is the spike only in the new version (binary) or across versions (backend, config, a third-party service)? Which issue, devices, OS versions, countries? Then mitigate with the fastest lever:

- **Config or flag**: if the crash is in a feature behind a flag, turn it off; if the backend sends something the app cannot parse, fix or roll back the backend.
- **Binary**: halt the staged rollout in Play Console so no more users get it, then fix forward with a hotfix through the release process, with expedited review if needed. Users already on the bad version stay until they update; flexible or immediate in-app updates can push them for severe cases.

Then monitor recovery in both the SDK and vitals, communicate status, and write a blameless postmortem with the missing safeguard (a test, a flag, a gate).

> [!SENIOR]
> The senior addition is preparation: halt criteria agreed before the rollout starts, risky features behind flags by default, and kill switches read early enough to work even for startup crashes. The incident is decided before it happens.

### Q13. How do you handle low memory kills users perceive as crashes?

They do not appear in crash reports: the process is killed by the low memory killer, and the user sees the app restart, often losing state. Measure them with `ApplicationExitInfo` (`REASON_LOW_MEMORY` with foreground importance) and Play's user-perceived LMK rate (Android 12+). On Android 17, also memory-limit kills (description containing "MemoryLimiter").

Then reduce memory where it matters: bitmap sizing and caches, leaks (LeakCanary in debug, heap dumps from `ProfilingManager` in production), large in-memory lists, WebViews, and respond to `onTrimMemory`. Make the experience survivable: saved state and process death handling so an LMK costs a reload, not lost work.

### Q14. How do observability SDKs themselves hurt an app, and how do you control that?

Startup cost (several SDKs initialising synchronously in `Application.onCreate`), ANRs from SDK work on the main thread, battery and data from aggressive uploads, crashes in the SDKs themselves, privacy incidents (session replay recording sensitive screens, analytics capturing raw input), and conflicts between crash handlers.

Controls: a budget for startup time per SDK measured with Macrobenchmark, lazy or background initialisation through App Startup, sampling and Wi-Fi-only uploads for heavy data, masking configuration for replay and network capture, a review of every SDK's data collection against the Data safety form, wrapping vendors behind your own interfaces so they can be replaced, and consent gates.

### Q15. How would you set up on-call for a mobile team?

A rotation that covers release windows and business hours, with clear scope: the newest versions' health, client-side failures and mobile-specific levers (halting rollouts, flags, hotfixes). Backend on-call owns API incidents; the two escalate to each other with shared dashboards.

Alerts are few and actionable, each with a runbook: new issue in latest version above a user threshold, crash or ANR budget exceeded at the current rollout stage, funnel drops, a spike in a specific exit reason, client error spikes per endpoint. Paging at night is limited to what a mobile engineer can act on at night (halting a rollout, flipping a flag); everything else becomes a ticket.

Health of the rotation itself is measured: pages per week, false positive rate, time to mitigate, and postmortem actions completed.

### Q16. What changed recently in Android vitals and platform observability that a senior engineer should know?

The excessive partial wake lock metric became a core vital, with visibility impact from 1 March 2026 for apps where more than 5% of sessions exceed 2 hours of non-exempt wake locks. Play added memory usage and bitmap memory thresholds and a DEX optimisation check, with announced visibility impact from 15 February 2027. On the platform side, `ProfilingManager` (Android 15) gained triggers in Android 16 and an anomaly trigger in Android 17; Android 17 introduced per-device memory limits visible in `ApplicationExitInfo` descriptions, and `JobDebugInfo` APIs to debug JobScheduler jobs. Android Studio's App Quality Insights brings Crashlytics and vitals into the IDE, and Android Studio Panda adds a LeakCanary task to the profiler.

> [!SENIOR]
> Tie this to action: wake lock usage audited per library (many come from SDKs and WorkManager misuse), memory metrics added to the release dashboard before the 2027 deadline, and anomaly-triggered heap dumps wired into the upload pipeline.

### Q17. How do you balance observability with privacy and regulation?

Collect the minimum that answers real questions; prefer aggregates and pseudonymous IDs (a hashed or random installation ID, never an email or device identifier); redact at the logging facade; mask sensitive views in session replay; respect consent before initialising collection; set retention per data type; keep the Data safety form and privacy policy in sync with what SDKs actually send; and allow users to request deletion where law requires it. Diagnostics like crash reports can often rely on a different legal basis than marketing analytics, but they still must not contain personal content.

Review new SDKs and new events like code: what is collected, where it goes, who can access it.

### Q18. Design question: how would you build release gates driven by observability for an app with millions of users?

Automate the decisions you already make by hand. Staged rollout steps (for example 1%, 5%, 20%, 50%, 100% over several days) each have entry criteria: minimum exposure (users and hours on the new version), crash-free users for the new version within a small margin of the previous version at the same stage, ANR rate below a budget, no new top issue above a user count, startup p90 and key funnels not regressed beyond a tolerance. A job pulls metrics from the crash backend, the Play Developer Reporting API and analytics, posts a report to the release channel, and either advances the rollout through the Play Developer API or halts it and pages on-call.

Humans can override with a recorded reason. Gates and thresholds live in version control and are tuned after each release, and a gate that blocks too often without real problems is fixed rather than ignored.

> [!SENIOR]
> Point out the statistics: early stages have small populations, so compare rates with confidence intervals or minimum sample sizes, otherwise a single power user with a crash loop halts a release.

## Problem solving

### Problem 1: Crash-free users dropped from 99.8% to 99.1% after a release, and the top issue is unreadable

The top issue reads `java.lang.IllegalStateException at a.b.c.e(SourceFile)`, only on the new version, across many devices.

#### Solution

1. **Mitigate first**: halt the staged rollout so exposure stops growing. Check whether the code path is behind a flag; if so, turn it off and watch the issue's velocity.
2. **Make it readable**: the mapping was not uploaded. Find the build in CI artifacts, upload `mapping.txt` for that version and build ID (the Crashlytics backend re-processes new events; for older events, retrace locally with R8's `retrace` tool). If the mapping was not archived, download it from the App Bundle that was uploaded to Play (App bundle explorer), and rebuild from the exact commit only as a last resort and only if the build is reproducible; otherwise you rely on breadcrumbs and custom keys.
3. **Diagnose**: with the readable trace, combine breadcrumbs (last screens and actions), custom keys (feature flags, experiment bucket) and device distribution. An `IllegalStateException` new in this version often means a lifecycle assumption broke (a fragment transaction after state saving, a navigation call from a stale scope).
4. **Fix forward**: a hotfix with a regression test, through the release process with a fresh staged rollout.
5. **Prevent**: make mapping upload a required CI step that fails the release job, add a smoke test that verifies a deobfuscated test crash on the internal track after toolchain upgrades, and add a release gate that halts at 1% when crash-free users for the new version is clearly below the previous version.

Trade-off to discuss: halting a rollout delays other fixes in the same release; a flag-based mitigation, when available, keeps the release moving.

### Problem 2: Build an ANR and silent-death reporting pipeline for an app that supports API 26 and up

#### Solution

Two layers, because `ApplicationExitInfo` exists only from API 30:

```kotlin
class ExitPipeline(
    private val collector: ExitReasonCollector,   // from the code example above
    private val uploader: ReportUploader,
    private val sessionId: () -> String,
) {
    suspend fun onAppStart(currentScreen: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            collector.tagCurrentSession(sessionId(), currentScreen)
            val reports = collector.collectNew()
            val interesting = reports.filter { it.reason != ApplicationExitInfo.REASON_USER_REQUESTED }
            // Writes the reports to files, then starts a CoroutineWorker (unmetered preferred).
            if (interesting.isNotEmpty()) uploader.enqueue(interesting)
            collector.markReported(reports)
        }
        // Below API 30: rely on Play vitals for ANRs; no in-app watchdog in production.
    }
}

interface ReportUploader {
    suspend fun enqueue(reports: List<ExitReport>)
}
```

Design notes:

- **Correlation**: update the process state summary when the screen or session changes (cheap, 128 bytes), so each exit joins with analytics and logs for that session.
- **ANR traces**: upload the system trace text; group server-side by the top main-thread frames, but also extract lock-waiting patterns ("waiting to lock held by thread X") so blocking issues group by the holder.
- **Native tombstones** (API 31+): upload the protobuf and symbolicate server-side with the archived symbols.
- **LMK and memory-limit kills**: count, do not upload traces; chart foreground kills per thousand sessions by RAM tier and version; flag `description` containing "MemoryLimiter" separately on Android 17.
- **Dedup and volume**: store the last reported timestamp only after the reports are queued (a crash in between can send one twice, so deduplicate by session ID and timestamp on the server), cap uploads per day, and drop records older than a retention window.
- **Below API 30**: use Play vitals ANR clusters and the Developer Reporting API; an in-app watchdog causes false positives and is not worth shipping.

Complexity: one read of at most 16 records per launch on a background dispatcher; trace sizes can reach hundreds of kilobytes, which is why uploads are deferred to WorkManager.

### Problem 3: The app has crossed the excessive partial wake lock threshold

Play Console shows excessive wake locks in 7% of sessions; the threshold is 5%.

#### Solution

1. **Find the holders**: the vitals page attributes wake lock time to tags. Tags often belong to libraries rather than your own code (job tags that point to WorkManager or JobScheduler, location SDKs, media, analytics uploaders). Reproduce with `adb shell dumpsys power` and Battery Historian on a test device for a full day of typical use.
2. **Typical causes and fixes**:
   - A `PARTIAL_WAKE_LOCK` acquired without a timeout and released only on a code path that sometimes does not run: always `acquire(timeout)` and release in `finally`.
   - Long-running or retried WorkManager workers that never finish because of a blocking call: add timeouts, make workers cancellation-aware, and check `stopReason`.
   - Location or sensor listeners left registered in the background: tie them to lifecycle or a foreground service with a clear user-visible purpose.
   - Analytics or log uploaders that wake the device frequently: batch them into fewer runs with WorkManager constraints (unmetered, charging for heavy uploads). The worker's own wake lock counts towards the metric, so the saving comes from fewer and shorter runs.
   - A media or call feature legitimately holding wake locks: check it is exempt (system-held for user-visible audio) rather than an app wake lock.
3. **Verify** on the internal track with a day-long Battery Historian capture, then watch the 28-day vitals trend after rollout (it falls gradually), plus your own metric: wake lock duration per session from instrumentation in your wrapper around `PowerManager.WakeLock`.

```kotlin
inline fun <T> PowerManager.withPartialWakeLock(tag: String, timeoutMs: Long, block: () -> T): T {
    val lock = newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, tag).apply { setReferenceCounted(false) }
    lock.acquire(timeoutMs) // the timeout is the safety net if release is never reached
    try {
        return block()
    } finally {
        if (lock.isHeld) lock.release()
    }
}
```

Trade-off: removing a wake lock can let the CPU sleep in the middle of work, so something must still keep it awake. Moving the work to WorkManager makes the lock last only as long as the worker runs, but it does not make the time free: regular and expedited jobs still count towards the metric, and a foreground service holds no wake lock for you. The metric falls when the total awake time falls (shorter, batched, cancellable work) or when the work fits an exempt mechanism, such as a user-initiated data transfer job.

## Recap

- Two pipelines: in-process SDKs (rich context, miss early and silent deaths) and system data (Play vitals, `ApplicationExitInfo`); reconcile both rather than trusting one.
- Crash SDKs chain the default uncaught exception handler, write to disk, upload on the next launch; initialise early and never break the chain.
- R8 mappings and native symbols must be uploaded and archived for every release build, or that release's crashes stay unreadable.
- ANRs are decided by `system_server` (input 5 s, receivers 10 or 60 s, services 20 or 200 s); use `ApplicationExitInfo` traces on API 30+ and read every thread, not just main.
- `ApplicationExitInfo` reveals LMK, memory-limit ("MemoryLimiter" on Android 17), ANR and native deaths, with importance, memory and a 128-byte state summary for correlation.
- Core vitals thresholds: crash 1.09% overall and 8% per phone model, ANR 0.47% and 8%, excessive partial wake locks 5% of sessions (more than 2 hours in 24), enforced since 1 March 2026.
- Log structured, redacted, sampled events through a facade; debug logs never ship; analytics events are typed, owned, consented and validated.
- Production performance: vitals, TTID and TTFD percentiles, sampled traces with backend propagation, and `ProfilingManager` triggers (anomaly trigger in Android 17).
- Dashboards compare releases at the same rollout stage, cut by device, OS and country; alerts are few, actionable and linked to runbooks.
- Mobile incidents are mitigated with flags, rollout halts and hotfixes, not rollbacks; prepare those levers and halt criteria before every release.
