---
title: async/await & Tasks
summary: What async functions compile to, what really happens at an await, executors and the cooperative pool, Task versus Task.detached and Task.immediate, priorities, cancellation and the ordering puzzles interviewers love.
level: advanced
tags: [swift, concurrency, async-await, tasks, cancellation, executors]
checked: 2026-12-23
---

## Overview

A feed screen freezes for almost half a second on every pull to refresh, although the network call is awaited. The response is large, so somebody had already wrapped the work in a `Task` to "move it to the background". The freeze did not get any shorter.

```swift
@MainActor
final class FeedModel {
    let api = FeedAPI()

    func refresh() {
        Task {
            let data = await api.feedData()           // suspends: the main thread is free
            let posts = Post.decodeList(from: data)   // 400 ms of CPU work on the main thread
            show(posts)
        }
    }
}
```

A `Task {}` created in main-actor code inherits the main actor. The screen responds during the `await` and freezes on the next line, which is ordinary synchronous work. With the settings of a new Xcode project, even marking `decodeList` as `async` does not move it. The section on where a nonisolated async function runs shows what does.

`async`/`await` (Swift 5.5, back-deployed to iOS 13) lets you write asynchronous code in straight lines: no completion handlers, errors through `throws`, and a compiler that knows where the code can pause. A **task** is the unit that runs that code. Every async function runs inside some task, and tasks carry priority, cancellation state and task-local values.

Interviewers ask what happens at an `await`, which thread resumes the code, why you must never block inside a task, how `Task {}` and `Task.detached {}` differ, and why a task kept running after the screen closed. Swift 6.2 changed some of these answers (`nonisolated(nonsending)`, `@concurrent`, `Task.immediate`), so a senior answer names the version.

This topic covers the runtime model, unstructured tasks, priorities, cancellation and task handles. Child tasks (`async let`, task groups) are in the structured concurrency topic, and actors in the actors topic.

## How it works under the hood

### What an async function compiles to

The compiler splits an async function into **partial functions** at every potential suspension point. Each piece runs synchronously from one `await` to the next. Local variables that live across an `await` cannot stay on the thread's stack, because the thread will be released, so the compiler stores them in an **async frame** (also called a context). Async frames are allocated with a task-specific slab allocator that behaves like a stack, which keeps allocation cheap.

```mermaid
sequenceDiagram
  participant T as Pool thread A
  participant F as loadProfile async frame
  participant N as Network or other work
  participant U as Pool thread B
  T->>F: run partial 1 up to the await
  F->>N: start request and register the continuation
  T-->>T: return to scheduler, free to run other jobs
  N-->>U: result ready, enqueue the continuation job
  U->>F: run partial 2 with the saved locals
```

So at a real suspension:

1. The current partial function saves what it needs into the async frame and returns to the scheduler.
2. The thread is now free and immediately runs another job.
3. When the awaited operation completes, it **enqueues a job** (the continuation of the task) on the right executor.
4. Some thread picks the job up and runs the next partial function.

This is why awaiting does not block a thread and why the code after an `await` can run on a different thread than the code before it.

### Potential suspension points

`await` marks a **potential** suspension point. The task suspends only if the callee actually has to wait (I/O, a sleep, a busy actor) or the code must switch executors. Calling an async function that returns immediately on the same executor does not suspend at all. You must still reason as if it could, because in another run it might.

### The cooperative thread pool

Swift concurrency's default executor is a **cooperative thread pool** with at most one thread per active CPU core (it is built on a special GCD root queue). It does not create more threads when work blocks, unlike GCD, which can spawn up to dozens of threads ("thread explosion") when blocks wait on each other.

The pool relies on a contract: **a task never blocks its thread; it suspends instead**. That guarantees forward progress with a small number of threads, which saves memory (each thread has a stack of 512 KB on secondary threads) and context switches. Breaking the contract (`semaphore.wait()`, `group.wait()`, `Thread.sleep`, synchronous file or network I/O in a long loop) parks a pool thread; block enough of them and every task in the app stalls.

### Executors and hops

An **executor** decides where a job runs.

| Executor | Runs | Used by |
| --- | --- | --- |
| Global concurrent executor | Cooperative pool | `@concurrent` functions, `Task.detached`, nonisolated work in older modes |
| Main actor executor | Main thread, via the main dispatch queue | `@MainActor` code |
| Default actor executor | Any pool thread, one job at a time per actor | Each `actor` instance |
| Custom serial executor | Wherever you implement it (for example a `DispatchSerialQueue`, iOS 17+) | Actors that override `unownedExecutor` |
| Task executor preference | A preferred executor for nonisolated work in a task tree (iOS 18+) | `withTaskExecutorPreference`, rarely needed in apps |

When code with one isolation calls an `await` into code with another, the task **hops**: its continuation is enqueued on the callee's executor, and when the callee returns, on the caller's executor again. Hops are cheap compared to thread switches, and the runtime avoids a real thread switch when it can ("switching" directly to an actor on the same thread when the actor is free).

### Where a nonisolated async function runs: Swift 6.2 changed it

- **Before Swift 6.2** (SE-0338): a `nonisolated` async function always runs on the global concurrent executor. Calling it from the main actor hops off the main thread.
- **Swift 6.2 with approachable concurrency** (`NonisolatedNonsendingByDefault`, SE-0461): a nonisolated async function is `nonisolated(nonsending)` by default and runs on the **caller's** executor. Called from the main actor, it stays on the main actor.
- To explicitly run an async function on the concurrent pool, mark it `@concurrent`.

```swift
struct ImageDecoder {
    // With approachable concurrency: runs on the caller's actor (main actor if called from the UI).
    func metadata(of data: Data) async -> ImageMetadata { ImageMetadata(data) }

    // Explicitly off the caller's actor, on the cooperative pool.
    @concurrent
    func decode(_ data: Data) async throws -> CGImage { try decodeOnCPU(data) }
}
```

This is the most common source of disagreement between candidates in 2026: "async means background" was never strictly true, and since 6.2 it is often false. Async means "can suspend"; isolation decides where it runs.

### Tasks

A task owns: a priority, a cancellation flag, task-local values, an optional name, an optional executor preference, its async frames, and, if it is a child, a link to its parent. There are two families:

- **Structured** (child) tasks: `async let` and task group children. Bound to a scope, cancelled and awaited automatically.
- **Unstructured** tasks: `Task {}`, `Task.detached {}`, `Task.immediate {}`. Not bound to a scope. You get a `Task<Success, Failure>` handle and are responsible for cancelling or awaiting it.

What each creation API inherits:

| | `Task { }` | `Task.detached { }` | `Task.immediate { }` (Swift 6.2, iOS 26+) |
| --- | --- | --- | --- |
| Actor isolation | Inherits the enclosing context's isolation | None (nonisolated, global executor) | Inherits, like `Task {}` |
| Priority | Inherits the current task's priority, or the thread's QoS | Not inherited (default unless you pass one) | Inherits |
| Task-local values | Copied | Not copied | Copied |
| Cancellation | Not inherited: a new, independent task | Not inherited | Not inherited |
| When it starts | Enqueued; runs later | Enqueued; runs later | Runs **synchronously** on the caller's executor until its first suspension, when the caller is already on that executor |
| Typical use | Start async work from sync code (button tap, `viewDidLoad`) | Truly independent background work that must not inherit anything | Bridging sync callbacks where ordering matters, starting work without a scheduler round trip |

Isolation inheritance for `Task {}` follows the closure: in a `@MainActor` context the closure is main-actor isolated; in an actor method it is isolated to that actor when it captures the actor (which it does as soon as it uses `self`). Swift 6.2 also added `Task.immediateDetached` and `addImmediateTask` on task groups.

### Priority and escalation

`TaskPriority` maps onto QoS: `.high` (user-initiated), `.medium`, `.low` (utility), `.background`, plus `.userInitiated` and `.utility` aliases. A task created from the main thread with `Task {}` gets user-initiated priority.

The runtime **escalates** priority to fix inversions automatically:

- Awaiting a task's `value` from a higher-priority task raises the awaited task (and its child tasks) to the waiter's priority.
- Enqueuing a high-priority job on an actor that is running a low-priority job escalates the actor, so its current job runs at the higher priority.

Escalation only goes up and lasts until the task finishes. Swift 6.2 added APIs to react to escalation and trigger it manually (SE-0462), which matter mostly for library authors bridging their own scheduling. Priority is a hint for scheduling between threads; it does **not** reorder jobs already queued on the main actor, which drains in FIFO order. A default `actor` is different: it may run a higher-priority job before earlier ones.

### Task names

Swift 6.2 lets you name a task (SE-0469): `Task(name: "Prefetch avatars") { ... }`, and read it with `Task.name`. Names show up in debugging tools and are useful in logs, where "which task is this" is otherwise hard to answer.

### Cancellation is cooperative

Cancelling a task sets a flag. Nothing is interrupted. The task's code must check and stop:

- `Task.isCancelled` (static, current task) or `task.isCancelled` (instance) to check without throwing.
- `try Task.checkCancellation()` to throw `CancellationError`.
- Many system APIs check for you: `Task.sleep` throws `CancellationError`, `URLSession.data(for:)` throws `URLError(.cancelled)`, `AsyncStream` iteration ends.
- `withTaskCancellationHandler(operation:onCancel:)` runs a closure **immediately** when the task is cancelled, concurrently with the operation, so you can cancel an underlying callback-based operation. If the task is already cancelled when you enter it, `onCancel` runs straight away, before the operation starts.
- Cancellation propagates **down** to child tasks (structured), never up, and never into unstructured tasks created inside.
- Swift 6.4 adds `withTaskCancellationShield { ... }` (SE-0504, iOS 27+): inside the shield, `Task.isCancelled` reads `false`, so cleanup that must finish (flushing a file, sending a "session ended" event) is not cut short by APIs that check cancellation. The real flag is restored when the shield ends.

### `Task.value`, `Task.result` and unobserved errors

A `Task<Success, Failure>` handle lets you `await task.value` (rethrows the error) or `await task.result` (a `Result`). If nobody awaits a throwing task, its error is **silently dropped**. `Task {}` with a throwing body compiles without `try` at the creation site (since Swift 6.4 the compiler at least warns if you ignore the handle of a throwing task, SE-0520), which is why error handling must live inside the closure for fire-and-forget tasks.

### Async properties, subscripts and `async let`

Read-only computed properties and subscripts can be async and throwing:

```swift
extension Photo {
    var thumbnail: UIImage {
        get async throws { try await ThumbnailRenderer.shared.render(self) }
    }
}
```

They cannot have setters. `async let` starts a child task immediately and lets you await its result later, which is the simplest way to run a fixed number of operations in parallel (details in the structured concurrency topic):

```swift
async let profile = api.profile(id)
async let posts = api.posts(for: id)
let screen = try await ProfileScreen(profile: profile, posts: posts)
```

## Code examples

### Starting async work from UIKit

```swift
import UIKit

final class ProfileViewController: UIViewController {   // UIViewController is @MainActor
    private let api: ProfileAPI
    private var loadTask: Task<Void, Never>?

    init(api: ProfileAPI) {
        self.api = api
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        loadTask = Task {                       // inherits @MainActor
            do {
                let profile = try await api.loadProfile()   // suspends; main thread is free
                render(profile)                              // back on the main actor
            } catch {
                // Cancelled: the screen went away. URLSession reports this as
                // URLError(.cancelled), not CancellationError, so check the task.
                guard !Task.isCancelled else { return }
                showError(error)
            }
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        loadTask?.cancel()                      // cooperative: URLSession throws .cancelled
        loadTask = nil
    }

    private func render(_ profile: Profile) { /* update views */ }
    private func showError(_ error: Error) { /* present alert */ }
}
```

### Search as you type with a cancellable task handle

```swift
import Foundation
import Observation

@MainActor
@Observable
final class SearchViewModel {
    private(set) var results: [SearchItem] = []
    private(set) var errorMessage: String?

    @ObservationIgnored private var searchTask: Task<Void, Never>?
    private let api: SearchAPI

    init(api: SearchAPI) { self.api = api }

    func queryChanged(_ query: String) {
        searchTask?.cancel()                        // drop the previous search
        guard !query.isEmpty else {
            results = []
            return
        }
        searchTask = Task(name: "Search") {
            do {
                try await Task.sleep(for: .milliseconds(300))   // debounce; throws when cancelled
                let items = try await api.search(query)
                try Task.checkCancellation()        // a newer query arrived while we waited
                results = items
                errorMessage = nil
            } catch {
                // Superseded by a newer query (CancellationError or URLError(.cancelled)).
                guard !Task.isCancelled else { return }
                errorMessage = error.localizedDescription
            }
        }
    }
}
```

The task captures `self` strongly. That is fine here because each task ends within one request; it is a leak only when a task runs an endless loop (see the pitfalls). In SwiftUI, `.task(id: query) { await model.search(query) }` gives you the same "cancel the previous one" behaviour and cancels on disappear, without storing a handle.

### Bridging a callback API with cancellation

```swift
import Foundation
import os

extension URLSession {
    /// For illustration only: URLSession already has `data(for:)`, which does this.
    func legacyData(for request: URLRequest) async throws -> Data {
        let handle = OSAllocatedUnfairLock<URLSessionDataTask?>(initialState: nil)

        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let task = dataTask(with: request) { data, _, error in
                    if let error {
                        continuation.resume(throwing: error)   // includes URLError(.cancelled)
                    } else {
                        continuation.resume(returning: data ?? Data())
                    }
                }
                handle.withLock { $0 = task }
                task.resume()
                // onCancel may have run before `task` was stored: check again.
                if Task.isCancelled { task.cancel() }
            }
        } onCancel: {
            handle.withLock { $0?.cancel() }    // runs immediately, on the cancelling thread
        }
    }
}
```

Three rules show up here: resume the continuation exactly once on every path, protect state shared with `onCancel` because it runs concurrently, and handle the race where cancellation happens before the operation registered its handle.

### Task versus Task.detached

```swift
@MainActor
final class ExportViewModel {
    private(set) var status = "Idle"

    func export(_ document: Document) {
        Task {
            status = "Exporting"                  // main actor, inherited
            let pdf = await Self.render(document) // @concurrent: off the main actor
            status = "Done, \(pdf.count) bytes"   // back on the main actor
        }
    }

    @concurrent
    private static func render(_ document: Document) async -> Data {
        // CPU-heavy work on the cooperative pool
        PDFRenderer().render(document)
    }

    func uploadAnalyticsInBackground(_ events: [Event]) {
        // Detached: no main actor, no inherited priority or task-locals.
        Task.detached(priority: .background) {
            await AnalyticsUploader.shared.upload(events)
        }
    }
}
```

Prefer the first shape: keep `Task {}` and move heavy work into a `@concurrent` (or, before Swift 6.2, a `nonisolated` async) function. Reach for `Task.detached` only when you specifically want to drop the priority, the actor and the task-locals of the caller.

### Shielding cleanup from cancellation (Swift 6.4)

```swift
func runSession(_ session: RecordingSession) async throws {
    defer {
        // Swift 6.4: `await` is allowed in `defer` (SE-0493).
        await withTaskCancellationShield {
            await session.finalizeFile()   // must not be cut short by cancellation checks
        }
    }
    for try await sample in session.samples {
        try Task.checkCancellation()
        try await session.write(sample)
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`async` means the function runs on a background thread." No. `async` means the function can suspend. Where it runs depends on isolation: a `@MainActor` async function runs on the main thread, and since Swift 6.2 with approachable concurrency a nonisolated async function runs on the caller's actor. Heavy synchronous work inside such a function still blocks the main thread. Use `@concurrent` to move it off.

> [!TRAP]
> "`Task {}` inside a view controller runs in the background." It inherits the main actor. Code inside runs on the main thread except during the awaits it makes. A tight CPU loop inside `Task {}` in a view controller freezes the UI exactly as if you ran it directly.

> [!WARNING]
> Never block inside async code: no `DispatchSemaphore.wait()`, `DispatchGroup.wait()`, `Thread.sleep`, or `DispatchQueue.main.sync`. The cooperative pool has about one thread per core, does not grow, and a few blocked threads can deadlock the entire app. Bridge callback APIs with continuations instead.

> [!TRAP]
> Thinking cancellation stops a task. `task.cancel()` sets a flag. A task that never checks it, or that calls only APIs that ignore it, runs to completion. Long CPU loops should call `try Task.checkCancellation()` every iteration or every chunk.

> [!WARNING]
> A `Task` that loops forever over an `AsyncSequence` (notifications, a stream of location updates) and uses `self` keeps `self` alive forever, because `Task` closures capture `self` strongly and implicitly. Store the handle and cancel it, use `.task` in SwiftUI, or capture `[weak self]` and re-check it inside the loop rather than binding a strong `self` once at the top.

> [!TRAP]
> "Errors in `Task {}` crash the app if not handled." They do not. They are stored in the task and silently discarded if nobody awaits `value`. Catch inside fire-and-forget tasks and log.

> [!TRAP]
> Assuming code after `await` resumes on the same thread. Unless the function is isolated to the main actor (the only built-in actor with a fixed thread), it can resume on any pool thread. Thread-local storage, `Thread.current` and "am I on thread X" checks are meaningless in async code; Swift 6 marks `Thread.current` unavailable from async contexts for that reason.

## Interview questions

### Q1. What happens at runtime when an async function reaches an `await`?

If the callee can return immediately on the same executor, nothing special: it runs like a normal call. If it must wait or change executors, the task suspends. The compiler has split the function into partial functions at each `await`; locals that live past the `await` are stored in a heap-like async frame owned by the task, not on the thread's stack. The current partial function returns to the executor's scheduler, so the thread is immediately free to run other jobs.

When the awaited work finishes, the runtime enqueues a job for the rest of the function on the executor the code must run on: the main actor's executor for `@MainActor` code, an actor's executor for actor code, or the global concurrent executor. A thread picks it up and continues from the saved frame, possibly a different thread than before. That is the whole trick: waiting never occupies a thread, which is why a handful of threads can serve thousands of concurrent tasks.

### Q2. Does `await` always suspend? Does it always switch threads?

No to both. `await` marks a potential suspension point: the code may suspend if the callee needs to wait or needs a different executor. If the callee is on the same executor and completes synchronously, no suspension happens.

Even a real suspension does not guarantee a different thread on resumption. The main actor always resumes on the main thread. For actors and the global executor the runtime picks any free pool thread, which may be the same one or another one. So the correct mental model is in terms of **executors and isolation**, not threads: "after this `await` I am back on the main actor" is guaranteed; "I am on thread 7" is not.

The trade-off is that state can change at every `await` even if the thread does not, which is the root of actor reentrancy bugs.

### Q3. What is the cooperative thread pool and why must you never block in it?

It is the default executor for Swift concurrency: a GCD-backed pool limited to roughly one thread per active CPU core. Unlike plain GCD, it does not spawn extra threads when work blocks. Instead it assumes every task suspends rather than blocks, which guarantees forward progress with few threads, low memory and few context switches.

If a task blocks (a semaphore wait, `group.wait()`, synchronous networking, `Thread.sleep`), it holds one of those few threads. If the code it waits for also needs a pool thread, and enough threads are blocked, nothing can make progress: a deadlock that only appears on devices with fewer cores or under load. The fix is to stay async end to end and to bridge legacy callbacks with `withCheckedContinuation`. For long CPU work, call `Task.yield()` or check cancellation periodically so other tasks get a turn.

> [!SENIOR]
> In a code review I look for `semaphore.wait()` used to "make an async API synchronous" for legacy callers. It usually appears during migration. The fix is to make the caller async or to keep a completion-handler variant. Debug builds can catch it by setting the environment variable `LIBDISPATCH_COOPERATIVE_POOL_STRICT=1`, which shrinks the pool so blocking shows up as a hang immediately.

### Q4. Where does a nonisolated async function run? How did Swift 6.2 change the answer?

Before Swift 6.2 (SE-0338), a nonisolated async function always ran on the global concurrent executor. Calling one from the main actor meant hopping to the pool and back, which surprised people in both directions: it moved work off the main thread they thought was on it, and it caused `Sendable` errors because arguments crossed isolation boundaries.

Swift 6.2 introduced `nonisolated(nonsending)` (SE-0461), meaning "run on the caller's executor", and the `NonisolatedNonsendingByDefault` upcoming feature that approachable concurrency turns on makes it the default for nonisolated async functions. Called from the main actor, such a function now runs on the main actor, and non-`Sendable` arguments no longer cross a boundary. When you do want the pool, mark the function `@concurrent`.

So in a 2026 interview the precise answer is: "it depends on the module's settings; with approachable concurrency it inherits the caller's isolation, and `@concurrent` opts into the pool." Saying the version and the setting is what makes the answer senior.

### Q5. What is the difference between `Task {}` and `Task.detached {}`?

`Task {}` creates an unstructured task that inherits context from where it is created: the actor isolation (main actor in a view controller, the actor in an actor method when it captures `self`), the priority, and the task-local values. `Task.detached {}` inherits none of that: it runs nonisolated on the global executor, at the priority you give it, with no task-locals.

Neither inherits cancellation. Both return a handle you must store if you want to cancel or await them.

Use `Task {}` almost always. To get heavy work off the main actor, keep `Task {}` and call a `@concurrent` function (or a nonisolated async function in pre-6.2 modes). That keeps the priority and task-locals (for example a trace ID) and keeps the code that updates UI on the main actor without extra hops. Use `Task.detached` when the work must explicitly not inherit: low-priority background maintenance started from a high-priority context, or work that must not carry the caller's task-locals.

### Q6. What is `Task.immediate` and when would you use it?

`Task.immediate` (Swift 6.2, iOS 26+, SE-0472) creates an unstructured task that starts running **synchronously** on the current executor, inside the call that created it, until its first real suspension. A normal `Task {}` is enqueued and runs later, after the current synchronous code finishes.

```swift
@MainActor func buttonTapped() {
    Task.immediate {
        isLoading = true                 // happens before buttonTapped returns
        await model.reload()             // if this suspends, buttonTapped returns here
        isLoading = false
    }
}
```

Use it when ordering matters across a synchronous boundary: setting UI state before the current event handler returns, or bridging a synchronous delegate callback where the next callback must see the effect of this one. If the caller is not on the task's target executor, it behaves like a normal enqueued task. There is also `Task.immediateDetached` and `addImmediateTask` for groups. Do not use it as a general replacement: running work synchronously inside an event handler is exactly what makes UI code slow.

### Q7. How do you call async code from synchronous code, for example a UIKit target-action or a delegate method?

Create an unstructured task: `Task { await model.save() }`. In a `@MainActor` type it inherits the main actor, so UI updates inside it are safe. Store the handle if the work must be cancellable or if you need to avoid starting it twice.

The opposite direction, calling a callback-based API from async code, uses continuations: `withCheckedThrowingContinuation` and resume it exactly once from the callback. Wrap it in `withTaskCancellationHandler` if the underlying operation can be cancelled.

What you must not do is block synchronous code waiting for an async result with a semaphore. If a synchronous API genuinely needs the result (a legacy protocol requirement), change the API to async or to a completion handler. In SwiftUI, prefer the `.task` and `.task(id:)` modifiers, which create the task for you and cancel it when the view disappears or the id changes.

### Q8. How does task cancellation work? What does cancelling a parent do to an unstructured task it created?

Cancellation is cooperative. `cancel()` sets an atomic flag on the task and on all its child tasks, and runs any registered cancellation handlers. The code itself keeps running until it checks: `Task.isCancelled`, `try Task.checkCancellation()`, or an API that checks for you (`Task.sleep` throws `CancellationError`, `URLSession` throws `URLError(.cancelled)`).

Cancellation flows down the structured tree only. Cancelling a task cancels its `async let` and task group children, but an unstructured `Task {}` created inside it is a separate root: it is not cancelled. That is a common bug: a view model's parent task is cancelled, but a `Task {}` it spawned keeps uploading.

What to do on cancellation is your decision: throw `CancellationError`, return partial results, or return a default. Be consistent across a codebase, and never treat `CancellationError` as a user-visible error.

### Q9. What does `withTaskCancellationHandler` do, and what are its pitfalls?

It runs an operation and registers an `onCancel` closure that the runtime calls **immediately** when the task is cancelled, on whichever thread called `cancel()`, concurrently with the operation. It exists to forward cancellation to things that cannot poll a flag: a `URLSessionTask`, a C library handle, a `Process`.

Pitfalls:

- `onCancel` runs concurrently, so any state it shares with the operation needs a lock. It is `@Sendable` and cannot touch actor state synchronously.
- If the task was already cancelled, `onCancel` runs before the operation starts, so the operation must check `Task.isCancelled` after registering its handle, or it misses the cancellation.
- It does not end the operation; the operation must still resume its continuation (usually with `CancellationError` or the underlying cancelled error).

Swift 6.4's `withTaskCancellationShield` is the opposite tool: it hides cancellation inside a scope so cleanup completes even when the task has been cancelled.

### Q10. What does this print?

```swift
@MainActor
func puzzle() {
    print("1")
    Task { print("2") }
    DispatchQueue.main.async { print("3") }
    Task.immediate { print("4") }      // Swift 6.2 runtime
    print("5")
}
```

`1 4 5 2 3`. `puzzle` is synchronous on the main actor, so nothing it enqueues can run before it returns. `Task {}` enqueues a main-actor job; `DispatchQueue.main.async` enqueues a block on the main queue; `Task.immediate` runs its body synchronously right away because we are already on the main actor, so `4` prints before `5`. After `puzzle` returns, the main queue drains: the main actor's executor is the main dispatch queue, so `2` and `3` run in the order they were enqueued.

The defensible senior answer adds: `2` before `3` is what you observe today because both end up on the main queue in FIFO order, but it is an implementation detail of the main executor. Do not write logic that depends on ordering between `Task` and GCD. Within one mechanism, ordering is clear; across them, make the dependency explicit with `await`.

### Q11. What does this print?

```swift
@MainActor
func cancelPuzzle() async {
    let task = Task {
        print("A")
        try? await Task.sleep(for: .seconds(1))
        print("B", Task.isCancelled)
    }
    task.cancel()
    await task.value
    print("C")
}
```

`A`, then `B true`, then `C`, with no one-second wait. The task is cancelled before it even starts, but cancellation does not prevent a task from running; it only sets the flag. The body prints `A`, `Task.sleep` sees the flag and throws `CancellationError` immediately, `try?` swallows it, and `B true` prints. `await task.value` returns once the task finishes.

The lesson: cancelled tasks still run. Every task body that does meaningful work should check cancellation before side effects (`try Task.checkCancellation()` before writing to disk or updating UI), and swallowing errors with `try?` also swallows cancellation, which is a common reason "cancelled" work keeps doing things.

### Q12. What happens to an error thrown inside `Task {}` that nobody awaits?

It is stored in the task's result and discarded when the task is released. The compiler does not force a `try` at the creation site, because `Task.init` accepts a throwing closure and produces a `Task<Success, Error>`. At runtime there is no crash, no log and no warning. Since Swift 6.4 (SE-0520) the compiler warns when you ignore the handle of a throwing task; older compilers say nothing.

So for fire-and-forget tasks the error handling must be inside the closure: `do`/`catch`, log, and update UI state. If you keep the handle and someone awaits `task.value`, the error is rethrown there, and `task.result` gives a `Result` without throwing. A team convention I like: fire-and-forget tasks are always `Task<Void, Never>`, so the compiler forces the body to handle every error.

### Q13. Does a `Task` retain `self`? When does it cause a leak?

Yes. Task closures capture `self` strongly, and Swift does not require writing `self.` inside them (the closure is marked so implicit `self` is allowed), which hides the capture. For a bounded task this is fine: `self` lives until the request finishes, then everything is released. Some argue that is even desirable, because the work completes.

It becomes a leak when the task never ends: `for await note in NotificationCenter.default.notifications(named: ...)` or a location stream in a view model. The task keeps the view model alive, the view model keeps the task handle, and nothing ever deinitialises. `[weak self]` alone does not fix it if you write `guard let self else { return }` at the top, because that re-creates a strong reference for the life of the loop.

Fixes: store the task and cancel it when the screen disappears; in SwiftUI use `.task`, which is cancelled automatically; or capture `[weak self]` and unwrap inside each iteration.

### Q14. How do task priorities work, and what is priority escalation?

`TaskPriority` (`.high`, `.medium`, `.low`, `.background`, plus `.userInitiated` and `.utility`) maps to QoS classes. `Task {}` inherits the priority of the current task, or of the thread when created outside a task (the main thread gives user-initiated). Child tasks inherit from their parent. `Task.detached` does not inherit.

Escalation fixes inversions automatically. When a higher-priority task awaits a lower-priority task's value, the awaited task and its children are raised to the waiter's priority. When a high-priority job is enqueued on an actor running low-priority work, the actor is escalated. Escalation only goes up and stays until the task finishes. Swift 6.2 added APIs to observe and trigger escalation (SE-0462) for code that manages its own scheduling.

Priority influences which thread runs and in what order the pool picks ready jobs. It does not reorder jobs already queued on the main actor (FIFO), although a default `actor` may pick a higher-priority job first, and it does not make code faster. Most app code should leave the default and only lower priority for prefetching, indexing or analytics.

### Q15. Why use `async let` or a task group instead of creating several `Task {}` for parallel work?

Because `Task {}` creates unstructured tasks. They do not inherit cancellation, you must store and await each handle, and if one fails the others keep running. If the parent is cancelled (the screen closes), they continue. Errors in tasks nobody awaits disappear.

`async let` and task groups create **child tasks**: they inherit priority, task-locals and cancellation, the parent cannot return until they finish, cancelling the parent cancels them, and a thrown error propagates and cancels the siblings. That is the structured concurrency guarantee: no work outlives the scope that started it.

```swift
// Prefer this:
async let user = api.user(id)
async let feed = api.feed(id)
return try await (user, feed)

// over this, which leaks work on cancellation and errors:
let userTask = Task { try await api.user(id) }
let feedTask = Task { try await api.feed(id) }
return try await (userTask.value, feedTask.value)
```

### Q16. Your team is moving a large GCD codebase to async/await. Which mental-model mistakes do you watch for in reviews?

Five recurring ones:

1. **Thread thinking.** Code checks `Thread.isMainThread` or wraps things in `DispatchQueue.main.async` inside `@MainActor` code. Replace with isolation: annotate the type `@MainActor` and let the compiler prove it.
2. **Async means background.** Heavy JSON decoding or image work inside a `@MainActor` async function or a `Task {}` in a view controller. Move it into a `@concurrent` function or a dedicated actor, and verify with the Swift Concurrency instrument.
3. **Blocking bridges.** Semaphores making async APIs synchronous for old callers. Use continuations in one direction and `Task {}` in the other, never a blocking wait.
4. **Unstructured by default.** `Task {}` everywhere, with handles dropped. Each one is a lifecycle question: who cancels it? Prefer `async let`, groups, SwiftUI `.task`, or one owned task per feature.
5. **Ignoring reentrancy and cancellation.** Assuming state is unchanged after `await`, and swallowing `CancellationError` as a user error. Code review should ask "what if this is cancelled here?" and "what if state changed during this await?"

> [!SENIOR]
> I pair this with a migration order: leaf services first (networking, persistence) get async APIs while keeping completion-handler shims; then view models move to `@MainActor` with stored task handles; then modules move to Swift 6 language mode one at a time, with approachable concurrency for app targets. Each step is shippable, and the compiler, not reviewers, catches most of the remaining mistakes.

## Problem solving

### Problem 1: A cancellable polling loop

Write `poll(every:until:)` that calls an async `check()` repeatedly until it returns a value, waits the given interval between attempts, stops promptly when the task is cancelled, and never blocks a thread.

#### Solution

```swift
// nonisolated(nonsending): runs on the caller's actor, so `check` may use main-actor state.
nonisolated(nonsending) func poll<Value: Sendable>(
    every interval: Duration,
    until check: () async throws -> Value?
) async throws -> Value {
    while true {
        try Task.checkCancellation()                 // stop before doing more work
        if let value = try await check() {
            return value
        }
        try await Task.sleep(for: interval)          // suspends; throws on cancellation
    }
}

// Usage: cancel by cancelling the surrounding task, for example SwiftUI's .task.
// let status = try await poll(every: .seconds(2)) { try await api.jobStatus(id).finishedResult }
```

`Task.sleep` suspends instead of blocking and throws `CancellationError` as soon as the task is cancelled, so the loop ends within one iteration. The explicit check at the top covers the case where `check()` itself ignores cancellation. Combine with the timeout pattern from the structured concurrency topic to bound the total time.

### Problem 2: Fix the view model

```swift
@MainActor
final class FeedViewModel: ObservableObject {
    @Published var posts: [Post] = []

    func start() {
        Task.detached {
            for await post in FeedSocket.shared.posts {
                let processed = self.process(post)           // heavy work
                DispatchQueue.main.async { self.posts.append(processed) }
            }
        }
    }

    func process(_ post: Post) -> Post { post.withRenderedMarkdown() }
}
```

#### Solution

Problems: `Task.detached` drops the main actor, so `self.process` (main-actor isolated) cannot be called synchronously and the code does not compile in Swift 6; `DispatchQueue.main.async` is thread thinking inside an actor-isolated type; the endless `for await` loop captures `self` strongly and nobody cancels it, so the view model leaks; and heavy processing would run on the main actor if naively "fixed" by switching to `Task {}`.

```swift
@MainActor
final class FeedViewModel: ObservableObject {
    @Published private(set) var posts: [Post] = []
    private var streamTask: Task<Void, Never>?

    func start() {
        guard streamTask == nil else { return }
        streamTask = Task { [weak self] in
            for await post in FeedSocket.shared.posts {
                let processed = await Self.process(post)   // off the main actor
                guard let self else { return }             // re-checked every element
                self.posts.append(processed)               // main actor, no GCD
            }
        }
    }

    func stop() {
        streamTask?.cancel()          // ends the for-await loop
        streamTask = nil
    }

    @concurrent
    private static func process(_ post: Post) async -> Post {
        post.withRenderedMarkdown()
    }
}
```

`Post` must be `Sendable` to cross into the `@concurrent` function and back (and `nonisolated` if the module defaults to `MainActor` isolation). The `guard let self` is inside the loop body, so the strong reference lasts only for one iteration.

### Problem 3: Predict and fix the hang

A developer wraps an async API for a legacy synchronous caller:

```swift
func loadConfigSync() -> Config {
    let semaphore = DispatchSemaphore(value: 0)
    var result: Config!
    Task {
        result = await ConfigService.shared.load()   // ConfigService is @MainActor
        semaphore.signal()
    }
    semaphore.wait()
    return result
}
```

It is called from `application(_:didFinishLaunchingWithOptions:)`. What happens?

#### Solution

The app hangs forever on launch. `didFinishLaunching` runs on the main thread, and `semaphore.wait()` blocks it. Wherever the `Task` starts, it must hop to the main actor to call the `@MainActor` service, and the main thread is blocked waiting for that task: a deadlock. Even if the service were not main-actor bound, the semaphore gives no priority donation, the main thread would be stalled for a network round trip, and the system watchdog terminates apps that block launch for too long. With nonisolated default isolation, Swift 6 mode also rejects the snippet at compile time, because the task writes the captured `var result` while the caller still uses it. With `MainActor` default isolation it compiles without a warning and still hangs.

Fix: do not make it synchronous. Show a launch state and load asynchronously:

```swift
func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
) -> Bool {
    Task {
        let config = await ConfigService.shared.load()
        AppRouter.shared.start(with: config)    // replace the splash screen
    }
    return true
}
```

If a cached config exists, start with it synchronously and refresh in the background.

## Recap

- An async function is split into partial functions at each `await`; locals live in task-owned async frames, so suspension frees the thread.
- `await` is a potential suspension point: it may not suspend, and it may resume on a different thread. Reason in executors and isolation, not threads.
- The cooperative pool has about one thread per core and assumes tasks never block. Semaphores, `group.wait()` and sync I/O in tasks cause starvation and deadlocks.
- Swift 6.2 approachable concurrency: nonisolated async functions run on the caller's actor (`nonisolated(nonsending)`); `@concurrent` moves work to the pool.
- `Task {}` inherits isolation, priority and task-locals; `Task.detached` inherits nothing; `Task.immediate` starts synchronously until its first suspension. None inherits cancellation.
- Cancellation is cooperative and flows only down the structured tree. Use `checkCancellation`, `withTaskCancellationHandler` for callback APIs, and `withTaskCancellationShield` (Swift 6.4) to protect cleanup.
- Errors in unawaited tasks are silently dropped; make fire-and-forget tasks `Task<Void, Never>`.
- Store task handles in view models and cancel them, or use SwiftUI's `.task`; endless loops in tasks leak `self`.
- `Task {}` and `DispatchQueue.main.async` both run after the current synchronous code; do not rely on ordering between them.
