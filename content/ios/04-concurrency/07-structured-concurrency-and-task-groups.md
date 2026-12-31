---
title: Structured Concurrency & Task Groups
summary: The task tree, async let, task groups, ordered results, limiting concurrency, error propagation and sibling cancellation, discarding groups, task-local values and timeouts.
level: advanced
tags: [swift, concurrency, structured-concurrency, task-group, async-let, task-local, cancellation]
checked: 2026-12-23
---

## Overview

The candidate writes a timeout quickly: a task group with one child for the work, one child that sleeps for five seconds, and the first to finish wins. "Good," says the interviewer. "Now the work is a card reader with a callback API, and the customer needs thirty seconds. When does your function return?"

```swift
let receipt = try await withTimeout(.seconds(5)) {
    try await withCheckedThrowingContinuation { continuation in
        cardReader.pay { continuation.resume(with: $0) }
    }
}
```

It returns after thirty seconds, with a timeout error. The sleeping child throws on time and the group cancels the other child, but nothing in the continuation listens for cancellation, and a group cannot return while a child still runs. A timeout can only stop work that agrees to stop.

That is the rule of structured concurrency: **a piece of concurrent work cannot outlive the scope that started it**. When a function returns, every child task it started has finished, successfully, with an error, or cancelled. You never have orphaned work writing to a deallocated screen, and errors cannot get lost.

Swift has two structured tools: `async let` for a fixed number of child tasks, and task groups (`withTaskGroup`, `withThrowingTaskGroup`, `withDiscardingTaskGroup`, `withThrowingDiscardingTaskGroup`) for a dynamic number. Both create **child tasks** that inherit priority, task-local values and cancellation from their parent.

Interviewers use this topic for live coding: "fetch these 50 images with at most 4 at a time, keep the order", "return the first mirror that answers". They also ask what happens to an `async let` you never await, why `try await (a, b)` is not fail-fast, and when task-local values are inherited.

## How it works under the hood

### The task tree

Every child task records its parent. The runtime uses that link for four things:

1. **Lifetime**: the parent's scope cannot end until its children have completed. The compiler inserts the waits for you.
2. **Cancellation**: cancelling a task cancels all its descendants. Cancellation never flows up.
3. **Priority escalation**: escalating a parent escalates its children.
4. **Task-local values**: children see the values bound in the parent at the time they were created.

```mermaid
flowchart TD
  R["Task from .task modifier: loadScreen"] --> A["async let profile"]
  R --> B["async let feed"]
  R --> G["task group: thumbnails"]
  G --> G1["child: thumb 1"]
  G --> G2["child: thumb 2"]
  G --> G3["child: thumb 3"]
  R -.->|"not a child"| U["Task { } analytics: separate root"]
```

The dotted edge matters: a `Task {}` created inside a structured task is a new root. It inherits priority and task-locals (and actor context), but it is not cancelled with the parent and the parent does not wait for it.

### Why children are cheap

Because a child cannot outlive its parent's scope, the runtime can allocate `async let` child tasks from the parent's task allocator, which behaves like a stack, instead of the heap. Your code never holds or stores a task handle for a child. The scope rule is also why a task group cannot escape its `with...TaskGroup` closure: the group is an `inout` parameter you are not allowed to store.

### `async let`

```swift
async let a = fetchA()   // child task starts NOW
async let b = fetchB()   // starts now, in parallel with a
let result = try await combine(a, b)   // awaits a, then b
```

- The child starts immediately when the `async let` line executes. The initializer runs in its own child task, so it can call async functions, and anything it captures must be `Sendable` or not used again by the parent while the child may be running.
- Reading the variable requires `await` (and `try` if the initializer throws).
- **If the scope ends without awaiting it** (early return, a thrown error, or you simply never read it), the child is **implicitly cancelled and then awaited**. The scope still waits for it to finish. Its result and error are discarded.
- `async let` cannot be captured by escaping closures, cannot be declared in a loop to create N tasks, and cannot be stored in a property.

### Task groups

```swift
let users = try await withThrowingTaskGroup(of: User.self) { group in
    for id in ids {
        group.addTask { try await api.user(id) }
    }
    var result: [User] = []
    for try await user in group {       // results arrive in COMPLETION order
        result.append(user)
    }
    return result
}
```

Key API surface:

| API | What it does |
| --- | --- |
| `addTask(priority:operation:)` | Adds a child task. Can be called from the body, including inside the result loop |
| `addTaskUnlessCancelled` | Adds only if the group is not cancelled; returns `Bool` |
| `next()` | Awaits the next completed child, in completion order. `nil` when empty |
| `for await` / `for try await` | Iterates `next()` until empty |
| `waitForAll()` | Awaits **all** remaining children; in a throwing group it then rethrows the first error, but it does not cancel the siblings while it waits |
| `cancelAll()` | Cancels all current children; tasks added later are also cancelled |
| `isCancelled`, `isEmpty` | Query the group |

Since Swift 6.1 (SE-0442), the child result type can often be inferred, so `withTaskGroup { group in ... }` works without `of:`.

### Error propagation in throwing groups

This is where candidates make mistakes:

- A child that throws **does not** immediately affect the group. Its error is stored as that child's result.
- The error surfaces only when you consume that result with `next()`, `for try await`, or `waitForAll()`. `waitForAll()` rethrows only after every child has finished, so it is not fail-fast.
- When the error propagates out of the body (you rethrow it, or let `for try await` throw), the group **cancels all remaining children and awaits them** before `withThrowingTaskGroup` rethrows. That is how siblings get cancelled.
- If the body returns normally without consuming the results, the group implicitly awaits the remaining children and **discards their errors**. A throwing group whose body never calls `next()` swallows failures.

The throwing **discarding** group (below) is different: the first child error automatically cancels the group and is rethrown.

### Discarding task groups

`withDiscardingTaskGroup` and `withThrowingDiscardingTaskGroup` (Swift 5.9, iOS 17+) are for children that return `Void` and that you never need to collect. The group frees each child as soon as it finishes, instead of keeping its result until `next()` is called. There is no `next()`.

That matters for long-lived scopes: a server accept loop that adds one child per connection, or an app-level coordinator that listens to many event streams for the app's lifetime. A normal group would accumulate a completed child record for every connection until someone drained it, which is a memory leak by design. In the throwing variant, any child error cancels all other children and is rethrown from the group.

### Task-local values

`@TaskLocal` declares a value bound to a task and visible to everything that task calls:

```swift
enum RequestContext {
    @TaskLocal static var traceID: String?
}

await RequestContext.$traceID.withValue(UUID().uuidString) {
    await loadScreen()      // anything in here, including child tasks, sees the ID
}
```

- Must be declared `static` (or global), with a default value.
- Bound with `$name.withValue(_:operation:)` for the duration of the closure; bindings nest and restore on exit.
- Inherited by child tasks (`async let`, groups) and copied into `Task {}`; **not** inherited by `Task.detached`.
- Stored as a linked list of bindings on the task, so reads walk the list; cheap, but not free in a hot loop.
- Good uses: trace and request IDs, logging context, test injection of a clock or a fake. Bad uses: passing app state or dependencies that should be explicit parameters.

### Timeouts

Swift has no built-in timeout for an arbitrary async operation in the current releases. The standard pattern is a **race in a task group**: add the operation and a sleeping child, take whichever finishes first, cancel the other.

The catch: the group cannot return until **all** children finish. If the operation ignores cancellation, the timeout fires, the group cancels the operation, and then waits for it anyway. A timeout only works for cancellation-aware work. A standard `withDeadline` function (SE-0526) was accepted in 2026, but it is not in Swift 6.4, and it is also cooperative: it cancels the operation, it cannot kill it.

### Comparison: `async let` versus task groups

| | `async let` | Task group | Discarding task group |
| --- | --- | --- | --- |
| Number of children | Fixed at compile time | Dynamic | Dynamic, unbounded over time |
| Result types | Each can differ | One child result type (use an enum to mix) | `Void` only |
| Result order | Whatever order you await | Completion order from `next()` | Not collected |
| Fail-fast on error | No: errors surface in await order | Yes, if you consume with `next()` and rethrow | Yes, automatically |
| Limiting concurrency | Not possible | Sliding window | Not built in (no `next()`); needs an async semaphore |
| Memory for finished children | Freed with the scope | Kept until consumed | Freed immediately |
| Typical use | "Load profile and feed in parallel" | "Load 50 thumbnails, at most 4 at a time" | Connection handlers, long-lived listeners |

### Cleanup with `await` in `defer` (Swift 6.4)

Before Swift 6.4, `defer` blocks could not call async functions, so async cleanup (closing a connection, flushing a buffer, ending a remote session) had to be duplicated on every exit path or wrapped in a `do`/`catch` that rethrows. SE-0493 allows `await` inside `defer`. The cleanup runs on every exit, including cancellation and thrown errors. Combine it with `withTaskCancellationShield` when the cleanup itself calls APIs that check cancellation.

## Code examples

### Parallel screen loading with `async let`

```swift
struct HomeScreen: Sendable {
    let profile: Profile
    let feed: [Post]
    let banners: [Banner]
}

func loadHome(api: HomeAPI) async throws -> HomeScreen {
    async let profile = api.profile()
    async let feed = api.feed(page: 0)
    async let banners = api.banners()        // three children run in parallel

    // If profile() throws, feed and banners are cancelled and awaited
    // automatically when the error leaves this scope.
    return try await HomeScreen(profile: profile, feed: feed, banners: banners)
}
```

### Ordered results from a group

```swift
func thumbnails(for urls: [URL], loader: ImageLoader) async throws -> [UIImage] {
    try await withThrowingTaskGroup(of: (Int, UIImage).self) { group in
        for (index, url) in urls.enumerated() {
            group.addTask { (index, try await loader.image(for: url)) }
        }
        var images = [UIImage?](repeating: nil, count: urls.count)
        for try await (index, image) in group {
            images[index] = image          // place by index, not by arrival
        }
        return images.map { $0! }          // every slot is filled when the loop ends
    }
}
```

`UIImage` is `Sendable` in current SDKs, so it can be returned from a child. Returning the index with the value is the standard answer to "keep the original order".

### Limiting concurrency with a sliding window

```swift
func downloadAll<Item: Sendable, Output: Sendable>(
    _ items: [Item],
    maxConcurrent: Int,
    operation: @escaping @Sendable (Item) async throws -> Output
) async throws -> [Output] {
    precondition(maxConcurrent > 0)
    return try await withThrowingTaskGroup(of: (Int, Output).self) { group in
        var results = [Output?](repeating: nil, count: items.count)
        var nextIndex = 0

        // Fill the window.
        while nextIndex < min(maxConcurrent, items.count) {
            let index = nextIndex
            group.addTask { (index, try await operation(items[index])) }
            nextIndex += 1
        }
        // Each time one finishes, start the next.
        while let (index, output) = try await group.next() {
            results[index] = output
            if nextIndex < items.count {
                let index = nextIndex
                group.addTask { (index, try await operation(items[index])) }
                nextIndex += 1
            }
        }
        return results.map { $0! }
    }
}
```

At most `maxConcurrent` children exist at any time. Because the loop consumes results with `next()` and rethrows, the first failure cancels the rest of the window and no further items are started.

### Partial results instead of fail-fast

```swift
func loadDashboard(widgets: [WidgetID], api: DashboardAPI) async -> [WidgetID: Result<WidgetData, Error>] {
    await withTaskGroup(of: (WidgetID, Result<WidgetData, Error>).self) { group in
        for id in widgets {
            group.addTask {
                do { return (id, .success(try await api.data(for: id))) }
                catch { return (id, .failure(error)) }
            }
        }
        var results: [WidgetID: Result<WidgetData, Error>] = [:]
        for await (id, result) in group {
            results[id] = result
        }
        return results
    }
}
```

A non-throwing group whose children return `Result` is the idiom for "show what loaded, mark the rest as failed".

### A long-lived discarding group

```swift
/// Listens to several independent event streams for the lifetime of the app session.
func runSessionListeners(_ session: Session) async throws {
    try await withThrowingDiscardingTaskGroup { group in
        group.addTask { for await event in session.pushEvents { await session.handle(event) } }
        group.addTask { for await state in session.networkStates { await session.update(state) } }
        group.addTask {
            while true {
                try await Task.sleep(for: .seconds(300))
                try await session.refreshTokenIfNeeded()   // throwing cancels the others
            }
        }
    }
}
```

Cancelling the task that calls `runSessionListeners` (for example on logout) cancels all three listeners at once, and the function returns only after all of them have stopped.

### Task-local trace IDs across a request

```swift
import os

enum Trace {
    @TaskLocal static var id: String = "none"
}

struct APIClient: Sendable {
    let session: URLSession
    let logger = Logger(subsystem: "app", category: "network")

    func get(_ url: URL) async throws -> Data {
        var request = URLRequest(url: url)
        request.setValue(Trace.id, forHTTPHeaderField: "X-Trace-ID")
        logger.debug("GET \(url) trace=\(Trace.id, privacy: .public)")
        return try await session.data(for: request).0
    }
}

func openProduct(_ id: String, client: APIClient) async throws {
    try await Trace.$id.withValue(UUID().uuidString) {
        async let details = client.get(URL(string: "https://api.example.com/p/\(id)")!)
        async let reviews = client.get(URL(string: "https://api.example.com/p/\(id)/reviews")!)
        _ = try await (details, reviews)   // both children log the same trace ID
    }
}
```

### A timeout helper

```swift
struct TimeoutError: Error {}

func withTimeout<T: Sendable>(
    _ duration: Duration,
    operation: @escaping @Sendable () async throws -> T
) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await operation() }
        group.addTask {
            try await Task.sleep(for: duration)
            throw TimeoutError()
        }
        defer { group.cancelAll() }          // stop the loser
        guard let first = try await group.next() else {
            throw CancellationError()        // unreachable: the group had two children
        }
        return first
    }
}
```

The first child to finish wins: either a value, or `TimeoutError` from the sleeper. `cancelAll()` cancels the loser. If the operation ignores cancellation, `withTimeout` still waits for it before returning, because the group cannot end while a child runs.

### Async cleanup in `defer` (Swift 6.4)

```swift
func syncPhotos(_ uploader: Uploader) async throws {
    let session = try await uploader.openSession()
    defer { await session.close() }          // runs on success, error and cancellation
    try await withThrowingTaskGroup(of: Void.self) { group in
        for photo in try await uploader.pendingPhotos() {
            group.addTask { try await session.upload(photo) }
        }
        try await group.waitForAll()
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "An `async let` you never await is fire-and-forget." No. When the scope ends, the child is cancelled and then **awaited**. `async let _ = analytics.send(event)` at the end of a function cancels the send and makes the function wait for it to stop. For true fire-and-forget, use `Task {}` deliberately.

> [!TRAP]
> "`try await (a, b)` fails as soon as either fails." Tuple elements are awaited left to right. If `b` fails after 50 ms and `a` takes 10 seconds, you wait the full 10 seconds before the error is seen. When fail-fast matters, use a throwing task group and consume with `next()`.

> [!TRAP]
> "A throwing task group throws when a child throws." Only when you consume that child's result. A body that adds tasks and returns without calling `next()`, iterating, or calling `waitForAll()` silently discards every child error.

> [!WARNING]
> Children cannot mutate captured local variables: `var results = []; group.addTask { results.append(x) }` is an error in Swift 6 mode, because the child closures run concurrently and would share the variable (Swift 5 mode may accept it, and then it is a data race). Return values from children and collect them in the body, which runs in the parent task and can mutate locals freely.

> [!TRAP]
> "A timeout cancels the operation, so the function returns on time." Only if the operation cooperates. The group waits for every child, so a non-cancellable operation delays the timeout until it finishes. Make sure the wrapped work checks cancellation, or bridge it with `withTaskCancellationHandler`.

> [!WARNING]
> Adding thousands of children at once to a group creates thousands of task records and, for network work, thousands of simultaneous requests competing for the connection pool. Use a sliding window. For CPU work, a window around the number of cores is enough; more children just queue on the cooperative pool.

> [!TRAP]
> "Task-local values are available everywhere after `withValue`." Only inside the closure and in tasks created from it, and never in `Task.detached`. A value bound in one request is not visible to a callback that the system invokes later from a different task.

## Interview questions

### Q1. What is structured concurrency and what guarantees does it give?

Structured concurrency means concurrent work is organised as a tree of tasks whose lifetimes are tied to lexical scopes. A child task started inside a function must finish before that function returns. In Swift, `async let` and task groups create such child tasks.

The guarantees follow from that rule. No orphaned work: a scope cannot return while its children still run, so a closed screen's loading tasks do not keep writing state. Cancellation propagates: cancelling a parent cancels every descendant. Errors cannot be lost: an error from a child surfaces in the parent when consumed, and leaving the scope with an error cancels the remaining children. Context is inherited: priority and task-local values flow to children.

The trade-off is flexibility. Work that should outlive its caller (a download that continues while the user navigates away) needs an unstructured `Task {}` with an explicit owner, and that ownership has to be designed.

### Q2. Which Swift APIs create structured tasks and which create unstructured ones?

Structured (child) tasks: `async let`, and `addTask` on any of the task group variants (`withTaskGroup`, `withThrowingTaskGroup`, `withDiscardingTaskGroup`, `withThrowingDiscardingTaskGroup`). Also SwiftUI's `.task` modifier gives you a task whose lifetime is tied to the view, which behaves like structure from the view's point of view.

Unstructured tasks: `Task {}`, `Task.detached {}`, `Task.immediate {}` and `Task.immediateDetached {}`. They are new roots in the tree. `Task {}` inherits actor context, priority and task-locals but not cancellation, and nobody waits for it automatically.

A quick test in a code review: if you can remove the handle and the work would still be cancelled and awaited at the end of the scope, it is structured. If the work continues after the scope ends, it is unstructured and someone must own its handle.

### Q3. What exactly happens with `async let`? What if you never await it?

When the `async let` line executes, a child task starts immediately and runs its initialiser concurrently with the rest of the function. The variable is a promise: reading it requires `await` and suspends until the child finishes, returning its value or throwing its error.

If the scope ends without awaiting the variable, whether by an early `return`, a thrown error, or simply never reading it, the runtime **cancels** the child and then **awaits** it. The function does not return until the child has actually stopped; its result or error is discarded. So `async let` can never leak work, but an unawaited one costs you its run time, minus whatever it saves by checking cancellation.

`async let` is limited to a fixed number of children known at compile time, its variables cannot be captured by escaping closures or stored, and whatever the initialiser captures must be `Sendable` or not used by the parent while the child runs.

### Q4. What does this print?

```swift
func work(_ name: String, _ seconds: Double) async -> String {
    do {
        try await Task.sleep(for: .seconds(seconds))
        print("\(name) finished")
    } catch {
        print("\(name) cancelled")
    }
    return name
}

func run() async {
    async let a = work("A", 0.1)
    async let b = work("B", 2)
    print(await a)
    print("leaving")
}
```

`A finished`, `A`, `leaving`, `B cancelled`, and `run()` returns only after `B cancelled` prints. `a` is awaited and printed. `b` is never awaited, so when `run` reaches the end of its scope, the child for `b` is cancelled; its `Task.sleep` throws `CancellationError`, the catch prints `B cancelled`, and only then does `run` return. The total time is about 0.1 seconds, not 2, because the sleep honours cancellation. If `work` used a busy loop that ignored cancellation, `run` would take 2 seconds even though nobody uses `b`.

### Q5. Is `try await (first, second)` fail-fast?

No. `async let` values in a tuple are awaited left to right. If `second` throws quickly while `first` is slow, the parent is still suspended on `first`, so the error is not observed until `first` finishes. Then the error propagates, the scope ends, and nothing is left to cancel. If `first` is a 10-second request and `second` fails in 50 ms, the user waits 10 seconds for an error.

Two fixes. Order the awaits so the more likely failure or the cheaper call comes first, which only helps sometimes. Or use a throwing task group and consume with `next()`: the first error to complete is rethrown, and leaving the body cancels the remaining children.

```swift
try await withThrowingTaskGroup(of: Void.self) { group in
    group.addTask { try await validateCoupon() }
    group.addTask { try await reserveStock() }
    for try await _ in group {}    // throws on the first failure, cancels the other
}
```

Do not use `waitForAll()` here: it waits for every child to finish before it rethrows the first error.

### Q6. When do you use `async let` and when a task group?

`async let` when the number of operations is fixed and known while writing the code, especially when they return different types: profile, feed and settings for one screen. It is concise and the compiler checks every result is used or explicitly discarded.

A task group when the number is dynamic (one child per item in an array), when you need results as they complete, when you need to limit concurrency, when you need fail-fast or first-wins semantics, or when you need to cancel the remaining work explicitly with `cancelAll()`.

A discarding task group when children return nothing and the scope may run for a long time adding children, such as event listeners or per-connection handlers, so finished children are freed immediately.

If children of a group need different result types, wrap them in an enum (`case profile(Profile)`, `case feed([Post])`), but at that point `async let` is usually clearer.

### Q7. Task groups return results in completion order. How do you return them in input order?

Make each child return its input index along with its value, then place each result into a pre-sized array in the body:

```swift
try await withThrowingTaskGroup(of: (Int, Data).self) { group in
    for (i, url) in urls.enumerated() {
        group.addTask { (i, try await fetch(url)) }
    }
    var slots = [Data?](repeating: nil, count: urls.count)
    for try await (i, data) in group { slots[i] = data }
    return slots.compactMap { $0 }
}
```

The body runs in the parent task, so mutating `slots` there is safe; the children only return values. Alternatives are collecting into a dictionary keyed by ID, or sorting afterwards. Note what you should not do: append to a shared array from inside the children. That does not compile in Swift 6 mode because the child closures would share the variable, and in Swift 5 mode it can compile and be a data race.

### Q8. How do you limit the number of concurrent child tasks?

Use a sliding window: add the first N children, then each time `next()` returns a result, add one more child until the input is exhausted. The group never has more than N running children, and you still get fail-fast if you rethrow from `next()`.

Why it matters: unbounded fan-out creates thousands of task records and, for networking, thousands of requests queued behind URLSession's per-host connection limit, which wastes memory and starves other requests (including the ones for the visible screen). For CPU work, the cooperative pool already caps threads at the core count, but each child's memory (for example a decoded image) is held until consumed, so a window still bounds peak memory.

An alternative is an actor-based semaphore that suspends rather than blocks, useful when the limit must apply across many unrelated call sites (a global "max 4 image downloads" policy). For one call site, the sliding window is simpler and needs no shared state.

### Q9. How do errors propagate in `withThrowingTaskGroup`, and when are siblings cancelled?

A child's error is stored as its result. Nothing happens to the group until the body consumes that result through `next()`, `for try await`, or `waitForAll()`, which rethrows it in the body (`waitForAll()` only after every child has finished). If the body lets the error propagate (or throws any error of its own), the group cancels all remaining children, awaits them, and then rethrows from `withThrowingTaskGroup`. That is how siblings are cancelled.

If the body catches the error, the group continues and the siblings keep running; you can decide per error. If the body returns normally without consuming all results, the group implicitly awaits the remaining children and discards their results and errors.

`withThrowingDiscardingTaskGroup` behaves differently: any child error automatically cancels the group and becomes the group's error, because there is no `next()` to consume results.

### Q10. What do `cancelAll()` and `addTaskUnlessCancelled` do?

`cancelAll()` cancels every child currently in the group, and the group remembers that it is cancelled, so children added afterwards with `addTask` start already cancelled. It is how you implement "first result wins": take the first `next()` result, then `cancelAll()`.

`addTaskUnlessCancelled` checks whether the group, or the task running the group, is cancelled, and if so does not add the child, returning `false`. Use it in loops that add many children, so that once the parent is cancelled you stop creating work that would only start, check cancellation and exit. It is a small saving per child but significant for a loop over thousands of items.

Neither stops running code instantly. Children still have to observe cancellation, and the group still waits for them to finish before returning.

### Q11. What is a discarding task group and why does it exist?

`withDiscardingTaskGroup` and `withThrowingDiscardingTaskGroup` (Swift 5.9, iOS 17+) are groups whose children return `Void` and whose results are dropped as soon as each child completes. There is no `next()` or iteration.

They exist because a normal group keeps each completed child's record until someone consumes it. A long-lived scope that keeps adding children, such as a server accepting connections or an app coordinator listening to many streams for the session's lifetime, would grow without bound unless the body constantly drained results, which is awkward when the body is busy adding new children.

In the throwing variant, the first child error cancels all other children and is rethrown, which gives "if any listener fails, tear down the whole session" semantics. On iOS, typical uses are session-scoped listeners (push events, network state, token refresh) started at login and cancelled at logout by cancelling the one parent task.

### Q12. What are task-local values and when would you use them?

A task-local is a `static` property marked `@TaskLocal`, bound with `$value.withValue(x) { ... }` for the duration of the closure. Everything the closure calls, including child tasks and `Task {}` created inside it, reads the bound value; `Task.detached` does not. Bindings nest and are restored when the closure exits, so they behave like dynamically scoped variables.

Good uses are cross-cutting context that would otherwise be threaded through every function: a trace or request ID for logs and HTTP headers, a logging subsystem, a feature-flag override in tests, or a test clock. Swift Testing and many server frameworks use task-locals internally for exactly this.

They are a poor fit for dependencies or app state: they hide data flow, they are invisible in function signatures, and they disappear across boundaries that start new roots in another context, such as a system callback. Reading walks a linked list of bindings, which is fast but not free in tight loops.

### Q13. How do you implement a timeout for an async operation, and what is the catch?

Race the operation against a sleep in a throwing task group: add both as children, take the first result from `next()`, and `cancelAll()`. If the sleeper finishes first, it throws a `TimeoutError`, which propagates and cancels the operation.

The catch is that the group cannot finish until every child finishes. If the operation does not respond to cancellation (a synchronous CPU loop, or a bridged callback API with no cancellation handler), the timeout error is produced on time, but `withTimeout` only returns once the operation completes anyway. So timeouts require cancellation-aware work, and callback bridges must use `withTaskCancellationHandler` to cancel the underlying operation.

Two more details: the operation closure must be `@Sendable` because it runs in a child task, and for network calls also set URLSession's own limits: `timeoutInterval` is an idle timeout that restarts whenever data arrives, and `timeoutIntervalForResource` caps the whole transfer. A standard `withDeadline` function has been accepted (SE-0526) but is not in Swift 6.4, so production code still uses the race pattern.

### Q14. Why can't a child task append to a local array declared outside the group?

Because child tasks may run concurrently on different threads, so capturing a mutable local variable by reference would allow a data race. In Swift 6 mode the compiler rejects it: `addTask` takes a `sending` closure, and the error says that passing the closure "risks causing data races" because it captures a mutable `var`. (With a `@Sendable` closure the message is "mutation of captured var in concurrently-executing code".)

The design intent is that children produce values and the parent aggregates them. The group body runs in the parent task, one statement at a time, so it can mutate local variables safely while iterating over results. This also makes the data flow explicit: each child's output is a return value you can test, not a side effect on shared state.

If children genuinely need shared state (a cache all of them read and update), that state should be an actor or a `Mutex`-protected class passed into the children, not a captured local.

### Q15. How did you clean up async resources before Swift 6.4, and what changes with `await` in `defer`?

Before Swift 6.4, `defer` could not contain `await`. Async cleanup had to be written on every exit path, usually as a `do`/`catch` that called the cleanup and rethrew, plus another call after the success path. It was easy to miss a path, especially early returns and cancellation. Some code launched an unstructured `Task { await resource.close() }` from a synchronous `defer`, which breaks structure: the function returns before the cleanup has run, and the task does not inherit cancellation handling.

Swift 6.4 (SE-0493) allows `await` in `defer`, so `defer { await connection.close() }` runs on every exit, in order, before the function returns, preserving structured guarantees. Since cleanup often runs after cancellation, and cleanup APIs may check cancellation themselves, combine it with `withTaskCancellationShield` when the cleanup must complete.

### Q16. Design the loading of a dashboard with six independent widgets, each from a different service, where some may fail or be slow.

Requirements first: show the screen quickly, show each widget as soon as its data arrives, tolerate partial failure, do not waste work after the user leaves.

Structure: one task tied to the screen (SwiftUI `.task`, or a stored handle in a UIKit view model). Inside, a non-throwing task group with one child per widget. Each child wraps its call with a per-widget timeout and returns `(WidgetID, Result<Data, Error>)`. The body iterates the group and publishes each result to the main-actor view model as it arrives, so widgets render progressively rather than all at the end.

Details that make it senior: give secondary widgets lower priority with `addTask(priority: .utility)`; bind a trace ID as a task-local so the six requests are correlated in logs; cap fan-out if widgets themselves fan out; cache last good data so a failed widget shows stale content with a retry affordance instead of an error; and rely on structure for teardown: leaving the screen cancels the root task, which cancels every widget request.

> [!SENIOR]
> The interview signal here is choosing per-child `Result` over fail-fast, explaining why awaiting six `async let` values together would make the whole screen wait for the slowest widget, and tying the task's lifetime to the view. Mention how you would measure it: a signpost per widget and a "time to first widget" metric.

## Problem solving

### Problem 1: First successful mirror wins

Given several mirror URLs for the same file, download from all at once, return the first successful result, cancel the others, and throw only if every mirror fails.

#### Solution

```swift
struct AllMirrorsFailed: Error {
    let errors: [Error]
}

func fetchFromFastestMirror(_ mirrors: [URL], session: URLSession = .shared) async throws -> Data {
    try await withThrowingTaskGroup(of: Data.self) { group in
        for url in mirrors {
            group.addTask {
                let (data, response) = try await session.data(from: url)
                // A 404 or 500 does not throw: treat it as a failure, not as the winner.
                guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                    throw URLError(.badServerResponse)
                }
                return data
            }
        }
        var errors: [Error] = []
        while !group.isEmpty {
            do {
                if let data = try await group.next() {
                    group.cancelAll()            // first success: stop the rest
                    return data
                }
            } catch {
                errors.append(error)             // one mirror failed: keep waiting
            }
        }
        throw AllMirrorsFailed(errors: errors)
    }
}
```

Catching inside the loop is what turns the default fail-fast behaviour into "first success wins". `cancelAll()` makes URLSession cancel the remaining requests, and the group awaits them before returning, which is quick because URLSession honours cancellation.

### Problem 2: Bounded concurrent processing with progress

Process 500 photos with at most 3 concurrent uploads. Report progress to a main-actor view model after each completion. Stop everything if any upload fails with an authentication error, but skip and record other failures.

#### Solution

```swift
enum UploadFailure: Error { case unauthorized, other(Error) }

@MainActor
protocol UploadProgressSink: AnyObject, Sendable {
    func didComplete(_ count: Int, of total: Int)
    func didSkip(_ photo: Photo.ID, error: Error)
}

func uploadAll(_ photos: [Photo], uploader: Uploader, progress: UploadProgressSink) async throws {
    try await withThrowingTaskGroup(of: Result<Photo.ID, UploadFailure>.self) { group in
        var next = 0
        var completed = 0

        func addNext() {
            guard next < photos.count else { return }
            let photo = photos[next]
            next += 1
            group.addTask {
                do {
                    try await uploader.upload(photo)
                    return .success(photo.id)
                } catch UploaderError.unauthorized {
                    return .failure(.unauthorized)
                } catch {
                    return .failure(.other(error))
                }
            }
        }

        for _ in 0..<3 { addNext() }

        while let result = try await group.next() {
            completed += 1
            switch result {
            case .success:
                break
            case .failure(.unauthorized):
                throw UploadFailure.unauthorized      // leaves the body: siblings cancelled
            case .failure(.other(let error)):
                await progress.didSkip(photos[completed - 1].id, error: error)
            }
            await progress.didComplete(completed, of: photos.count)
            addNext()
        }
    }
}
```

The `didSkip` call above reports the wrong photo, because completions arrive out of order. That is the deliberate bug in this problem: fix it by carrying the ID in both cases, for example returning `(Photo.ID, Result<Void, UploadFailure>)`, and reporting that ID. This is exactly the "completion order is not input order" trap from Q7, and interviewers often plant it.

Corrected core:

```swift
group.addTask {
    do {
        try await uploader.upload(photo)
        return (photo.id, .success(()))
    } catch UploaderError.unauthorized {
        return (photo.id, .failure(.unauthorized))
    } catch {
        return (photo.id, .failure(.other(error)))
    }
}
// ...
while let (id, result) = try await group.next() {
    try Task.checkCancellation()     // screen gone: stop instead of "skipping" the rest
    completed += 1
    if case .failure(let failure) = result {
        if case .unauthorized = failure { throw failure }
        await progress.didSkip(id, error: failure)
    }
    await progress.didComplete(completed, of: photos.count)
    addNext()
}
```

The local function `addNext` mutates `next` and calls `group.addTask`; it runs in the body (the parent task), so that is allowed. `Photo` and `Uploader` must be `Sendable` to be used in children.

### Problem 3: Spot the bugs

```swift
func refreshAll(_ accounts: [Account]) async {
    var failures = 0
    await withTaskGroup(of: Void.self) { group in
        for account in accounts {
            group.addTask {
                do { try await account.refresh() }
                catch { failures += 1 }
            }
        }
    }
    async let _ = Analytics.log("refresh_done", failures: failures)
    print("done with \(failures) failures")
}
```

#### Solution

1. `failures += 1` inside a child mutates a captured `var` from concurrently executing code. Swift 6 rejects it; before Swift 6 it was a data race that lost counts. Return a value from each child (`Bool` for success) and count in the body.
2. `async let _ = Analytics.log(...)` is not fire-and-forget: at the end of the scope it is cancelled and awaited, so the log is likely cancelled and the function waits for it. Call `await Analytics.log(...)` directly, or create a deliberate `Task {}` if it must outlive the function.
3. Minor: with many accounts, consider a sliding window so you do not refresh hundreds of accounts at once.

```swift
func refreshAll(_ accounts: [Account]) async {
    let failures = await withTaskGroup(of: Bool.self) { group in
        for account in accounts {
            group.addTask {
                do { try await account.refresh(); return true }
                catch { return false }
            }
        }
        var failed = 0
        for await succeeded in group where !succeeded { failed += 1 }
        return failed
    }
    await Analytics.log("refresh_done", failures: failures)
    print("done with \(failures) failures")
}
```

## Recap

- Structured concurrency: child tasks cannot outlive their scope; cancellation, priority and task-locals flow down the tree; errors cannot be lost.
- `async let` starts a child immediately; an unawaited `async let` is cancelled and awaited at scope exit, never fire-and-forget.
- `try await (a, b)` awaits left to right and is not fail-fast; use a throwing group with `next()` when the first error should win.
- Task groups return results in completion order; return an index with each value to restore input order.
- A throwing group cancels remaining children only when an error leaves the body; unconsumed child errors are discarded.
- Limit concurrency with a sliding window; children produce values and the body aggregates them.
- Discarding groups free finished children immediately and auto-cancel on the first error: use them for long-lived listeners.
- `@TaskLocal` values flow to children and `Task {}`, not to `Task.detached`; use them for trace IDs and test context.
- Timeouts race the operation against a sleep in a group and only work for cancellation-aware work; `withDeadline` (SE-0526) is accepted but not in Swift 6.4. Swift 6.4 allows `await` in `defer` for async cleanup.
