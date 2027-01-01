---
title: GCD Groups, Barriers, Semaphores, Work Items & Sources
summary: Coordinating work with DispatchGroup, reader-writer access with barriers, semaphores and their dangers, cancellable work items and debouncing, dispatch sources, asyncAfter, concurrentPerform and DispatchIO.
level: advanced
tags: [ios, gcd, dispatch-group, barrier, semaphore, dispatch-work-item, dispatch-source, concurrency]
checked: 2026-12-23
---

## Overview

Queues decide **where** and **in what order** work runs. The rest of GCD decides **how pieces of work coordinate**:

- `DispatchGroup`: "tell me when all of these are done".
- Barrier blocks: "let many readers in, but give writers exclusive access".
- `DispatchSemaphore`: "at most N at a time", or "wait until someone signals".
- `DispatchWorkItem`: "a block I can cancel, wait on or chain".
- `DispatchSource`: "wake me when a timer fires, a file changes or memory gets tight".
- `asyncAfter`, `concurrentPerform` and `DispatchIO` for delays, data parallelism and streaming file I/O.

Interviewers use these to probe two things. First, whether you can build correct synchronisation by hand: a thread-safe cache, a debouncer, "load three endpoints and combine the results". Second, whether you know where each primitive becomes dangerous: semaphores on the main thread, semaphores inside async code, unbalanced `enter`/`leave`, barriers on global queues, timers that are released or never resumed. A senior answer also maps each primitive to its Swift Concurrency equivalent, because most teams are migrating.

## How it works under the hood

### DispatchGroup

A group is an atomic counter plus a list of notification blocks:

- `enter()` increments the counter; `leave()` decrements it.
- `queue.async(group:execute:)` is shorthand for `enter()` before the block is enqueued and `leave()` after it returns.
- When the counter reaches zero, every registered `notify` block is submitted to its queue, and every thread blocked in `wait()` is woken.
- `notify(queue:execute:)` is asynchronous: it registers a callback and returns. `wait()` blocks the calling thread until the counter is zero; `wait(timeout:)` returns `.success` or `.timedOut`.

Three details answer most group questions:

1. **The counter does not know about work you start inside a block.** `queue.async(group: g) { api.fetch { ... } }` leaves the group as soon as the outer block returns, long before `fetch` calls back. For callback APIs you must call `enter()` before starting and `leave()` in the callback.
2. **`notify` on an empty group fires immediately.** If you register `notify` before calling `enter()`, it runs at once (asynchronously on its queue), and it will not run again later. Notify blocks are one-shot.
3. **`leave()` more times than `enter()` crashes** ("Unbalanced call to dispatch_group_leave()"). Fewer `leave()` calls than `enter()` calls mean `notify` never fires and `wait()` never returns. Use `defer { group.leave() }` inside callbacks so every path leaves exactly once.

```mermaid
sequenceDiagram
  participant Caller as "Caller"
  participant G as "DispatchGroup"
  participant A as "Request A"
  participant B as "Request B"
  participant Main as "Main queue"
  Caller->>G: "enter, counter 1"
  Caller->>A: "start"
  Caller->>G: "enter, counter 2"
  Caller->>B: "start"
  Caller->>G: "notify on main"
  Caller-->>Caller: "returns immediately"
  B->>G: "leave, counter 1"
  A->>G: "leave, counter 0"
  G->>Main: "submit notify block"
```

### Barriers and the reader-writer pattern

On a **custom concurrent queue**, a block submitted with the `.barrier` flag:

1. Waits until every block submitted **before** it has finished.
2. Runs alone; no other block on that queue runs at the same time.
3. Lets the blocks submitted **after** it resume normal concurrent execution once it returns.

Readers use `queue.sync { }` (concurrent with each other); writers use `queue.async(flags: .barrier) { }` (exclusive). Because the queue is FIFO, a reader submitted after a pending barrier waits for that barrier, so writers do not starve and readers always see completed writes in submission order.

```mermaid
flowchart LR
  R1["Read 1"] --> X["Barrier write: runs alone"]
  R2["Read 2"] --> X
  R3["Read 3"] --> X
  X --> R4["Read 4"]
  X --> R5["Read 5"]
```

Why not on global queues? The global concurrent queues are shared by the whole process, including system frameworks. Letting your code stall all of them would block unrelated work, so libdispatch treats a barrier on a global queue as a plain `async`. On a **serial** queue a barrier is legal but meaningless, because every block is already exclusive.

Barriers are not free. Every read is a queue hop with `sync`, which costs more than taking an uncontended unfair lock. For tiny critical sections (read a dictionary value) a `Mutex` or `OSAllocatedUnfairLock` is usually faster. Barriers pay off when reads are long enough that real reader parallelism matters, or when you already use the queue for other work.

### DispatchSemaphore

A counting semaphore holds an integer:

- `wait()` decrements it. If the result is negative, the calling thread **blocks** in the kernel until someone signals.
- `signal()` increments it and wakes one waiter if any are blocked.
- `DispatchSemaphore(value: 0)` is a "signal me when you are done" gate; `DispatchSemaphore(value: n)` allows at most n concurrent holders.

The implementation tries an atomic decrement first and only enters the kernel when it has to wait, so the uncontended path is cheap. The dangerous parts are not about speed:

- **No owner.** Any thread can signal, so the system cannot tell which thread the waiter depends on. Priority inversion is not resolved: a main thread waiting on a semaphore that a background-QoS thread will signal waits at background priority.
- **It blocks a thread.** On the main thread that is a hang, and if the signal requires the main thread (a completion delivered on the main queue), it is a deadlock. On a GCD worker it invites thread explosion. On a Swift Concurrency cooperative thread it can deadlock the whole pool, because the pool does not grow to compensate and the task that would signal may need one of the blocked threads to run.
- **Lifetime rule.** Releasing a semaphore whose current value is lower than the value it was created with crashes ("Semaphore object deallocated while in use"), because some caller still holds a unit it never returned.

### DispatchWorkItem

A `DispatchWorkItem` wraps a block in an object with a lifecycle:

- `perform()` runs it on the current thread; `queue.async(execute: item)` and `queue.asyncAfter(deadline:execute: item)` submit it.
- `cancel()` sets a flag. If the item has **not started**, it will return immediately when its queue reaches it. If it is **already running**, nothing stops it; the block can check `item.isCancelled` cooperatively. There is no preemption in GCD.
- `notify(queue:execute:)` submits another block when the item completes. A cancelled item counts as completed when its queue reaches it.
- `wait()` blocks until it completes and, unlike a semaphore, boosts the item's QoS if it is on a serial queue, because the dependency is known.
- Flags: `.barrier` (exclusive on a concurrent queue), `.enforceQoS` (the item's higher QoS wins over the queue's), `.inheritQoS` (the queue's QoS wins, the async default), `.detached` (do not capture the submitting context), `.assignCurrentContext` (capture it explicitly), `.noQoS`.

A work item is meant to execute once. Do not resubmit the same instance; create a new one. That is also what makes it ideal for debouncing: keep a reference to the pending item, cancel it when a new event arrives, schedule a fresh one.

### Dispatch sources

A dispatch source turns a low-level system event into a block on a queue. Under the hood most are built on `kqueue`: libdispatch registers interest with the kernel and runs your handler on the target queue when an event arrives, coalescing events that arrive while a handler is pending.

| Source | Factory | Typical use |
| --- | --- | --- |
| Timer | `makeTimerSource(flags:queue:)` | Polling, heartbeats, timers that must not depend on run loop modes |
| File system object | `makeFileSystemObjectSource(fileDescriptor:eventMask:queue:)` | Watch a file or directory for writes, deletes, renames |
| Read and write | `makeReadSource`, `makeWriteSource` | Non-blocking sockets and pipes |
| Memory pressure | `makeMemoryPressureSource(eventMask:queue:)` | Drop caches on `.warning` and `.critical` |
| Signal and process | `makeSignalSource`, `makeProcessSource` | Rare on iOS, common on macOS |
| User data | `makeUserDataAddSource`, `makeUserDataOrSource` | Coalesce many "something changed" calls into one handler run |

Lifecycle rules that cause crashes in production:

- Sources are created **inactive**. Nothing fires until you call `resume()` (or `activate()`).
- `suspend()` and `resume()` must be balanced. Releasing a source that is suspended or was never activated crashes. If you cancel a suspended source, resume it afterwards so it can finish cancelling.
- The source must be **retained**. A timer source stored in a local variable is released at the end of the scope and never fires.
- The handler captures what it uses. If it captures `self` strongly and `self` owns the source, you have a cycle; use `[weak self]` and cancel the source in `deinit` or `stop()`.
- `leeway` lets the system coalesce wake-ups. A one-second timer with 100 ms of leeway saves real energy compared to zero leeway.

### Delays, data parallelism and streaming I/O

- **`asyncAfter(deadline:)`** submits the block after at least the delay. `DispatchTime` is based on the monotonic clock that **does not advance while the device sleeps**; `asyncAfter(wallDeadline:)` with `DispatchWallTime` follows the wall clock and does count sleep. You cannot cancel a plain block; schedule a `DispatchWorkItem` if you need to.
- **`DispatchQueue.concurrentPerform(iterations:execute:)`** is a synchronous parallel for loop. The calling thread participates and libdispatch adds worker threads up to about the number of active cores at the caller's QoS. It returns when every iteration has finished. Give it many more iterations than cores (or a stride of work per iteration) so the load balances, and keep each iteration large enough to beat the scheduling overhead. Never call it from the main thread for long work: the main thread is one of the participants and is blocked until the loop ends.
- **`DispatchIO`** creates a channel over a file descriptor (`.stream` or `.random`) and reads or writes in chunks, calling your handler several times with partial data and a `done` flag. Water marks (`setLimit(lowWater:highWater:)`) control chunk size. Any blocking disk reads happen on its own internal queues, not on your threads. In modern code `URL.resourceBytes` and `FileHandle.bytes` (iOS 15+) give async sequences that cover most of the same needs.

### Mapping to Swift Concurrency

| GCD tool | Swift Concurrency equivalent | Notes |
| --- | --- | --- |
| `DispatchGroup` with `notify` | `async let` or `withTaskGroup` | Structured: children cannot outlive the scope, errors and cancellation propagate |
| `group.wait()` | `await` on the group | Suspends instead of blocking |
| Barrier reader-writer | `actor`, or `Mutex` for synchronous access | Actors serialise all access; there is no built-in reader parallelism |
| Semaphore to limit concurrency | Task group that keeps at most N children in flight | Add a child only after `group.next()` returns |
| Semaphore to wait for a callback | `withCheckedContinuation` | Never block a cooperative thread |
| `DispatchWorkItem.cancel()` | `Task.cancel()` | Also cooperative: check `Task.isCancelled` or call `try Task.checkCancellation()` |
| Debounce with work items | Cancel and recreate a `Task` with `Task.sleep(for:)` | `Task.sleep` throws `CancellationError` when cancelled |
| `DispatchSourceTimer` | `AsyncTimerSequence` (swift-async-algorithms) or a loop with `Task.sleep(for:)` | Use a `ContinuousClock` deadline to avoid drift |
| `concurrentPerform` | `withTaskGroup` over chunks | Keep chunks coarse; task creation has overhead too |

## Code examples

### DispatchGroup with callback APIs

```swift
import Foundation
import os

struct Profile: Sendable { var name: String }
struct Order: Sendable { var id: Int }
struct Dashboard: Sendable {
    var profile: Profile?
    var orders: [Order] = []
    var errors: [String] = []
}

protocol DashboardAPI: Sendable {
    func fetchProfile(_ completion: @escaping @Sendable (Result<Profile, Error>) -> Void)
    func fetchOrders(_ completion: @escaping @Sendable (Result<[Order], Error>) -> Void)
}

func loadDashboard(api: DashboardAPI,
                   completion: @escaping @MainActor (Dashboard) -> Void) {
    let group = DispatchGroup()
    // Callbacks may arrive on any thread at the same time: protect the result.
    let result = OSAllocatedUnfairLock(initialState: Dashboard())

    group.enter()
    api.fetchProfile { outcome in
        defer { group.leave() } // ✅ leaves exactly once on every path
        switch outcome {
        case .success(let profile): result.withLock { $0.profile = profile }
        case .failure(let error): result.withLock { $0.errors.append("\(error)") }
        }
    }

    group.enter()
    api.fetchOrders { outcome in
        defer { group.leave() }
        switch outcome {
        case .success(let orders): result.withLock { $0.orders = orders }
        case .failure(let error): result.withLock { $0.errors.append("\(error)") }
        }
    }

    // Registered after the enters, so it cannot fire early.
    group.notify(queue: .main) {
        let dashboard = result.withLock { $0 }
        MainActor.assumeIsolated { completion(dashboard) }
    }
}
```

The same in Swift Concurrency, for comparison:

```swift
func loadDashboard(profile: @Sendable () async throws -> Profile,
                   orders: @Sendable () async throws -> [Order]) async -> Dashboard {
    async let p = profile()
    async let o = orders()
    var dashboard = Dashboard()
    do { dashboard.profile = try await p } catch { dashboard.errors.append("\(error)") }
    do { dashboard.orders = try await o } catch { dashboard.errors.append("\(error)") }
    return dashboard
}
```

### A thread-safe cache with a barrier

```swift
import Foundation

/// Reader-writer cache: concurrent reads, exclusive writes.
final class BarrierCache<Key: Hashable & Sendable, Value: Sendable>: @unchecked Sendable {
    // @unchecked: `storage` is only touched inside blocks on `queue`.
    private let queue: DispatchQueue
    private var storage: [Key: Value] = [:]

    init(label: String = "com.example.barrier-cache", qos: DispatchQoS = .userInitiated) {
        // Must be a custom concurrent queue: barriers are ignored on global queues.
        queue = DispatchQueue(label: label, qos: qos, attributes: .concurrent)
    }

    // MARK: Reads: concurrent with each other.

    func value(forKey key: Key) -> Value? {
        queue.sync { storage[key] }
    }

    var count: Int {
        queue.sync { storage.count }
    }

    func snapshot() -> [Key: Value] {
        queue.sync { storage } // copy-on-write: cheap until someone mutates
    }

    // MARK: Writes: exclusive, and asynchronous so callers never wait.

    func setValue(_ value: Value, forKey key: Key) {
        queue.async(flags: .barrier) { self.storage[key] = value }
    }

    func removeValue(forKey key: Key) {
        queue.async(flags: .barrier) { self.storage[key] = nil }
    }

    func removeAll() {
        queue.async(flags: .barrier) { self.storage.removeAll() }
    }

    subscript(key: Key) -> Value? {
        get { value(forKey: key) }
        set {
            if let newValue { setValue(newValue, forKey: key) } else { removeValue(forKey: key) }
        }
    }

    // MARK: Check-then-act must be one exclusive step.

    /// Returns the cached value or creates, stores and returns a new one.
    /// The re-check inside the barrier closes the race between two callers
    /// that both missed in the read.
    func value(forKey key: Key, orInsert make: () -> Value) -> Value {
        if let cached = queue.sync(execute: { storage[key] }) {
            return cached
        }
        return queue.sync(flags: .barrier) {
            if let cached = storage[key] { return cached }
            let created = make()
            storage[key] = created
            return created
        }
    }
}
```

Points worth saying out loud: reads use `sync` so they return a value and always see earlier writes; writes use an asynchronous barrier so callers are not blocked; the `orInsert` variant re-checks inside the barrier, because two threads can both miss the first read; and `make()` runs while the cache is exclusively held, so it must be fast. For expensive creation you would store an in-flight `Task` per key instead (request coalescing). For memory-sensitive objects such as decoded images, `NSCache` is already thread-safe and evicts under memory pressure.

### A debouncer with DispatchWorkItem

```swift
import Foundation

/// Runs only the last action scheduled within `delay`.
final class Debouncer: @unchecked Sendable {
    private let delay: DispatchTimeInterval
    private let queue: DispatchQueue
    private let lock = NSLock()
    private var pending: DispatchWorkItem? // guarded by `lock`

    init(delay: DispatchTimeInterval, queue: DispatchQueue = .main) {
        self.delay = delay
        self.queue = queue
    }

    func schedule(_ action: @escaping @Sendable () -> Void) {
        let item = DispatchWorkItem(block: action) // a new item every time: items run once
        lock.lock()
        pending?.cancel()                          // the old one returns immediately if not started
        pending = item
        lock.unlock()
        queue.asyncAfter(deadline: .now() + delay, execute: item)
    }

    func cancel() {
        lock.lock()
        pending?.cancel()
        pending = nil
        lock.unlock()
    }
}

// Usage in a search screen: query the server 300 ms after the user stops typing.
@MainActor
final class SearchViewModel {
    private let debouncer = Debouncer(delay: .milliseconds(300))
    private(set) var query = ""

    func queryChanged(_ text: String) {
        query = text
        debouncer.schedule { [weak self] in
            MainActor.assumeIsolated { self?.search(text) } // the queue is .main
        }
    }

    private func search(_ text: String) { /* start the request */ }
}
```

The async/await version cancels a task instead of a work item:

```swift
@MainActor
final class AsyncSearchViewModel {
    private var searchTask: Task<Void, Never>?

    func queryChanged(_ text: String) {
        searchTask?.cancel()
        searchTask = Task {
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return } // cancelled
            await search(text)
        }
    }

    private func search(_ text: String) async { /* request, check Task.isCancelled */ }
}
```

### Limiting concurrency with a semaphore, and the version that deadlocks

```swift
import Foundation

// ✅ Acceptable legacy pattern: the semaphore blocks one dedicated serial
// "gate" queue thread, never the main thread, and at most 3 downloads run.
final class LimitedDownloader: @unchecked Sendable {
    private let gate = DispatchQueue(label: "com.example.download-gate", qos: .utility)
    private let slots = DispatchSemaphore(value: 3)

    func download(_ urls: [URL], each: @escaping @Sendable (URL, Data?) -> Void) {
        for url in urls {
            gate.async {
                self.slots.wait()                  // blocks the gate, not the caller
                URLSession.shared.dataTask(with: url) { data, _, _ in
                    each(url, data)
                    self.slots.signal()            // free the slot on every path
                }.resume()
            }
        }
    }
}

// ❌ Deadlock: called on the main thread, waits for a callback that is
// delivered on the main queue, which cannot run while main is blocked.
func fetchSynchronously(_ url: URL) -> Data? {
    let done = DispatchSemaphore(value: 0)
    nonisolated(unsafe) var result: Data?
    let session = URLSession(configuration: .default, delegate: nil, delegateQueue: .main)
    session.dataTask(with: url) { data, _, _ in
        result = data
        done.signal()
    }.resume()
    done.wait() // hangs forever if this runs on the main thread
    return result
}
```

### A repeating timer source that never crashes on release

```swift
import Foundation

final class RepeatingTimer: @unchecked Sendable {
    private let source: DispatchSourceTimer
    private let lock = NSLock()
    private var isRunning = false // guarded by `lock`

    init(interval: DispatchTimeInterval,
         queue: DispatchQueue,
         handler: @escaping @Sendable () -> Void) {
        source = DispatchSource.makeTimerSource(queue: queue)
        source.schedule(deadline: .now() + interval, repeating: interval,
                        leeway: .milliseconds(100)) // let the system coalesce wake-ups
        source.setEventHandler(handler: handler)
    }

    func resume() {
        lock.lock(); defer { lock.unlock() }
        guard !isRunning else { return } // keep suspend and resume balanced
        isRunning = true
        source.resume()
    }

    func suspend() {
        lock.lock(); defer { lock.unlock() }
        guard isRunning else { return }
        isRunning = false
        source.suspend()
    }

    deinit {
        source.setEventHandler(handler: nil) // drop captured references
        source.cancel()
        // Releasing a suspended or never-activated source crashes:
        // resume it so it can finish cancelling.
        if !isRunning { source.resume() }
    }
}
```

### Watching a file with a dispatch source

```swift
import Foundation

final class FileWatcher: @unchecked Sendable {
    private let url: URL
    private let queue = DispatchQueue(label: "com.example.file-watcher", qos: .utility)
    private var source: DispatchSourceFileSystemObject? // only touched on `queue`
    private var isWatching = false                      // only touched on `queue`
    private let onChange: @Sendable () -> Void

    init(url: URL, onChange: @escaping @Sendable () -> Void) {
        self.url = url
        self.onChange = onChange
    }

    deinit { source?.cancel() } // runs the cancel handler, which closes the descriptor

    func start() {
        queue.async {
            self.isWatching = true
            self.attach()
        }
    }

    func stop() {
        queue.async {
            self.isWatching = false
            self.source?.cancel()
            self.source = nil
        }
    }

    private func attach() {
        // Ignore a second start() and a delayed re-attach after stop().
        guard isWatching, source == nil else { return }
        let fd = url.withUnsafeFileSystemRepresentation { open($0!, O_EVTONLY) }
        guard fd >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd, eventMask: [.write, .extend, .delete, .rename], queue: queue)
        source.setEventHandler { [weak self] in
            guard let self, let source = self.source else { return }
            if !source.data.isDisjoint(with: [.delete, .rename]) {
                // Atomic saves replace the file: the old descriptor now points
                // at a deleted inode. Re-attach to the new file.
                source.cancel()
                self.source = nil
                self.queue.asyncAfter(deadline: .now() + .milliseconds(50)) { [weak self] in
                    self?.attach()
                }
            }
            self.onChange()
        }
        source.setCancelHandler { close(fd) } // the source does not own the descriptor
        self.source = source
        source.resume()
    }
}
```

### Data parallelism with concurrentPerform

```swift
import Foundation

/// Lets each iteration write its own slot without sharing a Swift array.
struct UncheckedBuffer<Element>: @unchecked Sendable {
    let base: UnsafeMutableBufferPointer<Element>
    subscript(index: Int) -> Element {
        get { base[index] }
        nonmutating set { base[index] = newValue }
    }
}

func checksums(of chunks: [Data]) -> [UInt32] {
    var results = [UInt32](repeating: 0, count: chunks.count)
    results.withUnsafeMutableBufferPointer { buffer in
        let output = UncheckedBuffer(base: buffer)
        // Synchronous: returns when every iteration is done.
        DispatchQueue.concurrentPerform(iterations: chunks.count) { index in
            // Each index is written by exactly one iteration: no data race.
            output[index] = chunks[index].reduce(0) { ($0 &* 31) &+ UInt32($1) }
        }
    }
    return results
}
```

If you have 100,000 tiny items, iterate over strides (for example 64 iterations of about 1,500 items each) so the per-iteration overhead stays negligible.

## Pitfalls and interview traps

> [!TRAP]
> "`queue.async(group:)` waits for my network call." It only covers the block itself. If the block starts an asynchronous request and returns, the group leaves immediately and `notify` fires before the response arrives. Use `enter()` before starting the request and `leave()` in its callback.

> [!TRAP]
> "`notify` waits for work added later." Notify blocks fire when the counter reaches zero and are then gone. Register `notify` after every `enter()`, or it can fire at once on an empty group and never fire again.

> [!WARNING]
> Calling `leave()` twice (for example once in a success path and once in a shared cleanup path) crashes with an unbalanced leave. `defer { group.leave() }` at the top of the callback is the safest pattern.

> [!TRAP]
> "Barriers make a global queue thread-safe." A barrier on a global queue is silently treated as a plain `async`. Your "exclusive" write runs concurrently with reads and the cache races.

> [!TRAP]
> "I will use a semaphore to make this async API synchronous so the code is simpler." On the main thread it hangs the UI and can deadlock if the callback needs the main queue. On a cooperative thread in Swift Concurrency it can deadlock the whole pool. It also blocks priority inversion resolution because a semaphore has no owner. Use a continuation and `await`, or keep the code asynchronous.

> [!WARNING]
> A `DispatchSemaphore` released while its value is below its initial value crashes. This happens when an object holding the semaphore is deallocated while a request it started is still holding a slot.

> [!TRAP]
> "`workItem.cancel()` stops the work." It only prevents a work item that has not started from running. A running item continues until its block returns, unless the block checks `isCancelled` itself.

> [!WARNING]
> A `DispatchSourceTimer` created in a function and not stored is deallocated at the end of the function and never fires. One stored but never resumed never fires either, and crashes when released.

## Interview questions

### Q1. What is a DispatchGroup and when would you use it?

A `DispatchGroup` tracks a set of units of work and tells you when all of them are done. Internally it is an atomic counter: `enter()` increments, `leave()` decrements, and when it reaches zero, registered `notify` blocks are submitted to their queues and threads blocked in `wait()` are woken. You use it to fan out independent work and join on completion: loading several endpoints before showing a screen, uploading a batch of files and then updating a status, or waiting for several Core Data contexts to save. For blocks you submit yourself, `queue.async(group:)` does the bookkeeping. For callback-based APIs you call `enter()` before starting each operation and `leave()` in its callback. In Swift Concurrency the same job is done with `async let` for a fixed number of children or `withTaskGroup` for a dynamic number, which adds error propagation and cancellation that a dispatch group does not have.

### Q2. What is the difference between `notify` and `wait` on a group?

`notify(queue:execute:)` is asynchronous: it registers a block and returns immediately; when the counter reaches zero, the block is submitted to the queue you gave. It is what you use on the main thread, typically with `notify(queue: .main)` to update the UI. `wait()` blocks the calling thread until the counter reaches zero, and `wait(timeout:)` returns `.success` or `.timedOut`. Waiting is acceptable on a background thread that has nothing else to do, for example in a command-line tool or a test, but on the main thread it causes a hang and on a GCD worker it ties up a pool thread. Also, `group.wait()` cannot resolve priority inversion, because the group does not know which threads will eventually call `leave()`. In practice: notify in app code, wait almost never.

### Q3. What does this print?

```swift
let group = DispatchGroup()
let queue = DispatchQueue.global(qos: .userInitiated)
for i in 1...3 {
    queue.async(group: group) {
        Thread.sleep(forTimeInterval: Double(4 - i) * 0.1)
        print(i)
    }
}
group.notify(queue: .main) { print("done") }
print("scheduled")
```

Output: `scheduled`, `3`, `2`, `1`, `done` (run from the main thread, with the run loop running). `async(group:)` enqueues three blocks on a concurrent queue and returns at once, so `scheduled` prints first. The blocks run in parallel and sleep 0.3, 0.2 and 0.1 seconds respectively, so they finish in reverse order: `3`, `2`, `1`. When the last one leaves the group, the notify block is submitted to the main queue and prints `done`. Two lessons: a concurrent queue starts blocks in order but they complete in any order, and `notify` waits for all of them without blocking anyone.

### Q4. What is wrong here, and what prints?

```swift
let group = DispatchGroup()
group.notify(queue: .main) { print("all done") }
for url in urls {
    DispatchQueue.global().async(group: group) {
        URLSession.shared.dataTask(with: url) { _, _, _ in print("loaded \(url)") }.resume()
    }
}
```

There are two bugs. First, `notify` is registered while the group is empty, so it fires immediately (on the next main queue turn) and never again. Second, `async(group:)` only tracks the outer block, which starts a data task and returns, so even if `notify` were registered later it would fire before any response arrived. The output is `all done` followed later by the `loaded` lines. The fix is to call `group.enter()` before `resume()` and `group.leave()` inside the completion handler (with `defer`), and register `notify` after the loop. In modern code you would write `withTaskGroup` and `try await URLSession.shared.data(from:)`, which cannot have either bug because the scope only ends after its children.

### Q5. How do barriers give you a reader-writer lock, and why not use one on a global queue?

On a custom concurrent queue, readers call `queue.sync { }` and run in parallel with each other. Writers call `queue.async(flags: .barrier) { }`. A barrier block waits for every block submitted before it to finish, then runs alone, then lets later blocks continue concurrently. Because the queue is FIFO, readers submitted after a barrier wait for it, so they always see the write, and a stream of readers cannot starve a writer. Writes are asynchronous, so writers do not wait. On a global queue a barrier is treated as a normal `async`, because the global queues are shared with the whole process and libdispatch will not let one client stall them; your "exclusive" write then races with reads. On a serial queue a barrier is pointless because every block is already exclusive. The pattern is legitimate, but for short critical sections a `Mutex` or unfair lock is cheaper than a queue hop per read.

### Q6. Barrier queue, serial queue, lock or actor: how do you choose?

It depends on the cost of the critical section and the calling context. A **lock** (`Mutex` on iOS 18+, `OSAllocatedUnfairLock` on iOS 16+, `NSLock` earlier) is the cheapest for very short sections, works from synchronous and async code, and records an owner so priority inversion is resolved; it must never be held across an `await`. A **serial queue** gives mutual exclusion plus the ability to make writes asynchronous, at the cost of a queue hop; it is natural when the protected component also does work in the background. A **barrier queue** adds real reader parallelism, which only pays off when reads take long enough to overlap meaningfully. An **actor** is the modern default for state shared across async code: the compiler enforces isolation, but every access from outside is an `await`, and reentrancy at suspension points means you must recheck invariants after each `await`. For a small, hot, synchronous cache, I would pick a `Mutex`; for a subsystem with async operations, an actor.

### Q7. What is a DispatchSemaphore and when is it legitimate to use one?

A counting semaphore holds an integer. `wait()` decrements it and blocks the thread if the value goes negative; `signal()` increments it and wakes one waiter. Initialised with n, it lets at most n holders proceed at once; initialised with 0, it is a one-shot "wait until signalled" gate. Legitimate uses today are narrow: limiting how many resource-heavy operations run concurrently in GCD-based code, on a dedicated background thread or gate queue that is allowed to block; bridging in tests or command-line tools where nothing else needs the thread; and low-level producer-consumer code outside Swift Concurrency. The uncontended path is cheap, but every wait that actually blocks takes a thread out of service and, because the semaphore has no owner, the system cannot boost whoever will signal it.

### Q8. Why is using a semaphore to turn async code into sync code dangerous?

It blocks a thread while it waits, and every context punishes that differently. On the main thread it freezes the UI; if the operation needs the main queue to complete (a completion handler delivered on main, a framework that hops to main), it never completes, and the app deadlocks or is killed by the watchdog. It defeats priority inversion avoidance: the waiting thread may be high QoS while the signalling work runs at background QoS, and since a semaphore has no owner, the system cannot boost it. On GCD workers it encourages thread explosion. In Swift Concurrency it is worst: the cooperative pool has one thread per core and never grows, so a few tasks blocked on semaphores waiting for other tasks can occupy every thread, and the tasks that would signal never run. Apple's guidance is explicit that tasks must always make forward progress. The fix is `withCheckedContinuation` and `await`, or redesigning the caller to be asynchronous.

> [!SENIOR]
> A common legacy example: a synchronous `accessToken()` method used by dozens of call sites, implemented with a semaphore around an async refresh. Under load on a slow network it caused launch watchdog kills. The incremental fix was to make the method `async`, bridge old callers with a completion-handler wrapper, and make concurrent refreshes share one in-flight task, so ten callers waiting for a token produce one network request instead of ten blocked threads.

### Q9. When does a DispatchSemaphore crash?

The well-known crash is deallocating a semaphore whose current value is lower than its initial value: libdispatch treats that as "deallocated while in use" and terminates with a clear message. It happens when an object that owns a semaphore goes away while a slot is still taken, for example a downloader released while one of its requests is in flight and has not called `signal()`. It also happens when you initialise with a value, call `wait()` on a path that never signals because of an early return or an error. The fixes are to signal on every path (`defer { semaphore.signal() }` right after a successful wait in synchronous code), keep the owner alive until outstanding work completes, or restructure so the semaphore is not needed. The other failure modes are not crashes but hangs: waiting on the main thread for work that needs the main thread.

### Q10. What does `DispatchWorkItem.cancel()` actually do?

It sets a cancelled flag on the item. If the item has not started yet, when its queue reaches it, it returns immediately without running your block, and its notify blocks still run because the item counts as completed. If the item is already running, cancellation has no effect on it: GCD does not preempt or interrupt blocks. To stop long work early, the block must check `isCancelled` on the item periodically, which means capturing a reference to the item (usually weakly, to avoid a cycle between the item and its own block). That cooperative model is the same one Swift Concurrency uses with `Task.isCancelled` and `Task.checkCancellation()`. Two related rules: a work item is meant to run once, so create a new one rather than resubmitting, and `wait()` on a work item in a serial queue boosts its QoS, unlike waiting on a semaphore.

### Q11. How do you debounce and throttle with GCD?

Debounce means "run only after events stop for a while", for example searching 300 ms after the last keystroke. Keep a reference to the pending `DispatchWorkItem`; on every event, cancel it, create a new item, and schedule it with `asyncAfter`. Only the last item survives long enough to run. Throttle means "run at most once per interval", for example sending a scroll analytics event at most once per second. Record the time of the last execution (with a monotonic clock such as `DispatchTime.now()`), and either drop events inside the interval or schedule one trailing execution at the end of it. Both need their state protected: confine them to one queue or guard them with a lock. In Swift Concurrency, debounce by cancelling the previous `Task` and starting a new one that awaits `Task.sleep(for:)` before doing the work, and in Combine with `debounce(for:scheduler:)` and `throttle(for:scheduler:latest:)`. A good answer also says which one the product needs: search is debounce, rate-limited telemetry is throttle.

### Q12. When would you use a `DispatchSourceTimer` instead of `Timer`, and what are its pitfalls?

`Timer` depends on a run loop and its modes: it only fires on a thread whose run loop is running, in the modes it was added to. `DispatchSourceTimer` fires on a dispatch queue, needs no run loop, works on any queue, supports leeway for energy efficiency, and is good for background polling, heartbeats and timeouts. Its pitfalls are lifecycle ones: the source is created inactive and must be resumed; you must retain it or it is deallocated and never fires; `suspend()` and `resume()` must be balanced; releasing a suspended or never-activated source crashes, so a typical `deinit` cancels it and resumes it if it is suspended; the event handler captures what it uses, so capture `self` weakly. For UI work tied to the display refresh, neither is right: use `CADisplayLink`. In async code, a loop with `Task.sleep(for:)` and a deadline is usually simpler.

### Q13. What is the difference between `asyncAfter(deadline:)` and `asyncAfter(wallDeadline:)`?

`deadline:` takes a `DispatchTime`, which is based on the system's monotonic uptime clock. It does not advance while the device is asleep, so a 10-minute delay measured in uptime may take longer in real time if the phone sleeps in between. It is the right choice for UI delays, debouncing and timeouts. `wallDeadline:` takes a `DispatchWallTime`, based on the wall clock, which keeps counting while the device sleeps; it fits "do this at roughly this real-world time" logic, though on iOS a suspended app runs nothing anyway. Both guarantee "not before" the deadline, not "exactly at": the block is submitted after the deadline and then waits for its queue. Neither can be cancelled if you pass a plain closure; pass a `DispatchWorkItem` and cancel that. In Swift Concurrency, `Task.sleep(for:)` uses a continuous clock by default and is cancellable.

### Q14. How does `concurrentPerform` work and when should you use it?

`DispatchQueue.concurrentPerform(iterations:execute:)` runs your closure once per index, in parallel, and returns only when all iterations have finished. The calling thread participates, and libdispatch brings in worker threads up to roughly the number of active cores at the caller's QoS, so it does not cause thread explosion. It suits data-parallel CPU work where iterations are independent: processing pixel rows, hashing chunks, running a simulation step for many particles. Make the work per iteration large enough to amortise scheduling overhead and the iteration count several times higher than the core count so faster cores pick up slack. Write results by index into preallocated storage, never append to a shared array. Do not call it from the main thread for long work, since it blocks until completion. In Swift Concurrency the equivalent is a task group over coarse chunks, which suspends the caller instead of blocking it.

### Q15. How would you watch a file for changes on iOS?

Open the file with `O_EVTONLY` to get a descriptor that does not prevent the volume from unmounting, then create `DispatchSource.makeFileSystemObjectSource(fileDescriptor:eventMask:queue:)` with events such as `.write`, `.extend`, `.delete` and `.rename`, set an event handler, set a cancel handler that closes the descriptor, and resume it. Under the hood it is a kqueue vnode filter. The important senior detail: many writers save atomically by writing a temporary file and renaming it over the original. Your descriptor then refers to the old, deleted inode, you receive `.delete` or `.rename`, and you must cancel the source and attach a new one to the new file. To watch a directory for added or removed files, watch the directory descriptor with `.write`. For shared files between an app and its extensions in an App Group, `NSFilePresenter` and `NSFileCoordinator` are the higher-level coordinated alternative.

### Q16. How would you migrate a codebase that uses groups, semaphores and work items to Swift Concurrency?

Map each primitive to its structured equivalent and migrate from the leaves up. Callback APIs get async wrappers with `withCheckedThrowingContinuation`, making sure each continuation resumes exactly once. Dispatch groups become `async let` for fixed fan-out and `withThrowingTaskGroup` for dynamic fan-out; you gain error propagation and automatic cancellation of siblings. Semaphores used to wait for results disappear, replaced by `await`. Semaphores used to cap concurrency become a task group that adds a new child only after `group.next()` returns, keeping at most N in flight. Barrier-protected state becomes an actor, or a `Mutex` when callers are synchronous and the critical section is short. Work item debouncers become cancellable tasks with `Task.sleep`. Timer sources become async loops with a clock deadline. Throughout, enable strict concurrency checking module by module, since the compiler then finds the shared mutable state that GCD code protected only by convention. The order matters: never introduce `await` while a semaphore can still block a cooperative thread somewhere in the same call path.

## Problem solving

### Problem 1: Fetch with a timeout using a work item

Using only GCD, call a completion-handler API and deliver either its result or a timeout error after 5 seconds, whichever comes first, exactly once, on the main queue. Do not block any thread.

#### Solution

```swift
import Foundation

enum FetchError: Error { case timedOut }

func fetch(withTimeout seconds: Double,
           operation: @escaping @Sendable (@escaping @Sendable (Result<Data, Error>) -> Void) -> Void,
           completion: @escaping @MainActor (Result<Data, Error>) -> Void) {
    let lock = NSLock()
    nonisolated(unsafe) var finished = false // guarded by `lock`

    // Returns true only for the first caller.
    @Sendable func claim() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if finished { return false }
        finished = true
        return true
    }

    // DispatchWorkItem is not Sendable, but cancel() is safe from any thread.
    nonisolated(unsafe) let timeout = DispatchWorkItem {
        guard claim() else { return }
        MainActor.assumeIsolated { completion(.failure(FetchError.timedOut)) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: timeout)

    operation { result in
        guard claim() else { return } // timed out already: drop the late result
        timeout.cancel()
        DispatchQueue.main.async {
            completion(result)
        }
    }
}
```

The race between "result arrives" and "timeout fires" is settled by `claim()`, which flips a flag under a lock so only one side delivers. The timeout is a work item, so a successful result cancels it. Nothing blocks: a group with `wait(timeout:)` would also work, but only by parking a thread for up to five seconds. The structured version is a task group with two children (the operation and a `Task.sleep`) where the first to finish wins and `cancelAll()` stops the other.

### Problem 2: A bounded parallel downloader with a group and a semaphore

Download a list of URLs with at most 4 in flight, collect the results in the original order, and call a completion on the main queue when all are done. Use GCD only. Then show the Swift Concurrency version.

#### Solution

```swift
import Foundation

final class BoundedDownloader: @unchecked Sendable {
    private let gate = DispatchQueue(label: "com.example.bounded-gate", qos: .utility)
    private let slots: DispatchSemaphore
    private let session: URLSession

    init(maxConcurrent: Int = 4, session: URLSession = .shared) {
        slots = DispatchSemaphore(value: maxConcurrent)
        self.session = session
    }

    func download(_ urls: [URL], completion: @escaping @MainActor ([Data?]) -> Void) {
        let group = DispatchGroup()
        let lock = NSLock()
        nonisolated(unsafe) var results = [Data?](repeating: nil, count: urls.count)

        for (index, url) in urls.enumerated() {
            group.enter()
            gate.async {
                self.slots.wait() // blocks only the gate's thread
                self.session.dataTask(with: url) { data, _, _ in
                    lock.lock()
                    results[index] = data // keep original order
                    lock.unlock()
                    self.slots.signal()
                    group.leave()
                }.resume()
            }
        }

        group.notify(queue: .main) {
            lock.lock()
            let ordered = results
            lock.unlock()
            MainActor.assumeIsolated { completion(ordered) }
        }
    }
}

// Swift Concurrency: no blocked threads, cancellation for free.
func downloadAll(_ urls: [URL], maxConcurrent: Int = 4) async -> [Data?] {
    await withTaskGroup(of: (Int, Data?).self) { group in
        var results = [Data?](repeating: nil, count: urls.count)
        var next = 0
        func addNext() {
            guard next < urls.count else { return }
            let index = next, url = urls[index]
            next += 1
            group.addTask { (index, try? await URLSession.shared.data(from: url).0) }
        }
        for _ in 0..<min(maxConcurrent, urls.count) { addNext() }
        while let (index, data) = await group.next() {
            results[index] = data
            addNext() // keep the window full
        }
        return results
    }
}
```

The GCD version needs three primitives: a semaphore to cap concurrency, a group to detect completion, and a lock to protect the results array, plus a dedicated gate queue so the blocking wait never touches the main thread or many pool threads. The task group version expresses the same sliding window with no blocking at all, keeps order by index, and cancels outstanding downloads automatically if the calling task is cancelled.

### Problem 3: Coalesce change notifications

A model layer posts "data changed" hundreds of times per second during a sync. The UI should refresh at most once per run of changes, on the main queue, without timers. Use a dispatch source.

#### Solution

```swift
import Foundation

/// Many calls to `signal()` from any thread produce few handler runs:
/// a user-data source merges pending events until the handler executes.
final class ChangeCoalescer: @unchecked Sendable {
    private let source: DispatchSourceUserDataAdd

    init(queue: DispatchQueue = .main, handler: @escaping @Sendable (_ changes: UInt) -> Void) {
        let source = DispatchSource.makeUserDataAddSource(queue: queue)
        source.setEventHandler { [weak source] in
            guard let source else { return }
            handler(source.data) // number of signals merged into this run
        }
        source.activate()
        self.source = source
    }

    func signal() {
        source.add(data: 1) // cheap, lock-free, callable from any thread
    }

    deinit {
        source.cancel()
    }
}
```

`DispatchSourceUserDataAdd` adds every `add(data:)` into a pending value. While the handler is waiting to run on the main queue, further signals just increase the number, so a burst of 500 calls produces one or a few handler runs, each told how many changes it covers. It is lock-free and needs no timer. In Swift Concurrency or Combine you would reach for a debounced `AsyncSequence` or `debounce` operator, but the dispatch source is the lowest-overhead option for very hot paths.

## Recap

- `DispatchGroup` is a counter: `enter`/`leave` (balanced, `defer` the leave), `notify` (async, one-shot, fires immediately on an empty group), `wait` (blocks, no inversion resolution).
- `async(group:)` covers only the block, not async work it starts; callback APIs need explicit `enter` and `leave`.
- Barriers give reader-writer access only on custom concurrent queues; on global queues they are plain `async`. Readers `sync`, writers `async(flags: .barrier)`, check-then-act inside one barrier.
- Semaphores block threads and have no owner: never on the main thread, never in Swift Concurrency, and signal on every path or the semaphore crashes on release.
- `DispatchWorkItem.cancel()` only skips items that have not started; running work must check `isCancelled`. Use a fresh item per debounce.
- Dispatch sources are created inactive, must be retained and resumed, need balanced suspend and resume, and crash if released while suspended. Use leeway on timers.
- `asyncAfter(deadline:)` uses uptime (pauses in sleep), `wallDeadline:` uses wall time; neither is cancellable without a work item.
- `concurrentPerform` is a synchronous parallel loop sized to the cores; write results by index.
- Migration map: group to `async let` or task group, semaphore to continuation or sliding-window task group, barrier to actor or `Mutex`, work item to cancellable `Task`.
