---
title: Operation & OperationQueue
summary: Operations as objects on top of GCD, dependencies, concurrency limits, priority and QoS, cooperative cancellation, writing a correct asynchronous Operation subclass, and how it all maps to Swift Concurrency.
level: advanced
tags: [ios, operation, operationqueue, concurrency, kvo, cancellation, dependencies]
checked: 2026-12-23
---

## Overview

`Operation` (Objective-C `NSOperation`) wraps a unit of work in an object with a lifecycle: it can be ready or not, executing, finished, cancelled, and it can depend on other operations. `OperationQueue` schedules those objects, honouring dependencies, priorities and a maximum level of concurrency. Since iOS 4 the implementation sits on top of GCD, so an operation queue is a higher-level policy layer over dispatch queues, not a separate threading system.

Why it still appears in senior interviews:

- Many production codebases, SDKs and image or networking layers built before 2021 are made of operations. You will maintain them, and you need to know where they break.
- "Write an asynchronous `Operation` subclass" is a classic live-coding task. It tests thread safety, KVO, cancellation semantics and API contracts in one exercise.
- It is a good lens for structured concurrency. Dependencies, cancellation, concurrency limits and progress are the problems Swift Concurrency solves with task groups and cancellation propagation. Being able to compare the two models is a senior signal.

## How it works under the hood

### The operation state machine

An operation moves through a fixed set of states, reported by KVO-compliant properties:

```mermaid
flowchart LR
  P["Pending: in a queue, dependencies not finished"] -->|"last dependency finishes"| R["Ready: isReady true"]
  R -->|"queue calls start"| E["Executing: isExecuting true"]
  E -->|"work done"| F["Finished: isFinished true"]
  P -->|"cancel: dependencies are ignored"| R
  R -->|"start sees isCancelled"| F
  E -->|"work checks isCancelled and exits"| F
```

| Property | Meaning | Who updates it |
| --- | --- | --- |
| `isReady` | All dependencies finished (or the operation was cancelled) | `Operation` itself; override only for custom readiness |
| `isExecuting` | The task is running | Default `start()`; **you** if you override `start()` |
| `isFinished` | The task ended, successfully, with an error, or by cancellation | Default `start()`; **you** if you override `start()` |
| `isCancelled` | Someone requested cancellation | `cancel()`; never post KVO for it yourself |
| `isAsynchronous` | `start()` may return before the work ends | Your override; only matters when you call `start()` manually |

The documented KVO key paths are the strings `"isReady"`, `"isExecuting"`, `"isFinished"`, `"isCancelled"` and `"isAsynchronous"`, plus `"dependencies"`, `"queuePriority"` and `"completionBlock"`. The queue observes them, so they are not optional decoration: the queue learns that an operation has finished, frees its concurrency slot and starts dependent operations **only** through the `isFinished` KVO notification.

### `start()` versus `main()`

- The default `start()` checks readiness and cancellation, marks the operation executing, calls `main()`, then marks it finished and posts the KVO notifications. For **synchronous** work you override only `main()`: when `main()` returns, the operation is done.
- For **asynchronous** work (a network request, a callback API) `main()` returning is not the end of the task. You override `start()`, `isAsynchronous`, `isExecuting` and `isFinished`, keep your own thread-safe state, post KVO yourself, and mark the operation finished from the callback. You must never call `super.start()` in that override.

When you add an operation to a queue, the queue ignores `isAsynchronous` and always calls `start()` on a background thread. So a synchronous `main()` operation is fine for queued work; asynchronous subclasses are needed when the work itself completes later in a callback.

### OperationQueue mechanics

- **Dispatching.** Operations run on threads that GCD provides. You can set `underlyingQueue` to a dispatch queue of your own (only while the queue is empty, and never the main queue); its QoS then overrides the operation queue's `qualityOfService`.
- **Readiness and order.** Among ready operations with the same `queuePriority`, the queue starts them in the order they were added. Otherwise it picks the ready operation with the highest priority. Readiness can change at any time, so the only way to guarantee order is a dependency.
- **Concurrency limit.** `maxConcurrentOperationCount` caps how many operations execute at once. The default, `OperationQueue.defaultMaxConcurrentOperationCount`, lets the system decide based on load. A value of 1 runs one operation at a time, but it is not a strict FIFO when priorities or readiness differ.
- **Retention.** The queue retains operations until they finish. An operation that never posts `isFinished` stays in the queue forever, keeps its slot, keeps its dependents waiting, and leaks everything it references.
- **Suspension.** `isSuspended = true` stops the queue from **starting** new operations; operations already executing continue. A suspended queue with pending operations keeps them alive, which is a documented source of leaks.
- **`OperationQueue.main`** runs operations on the main thread, one at a time. It is a convenient way to put a UI step at the end of a dependency chain.

### Dependencies

`b.addDependency(a)` means "`b` is not ready until `a` is finished". Rules:

- Dependencies work **across queues**. A decode operation on a CPU queue can depend on a download operation on a network queue.
- "Finished" includes cancelled and failed. The dependency system does not know about success. If `b` should not run when `a` failed, `b` must check `a`'s result itself.
- Cancelling an operation that is waiting on dependencies makes it ignore them and become ready, so the queue can call `start()`, see the cancellation, and remove it quickly.
- Cancelling an operation does **not** cancel the operations that depend on it. Those become ready when it finishes and will run unless you cancel them too or they check their inputs.
- A cycle (`a` depends on `b`, `b` depends on `a`) means neither ever becomes ready. Nothing crashes; the operations are just stuck and leaked.
- Add dependencies **before** adding operations to a queue. Adding a dependency to an operation that is already executing has no effect on it.

### Priority and quality of service

Two different knobs, often confused:

| | `queuePriority` | `qualityOfService` |
| --- | --- | --- |
| Values | `.veryLow`, `.low`, `.normal`, `.high`, `.veryHigh` | `.userInteractive`, `.userInitiated`, `.utility`, `.background`, `.default` |
| Scope | Relative order among **ready** operations in the **same** queue | System resources: CPU priority, core type, I/O, energy |
| Affects | Which operation the queue starts next | How fast and how efficiently it runs once started |
| Does not | Override dependencies, or apply across queues | Change the order of starting |

The queue's `qualityOfService` is the default for operations that do not set their own. An operation's own QoS, when set, takes precedence. As with GCD, QoS is about the user's perception: what the user waits for goes high, prefetching goes low.

### Cancellation is cooperative

`cancel()` sets `isCancelled` and nothing more. What happens next depends on the state:

- **Not started**: when the queue calls `start()`, the default implementation sees the flag and finishes without calling `main()`. A custom `start()` must do the same check and still move to finished.
- **Executing**: your code keeps running until it checks `isCancelled` and returns. Long loops must check it regularly; asynchronous operations override `cancel()` to also cancel the underlying work (for example a `URLSessionTask`), then finish from the callback.
- **Finished**: cancel has no effect.

`queue.cancelAllOperations()` calls `cancel()` on every operation currently in the queue. Operations added afterwards are not affected.

### Completion blocks, barriers and progress

- `completionBlock` runs after `isFinished` becomes true, on a thread the system chooses, usually a background thread. It runs for cancelled operations too. It is not a dependency mechanism: nothing waits for it. If it captures the operation strongly, you create a retain cycle; Foundation breaks it by clearing the block after it runs, but capturing weakly is still the clean pattern.
- `addBarrierBlock(_:)` (iOS 13+) runs a block after every operation already in the queue has finished, and prevents later operations from starting until the block completes, like a dispatch barrier.
- `progress` (iOS 13+) reports queue progress once you set `progress.totalUnitCount`; each operation counts as one unit when it finishes through `main()`. Operations that override `start()` without calling `super` do not contribute, so asynchronous subclasses need their own progress reporting.
- `waitUntilAllOperationsAreFinished()` and `addOperations(_:waitUntilFinished: true)` block the calling thread. Never use them on the main thread.

### OperationQueue next to GCD and Swift Concurrency

| Need | GCD | OperationQueue | Swift Concurrency |
| --- | --- | --- | --- |
| Run work in the background | `queue.async` | `addOperation` | `Task`, `async let`, task group |
| Wait for many | `DispatchGroup` | Dependencies or `addBarrierBlock` | `await` on a task group |
| Order A before B | Serial queue or nested callbacks | `b.addDependency(a)` | Sequential `await` |
| Limit concurrency | Semaphore and gate queue | `maxConcurrentOperationCount` | Task group with a sliding window |
| Cancel | `DispatchWorkItem.cancel()`, not started only | `cancel()`, cooperative, state visible | `Task.cancel()`, propagates to children |
| Observe state | None | KVO on operations and the queue | None built in; model it yourself |
| Priority | QoS | `queuePriority` and QoS | `TaskPriority`, priority escalation |
| Compile-time race safety | No | No | Yes, with `Sendable` and isolation |

## Code examples

### BlockOperation, dependencies and a UI step on the main queue

```swift
import UIKit

@MainActor
final class ReportViewController: UIViewController {
    private let workQueue: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "com.example.report"
        queue.qualityOfService = .userInitiated
        queue.maxConcurrentOperationCount = 2
        return queue
    }()

    func buildReport() {
        let fetchA = BlockOperation { print("fetch sales") }
        let fetchB = BlockOperation { print("fetch refunds") }
        let combine = BlockOperation { print("combine") }
        combine.addDependency(fetchA)
        combine.addDependency(fetchB)

        // Runs on the main thread once combine has finished.
        let show = BlockOperation { [weak self] in
            MainActor.assumeIsolated { self?.title = "Report ready" }
        }
        show.addDependency(combine) // a dependency across queues

        // Add dependencies before enqueuing. Never wait on the main thread.
        workQueue.addOperations([fetchA, fetchB, combine], waitUntilFinished: false)
        OperationQueue.main.addOperation(show)
    }
}
```

A `BlockOperation` can hold several blocks (`addExecutionBlock`); they run **concurrently** with each other, and the operation finishes when all of them return.

### A correct asynchronous Operation base class

```swift
import Foundation

/// Base class for operations whose work completes in a callback.
/// Subclasses override `execute()` and call `finish()` exactly once.
/// @unchecked Sendable: all mutable state here is lock-protected.
class AsyncOperation: Operation, @unchecked Sendable {
    private enum State { case ready, executing, finished }

    private let stateLock = NSLock()
    private var _state = State.ready    // guarded by stateLock
    private var finishClaimed = false   // guarded by stateLock

    private var state: State {
        get {
            stateLock.lock(); defer { stateLock.unlock() }
            return _state
        }
        set {
            // The documented key paths are "isExecuting" and "isFinished",
            // not "executing" and "finished". The queue listens to these.
            willChangeValue(forKey: "isExecuting")
            willChangeValue(forKey: "isFinished")
            stateLock.lock()
            _state = newValue
            stateLock.unlock()
            didChangeValue(forKey: "isFinished")
            didChangeValue(forKey: "isExecuting")
        }
    }

    override var isAsynchronous: Bool { true }
    override var isExecuting: Bool { state == .executing }
    override var isFinished: Bool { state == .finished }

    override final func start() {
        // Never call super.start() here.
        if isCancelled {
            finish() // a cancelled operation must still reach finished
            return
        }
        state = .executing
        execute()
    }

    /// Override to start the work. Call finish() when it completes or fails.
    func execute() {
        fatalError("Subclasses must override execute()")
    }

    /// Safe to call from any thread, any number of times. Only the first call counts.
    final func finish() {
        stateLock.lock()
        let first = !finishClaimed
        finishClaimed = true
        stateLock.unlock()
        guard first else { return }
        state = .finished
    }
}
```

Why each line exists:

- The lock makes the state reads from the queue's threads and writes from callback threads safe.
- `willChangeValue` and `didChangeValue` are posted outside the lock, because observers read `isExecuting` and `isFinished` synchronously during the notification and would deadlock on a non-recursive lock.
- `finishClaimed` makes `finish()` idempotent. Completion handlers, cancellation paths and timeouts can all race to finish; only the first one transitions.
- The early cancellation check honours the contract that a cancelled operation still moves to finished, otherwise it would sit in the queue forever.

### A download operation with real cancellation

```swift
import Foundation

final class DownloadOperation: AsyncOperation, @unchecked Sendable {
    let url: URL
    private let session: URLSession
    private let lock = NSLock()
    private var task: URLSessionDataTask?        // guarded by lock
    private var _result: Result<Data, Error>?    // guarded by lock

    var result: Result<Data, Error>? {
        lock.lock(); defer { lock.unlock() }
        return _result
    }

    init(url: URL, session: URLSession = .shared) {
        self.url = url
        self.session = session
        super.init()
        name = "download \(url.lastPathComponent)"
    }

    override func execute() {
        // The queue retains the operation until it finishes, so capturing self is safe.
        let task = session.dataTask(with: url) { data, response, error in
            let outcome: Result<Data, Error>
            if let error {
                outcome = .failure(error)       // includes cancellation (URLError.cancelled)
            } else if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                outcome = .failure(URLError(.badServerResponse))
            } else {
                outcome = .success(data ?? Data())
            }
            self.lock.lock()
            self._result = outcome
            self.lock.unlock()
            self.finish()
        }
        lock.lock()
        self.task = task
        lock.unlock()
        task.resume()
        // cancel() may have run before `task` was stored: check again.
        if isCancelled { task.cancel() }
    }

    override func cancel() {
        super.cancel()
        lock.lock()
        let running = task
        lock.unlock()
        running?.cancel() // the completion handler fires with an error and calls finish()
    }
}
```

> [!NOTE]
> `Operation` is already `Sendable` in the SDK, so every subclass is Sendable through it and the compiler does not check the subclass's stored properties. It does warn that the subclass must restate `@unchecked Sendable`. Restating it documents that the subclass protects its own state manually, which you must actually do (here with a lock).

### A dependent, synchronous decode operation

```swift
import UIKit

final class DecodeImageOperation: Operation, @unchecked Sendable {
    private let lock = NSLock()
    private var _image: UIImage?

    var image: UIImage? {
        lock.lock(); defer { lock.unlock() }
        return _image
    }

    override func main() {
        // Dependencies finish even when they fail or are cancelled: check inputs.
        guard !isCancelled,
              let download = dependencies.lazy.compactMap({ $0 as? DownloadOperation }).first,
              case .success(let data)? = download.result,
              let decoded = UIImage(data: data)?.preparingForDisplay() // decode off main
        else { return }

        guard !isCancelled else { return } // check again after the expensive step
        lock.lock()
        _image = decoded
        lock.unlock()
    }
}
```

### Observing a queue with KVO and progress

```swift
import Foundation

@MainActor
final class BatchUploadModel {
    private let queue = OperationQueue()
    private var observations: [NSKeyValueObservation] = []
    private(set) var fractionCompleted = 0.0
    private(set) var isPaused = false

    init() {
        queue.maxConcurrentOperationCount = 3
        queue.qualityOfService = .utility

        // KVO notifications arrive on whatever thread changed the value.
        observations.append(queue.progress.observe(\.fractionCompleted) { [weak self] progress, _ in
            let value = progress.fractionCompleted
            DispatchQueue.main.async { self?.fractionCompleted = value }
        })
        observations.append(queue.observe(\.isSuspended) { [weak self] queue, _ in
            let paused = queue.isSuspended
            DispatchQueue.main.async { self?.isPaused = paused }
        })
    }

    func upload(_ files: [URL]) {
        let operations = files.map { file in BlockOperation { print("upload", file.lastPathComponent) } }
        // Change totalUnitCount inside a barrier so progress never jumps backwards.
        queue.addBarrierBlock { [queue = self.queue] in
            queue.progress.totalUnitCount += Int64(operations.count)
        }
        queue.addOperations(operations, waitUntilFinished: false)
    }

    func pause() { queue.isSuspended = true }   // running uploads continue
    func resume() { queue.isSuspended = false }
    func cancelAll() { queue.cancelAllOperations() }
}
```

### The same pipeline in Swift Concurrency

```swift
import UIKit

/// Downloads and decodes images with at most `limit` in flight.
/// Cancellation of the calling task cancels every child automatically.
func loadThumbnails(_ urls: [URL], limit: Int = 4) async -> [URL: UIImage] {
    await withTaskGroup(of: (URL, UIImage?).self) { group in
        var images: [URL: UIImage] = [:]
        var iterator = urls.makeIterator()

        func addNext() {
            guard let url = iterator.next() else { return }
            group.addTask {
                guard let (data, _) = try? await URLSession.shared.data(from: url) else {
                    return (url, nil)
                }
                // byPreparingForDisplay is async and decodes off the caller's thread.
                return (url, await UIImage(data: data)?.byPreparingForDisplay())
            }
        }

        for _ in 0..<limit { addNext() }
        while let (url, image) = await group.next() {
            if let image { images[url] = image }
            addNext()
        }
        return images
    }
}
```

Dependencies become sequential `await`s inside each child, the concurrency limit becomes a sliding window, cancellation propagates without any `isCancelled` plumbing between stages, and there is no KVO state machine to get wrong.

## Pitfalls and interview traps

> [!TRAP]
> "I set `maxConcurrentOperationCount = 1`, so my operations run in the order I added them." Only if they are all ready and have the same priority. Readiness and `queuePriority` can reorder them. Use dependencies when order matters.

> [!TRAP]
> "Cancelling an operation cancels everything that depends on it." It does not. A cancelled operation counts as finished, so its dependents become **ready** and run. Either cancel the whole chain or make each dependent check its inputs.

> [!WARNING]
> An asynchronous operation that never posts the `isFinished` KVO change, or posts it under the wrong key (`"finished"` instead of `"isFinished"`), stays in the queue forever. Its slot in `maxConcurrentOperationCount` is never freed, its dependents never run, and it leaks. The usual symptom is "the queue stops after N operations", where N is the concurrency limit.

> [!TRAP]
> "I should call `super.start()` in my override." Never. The default `start()` calls `main()` and marks the operation finished when `main()` returns, which is wrong for asynchronous work. It can also throw an exception if the state is not what it expects.

> [!WARNING]
> `completionBlock` runs on a background thread, after the operation finished, including when it was cancelled. Updating UI from it crashes or misbehaves, and using it to start the next stage bypasses dependencies and cancellation. Prefer a dependent operation on `OperationQueue.main`.

> [!TRAP]
> "`isSuspended` pauses my operations." It only stops the queue from starting new ones. Executing operations run to completion. Pending operations stay retained while the queue is suspended.

> [!WARNING]
> `waitUntilAllOperationsAreFinished()`, `waitUntilFinished()` and `addOperations(_:waitUntilFinished: true)` block the calling thread. On the main thread that is a hang; from inside an operation on the same queue it can deadlock if the waiting operation holds the only concurrency slot.

## Interview questions

### Q1. When would you choose OperationQueue over GCD?

GCD is lighter: blocks, queues and a few coordination primitives, ideal for short tasks and synchronisation. `OperationQueue` adds an object model on top of GCD, which pays off when work items need identity and relationships. Choose it when you need dependencies between tasks (including across queues), a simple concurrency limit (`maxConcurrentOperationCount`), cancellation state that you can query and observe (`isCancelled`, `cancelAllOperations()`), reusable encapsulated tasks (a `DownloadOperation` class with inputs and outputs), priorities among queued work, or KVO-observable state for progress UIs. The cost is more overhead per task and more ceremony, especially for asynchronous subclasses. In 2026 the comparison has a third column: Swift Concurrency provides dependencies (sequential `await`), limits (task groups), cancellation propagation and compile-time safety natively, so for new code I would use it, and I would keep operations where a working pipeline already depends on them.

### Q2. What is a BlockOperation and how does it behave with several blocks?

`BlockOperation` is a concrete `Operation` subclass that runs one or more closures. You create it with a block and can add more with `addExecutionBlock(_:)`. The blocks of a single `BlockOperation` run **concurrently** with each other on the queue's threads, and the operation is finished only when all of them have returned. That makes it a small fan-out primitive: three blocks in one operation behave like three tasks joined by a group. It inherits everything else from `Operation`: dependencies, priority, QoS, cancellation (it will not start blocks if cancelled before starting, but cannot stop a running block) and `completionBlock`. Its blocks run synchronously in the operation's `main()`, so a block that starts an asynchronous request returns immediately and the operation finishes before the request does. For asynchronous work you need a custom asynchronous subclass.

### Q3. How do dependencies work, and what are their limits?

`b.addDependency(a)` keeps `b` from becoming ready until `a` has finished. The queue observes `isFinished` on dependencies and re-evaluates readiness when they change, and this works across different queues, which is how you put a UI step on `OperationQueue.main` after background work. The limits: dependencies carry no data, so outputs must be passed through properties on the operations or a shared object; they treat cancelled and failed operations as finished, so dependents still run and must check their inputs; cancelling an operation does not cancel its dependents; a cycle leaves every operation in it pending forever without any error; and dependencies should be added before the operations are enqueued. A senior answer adds that complex graphs become hard to debug, because there is no tooling that shows the graph, only individual KVO states.

### Q4. What does this print?

```swift
let queue = OperationQueue()
queue.maxConcurrentOperationCount = 1
let a = BlockOperation { print("A") }
let b = BlockOperation { print("B") }
let c = BlockOperation { print("C") }
a.addDependency(c)
queue.addOperations([a, b, c], waitUntilFinished: true)
```

Output: `B`, `C`, `A`. The queue runs one operation at a time. When the operations are added, `a` is not ready because it depends on `c`; `b` and `c` are ready with the same priority, so the queue starts them in the order they were added: `b` first, then `c`. When `c` finishes, `a` becomes ready and runs last. The general rule: among ready operations of equal priority, the queue preserves insertion order, but readiness and priority come first, which is why "serial" operation queues are not strict FIFO queues. Note that `waitUntilFinished: true` blocks the caller, which is fine in a test or playground but never on the main thread.

### Q5. What is the difference between `queuePriority` and `qualityOfService`?

`queuePriority` affects **which ready operation a queue starts next**. It is a relative ordering among operations in the same queue: `.veryHigh` ready operations start before `.normal` ones. It does not cross queues, does not override dependencies, and has no effect once an operation is running. `qualityOfService` tells the **system** how important the work is: it maps to the GCD QoS classes and drives CPU priority, performance or efficiency cores, I/O priority and energy behaviour while the operation runs. The queue's `qualityOfService` is the default for its operations; an operation's own value takes precedence. In practice you use QoS to express user impact (the image the user tapped is `.userInitiated`, prefetching is `.utility` or `.background`) and `queuePriority` to reorder a backlog, for example bumping visible cells' downloads to `.high` when the user scrolls.

### Q6. How does cancellation work for operations?

Cancellation is cooperative: `cancel()` only sets `isCancelled`. If the operation has not started, the queue still calls `start()`, which sees the flag and moves straight to finished without calling `main()`; if it was waiting on dependencies, those are ignored so it can be flushed out quickly. If it is executing, nothing interrupts it: synchronous operations must check `isCancelled` at sensible points in `main()` and return, and asynchronous operations override `cancel()` to cancel the underlying work, then call `finish()` from the callback. Either way, a cancelled operation must still end up finished, or it is stuck in the queue. `cancelAllOperations()` cancels everything currently in the queue, not operations added later, and cancellation does not propagate to dependents. Compare with Swift Concurrency, where cancelling a parent task automatically marks every child task as cancelled, and APIs like `URLSession.data(from:)` and `Task.sleep` react to it without extra code.

### Q7. What is the difference between a synchronous and an asynchronous operation?

A synchronous operation overrides `main()`; its task is complete when `main()` returns, and the default `start()` handles the state transitions and KVO. An asynchronous operation's task outlives the method that starts it, for example a network request whose result arrives in a callback. It overrides `start()`, `isAsynchronous`, `isExecuting` and `isFinished`, manages its own thread-safe state and posts KVO when the state changes, and marks itself finished when the callback arrives. One subtlety interviewers like: the queue ignores `isAsynchronous` and always calls `start()` on a background thread, so the property only matters when you call `start()` manually. The real reason to write an asynchronous subclass is not to get a background thread, but to keep the operation in the executing state, occupying its slot and blocking its dependents, until callback-based work truly ends.

### Q8. Walk me through writing an asynchronous Operation subclass. What must you get right?

Four things. First, **state storage**: keep a private state (ready, executing, finished) protected by a lock, because the queue reads `isExecuting` and `isFinished` from its threads while callbacks write from others. Second, **KVO**: wrap every state change in `willChangeValue(forKey:)` and `didChangeValue(forKey:)` for the documented key paths `"isExecuting"` and `"isFinished"`, outside the lock, because observers read the properties during notification. Third, **`start()`**: never call `super.start()`; check `isCancelled` first and, if set, go straight to finished; otherwise move to executing and start the work. Fourth, **finishing**: provide an idempotent `finish()` that moves to finished exactly once, and call it on every path, including errors and cancellation. Add a `cancel()` override that cancels the underlying task. If any of these is wrong, symptoms range from crashes in KVO to a queue that silently stops after `maxConcurrentOperationCount` operations.

### Q9. What happens if an asynchronous operation never posts `isFinished`?

The queue never learns that the operation is done. It keeps the operation retained, keeps counting it towards `maxConcurrentOperationCount`, and never makes its dependents ready. If the limit is 4 and four operations get stuck, the queue stops making progress entirely, with no crash and no log. Everything the stuck operations reference (closures, view models, data) is leaked. The same happens if you post the notification with the wrong key path, such as `"finished"` instead of `"isFinished"`: the getter returns `true` but nobody is told. Debug it by inspecting the queue's operations in the debugger or by logging state transitions. Prevent it with a well-tested base class, an idempotent `finish()`, `defer`-style finishing in every code path, and a unit test that enqueues more operations than the concurrency limit and asserts they all complete.

### Q10. What is `completionBlock`, and why is it not a good place for the next step?

`completionBlock` is a closure that runs after the operation's `isFinished` becomes true. Its execution context is not guaranteed, typically a background thread, and it runs whether the operation succeeded, failed or was cancelled, so you must check the operation's result and `isCancelled` inside it. It is fine for lightweight bookkeeping such as logging or metrics. It is a poor place for the next stage of a pipeline: nothing waits for it, it does not participate in dependencies or cancellation, it runs at whatever thread and QoS the system chooses, and UI updates from it violate the main thread rule. Capturing the operation strongly creates a cycle (Foundation clears the block after it runs, but weak capture is cleaner). The better pattern is a dependent operation, for UI on `OperationQueue.main`, which is cancellable and visible to the queue.

### Q11. How do you pass data between dependent operations?

Dependencies only order operations; they do not move data. Common patterns: the dependent operation reads its input from its `dependencies` array, casting to the producer type and reading a thread-safe result property (simple, but couples the classes); an **adapter** `BlockOperation` placed between producer and consumer that copies the producer's output into the consumer's input property, keeping both classes independent; a shared, lock-protected context object that every stage reads and writes, useful for long pipelines; or protocols such as `ImageDataProviding` that consumers look for among their dependencies. Whatever you choose, result properties must be thread-safe, because the producer writes them on one thread and the consumer reads them on another, and the consumer must handle a missing or failed input, because a cancelled producer still counts as finished.

### Q12. What do `addBarrierBlock`, `waitUntilAllOperationsAreFinished` and `progress` give you?

`addBarrierBlock(_:)` (iOS 13+) runs a block once every operation currently in the queue has finished, and holds back operations added later until the block completes. It is the operation queue equivalent of a dispatch barrier, useful for "after this batch, commit" steps and for adjusting shared state between batches. `waitUntilAllOperationsAreFinished()` blocks the caller until the queue drains; acceptable in tests or command-line tools, dangerous on the main thread and inside the queue's own operations. `progress` (iOS 13+) is a `Progress` object that starts reporting once you set `totalUnitCount`; each operation that finishes through `main()` adds one completed unit. Operations that override `start()` without calling `super` do not count, so asynchronous subclasses need their own progress. Apple recommends changing `totalUnitCount` inside a barrier block to avoid the progress bar jumping backwards when you add a new batch.

### Q13. How do you observe a queue's state, and what are the threading rules?

`OperationQueue` is KVO compliant for `operations`, `operationCount`, `maxConcurrentOperationCount`, `isSuspended` and `name`, and each `Operation` for `isReady`, `isExecuting`, `isFinished`, `isCancelled`, `dependencies`, `queuePriority` and `completionBlock`. With Swift you use `observe(\.isSuspended)` and keep the returned `NSKeyValueObservation` alive. The rule that catches people: notifications are delivered on the thread that made the change, which for operation state is a background thread. You must hop to the main thread before touching UI, and Apple explicitly warns against binding these properties directly to UI. For progress, prefer `queue.progress` with `fractionCompleted` over counting `operationCount`, because `operations` and `operationCount` are racy snapshots that can change the moment you read them. Observing an operation also requires the observation to outlive the operation's state changes, or you get no callbacks.

### Q14. What happens when you suspend an operation queue?

Setting `isSuspended = true` stops the queue from starting new operations. Operations already executing continue to completion; suspension never interrupts work. Pending operations stay in the queue, retained, along with everything they capture, until the queue is resumed or the operations are cancelled. That is the documented leak: a view controller that suspends its queue in `viewWillDisappear` and is then dismissed can keep its pending operations, and their captured state, alive indefinitely. Typical legitimate uses are pausing low-priority work while the user scrolls or during a critical foreground task, and a "pause uploads" feature. If the intent is "stop", cancel instead. If you suspend in response to a lifecycle event, make sure the matching resume or cancellation is guaranteed, for example in `viewDidDisappear`. The owner's `deinit` works only if the pending operations do not capture the owner strongly.

### Q15. Design an image loading pipeline with operations.

I would split it into stages on queues sized for their resource. A network queue with `maxConcurrentOperationCount` around 4 to 6 runs `DownloadOperation`s (asynchronous subclass wrapping a data task); a CPU queue with a limit near the core count runs `DecodeOperation`s that depend on their download and produce a display-ready image with `preparingForDisplay()`; a final `BlockOperation` on `OperationQueue.main` assigns the image if the cell still shows the same URL. A coordinator keeps a dictionary from URL to in-flight download so two cells requesting the same image share one download (request coalescing), and an `NSCache` stores decoded images. Visible cells get `.high` queue priority and `.userInitiated` QoS; prefetching from `UITableViewDataSourcePrefetching` gets `.low` priority and `.utility` QoS and is cancelled in `cancelPrefetchingForRowsAt`. On cell reuse, cancel that cell's decode and UI operations, but only cancel the download if no other consumer needs it.

> [!SENIOR]
> The parts that earn senior credit are the ones about failure and scale: reference-count consumers before cancelling a shared download; bound memory by decoding to the target size (downsampling with ImageIO) rather than full resolution; make every stage check its inputs because a cancelled producer still counts as finished; measure with Instruments (allocations, time profiler) and track cache hit rate. Then say how you would build it today: an actor that owns the cache and a dictionary of in-flight `Task`s, task groups for prefetching, and cancellation tied to the cell's lifetime with `.task(id:)` in SwiftUI or a stored task in UIKit.

### Q16. How does OperationQueue map to Swift Concurrency, and would you migrate?

Almost every concept has a structured equivalent. A synchronous operation is an async function; an asynchronous subclass becomes an async function built on `withCheckedThrowingContinuation` or an existing async API. Dependencies become sequential `await`s, or `async let` for parallel inputs. `maxConcurrentOperationCount` becomes a task group that keeps at most N children in flight. `cancel()` and `isCancelled` become `Task.cancel()`, `Task.isCancelled` and `try Task.checkCancellation()`, with the advantage that cancelling a parent cancels all children automatically. QoS maps to `TaskPriority`, with automatic priority escalation when a higher-priority task awaits a lower-priority one. KVO progress has no direct equivalent; you report progress explicitly, for example through an `AsyncStream` or an `@Observable` model. On migration, I would not rewrite a stable, well-tested operation pipeline just for style. I would wrap it behind an async interface (an `async` function that enqueues the operation and resumes a continuation when it finishes, honouring task cancellation with `withTaskCancellationHandler`), migrate callers first, and replace the internals when the pipeline next needs significant change.

## Problem solving

### Problem 1: Bridge an operation to async/await with cancellation

You have a working `DownloadOperation` (the asynchronous subclass above) and an `OperationQueue` that limits downloads to four at a time. Expose `func download(_ url: URL) async throws -> Data` that uses the existing queue, returns the result, and cancels the operation if the calling task is cancelled.

#### Solution

```swift
import Foundation

final class DownloadService: Sendable {
    private let queue: OperationQueue

    init() {
        let queue = OperationQueue()
        queue.name = "com.example.downloads"
        queue.maxConcurrentOperationCount = 4
        queue.qualityOfService = .userInitiated
        self.queue = queue
    }

    func download(_ url: URL) async throws -> Data {
        let operation = DownloadOperation(url: url)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                // completionBlock runs once, after isFinished, on a background thread.
                operation.completionBlock = { [unowned operation] in
                    if operation.isCancelled {
                        continuation.resume(throwing: CancellationError())
                    } else if let result = operation.result {
                        continuation.resume(with: result)
                    } else {
                        continuation.resume(throwing: URLError(.unknown))
                    }
                }
                queue.addOperation(operation)
            }
        } onCancel: {
            operation.cancel() // may run on any thread, even before the operation starts
        }
    }
}
```

The continuation is resumed exactly once because `completionBlock` runs exactly once per operation. Cancellation flows from the Swift task to the operation through `withTaskCancellationHandler`; the operation then cancels its `URLSessionDataTask`, finishes, and the completion block reports `CancellationError`. If the task is already cancelled when `download` is called, the handler runs immediately and the operation finishes as cancelled as soon as the queue starts it. Callers get a modern API while the queue keeps enforcing its concurrency limit.

### Problem 2: A chain where failure stops the rest

Build a three-stage pipeline (fetch config, then fetch user, then save to disk) with operations, such that if any stage fails or is cancelled, later stages do not do any work, and the final outcome is reported once on the main thread.

#### Solution

```swift
import Foundation

/// A synchronous stage that skips its work if any dependency failed or was cancelled.
class ChainedOperation: Operation, @unchecked Sendable {
    private let lock = NSLock()
    private var _error: Error?

    var error: Error? {
        lock.lock(); defer { lock.unlock() }
        return _error
    }

    func fail(_ error: Error) {
        lock.lock(); _error = error; lock.unlock()
    }

    /// True when this stage should do nothing.
    var shouldSkip: Bool {
        if isCancelled { return true }
        return dependencies.contains { dependency in
            // A skipped stage records an error, so checking errors covers the whole chain.
            dependency.isCancelled || (dependency as? ChainedOperation)?.error != nil
        }
    }

    override final func main() {
        guard !shouldSkip else {
            fail(CancellationError()) // propagate "skipped" down the chain
            return
        }
        do { try run() } catch { fail(error) }
    }

    /// Override with the stage's synchronous work.
    func run() throws {}
}

final class FetchConfig: ChainedOperation, @unchecked Sendable {
    override func run() throws { /* load config, throw on failure */ }
}
final class FetchUser: ChainedOperation, @unchecked Sendable {
    override func run() throws { /* load user, throw on failure */ }
}
final class SaveToDisk: ChainedOperation, @unchecked Sendable {
    override func run() throws { /* write file, throw on failure */ }
}

func runPipeline(on queue: OperationQueue, completion: @escaping @MainActor (Error?) -> Void) {
    let config = FetchConfig()
    let user = FetchUser()
    let save = SaveToDisk()
    user.addDependency(config)
    save.addDependency(user)

    let report = BlockOperation {
        // First error in the chain wins; nil means every stage succeeded.
        // A stage cancelled before it started never ran main(), so it recorded no error.
        let firstError = [config, user, save].lazy.compactMap { stage -> Error? in
            stage.error ?? (stage.isCancelled ? CancellationError() : nil)
        }.first
        MainActor.assumeIsolated { completion(firstError) }
    }
    report.addDependency(save)

    queue.addOperations([config, user, save], waitUntilFinished: false)
    OperationQueue.main.addOperation(report)
}
```

Dependencies alone would run every stage regardless of failure, because a failed or cancelled operation still counts as finished. The base class closes that gap: each stage checks its own cancellation and its dependencies' outcome before doing work, and records a skipped stage as failed so the information propagates down the chain. The report step runs on `OperationQueue.main`, so the completion is delivered once, on the main thread. In Swift Concurrency this whole file is three lines of `try await` in a `do` block, which is the strongest argument for migrating pipelines like this one.

### Problem 3: Find the bug

A team reports that their upload queue "stops after three uploads" in production. Here is their operation. Find the bugs and fix them.

```swift
final class UploadOperation: Operation {
    var executing = false
    var finished = false
    override var isAsynchronous: Bool { true }
    override var isExecuting: Bool { executing }
    override var isFinished: Bool { finished }

    override func start() {
        super.start()
        executing = true
        upload { success in
            if success {
                self.willChangeValue(forKey: "finished")
                self.finished = true
                self.didChangeValue(forKey: "finished")
            }
        }
    }

    override func main() {}
    func upload(_ completion: @escaping (Bool) -> Void) { /* ... */ }
}
```

#### Solution

```swift
// Bugs:
// 1. super.start() runs main() (empty) and then marks the operation finished
//    through the default machinery, racing with the custom state. Never call super.
// 2. KVO uses "finished" instead of the documented "isFinished", and there is no
//    KVO at all for "isExecuting". The queue never hears that the operation ended,
//    so with maxConcurrentOperationCount = 3 the queue stops after three operations.
// 3. On failure nothing marks the operation finished: it is stuck forever.
// 4. The cancellation check is missing: a cancelled operation must still finish.
// 5. `executing` and `finished` are plain vars written from a callback thread and
//    read from the queue's threads: a data race.
//
// Fix: subclass the AsyncOperation base class shown earlier.
final class UploadOperation: AsyncOperation, @unchecked Sendable {
    private let lock = NSLock()
    private var _succeeded = false

    var succeeded: Bool {
        lock.lock(); defer { lock.unlock() }
        return _succeeded
    }

    override func execute() {
        upload { [self] success in
            lock.lock(); _succeeded = success; lock.unlock()
            finish() // on every path: success and failure
        }
    }

    func upload(_ completion: @escaping @Sendable (Bool) -> Void) { /* ... */ }
}
```

The "stops after N" symptom is the fingerprint of operations that never report `isFinished`: N is the concurrency limit. A shared, tested base class removes the whole category of bug, which is the point to make in a code review: fix the abstraction, not just this subclass.

## Recap

- `Operation` is an object with a lifecycle (ready, executing, finished, cancelled) on top of GCD; `OperationQueue` adds dependencies, concurrency limits, priorities and KVO-observable state.
- Synchronous operations override `main()`. Asynchronous ones override `start()` (never calling `super`), `isAsynchronous`, `isExecuting`, `isFinished`, keep lock-protected state and post KVO for `"isExecuting"` and `"isFinished"`.
- The queue learns that an operation finished only through `isFinished` KVO; missing it stalls the queue after `maxConcurrentOperationCount` operations and leaks.
- Dependencies work across queues, carry no data and treat cancelled or failed operations as finished; cancellation does not propagate to dependents.
- `maxConcurrentOperationCount = 1` is not strict FIFO; order only by dependencies. `queuePriority` reorders ready operations in one queue; QoS sets system resources.
- Cancellation is cooperative: check `isCancelled`, cancel the underlying task, and always reach finished.
- `completionBlock` runs on a background thread for every outcome; use a dependent operation on `OperationQueue.main` for UI.
- `addBarrierBlock` and `progress` (iOS 13+) cover batch steps and progress; operations that override `start()` without `super` do not count towards progress.
- Swift Concurrency maps dependencies to `await`, limits to task groups, cancellation to `Task.cancel()`; wrap existing operations with continuations and `withTaskCancellationHandler` rather than rewriting them blindly.
