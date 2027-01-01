---
title: Thread Safety & Synchronization
summary: Race conditions versus data races, the exclusivity rule, Thread Sanitizer, every lock iOS offers from NSLock to Mutex and Atomic, deadlocks, priority inversion and how to choose between locks, queues and actors.
level: advanced
tags: [swift, concurrency, locks, mutex, atomics, thread-safety, gcd, actors]
checked: 2026-12-23
---

## Overview

The backup screen stops at 98 of 100 photos and never shows "Done", although all 100 photos are on the server. The counter looks protected: its property wrapper takes a lock for every read and for every write. Thread Sanitizer runs on the same code and reports nothing.

```swift
final class BackupProgress: @unchecked Sendable {
    @Atomic var uploaded = 0   // a lock inside get, a lock inside set

    func photoFinished() {     // called from several threads
        uploaded += 1
        if uploaded == 100 { showDone() }
    }
}
```

`+=` is a read followed by a write, and the lock is open between them. Two threads both read 41, both write 42, and one photo is never counted. Every access is safe, so the tool has nothing to report, and the sequence is still wrong. The `@Atomic` example below shows the fix.

Thread safety means that a piece of state stays correct when more than one thread can touch it. On iOS that is every app: the main thread, GCD worker threads, URLSession delegate queues, the Swift concurrency cooperative pool and framework callbacks all run at the same time on a multi-core CPU.

Swift 6 moved most of this problem into the compiler. Actors and `Sendable` checking stop most data races before the code ships. Interviews still go deep here, for three reasons:

1. Most production codebases still mix GCD, delegate callbacks, Objective-C and Swift concurrency, and the compiler cannot check the old parts.
2. Actors are not always the right tool. Synchronous APIs, hot paths and C callbacks need a lock, and choosing the wrong lock causes crashes or priority inversions.
3. A senior engineer must explain why something is safe, down to atomicity, memory ordering, lock ownership and the scheduler.

This topic covers race conditions and data races, Swift's exclusivity rule, Thread Sanitizer, each lock available on Apple platforms, deadlock, priority inversion and a decision table for locks versus serial queues versus actors.

## How it works under the hood

### Race condition versus data race

The two terms are often used as synonyms. They are not, and interviewers like to check.

| | Data race | Race condition |
| --- | --- | --- |
| Definition | Two threads access the same memory at the same time, at least one writes, and nothing orders the accesses | The result depends on the timing or order of events |
| Level | Memory model | Program logic |
| Consequence | Undefined behaviour: torn values, crashes in `swift_release`, corrupted collections | Wrong but well-defined result: double booking, lost update, stale UI |
| Detected by | Thread Sanitizer, the Swift 6 compiler | Tests, reasoning, logs. No tool finds all of them |
| Fixed by | Synchronisation: lock, serial queue, actor, atomic | Making the whole check-then-act sequence one atomic step |

You can have either without the other. An actor removes every data race on its state, yet a method that reads a balance, awaits a network call, then writes the balance has a race condition (see the actors topic on reentrancy). Conversely, two threads that both write `true` into the same `Bool` flag without a lock have a data race even though the logic would be fine.

### Atomicity and read-modify-write

`counter += 1` is three operations: load, add, store. Two threads can both load 41 and both store 42, losing an update. Making each of the three steps safe on its own does not help. Only the whole sequence, held under one lock or done as one atomic instruction (`ldadd` on ARM64), is correct.

The same applies to bigger sequences:

- `if cache[key] == nil { cache[key] = load() }` is check-then-act.
- `array.append(x)` on a Swift array is a read of the buffer, a possible reallocation and a write of the count.
- `dictionary[key, default: 0] += 1` is a read and a write.

Swift collections are value types with copy-on-write. The reference count on the buffer is atomic, but the uniqueness check and the mutation are not one atomic step, so a shared `var array` mutated from two threads corrupts memory or crashes in `swift_retain`/`swift_release`.

### The memory model in one paragraph

ARM64 is a weakly ordered architecture. Without synchronisation, a write on one core can become visible to another core later than a write that came after it in program order. Locks, queues and actors all contain the barriers (acquire on lock, release on unlock) that make writes inside the critical section visible to the next owner. This is why "just reading" shared state without a lock is still a data race: you may see a pointer to an object whose fields are not yet visible. Atomics let you pick the ordering explicitly (`relaxed`, `acquiring`, `releasing`, `sequentiallyConsistent`), which is powerful and easy to get wrong.

### The Swift exclusivity rule

Swift enforces **exclusive access to memory** (SE-0176): a modifying access to a variable (an `inout` argument, a `mutating` method call, an assignment) cannot overlap with any other access to the same variable.

- For local variables and value-type properties, the compiler proves it statically: `swap(&numbers[0], &numbers[1])` does not compile ("overlapping accesses to 'numbers'"). Use `numbers.swapAt(0, 1)`.
- For class properties, globals, `static` variables and variables captured by escaping closures, the compiler inserts **dynamic checks**. These run in release builds too (since Swift 5) and trap with "Simultaneous accesses to 0x..., but modification requires exclusive access".

The trap catches overlapping access on **one thread**, for example a `mutating` method on a stored property that calls a closure that reads the same property. The dynamic tracking uses a per-thread access set, so it is **not a data race detector**. Two threads racing on the same property usually do not trap; they corrupt memory. For that you need Thread Sanitizer or compile-time checking.

### Thread Sanitizer

Thread Sanitizer (TSan) instruments every memory access and keeps shadow memory that records which thread last touched each 8-byte word, with vector clocks to know whether two accesses are ordered by a lock, queue or atomic. When two accesses are not ordered and one is a write, it reports both stacks.

- Enable it in the scheme: Run or Test, Diagnostics, Thread Sanitizer. Command line: `xcodebuild test -enableThreadSanitizer YES`.
- It runs on macOS and on the 64-bit Simulator, not on a physical iOS device.
- Typical overhead is 2x to 20x CPU and 5x to 10x memory. It cannot run together with Address Sanitizer.
- It only finds races in code paths that actually ran. A race behind a rare timing path stays invisible unless a test exercises it, so stress tests that hammer an object from `DispatchQueue.concurrentPerform` are worth writing.

The **Thread Performance Checker** (Xcode 14+, also under Diagnostics) is a different tool: it flags priority inversions and main-thread I/O at runtime without the TSan overhead.

### The locks available on Apple platforms

| Primitive | Availability | Recursive | Owner tracked (priority donation) | Notes |
| --- | --- | --- | --- | --- |
| `NSLock` | All | No | Yes (wraps `pthread_mutex`) | Objective-C object, `withLock` in Swift. Must unlock on the locking thread |
| `NSRecursiveLock` | All | Yes | Yes | Same thread may lock again. Hides design problems |
| `@synchronized` (Obj-C) | All | Yes | Yes | Hash table of recursive mutexes keyed by object. Slowest lock |
| `pthread_mutex_t` | All | Optional | Yes | Same address rules as `os_unfair_lock` in Swift |
| `os_unfair_lock` | iOS 10+ | No | Yes | Smallest and fastest. Traps on recursive lock or unlock from another thread |
| `OSAllocatedUnfairLock` | iOS 16+ | No | Yes | Heap-allocated wrapper that is safe in Swift, can own state |
| `Mutex<Value>` (Synchronization) | iOS 18+ | No | Yes | Noncopyable, owns its value, `Sendable`, built on `os_unfair_lock` on Darwin |
| `Atomic<Value>` (Synchronization) | iOS 18+ | n/a | n/a | Lock-free single-word operations with explicit memory ordering |
| `DispatchSemaphore` | All | n/a | **No** | A counter, not a lock. No priority donation |
| `NSCondition`, `pthread_cond_t` | All | No | Yes for the mutex, no for waiting | Wait until a predicate becomes true |
| Serial `DispatchQueue` | All | n/a | Yes (QoS override) | Mutual exclusion by running blocks one at a time |
| `actor` | iOS 13+ (back-deployed) | n/a | Yes (actor escalation) | Async-only access, reentrant, compiler checked |

### Why `os_unfair_lock` must not be a stored property used with `&`

`os_unfair_lock` is a C struct whose identity is its **address**. The kernel tracks waiters by that address. In Swift:

```swift
final class Broken {
    private var lock = os_unfair_lock()   // ❌ address is not stable
    func work() {
        os_unfair_lock_lock(&lock)        // `&lock` may point to a temporary copy
        defer { os_unfair_lock_unlock(&lock) }
    }
}
```

Swift does not guarantee that `&property` passes the property's real storage. For a class property it usually does today, but the language allows the compiler to materialise a temporary, copy the value in, pass the temporary's address and copy it back. Two threads could then lock two different temporaries, which is no lock at all. Apple's guidance is explicit: allocate the lock with a stable address (`UnsafeMutablePointer<os_unfair_lock>`), or use `OSAllocatedUnfairLock` or `Mutex`, which do that for you. The same rule applies to `pthread_mutex_t` and to any C struct used as a synchronisation primitive.

### Mutex and Atomic in the Synchronization module

Swift 6 added the `Synchronization` module (iOS 18+, macOS 15+):

- `Mutex<Value>` is a `~Copyable` struct that **owns** the protected value. The only way to reach the value is `withLock { (value: inout Value) in ... }`, so you cannot forget to take the lock. Because it is noncopyable it has a stable identity: store it as a `let` in a class, a global or a `static`. It is `Sendable` regardless of `Value`, because the API transfers the value in and out with `sending`. The closure is synchronous: you cannot `await` while holding it.
- `Atomic<Value>` wraps a single word (`Int`, `UInt64`, `Bool`, pointers, optional pointers, and your own types through `AtomicRepresentable`). Operations take an explicit ordering. It is also `~Copyable`, so it must live in a `let`.

```mermaid
flowchart TD
  A["Shared mutable state"] --> B{"Can callers be async?"}
  B -->|"Yes"| C["actor"]
  B -->|"No, synchronous API"| D{"Single word counter or flag?"}
  D -->|"Yes"| E["Atomic, iOS 18+"]
  D -->|"No"| F{"Minimum iOS 18?"}
  F -->|"Yes"| G["Mutex of Value"]
  F -->|"No"| H{"Minimum iOS 16?"}
  H -->|"Yes"| I["OSAllocatedUnfairLock"]
  H -->|"No"| J["NSLock or heap-allocated os_unfair_lock"]
```

### Serial queues versus locks versus actors

All three give mutual exclusion. They differ in cost, blocking behaviour and how they compose.

| | Lock | Serial `DispatchQueue` | Actor |
| --- | --- | --- | --- |
| Caller waits by | Blocking the thread (the waiter parks in the kernel) | `sync`: blocking; `async`: not waiting at all | Suspending the task, the thread is freed |
| API shape | Synchronous | Sync or fire-and-forget | `async` from outside |
| Cost uncontended | Lowest (a few nanoseconds) | Higher (block capture, queue machinery) | Higher still per hop, but no thread is blocked |
| Reentrancy | Deadlock or trap if re-locked (unless recursive) | `sync` on the current queue deadlocks | Reentrant at every `await` |
| Can hold across `await` | No (must unlock on the same thread) | No | Yes, but state may change at each `await` |
| Compiler checking | None | None | Full isolation checking |
| Best for | Tiny critical sections, synchronous APIs, hot paths | Legacy code, ordering a stream of work, bridging callbacks | New code, state with async operations |

### Condition variables

A condition variable lets a thread sleep until another thread changes some state. It always pairs with a mutex and a **predicate checked in a loop**, because waits can wake spuriously and another thread may consume the state first. `NSCondition` bundles the mutex and the condition. In app code you rarely need it: a semaphore, an `AsyncStream` or a continuation usually expresses the same thing. Know it for "implement a blocking bounded queue" questions.

### Deadlocks

A deadlock is a cycle of waits. Classic iOS forms:

1. `DispatchQueue.main.sync` called from the main thread, or `queue.sync` from a block already running on that serial queue. GCD detects some of these and crashes with `EXC_BREAKPOINT` (`EXC_BAD_INSTRUCTION` on Intel) in `__DISPATCH_WAIT_FOR_QUEUE__`.
2. **Lock ordering (ABBA)**: thread 1 holds A and waits for B; thread 2 holds B and waits for A.
3. A lock held while calling out to unknown code (a delegate, a closure, a notification) which calls back into the same object.
4. Blocking a Swift concurrency pool thread (semaphore wait, `group.wait()`) for work that needs another pool thread. The pool has about one thread per core, so a few blocked threads can starve it completely.

The fixes are rules, not tools: acquire locks in one global order, never call out while holding a lock, keep critical sections tiny and synchronous, and never block in async code.

### Priority inversion and priority donation

Priority inversion happens when a high-priority thread waits for a resource held by a low-priority thread, while medium-priority threads keep the low-priority one from running. The UI thread ends up waiting on a `.background` thread that the scheduler rarely runs.

The kernel fixes this with **priority donation**: when a waiter blocks on a lock that records its **owner**, the kernel temporarily raises the owner to the waiter's priority. `os_unfair_lock`, `pthread_mutex`, `NSLock`, `Mutex`, `dispatch_sync` onto a serial queue, and actors all know who owns them, so they donate (GCD calls this a QoS override, Swift concurrency calls it escalation).

A **semaphore has no owner**. Any thread can signal it, so the kernel cannot know whom to boost. The same is true of `DispatchGroup.wait()` and the wait side of condition variables. That is why using a semaphore as a lock, or waiting on a semaphore from the main thread for work on a low-QoS queue, produces real hangs and why the Thread Performance Checker warns about it.

## Code examples

### Five ways to protect a counter

```swift
import Foundation
import os
import Synchronization

// 1. NSLock: works everywhere, simple.
final class LockedCounter: @unchecked Sendable {   // safe: all access goes through `lock`
    private let lock = NSLock()
    private var value = 0

    func increment() -> Int {
        lock.withLock {          // same as lock() / defer { unlock() }
            value += 1
            return value
        }
    }
}

// 2. OSAllocatedUnfairLock (iOS 16+): the lock owns the state.
final class UnfairCounter: Sendable {
    private let state = OSAllocatedUnfairLock(initialState: 0)

    func increment() -> Int {
        state.withLock { value in   // closure is @Sendable, result must be Sendable
            value += 1
            return value
        }
    }
}

// 3. Mutex (iOS 18+): noncopyable, owns its value, Sendable.
final class MutexCounter: Sendable {
    private let value = Mutex(0)

    func increment() -> Int {
        value.withLock { v in
            v += 1
            return v
        }
    }
}

// 4. Atomic (iOS 18+): lock-free for a single word.
final class AtomicCounter: Sendable {
    private let value = Atomic<Int>(0)

    func increment() -> Int {
        value.wrappingAdd(1, ordering: .relaxed).newValue
    }
}

// 5. Actor: async access, compiler-checked.
actor ActorCounter {
    private var value = 0
    func increment() -> Int {
        value += 1
        return value
    }
}
```

`relaxed` is enough for a counter because nothing else is published through it. If the atomic were a "ready" flag that tells another thread it may now read a buffer, the writer would store with `.releasing` and the reader would load with `.acquiring`.

### A safe `os_unfair_lock` for older deployment targets

```swift
import os

/// Heap-allocated so the lock has one stable address for its whole life.
final class UnfairLock: @unchecked Sendable {
    private let pointer: UnsafeMutablePointer<os_unfair_lock>

    init() {
        pointer = .allocate(capacity: 1)
        pointer.initialize(to: os_unfair_lock())
    }

    deinit {
        pointer.deinitialize(count: 1)
        pointer.deallocate()
    }

    func withLock<T>(_ body: () throws -> T) rethrows -> T {
        os_unfair_lock_lock(pointer)
        defer { os_unfair_lock_unlock(pointer) }
        return try body()
    }

    /// Debug aid: traps if the current thread does not own the lock.
    func assertOwned() {
        os_unfair_lock_assert_owner(pointer)
    }
}
```

### Reader-writer with a concurrent queue and a barrier

```swift
import Foundation

final class SettingsStore: @unchecked Sendable {   // safe: `storage` only touched on `queue`
    private let queue = DispatchQueue(label: "settings", attributes: .concurrent)
    private var storage: [String: String] = [:]

    func value(for key: String) -> String? {
        queue.sync { storage[key] }                 // readers run in parallel
    }

    func set(_ value: String, for key: String) {
        queue.async(flags: .barrier) {              // writer waits for readers, runs alone
            self.storage[key] = value
        }
    }
}
```

This pattern appears in most legacy codebases. It is correct, but it is rarely faster than a plain unfair lock for small critical sections: each `sync` costs more than the dictionary lookup it protects, and the barrier blocks new readers. Measure before choosing it, and note that a reader that arrives after an `async` barrier write sees the new value only because the concurrent queue is FIFO for barriers.

### The `@Atomic` property wrapper anti-pattern

```swift
import Foundation

@propertyWrapper
final class Atomic<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(wrappedValue: Value) { value = wrappedValue }

    var wrappedValue: Value {
        get { lock.withLock { value } }
        set { lock.withLock { value = newValue } }
    }

    /// The fix: one lock acquisition around the whole read-modify-write.
    func mutate<R>(_ body: (inout Value) throws -> R) rethrows -> R {
        try lock.withLock { try body(&value) }
    }
}

final class Downloads {
    @Atomic var count = 0
    @Atomic var finished: [URL] = []

    func record(_ url: URL) {
        count += 1             // ❌ get (locked), add, set (locked): updates can be lost
        finished.append(url)   // ❌ copies the whole array out, appends, writes it back

        _count.mutate { $0 += 1 }            // ✅ one critical section
        _finished.mutate { $0.append(url) }  // ✅ and no copy of the array
    }
}
```

The getter and the setter are each atomic, but `+=` calls the getter, then the setter, with no lock held in between. Two threads both read 10 and both write 11. The array case is worse: the getter returns a copy, the copy is appended (triggering a full copy-on-write because the wrapper still references the original), and the setter writes back, overwriting any concurrent append. The wrapper gives a false sense of safety, which is why it is a favourite interview trap.

### Producer-consumer with NSCondition

```swift
import Foundation

final class BlockingQueue<Element>: @unchecked Sendable {   // safe: guarded by `condition`
    private let condition = NSCondition()
    private var items: [Element] = []
    private let capacity: Int

    init(capacity: Int) { self.capacity = capacity }

    func put(_ item: Element) {
        condition.lock()
        defer { condition.unlock() }
        while items.count == capacity { condition.wait() }   // loop: spurious wake-ups
        items.append(item)
        condition.broadcast()
    }

    func take() -> Element {
        condition.lock()
        defer { condition.unlock() }
        while items.isEmpty { condition.wait() }
        let item = items.removeFirst()
        condition.broadcast()
        return item
    }
}
```

Use this on dedicated threads only (for example, a decoding thread fed by a network thread). Never call `take()` from async code: it blocks a pool thread.

### Avoiding ABBA deadlocks with a fixed order

```swift
import Synchronization

final class Account: Sendable {
    let id: Int
    let balance: Mutex<Int>
    init(id: Int, balance: Int) {
        self.id = id
        self.balance = Mutex(balance)
    }
}

/// Always lock the lower id first, so two opposite transfers cannot deadlock.
func transfer(_ amount: Int, from: Account, to: Account) {
    precondition(from.id != to.id)
    let (first, second) = from.id < to.id ? (from, to) : (to, from)
    first.balance.withLock { firstBalance in
        second.balance.withLock { secondBalance in
            if first === from {
                firstBalance -= amount
                secondBalance += amount
            } else {
                secondBalance -= amount
                firstBalance += amount
            }
        }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Reading a shared variable without a lock is fine, only writes need one." No. An unsynchronised read concurrent with a write is a data race and undefined behaviour. With reference types you can read a pointer to a freed object and crash in `objc_retain`. Readers need the lock, a concurrent-queue `sync`, or an atomic load with the right ordering.

> [!TRAP]
> "`let` constants are thread-safe, so a `let` array of objects is safe." The `let` only makes the reference immutable. The objects it points to can still be mutated from several threads. Immutability must be deep (value types all the way, or `Sendable` final classes with only `let` properties) to be safe.

> [!TRAP]
> "Use a semaphore with value 1 as a lock." It works for exclusion but has no owner, so it never donates priority and the main thread can wait behind a background thread indefinitely. Use `NSLock`, `OSAllocatedUnfairLock` or `Mutex`.

> [!WARNING]
> Never hold a lock across `await`. `os_unfair_lock` and `NSLock` must be unlocked by the thread that locked them, and after a suspension your task can resume on a different thread. `os_unfair_lock` traps; `NSLock` gives undefined behaviour. The Synchronization `Mutex.withLock` takes a synchronous closure precisely to make this impossible.

> [!TRAP]
> "`DispatchQueue.main.sync` is fine because the work is small." If the caller is already on the main thread it deadlocks immediately. If the caller holds a lock the main thread also wants, it deadlocks later. Prefer `async`, or restructure so the caller does not need the result synchronously.

> [!TRAP]
> "Marking the class `@unchecked Sendable` makes it thread-safe." It only silences the compiler. You promise that every access to every mutable property goes through one synchronisation mechanism. Reviewers should treat each `@unchecked Sendable` as a claim that needs a comment and a test.

> [!WARNING]
> `NSRecursiveLock` hides re-entrant call paths that usually mean a lock is held while calling out to other code. It also makes it impossible to reason about invariants, because the inner call can see a half-updated state. Prefer splitting the code into a locked public method and an unlocked private helper.

## Interview questions

### Q1. What is the difference between a race condition and a data race?

A data race is a memory-level bug: two threads access the same memory concurrently, at least one access is a write, and nothing orders them. Its result is undefined behaviour, so you see torn values, corrupted collections or crashes inside `swift_release`. A race condition is a logic bug: the outcome depends on timing, for example two "book the last seat" requests both passing the availability check.

They are independent. An actor eliminates data races on its state but an actor method that reads, awaits, and writes still has a race condition because another call can interleave at the `await`. Two threads writing `true` to the same flag without synchronisation have a data race even though the program logic would accept either order.

Tools follow the same split. Thread Sanitizer and the Swift 6 compiler catch data races. Race conditions need design: make check-then-act a single atomic step (one lock scope, one actor method with no `await` in the middle, or a compare-and-swap) and test with concurrency stress tests.

### Q2. Why is `count += 1` not thread-safe, and what are the correct fixes?

Because it is a read-modify-write: load the value, add one, store it. Two threads can interleave so that both load the same value and one increment is lost. Each individual load or store being "atomic" does not help; the whole sequence must be indivisible.

Correct fixes, from lowest to highest level:

- `Atomic<Int>` (iOS 18+) with `wrappingAdd(1, ordering: .relaxed)`, a single lock-free instruction.
- Any lock around the whole expression: `Mutex`, `OSAllocatedUnfairLock`, `NSLock`.
- A serial queue that performs the increment.
- An actor method `increment()`.

The trade-off is cost and API shape. An atomic costs a few nanoseconds but only works for one word. A lock works for any state but blocks. An actor never blocks a thread but forces callers to be async.

### Q3. Explain Swift's exclusivity rule. Is the runtime exclusivity check a data race detector?

The rule (SE-0176) says that a modifying access to a variable cannot overlap with any other access to the same variable. A modifying access lasts for the whole duration of an `inout` argument or a `mutating` call, not just one instruction.

The compiler enforces it statically for locals and value-type properties, which is why `swap(&a[i], &a[j])` does not compile and you use `swapAt`. For class properties, globals, statics and escaping-closure captures it cannot prove it, so it inserts runtime checks that stay on in release builds and trap with "Simultaneous accesses ... modification requires exclusive access".

It is not a data race detector. The runtime tracks active accesses in a per-thread set, so it catches overlapping accesses on the same thread, typically a mutating method that calls a closure that reads the same property. Two threads racing on a property are usually not caught. For that you need Thread Sanitizer at runtime or Swift 6 strict concurrency at compile time.

### Q4. How does Thread Sanitizer work and what are its limits?

TSan instruments every load and store and records, in shadow memory, which thread accessed each 8-byte word and at what logical time. It tracks "happens-before" relationships through locks, GCD, atomics and Swift concurrency using vector clocks. When it sees two accesses that are not ordered and at least one is a write, it reports both stack traces and the thread that created each thread.

Limits: it only finds races on code paths that actually execute during the run, so a race that needs a rare timing window stays hidden unless a test forces it. It runs on macOS and the Simulator, not on devices. It costs 2x to 20x CPU and 5x to 10x memory, and cannot be combined with Address Sanitizer. It does not find race conditions that are logically wrong but properly synchronised.

> [!SENIOR]
> A practical setup: a separate CI test plan with TSan enabled that runs the unit tests for shared services, plus a few stress tests using `DispatchQueue.concurrentPerform(iterations: 10_000)` against caches, token stores and loggers. That catches most legacy races before strict concurrency reaches those modules.

### Q5. Why should you not store an `os_unfair_lock` as a stored property and pass `&lock`?

Because the lock's identity is its memory address, and Swift does not guarantee a stable address for a property passed with `&`. The compiler may create a temporary copy, pass its address and write it back. Two threads could then lock two different temporaries, so the lock protects nothing. It usually works in practice for final class properties, which is what makes the bug dangerous.

The correct options are to allocate the lock on the heap with `UnsafeMutablePointer<os_unfair_lock>` and pass the pointer, to use `OSAllocatedUnfairLock` (iOS 16+), which does exactly that and can own the protected state, or to use `Mutex` (iOS 18+), which is noncopyable so it has a stable identity. The same rule applies to `pthread_mutex_t`.

`os_unfair_lock` also has two runtime rules: it is not recursive (locking it twice on one thread traps), and it must be unlocked by the owning thread (unlocking from another thread traps). Both mean you can never hold it across an `await`.

### Q6. What do `Mutex` and `Atomic` from the Synchronization module give you over older locks?

They are designed for Swift's ownership model and strict concurrency. `Mutex<Value>` owns the state it protects, and the only access path is `withLock { inout value in ... }`, so you cannot touch the state without the lock. It is `~Copyable`, which gives it a stable identity without heap allocation tricks, and it is `Sendable` for any `Value`, because values move in and out with `sending`. So a `final class` holding a `let mutex = Mutex(...)` is `Sendable` without `@unchecked`. On Darwin it is built on `os_unfair_lock`, so it is fast and donates priority.

`Atomic<Value>` exposes lock-free load, store, exchange, compare-exchange and arithmetic with explicit memory orderings. It is also noncopyable and must live in a `let`.

Both need iOS 18. For iOS 16 and 17 the closest equivalent is `OSAllocatedUnfairLock(initialState:)`, whose `withLock` takes a `@Sendable` closure and returns a `Sendable` result.

### Q7. When do you choose a lock, a serial queue or an actor?

Choose an **actor** for new code where the state is touched by async operations: network caches, session managers, download coordinators. It gives compiler-checked isolation and never blocks a thread, at the price of forcing every caller to `await` and of reentrancy at each suspension.

Choose a **lock** (`Mutex`, `OSAllocatedUnfairLock`) when the API must stay synchronous: a property read from a SwiftUI view body, a C callback, a logger called from everywhere, or a hot path where an actor hop would dominate the work. Keep the critical section short and never call out of it.

Choose a **serial queue** in legacy GCD code, when you need to order a stream of fire-and-forget work, or when bridging delegate callbacks that already arrive on a queue. Avoid `sync` on it from code that might already be on that queue.

> [!SENIOR]
> In a mixed codebase the most common good answer is "actor at the service boundary, a `Mutex` inside for the few synchronous accessors". For example, an image cache actor that also exposes a `nonisolated func cachedImage(for:)` reading a `Mutex`-protected dictionary, so table view cells can get a hit synchronously during `cellForRowAt`.

### Q8. What is a deadlock? Give three ways to cause one in an iOS app and how to avoid each.

A deadlock is a cycle of threads or tasks each waiting for something another one holds, so none can progress.

1. `queue.sync` onto the serial queue you are already running on, including `DispatchQueue.main.sync` from the main thread. Avoid by not using `sync` on a queue you might be on, or by checking with `dispatchPrecondition` in debug builds.
2. Lock ordering: one path takes A then B, another B then A. Avoid with a global order (for example by object identifier) or by never holding two locks at once.
3. Blocking the cooperative pool: a `Task` calls `semaphore.wait()` for work that itself needs a pool thread. With about one thread per core, a handful of these can starve the pool. Avoid by never blocking in async code; bridge with continuations instead.

A fourth common one is calling out to a delegate or closure while holding a lock, and that callback calling back into the locked object. Copy what you need, release the lock, then call out.

### Q9. What is priority inversion and why does a semaphore make it worse than a mutex?

Priority inversion is when high-priority work waits on a resource held by low-priority work, and medium-priority work keeps the low-priority thread from running, so the high-priority thread effectively runs at the lowest priority. On iOS this looks like the main thread hanging while a `.utility` or `.background` thread holds a lock.

The kernel's fix is priority donation: when a thread blocks on a primitive that records its owner, the owner is boosted to the waiter's priority until it releases. `os_unfair_lock`, `pthread_mutex`, `NSLock`, `Mutex`, `sync` onto a serial queue and actors all record ownership, so they get boosted (GCD's QoS override, Swift's priority escalation).

A `DispatchSemaphore` has no owner. Any thread can signal it, so the kernel does not know whom to boost. `DispatchGroup.wait()` has the same problem. Using a semaphore to make an async API synchronous, called from the main thread, is the textbook inversion, and the Thread Performance Checker reports it as a hang risk: a user-interactive thread waiting on a thread with lower QoS.

### Q10. Why is an `@Atomic` property wrapper not thread-safe?

A property wrapper exposes `wrappedValue` through a getter and a setter, and the wrapper locks each one separately. Compound operations such as `count += 1`, `array.append(x)` or `dict[key] = value` are compiled as "get, modify a local copy, set", with no lock held between the get and the set. Two threads can both get the old value and the second set overwrites the first. For collections there is a second cost: the get returns a copy, the modification triggers a full copy-on-write, and the set replaces the whole collection.

The fix is to expose a single operation that holds the lock across the whole read-modify-write, such as `mutate { $0 += 1 }`, or to use a type designed for it: `Mutex.withLock`, `OSAllocatedUnfairLock.withLock` or `Atomic.wrappingAdd`. In Swift 6 code the wrapper is also a smell because it usually needs `@unchecked Sendable` to compile.

### Q11. What does this code print, and is it correct?

```swift
import Foundation

var results: [Int] = []
DispatchQueue.concurrentPerform(iterations: 1_000) { i in
    results.append(i)
}
print(results.count)
```

It has no defined output. `results.append` from many threads at once is a data race on the array's buffer and count. In practice you see a number below 1000, or a crash in `swift_release` or `malloc` because two threads reallocate the buffer simultaneously. Swift 6 language mode flags this kind of shared mutable state at compile time; a nonisolated global `var`, for example, is reported as not concurrency-safe.

Fixes: protect the array with a `Mutex` and append inside `withLock`, or better, avoid shared mutation entirely, for example by allocating an array of the right size and having each iteration write only its own index through an `UnsafeMutableBufferPointer`, or by computing per-chunk results and merging them after `concurrentPerform` returns.

### Q12. How do you make a lazily initialised shared value thread-safe in Swift?

Use what the language already gives you. Global variables and `static` stored properties in Swift are initialised lazily and thread-safely, using `swift_once` (which is `dispatch_once` on Darwin) under the hood. So `static let shared = Service()` is safe without any lock.

`lazy var` instance properties are **not** thread-safe: two threads can both see the property uninitialised and both run the initialiser, and the assignments race. If an instance needs lazy, thread-safe initialisation, guard it with a `Mutex<Value?>` and initialise inside `withLock`, or make the owner an actor.

In Swift 6, a `static let` of a non-`Sendable` type is an error, because although the initialisation is safe, the shared instance would then be reachable from any thread. The fix is to make the type `Sendable`, isolate the static to a global actor such as `@MainActor`, or, only for a reviewed legacy type, mark it `nonisolated(unsafe)`.

### Q13. What is the difference between `NSLock`, `NSRecursiveLock`, `@synchronized` and `os_unfair_lock`?

`NSLock` is an Objective-C object wrapping a non-recursive `pthread_mutex`. It must be unlocked on the thread that locked it, and locking it twice on one thread deadlocks. `NSRecursiveLock` allows the same thread to lock repeatedly and counts the depth. `@synchronized(obj)` in Objective-C looks up a recursive mutex in a global hash table keyed by the object's address, also installs an exception handler, and is the slowest of the four; it also means any code that synchronises on the same object shares your lock. `os_unfair_lock` is a 32-bit word, locked in user space when uncontended; it is the smallest and fastest, waits in the kernel instead of spinning, donates priority, but traps on recursive locking and on unlock from a non-owner thread, and needs a stable address in Swift.

All four donate priority because they track their owner. In modern Swift you mostly reach for `Mutex` (iOS 18+) or `OSAllocatedUnfairLock` (iOS 16+), which are `os_unfair_lock` with a safe API.

### Q14. When are atomics the wrong tool?

When the invariant covers more than one word. Two atomics updated one after another are not one atomic update: a reader can see the new `count` with the old `items`. Atomics are also wrong when the logic needs "check, then act" over several steps, which turns into a compare-and-swap retry loop that is hard to read and easy to get wrong, and when the memory ordering reasoning is not obviously correct to reviewers.

Atomics are right for counters, statistics, generation numbers, a "cancelled" or "started" flag, and reference-counted handles. Use `.relaxed` when nothing else is published through the atomic, and acquire/release pairs when a store signals that other memory is now ready. If you are not sure which ordering you need, a `Mutex` is almost as fast uncontended and much easier to review.

### Q15. You find a crash in `swift_release` on a background thread in an old networking layer. How do you investigate and fix it at scale?

First, recognise the signature: crashes in `swift_retain`, `swift_release`, `objc_release` or in a collection's internals, with varying stacks, almost always mean a data race on a reference or a collection. Second, reproduce: enable Thread Sanitizer on the test target, write a stress test that calls the suspected object's public API from `concurrentPerform`, and look for the shared mutable state TSan reports (usually a dictionary of in-flight requests or a token property).

Then fix by giving the state one owner. Short term, wrap it in a `Mutex` or an unfair lock with a small, synchronous API. Medium term, turn the module on with Swift 6 language mode or at least complete strict concurrency checking, so the compiler lists every unsafe capture. Long term, move the coordinating state into an actor and keep locks only for synchronous fast paths.

> [!SENIOR]
> At team level the fix includes guardrails: a lint rule or review checklist for `@unchecked Sendable` and `nonisolated(unsafe)`, a TSan CI job for core modules, and a migration plan module by module. The bug was a symptom of shared mutable state with no owner, and the lasting answer is an ownership model the compiler can check.

### Q16. Roughly how do the synchronisation options compare in performance?

Approximate uncontended costs, measured on an M3 Pro, as orders of magnitude only:

| Mechanism | Uncontended cost | Under contention |
| --- | --- | --- |
| `Atomic` relaxed add | A few ns | Cache-line ping-pong, still no blocking |
| `os_unfair_lock`, `Mutex`, `OSAllocatedUnfairLock` | A few ns | The waiter parks in the kernel (no user-space spinning) |
| `NSLock`, `pthread_mutex` | Around 5 to 10 ns | Same, plus Objective-C dispatch for `NSLock` |
| `@synchronized` | Around 15 to 20 ns | Hash lookup plus recursive mutex |
| Serial queue `sync` | Around 50 to 200 ns | Caller blocks, QoS override applies |
| Queue `async` | Hundreds of ns plus a block allocation | Never blocks the caller |
| Actor call from another executor | Around 50 ns without a thread switch, 5 to 10 microseconds from the main actor and back | Never blocks a thread; may cause a thread switch |

The numbers matter less than the shape: locks are cheapest when uncontended and the critical section is tiny; actors cost more per call but scale without blocking threads; contention and context switches dominate all of them. Profile with Instruments (Time Profiler, System Trace, Swift Concurrency template) before optimising, and remember that most performance bugs come from doing work inside the critical section, not from the lock itself.

## Problem solving

### Problem 1: A thread-safe cache with synchronous reads

Build an in-memory cache with `value(for:)` and `insert(_:for:)` that can be called synchronously from any thread, including the main thread inside `cellForRowAt`, with a maximum number of entries and least-recently-inserted eviction. Minimum iOS 18.

#### Solution

```swift
import Synchronization

final class MemoryCache<Key: Hashable & Sendable, Value: Sendable>: Sendable {
    private struct State {
        var storage: [Key: Value] = [:]
        var order: [Key] = []          // insertion order for eviction
    }

    private let state = Mutex(State())
    private let limit: Int

    init(limit: Int) {
        precondition(limit > 0)
        self.limit = limit
    }

    func value(for key: Key) -> Value? {
        state.withLock { $0.storage[key] }
    }

    func insert(_ value: Value, for key: Key) {
        state.withLock { state in
            if state.storage.updateValue(value, forKey: key) == nil {
                state.order.append(key)
            }
            while state.order.count > limit {
                let oldest = state.order.removeFirst()
                state.storage[oldest] = nil
            }
        }
    }

    func removeAll() {
        state.withLock { $0 = State() }
    }
}
```

`Mutex` owns the whole `State`, so the dictionary and the order array are always updated together under one lock, and the class is `Sendable` without `@unchecked`. The critical sections do no I/O and call no external code. `removeFirst` is O(n); for large limits use a doubly linked list or a ring buffer, which is the LRU problem in the problem-solving section.

### Problem 2: Spot the bugs

```swift
import Foundation

final class TokenStore {
    private var token: String?
    private let semaphore = DispatchSemaphore(value: 1)
    private let queue = DispatchQueue(label: "token")

    func currentToken() -> String? {
        queue.sync { token }
    }

    func refresh(using api: AuthAPI) {
        semaphore.wait()
        api.fetchToken { newToken in        // completion arrives on `queue`
            self.queue.sync { self.token = newToken }
            self.semaphore.signal()
        }
    }
}
```

#### Solution

1. **Deadlock**: the completion runs on `queue` and calls `queue.sync` on the same serial queue. GCD traps or the thread hangs forever, and the semaphore is never signalled, so every later `refresh` blocks too.
2. **Priority inversion**: if the main thread calls `refresh`, it blocks on a semaphore that a lower-QoS thread will signal. Semaphores do not donate priority.
3. **Blocking**: `refresh` blocks the calling thread for a network round trip; from async code it would block a pool thread.
4. The semaphore is used to "serialise refreshes", but a second caller simply waits and then refreshes again, sending two network requests.

A modern fix is an actor that de-duplicates in-flight refreshes:

```swift
actor TokenStore {
    private var token: String?
    private var refreshTask: Task<String, Error>?

    func currentToken() -> String? { token }

    func refresh(using api: AuthAPI) async throws -> String {
        if let refreshTask { return try await refreshTask.value }   // join the in-flight one
        let task = Task { try await api.fetchToken() }
        refreshTask = task
        defer { refreshTask = nil }
        let newToken = try await task.value
        token = newToken
        return newToken
    }
}
```

### Problem 3: Make a legacy class safe without changing its synchronous API

A `Logger` class has `func log(_ message: String)` called from hundreds of places on any thread. It appends to an in-memory `[String]` and flushes to disk every 50 entries. Callers cannot become async. Fix it for iOS 16+.

#### Solution

```swift
import Foundation
import os

final class Logger: Sendable {
    private let buffer = OSAllocatedUnfairLock(initialState: [String]())
    private let writer = DispatchQueue(label: "logger.writer", qos: .utility)
    private let fileURL: URL

    init(fileURL: URL) { self.fileURL = fileURL }

    func log(_ message: String) {
        // Short critical section: append, and take the batch out if it is full.
        let batch: [String]? = buffer.withLock { lines in
            lines.append(message)
            guard lines.count >= 50 else { return nil }
            defer { lines.removeAll(keepingCapacity: true) }
            return lines
        }
        // Disk I/O happens outside the lock, serialised on a utility queue.
        if let batch {
            let url = fileURL
            writer.async { Self.append(batch, to: url) }
        }
    }

    private static func append(_ lines: [String], to url: URL) {
        let data = Data((lines.joined(separator: "\n") + "\n").utf8)
        if let handle = try? FileHandle(forWritingTo: url) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: data)
        } else {
            try? data.write(to: url)
        }
    }
}
```

The lock protects only the buffer and is held for an append. File writes happen on a serial queue, so batches never interleave, and the lock is never held during I/O. Two batches taken at almost the same moment could still be enqueued in either order; if strict order matters, call `writer.async` inside the lock, which is short and does not block. `OSAllocatedUnfairLock` makes the class `Sendable` because both the state and the result are `Sendable`.

## Recap

- A **data race** is unsynchronised concurrent access with a write (undefined behaviour); a **race condition** is a timing-dependent logic bug. Actors remove the first, not the second.
- Read-modify-write sequences must be one atomic step; per-access locking, as in an `@Atomic` wrapper, loses updates.
- The **exclusivity rule** is checked statically and at runtime, but the runtime check is per thread and is not a race detector. Use **Thread Sanitizer** (Simulator and macOS, 2x to 20x slower) and Swift 6 checking.
- `os_unfair_lock` needs a stable address: use a heap pointer, `OSAllocatedUnfairLock` (iOS 16+) or `Mutex` (iOS 18+). It is not recursive and must be unlocked by its owner.
- `Mutex` owns its value, is noncopyable and `Sendable`; `Atomic` is lock-free for single words with explicit ordering.
- Never hold a lock across `await`, and never block a cooperative pool thread with a semaphore or `group.wait()`.
- Deadlocks come from `sync` on the current queue, inconsistent lock order, and calling out while holding a lock.
- Semaphores and group waits have no owner, so they do not donate priority and cause inversions; mutexes, serial-queue `sync` and actors do.
- Default choice: actor for async state, `Mutex` for synchronous fast paths, serial queues for legacy and ordering.
