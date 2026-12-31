---
title: Garbage Collection & the Memory Model
summary: How an Android process lays out memory, how ART allocates and collects (from concurrent copying to generational Concurrent Mark-Compact), reference types, Cleaner, heap limits, Bitmap and native memory, and the Android 17 memory limits.
level: advanced
tags: [android, kotlin, art, garbage-collection, memory, bitmap, references, onTrimMemory, applicationexitinfo]
checked: 2026-12-23
---

## Overview

Every Kotlin object you create on Android lives in a heap managed by the Android Runtime (ART), and ART reclaims it with a tracing garbage collector. You never free memory yourself, but you decide how much you allocate, how long you keep it reachable, and how much lives outside the managed heap (bitmaps, native libraries, GPU buffers). Those three decisions drive jank, out-of-memory crashes, background kills and, from Android 17, a new per-app memory limiter that kills outliers with no stack trace.

Interviewers ask about this for three reasons:

- **It explains real production problems.** "Why does the app stutter when scrolling a feed?", "why do we get `OutOfMemoryError` on low-end devices only?", "why is the app always cold-starting after the camera?" all trace back to allocation rate, retained memory or native memory.
- **It separates people who know the platform from people who know the API.** Saying "Android has a garbage collector" is junior. Explaining GC roots, why a generational collector exists, what a read barrier costs and why ART moved from concurrent copying to mark-compact is senior.
- **It underpins the next topic.** A memory leak is only meaningful once you know what "reachable from a GC root" means. Memory Leaks & LeakCanary builds directly on this page.

> [!NOTE]
> "Memory model" has two meanings. Here it means how memory is organised and reclaimed in an Android process. The concurrency meaning (visibility, happens-before, `@Volatile`) is the Java Memory Model, which the Java section covers in Java Threads, Executors & the Memory Model.

## How it works under the hood

### The memory map of an app process

An app process is a Linux process forked from Zygote. Its memory is not one heap but several regions with different owners, limits and failure modes.

| Region | What lives there | Limited by | What happens when it runs out |
| --- | --- | --- | --- |
| Java/Kotlin heap (managed) | Every object and array you allocate in Kotlin or Java | Per-app heap limit (`memoryClass`, or `largeMemoryClass` with `largeHeap`) | `OutOfMemoryError` thrown on the allocating thread |
| Native heap | `malloc` from the framework and your NDK code, Bitmap pixels (API 26+), many codec and image buffers | Device RAM only, plus the Android 17 memory limiter | No exception; lmkd or the limiter kills the process |
| Graphics | Surfaces, textures, `HARDWARE` bitmaps, GL/Vulkan buffers | GPU memory, device RAM | Kill, or allocation failure in the graphics driver |
| Code | Mapped DEX, OAT/ODEX, `.so` files, the boot image | Mostly clean, file-backed, can be paged out | Pages dropped and re-read later |
| Stacks | One per thread (main, binder threads, your pools) | Thread count, stack size | `StackOverflowError`, or thread creation fails |
| Zygote-shared | Preloaded classes, framework resources, boot image | Shared copy-on-write with every app | Your writes create private copies |

Two consequences come up in interviews. First, the **Java heap limit only covers managed objects**: you can be well under `memoryClass` and still be killed because the native heap is huge. Second, **shared pages are cheap**: memory tools report Proportional Set Size (PSS), which divides shared pages between the processes that map them, so preloaded framework code costs your app very little.

### Stack versus heap for Kotlin code

DEX is a register-based format. When a method runs, its local variables live in virtual registers that map to a stack frame or CPU registers once the code is compiled. What goes where:

- **Primitive locals** (`Int`, `Long`, `Double`, `Boolean` that are non-null and not generic) stay in registers or the frame. They cost no heap.
- **Every object** is on the heap: instances of your classes, arrays, `String`, lambdas that capture variables, and boxed primitives (`Int?`, `List<Int>` elements, `Any` parameters).
- **References** to objects live in registers, frames, fields or array slots.

ART stores heap references as 32-bit values even on 64-bit devices (the managed heap is kept in the low 4 GB of the address space), and every object starts with an 8-byte header: a 4-byte reference to its class and a 4-byte lock word used for monitors, hash codes and GC state. Objects are 8-byte aligned. So an object with one `Int` field takes 16 bytes, and a `java.lang.Integer` takes 16 bytes to carry 4 bytes of data.

ART's optimising compiler can remove an allocation that provably never escapes a method, but do not design around it. Treat every `object`, lambda capture, boxing conversion and iterator as a heap allocation.

### How ART allocates

Allocation is designed to be cheap on the fast path:

1. Each thread owns a **thread-local allocation buffer (TLAB)**, a slice of the heap.
2. A new object is placed by **bumping a pointer** inside the TLAB. No lock, a few instructions.
3. When the TLAB is full, the thread takes a new one from the shared space (a slower path with synchronisation).
4. **Large primitive arrays and strings** (above a few pages, 12 KB on classic 4 KB-page devices) go to a separate **large object space** that is never moved.
5. When the heap gets close to the current **target footprint**, ART starts a concurrent collection. If a thread allocates faster than the collector frees, that thread blocks until the GC finishes, which shows up in traces as a wait for GC on the main thread: the worst case for jank.

The lesson is that allocation itself is cheap, but **allocation rate** is not, because GC work scales with how much you allocate. A `RecyclerView` adapter or a `Canvas.onDraw` that allocates in every frame keeps the collector busy and eventually blocks the main thread.

### GC roots and reachability

ART uses a **tracing** collector. An object is alive if there is a path of strong references to it from a **GC root**. Everything else is garbage, regardless of how many references point to it from other garbage. That is why cycles are not a problem on Android (unlike reference counting on iOS), and why "leak" on Android always means "something reachable from a root still points at it".

| GC root | Android example |
| --- | --- |
| Local variables and parameters on a thread's stack | The `activity` local in a running coroutine body or a blocked thread |
| Active threads | A `Thread` you started that is still running, and everything its `Runnable` captures |
| Static fields (through loaded classes) | A `companion object` property holding a `Context` |
| JNI global references | Framework native code holding a listener you registered with a system service |
| Monitors in use | Objects currently locked by `synchronized` |
| System classes and the boot image | Framework singletons such as the main `Looper` and its `MessageQueue` |

```mermaid
flowchart LR
  R1["GC root: main thread stack"] --> A["MainActivity"]
  R2["GC root: static field"] --> S["AnalyticsTracker"]
  S --> L["listeners list"]
  L --> V["DetailViewModel"]
  A --> VM["MainViewModel"]
  X["Orphan cycle A"] --> Y["Orphan cycle B"]
  Y --> X
```

In this graph `MainActivity`, `MainViewModel`, the tracker and `DetailViewModel` are reachable and survive. The orphan cycle has no path from a root, so it is collected even though its members reference each other. If `DetailViewModel` belongs to a closed screen, the static tracker is leaking it: the GC is doing its job, the code is wrong.

### Marking, sweeping, copying and compacting

All tracing collectors have a **mark** phase: walk from the roots, mark every reachable object. They differ in what they do next:

- **Mark-sweep** frees unmarked objects in place. Fast, but the heap fragments: free memory exists in small holes, and a large allocation can fail even though the total free space is enough.
- **Copying** evacuates live objects into fresh space. No fragmentation and very fast allocation afterwards, but it needs spare space to copy into and must fix every reference to moved objects.
- **Mark-compact** slides live objects together within the same space. No fragmentation and no need for a second copy of the heap, but compacting concurrently with running app threads is hard.

Concurrent collectors run most of this while app threads ("mutators") keep running, using **barriers** to stay consistent. A **write barrier** records that a field was written (cheap, runs on every reference store). A **read barrier** runs on every reference load from the heap (more expensive, and it makes compiled code bigger).

### ART collectors across Android versions

| Android version | Default collector | What changed |
| --- | --- | --- |
| Up to 4.4 (Dalvik) | Mark-sweep, partly concurrent since 2.3 | Two pauses per concurrent collection, and `GC_FOR_ALLOC` stopped every thread: long enough to drop frames |
| 5.0 to 7.1 (ART) | Concurrent Mark Sweep (CMS) | Mostly concurrent, much shorter pauses, compaction only when the app goes to the background |
| 8.0 | Concurrent Copying (CC) | Concurrent defragmentation using a read barrier, region-based heap |
| 10 | Generational CC | Young collections focus on recently allocated regions |
| Android 12+ via updatable ART | Concurrent Mark-Compact (CMC) rolled out on supported kernels | Compaction without a read barrier, using the Linux `userfaultfd` mechanism |
| 16 QPR2 (December 2025) and 17 | Generational CMC | Young collections on top of CMC, less CPU and better battery |
| 17 (optional for manufacturers, enabled on Pixel) | Time-based GC triggering | Decides when to collect by balancing GC CPU time against wasted memory |

Since Android 12 the runtime ships as an updatable Mainline module, so the collector a device runs depends on its ART module version and kernel, not only on its Android version. Do not hard-code assumptions about the collector in app code.

### How Concurrent Copying worked, and why ART moved on

CC divides the heap into regions. During a collection it picks regions to evacuate, copies live objects out of them concurrently, and uses a **read barrier** on every heap reference load: if a thread loads a reference to an object that has been (or must be) moved, the barrier returns the new copy. Pauses are very short (often well under a millisecond), but:

- every reference load in compiled code carries the barrier, which costs CPU and code size,
- copying needs free regions to copy into, so the heap carries extra headroom.

### How Concurrent Mark-Compact works

CMC keeps the short pauses but drops the read barrier:

1. **Concurrent marking**: GC threads mark live objects while the app runs. A write barrier and a card table record references written during marking.
2. **Short pause**: the collector finishes marking, computes where every live object will move (a compacted layout in the same space), and updates the roots.
3. **Concurrent compaction with `userfaultfd`**: the heap pages are set up so that touching a page that has not yet been compacted triggers a page fault that is handled in user space. Either a GC thread or the faulting app thread compacts that page right then (moving objects into it and fixing their references), and the access continues. App threads only ever see compacted pages, so no read barrier is needed.

```mermaid
sequenceDiagram
  participant App as AppThread
  participant GC as GCThread
  participant Heap as HeapPages
  GC->>Heap: concurrent mark while app runs
  GC->>App: brief pause to finish marking and fix roots
  App->>Heap: read object on page 42
  Heap-->>App: page not compacted yet, userfault
  App->>Heap: compact page 42 then retry
  GC->>Heap: compact remaining pages in background
```

The result is smaller compiled code (no read barrier), lower memory overhead (no to-space copy), and less fragmentation. For you as an app developer nothing changes in the API: the same allocation habits are good or bad on every collector.

### Generational collection

The **weak generational hypothesis** says most objects die young: the `StringBuilder` in a log call, the iterator in a `for` loop, the intermediate `List` from `map`. A generational collector exploits this:

- A **young collection** scans only recently allocated objects plus the old objects that were written to since the last collection (tracked by a card table filled in by the write barrier). It is fast and frees most garbage.
- A **full collection** scans the whole heap. Slower, but needed to reclaim long-lived objects that finally died (a dismissed screen's cache).

ART's documented behaviour is that the next collection after a full one is young by default, and it switches back to full collections if young ones are not keeping the heap size down. This is why a leak shows up as a slowly climbing "after full GC" baseline: young collections cannot free anything still reachable.

### When the GC runs

| Trigger | What it means |
| --- | --- |
| Allocation reaches the concurrent start threshold | Normal background collection; app threads keep running |
| Allocation hits the target footprint before the concurrent GC frees enough | The allocating thread waits; the main thread doing this drops frames |
| Native allocation pressure | ART is told about large native allocations (Bitmaps register theirs), and can collect to free the Java objects that own native memory |
| App moves to the background | Heap trimming and compaction to return memory |
| `System.gc()` / `Runtime.gc()` | Explicit, expensive, full and compacting collection |
| Time-based triggering (Android 17 option on Pixel, planned default in Android 18) | Collects when the CPU cost of GC balances the share of device memory held by garbage |

The Android platform team's December 2026 post on time-based triggering is explicit that `System.gc()` is intended primarily for testing, is likely to degrade performance, and that `Runtime.totalMemory()` and `freeMemory()` should not be used to predict collections, because under time-based triggering `totalMemory()` reports the growth limit rather than the target footprint.

### Reference types

| Type | Cleared when | Typical Android use |
| --- | --- | --- |
| Strong (normal field or local) | Never, while reachable | Everything by default |
| `SoftReference` | At the GC's discretion under memory pressure | Rarely: Android advises against it for caches |
| `WeakReference` | At the next GC that finds only weak paths to the object | Back-references to Activities, Views, listeners; LeakCanary's watcher |
| `PhantomReference` | After the object is finalised, `get()` always returns `null` | Post-mortem cleanup of native resources (the basis of `Cleaner`) |

The three `Reference` classes can be registered with a `ReferenceQueue`, which the GC fills with the reference object (not the referent) once the referent becomes unreachable through stronger paths. Polling that queue is how you learn that something died. LeakCanary works exactly this way, and `WeakHashMap` uses it to drop entries whose keys were collected.

`SoftReference` is a poor cache on Android: the runtime has no information about how expensive an entry is to recreate or how much memory the device needs, so soft references tend to be cleared either too eagerly (thrashing) or too late (memory pressure that kills other apps). Use `LruCache` with an explicit size budget instead.

### Finalizers versus Cleaner

`finalize()` (deprecated since Java 9) runs on a single `FinalizerDaemon` thread at some point after the object becomes unreachable. Problems:

- The object needs **two** collections to be freed: one to discover it and queue it for finalisation, a second after `finalize()` ran.
- `finalize()` can resurrect the object by storing `this` somewhere.
- Order and timing are not guaranteed, and a slow finaliser blocks all others.
- ART's `FinalizerWatchdogDaemon` crashes the app with `TimeoutException: ... finalize() timed out after 10 seconds` if one finaliser runs too long. This crash appears in Play Console reports for apps that do I/O or take locks in finalisers.

`java.lang.ref.Cleaner` (API 33+) is the replacement. You register a cleaning action with a phantom reference; the action runs after the object is unreachable, cannot see the object (so it cannot resurrect it), and the `Cleanable` can be invoked explicitly for deterministic cleanup. Android also provides `android.system.SystemCleaner` (API 33) as a shared Cleaner. Internally, the framework has long used the same idea through `NativeAllocationRegistry`, which frees the native memory owned by `Bitmap` and other framework objects when the Java wrapper is collected.

The rule for interviews: **never rely on the GC to release a scarce resource** (files, sockets, camera, database cursors). Close it explicitly (`use {}`, `AutoCloseable`, lifecycle callbacks). Cleaner is a safety net for memory owned through JNI, not a resource management strategy.

### Heap limits and `largeHeap`

Each device sets two properties for the managed heap, both based on RAM:

- `dalvik.vm.heapgrowthlimit`: the normal per-app limit, returned in MB by `ActivityManager.memoryClass`.
- `dalvik.vm.heapsize`: the absolute maximum, used when the app declares `android:largeHeap="true"`, returned by `ActivityManager.largeMemoryClass`.

As an example of the order of magnitude, the platform team's time-based GC post cites sample values of 256 MB and 512 MB for a 6 GB phone. Low-end devices are much lower. Never hard-code a budget; read `memoryClass` at runtime.

`largeHeap` is almost never the right fix. It does not give you more native memory, it lets the heap grow to a size where full collections take longer, and a larger process is a more attractive target for the low memory killer when the user switches away. It is defensible for a genuinely heap-heavy app (a photo editor holding large working sets) after the obvious fixes.

### Bitmap memory

Bitmaps are the largest objects in most apps. A decoded bitmap costs `width x height x bytesPerPixel`, regardless of the file size of the JPEG or WebP it came from:

| Config | Bytes per pixel | 4000 x 3000 image |
| --- | --- | --- |
| `ARGB_8888` (default) | 4 | 48,000,000 bytes (about 45.8 MiB) |
| `RGB_565` (no alpha) | 2 | 24,000,000 bytes |
| `ALPHA_8` | 1 | 12,000,000 bytes |
| `RGBA_F16` (wide colour, HDR) | 8 | 96,000,000 bytes |
| `HARDWARE` (API 26+) | Stored in graphics memory | Immutable, pixels not readable from the CPU |

Where pixels live has changed over time, and interviewers like the history:

- **Up to Android 2.3**: pixels in native memory, freed only by `recycle()` or a finaliser. `recycle()` mattered.
- **Android 3.0 to 7.1**: pixels in a `byte[]` on the Java heap. Large images caused `OutOfMemoryError`, which is why `inBitmap` reuse and pools were popular.
- **Android 8.0 and later**: pixels back in native memory, tied to the Java `Bitmap` through `NativeAllocationRegistry` and reported to ART so native pressure can trigger collections. `recycle()` is not needed; dropping the reference is enough.

On a modern device a bitmap-heavy app therefore rarely throws `OutOfMemoryError` from images. Instead its **native heap and PSS grow**, which makes it a candidate for the low memory killer and, on Android 17, for the memory limiter. The fix is the same as ever: decode at the size you display (`inSampleSize`, `ImageDecoder.setTargetSize`, or an image library that does it for you), use `RGB_565` where there is no alpha, use `HARDWARE` bitmaps for display-only images, and keep a sized memory cache.

### Memory pressure signals

The system tells you about memory pressure in several ways, from polite to fatal:

| Signal | Where | What to do |
| --- | --- | --- |
| `onTrimMemory(TRIM_MEMORY_UI_HIDDEN)` | All UI hidden | Release UI-only memory: bitmap caches for screens, view pools |
| `onTrimMemory(TRIM_MEMORY_BACKGROUND)` | Process is in the background LRU list | Release anything you can rebuild cheaply |
| Low memory killer (lmkd) | System, based on pressure and process importance | Nothing in-process: you are killed, then restored later |
| Android 17 memory limiter | System, based on device RAM | Nothing in-process: killed with no exception and no stack trace |
| `OutOfMemoryError` | Your thread, when the Java heap is exhausted | Crash unless caught; fix the cause |

Since Android 14 the system no longer delivers the other legacy trim levels (`TRIM_MEMORY_RUNNING_LOW`, `TRIM_MEMORY_MODERATE`, `TRIM_MEMORY_COMPLETE` and the rest), so production code should focus on `TRIM_MEMORY_UI_HIDDEN` and `TRIM_MEMORY_BACKGROUND`. `onLowMemory()` is in the same legacy bucket.

### Android 17 app memory limits

Android 17 introduces per-app memory limits based on the device's total RAM, enforced on Pixel devices first with other manufacturers to follow. They target leaks and outliers before they cause system-wide stutter and kills. What you need to know:

- Each process gets a limit, and it is lower while the process is not visible than while it is visible.

- When an app exceeds its limit, the process is killed **with no stack trace**. To the user it looks like the app restarted; to you it looks like nothing happened unless you check exit reasons.
- On Android 17.0 and 17 QPR1 (API 37.0 and 37.1), `ApplicationExitInfo.getReason()` returns `REASON_OTHER` and `getDescription()` contains `"MemoryLimiter:AnonSwap"`. Android 17 QPR2 (API 37.2) adds a dedicated `REASON_MEMORY_LIMITER` (value 17), so check for both.
- For local testing, `adb shell am memory-limiter status|ignore|manual` reports, disables or forces limits (for example `manual <pid> 30` caps a process at 30 MB).
- `ProfilingManager` gains `TRIGGER_TYPE_ANOMALY`, which can deliver a heap dump collected just before the system terminates the app for breaching a memory threshold.

The description string, and the "anonymous RSS + swap" memory metric in Android vitals, show that anonymous memory (heap pages not backed by a file) plus swap is what counts, which means both the Java heap and the native heap count. A native leak in an image pipeline is now as dangerous as a Java leak.

### Measuring memory

`adb shell dumpsys meminfo <package>` is the standard snapshot. Its App Summary groups memory as Java Heap, Native Heap, Code, Stack, Graphics, Private Other and System, with a total PSS (and RSS on recent versions).

- **RSS** (resident set size): all pages the process has in RAM, shared ones counted in full.
- **PSS**: shared pages divided by the number of processes sharing them. The best single number for "how much RAM is this app costing".
- **USS** (unique set size): only private pages. What you would get back if the process died.

In the Android Studio Profiler, heap dumps show **shallow size** (the object itself) and **retained size** (everything that would be freed if this object were collected, computed with a dominator tree). Retained size is the number that finds leaks: an `Activity` of a few hundred bytes that retains 30 MB of views and bitmaps.

## Code examples

### Reading limits and current usage

```kotlin
import android.app.ActivityManager
import android.content.Context
import android.os.Debug

data class MemorySnapshot(
    val heapLimitMb: Int,          // memoryClass: normal per-app Java heap limit
    val largeHeapLimitMb: Int,     // largeMemoryClass: only applies with largeHeap
    val javaUsedBytes: Long,       // live objects plus not-yet-collected garbage
    val nativeAllocatedBytes: Long,// malloc'd native heap, includes Bitmap pixels on API 26+
    val isLowRamDevice: Boolean,
    val systemLowMemory: Boolean,
)

fun Context.memorySnapshot(): MemorySnapshot {
    val am = getSystemService(ActivityManager::class.java)
    val info = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
    val runtime = Runtime.getRuntime()
    return MemorySnapshot(
        heapLimitMb = am.memoryClass,
        largeHeapLimitMb = am.largeMemoryClass,
        // totalMemory() - freeMemory() is still a valid "bytes used" figure;
        // do not use totalMemory() alone to predict when the GC will run.
        javaUsedBytes = runtime.totalMemory() - runtime.freeMemory(),
        nativeAllocatedBytes = Debug.getNativeHeapAllocatedSize(),
        isLowRamDevice = am.isLowRamDevice,
        systemLowMemory = info.lowMemory,
    )
}
```

Use these numbers for diagnostics and to size caches, not to make allocation decisions on every frame. `ActivityManager.getMemoryInfo` is a Binder call, so do not call it in a hot path.

### A cache sized from the heap limit that responds to trim signals

```kotlin
import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.graphics.Bitmap
import android.util.LruCache

class BitmapMemoryCache(heapLimitMb: Int) : ComponentCallbacks2 {

    // Budget: one eighth of the per-app limit, in KB. A common starting point,
    // tune it with real measurements for your screens.
    private val maxKb = heapLimitMb * 1024 / 8

    private val cache = object : LruCache<String, Bitmap>(maxKb) {
        // Size in KB, so the budget is in memory, not in entry count.
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount / 1024
    }

    operator fun get(key: String): Bitmap? = cache.get(key)
    operator fun set(key: String, bitmap: Bitmap) { cache.put(key, bitmap) }

    override fun onTrimMemory(level: Int) {
        when {
            // Process is in the background LRU list: drop everything rebuildable.
            level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND -> cache.evictAll()
            // UI hidden: keep a small working set for a quick return.
            level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> cache.trimToSize(cache.maxSize() / 4)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) = Unit
    @Deprecated("Legacy callback, not delivered as a pressure signal on modern Android")
    override fun onLowMemory() = cache.evictAll()
}

// Registration, typically from Application.onCreate or the DI graph:
// registerComponentCallbacks(bitmapCache)
```

Note the size is measured in bytes (`allocationByteCount`), not in entries. An entry-count cache of "100 images" is meaningless when one image is 40 KB and another is 40 MB.

### Decoding a bitmap at display size

```kotlin
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.annotation.DrawableRes

/** Largest power-of-two sample size that keeps both dimensions >= the requested ones. */
fun calculateInSampleSize(srcWidth: Int, srcHeight: Int, reqWidth: Int, reqHeight: Int): Int {
    var sample = 1
    if (srcHeight > reqHeight || srcWidth > reqWidth) {
        val halfH = srcHeight / 2
        val halfW = srcWidth / 2
        while (halfH / sample >= reqHeight && halfW / sample >= reqWidth) {
            sample *= 2
        }
    }
    return sample
}

fun Resources.decodeSampled(@DrawableRes id: Int, reqWidth: Int, reqHeight: Int, opaque: Boolean): Bitmap? {
    // Pass 1: read only the header (no pixel allocation).
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeResource(this, id, bounds)

    // Pass 2: decode with subsampling and a cheaper config where alpha is not needed.
    val options = BitmapFactory.Options().apply {
        inSampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight, reqWidth, reqHeight)
        inPreferredConfig = if (opaque) Bitmap.Config.RGB_565 else Bitmap.Config.ARGB_8888
    }
    return BitmapFactory.decodeResource(this, id, options)
}
```

A 4000 x 3000 photo shown in a 1000 x 750 pixel slot gets `inSampleSize = 4` and decodes to 1000 x 750: 3,000,000 bytes in `ARGB_8888` instead of 48,000,000. On API 28+, `ImageDecoder` with `setTargetSize` does the same in one pass, and image libraries (Coil, Glide) do this automatically from the target view or composable size.

### Weak references and a reference queue

```kotlin
import java.lang.ref.ReferenceQueue
import java.lang.ref.WeakReference

class Session(val id: String)

/** A tiny "who is still alive" registry, the same mechanism LeakCanary's watcher uses. */
class AliveTracker {
    private val queue = ReferenceQueue<Any>()
    private val watched = mutableMapOf<WeakReference<Any>, String>()

    fun watch(obj: Any, label: String) {
        purge()
        watched[WeakReference(obj, queue)] = label   // registered with the queue
    }

    /** Removes entries whose referents have been collected. */
    private fun purge() {
        while (true) {
            val ref = queue.poll() ?: break          // the GC enqueues the Reference, not the object
            watched.remove(ref)
        }
    }

    fun aliveLabels(): List<String> {
        purge()
        return watched.values.toList()
    }
}

fun demo() {
    val tracker = AliveTracker()
    var session: Session? = Session("abc")
    tracker.watch(session!!, "session abc")
    session = null                                   // drop the only strong reference
    // After a future GC, aliveLabels() no longer contains "session abc".
    // Never call System.gc() in production code to force this.
}
```

### A native resource with Cleaner and explicit close

```kotlin
import android.os.Build
import androidx.annotation.RequiresApi
import java.lang.ref.Cleaner

/** Owns a native handle from a JNI library. Closing is explicit; Cleaner is the safety net. */
@RequiresApi(Build.VERSION_CODES.TIRAMISU) // java.lang.ref.Cleaner is API 33+
class NativeDecoder private constructor(handle: Long) : AutoCloseable {

    // The state must NOT reference the NativeDecoder, or it would never become unreachable.
    private class State(private var handle: Long) : Runnable {
        override fun run() {
            if (handle != 0L) {
                nativeRelease(handle)
                handle = 0L
            }
        }
    }

    private val state = State(handle)
    private val cleanable: Cleaner.Cleanable = cleaner.register(this, state)

    // Idempotent: the Cleanable runs the action at most once, whether from close() or the GC.
    override fun close() = cleanable.clean()

    companion object {
        private val cleaner: Cleaner = Cleaner.create()
        fun open(path: String): NativeDecoder = NativeDecoder(nativeOpen(path))
        @JvmStatic private external fun nativeOpen(path: String): Long
        @JvmStatic private external fun nativeRelease(handle: Long)
    }
}

// Callers use deterministic cleanup:
// NativeDecoder.open(path).use { decoder -> /* ... */ }
```

The classic bug with Cleaner is a cleaning action that captures the owner (a lambda that refers to `this`, or an inner class): the owner then stays reachable through the Cleaner forever. A nested class with only the handle avoids it.

### Avoiding allocation churn in a hot path

```kotlin
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.View

class SparklineView(context: Context) : View(context) {
    var values: FloatArray = FloatArray(0)
        set(value) { field = value; invalidate() }

    // Allocated once. onDraw runs every frame during animations.
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeWidth = 4f }
    private val bar = RectF()

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (values.isEmpty()) return
        val max = values.max()
        val w = width.toFloat() / values.size
        // Indexed loop over a primitive FloatArray: no iterator, no boxing.
        for (i in values.indices) {
            val h = if (max == 0f) 0f else values[i] / max * height
            bar.set(i * w, height - h, (i + 1) * w - 2f, height.toFloat()) // reuse, do not allocate
            canvas.drawRect(bar, paint)
        }
    }
}
```

Lint flags `new` allocations inside `onDraw` (DrawAllocation) for this reason. In Compose the same principle applies to `Modifier.drawBehind` and `Canvas` lambdas: hoist `Path`, `Paint` and objects with `remember`.

## Pitfalls and interview traps

> [!TRAP]
> **"Android uses reference counting, so cycles leak."** No. ART uses a tracing collector, and unreachable cycles are collected. Android leaks are always about something **reachable** from a GC root (a static field, a running thread, a system service callback) holding an object whose lifecycle has ended.

> [!TRAP]
> **"Call `System.gc()` before a heavy screen to avoid jank."** An explicit GC is a full, compacting collection, it is a hint rather than a guarantee, and it undermines the runtime's own scheduling. It moves the cost, it does not remove it. Reduce allocation rate and retained memory instead.

> [!TRAP]
> **"`SoftReference` is a good memory cache."** On Android the runtime cannot judge how valuable an entry is, so soft references thrash or linger. Use `LruCache` (or your image library's cache) with a byte budget derived from `memoryClass`.

> [!TRAP]
> **"Bitmaps are on the Java heap, so `largeHeap` fixes image OOMs."** Since Android 8.0 bitmap pixels live in native memory. `largeHeap` changes the Java heap limit only. Image memory problems on modern devices show up as high PSS and background kills, and on Android 17 as memory limiter kills.

> [!TRAP]
> **"Call `bitmap.recycle()` when done."** Needed on Android 2.3 and earlier. On 8.0+ the native pixels are freed when the `Bitmap` becomes unreachable. Calling `recycle()` on a bitmap still drawn by a view or cached elsewhere causes "Canvas: trying to use a recycled bitmap" crashes.

> [!WARNING]
> A `finalize()` override that does I/O, takes a lock or waits on another thread can hit the 10-second finalizer watchdog and crash the app with `TimeoutException`, often on a device under heavy load and never in testing. Close resources explicitly and use `Cleaner` only as a safety net.

> [!TRAP]
> **"No `OutOfMemoryError` in Crashlytics means no memory problem."** Native memory growth, lmkd kills and Android 17 limiter kills produce no exception at all. Check `ApplicationExitInfo` on the next start and Android vitals.

> [!WARNING]
> Lambdas that capture variables, `Int?` and generic collections of primitives, string templates in log calls and `forEach` on a `List` inside `onDraw` or a scroll listener all allocate. A few hundred bytes per frame at 120 Hz becomes a steady stream of young collections and occasional blocking waits.

## Interview questions

### Q1. Where do Kotlin objects and primitives live in an Android app?

Every object lives on the managed heap: instances of your classes, arrays, strings, captured lambdas and boxed values. Non-null primitive locals (`Int`, `Long`, `Double`, `Boolean`) live in registers or the stack frame and cost no heap. References to objects live wherever the variable lives: a local in a frame, a field in another object, a slot in an array.

The subtlety in Kotlin is that the type system hides boxing. `val x: Int = 1` is a primitive; `val x: Int? = 1`, a `List<Int>` element, a generic `T` and an `Any` parameter are all boxed `java.lang.Integer` objects (values from -128 to 127 come from a cache, others allocate). A `value class` is unboxed when used directly but boxed when used as a nullable, generic or interface type.

Each heap object has an 8-byte header in ART (class reference plus lock word), references are 32-bit, and objects are 8-byte aligned, so small objects cost more than their fields suggest.

### Q2. What is a GC root, and which roots matter on Android?

A GC root is a reference the collector treats as alive by definition, the starting point of the reachability trace. Anything reachable from a root through strong references survives; everything else is garbage.

The roots that matter in practice:

- **Thread stacks**: locals and parameters of every frame on every live thread. A suspended coroutine's locals are not on a stack: they sit in its continuation, which stays alive through whatever it is waiting on.
- **Running threads** themselves, and whatever their `Runnable` captures.
- **Static fields**: Kotlin `companion object` and top-level properties, singletons, `object` declarations.
- **JNI global references**: native code (including framework services) holding Java objects, for example a listener registered with `SensorManager`.
- **System classes and the boot image**: the main `Looper`'s `MessageQueue`, which holds every pending `Message`, which holds its `Handler`.

When you read a leak trace, the first line is always one of these. That tells you which kind of fix you need: clear a static, stop a thread, unregister a listener, remove a message.

### Q3. How did Android's garbage collection evolve, and why does it matter for UI?

Dalvik used a mark-sweep collector. Even its concurrent mode (Android 2.3+) paused all threads twice, and a `GC_FOR_ALLOC` collection stopped them for its whole duration, long enough to miss frames. ART (default from Android 5.0) introduced a concurrent mark-sweep collector with much shorter pauses. Android 8.0 switched to Concurrent Copying, which also defragments concurrently using a read barrier, and Android 10 made it generational. Since then the updatable ART module has rolled out Concurrent Mark-Compact (CMC), which compacts concurrently using the kernel's `userfaultfd` instead of a read barrier, and Android 16 QPR2 and Android 17 ship a generational CMC.

For UI the important change is that pauses became very short, so on a modern device the GC rarely causes jank by itself. Jank comes from the main thread **waiting** for a GC because it allocates faster than the concurrent collector frees, or from GC threads competing for CPU on low-end devices. That shifts the advice from "avoid GC" to "keep allocation rate and retained heap low in hot paths".

> [!SENIOR]
> Point out that since Android 12 ART is a Mainline module, so two devices on the same Android version can run different collectors. That is why memory behaviour must be measured on real devices across the fleet, not reasoned about from the Android version alone.

### Q4. What is the difference between Concurrent Copying and Concurrent Mark-Compact?

Both are concurrent, moving collectors with very short pauses. The difference is how app threads stay consistent while objects move.

**Concurrent Copying** evacuates live objects from chosen regions into free regions and inserts a **read barrier** on every heap reference load: if the thread reads a reference to an object that has moved, the barrier returns the new address. That costs CPU on every reference load, makes compiled code larger, and requires free regions to copy into.

**Concurrent Mark-Compact** marks concurrently, then slides objects within the same space. It uses `userfaultfd`: pages that have not been compacted yet fault when touched, and the fault handler (a GC thread or the touching thread) compacts that page before the access proceeds. App threads only ever see compacted pages, so there is no read barrier.

Trade-off: CMC needs kernel support and more complex fault handling, but it saves code size, reduces memory headroom and keeps fragmentation low. For app developers the API and the advice are identical.

### Q5. Explain generational garbage collection. Why does it help on a phone?

Most objects die young: temporary strings, iterators, intermediate lists, the objects a network response is parsed into before mapping. A generational collector separates recently allocated objects from long-lived ones and collects the young ones often and cheaply.

The mechanism: a young collection scans only recently allocated memory plus old objects that were modified since the last collection. The modifications are tracked by the **write barrier**, which marks a card in a card table whenever a reference is stored into an object. Old objects with clean cards are skipped. Full collections, which scan everything, run less often.

On a phone this means less CPU per byte reclaimed, which means less battery and less competition with the UI thread. Android 16 QPR2 introduced generational CMC specifically to focus collection on new objects and cut CPU usage. The flip side: young collections cannot reclaim leaked objects, which are old and reachable, so a leak shows up as a rising baseline after full collections.

### Q6. Explain strong, soft, weak and phantom references. When do you use each on Android?

- **Strong**: a normal reference. The object lives as long as a strong path from a root exists. Default for everything.
- **Soft**: cleared at the GC's discretion when memory is tight. Rarely appropriate on Android (see Q7).
- **Weak**: cleared at the next GC that finds only weak paths. Use for back-references whose lifetime you do not own: a callback to an `Activity` or `View` held by a longer-lived object, a registry that must not keep entries alive, `WeakHashMap` keys.
- **Phantom**: `get()` always returns `null`; it is enqueued after the object is unreachable and finalised. Use for post-mortem cleanup, which in practice means using `Cleaner` (API 33+), built on phantom references.

The soft, weak and phantom classes can be registered with a `ReferenceQueue` to learn when the referent died.

```kotlin
class ProgressReporter(listener: Listener) {
    private val listenerRef = WeakReference(listener) // does not keep the screen alive
    fun report(p: Int) { listenerRef.get()?.onProgress(p) }
}
```

> [!SENIOR]
> A `WeakReference` is a patch, not a design. If a long-lived object needs a weak reference to a screen, ask why the long-lived object knows about the screen at all. Usually the right fix is to expose a `Flow` and let the screen collect it with lifecycle awareness, so ownership is explicit.

### Q7. Why is `SoftReference` discouraged for caches on Android?

Because the runtime clears soft references based on its own heuristics, with no idea how expensive an entry is to recreate or how much free memory the device as a whole needs. In practice soft references either get cleared en masse at the first collection under pressure (the cache empties, everything reloads, you thrash) or survive while the system is short on memory, pushing other apps out.

`LruCache` with a byte-sized budget is predictable: you choose the size (often a fraction of `memoryClass`), you choose the eviction order (least recently used), and you can shrink it in response to `onTrimMemory`. Image libraries add a second tier of weakly held "active" resources: images currently on screen are tracked weakly so they can be reused without being counted against the LRU budget, and move back into the LRU when released.

### Q8. What is wrong with `finalize()`, and what replaces it?

`finalize()` runs at an unspecified time on a single daemon thread after the object becomes unreachable. It delays freeing (the object needs a second collection), allows resurrection, gives no ordering guarantee, and a slow finaliser blocks all others. ART's `FinalizerWatchdogDaemon` kills the app with a `TimeoutException` if one finaliser takes more than 10 seconds, which is a known source of production crashes when finalisers do I/O or take locks.

The replacement is `java.lang.ref.Cleaner` (API 33+) or `android.system.SystemCleaner`: register an action that does not reference the owner, and it runs after the owner is phantom reachable. The action cannot resurrect the object and can also be run explicitly through `Cleanable.clean()`.

But the real answer is: do not tie resource release to garbage collection. Implement `AutoCloseable`, call `close()` in `use {}`, `onDestroy`, `onCleared` or `DisposableEffect.onDispose`, and keep Cleaner as a safety net for memory owned through JNI. The framework does the same internally with `NativeAllocationRegistry` for `Bitmap` and other native-backed classes.

### Q9. How is the heap limit determined, and should you use `largeHeap`?

The device manufacturer configures heap properties based on RAM. `dalvik.vm.heapgrowthlimit` is the normal limit (read with `ActivityManager.memoryClass`, in MB), `dalvik.vm.heapsize` the maximum (read with `largeMemoryClass`). An app that declares `android:largeHeap="true"` gets the larger limit. As a reference point, the platform team cites 256 MB and 512 MB as sample values for a 6 GB phone; low-end devices are far lower.

`largeHeap` is usually the wrong fix:

- It does nothing for native memory, which is where bitmaps live on API 26+.
- A bigger heap means longer full collections.
- A bigger process is a more attractive target for the low memory killer, so the app is killed more often in the background and cold-starts more often.
- It hides leaks and excessive retention instead of fixing them.

It is reasonable for an app with a genuinely large working set on the Java heap (an editor holding a large document model), after measuring and after the leaks are fixed.

### Q10. Where does Bitmap memory live, and how do you calculate and reduce it?

Pixel memory is `width x height x bytesPerPixel`, independent of the compressed file size. A 12-megapixel photo (4000 x 3000) decoded as `ARGB_8888` takes 48,000,000 bytes even if the JPEG is 3 MB on disk.

Location by version: native memory up to 2.3 (needed `recycle()`), Java heap from 3.0 to 7.1 (cause of most image OOMs, hence `inBitmap` pools), native memory again from 8.0, freed automatically when the `Bitmap` object is collected. `HARDWARE` bitmaps (API 26+) store pixels in graphics memory only.

To reduce it:

1. Decode at the displayed size: `inSampleSize`, `ImageDecoder.setTargetSize`, or let Coil or Glide size from the target.
2. Use `RGB_565` for opaque images where banding is acceptable: half the memory of `ARGB_8888`.
3. Use `HARDWARE` config for display-only images to keep pixels out of the CPU-side heap.
4. Keep one sized LRU memory cache, and trim it on `TRIM_MEMORY_UI_HIDDEN`.
5. Do not bake padding or letterboxing into image assets, and prefer vector drawables for simple shapes.

Recent Android Studio heap dumps flag duplicate bitmaps (same dimensions and pixels), a quick way to find the same image decoded twice by two code paths.

### Q11. What is the difference between the Java heap and the native heap, and why does it matter?

The Java heap holds managed objects, has a per-app limit, and is reclaimed by ART's collector. Exceeding it throws `OutOfMemoryError` on the allocating thread, with a stack trace you can see.

The native heap holds `malloc` allocations from framework code, NDK libraries, codecs, WebView internals and (since API 26) bitmap pixels. It has no per-app Java-style limit and no garbage collector of its own: memory is freed when the owning code frees it, which for framework objects is when their Java wrapper is collected. Exceeding the device's capacity does not throw; the process is killed by lmkd, or on Android 17 by the memory limiter.

It matters because a large part of an app's footprint can be native, invisible to Java heap dumps' shallow sizes, and fatal without a crash report. Look at `Native Heap` in `dumpsys meminfo`, the "Native Size" and "Retained Native Size" columns in the Profiler's heap dump, and native allocation recording in the Profiler or Perfetto.

### Q12. How should an app handle `onTrimMemory` in 2026?

Register a `ComponentCallbacks2` (an `Application`, `Activity` and `Service` already are one) and react to two levels:

- `TRIM_MEMORY_UI_HIDDEN`: the user can no longer see your UI. Release memory that only the UI needs: screen-specific bitmap caches, large view or composition caches, decoded preview images.
- `TRIM_MEMORY_BACKGROUND`: the process is in the background LRU list. Release anything that can be rebuilt cheaply: in-memory caches of network data, pooled buffers.

Since Android 14 the other legacy levels (`RUNNING_LOW`, `MODERATE`, `COMPLETE` and so on) are not delivered, so code that only handled `TRIM_MEMORY_RUNNING_CRITICAL` effectively does nothing on modern devices. Compare with `>=` rather than equality, so a higher level also triggers the lower release.

> [!SENIOR]
> Trimming in the background directly reduces how often the app is killed, and fewer kills means more warm starts. I connect it to a product metric: on low-RAM devices we track the ratio of cold to warm starts, and memory trimming plus leak fixes move that ratio more than micro-optimising `Application.onCreate`.

### Q13. What changes with the Android 17 memory limits, and how do you prepare?

Android 17 enforces per-app memory limits derived from the device's total RAM, aimed at leaks and outliers. An app that exceeds its limit is killed with no stack trace. You can detect it after the fact through `ApplicationExitInfo`: on API 37.0 and 37.1 the reason is `REASON_OTHER` with `"MemoryLimiter:AnonSwap"` in the description, and API 37.2 adds a dedicated `REASON_MEMORY_LIMITER`, so check for both.

Preparation:

1. **Baseline**: measure PSS for key journeys with `dumpsys meminfo` and the Profiler, on a low-RAM device.
2. **Detect**: on each start, read recent exit reasons and report memory-limiter exits with their `pss`, `rss` and `importance` to analytics.
3. **Reproduce**: `adb shell am memory-limiter manual <pid> <MB>` to force a tight limit, `am memory-limiter status` to see the limits on visible and non-visible processes.
4. **Capture**: use `ProfilingManager` with `TRIGGER_TYPE_ANOMALY` to get a heap dump just before the kill from real users.
5. **Fix**: leaks first (they are what the limiter targets), then image decoding sizes and caches, then native allocations.

Because the limiter measures anonymous memory plus swap, native leaks count as much as Java ones.

### Q14. Does calling `System.gc()` ever help?

In app code, practically never. It requests a full, compacting collection, which is the most expensive kind, it may be ignored or deferred, and it bypasses the runtime's heuristics (including the new time-based triggering that balances GC CPU against wasted memory across the device). Calling it before a heavy screen just moves a pause to a different moment.

Legitimate uses are in tests and tooling: a leak detector that wants to give the GC a chance to clear weak references before deciding an object is retained (LeakCanary does exactly this), or a benchmark that wants a clean state between iterations. Even there it is a hint, which is why tools also wait and retry.

### Q15. What is allocation churn, where does it hide in Kotlin, and how do you find it?

Allocation churn is a high rate of short-lived allocations. Each one is cheap, but the collector's work scales with bytes allocated, so churn in hot paths (drawing, scrolling, animation, tight loops on large lists) causes frequent collections and occasional main-thread waits for GC.

Hidden sources in Kotlin:

| Code | Hidden allocation |
| --- | --- |
| `list.forEach { }`, `for (x in list)` | An `Iterator` (loops over arrays and `list.indices` compile to an indexed loop) |
| `val n: Int? = ...`, `List<Int>`, generic `T` | Boxing to `Integer` above the -128 to 127 cache |
| A lambda capturing a local `var` | A `Ref` wrapper plus the lambda object |
| `"x=$x y=$y"` in a log call that is filtered out | A `StringBuilder` and a `String` anyway |
| `list.map { }.filter { }.first()` | An intermediate `ArrayList` per step |
| `copy()` on a large data class per frame | A full new object each call |
| `vararg` calls | A new array every call |

To find it: the Profiler's "Track Memory Consumption (Java/Kotlin Allocations)" task, or Perfetto's ART allocation profiling, during the interaction that janks. Sort by allocation count, look for your package in hot stacks. Then hoist objects, use primitive arrays, indexed loops, `inline` higher-order functions (which do not allocate lambda objects), and guard log formatting behind a level check.

### Q16. How do you read `adb shell dumpsys meminfo`?

It gives a per-process breakdown and an App Summary. In the App Summary:

- **Java Heap**: managed heap pages, plus zygote and image pages attributed to the app.
- **Native Heap**: `malloc` memory, including bitmap pixels on API 26+.
- **Code**: mapped DEX, OAT and `.so` files. Mostly clean, file-backed and reclaimable.
- **Stack**: thread stacks. Grows with thread count.
- **Graphics**: GPU memory for surfaces and textures (depends on the driver reporting).
- **Private Other / System**: everything else, and shared system memory attributed to you.
- **TOTAL PSS** (and **TOTAL RSS** on recent versions).

PSS divides shared pages by the number of processes using them, so it is the fairest single number for "RAM this app costs". RSS counts shared pages fully, so it overstates. USS (only private pages) is what you would get back by killing the process. The bottom of the output also lists object counts such as Views, Activities, AppContexts and ViewRootImpl, which is a cheap leak check: if `Activities` keeps growing as you navigate back and forth, you are leaking activities.

### Q17. The app has `OutOfMemoryError` crashes on low-end devices only. How do you investigate?

First, read the crash stacks, but do not trust the allocating frame: the thread that throws is the one that asked for the last byte, often an innocent decode or `ArrayList.grow`. The real question is what is **retained**.

1. **Group by device RAM and `memoryClass`**: if crashes cluster on devices with a 128 MB or lower class, the issue is working set size, not a single bug.
2. **Reproduce** on a low-RAM device or emulator profile, with the same journey. Take heap dumps after repeating the journey several times.
3. **Retained size**: sort by retained size, check for duplicated bitmaps, multiple instances of screens (leaks), and large collections (unbounded caches, in-memory logs, paging lists that never drop pages).
4. **Production heap dumps**: `ProfilingManager` on Android 17 (`TRIGGER_TYPE_OOM`, API 37) can capture a Java heap dump at an `OutOfMemoryError` and deliver it on the next start; LeakCanary's release build integrations can upload analysis results.
5. **Fix by category**: leaks (screens retained after close), oversize decoding, unbounded caches, loading full lists instead of paging.

> [!SENIOR]
> A senior answer separates "we hold too much at once" (budget problem: image sizes, cache sizes, paging) from "we never let go" (leak problem: retained screens). The fixes and owners are different: the first is an architecture decision for the feed or media pipeline, the second is usually a lifecycle bug in one feature.

### Q18. Design a memory strategy for an image-heavy feed that must run well on 2 GB devices.

Start from a budget, not from code. Read `memoryClass` and `isLowRamDevice` at startup and derive budgets: the memory cache gets a fraction of the Java heap figure as a proxy for overall headroom, and the disk cache absorbs the rest. On low-RAM devices reduce prefetch distance, decode smaller thumbnails and disable animated formats by default.

Pipeline rules:

- **Decode to target size** always. The server should also provide several sizes (or a resizing CDN) so the client never downloads a 4000 pixel image for a 360 dp card.
- **Formats**: `RGB_565` for opaque thumbnails where acceptable, `HARDWARE` bitmaps for display, avoid `RGBA_F16` unless the content is HDR.
- **Two-tier memory cache**: strongly held LRU sized in bytes, plus weakly held active images so on-screen images do not count twice.
- **Lists**: Paging with placeholders and a bounded number of pages in memory; Compose `LazyColumn` with stable keys (state follows the item) and `contentType` (compositions are reused between similar items).
- **Pressure**: trim on `UI_HIDDEN` and `BACKGROUND`, and cancel prefetch work when the screen stops.
- **Observability**: RSS per journey in benchmark CI (Macrobenchmark with memory metrics), exit reasons in production broken down by device RAM, and the Android 17 memory-limiter reason as its own metric.

The trade-off to state: more aggressive caching gives smoother scrolling on high-end devices but more background kills and limiter kills on low-end ones, so the budget must scale with the device, not be one number.

## Problem solving

### Problem 1: Size a bitmap cache and predict its behaviour

A device reports `memoryClass = 192`. Your feed shows thumbnails at 360 x 360 pixels and a detail image at 1080 x 1350 pixels. You allocate one eighth of the heap class to the memory cache. How many thumbnails and detail images fit, in `ARGB_8888` and in `RGB_565`, and what would you change?

#### Solution

Budget: 192 MB / 8 = 24 MB = 25,165,824 bytes (treating MB as MiB, which is what `memoryClass` reports).

| Image | ARGB_8888 | Fits in 24 MiB | RGB_565 | Fits in 24 MiB |
| --- | --- | --- | --- | --- |
| Thumbnail 360 x 360 | 518,400 bytes | 48 | 259,200 bytes | 97 |
| Detail 1080 x 1350 | 5,832,000 bytes | 4 | 2,916,000 bytes | 8 |

Observations to say out loud:

- A typical phone screen shows 6 to 12 thumbnails, so 48 thumbnails is a few screens of scroll history: good enough for fast back-scrolling.
- Four detail images is tight if the detail screen is a pager. Either shrink the detail size to the actual displayed pixels, decode details as `HARDWARE` bitmaps (they do not need CPU access), or give the pager its own small cache that is cleared when the pager closes.
- If the same image is shown as a thumbnail and as a detail, key the cache by URL **and** size, otherwise the large one evicts many small ones or the small one is upscaled.

```kotlin
fun bytesFor(width: Int, height: Int, bytesPerPixel: Int): Long =
    width.toLong() * height * bytesPerPixel           // Long: 20000*20000*8 overflows Int

fun capacity(budgetBytes: Long, width: Int, height: Int, bpp: Int): Long =
    budgetBytes / bytesFor(width, height, bpp)

// capacity(24L * 1024 * 1024, 360, 360, 4) == 48
```

Complexity is trivial; the point is the reasoning. A cache sized in entries would have been wrong by a factor of 11 between thumbnails and details.

### Problem 2: A two-tier image cache that never double counts on-screen images

Implement a cache where images currently displayed are tracked weakly (so they are not evicted while visible and not counted in the LRU budget), and images no longer displayed move into a byte-sized LRU. It must respond to trim levels.

#### Solution

```kotlin
import android.content.ComponentCallbacks2
import android.graphics.Bitmap
import android.util.LruCache
import java.lang.ref.ReferenceQueue
import java.lang.ref.WeakReference

class TwoTierImageCache(maxBytes: Int) {

    // Tier 1: images in use, held weakly. A screen holding the Bitmap keeps it alive.
    private val queue = ReferenceQueue<Bitmap>()
    private class ActiveRef(val key: String, bitmap: Bitmap, q: ReferenceQueue<Bitmap>) :
        WeakReference<Bitmap>(bitmap, q) {
        var users = 1   // the same image can be on screen in several places
    }
    private val active = HashMap<String, ActiveRef>()

    // Tier 2: recently used but not displayed, strongly held, budgeted in bytes.
    private val lru = object : LruCache<String, Bitmap>(maxBytes) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
    }

    @Synchronized
    fun acquire(key: String): Bitmap? {
        purgeCleared()
        active[key]?.let { ref -> ref.get()?.let { ref.users++; return it } }   // already on screen somewhere
        val fromLru = lru.remove(key) ?: return null    // promote from LRU to active
        active[key] = ActiveRef(key, fromLru, queue)
        return fromLru
    }

    /** After a decode. Show the returned bitmap: if another caller was faster, its copy wins. */
    @Synchronized
    fun putActive(key: String, bitmap: Bitmap): Bitmap {
        acquire(key)?.let { return it }
        active[key] = ActiveRef(key, bitmap, queue)
        return bitmap
    }

    /** Called when a view or composable stops displaying the image. */
    @Synchronized
    fun release(key: String) {
        val ref = active[key] ?: return
        if (--ref.users > 0) return                     // still displayed elsewhere
        active.remove(key)
        ref.get()?.let { lru.put(key, it) }             // now counts against the budget
    }

    @Synchronized
    fun onTrimMemory(level: Int) {
        when {
            level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND -> lru.evictAll()
            level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> lru.trimToSize(lru.maxSize() / 2)
        }
    }

    private fun purgeCleared() {
        while (true) {
            val ref = queue.poll() as ActiveRef? ?: break
            // Only remove if the map still points at this exact reference.
            if (active[ref.key] === ref) active.remove(ref.key)
        }
    }
}
```

Trade-offs:

- `acquire`, `putActive` and `release` are O(1) amortised; purging is proportional to the number of cleared references since the last call.
- If a caller forgets `release`, the image is not lost: when the screen drops it, the weak reference is cleared and the entry purged. It simply never enters the LRU, which costs a reload later, not a leak.
- `@Synchronized` is fine because each operation is tiny; a heavily contended pipeline would shard by key or confine the cache to one dispatcher. Glide's "active resources" plus memory cache follows the same idea.

### Problem 3: Report silent memory kills on the next launch

Users on Android 17 devices report "the app restarts when I come back to it", with no crash in your reporter. Write the startup code that detects memory-related exits since the last launch and reports each once, with the memory figures at death.

#### Solution

```kotlin
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.core.content.edit

private const val PREFS = "exit_reasons"
private const val KEY_LAST_SEEN = "last_seen_timestamp"
private const val REASON_MEMORY_LIMITER_CODE = 17   // ApplicationExitInfo.REASON_MEMORY_LIMITER, API 37.2+

data class MemoryExit(
    val kind: String,
    val pssKb: Long,
    val rssKb: Long,
    val importance: Int,     // e.g. IMPORTANCE_FOREGROUND, IMPORTANCE_CACHED
    val timestamp: Long,
)

fun reportMemoryExits(context: Context, send: (MemoryExit) -> Unit) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return      // API 30+
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val lastSeen = prefs.getLong(KEY_LAST_SEEN, 0L)

    val exits = context.getSystemService(ActivityManager::class.java)
        .getHistoricalProcessExitReasons(context.packageName, 0, 16)
        .filter { it.timestamp > lastSeen }                         // report each exit once

    exits.forEach { info ->
        val kind = when {
            info.reason == REASON_MEMORY_LIMITER_CODE -> "memory_limiter"
            info.reason == ApplicationExitInfo.REASON_OTHER &&
                info.description?.contains("MemoryLimiter:AnonSwap") == true -> "memory_limiter"
            info.reason == ApplicationExitInfo.REASON_LOW_MEMORY -> "lmk"
            else -> null
        } ?: return@forEach
        send(MemoryExit(kind, info.pss, info.rss, info.importance, info.timestamp))
    }

    exits.maxOfOrNull { it.timestamp }?.let { newest ->
        prefs.edit { putLong(KEY_LAST_SEEN, newest) }
    }
}
```

Run it off the main thread shortly after startup (it makes a Binder call and reads storage). Points to mention:

- The list is newest first and bounded by the system, so the persisted timestamp prevents double reporting across launches.
- `importance` distinguishes "killed while the user was looking at it" (urgent: a foreground leak or a huge spike) from "killed while cached" (normal lmk behaviour, interesting only as a rate).
- `REASON_LOW_MEMORY` is only reported reliably where `ActivityManager.isLowMemoryKillReportSupported()` is true, so compare rates by device, not absolute counts.
- Pair the metric with `ProfilingManager` anomaly heap dumps for a sample of users to find what was retained.

## Recap

- An app has several memory regions; the Java heap limit covers only managed objects, while bitmaps (API 26+) and NDK memory are native and can kill the process without an exception.
- ART is a tracing collector: liveness means reachable from a GC root (stacks, threads, statics, JNI globals, system classes), so cycles are fine and leaks are always "reachable but no longer needed".
- Collectors evolved from Dalvik mark-sweep to CMS, Concurrent Copying with a read barrier, generational CC, Concurrent Mark-Compact using `userfaultfd`, and generational CMC (Android 16 QPR2 and 17). Pauses are short; jank comes from allocation rate and GC waits.
- Generational collection makes short-lived garbage cheap and leaks visible as a rising baseline after full collections.
- Weak references for back-references you do not own, `LruCache` sized in bytes instead of soft references, `Cleaner` (API 33+) instead of `finalize()`, and explicit `close()` for real resources.
- Read `memoryClass`; avoid `largeHeap` as a fix; decode bitmaps at display size and pick the cheapest config.
- Handle `TRIM_MEMORY_UI_HIDDEN` and `TRIM_MEMORY_BACKGROUND`; other trim levels are not delivered since Android 14.
- Android 17 kills apps over a RAM-based memory limit with no stack trace: detect with `ApplicationExitInfo` (`MemoryLimiter:AnonSwap`, then `REASON_MEMORY_LIMITER` on 37.2), reproduce with `am memory-limiter`, capture with `ProfilingManager` anomaly triggers.
- Measure with `dumpsys meminfo` (PSS), Profiler heap dumps (retained size, native size, duplicate bitmaps) and allocation tracking, not with `Runtime.totalMemory()`.
