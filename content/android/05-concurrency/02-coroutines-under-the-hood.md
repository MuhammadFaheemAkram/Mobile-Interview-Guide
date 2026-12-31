---
title: Coroutines Under the Hood
summary: What the compiler does with suspend, continuation-passing style, the generated state machine, Continuation and resumeWith, suspendCoroutine versus suspendCancellableCoroutine, intrinsics, the cost of coroutines versus threads, coroutine context and debugging.
level: advanced
tags: [android, kotlin, coroutines, continuation, state-machine, suspend, coroutine-context, debugging]
checked: 2026-12-23
---

## Overview

A `suspend` function is an ordinary function that the Kotlin compiler rewrites so it can **pause in the middle and continue later without holding a thread**. There is no magic thread, no green-thread runtime and no special VM support on Android: ART sees plain classes with an extra parameter and a `switch` on an integer.

Two layers make coroutines work:

| Layer | Lives in | Provides |
| --- | --- | --- |
| Language and standard library | Kotlin compiler, `kotlin.coroutines` | The `suspend` modifier, continuation-passing style, the state machine, `Continuation`, `CoroutineContext`, `ContinuationInterceptor`, `suspendCoroutine`, `startCoroutine`, intrinsics, `sequence {}` |
| Library | `kotlinx.coroutines` | `Job`, scopes, `launch`/`async`, dispatchers, cancellation, `suspendCancellableCoroutine`, `delay`, Flow, channels, `Mutex`, test utilities |

Interviewers ask about the internals because they explain behaviour that otherwise looks arbitrary: why a suspend function can still block the main thread, why a callback that fires twice crashes, why a stack trace after `withContext` is missing your frames, why "variable was optimised out" appears in the debugger, and why 100,000 coroutines are fine while 100,000 threads are not. A senior candidate can sketch the generated state machine on a whiteboard and explain where the continuation goes when a function suspends.

## How it works under the hood

### Continuation-passing style

The compiler transforms every suspend function by adding a hidden last parameter, the **continuation**, and changing the return type to `Any?`:

```kotlin
// What you write
suspend fun loadUser(id: String): User

// What the JVM sees (decompiled to Kotlin-like syntax)
fun loadUser(id: String, completion: Continuation<User>): Any?
```

The continuation is "the rest of the computation": an object that knows how to continue the caller once `loadUser` has a result. The `Any?` return carries one of two things:

- the actual result (`User`), when the function completed without suspending, or
- the special marker `COROUTINE_SUSPENDED` (from `kotlin.coroutines.intrinsics`), meaning "I have stored the continuation somewhere; someone will call `resumeWith` on it later".

This is **continuation-passing style (CPS)**. The important consequence: when a function suspends, it does not block; it **returns**. The marker propagates up through every suspend caller, each returning `COROUTINE_SUSPENDED`, until the call stack unwinds back to whatever started the coroutine (a dispatcher's worker loop or the main Looper), and the thread is free to do other work.

From Java, a suspend function is visible exactly like this: `Object loadUser(String id, Continuation<? super User> $completion)`. That is why calling suspend functions from Java is awkward (the Java section covers interop).

### The `Continuation` interface

```kotlin
public interface Continuation<in T> {
    public val context: CoroutineContext
    public fun resumeWith(result: Result<T>)
}
```

Everything else is built on these two members. `resume(value)` and `resumeWithException(e)` are extension functions that wrap the value in `Result`. The `context` carries the coroutine's `Job`, dispatcher and other elements, and travels with the continuation, which is how a resumed coroutine knows which thread to continue on and whether it was cancelled.

### The state machine

A suspend function with suspension points compiles into a **state machine**. Take:

```kotlin
suspend fun loadProfile(id: String): Profile {
    val user = api.user(id)                       // suspension point 1
    val avatar = images.load(user.avatarUrl)      // suspension point 2
    return Profile(user, avatar)
}
```

The compiler generates a continuation class for this function (named something like `ProfileRepository$loadProfile$1`, a subclass of `ContinuationImpl`) and rewrites the body. Decompiled and simplified:

```java
// Decompiled and simplified. Real output has more bookkeeping.
final class LoadProfileContinuation extends ContinuationImpl {
    Object result;      // value passed to resumeWith
    int label;          // which suspension point we are at
    Object L$0;         // spilled local: this repository
    Object L$1;         // spilled local: user

    LoadProfileContinuation(Continuation<?> completion) { super(completion); }

    @Override
    public Object invokeSuspend(Object result) {
        this.result = result;
        this.label |= Integer.MIN_VALUE;          // mark "this is a resume, not a fresh call"
        return ((ProfileRepository) L$0).loadProfile(null, this);
    }
}

public Object loadProfile(String id, Continuation<? super Profile> completion) {
    LoadProfileContinuation c;
    if (completion instanceof LoadProfileContinuation
            && (((LoadProfileContinuation) completion).label & Integer.MIN_VALUE) != 0) {
        c = (LoadProfileContinuation) completion;  // resuming: reuse our own state
        c.label -= Integer.MIN_VALUE;
    } else {
        c = new LoadProfileContinuation(completion); // first call: allocate state, remember caller
    }
    Object result = c.result;
    Object suspended = IntrinsicsKt.getCOROUTINE_SUSPENDED();
    User user;
    switch (c.label) {
        case 0:
            ResultKt.throwOnFailure(result);
            c.L$0 = this;
            c.label = 1;
            result = api.user(id, c);             // pass OUR continuation down
            if (result == suspended) return suspended;
            // fall through: api.user returned immediately
        case 1:
            ResultKt.throwOnFailure(result);       // rethrow if resumed with an exception
            user = (User) result;
            c.L$0 = this;
            c.L$1 = user;                          // spill: user is needed after the next suspension
            c.label = 2;
            result = images.load(user.getAvatarUrl(), c);
            if (result == suspended) return suspended;
        case 2:
            ResultKt.throwOnFailure(result);
            user = (User) c.L$1;                   // restore spilled local
            return new Profile(user, (Bitmap) result);
        default:
            throw new IllegalStateException("call to 'resume' before 'invoke' with coroutine");
    }
}
```

What to take from it:

- **`label`** records where to continue. Each suspension point is a `case`.
- **Spilling**: locals that are live across a suspension point are saved into fields (`L$0`, `L$1` for objects, `I$0` for ints, and so on) and restored after resumption. Locals not needed later are not spilled.
- **One continuation object per call** of a suspending function, allocated on the first entry and reused for all its suspension points. That is the main allocation cost of a suspend call.
- **`completion`** points to the caller's continuation. The chain of `completion` references is the coroutine's "stack", but it lives on the heap.
- **Exceptions** arrive as a failed `Result`; `throwOnFailure` rethrows them at the right point, so your `try`/`catch` around a suspend call works as if the call were synchronous.
- **The sign bit trick** distinguishes "being resumed" from "being called recursively with the same continuation type".
- **Fast path**: if `api.user` returns a value instead of `COROUTINE_SUSPENDED` (for example from a cache), execution falls straight through to the next state with no dispatch at all.

The compiler also adds `@DebugMetadata` to the class (source file, line numbers per label, names of spilled variables), which debuggers and the coroutine debug probes use to reconstruct a readable stack.

### Optimisations the compiler applies

- **No suspension points, no state machine**: a `suspend` function that calls no other suspend function compiles to a normal function with an unused continuation parameter.
- **Tail calls**: if the only suspend call is the last expression (`suspend fun a() = b()`), the compiler passes the caller's continuation straight to `b` and does not allocate a state machine for `a`.
- **Inline functions**: suspend lambdas passed to `inline` functions are inlined into the caller's state machine. That is why `withLock { }`, `repeat {}` with suspend calls, and `forEach` over collections with suspend calls do not allocate a lambda each time.
- **Suspend lambdas** (`suspend () -> T`) compile to a subclass of `SuspendLambda`, which is both the function object and its own continuation.

### Resuming: `BaseContinuationImpl.resumeWith`

When something calls `continuation.resumeWith(result)` on a generated continuation, `BaseContinuationImpl.resumeWith` runs a loop: it calls `invokeSuspend(result)` for the current frame; if that returns a value (not suspended), it passes the value to `completion` (the caller's frame) and continues the loop with it, until a frame suspends again or the top-level completion (the coroutine itself) is reached.

The loop, rather than recursion, keeps the thread's stack shallow: resuming a coroutine that is twenty suspend frames deep does not push twenty Java frames at once.

### Where does a coroutine resume? Interception

A raw continuation resumes on whatever thread calls `resumeWith`. To control the thread, the coroutine context holds a **`ContinuationInterceptor`**. A `CoroutineDispatcher` is one. When a coroutine is created, its first continuation is wrapped via `continuation.intercepted()`, which asks the interceptor for a wrapper (in kotlinx.coroutines a `DispatchedContinuation`). Resuming the wrapper does not run the code; it calls `dispatcher.dispatch(context, runnable)`, which posts to the Main Handler, a `Dispatchers.Default` worker or wherever the dispatcher sends work.

```mermaid
sequenceDiagram
  participant VM as ViewModel coroutine
  participant SM as loadProfile state machine
  participant Net as OkHttp thread
  participant DC as DispatchedContinuation
  participant Main as Main Looper
  VM->>SM: call loadProfile with continuation
  SM->>Net: enqueue request, keep continuation
  SM-->>VM: return COROUTINE_SUSPENDED
  VM-->>Main: return, Looper is free
  Net->>DC: resumeWith Result success
  DC->>Main: dispatch: post Runnable
  Main->>SM: invokeSuspend label 1
  SM->>VM: completion.resumeWith Profile
```

The thread that completed the network call never runs your code; it only posts. That is the whole trick behind main-safety: the continuation carries its dispatcher.

`Dispatchers.Unconfined` is a dispatcher whose `isDispatchNeeded` returns `false`, so resumption happens on the resuming thread. `Dispatchers.Main.immediate` returns `false` only when already on the main thread (the Looper topic explains that).

### How `launch` creates and starts a coroutine

```mermaid
flowchart TD
  L["scope.launch block"] --> N["newCoroutineContext: scope context plus builder context plus default dispatcher"]
  N --> J["StandaloneCoroutine: a Job and the top-level completion"]
  J --> S["start: CoroutineStart.DEFAULT"]
  S --> C["block.createCoroutineUnintercepted receiver, completion"]
  C --> I["intercepted: DispatchedContinuation"]
  I --> D["dispatcher.dispatch: post to a thread"]
  D --> R["worker runs resumeWith Unit, then invokeSuspend label 0"]
```

The `StandaloneCoroutine` object is the coroutine's `Job` and also the final `completion` of the outermost continuation. When the body finishes, it resumes that object, which completes the Job and notifies the parent. The builders topic (Builders, Scopes & Structured Concurrency) covers the Job tree.

### `suspendCoroutine` versus `suspendCancellableCoroutine`

These turn callback-shaped code into a suspend call by handing you the current continuation.

| | `suspendCoroutine` (stdlib) | `suspendCancellableCoroutine` (kotlinx.coroutines) |
| --- | --- | --- |
| Continuation type | `SafeContinuation` wrapping the intercepted continuation | `CancellableContinuationImpl` |
| Reacts to Job cancellation | No: stays suspended until you resume it | Yes: resumes with `CancellationException` immediately |
| Cleanup hook | None | `invokeOnCancellation { }` |
| Double resume | `IllegalStateException: Already resumed` | `IllegalStateException` (already resumed) |
| Resume after cancellation | Resumes normally | Ignored, and `resume(value) { cause, value, context -> }` lets you release the value |
| Use on Android | Rarely | Almost always, for wrapping callback APIs |

**`SafeContinuation`** solves a subtle problem: the callback might call `resume` synchronously, before the `suspendCoroutine` block has returned. If that happens, `SafeContinuation` records the value and `suspendCoroutine` returns it directly without suspending. If the resume comes later, it forwards to the real continuation. It also enforces "resume at most once".

**Prompt cancellation guarantee**: if the coroutine's Job is cancelled while suspended in `suspendCancellableCoroutine`, it resumes with `CancellationException` even if the callback resumes it with a value at nearly the same time, and even if the value arrived but the coroutine had not yet been dispatched. The value is then lost, which matters when the value is a resource (an open camera, a database cursor, a file handle). For those, use the overload whose `onCancellation` receives the cause, the value and the context, and close the value there. That handler must be fast, non-blocking and thread-safe, and may run on any thread.

### Intrinsics

`kotlin.coroutines.intrinsics` exposes the raw machinery. You rarely need it in app code, but naming it shows you understand the layers:

| Intrinsic | What it does |
| --- | --- |
| `COROUTINE_SUSPENDED` | The marker returned by a suspended function |
| `suspendCoroutineUninterceptedOrReturn { cont -> }` | Gives you the raw, unintercepted continuation; you return a value or `COROUTINE_SUSPENDED`. No safety checks |
| `createCoroutineUnintercepted(completion)` | Creates the first continuation of a suspend lambda without starting it |
| `startCoroutineUninterceptedOrReturn(completion)` | Runs a suspend lambda on the current thread until its first suspension |
| `Continuation.intercepted()` | Wraps a continuation with the context's interceptor (cached per continuation) |

`suspendCoroutine` is `suspendCoroutineUninterceptedOrReturn` plus `SafeContinuation` plus `intercepted()`. `startCoroutine` is `createCoroutineUnintercepted(...).intercepted().resume(Unit)`. kotlinx.coroutines builds `CoroutineStart.UNDISPATCHED` on `startCoroutineUninterceptedOrReturn`.

The stdlib also supports **restricted suspension**: `sequence { yield(x) }` is a coroutine whose scope is annotated `@RestrictsSuspension`, so inside it you can only call that scope's own suspend functions. It needs no kotlinx.coroutines at all, which proves that "coroutines" and "kotlinx.coroutines" are different layers.

### Suspend is not a thread

Marking a function `suspend` changes its calling convention. It does not move it to another thread. This function blocks whatever thread calls it:

```kotlin
suspend fun readConfig(file: File): String = file.readText()   // blocking I/O, no suspension point
```

Called from `viewModelScope.launch`, it runs on the main thread and blocks the Looper for the duration of the read. A suspend function only frees the thread at a real suspension point, which means calling another suspend function that eventually returns `COROUTINE_SUSPENDED` (`withContext`, `delay`, a Retrofit suspend call, Room's suspend DAO method, `suspendCancellableCoroutine`). The convention in Android code is **main-safety**: a suspend function that does blocking work wraps it in `withContext(Dispatchers.IO)` or `Dispatchers.Default` itself, so callers can call it from Main. Android Studio's inspection "Inappropriate thread-blocking method call" flags the obvious cases.

### Coroutines versus threads: the cost

| | Thread | Coroutine |
| --- | --- | --- |
| Memory | A native stack reserved per thread (on the order of 1 MB of virtual address space by default) plus kernel structures | A few heap objects: the Job, one continuation per active suspend frame, spilled locals. Typically hundreds of bytes |
| Creation | A system call (`clone`), plus ART thread setup | An allocation and a dispatch |
| Switching | Kernel context switch, scheduler involvement | A method return and a later method call on some thread; dispatching costs a queue operation |
| Blocking wait | Holds the thread | Suspension releases the thread |
| Parallelism | One thread runs on one core at a time | Bounded by the dispatcher's threads; coroutines do not add CPU |
| Cancellation | Interrupt flag, cooperative and error-prone | Structured, propagates through the Job tree, still cooperative |

So "launch 100,000 coroutines that each `delay(1_000)`" completes in about a second with modest memory, because they all suspend and share a handful of threads, whereas 100,000 threads would exhaust memory or thread limits. But 100,000 coroutines doing CPU work run no faster than the cores available: coroutines make waiting cheap, not computing.

### Coroutine context

`CoroutineContext` is an immutable, indexed set of **elements**, each with a unique **key**. It behaves like a persistent map from key to element.

```kotlin
public interface CoroutineContext {
    public operator fun <E : Element> get(key: Key<E>): E?
    public fun <R> fold(initial: R, operation: (R, Element) -> R): R
    public operator fun plus(context: CoroutineContext): CoroutineContext
    public fun minusKey(key: Key<*>): CoroutineContext
    public interface Key<E : Element>
    public interface Element : CoroutineContext { public val key: Key<*> }
}
```

- An `Element` is itself a context containing just itself, which is why `Dispatchers.IO + CoroutineName("sync")` works.
- `plus` replaces an element with the same key: the right side wins.
- Internally a combined context is a linked list (`CombinedContext(left, element)`), and `plus` always moves the `ContinuationInterceptor` to the end so the frequently read dispatcher is found fastest.
- Inside a suspend function, `coroutineContext` (an intrinsic property) or `currentCoroutineContext()` returns the current coroutine's context.

Common elements:

| Element | Key | Purpose |
| --- | --- | --- |
| `Job` | `Job` | Lifecycle, cancellation, parent-child link |
| `CoroutineDispatcher` | `ContinuationInterceptor` | Which thread(s) run the coroutine |
| `CoroutineName` | `CoroutineName` | Debug name, shown in thread names in debug mode |
| `CoroutineExceptionHandler` | `CoroutineExceptionHandler` | Last-resort handler for uncaught exceptions in root coroutines |
| `ThreadContextElement` | its own key | Installs and restores thread state on every resume (for example `threadLocal.asContextElement(value)`, logging MDC) |
| `NonCancellable` | `Job` | A Job that is always active, used for cleanup |
| `MonotonicFrameClock` | its own key | Compose's frame clock for `withFrameNanos` |

**kotlinx.coroutines 1.11 change**: using `CoroutineDispatcher` as a context key is deprecated. A dispatcher's key is `ContinuationInterceptor`; read it with `coroutineContext[ContinuationInterceptor]` and cast if you need a dispatcher.

### Stack traces and debugging

After a coroutine resumes, the thread's stack contains only what is running now: `invokeSuspend`, `BaseContinuationImpl.resumeWith`, `DispatchedTask.run`, then the dispatcher's loop (or `Handler.handleCallback` and `Looper.loop` on Main). The suspend functions that called down to this point are not on the thread's stack; they are in the `completion` chain on the heap. So a crash after `withContext(Dispatchers.IO)` can show a stack trace that does not mention your ViewModel at all.

Tools:

- **Debug mode**: run with `-Dkotlinx.coroutines.debug` (on the JVM, also enabled by `-ea`). On Android, set it in a debug build before any coroutine is created: `System.setProperty(DEBUG_PROPERTY_NAME, DEBUG_PROPERTY_VALUE_ON)`. Thread names then include the coroutine, such as `DefaultDispatcher-worker-1 @sync#42`, and each coroutine gets an ID. It has no effect in R8-minified builds: the library's bundled R8 rules hard-code debug mode and stack trace recovery to off.
- **Stack trace recovery**: in debug mode, when an exception crosses a coroutine boundary (for example out of `withContext` or `await`), the library creates a copy of it with the caller's frames appended, separated by a `_COROUTINE._BOUNDARY` marker frame. Controlled by `kotlinx.coroutines.stacktrace.recovery`. It needs exception classes with standard constructors to copy them.
- **`CoroutineName`**: name long-lived coroutines (`launch(CoroutineName("token-refresh"))`) so logs and dumps are readable.
- **`DebugProbes`** (`kotlinx-coroutines-debug`, JVM only) can dump all live coroutines with their suspended stacks, useful in JVM unit tests to find a coroutine that never completes. The IDE coroutine debugger on the JVM builds on the same agent.
- **"Variable was optimised out"**: the compiler clears spilled locals that are no longer needed, so the debugger cannot show them. The Kotlin compiler flag `-Xdebug` disables that optimisation; use it only in debug builds, never in release, because it keeps objects alive longer.

Debug mode and stack trace recovery cost performance (thread renaming on each dispatch, exception copying), so keep them out of release builds.

## Code examples

### Writing CPS by hand to see what the compiler does

```kotlin
import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.intrinsics.COROUTINE_SUSPENDED
import kotlin.coroutines.intrinsics.startCoroutineUninterceptedOrReturn
import kotlin.coroutines.intrinsics.suspendCoroutineUninterceptedOrReturn
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

interface PriceApi {
    suspend fun price(id: String): Int
}

// The function we are hand-compiling:
// suspend fun total(api: PriceApi): Int {
//     val a = api.price("a")
//     val b = api.price("b")
//     return a + b
// }

private class TotalStateMachine(
    private val api: PriceApi,
    private val completion: Continuation<Int>,
) : Continuation<Any?> {
    override val context: CoroutineContext get() = completion.context

    private var label = 0
    private var a = 0                          // the spilled local

    /** Called when a callee that suspended finally resumes us. */
    override fun resumeWith(result: Result<Any?>) {
        val outcome = runCatching { step(result.getOrThrow()) }
        outcome.onFailure { completion.resumeWithException(it); return }
        val value = outcome.getOrNull()
        if (value !== COROUTINE_SUSPENDED) completion.resume(value as Int)
    }

    /** One pass of the state machine. Returns a value or COROUTINE_SUSPENDED. */
    fun step(incoming: Any?): Any? {
        var input = incoming
        while (true) {
            when (label) {
                0 -> {
                    label = 1
                    // Continuation<in T> is contravariant, so this (Continuation<Any?>) fits Continuation<Int>.
                    val r = suspend { api.price("a") }.startCoroutineUninterceptedOrReturn(this)
                    if (r === COROUTINE_SUSPENDED) return COROUTINE_SUSPENDED
                    input = r                  // returned immediately: fall through
                }
                1 -> {
                    a = input as Int
                    label = 2
                    val r = suspend { api.price("b") }.startCoroutineUninterceptedOrReturn(this)
                    if (r === COROUTINE_SUSPENDED) return COROUTINE_SUSPENDED
                    input = r
                }
                2 -> {
                    label = -1
                    return a + (input as Int)
                }
                else -> error("Resumed after completion")
            }
        }
    }
}

/** Callable from normal suspend code, behaves like the compiler-generated version. */
suspend fun totalByHand(api: PriceApi): Int =
    suspendCoroutineUninterceptedOrReturn { cont -> TotalStateMachine(api, cont).step(Unit) }
```

This is a teaching device, not production code. It shows the three ideas: a label, a spilled local, and "return the marker or fall through".

### Wrapping a one-shot callback API correctly

```kotlin
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

// A typical legacy SDK shape.
interface GeocoderSdk {
    fun lookup(query: String, callback: Callback): RequestHandle

    interface Callback {
        fun onResult(address: String)
        fun onError(error: Exception)
    }

    interface RequestHandle {
        fun cancel()
    }
}

suspend fun GeocoderSdk.lookupAddress(query: String): String =
    suspendCancellableCoroutine { cont ->
        val handle = lookup(query, object : GeocoderSdk.Callback {
            override fun onResult(address: String) {
                // Some SDKs call back more than once or after cancel: guard against double resume.
                if (cont.isActive) cont.resume(address)
            }

            override fun onError(error: Exception) {
                if (cont.isActive) cont.resumeWithException(error)
            }
        })
        // If the coroutine is cancelled (screen closed, timeout), stop the underlying request.
        cont.invokeOnCancellation { handle.cancel() }
    }
```

Three things make this correct: cancellation is forwarded to the SDK, double callbacks cannot crash with "already resumed", and errors become exceptions at the call site so the caller can use `try`/`catch`. The `isActive` check is a pragmatic guard; it is not atomic with `resume`, so if the SDK can call back concurrently from two threads, protect the resume with an `AtomicBoolean`.

### Releasing a resource if cancellation wins

```kotlin
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.Closeable

interface Device : Closeable

interface DeviceManager {
    fun open(id: String, onOpened: (Device) -> Unit, onFailed: (Exception) -> Unit)
}

suspend fun DeviceManager.openDevice(id: String): Device =
    suspendCancellableCoroutine { cont ->
        open(
            id,
            onOpened = { device ->
                // If the coroutine was cancelled before it could use the device,
                // the value is rejected and onCancellation closes it: no leaked device.
                cont.resume(device) { _, rejected, _ -> rejected.close() }
            },
            onFailed = { error -> cont.resumeWith(Result.failure(error)) },
        )
    }
```

Without the `onCancellation` lambda, a cancel that races with a successful open leaks the device (a camera that stays open, a Bluetooth GATT connection that is never closed), because the prompt cancellation guarantee discards the value.

### Reading the context from inside a suspend function

```kotlin
import kotlinx.coroutines.CoroutineName
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlin.coroutines.ContinuationInterceptor

suspend fun describeContext(): String {
    val context = currentCoroutineContext()
    val name = context[CoroutineName]?.name ?: "unnamed"
    val job = context[Job]
    val interceptor = context[ContinuationInterceptor]   // not context[CoroutineDispatcher]: deprecated in 1.11
    return "name=$name active=${job?.isActive} interceptor=$interceptor thread=${Thread.currentThread().name}"
}

fun main() = runBlocking(CoroutineName("root")) {
    println(describeContext())
    withContext(Dispatchers.Default + CoroutineName("worker")) {
        println(describeContext())   // new Job (child of root), new dispatcher, new name
    }
}
```

### Propagating a ThreadLocal with a context element

```kotlin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asContextElement
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext

val requestId = ThreadLocal<String?>()

fun log(message: String) = println("[${requestId.get()}] $message on ${Thread.currentThread().name}")

fun main() = runBlocking {
    launch(Dispatchers.Default + requestId.asContextElement("req-17")) {
        log("start")                              // [req-17]
        withContext(Dispatchers.IO) { log("io") } // still [req-17]: restored on every resume
        log("end")                                // [req-17]
    }
}
```

A plain `ThreadLocal` would be lost the moment the coroutine resumes on another thread. `asContextElement` is a `ThreadContextElement`: it sets the value before each resumption and restores the previous one after, so the value follows the coroutine rather than the thread. Changing the ThreadLocal inside the coroutine does not propagate back; treat it as read-only.

### Enabling debug mode in a debug build

```kotlin
import android.app.Application
import android.content.Context
import kotlinx.coroutines.DEBUG_PROPERTY_NAME
import kotlinx.coroutines.DEBUG_PROPERTY_VALUE_ON

class DebugApp : Application() {
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        // Must run before the first coroutine in the process. onCreate is too late if a library's
        // ContentProvider (App Startup, for example) already used coroutines.
        if (BuildConfig.DEBUG) {
            System.setProperty(DEBUG_PROPERTY_NAME, DEBUG_PROPERTY_VALUE_ON)
        }
    }
}
```

With this, logcat thread names show `@coroutine#N` or your `CoroutineName`, and exceptions that cross `withContext` or `await` carry the caller's frames after a `_COROUTINE._BOUNDARY` frame.

### Stdlib-only coroutines: a generator

```kotlin
// No kotlinx.coroutines involved: sequence {} is a restricted-suspension coroutine.
fun fibonacci(): Sequence<Long> = sequence {
    var a = 0L
    var b = 1L
    while (true) {
        yield(a)          // suspends the generator until the consumer asks for the next element
        val next = a + b
        a = b
        b = next
    }
}

fun main() {
    println(fibonacci().take(10).toList()) // [0, 1, 1, 2, 3, 5, 8, 13, 21, 34]
}
```

`yield` stores the continuation and returns `COROUTINE_SUSPENDED`; the iterator's `next()` resumes it. The generator's locals `a` and `b` are spilled fields of its continuation. Everything runs on the consumer's thread.

## Pitfalls and interview traps

> [!TRAP]
> **"Making a function `suspend` moves it off the main thread."** No. `suspend` changes the calling convention. Blocking code inside a suspend function still blocks the caller's thread. Only `withContext(...)` or another dispatcher switch changes threads. Every suspend function that does blocking work should be main-safe by switching internally.

> [!TRAP]
> **"A suspended coroutine is sleeping on a thread."** A suspended coroutine has no thread at all. Its state is a chain of continuation objects on the heap, referenced by whatever will resume it (a timer, a network callback, a channel's waiter list). If nothing will ever resume it, it simply never continues, and a live parent scope keeps it in memory.

> [!WARNING]
> **Resuming twice crashes.** Both `suspendCoroutine` and `suspendCancellableCoroutine` throw `IllegalStateException` if resumed more than once. Listener-style APIs that call back repeatedly (location updates, progress callbacks) must be wrapped in `callbackFlow`, not a one-shot continuation, or guarded so only the first callback resumes.

> [!TRAP]
> **"`suspendCoroutine` is fine for wrapping callbacks."** It ignores cancellation: if the screen closes, the coroutine stays suspended until the SDK calls back, the SDK request is never cancelled, and anything the continuation captured stays alive. Use `suspendCancellableCoroutine` with `invokeOnCancellation` on Android.

> [!TRAP]
> **"A continuation that is never resumed is a crash."** It is a silent hang. The caller waits forever, the coroutine's Job never completes, and a parent `coroutineScope` never returns. This is a classic bug when an SDK calls neither its success nor its error callback in an edge case. Wrap such calls with `withTimeout` (it only helps if the wrapper uses `suspendCancellableCoroutine`; a plain `suspendCoroutine` ignores the timeout), and log which branch is missing.

> [!WARNING]
> **Lost values on cancellation.** With the prompt cancellation guarantee, a value delivered at the moment of cancellation is dropped. If that value is a resource (camera, cursor, socket, `ParcelFileDescriptor`), close it in the `onCancellation` lambda of `resume`.

> [!TRAP]
> **"Debug mode is harmless, leave it on."** It renames threads on every dispatch and copies exceptions for stack trace recovery. Enable it in debug builds only.

> [!TRAP]
> **"Holding a lock across a suspension point is fine."** A `synchronized` block cannot even contain a suspension point (the compiler rejects it), but a `ReentrantLock` can be held across `delay` or a network call. The coroutine may resume on a different thread, which then tries to unlock a lock it does not own and throws `IllegalMonitorStateException`. Use `Mutex` (Shared Mutable State & Mutex covers it).

## Interview questions

### Q1. What does the `suspend` keyword actually do?

It tells the compiler to transform the function into continuation-passing style. The function gets a hidden `Continuation` parameter and returns `Any?`, which is either its result or the marker `COROUTINE_SUSPENDED`. If the function contains suspension points, the compiler also generates a state machine class that stores the current step (`label`) and the locals needed after each suspension.

It does not create a thread, does not switch threads and does not make code asynchronous by itself. It only allows the function to call other suspend functions and to give up its thread at a suspension point by returning the marker. A suspend function can only be called from another suspend function or a coroutine builder, because only those have a continuation to pass.

### Q2. What is continuation-passing style and how does Kotlin use it?

In CPS, a function does not return its result to the caller's stack frame; it receives "what to do next" as an argument and calls it with the result. Kotlin uses a hybrid: a suspend function can return its result directly (fast path, no allocation for the hand-off) or return `COROUTINE_SUSPENDED` and later call `continuation.resumeWith(result)`.

That hybrid is why most suspend calls that complete immediately (cache hits, `withContext` to the same dispatcher, `Mutex.lock` when uncontended) cost little more than a normal call, while calls that really wait free the thread and resume later through the continuation.

### Q3. What is a `Continuation`?

`Continuation<T>` is an interface with two members: `context: CoroutineContext` and `resumeWith(result: Result<T>)`. It represents the rest of a computation that is waiting for a `T`.

In compiled code, each suspend function call that has suspension points gets a continuation object (a `ContinuationImpl` subclass) holding its label, spilled locals and a reference to the caller's continuation (`completion`). The chain of these objects from the innermost function up to the coroutine's root is the coroutine's logical call stack, stored on the heap. Calling `resumeWith` on the innermost one continues execution from the saved label.

### Q4. Walk me through the state machine the compiler generates.

For a function with N suspension points, the compiler generates a continuation class with a `label` field and fields for locals that are live across suspension points, and rewrites the body as a `switch` on `label` with N + 1 cases.

On the first call, the function allocates its continuation, sets `label = 1`, saves needed locals and calls the first suspend function, passing its own continuation. If that call returns `COROUTINE_SUSPENDED`, the function returns the marker too. When the callee later finishes, it resumes our continuation; `invokeSuspend` calls the function again with our continuation, which recognises it (a sign bit on `label`), restores the locals, rethrows if the result is a failure, and continues at case 1. The last case returns the final value, which `BaseContinuationImpl.resumeWith` passes to the caller's continuation.

> [!SENIOR]
> Mention the optimisations: no state machine when there are no suspension points, tail-call pass-through when the suspend call is the last expression, inlining for suspend lambdas passed to inline functions, and the fast path when a callee returns without suspending. And the cost model: one continuation allocated per call of a function that has its own state machine, whether or not it ends up suspending, which is why a suspend call inside a tight loop over a million elements is measurably slower than a plain call.

### Q5. What is `COROUTINE_SUSPENDED` and can a suspend function finish without suspending?

`COROUTINE_SUSPENDED` is a singleton marker in `kotlin.coroutines.intrinsics`. A suspend function returns it to say "I did not finish; I have arranged for my continuation to be resumed later". Every caller up the chain sees the marker and returns it as well, unwinding the thread's stack.

Yes, a suspend function often finishes without suspending: it simply returns its value. Examples: `withContext(Dispatchers.IO)` called when the context already uses `Dispatchers.IO` and nothing inside suspends, `Mutex.lock()` on a free mutex, `Channel.receive()` when an element is buffered, `delay(0)`, a repository returning a cached value. That is why suspend calls in hot paths are cheap when they do not actually wait.

### Q6. If a coroutine suspends, which thread does it resume on?

The one its `ContinuationInterceptor` chooses. When a coroutine starts, its continuation is intercepted: the dispatcher wraps it in a `DispatchedContinuation`. Whoever completes the awaited work (an OkHttp thread, a timer, another coroutine) calls `resumeWith` on that wrapper, which does not run your code but calls `dispatcher.dispatch(...)`. `Dispatchers.Main` posts to the main Looper, `Dispatchers.Default` and `IO` hand it to their shared worker pool.

Exceptions: `Dispatchers.Unconfined` never dispatches, so the coroutine resumes on the thread that resumed it. `Dispatchers.Main.immediate` skips the dispatch when already on the main thread. And a coroutine started with `CoroutineStart.UNDISPATCHED` runs its first segment on the current thread, then follows its dispatcher after the first suspension.

### Q7. What is the difference between `suspendCoroutine` and `suspendCancellableCoroutine`?

`suspendCoroutine` is from the standard library and knows nothing about Jobs. It gives you a `SafeContinuation` that can be resumed once. If the coroutine is cancelled while waiting, nothing happens until your callback resumes it.

`suspendCancellableCoroutine` is from kotlinx.coroutines. The continuation is linked to the coroutine's Job: when the Job is cancelled, the continuation resumes immediately with `CancellationException`, and `invokeOnCancellation` lets you cancel the underlying operation. It also provides the prompt cancellation guarantee and an `onCancellation` hook on `resume` to release values that arrive too late.

On Android you almost always want the cancellable version: screens close, ViewModels are cleared, timeouts fire, and the underlying request should stop.

```kotlin
suspend fun awaitThing(): Thing = suspendCancellableCoroutine { cont ->
    val call = sdk.fetch { result -> cont.resumeWith(result) }
    cont.invokeOnCancellation { call.cancel() }
}
```

### Q8. What happens if you resume a continuation twice, or never?

Twice: `IllegalStateException` ("Already resumed"). This happens when an SDK calls both `onSuccess` and `onComplete`, or retries internally. (One late callback after cancellation is harmless with `suspendCancellableCoroutine`: it is ignored.) Guard with `if (cont.isActive)` or an atomic flag, or, if the API is genuinely multi-shot, use `callbackFlow`.

Never: the coroutine hangs silently. Its Job stays active, its parent scope never completes, a `coroutineScope {}` around it never returns, and every object captured by the continuation is retained. In practice this shows up as a loading spinner that never stops. Defend with `withTimeout` around third-party callbacks wrapped with `suspendCancellableCoroutine`, and with tests that assert completion.

### Q9. What is the prompt cancellation guarantee and why does it matter?

If a coroutine's Job is cancelled while it is suspended in a cancellable function, the function throws `CancellationException` even if the awaited value was delivered concurrently, including the case where `resume` succeeded but the coroutine had not yet been dispatched to run. Cancellation wins.

It matters in two places. On Android, it prevents a classic bug: a result arriving just after the user left the screen, and code continuing to update a dead UI. The flip side is that a delivered value can be dropped. If that value owns a resource, it leaks unless you pass the `onCancellation` lambda to `resume`, which receives the cause, the rejected value and the context, and close it there.

### Q10. Why is `suspend` not the same as running on a background thread? Give an example of a bug.

Because `suspend` does not change threads. Example:

```kotlin
class SettingsRepository(private val prefsFile: File) {
    suspend fun load(): Settings = Json.decodeFromString(prefsFile.readText())   // blocking
}

// In a ViewModel:
viewModelScope.launch { _state.value = repository.load() }   // runs on Main.immediate
```

`readText()` and the JSON parse run on the main thread. StrictMode flags the disk read and, with a large file, the user sees a frozen screen.

Fix: make the function main-safe with `withContext(Dispatchers.IO) { ... }` (or Default for CPU-heavy parsing) inside the repository, with the dispatcher injected for tests. The convention is that callers never need to know which dispatcher a suspend function needs.

### Q11. How do coroutines compare with threads in cost? Can you launch 100,000 coroutines?

A thread costs a native stack reservation (on the order of 1 MB of virtual address space by default), kernel bookkeeping and a context switch per scheduling change. A coroutine costs a few small heap objects: its Job, its continuation chain and spilled locals. Suspension is a method return, and resumption is a queue operation plus a method call.

So yes: 100,000 coroutines that each `delay` or await I/O run comfortably on a few threads. 100,000 threads would fail with `OutOfMemoryError` ("pthread_create failed") on a phone. But coroutines do not add CPU: 100,000 coroutines doing CPU work still run on `Dispatchers.Default`'s worker count (the number of cores, minimum two), and the dispatch overhead makes them marginally slower than a tight loop.

> [!SENIOR]
> The practical lesson: coroutines make concurrency cheap, so the risk shifts from "too many threads" to "too much concurrent work". 500 coroutines all calling the backend at once is a self-inflicted load spike. Bound fan-out with a `Semaphore` or a fixed worker pool over a channel; `limitedParallelism` caps threads, not suspended requests.

### Q12. What is the split between the Kotlin standard library and kotlinx.coroutines?

The language and stdlib provide the primitives: the `suspend` modifier and CPS transformation, `Continuation`, `CoroutineContext` and its elements, `ContinuationInterceptor`, `createCoroutine`/`startCoroutine`, `suspendCoroutine`, the intrinsics, and restricted suspension used by `sequence {}`.

kotlinx.coroutines is a library on top: `Job` and the parent-child tree, `CoroutineScope`, `launch`, `async`, `runBlocking`, dispatchers, `delay`, cancellation and `suspendCancellableCoroutine`, exception handlers, Flow, channels, `select`, `Mutex`, `Semaphore`, and the test library. You could write an alternative library on the same primitives. Frameworks also extend the context rather than the language: Compose's Recomposer runs on kotlinx.coroutines but adds its own elements such as `MonotonicFrameClock`, which is how `withFrameNanos` suspends until the next frame.

### Q13. Explain `CoroutineContext`. What does `+` do?

`CoroutineContext` is an immutable indexed set of elements keyed by type-safe keys: think of it as a persistent map from key to element. Each `Element` is a context of one, so you can combine them with `+`. When two elements share a key, the right-hand one wins, so `parentContext + Dispatchers.IO` replaces the dispatcher and keeps the rest.

Builders compute a child's context as: the scope's context, plus the builder's context argument, plus a new `Job` whose parent is the scope's Job. If no dispatcher is present, `Dispatchers.Default` is added. Inside a coroutine you read it with `currentCoroutineContext()` and `context[Job]`, `context[CoroutineName]`, `context[ContinuationInterceptor]`.

Implementation detail worth mentioning: a combined context is a left-leaning linked list, and `plus` keeps the interceptor at the end so dispatch lookups are fast.

### Q14. What changed in kotlinx.coroutines 1.11 about `CoroutineDispatcher` as a key?

`CoroutineDispatcher` had a companion `Key` (`CoroutineDispatcher.Key`) that was a polymorphic key layered on top of `ContinuationInterceptor.Key`, so `context[CoroutineDispatcher]` returned the dispatcher. Using it as a context key is deprecated in 1.11; the release notes say to use `ContinuationInterceptor` instead.

In practice, replace `coroutineContext[CoroutineDispatcher]` with `coroutineContext[ContinuationInterceptor] as? CoroutineDispatcher`. Code that captured the current dispatcher to reuse it is often a smell anyway: inject the dispatcher you need.

### Q15. Why are coroutine stack traces confusing, and how do you debug coroutines on Android?

After a coroutine resumes, the thread's stack only shows the current segment: the innermost `invokeSuspend`, `BaseContinuationImpl.resumeWith`, `DispatchedTask.run` and the dispatcher's loop. The callers are not on the thread stack; they are in the continuation chain. So an exception thrown inside `withContext(Dispatchers.IO)` shows frames from the IO worker, not from the ViewModel that started it.

What helps:

1. **Debug mode** in debug builds (`System.setProperty(DEBUG_PROPERTY_NAME, DEBUG_PROPERTY_VALUE_ON)` before the first coroutine): coroutine IDs and names in thread names, and **stack trace recovery**, which appends the caller's frames after a `_COROUTINE._BOUNDARY` marker when an exception crosses `withContext` or `await`.
2. **`CoroutineName`** on long-lived coroutines.
3. **Breadcrumb logging** at layer boundaries, and crash reporters that attach logs.
4. **`DebugProbes.dumpCoroutines()`** in JVM unit tests to find coroutines stuck forever.
5. **`-Xdebug`** compiler flag in debug builds when the debugger says a variable was optimised out.

> [!SENIOR]
> Mention the production side: release builds should not run debug mode, so make exceptions informative at the boundary instead (wrap low-level exceptions in domain errors with context). Also know that the library's R8 rules switch debug mode and recovery off in any minified build, so an internal build that goes through R8 does not have them even if you set the property.

### Q16. How does a suspend function look when called from Java, and what does that tell you?

It is a normal method with an extra `Continuation<? super T>` parameter returning `Object`. To call it you must supply a continuation and handle both a direct result and `COROUTINE_SUSPENDED`, which is impractical. Real projects expose Java-friendly wrappers instead: `CompletableFuture` via `future {}` from `kotlinx-coroutines-jdk8` (now in core), a callback API, or `ListenableFuture` via the Guava integration.

It tells you that coroutines are purely a compiler transformation: the JVM has no idea a function can suspend. That is also why there is no special runtime support needed on Android, and why ART's profilers show coroutine frames as ordinary methods.

### Q17. When would a suspend function in a hot path be a performance concern, and what would you do?

When it is called very frequently and actually suspends, or when the compiler cannot avoid allocating its continuation. Each call that has suspension points allocates a continuation object on entry; each real suspension involves a dispatch, which for Main is a Handler post and for Default is a queue operation and possibly a thread wake-up.

Concrete cases: calling a suspend function per element in a large list (`items.map { repo.enrich(it) }` inside a coroutine), suspend calls per frame in an animation, or `withContext` inside a loop that switches threads on every iteration.

Fixes: batch the work (one `withContext` around the loop instead of one per item), make inner functions non-suspend when they do not need to suspend, keep CPU work in one dispatcher segment, and use `inline` helpers so suspend lambdas are inlined. Measure with a microbenchmark before changing anything; in most app code the overhead is far below the cost of the I/O being awaited.

### Q18. How would you explain to a junior why their coroutine "never finished"?

Walk them through the continuation: a coroutine is only resumed if something holds its continuation and calls `resumeWith`. Possible causes, from most to least common:

1. A callback API was wrapped with `suspendCoroutine` or `suspendCancellableCoroutine`, and one code path in the SDK never calls back (for example an error case that only logs).
2. The coroutine is waiting on a `Channel.receive()` whose sender stopped without closing the channel, or on a `CompletableDeferred` nobody completes. Or its body is done, but a `CoroutineStart.LAZY` child that was never started keeps it from completing (`await()` or `join()` would have started that child).
3. It is collecting a hot flow (`StateFlow`, `SharedFlow`), which never completes by design, and the code after `collect` is unreachable.
4. It is waiting on a dispatcher that is blocked: for example `runBlocking` on the main thread waiting for something that needs the main thread.

Diagnosis: name the coroutine, enable debug mode, put a `withTimeout` around the suspect call in a test, and on the JVM use `DebugProbes` to dump suspended coroutines and their suspension points.

## Problem solving

### Problem 1: Build a tiny event loop using only the standard library

Using only `kotlin.coroutines` (no kotlinx.coroutines), write an event loop that can `launch` several coroutines on one thread and a `yieldToLoop()` suspend function that lets others run. Two coroutines printing `A0..A2` and `B0..B2` must interleave.

#### Solution

```kotlin
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.Continuation
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.intrinsics.COROUTINE_SUSPENDED
import kotlin.coroutines.intrinsics.intercepted
import kotlin.coroutines.intrinsics.suspendCoroutineUninterceptedOrReturn
import kotlin.coroutines.resume
import kotlin.coroutines.startCoroutine

class EventLoop : AbstractCoroutineContextElement(ContinuationInterceptor), ContinuationInterceptor {

    private val queue = ArrayDeque<() -> Unit>()

    // The "dispatcher": every resumption is turned into a queued task, like Handler.post.
    override fun <T> interceptContinuation(continuation: Continuation<T>): Continuation<T> =
        object : Continuation<T> {
            override val context: CoroutineContext = continuation.context
            override fun resumeWith(result: Result<T>) {
                queue.addLast { continuation.resumeWith(result) }
            }
        }

    fun launch(block: suspend () -> Unit) {
        // startCoroutine = createCoroutineUnintercepted + intercepted + resume(Unit): it enqueues the start.
        block.startCoroutine(Continuation(this) { result -> result.getOrThrow() })
    }

    fun run() {
        while (queue.isNotEmpty()) queue.removeFirst().invoke()
    }
}

/** Re-enqueue ourselves at the back of the loop and suspend. */
suspend fun yieldToLoop(): Unit = suspendCoroutineUninterceptedOrReturn { cont ->
    cont.intercepted().resume(Unit)   // goes through the interceptor: queued, not run inline
    COROUTINE_SUSPENDED
}

fun main() {
    val loop = EventLoop()
    loop.launch { repeat(3) { println("A$it"); yieldToLoop() } }
    loop.launch { repeat(3) { println("B$it"); yieldToLoop() } }
    loop.run()
    // A0 B0 A1 B1 A2 B2
}
```

Why it works: both `launch` calls only enqueue the start. `run` takes A's start, which prints `A0` and calls `yieldToLoop`; that enqueues A's continuation and returns the marker, unwinding to `run`. B runs next, and so on.

The interview catch: writing `yieldToLoop` with `suspendCoroutine { it.resume(Unit) }` would **not** yield. `SafeContinuation` notices the resume happened before the block returned and returns the value immediately without suspending. That fast path is exactly the behaviour described for `suspendCoroutine` above. This 30-line loop is conceptually what `Dispatchers.Main` is: an interceptor that turns resumptions into queued tasks on one thread.

### Problem 2: Make this wrapper production-ready

A teammate wrapped a payment SDK like this. List the problems and fix them.

```kotlin
suspend fun PaymentSdk.pay(amount: Long): Receipt = suspendCoroutine { cont ->
    startPayment(amount, object : PaymentCallback {
        override fun onSuccess(receipt: Receipt) = cont.resume(receipt)
        override fun onFailure(code: Int) = cont.resumeWithException(PaymentException(code))
        override fun onStatus(status: String) = Unit
    })
}
```

#### Solution

Problems:

1. **Not cancellable**: `suspendCoroutine` ignores cancellation. If the user leaves the checkout screen, the coroutine waits until the SDK calls back, and the payment UI flow inside the SDK is not cancelled.
2. **No cleanup hook**: the SDK exposes `cancelPayment(id)` but it is never called.
3. **Double resume**: this SDK documents that `onFailure` can follow `onSuccess` if receipt upload fails afterwards. That crashes with "Already resumed".
4. **Hang risk**: no timeout, so a missing callback leaves a spinner forever.
5. **Thread assumptions**: callbacks arrive on the SDK's thread; with the cancellable version the coroutine still resumes on its own dispatcher, so that part is fine, but nothing here should touch UI inside the callback.

```kotlin
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.time.Duration.Companion.minutes

suspend fun PaymentSdk.pay(amount: Long): Receipt = withTimeout(5.minutes) {
    suspendCancellableCoroutine { cont ->
        val resumed = AtomicBoolean(false)              // callbacks may race on SDK threads
        val paymentId = startPayment(amount, object : PaymentCallback {
            override fun onSuccess(receipt: Receipt) {
                if (resumed.compareAndSet(false, true)) cont.resume(receipt)
            }
            override fun onFailure(code: Int) {
                if (resumed.compareAndSet(false, true)) cont.resumeWithException(PaymentException(code))
            }
            override fun onStatus(status: String) = Unit
        })
        cont.invokeOnCancellation { cancelPayment(paymentId) }
    }
}

interface PaymentSdk {
    fun startPayment(amount: Long, callback: PaymentCallback): String
    fun cancelPayment(id: String)
}

interface PaymentCallback {
    fun onSuccess(receipt: Receipt)
    fun onFailure(code: Int)
    fun onStatus(status: String)
}

class Receipt(val id: String)
class PaymentException(val code: Int) : Exception("Payment failed: $code")
```

Trade-off to discuss: for a payment, cancelling on screen exit may be wrong. A timeout or cancel leaves the outcome unknown, because the charge may already have gone through: show "pending" and check the status of the same payment, never "failed, try again" with a new one. The caller must also catch `TimeoutCancellationException` itself, since `launch` treats it as an ordinary cancellation and shows nothing. If the charge may already be in progress, the safer design is to run the payment in an application-scoped coroutine or WorkManager, persist its state, and let the screen observe it. Cancellation semantics are a product decision, not only a technical one. `onStatus` updates, if the UI needs them, belong in a `callbackFlow`.

### Problem 3: Count the states and spilled variables

How many states does the compiler generate for this function, which locals are spilled, and what happens if `cache.get` returns a value immediately?

```kotlin
suspend fun syncAll(ids: List<String>, cache: Cache, api: Api): Int {
    var updated = 0
    for (id in ids) {
        val local = cache.get(id)
        val remote = api.fetch(id)
        if (remote.version > local.version) {
            cache.put(remote)
            updated++
        }
    }
    return updated
}

interface Cache {
    suspend fun get(id: String): Item
    suspend fun put(item: Item)
}

interface Api {
    suspend fun fetch(id: String): Item
}

data class Item(val id: String, val version: Int)
```

#### Solution

There are three suspension points (`cache.get`, `api.fetch`, `cache.put`), so `label` takes values 0 to 3: the initial entry plus one resumption point after each call. The loop does not add states; the generated code jumps back into the loop body from the case for each label.

Spilled across suspension points:

- `cache`, `api` (needed for later calls) and `this` if it is a member.
- The loop iterator (`ids.iterator()`), because the loop continues after each suspension.
- `id`, needed by `api.fetch(id)` after `cache.get` resumes.
- `local`, needed after `api.fetch` resumes, for the version comparison.
- `updated`, an `Int`, stored in an int field (`I$0`), because it is read after every suspension.
- `remote` is needed only until `cache.put(remote)` is called, so it is not spilled across `put`.

If `cache.get` returns immediately (an in-memory hit), it returns the `Item` instead of `COROUTINE_SUSPENDED`; the state machine falls through to the next case without dispatching, so there is no thread hop and no allocation beyond the single continuation object already created for `syncAll`.

Performance note for the discussion: this loop does a network round trip per item sequentially. For 500 ids that is 500 serial requests; batch the fetch or fan out with bounded concurrency (see Builders, Scopes & Structured Concurrency for `async` with a limit).

## Recap

- `suspend` means continuation-passing style: a hidden `Continuation` parameter and an `Any?` return that is either the result or `COROUTINE_SUSPENDED`.
- The compiler generates a state machine per suspending function: a `label`, spilled locals in fields, one continuation object per call, and a fast path when callees do not suspend.
- Suspending is returning: the thread's stack unwinds and the coroutine lives on the heap as a chain of continuations until someone calls `resumeWith`.
- The `ContinuationInterceptor` (dispatcher) decides where code resumes by wrapping continuations in `DispatchedContinuation`; the resuming thread only posts.
- `suspend` does not switch threads. Blocking calls inside suspend functions block the caller's thread; make suspend functions main-safe with `withContext`.
- Use `suspendCancellableCoroutine` with `invokeOnCancellation` to wrap callbacks; guard against double resume; use `resume(value) { _, v, _ -> v.close() }` for resources; never-resumed continuations hang silently.
- Coroutines are cheap for waiting (hundreds of bytes versus a thread stack) but add no CPU; bound concurrent work.
- `CoroutineContext` is an indexed set of elements (`Job`, dispatcher via `ContinuationInterceptor`, `CoroutineName`, handler, thread context elements); `+` replaces by key. In 1.11, `CoroutineDispatcher` as a key is deprecated.
- Debug with debug mode and stack trace recovery in debug builds only, `CoroutineName`, `DebugProbes` in JVM tests, and `-Xdebug` for optimised-out variables.
