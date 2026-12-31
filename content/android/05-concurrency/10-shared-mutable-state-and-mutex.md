---
title: Shared Mutable State & Mutex
summary: "Why coroutines still race, the two kinds of race (data races and races across suspension points), and the toolkit to fix them: confinement, Mutex, Semaphore, atomics, StateFlow update, single-writer state holders and why synchronized and ReentrantLock do not mix with suspension."
level: advanced
tags: [android, kotlin, coroutines, mutex, semaphore, atomics, thread-safety, race-conditions]
checked: 2026-12-23
---

## Overview

Coroutines make concurrency cheap to write, and that is exactly why shared mutable state becomes dangerous: a hundred coroutines on `Dispatchers.Default` really do run on several threads at once, and even coroutines confined to one thread interleave at every suspension point. "It is just coroutines" is not a thread-safety argument.

Interviewers use this topic to check three things. First, whether you can name the two different kinds of race: a **data race** (two threads touch the same memory without synchronisation) and a **logical race across a suspension point** (check-then-act where another coroutine runs in between, which happens even on the main thread). Second, whether you know the coroutine-native tools (`Mutex`, `Semaphore`, confinement with `limitedParallelism(1)`, `MutableStateFlow.update`, actors) and why the JVM tools (`synchronized`, `ReentrantLock`) are only safe for short sections that never suspend. Third, whether you design state so that most locks are unnecessary in the first place: immutable values, one writer, and pure updates.

The rule a senior engineer works from: **shared mutable state needs exactly one of confinement, mutual exclusion or atomic replacement, chosen deliberately, and the critical section must match the invariant.**

## How it works under the hood

### Two kinds of race

| | Data race | Race across a suspension point |
| --- | --- | --- |
| Needs more than one thread | Yes | No, happens on `Dispatchers.Main` too |
| Typical symptom | Lost increments, torn reads, `ConcurrentModificationException`, corrupted `HashMap` | Duplicate network calls, stale overwrite, two loads where one was intended |
| Cause | Unsynchronised read-modify-write or publication | Invariant checked before `suspend`, acted on after |
| Fix | Confinement, atomics, a lock around the access | Hold the invariant across the suspension (`Mutex`), or redesign (single writer, in-flight `Deferred`) |
| Does `@Volatile` help | Only for visibility of single writes | No |

A data race is a memory-model problem. A suspension race is a logic problem: the code is correct line by line, but the world changes between two lines because `suspend` means "other work may run here".

```kotlin
// Logical race on the main thread: no threads involved.
private var profile: Profile? = null

suspend fun profile(): Profile {
    profile?.let { return it }          // check
    val loaded = api.loadProfile()      // suspends: another caller runs the same check
    profile = loaded                    // act: both callers loaded, last one wins
    return loaded
}
```

### What the memory model guarantees for coroutines

On the JVM, a coroutine can resume on a different thread after each suspension. kotlinx.coroutines guarantees that the dispatch from one segment of a coroutine to the next establishes a **happens-before** edge, so sequential code inside **one** coroutine behaves as if it ran on one thread: a local `var` written before `delay` is visible after it, whatever thread resumes.

Nothing is guaranteed **between** coroutines. Two coroutines writing the same field from `Dispatchers.Default` is a classic data race, exactly as with two threads. The coroutine machinery gives you ordering within a coroutine, not exclusion across them.

```mermaid
flowchart TD
  A["Shared mutable state"] --> B{"Accessed by more than one coroutine?"}
  B -->|"No"| C["Local state: no synchronisation needed"]
  B -->|"Yes"| D{"Does the critical section suspend?"}
  D -->|"No"| E{"Single value?"}
  E -->|"Yes"| F["Atomic or StateFlow.update"]
  E -->|"No"| G["Confine: Main or limitedParallelism 1, or a short synchronized block"]
  D -->|"Yes"| H{"Complex state machine or queueing?"}
  H -->|"No"| I["Mutex.withLock"]
  H -->|"Yes"| J["Single writer: actor or channel-driven reducer"]
```

### The toolkit at a glance

| Tool | Protects | Works across `suspend` | Blocks a thread | Typical use |
| --- | --- | --- | --- | --- |
| Confinement (Main, `limitedParallelism(1)`) | Every access made from that context | No: segments are serialised, not whole suspend blocks | No | UI state, a non-thread-safe SDK object |
| `Mutex.withLock` | A block of code | Yes | No (suspends) | Cache fill, read-modify-write that calls a suspend API |
| `Semaphore.withPermit` | N concurrent holders | Yes | No | Bounding in-flight requests, not exclusion |
| `AtomicInteger`, `AtomicReference` | One variable | Not applicable | No (CAS) | Counters, flags, swapping an immutable snapshot |
| `MutableStateFlow.update {}` | One observable value | The lambda must not suspend | No (CAS loop) | Screen state with concurrent writers |
| Actor or channel reducer | All state owned by one coroutine | Yes | No | Complex state machines, ordered processing |
| `synchronized`, `ReentrantLock` | A block of code | No (compile error for `synchronized`, runtime bug for `ReentrantLock`) | Yes | Short, non-suspending sections, Java interop |
| Concurrent collections | The collection's own operations | Not applicable | Briefly | Maps and queues shared across threads |

### Mutex: semantics

`kotlinx.coroutines.sync.Mutex` is a lock that **suspends** instead of blocking when it is taken.

```kotlin
public interface Mutex {
    val isLocked: Boolean
    fun tryLock(owner: Any? = null): Boolean
    suspend fun lock(owner: Any? = null)
    fun unlock(owner: Any? = null)
    fun holdsLock(owner: Any): Boolean
}

suspend inline fun <T> Mutex.withLock(owner: Any? = null, action: () -> T): T
```

The properties interviewers probe:

- **Suspending acquisition.** A coroutine waiting for the lock frees its thread. Ten thousand coroutines waiting on one `Mutex` cost ten thousand small continuation objects, not ten thousand threads.
- **Fair.** Waiters acquire in first-come, first-served order. There is no barging, so no starvation, at the cost of more hand-offs under heavy contention.
- **Not reentrant.** A coroutine that already holds the lock and calls `lock()` again suspends forever. There is no thread identity to recognise "the same caller", and the library chose not to track coroutine identity. With an explicit `owner`, locking twice with the same owner throws `IllegalStateException` instead of hanging, which is a useful debugging aid.
- **Not owned by a thread.** The coroutine may lock on one thread and unlock on another after resuming. That is the property `ReentrantLock` lacks.
- **Cancellable.** `lock()` is a cancellable suspension. If the coroutine is cancelled while waiting, it does not acquire the lock. If cancellation races with a successful hand-off, the library releases the lock rather than leak it (the prompt cancellation guarantee). `withLock` unlocks in `finally`, so an exception or cancellation inside the block releases it.
- **`unlock` on an unlocked mutex throws** `IllegalStateException`. Prefer `withLock` over manual `lock`/`unlock` pairs.

Under the hood, recent kotlinx.coroutines versions build `Mutex` on the same lock-free semaphore algorithm as `Semaphore` (a mutex is a semaphore with one permit plus owner tracking). The uncontended path is a single compare-and-set and returns without suspending, which is why `withLock` in a hot path is cheap when there is no contention.

```mermaid
sequenceDiagram
  participant A as CoroutineA
  participant M as Mutex
  participant B as CoroutineB
  A->>M: lock, free so acquired without suspending
  B->>M: lock, taken so B suspends in FIFO queue
  A->>A: suspend inside critical section, network call
  Note over A,B: B stays suspended, its thread is free for other work
  A->>M: unlock in finally
  M->>B: hand lock to first waiter and resume B
  B->>M: unlock
```

### Why not reentrant, and what to do about it

Reentrancy for threads is cheap: the lock stores the owning thread and a hold count. A coroutine has no stable thread, and treating "the same `Job`" as the owner would make child coroutines ambiguous (is a child launched inside the critical section the owner?). The design choice is deliberate: a non-reentrant lock forces you to make the locked region explicit.

The fix is structural: split public functions that lock from private functions that assume the lock is held.

```kotlin
class Ledger {
    private val mutex = Mutex()
    private val entries = mutableListOf<Entry>()

    suspend fun add(entry: Entry) = mutex.withLock { addLocked(entry) }

    suspend fun addAll(batch: List<Entry>) = mutex.withLock {
        batch.forEach { addLocked(it) }        // not add(): that would deadlock
    }

    private fun addLocked(entry: Entry) {      // precondition: mutex held
        entries += entry
    }
}
```

### Semaphore: a counter, not a lock

`Semaphore(permits)` lets up to `permits` coroutines in at once. `acquire()` suspends when none are left; `release()` returns one; `withPermit {}` pairs them safely. Like `Mutex` it is fair, not reentrant, and cancellable while waiting. Releasing more than were acquired throws.

A semaphore with more than one permit does **not** protect shared state: three coroutines inside at once can still race. Its job is to **bound concurrency**, for example at most four uploads in flight, and unlike `limitedParallelism(4)` it keeps holding the permit while the coroutine is suspended on the network. The Dispatchers topic covers that distinction.

### `synchronized` and `ReentrantLock` inside coroutines

`synchronized` is an inline function in Kotlin. Calling a suspend function inside its block is a **compile error** ("the suspension point is inside a critical section"), because a monitor is owned by a thread and the coroutine might resume elsewhere.

`ReentrantLock.withLock {}` has no such check. This compiles and is wrong:

```kotlin
private val lock = ReentrantLock()

suspend fun refresh() = lock.withLock {
    val data = api.fetch()     // suspends; may resume on another IO thread
    cache = data
}                              // unlock() on the wrong thread: IllegalMonitorStateException
```

Even if it happens to resume on the same thread, the lock blocks every other **thread** that wants it for the whole network call, which on `Dispatchers.IO` can exhaust the pool and on the main thread is an ANR. And because the lock is reentrant per thread, a second coroutine on the holder's own thread walks straight in, so it does not even exclude.

`synchronized` is still fine for a short, non-suspending section, such as copying a small map or bumping two fields together, especially in code shared with Java callers. Keep it off the main thread path if the other side can hold the monitor for long (lock contention is a common, invisible ANR cause).

### Confinement

The cheapest synchronisation is none: make sure only one thread or one serial context ever touches the state.

- **Main-thread confinement.** UI state in a ViewModel that is only read and written from `viewModelScope` (which uses `Dispatchers.Main.immediate`) is confined. Background work returns values through `withContext`, and the assignment happens back on main.
- **Serial view.** `Dispatchers.Default.limitedParallelism(1)` runs at most one task at a time with happens-before between tasks. It serialises **execution segments**: if the code suspends in the middle, another task on the same view runs at that point. Confinement protects non-suspending accesses; a check-then-act that spans a suspension still needs a `Mutex` or a redesign.

### Atomics and compare-and-set

An atomic variable gives you single-variable read-modify-write without a lock, using the CPU's compare-and-set (CAS). On Android you use `java.util.concurrent.atomic` (`AtomicInteger`, `AtomicLong`, `AtomicBoolean`, `AtomicReference`). Kotlin's standard library also has `kotlin.concurrent.atomics` (`AtomicInt`, `AtomicLong`, `AtomicBoolean`, `AtomicReference` and arrays), introduced in Kotlin 2.1 for multiplatform code; it still requires `@OptIn(ExperimentalAtomicApi::class)`, and the `update`/`fetchAndUpdate` helpers arrived in 2.2. The kotlinx-atomicfu library remains common in multiplatform libraries.

The pattern behind every lock-free update is the CAS loop:

```kotlin
inline fun <T> AtomicReference<T>.updateAndGetCompat(transform: (T) -> T): T {
    while (true) {
        val current = get()
        val next = transform(current)               // may run more than once
        if (compareAndSet(current, next)) return next
    }
}
```

Two consequences: the transform must be **pure and cheap**, because a losing thread repeats it; and the state should be **immutable**, so that "replace the reference" is the whole update. An atomic reference to a mutable `ArrayList` protects the reference, not the list.

### `MutableStateFlow.update` is an atomic reference with observers

`update { it.copy(...) }` is the same CAS loop on the StateFlow's value (the StateFlow topic covers the mechanics). For screen state it is usually the whole answer: immutable data class, many concurrent writers, no lock. Two rules carry over from atomics: no side effects in the lambda, and no suspension in the lambda (it is not a suspend lambda, and anything slow inside increases retries).

`_state.value = _state.value.copy(...)` is **not** atomic: the read and the write are separately safe, but another writer can slip between them and its change is lost.

### Designing state holders without locks

Most production state does not need a `Mutex` if the design follows three ideas:

1. **Immutable snapshots.** State is a data class or persistent collection. Readers get a consistent value with no lock.
2. **One writer.** Either confine writes to one context, or funnel every change through one coroutine that owns the state (an actor, or an MVI reducer fed by a channel).
3. **Pure transitions.** `(State, Event) -> State`. Pure transitions can be applied with a CAS loop, replayed in tests and logged.

```mermaid
flowchart LR
  A["UI intents"] --> C["Channel of events"]
  B["Sync results"] --> C
  C --> D["Single reducer coroutine"]
  D --> E["MutableStateFlow of immutable State"]
  E --> F["UI collects"]
  E --> G["Other features read value"]
```

The actor shape (Channels topic) is the right tool when transitions themselves suspend and must be ordered, such as "refresh token, then replay queued requests". A `Mutex` is simpler for one critical section. `update {}` is simplest for one value with pure transitions.

### Concurrent collections

| Need | Use | Note |
| --- | --- | --- |
| Map shared across threads | `ConcurrentHashMap` | Use `compute`, `merge`, `putIfAbsent` for atomic per-key updates. `getOrPut` on it is a Kotlin extension that may run the factory more than once, although every caller gets the one stored value |
| Rarely written list, often iterated | `CopyOnWriteArrayList` | Each write copies the array: fine for listener lists, bad for large hot lists |
| Producer and consumer | `Channel` (coroutines) or `ConcurrentLinkedQueue` | Prefer channels inside coroutine code |
| Snapshot state | `kotlinx.collections.immutable` (`PersistentList`, `PersistentMap`) in a `StateFlow` | Cheap structural sharing, also stable for Compose |
| Legacy wrapper | `Collections.synchronizedList` | Iteration still needs `synchronized(list)` |

### Publication and `@Volatile`

`@Volatile` makes single reads and writes of a field visible across threads and stops reordering around them. It does not make `count++` atomic. It is the right tool for a flag written by one thread and read by others ("is shutdown requested") and for safe publication of an immutable object. Kotlin's `by lazy` defaults to `LazyThreadSafetyMode.SYNCHRONIZED`, which is double-checked locking done correctly; `PUBLICATION` allows the initialiser to run more than once but publishes one value; `NONE` is for confined use only.

### Testing for races

`runTest` runs everything on one thread with virtual time, so it hides data races. It is good at testing **logical** races: launch two callers, advance time so both are suspended inside the critical section, and assert only one network call happened. For data races, run the code on `Dispatchers.Default` with many coroutines and repeat the test, or use JetBrains' Lincheck, a JVM framework that explores interleavings of operations on a concurrent data structure and checks linearisability.

## Code examples

### A lost-update race and four correct fixes

```kotlin
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

// Runs `action` 100,000 times spread over 100 coroutines on Dispatchers.Default.
suspend fun massiveRun(action: suspend () -> Unit) = coroutineScope {
    repeat(100) {
        launch(Dispatchers.Default) { repeat(1_000) { action() } }
    }
}

fun main() = runBlocking {
    // Broken: unsynchronised read-modify-write from several threads.
    var plain = 0
    massiveRun { plain++ }
    println("plain = $plain")                       // usually well below 100000

    // Fix 1: atomic counter, lock-free.
    val atomic = AtomicInteger()
    massiveRun { atomic.incrementAndGet() }
    println("atomic = ${atomic.get()}")              // 100000

    // Fix 2: mutex. Correct, but coarse locking per increment is slow.
    val mutex = Mutex()
    var guarded = 0
    massiveRun { mutex.withLock { guarded++ } }
    println("mutex = $guarded")                      // 100000

    // Fix 3: confinement to a serial view. No lock, no atomic.
    val serial = Dispatchers.Default.limitedParallelism(1)
    var confined = 0
    massiveRun { withContext(serial) { confined++ } }
    println("confined = $confined")                  // 100000

    // Fix 4: StateFlow CAS loop, when observers also need the value.
    val state = MutableStateFlow(0)
    massiveRun { state.update { it + 1 } }
    println("stateflow = ${state.value}")            // 100000
}
```

For a counter, fix 1 is the obvious choice. The point of showing all four is the trade-off: the mutex suspends and hands off under contention, the serial view adds a dispatch per access, and the StateFlow adds observer notification. Choose the cheapest tool that matches the invariant.

### A race on the main thread and its fix

```kotlin
class ProfileRepository(
    private val api: ProfileApi,
    private val scope: CoroutineScope,          // application-lifetime scope with a SupervisorJob
) {
    private val mutex = Mutex()
    private var cached: Profile? = null
    private var inFlight: Deferred<Profile>? = null

    // Broken version for comparison: two concurrent callers both see null and both load.
    suspend fun profileBroken(): Profile {
        cached?.let { return it }
        return api.loadProfile().also { cached = it }
    }

    // Fixed: the check and the decision to start a load are one critical section,
    // but the network call itself runs outside the lock.
    suspend fun profile(): Profile {
        val deferred = mutex.withLock {
            cached?.let { return it }
            inFlight ?: scope.async {
                try {
                    api.loadProfile().also { loaded ->
                        mutex.withLock { cached = loaded; inFlight = null }
                    }
                } catch (t: Throwable) {
                    mutex.withLock { inFlight = null }   // allow a retry after failure
                    throw t
                }
            }.also { inFlight = it }
        }
        return deferred.await()
    }
}
```

Two design decisions to say out loud. The lock is held only for the bookkeeping, not for the network call, so readers of the cache are never stuck behind a slow request. And the load runs in an application scope, so if the first caller's screen is closed and its coroutine cancelled, the other callers still get their result. The Concurrency Patterns topic develops this into a reusable single-flight helper.

### Non-reentrancy: the deadlock and the refactor

```kotlin
class Cart {
    private val mutex = Mutex()
    private val items = mutableMapOf<String, Int>()

    suspend fun add(sku: String, qty: Int) = mutex.withLock {
        items[sku] = (items[sku] ?: 0) + qty
    }

    // Deadlock: withLock inside withLock on the same non-reentrant Mutex.
    suspend fun addBundleBroken(skus: List<String>) = mutex.withLock {
        skus.forEach { add(it, 1) }               // suspends forever on the first call
    }

    // Fix: one lock acquisition, internal helper that assumes the lock is held.
    suspend fun addBundle(skus: List<String>) = mutex.withLock {
        skus.forEach { addLocked(it, 1) }
    }

    private fun addLocked(sku: String, qty: Int) {
        items[sku] = (items[sku] ?: 0) + qty
    }

    // Debug aid: an owner turns a silent hang into an exception during development.
    suspend fun addChecked(sku: String, qty: Int, owner: Any) = mutex.withLock(owner) {
        require(sku.isNotBlank()) { "invalid sku" }
        addLocked(sku, qty)
    }
}
```

### Lock-free snapshot with `AtomicReference`

```kotlin
import java.util.concurrent.atomic.AtomicReference
import kotlinx.collections.immutable.PersistentMap
import kotlinx.collections.immutable.persistentMapOf

data class FeatureFlags(val values: PersistentMap<String, Boolean> = persistentMapOf())

class FlagStore {
    private val ref = AtomicReference(FeatureFlags())

    fun isEnabled(key: String): Boolean = ref.get().values[key] ?: false   // no lock to read

    fun override(key: String, enabled: Boolean) {
        ref.updateAndGet { current -> current.copy(values = current.values.put(key, enabled)) }
    }

    fun replaceAll(fresh: Map<String, Boolean>) {
        ref.set(FeatureFlags(persistentMapOf<String, Boolean>().putAll(fresh)))
    }
}
```

Readers always see a complete, immutable snapshot. Writers never block readers. The update lambda is pure, so retries under contention are harmless.

### Kotlin multiplatform atomics

```kotlin
import kotlin.concurrent.atomics.AtomicInt
import kotlin.concurrent.atomics.ExperimentalAtomicApi

@OptIn(ExperimentalAtomicApi::class)
class RequestIds {
    private val next = AtomicInt(0)
    fun newId(): Int = next.addAndFetch(1)
}
```

Use this in `commonMain` of a KMP module; in Android-only code `AtomicInteger` is equivalent. On JS and Wasm the type exists but there is no parallelism to protect against.

### A single-writer state holder

```kotlin
sealed interface CheckoutEvent {
    data class AddItem(val sku: String) : CheckoutEvent
    data class ApplyCoupon(val code: String) : CheckoutEvent
    data object Submit : CheckoutEvent
}

data class CheckoutState(
    val items: List<String> = emptyList(),
    val coupon: String? = null,
    val idempotencyKey: String = UUID.randomUUID().toString(),   // one per order, reused by retries
    val submitting: Boolean = false,
    val error: String? = null,
)

class CheckoutStore(
    scope: CoroutineScope,
    private val api: CheckoutApi,
) {
    private val events = Channel<CheckoutEvent>(Channel.UNLIMITED)
    private val _state = MutableStateFlow(CheckoutState())
    val state: StateFlow<CheckoutState> = _state.asStateFlow()

    init {
        // The only writer. Events are processed one at a time, in order,
        // even when a step suspends (Submit waits for the network).
        scope.launch {
            for (event in events) {
                when (event) {
                    is CheckoutEvent.AddItem ->
                        _state.update { it.copy(items = it.items + event.sku) }
                    is CheckoutEvent.ApplyCoupon ->
                        _state.update { it.copy(coupon = event.code) }
                    CheckoutEvent.Submit -> submit()
                }
            }
        }
    }

    fun dispatch(event: CheckoutEvent) {
        events.trySend(event)                  // never fails with UNLIMITED unless closed
    }

    private suspend fun submit() {
        val snapshot = _state.value
        if (snapshot.items.isEmpty()) return              // nothing to buy, or the order just went through
        _state.update { it.copy(submitting = true, error = null) }
        try {
            api.submit(snapshot.items, snapshot.coupon, snapshot.idempotencyKey)
            _state.value = CheckoutState()                // empty cart and a new key for the next order
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(submitting = false, error = e.message) }   // same key on retry
        }
    }
}
```

No `Mutex` anywhere, yet a double tap cannot create two orders. The second `Submit` waits in the channel until the first one finishes. After a success it finds an empty cart and does nothing; after a failure it is a retry with the same idempotency key, so the server can recognise an order it already accepted. A check on `submitting` would not help inside the reducer: by the time the second event is read, the flag is `false` again (it is there for the UI). To survive process death, persist the key before the first send.

### Bounding concurrency with `Semaphore`

```kotlin
class ThumbnailUploader(private val api: UploadApi) {
    private val permits = Semaphore(permits = 3)

    suspend fun uploadAll(files: List<File>): List<UploadResult> = coroutineScope {
        files.map { file ->
            async {
                permits.withPermit {             // at most 3 uploads in flight
                    api.upload(file)             // permit held across this suspension
                }
            }
        }.awaitAll()                             // results in input order
    }
}
```

### Testing a logical race with virtual time

```kotlin
@Test
fun concurrentCallersShareOneLoad() = runTest {
    var calls = 0
    val api = object : ProfileApi {
        override suspend fun loadProfile(): Profile {
            calls++
            delay(1_000)                         // virtual time: both callers are inside
            return Profile("ada")
        }
    }
    val repo = ProfileRepository(api, backgroundScope)

    val a = async { repo.profile() }
    val b = async { repo.profile() }

    assertEquals("ada", a.await().name)         // awaiting lets virtual time run
    assertEquals("ada", b.await().name)
    assertEquals(1, calls)                      // fails with profileBroken(): calls == 2
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Everything runs on `Dispatchers.Main`, so there are no races."** There are no data races, but there are races across suspension points. Any check-then-act with a `suspend` call in between lets another coroutine run the same check. Duplicate network calls from double taps and from two collectors starting at once are this bug.

> [!TRAP]
> **"`Mutex` is like `synchronized`."** It differs in four ways that matter: it suspends rather than blocks, it is not reentrant (nested `withLock` deadlocks), it is not tied to a thread (unlock can happen on another thread), and it is fair. Saying "not reentrant" unprompted is a strong signal.

> [!TRAP]
> **"`ReentrantLock.withLock` around a suspend call is fine because it compiles."** The compiler only rejects suspension inside `synchronized`. A `ReentrantLock` held across suspension blocks other callers' threads for the whole wait and can be unlocked from a different thread, which throws `IllegalMonitorStateException`. Use `Mutex`.

> [!TRAP]
> **"`limitedParallelism(1)` makes my suspend function atomic."** It serialises execution segments. At every suspension point inside the function, another task on the same view may run. It protects non-suspending accesses only.

> [!TRAP]
> **"`_state.value = _state.value.copy(...)` is safe because StateFlow is thread safe."** The read and the write are each atomic, the pair is not. Concurrent writers lose updates. Use `update {}` with a pure lambda.

> [!TRAP]
> **"`Semaphore(5)` protects my list."** A semaphore with five permits lets five coroutines mutate the list at once. Semaphores bound concurrency; they are not mutual exclusion unless the permit count is one, in which case use `Mutex`.

> [!TRAP]
> **"`@Volatile var count` makes `count++` safe."** Volatile gives visibility and ordering for single reads and writes. `count++` is read, add, write: three steps, still racy. Use `AtomicInteger`.

> [!WARNING]
> **Holding a lock during I/O.** `mutex.withLock { api.fetch() }` serialises every caller behind the slowest request, and if the request has no timeout, one hung socket freezes every feature that needs the lock. Keep network calls outside the critical section and lock only the bookkeeping, or use an in-flight `Deferred` so callers share one request without waiting on a lock.

> [!WARNING]
> **`ConcurrentHashMap.getOrPut` can run its factory twice.** It is a Kotlin extension (get, then compute, then `putIfAbsent`). All callers end up with the same stored value, but two threads can both compute and one result is discarded, which is a real bug if the factory opens a connection. Use `computeIfAbsent` for synchronous factories, and a `Mutex` plus a map of `Deferred` for suspending ones.

> [!WARNING]
> **Side effects inside `update {}` or `updateAndGet`.** The lambda can run several times under contention. Logging, analytics or emitting to another flow from inside it produces duplicates in production only, under load.

## Interview questions

### Q1. Coroutines are often described as "sequential by default". Why do they still have race conditions?

Because "sequential" describes one coroutine, not the program. Inside one coroutine, code runs in order and the library guarantees happens-before across suspensions, even if it resumes on another thread. But many coroutines run concurrently: on `Dispatchers.Default` or `IO` they run on several threads in parallel, which gives classic data races on shared fields. And even confined to one thread, coroutines interleave at every suspension point, which gives logical races: a coroutine checks a condition, suspends on a network call, and another coroutine changes the state before the first one acts.

So there are two questions to ask of any shared state: can two threads touch it at the same time, and is any invariant held across a `suspend` call? The fixes differ: the first needs synchronisation or confinement, the second needs the invariant to cover the suspension (a `Mutex`) or a redesign (an in-flight `Deferred`, a single writer).

### Q2. What is a race across a suspension point? Give an Android example.

It is a check-then-act sequence with a suspension in between. The classic example is a lazily loaded cache in a repository called from two ViewModels:

```kotlin
suspend fun config(): Config {
    cached?.let { return it }           // both callers see null
    return api.fetchConfig().also { cached = it }   // both fetch
}
```

Everything runs on the main thread, there is no data race, and yet two requests go out. Another common one is a "submit" button: the ViewModel checks `!state.submitting`, launches, and a double tap gets in before the flag is set because the flag is set after a suspension. The fix is either to make the check and the state change happen before any suspension (set `submitting = true` synchronously first), to hold a `Mutex` across the decision, or to keep a reference to the in-flight work and have later callers join it.

### Q3. How does `Mutex` differ from `synchronized`?

| | `synchronized` | `Mutex` |
| --- | --- | --- |
| Waiting | Blocks the thread | Suspends the coroutine, thread is free |
| Suspension inside | Compile error | Allowed, that is the point |
| Reentrant | Yes | No |
| Owner | The thread | Nobody (optional `owner` token for checks) |
| Fairness | Not guaranteed | FIFO |
| Cancellation | Not applicable | `lock()` is cancellable while waiting |
| Cost uncontended | Very cheap | One CAS, very cheap |

The practical rule: `synchronized` for tiny, non-suspending sections, often in Java-facing code; `Mutex` when the critical section needs to call suspend functions or when waiting should not hold a thread. In most app code neither is needed, because confinement or `StateFlow.update` covers it.

### Q4. Why is `Mutex` not reentrant, and how do you avoid deadlocking on it?

A reentrant lock needs to recognise "the current holder is calling again". For threads that is the thread identity. A coroutine has no stable thread, and using the `Job` as identity is ambiguous: should a child launched inside the critical section count as the owner? The library avoids that question and keeps `Mutex` simple and explicit.

To avoid deadlocks: acquire the lock only at public entry points, and have private helpers that assume it is held (name them `fooLocked` or document the precondition). Never call a public locking function from inside a locked region. During development, pass an `owner`: locking twice with the same owner throws instead of hanging. Across several mutexes, always acquire them in a fixed global order, exactly as with thread locks.

> [!SENIOR]
> Point out that a deadlock in coroutines is quieter than a thread deadlock: no thread is stuck, so thread dumps look healthy and there is no ANR. The symptom is a feature that silently never completes. `DebugProbes.dumpCoroutines()` shows coroutines suspended in `Mutex.lock`, but it works only on the JVM, not on the Android runtime, so you reproduce the hang in a unit test; on a device, a `withTimeout` with logging around the suspect section is the practical detector.

### Q5. Why is calling a suspend function inside `synchronized` rejected, and why is `ReentrantLock` across suspension a bug?

A JVM monitor is owned by a thread. If a coroutine suspended while holding it, it might resume on another thread, which would then exit a monitor it does not own, and meanwhile the original thread still holds it. Kotlin turns this into a compile error for `synchronized`.

`ReentrantLock` is a library class, so the compiler cannot check it. Holding it across `delay` or a network call has two problems: other callers block their threads for the entire wait (on `IO` that drains the pool, on main it is an ANR), and if the coroutine resumes on a different thread, `unlock()` throws `IllegalMonitorStateException` because that thread is not the owner. `Mutex` exists precisely to give a lock that survives suspension.

### Q6. When would you use a `Semaphore` rather than a `Mutex`?

When the goal is to limit how many coroutines do something at the same time, not to protect a piece of state. Examples: at most three concurrent uploads, at most one heavy image decode per core, respecting a server's concurrency limit. A semaphore holds its permit across suspension, so it bounds in-flight network calls, which `limitedParallelism(n)` does not (a suspended Retrofit call frees its slot on a limited dispatcher).

A semaphore with more than one permit gives no mutual exclusion, so the work inside must itself be safe to run concurrently. A semaphore with one permit is a mutex without owner checks; use `Mutex` for clarity.

### Q7. What is thread confinement and how do you achieve it with coroutines?

Confinement means only one thread, or one serial execution context, ever touches some state, so it needs no locks. With coroutines there are two common forms. Main-thread confinement: a ViewModel's state is read and written only from `viewModelScope`, which runs on `Dispatchers.Main.immediate`; background work is done in `withContext(io)` and returns a value, and the assignment happens back on main. Serial confinement: `Dispatchers.Default.limitedParallelism(1)` gives a view that runs one task at a time with happens-before between tasks, which is the modern replacement for `newSingleThreadContext`.

The caveat that matters: confinement serialises execution segments. If the confined code suspends halfway through an update, other tasks on the same context run at that point. So confinement is perfect for non-suspending accesses and must be combined with a `Mutex` or a single-writer design when an invariant spans a suspension.

### Q8. How does `MutableStateFlow.update {}` stay correct with concurrent writers?

It is a compare-and-set loop: read the current value, compute `function(current)`, and try to swap it in only if the value is still `current`. If another writer won the race, it reads the new value and runs the function again. Nothing blocks, and no update is lost.

Two requirements follow. The lambda must be pure, because it can run more than once; side effects there duplicate under contention. And it should be fast, because a slow lambda widens the window for conflicts. The value should be immutable (a data class with `copy`), otherwise "compare" sees the same reference while its contents changed, and the CAS protects nothing. StateFlow also conflates and compares with `equals`, so an update that produces an equal value notifies no one.

### Q9. Atomics, `Mutex` or confinement: how do you choose?

By the shape of the invariant. One variable with a simple transition (counter, flag, swapping an immutable snapshot): an atomic, or `StateFlow.update` if it is observed. Several variables that must change together, with no suspension in between: confinement to a serial context, or a short `synchronized` block if you are not in coroutine code. A critical section that must include a suspend call, such as "check cache, if empty load, then store": a `Mutex`, ideally holding it only for the bookkeeping. A complex state machine whose transitions suspend and must be strictly ordered: a single-writer actor.

> [!SENIOR]
> A senior answer adds the cost and failure modes. Atomics never block, but under very heavy contention with slow lambdas a writer can retry many times and waste CPU. A `Mutex` around I/O couples unrelated callers to the slowest request. Confinement adds a dispatch per access. An actor adds a queue whose length you must think about (unbounded queues hide overload). Pick the least powerful tool that is correct, and document which one each class uses.

### Q10. What is the difference between `@Volatile` and an atomic?

`@Volatile` guarantees visibility and ordering for single reads and writes of a field: a write by one thread is seen by subsequent reads in other threads, and the compiler and CPU do not reorder around it. It gives no atomicity for compound operations. `count++` on a volatile field still loses increments.

An atomic (`AtomicInteger`, `AtomicReference`) gives volatile semantics plus atomic read-modify-write through CAS (`incrementAndGet`, `compareAndSet`, `updateAndGet`). Use volatile for a flag with one writer or for publishing an immutable object; use an atomic for anything that reads and then writes based on what it read.

### Q11. How do you share a mutable collection safely between coroutines?

First, try not to: keep an immutable collection in a `StateFlow` or `AtomicReference` and replace it on every change (`kotlinx.collections.immutable` makes replacement cheap through structural sharing). Readers then iterate a snapshot with no locking and no `ConcurrentModificationException`.

If a mutable collection is needed, pick a concurrent one for the access pattern: `ConcurrentHashMap` with `compute`, `merge` or `computeIfAbsent` for per-key atomic updates; `CopyOnWriteArrayList` for listener lists that are rarely written; a `Channel` for queues. If the collection must change together with other state, or the update calls a suspend function, guard it with a `Mutex` or confine it. Watch for `getOrPut` on a `ConcurrentHashMap`, whose factory may run more than once, and for `Collections.synchronizedList`, whose iteration still needs an explicit lock.

### Q12. What happens to a `Mutex` if the coroutine holding it is cancelled? And one that is waiting?

If the holder is cancelled inside `withLock`, the cancellation surfaces as a `CancellationException` at its next suspension point (or the block finishes if it does not suspend), and `withLock`'s `finally` releases the lock. That is why `withLock` should be preferred over manual `lock`/`unlock`: a manual pair without `try`/`finally` leaks the lock on cancellation and every later caller suspends forever.

If a waiter is cancelled, its `lock()` throws `CancellationException` and it never acquires the lock; it is removed from the queue. If cancellation races with the hand-off, the library guarantees the lock is not leaked: either the coroutine gets the lock and continues, or the lock goes back to the mutex for the next waiter.

### Q13. How would you design a ViewModel's state so it needs no locks?

Make the state one immutable data class in a `MutableStateFlow`, exposed as `StateFlow`. Write to it only with `update {}` and pure transformations, so concurrent writes from several launched coroutines never lose updates. Do I/O in suspend calls that return values (repositories are main-safe), and apply results with `update`. For operations that must not overlap, such as submit, flip the guarding flag synchronously before the first suspension, or keep a `Job` reference and ignore or cancel duplicates.

If transitions get complex and must be ordered even when they suspend, move to a reducer: intents go into a `Channel`, one coroutine processes them in order and is the only writer. That is MVI, and its concurrency benefit is exactly the single writer.

### Q14. Two coroutines transfer money between accounts, each protected by its own `Mutex`. What can go wrong and how do you fix it?

Deadlock by lock ordering. Transfer A to B locks A then B; a simultaneous transfer B to A locks B then A. Each holds one mutex and suspends waiting for the other, forever. Nothing crashes and no thread is blocked, so it is invisible except that both transfers never finish.

```kotlin
suspend fun transfer(from: Account, to: Account, amount: Long) {
    require(from.id != to.id) { "same account" }     // would lock one mutex twice and hang
    val (first, second) = if (from.id < to.id) from to to else to to from
    first.mutex.withLock {
        second.mutex.withLock {
            check(from.balance >= amount) { "insufficient funds" }
            from.balance -= amount
            to.balance += amount
        }
    }
}
```

Fixes, in order of preference: acquire locks in a global order (by a stable id); use one lock for the ledger if throughput allows; or redesign around a single writer (all transfers go through one actor or a database transaction). On Android the realistic answer is often the last: such invariants belong in a Room transaction, which the database serialises for you.

### Q15. How do you test code for concurrency bugs?

Split it by kind. For logical races, use `runTest` with fakes that `delay`: start two callers with `async`, advance virtual time so both are suspended inside the risky region, and assert invariants such as "the API was called once". Virtual time makes these tests fast and deterministic.

For data races, `runTest` is the wrong tool because it is single threaded. Run the code on real dispatchers (`Dispatchers.Default`) with many coroutines and many iterations, and assert totals. Better, use Lincheck for data structures: you declare operations and it explores interleavings and checks the results are linearisable. Alongside tests, StrictMode in debug builds finds blocking calls on the main thread, and `DebugProbes` in JVM tests finds coroutines suspended forever.

> [!SENIOR]
> Mention what you do in review rather than test: every class that holds mutable state documents its threading policy in one line ("confined to main", "guarded by `mutex`", "immutable"), and a reviewer checks each new field against it. Most concurrency bugs are policy drift, not clever interleavings.

### Q16. Is `by lazy` thread safe? What are the modes?

The default is `LazyThreadSafetyMode.SYNCHRONIZED`: the initialiser runs under a lock with double-checked locking until it succeeds once (if it throws, the next access tries again), and the value is safely published. `PUBLICATION` lets several threads run the initialiser concurrently but only the first result is kept, which avoids a lock and suits idempotent, cheap initialisers. `NONE` has no synchronisation and is for values confined to one thread, such as a view's lazily created helper used only on main.

Two traps: a `SYNCHRONIZED` lazy whose initialiser does slow I/O blocks every other thread that touches it (including main, which is an ANR); and the initialiser cannot call suspend functions. For a suspending lazy value, keep a `Deferred` from `scope.async(start = CoroutineStart.LAZY)` or use the single-flight pattern.

### Q17. A crash report shows `ConcurrentModificationException` in a `forEach` over a list in a repository. Walk me through your fix.

The list is being mutated while another coroutine or thread iterates it. Even on one thread it can happen if the iteration body calls back into code that mutates the list. First I find the writers and readers and their contexts: often a `mutableListOf` written from an `IO` coroutine and read from main, or a listener list modified during dispatch.

The fix depends on the access pattern. If readers mostly iterate and writes are rare (listeners), `CopyOnWriteArrayList`. If the list is state, replace it with an immutable list in a `StateFlow` or `AtomicReference` and write with `update { it + item }`, so every reader iterates a snapshot. If writes and reads must be coordinated with other state, confine all access to one context. I would not wrap it in `synchronized` and move on: that fixes the crash but leaves iteration under a lock, which is a latent ANR if main iterates while I/O holds the lock.

### Q18. How do you protect a non-thread-safe SDK object that must be called from coroutines on several dispatchers?

Confine it. If the SDK only requires "one caller at a time", wrap it in a class that routes every call through `withContext(serialView)`, where `serialView = Dispatchers.IO.limitedParallelism(1)`. If the SDK requires the **same thread** every time (thread-affine, for example it uses `ThreadLocal`s or a native handle created on its thread), a serial view is not enough because it may use different pool threads; use a dedicated single thread (`Executors.newSingleThreadExecutor().asCoroutineDispatcher()`) and close it on shutdown.

If a single SDK operation must span several calls with suspension between them, add a `Mutex` around the sequence, because confinement only serialises segments. I would also hide the SDK behind an interface so the rest of the app never sees the threading rules.

## Problem solving

### Problem 1: A thread-safe cache with TTL and one load per key

Write a `SuspendingCache<K, V>` with `suspend fun get(key: K): V`. Values expire after a TTL. Concurrent callers for the same key must trigger only one load. A slow load for one key must not block callers for other keys. A failed load must not be cached. A cancelled caller must not cancel the load others are waiting for.

#### Solution

```kotlin
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.time.Duration
import kotlin.time.TimeMark
import kotlin.time.TimeSource

class SuspendingCache<K : Any, V>(
    private val scope: CoroutineScope,                 // application scope, SupervisorJob inside
    private val ttl: Duration,
    private val timeSource: TimeSource = TimeSource.Monotonic,
    private val loader: suspend (K) -> V,
) {
    private class Entry<V>(val value: V, val loadedAt: TimeMark)

    private val mutex = Mutex()
    private val values = HashMap<K, Entry<V>>()
    private val inFlight = HashMap<K, Deferred<V>>()

    suspend fun get(key: K): V {
        val deferred = mutex.withLock {
            values[key]?.let { entry ->
                if (entry.loadedAt.elapsedNow() < ttl) return entry.value
                values.remove(key)
            }
            inFlight.getOrPut(key) { startLoad(key) }   // plain HashMap under our lock: safe
        }
        return deferred.await()       // cancelling this caller cancels only its await
    }

    suspend fun invalidate(key: K) {
        mutex.withLock {
            values.remove(key)
            inFlight.remove(key)      // a load that started before this must not be cached
        }
    }

    private fun startLoad(key: K): Deferred<V> =
        scope.async {
            val self = coroutineContext.job
            try {
                val value = loader(key)                         // outside the lock
                mutex.withLock {
                    if (inFlight[key] === self) {               // not invalidated meanwhile
                        values[key] = Entry(value, timeSource.markNow())
                        inFlight.remove(key)
                    }
                }
                value
            } catch (t: Throwable) {
                withContext(NonCancellable) {
                    mutex.withLock { if (inFlight[key] === self) inFlight.remove(key) }
                }
                throw t                                         // failures are not cached
            }
        }
}
```

Why it meets each requirement:

- **One load per key**: the decision "is a load running" and registering the `Deferred` happen in one critical section, so the second caller always finds the first one's `Deferred`.
- **No blocking across keys**: the lock covers only map bookkeeping, never the loader. A slow key does not hold the mutex.
- **Failures not cached**: the `catch` removes the in-flight entry and rethrows; the next caller starts a fresh load. Cleanup runs in `NonCancellable` so a cancelled load still removes its entry.
- **Caller cancellation isolated**: the load runs in `scope`, not in the caller. Cancelling a caller cancels its `await` only. If the whole app scope is cancelled, the load is cancelled too, which is correct.

Two details worth mentioning. `getOrPut` is safe here because it runs on a plain `HashMap` inside the mutex; on a `ConcurrentHashMap` without a lock, two callers could each start a load. And the load may begin running before `getOrPut` has stored its `Deferred`, which is harmless: its own `withLock` waits until `get` releases the mutex. For production, add a max size (LRU); in tests, pass `testScheduler.timeSource`. Complexity: O(1) average per call, memory O(keys).

### Problem 2: Find the concurrency bugs

```kotlin
class DownloadManager(private val api: Api) {
    private val active = mutableMapOf<String, Job>()
    private val lock = ReentrantLock()
    private var completed = 0
    private val scope = CoroutineScope(Dispatchers.IO)

    fun start(id: String) {
        if (active[id] != null) return
        active[id] = scope.launch {
            lock.withLock {
                val bytes = api.download(id)          // suspend
                save(id, bytes)
            }
            completed++
            active.remove(id)
        }
    }

    fun cancelAll() = active.values.forEach { it.cancel() }
}
```

#### Solution

The bugs, in order of severity:

1. **`ReentrantLock` held across a suspend call.** Every download is serialised behind one lock, threads block on `IO` for the whole transfer, and `unlock()` may run on a different thread and throw `IllegalMonitorStateException`.
2. **`active` is a plain, unsynchronised map touched from the caller's thread (`start`, `cancelAll`) and from `IO` threads (`remove`).** Data race: corrupted map or `ConcurrentModificationException` in `cancelAll`.
3. **`completed++` from several `IO` threads.** Lost increments.
4. **Check-then-act in `start`.** Two quick calls with the same id can both pass the `null` check if called from different threads.
5. **`active[id] = scope.launch { ... active.remove(id) }`.** If the job finishes very fast on another thread, `remove` can run before the assignment, leaving a dead job in the map forever.
6. **No `SupervisorJob`, no cancellation of the scope, no error handling.** One failed download is an uncaught exception, which crashes an Android app; even with a handler installed, it cancels the scope and every later `launch` is dead on arrival.

A corrected version confines all bookkeeping to one serial context and keeps I/O outside it:

```kotlin
class DownloadManager(
    private val api: Api,
    private val store: FileStore,
    parentScope: CoroutineScope,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val scope = CoroutineScope(parentScope.coroutineContext + SupervisorJob(parentScope.coroutineContext[Job]))
    private val bookkeeping = Dispatchers.Default.limitedParallelism(1)
    private val downloadPermits = Semaphore(3)            // bounded parallel downloads

    private val active = HashMap<String, Job>()           // confined to `bookkeeping`
    private val _completed = MutableStateFlow(0)
    val completed: StateFlow<Int> = _completed.asStateFlow()

    fun start(id: String) {
        scope.launch(bookkeeping) {
            if (active[id]?.isActive == true) return@launch           // check and act, no suspension between
            val job = scope.launch(io) {
                try {
                    downloadPermits.withPermit {
                        store.save(id, api.download(id))
                    }
                    _completed.update { it + 1 }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // report the failure for this id; it must not crash the app
                }
            }
            active[id] = job
            job.invokeOnCompletion {                                  // also runs if cancelled before starting
                scope.launch(bookkeeping) { active.remove(id, job) }  // removes only this job's entry
            }
        }
    }

    fun cancelAll() {
        scope.launch(bookkeeping) { active.values.toList().forEach { it.cancel() } }
    }
}
```

The map is only touched on `bookkeeping`, and each access block is non-suspending, so confinement is enough. The removal is dispatched to `bookkeeping`, so it can only run after the block that registered the job. It uses `invokeOnCompletion` rather than a `finally` inside the job, because a job cancelled before it starts never runs its body and would stay in the map forever. The semaphore replaces the global lock and allows three downloads in parallel instead of one. The counter is a `StateFlow` updated with CAS, which also lets the UI observe it. The child scope gets its own `SupervisorJob` parented to the caller's job, so one failure does not kill the manager, and cancelling the parent still stops everything.

### Problem 3: Make `refreshToken` safe

An OkHttp `Authenticator` (called on OkHttp threads, blocking) and a coroutine-based API client both need a fresh token. When several requests get `401` at once, only one refresh may happen, and the others must use its result. Implement a `TokenStore` usable from both worlds.

#### Solution

```kotlin
class TokenStore(
    private val authApi: AuthApi,                 // suspend fun refresh(refreshToken: String): Tokens
    private val persistence: TokenPersistence,    // suspend read and write, encrypted storage
) {
    private val mutex = Mutex()
    @Volatile private var tokens: Tokens? = null

    suspend fun current(): Tokens? = tokens ?: mutex.withLock {
        tokens ?: persistence.read().also { tokens = it }
    }

    /** Returns a token newer than [rejected], refreshing at most once for concurrent callers. */
    suspend fun refreshAfter(rejected: String): Tokens? = mutex.withLock {
        val now = tokens ?: persistence.read()
        if (now == null) return null                                   // logged out
        if (now.access != rejected) return now.also { tokens = it }    // someone already refreshed
        try {
            withContext(NonCancellable) {                              // a cancelled caller must not lose a rotated token
                authApi.refresh(now.refresh).also { persistence.write(it); tokens = it }
            }
        } catch (e: HttpException) {
            if (e.code() == 400 || e.code() == 401) {                  // refresh token rejected (OAuth: 400 invalid_grant)
                persistence.clear(); tokens = null
                return null
            }
            throw e                                                    // transient: stay logged in, let caller decide
        }
    }
}

class TokenAuthenticator(private val store: TokenStore) : Authenticator {
    override fun authenticate(route: Route?, response: Response): Request? {
        if (response.request.header("X-Retry-Auth") != null) return null     // already retried once
        val rejected = response.request.header("Authorization")?.removePrefix("Bearer ") ?: return null
        // OkHttp calls this on its own thread and expects a blocking answer.
        val fresh = try {
            runBlocking { store.refreshAfter(rejected) } ?: return null
        } catch (e: HttpException) {
            throw IOException("token refresh failed", e)              // anything but IOException would crash here
        }
        return response.request.newBuilder()
            .header("Authorization", "Bearer ${fresh.access}")
            .header("X-Retry-Auth", "1")
            .build()
    }
}
```

The key idea is **compare with what was rejected**. The first caller holding the mutex sees its rejected token is still current and refreshes. Every queued caller then acquires the mutex in FIFO order, sees the token has changed, and returns the new one without another network call.

Here the mutex is deliberately held across the refresh call, unlike Problem 1, because the invariant really is "only one refresh at a time, and nobody reads half-rotated state". It is acceptable because refreshes are rare and short, and the Retrofit call should have a timeout. `runBlocking` in the authenticator is acceptable only because OkHttp's authenticator runs on an OkHttp worker thread and is itself blocking by contract; never call this path from the main thread. Persisting the rotated refresh token inside the lock, in `NonCancellable`, matters: if the caller is cancelled or the process dies after the server rotated it but before you saved it, the user is logged out. `NonCancellable` closes the first gap and keeps the second as short as possible. The Retrofit and OkHttp topic covers the interceptor side.

## Recap

- Two kinds of race: data races need several threads; races across suspension points happen even on `Dispatchers.Main`. Name both.
- Inside one coroutine, kotlinx.coroutines guarantees happens-before across suspensions. Between coroutines, nothing is guaranteed.
- `Mutex` suspends instead of blocking, is fair, is not reentrant (nested `withLock` deadlocks) and is not tied to a thread. Prefer `withLock` and lock only bookkeeping, not I/O, unless the invariant demands it.
- `Semaphore` bounds concurrency and holds permits across suspension; it is not mutual exclusion.
- `synchronized` cannot contain suspension (compile error); `ReentrantLock` across suspension compiles and is a bug.
- `limitedParallelism(1)` confines non-suspending accesses; it serialises segments, not whole suspend functions.
- Atomics and `StateFlow.update` are CAS loops: pure, fast lambdas over immutable values. `value = value.copy()` loses updates.
- Best design needs no locks: immutable snapshots, one writer, pure transitions. Use an actor or reducer when transitions suspend and must be ordered.
- `ConcurrentHashMap.getOrPut` may run its factory twice; prefer `computeIfAbsent`, or a `Mutex` plus a map of `Deferred` for suspending loads.
- Test logical races with `runTest` and virtual time, data races with real dispatchers or Lincheck, and document every class's threading policy.
