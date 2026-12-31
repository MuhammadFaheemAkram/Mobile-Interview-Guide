---
title: Concurrency Patterns & Puzzles
summary: The coroutine patterns interviewers ask you to write live (debounced search, retry with backoff, timeout races, parallel requests with partial failure, single-flight caching of in-flight requests, rate limiting, polling with cancellation) and 22 "what prints, in which order, does it crash" puzzles on launch and async ordering, start modes, dispatchers, cancellation, exceptions, timeouts and flows.
level: senior
tags: [android, kotlin, coroutines, patterns, puzzles, live-coding, flow, cancellation]
checked: 2026-12-23
---

## Overview

Senior Android interviews usually include one of two exercises: "write this concurrency pattern in front of me" or "tell me what this code prints". Both test the same knowledge from two sides: what runs when, what is guaranteed to be ordered, how cancellation and exceptions travel through the job tree, and where state can change underneath you.

This topic is a workbook. The first part condenses the rules that decide almost every puzzle. The interview questions are 22 output and behaviour puzzles, ordered from builders to flows. The problems are seven patterns, each with complete Kotlin, the trade-offs, and the follow-up questions interviewers ask once your first version works.

| Problem in the app | Pattern |
| --- | --- |
| Search field fires a request per keystroke | Debounce plus `flatMapLatest` |
| Flaky mobile network | Retry with exponential backoff and jitter |
| A call may hang, or a slow network should not block cached content | Timeout and race with `select` |
| Home screen with five independent sections | Parallel requests with partial failure in `supervisorScope` |
| Three screens request the same profile at once | Single-flight: share the in-flight request |
| A partner API allows N calls per second | Token-bucket rate limiter |
| Order status on a tracking screen | Polling flow that stops when nobody watches |

## How it works under the hood

### Ordering rules that decide most puzzles

Most puzzles run inside `runBlocking`, which uses a single-threaded event loop on the calling thread. That makes them deterministic, and these rules give the answer.

| Situation | What happens |
| --- | --- |
| `launch` or `async` with default start | The coroutine is **scheduled**, not run. The caller continues to its next suspension point or the end of its block |
| Several launches on one single-threaded dispatcher | They start in the order they were scheduled (FIFO) |
| `CoroutineStart.UNDISPATCHED` | Runs immediately in the caller's thread until its first suspension, then follows its dispatcher |
| `CoroutineStart.LAZY` | Not started until `start()`, `join()` or `await()`; a never-started lazy child keeps its parent from completing |
| `Dispatchers.Unconfined` | Starts in the caller's thread; after a suspension, resumes in whatever thread resumed it |
| `Dispatchers.Main.immediate` while on main | Runs in place without posting, like `UNDISPATCHED` for the main thread |
| `Dispatchers.Main` while on main | Posts to the main `Handler`: runs after the current message and after anything already queued |
| `async { }.await()` immediately | Sequential: no concurrency gained |
| `yield()` | Suspends and reschedules, letting other queued coroutines on the same dispatcher run |
| `delay(n)` in `runBlocking` | Other coroutines run while it waits; resumes after n ms of real time |
| A suspend function that does not suspend | Runs like a normal call; no interleaving happens |

### Cancellation rules

- Cancellation is **cooperative**: it marks the job and makes the next cancellable suspension (`delay`, `yield`, `await`, `withContext`, channel operations, `ensureActive`) throw `CancellationException`. A loop that never suspends or checks keeps running.
- A cancelled coroutine runs its `finally` blocks, but any suspending call inside them throws immediately unless wrapped in `withContext(NonCancellable)`.
- A coroutine that **ends** with a `CancellationException` is considered cancelled, not failed: its parent is not cancelled and no handler is called. `TimeoutCancellationException` from `withTimeout` is a `CancellationException`, which is the source of several puzzles.
- Catching `Exception` around a suspend call catches `CancellationException` too. The coroutine is still cancelled; it just keeps running until its next suspension throws again.

### Exception rules

- A failing child of `launch` or `async` cancels its parent and siblings, unless the parent's job is a `SupervisorJob` or it is inside `supervisorScope`.
- `coroutineScope` rethrows the first child failure to its caller, so `try`/`catch` around `coroutineScope` works; `try`/`catch` around `launch` does not, because `launch` returns immediately.
- `async` stores its exception in the `Deferred` and rethrows on `await()`. Under a regular `Job` it also cancels the parent at the moment it fails, whether or not anyone awaits it. Under supervision it only rethrows on `await()`, and if nobody awaits, the exception is silently lost.
- `CoroutineExceptionHandler` is consulted only for **root** coroutines started with `launch` (direct children of a scope's job, or of a supervisor). A handler installed on a nested child is ignored.
- Uncaught exceptions with no handler go to the thread's uncaught exception handler: on Android that crashes the app; in a JVM `main` it prints the stack trace and the thread dies.

### Flow rules

- A cold flow runs its producer once per collector, in the collector's coroutine, sequentially: each `emit` waits until the collector has processed the value.
- `buffer`, `conflate`, `flowOn` and `collectLatest` introduce a second coroutine and a channel, which changes interleaving.
- `StateFlow` conflates and skips values equal to the current one; a collector that arrives late sees only the current value.
- `MutableSharedFlow()` with no replay drops values emitted while there are no subscribers.
- `catch` handles exceptions from upstream only. An exception thrown in `collect` passes through it.

### Time is a dependency

Puzzles in an interview use real time. Your own tests should not. `runTest` runs on a `StandardTestDispatcher` with a virtual clock: `delay` skips ahead instantly, and `advanceTimeBy`, `runCurrent` and `advanceUntilIdle` let you step through time deterministically. Every pattern below takes its timing through `delay` or an injected `TimeSource`, so a test can prove "the request fires 300 ms after the last keystroke" in a few milliseconds of real time.

```mermaid
flowchart LR
  A["runTest"] --> B["StandardTestDispatcher"]
  B --> C["TestCoroutineScheduler: virtual clock"]
  C --> D["delay skips ahead"]
  C --> E["testScheduler.timeSource for TimeSource-based code"]
  F["Code under test"] -->|"injected dispatcher and TimeSource"| B
```

## Code examples

### A harness for puzzles

```kotlin
import kotlinx.coroutines.*
import kotlin.system.measureTimeMillis

// Prints the thread with each line, which makes dispatcher puzzles easy to verify.
fun log(message: Any?) = println("[${Thread.currentThread().name}] $message")

fun main() {
    // Debug mode names coroutines ("@coroutine#2") in thread names.
    System.setProperty(DEBUG_PROPERTY_NAME, DEBUG_PROPERTY_VALUE_ON)
    runBlocking {
        launch(CoroutineName("child")) { log("in child") }
        log("in parent")
    }
}
```

### Testing a timing pattern with virtual time

```kotlin
@OptIn(ExperimentalCoroutinesApi::class)
class DebounceTest {
    @Test
    fun firesOnlyAfterTypingStops() = runTest {
        val searches = mutableListOf<String>()
        val query = MutableStateFlow("")
        backgroundScope.launch {
            query.debounce(300).filter { it.isNotEmpty() }.collect { searches += it }
        }

        query.value = "k";    advanceTimeBy(100)
        query.value = "ko";   advanceTimeBy(100)
        query.value = "kot";  advanceTimeBy(299)
        assertEquals(emptyList<String>(), searches)     // still inside the window

        advanceTimeBy(2)                                 // past 300 ms after the last change
        assertEquals(listOf("kot"), searches)
        assertEquals(501L, currentTime)                   // virtual milliseconds: 200 + 299 + 2
    }
}
```

`backgroundScope` is cancelled automatically at the end of the test, so an infinite collector does not make `runTest` wait forever.

### Injecting time for code that measures it

```kotlin
class Stopwatch(private val timeSource: TimeSource.WithComparableMarks = TimeSource.Monotonic) {
    private var start = timeSource.markNow()
    fun reset() { start = timeSource.markNow() }
    fun elapsed(): Duration = timeSource.markNow() - start
}

@Test
fun elapsedFollowsVirtualTime() = runTest {
    val watch = Stopwatch(testScheduler.timeSource)
    delay(1.5.seconds)
    assertEquals(1.5.seconds, watch.elapsed())
}
```

`System.currentTimeMillis()` inside code under test is the usual reason a coroutine test is flaky; `testScheduler.timeSource` follows the virtual clock.

## Pitfalls and interview traps

> [!TRAP]
> **"`launch` runs the block now."** With the default start mode it only schedules it. The caller keeps running until it suspends or finishes. Only `UNDISPATCHED`, `Main.immediate` on the main thread and `Unconfined` start in place.

> [!TRAP]
> **"`async { a() }.await(); async { b() }.await()` runs a and b in parallel."** Awaiting immediately makes it sequential. Start both, then await both.

> [!TRAP]
> **"`try`/`catch` around `launch` catches its exception."** `launch` returns immediately; the exception happens later in the child and propagates to the parent job, not to the `try`. Catch inside the coroutine, or use `coroutineScope` and catch around that.

> [!TRAP]
> **"A `withTimeout` inside `launch` crashes the app when it fires."** `TimeoutCancellationException` is a `CancellationException`, so the `launch` simply ends as cancelled and nobody is told. If the timeout matters, use `withTimeoutOrNull` and handle `null`, or catch `TimeoutCancellationException` explicitly inside.

> [!TRAP]
> **"A `CoroutineExceptionHandler` on any `launch` catches its errors."** Only on root coroutines. On a nested child it is ignored and the exception propagates to the parent.

> [!TRAP]
> **"Retry everything."** Retrying a non-idempotent POST can charge a card twice, retrying a 4xx wastes requests, and retrying without jitter synchronises thousands of clients into a thundering herd after an outage. Retry only transient failures of idempotent operations (or use idempotency keys), back off exponentially with jitter, honour `Retry-After`, and cap total time.

> [!WARNING]
> **Single-flight in the caller's scope.** If the shared in-flight request is launched in the first caller's `viewModelScope`, closing that screen cancels the request for every other waiter, who all get `CancellationException`. Launch shared work in a scope that outlives individual callers.

> [!WARNING]
> **Polling with `GlobalScope` or an eager `stateIn`.** A poll that keeps running in the background drains battery and data and hits the backend for nobody. Make the poll a cold flow and share it with `WhileSubscribed`, collected with lifecycle awareness, so it stops a few seconds after the screen is gone.

## Interview questions

### Q1. What does this print?

```kotlin
fun main() = runBlocking {
    launch { println("A") }
    println("B")
    launch { println("C") }
    println("D")
}
```

`B D A C`.

`runBlocking` runs an event loop on the main thread. Each `launch` schedules a coroutine on that loop and returns at once, so the body prints `B` and `D` without interruption. When the body finishes, `runBlocking` waits for its children; the loop runs them in the order they were scheduled, `A` then `C`.

The follow-up is often "how do you make A print first?" Options: `launch(start = CoroutineStart.UNDISPATCHED)`, `yield()` after the first launch, or `launch { }.join()`.

### Q2. What does this print, and how long does it take?

```kotlin
fun main() = runBlocking {
    val a = async { delay(100); println("a"); 1 }
    val b = async { delay(50); println("b"); 2 }
    println("start")
    println(a.await() + b.await())
}
```

`start`, `b`, `a`, `3`, in about 100 ms.

Both `async` blocks are scheduled; `start` prints first because the body has not suspended yet. `a.await()` suspends the body, both coroutines start and run their delays concurrently. `b` finishes at 50 ms, `a` at 100 ms. The awaits return in the order you call them, not the order of completion, but the prints inside the coroutines follow completion order.

### Q3. How long does this take?

```kotlin
fun main() = runBlocking {
    val time = measureTimeMillis {
        val x = async { delay(1_000); 1 }.await()
        val y = async { delay(1_000); 2 }.await()
        println(x + y)
    }
    println("took about $time ms")
}
```

About 2,000 ms, and it prints `3`.

Each `async` is awaited before the next one starts, so the two delays are sequential. To get about 1,000 ms, start both first:

```kotlin
val x = async { delay(1_000); 1 }
val y = async { delay(1_000); 2 }
println(x.await() + y.await())
```

In real code, if the second call does not depend on the first, this is the most common accidental performance bug in coroutine code: it looks parallel and is not.

### Q4. What does this print?

```kotlin
fun main() = runBlocking {
    println("1")
    launch(start = CoroutineStart.UNDISPATCHED) {
        println("2")
        yield()
        println("3")
    }
    println("4")
}
```

`1 2 4 3`.

`UNDISPATCHED` runs the new coroutine immediately in the current thread, up to its first suspension point. So `2` prints before `launch` returns. `yield()` suspends it and reschedules it on `runBlocking`'s loop. The body continues with `4`, finishes, and then the loop resumes the child, which prints `3`.

This is the same effect that `Dispatchers.Main.immediate` gives `viewModelScope` and `lifecycleScope` on the main thread, and it is useful when a collector must be subscribed before `launch` returns.

### Q5. What happens here?

```kotlin
fun main() {
    runBlocking {
        val answer = async(start = CoroutineStart.LAZY) {
            println("computing")
            42
        }
        println("before")
    }
    println("after")
}
```

It prints `before` and then hangs forever. `computing` and `after` never print.

A lazy coroutine does not start until something calls `start()`, `join()` or `await()`. Nothing does. But it is still a child of `runBlocking`'s job, and a parent cannot complete until all its children complete. The child sits in the "new" state forever, so `runBlocking` never returns.

Fixes: call `answer.await()` or `answer.start()`, or cancel it if it turns out not to be needed. The general lesson: lazy children are a structured concurrency obligation, not a free "maybe later".

### Q6. What does this print?

```kotlin
fun main() = runBlocking {
    launch(Dispatchers.Unconfined) {
        println("1 on ${Thread.currentThread().name}")
        delay(10)
        println("2 on ${Thread.currentThread().name}")
    }
    println("3")
}
```

```text
1 on main
3
2 on kotlinx.coroutines.DefaultExecutor
```

`Unconfined` starts the coroutine immediately in the caller's thread, so `1` prints on `main` before `launch` returns. `delay` suspends it and `3` prints. `Unconfined` is not a `Delay` implementation, so the delay is scheduled on the library's internal `DefaultExecutor` thread, and an unconfined coroutine resumes in whatever thread resumes it.

That is why `Unconfined` is unsuitable for app code: the thread after a suspension depends on who resumed you. It exists for cases where the thread genuinely does not matter, and for some library internals.

### Q7. In `Activity.onCreate`, what does this print?

```kotlin
override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    lifecycleScope.launch { println("A") }                    // Main.immediate
    println("B")
    Handler(Looper.getMainLooper()).post { println("C") }
    lifecycleScope.launch(Dispatchers.Main) { println("D") }
    println("E")
}
```

`A B E C D`.

`lifecycleScope` uses `Dispatchers.Main.immediate`. Because `onCreate` already runs on the main thread, no dispatch is needed and the coroutine body runs in place, printing `A` before `launch` returns. `B` prints. `C` is posted to the main `MessageQueue`. `Dispatchers.Main` (not immediate) always posts, so `D` is queued behind `C`. `E` prints. After `onCreate` returns, the looper processes `C` then `D`.

The caveat for completeness: `Dispatchers.Main` posts asynchronous messages, which can pass a sync barrier that the view system inserts while a frame is pending, so in rare frame-timing situations `D` could run before a synchronous `C`. In a plain `onCreate`, the answer is FIFO.

### Q8. What does this print?

```kotlin
fun main() = runBlocking {
    try {
        coroutineScope {
            launch { delay(100); println("A") }
            launch { delay(50); throw IllegalStateException("boom") }
        }
    } catch (e: IllegalStateException) {
        println("caught ${e.message}")
    }
    println("done")
}
```

`caught boom`, then `done`. `A` never prints.

At 50 ms the second child fails. Its parent is the `coroutineScope`, which cancels its other child (still in `delay`) and, once both are complete, rethrows the original exception to its caller. Because `coroutineScope` is a suspend function that throws, the surrounding `try`/`catch` works.

With `supervisorScope` instead, the failure would not cancel the sibling, `A` would print at 100 ms, and the exception would go to the uncaught exception handler because `launch` children of a supervisor are roots.

### Q9. What does this print?

```kotlin
fun main() = runBlocking {
    try {
        launch { throw RuntimeException("x") }
    } catch (e: Exception) {
        println("caught")
    }
    println("after")
}
```

It prints `after`, and then the program crashes with `RuntimeException: x` thrown out of `runBlocking`. `caught` never prints.

`launch` only schedules the child and returns, so the `try` block completes without an exception. `after` prints, the body finishes, and `runBlocking` runs the child, which throws. A failing `launch` child cancels its parent; `runBlocking` then completes with that exception and rethrows it to `main`.

To handle the error: put the `try`/`catch` inside the `launch`, wrap the children in `coroutineScope` and catch around it, or, for root coroutines in an app scope, install a `CoroutineExceptionHandler`.

### Q10. What does this print?

```kotlin
fun main() = runBlocking {
    supervisorScope {
        val deferred = async { throw IllegalStateException("x") }
        println("A")
    }
    println("B")
}
```

`A`, then `B`. No crash, and the exception is never reported anywhere.

Under `supervisorScope`, a failing child does not cancel the scope. An `async` keeps its exception inside the `Deferred` to be rethrown by `await()`, and `async` never hands its exception to a `CoroutineExceptionHandler`. Nobody calls `await()`, so the exception is silently dropped.

Replace `supervisorScope` with `coroutineScope` and the result changes: `A` prints (the child has not run yet), then the child fails, the scope fails, and the exception is thrown out of `runBlocking`. This is the reason to always await an `async` or use `launch` for fire-and-forget work.

### Q11. What happens here, on the JVM and on Android?

```kotlin
fun main() = runBlocking {
    val handler = CoroutineExceptionHandler { _, e -> println("handled: ${e.message}") }
    val scope = CoroutineScope(Job())
    val job = scope.launch {
        launch(handler) { throw IllegalStateException("boom") }
    }
    job.join()
    println("done")
}
```

`handled` never prints. On the JVM, the stack trace of `IllegalStateException: boom` is printed by the default uncaught exception handler of a `DefaultDispatcher-worker` thread, then `done` prints. On Android, the same uncaught exception crashes the app.

The handler is installed on a **child** coroutine. Children delegate failures to their parent, so the child's handler is never consulted. The parent `scope.launch` is the root, its context has no handler (the scope only has a `Job`, and the dispatcher defaults to `Dispatchers.Default`), so the exception goes to the thread's uncaught exception handler.

Fix: put the handler in the scope (`CoroutineScope(SupervisorJob() + handler)`) or on the root `launch`. Better still, handle expected errors with `try`/`catch` inside the coroutine and keep the handler as a last-resort logger.

### Q12. What does this print?

```kotlin
fun main() = runBlocking<Unit> {      // <Unit>: the last expression is a Job, and main must return Unit
    launch {
        withTimeout(50) { delay(100) }
        println("A")
    }
    launch {
        delay(200)
        println("B")
    }
}
```

Only `B`, after about 200 ms. No crash.

`withTimeout` throws `TimeoutCancellationException` after 50 ms. It is a subclass of `CancellationException`, so the first `launch` ends as **cancelled**, not failed. A cancelled child does not cancel its parent or siblings, and no handler is invoked. The second child prints `B`.

The contrast interviewers want: call `withTimeout(50) { delay(100) }` directly in `runBlocking`'s body (not in a child) and the exception is thrown out of `runBlocking` to `main`. Silent timeouts inside `launch` are a real production bug: the operation just stops, with no log. Use `withTimeoutOrNull` and handle `null`, or catch `TimeoutCancellationException` explicitly inside.

### Q13. What does this print?

```kotlin
fun main() = runBlocking {
    val job = launch(Dispatchers.Default) {
        var next = System.currentTimeMillis()
        var i = 0
        while (i < 5) {
            if (System.currentTimeMillis() >= next) {
                println("tick ${i++}")
                next += 100
            }
        }
    }
    delay(250)
    job.cancelAndJoin()
    println("cancelled")
}
```

`tick 0` to `tick 4`, then `cancelled`, after about 400 ms.

`cancel()` at 250 ms only marks the job as cancelling. The loop never suspends and never checks for cancellation, so it runs to completion. `cancelAndJoin()` waits for it, and only then prints `cancelled`.

Fix: check cancellation in the loop with `while (i < 5 && isActive)`, or call `ensureActive()` (throws) or `yield()` (throws and also lets others run). Then the output is `tick 0`, `tick 1`, `tick 2`, `cancelled`. CPU-bound loops in image processing, parsing and diffing are where this matters in apps.

### Q14. What does this print?

```kotlin
fun main() = runBlocking {
    val job = launch {
        try {
            delay(1_000)
        } finally {
            println("cleanup start")
            delay(100)
            println("cleanup end")
        }
    }
    delay(50)
    job.cancelAndJoin()
    println("done")
}
```

`cleanup start`, then `done`. `cleanup end` never prints.

Cancellation makes `delay(1_000)` throw `CancellationException`, so `finally` runs. But the coroutine is still cancelled, so the `delay(100)` inside `finally` throws immediately as well, skipping the last line. `job` completes as cancelled and `done` prints.

Fix: wrap suspending cleanup in `withContext(NonCancellable) { ... }`. Keep it short: `NonCancellable` code cannot be stopped, and a slow network call in it delays the parent's completion.

### Q15. What does this print?

```kotlin
fun main() = runBlocking {
    val job = launch {
        repeat(3) { i ->
            try {
                delay(100)
                println("work $i")
            } catch (e: Exception) {
                println("caught ${e::class.simpleName}")
            }
        }
        println("loop end")
    }
    delay(150)
    job.cancelAndJoin()
    println("done")
}
```

```text
work 0
caught JobCancellationException
caught JobCancellationException
loop end
done
```

At 100 ms the first iteration prints `work 0`. At 150 ms the job is cancelled while the second iteration is in `delay`, which throws `JobCancellationException` (the library's `CancellationException` subclass). The broad `catch (e: Exception)` swallows it. The loop continues: the third `delay` throws immediately because the job is still cancelled, and is swallowed again. `loop end` prints because nothing stops the code, and the job then completes as cancelled.

This is the "swallowed cancellation" bug. Here it only wastes a little work; in a `while (true)` loop it becomes a coroutine that never stops. Fix: rethrow `CancellationException` (`catch (e: CancellationException) { throw e }` before the general catch), or catch only the exception types you expect, such as `IOException`.

### Q16. What does this print?

```kotlin
fun main() = runBlocking {
    val result = withTimeoutOrNull(100) {
        repeat(5) {
            println("i=$it")
            delay(40)
        }
        "done"
    }
    println(result)
}
```

`i=0`, `i=1`, `i=2`, `null`.

Iterations start at 0, 40 and 80 ms. The third `delay(40)` would end at 120 ms, but the timeout fires at 100 ms, cancelling the block. `withTimeoutOrNull` converts its own timeout into `null` instead of throwing.

Follow-up: the timeout covers the whole block, not each step. For per-attempt and overall limits, nest a `withTimeout` per attempt inside an overall `withTimeoutOrNull`.

### Q17. What does this print?

```kotlin
val numbers = flow {
    println("start")
    emit(1)
    emit(2)
}

fun main() = runBlocking {
    numbers.collect { println("a$it") }
    numbers.collect { println("b$it") }
}
```

`start a1 a2 start b1 b2`.

A cold flow is a function, not a value: each `collect` runs the producer again from the top in the collector's coroutine. Each `emit` calls the collector's lambda directly, so values are processed one at a time, in order. To run the producer once and share it, convert it with `shareIn` or `stateIn` in a scope.

### Q18. What do these two print?

```kotlin
fun main() = runBlocking {
    flowOf(1, 2, 3)
        .onEach { println("emit $it") }
        .collect { println("collect $it") }

    println("---")

    flowOf(1, 2, 3)
        .onEach { println("emit $it") }
        .buffer()
        .collect { println("collect $it") }
}
```

```text
emit 1
collect 1
emit 2
collect 2
emit 3
collect 3
---
emit 1
emit 2
emit 3
collect 1
collect 2
collect 3
```

Without a buffer, the flow is sequential: each `emit` waits for `collect` to finish before the next value is produced.

`buffer()` splits the chain into two coroutines connected by a channel. On `runBlocking`'s single thread, the collector starts receiving and suspends; the producer then runs, sends `1` (handing it to the waiting collector, which is scheduled but cannot run yet), and keeps going because the buffer has room for `2` and `3`. Only when the producer finishes does the collector run. On a multi-threaded dispatcher the lines can interleave; the guarantee is only that each value's `emit` precedes its `collect` and that order is preserved.

### Q19. What does this print?

```kotlin
fun main() = runBlocking {
    val state = MutableStateFlow(0)
    launch { state.collect { println("got $it") } }
    state.value = 1
    state.value = 2
    state.value = 3
    delay(10)
    state.value = 3
    delay(10)
    coroutineContext.cancelChildren()
}
```

`got 3`, once.

The collector is only scheduled when the three assignments run, so it starts after `delay(10)` suspends the body and sees the current value, `3`. Values `0`, `1` and `2` were never observed by anyone: `StateFlow` holds state, not a history. Setting `3` again is ignored because `StateFlow` compares with `equals` and skips equal values. `cancelChildren()` stops the collector, which would otherwise keep `runBlocking` alive forever.

The production version of this puzzle is "why did my UI not show the loading state?": the ViewModel set `Loading` and then `Success` without suspending in between, and a collector that has to be dispatched first (or Compose, which reads state once per frame) only ever saw `Success`.

### Q20. What does this print?

```kotlin
fun main() = runBlocking {
    val events = MutableSharedFlow<Int>()
    launch { events.collect { println("got $it") } }
    events.emit(1)
    yield()
    events.emit(2)
    delay(10)
    coroutineContext.cancelChildren()
}
```

`got 2` only.

When `emit(1)` runs, the collector has been scheduled but has not subscribed yet. A `MutableSharedFlow` with no replay and no subscribers drops the value immediately, and `emit` returns without suspending. `yield()` lets the collector run and subscribe. Now `emit(2)` has a subscriber; with no buffer, it suspends until the subscriber takes the value, which prints `got 2`.

This is why a ViewModel sending one-off events through a no-replay `SharedFlow` can lose them when no collector is active (for example during a configuration change). A `Channel` buffers events until someone receives them, which is the usual answer for one-off effects.

### Q21. What does this print?

```kotlin
fun main() = runBlocking {
    flow {
        emit(1)
        delay(50)
        emit(2)
    }.collectLatest { value ->
        println("start $value")
        delay(100)
        println("end $value")
    }
}
```

`start 1`, `start 2`, `end 2`.

`collectLatest` runs the block for each value in a child coroutine and cancels the running block when a newer value arrives. Value `1` starts at 0 ms. At 50 ms value `2` arrives while `1` is still in `delay(100)`, so block `1` is cancelled and `end 1` never prints. Block `2` runs to completion at 150 ms.

This is the semantics you want for "render the latest search results" and the wrong semantics for "save every edit": a save would be cancelled by the next keystroke.

### Q22. What happens here?

```kotlin
fun main() = runBlocking {
    flow {
        emit(1)
        emit(2)
    }
        .catch { println("caught $it") }
        .collect { value ->
            check(value < 2) { "bad $value" }
            println("got $value")
        }
}
```

It prints `got 1`, then the program fails with `IllegalStateException: bad 2`. `caught` never prints.

`catch` only handles exceptions thrown **upstream** of it. The exception here is thrown in the terminal `collect`, which is downstream. Exception transparency forbids `catch` from swallowing it: the exception travels up through `emit` in the producer and out of `collect`, and `runBlocking` rethrows it.

To handle errors from collector logic, move the logic into `onEach` before `catch` and call `collect()` with no lambda, or use `try`/`catch` inside the collector.

## Problem solving

### Problem 1: Debounced search

Build the search screen's ViewModel. Requirements: wait until the user stops typing for 300 ms, ignore queries shorter than two characters, never show results for an older query after a newer one, show a loading state, keep the stream alive after a failed request, and stop work when nobody is watching.

#### Solution

```kotlin
sealed interface SearchState {
    data object Idle : SearchState
    data class Loading(val query: String) : SearchState
    data class Results(val query: String, val items: List<Hit>) : SearchState
    data class Error(val query: String) : SearchState
}

@OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
class SearchViewModel(private val repo: SearchRepository) : ViewModel() {

    private val query = MutableStateFlow("")

    val state: StateFlow<SearchState> = query
        .map { it.trim() }
        .debounce { q -> if (q.isEmpty()) 0L else 300L }      // clearing the field reacts at once
        .distinctUntilChanged()                               // "kotlin " then "kotlin" is one search
        .flatMapLatest { q ->
            if (q.length < 2) flowOf<SearchState>(SearchState.Idle)
            else flow<SearchState> {                          // explicit type: Loading, Results or Error
                emit(SearchState.Loading(q))
                val next = try {
                    SearchState.Results(q, repo.search(q))    // cancelled if a newer query arrives
                } catch (e: IOException) {
                    SearchState.Error(q)                      // per query: the outer stream survives
                } catch (e: HttpException) {
                    SearchState.Error(q)                      // non-2xx, for example a 500
                }
                emit(next)
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SearchState.Idle)

    fun onQueryChanged(text: String) { query.value = text }
}
```

How each requirement is met:

- **Debounce**: `debounce` waits until no new value has arrived for 300 ms. The lambda form gives an empty query zero delay so clearing the field resets instantly.
- **No stale results**: `flatMapLatest` cancels the previous inner flow when a new query arrives. Because Retrofit's suspend call is cancellable, the old HTTP request is cancelled at the socket, not just ignored. This is the Flow equivalent of Rx `switchMap`.
- **Errors do not kill the stream**: the `try` is inside the inner flow. A `catch` on the outer chain would end the whole flow at the first failure and search would stop working.
- **Stops when unobserved**: `WhileSubscribed(5_000)` with `collectAsStateWithLifecycle` in the UI.

A virtual-time test proves the timing:

```kotlin
// mainRule is the MainDispatcherRule from the Coroutines on Android topic. Do not call resetMain()
// inside the test body: background collectors are cancelled after it and still need Main.
@Test
fun onlyLatestQueryIsSearched() = runTest(mainRule.dispatcher) {
    val repo = FakeSearchRepository(latency = 500.milliseconds)
    val vm = SearchViewModel(repo)
    backgroundScope.launch { vm.state.collect {} }

    vm.onQueryChanged("ko");      advanceTimeBy(350)    // search "ko" starts at 300
    vm.onQueryChanged("kotlin");  advanceUntilIdle()    // "ko" cancelled mid-flight

    assertEquals(listOf("ko", "kotlin"), repo.started)
    assertEquals(listOf("kotlin"), repo.completed)
    assertEquals("kotlin", (vm.state.value as SearchState.Results).query)
}
```

Follow-ups interviewers ask: why not `collectLatest` in the UI instead (business logic belongs in the ViewModel and must survive rotation); how to add a local cache (check it before the network inside the inner flow and emit cached results first); and how to cancel immediately when the query becomes too short (the `q.length < 2` branch emits `Idle`, and `flatMapLatest` has already cancelled the running search).

### Problem 2: Retry with exponential backoff and jitter

Write a reusable `retry` helper for suspend calls. It must retry only transient failures, wait with exponential backoff plus jitter, cap the delay, respect cancellation, and be testable without real waiting. Then show the Flow version.

#### Solution

```kotlin
import kotlin.math.pow
import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

class RetryPolicy(
    val maxAttempts: Int = 4,
    val initialDelay: Duration = 500.milliseconds,
    val maxDelay: Duration = 10.seconds,
    val factor: Double = 2.0,
    val jitter: Double = 0.5,                          // up to 50 percent shorter, so never above maxDelay
    val random: Random = Random.Default,
    val retryOn: (Throwable) -> Boolean = { it is IOException },
) {
    init { require(maxAttempts >= 1 && jitter in 0.0..1.0) }

    fun delayFor(attempt: Int): Duration {             // attempt 0 = first retry
        val base = (initialDelay * factor.pow(attempt)).coerceAtMost(maxDelay)
        return base * (1.0 - jitter * random.nextDouble())
    }
}

suspend fun <T> retrying(policy: RetryPolicy = RetryPolicy(), block: suspend (attempt: Int) -> T): T {
    var attempt = 0
    while (true) {
        try {
            return block(attempt)
        } catch (e: CancellationException) {
            throw e                                    // never retry cancellation
        } catch (e: Throwable) {
            if (attempt + 1 >= policy.maxAttempts || !policy.retryOn(e)) throw e
        }
        delay(policy.delayFor(attempt))                // cancellable wait
        attempt++
    }
}

// Usage: retry network errors and 5xx, never 4xx.
suspend fun loadFeed(api: FeedApi): Feed = retrying(
    RetryPolicy(retryOn = { it is IOException || (it is HttpException && it.code() >= 500) }),
) { api.feed() }
```

```kotlin
// Flow version: restart the upstream after a transient failure.
fun <T> Flow<T>.retryWithBackoff(policy: RetryPolicy = RetryPolicy()): Flow<T> =
    retryWhen { cause, attempt ->
        val retry = attempt + 1 < policy.maxAttempts && policy.retryOn(cause)
        if (retry) delay(policy.delayFor(attempt.toInt()))
        retry
    }
```

Points to make out loud:

- **Only transient, only idempotent.** Network errors, timeouts and 5xx are candidates; 4xx are not (the request is wrong). A POST that creates something needs an idempotency key before it may be retried.
- **Jitter** spreads retries so clients that failed together do not retry together. Without it, a backend recovering from an outage receives synchronised waves.
- **Honour the server.** If a 429 or 503 carries `Retry-After`, wait at least that long; a `retryOn` that returns a suggested delay is a natural extension.
- **Cap the total.** Bound attempts and the maximum delay, and wrap the whole call in `withTimeout` if the user is waiting on screen.
- **Cancellation**: the `CancellationException` branch and the cancellable `delay` mean leaving the screen stops retries at once. A coroutine `withTimeout` inside `block` also throws a `CancellationException`, so it is not retried; OkHttp's own timeouts are `IOException`s and are.
- **Testability**: inject a seeded `Random` (or `jitter = 0.0`) and run under `runTest`, where the delays cost no real time; assert the exact virtual times of each attempt.

Retry belongs at one layer. If OkHttp already retries connection failures and the repository retries again and the ViewModel retries again, one tap can become dozens of requests.

### Problem 3: Timeout race and stale-while-revalidate

An article screen must show something quickly. Requirements: if the network answers within 300 ms, show fresh data only; otherwise show the cached copy (if any) at once and replace it when the network answers; give up on the network after 10 seconds, keeping the cached copy on screen.

#### Solution

```kotlin
sealed interface ArticleUi {
    data class Cached(val article: Article) : ArticleUi
    data class Fresh(val article: Article) : ArticleUi
    data object Unavailable : ArticleUi
}

@OptIn(ExperimentalCoroutinesApi::class)
fun ArticleRepository.article(id: String): Flow<ArticleUi> = channelFlow {
    val network = async {
        withTimeoutOrNull(10_000) {
            runCatchingNonCancellation { api.article(id) }.getOrNull()
        }
    }

    // Race the network against a 300 ms timer.
    val early: Article? = select<Article?> {
        network.onAwait { it }
        onTimeout(300) { null }
    }
    if (early != null) {
        cache.put(id, early)
        send(ArticleUi.Fresh(early))
        return@channelFlow
    }

    val cached = cache.get(id)
    if (cached != null) send(ArticleUi.Cached(cached))

    val fresh = network.await()                        // keeps waiting, up to the 10 s cap
    when {
        fresh != null -> { cache.put(id, fresh); send(ArticleUi.Fresh(fresh)) }
        cached == null -> send(ArticleUi.Unavailable)
        // else: keep showing the cached copy, perhaps with a "could not refresh" hint
    }
}

suspend inline fun <T> runCatchingNonCancellation(block: () -> T): Result<T> =
    try { Result.success(block()) } catch (e: CancellationException) { throw e } catch (e: Exception) { Result.failure(e) }
```

Why it is built this way:

- **`select` with `onAwait` and `onTimeout`** expresses "whichever comes first" without cancelling the network call when the timer wins. A plain `withTimeoutOrNull(300) { network.await() }` also works and would not cancel `network` either (it only cancels the await), but `select` makes the race explicit and extends naturally to more branches. `onTimeout` is marked experimental.
- **The network call is wrapped** so that a failure becomes `null` instead of failing the `select` and the whole flow; the cache can still be shown.
- **`channelFlow`** because values are sent from a coroutine that runs concurrently with an `async` child; the `async` is structured inside the flow, so if the collector goes away, the network request is cancelled.
- **Two timeouts with different meanings**: 300 ms is a UX budget for "fresh is fast enough", 10 s is a give-up limit.

The general "first of several sources" race (first successful mirror wins, losers cancelled) is in the Builders and Structured Concurrency topic; the difference here is that the loser is not cancelled, because its result is still wanted.

### Problem 4: Parallel requests with partial failure

A home screen loads a feed (required), a banner and recommendations (both optional; recommendations are slow and get two seconds). Load everything in parallel. If the feed fails, the screen fails. If an optional section fails or times out, show the rest. Cancelling the screen cancels all requests.

#### Solution

```kotlin
data class Home(val feed: Feed, val banner: Banner?, val recommendations: List<Item>?)

class HomeRepository(private val api: HomeApi, private val log: (String, Throwable) -> Unit) {

    suspend fun loadHome(): Home = supervisorScope {
        val feed = async { api.feed() }
        val banner = async { api.banner() }
        val recs = async { withTimeout(2_000) { api.recommendations() } }

        Home(
            feed = feed.await(),                                   // required: failure propagates
            banner = banner.awaitOrNull { log("banner", it) },
            recommendations = recs.awaitOrNull { log("recommendations", it) },
        )
    }
}

/** Await, turning the child's failure or timeout into null, but never hiding *our* cancellation. */
suspend fun <T> Deferred<T>.awaitOrNull(onError: (Throwable) -> Unit = {}): T? =
    try {
        await()
    } catch (e: CancellationException) {
        currentCoroutineContext().ensureActive()   // if the caller is cancelled, rethrow
        onError(e)                                 // otherwise the child was cancelled, e.g. timed out
        null
    } catch (e: Exception) {
        onError(e)
        null
    }
```

The decisions to explain:

- **`supervisorScope`, not `coroutineScope`.** In `coroutineScope`, a failing banner request would cancel the feed request too. Under supervision, children fail independently and each `await()` reports its own outcome.
- **Required failure still fails fast.** If `feed.await()` throws, the block throws, `supervisorScope` cancels the other children and rethrows to the caller.
- **The timeout subtlety.** `withTimeout` inside `async` throws `TimeoutCancellationException`, so that `Deferred` completes as *cancelled*, and `await()` throws a `CancellationException`. A naive `catch (e: CancellationException) { throw e }` would then abort the whole load because of a slow optional section. `ensureActive()` distinguishes the two cases: if the caller's own job is still active, the cancellation came from the child, and null is correct.
- **Order and latency.** Total time is the slowest request, not the sum. Recommendations can add at most two seconds; the banner is bounded only by the HTTP client's timeouts, so give it its own limit too if it can be slow.

For a screen that should render sections as they arrive rather than all at once, launch one coroutine per section in `viewModelScope` and write each into its slot of the UI state with `update {}`. The Exception Handling topic has that variant.

### Problem 5: Single-flight, caching an in-flight request

Three screens and a background sync call `userRepository.user(id)` at the same moment. Make concurrent calls for the same key share one network request. A caller that is cancelled must not cancel the request for the others. Once the request completes, the next call starts a fresh one.

#### Solution

```kotlin
class SingleFlight<K : Any, V>(private val scope: CoroutineScope) {
    private val mutex = Mutex()
    private val inFlight = HashMap<K, Deferred<V>>()

    suspend fun run(key: K, block: suspend () -> V): V {
        val deferred = mutex.withLock {
            inFlight[key] ?: scope.async(start = CoroutineStart.LAZY) {
                try {
                    block()
                } finally {
                    withContext(NonCancellable) {
                        mutex.withLock { inFlight.remove(key) }
                    }
                }
            }.also { created ->
                inFlight[key] = created
                created.start()
            }
        }
        return deferred.await()          // cancelling this caller cancels only its own await
    }
}

class UserRepository(
    private val api: UserApi,
    @ApplicationScope appScope: CoroutineScope,
) {
    private val flights = SingleFlight<String, User>(appScope)
    suspend fun user(id: String): User = flights.run(id) { api.user(id) }
}
```

How it behaves: the first caller finds no entry, creates the `Deferred` and registers it under the mutex; the others, arriving while it is in flight, find the entry and await the same `Deferred`. The `finally` removes the entry when the request completes, fails or is cancelled, so the next call after completion starts fresh. Errors are shared: all current waiters see the same exception, and the next call retries.

Design points interviewers follow up on:

- **Why an application scope**: the request belongs to nobody in particular. If it ran in the first caller's `viewModelScope`, closing that screen would cancel it for everyone else.
- **Cost of that choice**: if every caller goes away, the request still completes. For expensive operations, add reference counting (cancel the `Deferred` when the last waiter is cancelled) or accept the waste for cheap calls.
- **The lock covers bookkeeping only**: the network call runs outside it, so different keys never wait for each other.
- **Lazy start** guarantees the entry is registered before the block can run and remove it; here the block's own `withLock` would wait anyway, but the ordering is then obvious from the code.
- **Variants**: with a TTL cache on top, this becomes the `SuspendingCache` from the Shared Mutable State topic; with "compare against the rejected token" logic it becomes the single-flight token refresh from the same topic.

```kotlin
@Test
fun concurrentCallsShareOneRequest() = runTest {
    val api = FakeUserApi(latency = 1.seconds)
    val repo = UserRepository(api, backgroundScope)

    val calls = List(3) { async { repo.user("42") } }
    advanceTimeBy(500)
    calls[0].cancel()                       // one caller leaves
    advanceUntilIdle()

    assertEquals(1, api.requests)
    assertTrue(calls[0].isCancelled)
    assertEquals("42", calls[1].await().id)
    assertEquals("42", calls[2].await().id)
}
```

### Problem 6: Rate limiting

A partner API allows 5 requests per second with bursts of up to 5. Write a suspending rate limiter that callers use before each request. Then explain how it differs from limiting concurrency, and how you would throttle a button.

#### Solution

A token bucket: up to `capacity` tokens, refilled continuously at `capacity` per `period`. Each request takes one token; with none left, the caller suspends until one refills.

```kotlin
import kotlin.time.ComparableTimeMark
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource

class TokenBucket(
    private val capacity: Int,
    period: Duration = 1.seconds,
    private val timeSource: TimeSource.WithComparableMarks = TimeSource.Monotonic,
) {
    private val refillInterval: Duration = period / capacity     // time to earn one token
    private val mutex = Mutex()
    private var tokens: Double = capacity.toDouble()
    private var lastRefill: ComparableTimeMark = timeSource.markNow()

    suspend fun acquire() {
        while (true) {
            val wait = mutex.withLock {
                refill()
                if (tokens >= 1.0) {
                    tokens -= 1.0
                    return                                       // got a token
                }
                refillInterval * (1.0 - tokens)                  // time until the next whole token
            }
            delay(wait)                                          // outside the lock, cancellable
        }
    }

    private fun refill() {
        val now = timeSource.markNow()
        val earned = (now - lastRefill) / refillInterval
        tokens = (tokens + earned).coerceAtMost(capacity.toDouble())
        lastRefill = now
    }
}

class PartnerClient(private val api: PartnerApi, private val limiter: TokenBucket) {
    suspend fun quote(sku: String): Quote {
        limiter.acquire()
        return api.quote(sku)
    }
}
```

Why it is shaped like this:

- **The lock never covers `delay`.** Waiting callers sleep outside the mutex, so `acquire` costs a short critical section per attempt.
- **Fractional tokens** make the refill continuous rather than stepped, so the long-run rate is exact. A full bucket still allows a burst plus a second's refill, up to 10 calls in the first second here; if the partner counts calls in a strict one-second window, use a smaller capacity or a sliding-window log.
- **Injected `TimeSource`**: in tests, pass `testScheduler.timeSource`; `delay` and time then both follow the virtual clock.
- **Fairness**: `Mutex` is FIFO, but a caller that wakes from `delay` competes again with newcomers, so ordering under heavy contention is approximately, not strictly, first come first served. For strict ordering, queue requests through a `Channel` served by one coroutine that releases them at the allowed rate.

```kotlin
@Test
fun allowsBurstThenFiveAPerSecond() = runTest {
    val bucket = TokenBucket(capacity = 5, timeSource = testScheduler.timeSource)
    val times = mutableListOf<Long>()
    repeat(10) { bucket.acquire(); times += currentTime }
    assertEquals(listOf(0L, 0, 0, 0, 0, 200, 400, 600, 800, 1000), times)
}
```

**Rate versus concurrency.** A `Semaphore(5)` limits how many requests are in flight at once; it says nothing about how many start per second (fast responses free permits immediately). A token bucket limits starts per unit of time and says nothing about overlap. A partner contract may need both.

**Throttling a button** is a UI-side variant: take the first click and ignore the rest for a window. Flow has no built-in `throttleFirst`, but it is a few lines:

```kotlin
fun <T> Flow<T>.throttleFirst(window: Duration, timeSource: TimeSource.WithComparableMarks = TimeSource.Monotonic): Flow<T> =
    flow {
        var last: ComparableTimeMark? = null
        collect { value ->
            val now = timeSource.markNow()
            if (last == null || now - last!! >= window) {
                last = now
                emit(value)
            }
        }
    }
```

For a "Pay" button, the stronger fix is state: disable the button while `submitting` is true and guard the ViewModel function, so even two programmatic calls cannot start two payments.

### Problem 7: Polling with cancellation

An order-tracking screen shows the order status. There is no push channel. Poll every 5 seconds while the screen is visible, back off on errors up to one minute, stop polling when the order reaches a terminal state, and stop entirely within a few seconds of the user leaving.

#### Solution

```kotlin
data class OrderStatus(val state: State, val eta: Duration?) {
    enum class State { PLACED, PREPARING, ON_THE_WAY, DELIVERED, CANCELLED }
    val isTerminal get() = state == State.DELIVERED || state == State.CANCELLED
}

sealed interface Tracking {
    data object Loading : Tracking
    data class Live(val status: OrderStatus, val stale: Boolean = false) : Tracking
}

class OrderRepository(private val api: OrderApi) {

    fun track(
        orderId: String,
        interval: Duration = 5.seconds,
        maxBackoff: Duration = 1.minutes,
    ): Flow<Result<OrderStatus>> = flow {
        var wait = interval
        while (true) {
            val result = try {
                Result.success(api.status(orderId))
            } catch (e: IOException) {
                Result.failure(e)
            } catch (e: HttpException) {                         // a 5xx is a failed poll, not a crash
                Result.failure(e)
            }
            emit(result)

            val status = result.getOrNull()
            if (status?.isTerminal == true) return@flow          // completes the flow: polling ends

            wait = if (result.isSuccess) interval else (wait * 2).coerceAtMost(maxBackoff)
            delay(wait)                                          // cancellation point between polls
        }
    }
}

class TrackingViewModel(repo: OrderRepository, orderId: String) : ViewModel() {
    private var last: Tracking = Tracking.Loading      // survives upstream restarts; main thread only

    val tracking: StateFlow<Tracking> = repo.track(orderId)
        .map<Result<OrderStatus>, Tracking> { result ->
            result.fold(
                onSuccess = { Tracking.Live(it) },
                onFailure = { (last as? Tracking.Live)?.copy(stale = true) ?: last },
            )
        }
        .onEach { last = it }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), Tracking.Loading)
}
```

How the requirements are met:

- **Only while visible**: the flow is cold and shared with `WhileSubscribed(5_000)`; the UI collects with `collectAsStateWithLifecycle`. Five seconds after the screen stops, the upstream is cancelled during `delay` or during the request (Retrofit cancels the HTTP call). Returning to the screen restarts polling immediately, and the last status is still shown from the `StateFlow`. This is why the code does not use `scan(Loading)`: `scan` emits its initial value on every restart, which would replace the last status with a spinner.
- **Backoff on errors**: failures double the wait up to one minute; a success resets it. Errors are values (`Result`), so one failed poll does not end the flow, and the UI marks the last good status as stale instead of replacing it with an error.
- **Terminal state**: returning from the `flow` block completes it; `stateIn` keeps the final value. Coming back to the screen later polls once more and completes again.
- **No overlapping polls**: the loop is sequential, so a slow response delays the next poll instead of stacking requests, which a `Timer`-style fixed schedule would do.

```kotlin
@Test
fun stopsAfterDelivered() = runTest {
    val api = FakeOrderApi(sequence = listOf(PREPARING, ON_THE_WAY, DELIVERED))
    val statuses = OrderRepository(api).track("o1").toList()   // completes on its own
    assertEquals(3, statuses.size)
    assertEquals(10_000L, currentTime)                           // two 5 s waits, virtual time
}
```

Follow-ups: prefer push (FCM data messages or a WebSocket) and keep polling as the fallback; align the interval with what the server can bear across all clients and consider server-provided hints ("next poll in N seconds"); and if tracking must continue in the background (a delivery the user is waiting for), that is a foreground service or a Live Update notification problem, not a ViewModel one.

## Recap

- In `runBlocking`, `launch` and `async` only schedule; the caller runs on until it suspends. `UNDISPATCHED`, `Unconfined` and `Main.immediate` on main start in place.
- `async { }.await()` back to back is sequential. Start first, await later. A never-started `LAZY` child hangs its parent.
- Cancellation is cooperative and travels as `CancellationException`: tight loops need `isActive` or `ensureActive()`, suspending cleanup needs `NonCancellable`, broad `catch` blocks must rethrow it.
- `withTimeout` inside `launch` ends the coroutine silently as cancelled; prefer `withTimeoutOrNull` with explicit handling.
- Exceptions: `coroutineScope` rethrows to the caller, `try` around `launch` catches nothing, unawaited `async` under supervision loses its error, handlers work only on root coroutines.
- Flows: cold flows rerun per collector, sequential by default; `buffer` and `collectLatest` add concurrency; `StateFlow` conflates and drops equal values; no-replay `SharedFlow` drops values with no subscriber; `catch` sees upstream only.
- Patterns: debounce plus `flatMapLatest` for search; retry only transient, idempotent work with capped exponential backoff and jitter; `select` with `onTimeout` for races; `supervisorScope` plus a careful `awaitOrNull` for partial failure; single-flight in an application scope; token bucket for rate, `Semaphore` for concurrency; polling as a cold flow shared with `WhileSubscribed`.
- Every timing pattern takes time through `delay` or an injected `TimeSource`, so `runTest` can verify it in virtual time.
