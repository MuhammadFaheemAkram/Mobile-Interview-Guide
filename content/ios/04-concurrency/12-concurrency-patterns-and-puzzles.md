---
title: Concurrency Patterns & Puzzles
summary: The patterns interviewers ask you to write live (debounce, throttle, single-flight token refresh, de-duplication, retry, timeout, bounded parallelism, producer and consumer, cancellable loading, polling) and the output-order puzzles that test GCD and Swift concurrency semantics.
level: senior
tags: [swift, concurrency, patterns, puzzles, live-coding, gcd, actors, cancellation]
checked: 2026-12-23
---

## Overview

Senior iOS interviews usually include one of two exercises: "write this concurrency pattern in front of me" or "tell me what this code prints". Both test the same knowledge from different sides: what runs where, what is guaranteed to be ordered, how cancellation travels, and where state can change underneath you.

This topic is a workbook. The first half recaps the ordering rules that decide every puzzle, followed by 16 output-order puzzles as interview questions. The second half has ten patterns as problems, each with complete Swift 6 code and the follow-up questions interviewers ask once your first version works.

| Problem in the app | Pattern |
| --- | --- |
| Search field fires a request per keystroke | Debounce with task cancellation |
| Scroll or tap events flood analytics or the server | Throttle |
| Ten requests hit 401 at once | Single-flight token refresh in an actor |
| Three screens request the same profile | Request de-duplication |
| Flaky mobile network | Retry with exponential backoff and jitter |
| A call may hang forever | Timeout with a task group |
| 200 images to download | Bounded parallelism with a sliding window |
| Events produced on many threads, uploaded in batches | Producer and consumer with `AsyncStream` |
| Screen loads data, user leaves or changes selection | Cancellable view model loading |
| Order status on a tracking screen | Periodic polling with backoff |

## How it works under the hood

### Ordering rules that decide most puzzles

| Situation | What is guaranteed |
| --- | --- |
| Blocks on one serial queue (including `main`) | FIFO, one at a time |
| Blocks on a concurrent queue | Nothing about relative order |
| `queue.sync` | The block finishes before `sync` returns; on a serial queue it runs after everything already queued |
| `sync` onto the serial queue you are already on | Deadlock; libdispatch usually detects it and traps |
| `Task { }` created on the main actor | Inherits the actor; cannot start until the current job suspends or returns. In an `actor` type the same holds only if the closure uses `self`; otherwise the task runs on the concurrent pool |
| Two `Task { }` from nonisolated code | Run on the concurrent pool, no relative order |
| Calls into one actor from different tasks | One at a time, but no FIFO guarantee |
| An actor method suspended at `await` | Other calls may run on the actor (reentrancy) |
| `async let` | Child starts immediately; you see results in the order you `await` them |
| `async let` never awaited | Cancelled and implicitly awaited at scope exit |
| Task group results | Completion order, not submission order |
| Child task created inside a cancelled task | Starts already cancelled |
| Unstructured `Task { }` inside a task | Inherits actor, priority and task-locals, **not** cancellation |
| `Task.detached` | Inherits nothing |
| `Task.yield()` | A hint: lets other queued jobs run, no promise which |

### Cancellation is a flag, not a signal

Cancelling a task sets a flag on it and on its child tasks, then runs any cancellation handlers registered with `withTaskCancellationHandler`. Nothing is interrupted. The task stops only when code checks: `Task.isCancelled`, `try Task.checkCancellation()`, or an API that checks for you (`Task.sleep`, `URLSession` async methods, `AsyncStream` iteration, task groups). That is why every pattern below decides explicitly what to do when cancelled, and why a pattern built on a non-cooperative operation (a timeout around a blocking call) cannot work.

```mermaid
flowchart TD
  A["task.cancel"] --> B["Set isCancelled on task"]
  B --> C["Propagate to child tasks: async let and task groups"]
  B --> D["Run withTaskCancellationHandler handlers now"]
  C --> E["Code continues until it checks"]
  D --> E
  E --> F{"Checks?"}
  F -- "Task.sleep, URLSession, checkCancellation" --> G["Throws CancellationError, or URLError.cancelled from URLSession"]
  F -- "Task.isCancelled" --> H["Your code decides"]
  F -- "Never checks" --> I["Runs to completion"]
```

### Unstructured tasks you keep a handle to

Most UI patterns are built from one move: keep a `Task` handle in a property, cancel it before starting the next one, and ignore the result of a cancelled task. Debounce, cancellable loading and "latest wins" search are all variations. A stored task must be cancelled when its owner goes away (`viewDidDisappear`, `onDisappear`, or simply SwiftUI's `.task` modifier, which does it for you).

### Time is a dependency

Every time-based pattern (debounce, throttle, retry, timeout, polling) should take a `Clock` instead of calling `Task.sleep` directly. `any Clock<Duration>` in production is `ContinuousClock()`; in tests it is a controllable clock that you advance manually, so a 300 ms debounce test runs in microseconds and never flakes. `ContinuousClock` keeps counting while the device sleeps; `SuspendingClock` does not, which matters for timeouts measured across app suspension.

## Code examples

### The cancellation toolkit

```swift
func process(_ items: [Item]) async throws -> [Output] {
    var outputs: [Output] = []
    for item in items {
        try Task.checkCancellation()      // throw: the caller handles CancellationError
        outputs.append(transform(item))
        if outputs.count.isMultiple(of: 100) {
            await Task.yield()            // long CPU loop: give other work a turn
        }
    }
    return outputs
}

func pollUntilCancelled() async {
    while !Task.isCancelled {             // check: decide yourself, here exit quietly
        await refresh()
        try? await Task.sleep(for: .seconds(5))
    }
}

struct Item: Sendable {}
struct Output: Sendable {}
func transform(_ item: Item) -> Output { Output() }
func refresh() async {}
```

### Swift 6.2 helpers you may mention

```swift
@MainActor
func startWork() {
    // Starts synchronously on the current actor until its first suspension (SE-0472).
    Task.immediate {
        showSpinner()
        await loadData()
    }
    // Names show up in the debugger and Instruments (SE-0469).
    Task(name: "Prefetch thumbnails") {
        await prefetch()
    }
}

@MainActor func showSpinner() {}
func loadData() async {}
func prefetch() async {}
```

`Task.immediate` needs the Swift 6.2 runtime (iOS 26). Use it when the first synchronous part of the task must happen now, for example showing a spinner before the next frame.

## Pitfalls and interview traps

> [!TRAP]
> `while true { try? await Task.sleep(for: .seconds(5)); await poll() }` never stops. After cancellation `Task.sleep` throws immediately, `try?` swallows it, and the loop spins with no delay at full CPU. Either check `Task.isCancelled` in the loop condition or let the error propagate.

> [!TRAP]
> "The old request was cancelled, so its result cannot arrive." Cancellation is cooperative. A function that does not check (or a network layer that finishes before noticing) still returns a value. Always check `Task.isCancelled` before writing the result to state, or the stale response overwrites the newer one.

> [!WARNING]
> A timeout built with a task group only returns when **all** children finish. If the operation ignores cancellation, the timeout throws late or never. Timeouts protect only cooperative work, such as `URLSession` calls; a blocking legacy call needs its own cancellation mechanism.

> [!TRAP]
> "Awaiting the shared task's value cancels it when I am cancelled." Awaiting `task.value` of an unstructured task does not forward your cancellation. In single-flight patterns that is the desired behaviour for other waiters, but it means you must handle "everyone left" yourself if the work is expensive.

> [!WARNING]
> In an actor, register the in-flight work **before** the first `await`. Checking a dictionary, awaiting, then inserting lets a reentrant call for the same key start a duplicate request.

> [!TRAP]
> "Retry everything three times." Retrying a non-idempotent `POST` without an idempotency key can charge a card twice; retrying a 400 wastes battery and hides bugs; retrying while cancelled keeps a screen's work alive after the user left. Retry only transient errors, only idempotent requests, and never after cancellation.

## Interview questions

### Q1. What does this print?

```swift
let queue = DispatchQueue(label: "serial")
print("1")
queue.async { print("2") }
queue.sync { print("3") }
print("4")
```

`1 2 3 4`, always.

The queue is serial, so blocks run one at a time in FIFO order. Block `2` is enqueued first. `sync` enqueues block `3` behind it and blocks the calling thread until `3` has run, which means `2` must run first. Only then does `sync` return and `4` print.

The follow-up is usually "what if the queue were concurrent?" Then `2` and `3` may run in either order or at the same time, but `3` still prints before `4`, because `sync` always waits for its own block.

### Q2. What does this print?

```swift
let queue = DispatchQueue(label: "concurrent", attributes: .concurrent)
queue.async { print("A") }
queue.sync { print("B") }
print("C")
```

Guaranteed: `B` before `C`. `A` can appear anywhere: before `B`, between `B` and `C`, or after `C`.

On a concurrent queue, blocks start in FIFO order but run in parallel, so `A` and `B` race. `sync` blocks the caller only until `B` finishes; it does not wait for `A`. In practice you often see `B C A` or `A B C`, and both are correct answers to give as possibilities. (libdispatch may even run `B` directly on the calling thread, an optimisation that changes nothing about the guarantees.)

If you wanted `B` to wait for `A`, you would submit `B` with `flags: .barrier`, which waits for all earlier blocks on that concurrent queue.

### Q3. What happens here?

```swift
let queue = DispatchQueue(label: "serial")
queue.async {
    print("A")
    queue.sync { print("B") }
    print("C")
}
```

It prints `A`, then deadlocks. The outer block occupies the serial queue. `queue.sync` enqueues `B` and waits for it, but `B` cannot start until the outer block finishes, which is waiting for `B`. libdispatch detects `sync` onto the queue the current thread already owns and usually traps with a crash in `__DISPATCH_WAIT_FOR_QUEUE__` rather than hanging silently.

The same bug in its most famous form is `DispatchQueue.main.sync { }` called from the main thread. Fixes: use `async` for the inner call, or structure the code so it never re-enters the queue (`dispatchPrecondition(condition: .notOnQueue(queue))` documents and enforces that). With a concurrent queue the code would print `A B C`, because the inner block can run alongside the outer one.

### Q4. What does this print when run on the main thread?

```swift
print("1")
DispatchQueue.main.async { print("2") }
DispatchQueue.global().sync { print("3") }
DispatchQueue.main.async { print("4") }
print("5")
```

`1 3 5 2 4`.

`1` prints synchronously. Block `2` is queued on the main queue, which cannot run it until the current main-thread work returns to the run loop. `global().sync` runs `3` and waits for it, so it prints immediately (and often on the calling thread). Block `4` is queued behind `2`. `5` prints synchronously. When the current code finishes and the run loop turns, the main queue drains `2` then `4` in FIFO order.

The lesson: `main.async` from the main thread means "later, after the current work", not "now".

### Q5. In `viewDidLoad`, what does this print?

```swift
override func viewDidLoad() {
    super.viewDidLoad()
    print("1")
    DispatchQueue.main.async { print("2") }
    Task { print("3") }
    print("4")
}
```

`1 4 2 3` in practice.

`UIViewController` is `@MainActor`, so `Task { }` inherits the main actor. Neither block `2` nor task `3` can run until `viewDidLoad` returns, so `1` and `4` print first. Both are then scheduled on the main thread; the main actor's executor submits jobs to the main dispatch queue, so in current runtimes they run in submission order. That `2` precedes `3` is an implementation detail rather than a documented promise; the guarantee is only that both come after `4`.

With Swift 6.2's `Task.immediate { print("3") }` (iOS 26), the output becomes `1 3 4 2`: an immediate task starts synchronously on the current actor and runs until its first suspension point.

### Q6. What does this print?

```swift
@MainActor
func demo() async {
    print("1")
    Task { print("2") }
    for i in 0..<5_000_000 { _ = i }  // long synchronous work
    print("3")
    await Task.yield()
    print("4")
}
```

`1 3 2 4`, with `1 3` guaranteed first.

The task inherits the main actor, and an actor runs one job at a time. However long the loop takes, `2` cannot print until `demo` gives up the main actor, which happens at the first suspension point, `await Task.yield()`. At that point the task's job is already queued, so it runs, then `demo` resumes and prints `4`. `Task.yield` is a scheduling hint, so the position of `2` relative to `4` is the expected behaviour rather than a contract, but `2` can never come before `3`.

This is also why "wrap it in `Task` to move it off the main thread" fails: the long loop here blocks the UI regardless of the task.

### Q7. What does this print?

```swift
nonisolated func demo() {
    Task { print("A") }
    Task { print("B") }
    print("C")
}
```

Any order. `A`, `B` and `C` can appear in all six permutations.

`demo` is synchronous and nonisolated, so the tasks inherit no actor: they are scheduled on the global concurrent executor and may start on other threads immediately, in parallel with each other and with the rest of `demo`. Nothing orders `A` relative to `B`, and nothing stops either from printing before `C`.

Compare with Q5 and Q6: on the main actor, a new task cannot start before the current job yields. Off any actor, it can. If the order matters, do the work in one task sequentially, or send events through a single `AsyncStream` consumer.

### Q8. What does this print?

```swift
actor BankAccount {
    var balance = 100

    func withdraw(_ amount: Int) async -> Bool {
        guard balance >= amount else { return false }
        await logAudit(amount)          // suspension point
        balance -= amount
        return true
    }

    private func logAudit(_ amount: Int) async {
        try? await Task.sleep(for: .milliseconds(10))
    }
}

let account = BankAccount()
async let first = account.withdraw(80)
async let second = account.withdraw(80)
print(await first, await second, await account.balance)
```

Almost always `true true -60`.

The first call passes the guard and suspends in `logAudit`. Suspension releases the actor, so the second call runs, sees a balance of 100, passes the guard and suspends too. Both resume and subtract: 100 minus 160 is -60. Actors prevent data races (two threads writing `balance` at once), not logical races across `await`. This is **actor reentrancy**.

Fixes: perform the state change before any suspension (`balance -= amount` immediately after the guard, then log, and roll back on failure), re-check the invariant after the `await`, or record a pending withdrawal before awaiting so other calls see it.

### Q9. Two tasks call the same actor. In what order do the lines land?

```swift
actor Journal {
    private(set) var lines: [String] = []
    func append(_ line: String) { lines.append(line) }
}

let journal = Journal()
Task { await journal.append("A") }
Task { await journal.append("B") }
```

Not guaranteed. The actor guarantees the two calls do not run at the same time, but not which one runs first. Each task first has to start, then hop to the actor; from a nonisolated context the tasks start in parallel, so either can arrive first. Even from the main actor, where the first task usually gets there first, actors schedule by priority and make no FIFO promise across tasks.

If order matters, establish it in one place: perform the appends sequentially in one task, or send the lines into an `AsyncStream` consumed by a single task that appends them. "Actors are serial queues" is the misconception this puzzle targets.

### Q10. What does this print?

```swift
func value(_ name: String, after milliseconds: Int) async -> String {
    try? await Task.sleep(for: .milliseconds(milliseconds))
    print("finished \(name)")
    return name
}

func run() async {
    async let a = value("a", after: 300)
    async let b = value("b", after: 100)
    print("started")
    print(await a)
    print(await b)
}
```

`started`, `finished b`, `finished a`, `a`, `b`.

`async let` starts each child task immediately and concurrently; the parent continues without waiting, so `started` prints first. `b` finishes after about 100 ms and prints `finished b`; `a` finishes after about 300 ms. The parent awaits `a` first, so it prints `a` at the 300 ms mark, then `b`, whose result has been ready for a while.

The common wrong answer is that `a` runs to completion before `b` starts, which would be true of `let a = await value(...)` written on two lines. That sequential form takes 400 ms; the `async let` form takes 300 ms.

### Q11. What does this print?

```swift
func work(_ name: String) async -> String {
    do {
        try await Task.sleep(for: .seconds(1))
        print("\(name) done")
    } catch {
        print("\(name) cancelled")
    }
    return name
}

func run() async {
    async let x = work("x")
    print("leaving")
}
```

`leaving`, then `x cancelled`, and `run()` returns only after that.

An `async let` that is never awaited is implicitly cancelled when its scope ends, and then implicitly awaited: structured concurrency does not allow a child to outlive its parent's scope. `Task.sleep` notices the cancellation and throws, so the catch block runs. The compiler warns that `x` is never used, which is a hint that this is usually a bug.

The practical lesson is that `async let` is not "fire and forget". Work that must continue after the function returns needs an unstructured `Task` or a longer-lived owner.

### Q12. What does this print?

```swift
@MainActor
func demo() async {
    let task = Task {
        print("start, cancelled: \(Task.isCancelled)")
        do {
            try await Task.sleep(for: .seconds(1))
            print("slept")
        } catch {
            print("sleep threw \(error)")
        }
        print("end")
    }
    task.cancel()
    await task.value
}
```

`start, cancelled: true`, `sleep threw CancellationError()`, `end`.

The task inherits the main actor, so its body cannot begin until `demo` suspends at `await task.value`. By then `cancel()` has already run. The body still starts: cancellation never prevents a task from running, it only sets a flag. `Task.sleep` checks the flag and throws `CancellationError` immediately instead of sleeping for a second. The catch block handles it and the task continues to `end`, because a caught cancellation error is just an error.

Follow-up: if the body were `try await Task.sleep(...)` without the `do`/`catch`, the task would finish with the error and `await task.value` would need `try`.

### Q13. What does this print?

```swift
func report(_ label: String) async {
    try? await Task.sleep(for: .milliseconds(50))
    print("\(label): \(Task.isCancelled)")
}

@MainActor
func demo() async {
    let parent = Task {
        Task { await report("unstructured") }
        async let child: Void = report("async let")
        await child
    }
    parent.cancel()
    await parent.value
}
```

`async let: true` first, then about 50 ms later `unstructured: false`.

When `parent` starts it is already cancelled (see Q12). A child created with `async let` inside a cancelled task starts cancelled, so its `Task.sleep` throws immediately and it prints `true` right away. The inner `Task { }` is unstructured: it inherits the actor, priority and task-local values, but **not** cancellation. It sleeps the full 50 ms and prints `false`, possibly after `demo` has already returned, because nothing waits for it.

This is the core difference interviewers want: structured children are bound to their parent's lifetime and cancellation; unstructured tasks are independent and must be cancelled through their own handle.

### Q14. What does this print?

```swift
let result = await withTaskGroup(of: Int.self) { group in
    for delay in [3, 1, 2] {
        group.addTask {
            try? await Task.sleep(for: .milliseconds(delay * 100))
            return delay
        }
    }
    var collected: [Int] = []
    for await value in group { collected.append(value) }
    return collected
}
print(result)
```

`[1, 2, 3]`.

A task group yields child results in **completion** order, not submission order. The child with a 100 ms delay finishes first, then 200 ms, then 300 ms. If you need submission order, return the index with each result (`(index, value)`) and place results into a preallocated array, or sort at the end.

A follow-up: what if one child throws in a `withThrowingTaskGroup` iterated with `for try await`? The error is rethrown from the loop when that child's result is reached, the group cancels the remaining children as the scope exits, and the scope still waits for them to finish before rethrowing.

### Q15. How long until the error surfaces?

```swift
func failAfter(_ milliseconds: Int) async throws -> Int {
    try await Task.sleep(for: .milliseconds(milliseconds))
    throw URLError(.timedOut)
}

func succeedAfter(_ milliseconds: Int) async throws -> Int {
    try await Task.sleep(for: .milliseconds(milliseconds))
    return 1
}

func run() async throws {
    async let a = failAfter(100)
    async let b = succeedAfter(1_000)
    let second = try await b
    let first = try await a
    print(first + second)
}
```

About one second. Nothing prints, and `run` throws `URLError(.timedOut)` after `b` completes.

`a` fails at 100 ms, but `async let` errors are only observed when you `await` that binding. The code awaits `b` first, which succeeds after one second, then awaits `a` and gets the stored error. The failing child does not cancel its sibling on its own.

With `withThrowingTaskGroup` and `group.next()`, the error would surface at about 100 ms as the first completed result, and leaving the scope would cancel `b`. So when one failure should abort the rest quickly, use a task group, or at least await the bindings most likely to fail first.

### Q16. What happens when this runs on the main thread?

```swift
@MainActor
func freeze() {
    let semaphore = DispatchSemaphore(value: 0)
    Task {
        print("inside task")
        semaphore.signal()
    }
    semaphore.wait()
    print("after wait")
}
```

Nothing prints, and the main thread hangs forever. During launch the watchdog terminates the app; later, the UI freezes.

The task inherits the main actor, so it can only run on the main thread after `freeze` returns. `freeze` will not return until the semaphore is signalled, and only the task signals it. Classic deadlock.

Changing it to `Task.detached` would print `inside task` and `after wait`, because the detached task runs on the concurrent pool. But that is still wrong: it blocks the main thread while waiting, and the same pattern inside async code can exhaust the cooperative pool. The real fix is to make the caller async and `await` the work, with no semaphore at all.

## Problem solving

### Problem 1: Debounced search with task cancellation

Write a view model for a search screen. Typing should trigger a search only after the user pauses for 300 ms, an older request must never overwrite a newer result, and leaving the screen must cancel the work. Make it testable without real waiting.

#### Solution

```swift
import Foundation
import Observation

struct SearchClient: Sendable {
    var search: @Sendable (String) async throws -> [String]
}

@MainActor @Observable
final class SearchViewModel {
    private(set) var results: [String] = []
    private(set) var isLoading = false
    private(set) var errorMessage: String?

    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private let client: SearchClient
    @ObservationIgnored private let clock: any Clock<Duration>
    @ObservationIgnored private let delay: Duration

    init(
        client: SearchClient,
        clock: any Clock<Duration> = ContinuousClock(),
        delay: Duration = .milliseconds(300)
    ) {
        self.client = client
        self.clock = clock
        self.delay = delay
    }

    func queryChanged(_ text: String) {
        searchTask?.cancel()  // the previous pause or request is now stale
        let query = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard query.count >= 2 else {
            results = []
            errorMessage = nil
            isLoading = false
            return
        }
        searchTask = Task {
            do {
                try await clock.sleep(for: delay)       // throws if superseded during the pause
                isLoading = true
                let found = try await client.search(query) // URLSession also observes cancellation
                guard !Task.isCancelled else { return }  // a newer query owns the UI now
                results = found
                errorMessage = nil
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                errorMessage = error.localizedDescription
            }
            isLoading = false
        }
    }

    func cancel() {
        searchTask?.cancel()
        searchTask = nil
        isLoading = false
    }
}
```

The task handle is the whole pattern: each keystroke cancels the previous task, whether it is still in the 300 ms pause (the sleep throws) or already waiting for the server (the request is cancelled, and even if it returns, the `isCancelled` check discards it). Call `cancel()` from `onDisappear` or `viewDidDisappear`.

In SwiftUI there is an even shorter version, because `.task(id:)` cancels and restarts for you:

```swift
.task(id: query) {
    do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
    await model.search(query)
}
```

For tests, inject a manually advanced clock (an open-source test clock or your own) and assert that typing "s", "sw", "swi" within the window calls the client once with "swi". Follow-ups to expect: why not `DispatchWorkItem` (works, but cancellation does not reach the network request), and debounce versus throttle (debounce waits for silence, throttle limits the rate during continuous input).

### Problem 2: Throttle

Analytics should record at most one "feed scrolled" event per second while the user scrolls, and the last event of a burst must not be lost. Implement a reusable throttler.

#### Solution

```swift
@MainActor
final class Throttler {
    private let interval: Duration
    private let clock = ContinuousClock()
    private var lastFire: ContinuousClock.Instant?
    private var pending: (@MainActor () -> Void)?
    private var trailingTask: Task<Void, Never>?

    init(interval: Duration) {
        self.interval = interval
    }

    func submit(_ action: @escaping @MainActor () -> Void) {
        guard let lastFire, clock.now < lastFire.advanced(by: interval) else {
            cancel()                       // drop an older trailing call that has not run yet
            fire(action)                   // leading edge: run immediately
            return
        }
        pending = action                   // inside the window: keep only the latest
        guard trailingTask == nil else { return }
        let fireAt = lastFire.advanced(by: interval)
        trailingTask = Task { [weak self] in
            try? await Task.sleep(until: fireAt, clock: .continuous)
            guard let self, !Task.isCancelled else { return }
            self.trailingTask = nil
            if let action = self.pending {
                self.pending = nil
                self.fire(action)          // trailing edge: the last call of the burst
            }
        }
    }

    func cancel() {
        trailingTask?.cancel()
        trailingTask = nil
        pending = nil
    }

    private func fire(_ action: @MainActor () -> Void) {
        lastFire = clock.now
        action()
    }
}

// Usage in a scroll delegate:
// throttler.submit { analytics.track("feed_scrolled", offset: offset) }
```

Leading plus trailing edge is what product teams usually want: immediate feedback on the first event and the final state at the end of the burst. Leading-only throttling loses the last value; trailing-only adds latency to the first. Over an `AsyncSequence`, `_throttle(for: .seconds(1), latest: true)` from swift-async-algorithms is not the same: it has no trailing edge, so the last value of a burst waits until the next one arrives or the sequence ends.

The class is `@MainActor` because its callers (scroll delegates, gesture handlers) already are; that makes its state safe without locks, and the trailing task captures `self` weakly so a dismissed screen does not keep it alive.

### Problem 3: Single-flight token refresh

An access token expires. Ten requests fail with 401 at nearly the same time. Design the client so only one refresh call is made, all ten requests retry with the new token, and a refresh that fails logs the user out once.

#### Solution

```swift
import Foundation

struct Token: Sendable, Equatable {
    let value: String
    let expiresAt: Date
    var isExpiringSoon: Bool { expiresAt <= Date.now.addingTimeInterval(30) }
}

protocol AuthRemote: Sendable {
    /// Throws `AuthError.sessionExpired` when the server rejects the refresh token.
    func refresh(using refreshToken: String) async throws -> (access: Token, refresh: String)
}

enum AuthError: Error { case sessionExpired }

actor TokenManager {
    private var current: Token?
    private var refreshToken: String
    private var refreshTask: Task<Token, any Error>?
    private let remote: any AuthRemote

    init(remote: any AuthRemote, refreshToken: String, current: Token? = nil) {
        self.remote = remote
        self.refreshToken = refreshToken
        self.current = current
    }

    /// Token to attach to a new request.
    func validToken() async throws -> Token {
        if let refreshTask { return try await refreshTask.value }
        if let current, !current.isExpiringSoon { return current }
        return try await refresh()
    }

    /// Called when the server rejected `rejected` with 401.
    func tokenAfterRejection(of rejected: Token) async throws -> Token {
        if let refreshTask { return try await refreshTask.value }      // join the refresh in flight
        if let current, current != rejected { return current }         // someone already refreshed
        return try await refresh()
    }

    private func refresh() async throws -> Token {
        // The task inherits this actor, so it cannot start before we store it below.
        let task = Task { () async throws -> Token in
            defer { self.refreshTask = nil }
            do {
                let result = try await self.remote.refresh(using: self.refreshToken)
                self.refreshToken = result.refresh
                self.current = result.access
                return result.access
            } catch AuthError.sessionExpired {
                self.current = nil           // refresh token rejected: the session is over
                throw AuthError.sessionExpired
            }
            // Any other error (offline, timeout, 5xx) propagates: keep the session, let callers retry.
        }
        refreshTask = task  // registered before the first await: reentrant callers join it
        return try await task.value
    }
}

struct APIClient: Sendable {
    let tokens: TokenManager
    let session: URLSession

    func send(_ request: URLRequest) async throws -> Data {
        let token = try await tokens.validToken()
        let (data, response) = try await session.data(for: authorized(request, with: token))
        guard (response as? HTTPURLResponse)?.statusCode == 401 else { return data }

        let fresh = try await tokens.tokenAfterRejection(of: token)
        let (retryData, retryResponse) = try await session.data(for: authorized(request, with: fresh))
        if (retryResponse as? HTTPURLResponse)?.statusCode == 401 { throw AuthError.sessionExpired }
        return retryData
    }

    private func authorized(_ request: URLRequest, with token: Token) -> URLRequest {
        var copy = request
        copy.setValue("Bearer \(token.value)", forHTTPHeaderField: "Authorization")
        return copy
    }
}
```

How it behaves with ten 401s: the first caller into `tokenAfterRejection` starts the refresh and stores the task before suspending. The other nine, entering the actor while it is suspended (reentrancy working in your favour), find `refreshTask` and await the same task. Requests that get their 401 after the refresh finished find `current != rejected` and use the new token without another refresh. Each request retries exactly once; a second 401 means the session is really gone.

Follow-ups: proactive refresh (`isExpiringSoon`) avoids most 401s in the first place; the refresh task is unstructured, so a cancelled caller does not cancel the refresh other requests depend on; on `sessionExpired` the app should post one logout event, which you can de-duplicate the same way; and refresh tokens that rotate must be persisted to the Keychain inside the same critical section so a crash cannot lose the new one.

### Problem 4: Request de-duplication

Several screens may request the same resource at once (a profile shown in a header, a list cell and a detail screen). Write a generic helper so concurrent requests for the same key share one network call.

#### Solution

```swift
actor InFlightRequests<Key: Hashable & Sendable, Value: Sendable> {
    private var tasks: [Key: Task<Value, any Error>] = [:]

    func value(
        for key: Key,
        operation: @escaping @Sendable () async throws -> Value
    ) async throws -> Value {
        if let existing = tasks[key] {
            return try await existing.value
        }
        let task = Task { try await operation() }
        tasks[key] = task                 // before the await: reentrant calls find it
        defer { tasks[key] = nil }        // allow a fresh request once this one settles
        return try await task.value
    }
}

// Usage
struct ProfileRepository: Sendable {
    private let inFlight = InFlightRequests<String, Profile>()
    let api: ProfileAPI

    func profile(id: String) async throws -> Profile {
        try await inFlight.value(for: id) { [api] in
            try await api.fetchProfile(id: id)
        }
    }
}

struct Profile: Sendable { let id: String; let name: String }
struct ProfileAPI: Sendable {
    func fetchProfile(id: String) async throws -> Profile { Profile(id: id, name: "Ada") }
}
```

The two details that make it correct are the order inside the actor (insert before awaiting) and removing the entry when done, so errors are not cached and the next request after completion hits the network (or a separate cache).

Extensions an interviewer may ask for: a result cache with a time-to-live (store `.ready(value, fetchedAt)` beside `.inFlight(task)`); waiter counting so the shared task is cancelled when every caller has been cancelled; and keying by the full request (method, URL, body hash) when used inside an HTTP client, restricted to `GET` requests.

### Problem 5: Retry with exponential backoff and jitter

Write a reusable retry helper for transient network failures. It must back off exponentially with jitter, cap the delay, give up after a few attempts, never retry after cancellation, and run on the caller's actor.

#### Solution

```swift
import Foundation

struct RetryPolicy: Sendable {
    var maxAttempts = 4
    var baseDelay: Duration = .milliseconds(300)
    var maxDelay: Duration = .seconds(10)
}

struct HTTPStatusError: Error {
    let status: Int
}

func isTransient(_ error: any Error) -> Bool {
    if let urlError = error as? URLError {
        switch urlError.code {
        case .timedOut, .networkConnectionLost, .notConnectedToInternet,
             .cannotConnectToHost, .dnsLookupFailed:
            return true
        default:
            return false
        }
    }
    if let http = error as? HTTPStatusError {
        return http.status == 429 || (500...599).contains(http.status)
    }
    return false
}

func withRetry<T>(
    _ policy: RetryPolicy = RetryPolicy(),
    isolation: isolated (any Actor)? = #isolation,
    shouldRetry: (any Error) -> Bool = isTransient,
    operation: () async throws -> T
) async throws -> T {
    var attempt = 0
    while true {
        do {
            return try await operation()
        } catch {
            attempt += 1
            guard !(error is CancellationError),
                  !Task.isCancelled,
                  attempt < policy.maxAttempts,
                  shouldRetry(error)
            else { throw error }

            let exponential = policy.baseDelay * (1 << (attempt - 1)) // 300ms, 600ms, 1.2s
            let cap = min(exponential, policy.maxDelay)
            let delay = cap * Double.random(in: 0...1)                 // full jitter
            try await Task.sleep(for: delay) // throws if cancelled while waiting
        }
    }
}

// Usage from a @MainActor view model: runs on the main actor, no Sendable requirements.
// let feed = try await withRetry { try await api.feed() }
```

Why jitter: when a server blips, thousands of clients fail at the same moment. Without jitter they all retry at 300 ms, 600 ms, 1.2 s and hit the recovering server in synchronised waves. "Full jitter" (a random delay between zero and the exponential cap) spreads them out and, in published analyses of retry strategies, gives the best trade-off between completion time and server load.

The `isolation` parameter keeps the helper on the caller's actor, so a non-`Sendable` closure from a `@MainActor` view model is fine. With Swift 6.2's nonsending-by-default the parameter is unnecessary, because a nonisolated async function already runs on the caller's actor; keeping it makes the helper compile the same way on older compilers.

Follow-ups: honour a server's `Retry-After` header for 429 and 503 instead of your own delay; retry only idempotent requests (or send an idempotency key); and do not retry while offline, wait for connectivity instead (see the connectivity stream in the AsyncSequence topic).

### Problem 6: Timeout

Write `withTimeout(_:operation:)` that returns the operation's result, or throws a timeout error if it takes longer than the given duration, cancelling the operation.

#### Solution

```swift
struct TimeoutError: Error, Equatable {
    let duration: Duration
}

func withTimeout<T: Sendable>(
    _ duration: Duration,
    clock: ContinuousClock = ContinuousClock(),
    operation: @escaping @Sendable () async throws -> T
) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask {
            try await operation()
        }
        group.addTask {
            try await clock.sleep(for: duration)
            throw TimeoutError(duration: duration)
        }
        // Whichever finishes first wins; the loser is cancelled.
        defer { group.cancelAll() }
        guard let result = try await group.next() else {
            throw CancellationError()
        }
        return result
    }
}

// Usage
// let profile = try await withTimeout(.seconds(5)) { try await api.profile(id: id) }
```

Walk through both outcomes. If the operation finishes first, `next()` returns its value, `cancelAll` cancels the sleeping child (whose `sleep` throws `CancellationError`, which the group discards because we never ask for another result), and the group returns. If the timer finishes first, `next()` rethrows `TimeoutError`, `cancelAll` cancels the operation, and the error propagates.

The important caveat to say unprompted: a task group cannot return until **all** its children have finished. If `operation` ignores cancellation (a blocking call, a continuation without a cancellation handler), `withTimeout` throws only when the operation eventually ends. Timeouts work for cooperative operations such as `URLSession` requests and `Task.sleep`, not for arbitrary code.

`T: Sendable` and the `@Sendable` closure are required because the operation runs in a child task on the concurrent pool. For a single `URLSession` request you can also set `timeoutInterval` on the `URLRequest`; the generic helper is for composite operations ("load the feed and its ads within 3 seconds").

### Problem 7: Bounded parallel downloads

Download 200 files with at most four requests in flight, return the results in the original order, and stop everything if one fails.

#### Solution

```swift
import Foundation

protocol DataLoader: Sendable {
    func fetch(_ url: URL) async throws -> Data
}

func downloadAll(
    _ urls: [URL],
    maxConcurrent: Int = 4,
    loader: any DataLoader
) async throws -> [Data] {
    precondition(maxConcurrent > 0)
    return try await withThrowingTaskGroup(of: (Int, Data).self) { group in
        var results = [Data?](repeating: nil, count: urls.count)
        var nextIndex = 0

        // Fill the window.
        while nextIndex < min(maxConcurrent, urls.count) {
            let index = nextIndex
            let url = urls[index]
            group.addTask { (index, try await loader.fetch(url)) }
            nextIndex += 1
        }

        // Each completion frees one slot for the next URL.
        while let finished = try await group.next() {
            results[finished.0] = finished.1
            if nextIndex < urls.count {
                let index = nextIndex
                let url = urls[index]
                group.addTask { (index, try await loader.fetch(url)) }
                nextIndex += 1
            }
        }
        return results.map { $0! } // every slot is filled once the group drains without error
    }
}
```

This is the sliding-window pattern: never more than `maxConcurrent` children exist, and memory stays bounded because pending URLs are not turned into tasks up front. If any fetch throws, `group.next()` rethrows, the group cancels the remaining downloads as the scope exits, and the error propagates. Results carry their index because a group yields in completion order.

Variations: to tolerate failures, return `Result<Data, any Error>` per index instead of throwing; to report progress, call a `@Sendable` progress closure or update a `@MainActor` model after each completion; if results are not needed (uploads), keep the same window with `Void` children. `withThrowingDiscardingTaskGroup` (iOS 17+) frees each child as soon as it finishes, but it has no `next()`, so it cannot drive a sliding window. Choose the concurrency limit from the server's limits and the radio: four to six parallel requests is a typical sweet spot on cellular.

### Problem 8: Producer and consumer with `AsyncStream`

Analytics events are produced from many threads. Write a pipeline whose `track` call never blocks, that uploads events in batches of 20 in the order they were produced, caps memory, and flushes the remainder on shutdown.

#### Solution

```swift
import Foundation

struct AnalyticsEvent: Sendable, Codable {
    let name: String
    let timestamp: Date
}

protocol EventUploader: Sendable {
    func upload(_ events: [AnalyticsEvent]) async
}

final class AnalyticsPipeline: Sendable {
    private let continuation: AsyncStream<AnalyticsEvent>.Continuation
    private let consumer: Task<Void, Never>

    init(uploader: any EventUploader, batchSize: Int = 20, maxBuffered: Int = 1_000) {
        let (stream, continuation) = AsyncStream.makeStream(
            of: AnalyticsEvent.self,
            bufferingPolicy: .bufferingNewest(maxBuffered) // bounded memory, drop the oldest
        )
        self.continuation = continuation
        // One consumer: events are processed one at a time, in order.
        consumer = Task {
            var batch: [AnalyticsEvent] = []
            batch.reserveCapacity(batchSize)
            for await event in stream {
                batch.append(event)
                if batch.count >= batchSize {
                    await uploader.upload(batch)
                    batch.removeAll(keepingCapacity: true)
                }
            }
            if !batch.isEmpty {
                await uploader.upload(batch) // flush after finish()
            }
        }
    }

    /// Safe from any thread, never suspends or blocks.
    @discardableResult
    func track(_ name: String) -> Bool {
        let result = continuation.yield(AnalyticsEvent(name: name, timestamp: .now))
        if case .terminated = result { return false }
        return true
    }

    /// Stop accepting events and wait until everything buffered is uploaded.
    func shutdown() async {
        continuation.finish()
        await consumer.value
    }
}
```

The stream decouples producers from the consumer: `yield` is synchronous and thread-safe, so `track` can be called from a background callback, a `@MainActor` view or another actor without `await`. The single consumer gives ordering and makes batching state (`batch`) local to one task, so it needs no lock. The buffering policy decides what happens if uploads stall: here the oldest events are dropped once 1,000 are waiting, which keeps memory bounded; `YieldResult.dropped` can feed a counter so you know data was lost.

Follow-ups: a time-based flush ("every 20 events or every 10 seconds") is `chunks(ofCount: 20, or: .repeating(every: .seconds(10)))` from swift-async-algorithms; events that must survive a crash or a kill should be written to disk by the consumer before uploading; and when the upload itself should exert back pressure on producers, `AsyncChannel` replaces the stream, at the cost of `track` becoming `async`.

### Problem 9: Cancellable view model loading

An order details screen loads data when it appears and when the selected order changes. Write the view model so that a slow response for an old order never replaces the new one, leaving the screen cancels the request, and cancellation never shows an error.

#### Solution

```swift
import SwiftUI

struct Order: Sendable, Identifiable {
    let id: String
    let total: Decimal
}

protocol OrdersAPI: Sendable {
    func order(id: Order.ID) async throws -> Order
}

enum LoadState<Value> {
    case idle
    case loading
    case loaded(Value)
    case failed(String)
}

@MainActor @Observable
final class OrderDetailsModel {
    private(set) var state: LoadState<Order> = .idle
    @ObservationIgnored private let api: any OrdersAPI

    init(api: any OrdersAPI) {
        self.api = api
    }

    func load(id: Order.ID) async {
        state = .loading
        do {
            let order = try await api.order(id: id)
            guard !Task.isCancelled else { return } // superseded: the new load owns state
            state = .loaded(order)
        } catch is CancellationError {
            return                                   // not an error the user should see
        } catch {
            guard !Task.isCancelled else { return }
            state = .failed(error.localizedDescription)
        }
    }
}

struct OrderDetailsView: View {
    let orderID: Order.ID
    @State private var model: OrderDetailsModel

    init(orderID: Order.ID, api: any OrdersAPI) {
        self.orderID = orderID
        _model = State(initialValue: OrderDetailsModel(api: api))
    }

    var body: some View {
        ZStack { content } // stable container, so the task is not tied to one branch of the switch
            // Runs on appear, restarts (cancelling the old run) when orderID changes,
            // and is cancelled when the view disappears.
            .task(id: orderID) { await model.load(id: orderID) }
    }

    @ViewBuilder private var content: some View {
        switch model.state {
        case .idle, .loading: ProgressView()
        case .loaded(let order): Text(order.total, format: .currency(code: "USD"))
        case .failed(let message): Text(message)
        }
    }
}
```

The view model exposes a plain `async` function and lets the caller own the task. SwiftUI's `.task(id:)` provides the lifetime for free. In UIKit, the view controller stores the handle:

```swift
final class OrderDetailsViewController: UIViewController {
    private let model: OrderDetailsModel
    private let orderID: Order.ID
    private var loadTask: Task<Void, Never>?

    init(model: OrderDetailsModel, orderID: Order.ID) {
        self.model = model
        self.orderID = orderID
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        loadTask?.cancel()
        loadTask = Task { [model, orderID] in await model.load(id: orderID) }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        loadTask?.cancel()
        loadTask = nil
    }
}
```

Why the `isCancelled` check after a successful `await`: the API might not check cancellation, or the response may already be decoded when cancellation arrives. Without the check, a slow response for order A lands after the screen switched to order B. A model that owns its own task (like the search model in Problem 1) is the alternative when several views or user actions can trigger loads; then the model cancels its previous task in `load` itself. In Swift 6.2 an `isolated deinit` can cancel such a stored task when the model is released, provided the task does not capture the model strongly.

### Problem 10: Periodic polling

A delivery tracking screen must refresh the order status every five seconds while it is visible and the app is active, back off when requests fail, stop when the order is delivered, and not drift over time.

#### Solution

```swift
import SwiftUI

struct DeliveryStatus: Sendable, Equatable {
    let stage: String
    let isFinal: Bool
}

protocol DeliveryAPI: Sendable {
    func status(orderID: String) async throws -> DeliveryStatus
}

@MainActor @Observable
final class DeliveryTracker {
    private(set) var status: DeliveryStatus?
    private(set) var isStale = false
    @ObservationIgnored private let api: any DeliveryAPI
    @ObservationIgnored private let clock = ContinuousClock()

    init(api: any DeliveryAPI) {
        self.api = api
    }

    func track(orderID: String, every interval: Duration = .seconds(5)) async {
        var delay = interval
        var planned = clock.now
        while !Task.isCancelled {
            do {
                let latest = try await api.status(orderID: orderID)
                status = latest
                isStale = false
                delay = interval
                if latest.isFinal { return }             // nothing more to poll for
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }  // URLSession throws URLError.cancelled
                isStale = true                           // keep showing the last status
                delay = min(delay * 2, .seconds(60))     // back off while failing
            }
            // Count from the planned start of this round, not from the real one: then neither
            // request time nor a late wake-up adds drift.
            planned = max(planned.advanced(by: delay), clock.now)
            // try? is safe here because the loop condition checks cancellation.
            try? await clock.sleep(until: planned, tolerance: .milliseconds(500))
        }
    }
}

struct DeliveryView: View {
    let orderID: String
    @State var tracker: DeliveryTracker
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Text(tracker.status?.stage ?? "Loading")
            .foregroundStyle(tracker.isStale ? Color.secondary : Color.primary)
            // Restarts when the scene becomes active again; cancelled in the background
            // and when the view disappears.
            .task(id: scenePhase) {
                guard scenePhase == .active else { return }
                await tracker.track(orderID: orderID)
            }
    }
}
```

The loop is plain structured code: cancellation ends it (from `.task` when the view disappears or the scene phase changes), `isFinal` ends it, and errors only lengthen the delay. Scheduling each round from the planned start of the one before keeps a steady cadence instead of "five seconds plus request time", and late wake-ups do not add up. The `tolerance` lets the system coalesce timers, which saves battery.

The senior follow-up is whether to poll at all. For live tracking at scale, a server push channel (WebSocket, server-sent events, or push updates to a Live Activity) is cheaper for both battery and backend, and polling becomes the fallback when the push channel is unavailable. If polling stays, add server-driven intervals (the response says when to ask next) so the backend can shed load during incidents.

## Recap

- Serial queues are FIFO; concurrent queues promise no order; `sync` onto your own serial queue deadlocks.
- A `Task` created on the main actor cannot start before the current job suspends; tasks from nonisolated code run in parallel with no order.
- Actors run one job at a time but are reentrant at `await` and not FIFO across tasks.
- `async let` starts children immediately, observes errors only when awaited, and cancels plus awaits unawaited children at scope exit.
- Task groups yield in completion order and wait for every child before returning.
- Cancellation is a flag: structured children inherit it, unstructured tasks do not; always check before writing results.
- Patterns: keep a task handle and cancel it (debounce, loading); register in-flight work in an actor before awaiting (single-flight, de-duplication).
- Retry only transient errors with capped exponential backoff and full jitter; never after cancellation.
- Timeouts and bounded parallelism are task-group patterns; both depend on cooperative cancellation.
- Inject clocks for every time-based pattern, and never block a thread waiting for a task.
