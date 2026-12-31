---
title: Jobs, Cancellation & Timeouts
summary: The Job state machine, cooperative cancellation with isActive, ensureActive and yield, CancellationException and why it must never be swallowed, NonCancellable cleanup, withTimeout versus withTimeoutOrNull, invokeOnCompletion, cancelling children, and stopping blocking code with runInterruptible.
level: advanced
tags: [android, kotlin, coroutines, job, cancellation, timeout, NonCancellable, runInterruptible]
checked: 2026-12-23
---

## Overview

Tapping the filter "Open" and then quickly "Closed" shows "Could not load orders" for a moment. Then the right list appears. The server has no error in its log.

```kotlin
fun onFilter(filter: Filter) {
    loadJob?.cancel()
    loadJob = viewModelScope.launch {
        try {
            _state.value = State.Loaded(repo.orders(filter))
        } catch (e: Exception) {
            _state.value = State.Error("Could not load orders")
        }
    }
}
```

The second tap cancels the first job. Inside that job, cancellation arrives as an exception, `CancellationException`, and `catch (e: Exception)` treats it like a failed request. A job that nobody needs any more has just written to the screen.

Every coroutine has a `Job`: a handle with a lifecycle, a parent and children. Cancellation is how structured concurrency stops work nobody needs. When a user leaves a screen, `viewModelScope` is cancelled, and every coroutine under it with its network calls, database queries and timers.

The catch is that cancellation in Kotlin is **cooperative**. Calling `job.cancel()` does not stop a thread. It moves the job to a cancelling state and makes the next cancellable suspension point throw. Code that never suspends, never checks, or catches that exception and carries on, keeps running.

Expect questions such as:

- "You call `cancel()` and the loop keeps running. Why?"
- "How do you call a suspend function in `finally` after cancellation?"
- "What happens if `withTimeout` fires inside `launch`?"
- "How do you cancel a blocking socket read?"

Senior candidates are expected to reason about resource leaks at the moment of cancellation, about `runCatching` swallowing cancellation across a codebase, and about how cancellation crosses into callback APIs, OkHttp and Java threads.

## How it works under the hood

### The Job state machine

A `Job` moves through up to six states. You never read the state directly; you read three boolean properties.

```mermaid
stateDiagram-v2
    [*] --> New: start LAZY
    [*] --> Active: start DEFAULT
    New --> Active: start or join
    New --> Cancelling: cancel
    Active --> Completing: body finished
    Active --> Cancelling: cancel or failure
    Completing --> Completed: all children done
    Completing --> Cancelling: child failed or cancel
    Cancelling --> Cancelled: all children done
    Completed --> [*]
    Cancelled --> [*]
```

| State | `isActive` | `isCompleted` | `isCancelled` |
| --- | --- | --- | --- |
| New (lazy, not started) | false | false | false |
| Active | true | false | false |
| Completing (body done, waiting for children) | true | false | false |
| Cancelling (cancelled or failed, waiting for children) | false | false | true |
| Cancelled | false | true | true |
| Completed | false | true | false |

Two details matter in interviews:

- **Completing** exists because of structured concurrency. A `launch` whose body returned is not complete until its children finish. It still reports `isActive == true`.
- **Cancelling** also waits for children. `cancel()` returns immediately, but the job is not `Cancelled` until every child has run its `finally` blocks and finished. That is why `cancelAndJoin()` exists: `cancel()` asks, `join()` waits for the answer.

A job that **fails** with an exception goes through `Cancelling` too. Failure is cancellation with a non-cancellation cause, and `isCancelled` is `true` for a failed job. Exception propagation is covered in the next topic; this one focuses on cancellation itself.

### What cancel actually does

`job.cancel(cause: CancellationException? = null)`:

1. Atomically moves the job from Active (or Completing, or New) to Cancelling and records the cause. If no cause is given, it creates a `JobCancellationException`, a subclass of `CancellationException`.
2. Cancels every child job with the same cause, recursively.
3. Notifies anything currently suspended in a cancellable suspension point of this job. That continuation is resumed with `CancellationException` instead of its normal result.
4. Returns. It does not wait, and it does not interrupt threads.

```mermaid
sequenceDiagram
    participant VM as ViewModel
    participant J as Job
    participant C as Child coroutine
    participant S as Suspension point
    VM->>J: cancel
    J->>J: Active to Cancelling
    J->>C: cancel child
    C->>S: wake suspended continuation
    S-->>C: throws CancellationException
    C->>C: finally blocks run
    C-->>J: child completes cancelled
    J->>J: Cancelling to Cancelled
```

The child "notices" cancellation only when it is at, or next reaches, a cancellable suspension point, or when it checks explicitly. Everything between those points runs to completion.

### Cooperative cancellation

Suspending functions in kotlinx.coroutines are cancellable: `delay`, `withContext`, `await`, `join`, channel `send` and `receive`, `Mutex.lock`, `yield`. A few check only when they really have to wait: `Mutex.lock` on a free mutex, `send` or `receive` that can complete at once and `await` on a finished `Deferred` succeed even in a cancelled coroutine. Library APIs built on `suspendCancellableCoroutine`, such as Retrofit's suspend calls, are cancellable too, and Retrofit cancels the OkHttp `Call` when the coroutine is cancelled.

A loop that only computes never reaches such a point. Three tools let it cooperate:

| Tool | What it does | When to use |
| --- | --- | --- |
| `isActive` | Returns `false` once cancelling. No exception | Loops that want to stop and still return a partial result |
| `ensureActive()` | Throws the job's `CancellationException` if cancelling | The default check in CPU loops: one line, correct semantics |
| `yield()` | Checks cancellation, then gives other coroutines on the same dispatcher a chance to run | Long CPU work on a limited dispatcher where fairness matters |

`isActive` is available as an extension on `CoroutineScope` and on `CoroutineContext`. Inside a plain suspend function with no scope receiver, use `currentCoroutineContext().isActive` or `currentCoroutineContext().ensureActive()`.

### CancellationException is control flow

When a cancelled coroutine reaches a suspension point, `CancellationException` is thrown through your code like any exception. That is what makes `finally` and `use {}` run. When it reaches the top of the coroutine, the coroutine completes as **cancelled**, which is a normal outcome:

- It is not reported to `CoroutineExceptionHandler` or the thread's uncaught exception handler.
- It does not cancel the parent. A child that is cancelled does not fail its parent.

That second rule is also the danger. If your own code **throws** a `CancellationException` that does not come from cancellation (for example a `TimeoutCancellationException` leaking out of `withTimeout`), the coroutine ends silently as "cancelled", the parent keeps going, and nothing is logged.

### Why swallowing CancellationException is a bug

`CancellationException` extends `IllegalStateException`, which extends `RuntimeException`. So `catch (e: Exception)`, `catch (e: Throwable)` and `runCatching {}` all catch it.

If you catch it and continue, the coroutine keeps executing even though its job is cancelled. The job stays in `Cancelling`, so the next cancellable suspension throws again, but everything between the catch and that point runs: state updates on a dead screen, analytics events, writes to disk. In the worst case a loop that catches and retries spins until it happens to hit an uncaught suspension point, and if it never does, it never stops.

The rules:

1. Catch specific exceptions (`IOException`, `HttpException`), not `Exception`.
2. If you must catch broadly, rethrow `CancellationException` first.
3. Never use bare `runCatching` around suspend calls in production code; use a variant that rethrows cancellation.

### finally, suspension and NonCancellable

`finally` blocks run when a coroutine is cancelled. But inside them the job is already cancelling, so **any cancellable suspension in `finally` throws immediately**. A `finally` that calls `dao.markAborted()` or `api.releaseLock()` (both suspend) never gets past the first suspension.

`withContext(NonCancellable) { ... }` solves this. `NonCancellable` is a special `Job` that is always active and cannot be cancelled. Running a block with it as the job means suspension points inside do not see the outer cancellation.

Rules for `NonCancellable`:

- Use it **only** with `withContext`, and only for short cleanup.
- Never pass it to `launch` or `async`. That detaches the new coroutine from its parent: it is no longer cancelled with the scope and the parent does not wait for it. kotlinx.coroutines 1.11 added lint that flags passing a `Job` to coroutine builders for this reason.
- Bound it. A `NonCancellable` network call with no timeout can hang the cleanup indefinitely, and the parent waits for it.

### Timeouts

`withTimeout(time) { block }` runs `block` and cancels it if it does not finish in time. Internally it creates a coroutine for the block and schedules a cancellation using the dispatcher's `Delay` support (virtual time under `runTest`). When the timer fires, the block is cancelled with a `TimeoutCancellationException`, which `withTimeout` then throws to the caller.

`withTimeoutOrNull` does the same but catches **its own** timeout and returns `null`.

| | `withTimeout` | `withTimeoutOrNull` |
| --- | --- | --- |
| On timeout | Throws `TimeoutCancellationException` | Returns `null` |
| Exception type | Subclass of `CancellationException` | Nothing escapes for its own timeout |
| Inside `launch` without a catch | Coroutine ends silently as cancelled | Execution continues with `null` |
| Outer timeout fires inside it | Propagates | Propagates (only its own timeout becomes `null`) |
| Block that returns `null` legitimately | Fine | Ambiguous with timeout; wrap the value |

Both accept a `Duration` (`withTimeout(5.seconds)`) or milliseconds.

Two properties cause production bugs:

1. **The timeout is cooperative.** If the block is stuck in blocking code, the cancellation is delivered but nothing notices, and `withTimeout` returns only when the block finally reaches a suspension point.
2. **The timeout is asynchronous relative to the block.** It can fire at any moment, including right after the block acquired a resource and just before it returned. The result is then discarded and the resource leaks. Acquire into a variable owned outside the block and release in `finally`.

### invokeOnCompletion

`job.invokeOnCompletion { cause -> ... }` registers a callback that runs once when the job reaches a final state. `cause` is `null` for normal completion, a `CancellationException` for cancellation, or the failure exception. It returns a `DisposableHandle` to unregister.

The handler runs **synchronously** in the thread that completes the job, possibly while internal state is being updated. It must be fast, non-blocking, thread-safe and must not throw. It cannot suspend. Use it to release native handles or bridge completion to non-coroutine code. If the job is already complete when you register, the handler runs immediately.

Note the word **completion**. A cancelled job reaches its final state only after its body and children have finished. So `invokeOnCompletion` cannot be used to unblock the job's own body: a handler that closes a socket the body is blocked on will never run, because the job cannot complete while the body is stuck. React to cancellation from code that runs as soon as cancellation arrives instead.

### Cancelling the right thing

| Call | Effect | Scope reusable after? |
| --- | --- | --- |
| `job.cancel()` | Cancels this job and its children | No: that job is finished |
| `scope.cancel()` | Cancels the scope's job and every coroutine in it | No: new `launch` calls start already cancelled |
| `scope.coroutineContext.cancelChildren()` | Cancels children, keeps the scope's job active | Yes |
| `job.cancelAndJoin()` | Cancels and suspends until fully stopped, including `finally` blocks | Not applicable |
| Throwing `CancellationException` in a child | Cancels only that child | Parent unaffected |

On Android the scopes you use most are cancelled for you: `viewModelScope` when the ViewModel is cleared (just before `onCleared` runs, so it is too late to launch there), `lifecycleScope` when the lifecycle reaches `DESTROYED`, and the block of `repeatOnLifecycle(STARTED)` each time the lifecycle drops below `STARTED`.

### Cancellation before the coroutine starts

With the default `CoroutineStart.DEFAULT`, a coroutine cancelled before its first dispatch **never runs its body**. Not even the `try`, so no `finally` either. Code that relies on `finally` to release something acquired before `launch` leaks in that window. `CoroutineStart.ATOMIC` guarantees the body starts and runs until its first suspension, which is how you close that gap when you must. `invokeOnCompletion` on the job is the other option, because it always runs.

### Blocking code and runInterruptible

Cancellation cannot stop a thread that is blocked in `Thread.sleep`, `BlockingQueue.take`, `Future.get` or a synchronous SDK call. `runInterruptible(context) { blockingCall() }` bridges the two worlds: it runs the block (optionally on another dispatcher), and if the coroutine is cancelled while the block runs, it calls `Thread.interrupt()` on that thread. Interruption-aware calls throw `InterruptedException`, which `runInterruptible` converts into `CancellationException`.

It only works when the blocking API responds to interruption. Classic `java.io` stream reads from a socket do not. For those, cancellation has to **close the resource** from another thread, which makes the blocked read throw. Trigger the close from something that reacts to cancellation immediately: a coroutine suspended in `await()` on the blocking child (see the code example), or `invokeOnCancellation` in `suspendCancellableCoroutine`. Not from `invokeOnCompletion` of the blocked job, which only runs after the block has returned.

| Blocking API | Responds to interrupt? | How to cancel |
| --- | --- | --- |
| `Thread.sleep`, `Object.wait`, `BlockingQueue.take`, `Future.get` | Yes | `runInterruptible` |
| NIO `InterruptibleChannel` (FileChannel, SocketChannel) | Yes: the channel closes and the call throws `ClosedByInterruptException`, an `IOException` | `runInterruptible`, call `ensureActive()` in the `catch`, then reopen |
| `java.io.InputStream.read` on a socket | No | Close the socket on cancellation |
| Synchronous OkHttp `call.execute()` | No | `call.cancel()` on cancellation, or use the async API |
| JNI or native SDK call | Depends on the SDK | Use the SDK's own cancel method |

## Code examples

### A cancellable CPU loop

```kotlin
class ImageFilter(@DefaultDispatcher private val cpu: CoroutineDispatcher) {

    // Applies a blur row by row. Without the check, cancelling the screen
    // would leave this loop burning a CPU core until it finished.
    suspend fun blur(pixels: IntArray, width: Int, radius: Int): IntArray = withContext(cpu) {
        val out = IntArray(pixels.size)
        val height = pixels.size / width
        for (y in 0 until height) {
            ensureActive()                       // throws CancellationException if cancelled
            for (x in 0 until width) {
                out[y * width + x] = averageAround(pixels, width, x, y, radius)
            }
        }
        out
    }
}
```

One check per row keeps the overhead negligible (a volatile read) while bounding the time to stop to one row. Checking inside the inner loop would add cost for no visible benefit; checking once at the start would make cancellation useless for large images.

### Catching without swallowing cancellation

```kotlin
// Wrong: catches CancellationException and keeps going.
suspend fun refreshWrong(repository: ProfileRepository, state: MutableStateFlow<UiState>) {
    try {
        state.value = UiState.Loaded(repository.profile())
    } catch (e: Exception) {
        state.value = UiState.Error(e.message)  // runs even when the screen was closed
    }
}

// Right: catch what you can handle.
suspend fun refresh(repository: ProfileRepository, state: MutableStateFlow<UiState>) {
    try {
        state.value = UiState.Loaded(repository.profile())
    } catch (e: IOException) {
        state.value = UiState.Error(e.message)
    } catch (e: HttpException) {
        state.value = UiState.Error("Server error ${e.code()}")
    }
}

// When a broad catch is unavoidable, rethrow cancellation first.
suspend inline fun <T> suspendRunCatching(block: () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        Result.failure(e)
    }
```

`suspendRunCatching` is `inline`, so `block` may call suspend functions. Many teams ban bare `runCatching` in suspend code with a lint rule and offer a helper like this instead.

### Suspending cleanup with NonCancellable

```kotlin
class UploadSession(private val api: UploadApi, private val dao: UploadDao) {

    suspend fun upload(file: LocalFile) {
        val sessionId = api.startSession(file.name)
        var commitSent = false
        try {
            for (chunk in file.chunks()) {
                api.uploadChunk(sessionId, chunk)        // cancellable
            }
            commitSent = true
            api.commit(sessionId)
        } finally {
            // A commit that was already sent may have succeeded: check its status, don't abort it.
            if (!commitSent && !currentCoroutineContext().isActive) {
                // We were cancelled. Tell the server, but never hang the cleanup or throw from it.
                withContext(NonCancellable) {
                    suspendRunCatching { withTimeoutOrNull(3.seconds) { api.abort(sessionId) } }
                    dao.markAborted(sessionId)          // local, fast
                }
            }
        }
    }
}
```

Without `NonCancellable`, `api.abort` would throw `CancellationException` at its first suspension, because the job is already cancelling. The inner `withTimeoutOrNull` matters: a cleanup network call without a bound can delay the parent's completion indefinitely, because the parent waits for this child. `suspendRunCatching` (from the previous example) matters too: an `IOException` thrown from `finally` would replace the cancellation, turn it into a failure and skip `markAborted`.

### withTimeout without leaking

```kotlin
// Leaks: if the timeout fires after openConnection returns but before
// withTimeout returns, the connection is discarded unclosed.
suspend fun connectLeaky(pool: ConnectionPool): Connection =
    withTimeout(2.seconds) { pool.openConnection() }

// Safe: the caller owns the variable and closes on any failure.
suspend fun <T> withConnection(pool: ConnectionPool, block: suspend (Connection) -> T): T {
    var connection: Connection? = null
    try {
        withTimeout(2.seconds) {
            connection = pool.openConnection()
        }
        return block(connection!!)
    } finally {
        connection?.close()
    }
}
```

The assignment inside the block is the key: whatever was acquired is visible to `finally`, even if the timeout fires between acquisition and the end of the block. This is the pattern the kotlinx.coroutines guide uses for resources and timeouts.

### Distinguishing a timeout from cancellation

```kotlin
sealed interface FetchResult<out T> {
    data class Success<T>(val value: T) : FetchResult<T>
    data object TimedOut : FetchResult<Nothing>
}

suspend fun <T> fetchWithTimeout(timeout: Duration, block: suspend () -> T): FetchResult<T> =
    withTimeoutOrNull(timeout) { FetchResult.Success(block()) } ?: FetchResult.TimedOut
```

Wrapping the value means a block that legitimately returns `null` is not confused with a timeout. Real cancellation of the caller still propagates as `CancellationException`, because `withTimeoutOrNull` converts only its own timeout.

### Cancelling a blocking socket read

```kotlin
// InputStream.read ignores Thread.interrupt, so closing the socket is the only way out.
suspend fun readFrame(socket: Socket, io: CoroutineDispatcher): ByteArray = coroutineScope {
    val reading = async(io) {
        try {
            val input = DataInputStream(socket.getInputStream())
            val length = input.readInt()
            ByteArray(length).also { input.readFully(it) }
        } catch (e: IOException) {
            ensureActive()               // closed because we were cancelled: report cancellation
            throw e                      // a real network failure
        }
    }
    try {
        reading.await()                  // suspended here, so cancellation reaches us at once
    } catch (e: CancellationException) {
        socket.close()                   // unblocks readInt or readFully on the IO thread
        throw e
    }
}
```

The blocking read runs in a child on IO. The parent body is suspended in `await()`, which is a cancellable suspension point, so when the caller is cancelled the body resumes immediately with `CancellationException` even though the child is still blocked. Closing the socket makes the blocked read throw `SocketException`, and `ensureActive()` in the child turns that into cancellation, so `coroutineScope` finishes promptly as cancelled. Without that check the caller would get the `SocketException`: a real exception thrown while a coroutine is cancelling replaces the `CancellationException` and counts as a failure.

A tempting alternative, `coroutineContext.job.invokeOnCompletion { socket.close() }` inside the blocking block, does not work: that job cannot complete while its body is stuck in `read`, so the handler never fires. The caller would hang until the peer sends data or the socket times out.

### Interrupting a blocking legacy call

```kotlin
class LegacyScanner(private val sdk: BlockingScannerSdk, private val io: CoroutineDispatcher) {

    // sdk.awaitResult() blocks on a BlockingQueue internally and honours interrupts.
    suspend fun scan(): ScanResult = runInterruptible(io) {
        sdk.awaitResult()
    }
}
```

If the caller is cancelled while `awaitResult` blocks, `runInterruptible` interrupts the IO thread, the SDK throws `InterruptedException`, and the caller sees `CancellationException`. The interrupt flag is cleared before the thread returns to the pool.

### Latest wins: cancelling the previous job

```kotlin
class SearchViewModel(private val search: SearchRepository) : ViewModel() {
    private val _results = MutableStateFlow<List<Hit>>(emptyList())
    val results: StateFlow<List<Hit>> = _results.asStateFlow()

    private var searchJob: Job? = null

    fun onQueryChanged(query: String) {
        searchJob?.cancel()                         // stop the outdated search
        searchJob = viewModelScope.launch {
            delay(300)                              // debounce; cancelled if the user types again
            _results.value = search.find(query)     // Retrofit call is cancelled with the job
        }
    }
}
```

A `Flow` with `debounce` and `mapLatest` (or `collectLatest`) expresses the same thing declaratively and is usually preferable, but the explicit job is what interviewers ask you to write first. Note that `cancel()` does not wait: the old job may still be running its `finally` when the new one starts. If the two must not overlap, keep the old job in a local variable (`val previous = searchJob`) and call `previous?.cancelAndJoin()` first inside the new coroutine. Error handling is left out here: a failing `search.find` would still crash the app.

## Pitfalls and interview traps

> [!TRAP]
> **"`job.cancel()` stops the coroutine."** It requests cancellation. The coroutine stops at its next cancellable suspension point or explicit check. A tight CPU loop or a blocking call keeps running. Add `ensureActive()` to loops and use `runInterruptible` or close resources for blocking calls.

> [!TRAP]
> **"`catch (e: Exception)` around a suspend call is fine."** It catches `CancellationException`, so the coroutine continues after being cancelled and may update UI or state for a dead screen. Catch specific types, or rethrow `CancellationException` first. Bare `runCatching` has the same flaw.

> [!TRAP]
> **"I can call suspend functions in `finally`."** After cancellation the job is cancelling, so the first cancellable suspension in `finally` throws immediately. Wrap suspending cleanup in `withContext(NonCancellable)`, and bound it with a timeout.

> [!WARNING]
> `launch(NonCancellable) { ... }` or `async(NonCancellable)` detaches the coroutine from its parent: it outlives the scope and the scope no longer waits for it. That is `GlobalScope` in disguise. `NonCancellable` belongs only in `withContext`, and 1.11 lint flags passing a `Job` to builders.

> [!TRAP]
> **"`withTimeout` inside `launch` will crash if it fires."** It throws `TimeoutCancellationException`, a `CancellationException`. Uncaught in `launch`, the coroutine ends silently as cancelled: no crash, no log, no error state. Use `withTimeoutOrNull`, or catch `TimeoutCancellationException` explicitly and map it to an error.

> [!WARNING]
> A timeout can fire after a resource was acquired but before the block returned, and the result is then discarded. Returning a `Closeable` from `withTimeout` leaks under load. Assign it to a variable owned outside the block and close it in `finally`.

> [!TRAP]
> **"`scope.cancel()` cancels the current work, then I can launch again."** A cancelled scope's job is finished; every later `launch` starts already cancelled and never runs its body. To stop work but keep the scope, call `coroutineContext.cancelChildren()` or cancel individual jobs.

> [!TRAP]
> **"`finally` always runs, so I can release in `finally` what I acquired before `launch`."** A coroutine cancelled before its first dispatch never enters its body, so its `try` and `finally` never execute. Acquire inside the coroutine, or use `invokeOnCompletion`, which always runs.

> [!WARNING]
> `invokeOnCompletion` handlers run synchronously on the completing thread, possibly the main thread. A slow or throwing handler causes jank or a crash reported in a confusing place. Keep handlers to a few non-blocking, non-throwing lines.

## Interview questions

### Q1. What is a Job, and what states can it be in?

A `Job` is the handle of a coroutine's lifecycle. It knows its parent and children, can be cancelled, joined and observed, and links coroutines into the tree that structured concurrency relies on. `launch` returns one; `async` returns a `Deferred`, which is a `Job` with a result.

It has six states: New (only for lazily started coroutines), Active, Completing (the body finished but children are still running), Cancelling (cancelled or failed, waiting for children), Cancelled and Completed. You observe them through `isActive`, `isCompleted` and `isCancelled`.

The states that trip people up are Completing and Cancelling. Both exist because a parent waits for its children: a `launch` whose body returned still reports `isActive` until its children finish, and a cancelled job is not `Cancelled` until every child has run its cleanup.

### Q2. What does "cancellation is cooperative" mean?

Calling `cancel()` only changes the job's state and wakes any continuation suspended in a cancellable suspension point. It does not stop a thread or inject an exception into running code. The coroutine actually stops when it reaches a suspension point of kotlinx.coroutines (or any `suspendCancellableCoroutine`-based API), which then throws `CancellationException`, or when it checks with `isActive`, `ensureActive()` or `yield()`.

This design is deliberate. Killing threads asynchronously (Java's deprecated `Thread.stop`) leaves locks held and invariants broken. Cooperative cancellation lets code stop only at points where it is consistent and lets `finally` blocks clean up. The price is that CPU loops and blocking calls must be written to cooperate.

### Q3. Compare `isActive`, `ensureActive()` and `yield()`.

| | Returns or throws | Suspends | Typical use |
| --- | --- | --- | --- |
| `isActive` | Returns `false` when cancelling | No | Stop a loop and return a partial result |
| `ensureActive()` | Throws `CancellationException` | No | Standard check in CPU loops |
| `yield()` | Throws if cancelled | Yes, and lets other coroutines run | Long CPU work on a constrained dispatcher |

`ensureActive()` is the right default: it is cheap and propagates cancellation the same way a suspension point would. `isActive` is for when stopping early is a normal outcome, such as a search over a large list that returns the best match so far. `yield()` adds fairness, which matters on `limitedParallelism(1)` views or `Dispatchers.Main`, where a long computation would otherwise block other coroutines, but it costs a dispatch each call, so do it every N iterations rather than every one.

### Q4. What is `CancellationException`, and how is it treated differently from other exceptions?

It is the exception used to unwind a cancelled coroutine. On the JVM it is `java.util.concurrent.CancellationException`, which extends `IllegalStateException`. It is thrown at suspension points of a cancelled job, so `try/finally` and `use` run as the stack unwinds.

At the top of a coroutine it means "completed as cancelled", which is a normal outcome. It is not passed to `CoroutineExceptionHandler`, not reported to the thread's uncaught exception handler and does not cancel the parent. Every other uncaught exception fails the coroutine and, under a regular `Job`, cancels the parent and siblings.

That asymmetry is why throwing a `CancellationException` yourself for an error condition is a mistake: the failure becomes invisible.

### Q5. Why must you never swallow `CancellationException`? What happens if you do?

Because the coroutine keeps executing code after it was cancelled. Catching it does not "uncancel" the job; the job stays Cancelling. So everything between the catch and the next cancellable suspension runs: setting UI state on a screen the user closed, sending analytics, writing to disk. The next suspension then throws again.

The worst case is a retry loop:

```kotlin
while (true) {
    try { poll() ; delay(5_000) }
    catch (e: Exception) { log(e) }   // catches cancellation, loops forever
}
```

Once cancelled, `poll()` or `delay` throws `CancellationException` immediately on every iteration, the catch logs it and the loop continues without ever suspending. This coroutine never ends, keeps the parent in Cancelling forever, and in `viewModelScope` it spins on the main thread and freezes the app. The fix is catching specific exceptions, rethrowing `CancellationException`, or calling `ensureActive()` first in a broad catch.

> [!SENIOR]
> At team scale, `runCatching` around suspend calls is the most common source of this bug, because it looks idiomatic. A senior answer proposes a shared `suspendRunCatching` helper that rethrows cancellation, plus a lint rule (Detekt has `SuspendFunSwallowedCancellation`) to keep it out of code review.

### Q6. How do you run suspending cleanup after a coroutine was cancelled?

Inside `withContext(NonCancellable) { ... }`. In `finally`, the job is already cancelling, so a normal suspend call such as `api.abort()` throws `CancellationException` at its first suspension. `NonCancellable` is a job that is always active; running the block with it means its suspension points do not see the outer cancellation.

Keep the block short and bounded with `withTimeoutOrNull`, because the parent waits for it: an unbounded `NonCancellable` network call can stall a scope's cancellation for as long as the network takes. And never pass `NonCancellable` to `launch` or `async`, which would detach the coroutine from structured concurrency.

### Q7. What is the difference between `withTimeout` and `withTimeoutOrNull`?

Both run a block and cancel it if it exceeds the time limit. `withTimeout` then throws `TimeoutCancellationException`. `withTimeoutOrNull` catches its own timeout and returns `null`.

Choose by how the caller should react. If a timeout is an error the caller must handle, `withTimeout` with an explicit `catch (e: TimeoutCancellationException)` makes that visible. If a timeout is an expected outcome ("show cached data if the network is slow"), `withTimeoutOrNull` is cleaner. If the block can legitimately return `null`, wrap the value in a type so a timeout is not mistaken for an empty result.

Both only cancel cooperatively, so a block stuck in blocking code still overruns the limit.

### Q8. What happens when `withTimeout` fires inside `launch` and nobody catches it?

The coroutine completes silently as cancelled. `TimeoutCancellationException` is a subclass of `CancellationException`, and an uncaught `CancellationException` at the top of a coroutine is a normal cancellation: no crash, no `CoroutineExceptionHandler`, no log, and the parent is not affected.

```kotlin
viewModelScope.launch {
    _state.value = UiState.Loading
    val data = withTimeout(5.seconds) { repository.load() }  // times out
    _state.value = UiState.Loaded(data)                      // never runs
}
// The screen stays on Loading forever and nobody is told.
```

The fix is `withTimeoutOrNull` with an explicit error state, or catching `TimeoutCancellationException` and mapping it to an error. This is one of the classic interview traps because the code looks correct and fails silently.

### Q9. Why can `withTimeout` leak resources, and how do you prevent it?

The timeout can fire at any point during the block, including after the block acquired a resource and immediately before it returned. The block's result is then discarded and `withTimeout` throws, so a `Closeable` returned from the block is never closed. Under load, with many timeouts, this shows up as exhausted connection pools or file handles.

Prevent it by moving ownership outside the block: declare the variable before `withTimeout`, assign it inside, and close it in a `finally` that wraps both the timeout and the use of the resource. The same reasoning applies to `withContext`, which discards a result if the caller is cancelled while switching back.

### Q10. How does `invokeOnCompletion` work, and what are its constraints?

It registers a handler that runs exactly once when the job reaches a final state, receiving the cause: `null` for success, `CancellationException` for cancellation, or the failure. It returns a `DisposableHandle` so you can unregister. If the job is already complete, the handler runs immediately.

Constraints: it is invoked synchronously on whatever thread completes the job, it cannot suspend, and it must be fast, thread-safe and non-throwing. Use it for releasing native handles or notifying non-coroutine code. Do not do I/O, take locks or update UI in it. And do not use it to unblock the job's own body: it runs only after the body has finished, so a handler that closes the socket the body is blocked on never fires.

Because it always runs, even for a coroutine cancelled before it started, it is the safe place for cleanup that `finally` cannot guarantee.

### Q11. What is the difference between `cancel`, `cancelAndJoin` and `cancelChildren`?

`cancel()` requests cancellation of a job and its descendants and returns immediately. `cancelAndJoin()` does that and then suspends until the job has fully completed, including every child's `finally` blocks. `cancelChildren()`, called on a job or `coroutineContext`, cancels only the children and leaves the job itself active.

The practical difference: after `scope.cancel()` the scope is dead, and new coroutines launched in it are cancelled immediately. In a long-lived component that needs "stop everything, then start again" (a player that switches tracks, a sync engine that restarts), use `cancelChildren()` or keep a reference to the current job. Use `cancelAndJoin()` when the old work must have stopped before new work starts, such as two writers to the same file.

### Q12. How do you cancel blocking code inside a coroutine?

It depends on whether the blocking API responds to thread interruption.

If it does (`Thread.sleep`, `BlockingQueue.take`, `Future.get`, interruptible NIO channels), wrap it in `runInterruptible(dispatcher) { ... }`. On cancellation, it interrupts the thread, the call throws `InterruptedException`, and the caller receives `CancellationException`.

If it does not (classic socket `InputStream.read`, synchronous OkHttp `execute()`, many native SDKs), you must stop it from the outside: close the socket, call `call.cancel()`, or the SDK's own cancel method. Trigger it from code that sees cancellation immediately: run the blocking call in a child (`async(io)`) and close the resource in a `catch (e: CancellationException)` around `await()`, or use `suspendCancellableCoroutine` with `invokeOnCancellation`. The blocked call then throws its own exception, usually an `IOException`, so call `ensureActive()` in the child's `catch` to report cancellation instead of a failure.

If neither is possible, isolate the call on a bounded IO view, accept that it runs to completion, and make sure its result is ignored after cancellation.

### Q13. How does cancellation reach Retrofit and OkHttp?

Retrofit's suspend support is built on `suspendCancellableCoroutine`. It enqueues the OkHttp `Call` and registers `invokeOnCancellation { call.cancel() }`. When the coroutine is cancelled, OkHttp cancels the call: an in-progress connection or read is aborted and the callback fires with an `IOException("Canceled")`, which the continuation ignores because it is already cancelled.

So cancelling `viewModelScope` really stops network traffic, not just the coroutine. This is a good example of the general pattern for wrapping callback APIs: register the cancel hook in `invokeOnCancellation`, and resume only if the continuation is still active. The interop topic covers wrapping in depth.

### Q14. What happens if a coroutine is cancelled before it starts?

With the default `CoroutineStart.DEFAULT`, it never executes its body. It goes straight to Cancelled. Its `try` and `finally` never run, but `invokeOnCompletion` handlers do.

This matters for code that acquires something before `launch` and releases it in the coroutine's `finally`:

```kotlin
val lock = acquireWakeLock()
scope.launch {
    try { doWork() } finally { lock.release() }   // never runs if cancelled before start
}
```

Options: acquire inside the coroutine, release in `invokeOnCompletion`, or start with `CoroutineStart.ATOMIC`, which guarantees the body starts and cannot be cancelled before its first suspension.

### Q15. How do Android's scopes cancel work, and what does that mean for your code?

`viewModelScope` is cancelled when the ViewModel is cleared, just before `onCleared`, because its owner is finished for good (not on rotation). `lifecycleScope` is cancelled when the lifecycle reaches `DESTROYED`. `repeatOnLifecycle(Lifecycle.State.STARTED) { ... }` cancels its block every time the lifecycle drops below `STARTED` and relaunches it when it comes back. `CoroutineWorker` is cancelled when WorkManager stops the work, for example when constraints are no longer met.

Consequences: work that must survive the screen (an upload the user started) does not belong in `viewModelScope`; it belongs in WorkManager or an application-scoped component. Work that must stop in the background (location updates, UI flow collection) belongs in `repeatOnLifecycle`. And every suspending path in those scopes must be cancellation-safe, because cancellation is a normal daily event, not an edge case.

### Q16. What is the prompt cancellation guarantee?

Since kotlinx.coroutines 1.4, a cancellable suspension (`suspendCancellableCoroutine`, and everything built on it, including `withContext`'s return) will not resume successfully if the job was cancelled while it was suspended, **even if the result arrived first**. The continuation throws `CancellationException` instead.

This prevents a cleared ViewModel from receiving a late result and touching a dead screen. The downside is the one already seen with timeouts: a value that was produced but not delivered is lost. If it is a resource, it leaks. That is why `CancellableContinuation.resume` has an overload that takes an `onCancellation` callback to release a value that could not be delivered, and why channels have `onUndeliveredElement`.

> [!SENIOR]
> A senior answer connects the guarantee to resource ownership: every place a resource crosses a suspension boundary (returned from `withContext`, `withTimeout`, sent through a channel, resumed through a continuation) is a place where cancellation can orphan it. Design APIs so the resource is acquired and released in the same scope (`use`-style higher-order functions) and the problem disappears.

### Q17. You cancel a scope during a database transaction. What happens to the data?

With Room, a suspend `withTransaction` block (`withWriteTransaction` in Room 3.0) that is cancelled throws `CancellationException` from its next suspension point, and Room rolls the transaction back as the exception passes through. The database stays consistent: either everything in the transaction committed or nothing did.

The real risks are outside the transaction. Work split across two transactions, or across a database write and a network call, can be cut in half by cancellation. The answer is designing for it: one transaction per logical change, idempotent server operations, and an outbox (a pending-operations table processed by WorkManager) for writes that must reach the server even if the user leaves the screen.

### Q18. How would you design a cancellation-safe upload that the user can cancel, that survives leaving the screen, and that does not leak server sessions?

Separate the lifetime of the work from the lifetime of the UI. The upload runs in WorkManager (a `CoroutineWorker` with foreground info for long transfers), not in `viewModelScope`. The ViewModel only observes the work's progress and exposes a cancel action that calls `WorkManager.cancelWorkById`.

Inside the worker, each chunk upload is a cancellable suspend call, and a loop checks cancellation between chunks. Progress is persisted (uploaded chunk indices) so a retried or restarted worker resumes rather than starting over. The server session is aborted only when the **user** cancelled, not when WorkManager stops the worker because a constraint was lost, since the next run resumes that session. The cancel action saves that intent before it cancels the work, then enqueues a small unique job that aborts the session. The server also expires idle sessions, because the process can die without running any `finally` at all.

> [!SENIOR]
> The key insight is that cancellation is not the only way work stops. Process death skips every `finally`. A design that relies only on client-side cleanup leaks server resources; a robust design pairs best-effort cleanup with server-side expiry and idempotent resumption.

## Problem solving

### Problem 1: Make this search cancellable and time-bounded

The function scans a large in-memory index on `Dispatchers.Default`. Users report that typing quickly makes the app sluggish, and sometimes a stale result replaces a newer one. The call must also give up after 2 seconds and return whatever best match it found.

```kotlin
suspend fun bestMatch(index: List<Document>, query: String): Document? =
    withContext(Dispatchers.Default) {
        var best: Document? = null
        var bestScore = 0.0
        for (doc in index) {
            val score = score(doc, query)             // pure CPU
            if (score > bestScore) { best = doc; bestScore = score }
        }
        best
    }
```

#### Solution

The loop never checks cancellation, so outdated searches keep burning CPU and finish later than the newer ones. Add checks and a partial-result timeout, and inject the dispatcher.

```kotlin
class Matcher(@DefaultDispatcher private val cpu: CoroutineDispatcher) {

    suspend fun bestMatch(index: List<Document>, query: String, budget: Duration = 2.seconds): Document? {
        // Shared between the timed block and the caller, so a timeout keeps the best so far.
        var best: Document? = null
        withTimeoutOrNull(budget) {
            withContext(cpu) {
                var bestScore = 0.0
                index.forEachIndexed { i, doc ->
                    if (i % 256 == 0) ensureActive()       // cheap, bounded reaction time
                    val score = score(doc, query)
                    if (score > bestScore) {
                        bestScore = score
                        best = doc
                    }
                }
            }
        }
        return best
    }
}
```

In the ViewModel, launch the search with "latest wins" semantics (`mapLatest` on the query flow, or cancel the previous `Job`), so an old search is cancelled and can never overwrite a newer result.

Notes: `best` is written on a Default worker and read after `withTimeoutOrNull` returns on the caller's dispatcher. The return from `withContext` establishes happens-before, so the read sees the last write. Checking every 256 items bounds reaction time to a few hundred score calls; checking every item works too but costs a volatile read per iteration. Complexity stays O(n).

### Problem 2: Find the cancellation bugs

```kotlin
class SyncEngine(private val api: SyncApi, private val dao: SyncDao) {
    private val scope = CoroutineScope(Dispatchers.IO)

    fun start() {
        scope.launch {
            while (true) {
                try {
                    val changes = api.fetchChanges()
                    dao.apply(changes)
                    delay(30_000)
                } catch (e: Exception) {
                    Log.w("Sync", "failed", e)
                }
            }
        }
    }

    fun restart() {
        scope.cancel()
        start()
    }

    fun stop() {
        scope.launch(NonCancellable) { api.releaseLease() }
        scope.cancel()
    }
}
```

#### Solution

1. `catch (e: Exception)` catches `CancellationException` from `delay` and the API calls, so after cancellation the loop logs and continues forever. The coroutine never stops.
2. The scope has a plain `Job` (implicitly), so one failure outside the `try` would cancel every coroutine in it; use a `SupervisorJob` for an engine that launches independent coroutines.
3. `restart()` cancels the scope, then `start()` launches into a cancelled scope: the new coroutine is cancelled immediately and sync silently stops.
4. `stop()` launches with `NonCancellable`, detaching the release from the scope. It is never awaited, never bounded and can outlive the engine.
5. `while (true)` hides the intent; `while (isActive)` plus rethrowing cancellation makes it explicit.

```kotlin
class SyncEngine(
    private val api: SyncApi,
    private val dao: SyncDao,
    io: CoroutineDispatcher,
) {
    private val scope = CoroutineScope(SupervisorJob() + io)
    private var loop: Job? = null

    fun start() {
        if (loop?.isActive == true) return
        loop = scope.launch {
            try {
                while (isActive) {
                    try {
                        dao.apply(api.fetchChanges())
                    } catch (e: IOException) {
                        Log.w("Sync", "fetch failed, will retry", e)
                    } catch (e: HttpException) {
                        Log.w("Sync", "server error ${e.code()}, will retry", e)
                    }
                    delay(30.seconds)
                }
            } finally {
                withContext(NonCancellable) {
                    // Must not throw: an exception from finally would crash the app.
                    suspendRunCatching { withTimeoutOrNull(2.seconds) { api.releaseLease() } }
                }
            }
        }
    }

    suspend fun restart() {
        stop()
        start()
    }

    // Suspends until the old loop has released its lease, so a later start() cannot race with it.
    suspend fun stop() {
        loop?.cancelAndJoin()
    }

    fun close() = scope.cancel()         // only when the engine itself is destroyed
}
```

Now cancellation propagates, the scope stays usable across restarts, the lease release is part of the loop's own cleanup (and so awaited by `cancelAndJoin`), and it cannot hang. `HttpException` is not an `IOException`, so it needs its own `catch`. `suspendRunCatching` is the helper from the code examples. Call `start`, `stop` and `restart` from one thread, because `loop` is not synchronised.

### Problem 3: Per-attempt and overall deadlines

Implement `suspend fun <T> retrying(attempts: Int, perAttempt: Duration, overall: Duration, block: suspend () -> T): T?` that retries `block` up to `attempts` times, gives each attempt at most `perAttempt`, and returns `null` if the overall deadline passes. A per-attempt timeout should lead to a retry; the overall timeout should stop immediately. Cancellation of the caller must propagate.

#### Solution

```kotlin
suspend fun <T> retrying(
    attempts: Int,
    perAttempt: Duration,
    overall: Duration,
    block: suspend () -> T,
): T? = withTimeoutOrNull(overall) {
    var lastError: Throwable? = null
    repeat(attempts) { attempt ->
        val result = try {
            // Wrapped so a block that returns null is not mistaken for a timeout.
            withTimeoutOrNull(perAttempt) { Box(block()) }
        } catch (e: IOException) {
            lastError = e
            null
        }
        if (result != null) return@withTimeoutOrNull result.value
        if (attempt < attempts - 1) delay((200L shl attempt).milliseconds) // exponential backoff
    }
    throw lastError ?: TimeoutException("All $attempts attempts timed out")
}

private class Box<T>(val value: T)
```

Why it is correct:

- The inner `withTimeoutOrNull` turns only **its own** timeout into `null`, which leads to a retry.
- When the **outer** deadline fires, the `TimeoutCancellationException` belongs to the outer call. It passes through the inner `withTimeoutOrNull` and through the `catch (e: IOException)` untouched, so the loop stops at once and the outer call returns `null`.
- Cancellation of the caller is a plain `CancellationException`, which nothing here catches, so it propagates.
- `delay` in the backoff is cancellable, so neither the overall deadline nor caller cancellation waits for a sleeping retry.

Trade-off: returning `null` for the overall deadline but throwing after exhausted attempts gives the caller two different failure shapes. In a real API, return a sealed result (`Success`, `TimedOut`, `Failed(error)`) so the caller handles each case explicitly.

## Recap

- A `Job` moves through New, Active, Completing, Cancelling, Cancelled and Completed; Completing and Cancelling wait for children.
- `cancel()` only requests: it moves the job to Cancelling, cancels children and wakes suspended continuations. `cancelAndJoin()` also waits.
- Cancellation is cooperative: kotlinx suspension points throw `CancellationException`; CPU loops need `ensureActive()`, `isActive` or `yield()`.
- `CancellationException` is normal completion: not reported, does not cancel the parent. Never swallow it; avoid bare `runCatching` and `catch (e: Exception)` in suspend code.
- Suspending cleanup in `finally` needs `withContext(NonCancellable)`, bounded by a timeout. Never pass `NonCancellable` or any `Job` to `launch` or `async`.
- `withTimeout` throws `TimeoutCancellationException`, which silently cancels an uncaught `launch`; `withTimeoutOrNull` returns `null` for its own timeout only.
- Timeouts and `withContext` can discard a result that was already produced: own resources outside the block and release them in `finally`.
- `invokeOnCompletion` always runs, synchronously on the completing thread: keep it tiny; it covers coroutines cancelled before they start.
- `scope.cancel()` kills the scope; `cancelChildren()` keeps it usable.
- Blocking code ignores cancellation: use `runInterruptible` for interrupt-aware APIs and close the resource for the rest, from code that sees cancellation at once (not from the blocked job's `invokeOnCompletion`).
