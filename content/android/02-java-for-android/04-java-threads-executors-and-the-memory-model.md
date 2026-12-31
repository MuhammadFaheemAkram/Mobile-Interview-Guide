---
title: Java Threads, Executors & the Memory Model
summary: Threads and their states on ART, thread pools and rejection, Future and CompletableFuture, synchronized, volatile, happens-before, atomics, locks and synchronisers, liveness failures, double-checked locking, ThreadLocal, and how all of it maps onto Kotlin coroutines.
level: advanced
tags: [android, java, concurrency, threads, executors, jmm, volatile, synchronized, atomics, coroutines]
checked: 2026-12-23
---

## Overview

Every Android app is a multithreaded JVM-style program. Coroutines hide most of the plumbing, but underneath them are ordinary `java.lang.Thread` objects, thread pools, locks and the Java Memory Model (JMM). Large codebases still contain `ExecutorService`, `synchronized` and `AtomicInteger`, SDKs you integrate expose `Future` and callbacks on their own threads, and a crash or ANR trace is a list of Java threads in Java states.

Interviewers use this topic for three reasons. First, it tests whether you understand **why** concurrent code breaks: visibility and reordering, not only "two threads write at once". Second, the classic questions (`volatile` versus `synchronized`, double-checked locking, deadlock, thread pool sizing) are quick filters for depth. Third, senior interviews connect it to coroutines: what `Dispatchers.IO` really is, why `synchronized` around a suspension point does not compile, why a `ReentrantLock` held across `delay` blows up, and when `@Volatile` is enough.

This page owns the Java concurrency primitives and the memory model. The Looper, Handler and main thread live in Concurrency & Coroutines (threads, Looper and Handler), and coroutine-specific locking (`Mutex`, `limitedParallelism(1)`) lives in the shared mutable state topic of the same section.

## How it works under the hood

### A Java thread on ART is a Linux thread

On ART, every `java.lang.Thread` you start is backed by a native pthread, which is a schedulable Linux task. There are no green threads. That has direct consequences:

- A thread costs a real stack (reserved virtual memory, committed as it grows), a kernel task, and an ART `Thread` structure with its own allocation buffer and JNI state. Creating thousands of threads is a memory and scheduling problem, which is why pools exist.
- Scheduling is done by the Linux fair scheduler (CFS, or EEVDF on newer kernels) using **nice values** and cgroups. Android moves app threads between cgroups depending on whether the app is in the foreground, so a background app's threads get less CPU regardless of what you set.
- `Thread.setPriority(int)` maps the 1 to 10 Java scale onto nice values, but the Android-native way is `android.os.Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)` (nice 10), called on the worker thread itself. `HandlerThread` runs at default priority unless you pass one to its constructor. Worker threads competing at default priority with the main thread and the RenderThread cause jank.
- The main thread is just a thread whose `Looper` is the main looper. Nothing in the JMM treats it specially.

### Thread states

`Thread.getState()` returns one of six states. ANR traces print ART's own, slightly finer names for the same thing (`Blocked`, `Waiting`, `TimedWaiting`, `Sleeping`, `Native`), so knowing them helps when reading a trace.

```mermaid
stateDiagram-v2
  [*] --> NEW
  NEW --> RUNNABLE : start
  RUNNABLE --> BLOCKED : waits to enter a synchronized block
  BLOCKED --> RUNNABLE : monitor acquired
  RUNNABLE --> WAITING : wait, join, LockSupport.park
  WAITING --> RUNNABLE : notify, unpark, joined thread ends
  RUNNABLE --> TIMED_WAITING : sleep, wait with timeout, parkNanos
  TIMED_WAITING --> RUNNABLE : timeout or signal
  RUNNABLE --> TERMINATED : run returns or throws
  TERMINATED --> [*]
```

| State | Meaning | Typical cause in an Android trace |
| --- | --- | --- |
| `NEW` | Created, `start()` not called | Rarely seen |
| `RUNNABLE` | Running or ready to run on a CPU (includes blocking native I/O) | A thread doing work or stuck in a socket read |
| `BLOCKED` | Waiting to acquire a monitor (`synchronized`) | Main thread blocked on a lock held by a worker: a classic ANR |
| `WAITING` | Parked with no timeout | Idle pool worker in `LinkedBlockingQueue.take()`, `Future.get()` |
| `TIMED_WAITING` | Parked with a timeout | `Thread.sleep`, `poll(timeout)`. An idle `Looper` in `MessageQueue.nativePollOnce` is not here: it shows as `Native` |
| `TERMINATED` | `run()` finished | Dead thread object |

Two details matter in interviews. A thread blocked in a native socket read is `RUNNABLE` from Java's point of view (an ANR trace prints `Native`). And `ReentrantLock` waiters show as `WAITING` (they park), not `BLOCKED`, because only monitors produce `BLOCKED`.

`start()` can be called once. Calling `run()` directly runs the body on the **current** thread, which is a well-known bug and a common trick question.

### Runnable, Callable and Future

- `Runnable.run()` returns nothing and cannot throw checked exceptions.
- `Callable<V>.call()` returns a value and may throw `Exception`.
- `ExecutorService.submit(...)` returns a `Future<V>`: a handle you can `get()` (blocking), `get(timeout, unit)`, `cancel(mayInterruptIfRunning)`, `isDone()`.

`Future.cancel(true)` only **interrupts** the worker thread. If the task does not check `Thread.interrupted()` or call an interruptible blocking method (`sleep`, `wait`, `BlockingQueue.take`, interruptible channels), it keeps running. This is the same cooperative model as coroutine cancellation, one level lower.

### ThreadPoolExecutor: the algorithm

Every factory in `Executors` builds a `ThreadPoolExecutor` (or a `ScheduledThreadPoolExecutor` or `ForkJoinPool`). Its constructor has the knobs:

```java
new ThreadPoolExecutor(
    corePoolSize,      // threads kept even when idle
    maximumPoolSize,   // hard cap on threads
    keepAliveTime, unit, // how long threads above core may idle before dying
    workQueue,         // where tasks wait
    threadFactory,     // names, priority, daemon flag, uncaught handler
    rejectedHandler);  // what happens when queue and pool are both full
```

`execute(task)` follows a fixed order that surprises many people:

```mermaid
flowchart TD
  A["execute task"] --> B["running threads below corePoolSize?"]
  B -->|"yes"| C["start a new core thread with this task"]
  B -->|"no"| D["workQueue.offer succeeds?"]
  D -->|"yes"| E["task waits in the queue"]
  D -->|"no, queue full"| F["threads below maximumPoolSize?"]
  F -->|"yes"| G["start a non-core thread with this task"]
  F -->|"no"| H["RejectedExecutionHandler"]
```

The consequence: **threads above the core size are only created when the queue is full**. With an unbounded `LinkedBlockingQueue`, the queue is never full, so `maximumPoolSize` is ignored and the pool never grows past `corePoolSize`.

| Factory | Core / max | Queue | Risk |
| --- | --- | --- | --- |
| `newFixedThreadPool(n)` | n / n | Unbounded `LinkedBlockingQueue` | Queue grows without limit under load: memory and latency |
| `newCachedThreadPool()` | 0 / `Integer.MAX_VALUE`, 60 s keep-alive | `SynchronousQueue` (no capacity) | One thread per concurrent task: thread explosion |
| `newSingleThreadExecutor()` | 1 / 1 | Unbounded | Serial, good for confinement, unbounded backlog |
| `newScheduledThreadPool(n)` | n / unbounded in theory | Delay queue | Unbounded queue; a fixed-rate task slower than its period runs late, back to back |
| `newWorkStealingPool()` | `ForkJoinPool` | Per-worker deques | Fine for CPU work, wrong for blocking I/O |

Rejection policies:

| Policy | Behaviour | When it fits |
| --- | --- | --- |
| `AbortPolicy` (default) | Throws `RejectedExecutionException` | You want overload to be loud |
| `CallerRunsPolicy` | Runs the task on the submitting thread | Natural back-pressure for producers; never if the caller is the main thread |
| `DiscardPolicy` | Silently drops the new task | Lossy telemetry |
| `DiscardOldestPolicy` | Drops the head of the queue, retries | "Latest wins" work such as previews |

### Sizing a pool

There is no magic number, but the reasoning is standard:

- **CPU-bound work** (image decoding, JSON parsing, diffing): about the number of cores. More threads only add context switches. `Runtime.getRuntime().availableProcessors()` gives the count.
- **Blocking I/O**: threads mostly wait, so more threads raise throughput. A rough formula is `threads = cores * (1 + waitTime / computeTime)`. On a phone the real limit is usually elsewhere: OkHttp's dispatcher caps concurrent requests (64 total and 5 per host by default), and SQLite allows one writer at a time.
- **Mixed pools are a trap**: a CPU task queued behind 20 blocked I/O tasks waits for no good reason. Separate pools (or, in coroutines, `Default` versus `IO`) keep the two from starving each other.

Lifecycle: `shutdown()` stops accepting tasks and lets queued ones finish; `shutdownNow()` interrupts workers and returns the queued tasks; `awaitTermination` waits. An app-wide pool usually lives for the process, but a pool created per screen or per request must be shut down or it leaks threads.

### Exceptions in pools

- With `execute(runnable)`, an uncaught exception kills that worker thread and reaches the thread's `UncaughtExceptionHandler`. On Android the default handler crashes the app.
- With `submit(...)`, the exception is **captured in the `Future`**. Nobody sees it unless someone calls `get()`, which throws `ExecutionException`. "Fire and forget with `submit`" is how background failures disappear silently.

### CompletableFuture

`CompletableFuture<T>` (platform API 24+) is a `Future` you can complete manually and compose:

| Method | Meaning | Coroutine analogue |
| --- | --- | --- |
| `supplyAsync(supplier, executor)` | Start async work | `async(dispatcher) {}` |
| `thenApply(fn)` | Map the result | plain code after `await()` |
| `thenCompose(fn)` | Chain another future (flatMap) | calling another suspend function |
| `thenCombine(other, fn)` | Wait for two and merge | two `async` plus `await` |
| `allOf(...)` / `anyOf(...)` | Join many | `awaitAll()` / `select` |
| `exceptionally(fn)` / `handle(fn)` | Recover | `try`/`catch` |
| `orTimeout(...)` (Java 9, API 31+) | Fail after a timeout | `withTimeout` |

Two traps. The `*Async` methods without an executor run on `ForkJoinPool.commonPool()`, which is sized for CPU work, so blocking I/O there starves everything else that uses it. And `cancel(true)` on a `CompletableFuture` does **not** interrupt the running computation; it only completes the future exceptionally. In Kotlin, `kotlinx-coroutines-core` provides `CompletableFuture.await()` and `future {}` builders for interop (the former `jdk8` integration module was merged into core).

### Monitors and `synchronized`

Every Java object can act as a **monitor**. `synchronized (lock) { ... }` acquires the monitor on entry and releases it on exit, including on exceptions. A `synchronized` method locks `this` (or the `Class` object for static methods).

Properties:

- **Mutual exclusion**: one thread at a time inside blocks guarded by the same monitor.
- **Reentrancy**: the owning thread can enter again; the monitor counts entries.
- **Visibility**: releasing a monitor happens-before every later acquisition of the same monitor (see below). This is the part people forget: `synchronized` is also a memory barrier.
- **`wait`, `notify`, `notifyAll`**: only callable while holding the monitor, otherwise `IllegalMonitorStateException`. `wait()` releases the monitor and parks; it can wake up **spuriously**, so always wait in a `while` loop that rechecks the condition.

ART implements monitors with a **lock word** in the object header: uncontended locking uses a cheap "thin lock" with an atomic operation, and the lock is inflated to a heavier "fat" monitor backed by an OS mutex when there is contention or when `wait` is used. That is why uncontended `synchronized` is cheap and contended `synchronized` is expensive.

Lock on a **private final** object, not on `this` or on a public field. Any code that can see your object can otherwise lock it and deadlock you, and locking on interned strings or boxed `Integer` values shares the lock with unrelated code.

### `volatile`: visibility and ordering, not atomicity

Without synchronisation, the compiler (javac, D8/R8 and ART's JIT and AOT compilers) and the CPU may reorder memory operations and keep values in registers or caches. A thread may never see another thread's write. ARM, which almost every Android device uses, has a **weaker** memory model than x86, so reordering bugs that never appear on a desktop JVM can appear on phones.

A `volatile` field guarantees:

1. **Visibility**: a write is visible to every subsequent read of that field from any thread.
2. **Ordering**: writes before a volatile write cannot be moved after it, and reads after a volatile read cannot be moved before it. So publishing data and then setting a volatile flag makes the data visible to whoever reads the flag.
3. **Atomic reads and writes of `long` and `double`**: without `volatile` the JLS allows a 64-bit write to be split into two 32-bit halves.

It does **not** make compound actions atomic. `count++` on a volatile field is still read, add, write, and two threads can lose an increment.

### The Java Memory Model and happens-before

The JMM does not describe caches. It defines a **happens-before** relation: if action A happens-before action B, then B sees A's effects (and everything that happened-before A). If two accesses to the same variable are not ordered by happens-before and at least one is a write, you have a **data race** and the result is undefined in practice.

| Rule | Happens-before edge |
| --- | --- |
| Program order | Each action in a thread happens-before later actions in the same thread |
| Monitor lock | Unlocking a monitor happens-before every later lock of the same monitor |
| Volatile | A write to a volatile field happens-before every later read of that field |
| Thread start | `thread.start()` happens-before any action in the started thread |
| Thread join | All actions in a thread happen-before another thread returns from `join()` on it |
| Interruption | `interrupt()` happens-before the interrupted thread detects it |
| `java.util.concurrent` | Actions before submitting to an executor, putting into a concurrent collection or releasing a latch happen-before actions after the matching take, get or await |
| Transitivity | A hb B and B hb C implies A hb C |

**Final fields** get a special guarantee: if an object is correctly constructed (its `this` reference does not escape the constructor), every thread that sees a reference to it sees the final fields as set by the constructor, even if the reference was published through a data race. Kotlin `val` properties compile to `final` fields, which is one reason immutable state objects are safe to hand between threads.

```mermaid
sequenceDiagram
  participant W as Worker
  participant M as Memory
  participant UI as MainThread
  W->>M: result = parsedData
  W->>M: volatile ready = true
  Note over W,M: everything before the volatile write is published
  UI->>M: read volatile ready, sees true
  UI->>M: read result
  Note over UI,M: guaranteed to see parsedData
```

### Atomics and CAS

`java.util.concurrent.atomic` classes (`AtomicInteger`, `AtomicLong`, `AtomicBoolean`, `AtomicReference`, field updaters) are built on **compare-and-swap**: "set the value to B only if it is still A", executed as one hardware instruction sequence (load-linked and store-conditional on ARM). A lock-free update is a loop: read, compute, CAS, retry on failure.

- `incrementAndGet`, `getAndUpdate(fn)`, `updateAndGet(fn)` and `accumulateAndGet` hide the loop. The function passed to `updateAndGet` may run several times under contention, so it must be pure.
- **ABA problem**: a value changes A to B and back to A, and a CAS succeeds even though the state changed. `AtomicStampedReference` adds a version stamp. It rarely matters for counters, but it matters for lock-free stacks and queues.
- **`LongAdder`** (API 24+) spreads increments over several cells and sums them on read. Under heavy contention it scales far better than `AtomicLong`; the trade-off is that `sum()` is not an atomic snapshot.
- Kotlin's `MutableStateFlow.update {}` is exactly a CAS loop on the state value.

### Explicit locks and synchronisers

| Tool | What it adds over `synchronized` | Typical use |
| --- | --- | --- |
| `ReentrantLock` | `tryLock`, timed and interruptible acquisition, optional fairness, multiple `Condition`s | Bounded buffers, "skip if busy" |
| `ReentrantReadWriteLock` | Many readers or one writer | Read-heavy caches, config |
| `StampedLock` (API 24+) | Optimistic reads without locking; not reentrant | Hot read paths with rare writes |
| `CountDownLatch` | One-shot gate: wait until N events happened | Tests, waiting for N initialisers |
| `CyclicBarrier` | Reusable rendezvous of N threads | Parallel phases (rare on Android) |
| `Semaphore` | N permits | Limit concurrent decodes or connections |

Always release in `finally`: `lock.lock(); try { ... } finally { lock.unlock(); }`. For read-mostly data that is replaced in bulk (feature flags, remote config), a `volatile` reference to an **immutable** map that writers swap is simpler than a read-write lock: readers take no lock, and the volatile write publishes the new map safely. A read-write lock earns its cost when writes are partial updates of a large structure. A `ReentrantLock` is owned by a **thread**, which is the root of the coroutine problem described below.

### Liveness failures

- **Deadlock**: threads wait for each other forever. It needs four conditions at once (Coffman): mutual exclusion, hold and wait, no preemption, circular wait. The practical fix is to break circular wait with a **global lock order**, or to use `tryLock` with a timeout, or to avoid holding a lock while calling foreign code (listeners, callbacks).
- **Livelock**: threads keep reacting to each other and make no progress, for example two retries that back off and collide forever. Fix with randomised backoff.
- **Starvation**: a thread never gets the resource, for example a CPU task stuck in a pool filled by blocked I/O tasks, or writers starved by a steady stream of readers. Fix with separate pools, fairness or bounded work.

On Android the most common deadlock shape is **main thread waits on a worker that waits on the main thread**: a worker holds a lock and posts to the main thread with a blocking call, while the main thread tries to take the same lock. It shows up as an ANR with the main thread `BLOCKED`.

### Double-checked locking

The pattern checks a field without the lock, then locks and checks again. Without `volatile` it is **broken**: the write of the reference can become visible before the writes performed by the constructor, so another thread can see a non-null reference to a half-constructed object. Since Java 5, declaring the field `volatile` fixes it. The **initialisation-on-demand holder** idiom avoids the question entirely, because class initialisation is thread-safe by specification. In Kotlin, `by lazy` (default mode `SYNCHRONIZED`) generates a correct double-checked lock with a volatile field, and `object` declarations use class initialisation.

### ThreadLocal

`ThreadLocal<T>` gives each thread its own copy of a value, stored in a map on the `Thread` object. Android itself relies on it: `Looper.myLooper()` reads a `ThreadLocal<Looper>`, which is why `Looper.prepare()` is per thread.

Pitfalls: values live as long as the thread, so on a **pooled** thread they leak across tasks (stale user IDs, request context) and can keep large objects alive. Always `remove()` in a `finally`. And thread-local state does not follow coroutines, which hop threads: use a `CoroutineContext` element, or `ThreadLocal.asContextElement()` from kotlinx.coroutines, which installs the value on whichever thread runs the coroutine.

### How this maps onto Kotlin coroutines

| Java concept | Kotlin and coroutines |
| --- | --- |
| `volatile` field | `@Volatile var` |
| `synchronized` method | `@Synchronized fun` |
| `synchronized (lock) {}` | `synchronized(lock) {}` inline function from the stdlib |
| `wait` / `notify` | Not on `Any`; cast to `java.lang.Object` (avoid in new code) |
| `ExecutorService` | `executor.asCoroutineDispatcher()`, which you must `close()` |
| `Future.get()` blocking | `Deferred.await()` suspending |
| `CompletableFuture` | `future.await()` and the `future {}` builder |
| `Semaphore` | `kotlinx.coroutines.sync.Semaphore` (suspends instead of blocking) |
| `ReentrantLock` | `Mutex` (suspends, **not** reentrant) |
| `ThreadLocal` | `CoroutineContext` element or `asContextElement()` |
| Interruption | Cancellation; `runInterruptible {}` bridges the two |

`Dispatchers.Default` and `Dispatchers.IO` are **not** `ExecutorService`s. They share one kotlinx.coroutines `CoroutineScheduler`, a work-stealing pool. `Default` is limited to the number of CPU cores (at least 2); `IO` is a view of the same threads with a separate limit of 64 or the number of cores, whichever is larger. Switching from `Default` to `IO` often does not change the thread at all. Custom dispatchers built from Java executors (`Executors.newFixedThreadPool(4).asCoroutineDispatcher()`) behave like the executor underneath.

Two compile-time and run-time facts interviewers like:

- A suspension point inside `synchronized(lock) {}` is a **compile error** ("suspension point is inside a critical section"), because the coroutine might resume on another thread that does not own the monitor.
- A `ReentrantLock` taken before `delay()` and released after it compiles fine, but if the coroutine resumes on a different thread, `unlock()` throws `IllegalMonitorStateException`. Even if it resumes on the same thread, every other thread that needs the lock is blocked for the whole suspension, while another coroutine on the owning thread walks straight in, because the lock is reentrant per thread. Use `Mutex.withLock {}` instead.

## Code examples

### A well-configured thread pool for disk work

```java
import android.os.Process;
import android.util.Log;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionHandler;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

public final class DiskExecutor {

    private static final String TAG = "DiskExecutor";

    /** Names threads, lowers their priority and logs crashes before passing them on. */
    private static final class NamedFactory implements ThreadFactory {
        private final AtomicInteger count = new AtomicInteger();
        private final String prefix;

        NamedFactory(String prefix) { this.prefix = prefix; }

        @Override
        public Thread newThread(Runnable task) {
            Thread thread = new Thread(() -> {
                // Background priority keeps disk work from competing with the UI thread.
                Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
                task.run();
            }, prefix + "-" + count.incrementAndGet());
            thread.setUncaughtExceptionHandler((t, e) -> {
                Log.e(TAG, "Uncaught in " + t.getName(), e);
                // Hand over to the app-wide handler, or the crash is swallowed and never reported.
                Thread.UncaughtExceptionHandler fallback = Thread.getDefaultUncaughtExceptionHandler();
                if (fallback != null) fallback.uncaughtException(t, e);
            });
            return thread;
        }
    }

    public static ThreadPoolExecutor create() {
        int cores = Runtime.getRuntime().availableProcessors();
        RejectedExecutionHandler onOverload = (task, pool) -> {
            // Bounded queue full and max threads busy: fail loudly instead of growing forever.
            throw new java.util.concurrent.RejectedExecutionException(
                    "Disk queue full: active=" + pool.getActiveCount()
                            + " queued=" + pool.getQueue().size());
        };
        ThreadPoolExecutor pool = new ThreadPoolExecutor(
                2,                                // core threads
                Math.max(2, Math.min(cores, 4)),  // grow only when the queue is full
                30, TimeUnit.SECONDS,             // idle non-core threads die after 30 s
                new ArrayBlockingQueue<>(128),    // bounded: back-pressure instead of OOM
                new NamedFactory("disk"),
                onOverload);
        pool.allowCoreThreadTimeOut(true);        // let even core threads die when idle
        return pool;
    }

    private DiskExecutor() { }
}
```

The bounded queue is the important choice: it makes the maximum pool size meaningful and turns overload into a visible error instead of unbounded memory growth.

### Visibility: the stop flag that never stops

```java
public final class Poller implements Runnable {

    // Without volatile, the JIT may hoist the read out of the loop:
    // while (!stopped) becomes if (!stopped) while (true).
    private volatile boolean stopped;

    @Override
    public void run() {
        while (!stopped) {
            pollOnce();
        }
    }

    public void stop() {
        stopped = true;   // volatile write: visible to the polling thread's next read
    }

    private void pollOnce() { /* network call, parse, publish */ }
}
```

This is the textbook visibility bug. It can work for months on one device and hang on another, because whether the read is hoisted depends on JIT or AOT decisions.

### Lost updates and three fixes

```java
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.LongAdder;

final class Counters {

    private int racy;                              // broken: ++ is read, add, write
    private int locked;                            // fix 1: monitor
    private final Object lock = new Object();
    private final AtomicInteger atomic = new AtomicInteger();  // fix 2: CAS
    private final LongAdder adder = new LongAdder();           // fix 3: striped, API 24+

    void hit() {
        racy++;                                    // two threads can both read 41 and write 42
        synchronized (lock) { locked++; }
        atomic.incrementAndGet();
        adder.increment();
    }

    int snapshot() {
        synchronized (lock) { return locked; }     // reads need the lock too, for visibility
    }
}
```

Run `hit()` from 8 threads 100,000 times each and `racy` usually ends below 800,000. The others are exact. Note that reading `locked` without the lock would be a data race even though every write is locked.

### Double-checked locking done right, and the better options

```java
public final class AnalyticsClient {

    // volatile is what makes double-checked locking correct since Java 5.
    private static volatile AnalyticsClient instance;

    public static AnalyticsClient get(android.content.Context context) {
        AnalyticsClient local = instance;          // one volatile read on the fast path
        if (local == null) {
            synchronized (AnalyticsClient.class) {
                local = instance;
                if (local == null) {
                    local = new AnalyticsClient(context.getApplicationContext());
                    instance = local;              // volatile write publishes a fully built object
                }
            }
        }
        return local;
    }

    private AnalyticsClient(android.content.Context appContext) { /* ... */ }
}

/** Holder idiom: lazy and thread-safe because class initialisation is. No volatile needed. */
final class Clock {
    private Clock() { }
    private static final class Holder { static final Clock INSTANCE = new Clock(); }
    static Clock get() { return Holder.INSTANCE; }
}
```

```kotlin
// Kotlin equivalents. by lazy generates a volatile field plus a synchronized double check.
class Repository(private val api: Api) {
    val formatter by lazy { buildExpensiveFormatter() }
    // LazyThreadSafetyMode.PUBLICATION: may compute twice, first CAS wins. NONE: single thread only.
    val parser by lazy(LazyThreadSafetyMode.PUBLICATION) { buildParser() }
}

object Clock            // class initialisation, like the holder idiom
```

The local variable in the Java version is a small optimisation: it reads the volatile field once on the fast path instead of twice.

### Composing with CompletableFuture on an explicit executor

```java
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;

final class ProfileLoader {

    private final Executor io;
    private final Api api;

    ProfileLoader(Executor io, Api api) { this.io = io; this.api = api; }

    CompletableFuture<Screen> load(String userId) {
        CompletableFuture<User> user = CompletableFuture.supplyAsync(() -> api.user(userId), io);
        CompletableFuture<Stats> stats = CompletableFuture.supplyAsync(() -> api.stats(userId), io);
        return user
                .thenCombine(stats, Screen::new)              // wait for both, merge
                .orTimeout(5, TimeUnit.SECONDS)               // Java 9 API, available on API 31+
                .exceptionally(error -> Screen.error(error)); // recover in one place
    }

    interface Api { User user(String id); Stats stats(String id); }
    record User(String name) { }
    record Stats(int posts) { }
    record Screen(User user, Stats stats, Throwable error) {
        Screen(User user, Stats stats) { this(user, stats, null); }
        static Screen error(Throwable t) { return new Screen(null, null, t); }
    }
}
```

```kotlin
// The same in coroutines (failures and the timeout are thrown to the caller), plus interop with an SDK that still returns CompletableFuture.
suspend fun loadScreen(api: SuspendApi, legacySdk: LegacySdk, id: String): Screen =
    withTimeout(5_000) {
        coroutineScope {
            val user = async { api.user(id) }
            val stats = async { legacySdk.stats(id).await() }  // CompletableFuture.await() from kotlinx-coroutines-core
            Screen(user.await(), stats.await())
        }
    }
```

Passing `io` explicitly keeps blocking calls off `ForkJoinPool.commonPool()`. The coroutine version gets cancellation for free: if the scope is cancelled, `await()` cancels the future (which, as above, does not interrupt work the SDK has already started).

### Breaking a deadlock with a lock order

```java
final class Account {
    final long id;
    long balance;
    Account(long id, long balance) { this.id = id; this.balance = balance; }
}

final class Transfers {

    /** Thread A: transfer(a, b). Thread B: transfer(b, a). Without ordering, each holds one lock forever. */
    static void transfer(Account from, Account to, long amount) {
        Account first = from.id < to.id ? from : to;    // global order by id breaks circular wait
        Account second = first == from ? to : from;
        synchronized (first) {
            synchronized (second) {
                if (from.balance < amount) throw new IllegalStateException("Insufficient funds");
                from.balance -= amount;
                to.balance += amount;
            }
        }
    }
}
```

### Bridging a legacy executor into coroutines

```kotlin
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext

class LegacyCryptoBridge(private val engine: NativeCryptoEngine) : AutoCloseable {

    // The native engine is not thread-safe: confine every call to one thread.
    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "crypto") }
    private val dispatcher = executor.asCoroutineDispatcher()

    suspend fun encrypt(data: ByteArray): ByteArray = withContext(dispatcher) {
        engine.encrypt(data)            // always on the "crypto" thread
    }

    override fun close() = dispatcher.close()   // shuts the executor down
}

interface NativeCryptoEngine { fun encrypt(data: ByteArray): ByteArray }
```

Thread confinement on a single thread is the simplest correct answer for a non-thread-safe native or legacy object. In pure Kotlin code with no thread affinity, `Dispatchers.Default.limitedParallelism(1)` gives serial execution without a dedicated thread, but it does not guarantee the same thread every time.

## Pitfalls and interview traps

> [!TRAP]
> **"`volatile` makes `count++` thread-safe."** It does not. `volatile` gives visibility and ordering for single reads and writes. `count++` is three operations, so two threads can both read 41 and both write 42. Use `AtomicInteger`, `LongAdder` or a lock.

> [!TRAP]
> **"`synchronized` is only about mutual exclusion."** It is also the visibility mechanism. Releasing a monitor happens-before the next acquisition of the same monitor. A getter that reads a field without the lock while the setter writes under the lock is still a data race.

> [!TRAP]
> **"Double-checked locking is broken in Java."** It was broken before Java 5. With the field declared `volatile` it is correct. Without `volatile`, another thread can see a non-null reference to an object whose constructor writes are not yet visible. Kotlin `by lazy` already generates the correct version.

> [!TRAP]
> **"`newFixedThreadPool(4)` with max 8 will grow to 8 under load."** The factory uses an unbounded queue, and extra threads are only created when the queue rejects an offer. With an unbounded queue that never happens, so the pool stays at 4 and the queue grows instead.

> [!TRAP]
> **"`Future.cancel(true)` stops the task."** It sets the interrupt flag on the worker thread. Code that never checks the flag or calls an interruptible method keeps running. `CompletableFuture.cancel(true)` does not even interrupt. And code that catches `InterruptedException` must restore the flag with `Thread.currentThread().interrupt()`, or it hides the cancellation from its callers, exactly like swallowing `CancellationException` in a coroutine.

> [!WARNING]
> Exceptions thrown inside tasks passed to `submit()` are stored in the returned `Future`. If nobody calls `get()`, the failure is invisible: no crash, no log. Use `execute()` for fire-and-forget work so the uncaught handler sees failures (on Android that means a crash), or catch and report inside the task.

> [!TRAP]
> **"Calling `thread.run()` starts the thread."** It runs the body on the current thread. If that is the main thread, you have just done network or disk work on the UI thread.

> [!WARNING]
> Holding a `ReentrantLock` (or any thread-owned lock) across a suspension point compiles, then fails at runtime with `IllegalMonitorStateException` when the coroutine resumes on another thread, or blocks every other coroutine that needs the lock. `synchronized` around a suspension point is rejected by the compiler for this reason. Use `Mutex`.

> [!TRAP]
> **"`Mutex` is the coroutine version of `ReentrantLock`."** Mostly, but it is **not reentrant**. Calling `withLock` again from inside `withLock` on the same mutex suspends forever. Design so that internal helpers assume the lock is already held.

> [!WARNING]
> `ThreadLocal` values on pooled threads survive across tasks. A request ID or user session set by one task is seen by the next unless you `remove()` it in `finally`. Coroutines make this worse because a coroutine can resume on a thread whose thread-local belongs to someone else.

> [!TRAP]
> **"`Dispatchers.IO` is a cached thread pool."** It is a limited view (64 threads or the core count, whichever is larger) over the same `CoroutineScheduler` that backs `Dispatchers.Default`. Moving from `Default` to `IO` often stays on the same thread, which is why it is cheap.

## Interview questions

### Q1. What is the difference between `Runnable`, `Callable` and `Future`?

`Runnable` is a task with `void run()` that cannot return a value or throw a checked exception. `Callable<V>` has `V call() throws Exception`, so it can return a result and fail with a checked exception. A `Future<V>` is the handle you get back when you submit either to an `ExecutorService`: you can `get()` the result (blocking, optionally with a timeout), `cancel()` it, and query `isDone()`.

The mechanism behind `submit` is `FutureTask`, which wraps the callable, runs it on a worker and stores either the value or the exception. That storage is why exceptions from `submit` are only seen when `get()` is called and wrapped in `ExecutionException`.

In modern Android code you rarely use `Future` directly; `Deferred` from `async` is the coroutine equivalent, with `await()` that suspends instead of blocking.

### Q2. Walk me through the states of a Java thread.

`NEW` after construction, `RUNNABLE` after `start()` (running or ready, and also during blocking native I/O), `BLOCKED` while waiting to enter a `synchronized` block held by another thread, `WAITING` while parked with no timeout (`wait()`, `join()`, `LockSupport.park()`, which `ReentrantLock` and blocking queues use), `TIMED_WAITING` for the timed versions (`sleep`, `wait(ms)`, `poll(timeout)`), and `TERMINATED` once `run()` returns or throws.

It is useful when reading ANR traces. If the main thread is `BLOCKED` with "waiting to lock ... held by thread 23", the fix is in thread 23. If it is `WAITING` in `Future.get()` or `CountDownLatch.await()`, someone is blocking the UI thread on background work on purpose, which is the bug.

### Q3. How does `ThreadPoolExecutor` decide whether to start a thread, queue a task or reject it?

In that order: if fewer than `corePoolSize` threads exist, start a new thread with the task. Otherwise try to put the task in the queue. If the queue refuses (it is full), start a new thread if the pool is below `maximumPoolSize`. Otherwise call the `RejectedExecutionHandler`.

The non-obvious consequence is that a pool only grows beyond its core size when the queue is full. With an unbounded `LinkedBlockingQueue`, as used by `newFixedThreadPool`, the maximum size is dead configuration. With a `SynchronousQueue`, which holds nothing, every task that finds no idle thread creates one, which is how `newCachedThreadPool` can create hundreds of threads.

> [!SENIOR]
> A senior answer chooses all three parameters together and states the overload policy: a bounded queue sized from expected bursts, a max size for the resource limit (cores, connections, memory), and a rejection policy that makes overload visible or applies back-pressure (`CallerRunsPolicy` for producer threads, never for the main thread). It also mentions naming threads and lowering their priority, because unnamed default-priority threads make traces unreadable and compete with rendering.

### Q4. How would you size a thread pool?

By the kind of work. CPU-bound work should use about as many threads as cores; more only adds context switching. Blocking I/O can use more, roughly `cores * (1 + wait / compute)`, because threads spend most of their time waiting.

On Android the real bottleneck is usually elsewhere: SQLite allows one writer, OkHttp limits concurrent requests per host, flash storage has limited parallelism, and the device may be thermally throttled or in a background cgroup. So I size from the downstream limit and measure with a trace, rather than from a formula. And I keep CPU and I/O work in separate pools so blocked I/O cannot starve decoding, which is exactly the split coroutines give you with `Default` and `IO`.

### Q5. What does `volatile` guarantee and what does it not?

It guarantees visibility (a write is seen by subsequent reads in other threads), ordering (operations before a volatile write cannot move after it, and operations after a volatile read cannot move before it), and atomic reads and writes of `long` and `double`. Formally, a volatile write happens-before every later read of the same field.

It does not make compound operations atomic: check-then-act and read-modify-write sequences still race. So `volatile` is right for a stop flag, a published immutable snapshot, or the reference in double-checked locking, and wrong for a counter or for "if null then create".

```kotlin
class Downloader {
    @Volatile private var cancelled = false   // flag written by one thread, read by another: fine
    @Volatile private var bytes = 0L          // bytes += n from two threads: still a race
}
```

### Q6. Explain the Java Memory Model and happens-before.

The JMM defines which values a read may see. Instead of describing caches, it defines a partial order called happens-before. If a write happens-before a read of the same variable, the read sees that write or a later one. If two accesses are not ordered by happens-before and one is a write, it is a data race and you can see stale or reordered values.

The edges come from program order within a thread, unlocking then locking the same monitor, writing then reading the same volatile field, `Thread.start()`, `Thread.join()`, and the documented guarantees of `java.util.concurrent` (submitting to an executor, putting into a concurrent queue, counting down a latch). Happens-before is transitive, which is what makes "write data, then write a volatile flag" a valid publication pattern.

It matters more on Android than on desktop: phones run on ARM, whose hardware memory model allows more reordering than x86, and ART's JIT and AOT compilers also reorder and hoist loads. Code with data races that "works on my laptop JVM" can fail on devices.

### Q7. What does `synchronized` actually do?

It acquires the monitor of an object on entry and releases it on exit, including when an exception is thrown. That gives mutual exclusion between blocks using the same monitor, reentrancy for the owning thread, and visibility, because the release happens-before the next acquire. A `synchronized` instance method uses `this`, a static one uses the `Class` object.

On ART, an uncontended lock is a thin lock set with an atomic operation in the object header; under contention or when `wait()` is used it inflates to a full monitor backed by an OS mutex. So uncontended locking is cheap; contention is where the cost is.

I lock on a `private final Object` rather than on `this`, so outside code cannot take my lock, and I never call listeners or other foreign code while holding it.

### Q8. Why must `wait()` be called in a loop, and why only while holding the monitor?

`wait()` must be called while holding the monitor because it atomically releases the monitor and parks the thread; otherwise the condition could change between checking it and waiting, and the notification would be lost. Calling it without the monitor throws `IllegalMonitorStateException`.

It must be in a `while` loop because a thread can wake up **spuriously**, and because between `notifyAll()` and reacquiring the monitor another thread may have consumed the condition.

```java
synchronized (lock) {
    while (queue.isEmpty()) {   // never "if"
        lock.wait();
    }
    return queue.removeFirst();
}
```

In practice I use `BlockingQueue`, `CountDownLatch` or coroutines and Channels instead. `wait`/`notify` is mostly an interview topic now.

### Q9. Compare `synchronized`, `ReentrantLock` and atomics.

`synchronized` is the simplest: block-structured, reentrant, released automatically, and cheap when uncontended. `ReentrantLock` adds `tryLock()` (skip or time out instead of waiting), interruptible waiting, optional fairness, and several `Condition` objects per lock, at the cost of manual `unlock()` in `finally`. Atomics avoid locking entirely for a single variable using CAS, which is ideal for counters, flags and swapping an immutable reference, but cannot protect an invariant across two variables.

| Need | Choice |
| --- | --- |
| Single counter or flag | `AtomicInteger`, `AtomicBoolean`, `LongAdder` for hot counters |
| Swap a whole immutable state | `AtomicReference` with `updateAndGet`, or `MutableStateFlow.update` |
| Invariant across several fields | `synchronized` |
| Try, time out, or multiple conditions | `ReentrantLock` |
| Code that suspends | `Mutex` |

### Q10. What is compare-and-swap, and what is the ABA problem?

CAS atomically sets a variable to a new value only if it still holds an expected value, and reports whether it succeeded. Lock-free updates are loops: read the current value, compute the new one, CAS, and retry if another thread changed it in between. On ARM it is implemented with exclusive load and store instructions, and Java exposes it through `AtomicInteger.compareAndSet`, field updaters and `VarHandle` (API 33+).

ABA: a thread reads A, another thread changes A to B and back to A, and the first thread's CAS succeeds although the state went through a change. For counters that is harmless. For a lock-free stack it can corrupt the structure (a node was popped and reused). The fix is to pair the value with a version, as `AtomicStampedReference` does.

The function passed to `updateAndGet` or `MutableStateFlow.update` may run several times under contention, so it must be side-effect free.

### Q11. Why was double-checked locking broken, and how do you write a safe lazy singleton?

The write `instance = new Foo()` is not one step: allocate, run the constructor, store the reference. Without a happens-before edge, another thread may see the stored reference before the constructor's writes, pass the unlocked null check, and use a half-built object. Marking the field `volatile` (Java 5 and later) adds the missing edge, so the classic pattern becomes correct.

Simpler alternatives: the holder idiom, where a nested class's static final field is initialised on first access and class initialisation is guaranteed thread-safe; or in Kotlin, `by lazy`, which generates the volatile double check, and `object`, which uses class initialisation.

> [!SENIOR]
> The senior point is that most singletons on Android should not exist as hand-rolled statics. Hilt or Koin scopes give the same "one instance per app" with injection, testability and a clear lifetime. Hand-written lazy singletons that capture a `Context` are also a classic leak source: always take `getApplicationContext()`.

### Q12. How do deadlock, livelock and starvation differ, and how do you prevent deadlock?

Deadlock: threads are blocked waiting on each other forever. Livelock: threads are active but keep undoing each other's progress, such as two retries that back off in lockstep. Starvation: a thread is never scheduled or never gets the resource, such as a CPU task stuck behind blocking I/O tasks in a shared pool, or writers starved by readers.

Deadlock needs mutual exclusion, hold and wait, no preemption and circular wait at the same time. In practice I break circular wait with a global lock order, use `tryLock` with a timeout where ordering is impossible, keep critical sections small, and never call out to listeners, callbacks or other modules while holding a lock, because that is how hidden lock cycles appear.

On Android the typical deadlock is the main thread blocked on a lock held by a worker that is itself waiting for something on the main thread, for example a synchronous `runOnUiThread` wait. It surfaces as an ANR, and the trace shows the cycle: the main thread `BLOCKED` on a monitor held by the worker.

### Q13. What is `ThreadLocal`, where does Android use it, and what goes wrong with it?

`ThreadLocal` stores a separate value per thread, kept in a map attached to the `Thread` object. Android uses it for `Looper.myLooper()`, which is why each thread prepares its own looper, and libraries use it for per-thread buffers or formatters (`SimpleDateFormat` is not thread-safe, so per-thread copies were a common fix).

What goes wrong: values live as long as the thread, so on pooled threads they leak between tasks and keep objects alive unless you call `remove()` in `finally`. And coroutines move between threads, so a value set before a suspension may not be there after it, or may belong to another coroutine. For coroutines use a `CoroutineContext` element, or `threadLocal.asContextElement(value)`, which sets and restores the thread-local around every resumption.

### Q14. What is `CompletableFuture` and how does it compare to coroutines?

It is a `Future` that can be completed manually and composed with callbacks: `thenApply` maps, `thenCompose` chains another future, `thenCombine` joins two, `allOf` waits for many, and `exceptionally` or `handle` recover. It is on the platform from API 24.

Compared with coroutines it has three weaknesses. The default async executor is `ForkJoinPool.commonPool()`, which is wrong for blocking I/O. Cancellation does not interrupt the computation, so a cancelled future keeps working. And there is no structure: nothing ties the futures to a screen's lifetime. Coroutines give sequential-looking code, structured cancellation and dispatchers chosen per call. For interop, `kotlinx-coroutines-core` has `CompletableFuture.await()` and the `future {}` builder, so a Java-facing API can still return a future while the implementation uses coroutines.

### Q15. How do Java threads and executors relate to Kotlin coroutine dispatchers?

A coroutine dispatcher is a `ContinuationInterceptor` that decides which thread runs the next piece of a coroutine. `Dispatchers.Main` posts to the main `Handler`. `Dispatchers.Default` and `Dispatchers.IO` are views over one kotlinx.coroutines `CoroutineScheduler`, a work-stealing pool that is not a `java.util.concurrent` executor: `Default` is capped at the CPU core count (at least 2) and `IO` at 64 or the core count, whichever is larger. Because they share threads, `withContext(Dispatchers.IO)` from `Default` often does not switch threads at all.

Any Java `Executor` becomes a dispatcher with `asCoroutineDispatcher()`, which is how you confine work to a single legacy thread or reuse an SDK's pool; you must `close()` dispatchers built from executors you own. The Java primitives still apply inside coroutines: `@Volatile` for flags, atomics or `MutableStateFlow.update` for state, and the JMM rules for anything shared. What changes is locking: thread-owned locks must not span a suspension, so use `Mutex`.

### Q16. Why is a suspension point inside `synchronized` a compile error, and what about `ReentrantLock`?

A monitor is owned by a thread. A coroutine that suspends inside the block may resume on a different thread, which does not own the monitor, and the monitor exit would be invalid. Even on the same thread, holding a monitor during suspension blocks every other thread that wants it for an unbounded time. Kotlin therefore rejects a suspension point inside a `synchronized` block at compile time.

`ReentrantLock` is a library class, so the compiler cannot see it. Code that locks, calls `delay`, and unlocks compiles. At runtime, if the coroutine resumes on another thread, `unlock()` throws `IllegalMonitorStateException`; if it resumes on the same thread, other coroutines on other threads block for the whole suspension. The fix is `Mutex.withLock {}`, which suspends waiters instead of blocking threads and is not tied to a thread. Remember that `Mutex` is not reentrant.

```kotlin
private val mutex = Mutex()

suspend fun refreshToken(): Token = mutex.withLock {
    cached?.takeIf { !it.isExpired } ?: api.refresh().also { cached = it }   // suspending call is fine here
}
```

### Q17. You find this in a legacy SDK wrapper. What is wrong?

```java
public class SessionManager {
    private static SessionManager instance;
    private Session session;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    public static SessionManager get() {
        if (instance == null) instance = new SessionManager();
        return instance;
    }

    public void refresh() {
        pool.submit(() -> session = api.login());
    }

    public Session current() { return session; }
}
```

Four problems. The singleton is not thread-safe: two threads can create two instances, and without `volatile` a thread can see a partly constructed one. `session` is written on a pool thread and read on the main thread with no synchronisation, so the reader may see a stale value forever. `submit` swallows exceptions from `api.login()` into a `Future` nobody reads, so login failures are silent. And `newCachedThreadPool` is unbounded: repeated `refresh()` calls during a network outage each create a thread.

Fixes: make `session` `volatile` (it is a single reference to an immutable object, so visibility is all that is needed) or an `AtomicReference`, deduplicate concurrent refreshes, catch and report login failures inside the task or return the future to the caller, use a bounded or shared pool, and create the instance through DI or the holder idiom.

> [!SENIOR]
> In a code review I would also ask for an interface around it so the rest of the app depends on a `suspend fun refresh(): Session` and a `StateFlow<Session?>`, with the Java implementation hidden behind it. That isolates the legacy threading in one class and lets the team migrate it later without touching call sites.

### Q18. When would you still use Java concurrency primitives in a Kotlin-first Android codebase?

In four places. At **interop boundaries**: SDKs that call back on their own threads, `Future`- or callback-based APIs, and Java libraries that require an `Executor` (CameraX, `ConnectivityManager` callbacks, WorkManager's configuration). In **non-suspending hot paths**: a counter incremented from many threads is better as `AtomicLong` or `LongAdder` than wrapped in a coroutine. For **thread confinement** of non-thread-safe native or legacy objects, a single-thread executor turned into a dispatcher. And for **low-level infrastructure**: caches, interceptors and loggers that must be callable from any thread without suspending, where `synchronized` on a private lock or an immutable snapshot behind `@Volatile` is the right tool.

Everywhere else I prefer coroutines with structured concurrency, because they make lifetimes and cancellation explicit. The memory model still applies inside coroutines: shared mutable state needs a single owner, an atomic, a `Mutex` or confinement, regardless of which API launched the work.

## Problem solving

### Problem 1: Implement a bounded blocking queue

Implement `BoundedQueue<T>` with `put(T)` that blocks when full and `take()` that blocks when empty, supporting several producers and consumers, without using `java.util.concurrent` queues.

#### Solution

```java
import java.util.ArrayDeque;
import java.util.concurrent.locks.Condition;
import java.util.concurrent.locks.ReentrantLock;

public final class BoundedQueue<T> {

    private final ArrayDeque<T> items;
    private final int capacity;
    private final ReentrantLock lock = new ReentrantLock();
    private final Condition notFull = lock.newCondition();
    private final Condition notEmpty = lock.newCondition();

    public BoundedQueue(int capacity) {
        if (capacity <= 0) throw new IllegalArgumentException("capacity must be positive");
        this.capacity = capacity;
        this.items = new ArrayDeque<>(capacity);
    }

    public void put(T item) throws InterruptedException {
        lock.lockInterruptibly();                // cancellable while waiting for the lock
        try {
            while (items.size() == capacity) {   // loop: spurious wakeups and competing producers
                notFull.await();                 // releases the lock while waiting
            }
            items.addLast(item);
            notEmpty.signal();                   // wake one consumer
        } finally {
            lock.unlock();
        }
    }

    public T take() throws InterruptedException {
        lock.lockInterruptibly();
        try {
            while (items.isEmpty()) {
                notEmpty.await();
            }
            T item = items.removeFirst();
            notFull.signal();                    // wake one producer
            return item;
        } finally {
            lock.unlock();
        }
    }
}
```

Two `Condition`s mean producers only wake consumers and the other way round, so `signal()` (wake one) is enough. With a single monitor and `wait`/`notify`, both kinds of waiters share one wait set, so you must use `notifyAll()` to avoid waking a producer when a consumer was needed. Each operation is O(1); the waiting is the only cost. In coroutine code the same thing is `Channel<T>(capacity)`, whose `send` and `receive` suspend instead of blocking threads.

### Problem 2: Compute once per key, concurrently

Many threads ask a `ThumbnailCache` for the same key at the same time. Each thumbnail is expensive to build. Make sure each key is computed **once**, other callers wait for that result, different keys compute in parallel, and a failure is not cached.

#### Solution

```java
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;

public final class Memoizer<K, V> {

    private final ConcurrentHashMap<K, Future<V>> cache = new ConcurrentHashMap<>();
    private final Function<K, V> compute;

    public interface Function<K, V> { V apply(K key) throws Exception; }

    public Memoizer(Function<K, V> compute) { this.compute = compute; }

    public V get(K key) throws InterruptedException, ExecutionException {
        Future<V> future = cache.get(key);
        if (future == null) {
            Callable<V> task = () -> compute.apply(key);
            FutureTask<V> created = new FutureTask<>(task);
            future = cache.putIfAbsent(key, created);   // atomic: only one FutureTask wins
            if (future == null) {
                future = created;
                created.run();                          // the winner computes on its own thread
            }
        }
        try {
            return future.get();                        // everyone else waits for the same result
        } catch (ExecutionException e) {
            cache.remove(key, future);                  // do not cache failures; next caller retries
            throw e;
        }
    }
}
```

Storing a `Future` instead of the value is the key idea: the slot is claimed atomically before the expensive work starts, so there is no window in which two threads both see "missing" and both compute. `ConcurrentHashMap` locks per bin, so different keys proceed in parallel. Using `computeIfAbsent(key, k -> expensive())` directly would also compute once, but it holds the bin lock during the computation and must not recursively touch the map, which is why the future-based version is preferred for slow work.

The coroutine version of the same idea keeps a `Map<K, Deferred<V>>` guarded by a `Mutex` and starts `scope.async(start = CoroutineStart.LAZY)` per key: the concurrency patterns topic in Concurrency & Coroutines shows it.

### Problem 3: Find the bugs

```java
public final class UploadQueue {
    private final List<Upload> pending = new ArrayList<>();
    private boolean running;

    public void enqueue(Upload u) {
        synchronized (this) { pending.add(u); }
        if (!running) start();
    }

    private void start() {
        running = true;
        new Thread(() -> {
            while (!pending.isEmpty()) {
                Upload next = pending.remove(0);
                next.send();
                listener.onUploaded(next);
            }
            running = false;
        }).start();
    }

    private Listener listener;
    public void setListener(Listener l) { listener = l; }
}
```

#### Solution

1. **Check-then-act race on `running`**: two threads calling `enqueue` can both see `false` and start two workers, which then race on `pending`. The check and the set must happen under the same lock.
2. **Unsynchronised reads of `pending`**: the worker calls `isEmpty()` and `remove(0)` without the lock while `enqueue` adds under it. `ArrayList` is not thread-safe, and without a shared lock there is no visibility guarantee.
3. **Lost wake-up**: the worker can see `pending` empty, then `enqueue` adds an item and sees `running == true`, then the worker sets `running = false`. The item stays queued with no worker.
4. **`running` is not volatile or locked**, so the flag itself may be stale.
5. **`listener` is read on the worker thread** without synchronisation, and the callback runs on a background thread, so a UI listener will touch views off the main thread.
6. **A raw, unnamed thread per burst** with default priority, and `remove(0)` on an `ArrayList` is O(n).

A corrected design:

```java
public final class UploadQueue {
    private final ExecutorService worker = Executors.newSingleThreadExecutor(
            r -> new Thread(r, "uploads"));
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile Listener listener;

    public void enqueue(Upload upload) {
        worker.execute(() -> {                 // the executor's queue is the pending list
            upload.send();                     // one at a time; must handle its own I/O errors, an escaped exception crashes the app
            Listener l = listener;             // read the volatile once
            if (l != null) main.post(() -> l.onUploaded(upload));
        });
    }

    public void setListener(Listener l) { listener = l; }
}
```

The single-thread executor removes the flag, the list and the lost wake-up entirely: its internal queue is thread-safe and its worker never misses a task. For uploads that must survive process death, the real answer is WorkManager, covered in Jetpack Libraries.

## Recap

- A Java thread on ART is a native pthread scheduled by Linux; use pools, name threads and lower worker priority with `Process.setThreadPriority`.
- `ThreadPoolExecutor` order is core threads, then queue, then extra threads up to max, then rejection; unbounded queues make max size meaningless.
- `submit()` hides exceptions in the `Future`; `Future.cancel(true)` only interrupts, and `CompletableFuture.cancel` does not even do that.
- `synchronized` gives mutual exclusion, reentrancy and visibility; always `wait()` in a loop; lock on a private object.
- `volatile` gives visibility, ordering and atomic 64-bit access, never atomic compound actions.
- Happens-before edges: program order, monitor unlock to lock, volatile write to read, start, join, and `java.util.concurrent` hand-offs; ARM reorders more than x86.
- Atomics use CAS loops; beware ABA and impure update functions; `LongAdder` for hot counters.
- Prevent deadlock with lock ordering, `tryLock` and no foreign calls under a lock; double-checked locking needs `volatile`, or use the holder idiom or `by lazy`.
- `ThreadLocal` leaks on pooled threads and does not follow coroutines; use context elements.
- `Dispatchers.Default` and `IO` share a coroutine scheduler, executors become dispatchers with `asCoroutineDispatcher()`, and thread-owned locks must never span a suspension: use `Mutex`.
