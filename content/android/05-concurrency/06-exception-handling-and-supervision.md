---
title: Exception Handling & Supervision
summary: How exceptions travel up the Job tree, launch versus async, the rules for CoroutineExceptionHandler, coroutineScope versus supervisorScope, SupervisorJob and the SupervisorJob-passed-to-launch mistake, exceptions in viewModelScope, aggregated and suppressed exceptions, where try/catch belongs, and Result types around coroutines.
level: advanced
tags: [android, kotlin, coroutines, exceptions, supervision, SupervisorJob, CoroutineExceptionHandler, error-handling]
checked: 2026-12-23
---

## Overview

The crash report names an `IOException` from the weather request. The code catches `IOException`, and the last log line before the crash was written inside that `catch`.

```kotlin
viewModelScope.launch {
    val weather = async { api.weather(city) }
    val text = try {
        weather.await()
    } catch (e: IOException) {
        log("no forecast")
        "No forecast"
    }
    _state.update { it.copy(forecast = text) }
}
```

So the exception was caught, and it still crashed the app. The `catch` handled one copy of the failure, the one that `await()` threw. The other had already gone from the `async` straight to its parent, the `launch`, and no `try` on this screen stands in that path.

In a single-threaded function an exception has one path: up the call stack until something catches it. Coroutines add this second one, **up the Job tree**: the failed child cancels its parent, the parent cancels its other children, and the failure climbs until a coroutine or scope handles it, or the app crashes.

The second path makes structured concurrency safe: no failure is silently lost, and no sibling keeps working for a request that already failed. It also explains why a `try/catch` around `launch` catches nothing, why a `CoroutineExceptionHandler` on an inner `launch` is ignored, and why a `SupervisorJob` passed to `launch` supervises nothing.

Expect "does this crash?" snippets, questions about `viewModelScope`, and a design question such as "load six dashboard widgets; one failing must not break the others".

## How it works under the hood

### Two paths for every failure

When code inside a coroutine throws and nothing in that coroutine catches it, the coroutine **fails**:

1. Its `Job` moves to Cancelling with the exception as the cause, and all its children are cancelled.
2. At the same time, without waiting for those children to finish, it tells its **parent** about the failure (`childCancelled`).
3. A regular parent (`Job`, or any coroutine) accepts: it cancels itself with the same exception, which cancels all its other children, and the process repeats one level up. A bare `Job()` at the top of a scope is cancelled too, but it cannot handle an exception, so the coroutine below it is still the root of failure.
4. A supervising parent (`SupervisorJob`, `supervisorScope`) refuses: the failure stays with the child, and the child must handle it itself.
5. A coroutine whose failure was not taken by a parent is a **root of failure**. Once its children have finished, it hands the exception to the `CoroutineExceptionHandler` in its context, or, if there is none, to the platform's uncaught exception handling, which on Android ends with the thread's uncaught exception handler and a crash.

```mermaid
flowchart TD
    S["viewModelScope: SupervisorJob"] --> L["launch: loadScreen"]
    L --> A1["async: profile"]
    L --> A2["async: feed throws IOException"]
    A2 -->|"1. fails, tells parent"| L
    L -->|"2. cancels sibling"| A1
    L -->|"3. fails, tells parent"| S
    S -->|"4. supervisor refuses"| H["launch is root of failure: handler or crash"]
```

In parallel, the exception still exists for whoever waits on the coroutine: `await()` on a `Deferred` rethrows it, and `coroutineScope {}` or `withContext {}` rethrow it to their caller. Both paths happen. That is the source of most surprises.

### launch versus async

| | `launch` | `async` |
| --- | --- | --- |
| Result | `Job`, no value | `Deferred<T>` |
| On failure, tells parent | Yes | Yes |
| Exception available to caller | No | Rethrown by `await()` |
| Uses `CoroutineExceptionHandler` when it is a root | Yes | No: the exception is held in the `Deferred` |
| Root failure with no handler | Crash (uncaught) | Silent if nobody calls `await()` |

The important row is the second one. An `async` inside a regular parent **propagates its failure to the parent immediately**, whether or not anyone ever calls `await()`. `await()` gives you a copy of the story, not control of it. Only when `async` is a root (direct child of a `SupervisorJob` scope or of `supervisorScope`) is the exception held exclusively in the `Deferred`.

### CoroutineExceptionHandler rules

A `CoroutineExceptionHandler` is a context element called with `(context, exception)` for a failure that nothing else handled. It is the last resort, equivalent to `Thread.uncaughtExceptionHandler`, and it cannot recover: when it runs, the coroutine has already completed.

It is consulted only by a **root of failure**, and only for `launch`-style coroutines:

| Where the handler is installed | Is it used? |
| --- | --- |
| On the scope, for a `launch` directly in that scope (`CoroutineScope(Job() + handler)` or `SupervisorJob() + handler`) | Yes |
| On a `launch` directly in `viewModelScope` or `lifecycleScope` (both use `SupervisorJob`) | Yes |
| On a `launch` directly inside `supervisorScope {}` | Yes |
| On a nested `launch` inside another `launch` | No: the parent takes the failure |
| On an `async` anywhere | No: the exception goes into the `Deferred` |
| Inside `coroutineScope {}` or `withContext {}` | No: the exception is rethrown to the caller |

Because a child inherits its parent's context, a handler installed on the scope is visible everywhere, but only root coroutines actually call it.

`CancellationException` is never passed to the handler. Neither is an exception from a coroutine whose parent handled it.

### coroutineScope and supervisorScope

Both create a scope, run a block, and wait for all children before returning. They differ in what a failing child does.

```mermaid
flowchart LR
    subgraph CS["coroutineScope"]
        C1["child A"]
        C2["child B fails"]
    end
    subgraph SS["supervisorScope"]
        S1["child A keeps running"]
        S2["child B fails alone"]
    end
    C2 -->|"cancels A and the scope, rethrows to caller"| R1["caller catches"]
    S2 -->|"handled by B itself or its handler"| R2["scope completes normally"]
```

- **`coroutineScope`**: one failing child cancels the scope and every other child, then the scope **rethrows** the exception to its caller. A `try/catch` around `coroutineScope { ... }` is therefore the clean way to catch failures from parallel decomposition. This is "all or nothing".
- **`supervisorScope`**: a failing child does not affect its siblings or the scope. Each child is a root of failure, so `launch` children use the handler in context (or crash), and `async` children keep their exception for `await()`. If the **body** of `supervisorScope` itself throws, all children are cancelled and the exception is rethrown. This is "independent tasks".

The same three children, first in one scope and then in the other:

```play
one-child-fails
```

### SupervisorJob

`SupervisorJob()` is a `Job` whose `childCancelled` returns `false`: it never takes a child's failure. A scope built on it (`CoroutineScope(SupervisorJob() + dispatcher)`) keeps working when one of its coroutines fails, and each top-level coroutine in it is a root of failure. That is exactly what you want for long-lived scopes that host independent operations: `viewModelScope`, `lifecycleScope`, an application scope, a repository's sync scope.

Supervision applies to **direct children only**. Inside a `launch` in a supervisor scope, nested children have the `launch` as their parent, which is a regular job, so they fail together as usual.

### The SupervisorJob passed to launch mistake

```kotlin
viewModelScope.launch(SupervisorJob()) {      // looks like "supervise my children"
    launch { error("A") }
    launch { delay(1_000); println("B") }     // cancelled anyway
}
```

The `SupervisorJob()` passed to `launch` becomes the **parent** of the new coroutine, replacing `viewModelScope`'s job. The two inner `launch` calls are children of the new coroutine, which is a regular job, so A's failure cancels B. Nothing is supervised. Worse, the coroutine is now detached from `viewModelScope`: clearing the ViewModel no longer cancels it. Two bugs for the price of one line. kotlinx.coroutines 1.11 added lint that flags passing a `Job` to coroutine builders because of this pattern. The correct form is `viewModelScope.launch { supervisorScope { ... } }`.

### Exceptions in viewModelScope and lifecycleScope

Both scopes are `SupervisorJob() + Dispatchers.Main.immediate` and install no `CoroutineExceptionHandler`. Consequences:

- One failing `launch` does not cancel the ViewModel's other coroutines, and the scope remains usable.
- An exception that escapes a `launch` in them is uncaught: it reaches the main thread's uncaught exception handler and **the app crashes**. The supervisor does not swallow exceptions; it only stops them spreading sideways.
- `async` directly in these scopes holds its exception; if nobody awaits it, the failure is silent.

So every `launch` in a ViewModel must handle the errors it can recover from, usually by converting them into UI state.

### Aggregated exceptions

When several children of a regular parent fail at about the same time, the parent completes with **the first** exception. The others are attached to it with `addSuppressed`, so they appear under "Suppressed:" in the stack trace and in crash reports. `CancellationException`s caused by the first failure are not added; they are the consequence, not separate failures.

If a coroutine is being cancelled and its `finally` block throws a different exception, that exception is also treated as a failure and is aggregated the same way. Cleanup code should not throw.

### Exception identity and stack trace recovery

On the JVM, kotlinx.coroutines can **recover stack traces**: when an exception crosses a suspension boundary (for example from `async` to `await`), the library may rethrow a copy of the exception with the caller's frames added. It is enabled in debug mode (`-Dkotlinx.coroutines.debug`, or when JVM assertions are enabled) and controlled by `kotlinx.coroutines.stacktrace.recovery`. Consequences: in such builds the caught exception may not be `===` to the one thrown, and its `cause` is the original. Compare exceptions by type, never by identity.

### Where try/catch belongs

| Goal | Put the try/catch | Why |
| --- | --- | --- |
| Recover from one call's failure | Inside the coroutine, around that call | Normal stack propagation, nothing reaches the Job tree |
| All-or-nothing parallel work | Around `coroutineScope { ... }` | The scope rethrows the first failure after cancelling the rest |
| Independent parallel work | Inside each child, or around each `await()` in `supervisorScope` | Siblings are not affected; each result handled separately |
| Last-resort logging for a scope | `CoroutineExceptionHandler` on a supervisor scope | Only root coroutines consult it |
| Around `launch` or `async` itself | Nowhere | The builder returns immediately; the exception happens later in another coroutine |

### Result types around coroutines

Many teams convert exceptions into values at the data layer boundary: a repository returns `Result<T>` or a sealed type instead of throwing. That turns the error into data the ViewModel must handle, and stops a forgotten `catch` from crashing the app.

Two rules make this safe with coroutines:

1. **Never convert `CancellationException` into a value.** `runCatching` does, which turns cancellation into a "failure" the caller may retry or display. Use a helper that rethrows it.
2. Choose the type deliberately. `kotlin.Result` is convenient but its error is an untyped `Throwable`. A sealed domain type (`Success`, `NetworkError`, `NotFound`, `Unauthorized`) makes the cases explicit and exhaustive in `when`.

## Code examples

### Handling errors where they happen in a ViewModel

```kotlin
class ProfileViewModel(private val repository: ProfileRepository) : ViewModel() {
    private val _state = MutableStateFlow<ProfileUiState>(ProfileUiState.Loading)
    val state: StateFlow<ProfileUiState> = _state.asStateFlow()

    fun load(userId: String) {
        viewModelScope.launch {
            _state.value = ProfileUiState.Loading
            _state.value = try {
                ProfileUiState.Loaded(repository.profile(userId))
            } catch (e: IOException) {
                ProfileUiState.Error(retryable = true)
            } catch (e: HttpException) {
                ProfileUiState.Error(retryable = e.code() >= 500)
            }
            // Anything else (a bug) still crashes: better a visible crash than a hidden one.
        }
    }
}
```

The `try` sits inside the coroutine, around the call that can fail, so the exception follows the normal call stack and never reaches the Job tree. `CancellationException` is not caught, so leaving the screen still stops the coroutine.

### All-or-nothing parallel loading with coroutineScope

```kotlin
suspend fun loadCheckout(cartId: String): Checkout = coroutineScope {
    val cart = async { cartApi.cart(cartId) }
    val prices = async { pricingApi.quote(cartId) }
    val address = async { addressApi.defaultAddress() }
    Checkout(cart.await(), prices.await(), address.await())
}

// Caller:
viewModelScope.launch {
    _state.value = try {
        CheckoutUiState.Ready(loadCheckout(cartId))
    } catch (e: IOException) {
        CheckoutUiState.Error            // one failure: the other two were cancelled
    }
}
```

If the pricing call fails, `coroutineScope` cancels the cart and address requests, waits for them to stop, and rethrows the `IOException` to the caller, where the `try/catch` turns it into state. Nothing escapes into `viewModelScope`.

### Independent tasks with supervisorScope

```kotlin
data class Dashboard(
    val weather: Result<Weather>,
    val news: Result<List<Article>>,
    val stocks: Result<List<Quote>>,
)

suspend fun loadDashboard(): Dashboard = supervisorScope {
    // In supervisorScope each async is a root: a failure stays in its Deferred.
    val weather = async { weatherApi.today() }
    val news = async { newsApi.headlines() }
    val stocks = async { stocksApi.watchlist() }
    Dashboard(
        weather = weather.awaitResult(),
        news = news.awaitResult(),
        stocks = stocks.awaitResult(),
    )
}

// Converts a child failure into a value but lets cancellation through.
private suspend fun <T> Deferred<T>.awaitResult(): Result<T> =
    try {
        Result.success(await())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }
```

A failing news call leaves weather and stocks untouched, and the UI shows two widgets and an error tile. The catch of `CancellationException` has to be careful here: if the **caller** is cancelled, `await` throws cancellation and it must propagate; that is what the rethrow does. If a child itself was cancelled (for example by its own timeout), `await` also throws `CancellationException`; if that case should become an error tile, check `isActive` of the caller before rethrowing.

### A supervised application scope with a last-resort handler

```kotlin
@Module
@InstallIn(SingletonComponent::class)
object AppScopeModule {

    @Provides
    @Singleton
    @ApplicationScope
    fun provideApplicationScope(
        @DefaultDispatcher dispatcher: CoroutineDispatcher,
        crashReporter: CrashReporter,
    ): CoroutineScope {
        val handler = CoroutineExceptionHandler { context, throwable ->
            // Last resort: the coroutine has already finished. Log and report only.
            crashReporter.recordNonFatal(throwable, mapOf("coroutine" to context[CoroutineName]?.name))
        }
        return CoroutineScope(SupervisorJob() + dispatcher + handler)
    }
}

// Usage: work that must outlive a screen, such as flushing analytics.
class AnalyticsFlusher @Inject constructor(
    @ApplicationScope private val scope: CoroutineScope,
    private val uploader: AnalyticsUploader,
) {
    fun flushSoon() {
        scope.launch(CoroutineName("analytics-flush")) { uploader.flush() }
    }
}
```

`SupervisorJob` keeps one failed flush from cancelling every other application-scoped job, and the handler records the failure instead of crashing for work the user never sees. Deciding to treat a failure as non-fatal is a product decision: for code paths where a failure means corrupted state, crashing is the safer default.

### Where a handler is and is not used

```kotlin
val handler = CoroutineExceptionHandler { _, e -> println("handled: ${e.message}") }
val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

scope.launch(handler) { error("one") }               // handled: root of failure

scope.launch {
    launch(handler) { error("two") }                  // ignored: the parent takes the failure
}                                                     // no handler on the parent: uncaught, crash

scope.launch {
    supervisorScope {
        launch(handler) { error("three") }            // handled: child of supervisorScope is a root
    }
}

scope.async(handler) { error("four") }                // ignored: held in the Deferred, silent
```

### A Result helper that keeps cancellation intact

```kotlin
sealed interface Outcome<out T> {
    data class Success<T>(val value: T) : Outcome<T>
    data class Failure(val error: AppError) : Outcome<Nothing>
}

sealed interface AppError {
    data object Offline : AppError
    data object Unauthorized : AppError
    data class Server(val code: Int) : AppError
    data class Unexpected(val cause: Throwable) : AppError
}

suspend inline fun <T> outcomeOf(block: () -> T): Outcome<T> =
    try {
        Outcome.Success(block())
    } catch (e: CancellationException) {
        throw e                                        // never turn cancellation into data
    } catch (e: IOException) {
        Outcome.Failure(AppError.Offline)
    } catch (e: HttpException) {
        Outcome.Failure(if (e.code() == 401) AppError.Unauthorized else AppError.Server(e.code()))
    }

class OrdersRepository(private val api: OrdersApi) {
    suspend fun orders(): Outcome<List<Order>> = outcomeOf { api.orders().map { it.toDomain() } }
}
```

Unknown exceptions are deliberately not caught: a `NullPointerException` from a mapper is a bug and should crash in development and be visible in crash reporting. Catching everything into `Unexpected` is a team decision; if you do it, report those failures as non-fatals so they are not invisible.

## Pitfalls and interview traps

> [!TRAP]
> **"Wrap `launch` in try/catch to handle its errors."** `launch` returns a `Job` and never throws what its body throws: the exception fails the new coroutine and goes to the Job tree, so the `catch` never sees it. Put the `try` inside the coroutine, or around `coroutineScope {}`.

> [!TRAP]
> **"If I catch the exception from `await()`, I have handled it."** Inside a regular parent, a failed `async` has already cancelled its parent through the Job tree. The `catch` runs, but the parent coroutine still fails, and in `viewModelScope` the app crashes. Use `supervisorScope` (so `async` children are roots) or catch around a `coroutineScope`.

> [!TRAP]
> **"Install a `CoroutineExceptionHandler` on the inner `launch` that may fail."** Handlers are used only by roots of failure. A nested `launch` passes its failure to its parent, so its own handler is ignored. Install the handler on the scope or on a top-level `launch` in a supervisor scope.

> [!WARNING]
> `viewModelScope.launch(SupervisorJob()) { ... }` supervises nothing and detaches the coroutine from the ViewModel, so `onCleared` no longer cancels it. Use `viewModelScope.launch { supervisorScope { ... } }`. Since kotlinx.coroutines 1.11 the compiler warns when a `Job` is passed directly to a builder.

> [!TRAP]
> **"`SupervisorJob` means exceptions are swallowed."** It only stops failures spreading to siblings and the parent. An uncaught exception in a `launch` in a supervisor scope still goes to the handler or crashes the app. `viewModelScope` crashes on unhandled exceptions.

> [!TRAP]
> **"`async` exceptions only surface on `await()`."** Only when the `async` is a root (in a supervisor scope). Inside a regular parent the failure propagates immediately, even if `await()` is never called, and a root `async` that is never awaited loses its exception silently.

> [!WARNING]
> `runCatching` around suspend calls converts `CancellationException` into `Result.failure`. Code that retries or shows an error on failure then does so for a screen the user already left, and a loop may never stop. Use a helper that rethrows cancellation.

> [!TRAP]
> **"The handler lets the coroutine recover."** When `CoroutineExceptionHandler` runs, the coroutine has already completed with failure, and in a regular scope its siblings were already cancelled. A handler is for logging, reporting and maybe restarting work, never for resuming.

> [!WARNING]
> Exceptions in `finally` blocks are aggregated into the failure, and an exception thrown from a `CoroutineExceptionHandler` goes to the thread's uncaught handler. Cleanup and handlers must not throw, or they replace a clear failure with a confusing one.

## Interview questions

### Q1. How do exceptions propagate in coroutines?

Along two paths. Within a coroutine, an exception travels up the call stack like any exception, and `try/catch` works normally. If it escapes the coroutine, the coroutine fails and the exception travels up the **Job tree**: the coroutine cancels its children, then tells its parent. A regular parent takes the failure, cancels itself and its other children, and passes it further up. A supervisor (`SupervisorJob`, `supervisorScope`) refuses it, which makes the failed child a root of failure.

A root of failure that is a `launch` hands the exception to the `CoroutineExceptionHandler` in its context or, without one, to the uncaught exception handler, which crashes an Android app. Meanwhile, anyone waiting on the coroutine also sees the exception: `await()`, `coroutineScope` and `withContext` rethrow it to their callers.

### Q2. How do `launch` and `async` differ in exception handling?

`launch` is fire-and-forget: there is no value to carry an exception, so a failure only travels up the Job tree, and at a root it goes to the handler or crashes.

`async` stores the exception in its `Deferred`, and `await()` rethrows it. But inside a regular parent, it also propagates to the parent immediately, so `await()` is not where the failure is decided. Only when `async` is a root (directly in a supervisor scope) is the exception held solely in the `Deferred`. A root `async` also ignores `CoroutineExceptionHandler`, so if nobody awaits it, the failure disappears.

| | `launch` | `async` in regular parent | `async` as root |
| --- | --- | --- | --- |
| Cancels parent and siblings | Yes | Yes | No |
| Exception via `await` | Not applicable | Yes | Yes |
| Handler consulted | At a root | No | No |
| Unhandled outcome | Crash or handler | Parent fails | Silent unless awaited |

### Q3. Why doesn't a try/catch around `launch` catch its exception?

Because `launch` only creates and schedules a coroutine and returns its `Job` straight away. The `try` block has already finished by the time the coroutine body runs and throws, and the exception is thrown in a different coroutine with its own stack. There is no stack frame left for the `catch` to belong to. Even when the body starts inline (as with `Main.immediate`), the exception is captured by the new coroutine's `Job` and not thrown out of `launch`.

The fix depends on intent. To recover, put the `try` inside the coroutine around the call that fails. To wait for work and get its failure as an exception, replace `launch` with a suspending construct: call the function directly, or use `coroutineScope { launch { ... } }` and catch around `coroutineScope`.

### Q4. What is a `CoroutineExceptionHandler`, and when is it actually invoked?

It is a context element that receives uncaught exceptions from coroutines, a last-resort hook like `Thread.setDefaultUncaughtExceptionHandler`. It is invoked only when a `launch` coroutine is a **root of failure**: its parent did not take the failure. That means a `launch` directly in a scope (whether its job is a `Job` or a `SupervisorJob`), directly in `viewModelScope` or `lifecycleScope`, or directly inside `supervisorScope`.

It is not invoked for nested coroutines (the parent handles the failure), for `async` (the exception goes into the `Deferred`), for exceptions rethrown by `coroutineScope` or `withContext` (they go to the caller), or for `CancellationException`.

When it runs, the coroutine has completed. You can log, report to crash reporting, update a "something went wrong" state or schedule a restart, but you cannot resume the failed work.

### Q5. Does this crash? Where is the exception handled?

```kotlin
val handler = CoroutineExceptionHandler { _, e -> Log.e("App", "handled", e) }

viewModelScope.launch {
    launch(handler) {
        throw IOException("boom")
    }
}
```

It crashes. The inner `launch` is a child of the outer `launch`, which is a regular coroutine, so the inner coroutine's failure is taken by its parent and the inner handler is never consulted. The outer `launch` then fails with the `IOException`. Its parent is `viewModelScope`'s `SupervisorJob`, which refuses the failure, so the outer `launch` is the root of failure. It looks for a handler in its own context, finds none (the handler was only added to the inner coroutine's context), and the exception goes to the main thread's uncaught exception handler.

Moving `handler` to the outer `launch` prevents the crash. Catching the `IOException` inside the inner coroutine is better still.

### Q6. What is the difference between `coroutineScope` and `supervisorScope`?

Both create a child scope, run the block and wait for all children before returning. In `coroutineScope`, the first failing child cancels every other child and the scope, and the exception is rethrown to the caller: all or nothing. In `supervisorScope`, a child failure affects only that child; siblings continue and the scope completes normally, and each child must handle its own failure (a `launch` child uses the context's handler or crashes; an `async` child keeps its exception for `await`).

Pick `coroutineScope` when the results only make sense together: a checkout needs the cart, prices and address. Pick `supervisorScope` when the parts are independent: dashboard widgets, prefetching thumbnails, sending analytics batches.

In both, an exception thrown by the **body** itself (not a child) cancels all children and is rethrown.

### Q7. What is the difference between `SupervisorJob()` and `supervisorScope {}`?

They implement the same policy, a parent that does not take its children's failures, at different places. `SupervisorJob()` is a `Job` you put into a `CoroutineScope` you create and own: an application scope, a sync engine, a custom component scope. It lives as long as you keep the scope. `supervisorScope {}` is a suspend function that creates a temporary supervisor scope inside a coroutine, waits for its children and returns, so it keeps the code structured.

Use `SupervisorJob` for the root of a long-lived scope that hosts independent coroutines. Use `supervisorScope` for a block of independent parallel work inside a coroutine. Never pass `SupervisorJob()` to `launch` or `async`.

### Q8. Why is `launch(SupervisorJob())` a bug?

Because the job you pass to a builder becomes the **parent** of the new coroutine. The new coroutine itself is a regular job, so its own children still cancel each other on failure: the supervisor has no children except the coroutine you just started, and supervises nothing useful.

It also breaks structured concurrency. The coroutine's parent is now a free-standing `SupervisorJob` instead of the scope's job, so cancelling the scope (for example `viewModelScope` in `onCleared`) does not cancel it, and the scope does not wait for it. That is a leak with a crash path attached.

```kotlin
// Wrong
viewModelScope.launch(SupervisorJob()) { launch { a() }; launch { b() } }

// Right
viewModelScope.launch { supervisorScope { launch { a() }; launch { b() } } }
```

> [!SENIOR]
> This is now enforced by tooling: kotlinx.coroutines 1.11 deprecates passing a `Job` directly to a coroutine builder, so the compiler warns. A senior answer mentions that the same warning catches `launch(Job())` and `launch(NonCancellable)`, which are the same detachment in other clothes, and that the fix in each case is a scoping function (`supervisorScope`, `withContext(NonCancellable)`) or a properly owned scope.

### Q9. What happens when a coroutine launched in `viewModelScope` throws an unhandled exception?

`viewModelScope` is `SupervisorJob() + Dispatchers.Main.immediate`, with no exception handler. The failing `launch` is a root of failure: the supervisor refuses it, so other coroutines in the ViewModel keep running and the scope remains usable. But no handler is in the context, so the exception goes to the main thread's uncaught exception handler and the app crashes, exactly as an uncaught exception in a click listener would.

That is a reasonable default: errors you did not anticipate are bugs and should be visible. Errors you do anticipate (network, auth, validation) must be caught inside the coroutine and turned into UI state. `lifecycleScope` behaves the same way.

### Q10. This code catches the exception but still crashes. Why?

```kotlin
viewModelScope.launch {
    val feed = async { api.feed() }               // throws IOException
    val ads = async { api.ads() }
    try {
        render(feed.await(), ads.await())
    } catch (e: IOException) {
        showError()
    }
}
```

Both `async` coroutines are children of the `launch`, a regular job. When `feed` fails, it cancels its parent immediately through the Job tree, independent of `await`. The `catch` does run, `showError()` executes, but the `launch` is already failing with the `IOException`; when it completes, its parent `viewModelScope` refuses the failure and, with no handler, it crashes the app.

Fix it by containing the children in a scope whose failure is rethrown to you, or by supervising them:

```kotlin
viewModelScope.launch {
    try {
        val (feed, ads) = coroutineScope {
            val feed = async { api.feed() }
            val ads = async { api.ads() }
            feed.await() to ads.await()
        }
        render(feed, ads)
    } catch (e: IOException) {
        showError()
    }
}
```

Now the failure is rethrown by `coroutineScope` into the `try`, and the `launch` itself never fails. If ads are optional, use `supervisorScope` and treat each `await` separately.

### Q11. What happens when several children fail at the same time?

A regular parent completes with the **first** exception it receives. Later failures from other children are added to it as suppressed exceptions (`Throwable.addSuppressed`), so a crash report shows the primary exception with "Suppressed:" entries for the rest. `CancellationException`s that siblings throw because they were cancelled are not added, since they are consequences of the first failure.

Exceptions thrown from `finally` blocks during cancellation count as failures too and are aggregated in the same way. This is why cleanup code must not throw: it adds noise and, in a supervisor scope, turns a clean cancellation into a reported failure.

### Q12. Where should try/catch go in coroutine code?

Close to the failure you can handle, inside the coroutine. Around a single suspend call when you can recover from that call's failure. Around `coroutineScope {}` when you start parallel children and want all-or-nothing behaviour, since the scope rethrows the first failure after cancelling the others. Inside each child, or around each `await()` in `supervisorScope`, when children are independent.

Never around `launch` or `async` themselves, and never so broadly that it catches `CancellationException`. Leave genuinely unexpected exceptions uncaught so they crash in development and show up in crash reporting, and use a `CoroutineExceptionHandler` on long-lived supervisor scopes only as a last resort for logging.

### Q13. Exceptions or Result types: how do you model errors across layers?

Both work; the important thing is one consistent convention. A common, robust split:

- The data layer catches the exceptions it understands (`IOException`, `HttpException`, serialisation errors) and returns a sealed result type with domain errors: `Offline`, `Unauthorized`, `NotFound`, `Server(code)`.
- Unknown exceptions (bugs) are not caught there; they propagate and crash or get reported.
- The ViewModel maps results to UI state with an exhaustive `when`, so a new error case is a compile error, not a forgotten branch.

Throwing everywhere keeps signatures simple but relies on every caller remembering to catch. `kotlin.Result` is convenient but untyped. A sealed type costs some boilerplate and gives exhaustiveness. Whatever you choose, never build the conversion on bare `runCatching`, because it turns cancellation into a failure value.

> [!SENIOR]
> In a large team the result type is an API contract between modules. A senior answer covers what goes in it (domain errors, not HTTP details), how to keep it from becoming a giant catch-all, and how to stop `runCatching` creeping back: a shared helper in a core module and a lint rule.

### Q14. Why is `runCatching` dangerous in suspend code?

Because it catches every `Throwable`, including `CancellationException`. When the coroutine is cancelled during the block, the cancellation becomes `Result.failure(CancellationException)`. The calling code then treats it like an error: it may show an error message for a screen that is gone, write a failure state, or, worst of all, retry in a loop, which keeps the coroutine alive after cancellation.

The safe alternative is a helper that rethrows cancellation before wrapping, or catching specific exception types. Detekt's `SuspendFunSwallowedCancellation` rule flags `runCatching` and broad catches around suspend calls.

### Q15. How does `CancellationException` interact with exception handling?

It is excluded from failure handling. A coroutine that ends with `CancellationException` is cancelled, not failed: the parent is not cancelled, the `CoroutineExceptionHandler` is not called, and nothing crashes. That applies to any subclass, including `TimeoutCancellationException` from `withTimeout`.

Two consequences matter. First, never use `CancellationException` (or a subclass) to signal an error, because it disappears: a `withTimeout` that escapes a `launch` ends the coroutine silently. Second, when a child of a supervisor is cancelled, `await()` on it throws `CancellationException`, which looks the same as the caller itself being cancelled; check the caller's `isActive` if you need to tell the two apart.

### Q16. What should you know about stack traces and exception identity with coroutines?

Coroutine stack traces show where a coroutine resumed, not the chain of callers that launched it, because the original stack is gone after suspension. kotlinx.coroutines can **recover** stack traces on the JVM: when an exception crosses a suspension boundary, it may be replaced by a copy that has the caller's frames added and the original as its `cause`. That is on in debug mode (`-Dkotlinx.coroutines.debug`, or with JVM assertions on) and controlled by `kotlinx.coroutines.stacktrace.recovery`.

So never compare exceptions by identity (`e === expected`) in tests or production code; compare type and message. For production diagnosis, add `CoroutineName` to important coroutines and report the context in your handler, because Play and crash reporters show the resumption stack, not the launch site.

### Q17. Design the loading of a dashboard with independent widgets where some may fail or be slow.

Treat each widget as an independent unit with its own timeout and error state, so the screen degrades gracefully instead of failing as a whole.

```kotlin
data class WidgetState<out T>(val value: T? = null, val error: AppError? = null, val loading: Boolean = true)

fun loadDashboard() {
    viewModelScope.launch {
        supervisorScope {
            widgets.forEach { widget ->
                launch {
                    val outcome = withTimeoutOrNull(5.seconds) { outcomeOf { widget.load() } }
                        ?: Outcome.Failure(AppError.Offline)
                    _state.update { it.withWidget(widget.id, outcome) }
                }
            }
        }
    }
}
```

The decisions to explain: `supervisorScope` so one failure does not cancel the others; one `launch` per widget so each publishes as soon as it is ready instead of waiting for the slowest; a per-widget timeout so one slow service cannot hold the screen; errors turned into per-widget state with `outcomeOf`, which rethrows cancellation; and `update {}` for atomic state changes because several coroutines write concurrently. Unexpected exceptions still crash, because `outcomeOf` catches only known types. Add a retry action per widget and cache the last good value so a failed refresh shows stale data rather than an error.

### Q18. What is your error-handling strategy for coroutines in a large app?

Layered, with one owner per kind of error:

1. **Data layer**: catches the exceptions it understands and maps them to a sealed domain error type; rethrows cancellation; lets unknown exceptions through.
2. **ViewModel**: catches nothing generic; maps outcomes to UI state with exhaustive `when`. Uses `coroutineScope` for all-or-nothing work and `supervisorScope` for independent work.
3. **Long-lived scopes** (application, sync): `SupervisorJob` plus a `CoroutineExceptionHandler` that reports non-fatals with the `CoroutineName`, because a crash in invisible background work is worse for users than a logged failure.
4. **UI and ViewModel scopes**: no handler; unexpected exceptions crash, are caught by crash reporting and fixed.
5. **Tooling**: the compiler warning for passing a `Job` to builders (1.11), a Detekt rule against swallowed cancellation, a shared `outcomeOf` helper in a core module, and tests that assert failure states, not only success.

> [!SENIOR]
> The point to land is that "never crash" is not the goal. Hiding bugs behind broad catches trades a visible crash rate for invisible broken states. A senior strategy decides which failures are expected (model them as data), which are bugs (let them crash and fix them), and which background failures are reported as non-fatals, and then enforces it with shared helpers and lint rather than code-review memory.

## Problem solving

### Problem 1: Crash or no crash?

For each snippet, say whether the app crashes and what is printed. Assume each runs in a fresh `viewModelScope`.

```kotlin
// A
viewModelScope.launch {
    try { launch { error("A") } } catch (e: Exception) { println("caught A") }
}

// B
viewModelScope.launch {
    supervisorScope {
        val d = async { error("B") }
        try { d.await() } catch (e: IllegalStateException) { println("caught B") }
    }
}

// C
viewModelScope.launch {
    val d = async { error("C") }
    try { d.await() } catch (e: IllegalStateException) { println("caught C") }
}

// D
viewModelScope.async { error("D") }

// E
viewModelScope.launch {
    withTimeout(100) { delay(1_000) }
    println("after E")
}
```

#### Solution

| Snippet | Crashes? | Printed | Why |
| --- | --- | --- | --- |
| A | Yes | nothing | `launch` returns before the child throws; the child fails its parent, which fails into the supervisor with no handler |
| B | No | `caught B` | In `supervisorScope` the `async` is a root; its exception lives only in the `Deferred`, so catching at `await` is enough |
| C | Yes | `caught C` | The catch runs, but the `async` already failed its regular parent, which then fails into `viewModelScope` |
| D | No | nothing | A root `async` holds the exception; nobody awaits it, so the failure is silently lost |
| E | No | nothing | `TimeoutCancellationException` is a `CancellationException`, so the coroutine ends as cancelled, silently |

D and E are the dangerous ones in production: nothing crashes, nothing is logged, and the feature simply does not work.

### Problem 2: Make the profile screen resilient

The profile screen needs the user (required) and their badges and recommendations (both optional). Today any failure crashes the app. Rewrite `load()` so a failed user shows an error state, failed optional sections are hidden, all three requests run in parallel, and leaving the screen cancels everything.

```kotlin
fun load(id: String) = viewModelScope.launch {
    val user = async { api.user(id) }
    val badges = async { api.badges(id) }
    val recs = async { api.recommendations(id) }
    _state.value = ProfileState.Loaded(user.await(), badges.await(), recs.await())
}
```

#### Solution

```kotlin
fun load(id: String) {
    viewModelScope.launch {
        _state.value = ProfileState.Loading
        _state.value = supervisorScope {
            val user = async { api.user(id) }
            val badges = async { api.badges(id) }
            val recs = async { api.recommendations(id) }

            when (val userOutcome = outcomeOf { user.await() }) {
                is Outcome.Failure -> {
                    badges.cancel()                 // no point finishing optional work
                    recs.cancel()
                    ProfileState.Error(userOutcome.error)
                }
                is Outcome.Success -> ProfileState.Loaded(
                    user = userOutcome.value,
                    badges = (outcomeOf { badges.await() } as? Outcome.Success)?.value,
                    recommendations = (outcomeOf { recs.await() } as? Outcome.Success)?.value,
                )
            }
        }
    }
}
```

What changed and why:

- `supervisorScope` makes each `async` a root, so a failure stays in its `Deferred` and never reaches `viewModelScope`.
- `outcomeOf` (the helper from the code examples) converts known exceptions into values and **rethrows cancellation**, so leaving the screen still stops everything.
- The required request decides the screen state; the optional ones become `null`, and the UI hides those sections.
- On a required failure, optional requests are cancelled explicitly. Without that, `supervisorScope` would wait for them before returning.
- Unexpected exceptions (bugs in mapping, for example) are not caught by `outcomeOf`; when awaited, they propagate out of `supervisorScope` into the `launch` and crash, which is intended.

All three still run in parallel; total time is the slowest required-or-optional request, unless the user call fails first.

### Problem 3: A supervised worker pool that reports failures

Write a `JobProcessor` that processes a stream of tasks from a `ReceiveChannel<Task>` with 3 concurrent workers. One task failing must not stop the workers or the other tasks. Failures must be reported with the task id. `close()` must stop everything.

#### Solution

```kotlin
class JobProcessor(
    private val tasks: ReceiveChannel<Task>,
    private val handle: suspend (Task) -> Unit,
    private val report: (taskId: String, error: Throwable) -> Unit,
    dispatcher: CoroutineDispatcher,
) {
    private val scope = CoroutineScope(SupervisorJob() + dispatcher + CoroutineName("job-processor"))

    fun start(workers: Int = 3) {
        repeat(workers) { index ->
            scope.launch(CoroutineName("worker-$index")) {
                for (task in tasks) {               // fan-out: each task goes to one worker
                    try {
                        handle(task)
                    } catch (e: Exception) {
                        ensureActive()              // processor closed: rethrows cancellation
                        report(task.id, e)          // one bad task does not kill the worker
                    }
                }
            }
        }
    }

    fun close() = scope.cancel()
}
```

Design notes:

- Failures are caught **per task inside the loop**, so a worker survives a bad task. If the catch were outside the loop, the worker would end after its first failure, and with `SupervisorJob` the others would continue with one worker fewer: a silent throughput loss.
- `SupervisorJob` is a second line of defence: if a worker does die (an `Error`, or a bug outside the `try`), the scope and the other workers are not cancelled. On Android the uncaught exception still crashes the app unless the scope has a `CoroutineExceptionHandler`, so add one to report such a death, and consider restarting the worker.
- `ensureActive()` rethrows cancellation after `close()`, so workers stop at their next suspension point. A plain `catch (e: CancellationException) { throw e }` would be a bug here: a `withTimeout` that fires inside `handle` throws a `CancellationException` too, and it would end the worker silently.
- Catching `Exception` rather than `Throwable` lets `OutOfMemoryError` and other `Error`s escape; whether to report or crash on those is a deliberate choice.
- Back-pressure comes from the channel: if producers outpace three workers, `send` suspends once the channel's buffer is full.

## Recap

- A failure travels two paths: up the call stack inside the coroutine, and up the Job tree once it escapes, where a regular parent cancels itself and its other children.
- `launch` failures go up the tree and, at a root, to the handler or a crash. `async` stores the exception for `await()` but, inside a regular parent, still fails the parent immediately.
- `CoroutineExceptionHandler` is used only by `launch` coroutines that are roots of failure: directly in a scope or `supervisorScope`. Never by nested coroutines or `async`. It cannot recover.
- `coroutineScope` is all or nothing and rethrows to the caller: catch around it. `supervisorScope` keeps children independent: handle each child.
- `SupervisorJob` is for the root of long-lived scopes. `launch(SupervisorJob())` supervises nothing and detaches from the scope; the compiler warns about it since 1.11.
- `viewModelScope` and `lifecycleScope` are supervised but have no handler: an unhandled exception still crashes the app.
- Multiple failures: the first wins and the rest are suppressed; exceptions in `finally` are aggregated too.
- `try/catch` goes inside the coroutine or around `coroutineScope`, never around `launch` or `async`, and never catches `CancellationException`.
- Model expected errors as sealed result types at the data layer, let unknown exceptions crash, and never use bare `runCatching` in suspend code.
- Compare exceptions by type, not identity: stack trace recovery may rethrow a copy.
