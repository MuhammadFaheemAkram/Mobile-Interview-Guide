---
title: Combine in Practice, RxSwift and Migration
summary: MVVM bindings with Combine, the RxSwift equivalents, when to choose Combine, async/await or AsyncSequence, and a safe path from reactive pipelines to async sequences and Observation.
level: senior
tags: [combine, rxswift, mvvm, asyncsequence, observation, migration, testing]
checked: 2026-12-23
---

## Overview

The fundamentals tell you how Combine works. This topic is about how it is used in real apps and how you move away from it. Interviews for senior roles lean on three questions here:

1. "Show me how you bind a view model to a view": search with debounce, form validation, loading states.
2. "We have an RxSwift codebase. What maps to what, and what breaks if we port it?"
3. "Would you write new code in Combine? How would you migrate the existing pipelines?"

The honest 2026 answer is that Combine and RxSwift both still run in a large number of production apps, RxSwift 6 is the current major line, and Apple's direction for new code is async/await, `AsyncSequence` and Observation (`@Observable`, and the `Observations` async sequence on iOS 26+). A senior engineer knows all three models well enough to translate between them, keeps reactive code where it is still the better tool, and migrates the rest in small, testable steps.

## How it works under the hood

### Three models of "values over time"

| Model | Who drives | Back pressure | Cancellation | Threading |
| --- | --- | --- | --- | --- |
| RxSwift `Observable` | Producer pushes | None | `Disposable`, usually via `DisposeBag` | Schedulers: `observe(on:)`, `subscribe(on:)` |
| Combine `Publisher` | Producer pushes up to subscriber demand | Demand (`.max(n)`) | `AnyCancellable` cancels on `deinit` | Schedulers: `receive(on:)`, `subscribe(on:)` |
| `AsyncSequence` | Consumer pulls with `await next()` | Natural: nothing is produced until the consumer asks (buffering policy for `AsyncStream`) | Cancelling the enclosing `Task` | Actors and isolation, checked by the compiler |

The important shift is the last column. In Rx and Combine, threading is an operator you can forget. With async sequences inside actors, the compiler checks where state is mutated. That is the main technical argument for migrating, more than syntax.

### How Observation differs from `ObservableObject`

`ObservableObject` publishes one `objectWillChange` signal for **any** `@Published` change, so every view observing the object re-evaluates when any property changes. `@Observable` (iOS 17+) is a macro that rewrites stored properties into tracked accessors. SwiftUI records which properties a view's `body` actually reads during evaluation and invalidates the view only when one of those changes. Outside SwiftUI, `withObservationTracking` gives you a one-shot callback on the next change, and iOS 26 adds `Observations`, an `AsyncSequence` that yields a new value each time the tracked properties change, coalescing changes made in the same transaction. UIKit on iOS 26 also tracks `@Observable` reads in `layoutSubviews`, `viewWillLayoutSubviews` and the new `updateProperties()` automatically.

So a view model migration has two halves: **outputs** move from `@Published` to plain stored properties on an `@Observable` class, and **pipelines** (debounce, combine, switch) move from Combine operators to tasks or `AsyncSequence` algorithms.

### The bridges

```mermaid
flowchart LR
  A["Combine Publisher"] -- ".values" --> B["AsyncPublisher or AsyncThrowingPublisher"]
  B --> C["for await in a Task"]
  D["async function"] -- "Deferred + Future + Task" --> A
  E["AsyncStream continuation"] --> C
  F["@Observable model"] -- "Observations, iOS 26" --> C
  F -- "SwiftUI tracks reads" --> G["View body"]
```

- `publisher.values` (iOS 15+) returns `AsyncPublisher` (for `Never` failures) or `AsyncThrowingPublisher`. The iterator requests **one** value per `next()` call. A hot source that emits while the consumer is busy drops values unless you add `.buffer(size:prefetch: .byRequest, whenFull:)` first.
- An `async` function becomes a publisher through `Deferred { Future { promise in Task { ... } } }`.
- `AsyncStream` with a continuation replaces `PassthroughSubject` for single-consumer event streams. It is unicast: two `for await` loops on the same stream split the values between them, which is a classic surprise.
- The open-source `swift-async-algorithms` package provides `debounce`, `combineLatest`, `merge`, `zip` and `chunked` for async sequences, plus a throttle that is still underscored (`_throttle`). Without it, debounce is a cancellable `Task` with `Task.sleep`.

### RxSwift in one paragraph

RxSwift implements ReactiveX. `Observable<Element>` is a push-based stream with untyped `Error`. Traits narrow the contract: `Single` (one value or error), `Maybe` (zero or one), `Completable` (no value), and in RxCocoa, `Driver` and `Signal` (main thread, never error, shared). Subjects (`PublishSubject`, `BehaviorSubject`, `ReplaySubject`) and relays from RxRelay (`PublishRelay`, `BehaviorRelay`, which can neither error nor complete) inject imperative values. A `Disposable` is returned from every subscription and disposed through a `DisposeBag` that disposes everything in its `deinit`. Schedulers (`MainScheduler.instance`, `ConcurrentDispatchQueueScheduler`, `SerialDispatchQueueScheduler`) control threading through `observe(on:)` and `subscribe(on:)`.

### RxSwift to Combine mapping

| RxSwift | Combine | Notes on the port |
| --- | --- | --- |
| `Observable<T>` | `AnyPublisher<T, any Error>` | Rx errors are untyped; Combine makes you pick a `Failure` |
| `Single<T>` | `AnyPublisher<T, E>` emitting once, or `Deferred { Future }` | `Future` is eager; Rx `Single.create` is lazy |
| `Completable` | `AnyPublisher<Never, E>` | |
| `Infallible<T>` (RxSwift 6) | `AnyPublisher<T, Never>` | |
| `PublishSubject` | `PassthroughSubject` | |
| `BehaviorSubject` | `CurrentValueSubject` | |
| `ReplaySubject` | no built-in | Write a small replaying subject or keep state in a property |
| `PublishRelay` / `BehaviorRelay` | `PassthroughSubject<T, Never>` / `CurrentValueSubject<T, Never>` | Combine subjects can still be completed; relays cannot |
| `Disposable` | `AnyCancellable` | `AnyCancellable` cancels on `deinit`; a bare `Disposable` does not |
| `DisposeBag` | `Set<AnyCancellable>` | |
| `observe(on:)` | `receive(on:)` | |
| `subscribe(on:)` | `subscribe(on:)` | |
| `MainScheduler.instance` | `DispatchQueue.main` | |
| `flatMapLatest` | `map { }.switchToLatest()` | |
| `flatMap` | `flatMap` | Combine adds `maxPublishers` |
| `concatMap` | `flatMap(maxPublishers: .max(1))` | Needs a buffer if the source is hot |
| `withLatestFrom` | no built-in | Implement it, see Problem 2 |
| `share(replay: 1)` | `multicast` through a `CurrentValueSubject<T?, E>(nil)`, or state in `@Published` | `share()` does not replay |
| `Driver` | `receive(on: main)` + error handling + `share` | Or a `@Published` property, which is the usual Combine answer |
| `bind(to:)` | `assign(to:)` | |
| `rx.tap`, `rx.text` (RxCocoa) | `UIControl` publishers are not built in | Use `NotificationCenter` publishers, a small extension, or `@Published` inputs |

> [!NOTE]
> Combine has no UIKit control bindings comparable to RxCocoa. That gap is why many UIKit teams kept RxSwift, and why Combine-based UIKit code usually drives the view model through plain method calls (`viewModel.queryChanged(text)`) instead of binding control events.

### Choosing between Combine, async/await and AsyncSequence

| Situation | Best fit | Why |
| --- | --- | --- |
| One request, one result | `async` function | Linear code, typed throws, cancellation through the task |
| Several requests in parallel, then combine | `async let` or a task group | Structured, cancels children on failure |
| A stream with one consumer (socket messages, downloads progress) | `AsyncStream` / `AsyncSequence` | Pull-based, isolation checked |
| View state for SwiftUI | `@Observable` | Property-level tracking, no publishers |
| Debounce, throttle, combineLatest of several UI inputs | Combine, or `swift-async-algorithms` | Mature time operators |
| One source, many consumers, late subscribers need the latest value | Combine `CurrentValueSubject` / `@Published`, or an actor that hands out streams | `AsyncStream` is unicast |
| KVO, `NotificationCenter`, `Timer` in an existing Combine codebase | Combine | Built-in publishers, already tested |
| New module in 2026 | async/await plus Observation | Apple's direction, Swift 6 checking |

## Code examples

### Search with debounce in a Combine view model

```swift
import Combine
import Foundation

struct Repo: Decodable, Sendable, Identifiable { let id: Int; let name: String }

protocol RepoSearching: Sendable {
    func search(_ query: String) -> AnyPublisher<[Repo], any Error>
}

@MainActor
final class RepoSearchViewModel: ObservableObject {
    enum State: Equatable { case idle, loading, results([String]), empty, failed(String) }

    @Published var query = ""                 // input, bound to a TextField
    @Published private(set) var state: State = .idle

    init(service: some RepoSearching,
         scheduler: some Scheduler = DispatchQueue.main) {
        $query
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .debounce(for: .milliseconds(300), scheduler: scheduler)
            .removeDuplicates()
            .map { query -> AnyPublisher<State, Never> in
                guard query.count >= 2 else { return Just(State.idle).eraseToAnyPublisher() }
                return service.search(query)
                    // Hop first: the closures below are main-actor isolated and
                    // trap in Swift 6 mode if they run on a URLSession thread.
                    .receive(on: scheduler)
                    .map { $0.isEmpty ? State.empty : .results($0.map(\.name)) }
                    .catch { Just(State.failed($0.localizedDescription)) }   // inner catch
                    .prepend(.loading)
                    .eraseToAnyPublisher()
            }
            .switchToLatest()                     // cancel stale requests
            .assign(to: &$state)
    }
}
```

The order matters: trim, then `debounce`, then `removeDuplicates`, then the request. After the pause, "swift " and "swift" are one query, and a character typed and deleted within the quiet period changes nothing. With `removeDuplicates` before `debounce`, "swift", "swiftx", "swift" are three distinct changes, so the pipeline would send the same request again.

> [!TIP]
> The `scheduler: some Scheduler` parameter has a default value of the main queue. Tests pass a virtual-time scheduler and advance it by 300 ms. The hop after the request uses it too. That single injection point makes the whole pipeline deterministic.

### Form validation with `combineLatest`

```swift
import Combine

@MainActor
final class SignUpViewModel: ObservableObject {
    @Published var email = ""
    @Published var password = ""
    @Published var confirmation = ""

    @Published private(set) var canSubmit = false
    @Published private(set) var passwordHint: String?

    init() {
        let emailValid = $email.map { $0.contains("@") && $0.contains(".") }
        let passwordValid = $password.map { $0.count >= 8 }
        let matches = $password.combineLatest($confirmation).map { $0 == $1 }

        emailValid.combineLatest(passwordValid, matches)
            .map { $0 && $1 && $2 }
            .removeDuplicates()
            .assign(to: &$canSubmit)

        $password
            .map { $0.isEmpty || $0.count >= 8 ? nil : "At least 8 characters" }
            .removeDuplicates()
            .assign(to: &$passwordHint)
    }
}
```

`@Published` replays the current value on subscription, so `combineLatest` has an initial value for every input and `canSubmit` is correct before the user types anything.

### The same search with Observation and a task

```swift
import Foundation
import Observation

protocol AsyncRepoSearching: Sendable {
    func search(_ query: String) async throws -> [Repo]
}

@MainActor
@Observable
final class ObservableRepoSearch {
    enum State: Equatable { case idle, loading, results([String]), empty, failed(String) }

    var query = "" { didSet { queryChanged() } }
    private(set) var state: State = .idle

    @ObservationIgnored private let service: any AsyncRepoSearching
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var lastQuery = ""

    init(service: any AsyncRepoSearching) { self.service = service }

    private func queryChanged() {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed != lastQuery else { return }       // removeDuplicates
        lastQuery = trimmed
        searchTask?.cancel()                              // switchToLatest
        guard trimmed.count >= 2 else { state = .idle; return }

        searchTask = Task { [service] in
            do {
                try await Task.sleep(for: .milliseconds(300))   // debounce
                state = .loading
                let repos = try await service.search(trimmed)
                guard !Task.isCancelled else { return }       // stale result
                state = repos.isEmpty ? .empty : .results(repos.map(\.name))
            } catch is CancellationError {
                // A newer query replaced this one. Do nothing.
            } catch {
                // URLSession reports cancellation as URLError.cancelled, not CancellationError.
                guard !Task.isCancelled else { return }
                state = .failed(error.localizedDescription)
            }
        }
    }
}
```

Each Combine operator becomes a line of ordinary code: the stored `lastQuery` is `removeDuplicates` (checked before the sleep here, because each keystroke also cancels the running request, so going back to an earlier query must load again), cancelling the previous task is `switchToLatest`, and sleeping inside the task is `debounce`. Because the class is `@MainActor`, the `Task` inherits main-actor isolation and all `state` writes are checked by the compiler. One subtle difference: `switchToLatest` really drops the old inner publisher, while cancelling a task is cooperative. If `search` ignores cancellation, the old task can still finish and overwrite newer state, which is why the code checks `Task.isCancelled` before writing.

### Bridging an existing publisher with `.values`

```swift
import Combine
import Foundation

@MainActor
final class ConnectivityBanner {
    private(set) var isOffline = false
    private var task: Task<Void, Never>?

    /// The reachability module still exposes a Combine publisher.
    func start(reachability: AnyPublisher<Bool, Never>) {
        task?.cancel()
        task = Task { [weak self] in         // the loop may never end, so do not hold self
            // buffer keeps changes that arrive between two next() calls. byRequest asks
            // a hot source for unlimited values; keepFull would let it drop at 16.
            let stream = reachability
                .removeDuplicates()
                .buffer(size: 16, prefetch: .byRequest, whenFull: .dropOldest)
                .values
            for await online in stream {
                self?.isOffline = !online
            }
        }
    }

    func stop() { task?.cancel() }   // cancels the underlying subscription too
    deinit { task?.cancel() }
}
```

### Observing an `@Observable` model as a sequence (iOS 26+)

```swift
import Observation

@MainActor
@Observable
final class PlayerModel {
    var score = 0
    var level = 1
}

@MainActor
func logProgress(of player: PlayerModel) async {
    // Yields the initial value, then a new tuple after each transaction
    // that changed score or level. Several writes in one synchronous
    // stretch are coalesced into one element.
    let progress = Observations { (player.score, player.level) }
    for await (score, level) in progress {
        print("score \(score) at level \(level)")
    }
}
```

This replaces `player.$score.combineLatest(player.$level).sink { ... }` for code that only needs to react to model changes, with no subscriptions to store.

## Pitfalls and interview traps

> [!TRAP]
> "`AsyncStream` is the async version of a subject." Partly. It is **unicast**: with two consumers, each value goes to only one of them. For several consumers you need one stream per consumer (an actor that keeps a list of continuations) or a Combine subject.

> [!TRAP]
> Iterating `subject.values` and missing events. The async iterator requests one value at a time. A `PassthroughSubject` that sends while the loop body is running drops that value. Add `.buffer(size:prefetch:whenFull:)` before `.values`, or produce an `AsyncStream` with a buffering policy instead.

> [!WARNING]
> Porting RxSwift `Single.create` to Combine `Future` changes behaviour: Rx is lazy and runs per subscription, `Future` runs at creation and once. Use `Deferred { Future { } }` to keep the original semantics.

> [!TRAP]
> "A `DisposeBag` and a `Set<AnyCancellable>` behave the same." Mostly, but a bare Rx `Disposable` you forget to put in a bag keeps running, while a forgotten `AnyCancellable` cancels immediately. Ports that drop `.disposed(by:)` calls therefore change from "leaks" to "never fires".

> [!WARNING]
> Mixing `@Published` with `@Observable` in one class does not compile: the macro turns stored properties into computed ones, which cannot carry a property wrapper. Marking the property `@ObservationIgnored` compiles but hides its changes, and SwiftUI does not observe `objectWillChange` on an `@Observable` type. Migrate a view model in one step, outputs and view together, or keep it as `ObservableObject` until you can.

> [!TRAP]
> "Debounce in async code is `Task.sleep`." Only if you also cancel the previous task. Without cancellation, every keystroke still fires a request, just 300 ms later.

## Interview questions

### Q1. How do you bind a SwiftUI or UIKit view to a Combine view model?

In SwiftUI, the view model is an `ObservableObject` with `@Published` outputs, owned by the view with `@StateObject` (or injected with `@ObservedObject`). Inputs are either `@Published` properties bound with `$viewModel.query` or methods the view calls. Pipelines inside the view model are set up in `init` and end in `assign(to: &$output)`, so there are no cancellables to manage. In UIKit, the view controller subscribes to the outputs in `viewDidLoad` with `sink { [weak self] in ... }` after `receive(on: DispatchQueue.main)`, stores the cancellables in a set it owns, and forwards control events as method calls or by writing to `@Published` inputs. The view model never imports UIKit, which keeps it testable.

### Q2. Walk me through a search-as-you-type pipeline and justify each operator.

Start from the query input. `map` trims whitespace. `debounce(for: 300 ms)` waits for a pause in typing. `removeDuplicates` after it drops repeats, so trailing spaces or quick edits back to the same text do not trigger work. `filter` or a guard ignores queries that are too short. `map` turns the query into an inner publisher: the request, mapped to a state, with `catch` that converts an error into an error state and `prepend(.loading)`. `switchToLatest` cancels the previous request so a slow, stale response can never overwrite a newer one. `receive(on: DispatchQueue.main)`, placed right after the request, moves delivery to the main thread, and `assign(to: &$state)` writes the output. The two answers interviewers listen for are "the catch is on the inner publisher" and "switchToLatest, not flatMap, because results must be for the latest query".

### Q3. How would you implement form validation reactively?

Each field is a `@Published` input mapped to a validity publisher. `combineLatest` merges the validity publishers and maps to a single `canSubmit` boolean, with `removeDuplicates` so the button does not redraw on every keystroke. Field-level messages are separate pipelines that map one input to an optional hint. Because `@Published` replays its current value, `combineLatest` has an initial value for every input and the derived state is correct immediately. I keep the validation rules as plain pure functions (`isValidEmail(_:)`) called from the `map`s, so the rules are unit-tested without Combine, and the reactive layer only wires them.

### Q4. Map the main RxSwift types to Combine.

`Observable` maps to `AnyPublisher<T, any Error>`, with the difference that Combine has typed failures. `Single` maps to a publisher that emits once, ideally `Deferred { Future }` to keep laziness. `Completable` is `AnyPublisher<Never, E>`. `PublishSubject` and `BehaviorSubject` map to `PassthroughSubject` and `CurrentValueSubject`; RxRelay's relays map to those subjects with `Never` failure, though Combine subjects can still be completed. `DisposeBag` maps to `Set<AnyCancellable>`, `observe(on:)` to `receive(on:)`, `flatMapLatest` to `map` plus `switchToLatest`, and `concatMap` to `flatMap(maxPublishers: .max(1))`. Gaps: Combine has no `ReplaySubject`, no `withLatestFrom`, no `share(replay:)` and no RxCocoa-style control bindings, so a port needs a few small custom operators or a design change.

### Q5. What is an RxCocoa `Driver`, and what is the Combine equivalent?

A `Driver` is an observable trait for driving UI. It guarantees three things: it never errors (you must provide a fallback when converting with `asDriver(onErrorJustReturn:)`), it delivers on the main scheduler, and it shares side effects and replays the latest element to new subscribers, like `share(replay: 1, scope: .whileConnected)`. In Combine you get the same guarantees by handling errors (`replaceError` or `catch`), adding `receive(on: DispatchQueue.main)`, and sharing with replay. In practice the idiomatic Combine answer is a `@Published` output property on the view model: it never fails, holds the latest value, replays it to new subscribers, and you apply `receive(on:)` before assigning to it.

### Q6. What changes semantically when you port RxSwift code to Combine?

Five things. Back pressure: Combine honours demand, so operators like `flatMap(maxPublishers:)` and `.values` can drop values from hot sources that Rx would have delivered. Typed errors: every chain has a `Failure` type, which forces `mapError` and `setFailureType` work that Rx never needed. Laziness: Rx `Single.create` is lazy, `Future` is eager. Lifetime: an `AnyCancellable` cancels when released, while a forgotten Rx `Disposable` keeps running. Missing operators: `withLatestFrom`, `ReplaySubject` and UI bindings must be written or replaced. I would port module by module behind an interface, with tests that pin down event order and error behaviour before the port, because most regressions are about timing, not compile errors.

### Q7. When do you pick Combine, async/await or AsyncSequence today?

`async` functions for request and response work; `async let` and task groups for parallel work; `AsyncSequence` or `AsyncStream` for a stream with one consumer; `@Observable` for view state. Combine stays where it is clearly better: composing several time-based UI inputs (`debounce`, `throttle`, `combineLatest`, `switchToLatest`), multicasting one source to many consumers with replay, and code that already uses Combine's KVO, `NotificationCenter` and `Timer` publishers. The swift-async-algorithms package narrows that gap with `debounce`, `combineLatest` and `merge` for async sequences, so in a new module I would try that first and accept Combine only where the async version is clearly harder to read.

### Q8. How do you bridge between Combine and async/await in both directions?

From Combine to async: `publisher.values` gives an `AsyncPublisher` or `AsyncThrowingPublisher`, iterated with `for await` inside a task; cancelling the task cancels the subscription. Watch demand: the iterator requests one value at a time, so put `.buffer` in front of hot sources. For a single value, `try await publisher.values.first(where: { _ in true })` works, or a small `async` extension. From async to Combine: wrap the call in `Deferred { Future { promise in Task { promise(.success(await work())) } } }`. `Deferred` gives laziness and correct retry; the `Task` is unstructured, so cancellation of the Combine subscription does not cancel it unless you keep a handle and cancel it from `handleEvents(receiveCancel:)`. I keep these bridges in one small file so the Swift 6 sendability exceptions they need are reviewed once.

### Q9. How would you migrate a Combine view model to Observation?

In steps, one screen at a time. First, make the services async: their Combine methods become thin adapters over async implementations, so other callers keep working. Second, rewrite the view model as an `@Observable` `@MainActor` class: `@Published` outputs become stored properties, pipelines become methods and tasks (debounce as a cancelled task plus `Task.sleep`, `switchToLatest` as cancelling the previous task, `combineLatest` as a computed property derived from stored inputs). Third, update the view: `@StateObject` becomes `@State`, `@ObservedObject` becomes a plain property or `@Bindable` when you need bindings, `@EnvironmentObject` becomes `@Environment(Type.self)`. Fourth, port the tests from scheduler-driven Combine tests to async tests. The view model and its view must move together, because SwiftUI does not observe `@Observable` changes through `objectWillChange`.

### Q10. What happens here, and what is the lesson for migration?

```swift
import Foundation

let (stream, continuation) = AsyncStream.makeStream(of: Int.self)

let a = Task { for await v in stream { print("A", v) } }
let b = Task { for await v in stream { print("B", v) } }

try await Task.sleep(for: .milliseconds(50))
for v in 1...4 { continuation.yield(v) }
continuation.finish()
_ = await (a.value, b.value)
```

Each value prints once, as either `A` or `B`, in no specified order, for example `A 1`, `B 2`, `A 3`, `B 4`. Neither task sees all four values. `AsyncStream` is unicast and is not designed for several concurrent iterators: they compete for elements instead of each receiving all of them, so treat this code as a bug, not a pattern. If you port a `PassthroughSubject` with two subscribers to a single `AsyncStream`, half the events disappear from each consumer. For fan-out you need one stream per consumer, typically an actor that stores continuations and yields to all of them, or you keep the subject.

### Q11. How do you implement debounce, throttle and combineLatest without Combine?

Debounce: keep a reference to the pending task, cancel it on each new input, and start a new task that sleeps for the interval before doing the work. Throttle: remember the time of the last emission and drop or defer inputs that arrive within the window. CombineLatest: in an `@Observable` model you usually do not need it, because a computed property that reads the inputs is re-evaluated whenever SwiftUI renders, and Observation tracks the underlying stored properties. For real async sequences, the swift-async-algorithms package provides `debounce(for:)`, `combineLatest`, `merge` and `zip`, and a throttle that is still underscored (`_throttle(for:)`). The time-based ones accept a clock, which also solves testability: you pass a test clock in tests.

### Q12. What is `withObservationTracking`, and how does the `Observations` sequence relate to it?

`withObservationTracking(_:onChange:)` runs a closure, records every `@Observable` property it reads, and calls `onChange` once, the next time any of them is about to change (it fires in `willSet`, like `@Published`). It is one-shot, so to keep observing you re-register inside `onChange`, which is easy to get wrong (iOS 27 adds `withContinuousObservation`, which re-registers for you). `Observations` (iOS 26+) wraps that loop in an `AsyncSequence`: it evaluates your closure, yields the value, and yields again after each transaction that changes a tracked property, delivering the value after the change and coalescing several synchronous writes into one element. It is the natural replacement for `$a.combineLatest($b).sink` when code outside SwiftUI needs to react to model state. For apps that support iOS 17 and 18, `withObservationTracking` with re-registration or keeping Combine for that path are the options.

### Q13. Which parts of a reactive codebase would you deliberately not migrate?

Code that is stable, well tested and rarely changed, where a migration only adds risk. Pipelines whose value is precise timing composition, such as a gesture or text input stream with `debounce`, `throttle`, `combineLatest` and `switchToLatest`, which are compact and readable in Combine and become hand-written state machines without it. Multicast with replay, where Combine subjects are simpler than an actor managing continuations. And integration points with system publishers (KVO on `AVPlayer`, `NotificationCenter`) that already work. I set a rule for new code (async first) and migrate old code only when a screen is being changed anyway, with the migration costed as part of that work, not as a standalone rewrite.

### Q14. How do you test reactive view models, and how does that change after migration?

For Combine: inject a fake service returning `Just`, `Fail` or a subject, inject a virtual-time scheduler, send inputs, advance time, and assert the recorded outputs or the `@Published` values. I always include a test that sends an error and then another input, to prove the pipeline survives errors. For the async and Observation version: inject an async fake service and, if time matters, an injected `Clock` (or a short sleep interval through a parameter), call the input method, await the task handle the view model exposes for testing, and assert state. Swift Testing's `confirmation` is useful to assert that a callback fired a certain number of times. The test cases stay identical across the migration, which is exactly how you prove behaviour did not change: port the tests first, run them against the old implementation, then swap the implementation.

### Q15. A team lead asks whether to rewrite an RxSwift app in Combine. What is your advice?

Do not do a lateral rewrite from RxSwift to Combine in 2026. Both are reactive push frameworks, and Combine is not receiving new features, so you would pay the full migration cost and still have a reactive codebase to migrate again. If the app is healthy on RxSwift 6, keep it, upgrade within RxSwift, and set the rule that new modules use async/await and Observation, with small adapters at the boundary (`Single` to `async` and back). Migrate a module when it is being substantially changed, starting at the leaves: networking and persistence services first, then view models, then views. Measure progress by the number of modules that no longer import RxSwift. The deciding factors are team fluency, the cost of strict concurrency checking with untyped Rx schedulers, and hiring: fewer new engineers read Rx fluently each year.

> [!SENIOR]
> The strongest answer about migration is about risk, not syntax: pin behaviour with tests first, migrate behind stable interfaces, keep a reversible step at each stage, and tie the work to feature changes so it never becomes an unfunded rewrite.

## Problem solving

### Problem 1: Fan-out broadcaster with `AsyncStream`

Build an actor that lets any number of consumers subscribe to a stream of `Event` values. Each consumer receives every event sent after it subscribed. A consumer that stops iterating must be removed.

#### Solution

```swift
import Foundation

struct Event: Sendable { let name: String }

actor Broadcaster {
    private var continuations: [UUID: AsyncStream<Event>.Continuation] = [:]

    func subscribe() -> AsyncStream<Event> {
        let id = UUID()
        let (stream, continuation) = AsyncStream.makeStream(
            of: Event.self,
            bufferingPolicy: .bufferingNewest(100)
        )
        continuation.onTermination = { [weak self] _ in
            guard let self else { return }
            Task { await self.remove(id) }
        }
        continuations[id] = continuation
        return stream
    }

    func send(_ event: Event) {
        for continuation in continuations.values {
            continuation.yield(event)
        }
    }

    func finish() {
        for continuation in continuations.values { continuation.finish() }
        continuations.removeAll()
    }

    private func remove(_ id: UUID) {
        continuations[id] = nil
    }
}
```

Each subscriber gets its own `AsyncStream`, which fixes the unicast problem. The actor serialises access to the dictionary. `onTermination` fires when the consumer's task is cancelled or the loop exits, and removes the continuation so it does not leak. The buffering policy bounds memory for slow consumers, at a price: a consumer more than 100 events behind loses the oldest ones, so use `.unbounded` if none may be lost. This is the async replacement for a `PassthroughSubject` with several subscribers.

### Problem 2: `withLatestFrom` for Combine

Implement `withLatestFrom(_:)`: when the upstream (for example a submit button) emits, combine it with the latest value of another publisher (the form state). Emissions of the other publisher alone must not produce output.

#### Solution

```swift
import Combine

extension Publisher {
    func withLatestFrom<Other: Publisher>(
        _ other: Other
    ) -> AnyPublisher<(Output, Other.Output), Failure> where Other.Failure == Failure {
        // Number each trigger, so a new trigger can be told apart
        // from a change in `other`.
        let triggers = self
            .scan((0, Output?.none)) { state, value in (state.0 + 1, value) }

        // Start with nil, so a trigger that fires too early is consumed and dropped.
        let latest = other.map { Optional($0) }.prepend(nil)

        return latest
            .combineLatest(triggers)
            .removeDuplicates { previous, current in previous.1.0 == current.1.0 }
            .compactMap { latest, trigger -> (Output, Other.Output)? in
                guard let value = trigger.1, let latest else { return nil }
                return (value, latest)
            }
            .eraseToAnyPublisher()
    }
}

// Usage: submitTapped.withLatestFrom(formState).sink { _, form in submit(form) }
```

`combineLatest` emits when either side changes, so a change in `other` alone would re-emit the old trigger. Numbering triggers with `scan` and dropping emissions where the counter did not change keeps only the trigger-driven ones. If the trigger fires before `other` has emitted, it pairs with the initial `nil` and `compactMap` drops it, as RxSwift does. Without that `nil`, `combineLatest` would hold the trigger and emit it later, when `other` first changed. One difference remains: `combineLatest` finishes only when both sides have finished, while RxSwift's operator finishes with the trigger.

### Problem 3: Migrate a Combine pipeline

Rewrite this pipeline without Combine, keeping behaviour: reload when either the selected category or a refresh trigger changes, cancel in-flight loads, show errors without stopping.

```swift
import Combine

// Existing code to migrate.
// $category.combineLatest(refresh.prepend(()))
//     .map { category, _ in api.items(category).catch { _ in Just([]) } }
//     .switchToLatest()
//     .receive(on: DispatchQueue.main)
//     .assign(to: &$items)
```

#### Solution

```swift
import Observation

protocol ItemsAPI: Sendable {
    func items(_ category: String) async throws -> [String]
}

@MainActor
@Observable
final class ItemsModel {
    var category = "all" { didSet { if category != oldValue { reload() } } }
    private(set) var items: [String] = []
    private(set) var errorMessage: String?

    @ObservationIgnored private let api: any ItemsAPI
    @ObservationIgnored private(set) var loadTask: Task<Void, Never>?

    init(api: any ItemsAPI) {
        self.api = api
        reload()                         // prepend(()): load once at start
    }

    func refresh() { reload() }          // the refresh trigger

    private func reload() {
        loadTask?.cancel()               // switchToLatest
        let category = self.category
        loadTask = Task { [api] in
            do {
                let result = try await api.items(category)
                guard !Task.isCancelled else { return }
                items = result
                errorMessage = nil
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }   // e.g. URLError.cancelled
                items = []               // catch { Just([]) }
                errorMessage = error.localizedDescription
            }
        }
    }
}
```

`combineLatest` of two triggers becomes "call `reload()` from both places". `switchToLatest` becomes cancelling the previous task, plus a `Task.isCancelled` check so a service that ignores cancellation cannot overwrite newer data. `receive(on: main)` disappears because the class is main-actor isolated and the compiler checks it. Exposing `loadTask` lets tests `await model.loadTask?.value` before asserting.

## Recap

- Combine view models: `@Published` inputs and outputs, pipelines in `init`, `assign(to: &$output)` at the end, error handling inside the per-request publisher.
- Search: trim, `debounce`, `removeDuplicates`, request with `receive(on: main)`, inner `catch` and `prepend(.loading)`, then `switchToLatest`.
- RxSwift maps closely to Combine, but watch back pressure, typed errors, eager `Future`, cancel-on-release and missing operators (`withLatestFrom`, replay).
- `Driver` equals "no errors, main thread, shared with replay"; in Combine that is usually a `@Published` output.
- Use `async` for one result, task groups for parallel work, `AsyncSequence` for single-consumer streams, `@Observable` for view state, Combine for complex time-based composition and multicast.
- `.values` requests one value at a time; buffer hot sources (`prefetch: .byRequest`). `AsyncStream` is unicast; fan out with one stream per consumer.
- Migrate screen by screen: async services first, then `@Observable` view model and view together, tests ported first to pin behaviour.
- Do not rewrite RxSwift into Combine in 2026; move new code to async/await and Observation and migrate old code when it changes.
