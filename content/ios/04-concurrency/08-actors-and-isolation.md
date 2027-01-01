---
title: Actors & Isolation
summary: How actors serialise access through executors, why cross-actor calls are async, reentrancy and the bugs it causes, nonisolated and isolated parameters, MainActor and global actors, custom executors, an image loader with in-flight de-duplication, and default MainActor isolation in Swift 6.2.
level: senior
tags: [swift, concurrency, actors, mainactor, isolation, reentrancy, swift6]
checked: 2026-12-23
---

## Overview

After the class that sends offline notes became an actor, its crashes stopped, and a week later the first complaint arrived: "I wrote a note on the train and it is gone." The actor made it impossible for two threads to change the array at once, and the compiler accepts this code without a warning:

```swift
actor Outbox {
    private var pending: [Note] = []

    func add(_ note: Note) { pending.append(note) }

    func flush() async throws {
        for note in pending { try await api.upload(note) }
        pending.removeAll()
    }
}
```

While one note uploads, the actor is free, so `add` can run. The loop works on its own copy of the array, so the new note is never uploaded, and then `removeAll()` deletes it. There is no data race here, and a note is still lost. This is **reentrancy**: at every `await`, an actor can let other calls in.

An **actor** is a reference type that protects its mutable state by allowing only one piece of code at a time to run on it. Code outside the actor must ask for that state, and asking is asynchronous. The compiler enforces this, so data races on actor state are impossible in checked code.

Actors arrived with Swift 5.5 and are the centre of Swift 6's data-race safety. The `MainActor` is the most used actor of all: every view controller, every SwiftUI view and, since Swift 6.2's approachable concurrency defaults, every unannotated type in a new app target is isolated to it.

Expect to explain the executor model, reentrancy and how to fix a duplicated network request inside an actor, when `nonisolated`, `isolated` parameters or `MainActor.assumeIsolated` are appropriate, why one big actor can become a bottleneck, and what default MainActor isolation changes in a codebase.

## How it works under the hood

### The problem actors solve

Shared mutable state needs an owner. Before actors you picked a lock or a serial queue and promised, by convention, that every access went through it. Nothing checked the promise. An actor turns the promise into a type-system rule:

- The actor's stored properties and methods are **isolated** to the actor instance.
- Isolated code can be called synchronously only from code that is already isolated to the same actor.
- Everything else must `await`, which means "enqueue this work on the actor and suspend until it runs".
- Values crossing the boundary must be `Sendable` (or be transferred with `sending`), so you cannot smuggle a mutable reference out and mutate it elsewhere.

### The mailbox and the serial executor

Every actor has a **serial executor**. Conceptually it is a mailbox: a queue of jobs (partial tasks) waiting to run on the actor, processed one at a time. The default actor implementation does not own a thread. When a job is enqueued on an idle actor, the actor is scheduled onto the cooperative pool; a pool thread runs the actor's jobs one after another and then releases the actor.

```mermaid
flowchart LR
  T1["Task 1: await cache.get"] --> M["Actor mailbox: job queue"]
  T2["Task 2: await cache.set"] --> M
  T3["Task 3: await cache.get"] --> M
  M --> E["Serial executor: one job at a time"]
  E --> P["Any cooperative pool thread"]
```

Consequences:

- An actor is not a thread. Two consecutive jobs on the same actor can run on different threads. Only the `MainActor` is tied to one thread.
- An actor hop is cheap when the destination is free: the runtime can switch the current thread to run the actor directly instead of handing off to another thread.
- Do not rely on strict FIFO order between jobs from different tasks: the runtime takes priority into account, and it escalates the actor when a high-priority job waits behind low-priority work.

### Cross-actor calls are always async

Even a synchronous actor method becomes `await` from outside:

```swift
actor Counter {
    private(set) var value = 0
    func increment() { value += 1 }   // synchronous inside the actor
}

let counter = Counter()
await counter.increment()             // async from outside: may have to wait its turn
let current = await counter.value     // reading isolated state is also a request
```

The `await` is not about the method's work; it is about getting onto the actor. The actor might be busy running another job, so the caller must be able to suspend. This is also why actor state cannot be read synchronously from a SwiftUI `body` or a table view data source unless that state lives on the main actor.

A `let` constant of a `Sendable` type is immutable, so it can be read without `await` from code in the same module.

### Reentrancy

Swift actors are **reentrant**: when an actor method suspends at an `await`, the actor is free to run other jobs, including other calls to the same method. When the first call resumes, the actor's state may have changed.

```mermaid
sequenceDiagram
  participant A as Call 1 for url
  participant Act as ImageCache actor
  participant B as Call 2 for url
  A->>Act: cache miss, start download, await
  Note over Act: actor is free while call 1 waits
  B->>Act: cache miss again, second download
  Act-->>A: resume, store image
  Act-->>B: resume, store image again
```

Here it is step by step, first with two downloads and then with the task stored first:

```play
actor-reentrancy
```

Why reentrant? A non-reentrant actor would hold its mailbox closed during every `await`. Two actors awaiting each other would deadlock, and any slow network call inside an actor would block every other caller, which is the thread-blocking problem actors were meant to avoid. Reentrancy keeps progress guaranteed and makes deadlocks between actors impossible, at the cost of making every `await` a point where invariants may break.

The rules that follow:

1. **Do all state checks and mutations synchronously**, without an `await` between the check and the act.
2. **Re-check state after every `await`**; never assume a value read before the suspension is still current.
3. **Store in-flight work** (a `Task` in a dictionary) so concurrent callers join the same operation instead of starting another.

### `nonisolated` members

`nonisolated` marks a member of an actor (or of a global-actor-isolated type) as not isolated. It can be called synchronously from anywhere, but it cannot touch isolated state. Typical uses:

- Computed properties derived from `let` constants: `nonisolated var description: String { "Cache(\(name))" }`.
- Protocol requirements that must be synchronous: `Hashable`, `CustomStringConvertible`, `Identifiable.id` based on a `let`.
- Synchronous fast paths backed by their own lock, such as a `Mutex`-protected memory cache that table view cells read during configuration.

In Swift 6.2, `nonisolated` on an async function means `nonisolated(nonsending)` when approachable concurrency is on: it runs on the caller's actor. `@concurrent` runs it on the pool.

### Isolated parameters, `#isolation` and `@isolated(any)`

Isolation is a property of a function, and you can choose the actor at the call site:

- **`isolated` parameters.** `func transfer(_ amount: Int, from account: isolated BankAccount)` runs on `account`'s executor. Inside, you can touch `account`'s state synchronously. It is useful for batching many operations on one actor in a single hop, and for free functions and extensions that need actor access.
- **`#isolation`.** A default argument `isolation: isolated (any Actor)? = #isolation` captures the caller's actor (or `nil` when the caller is nonisolated), so a generic async helper runs on its caller's actor. Before Swift 6.2 this was the way to write "inherit the caller's isolation"; `nonisolated(nonsending)` now does it by default with approachable concurrency. Many standard library APIs use one of the two, such as `withTaskGroup` and `withCheckedContinuation`, which is why their bodies can touch actor state.
- **`@isolated(any)` function types** (SE-0431). A closure of this type carries its isolation with it, readable through `fn.isolation`. `Task.init` and `addTask` take `@isolated(any)` closures, which lets the runtime enqueue a new task directly on the right actor. As a result, tasks created one after another from the same actor start in creation order on that actor.

### MainActor and global actors

A **global actor** is a singleton actor you can apply as an attribute to types, functions, properties and closures. `@MainActor` is the built-in one; its executor is the main dispatch queue, so it is the only actor tied to a single thread.

- `UIViewController`, `UIView`, `UIApplicationDelegate` and the SwiftUI `View` protocol (since the iOS 18 SDK) are `@MainActor`, so subclasses and conforming types inherit it.
- A custom global actor is declared with `@globalActor` and a `static let shared` instance. Use it when several types must share one isolation domain off the main thread, such as everything that touches one SQLite connection.

Ways to get onto the main actor:

| Technique | Meaning | Use when |
| --- | --- | --- |
| `@MainActor func update()` | The function is isolated; callers outside must `await` | Default: put isolation on the declaration |
| `@MainActor` on the type | Every member is isolated | View models, coordinators, UI controllers |
| `await MainActor.run { ... }` | Hop to the main actor for one synchronous closure | Occasional hop from nonisolated code, legacy style |
| `Task { @MainActor in ... }` | New unstructured task on the main actor | Starting main-actor work from a nonisolated synchronous context |
| `MainActor.assumeIsolated { ... }` | No hop: assert you are already on the main actor and get isolated access synchronously; traps otherwise | Callbacks guaranteed on the main thread but not annotated |

### Actors versus classes with locks

| | Actor | Class with a lock (`Mutex`) |
| --- | --- | --- |
| Caller API | Async (`await`) | Synchronous |
| Waiting | Suspends the task, thread is free | Blocks the thread |
| Compiler checking | Full isolation and `Sendable` checking | State stored inside a `Mutex` is reachable only through `withLock`; with a separate lock (`NSLock`), correct use is on you |
| Methods that `await` | Allowed, but the actor is released at each `await` (reentrancy) | Never hold the lock across `await` |
| Overhead per operation | An actor hop, possibly a thread switch | A few nanoseconds uncontended |
| Composes with async code | Naturally | Only for tiny synchronous sections |
| Best for | Stateful services with async operations | Synchronous APIs, hot paths, C callbacks, state read by UI synchronously |

### Custom executors

An actor can provide its own serial executor by implementing `unownedExecutor` (SE-0392). On iOS 17+, `DispatchSerialQueue` conforms to `SerialExecutor`, so an actor can run all its jobs on a specific dispatch queue. Use cases are narrow but real: a framework that delivers callbacks on a queue you choose (AVFoundation capture output, a C library whose calls must all happen on one serial queue), where you want the actor's code and those callbacks on the same queue so the callbacks can use `assumeIsolated` instead of hopping. That last part needs iOS 18: on iOS 17 the runtime cannot recognise a plain dispatch callback as being on the actor, and `assumeIsolated` traps (SE-0424 fixed this). Task executors (`withTaskExecutorPreference`, iOS 18+) are a separate, rarer tool for steering nonisolated work.

### Default MainActor isolation (Swift 6.2)

Swift 6.2 added a module-level setting for **default actor isolation** (SE-0466). With it set to `MainActor`, every declaration in the module that has no explicit isolation is inferred `@MainActor`. In Xcode 26 and later, new app targets turn it on, together with the other approachable concurrency features (`nonisolated(nonsending)` by default and inferred isolated conformances). In Swift packages it is `.defaultIsolation(MainActor.self)` in `swiftSettings`.

What it means for app code:

- Most app code (views, view models, coordinators, small helpers) is UI code, and now it simply is main-actor code. Most `Sendable` errors disappear because nothing crosses an isolation boundary unless you ask it to.
- Concurrency becomes **opt-in**: work that must run off the main thread is marked `@concurrent`, or lives in an actor or a `nonisolated` type.
- Model types are main-actor isolated too, including their protocol conformances. A `Codable` struct inferred `@MainActor` has a main-actor-isolated conformance, so it cannot be decoded inside a `@concurrent` function. Mark pure data types `nonisolated` (SE-0449 allows it on a type) so they are usable everywhere.
- Libraries and packages should usually keep the default of nonisolated, because their clients decide isolation.

The trade-off: you trade "everything is concurrent and the compiler complains" for "everything is serial on the main thread and the compiler is quiet". Performance problems then show up as main-thread hangs rather than compiler errors, so profiling discipline matters more.

## Code examples

### Reentrancy bug and two fixes

```swift
actor BankAccount {
    private(set) var balance: Int
    private let ledger: LedgerService

    init(balance: Int, ledger: LedgerService) {
        self.balance = balance
        self.ledger = ledger
    }

    // ❌ check, await, act: two concurrent withdrawals can both pass the check
    func withdrawBroken(_ amount: Int) async throws {
        guard balance >= amount else { throw BankError.insufficientFunds }
        try await ledger.record(.withdrawal(amount))   // actor is free while this runs
        balance -= amount                               // balance may now go negative
    }

    // ✅ fix 1: mutate before suspending, roll back on failure
    func withdraw(_ amount: Int) async throws {
        guard balance >= amount else { throw BankError.insufficientFunds }
        balance -= amount                               // reserve synchronously
        do {
            try await ledger.record(.withdrawal(amount))
        } catch {
            balance += amount                           // compensate
            throw error
        }
    }

    // ✅ fix 2: re-check after the await when you cannot reserve first
    func withdrawAfterApproval(_ amount: Int) async throws {
        try await ledger.approve(.withdrawal(amount))
        guard balance >= amount else { throw BankError.insufficientFunds }   // re-check now
        balance -= amount
    }
}
```

### An image loader with in-flight de-duplication

```swift
import UIKit

enum ImageLoaderError: Error { case undecodable }

actor ImageLoader {
    private enum Entry {
        case loading(Task<UIImage, Error>)
        case ready(UIImage)
    }

    private var entries: [URL: Entry] = [:]
    private let session: URLSession

    init(session: URLSession = .shared) { self.session = session }

    func image(for url: URL) async throws -> UIImage {
        // 1. Synchronous check: no await between reading and writing `entries`.
        if let entry = entries[url] {
            switch entry {
            case .ready(let image):
                return image
            case .loading(let task):
                return try await task.value            // join the in-flight download
            }
        }

        // 2. Register the in-flight task BEFORE the first await.
        let task = Task { [session] in
            try await Self.download(url, session: session)
        }
        entries[url] = .loading(task)

        // 3. After the await, state may have changed (`clear()` may have run),
        //    so replace the entry only if it is still ours.
        do {
            let image = try await task.value
            if isCurrent(task, for: url) { entries[url] = .ready(image) }
            return image
        } catch {
            if isCurrent(task, for: url) { entries[url] = nil }   // allow a retry later
            throw error
        }
    }

    private func isCurrent(_ task: Task<UIImage, Error>, for url: URL) -> Bool {
        if case .loading(let current) = entries[url] { return current == task }
        return false
    }

    func clear() {
        for case .loading(let task) in entries.values { task.cancel() }
        entries.removeAll()
    }

    /// Network and decoding run on the cooperative pool, not on the actor.
    @concurrent
    private static func download(_ url: URL, session: URLSession) async throws -> UIImage {
        let (data, _) = try await session.data(from: url)
        guard let image = UIImage(data: data)?.preparingForDisplay() else {
            throw ImageLoaderError.undecodable
        }
        return image
    }
}
```

Points an interviewer looks for: the check and the registration of the task happen in one synchronous stretch, so a second caller always finds the `.loading` entry; heavy work (download, decode via `preparingForDisplay()`) is off the actor so the actor stays responsive; failures remove the entry so a retry can happen; and the in-flight task is unstructured on purpose, so one caller's cancellation does not cancel the download for the others. A production version also bounds the cache (cost-based eviction, or `NSCache` for decoded images) and cancels the shared task when the last waiter goes away.

### Batching with an `isolated` parameter

```swift
actor Inventory {
    var stock: [String: Int] = [:]
}

/// Runs entirely on `inventory`'s executor: one hop for the whole batch.
func applyRestock(_ deliveries: [(sku: String, quantity: Int)], to inventory: isolated Inventory) {
    for delivery in deliveries {
        inventory.stock[delivery.sku, default: 0] += delivery.quantity   // no await needed
    }
}

// Caller:
// await applyRestock(deliveries, to: inventory)   // one await instead of N
```

### A custom global actor for a database

```swift
import SQLite3

@globalActor
actor DatabaseActor {
    static let shared = DatabaseActor()
}

@DatabaseActor
final class LocalStore {
    private var handle: OpaquePointer?          // non-Sendable C handle, safely confined

    init(path: String) throws {
        guard sqlite3_open(path, &handle) == SQLITE_OK else { throw StoreError.openFailed }
    }

    func execute(_ sql: String) throws {
        guard sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK else {
            throw StoreError.queryFailed
        }
    }
}

@DatabaseActor
final class SyncEngine {
    private let store: LocalStore               // same global actor: synchronous calls
    init(store: LocalStore) { self.store = store }
    func applyChanges(_ statements: [String]) throws {
        for sql in statements { try store.execute(sql) }   // no await between them
    }
}
```

Both classes share one isolation domain, so they call each other synchronously, and the C handle is never touched by two threads at the same time. A per-instance actor would force an `await` for every call between them.

### `MainActor.assumeIsolated` for a main-thread delegate

```swift
import CoreLocation

@MainActor
final class LocationModel: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()   // created on the main thread
    private(set) var latest: CLLocation?

    override init() {
        super.init()
        manager.delegate = self
    }

    // Delegate requirements are nonisolated, but Core Location calls back on the
    // thread whose run loop created the manager: the main thread here.
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated {
            latest = locations.last              // traps in debug and release if not on main
        }
    }
}
```

`assumeIsolated` adds no hop and no delay. It is a checked assertion: if the guarantee ever breaks (someone creates the manager on a background thread), the app crashes at the line that broke it instead of racing silently.

### A custom executor for a capture pipeline

```swift
import AVFoundation

actor CameraController {
    private let queue = DispatchSerialQueue(label: "camera.session")   // iOS 17+
    private let session = AVCaptureSession()

    // Every job of this actor runs on `queue`.
    nonisolated var unownedExecutor: UnownedSerialExecutor {
        queue.asUnownedSerialExecutor()
    }

    func start() {
        session.startRunning()            // blocking call, but on our own queue, not the pool
    }

    func stop() {
        session.stopRunning()
    }

    /// For framework callbacks that AVFoundation delivers on `queue`.
    /// Needs iOS 18+: on iOS 17 this check traps even on the right queue.
    nonisolated func handleCallbackOnSessionQueue() {
        assumeIsolated { isolatedSelf in
            _ = isolatedSelf.session.isRunning    // synchronous, isolated access
        }
    }
}
```

`startRunning()` blocks for a noticeable time; running it on a dedicated serial queue keeps it off both the main thread and the cooperative pool, and the actor still gives compiler-checked isolation for the session.

### Default MainActor isolation in practice (Swift 6.2+)

```swift
// App target with Default Actor Isolation = MainActor.

final class CartModel {                       // implicitly @MainActor
    var items: [Item] = []
    func add(_ item: Item) { items.append(item) }
}

nonisolated struct Item: Codable, Sendable {  // opt out: usable from any isolation
    let id: String
    let price: Decimal
}

nonisolated struct CatalogDecoder {
    @concurrent
    func decode(_ data: Data) async throws -> [Item] {
        try JSONDecoder().decode([Item].self, from: data)   // runs on the pool
    }
}

@MainActor
func refresh(cart: CartModel, data: Data) async throws {
    let items = try await CatalogDecoder().decode(data)   // hop out, then back
    items.forEach(cart.add)
}
```

Without `nonisolated` on `Item`, its `Codable` conformance would be inferred as main-actor isolated and must not be used in the `@concurrent` decoder. The compiler reports this for `decode(Item.self, from:)`; wrapped as `[Item].self`, Swift 6.4 can miss it, so do not rely on the diagnostic.

## Pitfalls and interview traps

> [!TRAP]
> "Actors make my code free of race conditions." They make it free of **data races** on actor state. Logic races across `await` remain: a check before an `await` and an action after it can interleave with another call. The guard-await-mutate pattern is the most common actor bug in code reviews.

> [!TRAP]
> "An actor runs on its own background thread." It has no thread. Its jobs run on whatever cooperative pool thread is available, one at a time. Only the `MainActor` is tied to a specific thread. Code that uses thread-local storage or expects the same thread across calls is wrong inside actors.

> [!WARNING]
> Doing slow synchronous work inside an actor method (decoding a large JSON, resizing images, synchronous disk I/O) blocks every other caller of that actor for the duration, and for the `MainActor` that means the UI. Keep actor methods short; move heavy work into `@concurrent` or nonisolated helpers and come back to the actor only to update state.

> [!TRAP]
> "Making a class an actor fixes the crash." Converting a class to an actor changes every call site to `await`, changes synchronous APIs into asynchronous ones, and introduces reentrancy at each `await` inside it. It also cannot satisfy synchronous protocol requirements that touch state. Sometimes a `Mutex` inside a `final class` is the smaller, more correct change.

> [!TRAP]
> "`MainActor.run` is how you update UI from async code." In modern code you annotate the function or type `@MainActor` and let the compiler insert the hop. `MainActor.run` scattered through a codebase is a sign that isolation was never designed. It also cannot be used from synchronous code, because it is async.

> [!WARNING]
> `MainActor.assumeIsolated` and `actor.assumeIsolated` trap when the assumption is wrong, in release builds too. Use them only where the framework documents the callback thread or queue, and prefer an isolated conformance or a proper `@MainActor` API when one exists.

> [!TRAP]
> "One actor for the whole data layer keeps things simple." Every call serialises through one mailbox, so unrelated work (avatars, feed, settings) queues behind each other, and every caller pays a hop. Split actors by state that changes together, and keep read-mostly data in immutable `Sendable` snapshots.

## Interview questions

### Q1. What problem do actors solve, and how is an actor different from a class protected by a lock?

Actors solve shared mutable state without data races, with the compiler checking the rules. An actor's stored state is isolated: only code running on that actor can touch it, external callers must `await`, and values crossing the boundary must be `Sendable`. A data race on actor state is therefore a compile error, not a convention.

A class with a separate lock such as `NSLock` gives mutual exclusion too, but nothing checks that every access takes the lock (`Mutex` improves this by storing the state inside the lock), and a lock blocks the calling thread while it waits. An actor suspends the caller instead, freeing the thread. Its methods can also `await`, which must never happen while holding a lock, because the actor is released at each suspension.

The trade-offs run the other way as well. A lock gives a synchronous API and costs a few nanoseconds; an actor forces callers to be async, costs a hop, and is reentrant at every `await`, so logic must be written to tolerate interleaving. I default to actors for stateful services with async operations and to `Mutex` for small synchronous state such as counters, caches read during cell configuration, or C callback bridges.

### Q2. How does an actor actually execute code? Does it have a thread?

It has a serial executor, not a thread. Think of a mailbox: each call from outside enqueues a job (a partial task) on the actor. When the actor has work and is not already running, it is scheduled onto the cooperative thread pool. A pool thread then runs the actor's jobs one at a time and releases the actor when the queue is empty or when the runtime decides to yield.

So consecutive jobs on the same actor may run on different threads; what is guaranteed is mutual exclusion and memory visibility between jobs, not thread identity. The runtime optimises hops: if the caller's thread can switch to the target actor directly because it is idle, no thread handoff happens.

The `MainActor` is the exception: its executor is the main dispatch queue, so its jobs always run on the main thread. Custom executors (iOS 17+ `DispatchSerialQueue`) let an actor run on a queue you choose.

### Q3. Why does calling a synchronous actor method from outside require `await`?

Because the `await` is about getting onto the actor, not about the method's work. The actor may be running another job right now, so the caller must be able to wait for its turn, and in Swift concurrency waiting means suspending. Marking the call `await` makes that potential suspension visible and lets the compiler enforce that you are in an async context.

Inside the actor, the same method is called synchronously, because the code is already running on the actor's executor. The same rule applies to reading isolated properties from outside: `await account.balance`.

Two exceptions: `nonisolated` members, which cannot touch isolated state, and `let` constants of `Sendable` type, which are immutable and can be read synchronously within the module. For state that UI must read synchronously, either keep it on the `MainActor` or publish an immutable snapshot to the main actor.

### Q4. What is actor reentrancy, why did Swift choose it, and what bug does it cause?

Reentrancy means that when an actor method suspends at an `await`, the actor can run other jobs before that method resumes, including another call to the same method. When the original call resumes, any state it read before the `await` may be stale.

Swift chose reentrancy to guarantee progress. A non-reentrant actor would keep its mailbox closed during every `await`: two actors awaiting each other would deadlock, and a slow network call inside an actor would block every caller, reintroducing the blocking that actors exist to avoid. Reentrancy makes deadlocks between actors impossible.

The classic bug is check, await, act: `guard cache[url] == nil` then `await download` then `cache[url] = image`. Two calls both miss the cache and both download, or `guard balance >= amount` then `await ledger.record` then `balance -= amount` lets two withdrawals overdraw. Fixes: perform the check and the mutation without an `await` between them (reserve first, compensate on failure), re-check state after each `await`, or store the in-flight `Task` so other callers join it.

### Q5. What does this print?

```swift
actor Counter {
    private(set) var value = 0

    func incrementSlowly() async {
        let current = value
        try? await Task.sleep(for: .milliseconds(10))
        value = current + 1
    }
}

let counter = Counter()
await withTaskGroup(of: Void.self) { group in
    for _ in 0..<100 {
        group.addTask { await counter.incrementSlowly() }
    }
}
print(await counter.value)
```

Almost certainly `1`, and never reliably `100`. Each call reads `value`, then suspends at the sleep. While it is suspended, the actor is free, so the other 99 calls enter and also read `0`. When the sleeps end, each call writes `current + 1`, which is `1` for all of them. Depending on timing a few calls might start after some writes, giving a small number above 1.

There is no data race here; every access is isolated and the compiler is happy. It is a race condition caused by reentrancy. The fix is to do the read-modify-write without a suspension in the middle (`value += 1` before or after the sleep, not split around it).

### Q6. How do you prevent duplicate work, such as two downloads of the same image, inside an actor?

Store the in-flight work, not just the result. Keep a dictionary from key to an entry that is either `.ready(value)` or `.loading(Task<Value, Error>)`. In the method: synchronously look up the key; if ready, return it; if loading, `await task.value`; if missing, create the `Task`, store it as `.loading` **before** the first `await`, then await it and replace the entry with `.ready` (or remove it on failure so a retry is possible).

Because the lookup and the insertion of the task happen in one synchronous stretch on the actor, a second caller arriving during the download always finds `.loading` and joins the same task.

Senior details: put the heavy work (network and decoding) in a `@concurrent` helper so the actor stays responsive; decide cancellation semantics, because the shared task is unstructured and one caller's cancellation does not cancel it, which is usually right, but you may cancel it when the last waiter leaves by counting waiters; and bound the cache.

### Q7. What does `nonisolated` mean on an actor member, and when do you use it?

It declares that the member is not isolated to the actor, so it can be called synchronously from any context, and in exchange it cannot touch the actor's mutable state. The compiler checks both sides.

Typical uses: computed properties derived from `let` constants (an ID, a name, a description); synchronous protocol requirements such as `Hashable`, `Equatable` on an immutable key, `CustomStringConvertible`; and synchronous fast paths backed by their own synchronisation, for example a `nonisolated func cachedImage(for:)` reading a `Mutex`-protected memory cache so table view cells can get a hit without `await`.

For async functions, the meaning changed in Swift 6.2: with approachable concurrency, a `nonisolated` async function runs on the caller's actor (`nonisolated(nonsending)`), not on the global pool. To run it on the pool, mark it `@concurrent`. In older modes, `nonisolated async` always meant "run on the global executor".

### Q8. What are `isolated` parameters, `#isolation` and `@isolated(any)`?

An `isolated` parameter makes a function run on the executor of the actor passed in, and gives it synchronous access to that actor's state. `func applyRestock(_ items: [Delivery], to inventory: isolated Inventory)` updates many entries in one hop instead of awaiting each one. It also lets free functions and extensions work with actor state without being members.

`#isolation` is a macro that expands to the caller's actor, or `nil` if the caller is nonisolated. As a default argument, `isolation: isolated (any Actor)? = #isolation` makes a generic async helper run on whatever actor called it, so non-`Sendable` values never cross a boundary. Standard APIs such as `withTaskGroup` use it, which is why their closures can touch your actor's state. Since Swift 6.2, `nonisolated(nonsending)` gives the same behaviour more simply, and `withCheckedContinuation` uses that in the iOS 27 SDK.

`@isolated(any)` is an attribute on function types. Such a closure carries its isolation, readable as `fn.isolation`. `Task.init` and `addTask` take `@isolated(any)` closures, so the runtime can enqueue a new task directly on the right actor, which makes tasks created in sequence from one actor start in that order.

### Q9. What is a global actor, and when would you create a custom one?

A global actor is a singleton actor whose isolation you can apply as an attribute to any declaration: types, methods, properties, closures, even global variables. Everything marked with it shares one isolation domain, so those declarations can call each other synchronously. `@MainActor` is the built-in one, and its executor is the main queue.

You declare a custom one with `@globalActor` and a `static let shared` instance. Create one when several types must be confined to the same serial domain off the main thread and calling between them should be synchronous: for example a database layer where a store, a migration runner and a sync engine all touch one SQLite connection, or an audio engine whose objects must never be touched concurrently.

Do not create one per feature as a fashion. Each global actor is a single serial bottleneck, and code isolated to it must `await` to talk to anything else. If the state belongs to one object, a regular actor instance is simpler and allows several independent instances.

### Q10. What is the difference between `MainActor.run`, a `@MainActor` closure and annotating the function `@MainActor`?

Annotating the declaration (`@MainActor func render()` or a `@MainActor` type) is the default choice: the function is isolated, callers outside the main actor must `await` it, and the compiler inserts the hop. Isolation is visible in the API and checked everywhere.

`await MainActor.run { ... }` performs a hop for one synchronous closure from async code. It works, but scattering it through business logic is a sign that isolation was not designed; it is the async-era equivalent of sprinkling `DispatchQueue.main.async`. It is useful in nonisolated code that needs a single quick UI update.

`Task { @MainActor in ... }` creates a new unstructured task on the main actor. It is for starting main-actor work from synchronous nonisolated code, such as a callback. Unlike `MainActor.run` it does not wait: the caller continues immediately and the work runs later.

The ordering difference is the interview point: `MainActor.run` suspends the caller until the closure has run; the `Task` version returns immediately with no ordering guarantee relative to the caller.

### Q11. When is `MainActor.assumeIsolated` appropriate, and what is the risk?

It is for synchronous code that you know runs on the main thread but that the compiler cannot prove is main-actor isolated: delegate callbacks from frameworks documented to call back on the main thread (Core Location created on main, `UIApplicationDelegate` style APIs), `NotificationCenter` observers registered with `queue: .main`, `Timer` callbacks on the main run loop, or legacy Objective-C callbacks.

It takes a synchronous closure, runs it immediately with main-actor isolation, and adds no hop or delay. If you are not actually on the main actor, it traps, in release builds too. That is the risk and also the point: a wrong assumption crashes at the faulty line instead of becoming a silent data race.

Alternatives to prefer when possible: a `@MainActor` annotation on a protocol or API that supports it, a Swift 6.2 isolated conformance (`extension Model: @MainActor SomeDelegate`), or hopping with `Task { @MainActor in }` when you are not sure about the thread. Actors have the same tool, `actor.assumeIsolated`, which is useful with custom executors.

### Q12. Do actors prevent deadlocks and priority inversion?

They prevent deadlocks between actors: because actors are reentrant and callers suspend instead of blocking, two actors calling each other cannot form a wait cycle that holds threads. That is one of the main reasons for reentrancy.

You can still deadlock by blocking: a semaphore or `group.wait()` inside actor code waiting for work that needs the same actor or more pool threads. You can also get livelock-like behaviour from logic that keeps retrying after interleavings.

For priority inversion, the runtime escalates: when a high-priority task enqueues a job on an actor that is currently running low-priority work, the actor's execution is escalated so the queue drains at the higher priority. Awaiting a task's value also escalates that task. Blocking primitives inside actors, especially semaphores, defeat this because they have no owner to escalate.

### Q13. Should every class that has shared state become an actor?

No. Make something an actor when its state is mutated by async operations and callers can reasonably be async: a session manager, a download coordinator, a sync engine, a cache whose misses trigger network work.

Prefer other tools when:

- The API must be synchronous (UI reads during layout, protocol requirements, C callbacks): use a `final class` with a `Mutex` or an immutable `Sendable` value.
- The state is UI state: put it on the `MainActor`, not in a separate actor that every view must await.
- The data is immutable after creation: a `Sendable` struct needs no isolation at all.
- The operations are tiny and very frequent: an uncontended lock is much cheaper than a hop.

Also consider granularity. One giant actor serialises unrelated work and becomes a bottleneck; many tiny actors force awaits everywhere and make invariants spanning two actors impossible to hold atomically. Group state that must change together into one actor, and keep the rest separate.

### Q14. What are custom actor executors and when would you use one?

An actor normally uses the default serial executor on the cooperative pool. By implementing `nonisolated var unownedExecutor: UnownedSerialExecutor`, an actor can run all its jobs on an executor you provide. On iOS 17+ the practical option is a `DispatchSerialQueue`, which conforms to `SerialExecutor`, returned via `queue.asUnownedSerialExecutor()`.

Use it when the actor must share a queue with something outside Swift concurrency: AVFoundation capture callbacks delivered on a queue you configure, a C library or SDK that requires all calls on one serial queue, or blocking framework calls (`AVCaptureSession.startRunning`) that should not occupy a cooperative pool thread. Callbacks arriving on that queue can then use `assumeIsolated` to touch the actor's state synchronously without hopping (iOS 18+; on iOS 17 that check traps for plain dispatch callbacks). A dispatch queue does not promise one fixed thread: a library that needs that requires a hand-written `SerialExecutor` around a thread.

Costs: you lose the runtime's optimised actor switching, and a dispatch queue does not participate in the pool's thread limits, so you are back to managing queue behaviour yourself. For ordinary app state, the default executor is the right choice.

### Q15. What does default MainActor isolation in Swift 6.2 change for an app codebase?

With the module setting Default Actor Isolation set to `MainActor` (the default for new app targets since Xcode 26), every declaration without explicit isolation is inferred `@MainActor`: types, free functions, globals, and their protocol conformances. Combined with approachable concurrency's `nonisolated(nonsending)` default, nonisolated async functions also stay on the caller's actor.

Effects: most app code becomes single-threaded by default, matching how UI code actually behaves, and most `Sendable` diagnostics disappear because values do not cross isolation boundaries. Concurrency becomes explicit: `@concurrent` functions, actors, or `nonisolated` types for work that should leave the main thread.

Pitfalls: pure data types and their `Codable`, `Hashable` or `Equatable` conformances become main-actor isolated, so they cannot be used in `@concurrent` code until marked `nonisolated`; heavy work written naively now runs on the main thread, turning former compiler errors into hangs; and packages should not adopt it, because library code should let clients decide isolation. Migration advice: enable it per target, mark model and networking types `nonisolated`, and profile with the Swift Concurrency and Hangs instruments.

> [!SENIOR]
> I frame it as moving the default from "concurrent unless proven safe" to "serial unless opted in". For a typical app that is the right default: most code is UI glue, and the hot paths are few and known. The team policy that goes with it: every `@concurrent` function and every actor needs a reason in review, and data types live in a `nonisolated` models module.

### Q16. Design the concurrency model for an app's data layer: networking, a disk cache, an image pipeline and UI state.

Start from ownership. UI state lives in `@MainActor` view models, which receive immutable `Sendable` snapshots. The networking client is a `Sendable` struct or final class with no mutable state, wrapping `URLSession`, so it needs no actor at all. The token store is an actor that de-duplicates refreshes with an in-flight task, because many requests may discover an expired token at once.

The image pipeline is an actor keyed by URL with in-flight de-duplication, doing download and decode in `@concurrent` helpers, plus a `nonisolated` synchronous memory-cache lookup behind a `Mutex` so cells can show cached images during configuration without a hop. The disk cache or database sits behind a custom global actor (or an actor with a custom executor if the storage library demands one queue), so related stores call each other synchronously.

Granularity rules: one actor per independent piece of mutable state, never one actor for "the data layer"; batch multi-step updates with an `isolated` parameter to avoid hop storms; and no blocking calls anywhere in async code.

Verification: Swift 6 language mode in every module, a review checklist for `@unchecked Sendable`, `nonisolated(unsafe)` and `assumeIsolated`, Thread Sanitizer in CI for the remaining lock-based code, and the Swift Concurrency instrument to spot actor contention, which shows up as long queues of jobs waiting on one actor.

## Problem solving

### Problem 1: Find and fix the reentrancy bug

```swift
actor SessionManager {
    private var token: Token?
    private let auth: AuthClient

    init(auth: AuthClient) { self.auth = auth }

    func validToken() async throws -> Token {
        if let token, !token.isExpired { return token }
        let fresh = try await auth.refresh()     // many callers may arrive here
        token = fresh
        return fresh
    }
}
```

Twenty requests start at once with an expired token. What happens, and how do you fix it?

#### Solution

All twenty calls see the expired token, and because the actor is free during `await auth.refresh()`, all twenty call `refresh()`. That is twenty refresh requests; many auth servers invalidate the previous refresh token on each use, so nineteen of them fail and log the user out.

Store the in-flight refresh and let every caller join it:

```swift
actor SessionManager {
    private var token: Token?
    private var refreshTask: Task<Token, Error>?
    private let auth: AuthClient

    init(auth: AuthClient) { self.auth = auth }

    func validToken() async throws -> Token {
        if let token, !token.isExpired { return token }
        if let refreshTask { return try await refreshTask.value }   // join

        let task = Task { [auth] in try await auth.refresh() }
        refreshTask = task                       // registered before any await
        defer { refreshTask = nil }              // runs after the await below completes

        let fresh = try await task.value
        token = fresh
        return fresh
    }
}
```

Only the first caller creates the task; the other nineteen find `refreshTask` set and await the same value. If the refresh fails, all callers get the same error and the next call starts a new refresh. `AuthClient` must be `Sendable` to be captured by the task.

### Problem 2: An async semaphore that suspends instead of blocking

Write an actor that limits how many operations run at once across the whole app (for example, at most 3 concurrent uploads from different screens), without blocking threads.

#### Solution

```swift
actor AsyncSemaphore {
    private var permits: Int
    private var waiters: [CheckedContinuation<Void, Never>] = []

    init(permits: Int) {
        precondition(permits > 0)
        self.permits = permits
    }

    func acquire() async {
        if permits > 0 {
            permits -= 1
            return
        }
        // The body runs on this actor (withCheckedContinuation inherits isolation),
        // so appending is safe and happens before any other job can run.
        await withCheckedContinuation { waiters.append($0) }
    }

    func release() {
        if waiters.isEmpty {
            permits += 1
        } else {
            waiters.removeFirst().resume()        // hand the permit straight to a waiter
        }
    }

    // nonisolated(nonsending), Swift 6.2+: runs on the caller's actor, so `operation`
    // may use the caller's isolated state.
    nonisolated(nonsending) func withPermit<T>(_ operation: () async throws -> T) async rethrows -> T {
        await acquire()
        do {
            let result = try await operation()
            await release()
            return result
        } catch {
            await release()
            throw error
        }
    }
}

// let uploads = AsyncSemaphore(permits: 3)
// try await uploads.withPermit { try await uploader.upload(photo) }
```

Waiting callers suspend on a continuation, so no thread is held. A released permit goes directly to the next waiter, which keeps FIFO fairness. With Swift 6.4, `withPermit` can be written with `defer { await release() }`. A production version also handles cancellation of waiters (with `withTaskCancellationHandler` and an ID per waiter so a cancelled waiter is removed from the queue), so that cancelled callers stop waiting for a permit they no longer need.

### Problem 3: Why is this slow?

```swift
actor FeedStore {
    private var posts: [Post] = []

    func load(from data: Data) throws {
        let decoded = try JSONDecoder().decode([Post].self, from: data)  // 4 MB payload
        posts = decoded.sorted { $0.date > $1.date }
    }

    func post(id: Post.ID) -> Post? { posts.first { $0.id == id } }
}
```

Users report that opening a post sometimes takes a second. Explain and fix.

#### Solution

Decoding and sorting a large payload is synchronous work inside an actor method, so the actor is busy for its whole duration. Every `await store.post(id:)` from the UI queues behind it in the mailbox. Additionally `post(id:)` is a linear search, run on every lookup.

Do the heavy work off the actor and only swap state on it:

```swift
actor FeedStore {
    private var posts: [Post] = []
    private var index: [Post.ID: Int] = [:]

    func load(from data: Data) async throws {
        let sorted = try await Self.decodeAndSort(data)   // off the actor
        posts = sorted                                    // quick swap on the actor
        index = Dictionary(sorted.enumerated().map { ($1.id, $0) },
                           uniquingKeysWith: { first, _ in first })   // a repeated ID must not crash
    }

    func post(id: Post.ID) -> Post? {
        index[id].map { posts[$0] }
    }

    @concurrent
    private static func decodeAndSort(_ data: Data) async throws -> [Post] {
        try JSONDecoder().decode([Post].self, from: data).sorted { $0.date > $1.date }
    }
}
```

Building the index is still on the actor; for very large feeds build it inside `decodeAndSort` and return both. `Post` must be `Sendable` (and, under default MainActor isolation, declared `nonisolated` so its `Decodable` conformance is usable in the `@concurrent` function). Note the new reentrancy window: two overlapping `load` calls can finish in either order, so if order matters, tag loads with a generation number and ignore stale results.

## Recap

- An actor isolates its state; outside code must `await`, and only `Sendable` (or transferred) values cross the boundary, so data races on its state are compile errors.
- Actors have a serial executor (a mailbox), not a thread; jobs run one at a time on pool threads. Only `MainActor` is tied to the main thread.
- Actors are reentrant at every `await`: never split check-and-act across a suspension, re-check after awaits, and store in-flight `Task`s to de-duplicate work.
- `nonisolated` members cannot touch isolated state; `isolated` parameters run a function on a given actor for batching; `#isolation` and `@isolated(any)` carry the caller's or closure's isolation.
- Prefer `@MainActor` on declarations over `MainActor.run`; use `MainActor.assumeIsolated` only for callbacks documented to run on the main thread.
- Custom global actors share one isolation domain across types (for example a database); custom executors (`DispatchSerialQueue`, iOS 17+) tie an actor to a specific queue.
- Keep heavy synchronous work out of actor methods; one giant actor is a bottleneck, many tiny actors break invariants.
- Swift 6.2 default MainActor isolation makes app code main-actor by default; opt out with `nonisolated` types and `@concurrent` functions, and keep packages nonisolated.
