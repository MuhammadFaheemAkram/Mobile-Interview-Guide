---
title: Builders, Scopes & Structured Concurrency
summary: launch, async and runBlocking, coroutineScope versus supervisorScope, CoroutineScope and its context, the parent-child Job tree, why GlobalScope is discouraged, lifecycle-bound custom scopes, parallel decomposition, CoroutineStart modes and why passing a Job to a builder breaks structure.
level: advanced
tags: [android, kotlin, coroutines, structured-concurrency, coroutinescope, job, async, launch, supervisorscope]
checked: 2026-12-23
---

## Overview

The log looked like good news: a full photo backup in under a second.

```text
14:02:07.112  Backup started, 240 photos
14:02:07.127  Backup finished
```

At that moment not one photo had reached the server.

```kotlin
suspend fun backUp(photos: List<Photo>) {
    CoroutineScope(Dispatchers.IO).launch {
        photos.forEach { api.upload(it) }
    }
}
```

The function is `suspend`, so the caller believes that it returns when the work is done. But `launch` started the uploads in a scope that nobody else knows, and `backUp` returned at once. Cancelling the caller does not stop the uploads either. With `coroutineScope { }` in place of `CoroutineScope(...)`, both problems disappear. The two names differ by one capital letter, and it decides who owns the work.

**Structured concurrency** is the rule that every coroutine is started inside a **scope**, becomes a **child** of that scope's `Job`, and cannot outlive it. When a scope is cancelled, all its children are cancelled. When a scope function such as `coroutineScope {}` returns, every coroutine started inside it has finished. When a child fails, the failure travels up to the parent.

On Android, `viewModelScope` cancels everything a ViewModel started when the ViewModel is cleared; `lifecycleScope` cancels on `DESTROYED`; a Compose `rememberCoroutineScope()` cancels when the composable leaves the composition. Nothing has to be disposed by hand.

Interviewers probe three areas:

- **Semantics**: how `launch`, `async`, `runBlocking`, `withContext`, `coroutineScope` and `supervisorScope` differ, and what happens to siblings when one child fails.
- **Design**: which scope owns which work. Work that must survive a screen (saving a draft, an upload) cannot live in `viewModelScope`.
- **Anti-patterns**: `GlobalScope`, `runBlocking` on the main thread, and `launch(Job())`. Since kotlinx.coroutines 1.11, passing a `Job` to `launch`, `async` or `produce` is deprecated and gives a compiler warning.

Cancellation and exception handling have their own topics in this section (Jobs, Cancellation & Timeouts, and Exception Handling & Supervision). This page is about the tree: who creates coroutines, who owns them, and how their lifetimes nest.

## How it works under the hood

### `CoroutineScope` is just a context holder

```kotlin
public interface CoroutineScope {
    public val coroutineContext: CoroutineContext
}
```

That is the entire interface. A scope is a `CoroutineContext` that, by convention, contains a `Job`. All builders (`launch`, `async`, `produce`) are **extension functions on `CoroutineScope`**, which is how they find a parent: they read the scope's context, and its `Job` becomes the parent of the new coroutine.

Two different things share a name, and interviewers like the confusion:

| Name | What it is |
| --- | --- |
| `CoroutineScope(context)` (capital C, a function) | A factory that creates a scope object; adds a `Job()` if the context has none. You own it and must cancel it |
| `coroutineScope { }` (lowercase, a suspend function) | A scope function: creates a child scope inside the current coroutine, runs the block, waits for all children, returns the block's result |
| `MainScope()` | A factory: `SupervisorJob() + Dispatchers.Main` |
| `GlobalScope` | A singleton scope with `EmptyCoroutineContext`: no Job, so no parent |

### How a builder computes the child's context

When you call `scope.launch(context) { }`:

1. **Combine**: `scope.coroutineContext + context`. Elements in `context` override the scope's (right side wins).
2. **Default dispatcher**: if no `ContinuationInterceptor` is present, add `Dispatchers.Default`. In debug mode a `CoroutineId` is added too.
3. **New Job**: the coroutine object itself (`StandaloneCoroutine` for `launch`, `DeferredCoroutine` for `async`) is a `Job`. When it is created, even with `LAZY`, it looks up the `Job` in the combined context and attaches itself as a child of it (`parent.attachChild(this)`).
4. **Start** according to `CoroutineStart`.

```mermaid
flowchart LR
  S["scope.coroutineContext: Job A, Main.immediate, name"] --> P["plus builder context: Dispatchers.IO"]
  P --> D["add Default if no dispatcher"]
  D --> J["new coroutine Job B, parent is Job A"]
  J --> C["child context: Job B, Dispatchers.IO, name"]
```

The step that matters for the anti-patterns: the parent is **whatever `Job` is in the combined context**. If you pass a `Job` in `context`, it replaces the scope's Job, and the new coroutine becomes a child of the Job you passed, not of the scope.

### The Job tree and its three rules

```mermaid
flowchart TD
  VM["viewModelScope: SupervisorJob"] --> L1["launch: loadScreen"]
  VM --> L2["launch: observeCart"]
  L1 --> CS["coroutineScope inside loadScreen"]
  CS --> A1["async: profile"]
  CS --> A2["async: feed"]
  CS --> A3["async: banners"]
  AS["applicationScope: SupervisorJob"] -.->|"separate tree"| U["launch: upload draft"]
```

1. **A parent completes only after all its children complete.** A Job whose body has finished but whose children are still running is in the **Completing** state. `coroutineScope {}` and `withContext {}` suspend until their children finish, which is why they can return a value computed by children.
2. **Cancellation flows down.** Cancelling a Job cancels all its descendants. Cancelling a child never cancels its parent (a child's `CancellationException` is treated as normal).
3. **Failure flows up.** When a child fails with a real exception, it cancels its parent with that exception, which cancels all the parent's other children, and the failure continues upward until it reaches a scope that handles it: a `supervisorScope` or `SupervisorJob`, a scope function that rethrows it to its caller, or a root coroutine whose uncaught exception goes to the `CoroutineExceptionHandler` (on Android, the default handler crashes the app).

The Job lifecycle, briefly (Jobs, Cancellation & Timeouts owns the details):

```mermaid
stateDiagram-v2
  [*] --> New: start LAZY
  [*] --> Active: start DEFAULT
  New --> Active: start or join
  Active --> Completing: body finished
  Completing --> Completed: all children done
  Active --> Cancelling: cancel or failure
  Completing --> Cancelling: child failed
  Cancelling --> Cancelled: all children done
  Completed --> [*]
  Cancelled --> [*]
```

### The builders

| Builder | Returns | Suspends caller? | Result | Typical use |
| --- | --- | --- | --- | --- |
| `launch` | `Job` | No, returns immediately | None | Fire work owned by a scope: load a screen, collect a flow |
| `async` | `Deferred<T>` | No, returns immediately | `await()` | Parallel decomposition inside a scope function |
| `runBlocking` | `T` | **Blocks the thread** | The block's value | `main()` functions, bridging blocking APIs in rare cases; not tests (use `runTest`), never on the Android main thread |
| `withContext(ctx)` | `T` | Yes | The block's value | Switch dispatcher or add context for a block, sequentially |
| `coroutineScope { }` | `T` | Yes | The block's value | Group children; fail together |
| `supervisorScope { }` | `T` | Yes | The block's value | Group children; fail independently |
| `produce` | `ReceiveChannel<E>` | No | Channel | Channels topic |

`withContext`, `coroutineScope` and `supervisorScope` are **scope functions**: they do not create a new independent coroutine from the caller's point of view; they create a child Job, run the block in the caller's coroutine (possibly on another dispatcher for `withContext`), wait for all children and return. They are structured by construction.

`launch` and `async` are **builders**: they start a new concurrent coroutine and return a handle immediately.

### `launch` versus `async`

- `launch` is for side effects. Its failure is reported through the Job tree immediately: a failed `launch` child cancels its parent.
- `async` returns a `Deferred<T>`, a `Job` with a result. `await()` suspends until it completes and returns the value or **rethrows** its exception.
- Inside a regular (non-supervisor) scope, a failed `async` also cancels its parent immediately, **whether or not anyone has called `await()` yet**. The exception is delivered twice in a sense: it cancels the scope, and `await()` rethrows it. Inside a supervisor, a failed `async` holds its exception until `await()`.
- `async { work() }.await()` immediately is a slower spelling of `withContext(...) { work() }`; it adds a coroutine for nothing.

### `await` versus `awaitAll`

```kotlin
val (a, b) = coroutineScope {
    val a = async { fetchA() }
    val b = async { fetchB() }
    a.await() to b.await()
}
```

Inside `coroutineScope`, if `fetchB` fails while you are still waiting on `a.await()`, the scope is cancelled anyway (failure flows up), so `a` is cancelled and the scope rethrows promptly. The order of `await` calls does not delay the failure.

`awaitAll(d1, d2, ...)` (and `List<Deferred<T>>.awaitAll()`) returns all results in order, and **fails as soon as any deferred fails**, rather than waiting in sequence. This matters outside a failing scope, for example in a `supervisorScope` or with deferreds from different scopes. `joinAll` is the same for Jobs without results.

### `coroutineScope` versus `supervisorScope`

| | `coroutineScope` | `supervisorScope` |
| --- | --- | --- |
| Child fails | Cancels the scope and all siblings, then rethrows to the caller | Siblings keep running; the scope is not cancelled |
| Where a failed `launch` child's exception goes | Up to the scope, rethrown from `coroutineScope` | To the `CoroutineExceptionHandler` in the context, or the default handler (crash on Android) |
| Where a failed `async` child's exception goes | Cancels the scope; rethrown by `await` and by the scope | Only rethrown by `await()` |
| Block itself throws | Cancels children, rethrows | Cancels children, rethrows |
| Use when | All results are needed; partial results are useless | Partial results are useful: dashboard widgets, independent sync tasks |

The `supervisorScope` row about `launch` is the trap: in a supervisor, each child is treated like a root for exception reporting. A failing `launch` inside `supervisorScope` with no handler crashes the app on Android. Children of a supervisor should handle their own errors (try/catch inside, or `async` plus `await` in a try/catch, or `runCatching` that rethrows cancellation).

### `SupervisorJob` versus `supervisorScope`

A `SupervisorJob()` is a Job whose `childCancelled` ignores child failures, so one failed child does not cancel the others. `viewModelScope`, `lifecycleScope`, `MainScope()` and a well-built application scope all use one, so that one failed `launch` does not kill the whole ViewModel.

`supervisorScope {}` gives the same semantics to a block inside a coroutine, structured: it waits for its children and is cancelled with its caller.

The supervision is **only one level deep**: grandchildren created inside a normal `launch` under a `SupervisorJob` still cancel their siblings within that `launch`.

### Why `GlobalScope` is discouraged

`GlobalScope` has no Job. Coroutines launched in it:

- are **roots**: nothing cancels them when a screen, ViewModel or user session ends, so they leak whatever they capture (an Activity, a ViewModel, a repository with a logged-out user's data);
- are **not awaited** by anyone, so you cannot know when they finish or test them deterministically;
- report failures to the default uncaught exception handler (crash on Android) rather than to a caller;
- run on `Dispatchers.Default` unless told otherwise.

It is annotated `@DelicateCoroutinesApi`, so using it requires an explicit opt-in. Legitimate uses are rare: a top-level process-wide daemon in a JVM program. In an Android app, the replacement is an **injected application scope** with a `SupervisorJob`, which is still a root but has an owner, a dispatcher you choose, an exception handler you choose, and can be replaced by a `TestScope` in tests.

### Lifecycle-bound scopes on Android

| Scope | Context | Cancelled when |
| --- | --- | --- |
| `viewModelScope` | `SupervisorJob() + Dispatchers.Main.immediate` | The ViewModel is cleared (`onCleared`) |
| `lifecycleScope` (Activity, Fragment) | `SupervisorJob() + Dispatchers.Main.immediate` | The Lifecycle reaches `DESTROYED` |
| `viewLifecycleOwner.lifecycleScope` (Fragment) | Same | The Fragment's view is destroyed (`onDestroyView`) |
| `rememberCoroutineScope()` (Compose) | The composition's context (Main, with the frame clock) | The call site leaves the composition |
| `LaunchedEffect(key)` (Compose) | A coroutine, not a scope you hold | Leaves the composition or the key changes |
| Application scope (yours) | `SupervisorJob() + Dispatchers.Default` (typically) | Never in production; replaced in tests |
| `CoroutineWorker.doWork` | A coroutine run by WorkManager | The work is stopped or constraints are no longer met |

Coroutines on Android, later in this section, covers `repeatOnLifecycle` and lifecycle-aware collection. The structural point here: pick the scope whose lifetime matches the work.

```mermaid
flowchart TD
  Q1{"Should the work stop when the user leaves the screen?"}
  Q1 -->|"yes"| Q2{"Is it UI element state only?"}
  Q2 -->|"yes"| C["rememberCoroutineScope or LaunchedEffect"]
  Q2 -->|"no"| V["viewModelScope"]
  Q1 -->|"no"| Q3{"Must it survive process death?"}
  Q3 -->|"yes"| W["WorkManager"]
  Q3 -->|"no"| A["injected application scope"]
```

### Custom scopes: the contract

If you create a scope with `CoroutineScope(...)`, you take on the job a lifecycle library would do:

1. Give it a `SupervisorJob` (usually) so one failed task does not cancel the rest.
2. Choose its dispatcher explicitly, usually `Dispatchers.Main.immediate` for UI-bound components or `Dispatchers.Default` for background components.
3. Install a `CoroutineExceptionHandler` if its root coroutines can fail and you want logging instead of a crash (for UI scopes it is often better to let a bug crash in debug).
4. **Cancel it** at the end of the owner's life: `scope.cancel()` in `onDestroy`, `onDetachedFromWindow`, `close()`, or a lifecycle observer.

A cancelled scope cannot be reused: anything launched in it later is cancelled immediately, silently. Components with a restartable lifecycle (a custom View that can be re-attached) should create a new scope on each start or cancel only the children (`coroutineContext.cancelChildren()`).

### `CoroutineStart` modes

| Mode | Behaviour | Use |
| --- | --- | --- |
| `DEFAULT` | Schedules the coroutine on its dispatcher immediately. If cancelled before it starts running, it never runs | Almost everything |
| `LAZY` | Created in the New state; starts on `start()`, `join()` or `await()` | Deferred work that may not be needed; careful with parents (see traps) |
| `ATOMIC` | Like DEFAULT, but cannot be cancelled before it starts executing; it runs at least until its first suspension point | Rare: guaranteeing a cleanup or hand-off coroutine starts |
| `UNDISPATCHED` | Runs immediately on the **current thread** until its first suspension; after resuming, uses its dispatcher | Starting a collector synchronously so it does not miss the first emissions; avoiding a dispatch hop |

`UNDISPATCHED` and `Dispatchers.Main.immediate` overlap: called from an ordinary main-thread callback, `viewModelScope.launch { }` already runs inline until the first suspension because the dispatcher reports that no dispatch is needed. `UNDISPATCHED` forces that behaviour on any dispatcher, from any thread.

### Why passing a `Job` to a builder breaks structure

```kotlin
viewModelScope.launch(Job()) { refresh() }            // broken
viewModelScope.launch(SupervisorJob()) { refresh() }  // broken, and very common
viewModelScope.async(NonCancellable) { save() }       // broken: NonCancellable is a Job too
```

Because a builder uses whatever `Job` is in the combined context as the parent, each of these creates a coroutine whose parent is the Job you passed, **not** `viewModelScope`'s Job. Consequences:

- `viewModelScope` being cancelled in `onCleared` does not cancel it: a leak, and possibly UI updates after the screen is gone.
- Nothing waits for it, so tests and `coroutineScope` callers cannot rely on completion.
- With `Job()`, a failure cancels that `Job`. If the same `Job` instance is stored in a field and reused for later launches, every later launch is cancelled immediately and silently.
- Developers usually write `launch(SupervisorJob())` believing it makes the child "supervised". It does the opposite of what they intend: it detaches it. A `SupervisorJob` passed to `launch` supervises nothing, because the new coroutine is its only child.

kotlinx.coroutines 1.11 adds deprecated overloads of `launch`, `async` and `produce` that take a `Job`, so the compiler warns that this breaks structured concurrency. The warning only covers an argument that is itself a `Job`: `launch(Dispatchers.IO + Job())` compiles without one and is just as broken. `withContext(Job())` has the same structural problem and is not flagged either.

What to use instead:

| Intent | Correct tool |
| --- | --- |
| "Children should fail independently" | `supervisorScope { }` inside the coroutine, or a scope built with `SupervisorJob()` |
| "This work must outlive the screen" | Launch it in an injected application scope (or WorkManager), explicitly |
| "This cleanup must run even when cancelled" | `withContext(NonCancellable) { }` inside a `finally` |
| "I need a handle to cancel this one task" | Keep the `Job` returned by `launch` and call `cancel()` on it |

### `runBlocking`

`runBlocking` creates an event loop on the current thread, runs the coroutine on it, and **blocks the thread** until the coroutine and all its children complete. It exists to bridge from blocking code into coroutines at the top of a program (`fun main() = runBlocking { }`).

On Android:

- On the main thread it freezes the UI and, if long enough, causes an ANR.
- It can **deadlock**: `runBlocking` on the main thread waiting for a coroutine that needs `Dispatchers.Main` to resume will wait forever, because the main thread is blocked inside `runBlocking`.
- In tests, `runTest` replaces it, with virtual time and uncaught-exception checking (Testing Coroutines & Flow covers it).
- A legitimate use: implementing a blocking interface that a library calls on a background thread, such as OkHttp's `Authenticator.authenticate` (a token refresh). Even there, keep it off the main thread and bound it with a timeout.

kotlinx.coroutines 1.11 added a `callsInPlace(EXACTLY_ONCE)` contract to `runBlocking`, so the compiler knows the block runs exactly once (useful for initialising `val`s inside it).

## Code examples

### Parallel decomposition with `coroutineScope` and `async`

```kotlin
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

data class HomeScreen(val profile: Profile, val feed: List<Post>, val banners: List<Banner>)

class HomeRepository(
    private val profileApi: ProfileApi,
    private val feedApi: FeedApi,
    private val bannerApi: BannerApi,
) {
    /**
     * All three requests run in parallel. If any fails, the other two are cancelled
     * and the exception is rethrown to the caller. When this returns, nothing is left running.
     */
    suspend fun loadHome(userId: String): HomeScreen = coroutineScope {
        val profile = async { profileApi.profile(userId) }
        val feed = async { feedApi.feed(userId, page = 0) }
        val banners = async { bannerApi.banners() }
        HomeScreen(profile.await(), feed.await(), banners.await())
    }
}

interface ProfileApi { suspend fun profile(userId: String): Profile }
interface FeedApi { suspend fun feed(userId: String, page: Int): List<Post> }
interface BannerApi { suspend fun banners(): List<Banner> }
class Profile
class Post
class Banner
```

`async` inherits the caller's dispatcher. If the APIs are Retrofit suspend functions, they are main-safe and this can be called from `viewModelScope` directly.

### Partial results with `supervisorScope`

```kotlin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withTimeout

sealed interface WidgetState {
    data class Loaded(val data: WidgetData) : WidgetState
    data class Failed(val error: Throwable) : WidgetState
}

class WidgetData(val id: String)

interface WidgetApi { suspend fun load(id: String): WidgetData }

suspend fun loadDashboard(ids: List<String>, api: WidgetApi): Map<String, WidgetState> =
    supervisorScope {
        val deferreds = ids.associateWith { id ->
            async { withTimeout(3_000) { api.load(id) } }
        }
        deferreds.mapValues { (_, deferred) ->
            try {
                WidgetState.Loaded(deferred.await())
            } catch (e: CancellationException) {
                // Two very different cases arrive here:
                // 1. the caller was cancelled (screen closed): we must stop, so rethrow;
                // 2. only this child was cancelled, here by its own timeout: a widget failure.
                currentCoroutineContext().ensureActive()  // throws in case 1
                WidgetState.Failed(e)                     // case 2
            } catch (e: Exception) {
                WidgetState.Failed(e)
            }
        }
    }
```

A subtlety worth saying out loud: `withTimeout` throws `TimeoutCancellationException`, a subclass of `CancellationException`, so a timed-out child counts as **cancelled**, not failed, and its `await()` throws a cancellation exception. A blanket `catch (e: CancellationException) { throw e }` would turn one slow widget into a cancelled dashboard. Checking whether the **current** coroutine is still active separates "my child was cancelled" from "I was cancelled". The next example avoids the question by converting outcomes inside each child.

### Converting failures inside the child

```kotlin
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull

suspend fun loadDashboardSafely(ids: List<String>, api: WidgetApi): List<Pair<String, WidgetState>> =
    coroutineScope {
        ids.map { id ->
            async {
                val state = try {
                    withTimeoutOrNull(3_000) { api.load(id) }
                        ?.let { WidgetState.Loaded(it) }
                        ?: WidgetState.Failed(IllegalStateException("timeout"))
                } catch (e: java.io.IOException) {
                    WidgetState.Failed(e)     // catch only expected failures; bugs still fail the scope
                }
                id to state
            }
        }.awaitAll()                          // results in input order
    }
```

No child ever fails for expected reasons, so a plain `coroutineScope` is enough, and cancellation of the caller still propagates because we never catch `CancellationException`. Unexpected exceptions (bugs) still fail the whole load, which is usually what you want.

### An injected application scope for work that outlives the screen

```kotlin
import javax.inject.Inject
import javax.inject.Qualifier
import javax.inject.Singleton
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

@Qualifier
@Retention(AnnotationRetention.BINARY)
annotation class ApplicationScope

@Module
@InstallIn(SingletonComponent::class)
object CoroutineScopesModule {
    @Provides
    @Singleton
    @ApplicationScope
    fun provideApplicationScope(): CoroutineScope = CoroutineScope(
        SupervisorJob() +
            Dispatchers.Default +
            CoroutineExceptionHandler { _, e -> android.util.Log.e("AppScope", "Uncaught", e) }
    )
}

class DraftRepository @Inject constructor(
    private val dao: DraftDao,
    @ApplicationScope private val appScope: CoroutineScope,
) {
    /**
     * Called when the user leaves the editor. The ViewModel's scope is about to be cancelled,
     * so the write runs in the application scope and the caller waits only while it is still around.
     */
    suspend fun saveOnExit(draft: Draft) {
        appScope.launch { dao.upsert(draft) }.join()
    }
}

interface DraftDao { suspend fun upsert(draft: Draft) }
class Draft
```

`appScope.launch { }.join()`: the write is owned by the application scope, so it completes even if the ViewModel is cleared mid-write; the caller's `join()` is cancelled with the caller, but cancelling a `join()` does not cancel the joined Job. `join()` also hides a failed write (it only reaches the scope's handler), so use `async` and `await()` if the caller must know. For work that must survive process death (an upload), use WorkManager instead.

### A scope tied to a custom component's lifecycle

```kotlin
import android.content.Context
import android.util.AttributeSet
import android.widget.FrameLayout
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch

/** A legacy View that observes a Flow while attached. */
class StockTickerView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : FrameLayout(context, attrs) {

    var prices: Flow<Double>? = null   // set before the view is attached
    private var scope: CoroutineScope? = null

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        // New scope per attach: a cancelled scope cannot be reused after re-attachment.
        val attachedScope = MainScope()
        scope = attachedScope
        prices?.let { flow ->
            attachedScope.launch { flow.collect { render(it) } }
        }
    }

    override fun onDetachedFromWindow() {
        scope?.cancel()
        scope = null
        super.onDetachedFromWindow()
    }

    private fun render(price: Double) {
        contentDescription = "Price $price"
    }
}
```

In practice, `findViewTreeLifecycleOwner()?.lifecycleScope` or `doOnAttach` helpers do the same; writing it out shows the contract of a custom scope: create, own, cancel.

### Bounded parallelism that preserves order

```kotlin
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/**
 * Runs [transform] for every element with at most [limit] running at once.
 * Results are returned in input order. The first failure cancels the rest.
 */
suspend fun <T, R> List<T>.mapConcurrently(limit: Int, transform: suspend (T) -> R): List<R> {
    require(limit > 0) { "limit must be positive" }
    return coroutineScope {
        val permits = Semaphore(limit)
        map { item -> async { permits.withPermit { transform(item) } } }.awaitAll()
    }
}
```

Each element gets a coroutine (cheap, they are suspended waiting for a permit), but only `limit` execute `transform` at any time. For tens of thousands of elements, a fixed pool of `limit` workers reading from a channel avoids creating all the coroutines up front.

### `CoroutineStart.UNDISPATCHED` so a collector does not miss the first event

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch

class EventBus(private val scope: CoroutineScope) {
    private val events = MutableSharedFlow<String>() // no replay: late subscribers miss events

    fun startListening(onEvent: (String) -> Unit) {
        // With DEFAULT on a background dispatcher, the collector might subscribe only after
        // the next emit. UNDISPATCHED runs until collect() has subscribed, before returning.
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            events.collect { onEvent(it) }
        }
    }

    suspend fun publish(event: String) = events.emit(event)
}
```

### The `launch(SupervisorJob())` bug and its fix

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope

class SyncViewModel(private val repo: SyncRepository) : ViewModel() {

    // Bug: the coroutine's parent is the new SupervisorJob, not viewModelScope's Job.
    // It is not cancelled in onCleared, and the "supervision" protects nothing.
    fun syncBroken() {
        // viewModelScope.launch(SupervisorJob()) { repo.syncContacts(); repo.syncPhotos() }
    }

    // Fix: stay a child of viewModelScope; supervise the two independent tasks explicitly.
    fun sync() {
        viewModelScope.launch {
            supervisorScope {
                launch { runCatchingNonCancellation { repo.syncContacts() } }
                launch { runCatchingNonCancellation { repo.syncPhotos() } }
            }
        }
    }

    private suspend fun runCatchingNonCancellation(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            android.util.Log.w("Sync", "Task failed", e)   // children of a supervisor handle their own errors
        }
    }
}

interface SyncRepository {
    suspend fun syncContacts()
    suspend fun syncPhotos()
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"`launch(SupervisorJob())` makes the coroutine supervised."** It makes it detached. The passed Job becomes its only parent, so it is no longer a child of the scope: it is not cancelled with the scope and nothing waits for it. Use `supervisorScope {}` inside the coroutine, or a scope built with `SupervisorJob()`. Since kotlinx.coroutines 1.11, passing a Job to `launch`, `async` or `produce` is flagged as deprecated.

> [!TRAP]
> **"`supervisorScope` means exceptions in children are handled."** It means they do not cancel siblings. A failing `launch` child of a supervisor reports its exception to the `CoroutineExceptionHandler` in its context or, without one, to the thread's uncaught exception handler, which crashes an Android app. Catch inside each child or use `async` and catch around `await()`.

> [!TRAP]
> **"A failed `async` does nothing until I call `await()`."** Only in a supervisor. In a normal scope (`coroutineScope`, a `launch` body) a failed `async` cancels its parent immediately, even if `await()` is never called. Wrapping only `await()` in try/catch does not stop the scope from being cancelled.

> [!WARNING]
> **`runBlocking` on the main thread.** It blocks the Looper. If anything inside needs `Dispatchers.Main` (a `withContext(Dispatchers.Main)`, a Main-bound repository callback), it deadlocks: the coroutine waits for the main thread, and the main thread waits inside `runBlocking`. The result is an ANR with the main thread parked in `runBlocking`.

> [!TRAP]
> **"`GlobalScope.launch` is fine for fire-and-forget."** It has no owner: no cancellation on logout or screen exit, no way to wait for it in tests, and failures go straight to the uncaught handler. Inject an application scope instead, with a SupervisorJob, a chosen dispatcher and a handler. The work is still fire-and-forget, but it is owned and testable.

> [!TRAP]
> **"A `CoroutineStart.LAZY` child is harmless if I never start it."** A parent cannot complete while it has an unstarted lazy child: `coroutineScope { val d = async(start = CoroutineStart.LAZY) { x() } }` never returns, because the child is still in the New state. Start it, await it, or cancel it before the scope ends.

> [!WARNING]
> **Reusing a cancelled scope.** After `scope.cancel()`, every new `launch` in it is cancelled immediately without any error. Components that can restart (re-attached Views, services that stop and start, a session manager after logout) must create a fresh scope, or call `coroutineContext.cancelChildren()` to cancel the work while keeping the scope alive.

> [!TRAP]
> **"`async { }.await()` runs it in the background."** It runs on the inherited dispatcher, and awaiting immediately makes it sequential. `withContext(Dispatchers.IO) { }` expresses the intent directly with less overhead.

## Interview questions

### Q1. What is structured concurrency?

It is the principle that concurrent work has a lexical owner. Every coroutine is started in a scope and becomes a child of that scope's Job, and a scope cannot complete until its children have completed.

Three guarantees follow. **No leaks**: when the owner (a ViewModel, a screen, a scope function) ends, its coroutines are cancelled, so they stop touching state that no longer matters. **No lost errors**: a failing child cancels its parent, and the failure surfaces to someone who can handle it, either a caller of `coroutineScope` or the scope's exception handler. **Predictable completion**: when `coroutineScope {}` returns, everything it started has finished, so you can reason about the code sequentially.

On Android this replaces manual bookkeeping: no `CompositeDisposable` to clear, no `removeCallbacks`, no `AsyncTask.cancel`.

### Q2. What is the difference between `launch` and `async`?

Both start a new coroutine concurrently and return immediately. `launch` returns a `Job` and is for work whose result you do not need as a value: update state, write to a database, collect a flow. `async` returns `Deferred<T>`, and `await()` suspends until the value is ready, returning it or rethrowing the failure.

Error behaviour differs at the surface: a failed `launch` reports through the Job tree immediately; a failed `async` keeps its exception for `await()`, but in a non-supervisor scope it also cancels the parent immediately. Use `async` only for parallel decomposition inside a scope where you will await; for "do this on another dispatcher and give me the result", use `withContext`.

### Q3. What do `coroutineScope` and `supervisorScope` do, and how do they differ?

Both are suspend functions that create a child scope in the current coroutine, run the block, wait for every child started inside it, and return the block's result. They are the building blocks for parallel work inside a suspend function without leaking it.

The difference is failure handling. In `coroutineScope`, a child's failure cancels the scope and all other children, and the exception is rethrown from `coroutineScope`. In `supervisorScope`, a child's failure does not affect its siblings or the scope. Failed `launch` children report to the context's `CoroutineExceptionHandler` (or crash), and failed `async` children rethrow only from `await()`.

Use `coroutineScope` when all results are needed (a checkout that needs price, stock and address). Use `supervisorScope` when results are independent (dashboard widgets).

### Q4. What is the difference between `CoroutineScope(...)` and `coroutineScope { }`?

`CoroutineScope(context)` is a factory function that builds a scope object from a context, adding a `Job()` if none is present. It is unstructured with respect to the caller: you create it, launch into it, and you must cancel it at the end of its owner's life. It is how lifecycle libraries implement `viewModelScope`, and how you would build an application scope.

`coroutineScope { }` is a suspend function used inside an existing coroutine. Its Job is a child of the caller's Job; it waits for its children and returns a value. It is structured by construction.

Mixing them up is a real bug: `CoroutineScope(Dispatchers.IO).launch { }` inside a suspend function creates an orphan scope that nobody cancels, which is `GlobalScope` with extra steps.

### Q5. How does a new coroutine find its parent?

Builders are extension functions on `CoroutineScope`. When `scope.launch(context) {}` runs, it combines `scope.coroutineContext + context`, adds `Dispatchers.Default` if no dispatcher is present, creates the coroutine object (which is itself a Job), and attaches it as a child of the `Job` found in the combined context.

The rule "the parent is whatever Job is in the combined context" explains both correct usage and the anti-pattern: if `context` contains a Job, it overrides the scope's Job and becomes the parent. Scope functions (`coroutineScope`, `withContext`) do the same with the caller's `coroutineContext`.

### Q6. Why does passing a `Job` to `launch` break structured concurrency, and what changed in 1.11?

The passed Job replaces the scope's Job in the combined context, so the new coroutine becomes a child of that Job instead of the scope. The scope no longer cancels it, waits for it or sees its failure. With `launch(SupervisorJob())` inside `viewModelScope`, the coroutine survives `onCleared` and keeps running against a dead ViewModel. With a stored `Job()` reused across launches, the first failure cancels that Job and every subsequent launch is silently cancelled.

kotlinx.coroutines 1.11 deprecates passing a `Job` as the context of `launch`, `async` and `produce`: the compiler warns that it breaks structured concurrency, and the deprecation is planned to become an error. It does not catch a Job hidden in a combined context such as `Dispatchers.IO + Job()`. The correct tools depend on the intent: `supervisorScope` for independent children, an explicit application scope for work that must outlive the caller, and `withContext(NonCancellable)` in `finally` for cleanup.

> [!SENIOR]
> In a codebase review, treat every `launch(Job())`, `launch(SupervisorJob())`, `async(NonCancellable)` and `CoroutineScope(...)` created inside a function as a finding, and make the deprecation warning an error in CI. The senior point is ownership: every root coroutine in the app should belong to a small set of named, injected scopes.

### Q7. Why is `GlobalScope` discouraged, and what do you use instead?

Coroutines in `GlobalScope` are roots with no owner. They are not cancelled when the user leaves a screen or logs out, so they leak captured objects and can write stale or cross-account data. Nothing waits for them, so tests cannot synchronise with them. Their failures go to the default uncaught exception handler, which crashes an Android app, with no caller to handle them. The API is marked `@DelicateCoroutinesApi` to force a conscious opt-in.

Instead: for screen-bound work, `viewModelScope` or `lifecycleScope`. For app-wide work that should finish even if the screen closes, an injected `@ApplicationScope CoroutineScope` with `SupervisorJob() + Dispatchers.Default` and a logging `CoroutineExceptionHandler`. For work that must survive process death, WorkManager. In tests, the application scope is replaced with the test's `backgroundScope` or a `TestScope`, which makes the work observable.

### Q8. Which scopes does Android give you, and what are their contexts?

`viewModelScope`: `SupervisorJob() + Dispatchers.Main.immediate`, cancelled when the ViewModel is cleared. `lifecycleScope` on Activities and Fragments: the same context, cancelled at `DESTROYED`. In Fragments, `viewLifecycleOwner.lifecycleScope` is cancelled in `onDestroyView`, which is the right scope for anything touching views. In Compose, `rememberCoroutineScope()` is cancelled when its call site leaves the composition, and `LaunchedEffect` runs a coroutine cancelled on leaving or on key change. `CoroutineWorker.doWork()` runs in a coroutine WorkManager cancels when the work stops.

They all use `SupervisorJob` so a single failing `launch` does not cancel every other coroutine of the owner, and `Main.immediate` so state updates from the main thread are applied without an extra frame of delay.

### Q9. How do you run several requests in parallel and combine the results?

Inside a suspend function, open `coroutineScope`, start each request with `async`, then await them:

```kotlin
suspend fun loadOrder(id: String): OrderScreen = coroutineScope {
    val order = async { api.order(id) }
    val tracking = async { api.tracking(id) }
    OrderScreen(order.await(), tracking.await())
}
```

Both requests run concurrently on the inherited dispatcher. If either fails, the scope cancels the other and rethrows, so the function behaves like a single call that either fully succeeds or fails. For a dynamic list, `ids.map { async { api.item(it) } }.awaitAll()` returns results in input order and fails fast. For partial results, use `supervisorScope` or convert failures to values inside each child.

The ordering of `await()` calls does not change failure latency inside `coroutineScope`, because a failing child cancels the scope immediately.

### Q10. What is the difference between `await()` in sequence and `awaitAll()`?

`listOf(a, b).map { it.await() }` awaits in order: if `b` fails while `a` is still running, you only notice when `a` finishes and you reach `b.await()`, unless the scope itself was cancelled by `b`'s failure (which happens in a normal scope). `awaitAll` fails as soon as any deferred fails, regardless of position, and returns results in the original order when all succeed.

So inside `coroutineScope` the practical difference is small, but in a supervisor or with deferreds from another scope, `awaitAll` gives fail-fast behaviour that sequential awaits do not. `joinAll` is the equivalent for Jobs.

### Q11. Explain the `CoroutineStart` modes.

`DEFAULT` schedules the coroutine on its dispatcher immediately; if it is cancelled before it starts, its body never runs. `LAZY` creates it without starting; `start()`, `join()` or `await()` starts it. `ATOMIC` schedules immediately but cannot be cancelled before it begins executing, so its body runs at least to its first suspension point. `UNDISPATCHED` runs the body immediately on the current thread until the first suspension, then follows its dispatcher.

Uses: `LAZY` for work that may not be needed (but a never-started lazy child keeps its parent from completing), `UNDISPATCHED` to make sure a collector subscribes before `launch` returns or to avoid a dispatch hop, and `ATOMIC` rarely, for hand-offs that must start. `Dispatchers.Main.immediate` gives `UNDISPATCHED`-like behaviour on the main thread for `viewModelScope` and `lifecycleScope` automatically.

### Q12. When is `runBlocking` acceptable, and what goes wrong on Android?

It is acceptable at the boundary between blocking and suspending worlds where blocking is expected: a JVM `main` function, a command-line tool, or a library callback that must return synchronously and is called on a background thread (for example an OkHttp `Authenticator` refreshing a token). Tests should use `runTest` instead.

On the Android main thread it is a bug: it blocks the Looper for the full duration, causing jank or an ANR, and it deadlocks if anything inside needs `Dispatchers.Main`, because the main thread is busy waiting. Inside a coroutine it is also wrong: it blocks the dispatcher's thread instead of suspending, which can starve a limited pool.

### Q13. Your ViewModel needs to save data when the user leaves the screen, but `viewModelScope` is cancelled in `onCleared`. How do you design it?

The work outlives the screen, so it must not be owned by the screen. Options, in order of durability:

1. **Application scope**: the repository launches the save in an injected `@ApplicationScope` scope. The ViewModel calls a suspend function that does `appScope.launch { dao.save(draft) }.join()`: the save is owned by the app, and the ViewModel's waiting is cancellable without cancelling the save. Trigger it from the exit event, not from `onCleared`: `viewModelScope` is already cancelled by then, so a coroutine launched in it never starts.
2. **WorkManager**: if the save involves the network or must survive process death, enqueue unique work with the data persisted locally first.
3. **Save continuously**: often the best design is to persist edits as they happen (debounced), so "save on exit" becomes unnecessary.

Avoid `GlobalScope`, `NonCancellable` around the whole save from `viewModelScope` (it hides the ownership problem and still dies with the process), and `onCleared` doing blocking I/O.

> [!SENIOR]
> Frame it as an ownership decision with three lifetimes: screen, process and beyond process. Then name the trade-offs: the application scope is simple but loses work on process death; WorkManager is durable but adds latency and constraints; continuous saving needs conflict handling. A lead also defines these scopes once for the team (qualifiers in the DI graph) so nobody invents their own.

### Q14. What happens when a child fails in a normal scope? Walk through it.

Say a `coroutineScope` has children A, B and C, and B throws `IOException`:

1. B fails and calls `parent.childCancelled(cause)`. The scope's Job is not a supervisor, so it accepts the failure and moves to Cancelling with that cause.
2. Cancelling the scope cancels A and C: they receive `CancellationException` at their next suspension point (or cancellation check).
3. The scope waits for A and C to finish cancelling (their `finally` blocks run).
4. `coroutineScope` rethrows B's `IOException` to its caller. If other children also failed with real exceptions during cancellation, those are attached as suppressed exceptions.
5. The caller can catch it. If it does not, the failure continues to the caller's own Job, and so on up the tree.

If the scope had been a `supervisorScope`, step 1 would stop: the supervisor ignores the child's failure, A and C keep running, and B's exception goes to the handler (for `launch`) or to whoever awaits it (for `async`).

### Q15. How would you limit concurrency when processing 1,000 items with `async`?

Starting 1,000 `async` blocks that all hit the network is a self-inflicted load spike and can exhaust OkHttp's per-host limits (5 concurrent requests per host by default in OkHttp's `Dispatcher`, with excess calls queued). Options:

- **Semaphore**: start all coroutines but gate the work with `Semaphore(n).withPermit { }`. Simple, preserves order with `awaitAll`, costs one suspended coroutine per item.
- **Worker pool**: create `n` coroutines that read items from a `Channel` until it is closed. Constant memory regardless of the number of items.
- **`limitedParallelism(n)`** on a dispatcher: limits threads for blocking or CPU work, but does not limit how many suspended operations are in flight, so it does not bound network concurrency.
- **Chunking**: `items.chunked(n)` and `awaitAll` per chunk. Simplest, but each chunk waits for its slowest member.

I would pick the semaphore for a few hundred items and the worker pool for unbounded or very large inputs.

### Q16. Can a child coroutine outlive its parent? Can it cancel its parent?

A properly structured child cannot outlive its parent: the parent stays in the Completing state until all children finish, and cancelling the parent cancels them. A child can only escape by being started with a different parent (passing a Job, or launching in another scope).

A child can cancel its parent only by **failing** with a non-cancellation exception in a non-supervisor parent. A child that is cancelled (throws `CancellationException`) does not cancel its parent. Calling `cancel()` on a child Job cancels only that child and its descendants.

### Q17. You inherit a codebase with `GlobalScope`, `CoroutineScope(Dispatchers.IO)` created inside functions, and `launch(Job())` everywhere. How do you migrate it?

Treat it as an ownership migration, not a search and replace.

1. **Inventory**: grep and lint for `GlobalScope`, `CoroutineScope(` outside DI modules, and Jobs passed to builders (the 1.11 deprecation helps). Classify each use by intended lifetime: screen, user session, process, durable.
2. **Define the scopes once**: `@ApplicationScope` and, if needed, a user-session scope that is cancelled on logout. Provide them through DI with chosen dispatchers and handlers.
3. **Replace by lifetime**: screen work moves to `viewModelScope` or lifecycle scopes; session work to the session scope; durable work to WorkManager.
4. **Make functions suspend** where they currently launch internally: a repository that launches into its own scope and returns `Unit` becomes a suspend function, and the caller decides the scope.
5. **Guard it**: enable the deprecations as errors, add a custom lint or Detekt rule banning `GlobalScope` and inline `CoroutineScope(` creation, and add tests that cancel scopes and assert no work continues.

> [!SENIOR]
> The session scope is the part most teams miss: on logout, cancelling one scope stops every sync, poll and websocket that belonged to that user, which is both a correctness and a privacy fix. Roll the migration out module by module behind tests rather than in one large change.

### Q18. How do you test code that launches coroutines into an injected scope?

Inject the scope (and dispatchers) rather than creating them inside the class. In tests, pass `TestScope`'s `backgroundScope` for long-running work or the test scope itself, and use `runTest`. The coroutines then run deterministically on virtual time: `advanceUntilIdle()` runs the test scope's own children (it does not wait for work that is only in `backgroundScope`; use `runCurrent()` or `advanceTimeBy()` for that), and `runTest` fails the test if a child throws or if coroutines are left running in the test scope at the end.

```kotlin
@Test
fun `save on exit writes the draft`() = runTest {
    val dao = FakeDraftDao()
    val repo = DraftRepository(dao, appScope = backgroundScope)
    repo.saveOnExit(Draft())
    assertEquals(1, dao.saved.size)
}
```

Code that uses `GlobalScope` or creates its own scope cannot be synchronised this way, which is a practical argument for structured concurrency in a review. Testing Coroutines & Flow covers the test APIs in depth.

## Problem solving

### Problem 1: Spot every structural bug

```kotlin
class ProfileViewModel(private val repo: ProfileRepository) : ViewModel() {
    private val job = Job()

    fun load(userId: String) {
        viewModelScope.launch(job) {
            val profile = async { repo.profile(userId) }.await()
            val friends = GlobalScope.async { repo.friends(userId) }
            _state.value = ProfileState(profile, friends.await())
        }
    }

    fun refreshAvatar() {
        CoroutineScope(Dispatchers.IO).launch {
            repo.refreshAvatar()
        }
    }

    fun cancelLoad() = job.cancel()
}
```

#### Solution

1. `launch(job)`: the coroutine's parent is `job`, not `viewModelScope`, so it is not cancelled in `onCleared`. After `cancelLoad()` (or any failure inside), `job` is cancelled forever and every later `load` is cancelled immediately, silently.
2. `async { }.await()` immediately: sequential, an extra coroutine for nothing. Use a direct call (the repository is main-safe) or `withContext`.
3. `GlobalScope.async`: `friends` is a root with no owner. If `load` is cancelled, the friends request keeps running; if it fails, the exception is only seen through `await()`, and in the meantime nothing cancels it. It also runs sequentially with nothing in parallel, defeating the purpose.
4. `CoroutineScope(Dispatchers.IO).launch` creates an unowned scope per call: never cancelled, failures crash through the default handler, untestable.

Fixed:

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

class ProfileViewModel(private val repo: ProfileRepository) : ViewModel() {
    private val _state = MutableStateFlow<ProfileState?>(null)
    val state: StateFlow<ProfileState?> = _state

    private var loadJob: Job? = null

    fun load(userId: String) {
        loadJob?.cancel()                                   // one load at a time
        loadJob = viewModelScope.launch {
            _state.value = coroutineScope {
                val profile = async { repo.profile(userId) } // both in parallel, owned by this scope
                val friends = async { repo.friends(userId) }
                ProfileState(profile.await(), friends.await())
            }
        }
    }

    fun refreshAvatar() {
        viewModelScope.launch { repo.refreshAvatar() }      // repo switches to IO internally
    }

    fun cancelLoad() {
        loadJob?.cancel()
    }
}

interface ProfileRepository {
    suspend fun profile(userId: String): Profile
    suspend fun friends(userId: String): List<Friend>
    suspend fun refreshAvatar()
}

class Profile
class Friend
data class ProfileState(val profile: Profile, val friends: List<Friend>)
```

Keeping the `Job` returned by `launch` gives you per-task cancellation without detaching anything. Error handling (showing an error state) belongs in the launch body with a try/catch that rethrows `CancellationException`.

### Problem 2: First successful mirror wins

Given several mirror URLs, download from all of them at once, return the first successful body, cancel the rest, and throw only if every mirror fails.

#### Solution

```kotlin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicInteger

class AllMirrorsFailed(val errors: List<Throwable>) : Exception("All ${errors.size} mirrors failed")

suspend fun fetchFromFastestMirror(
    mirrors: List<String>,
    download: suspend (String) -> ByteArray,
): ByteArray {
    require(mirrors.isNotEmpty())
    val winner = CompletableDeferred<ByteArray>()
    val failures = java.util.Collections.synchronizedList(mutableListOf<Throwable>())
    val remaining = AtomicInteger(mirrors.size)

    return coroutineScope {
        val jobs = mirrors.map { url ->
            launch {
                try {
                    winner.complete(download(url))           // only the first complete() wins
                } catch (e: Exception) {
                    ensureActive()                          // we lost or the caller left: stop here
                    failures += e                           // includes this mirror's own timeout
                    if (remaining.decrementAndGet() == 0) {
                        winner.completeExceptionally(AllMirrorsFailed(failures.toList()))
                    }
                }
            }
        }
        try {
            winner.await()
        } finally {
            jobs.forEach { it.cancel() }                     // stop the losers before the scope returns
        }
    }
}
```

Why this shape: catching inside each child means no child failure cancels the scope, so the other mirrors keep trying. `ensureActive()` separates "this coroutine was cancelled" (rethrow) from "`download` timed out by itself" (`TimeoutCancellationException`, which must count as a failure, or the function would wait forever when every other mirror fails). A `CompletableDeferred` acts as a race result; `complete` returns `false` for every caller after the first. The `finally` cancels the losers, and `coroutineScope` waits for them to finish cancelling before returning, so no download outlives the call. If the caller is cancelled, the scope cancels every child automatically.

An alternative is `select { }` over the deferreds (Channels, Select & Producers covers it); the `CompletableDeferred` version is easier to explain on a whiteboard.

### Problem 3: Predict the output

```kotlin
import kotlinx.coroutines.*

fun main() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val a = scope.launch {
        delay(100)
        println("A done")
    }
    val b = scope.launch(Job()) {
        delay(200)
        println("B done")
    }
    val c = launch {
        coroutineScope {
            launch { delay(50); throw IllegalStateException("boom") }
            launch { delay(300); println("C sibling done") }
        }
    }
    delay(20)
    scope.cancel()
    println("scope cancelled")
    try {
        c.join()
        println("c joined, cancelled=${c.isCancelled}")
    } catch (e: Exception) {
        println("caught $e")
    }
    delay(400)
    println("end")
}
```

#### Solution

Output:

```text
scope cancelled
caught kotlinx.coroutines.JobCancellationException: ...
Exception in thread "main" java.lang.IllegalStateException: boom
```

"A done", "B done", "C sibling done", "c joined" and "end" never print. Walk through it on the timeline:

- **0 ms**: `a` is a child of `scope`. `b` was launched with `Job()`, so its parent is that new Job, not `scope`. `c` is a child of the `runBlocking` coroutine, and runs a `coroutineScope` with two children.
- **20 ms**: `scope.cancel()` cancels `a` inside its `delay`. It does not reach `b`, which has detached itself. "scope cancelled" prints, and the main coroutine suspends in `c.join()`.
- **50 ms**: the first inner child throws. `coroutineScope` cancels its sibling (so "C sibling done" never prints) and rethrows `IllegalStateException` inside `c`. `c` fails, and since its parent, the `runBlocking` coroutine, is not a supervisor, the failure **cancels `runBlocking`'s own coroutine**.
- The main coroutine is suspended in `c.join()`, which is cancellable, so `join()` throws a `JobCancellationException` (its cause is the `IllegalStateException`). `catch (e: Exception)` catches it and prints "caught ...". The exact message text varies by version.
- `delay(400)` then throws at once, because the coroutine is cancelled, so "end" never prints. `runBlocking` finishes and rethrows the original `IllegalStateException` from `main`.
- `b` would print at 200 ms, but `main` has already thrown, and the `Dispatchers.Default` worker threads are daemon threads, so the JVM exits first.

The lessons, which is why interviewers like this one: cancelling a scope does not reach a coroutine launched with its own `Job()` (on Android that coroutine would keep running after the screen is gone); a failure in a child of `runBlocking` cancels the code that is joining it; and `catch (e: Exception)` around a suspending call swallows `CancellationException` and lets the code carry on in a cancelled coroutine, which is exactly the anti-pattern the Exception Handling & Supervision topic warns about.

## Recap

- Structured concurrency: every coroutine has a parent Job; parents wait for children, cancellation flows down, failure flows up until a supervisor, a scope function's caller or a root handler deals with it.
- `CoroutineScope` is just a context with a Job; builders are extensions that make the new coroutine a child of the Job in `scope.coroutineContext + context`.
- `launch` for side effects, `async` for parallel results inside a scope; `async { }.await()` immediately should be `withContext`.
- `coroutineScope` fails together; `supervisorScope` fails independently, but failed `launch` children of a supervisor go to the exception handler and crash Android apps if unhandled.
- `awaitAll` returns results in order and fails fast; a never-started `LAZY` child keeps its parent from completing.
- `GlobalScope` has no owner; use injected application or session scopes with a SupervisorJob, a chosen dispatcher and a handler, and WorkManager for durable work.
- Android scopes (`viewModelScope`, `lifecycleScope`, `viewLifecycleOwner.lifecycleScope`, `rememberCoroutineScope`) use `SupervisorJob + Main.immediate` or the composition context; pick the one whose lifetime matches the work.
- Passing a Job (`Job()`, `SupervisorJob()`, `NonCancellable`) to `launch`, `async` or `produce` detaches the coroutine from its scope; kotlinx.coroutines 1.11 deprecates it with a compiler warning.
- `CoroutineStart`: DEFAULT, LAZY, ATOMIC, UNDISPATCHED; `Main.immediate` gives undispatched-like starts on the main thread.
- `runBlocking` blocks the thread: never on the Android main thread (ANR and deadlock risk); use `runTest` in tests.
