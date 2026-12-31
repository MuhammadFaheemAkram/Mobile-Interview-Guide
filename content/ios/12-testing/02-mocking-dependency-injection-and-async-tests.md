---
title: Mocking, Dependency Injection & Async Tests
summary: Designing iOS code for testability, choosing the right test double, stubbing the network with URLProtocol, and testing async, actor, Combine, time-based and persistence code without flakiness.
level: advanced
tags: [ios, testing, mocking, dependency-injection, async-await, actors, combine, clocks, core-data, swiftdata]
checked: 2026-12-23
---

## Overview

A unit test passes every time on a laptop. On the CI machine it fails about once a day, and somebody presses "re-run":

```swift
@MainActor
@Test func showsTripsAfterAppearing() async throws {
    let sut = TripListModel(api: StubTripAPI(trips: [.sample]))
    sut.onAppear()                                 // starts a Task inside
    try await Task.sleep(for: .milliseconds(100))  // should be enough
    #expect(sut.trips.count == 1)
}
```

The usual first fix is to change 100 to 500. The failures become rarer, the suite becomes slower, and one day the CI machine is busy for 600 milliseconds. The test waits for an amount of time and hopes that the work is done by then. No number is right here, because `onAppear()` starts a `Task` that nobody outside can await. The problem is in the model's design, and the test only shows it.

Most iOS code is hard to test for the same kind of reason: it reaches out to the network, the disk, the clock, `UUID()`, singletons and the main thread directly.

Senior interviews probe three things here:

- **Design**: can you introduce seams (protocols, closures, clocks) so that every outside dependency is injectable, without turning the codebase into a forest of one-implementation protocols?
- **Vocabulary**: do you know the difference between a stub, a spy, a mock and a fake, and when each is the right tool?
- **Concurrency**: can you test async functions, actors, `@MainActor` view models, Combine pipelines and debounced or delayed logic **deterministically**, in parallel, on a slow CI machine?

## How it works under the hood

### Seams: where tests take control

A **seam** is a place where you can change behaviour without editing the code under test. In Swift the common seams are:

| Seam | Example | Good for |
| --- | --- | --- |
| **Protocol** | `protocol ProfileService { func profile(id: String) async throws -> Profile }` | Collaborators with several related methods, shared across features |
| **Closure** | `let now: @Sendable () -> Date` | Single functions: time, IDs, random numbers, feature checks |
| **Struct of closures** | `struct APIClient { var fetch: @Sendable (Request) async throws -> Data }` | Dependencies where tests override one endpoint, no protocol boilerplate |
| **Generic parameter** | `final class Poller<C: Clock<Duration>>` | Performance-sensitive code, static dispatch |
| **Task-local value** | `@TaskLocal static var locale` | Ambient context, scoped per test |

Inject through the **initialiser** by default. It makes dependencies visible, keeps objects immutable and lets the compiler tell you when a dependency is missing. Default arguments (`init(clock: any Clock<Duration> = ContinuousClock())`) keep production call sites short.

### The things you must inject

Non-determinism always comes from a short list. If the code under test touches any of these directly, the test cannot control it:

- **Time**: `Date()`, `Task.sleep`, `DispatchQueue.asyncAfter`, `Timer`, debounce and throttle. Inject a `Date` provider and a `Clock`.
- **Identity and randomness**: `UUID()`, `Int.random`, `shuffled()`. Inject a generator.
- **I/O**: `URLSession`, `FileManager`, `UserDefaults.standard`, the Keychain, Core Data or SwiftData stores.
- **Environment**: `Locale.current`, `TimeZone.current`, `Calendar.current`, feature flags, app version.
- **Global state**: singletons, `NotificationCenter.default`.

### Test doubles

The vocabulary comes from Gerard Meszaros; interviewers expect you to use it precisely.

| Double | What it does | Verifies | Example |
| --- | --- | --- | --- |
| **Dummy** | Fills a parameter, never used | Nothing | An unused delegate |
| **Stub** | Returns canned answers | Nothing; you assert on the system's output | `profile(id:)` always returns a fixed profile |
| **Spy** | A stub that also records calls | You assert on the recorded calls afterwards | Records every analytics event sent |
| **Mock** | Pre-programmed with expectations, fails itself if calls differ | The interaction, inside the double | Expects `save` exactly once with these arguments |
| **Fake** | A working lightweight implementation | Behaviour, through real usage | In-memory repository, in-memory Core Data store |

In everyday iOS code most "mocks" are actually spies. The distinction matters for **what you assert**: state-based tests (stub or fake, assert on output) survive refactoring better than interaction-based tests (mock or spy, assert on calls), which break when you change how the work is done even if the result is the same. Use interaction checks where the interaction **is** the behaviour: an analytics event was sent, a payment was submitted once.

### How URLProtocol stubbing works

`URLSession` does not talk to the network directly. For each task it asks its configuration's `protocolClasses`, in order, whether they can handle the request (`canInit(with:)`). The first that says yes is **instantiated by the session** and drives the load: `startLoading()` reports a response, data and completion to its `client`. Built-in classes handle HTTP, HTTPS, file and data URLs.

```mermaid
sequenceDiagram
  participant Code as "Code under test"
  participant Session as "URLSession"
  participant Stub as "StubURLProtocol"
  Code->>Session: "data for request"
  Session->>Stub: "canInit with request?"
  Stub-->>Session: "true"
  Session->>Stub: "init, then startLoading"
  Stub->>Session: "didReceive response, didLoad data, didFinishLoading"
  Session-->>Code: "data and response"
```

Registering a stub class in a session configuration means the code under test uses a real `URLSession`, real request building, real decoding and real error mapping, with no network. Two consequences shape the implementation:

- The session creates the protocol instance itself, so you cannot pass it a handler. Stubs usually keep handlers in **static** storage, which is a problem with parallel tests. Route by something in the request (a per-test header, a unique host) to keep tests independent.
- The request seen by the protocol usually has `httpBody` set to `nil`; the body has been converted to `httpBodyStream`. Read the stream if you need to assert on the body.

### Async tests and actors

Both test frameworks support `async` tests natively. An `async throws` test simply `await`s the code under test; the runner waits for the test's task to finish. This removes most expectations.

What is still hard:

- **Unstructured tasks**: a view model method that does `Task { await load() }` and returns immediately. The test has nothing to await. Fix the design: make the method `async`, or keep and expose the `Task` handle.
- **Ordering**: two pieces of concurrent work completing in different orders on different runs. Tests should not depend on that order unless the code guarantees it.
- **Actor reentrancy**: while an actor method is suspended at an `await`, other calls can run on the actor. Tests should cover state that changes across suspension points (for example two concurrent token refreshes).
- **Main actor**: mark tests that touch `@MainActor` types with `@MainActor` so the test function itself runs on the main actor and can call them synchronously.

### Time in tests

Real time is the main source of flaky tests. "Wait 0.5 s for the debounce" fails on a loaded CI machine and makes the suite slow when it passes. Swift 5.7 introduced the `Clock` protocol (`ContinuousClock`, `SuspendingClock`), with `sleep(for:)` and `now`. If production code sleeps through an injected `any Clock<Duration>`, tests can substitute:

- An **immediate clock**: every sleep returns at once. Good when you only care that the work happens, not when.
- A **controlled clock** (often called a test clock): sleeps suspend until the test calls `advance(by:)`. Good for debounce, throttle, timeouts and retry backoff, where you need to assert what happens before and after a deadline.

The open-source `swift-clocks` package provides both (`ImmediateClock`, `TestClock`); writing a simple version yourself is a good interview exercise.

### Persistence in tests

Do not mock Core Data or SwiftData. Use the real framework with a store that lives only in memory, as a **fake**:

- **Core Data**: point the persistent store description at `/dev/null` (an SQLite store that is never written to disk) or use `NSInMemoryStoreType`. The `/dev/null` approach keeps SQLite semantics such as uniqueness constraints and batch operations, which the in-memory store type does not fully support. Load the `NSManagedObjectModel` once and share it, otherwise several models claiming the same entity classes produce warnings and odd behaviour.
- **SwiftData**: `ModelConfiguration(isStoredInMemoryOnly: true)` and a fresh `ModelContainer` per test.

## Code examples

### Constructor injection with closures and protocols

```swift
import Foundation
import Observation

protocol ProfileService: Sendable {
    func profile(id: String) async throws -> Profile
}

struct Profile: Equatable, Sendable {
    let id: String
    let name: String
}

@MainActor
@Observable
final class ProfileViewModel {
    enum State: Equatable { case idle, loading, loaded(Profile, fetchedAt: Date), failed }

    private(set) var state: State = .idle
    private let service: any ProfileService
    private let now: @Sendable () -> Date

    init(service: any ProfileService, now: @escaping @Sendable () -> Date = Date.init) {
        self.service = service
        self.now = now
    }

    func load(id: String) async {
        state = .loading
        do {
            let profile = try await service.profile(id: id)
            state = .loaded(profile, fetchedAt: now())
        } catch {
            guard !Task.isCancelled else { return }   // cancelled is not failed
            state = .failed
        }
    }
}
```

### A spy and a stub, written by hand

```swift
import Testing
import Foundation

final class ProfileServiceSpy: ProfileService, @unchecked Sendable {
    // Protected by the lock; tests read it after awaiting the work.
    private let lock = NSLock()
    private var _requestedIDs: [String] = []
    var requestedIDs: [String] { lock.withLock { _requestedIDs } }

    let result: Result<Profile, any Error>
    init(result: Result<Profile, any Error>) { self.result = result }

    func profile(id: String) async throws -> Profile {
        lock.withLock { _requestedIDs.append(id) }
        return try result.get()
    }
}

@MainActor
struct ProfileViewModelTests {
    let fixedDate = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func loadSuccessPublishesProfile() async {
        let profile = Profile(id: "42", name: "Ana")
        let spy = ProfileServiceSpy(result: .success(profile))
        let sut = ProfileViewModel(service: spy, now: { [fixedDate] in fixedDate })

        await sut.load(id: "42")

        #expect(sut.state == .loaded(profile, fetchedAt: fixedDate))
        #expect(spy.requestedIDs == ["42"])
    }

    @Test func loadFailurePublishesFailed() async {
        struct Offline: Error {}
        let sut = ProfileViewModel(service: ProfileServiceSpy(result: .failure(Offline())))

        await sut.load(id: "42")

        #expect(sut.state == .failed)
    }
}
```

The test suite is `@MainActor`, so its tests call the main-actor view model synchronously and read `state` without hopping.

### A URLProtocol stub that is safe in parallel tests

```swift
import Foundation
import Synchronization   // iOS 18+; use a lock on older targets

final class StubURLProtocol: URLProtocol {
    typealias Handler = @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)

    // Handlers keyed by a token, so parallel tests never see each other's stubs.
    private static let handlers = Mutex<[String: Handler]>([:])
    static let tokenHeader = "X-Test-Token"

    static func register(_ handler: @escaping Handler) -> String {
        let token = UUID().uuidString
        handlers.withLock { $0[token] = handler }
        return token
    }

    static func unregister(_ token: String) {
        handlers.withLock { $0[token] = nil }
    }

    // Claim every request of the stubbed session, so nothing can reach the network.
    override class func canInit(with request: URLRequest) -> Bool { true }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let token = request.value(forHTTPHeaderField: Self.tokenHeader) ?? ""
        guard let handler = Self.handlers.withLock({ $0[token] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

extension URLSession {
    /// A session whose requests all carry the test's token.
    static func stubbed(token: String) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubURLProtocol.self]
        config.httpAdditionalHeaders = [StubURLProtocol.tokenHeader: token]
        return URLSession(configuration: config)
    }
}
```

A test registers its handler, builds the client with `URLSession.stubbed(token:)`, and unregisters at the end. The real request building, status-code handling and decoding all run.

### Testing Combine without sleeping

```swift
import Combine
import Testing

final class SearchModel {
    @Published var query = ""
    let results: AnyPublisher<[String], Never>

    init(search: @escaping (String) -> [String]) {
        results = _query.projectedValue   // `$query` would read self before `results` is set
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .removeDuplicates()
            .filter { !$0.isEmpty }
            .map(search)
            .eraseToAnyPublisher()
    }
}

struct SearchModelTests {
    @Test func emitsResultsForNonEmptyDistinctQueries() {
        let model = SearchModel { ["\($0)-1", "\($0)-2"] }

        // The pipeline has no schedulers, so it emits synchronously:
        // subscribe first, send inputs, assert. Nothing to wait for.
        var emissions: [[String]] = []
        let cancellable = model.results.sink { emissions.append($0) }
        model.query = "swift"
        model.query = " swift "   // duplicate after trimming: filtered
        model.query = ""          // empty: filtered
        model.query = "ios"
        cancellable.cancel()

        #expect(emissions == [["swift-1", "swift-2"], ["ios-1", "ios-2"]])
    }
}
```

For pipelines with `debounce` or `receive(on:)`, inject the scheduler (a type-erased scheduler such as `AnySchedulerOf<DispatchQueue>` from the open-source combine-schedulers package) and use an immediate or test scheduler in tests, the same idea as injecting a clock.

### In-memory Core Data and SwiftData

```swift
import CoreData
import SwiftData

@MainActor
enum TestStores {
    // Load the model once: several models for the same classes confuse Core Data.
    static let model: NSManagedObjectModel = {
        let url = Bundle.main.url(forResource: "Model", withExtension: "momd")!
        return NSManagedObjectModel(contentsOf: url)!
    }()

    static func coreDataContainer() throws -> NSPersistentContainer {
        let container = NSPersistentContainer(name: "Model", managedObjectModel: model)
        let description = NSPersistentStoreDescription(url: URL(fileURLWithPath: "/dev/null"))
        container.persistentStoreDescriptions = [description]   // SQLite, never on disk
        var loadError: (any Error)?
        container.loadPersistentStores { _, error in loadError = error }
        if let loadError { throw loadError }
        return container
    }

    static func swiftDataContainer() throws -> ModelContainer {
        let config = ModelConfiguration(isStoredInMemoryOnly: true)
        return try ModelContainer(for: TodoItem.self, configurations: config)
    }
}

@Model
final class TodoItem {
    var title: String
    var isDone = false
    init(title: String) { self.title = title }
}
```

`loadPersistentStores` calls its completion synchronously for SQLite stores by default, which is why the error can be read right after it.

## Pitfalls and interview traps

> [!TRAP]
> "I'll add `try await Task.sleep(for: .milliseconds(100))` so the task finishes." That is a race with a timeout. It fails on a slow CI machine and wastes time on a fast one. Await the work itself, expose the task handle, or control time with an injected clock.

> [!TRAP]
> "Protocol for everything." One-implementation protocols for every class add indirection without value. Introduce a seam at **boundaries** (network, persistence, time, system frameworks, other modules), not between every pair of classes. Value types and pure functions need no doubles at all.

> [!WARNING]
> A static `URLProtocol` handler shared by all tests passes when tests run one at a time and fails randomly when Swift Testing runs them in parallel. Key handlers per test, as in the example above.

> [!TRAP]
> "Mock Core Data's `NSManagedObjectContext`." You end up testing your mock. Use a real container with an in-memory or `/dev/null` store: it is fast, and it catches real faults, constraints and threading mistakes.

> [!TRAP]
> Asserting `request.httpBody` inside a `URLProtocol` stub usually sees `nil`. The loading system moves the body to `httpBodyStream`. Read the stream to check the body.

> [!WARNING]
> `Task.yield()` loops ("yield ten times and the state should be updated") depend on scheduler behaviour and are flaky on multi-core machines. If you must test code that spawns unstructured work, change the design, or use a serial executor for the test such as `withMainSerialExecutor` from the open-source swift-concurrency-extras package.

## Interview questions

### Q1. What makes code testable, and how do you introduce seams into legacy code?

Code is testable when everything that varies outside the logic itself can be controlled from a test: time, identity, randomness, I/O, environment and global state. The logic receives those through **seams** (protocols, closures, generics or task-locals), usually via the initialiser.

In legacy code with singletons everywhere, I do it without a rewrite:

1. **Wrap the singleton at the use site**: add an initialiser parameter with a default value, `init(api: APIClient = .shared)`. Production code is unchanged; tests pass a double.
2. **Extract a narrow protocol or closure** with only the methods this class uses, not the singleton's full surface.
3. **Characterisation tests** first: pin down current behaviour, even if odd, before refactoring.
4. **Push side effects to the edges**: extract pure functions (formatting, validation, state reduction) from methods that mix logic and I/O. Pure functions need no doubles.

The goal is not 100% injection; it is that the logic worth testing can be exercised without the outside world.

### Q2. Protocols or closures for dependencies?

Both are good; choose by shape.

**Protocols** fit collaborators with several related operations (a repository with fetch, save and delete), shared by many features, where a named type documents the contract. Costs: boilerplate for each double, existential overhead with `any`, and the temptation to create one-implementation protocols everywhere.

**Closures** fit single operations: `now: () -> Date`, `makeID: () -> UUID`, `isEnabled: (Flag) -> Bool`. A **struct of closures** (`struct APIClient { var fetchUser: (ID) async throws -> User }`) scales the idea to a service: tests override just the endpoint they need, no mock class required, and preview or "unimplemented" values are easy to provide.

Trade-offs of closures: closure properties lose argument labels, cannot be generic or overloaded, and their captures need care for `Sendable`. I usually use protocols at module boundaries and closures for small environmental dependencies.

### Q3. What is the difference between a stub, a spy, a mock and a fake?

- A **stub** returns canned answers. You assert on what the system under test did with them.
- A **spy** is a stub that records how it was called, so the test can assert on the calls afterwards.
- A **mock** is set up with expectations before the act, and verifies itself: it fails if the calls do not match.
- A **fake** is a real, simplified implementation: an in-memory repository, an in-memory Core Data store, a local HTTP server.
- A **dummy** only fills a parameter.

Why it matters: stubs and fakes lead to **state-based** tests that assert on outcomes and survive refactoring. Spies and mocks lead to **interaction-based** tests that break whenever the implementation changes how it achieves the same result. I default to stubs and fakes, and use spies only where the call is the behaviour, such as "analytics event sent once" or "payment submitted exactly once".

### Q4. Hand-written or generated mocks?

**Hand-written** doubles are explicit, easy to read and debug, and you design them per test need (a spy that records, a stub that throws). In Swift, with no runtime mocking like Mockito, they are the default. Their cost is boilerplate that grows with protocol size and must be updated when protocols change.

**Generated** doubles come from code generation (Sourcery templates, Mockolo) or from macros (libraries that generate spies from a `@Spyable` or `@Mockable` annotation). They remove boilerplate and stay in sync with the protocol automatically. Costs: another build step or dependency, generated APIs that encourage interaction-heavy tests, and slower builds with large macro use.

My rule: hand-write fakes for important boundaries (an in-memory repository is worth owning), generate spies for large, stable protocols with many methods, and keep protocols small so neither is painful.

### Q5. How do you stub networking in unit tests?

Two levels:

1. **Above `URLSession`**: inject a protocol or closure (`HTTPClient`) and stub it. Fast and simple, good for view model and use case tests.
2. **At `URLSession`**: register a `URLProtocol` subclass in `URLSessionConfiguration.protocolClasses`. The session calls `canInit(with:)`, instantiates your class and calls `startLoading()`, where you deliver a stubbed `HTTPURLResponse` and `Data` through `client`. The real client code runs: URL building, headers, status code handling, decoding and error mapping.

I use level 2 for testing the networking layer itself, and level 1 everywhere else.

Pitfalls: the session instantiates the protocol, so handlers are typically static, which breaks parallel tests; key them by a per-test token header or host. `httpBody` is usually `nil` inside the protocol; read `httpBodyStream`. Use an ephemeral configuration so caches and cookies do not leak between tests. And never let unit tests hit a real server.

### Q6. How do you test an async throwing function, including cancellation?

Mark the test `async throws` and `await` the call. For errors:

```swift
@Test func notFoundMapsToDomainError() async {
    let sut = UserRepository(client: .stub(status: 404))
    await #expect(throws: RepositoryError.notFound) {
        try await sut.user(id: "1")
    }
}
```

For cancellation, start the work in a task, cancel it, and check the outcome. To make it deterministic, the stub must suspend until cancelled rather than finish immediately:

```swift
@Test func cancellingStopsTheRequest() async {
    let sut = UserRepository(client: .neverResponds)   // awaits until cancelled
    let task = Task { try await sut.user(id: "1") }
    task.cancel()
    await #expect(throws: CancellationError.self) { try await task.value }
}
```

The stub implements "never responds" with `try await Task.sleep(for: .seconds(3600))`, which throws `CancellationError` promptly when cancelled. No real waiting happens. A real `URLSession` call throws `URLError(.cancelled)` instead, so handle both in production code and, if the repository promises `CancellationError`, test that mapping too.

### Q7. How do you test an actor, including reentrancy?

Calls into an actor from a test are `await`ed like any async call; the test then asserts on returned values or on state read through another `await`.

Reentrancy is the interesting part. While an actor method is suspended at an `await`, other calls can run on the actor and change its state. A classic bug is a token refresher that starts two refresh requests when two calls arrive together. To test it:

1. Use a stub network that **suspends** until the test releases it (a continuation or an `AsyncStream` controlled by the test), and counts calls.
2. Start two concurrent calls with `async let`.
3. Release the stub, await both, and assert that only one network call happened and both callers got the same token.

```swift
@Test func concurrentRefreshesShareOneRequest() async throws {
    let network = GatedTokenAPI()          // counts calls, waits for open()
    let refresher = TokenRefresher(api: network)
    async let a = refresher.validToken()
    async let b = refresher.validToken()
    await network.waitForCalls(1)
    network.open(with: "t1")
    #expect(try await [a, b] == ["t1", "t1"])
    #expect(network.callCount == 1)
}
```

Holding the first call at its suspension point is what keeps the refresh in flight without sleeping. One gap remains: the test cannot see whether the second caller has reached the actor before the gate opens. Correct code passes either way, but broken code can pass now and then, so start several callers or repeat the test.

### Q8. How do you test `@MainActor` view models?

Isolate the test to the main actor: put `@MainActor` on the test function or the whole suite (XCTest test methods and Swift Testing tests both support it). The test then calls the view model synchronously and reads its properties without `await`.

Make the view model's work **awaitable**. Prefer `func load() async` called from SwiftUI's `.task { await viewModel.load() }`, rather than `func onAppear() { Task { ... } }`. Then the test is:

```swift
@MainActor
@Test func loadShowsItems() async {
    let sut = FeedViewModel(api: .stub(items: [.sample]))
    await sut.load()
    #expect(sut.items == [.sample])
}
```

With Swift 6.2's default main-actor isolation enabled in the app module, most types are already `@MainActor`, so tests that touch them must be too; the compiler tells you. Do not use `MainActor.assumeIsolated` in tests to silence errors; it crashes if the assumption is false.

### Q9. What is wrong with this test, and how do you fix it?

```swift
@MainActor
@Test func searchLoadsResults() async throws {
    let sut = SearchViewModel(api: .stub(results: ["a"]))
    sut.queryChanged("sw")                       // starts Task { ... } inside
    try await Task.sleep(for: .milliseconds(300)) // wait for debounce and request
    #expect(sut.results == ["a"])
}
```

It is **flaky and slow**. It races a 300 ms sleep against an unstructured task and real time: on a loaded CI machine the task may not have run yet, and every run costs 300 ms.

Fixes, best first:

1. **Inject a clock** for the debounce (`any Clock<Duration>`) and use an immediate or controlled clock in the test. That removes the real delay; the test still has to await the work, as in 2 or 3.
2. **Expose the work**: store the task in the view model (`private(set) var searchTask: Task<Void, Never>?`) and `await sut.searchTask?.value` in the test. That waits for exactly the work started, no longer.
3. Or make the API async: `func queryChanged(_:) async`, with the view starting it via `.task(id: query)`.

With a controlled clock the test can also assert the debounce itself: nothing is requested after 200 ms, one request after 300 ms.

### Q10. How do you make tests of debounce, timeouts and retries deterministic?

By never using real time in them. Production code sleeps through an injected `Clock`:

```swift
final class Debouncer<C: Clock<Duration>>: Sendable {
    private let clock: C
    private let interval: Duration
    init(clock: C, interval: Duration) { self.clock = clock; self.interval = interval }

    // Callers cancel the previous task, so only the last call gets past the wait.
    func settle() async throws { try await clock.sleep(for: interval) }
}
```

Production passes `ContinuousClock()`. Tests pass either:

- An **immediate clock**, where every `sleep` returns at once (after checking cancellation). Use it when timing is irrelevant to the assertion, such as "after retries, it eventually succeeds".
- A **controlled test clock**, where `sleep` suspends until the test calls `advance(by:)`. Use it when the timing is the behaviour: "no request before 300 ms", "retry waits 1 s, then 2 s, then 4 s", "times out after 10 s".

This also helps Combine: inject the scheduler used by `debounce` and `receive(on:)` and use a test scheduler. The result is tests that run in microseconds and never flake. The same idea applies to `Date()`: inject `now`.

> [!SENIOR]
> Make "no real time in unit tests" a lint or review rule: forbid `Task.sleep`, `Thread.sleep` and `XCTWaiter` with long timeouts in test targets. Teams that adopt this usually cut CI test time and flaky reruns substantially.

### Q11. How do you test a Combine pipeline?

Treat the publisher as a sequence of values and collect them deterministically:

- **Synchronous pipelines** (no schedulers, no network): `sink` into an array, send the inputs, assert. Combine delivers synchronously, so there is nothing to wait for.
- **Pipelines that hop or wait**: inject the scheduler and use an immediate or test scheduler so they become synchronous again. If you truly must wait, `sink` with an expectation that has `expectedFulfillmentCount` and `await fulfillment(of:)`. Converting with `.values` and collecting in a separate `Task` is racy, because the subscription may start after you send the first inputs.

Rules:

- Subscribe **before** sending events; `PassthroughSubject` does not replay. `@Published` replays only the current value.
- **Inject schedulers** for `debounce`, `throttle`, `delay` and `receive(on:)`. Tests use an immediate or test scheduler; otherwise you are back to sleeping.
- Keep the `AnyCancellable` alive for the duration of the test.
- Test pipelines as pure transformations where possible: a function from input publisher to output publisher is easy to drive with a subject.

### Q12. How do you test code that uses `Date()`, `UUID()` and `Locale.current`?

Do not call them directly in the logic. Inject providers:

```swift
struct OrderFactory {
    var now: @Sendable () -> Date = Date.init
    var makeID: @Sendable () -> UUID = UUID.init
    var locale: Locale = .current

    func makeOrder(total: Decimal) -> Order {
        Order(id: makeID(), createdAt: now(),
              display: total.formatted(.currency(code: "EUR").locale(locale)))
    }
}
```

Tests pass a fixed date, a sequential UUID generator (`UUID(uuidString: "00000000-0000-0000-0000-000000000001")!`, then `...02`), and an explicit locale such as `Locale(identifier: "en_GB")`. Then expected values are literals and tests pass the same way on any machine, in any time zone and language.

Also fix the **calendar and time zone** for date arithmetic; a test that computes "tomorrow" can fail around midnight or a daylight-saving change if it uses the machine's time zone.

### Q13. How do you test code that uses Core Data or SwiftData?

Use the real framework with an **in-memory store**, as a fake; mocking contexts tests nothing real.

- **Core Data**: create an `NSPersistentContainer` with a store description pointing at `/dev/null`, which gives an SQLite store that never touches disk and keeps SQLite behaviour such as constraints. Load the managed object model **once** in a static and share it across tests. Each test gets a new container, so tests are isolated and can run in parallel.
- **SwiftData**: `ModelContainer(for: Model.self, configurations: ModelConfiguration(isStoredInMemoryOnly: true))`, one per test, and use its `mainContext` from a `@MainActor` test or a `ModelActor` for background work.

What to test: repository methods (fetch predicates, sorting, uniqueness), migrations (load an old store file from the test bundle and migrate it to a temporary directory), and concurrency rules (with Core Data, run tests with `-com.apple.CoreData.ConcurrencyDebug 1` to catch wrong-context access).

### Q14. How do you catch memory leaks in unit tests?

Check that the system under test is deallocated when the test drops its references.

In **XCTest**, add a helper in an `XCTestCase` extension that registers a teardown block with a weak reference:

```swift
@MainActor   // in Swift 6 mode, a nonisolated helper could not pass the instance to the teardown block
func trackForMemoryLeaks(_ instance: AnyObject, file: StaticString = #filePath, line: UInt = #line) {
    addTeardownBlock { [weak instance] in
        XCTAssertNil(instance, "Potential retain cycle", file: file, line: line)
    }
}
```

Call it for the SUT and its doubles right after creating them, and keep them in local variables: the test case instance itself outlives the test.

In **Swift Testing**, there is no teardown block, so scope the object:

```swift
@MainActor
@Test func viewModelIsReleased() async {
    weak var weakSUT: FeedViewModel?
    do {
        let sut = FeedViewModel(api: .stub(items: []))
        weakSUT = sut
        await sut.load()
    }
    #expect(weakSUT == nil, "FeedViewModel leaked")
}
```

These catch retain cycles from closures capturing `self`, delegates declared strong and tasks that keep the object alive (a `Task` stored on `self` whose closure captures `self` strongly lives until it finishes). They do not replace Instruments, but they stop regressions cheaply.

### Q15. How would you set a dependency injection and test double strategy for a 20-engineer iOS team?

I would standardise a few decisions so tests look the same everywhere:

1. **Constructor injection by default**, with production defaults in a composition root per feature. No service locator calls inside business logic.
2. **Seams at boundaries only**: networking, persistence, time, IDs, system frameworks, other feature modules. Each boundary has one interface owned by the module that uses it.
3. **One shared fake per boundary**, maintained next to the interface (in-memory repository, stub HTTP client, test clock), and **contract tests** that run the same suite against the fake and the real implementation, so fakes do not drift.
4. **State-based assertions first**; spies only for calls that are the behaviour.
5. **No real time, network or disk** in unit tests, enforced by review and a lint rule.
6. If the codebase uses a DI library (a container or a dependencies library with task-local overrides), use its test overrides consistently instead of mixing styles.

Success criteria I would track: unit suite time, flaky test rate, and how often a refactor breaks tests without a behaviour change.

## Problem solving

### Problem 1: Build an immediate clock and test a retry policy

A `Retrier` retries an async operation up to 3 times with exponential backoff (1 s, 2 s, 4 s) using an injected `Clock`. Write an `ImmediateClock` that records requested sleeps, and a test that checks both the result and the backoff schedule, running in microseconds.

#### Solution

```swift
import Testing
import Synchronization

final class ImmediateClock: Clock, Sendable {
    struct Instant: InstantProtocol {
        var offset: Duration
        func advanced(by duration: Duration) -> Instant { Instant(offset: offset + duration) }
        func duration(to other: Instant) -> Duration { other.offset - offset }
        static func < (lhs: Instant, rhs: Instant) -> Bool { lhs.offset < rhs.offset }
    }

    private let state = Mutex((now: Instant(offset: .zero), sleeps: [Duration]()))

    var now: Instant { state.withLock { $0.now } }
    var minimumResolution: Duration { .zero }
    var sleeps: [Duration] { state.withLock { $0.sleeps } }

    func sleep(until deadline: Instant, tolerance: Duration?) async throws {
        try Task.checkCancellation()
        state.withLock { s in
            s.sleeps.append(s.now.duration(to: deadline))
            s.now = deadline          // jump forward instead of waiting
        }
    }
}

struct Retrier<C: Clock<Duration>> {
    let clock: C
    var maxRetries = 3

    func run<T>(_ operation: () async throws -> T) async throws -> T {
        var delay = Duration.seconds(1)
        for _ in 0..<maxRetries {
            do { return try await operation() }
            catch { try await clock.sleep(for: delay); delay *= 2 }
        }
        return try await operation()   // last attempt, errors propagate
    }
}

struct RetrierTests {
    struct Flaky: Error {}

    @Test func succeedsOnThirdAttemptWithBackoff() async throws {
        let clock = ImmediateClock()
        var attempts = 0
        let result = try await Retrier(clock: clock).run {
            attempts += 1
            if attempts < 3 { throw Flaky() }
            return "ok"
        }
        #expect(result == "ok")
        #expect(attempts == 3)
        #expect(clock.sleeps == [.seconds(1), .seconds(2)])
    }

    @Test func givesUpAfterMaxRetries() async {
        let clock = ImmediateClock()
        await #expect(throws: Flaky.self) {
            try await Retrier(clock: clock).run { () async throws -> Int in throw Flaky() }
        }
        #expect(clock.sleeps == [.seconds(1), .seconds(2), .seconds(4)])
    }
}
```

The clock never waits: `sleep` records the requested duration and moves `now` to the deadline. The tests assert the schedule exactly, which a real-time test could only approximate. `Clock.sleep(for:)` is a protocol extension that computes the deadline from `now`, so recording `deadline - now` gives the requested delay.

### Problem 2: Make a Task-based view model testable

This view model is impossible to test without sleeping. Refactor it so a test can await the work, and write the test.

```swift
@MainActor
final class OrdersViewModel: ObservableObject {
    @Published var orders: [Order] = []
    let api: OrdersAPI
    init(api: OrdersAPI) { self.api = api }

    func onAppear() {
        Task { orders = (try? await api.orders()) ?? [] }
    }
}
```

#### Solution

```swift
import Observation
import Testing

struct Order: Equatable, Sendable { let id: Int }

protocol OrdersAPI: Sendable {
    func orders() async throws -> [Order]
}

@MainActor
@Observable
final class OrdersViewModel {
    private(set) var orders: [Order] = []
    private(set) var loadTask: Task<Void, Never>?
    private let api: any OrdersAPI

    init(api: any OrdersAPI) { self.api = api }

    /// Preferred entry point: SwiftUI calls it from `.task { await vm.load() }`,
    /// which also cancels it when the view disappears.
    func load() async {
        let loaded = (try? await api.orders()) ?? []
        guard !Task.isCancelled else { return }   // must not wipe a newer load's orders
        orders = loaded
    }

    /// For UIKit callers that cannot await: keeps the handle so it can be
    /// cancelled and awaited.
    func onAppear() {
        loadTask?.cancel()
        loadTask = Task { await load() }
    }
}

struct StubOrdersAPI: OrdersAPI {
    let result: [Order]
    func orders() async throws -> [Order] { result }
}

@MainActor
struct OrdersViewModelTests {
    @Test func loadPublishesOrders() async {
        let sut = OrdersViewModel(api: StubOrdersAPI(result: [Order(id: 1)]))
        await sut.load()
        #expect(sut.orders == [Order(id: 1)])
    }

    @Test func onAppearCanBeAwaited() async {
        let sut = OrdersViewModel(api: StubOrdersAPI(result: [Order(id: 2)]))
        sut.onAppear()
        await sut.loadTask?.value          // waits for exactly that work
        #expect(sut.orders == [Order(id: 2)])
    }
}
```

The core work is an `async` method the test can await directly. The fire-and-forget entry point keeps the `Task` handle, which gives tests something to await and gives the view model a way to cancel a previous load. Moving to `@Observable` is incidental; the same refactor works with `ObservableObject`.

### Problem 3: Write a characterisation test for a singleton-heavy class

You inherit `CheckoutService` that calls `APIClient.shared`, `Analytics.shared` and `Date()` directly. You must change its discount logic next week. What is the smallest change that lets you write tests first?

#### Solution

```swift
import Foundation

protocol CheckoutAPI: Sendable {
    func submit(_ order: OrderRequest) async throws -> Receipt
}
protocol AnalyticsTracking: Sendable {
    func track(_ name: String)
}

struct OrderRequest: Equatable, Sendable { let total: Decimal }
struct Receipt: Equatable, Sendable { let id: String }

final class CheckoutService: Sendable {
    private let api: any CheckoutAPI
    private let analytics: any AnalyticsTracking
    private let now: @Sendable () -> Date

    // Defaults keep every existing call site compiling unchanged.
    init(api: any CheckoutAPI = APIClient.shared,
         analytics: any AnalyticsTracking = Analytics.shared,
         now: @escaping @Sendable () -> Date = Date.init) {
        self.api = api
        self.analytics = analytics
        self.now = now
    }

    func checkout(subtotal: Decimal) async throws -> Receipt {
        let total = discounted(subtotal, at: now())   // logic to change next week
        let receipt = try await api.submit(OrderRequest(total: total))
        analytics.track("checkout_completed")
        return receipt
    }

    func discounted(_ subtotal: Decimal, at date: Date) -> Decimal {
        let weekday = Calendar(identifier: .gregorian).component(.weekday, from: date)
        return weekday == 1 ? subtotal * Decimal(string: "0.9")! : subtotal   // Sunday sale
    }
}
```

Make the singletons conform to two narrow protocols that contain only what `CheckoutService` uses (`extension APIClient: CheckoutAPI {}`), add initialiser parameters with the singletons as defaults, and inject `now`. No call site changes, no behaviour change. Then write characterisation tests that pin today's behaviour (Sunday gets 10% off, analytics fires once on success, nothing fires on failure) using a stub API, a spy tracker and a fixed date (around midday UTC, because this calendar still uses the machine's time zone). Only then change the discount logic, with the tests as a safety net. Extracting `discounted(_:at:)` as a pure function also lets you test the rule with parameterized tests and no doubles at all.

## Recap

- Testability means every source of variation (time, IDs, randomness, I/O, environment, globals) comes through a seam: a protocol, a closure, a generic or a task-local, usually injected in the initialiser.
- Put seams at boundaries, not between every class. Pure functions need no doubles.
- Dummy, stub, spy, mock, fake: prefer stubs and fakes with state-based assertions; use spies where the call is the behaviour.
- Stub the network either above `URLSession` or with a `URLProtocol` subclass; key handlers per test for parallel safety, and read `httpBodyStream`, not `httpBody`.
- Async tests `await` the work. Expose or eliminate unstructured `Task`s; never sleep to wait.
- Test actors by controlling suspension points; mark main-actor tests `@MainActor`.
- Inject a `Clock` (and schedulers for Combine) and use immediate or controlled clocks for debounce, timeouts and backoff.
- Use real Core Data (`/dev/null` store, shared model) and SwiftData (in-memory configuration) as fakes; check for leaks with weak references after the test scope.
