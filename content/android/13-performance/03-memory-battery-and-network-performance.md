---
title: Memory, Battery & Network Performance
summary: The resource side of performance on Android, covering memory budgets by device tier, Android 17 memory limits and trim signals as an engineering policy, when bitmap pools still pay, the battery cost model (wake locks, wake-ups, Doze, standby buckets, location and sensors), the excessive partial wake lock vital, network efficiency through batching, compression, caching and prefetch, and the real cost of background work.
level: senior
tags: [android, kotlin, performance, memory, battery, wake-locks, network, okhttp, workmanager, vitals]
checked: 2026-12-23
---

## Overview

Startup and jank are performance the user sees in seconds. Memory, battery and network are performance the user feels over a day: the app that is always restarting from scratch because the system killed it, the app at the top of the battery screen, the app that eats a data plan. These costs are invisible in a demo and decisive in reviews and retention.

They are also where Play has become stricter. User-perceived low memory kills are reported in Android vitals, Android 17 adds per-app memory limits, and excessive partial wake locks became a core vital with visibility consequences from 1 March 2026.

This topic takes the resource view:

- **Memory** as a performance budget per device tier, what happens when you exceed it, and when bitmap pooling still makes sense. The runtime section's garbage collection and memory leak topics own the GC internals, heap limits, the Android 17 limiter details and leak hunting.
- **Battery**: what actually costs energy, wake locks and the new vital, alarms and wake-ups, Doze and standby buckets in practice, location and sensors.
- **Network**: why the radio makes many small requests expensive, and how batching, compression, caching and prefetching reduce cost.
- **Background work**: the combined cost of a "harmless" periodic job, and how to design background behaviour a lead can defend.

Interviewers ask these questions to see whether you think in systems: "our app is killed in the background a lot, what do you do?", "Play flagged excessive wake locks, walk me through it", "design analytics so it does not drain the battery".

## How it works under the hood

### Memory as a performance metric

Running out of memory rarely looks like an `OutOfMemoryError`. It looks like this:

```mermaid
flowchart LR
  A["Large footprint"] --> B["More GC work and pauses"]
  A --> C["Higher kill priority in the background"]
  C --> D["Process killed by lmkd"]
  D --> E["Next open is a cold start"]
  D --> F["Lost in-memory state, restored or lost"]
  A --> G["Android 17 memory limiter"]
  G --> D
  B --> H["Jank during scroll and animation"]
```

The system keeps cached processes in memory so the user can switch back quickly. When memory runs low, the low memory killer daemon (lmkd) kills processes in order of importance, least important first, and size can tip the choice between similar ones. A large background footprint therefore turns warm starts into cold starts, and the user experiences "the app always starts over". Android vitals reports the **LMK rate**: the share of daily active users who had at least one user-perceived low memory kill, which means the app was the top foreground activity when it died (Android 12+). Kills of a cached process are not in it, so count those yourself from exit reasons (`ApplicationExitInfo`).

Android 17 adds a stricter ceiling per process, based on device RAM. Exceeding it kills the process without a stack trace; the exit reason and the local testing commands are covered in the garbage collection topic. The practical message for performance work: the footprint that matters is total (Java heap, native heap, graphics), measured on low-RAM devices, over long sessions.

### Setting a memory budget by device tier

A single budget for all devices fails both ends: generous enough for flagships, it is fatal on 3 GB devices; strict enough for those, it wastes flagships. A senior approach defines **tiers** and adapts.

| Signal | API | What it tells you |
| --- | --- | --- |
| Low-RAM device | `ActivityManager.isLowRamDevice()` | The device declared itself low-RAM (Android Go class); cut aggressively |
| Heap limit | `ActivityManager.memoryClass` | Per-app Java heap limit in MB, a proxy for the device class |
| Total RAM | `ActivityManager.MemoryInfo.totalMem` | Physical RAM for tiering |
| Current pressure | `MemoryInfo.availMem`, `MemoryInfo.lowMemory` | System-wide state right now |
| Trim signals | `onTrimMemory(TRIM_MEMORY_UI_HIDDEN)`, `onTrimMemory(TRIM_MEMORY_BACKGROUND)` | Your process should release memory now |

What changes per tier is product behaviour, not only cache sizes:

| Lever | Low tier | High tier |
| --- | --- | --- |
| Image memory cache | Small share of available memory, lower decode resolution, `RGB_565` where acceptable | Default (Coil uses about 20% of available memory) |
| Decode size | Downsample to view size strictly, cap large images | Allow higher density for zoomable images |
| Prefetch depth | Fewer pages and fewer images ahead | More |
| Video | Lower start bitrate, one player | Preload the next item |
| Features | Disable heavy decorative animations, live blur, offscreen rendering of tabs | Full experience |
| Back stack | Fewer retained screens and fragments, drop offscreen tab content | More retained |

The budget itself is a number per journey per tier, for example "feed scrolling for five minutes stays under X MB on the reference low-tier device", measured in CI with Macrobenchmark's memory metrics (RSS and heap) or by script with `dumpsys meminfo` (PSS), never mixing the two units, and watched in the field through the LMK rate and exit reasons.

### Trim signals as a policy, not a callback

Since Android 14 only two trim levels arrive: `TRIM_MEMORY_UI_HIDDEN` (all UI hidden) and `TRIM_MEMORY_BACKGROUND` (the process is in the background list). The performance question is what to release at each, and who owns it.

- **UI hidden**: release memory that only visible UI needs: image memory cache entries for screens, view pools, preloaded media buffers. Keep data caches; the user may return in seconds.
- **Background**: release everything that can be rebuilt cheaply: in-memory network caches, pooled buffers, precomputed layouts. A smaller cached process is less likely to be picked for a kill.

In a large app this works only if caches register themselves with a central policy (a `ComponentCallbacks2` that dispatches to registered caches), so a new cache cannot forget. The trade-off is warm resume cost: releasing too aggressively at UI hidden makes quick app switches slower.

### Bitmap pools: when they still pay

Before Android 8, bitmap pixels lived on the Java heap, so allocating and freeing large bitmaps caused GC pauses, and reusing pixel memory through `BitmapFactory.Options.inBitmap` was essential. Glide's `LruBitmapPool` comes from that era. Since Android 8, pixels live in native memory and are freed when the `Bitmap` object is collected, so Coil dropped bitmap pooling entirely and Glide's pool matters much less.

Pooling still pays when **the same sizes are decoded at high frequency**:

- Thumbnail strips and grids where every cell is the same size and the user scrolls fast.
- Map tiles, document pages, or frames decoded repeatedly at a fixed size.
- Camera and video frame processing (here the reuse is usually of `ImageReader` and `HardwareBuffer` buffers, not `Bitmap` objects).

Rules for `inBitmap`: the bitmap must be mutable, its allocation must be at least as large as the new image needs (`allocationByteCount` at least the new `width x height x bytesPerPixel`). Size and config need not match: the decoder reconfigures the bitmap. Hardware bitmaps cannot be reused, and `ImageDecoder` does not support `inBitmap`. A pool is a cache of memory you are not using: size it, and clear it on trim signals.

### The battery cost model

Energy is spent by components that are awake. The phone saves power by putting the CPU into deep sleep, the radios into idle and the screen off. Anything that keeps a component awake, or wakes it up, costs energy far beyond the work itself.

| Component | What wakes it | Main cost drivers | Main levers |
| --- | --- | --- | --- |
| CPU | Wake locks, alarms, jobs, push, sensors | Awake time, frequency, number of wake-ups | Batch, defer to maintenance windows, avoid wake locks |
| Cellular and Wi-Fi radio | Any network traffic | Number of transfers (each pays a ramp-up and a tail), bytes | Batch, compress, cache, prefetch on Wi-Fi |
| GNSS and location | Location requests | Priority, interval, duration | Lower priority, longer intervals, batching, geofences |
| Sensors | Registered listeners | Sampling rate, non-batched delivery | Batching with `maxReportLatencyUs`, unregister when not needed |
| Screen and GPU | Rendering | Animation, refresh rate, bright colours on OLED | Stop animations offscreen, avoid continuous redraws |

The pattern behind most battery complaints is not one expensive operation. It is **frequent small wake-ups**: an analytics flush every minute, a socket heartbeat every 30 seconds, a periodic sync that also fetches images. Each one wakes the CPU and the radio, and the radio then stays in a high-power state for a tail period after the transfer.

### Wake locks and the excessive partial wake lock vital

A partial wake lock (`PowerManager.PARTIAL_WAKE_LOCK`) keeps the CPU running after the screen turns off. It is the most direct way to drain a battery, which is why Play measures it.

How Android vitals defines it:

| Item | Definition |
| --- | --- |
| Excessive session | All partial wake locks held in the background (or while running a foreground service) add up to 2 hours or more in a 24-hour period |
| Bad behaviour threshold | More than 5% of the app's sessions are excessive over 28 days |
| Status | Core vital since November 2025 |
| Consequence | From 1 March 2026, apps over the threshold may be excluded from prominent discovery surfaces, and the store listing may show a warning that the app may drain battery faster |
| Exempt | Wake locks the system holds for user-visible, hard-to-optimise work: audio playback, location, and JobScheduler's **user-initiated** jobs (user-initiated data transfer). Wake locks of regular and expedited jobs, WorkManager's included, are attributed to your app and count |

Two related metrics show up in the same area of vitals: **stuck background wake locks** (a partial wake lock held for over an hour in the background) and **excessive wake-ups** (sessions with more than 10 `AlarmManager` wake-ups per hour).

Engineering rules that follow:

- Prefer APIs that manage wake locks for you: WorkManager or JobScheduler for deferrable work, a typed foreground service for user-visible long work, Media3 for playback. They hold the wake lock only while the work runs and release it for you; a worker that hangs still counts against you.
- If you must hold one, give it a descriptive tag (`"app:upload"`), acquire it **with a timeout**, release it in `finally`, and never hold it across an unbounded wait such as a network call without a timeout.
- Library wake locks count against you. The wake lock names table in vitals shows tags from SDKs too; one misbehaving SDK can put the app over the threshold.
- Investigate any tag whose P90 or P99 duration is long (Google's guidance points at those above 60 minutes).

### Doze, standby buckets and the maintenance window

Doze and App Standby Buckets are explained in the WorkManager topic. The performance consequences are what matter here:

- In Doze, the system groups background work into **maintenance windows**. Work that respects them (jobs, WorkManager) is cheap because many apps share one wake-up and one radio session. Work that fights them (exact alarms that wake the device, high-priority push used for non-urgent data) costs more and is rate limited.
- The bucket an app is in depends on how users use it. An app in the Rare or Restricted bucket gets very little background time; no amount of scheduling code changes that. Design so the app is correct when background work runs late: sync on open, show cached data with freshness, use push for what is genuinely urgent.
- High-priority FCM messages can wake an app in Doze, but they are meant for user-visible notifications. Sending high-priority messages that do not result in a notification can get them deprioritised.

### Location and sensors

Location is often the most expensive thing an app does. The fused location provider's request parameters are the levers:

| Parameter | Effect on cost |
| --- | --- |
| Priority (`PRIORITY_HIGH_ACCURACY`, `PRIORITY_BALANCED_POWER_ACCURACY`, `PRIORITY_LOW_POWER`, `PRIORITY_PASSIVE`) | High accuracy uses GNSS; balanced uses mostly Wi-Fi and cell; passive only receives locations other apps requested |
| Interval and minimum update interval | Fewer fixes, less work |
| `setMaxUpdateDelayMillis` (batching) | Locations are collected and delivered in batches, so the app wakes less often |
| Minimum distance | Fewer callbacks when stationary |
| Geofences | The system watches regions efficiently instead of the app polling |

Sensors have the same idea: `SensorManager.registerListener` with a `maxReportLatencyUs` lets the sensor hub buffer events in hardware and deliver them in batches, so the application processor can stay asleep.

### The radio and why many small requests are expensive

A cellular modem is idle most of the time. Sending one byte ramps it up to a high-power connected state, and after the transfer it stays there for a tail period before stepping down, because reconnecting is slow. The exact timings depend on the network and the device, but the shape is consistent:

```mermaid
stateDiagram-v2
  state "Idle, low power" as Idle
  state "Ramp-up and connect" as Ramp
  state "High power, transferring" as Active
  state "Tail, still high power" as Tail
  Idle --> Ramp: any request
  Ramp --> Active
  Active --> Tail: transfer done
  Tail --> Active: another request soon
  Tail --> Idle: inactivity timer expires
```

Consequences:

- **Ten requests a minute apart cost close to ten times the radio energy of the same ten requests sent together**, because each pays the ramp-up and the tail.
- **Small payloads are not cheap** if they are frequent: a heartbeat every 30 seconds keeps the radio out of idle.
- **Piggyback**: if the radio is already active (the user is loading the feed), that is the cheapest moment to flush analytics or prefetch.

### Network efficiency levers

| Lever | What it saves | How on Android |
| --- | --- | --- |
| Batching and deferral | Radio wake-ups | Queue writes locally, flush on size or time, at app background, or in WorkManager with constraints |
| Prefetching | Latency now, energy overall if timed well | Prefetch when on unmetered networks or charging, or while the radio is already active; cap the amount |
| HTTP caching and conditional requests | Bytes and latency | OkHttp `Cache`, `Cache-Control` from the server, ETags (covered in the API layer topic) |
| Response compression | Bytes | gzip is transparent in OkHttp; Brotli via `okhttp-brotli`'s `BrotliInterceptor` if the server supports it |
| Request compression | Upload bytes | gzip request bodies for batched uploads, if the server accepts `Content-Encoding: gzip` |
| Payload design | Bytes and parse time | Field selection, pagination, binary formats such as protobuf for large or chatty APIs |
| Right-sized media | Bytes, decode time, memory | Ask the CDN for the display size and a modern format (WebP or AVIF) |
| Connection reuse | Handshakes, latency, energy | One shared `OkHttpClient`, HTTP/2 multiplexing, keep-alive |
| Push instead of polling | Wake-ups | FCM for server-initiated changes, sync on receipt |
| Respect user settings | Data plans | Check metered state and Data Saver (`ConnectivityManager.getRestrictBackgroundStatus()`) before background prefetch |

### The real cost of background work

Every background job pays a fixed cost before it does anything useful: waking the CPU, starting or resuming the process (possibly a cold start with `Application.onCreate`), and usually waking the radio. A periodic job that "only takes 200 ms" can cost more than its work suggests if it also triggers a process cold start and a radio session.

Design rules for a lead:

- **Consolidate** periodic work into as few jobs as possible, each with constraints (network, charging, idle where acceptable).
- **Make work incremental**: sync deltas, not full snapshots.
- **Prefer event-driven** work (push, content observers, user action) to polling.
- **Keep `Application.onCreate` cheap**, because background processes run it too, and a heavy one multiplies the cost of every job and push.
- **Expedited work and foreground services are for user-initiated, time-sensitive work**, not for making background sync faster.

## Code examples

### A device tier policy that the whole app reads

```kotlin
import android.app.ActivityManager
import android.content.Context

enum class DeviceTier { LOW, MID, HIGH }

data class ResourcePolicy(
    val tier: DeviceTier,
    val imageMemoryCacheFraction: Double, // share of available memory for decoded images
    val prefetchPages: Int,
    val preloadNextVideo: Boolean,
    val decorativeAnimations: Boolean,
)

object ResourcePolicies {
    private const val GB = 1024L * 1024 * 1024

    // Computed once; cheap system calls, safe to run off the main thread at startup.
    fun from(context: Context): ResourcePolicy {
        val am = context.getSystemService(ActivityManager::class.java)
        val info = ActivityManager.MemoryInfo().also(am::getMemoryInfo)

        val tier = when {
            am.isLowRamDevice || info.totalMem < 3 * GB -> DeviceTier.LOW
            info.totalMem < 6 * GB || am.memoryClass < 256 -> DeviceTier.MID
            else -> DeviceTier.HIGH
        }
        // The thresholds are product decisions: tune them with field data per tier.
        return when (tier) {
            DeviceTier.LOW -> ResourcePolicy(tier, 0.10, prefetchPages = 1, preloadNextVideo = false, decorativeAnimations = false)
            DeviceTier.MID -> ResourcePolicy(tier, 0.15, prefetchPages = 2, preloadNextVideo = true, decorativeAnimations = true)
            DeviceTier.HIGH -> ResourcePolicy(tier, 0.20, prefetchPages = 3, preloadNextVideo = true, decorativeAnimations = true)
        }
    }
}
```

The policy is injected wherever a decision depends on device capability, so the image loader, the paging prefetch distance and the video preloader all agree, and tier thresholds can be tuned from one place (or remote config) when field data says so.

### A size-keyed bitmap pool for a fixed-size thumbnail grid

```kotlin
import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.util.ArrayDeque

// Only worth it when many decodes share one size, for example 256x256 thumbnails
// decoded continuously while the user flings a gallery.
class ThumbnailBitmapPool(
    private val width: Int,
    private val height: Int,
    private val maxPooled: Int,
) : ComponentCallbacks2 {

    private val free = ArrayDeque<Bitmap>()

    @Synchronized
    fun obtain(): Bitmap? = free.pollFirst()

    @Synchronized
    fun recycle(bitmap: Bitmap) {
        // inBitmap needs a mutable, non-hardware bitmap that is large enough;
        // this pool keeps one exact size so every entry fits.
        val reusable = bitmap.isMutable &&
            bitmap.config != Bitmap.Config.HARDWARE &&
            bitmap.width == width && bitmap.height == height
        if (reusable && free.size < maxPooled) free.addFirst(bitmap)
    }

    // Decode into pooled memory when possible; fall back to a fresh allocation.
    fun decode(bytes: ByteArray, sampleSize: Int): Bitmap? {
        val options = BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inMutable = true
            inPreferredConfig = Bitmap.Config.ARGB_8888
            inBitmap = obtain()
        }
        return try {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        } catch (e: IllegalArgumentException) {
            // The pooled bitmap did not fit (unexpected source size): decode without it.
            options.inBitmap = null
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        }
    }

    @Synchronized
    override fun onTrimMemory(level: Int) {
        // UI hidden or background: the pool is pure overhead now.
        if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) free.clear()
    }

    override fun onConfigurationChanged(newConfig: Configuration) = Unit

    @Deprecated("Deprecated in Java")
    override fun onLowMemory() = synchronized(this) { free.clear() }
}
```

Register it with `context.registerComponentCallbacks(pool)` and verify the benefit with a trace: fewer allocations and GC slices during a fling. If the trace does not change, delete the pool; it is memory held for nothing.

### A wake lock done properly, and the better alternative

```kotlin
import android.content.Context
import android.os.PowerManager
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeout

// If you truly need one (rare): descriptive tag, timeout, release in finally.
suspend fun <T> withPartialWakeLock(
    context: Context,
    tag: String, // "app:component", visible in vitals' wake lock names table
    timeoutMs: Long,
    block: suspend () -> T,
): T {
    val pm = context.getSystemService(PowerManager::class.java)
    val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, tag).apply {
        setReferenceCounted(false)
        acquire(timeoutMs) // the system releases it even if we never reach finally
    }
    return try {
        withTimeout(timeoutMs) { block() } // never hold a lock across an unbounded wait
    } finally {
        if (lock.isHeld) lock.release()
    }
}

// Usually better: let WorkManager run it. The job's wake lock is held only while the
// worker runs, work is batched into maintenance windows, and retries are handled.
class UploadLogsWorker(context: Context, params: WorkerParameters) :
    CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = try {
        LogUploader.uploadPending()
        Result.success()
    } catch (e: CancellationException) {
        throw e // stopped by the system: not a failure
    } catch (e: Exception) {
        Result.retry()
    }
}

fun scheduleLogUpload(context: Context) {
    val request = OneTimeWorkRequestBuilder<UploadLogsWorker>()
        .setConstraints(
            Constraints.Builder()
                .setRequiredNetworkType(NetworkType.UNMETERED)
                .setRequiresBatteryNotLow(true)
                .build(),
        )
        .setInitialDelay(15, TimeUnit.MINUTES)
        .build()
    WorkManager.getInstance(context).enqueue(request)
}

object LogUploader { suspend fun uploadPending() { /* send batched logs */ } }
```

### Batching analytics: fewer wake-ups, fewer bytes

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

interface EventStore {
    suspend fun append(event: String)
    suspend fun peek(max: Int): List<Pair<Long, String>> // local id to serialised event
    suspend fun delete(ids: List<Long>)
    suspend fun count(): Int
}

interface EventApi {
    // True when the server has stored the batch, false on any failure, offline included.
    // It must not throw: an exception would escape track()'s launch and crash the app.
    suspend fun sendBatch(gzippedNdjson: ByteArray): Boolean
}

class BatchedAnalytics(
    private val store: EventStore, // Room or a file: events survive process death
    private val api: EventApi,
    private val scope: CoroutineScope,
    private val flushThreshold: Int = 50,
) {
    private val flushMutex = Mutex()

    fun track(event: String) {
        scope.launch(Dispatchers.IO) {
            store.append(event)
            // Flush early once per flushThreshold events, not on every event past it, or an
            // offline app would wake the radio each time. Otherwise wait for a cheap moment.
            if (store.count() % flushThreshold == 0) flush()
        }
    }

    // Call when the radio is likely already up (after a feed load), when the app goes
    // to the background, and from a constrained WorkManager job as a safety net.
    suspend fun flush() = flushMutex.withLock {
        while (true) {
            val batch = store.peek(max = 500)
            if (batch.isEmpty()) return@withLock
            val body = gzip(batch.joinToString("\n") { it.second }.encodeToByteArray())
            if (!api.sendBatch(body)) return@withLock // retry later, keep events
            store.delete(batch.map { it.first })
        }
    }

    private suspend fun gzip(bytes: ByteArray): ByteArray = withContext(Dispatchers.Default) {
        val out = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(out).use { it.write(bytes) }
        out.toByteArray()
    }
}
```

The design choices to explain: events are persisted before sending, so a kill does not lose them; flushes happen at moments when the radio is likely already active; one compressed batch replaces hundreds of tiny requests; and a constrained background job delivers the rest eventually without a timer that wakes the device. Delivery is at least once (a timeout can hide a stored batch), so each event carries a unique id the server deduplicates on.

### An OkHttp client that saves bytes and measures them

```kotlin
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import okhttp3.Cache
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient
import okhttp3.brotli.BrotliInterceptor

// Attributes bytes to a logical endpoint so you can see which feature costs data.
class ByteAccounting : EventListener() {
    val received = ConcurrentHashMap<String, AtomicLong>()
    val sent = ConcurrentHashMap<String, AtomicLong>()

    private fun key(call: Call): String = call.request().url.encodedPath
        .replace(Regex("/\\d+"), "/{id}") // collapse ids so the map stays small

    override fun responseBodyEnd(call: Call, byteCount: Long) {
        received.getOrPut(key(call)) { AtomicLong() }.addAndGet(byteCount)
    }

    override fun requestBodyEnd(call: Call, byteCount: Long) {
        sent.getOrPut(key(call)) { AtomicLong() }.addAndGet(byteCount)
    }
}

fun buildHttpClient(cacheDir: File, accounting: ByteAccounting): OkHttpClient =
    OkHttpClient.Builder()
        // A disk cache makes Cache-Control and ETag revalidation work: 304s instead of bodies.
        .cache(Cache(File(cacheDir, "http"), maxSize = 50L * 1024 * 1024))
        // Advertises br and decodes it; gzip is already handled transparently.
        .addInterceptor(BrotliInterceptor)
        .eventListener(accounting)
        .build()
// Build this once per process and share it: one connection pool, HTTP/2 multiplexing,
// fewer TLS handshakes, fewer radio-active seconds.
```

Note that `responseBodyEnd` counts body bytes as they come off the network, **before** gzip or Brotli is undone, and it does not fire for responses served from the cache. That is what the user's data plan pays for, minus headers and TLS. For the decoded size, which matters for parsing and memory, measure in an application interceptor or the parser. To include all overhead, tag sockets with `TrafficStats.setThreadStatsTag` and read the system's network statistics.

### Location and sensors that let the device sleep

```kotlin
import android.annotation.SuppressLint
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Looper
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.util.concurrent.TimeUnit

// A fitness log that only needs a track, not live updates on screen.
@SuppressLint("MissingPermission") // permission checked by the caller
fun startBatchedTracking(context: Context, callback: LocationCallback) {
    val request = LocationRequest.Builder(
        Priority.PRIORITY_BALANCED_POWER_ACCURACY,
        TimeUnit.SECONDS.toMillis(30), // desired interval
    )
        .setMinUpdateIntervalMillis(TimeUnit.SECONDS.toMillis(15))
        .setMinUpdateDistanceMeters(20f)
        // Deliver up to 5 minutes of locations at once: the app wakes far less often.
        .setMaxUpdateDelayMillis(TimeUnit.MINUTES.toMillis(5))
        .build()

    LocationServices.getFusedLocationProviderClient(context)
        .requestLocationUpdates(request, callback, Looper.getMainLooper())
}

// Step counting: let the sensor hub buffer events for up to a minute.
fun registerBatchedStepCounter(context: Context, listener: SensorEventListener): Boolean {
    val sm = context.getSystemService(SensorManager::class.java)
    val sensor = sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) ?: return false
    return sm.registerListener(
        listener,
        sensor,
        SensorManager.SENSOR_DELAY_NORMAL,
        TimeUnit.SECONDS.toMicros(60).toInt(), // maxReportLatencyUs: batching in hardware
    )
}
```

A ride-hailing driver app needs high accuracy and low latency while on a trip, inside a location foreground service; the same app should drop to balanced priority and long intervals while the driver is offline. Location cost is a product decision per state, not a constant.

### Measuring power and memory in a benchmark

```kotlin
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.ExperimentalMetricApi
import androidx.benchmark.macro.MemoryUsageMetric
import androidx.benchmark.macro.PowerMetric
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalMetricApi::class)
class FeedResourceBenchmark {

    @get:Rule
    val rule = MacrobenchmarkRule()

    @Test
    fun feedScrollFiveMinutes() = rule.measureRepeated(
        packageName = "com.example.app",
        metrics = listOf(
            // Peak memory over the journey (heap, RSS and related counters).
            MemoryUsageMetric(MemoryUsageMetric.Mode.Max),
            // Energy per subsystem; needs a device with on-device power rails.
            PowerMetric(PowerMetric.Energy()),
        ),
        compilationMode = CompilationMode.Partial(),
        startupMode = StartupMode.COLD,
        iterations = 3,
    ) {
        startActivityAndWait()
        val list = device.findObject(By.res("feed_list"))
        val end = System.currentTimeMillis() + 5 * 60_000
        while (System.currentTimeMillis() < end) {
            list.fling(Direction.DOWN)
            device.waitForIdle()
        }
    }
}
```

The Benchmarking & Profiling Tools topic covers turning this into a CI gate. `PowerMetric` measures the whole device, not your app alone, and power numbers are only meaningful on the same device model, so treat them as comparisons between builds, not absolutes.

## Pitfalls and interview traps

> [!TRAP]
> **"Memory is fine, we have no OutOfMemoryError crashes."** Most memory problems never crash. They show up as background kills (more cold starts, lost state), GC-induced jank, and on Android 17 as limiter kills with no stack trace. Look at the LMK rate in vitals (foreground kills) and at exit reasons (all kills), not just the crash rate.

> [!TRAP]
> **"We should add a bitmap pool for performance."** Since Android 8 pixels live in native memory and are freed with the `Bitmap`, which is why Coil has no pool. A pool helps only for high-frequency decodes of the same size; elsewhere it is memory held for nothing. Prove it with a trace before and after.

> [!TRAP]
> **"WorkManager uses wake locks too, so it is no better than holding our own."** A job's wake lock does count towards your app in vitals (only user-initiated jobs are exempt), so a worker that hangs is a problem too. But it is released when the worker ends or the system stops it, and jobs are batched into maintenance windows with other apps, so the CPU and radio wake once for many. A wake lock you acquire yourself inside a worker adds nothing and can outlive it.

> [!TRAP]
> **Using high-priority FCM messages for silent background sync.** High priority is meant for messages that lead to a user-visible notification. Using it to bypass Doze for data refresh wastes battery and can get the app's messages deprioritised. Use normal priority for data, and high priority only for what the user must see now.

> [!TRAP]
> **Counting bytes but not requests.** A redesign that halves payload size but doubles the number of requests can increase battery use, because the radio's ramp-up and tail dominate small transfers. Measure the number of radio sessions as well as bytes.

> [!TRAP]
> **Prefetching aggressively everywhere.** Prefetch trades bytes and energy now for latency later. Done on a metered connection, with Data Saver on, or for content the user rarely opens, it is waste. Prefetch on unmetered networks, while the radio is already active, and within a budget.

> [!WARNING]
> A wake lock acquired without a timeout and released only on a success path stays held when an exception or a cancelled coroutine skips the release. In the field that becomes a stuck wake lock and, summed across sessions, an excessive wake lock vital. Always acquire with a timeout and release in `finally`.

> [!WARNING]
> A third-party SDK that holds wake locks or polls the network counts against your app's vitals. Review the wake lock names table and network attribution after adding any SDK, and gate SDKs behind remote flags so they can be turned off without a release.

## Interview questions

### Q1. Why is memory a performance problem even when the app never crashes with OutOfMemoryError?

Because the system responds to memory pressure long before an OOM. A large footprint means more GC work and pauses during interaction, which shows as jank. In the background, lmkd kills by importance, and size can tip the choice, so a large app tends to go sooner: the next open is a cold start and in-memory state is lost. Android 17 adds a per-process limit that kills an app with no stack trace when it exceeds a RAM-based ceiling.

So I watch the LMK rate in Android vitals, which covers kills in the foreground, and exit reasons, which cover the rest, alongside the crash rate, and set memory budgets on low-tier devices for long sessions.

### Q2. How do you set a memory budget for an app with a wide device range?

By tier. I classify devices at startup from `isLowRamDevice`, total RAM and `memoryClass`, then derive a policy: image cache fraction, decode resolution, prefetch depth, video preloading and decorative features. The budget is a number per journey per tier, for example peak RSS during a five-minute feed scroll on the reference low-tier device, measured with Macrobenchmark's memory metric in CI and tracked in the field through LMK rate and exit reasons by tier.

> [!SENIOR]
> The senior point is that tiering changes product behaviour, not just cache sizes, so it needs product agreement. "Low tier gets no autoplay and fewer animations" is a product decision with a clear performance reason.

### Q3. What should an app do on `onTrimMemory` today?

Only two levels arrive since Android 14: `TRIM_MEMORY_UI_HIDDEN` and `TRIM_MEMORY_BACKGROUND`. At UI hidden, release memory only visible UI needs: screen image caches, view pools, media buffers; keep data caches because the user may come back in seconds. At background, release everything that can be rebuilt cheaply, because a smaller process is less likely to be killed. In a large app, caches register with a central `ComponentCallbacks2` dispatcher so none forgets to respond.

### Q4. Are bitmap pools still relevant?

Much less than before Android 8, when pixels lived on the Java heap and every large allocation stressed the GC. Since then pixels are native and freed with the `Bitmap` object, so Coil has no pool and Glide's pool matters less. Pools still help when you decode many images of the same size at high frequency, such as a fast-scrolling thumbnail grid or map tiles. `inBitmap` needs a mutable, non-hardware bitmap whose allocation is at least as large as the new image; `ImageDecoder` does not support it. I only add one when a trace shows allocation and GC during the hot path, and I clear it on trim signals.

### Q5. What actually drains battery in a typical app?

Keeping components awake and waking them often. The CPU kept awake by wake locks, alarms, jobs and push; the cellular radio, which pays a ramp-up and a tail for every transfer; GNSS for location; sensors without batching; and rendering, especially continuous animations. The typical culprit is not one heavy operation but frequent small wake-ups: a heartbeat every 30 seconds, analytics flushed every minute, polling.

### Q6. What is the excessive partial wake lock vital?

A session is excessive when the app's partial wake locks held in the background or during a foreground service add up to 2 hours or more in 24 hours. If more than 5% of sessions over 28 days are excessive, the app crosses the bad behaviour threshold. It became a core vital in November 2025, and from 1 March 2026 apps over it may be excluded from prominent Play discovery surfaces and may get a battery warning on the store listing. Wake locks for audio, location and user-initiated jobs are exempt; those of ordinary WorkManager jobs count. Vitals shows a table of wake lock tags with durations, which is where investigation starts.

### Q7. Play flags excessive wake locks. Walk me through the investigation.

1. Open the wake lock names table in vitals and sort by total and P90 or P99 duration. Tags tell me the owner: my code, a worker (`*job*...SystemJobService`) or an SDK.
2. For my own tags, find the acquire sites and check for a missing timeout, a release only on the success path, or a hold across a network call without a timeout. For worker tags, look for work that hangs or runs until the system stops it (`getStopReason()`).
3. For SDK tags, check the SDK version and configuration, and use a remote flag to disable it if needed.
4. Reproduce with `adb shell dumpsys power` and a Perfetto trace that records wake locks, on a device left in the background.
5. Replace manual wake locks with WorkManager, a typed foreground service, or Media3 where appropriate.
6. Watch the metric per version through the staged rollout.

### Q8. When is it legitimate to hold a partial wake lock yourself?

Rarely, and briefly. For example, finishing writing a file after the user pressed save and the screen turned off, bounded by a timeout. Long work should use WorkManager (deferrable) or a foreground service with the right type (user-visible and ongoing), and media playback should use Media3, which manages its own wake and Wi-Fi locks. If I do hold one: a descriptive tag, `acquire(timeout)`, release in `finally`, and no unbounded waits inside it.

### Q9. How do Doze and App Standby Buckets affect performance design?

They batch background work into maintenance windows and limit how much background time an app gets based on how users use it. Work that cooperates (jobs with constraints) is cheap because it shares wake-ups with other apps. Work that fights the system (exact alarms, high-priority push for data) costs more and gets rate limited.

The design consequence: the app must be correct when background work runs late or not at all. Sync on open, show cached data with a freshness indicator, use push for genuinely urgent events. An app in the Rare bucket gets little background time, and no scheduling code changes that.

### Q10. What is an excessive wake-up, and how do you avoid them?

Android vitals flags sessions with more than 10 `AlarmManager` wake-ups per hour. Each `*_WAKEUP` alarm brings the device out of sleep. Avoid them by using WorkManager for periodic work, using inexact or windowed alarms (`setWindow`) so the system can batch, using non-wakeup alarm types when the work can wait until the device is awake anyway, and reserving exact alarms for user-facing features such as alarm clocks and calendar reminders, which also require the exact alarm permission.

### Q11. Why are many small network requests more expensive than a few large ones?

Because of the radio state machine. Any transfer moves the modem from idle to a high-power connected state, and after the transfer it stays in that state for a tail period before stepping down. A request every minute pays the ramp-up and the tail every minute, so the energy is dominated by the number of radio sessions, not bytes. Batching ten requests into one session costs much less than ten separate sessions, even if the bytes are the same.

> [!SENIOR]
> In practice I combine batching with piggybacking: flush queued uploads right after a user-initiated request, when the radio is already active, and let a constrained background job catch anything left.

### Q12. How would you reduce an app's data usage?

Measure first: attribute bytes per endpoint with an OkHttp `EventListener` and compare with the Network Inspector. Then, in rough order of impact:

- Right-size images: request the display size and WebP or AVIF from the CDN. Images are usually most of the bytes.
- Cache properly: an OkHttp disk cache with correct `Cache-Control` and ETags, so unchanged data costs a 304.
- Compress: gzip is automatic for responses; add Brotli if the server supports it; gzip batched upload bodies.
- Trim payloads: field selection, pagination, deltas instead of full snapshots.
- Respect metered networks and Data Saver: no background prefetch of large content on metered connections.

### Q13. How do you design prefetching so it helps and does not waste?

Decide what, when and how much. What: content with a high probability of being opened next (the next page of the feed, the first few items' images), not everything. When: while the radio is already active, on unmetered networks, or when charging for bulk content. How much: a budget per tier and per network type, with cancellation when the user leaves. Then measure the hit rate: prefetched items that were actually used. A low hit rate means the prefetch costs more than it saves.

### Q14. What is the hidden cost of a periodic background job?

Before its own work, a job may wake the CPU, start the process (a cold start, including `Application.onCreate`), and wake the radio. A "200 ms" job that triggers a cold start of a heavy app and a network session costs far more than 200 ms of CPU. The fixes: consolidate periodic work into few jobs with constraints, keep `Application.onCreate` cheap for background starts, make work incremental, and prefer push-triggered work to polling.

### Q15. How do you make location tracking cheaper?

Match the request to the product need: balanced or low-power priority unless the feature truly needs GNSS accuracy; the longest acceptable interval and a minimum distance; batching with `setMaxUpdateDelayMillis` when updates do not need to reach the UI immediately; geofences instead of polling for "arrived at" features; and switching parameters by app state, for example high accuracy during an active trip and low power otherwise. Remove updates promptly when the feature is not active.

### Q16. How do you measure battery impact before release?

Locally, the Android Studio Power Profiler on devices with on-device power rails shows device-wide energy by subsystem for a journey. Macrobenchmark's `PowerMetric` gives repeatable energy numbers per subsystem on such devices, which I compare between builds on the same model. Perfetto traces with power rails and wake lock tracks show what kept the device awake. `adb shell dumpsys batterystats` gives per-app wake lock, job and alarm counts over a period. In the field, Android vitals' wake lock and wake-up metrics are the external view.

### Q17. The app is killed in the background often and users complain they lose their place. How do you approach it?

Two tracks. Reduce the kill rate: measure background footprint by tier, release memory at `TRIM_MEMORY_UI_HIDDEN` and `TRIM_MEMORY_BACKGROUND`, check for leaks and native growth (images, media), and look at exit reasons for low memory and, on Android 17, limiter kills. Make kills harmless: save navigation and screen state with `SavedStateHandle` and saved state, persist drafts, and restore the user's place on recreation, so a kill costs a cold start that lands in the same place instead of starting over.

> [!SENIOR]
> I would set a target per tier on the share of sessions that end in a background low memory kill, counted from exit reasons (vitals' LMK rate covers only the foreground), and show the before and after in the release dashboard, because "users lose their place" is a product complaint and the fix needs to be visible to product, not just in a trace.

### Q18. How would you set up governance for resource usage across many teams and SDKs?

- **Budgets** per tier for memory, and limits on background work (number of periodic jobs, wake lock policy) written into the architecture guidelines.
- **Attribution**: wake lock tags and network accounting per module, trace sections for background work, so every cost has an owner.
- **Gates**: memory and power Macrobenchmarks on reference devices for key journeys, run nightly; lint rules against raw wake locks and exact alarms outside approved modules.
- **SDK intake review**: what it initialises, what it schedules, wake locks and network behaviour, with a remote kill switch.
- **Field dashboards**: LMK rate, excessive wake lock and wake-up metrics, data usage per endpoint, per version, reviewed in the release train.

## Problem solving

### Problem 1: An excessive wake lock alert

Vitals shows 7.2% of sessions as excessive over 28 days. The wake lock names table shows three tags: `*job*/com.example/androidx.work.impl.background.systemjob.SystemJobService` with a P90 of 4 minutes, `app:socket` with a P90 of 95 minutes, and `sdk:geo` with a P90 of 70 minutes. The `app:socket` lock comes from this code, which keeps a chat socket alive in the background:

```kotlin
class SocketKeeper(private val pm: PowerManager, private val socket: ChatSocket) {
    private val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "app:socket")

    fun onAppBackground() {
        lock.acquire()
        socket.keepAlive(intervalSeconds = 30)
    }

    fun onAppForeground() {
        socket.stopKeepAlive()
        lock.release()
    }
}
```

Explain the numbers and propose a fix.

#### Solution

The WorkManager job tag does count towards the metric (only user-initiated jobs are exempt), but at a P90 of 4 minutes it contributes little. The problem is the other two.

`app:socket` is acquired without a timeout when the app goes to the background and released only when it returns to the foreground. If the user does not come back for hours, the CPU is kept awake for hours, and the 30-second keep-alive keeps the radio active too. If `stopKeepAlive()` throws, or the background callback runs twice (the lock is reference counted by default), the lock stays held until the process dies, which is when the system frees it. That alone can put a large share of sessions over 2 hours.

The fix is architectural, not a timeout:

1. **Do not keep a socket alive in the background.** Close it when the app goes to the background. Use FCM for incoming messages while in the background: the server sends a push (high priority only when it produces a visible notification), and the app syncs on receipt or on open.
2. **Reconnect on foreground** and fetch missed messages with a delta sync.
3. **For the SDK's `sdk:geo` lock**: check whether the location SDK is configured for continuous background updates the product does not need. Switch to geofences or balanced priority with batching, or disable it behind a remote flag until the vendor fixes it.

```kotlin
class ChatConnectionPolicy(private val socket: ChatSocket, private val sync: MessageSync) {
    fun onAppForeground() {
        socket.connect()
        sync.catchUpAsync() // delta since last seen id
    }

    fun onAppBackground() {
        socket.disconnect() // no wake lock, no heartbeat, push covers background delivery
    }
}

interface ChatSocket { fun connect(); fun disconnect() }
interface MessageSync { fun catchUpAsync() }
```

Expected effect: `app:socket` disappears from the table; with the SDK fixed, the excessive session rate should fall well under 5%. Watch it per version during the staged rollout.

### Problem 2: Size the image memory cache for three tiers

An app's feed shows full-width images (1080 px wide, 16:9 aspect ratio, ARGB_8888) and small avatars. The low tier has a 192 MB heap limit and about 2.5 GB RAM; the high tier has 512 MB and 12 GB. How do you size the decoded image cache, and what else changes per tier?

#### Solution

First compute the unit cost. A 1080 x 608 ARGB_8888 image is 1080 x 608 x 4 bytes, about 2.6 MB. On screen at once there are typically two or three feed images plus avatars.

The cache must hold at least what is on screen plus the near neighbours in both scroll directions, otherwise scrolling back re-decodes. Say two screens' worth: roughly 6 to 8 feed images, about 16 to 21 MB.

- **Low tier**: about 20 MB is close to the minimum useful size. A cache at 10% of available memory might land around that, but I would rather fix the unit cost: decode at the exact view size (already done), consider `RGB_565` for photos without transparency (half the bytes, about 1.3 MB each, with some banding), and keep prefetch to one screen. The budget is then about 10 to 15 MB for feed images.
- **High tier**: a larger cache (Coil's default of about 20% of available memory) keeps many screens decoded, so scrolling back is free.

Other per-tier changes: hardware bitmaps wherever `RGB_565` is not used (pixels in graphics memory only, no duplicate copy), smaller disk prefetch on low tier, no autoplay video on low tier, and clearing the image memory cache on `TRIM_MEMORY_UI_HIDDEN` for the low tier only (high tier keeps it for fast resume).

Verify with a five-minute scroll benchmark using the memory metric on both reference devices, and in the field with LMK rate by tier.

### Problem 3: Design a sync strategy that is fast and battery-friendly

A news app wants articles "always fresh". The current implementation polls every 5 minutes with an exact alarm and downloads the full top-100 list with images. Users complain about battery and data. Design a replacement.

#### Solution

Principles: event-driven over polling, deltas over snapshots, defer bulk work, and make the UI correct when background work is late.

1. **Freshness on open**: when the app opens, show cached articles immediately with a "updated N minutes ago" label and fetch a delta (`since=lastSyncToken`) in the foreground. Most "freshness" users perceive comes from this.
2. **Push for breaking news**: the server sends a high-priority FCM message only when there is a user-visible notification. Silent data updates go as normal priority and are processed when the device next allows.
3. **Background refresh**: one `PeriodicWorkRequest` (for example every few hours, the product decides) with network and battery-not-low constraints, fetching only the delta of article metadata. Images are not downloaded here.
4. **Image prefetch**: a separate one-time job with an unmetered network constraint, prefetching thumbnails for the top N new articles only, with N by device tier and Data Saver respected.
5. **Payload**: delta responses with ETags for revalidation, gzip or Brotli, and thumbnail URLs with the device's display size.
6. **Remove** the exact alarm entirely.

Trade-offs to state: background freshness becomes "within a few hours, sooner with push" instead of "every 5 minutes", which matches how users actually read news, and open-time delta sync keeps perceived freshness high. Expected results to measure: fewer radio sessions per day (from roughly 288 polls to a handful of jobs), far fewer bytes (deltas and no background images on metered networks), and no excessive wake-up flags.

## Recap

- Memory problems mostly show as background kills (exit reasons), foreground kills (vitals' LMK rate), GC jank and Android 17 limiter kills, not OOM crashes. Measure total footprint on low-tier devices over long sessions.
- Budget memory per device tier (`isLowRamDevice`, total RAM, `memoryClass`) and change product behaviour per tier: cache fractions, decode size, prefetch depth, autoplay, animations.
- Only `TRIM_MEMORY_UI_HIDDEN` and `TRIM_MEMORY_BACKGROUND` arrive since Android 14; release UI-only memory at the first and everything rebuildable at the second, through a central dispatcher.
- Bitmap pools help only for high-frequency same-size decodes since pixels moved to native memory in Android 8; Coil has none. Prove the gain with a trace.
- Battery cost comes from keeping components awake and frequent wake-ups. Excessive partial wake locks: 2 hours in 24 hours in the background, over 5% of sessions in 28 days, core vital with visibility consequences since 1 March 2026; audio, location and user-initiated jobs are exempt, ordinary WorkManager jobs are not.
- Hold wake locks rarely, with a tag, a timeout and a `finally` release; prefer WorkManager, typed foreground services and Media3. Excessive wake-ups means more than 10 alarm wake-ups per hour.
- The radio's ramp-up and tail make many small requests expensive: batch, piggyback on active sessions, compress, cache with ETags, right-size images, reuse one `OkHttpClient`, and push instead of poll.
- Background work pays a fixed cost (CPU wake, possible cold start, radio): consolidate jobs, use constraints, keep `Application.onCreate` cheap, and design the UI to be correct when background work is late.
