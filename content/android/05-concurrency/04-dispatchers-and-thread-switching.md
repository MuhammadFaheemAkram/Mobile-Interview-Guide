---
title: Dispatchers & Thread Switching
summary: What a dispatcher really is, how Default and IO share one scheduler, Main versus Main.immediate on Android, Unconfined, limitedParallelism, executor-backed dispatchers, withContext and main-safety, flowOn, blocking calls and injecting dispatchers for tests.
level: advanced
tags: [android, kotlin, coroutines, dispatchers, withContext, limitedParallelism, main-safety, flowOn]
checked: 2026-12-23
---

## Overview

A chat server needs photos one at a time, in the order the user picked them. The Android developer says the app does exactly that:

```kotlin
private val oneByOne = Dispatchers.IO.limitedParallelism(1)

photos.forEach { photo ->
    scope.launch(oneByOne) { api.upload(photo) }
}
```

The backend developer opens the server log: five uploads at once, and photo 4 finished before photo 1. The dispatcher did its job. It runs one piece of code at a time, but `api.upload` is a suspending Retrofit call. While it waits for the server it occupies no thread, so the next coroutine starts. Only OkHttp's own limit of five calls per host stopped the rest.

A coroutine does not own a thread. Each time it resumes after a suspension, something has to decide **which thread runs the next piece of the state machine**. That something is the `ContinuationInterceptor` in the coroutine context, and in practice it is always a `CoroutineDispatcher`.

kotlinx.coroutines ships five you use daily: `Dispatchers.Default` for CPU work, `Dispatchers.IO` for blocking I/O, `Dispatchers.Main` and `Dispatchers.Main.immediate` for the UI thread, and `Dispatchers.Unconfined` for special cases. You build your own with `limitedParallelism` or from a Java `Executor`. You move between them with `withContext`, and for flows with `flowOn`.

Interviewers ask about dispatchers to see whether you understand the runtime or just the API:

- "Does `withContext(Dispatchers.IO)` from `Dispatchers.Default` switch threads?" (Usually not.)
- "Which of `Main` and `Main.immediate` does `viewModelScope` use, and what is the difference?"
- "Who switches to a background thread: the ViewModel or the repository?"
- "How do you test code that hard-codes `Dispatchers.IO`?"

Senior interviews add design questions: confining a non-thread-safe SDK, bounding concurrency against a rate-limited backend, and keeping the main thread free in a large codebase.

## How it works under the hood

### A dispatcher is a ContinuationInterceptor

Every coroutine context can hold one element under the `ContinuationInterceptor` key. When a coroutine is created or resumes, the runtime asks that interceptor to wrap the continuation. `CoroutineDispatcher` implements `interceptContinuation` by returning a `DispatchedContinuation`: a wrapper that, instead of running the next state-machine step directly, asks the dispatcher where to run it.

The core of the protocol is two methods:

| Method | Role |
| --- | --- |
| `isDispatchNeeded(context)` | Return `false` to run the continuation right here, on the current thread. Most dispatchers return `true` |
| `dispatch(context, block)` | Schedule `block` (a `Runnable`) to run later on the dispatcher's thread or pool |
| `dispatchYield(context, block)` | Variant used by `yield()` so the scheduler can put the task at the back of a queue |
| `limitedParallelism(n, name)` | Return a view that runs at most `n` blocks at the same time |

```mermaid
sequenceDiagram
    participant IO as Network thread
    participant DC as DispatchedContinuation
    participant D as Dispatcher
    participant T as Target thread
    IO->>DC: resumeWith result
    DC->>D: isDispatchNeeded
    alt dispatch needed
        D->>T: dispatch runnable
        T->>T: run next state machine step
    else no dispatch needed
        DC->>DC: run step on the current thread
    end
```

That is the whole trick. "Switching threads" in coroutines means "the next resumption is handed to a different `dispatch` implementation". There is no thread affinity stored anywhere else.

> [!NOTE]
> Since kotlinx.coroutines 1.11, using `CoroutineDispatcher` as a **context key** (`coroutineContext[CoroutineDispatcher]`) is deprecated. Read the current dispatcher with `currentCoroutineContext()[ContinuationInterceptor]` and cast if you need to. The library still recommends that every interceptor you install is a `CoroutineDispatcher`, because debugging and thread-local support rely on it.

### The built-in dispatchers

| Dispatcher | Backed by | Intended work | Parallelism |
| --- | --- | --- | --- |
| `Dispatchers.Default` | Shared `CoroutineScheduler` | CPU-bound: parsing, sorting, diffing, image maths | Number of cores, at least 2 |
| `Dispatchers.IO` | Same scheduler, blocking mode | Blocking I/O: files, JDBC, legacy SDKs | 64 or number of cores, whichever is larger (`kotlinx.coroutines.io.parallelism`) |
| `Dispatchers.Main` | Android main `Looper` via a `Handler` | UI updates, state publication | One thread |
| `Dispatchers.Main.immediate` | Same `Handler`, skips dispatch if already on main | UI work that may already be on main | One thread |
| `Dispatchers.Unconfined` | No thread of its own | Tests, specific operators, rarely app code | Runs wherever it is resumed |

### Default and IO share one pool

`Dispatchers.Default` and `Dispatchers.IO` are not two thread pools. They are two views of one scheduler (`CoroutineScheduler`), whose workers are the threads you see named `DefaultDispatcher-worker-N` in a stack trace or Perfetto.

The scheduler tags each task as **CPU** (non-blocking) or **blocking**. CPU tasks are limited to the core count. Blocking tasks are limited to 64 by default, and the scheduler starts extra worker threads on demand while blocking tasks run, and retires them after they idle. A worker that finishes a blocking task can pick up CPU tasks and the other way round.

```mermaid
flowchart TD
    D["Dispatchers.Default: CPU tasks, limit = cores"] --> S["CoroutineScheduler workers: DefaultDispatcher-worker-N"]
    I["Dispatchers.IO: blocking tasks, limit = 64"] --> S
    V1["IO.limitedParallelism 100: database"] --> S
    V2["Default.limitedParallelism 1: serial state"] --> S
    S --> T1["worker 1"]
    S --> T2["worker 2"]
    S --> T3["worker N, created on demand"]
```

Three consequences interviewers like:

1. `withContext(Dispatchers.IO)` while already on `Dispatchers.Default` **usually stays on the same thread**. The scheduler re-tags the task as blocking and tries, on a best-effort basis, to keep it where it is. The switch is cheap, which is why you can afford main-safe wrappers everywhere.
2. Blocking inside `Dispatchers.Default` is the real danger. With four cores you have four CPU slots. Four coroutines calling `Thread.sleep` or a blocking socket read on `Default` freeze every other CPU coroutine in the app, including `flowOn(Dispatchers.Default)` pipelines.
3. The IO limit of 64 is a **limit on parallel blocking tasks**, not a strict thread count. A few extra threads can exist while starting or shutting down.

### IO elasticity

`Dispatchers.IO` has a property no other dispatcher has: views created with `Dispatchers.IO.limitedParallelism(n)` are **not counted against IO's own 64**. Conceptually there is an unbounded blocking pool, and `IO` and each of its views are separate limits on top of it. The official example: a 100-thread view for one database and a 60-thread view for another can, at peak, run 64 + 100 + 60 blocking tasks, yet in steady state they share a small number of threads.

This is what you use when a legitimate workload needs more blocking parallelism than 64, or when one noisy subsystem must not starve the rest of IO.

| Call | Shares threads with IO | Counts against IO's 64 | Use for |
| --- | --- | --- | --- |
| `Dispatchers.IO` | yes | yes | General blocking I/O |
| `Dispatchers.IO.limitedParallelism(8)` | yes | no | A subsystem with its own bounded budget |
| `Dispatchers.Default.limitedParallelism(2)` | yes | counts against Default's core limit | Bounding CPU work from one feature |
| `newFixedThreadPoolContext(8, "x")` | no, new threads | no | Rarely justified, delicate API, must be closed |

### limitedParallelism views

`limitedParallelism(parallelism, name = null)` returns a **view** of the original dispatcher that guarantees no more than `parallelism` blocks run at the same time. It does not create threads. It queues blocks and feeds at most `n` of them to the underlying dispatcher. The optional `name` shows up in `toString()` and debugging output.

`limitedParallelism(1)` is the modern replacement for `newSingleThreadContext`. Its guarantee is **serial execution with happens-before ordering between blocks**, not "the same thread every time". Two consecutive blocks may run on different workers, but never at the same time, and memory writes from the first are visible to the second. That is enough for confining mutable state without locks. It is not enough for APIs that check the calling thread identity (some OpenGL, Realm or JNI libraries); those need a real single-thread executor.

### Main and Main.immediate on Android

`Dispatchers.Main` comes from the `kotlinx-coroutines-android` artefact, discovered through `ServiceLoader` (`MainDispatcherFactory`). On Android it is a `HandlerDispatcher` wrapping a `Handler` on the main `Looper`. The library creates that handler as **asynchronous**, so its messages are not held back by the synchronisation barriers that the view system posts while waiting for the next frame.

`dispatch` is essentially `handler.post(block)`. Every resumption becomes a message at the end of the main `MessageQueue`, behind input events, frame callbacks and whatever else is queued.

`Dispatchers.Main.immediate` is the same handler with one difference in `isDispatchNeeded`: it returns `false` when `Looper.myLooper()` is already the main looper. Resuming from the main thread then runs **inline, right now**, instead of posting a message.

```mermaid
flowchart LR
    R["resume on main thread"] --> Q["Main or Main.immediate"]
    Q -->|"Main"| P["handler.post: runs after queued messages"]
    Q -->|"Main.immediate"| N["runs inline now"]
    R2["resume on worker thread"] --> Q2["dispatcher"]
    Q2 -->|"Main or Main.immediate"| P2["handler.post"]
```

Why it matters:

- `viewModelScope` and `lifecycleScope` use `Dispatchers.Main.immediate`. A `launch` from a click handler on main starts executing synchronously until its first real suspension, so a loading state is set in the same frame instead of one message later.
- With plain `Main`, a `StateFlow` update emitted from the main thread and collected on `Main` arrives one message later. In most UIs you never notice, but it can produce a frame showing stale state, and it makes ordering in tests less obvious.
- `Main.immediate` uses an event loop when coroutines resume each other inline, so deeply nested immediate resumptions do not overflow the stack.

> [!NOTE]
> In a local JVM unit test, `Dispatchers.Main` either is missing ("Module with the Main dispatcher is missing") or, with the Android artefact on the classpath, fails because `Looper` is not available. That is why tests call `Dispatchers.setMain(testDispatcher)` from `kotlinx-coroutines-test`, usually through a JUnit rule.

### Unconfined

`Dispatchers.Unconfined` returns `false` from `isDispatchNeeded` always. A coroutine started with it runs in the caller's thread **until its first suspension**, and after that it resumes on **whatever thread resumed it**: the OkHttp thread, a timer thread, the thread that called `send` on a channel.

That makes it unpredictable for application code. It is useful in a few places: in tests that want eager execution (though `UnconfinedTestDispatcher` is the test-aware version), in operators that must not add a dispatch hop, and when bridging callbacks where the work after resumption is trivial and thread-agnostic. Like `Main.immediate`, it uses an event loop for nested resumptions.

### withContext

`withContext(context) { block }` suspends the caller, runs `block` with the merged context, and resumes the caller with the result. It is **structured**: the block runs as a child of the caller's `Job`, it is cancelled if the caller is cancelled, and an exception inside it is rethrown to the caller.

The implementation has three paths:

| Situation | What happens | Cost |
| --- | --- | --- |
| New context equals the old one | Block runs directly | Close to a function call |
| Same dispatcher, other elements differ (a `CoroutineName`, for example) | Block runs undispatched in place | Very cheap |
| Different dispatcher | Block is dispatched to the new dispatcher, result dispatched back | Two dispatches |

On the way back, the result is dispatched to the original context **with a prompt cancellation guarantee**: if the caller was cancelled while the block ran, the result is discarded and `CancellationException` is thrown, even though the block completed. This prevents a ViewModel that was cleared from applying a result to a dead screen. It also means a resource created inside `withContext` and returned from it can leak on cancellation, which the cancellation topic covers.

### Main-safety convention

Google's guidance, and the convention in every well-run Android codebase: **a suspend function is main-safe**. Anyone may call it from the main thread, and the function itself switches to the right dispatcher for its blocking or heavy work.

```mermaid
flowchart LR
    UI["Composable or Fragment: Main"] --> VM["ViewModel: viewModelScope on Main.immediate"]
    VM -->|"plain suspend call"| R["Repository: main-safe"]
    R -->|"withContext ioDispatcher"| DS["DataSource: blocking file or SDK"]
    R -->|"already main-safe"| API["Retrofit suspend or Room suspend DAO"]
```

The class that does the blocking work owns the switch. The ViewModel never wraps calls in `withContext(Dispatchers.IO)`, because it cannot know whether the callee blocks, and because suspend APIs from Retrofit and Room are already main-safe: Retrofit enqueues the call on OkHttp's own threads, and Room runs suspend DAO methods on its own background executor or coroutine context. Wrapping them adds a pointless hop.

### flowOn

Flows preserve the collector's context: the code inside `flow {}` runs in whatever context `collect` was called from, and calling `withContext` inside `flow {}` to emit from another dispatcher throws "Flow invariant is violated". To change where the **upstream** runs, use `flowOn(dispatcher)`.

`flowOn` affects only operators **above** it. When it actually changes the dispatcher, it inserts a channel-based buffer: the upstream runs in a separate coroutine on the new dispatcher, sends values into the buffer, and the collector receives them in its own context. Adjacent `flowOn` and `buffer` operators fuse into one channel. Details belong to the Flow topic, but the dispatcher consequence is the one people miss: `flowOn` changes concurrency, so a slow collector no longer slows the producer until the buffer is full.

### Blocking calls inside coroutines

A suspend function suspends; a blocking function holds the thread. Calling `Thread.sleep`, `File.readText`, `InputStream.read`, `Future.get`, `CountDownLatch.await` or a synchronous SDK call inside a coroutine holds whatever thread the dispatcher gave you.

| Where you block | Effect |
| --- | --- |
| `Dispatchers.Main` | Frames drop, input stalls, after 5 seconds without handling an input event the system shows an ANR |
| `Dispatchers.Default` | Starves CPU work across the app; with a few blocked workers everything on Default queues |
| `Dispatchers.IO` | Intended; one of 64 slots is held while it waits |
| `limitedParallelism(1)` view | Blocks the whole serial queue behind it |
| `runBlocking` on main | The thread waits for the coroutine; if that coroutine needs main to resume, it deadlocks |

The fix is always the same: wrap blocking code in `withContext(ioDispatcher)`, or use `runInterruptible(ioDispatcher)` if the code responds to thread interruption, so that cancellation can stop it.

## Code examples

### A main-safe repository with injected dispatchers

Inject dispatchers instead of hard-coding them. With Hilt, qualifiers keep the call sites readable and let tests swap in test dispatchers.

```kotlin
@Qualifier
@Retention(AnnotationRetention.BINARY)
annotation class IoDispatcher

@Qualifier
@Retention(AnnotationRetention.BINARY)
annotation class DefaultDispatcher

@Module
@InstallIn(SingletonComponent::class)
object DispatchersModule {
    @Provides @IoDispatcher
    fun provideIo(): CoroutineDispatcher = Dispatchers.IO

    @Provides @DefaultDispatcher
    fun provideDefault(): CoroutineDispatcher = Dispatchers.Default
}

class ArticleRepository @Inject constructor(
    private val api: ArticleApi,                 // Retrofit suspend API: already main-safe
    private val cache: ArticleFileCache,          // blocking java.io under the hood
    @IoDispatcher private val io: CoroutineDispatcher,
    @DefaultDispatcher private val cpu: CoroutineDispatcher,
) {
    // Main-safe: callers may invoke this from the main thread.
    suspend fun article(id: String): Article {
        withContext(io) { cache.read(id) }?.let { return it }

        val dto = api.article(id)                 // no withContext: OkHttp threads do the I/O
        val article = withContext(cpu) {          // Markdown parsing is CPU-bound
            dto.toDomain()
        }
        withContext(io) { cache.write(article) }
        return article
    }
}
```

The ViewModel calls `repository.article(id)` from `viewModelScope` with no dispatcher code at all. Every thread decision lives in the class that knows what blocks.

### Main versus Main.immediate ordering

```kotlin
// Called on the main thread, for example from a click listener.
fun demo(scope: CoroutineScope) {
    println("1")
    scope.launch(Dispatchers.Main) { println("main") }
    scope.launch(Dispatchers.Main.immediate) { println("immediate") }
    println("2")
}
// Prints: 1, immediate, 2, main
```

`Main.immediate` sees that the caller is already on the main looper, so the new coroutine runs inline until it suspends or finishes. `Main` always posts to the `Handler`, so its body runs after the current message (the click) finishes.

### Confining a non-thread-safe component with a serial view

```kotlin
class AnalyticsBuffer(
    io: CoroutineDispatcher,
    private val sink: BlockingEventSink,            // writes to disk, not thread-safe
) {
    // One block at a time, reusing IO threads. No new thread is created.
    private val serial = io.limitedParallelism(1, "analytics-serial")

    // Only touched from `serial`, so no lock is needed.
    private val pending = ArrayList<Event>(64)

    suspend fun track(event: Event) {
        withContext(serial) {
            pending += event
            if (pending.size >= 50) flush()
        }
    }

    suspend fun flushNow() {
        withContext(serial) { flush() }
    }

    // Never suspends: the whole flush runs as one block on `serial`.
    private fun flush() {
        if (pending.isEmpty()) return
        sink.writeAll(pending)
        pending.clear()
    }
}
```

The confinement holds because the bodies never suspend between reading and writing `pending`. If `flush` became a suspend function that called a suspend API, another `track` block could run at that suspension point. Serial views serialise **execution segments**, not whole suspend blocks; use a `Mutex` when a critical section must span suspensions.

### Bounding in-flight network requests: Semaphore, not a dispatcher

```kotlin
class ThumbnailUploader(
    private val api: UploadApi,                     // suspend Retrofit API
    private val maxInFlight: Int = 4,
) {
    private val permits = Semaphore(maxInFlight)

    suspend fun uploadAll(files: List<LocalFile>): List<UploadResult> = coroutineScope {
        files.map { file ->
            async {
                permits.withPermit {                // at most 4 requests in flight
                    api.upload(file.toMultipart())
                }
            }
        }.awaitAll()
    }
}
```

`Dispatchers.IO.limitedParallelism(4)` would **not** do this. A suspend Retrofit call releases its thread while waiting for the response, so the limited view would happily start all requests: it limits running code, not suspended work. A semaphore holds its permit across suspension.

### A dispatcher for a thread-affine SDK

Some native or rendering libraries require every call on the thread that created them. A serial view does not promise the same thread, so build a real single-thread executor and own its lifecycle.

```kotlin
class MapRenderer : Closeable {
    private val glDispatcher: ExecutorCoroutineDispatcher =
        Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "map-gl") }
            .asCoroutineDispatcher()

    private val engine by lazy { NativeMapEngine() } // created on first use, on map-gl

    suspend fun renderTile(tile: TileId): Bitmap = withContext(glDispatcher) {
        engine.render(tile)                           // always the same thread
    }

    override fun close() {
        glDispatcher.close()                          // shuts the executor down; destroy the engine on map-gl first if it needs it
    }
}
```

Tie `close()` to an owner with a clear lifetime (a scoped component, or `onCleared` for a ViewModel-scoped renderer). A forgotten executor keeps a thread alive for the life of the process.

### Moving upstream work with flowOn

```kotlin
class SearchRepository @Inject constructor(
    private val dao: DocumentDao,
    @DefaultDispatcher private val cpu: CoroutineDispatcher,
) {
    fun observeHits(query: String): Flow<List<Hit>> =
        dao.observeDocuments()                        // Room Flow: Room runs the query off main
            .map { docs -> rank(docs, query) }        // CPU-heavy ranking
            .flowOn(cpu)                              // applies to map and everything above
            .distinctUntilChanged()                   // runs in the collector's context
}
```

`flowOn` is the flow equivalent of `withContext` for the producer side. Never call `withContext` inside `flow {}` around `emit`: it breaks context preservation and throws.

### Testing with injected dispatchers

```kotlin
class MainDispatcherRule(
    val testDispatcher: TestDispatcher = StandardTestDispatcher(),
) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(testDispatcher)
    override fun finished(description: Description) = Dispatchers.resetMain()
}

class ArticleViewModelTest {
    @get:Rule
    val mainRule = MainDispatcherRule()

    @Test
    fun `loads the article into state`() = runTest {
        // runTest reuses the scheduler of the TestDispatcher installed as Main.
        val io = StandardTestDispatcher(testScheduler)
        val repository = ArticleRepository(FakeArticleApi(), FakeArticleCache(), io = io, cpu = io)
        val viewModel = ArticleViewModel(repository)

        viewModel.load("42")
        advanceUntilIdle()                            // run Main and IO work on virtual time

        assertEquals(ArticleUiState.Loaded(id = "42"), viewModel.state.value)
    }
}
```

All dispatchers share one `TestCoroutineScheduler`, so `delay` is virtual and `advanceUntilIdle` runs everything deterministically on the test thread. Hard-coded `Dispatchers.IO` would escape the scheduler and make the test flaky.

### Inspecting the current dispatcher

```kotlin
suspend fun logWhereWeRun(tag: String) {
    // kotlinx.coroutines 1.11: read ContinuationInterceptor, not CoroutineDispatcher, as the key.
    val interceptor = currentCoroutineContext()[ContinuationInterceptor]
    Log.d(tag, "dispatcher=$interceptor thread=${Thread.currentThread().name}")
}
```

Useful when diagnosing which dispatcher a library resumes you on. To add coroutine names and ids to thread names, call `System.setProperty(DEBUG_PROPERTY_NAME, DEBUG_PROPERTY_VALUE_ON)` in a debug `Application` before anything uses coroutines. In local JVM tests and programs you can pass `-Dkotlinx.coroutines.debug` instead.

## Pitfalls and interview traps

> [!TRAP]
> **"`withContext(Dispatchers.IO)` always moves to another thread."** Not from `Dispatchers.Default`. Both are views of one scheduler, and the switch usually stays on the same worker, re-tagging the task as blocking. From the main thread it does move, because main is not a scheduler worker.

> [!TRAP]
> **"`limitedParallelism(4)` limits me to 4 concurrent network calls."** It limits code that is running, not coroutines that are suspended. A suspended Retrofit call holds no slot, so dozens of requests can be in flight. Use `Semaphore(4).withPermit {}` to bound in-flight work.

> [!TRAP]
> **"`limitedParallelism(1)` gives me a single thread."** It gives serial execution with happens-before ordering, on whichever worker is free. That confines state, but it fails for thread-affine APIs that check the thread identity. Those need `Executors.newSingleThreadExecutor().asCoroutineDispatcher()`, closed when done.

> [!TRAP]
> **"Wrap every repository call in `withContext(Dispatchers.IO)` to be safe."** Retrofit and Room suspend APIs are already main-safe, so the wrap adds two dispatches and hides who owns threading. The class that calls blocking code owns the switch; everybody else just calls suspend functions.

> [!WARNING]
> Blocking calls on `Dispatchers.Default` starve the app. On a four-core device four `Thread.sleep` or blocking socket reads on Default stop every CPU coroutine, including `flowOn(Dispatchers.Default)` pipelines. Use `delay` for waiting and IO for blocking.

> [!TRAP]
> **"`Main` and `Main.immediate` are the same thing on Android."** `Main` always posts to the main `Handler`. `Main.immediate` runs inline if already on main. `viewModelScope` and `lifecycleScope` use `Main.immediate`, which is why a `launch` from a click handler starts synchronously.

> [!WARNING]
> `runBlocking` on the main thread is a deadlock waiting to happen. If anything inside it resumes on `Dispatchers.Main`, it posts to a queue that the blocked main thread can never process. Even without a deadlock, it is a synchronous wait that leads to ANRs.

> [!TRAP]
> **"`flowOn` changes where `collect` runs."** It changes the context of the operators **above** it. The collector and downstream operators stay in the collector's context. Calling `withContext` around `emit` inside `flow {}` throws "Flow invariant is violated".

> [!WARNING]
> `newSingleThreadContext` and `newFixedThreadPoolContext` are delicate APIs that create real threads and must be closed. Creating one per screen or per request leaks threads. Prefer `limitedParallelism` views unless you truly need thread identity.

> [!TRAP]
> **"`Dispatchers.Unconfined` runs on the caller's thread."** Only until the first suspension. After that it resumes on whatever thread resumed it, such as an OkHttp thread or the `DefaultExecutor` timer thread. Updating UI after a suspension in Unconfined code is a crash waiting to happen.

## Interview questions

### Q1. What is a CoroutineDispatcher, and how does it relate to ContinuationInterceptor?

A dispatcher decides which thread runs a coroutine each time it starts or resumes. Technically it is a `ContinuationInterceptor` stored in the coroutine context under that key. When a coroutine is created, the runtime calls `interceptContinuation`, and the dispatcher wraps the continuation in a `DispatchedContinuation`.

When that continuation is resumed, the wrapper calls `isDispatchNeeded`. If it returns `true`, the wrapper calls `dispatch(context, runnable)`, which posts the next state-machine step to a thread pool, a `Handler` or an executor. If it returns `false`, the step runs on the current thread. So a "thread switch" is just a different `dispatch` implementation receiving the next resumption.

The practical consequence: thread affinity is not a property of the coroutine. It is re-decided on every resumption by whatever interceptor is in the context at that moment, which is why `withContext` can move a single coroutine across threads several times.

### Q2. Describe the built-in dispatchers and when you use each.

| Dispatcher | Use it for | Avoid it for |
| --- | --- | --- |
| `Default` | Parsing, sorting, diffing, image transforms: CPU work | Blocking I/O, which starves the few CPU slots |
| `IO` | Files, legacy blocking SDKs, JDBC-style APIs | Pure CPU loops, which can oversubscribe the cores |
| `Main` | UI updates from a background resumption | Heavy work: every millisecond comes out of the frame budget |
| `Main.immediate` | Scopes tied to UI: `viewModelScope`, `lifecycleScope` | Nothing special, but know it runs inline |
| `Unconfined` | Tests and special operators | Application code that touches UI or thread-confined state |

`Default` has as many slots as cores (at least two). `IO` allows 64 parallel blocking tasks or the number of cores if that is larger. Both run on the same worker threads.

### Q3. Do Default and IO use different thread pools? What happens on `withContext(Dispatchers.IO)` from Default?

They share one `CoroutineScheduler`. The workers you see as `DefaultDispatcher-worker-N` run tasks from both. Each task is tagged as CPU or blocking, and each tag has its own parallelism limit: cores for CPU, 64 for blocking.

When you call `withContext(Dispatchers.IO)` on a Default worker, the scheduler usually keeps the block on the same thread and re-tags it as blocking. While it is blocking, that worker no longer counts against the CPU limit, so the scheduler may start another worker to keep the CPU slots full. When the block returns, switching back to Default is again usually a re-tag.

That is why main-safe wrappers are cheap and why you should not try to "optimise away" a `withContext(io)` in a hot path without measuring. The expensive hops are the ones to and from the main thread, which always go through the `MessageQueue`.

### Q4. Why is `Dispatchers.IO` limited to 64 tasks, and what do you do when you need more?

The limit protects the process. Blocking I/O threads mostly wait, so you can have more of them than cores, but each thread still costs stack memory and scheduler overhead, and an unbounded pool lets one misbehaving subsystem create hundreds of threads. 64 (or the core count, if larger) is the default value of the `kotlinx.coroutines.io.parallelism` system property.

When a subsystem needs its own budget, use IO's elasticity: `Dispatchers.IO.limitedParallelism(n)` creates a view whose limit is **not** counted against IO's 64. Each view shares the same threads, so in steady state you do not have extra threads, but at peak each subsystem gets its own guaranteed parallelism.

```kotlin
// A blocking legacy SDK that may block for seconds per call:
// give it a budget of 16 so it cannot starve general IO.
val legacySdkDispatcher = Dispatchers.IO.limitedParallelism(16, "legacy-sdk")
```

> [!SENIOR]
> The senior point is isolation. In an app with a blocking analytics SDK, a slow disk cache and a database, putting all three on raw `Dispatchers.IO` means one subsystem stalling can exhaust the shared 64 and stall the others. Giving each its own IO view bounds the blast radius without creating dedicated thread pools. Raising the global property is the wrong fix; it hides the problem and affects every library in the process.

### Q5. What is the difference between `Dispatchers.Main` and `Dispatchers.Main.immediate`? Which do the Jetpack scopes use?

Both run on the main thread through a `Handler` on the main `Looper`. `Main` always dispatches: each resumption is posted as a message and runs after the messages already queued. `Main.immediate` overrides `isDispatchNeeded` to return `false` when the current looper is already the main looper, so it runs inline instead.

`viewModelScope` and `lifecycleScope` use `Main.immediate`. The benefit shows up when you `launch` from a click handler or `collect` a flow that emits on main: the work starts in the same message instead of one message later, so a loading state is applied before the next frame and there is no flash of stale UI.

The cost is subtle reentrancy: code after `launch` may observe effects of the launched coroutine already having run until its first suspension. That surprises people in tests and in code that assumes `launch` is asynchronous.

### Q6. What does this print, and why?

```kotlin
// Runs on the main thread, for example in Activity.onCreate.
lifecycleScope.launch {                          // Main.immediate
    println("A")
    launch(Dispatchers.Main) { println("B") }
    withContext(Dispatchers.Default) { println("C") }
    println("D")
}
println("E")
```

`A` prints first. `E`, `B` and `D` then print in that order. `C` can land anywhere between `A` and `D`.

Walk through it. `lifecycleScope` uses `Main.immediate`, and `onCreate` runs on the main thread, so the outer coroutine starts inline: `A`. `launch(Dispatchers.Main)` always dispatches, so `B` is posted to the main `MessageQueue`. `withContext(Default)` suspends the outer coroutine and runs `C` on a worker thread. Because the outer coroutine is suspended, `launch` returns to `onCreate`: `E`. `B` can run only after `onCreate` returns to the looper, so it comes after `E`. `C` runs on another thread at the same time, so `C` races with both `E` and `B`. When the `C` block finishes, the resumption of the outer coroutine is posted to the main queue. `B` was posted earlier, so the looper runs `B` first, then the resumption prints `D`.

If you replaced `Dispatchers.Main` with nothing (inheriting `Main.immediate`), the answer changes in an interesting way: a coroutine launched with an immediate dispatcher while another one is already running inline is placed in a thread-local event loop rather than run recursively, so it runs when the outer coroutine suspends. The documentation calls the exact order of such nested immediate or unconfined starts an implementation detail, which is a good reason never to rely on it.

> [!SENIOR]
> The answer that impresses names which orders are guaranteed and which are races. Interviewers deliberately write puzzles where one pair of prints runs on different threads. Saying "`C` is on a worker, so it races with `E` and `B`, but `B` before `D` is guaranteed by queue order" shows you reason from the dispatch mechanism instead of memorising outputs.

### Q7. What is `Dispatchers.Unconfined`, and why is it rarely used in app code?

It never dispatches. The coroutine starts in the caller's thread and, after each suspension, continues in whichever thread resumed it. A coroutine that calls a Retrofit API under Unconfined continues on an OkHttp thread; after a `delay` it continues on the timer thread (`kotlinx.coroutines.DefaultExecutor` on the JVM).

That makes thread affinity depend on implementation details of whatever you suspended on, so touching the UI or any thread-confined state after a suspension is unsafe. Its legitimate uses are narrow: operators and adapters that must not add a dispatch hop, and tests, where `UnconfinedTestDispatcher` gives eager execution while still respecting virtual time.

### Q8. What exactly does `withContext` do, and what does it cost?

It runs a block with a merged context as a child of the caller's job, suspends the caller until the block completes, and returns its result or rethrows its exception. It is structured: cancelling the caller cancels the block.

Cost depends on what changes. If the context is identical, the block just runs. If only non-dispatcher elements change, it runs undispatched in place. If the dispatcher changes, the block is dispatched to the new dispatcher and the result is dispatched back, which is two scheduling hops. Between Default and IO those hops usually keep the same thread; to or from main they go through the `MessageQueue`.

One property is easy to miss: the return to the original context has a **prompt cancellation guarantee**. If the caller was cancelled while the block ran, the result is thrown away and the caller gets `CancellationException`. Good for UI correctness, but a resource opened inside the block and returned can leak.

### Q9. What is main-safety, and who owns the dispatcher switch?

A main-safe suspend function can be called from the main thread without blocking it. The convention on Android is that **every** suspend function is main-safe, and the class that performs the blocking or heavy work does the switching, with `withContext` inside its own implementation.

This puts the decision where the knowledge is. The data source knows it reads a file; the ViewModel does not, and should not guess. It also means callers never need dispatcher code, so the UI layer stays simple and refactoring a data source from blocking to suspending does not ripple upward.

```kotlin
class SettingsDataSource(private val file: File, private val io: CoroutineDispatcher) {
    suspend fun load(): Settings = withContext(io) {   // the blocking owner switches
        file.inputStream().use(Settings::parseFrom)
    }
}
```

### Q10. Should you wrap Retrofit or Room suspend calls in `withContext(Dispatchers.IO)`?

No. Retrofit's suspend support enqueues the call on OkHttp's dispatcher threads and suspends until the callback fires, so the calling thread doesn't wait for the network. Only a large request body can cost it time, because the converter may serialise it there, unless it uses `withStreaming()` (Retrofit 2.12 and newer). Room generates suspend DAO methods that run on Room's own background executor or coroutine context. Both are main-safe.

Wrapping them adds two dispatches and, worse, teaches the team that suspend functions might block, which erodes the main-safety convention. Where you do need a switch is around the work you do with the result: parsing a large payload, mapping thousands of rows, writing a file.

> [!SENIOR]
> In a large codebase, add a lint rule or code-review checklist item: `withContext(Dispatchers.IO)` in a ViewModel is a smell. It usually means either a blocking call hides in a lower layer that should own its switch, or the wrap is redundant.

### Q11. What does `limitedParallelism` do, and what exactly does `limitedParallelism(1)` guarantee?

It returns a view of the dispatcher that runs at most `n` blocks at once, reusing the parent's threads. Work beyond the limit waits in the view's queue. No threads are created, so views are cheap enough to create per subsystem.

`limitedParallelism(1)` guarantees serial execution and a happens-before relationship between consecutive blocks: writes made in one block are visible in the next. It does not guarantee the same thread, and it serialises **execution segments**. If a coroutine suspends inside the view, another queued block may run before it resumes.

So it confines state correctly when every access is a non-suspending block, and it is the recommended replacement for `newSingleThreadContext`. For a critical section that suspends in the middle, use a `Mutex`. For thread-affine APIs, use a real single-thread executor.

### Q12. A colleague uses `Dispatchers.IO.limitedParallelism(4)` to cap concurrent API calls at four. Does it work?

Not for suspend APIs. The view limits how many blocks are executing on threads at once. A coroutine awaiting a Retrofit response is suspended, holding no thread and no slot, so the view starts a fifth, sixth and hundredth request. The cap works only if the calls block a thread for their whole duration, as with a synchronous `Call.execute()`.

The right tool is a `Semaphore`, which holds the permit across suspension:

```kotlin
private val apiPermits = Semaphore(4)

suspend fun <T> limited(block: suspend () -> T): T = apiPermits.withPermit { block() }
```

This distinction (limit on running code versus limit on in-flight work) is a favourite senior follow-up because it tests whether you understand that suspension releases the thread.

### Q13. How do you create a dispatcher from an executor, and when would you need one?

Call `asCoroutineDispatcher()` on an `ExecutorService`. It returns an `ExecutorCoroutineDispatcher`, which is `Closeable`; closing it shuts down the executor.

You need one when an API requires a specific thread: rendering engines bound to a GL context, some native libraries, a database that uses thread-local connections, or a legacy SDK that asserts its creating thread. You also see it when a team must share an existing executor with Java code. For anything else, prefer `limitedParallelism` views, which reuse the shared scheduler instead of creating threads.

The production risk is lifecycle: these dispatchers own threads, so they must be created once per owner and closed with it. A `newSingleThreadContext` inside a function called per screen leaks one thread per call.

### Q14. How does `flowOn` work, and how does it differ from `withContext`?

`flowOn(context)` changes the context in which the **upstream** of the flow runs: the builder and every operator above `flowOn`. Downstream operators and the collector stay in the collector's context. When the dispatcher actually changes, `flowOn` runs the upstream in a separate coroutine and connects it to the collector through a channel buffer, so producer and consumer run concurrently.

`withContext` is for suspend functions: it changes the context of one block and returns. Inside `flow {}`, using `withContext` around `emit` violates context preservation and throws `IllegalStateException`. The rule is: suspend functions switch with `withContext`, flows switch with `flowOn`, and the collector chooses its own context through the scope it collects in.

### Q15. What happens when you call blocking code inside a coroutine?

It blocks whichever thread the dispatcher gave the coroutine, for as long as the call takes. Suspension cannot help, because the coroutine never reaches a suspension point. On Main that means dropped frames and, after 5 seconds without processing an input event, an ANR. On Default it removes one of the few CPU slots and can stall unrelated work. On IO it is intended, using one of the blocking slots. On a serial view it blocks the whole queue.

Cancellation also does nothing to a blocked thread: `Thread.sleep` or a socket read ignores `Job.cancel()`. Use `runInterruptible(io)` when the blocking API reacts to `Thread.interrupt()`, so cancellation interrupts it. Use `delay` instead of `Thread.sleep` in coroutine code, always.

### Q16. How do you make code that uses dispatchers testable?

Inject dispatchers rather than referencing `Dispatchers.IO` directly, either as constructor parameters with Hilt qualifiers or through a small provider interface. In tests, pass `StandardTestDispatcher(testScheduler)` (or `UnconfinedTestDispatcher` when you want eager execution), so everything runs on the test thread with virtual time.

For `Dispatchers.Main`, which you cannot inject into `viewModelScope`, call `Dispatchers.setMain(testDispatcher)` in a JUnit rule and `resetMain()` after. `runTest` then picks up the scheduler of the main test dispatcher, so all dispatchers share one clock and `advanceUntilIdle()` runs all pending work deterministically.

| Choice | Pros | Cons |
| --- | --- | --- |
| Qualifier-injected `CoroutineDispatcher` | Explicit, works with Hilt, no extra type | One parameter per dispatcher |
| `DispatcherProvider` interface | One parameter, easy to fake | An extra abstraction to maintain |
| Hard-coded `Dispatchers.IO` | Less code | Tests escape virtual time, become slow and flaky |

### Q17. What changed in kotlinx.coroutines 1.11 regarding dispatchers as context keys, and how do you read the current dispatcher?

1.11 deprecated using `CoroutineDispatcher` as the coroutine context key. The key that actually identifies the slot is `ContinuationInterceptor`; the dispatcher companion key was a convenience that encouraged code to assume every interceptor is a dispatcher. To read it, use `currentCoroutineContext()[ContinuationInterceptor]` and cast if you need dispatcher-specific methods.

In application code you should rarely need to read the dispatcher at all. If a function behaves differently depending on its dispatcher, that is a design smell: make it main-safe and let it switch explicitly.

### Q18. Jank reports in a 40-module app trace back to coroutine code on the main thread. How do you fix it and keep it fixed?

First find the work. Capture Perfetto traces of the janky interactions and look for long slices on the main thread under coroutine resumptions; enable `StrictMode` disk and network detection in debug builds to catch blocking I/O on main; and check Play vitals and JankStats data to prioritise screens.

Then fix by ownership. Blocking calls move behind main-safe data sources that switch with injected dispatchers. CPU work such as JSON parsing of large responses, list diffing and Markdown rendering moves to `withContext(defaultDispatcher)` or `flowOn`. Redundant `withContext(IO)` wraps around Retrofit and Room calls are removed so the convention is clear.

Finally make it stick:

- A shared `core-coroutines` module that provides the dispatcher qualifiers, so every module injects rather than hard-codes.
- A custom lint check (or Detekt rule) that flags `Dispatchers.IO` and `Dispatchers.Default` outside that module, `runBlocking` in production code and `Thread.sleep` in suspend functions.
- StrictMode in debug and in instrumented tests with a penalty that fails the test.
- Macrobenchmark frame timing tests for the key journeys in CI, so a regression shows up as a number before release.

> [!SENIOR]
> The senior part is turning a one-off fix into a guardrail. Jank comes back when the convention lives only in a wiki. A lint rule, a dispatcher module and a benchmark gate cost a few days and keep hundreds of future pull requests honest.

## Problem solving

### Problem 1: Find and fix the threading bugs

This ViewModel ships, and users report jank on the feed screen and occasional freezes. Identify every threading problem and rewrite it.

```kotlin
class FeedViewModel(private val api: FeedApi, private val db: LegacyFeedDb) : ViewModel() {
    private val dbContext = newSingleThreadContext("feed-db")
    val state = MutableStateFlow<FeedState>(FeedState.Loading)

    fun refresh() = viewModelScope.launch {
        val json = withContext(Dispatchers.IO) { api.feedJson() }       // suspend Retrofit call
        val items = Json.decodeFromString<List<FeedItem>>(json)          // 2 MB payload
        withContext(Dispatchers.Default) {
            db.replaceAll(items)                                          // blocking JDBC-style API
            Thread.sleep(300)                                             // "let the db settle"
        }
        state.value = FeedState.Loaded(items)
    }
}
```

#### Solution

Problems, in order of impact:

1. A 2 MB JSON decode runs on `Main.immediate` (the `viewModelScope` dispatcher): a long main-thread slice and dropped frames.
2. A blocking database write and a `Thread.sleep` run on `Default`, holding CPU slots. Under load this stalls unrelated CPU work.
3. `Thread.sleep` ignores cancellation and should not exist; if a wait is truly needed, use `delay`.
4. `withContext(Dispatchers.IO)` around a suspend Retrofit call is redundant.
5. `newSingleThreadContext` creates an executor per ViewModel that is never closed. It is unused here, so its thread has not started yet, but the first dispatch to it would leak one thread per screen visit.
6. Dispatchers are hard-coded, so the class cannot be tested on virtual time.
7. Threading decisions live in the ViewModel instead of the layer that does the work.

```kotlin
@Singleton // one instance, so every caller shares the same dbWriter
class FeedRepository @Inject constructor(
    private val api: FeedApi,
    private val db: LegacyFeedDb,
    @IoDispatcher private val io: CoroutineDispatcher,
    @DefaultDispatcher private val cpu: CoroutineDispatcher,
) {
    // The legacy db is not thread-safe: serialise writes on an IO view.
    private val dbWriter = io.limitedParallelism(1, "feed-db-writer")

    suspend fun refresh(): List<FeedItem> {
        val json = api.feedJson()                                  // main-safe already
        val items = withContext(cpu) { Json.decodeFromString<List<FeedItem>>(json) }
        withContext(dbWriter) { db.replaceAll(items) }             // blocking, serialised
        return items
    }
}

@HiltViewModel
class FeedViewModel @Inject constructor(private val repository: FeedRepository) : ViewModel() {
    private val _state = MutableStateFlow<FeedState>(FeedState.Loading)
    val state: StateFlow<FeedState> = _state.asStateFlow()

    fun refresh() {
        viewModelScope.launch {
            _state.value = FeedState.Loaded(repository.refresh())
        }
    }
}
```

Better still, have Retrofit decode with a kotlinx.serialization converter (the converter runs on OkHttp's thread), which removes the explicit decode step. The ViewModel now has no dispatcher code, the repository is testable with injected test dispatchers, and the serial view replaces the single-thread context without creating a thread. Error handling is left out here; the exception-handling topic covers it.

### Problem 2: Per-key serial writes with a global cap

You persist per-conversation drafts with a blocking file API. Writes for the **same** conversation must happen in submission order and never overlap. Writes for **different** conversations may run in parallel, but never more than 4 at once overall. There may be thousands of conversations.

#### Solution

Build a 4-wide IO view as the global budget, then stripe keys across a fixed number of serial views on top of it. A view of a view is legal and cheap, and striping bounds memory regardless of how many keys exist.

```kotlin
class DraftWriter(
    io: CoroutineDispatcher,
    private val store: BlockingDraftStore,
    stripes: Int = 16,
) {
    private val budget = io.limitedParallelism(4, "drafts")
    private val lanes = Array(stripes) { index -> budget.limitedParallelism(1, "drafts-$index") }

    private fun laneFor(conversationId: String) =
        lanes[(conversationId.hashCode() and Int.MAX_VALUE) % lanes.size]

    // Blocking body: runs as one segment, so same-key writes cannot interleave.
    suspend fun save(conversationId: String, text: String) =
        withContext(laneFor(conversationId)) {
            store.write(conversationId, text)
        }
}
```

Why it works: each lane runs one block at a time in FIFO order, so writes for one conversation are ordered and exclusive. All lanes feed the 4-wide budget, so at most 4 writes run at once. Two different conversations may share a lane and then wait for each other; with 16 lanes and a budget of 4, that false sharing costs little.

Two caveats worth saying. Ordering holds for callers that call `save` sequentially; two concurrent callers racing to submit have no defined order, which is inherent. And this relies on the body being blocking: if `store.write` were a suspend function, a lane would release between segments and writes could interleave. In that case keep a fair `Mutex` per stripe and a `Semaphore(4)` as the budget instead.

Complexity: O(1) per call for lane selection, O(stripes) memory, no extra threads.

### Problem 3: Predict the threads

What does this print on a JVM, and why? Debug mode is off.

```kotlin
fun main() = runBlocking {
    fun t() = Thread.currentThread().name
    println("A ${t()}")
    withContext(Dispatchers.Default) {
        println("B ${t()}")
        withContext(Dispatchers.IO) { println("C ${t()}") }
    }
    launch(Dispatchers.Unconfined) {
        println("D ${t()}")
        delay(10)
        println("E ${t()}")
    }
    println("F ${t()}")
}
```

#### Solution

```text
A main
B DefaultDispatcher-worker-1
C DefaultDispatcher-worker-1
D main
F main
E kotlinx.coroutines.DefaultExecutor
```

- `A`: `runBlocking` runs its event loop on the calling thread, `main`.
- `B`: `withContext(Default)` dispatches to a scheduler worker.
- `C`: switching from Default to IO usually keeps the same worker; the scheduler only re-tags the task. "Usually" is the honest answer: the documentation calls this best effort, so `worker-2` is possible.
- `D`: Unconfined runs the new coroutine immediately in the caller's thread, before `launch` returns.
- `F`: the Unconfined coroutine suspended in `delay`, so `launch` returns and `runBlocking` continues on `main`.
- `E`: Unconfined has no `Delay` implementation of its own, so the timer of the default delay executor resumes it, and Unconfined continues on that thread.

The lesson for Android: with Unconfined, the thread after a suspension belongs to whoever resumed you.

## Recap

- A dispatcher is the `ContinuationInterceptor` in the context: on each resumption, `isDispatchNeeded` and `dispatch` decide the thread. Read it with the `ContinuationInterceptor` key (the dispatcher key is deprecated in 1.11).
- `Default` (cores, at least 2) and `IO` (64 or cores) are two limits on one shared scheduler; `withContext(IO)` from Default usually stays on the same thread.
- IO views from `limitedParallelism` are elastic: they do not count against IO's 64, which lets you give subsystems isolated budgets.
- `limitedParallelism(1)` means serial execution with happens-before, not one thread, and it serialises segments, not suspend blocks. It limits running code, not in-flight suspended work: use a `Semaphore` for that.
- `Main` always posts; `Main.immediate` runs inline when already on main and is what `viewModelScope` and `lifecycleScope` use.
- `Unconfined` continues on whatever thread resumed it: avoid it in app code.
- Every suspend function is main-safe; the class that blocks owns the `withContext`. Do not wrap Retrofit or Room suspend calls.
- Flows switch upstream context with `flowOn`, never with `withContext` around `emit`.
- Blocking calls hold the thread and ignore cancellation; use IO, `runInterruptible` and `delay`, never `Thread.sleep` or `runBlocking` on main.
- Inject dispatchers, set Main in a test rule, and share one `TestCoroutineScheduler` so tests run on virtual time.
