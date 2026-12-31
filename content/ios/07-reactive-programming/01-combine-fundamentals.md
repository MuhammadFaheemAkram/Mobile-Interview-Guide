---
title: Combine Fundamentals
summary: The Publisher, Subscriber and Subscription contract, demand, subjects, @Published, the operators that matter, error handling, schedulers and the memory rules of subscriptions.
level: advanced
tags: [combine, reactive, publishers, operators, schedulers, backpressure, memory]
checked: 2026-12-23
---

## Overview

Combine is Apple's reactive framework, shipped with iOS 13. It models values over time as **publishers** that deliver to **subscribers** through a **subscription**, and gives you a library of operators to transform, combine and time those values. SwiftUI's `ObservableObject` and `@Published` are built on it, and a large share of production iOS code from 2019 to 2023 binds views to view models with it.

Combine still ships and is still supported, but it has not gained features in years. Apple steers new code to async/await, `AsyncSequence` and Observation. That does not make the topic optional in interviews. You will maintain Combine code, you will migrate it, and the questions interviewers ask about it ("why did my sink never fire?", "why is this a retain cycle?", "why does `retry` not retry?") test whether you understand ownership, threading and stream semantics in general.

What interviewers probe:

- The contract: who calls what, in which order, and what **demand** means.
- The eager `Future` trap, subject semantics, and why `@Published` fires before the property changes.
- Choosing between `flatMap`, `switchToLatest`, `combineLatest`, `zip` and `merge`.
- Error handling: errors terminate a stream, and `catch` in the wrong place kills a UI pipeline for good.
- Threading: `receive(on:)` versus `subscribe(on:)`.
- Memory: `AnyCancellable`, `[weak self]`, and the `assign(to:on:)` retain cycle.

## How it works under the hood

### The three protocols

```swift
public protocol Publisher<Output, Failure> {
    associatedtype Output
    associatedtype Failure: Error
    func receive<S: Subscriber>(subscriber: S)
        where S.Input == Output, S.Failure == Failure
}

public protocol Subscriber<Input, Failure>: CustomCombineIdentifierConvertible {
    associatedtype Input
    associatedtype Failure: Error
    func receive(subscription: Subscription)
    func receive(_ input: Input) -> Subscribers.Demand
    func receive(completion: Subscribers.Completion<Failure>)
}

public protocol Subscription: Cancellable, CustomCombineIdentifierConvertible {
    func request(_ demand: Subscribers.Demand)
}
```

A publisher is a **description** of work. Nothing happens until a subscriber attaches. When you call `subscribe(_:)` (which `sink` and `assign` do for you), the publisher creates a **subscription** object that holds the state of this one attachment, and hands it to the subscriber. The subscriber then **requests demand**, and only then does the subscription start delivering values.

```mermaid
sequenceDiagram
  participant S as "Subscriber"
  participant P as "Publisher"
  participant Sub as "Subscription"
  S->>P: "subscribe"
  P->>Sub: "create subscription for this subscriber"
  P->>S: "receive subscription"
  S->>Sub: "request .max 2"
  Sub->>S: "receive value 1, returns .none"
  Sub->>S: "receive value 2, returns .max 1"
  Sub->>S: "receive value 3"
  Sub->>S: "receive completion .finished"
  S->>Sub: "cancel, if it ends early"
```

The rules of the contract:

- The subscriber receives exactly one subscription, then zero or more values, then at most one completion (`.finished` or `.failure(error)`). Nothing arrives after completion.
- Calls to the subscriber are **serial**: a publisher must never call `receive(_:)` concurrently from two threads.
- A publisher must not send more values than the subscriber has asked for.
- Cancelling the subscription releases resources upstream and stops delivery.

### Demand and back pressure

`Subscribers.Demand` is a count: `.none`, `.max(n)` or `.unlimited`. Demand is **additive**. The subscriber's initial `request(.max(2))` allows two values; each call to `receive(_:)` returns extra demand that is added to what is left. Returning `.none` means "no more than I already asked for", not "stop".

This is Combine's back pressure mechanism, and it is the biggest semantic difference from RxSwift, which has none. In practice you rarely see it, because `sink` and `assign` request `.unlimited` at once. Demand becomes visible in three places:

- Operators that buffer or limit concurrency: `flatMap(maxPublishers:)`, `buffer(size:prefetch:whenFull:)`, `collect`.
- Custom subscribers, for example one that processes a large file in batches.
- **Subjects and `.values`**: a `PassthroughSubject` that sends while a subscriber has zero outstanding demand simply drops the value for that subscriber. This bites people when they iterate `subject.values` with `for await`, because the async iterator requests one value at a time.

### What an operator really is

Every operator is a publisher that wraps an upstream publisher. `just.map(f)` creates a `Publishers.Map<Just<Int>, String>` value. When you subscribe, the operator subscribes to its upstream with its own inner subscriber, and forwards transformed values and demand. A chain of five operators is a chain of five nested generic structs, which is why the full type of a pipeline is unreadable and why you erase it with `eraseToAnyPublisher()` at API boundaries.

Because each subscription is created per subscriber, most publishers are **cold**: two subscribers to `URLSession.dataTaskPublisher(for:)` start two network requests. Subjects, `@Published`, `NotificationCenter.Publisher` and a connected `Timer.publish(...)` are **hot**: the source fires on its own schedule, not per subscriber, and late subscribers miss earlier values. `share()` and `multicast` turn a cold pipeline into a shared hot one.

### Built-in publishers you must know

| Publisher | Emits | Failure | Hot or cold | Note |
| --- | --- | --- | --- | --- |
| `Just(v)` | one value, then finishes | `Never` | cold | Useful as a fallback in `catch` |
| `Empty()` | nothing, finishes (or never, with `completeImmediately: false`) | any | cold | |
| `Fail(error:)` | fails immediately | your error | cold | |
| `Future { promise in }` | one value or one error | your error | **runs eagerly at creation**, caches the result | Wrap in `Deferred` for lazy behaviour |
| `Deferred { publisher }` | whatever the inner publisher emits | inner | cold | Creates the inner publisher per subscription |
| `PassthroughSubject` | values you `send` | any | hot | No stored value |
| `CurrentValueSubject` | current value, then values you `send` | any | hot | Replays the current value to new subscribers |
| `@Published` `$property` | current value, then each new value | `Never` | hot | Fires in `willSet` |
| `Timer.publish(every:on:in:)` | dates | `Never` | hot, needs `connect()` or `autoconnect()` | |
| `NotificationCenter.default.publisher(for:)` | notifications | `Never` | hot | |
| `URLSession.dataTaskPublisher(for:)` | `(data, response)` | `URLError` | cold | One request per subscriber |
| `object.publisher(for: \.keyPath)` | KVO values | `Never` | hot | `NSObject` with `@objc dynamic` |

### `Future` is eager and single-shot

`Future` runs its closure **inside its initialiser**, before anyone subscribes. It stores the result and replays it to every subscriber. That has three consequences: creating a `Future` starts the work even if nothing subscribes, two subscribers share one execution, and `retry` cannot re-run it because resubscribing to the same `Future` replays the same cached failure. Wrapping in `Deferred { Future { ... } }` creates a new `Future` per subscription, which makes it lazy and retryable.

### `@Published` fires in `willSet`

`@Published var count` stores a `Published<Int>` and its projected value `$count` is a `Published<Int>.Publisher`. Subscribing emits the current value immediately, then the wrapper emits **before** the stored value changes, from `willSet`. Inside the sink, the closure parameter holds the new value, but reading `self.count` still returns the old one. This matches `ObservableObject.objectWillChange`, which SwiftUI uses to schedule a re-render before the change is visible. `@Published` only works in classes.

### Schedulers

A `Scheduler` is anything that can run a closure now or later: `DispatchQueue`, `RunLoop`, `OperationQueue` and `ImmediateScheduler` conform. Operators that deal with time (`debounce`, `throttle`, `delay`, `timeout`, `collect(.byTime)`) take a scheduler parameter because they need a clock.

- `receive(on:)` changes where **downstream** receives values and completion. Put it right before the code that touches UI.
- `subscribe(on:)` changes where the **subscription, request and cancel** calls travel **upstream**. It only moves the emission of values if the upstream publisher emits synchronously from within `subscribe` or `request` (like `Sequence.publisher` or a `Deferred` that does blocking work). A `PassthroughSubject` still emits on whichever thread called `send`.

> [!NOTE]
> `RunLoop.main` and `DispatchQueue.main` both deliver on the main thread, but `RunLoop.main` schedules in the default run loop mode. While the user is dragging a scroll view, the run loop is in tracking mode, so values received on `RunLoop.main` wait until the drag ends. Use `DispatchQueue.main` for UI updates unless you want that pause.

## Code examples

### A custom subscriber that pulls in batches

This is the clearest way to show that you understand demand.

```swift
import Combine

/// Requests two values at a time and asks for two more after each pair.
final class BatchSubscriber: Subscriber {
    typealias Input = Int
    typealias Failure = Never

    private var received = 0

    func receive(subscription: any Subscription) {
        print("subscribed")
        subscription.request(.max(2))
    }

    func receive(_ input: Int) -> Subscribers.Demand {
        received += 1
        print("got \(input)")
        // Demand is additive. After every second value, top up by two.
        return received.isMultiple(of: 2) ? .max(2) : .none
    }

    func receive(completion: Subscribers.Completion<Never>) {
        print("completion \(completion)")
    }
}

(1...5).publisher.subscribe(BatchSubscriber())
// subscribed, got 1 ... got 5, completion finished
```

If `receive(_:)` returned `.none` every time, the subscriber would receive 1 and 2 and then nothing more: no completion either, because `Sequence.publisher` only finishes once it has delivered every element.

### Lazy, retryable work with `Deferred` and `Future`

```swift
import Combine
import Foundation

enum ProfileError: Error { case network, decoding }

struct ProfileService: Sendable {
    let fetch: @Sendable () async throws(ProfileError) -> String

    /// Bridges an async function into Combine.
    /// Deferred makes it lazy, and retry can now really run the work again.
    func profilePublisher() -> AnyPublisher<String, ProfileError> {
        Deferred {
            Future { promise in
                // Promise is not Sendable. Safe here: it is only called once, below.
                nonisolated(unsafe) let promise = promise
                Task {
                    // Inside a closure, `do throws(...)` is needed to keep the typed error.
                    do throws(ProfileError) { promise(.success(try await fetch())) }
                    catch { promise(.failure(error)) }
                }
            }
        }
        .retry(2)
        .eraseToAnyPublisher()
    }
}
```

> [!WARNING]
> In Swift 6 mode, capturing `promise` directly in the `Task` is an error, because `Future.Promise` is a plain, non-`Sendable` function type. `@preconcurrency import Combine` does not silence it. Use `nonisolated(unsafe) let` as above, or a tiny `@unchecked Sendable` box, and keep this bridge in one small, reviewed helper. Do not sprinkle `@unchecked Sendable` across view models to silence it.

### Subjects, `@Published` and type erasure in a view model

```swift
import Combine
import Foundation

@MainActor
final class CartViewModel: ObservableObject {
    // Outputs for the view.
    @Published private(set) var itemCount = 0
    @Published private(set) var totalText = "0.00"

    // Inputs. Expose them as methods, keep the subjects private.
    private let addTapped = PassthroughSubject<Decimal, Never>()
    private var cancellables = Set<AnyCancellable>()

    init() {
        let prices = addTapped
            .scan([Decimal]()) { $0 + [$1] }   // accumulate state
            .share()                           // one upstream for two consumers

        prices
            .map(\.count)
            .assign(to: &$itemCount)            // no AnyCancellable, no cycle

        prices
            .map { $0.reduce(0, +) }
            .map { "\($0)" }
            .removeDuplicates()
            .assign(to: &$totalText)
    }

    func add(price: Decimal) { addTapped.send(price) }

    /// Public API returns an erased type, not Publishers.Map<...>.
    var isEmpty: AnyPublisher<Bool, Never> {
        $itemCount.map { $0 == 0 }.removeDuplicates().eraseToAnyPublisher()
    }
}
```

`assign(to: &$itemCount)` (iOS 14+) ties the subscription's lifetime to the `@Published` property itself, so there is nothing to store and no strong reference back to `self`.

### Keeping a long-lived pipeline alive after an error

```swift
import Combine
import Foundation

struct Article: Decodable, Sendable { let id: Int; let title: String }

func search(_ query: String) -> AnyPublisher<[Article], any Error> {
    var components = URLComponents(string: "https://api.example.com/search")!
    components.queryItems = [URLQueryItem(name: "q", value: query)]
    return URLSession.shared.dataTaskPublisher(for: components.url!)
        .map(\.data)
        .decode(type: [Article].self, decoder: JSONDecoder())
        .eraseToAnyPublisher()
}

func results(for queries: some Publisher<String, Never>) -> AnyPublisher<[Article], Never> {
    queries
        .map { query in
            search(query)
                // ✅ catch on the INNER publisher: only this request ends.
                .catch { _ in Just([Article]()) }
        }
        .switchToLatest()           // cancel the previous request on new input
        .receive(on: DispatchQueue.main)
        .eraseToAnyPublisher()
}
```

If `.catch` were placed after `.switchToLatest()`, the first network error would replace the entire pipeline with `Just([])`, which then finishes. Every later keystroke would be ignored.

### Error handling operators side by side

```swift
import Combine

enum ParseError: Error { case notANumber(String) }

let input = ["1", "2", "x", "4"].publisher

// tryMap turns the Failure into `any Error`.
let parsed = input.tryMap { text -> Int in
    guard let n = Int(text) else { throw ParseError.notANumber(text) }
    return n
}

// mapError restores a concrete error type.
let typed: AnyPublisher<Int, ParseError> = parsed
    .mapError { $0 as? ParseError ?? .notANumber("?") }
    .eraseToAnyPublisher()

// replaceError ends the stream with one fallback value: prints 1, 2, -1
let c1 = typed.replaceError(with: -1).sink { print($0) }

// setFailureType lets a Never publisher join a failing chain.
let fallback = Just(0).setFailureType(to: ParseError.self)
let c2 = typed.catch { _ in fallback }.sink(
    receiveCompletion: { print("completion", $0) },
    receiveValue: { print("value", $0) }
)
// value 1, value 2, value 0, completion finished
```

### Testing a publisher with Swift Testing

```swift
import Combine
import Testing

@Suite struct CartViewModelTests {
    @MainActor
    @Test func countUpdatesAfterAdds() {
        let vm = CartViewModel()
        var counts: [Int] = []
        // The pipeline is synchronous (no receive(on:)), so a sink records
        // every value in order: the replayed current value, then each change.
        let cancellable = vm.$itemCount.sink { counts.append($0) }
        vm.add(price: 2)
        vm.add(price: 3)
        #expect(counts == [0, 1, 2])
        cancellable.cancel()
    }
}
```

Bridging with `.values` and `for await` also works, but remember that the async iterator requests one value at a time: a subject that sends while the test is not suspended in `next()` can lose values. For time-based operators, do not sleep in tests. Inject the scheduler (`some Scheduler` generic parameter, or a type-erased `AnySchedulerOf<DispatchQueue>` from the widely used `combine-schedulers` package) and drive a test scheduler with `advance(by:)`.

## Pitfalls and interview traps

> [!TRAP]
> "My `sink` never fires." The most common cause is that the returned `AnyCancellable` was not stored. It is deallocated at the end of the scope, and its `deinit` cancels the subscription. Store it in a property or a `Set<AnyCancellable>`.

> [!TRAP]
> "`Future` is lazy like a function." It is not. The closure runs inside `init`, once, even with no subscriber. Wrap it in `Deferred` when you need lazy behaviour, per-subscriber execution or a working `retry`.

> [!TRAP]
> "`retry(3)` will re-run my request." It resubscribes upstream. If upstream is a single `Future` instance, resubscribing replays the cached failure three times and nothing is retried. If upstream is a `dataTaskPublisher`, each resubscription is a new request, which is what you want.

> [!TRAP]
> Reading the property inside a `$property` sink returns the **old** value, because `@Published` emits in `willSet`. Use the value passed to the closure.

> [!WARNING]
> `assign(to: \.title, on: self)` keeps a **strong** reference to `self`. If `self` also stores the `AnyCancellable`, you have a retain cycle and the view model never deinitialises. Use `assign(to: &$title)` for `@Published` properties, or `sink { [weak self] in ... }` otherwise.

> [!TRAP]
> "`subscribe(on:)` makes values arrive on that queue." Not in general. It moves subscription and demand calls. A subject still emits on the thread that called `send`. Use `receive(on:)` to control where downstream code runs.

> [!WARNING]
> Any error ends a stream. A `catch` or `replaceError` placed on the outer UI pipeline turns the first failure into a permanent stop. Handle errors inside `flatMap` or `map` + `switchToLatest`, per request.

> [!TRAP]
> `share()` is `multicast { PassthroughSubject() }.autoconnect()`. It does **not** replay. A subscriber that attaches after a synchronous upstream has finished receives only the completion. If late subscribers need the latest value, multicast through a `CurrentValueSubject` or keep state in a `@Published` property.

## Interview questions

### Q1. Explain the Publisher, Subscriber and Subscription contract.

A publisher describes a stream of `Output` values that can end with a `Failure`. When a subscriber attaches, the publisher creates a subscription object for that attachment and passes it to the subscriber's `receive(subscription:)`. The subscriber then calls `request(_:)` on the subscription to say how many values it wants. The subscription delivers values through `receive(_:)`, never more than requested, and each call can return additional demand. The stream ends with exactly one `receive(completion:)`, either `.finished` or `.failure`, after which nothing more is delivered. Calls to the subscriber must be serial. The subscription is also the `Cancellable`: cancelling it stops delivery and releases upstream work. `sink` and `assign` are ready-made subscribers that request `.unlimited` and wrap the subscription in an `AnyCancellable`.

### Q2. What is demand, and does Combine really have back pressure?

Demand is the number of values a subscriber is willing to receive: `.none`, `.max(n)` or `.unlimited`. It is additive: the initial request sets a budget, and every `receive(_:)` can return more. A well-behaved publisher never exceeds the outstanding demand. That is genuine back pressure, unlike RxSwift, where the producer pushes as fast as it likes. In everyday code you barely notice it because `sink` and `assign` request unlimited demand up front. It shows up in `flatMap(maxPublishers:)`, which only subscribes to N inner publishers at once, in `buffer`, in custom subscribers that process in batches, and in `AsyncPublisher` from `.values`, which requests one value at a time. Hot sources cannot slow down, so they drop: a `PassthroughSubject` that sends while a subscriber has zero demand loses that value for that subscriber.

### Q3. What does this print?

```swift
import Combine

let future = Future<Int, Never> { promise in
    print("work")
    promise(.success(42))
}
print("created")
let a = future.sink { print("a", $0) }
let b = future.sink { print("b", $0) }
```

Output: `work`, `created`, `a 42`, `b 42`.

`Future` runs its closure inside its initialiser, so `work` prints before `created`, even though no one has subscribed yet. The result is cached, and each later subscriber gets the same value without the closure running again. Wrapped in `Deferred { Future { ... } }`, the output would be `created`, `work`, `a 42`, `work`, `b 42`: lazy and once per subscriber.

### Q4. `PassthroughSubject` versus `CurrentValueSubject`: when do you use each?

`PassthroughSubject` has no stored value. It forwards whatever you `send` to the subscribers attached at that moment, so it models **events**: a button tap, a "retry" request, a message received. `CurrentValueSubject` holds a value, exposes it synchronously through `.value`, and replays it to each new subscriber before forwarding later values, so it models **state**: the current user, a filter selection, a connection status. In a view model, prefer `@Published` for state the UI reads, because it integrates with `ObservableObject`. Both subjects can be completed, after which `send` is ignored, which is a difference from RxRelay's relays that can never complete or error.

```swift
let state = CurrentValueSubject<Int, Never>(0)
state.send(1)
let c = state.sink { print("A", $0) }   // A 1
state.send(2)                           // A 2
```

### Q5. What does this print, and why?

```swift
import Combine

final class Counter {
    @Published var count = 0
}

let counter = Counter()
let c = counter.$count.sink { value in
    print("sink \(value), property \(counter.count)")
}
counter.count = 1
```

Output: `sink 0, property 0`, then `sink 1, property 0`.

Subscribing to a `@Published` publisher emits the current value immediately. On assignment, the wrapper publishes from `willSet`, before the storage changes, so the closure receives `1` while the property still reads `0`. SwiftUI relies on this "will change" timing to invalidate views before the new value is committed. In UIKit bindings, always use the closure's argument, and if you need to react after the change, add `receive(on: DispatchQueue.main)`, which delivers asynchronously on the next main queue turn, after the assignment has completed.

### Q6. Compare `flatMap`, `map` plus `switchToLatest`, and `flatMap(maxPublishers: .max(1))`.

All three take each upstream value, turn it into an inner publisher and flatten the results. They differ in what happens when a new value arrives while an inner publisher is still running:

| Operator | Overlapping inner publishers | Typical use |
| --- | --- | --- |
| `flatMap` (default `.unlimited`) | All run concurrently, results interleave | Independent work, such as uploading each selected photo |
| `flatMap(maxPublishers: .max(1))` | One at a time; the next upstream value waits because demand is not requested until the inner finishes | Serial queue of commands, such as ordered writes |
| `map { ... }.switchToLatest()` | The previous inner is **cancelled** | Search-as-you-type, loading the detail for the latest selection |

The senior detail: `flatMap(maxPublishers: .max(1))` only queues correctly if the upstream honours demand. A `PassthroughSubject` does not buffer, so values sent while the inner is busy are dropped; add `.buffer(size:prefetch:whenFull:)` in front if you need a real queue.

### Q7. `combineLatest` versus `zip` versus `merge`: what does each emit here?

```swift
import Combine

let numbers = PassthroughSubject<Int, Never>()
let letters = PassthroughSubject<String, Never>()
let c1 = numbers.combineLatest(letters).sink { print("latest", $0) }
let c2 = numbers.zip(letters).sink { print("zip", $0) }

numbers.send(1)
numbers.send(2)
letters.send("x")
numbers.send(3)
letters.send("y")
```

`combineLatest` waits until both have emitted once, then emits the latest of each whenever either changes: `(2, "x")`, `(3, "x")`, `(3, "y")`. `zip` pairs values by position and buffers the unpaired ones: `(1, "x")`, `(2, "y")`, with `3` waiting for a third letter. `merge` requires the same output type and simply interleaves values as they arrive. Use `combineLatest` for form validation and derived state, `zip` when two requests must both finish and be paired, and `merge` for several event sources of the same kind (pull to refresh plus a timer plus a push notification all meaning "reload").

### Q8. `debounce` versus `throttle`, and why do they need a scheduler?

`debounce(for: .milliseconds(300), scheduler:)` waits for a quiet period: each new value restarts the timer, and only the last value emits once 300 ms pass with no new input. It suits search fields. `throttle(for:scheduler:latest:)` emits at most one value per interval regardless of how busy the input is, choosing the first or the latest value in each window. It suits scroll position, sensor readings or rate limiting button taps while keeping some updates flowing. Both need a scheduler because they schedule future work and need a clock; the scheduler also decides on which queue the delayed value is emitted. In tests, injecting the scheduler lets you replace real time with a virtual clock and assert deterministically.

### Q9. How does error handling work in Combine, and where should `catch` go?

A failure is a terminal event: once a publisher sends `.failure`, the subscription is over. `catch` replaces the failed upstream with a fallback publisher, so the output continues from the fallback and then ends when the fallback ends. `replaceError(with:)` is `catch { Just(value) }`. `retry(n)` resubscribes upstream up to n times before passing the failure on. `tryMap`, `tryFilter` and friends let closures throw and widen `Failure` to `any Error`; `mapError` narrows it again. `setFailureType(to:)` makes a `Never` publisher compatible with a failing chain. In a long-lived UI pipeline, put error handling **inside** the per-request inner publisher, so one failed request becomes a fallback value or an error state while the outer stream of user input stays alive. Putting `catch` on the outer chain is the classic bug where search stops working after the first offline moment.

### Q10. Why does `retry` sometimes not retry?

`retry` resubscribes to its upstream. Whether that re-runs work depends on the upstream. A `dataTaskPublisher` creates a new data task per subscription, so retry issues new requests. A `Future` runs once at creation and caches its result, so resubscribing replays the same failure immediately and nothing is retried. The fix is `Deferred { Future { ... } }`, which builds a fresh `Future` on every subscription. Two more details matter in production: `retry` retries immediately, so for networking you combine it with a delay (for example `catch` that returns `Just(()).delay(...).flatMap { attempt }`) to get backoff; and you should only retry idempotent operations or ones protected by an idempotency key.

### Q11. Explain `receive(on:)` versus `subscribe(on:)`.

`receive(on:)` affects downstream: everything after it, including the subscriber's closures and the completion, runs on the given scheduler. You place it immediately before UI code, typically `receive(on: DispatchQueue.main)`. `subscribe(on:)` affects upstream: the `subscribe`, `request` and `cancel` calls are performed on the given scheduler. That only changes where values are produced if the publisher does its work synchronously inside those calls, for example `Sequence.publisher` or a `Deferred` that reads a file. It has no effect on where a subject emits, because `send` runs on the caller's thread. Interview shorthand: `subscribe(on:)` controls where work starts, `receive(on:)` controls where results land. Under Swift 6, the compiler does not verify that a `sink`, `map` or `catch` closure written inside a `@MainActor` type actually runs on the main thread. In Swift 6 language mode the closure checks at run time and crashes if a background value reaches it, so `receive(on:)` must come before the first such closure.

### Q12. How do `AnyCancellable` and `store(in:)` manage memory, and how do retain cycles happen?

`sink` and `assign(to:on:)` return an `AnyCancellable`, which calls `cancel()` in its `deinit`. Storing it in a property or `Set<AnyCancellable>` keeps the subscription alive for the owner's lifetime, and releasing the owner cancels everything. The subscription chain holds strong references to the closures you pass. So if `self` stores the cancellable and the closure captures `self` strongly, you have `self -> set -> cancellable -> subscription -> closure -> self`: a cycle. Fix it with `[weak self]` in `sink`. `assign(to: \.x, on: self)` captures `self` strongly by design and has no weak variant, so it creates the same cycle; `assign(to: &$x)` avoids it because the subscription is owned by the `@Published` storage. A quick check in code review: every `sink` on a long-lived publisher that references `self` should be weak, and every `assign(to:on: self)` should be questioned.

### Q13. Why and when do you erase types with `eraseToAnyPublisher()`?

Each operator wraps the previous publisher in a generic struct, so a pipeline's static type looks like `Publishers.ReceiveOn<Publishers.SwitchToLatest<...>, DispatchQueue>`. Exposing that in an API leaks implementation details: changing an operator changes the public type and breaks callers. `eraseToAnyPublisher()` wraps the chain in `AnyPublisher<Output, Failure>`, which only exposes the output and failure types. The cost is a small allocation and a dynamically dispatched call when you subscribe, plus lost specialisation across that boundary, which is negligible for UI streams. Inside a function you can avoid erasure and return `some Publisher<Output, Failure>` (with the SDKs where `Publisher` declares primary associated types), which keeps static dispatch while hiding the concrete type. Use `AnyPublisher` for stored properties and protocol requirements; use opaque types for local helper functions.

### Q14. What is the difference between `share()` and `multicast`, and when does sharing matter?

Most publishers are cold, so two subscribers to the same network pipeline start two requests. `share()` puts a `PassthroughSubject` between upstream and all subscribers and connects automatically when the first subscriber arrives: one upstream subscription, many downstream. Because it uses a passthrough subject, there is no replay, so a subscriber that arrives later misses earlier values. `multicast(subject:)` returns a `ConnectablePublisher` that you `connect()` explicitly, which lets you attach every subscriber before work starts, and you choose the subject: a `CurrentValueSubject` gives late subscribers the latest value. Sharing matters when the upstream is expensive or has side effects (a request, a location session) and when two branches derived from one upstream must see the same values, such as a count and a total computed from the same accumulated cart.

### Q15. How do you test Combine code reliably?

Make every dependency injectable: services return `AnyPublisher` so tests can supply `Just`, `Fail` or a subject, and time-based operators take an injected scheduler. For synchronous pipelines, subscribe, record values into an array, and assert. For asynchronous ones, either use XCTest expectations fulfilled in the sink, or bridge with `.values` and iterate in an `async` Swift Testing test. For `debounce`, `throttle`, `delay` and `timeout`, use a virtual-time test scheduler and `advance(by:)` instead of sleeping, so a 300 ms debounce test runs in microseconds and never flakes. Also test the failure path explicitly: send an error from the fake service and assert that the outer pipeline is still alive by sending another input afterwards. That one assertion catches the misplaced `catch` bug.

### Q16. As a lead, how do you decide whether new code should still use Combine?

I treat Combine as a maintained but finished technology. New asynchronous APIs in the app are `async` functions; streams of values that have one consumer are `AsyncSequence`; view state uses `@Observable`. I still accept Combine where it is clearly the better tool: complex time-based composition of UI events (`debounce` plus `combineLatest` plus `switchToLatest`), multicasting one source to several consumers, and integration points that already speak Combine, such as KVO publishers or existing modules. The key is to keep the boundary clean: services expose async APIs, and a thin adapter turns them into publishers where a Combine pipeline consumes them, so the eventual migration touches view models only. I also weigh the team: a codebase where half the engineers cannot read Combine fluently pays a review cost on every reactive change.

> [!SENIOR]
> In a code review, the three Combine bugs worth a checklist are: an unstored or wrongly owned `AnyCancellable`, a strong `self` capture (including `assign(to:on: self)`), and an error handler on the outer pipeline. Each produces a silent failure, not a crash, which is why they survive into production.

## Problem solving

### Problem 1: Retry with exponential backoff

Write an operator `retryWithBackoff(maxAttempts:initialDelay:scheduler:)` for publishers whose upstream re-runs work on resubscription. The first retry waits `initialDelay`, the next waits twice as long, and so on.

#### Solution

```swift
import Combine
import Foundation

extension Publisher {
    func retryWithBackoff<S: Scheduler>(
        maxAttempts: Int,
        initialDelay: S.SchedulerTimeType.Stride,
        scheduler: S
    ) -> AnyPublisher<Output, Failure> {
        attempt(number: 1, maxAttempts: maxAttempts, delay: initialDelay, scheduler: scheduler)
    }

    private func attempt<S: Scheduler>(
        number: Int,
        maxAttempts: Int,
        delay: S.SchedulerTimeType.Stride,
        scheduler: S
    ) -> AnyPublisher<Output, Failure> {
        self.catch { error -> AnyPublisher<Output, Failure> in
            guard number < maxAttempts else {
                return Fail(error: error).eraseToAnyPublisher()
            }
            // Wait, then resubscribe to self through a recursive attempt.
            return Just(())
                .delay(for: delay, scheduler: scheduler)
                .setFailureType(to: Failure.self)
                .flatMap { _ in
                    self.attempt(
                        number: number + 1,
                        maxAttempts: maxAttempts,
                        delay: delay + delay,     // double the wait
                        scheduler: scheduler
                    )
                }
                .eraseToAnyPublisher()
        }
        .eraseToAnyPublisher()
    }
}

// Usage: Deferred makes the Future re-run on each resubscription.
// let profile = Deferred { Future<String, URLError> { ... } }
//     .retryWithBackoff(maxAttempts: 4, initialDelay: .seconds(1), scheduler: DispatchQueue.main)
```

`catch` sees the failure, and instead of failing it returns a delayed resubscription to `self`. The recursion stops after `maxAttempts`, where `Fail` passes the last error on. Doubling uses `delay + delay` because every scheduler's `Stride` is additive, while multiplying by an integer literal would depend on how that stride interprets literals. The upstream must be cold (or `Deferred`), otherwise the resubscription replays the same failure.

### Problem 2: A queue that never drops commands

A `PassthroughSubject<Command, Never>` receives commands from the UI. Each command must be sent to the server in order, one at a time, and none may be lost, even if the user taps quickly.

#### Solution

```swift
import Combine
import Foundation

struct Command: Sendable { let id: UUID; let payload: String }

final class CommandQueue {
    private let commands = PassthroughSubject<Command, Never>()
    private var cancellable: AnyCancellable?

    init(send: @escaping (Command) -> AnyPublisher<Void, any Error>) {
        cancellable = commands
            // Without a buffer, values sent while demand is zero are dropped.
            .buffer(size: Int.max, prefetch: .byRequest, whenFull: .dropNewest)
            // One inner publisher at a time keeps strict ordering.
            .flatMap(maxPublishers: .max(1)) { command in
                send(command)
                    .retry(2)          // safe only if the server de-duplicates on command.id
                    .map { "sent \(command.id)" }
                    .catch { error in Just("failed \(command.id): \(error)") }
            }
            .sink { print($0) }
    }

    func enqueue(_ command: Command) { commands.send(command) }
}
```

`flatMap(maxPublishers: .max(1))` requests one value from upstream and only requests the next when the inner publisher completes, which gives serial, ordered execution. The `buffer` with `.byRequest` prefetch stores commands (unbounded here, so nothing is dropped) that arrive while the inner is busy, because the subject itself cannot wait. The per-command `catch` keeps one failure from stopping the queue. In a real app the buffer would be persisted so commands survive termination.

### Problem 3: A loading state machine for a refreshable screen

Expose `@Published var state: LoadState` driven by a refresh trigger. Each refresh shows `.loading`, then `.loaded(items)` or `.failed(message)`. A new refresh cancels the one in flight.

#### Solution

```swift
import Combine
import Foundation

enum LoadState: Equatable {
    case idle, loading, loaded([String]), failed(String)
}

@MainActor
final class FeedViewModel: ObservableObject {
    @Published private(set) var state: LoadState = .idle
    private let refreshTrigger = PassthroughSubject<Void, Never>()

    init(load: @escaping () -> AnyPublisher<[String], any Error>) {
        refreshTrigger
            .map { _ in
                load()
                    // Before the closures below: they are main-actor isolated and
                    // would trap in Swift 6 mode if called on a URLSession thread.
                    .receive(on: DispatchQueue.main)
                    .map(LoadState.loaded)
                    .catch { Just(LoadState.failed($0.localizedDescription)) }
                    .prepend(.loading)          // emit loading first
            }
            .switchToLatest()                   // a new refresh cancels the old one
            .assign(to: &$state)
    }

    func refresh() { refreshTrigger.send() }
}
```

`prepend(.loading)` makes each inner publisher start with the loading state, `catch` turns an error into a state instead of ending the stream, and `switchToLatest` cancels the previous request so stale results never overwrite newer ones. `assign(to: &$state)` keeps the view model free of cancellables and cycles.

## Recap

- A publisher is a description; work starts on subscription. The subscriber receives one subscription, values up to its **demand**, then at most one completion.
- Demand is additive back pressure. `sink` and `assign` request `.unlimited`; a `PassthroughSubject` drops values for subscribers with zero demand.
- `Future` is eager and caches one result. Use `Deferred { Future { } }` for lazy, per-subscriber, retryable work.
- `PassthroughSubject` models events, `CurrentValueSubject` models state; `@Published` replays the current value and fires in `willSet`.
- `switchToLatest` cancels the previous inner publisher, `flatMap(maxPublishers: .max(1))` serialises, `combineLatest` emits latest pairs, `zip` pairs by position.
- Errors terminate streams. Handle them inside the per-request inner publisher to keep UI pipelines alive.
- `receive(on:)` controls where results land; `subscribe(on:)` controls where subscription and demand travel.
- Store `AnyCancellable`s, capture `[weak self]` in sinks, and prefer `assign(to: &$property)` over `assign(to:on: self)`.
- Erase with `AnyPublisher` at API boundaries, share expensive upstreams, and test time with an injected scheduler.
