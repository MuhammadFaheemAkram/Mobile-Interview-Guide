---
title: AsyncSequence, AsyncStream & Continuations
summary: How async sequences pull values, how AsyncStream buffers and terminates, how continuations bridge callbacks safely, and how to handle debounce, multicast and back pressure without Combine.
level: advanced
tags: [swift, concurrency, asyncsequence, asyncstream, continuations, async-algorithms, observation, combine]
checked: 2026-12-23
---

## Overview

`async`/`await` handles one value that arrives later. Most real data is a series of values over time: location fixes, socket messages, download progress, notifications, text field changes. Swift models those with `AsyncSequence`, iterated with `for await`. Two bridging tools connect the async world to older APIs:

- **Continuations** (`withCheckedContinuation` and friends) turn a callback that fires **once** into an `async` function.
- **`AsyncStream`** turns a callback or delegate that fires **many times** into an `AsyncSequence`.

Interviewers use this area to test three things: whether you can wrap a legacy SDK without leaks, hangs or double resumes; whether you understand that an `AsyncStream` is unicast and has no back pressure; and whether you can replace common Combine pipelines (debounce, merge, combineLatest) with async code and explain the trade-offs.

## How it works under the hood

### The protocols

```swift
public protocol AsyncSequence<Element, Failure> {
    associatedtype AsyncIterator: AsyncIteratorProtocol
    associatedtype Element
    associatedtype Failure: Error = any Error // Swift 6.0+
    func makeAsyncIterator() -> AsyncIterator
}

public protocol AsyncIteratorProtocol<Element, Failure> {
    associatedtype Element
    associatedtype Failure: Error = any Error
    mutating func next() async throws -> Element?
    mutating func next(isolation actor: isolated (any Actor)?) async throws(Failure) -> Element? // Swift 6.0+
}
```

A `for await` loop is sugar for a `while let` over an iterator:

```swift
// for try await line in source { use(line) }
var iterator = source.makeAsyncIterator()
while let line = try await iterator.next(isolation: #isolation) {
    use(line)
}
```

Three properties follow from this shape:

1. **Pull-based.** Nothing happens until the consumer calls `next()`. A hand-written sequence therefore has natural back pressure: the producer computes the next value only when asked.
2. **One iterator, one consumer.** The iterator is a mutable value, usually not `Sendable`, owned by one task. Sharing a sequence between consumers depends on the sequence: an array-backed one can create independent iterators, an `AsyncStream` cannot.
3. **Isolation-aware since Swift 6.0.** SE-0421 added a `Failure` associated type (so non-throwing and typed-throwing sequences are expressible) and `next(isolation:)`, which lets an actor iterate a non-`Sendable` iterator without the value crossing to the global executor.

The standard library ships lazy operators on every `AsyncSequence`: `map`, `compactMap`, `filter`, `flatMap`, `prefix`, `dropFirst`, `prefix(while:)`, plus terminal operations `first(where:)`, `contains`, `reduce`, `min`, `max`. Time-based and combining operators live in the **swift-async-algorithms** package.

### Inside `AsyncStream`

`AsyncStream` is a push-to-pull adapter. The producer side is a `Continuation` (which is `Sendable`, so any thread or callback may hold it). The consumer side is the stream's iterator. Internally a lock protects three things: a buffer, the suspended consumer if there is one, and a terminal state.

```mermaid
sequenceDiagram
  participant P as "Producer callback"
  participant S as "Stream storage, lock-protected"
  participant C as "Consumer task"
  C->>S: "next: buffer empty, suspend and store continuation"
  P->>S: "yield 1"
  S->>C: "resume consumer with 1, result enqueued"
  P->>S: "yield 2, no consumer waiting"
  S->>S: "append to buffer by policy"
  C->>S: "next: take 2 from buffer"
  P->>S: "finish"
  C->>S: "next: buffer empty and finished"
  S->>C: "return nil, loop ends"
  S->>P: "onTermination with finished"
```

Key consequences:

- `yield` never suspends. If no consumer is waiting, the value goes into the buffer according to the **buffering policy**, or is dropped. There is no back pressure.
- `finish()` lets buffered values drain, then the iterator returns `nil`.
- If the consuming task is cancelled while iterating, the stream terminates: `onTermination` runs with `.cancelled`, later `yield` calls return `.terminated`, and `next()` returns `nil` once any values already in the buffer are drained.
- It is designed for one consumer. Two tasks iterating the same `AsyncStream` do not both see every value: the values are split between them. `AsyncThrowingStream` is stricter: a second `next()` while one is already suspended traps at runtime ("attempt to await next() on more than one task").

### Buffering policies

| Policy | When full | Use for |
| --- | --- | --- |
| `.unbounded` (default) | Never full, memory grows | Short-lived streams where every value matters and the consumer keeps up |
| `.bufferingOldest(n)` | New value is dropped, `yield` returns `.dropped(new)` | Work queues where the first items matter, with a hard memory cap |
| `.bufferingNewest(n)` | Oldest value is dropped, `yield` returns `.dropped(oldest)` | State and sensor streams where only recent values matter |
| `.bufferingNewest(1)` | Keeps only the latest | "Current value" semantics: connectivity, location, progress |
| `.bufferingNewest(0)` | Keeps nothing | Values only reach a consumer already waiting in `next()` |

### `YieldResult` and `onTermination`

`yield` returns a `YieldResult`: `.enqueued(remaining:)` with the free buffer slots, `.dropped(element)` when the policy discarded something, or `.terminated` when the stream is finished or its consumer is gone. Producers rarely check it, but it is the right signal to stop an expensive upstream (stop the sensor, close the socket) when the consumer has left.

`onTermination` is a `@Sendable` closure called **exactly once**, with `.finished` (or `.finished(error)` for the throwing variant) or `.cancelled`. It fires when the producer calls `finish`, when the consuming task is cancelled, or when the stream and its iterator are deallocated without finishing (also reported as `.cancelled`). It is where you tear down the underlying resource. Set it before you start the producer, because a termination that happens before you assign it will not call a handler assigned later.

### Continuations

`withCheckedContinuation` suspends the current task and hands you a continuation object, a handle to that suspended task. Calling `resume` schedules the task back onto its executor (its actor, or the global pool) with the value. Nothing about it is magic: the task simply stays suspended until someone resumes it.

The contract is **resume exactly once**:

- **Twice**: undefined state. The checked variant traps with a "continuation misuse" message that names the function.
- **Never**: the task stays suspended forever, holding everything it captured. The checked variant logs a "leaked its continuation" message when the continuation object is deallocated without being resumed. If the callback object keeps it alive, you get no log at all, only a hang.

`withUnsafeContinuation` has the same API without the bookkeeping (an atomic flag and a deinit check). The saving is a few nanoseconds per call, which matters only in very hot paths. Checked is the default choice.

Continuations do not observe cancellation. If the task is cancelled while suspended, nothing happens until you resume it. To make a wrapped API cancellable, combine the continuation with `withTaskCancellationHandler` and cancel the underlying operation from the handler.

## Code examples

### A custom `AsyncSequence` with natural back pressure

```swift
struct Countdown: AsyncSequence {
    typealias Element = Int
    let from: Int
    let interval: Duration

    struct AsyncIterator: AsyncIteratorProtocol {
        let start: Int
        var current: Int
        let interval: Duration

        mutating func next() async throws -> Int? {
            guard current >= 0 else { return nil }
            if current != start { try await Task.sleep(for: interval) } // throws on cancellation
            defer { current -= 1 }
            return current
        }
    }

    func makeAsyncIterator() -> AsyncIterator {
        AsyncIterator(start: from, current: from, interval: interval)
    }
}

// Each value is produced only when the loop asks for it.
// for try await second in Countdown(from: 3, interval: .seconds(1)) { print(second) }
```

### Bridging a callback that fires many times

```swift
@preconcurrency import Network

enum Connectivity: Sendable { case online, offline }

func connectivityUpdates() -> AsyncStream<Connectivity> {
    // Only the latest state matters, so a slow consumer never sees stale history.
    let (stream, continuation) = AsyncStream.makeStream(
        of: Connectivity.self,
        bufferingPolicy: .bufferingNewest(1)
    )
    let monitor = NWPathMonitor()
    monitor.pathUpdateHandler = { path in
        continuation.yield(path.status == .satisfied ? .online : .offline)
    }
    // Set before starting, so an early cancellation still tears down the monitor.
    continuation.onTermination = { _ in monitor.cancel() }
    monitor.start(queue: DispatchQueue(label: "connectivity.monitor"))
    return stream
}
```

`AsyncStream.makeStream(of:bufferingPolicy:)` (Swift 5.9, SE-0388) returns the stream and its continuation as a pair, which is cleaner than escaping the continuation out of the closure-based initialiser.

### Bridging a delegate

```swift
@preconcurrency import CoreLocation

struct Fix: Sendable {
    let latitude: Double
    let longitude: Double
    let accuracy: Double
}

@MainActor
final class LocationFeed: NSObject, CLLocationManagerDelegate {
    let fixes: AsyncStream<Fix>
    private let continuation: AsyncStream<Fix>.Continuation
    private let manager = CLLocationManager()

    override init() {
        let (stream, continuation) = AsyncStream.makeStream(of: Fix.self, bufferingPolicy: .bufferingNewest(1))
        fixes = stream
        self.continuation = continuation
        super.init()
        manager.delegate = self
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.manager.stopUpdatingLocation() }
        }
        manager.startUpdatingLocation()
    }

    // Core Location may call delegates on the thread that created the manager,
    // but the protocol is not annotated, so receive nonisolated and only touch
    // the Sendable continuation.
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        for location in locations {
            continuation.yield(Fix(
                latitude: location.coordinate.latitude,
                longitude: location.coordinate.longitude,
                accuracy: location.horizontalAccuracy
            ))
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
        // locationUnknown is temporary: Core Location keeps trying.
        if (error as? CLError)?.code == .locationUnknown { return }
        continuation.finish()
    }
}
```

On iOS 17+ prefer `CLLocationUpdate.liveUpdates()`, which is already an `AsyncSequence`. The pattern above is what you write for SDKs that still only have delegates (Bluetooth, third-party players, in-house frameworks).

### Wrapping a one-shot completion handler

```swift
// Legacy API we cannot change.
final class LegacyUploader: @unchecked Sendable { // internally synchronised
    func upload(_ data: Data, completion: @escaping @Sendable (Result<URL, any Error>) -> Void) {
        // ...
    }
}

extension LegacyUploader {
    func upload(_ data: Data) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            upload(data) { result in
                continuation.resume(with: result) // exactly once, on every path
            }
        }
    }
}
```

`resume(with:)` takes the `Result` directly, which removes the most common source of "forgot to resume on the error path" bugs. Xcode's "Add Async Wrapper" refactoring produces the same shape.

### Making a continuation cancellable

```swift
import Synchronization

protocol CancelToken: Sendable { func cancel() }

// Legacy API returning a cancel token.
protocol GeocoderService: Sendable {
    func geocode(_ address: String, completion: @escaping @Sendable (Result<Fix, any Error>) -> Void) -> any CancelToken
}

// The cancellation handler can run before, during or after the operation
// closure, on any thread, so the token lives behind a lock (Mutex is iOS 18+).
final class TokenSlot: Sendable {
    private let token = Mutex<(any CancelToken)?>(nil)
    func store(_ newValue: any CancelToken) { token.withLock { $0 = newValue } }
    func cancel() { token.withLock { $0 }?.cancel() }
}

extension GeocoderService {
    func geocode(_ address: String) async throws -> Fix {
        let slot = TokenSlot()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let request = geocode(address) { result in
                    continuation.resume(with: result)
                }
                slot.store(request)
                // Cancelled before we stored the token: cancel now.
                if Task.isCancelled { request.cancel() }
            }
        } onCancel: {
            slot.cancel()
        }
    }
}
```

This assumes the legacy API calls its completion with an error when cancelled, which most do. If it does not, the continuation would never resume, so you would need a lock-protected "already resumed" flag and resume with `CancellationError()` from `onCancel`. On iOS 16 and 17 use `OSAllocatedUnfairLock` in place of `Mutex`.

### Built-in async sequences

```swift
import SwiftUI

struct ActivityView: View {
    @State private var resumes = 0
    @State private var events: [String] = []

    var body: some View {
        List(events, id: \.self) { Text($0) }
            .task {
                // Cancelled automatically when the view disappears.
                let names = NotificationCenter.default
                    .notifications(named: UIApplication.didBecomeActiveNotification)
                    .map { _ in () }
                for await _ in names { resumes += 1 }
            }
            .task {
                await streamEvents()
            }
    }

    private func streamEvents() async {
        let url = URL(string: "https://example.com/events.ndjson")!
        do {
            let (bytes, _) = try await URLSession.shared.bytes(from: url)
            for try await line in bytes.lines { // one JSON object per line
                events.append(line)
            }
        } catch {
            events.append("stream ended: \(error.localizedDescription)")
        }
    }
}
```

`URLSession.bytes(from:)` (iOS 15+) delivers the body incrementally, so you can parse server-sent events or newline-delimited JSON while the response is still arriving. `FileHandle.bytes` and `URL.lines` give the same for files. On iOS 26, Foundation also offers typed, concurrency-safe notification messages (`NotificationCenter.MainActorMessage` and `AsyncMessage`) that avoid passing untyped `Notification` objects around.

### Observing `@Observable` as a sequence (Swift 6.2, iOS 26+)

```swift
import Observation

@MainActor @Observable
final class PlayerModel {
    var isPlaying = false
    var position: Duration = .zero
}

@available(iOS 26, *)
@MainActor
func mirrorPlaybackState(of player: PlayerModel, to analytics: Analytics) async {
    // Emits the current value first, then one value per transaction of changes.
    let states = Observations { player.isPlaying }
    for await isPlaying in states {
        await analytics.track(isPlaying ? "play" : "pause")
    }
}

actor Analytics { func track(_ name: String) {} }
```

`Observations` (SE-0475) tracks every observable property read in the closure. Several synchronous changes made in one go are coalesced into one emission, and a slow consumer sees the latest value rather than a backlog. Before iOS 26 you used `withObservationTracking`, which fires `onChange` once, before the value changes, and must be re-registered after every change.

### swift-async-algorithms

```swift
import AsyncAlgorithms

@MainActor @Observable
final class SearchModel {
    var results: [String] = []
    private let queries: AsyncChannel<String>

    init() { queries = AsyncChannel() }

    func queryChanged(_ text: String) async {
        await queries.send(text) // suspends until the consumer takes it: back pressure
    }

    func run(api: SearchAPI) async {
        let debounced = queries
            .debounce(for: .milliseconds(300))
            .removeDuplicates()
        for await query in debounced {
            results = (try? await api.search(query)) ?? []
        }
    }
}

struct SearchAPI: Sendable {
    func search(_ query: String) async throws -> [String] { [] }
}
```

Other operators you should be able to name: `_throttle(for:latest:)` (the underscore means its API is not final), `merge`, `combineLatest`, `zip`, `chain`, `chunks(ofCount:)`, `chunked(by:)` with a timer, `buffer(policy:)`, `AsyncTimerSequence` via `.repeating(every:)`, and `AsyncThrowingChannel`. Unlike `AsyncStream`, `AsyncChannel.send` suspends until a consumer receives the value.

### Multicasting: one producer, many consumers

```swift
import Foundation
import Synchronization

final class Broadcaster<Element: Sendable>: Sendable {
    private let subscribers = Mutex<[UUID: AsyncStream<Element>.Continuation]>([:])

    func subscribe(buffer: Int = 16) -> AsyncStream<Element> {
        let (stream, continuation) = AsyncStream.makeStream(
            of: Element.self,
            bufferingPolicy: .bufferingNewest(buffer)
        )
        let id = UUID()
        continuation.onTermination = { [weak self] _ in
            self?.subscribers.withLock { _ = $0.removeValue(forKey: id) }
        }
        subscribers.withLock { $0[id] = continuation }
        return stream
    }

    func send(_ value: Element) {
        // Copy out, then yield outside the lock to keep the critical section short.
        // For finish() this is essential: it runs onTermination synchronously,
        // which takes the same lock.
        let targets = subscribers.withLock { Array($0.values) }
        for continuation in targets { continuation.yield(value) }
    }

    func finish() {
        let targets = subscribers.withLock { state in
            defer { state.removeAll() }
            return Array(state.values)
        }
        for continuation in targets { continuation.finish() }
    }
}
```

Each subscriber gets its own stream with its own buffer, so a slow screen drops its own old values without slowing the others.

## Pitfalls and interview traps

> [!TRAP]
> "Two views can both iterate the same `AsyncStream`." Not usefully. `AsyncStream` is unicast: all iterators share one buffer, so each value goes to only one of them and each view sees a random part of the data. With `AsyncThrowingStream`, two concurrent iterations trap at runtime. Multicast needs a broadcaster that creates one stream per subscriber.

> [!TRAP]
> "`yield` waits for the consumer." It never suspends. With the default `.unbounded` policy a fast producer and a slow consumer grow memory without limit. Choose a bounded policy or use `AsyncChannel` when you need real back pressure.

> [!WARNING]
> A continuation that is never resumed is a silent hang. The task, its captures and often a whole screen's view model stay in memory forever. Every path through the callback, including early returns, errors and cancellation, must resume exactly once.

> [!TRAP]
> "Cancelling the task cancels the wrapped operation." Not for continuations. The suspended task does not wake up on cancellation. You must add `withTaskCancellationHandler` and cancel the underlying work, which then resumes the continuation with an error.

> [!WARNING]
> Calling `continuation.finish()` (or cancelling the consuming task) while holding a lock that `onTermination` also takes deadlocks, because the termination handler runs synchronously inside that call. Copy what you need out of the lock first.

> [!TRAP]
> "A `for await` loop in `Task { }` stops when the screen closes." An unstructured task keeps running until the sequence ends or someone cancels it, and it usually captures `self` strongly. Use SwiftUI's `.task` modifier, or store the task and cancel it in `viewDidDisappear`, or capture `self` weakly inside the loop body.

> [!TRAP]
> "An infinite `AsyncStream` is fine in a test." `for await` over a stream that never finishes never returns, so the test hangs until the global timeout. Finish the stream, take a `prefix(n)`, or use Swift Testing's time limit trait.

## Interview questions

### Q1. What is an `AsyncSequence`, and what does `for await` compile into?

An `AsyncSequence` is a sequence whose elements arrive asynchronously. It has one requirement, `makeAsyncIterator()`, returning an iterator whose `next()` is `async` and returns `nil` at the end. `for try await x in seq { }` becomes `var it = seq.makeAsyncIterator(); while let x = try await it.next() { }`, using `next(isolation:)` since Swift 6.0 so the iteration stays on the caller's actor.

The model is pull-based: no value is produced until the consumer asks. Errors from a throwing sequence end the loop by throwing out of it. Breaking out of the loop or cancelling the task stops the iteration; well-behaved sequences then release their resources.

Swift 6.0 added a `Failure` associated type, so a sequence can declare that it never throws (`Never`) or throws a specific error type, and `AsyncSequence` gained primary associated types, so on recent OS versions you can write `some AsyncSequence<Int, Never>` instead of exposing a concrete type.

### Q2. How does an `AsyncSequence` differ from a Combine publisher?

| | Combine | `AsyncSequence` |
| --- | --- | --- |
| Flow | Push, with demand signalled by subscribers | Pull, one `next()` at a time |
| Lifetime | `AnyCancellable` you must store | The task that iterates; cancel the task |
| Threading | `receive(on:)`, `subscribe(on:)` | Isolation of the consuming code |
| Multicast | `share()`, `multicast`, subjects | Not built in; one stream per subscriber |
| Operators | Rich, time-based included | Stdlib basics; time-based in swift-async-algorithms |
| Errors | Typed `Failure`, terminal | Thrown into the loop; typed since Swift 6.0 |
| Composition with `await` | Awkward, `values` or `Future` | Native |
| Status | Supported, no new features in years | Where Apple's new APIs go |

Combine is still a fine tool where it exists, especially for multicast UI bindings in UIKit apps. New code usually reaches for `AsyncSequence` and Observation, and you bridge with `publisher.values` (iOS 15+) when needed.

### Q3. When do you use `AsyncStream`, `AsyncThrowingStream`, and the `unfolding` initialiser?

`AsyncStream` adapts a **push** source that cannot fail (or reports failure out of band) into an async sequence: delegate callbacks, notification-like events, sensor updates. `AsyncThrowingStream` is the same with a terminal error: `finish(throwing:)` ends the consumer's loop by throwing. Its initialisers are available where `Failure == any Error`.

`AsyncStream(unfolding:onCancel:)` is different in kind: you provide an async closure that produces the **next** value when asked. It is pull-based, so it has natural back pressure, and fits sources you poll, such as reading pages from a paginated API or chunks from a file.

`makeStream(of:bufferingPolicy:)` is the preferred way to create the push-based variants because it returns the continuation directly, which you can store as a property and use from delegate methods.

### Q4. Which buffering policy would you pick for location updates, log events and a work queue?

Location updates: `.bufferingNewest(1)`. Only the latest fix matters; if the UI is busy, an old position is worse than none.

Log or analytics events: `.bufferingOldest(n)` or `.bufferingNewest(n)` with a generous `n`, depending on which end you prefer to lose, plus a dropped counter from `YieldResult` so you can report loss. Never `.unbounded` for a source the user can drive at high frequency, because a stalled consumer then becomes a memory leak.

Work queue where every item must be processed: `.unbounded` only if the producer is naturally limited, otherwise a channel with back pressure (`AsyncChannel`) so producers slow down, or persistence so items survive a crash.

The general rule: the policy expresses what is allowed to be lost. If nothing is allowed to be lost, the answer is not a buffer size but back pressure or persistence.

### Q5. What does `yield` return, and when does `onTermination` run?

`yield` returns `YieldResult`: `.enqueued(remaining:)` when the value was delivered or buffered, `.dropped(element)` when the buffering policy discarded a value (the new one for `bufferingOldest`, the oldest for `bufferingNewest`), and `.terminated` when the stream has finished or its consumer is gone.

`onTermination` runs exactly once, in three situations: the producer calls `finish` (`.finished`), the consuming task is cancelled (`.cancelled`), or the stream and iterator are deallocated without finishing (also `.cancelled`). It may run on any thread, synchronously inside `finish()` or the task's `cancel()`, so it must be `@Sendable` and must not take a lock the caller might hold.

In practice `onTermination` is where you stop the expensive upstream: cancel the `NWPathMonitor`, stop location updates, close the socket. Checking `.terminated` on `yield` is the second line of defence for producers that keep running in a loop.

### Q6. Walk me through bridging a delegate-based SDK into an `AsyncSequence`.

I create the stream with `makeStream`, choosing the buffering policy from what may be lost. The delegate object stores the continuation, which is `Sendable`, so delegate methods can be `nonisolated` and yield from whatever thread the SDK uses. I convert SDK objects into small `Sendable` structs before yielding so nothing non-`Sendable` crosses into the consumer.

I set `onTermination` before starting the SDK, and use it to stop the SDK, hopping to the main actor if the SDK requires it. Error callbacks call `finish` (or `finish(throwing:)` for a throwing stream). Ownership needs a decision: either the delegate object lives as long as the stream (captured by `onTermination` or held by the consumer) or the stream is a property of a longer-lived service.

Then I test the three exit paths: the SDK ends, the SDK fails, the consumer cancels. Each must stop the SDK exactly once and leave no retained delegate behind, which I check with a memory graph or a weak reference in a test.

### Q7. What happens if you resume a continuation twice, or never?

Twice: with a checked continuation the process traps with a "continuation misuse" message naming the function, because resuming an already-running task would corrupt it. With an unsafe continuation the behaviour is undefined and typically crashes later in an unrelated place.

Never: the awaiting task stays suspended forever. A checked continuation logs a "leaked its continuation" warning when it is deallocated unresumed, but if the callback object keeps holding it, nothing is logged and you just see a spinner that never stops, plus leaked memory.

Typical causes: a legacy API that calls its completion twice (once with cached data, once with fresh data), an early `return` in an error branch, or a callback that is never called on cancellation. Defences: use `resume(with: Result)`; wrap the continuation in a small `Sendable` class with a lock-protected "resumed" flag when the API might call back more than once; and test the error and cancellation paths.

### Q8. Checked or unsafe continuation: which do you use?

Checked, almost always. It costs an atomic flag and a deallocation check, a few nanoseconds per call, and it turns the two most common bugs into a clear crash or log line with the function name.

Unsafe makes sense in a measured hot path, for example a low-level I/O wrapper called millions of times, after the wrapper is proven correct with checked continuations and tests. Some teams use checked in debug and unsafe in release through a small helper. I would only do that with profiling data showing the difference matters; for app-level wrappers around network or UI callbacks, the overhead is invisible next to the work being awaited.

### Q9. How do continuations interact with task cancellation?

They do not, by default. A task suspended in `withCheckedContinuation` stays suspended when cancelled; `Task.isCancelled` becomes `true`, but nobody looks at it until the continuation is resumed.

To support cancellation I wrap the call in `withTaskCancellationHandler`. The `onCancel` closure runs immediately when the task is cancelled, on whatever thread called `cancel()`, possibly before the operation closure has even started. So the shared state between the two (the legacy cancel token, a "resumed" flag) must be protected by a lock, and the operation must check `Task.isCancelled` after registering, to cover the case where cancellation happened first.

The legacy API's own cancel usually reports an error through its completion, which resumes the continuation. If it does not, `onCancel` must resume with `CancellationError()` itself, guarded by the flag so the real completion cannot resume a second time.

### Q10. Two screens iterate the same `AsyncStream`. What happens, and how do you fix it?

They compete. Both iterators share one buffer, so each value goes to whichever consumer asked first, and each screen sees a random subset. Cancelling one of the two while it waits also terminates the stream for the other. With an `AsyncThrowingStream` it is worse: a second `next()` while the first is suspended traps. All of these are bugs, because the type is designed for a single consumer.

The fix is a broadcaster: a `Sendable` object holding one continuation per subscriber, keyed by an ID, removed in `onTermination`. `subscribe()` returns a new `AsyncStream` with its own buffer; `send` yields to every continuation. Yield and finish outside the lock, because `finish()` runs the termination handler synchronously and that handler takes the same lock.

If the source should start only when the first subscriber arrives and stop after the last leaves, the broadcaster also owns the upstream task and reference-counts subscribers. For "current value plus updates" semantics, store the last value and yield it to new subscribers on subscribe, like a `CurrentValueSubject`.

### Q11. What is back pressure, and which async primitives provide it?

Back pressure means the consumer's pace limits the producer, so a slow consumer slows production instead of growing a buffer or dropping data.

- Hand-written `AsyncSequence` iterators and `AsyncStream(unfolding:)`: yes, naturally, because values are produced on `next()`.
- `AsyncStream` with `yield`: no. The producer never waits. Buffering policies trade memory for loss.
- `AsyncChannel` from swift-async-algorithms: yes. `send` suspends until a consumer takes the value.
- Task groups with a sliding window: yes, you add a new child only when one finishes.
- Combine: demand-based, but most built-in subscribers request unlimited demand.

In mobile apps the question usually appears as "uploads come in faster than we can send them": the answer is persistence plus bounded concurrency, not a bigger in-memory buffer.

### Q12. How would you debounce a search field without Combine?

Two common ways. In SwiftUI, `.task(id: query)` restarts a task whenever the query changes and cancels the previous one; inside it `try await Task.sleep(for: .milliseconds(300))` throws on cancellation, so only the last query survives the pause and runs the search. That is a debounce with no extra dependency, and cancellation also aborts the in-flight network request.

With swift-async-algorithms, feed changes into an `AsyncChannel` or `AsyncStream` and apply `.debounce(for: .milliseconds(300))`, usually followed by `removeDuplicates()`. That is better when the pipeline lives in a view model shared by UIKit and SwiftUI or when you combine it with other streams.

In both cases inject the clock (`any Clock<Duration>`, or the clock parameter of `debounce`) so tests can advance time instead of sleeping, and make sure a stale response cannot overwrite a newer one: with the task approach cancellation handles it; with a stream, iterate sequentially or check the query when the result arrives.

### Q13. How do you observe changes to an `@Observable` model outside SwiftUI?

On iOS 26+ (Swift 6.2), use `Observations { model.property }`. It emits the current value, then a new value after each transaction of changes, coalescing synchronous bursts and giving slow consumers the latest value. It is an `AsyncSequence`, so you iterate it in a task and cancel the task to stop.

On iOS 17 and 18, use `withObservationTracking(_:onChange:)`. It registers access to the properties read in the first closure and calls `onChange` once, **before** the change is applied (will-set semantics), so you must read the new value on the next turn and re-register for further changes. Many teams wrap that in a small helper that yields into an `AsyncStream`.

Since iOS 26, UIKit can also track observable properties read in `layoutSubviews`, `updateProperties()` and similar methods automatically, so for view updates you often need neither. For an `ObservableObject`, `$property.values` turns a `@Published` publisher into an async sequence.

### Q14. What does this print?

```swift
let (stream, continuation) = AsyncStream.makeStream(
    of: Int.self,
    bufferingPolicy: .bufferingNewest(2)
)
for value in 1...5 { continuation.yield(value) }
continuation.finish()

for await value in stream { print(value) }
print("done")
```

It prints `4`, `5`, `done`.

No consumer is waiting during the five `yield` calls, so every value goes to the buffer. The buffer holds two; with `bufferingNewest`, each new value beyond the limit evicts the oldest. `yield(1)` and `yield(2)` return `.enqueued`; `yield(3)`, `yield(4)` and `yield(5)` return `.dropped(1)`, `.dropped(2)` and `.dropped(3)`. `finish()` does not discard the buffer, so the loop receives 4 and 5, then `nil`.

With `.bufferingOldest(2)` it prints `1`, `2`, `done`: the buffer keeps the first two and drops each new value. With `.unbounded` it prints all five. If the loop started before the yields, in another task, the outcome would depend on scheduling, which is exactly why the policy should express what you can afford to lose.

### Q15. Design a live price feed from one WebSocket to several screens using async sequences.

One `PriceFeed` service owns the socket inside a single long-lived task. The socket's `receive()` loop (`URLSessionWebSocketTask.receive()` is already `async`) decodes messages into small `Sendable` structs and sends them to a broadcaster. Screens call `feed.prices(for: symbol)` and get their own `AsyncStream`, filtered by symbol, with `.bufferingNewest(1)` because only the latest price matters. They iterate it in `.task`, so leaving the screen cancels the iteration and `onTermination` unsubscribes.

The service reference-counts subscribers: the first subscription opens the socket, the last one leaving starts a grace timer and then closes it, which avoids reconnect churn during navigation. Reconnection uses exponential backoff with jitter and re-sends subscriptions for active symbols. Each subscriber stream yields the cached last price immediately, so a new screen does not show a blank state.

For heavy UIs I would throttle each subscriber to one value per 250 ms, so a list of 50 tickers updates a few times per second, not hundreds. The throttle needs a trailing edge, so that the last price of a burst always arrives. `_throttle(for:latest:)` from swift-async-algorithms holds that one back until the next price comes. And I would keep decoding off the main actor (`@concurrent` or the service's own isolation) and deliver only the final values to `@MainActor` view models.

## Recap

- `AsyncSequence` is pull-based: `for await` calls `next()`; a custom iterator has natural back pressure.
- Swift 6.0 added `Failure` and `next(isolation:)`, so sequences can be non-throwing or typed, and iteration stays on the caller's actor.
- `AsyncStream` adapts push sources: `makeStream`, a `Sendable` continuation, `yield` never suspends, `finish` drains the buffer.
- Buffering policies state what may be lost: `bufferingNewest(1)` for current state, bounded buffers for events, never unbounded for user-driven floods.
- `onTermination` runs once, on finish, cancellation or deallocation; tear down the upstream there and never hold a lock it needs.
- Continuations: resume exactly once on every path; checked by default; add `withTaskCancellationHandler` for cancellation.
- `AsyncStream` is unicast; multicast needs one stream per subscriber via a broadcaster.
- Built-ins: `notifications(named:)`, `URLSession.bytes` and `.lines`, `CLLocationUpdate.liveUpdates()`, `Observations` on iOS 26.
- swift-async-algorithms supplies `debounce`, `_throttle`, `merge`, `combineLatest`, `zip`, `AsyncChannel` (with back pressure).
