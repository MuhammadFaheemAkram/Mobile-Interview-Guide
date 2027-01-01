---
title: Migrating from GCD to Swift Concurrency
summary: A module-by-module strategy for moving a large GCD, OperationQueue and Combine codebase to async/await, actors and Swift 6 mode, with a mapping table, the classic migration bugs and a worked image pipeline.
level: senior
tags: [swift, concurrency, migration, gcd, actors, swift6, combine, testing]
checked: 2026-12-23
---

## Overview

Most production iOS codebases are hybrids: completion handlers and `DispatchQueue` in the older layers, `async`/`await` in new features, some Combine in between, and a Swift 6 compiler that now has opinions about all of it. Senior interviews rarely ask "what is an actor". They ask how you would move a large app from GCD to Swift concurrency without a rewrite, without freezing feature work, and without shipping new deadlocks.

A good answer has three layers:

1. **Strategy**: the order of modules, the compiler settings at each stage, and how you keep the build green.
2. **Translation**: what each GCD, `Operation` and Combine construct becomes, and where the semantics differ (reentrancy, ordering, cancellation, blocking).
3. **Verification**: how you test concurrent code during the transition and how you find the bugs migration introduces.

## How it works under the hood

### Two runtimes with different contracts

GCD and Swift concurrency both run on top of libdispatch threads, but they make opposite assumptions about blocking.

| | GCD | Swift concurrency |
| --- | --- | --- |
| Unit of work | Block on a queue | Partial task (a "job") between suspension points |
| Threads | Pool grows when threads block, can reach dozens ("thread explosion") | Cooperative pool sized to the CPU core count, does not grow |
| Waiting | Blocking a thread is allowed (`sync`, `wait`) | Waiting means suspending; blocking a pool thread is a contract violation |
| Mutual exclusion | Serial queue, barrier, locks | Actor isolation, `Mutex` |
| Ordering | Serial queues are strictly FIFO | Actors run one job at a time but promise no FIFO order and are reentrant at `await` |
| Cancellation | `DispatchWorkItem.cancel()` only prevents a block that has not started | Cooperative flag that propagates to child tasks |
| Priority | QoS per queue or block, inversion resolved for some primitives | Task priority with automatic escalation when a higher-priority task awaits |

The central rule of Swift concurrency is **forward progress**: a thread in the cooperative pool must never wait for something that needs another pool thread to make progress. GCD survived blocking because it spawned more threads. The cooperative pool does not, so code that blocks on a semaphore while the signalling work needs the pool can deadlock with only a handful of tasks.

```mermaid
flowchart TD
  A["Pool has 6 threads on a 6-core device"] --> B["6 tasks each call semaphore.wait"]
  B --> C["Signal must come from a 7th task"]
  C --> D{"Free pool thread?"}
  D -- "No, all are blocked" --> E["Deadlock: app freezes, watchdog may kill it"]
  D -- "On a bigger device: yes" --> F["Works in testing, fails on older phones"]
```

### Actors are not serial queues

An actor is often explained as "a serial queue for an object", which is close enough to start and wrong in three ways that cause migration bugs:

- **Reentrancy.** While an actor method is suspended at an `await`, the actor runs other calls. A serial queue block holds the queue until it returns. State you checked before an `await` may be different after it.
- **No FIFO guarantee.** Jobs run one at a time, but the order of calls from different tasks is not guaranteed, and higher-priority work may run first. Code that relied on a serial queue's ordering (append a log line, then flush) needs an explicit order, such as a single consuming task.
- **No synchronous access.** Every call from outside needs `await`. A serial queue offered `queue.sync { }` for quick reads; an actor forces the caller to become async, which spreads through the call graph. That is why `Mutex` exists.

### Language mode is per module

The Swift language mode (`5` or `6`) and the strict concurrency level are set per module, and modules in different modes can depend on each other. A Swift 6 module importing a Swift 5 module sees that module's declarations as they are annotated; missing `Sendable` annotations show up as diagnostics in the importer, which `@preconcurrency import` can soften. This is what makes incremental migration possible: you never have to flip the whole app at once.

### Translation table

| GCD, Operation or Combine | Swift concurrency | Notes |
| --- | --- | --- |
| `DispatchQueue.main.async { }` | Make the function `@MainActor`, or `Task { @MainActor in }` from sync code | Inside async code, a `@MainActor` call is just `await` |
| `DispatchQueue.global().async { }` | A `@concurrent` function, or `Task { }` from nonisolated code | On the main actor, `Task { }` stays on the main actor; `Task.detached` only when you must drop the caller's isolation and priority |
| Serial queue guarding state | `actor` | Watch reentrancy and ordering |
| Serial queue for short synchronous reads | `Mutex` (iOS 18+) or `OSAllocatedUnfairLock` (iOS 16+) | Keeps callers synchronous |
| Concurrent queue with barrier writes | `actor` or `Mutex` | Reader parallelism rarely matters for app-level state |
| `DispatchGroup` enter, leave, notify | `async let` or `withTaskGroup` | Structured: cancellation and errors propagate |
| `DispatchGroup.wait()` | `await` the group | Never block |
| `DispatchSemaphore(value: n)` as a limiter | Sliding-window task group, or an async semaphore | |
| `DispatchSemaphore(value: 0)` to make async code synchronous | Make the caller async | There is no safe equivalent |
| `DispatchWorkItem` with `cancel()` | Stored `Task` with `cancel()` | Cancellation is cooperative |
| `asyncAfter(deadline:)` | `try await Task.sleep(for:)` | Throws on cancellation |
| `DispatchSourceTimer` | `AsyncTimerSequence` or a loop with `Task.sleep(until:)` | |
| `concurrentPerform` | Keep it for synchronous CPU-parallel loops; task group for async work | |
| QoS classes | `TaskPriority` | |
| `dispatch_once`, lazy singletons | `static let` | Initialised atomically |
| Queue-specific keys, thread-local storage | `@TaskLocal` | Inherited by child tasks |
| `OperationQueue.maxConcurrentOperationCount` | Bounded task group | |
| `Operation` dependencies | Sequential `await`s, `async let` | |
| Completion handler | `async` function, bridged with a continuation | |
| Combine `Future` | `async` function | |
| `PassthroughSubject` | `AsyncStream` (unicast) or a broadcaster | |
| `@Published` and `CurrentValueSubject` | `@Observable`, `Observations` on iOS 26 | `publisher.values` bridges in between |
| `debounce`, `throttle`, `merge` | swift-async-algorithms, or task cancellation | |
| `AnyCancellable` storage | The lifetime of the iterating task | |

## Code examples

### Step 1: add async alongside completion handlers

```swift
public final class ProfileService: Sendable {
    private let client: any HTTPClient
    public init(client: any HTTPClient) { self.client = client }

    // New primary API.
    public func profile(id: User.ID) async throws -> Profile {
        try await client.get("/users/\(id)")
    }

    // Old API kept for callers that have not migrated yet.
    // `renamed:` makes the compiler suggest the async version at call sites in async contexts.
    @available(*, deprecated, renamed: "profile(id:)")
    public func profile(id: User.ID, completion: @escaping @Sendable (Result<Profile, any Error>) -> Void) {
        Task {
            do { completion(.success(try await profile(id: id))) }
            catch { completion(.failure(error)) }
        }
    }
}

public struct User: Sendable { public typealias ID = String }
public struct Profile: Sendable, Decodable { public let name: String }
public protocol HTTPClient: Sendable {
    func get<T: Decodable & Sendable>(_ path: String) async throws -> T
}
```

Migrate the implementation first and keep the old signature as a thin wrapper. Callers move at their own pace, and when the deprecated method has no callers left, delete it. Objective-C methods with a trailing completion block are imported into Swift as `async` automatically (SE-0297), so Objective-C SDKs often need no wrapper at all.

### Step 2: serial queue to actor, or to `Mutex`

```swift
// Before: a serial queue protecting a dictionary.
final class LegacySessionStore: @unchecked Sendable {
    private let queue = DispatchQueue(label: "session.store")
    private var tokens: [String: String] = [:]

    func token(for account: String) -> String? {
        queue.sync { tokens[account] }
    }
    func set(_ token: String, for account: String) {
        queue.async { self.tokens[account] = token }
    }
}

// After, option A: synchronous API kept, checked by the compiler (iOS 18+).
import Synchronization

final class SessionStore: Sendable {
    private let tokens = Mutex<[String: String]>([:])
    func token(for account: String) -> String? { tokens.withLock { $0[account] } }
    func set(_ token: String, for account: String) { tokens.withLock { $0[account] = token } }
}

// After, option B: the state is touched across awaits, so an actor fits.
actor TokenRefresher {
    private var tokens: [String: String] = [:]
    func refreshedToken(for account: String, using api: AuthAPI) async throws -> String {
        let token = try await api.refresh(account: account)
        tokens[account] = token // write after the await: no check-then-act across it
        return token
    }
}

struct AuthAPI: Sendable {
    func refresh(account: String) async throws -> String { "token" }
}
```

Use `Mutex` when the critical section is short and synchronous and callers should not become async. Use an actor when the operations themselves are async, or when you want the compiler to force every access through one isolation domain.

### Step 3: `DispatchGroup` to a task group

```swift
// `api`, `Dashboard`, `Post`, `Alert` and `Thumbnail` are app types.

// Before
func loadDashboard(completion: @escaping (Dashboard) -> Void) {
    let group = DispatchGroup()
    var feed: [Post] = []
    var alerts: [Alert] = []
    group.enter()
    // ❌ Shared variables written from callbacks. Safe here only because each callback has
    // its own variable; two callbacks appending to one array would be a data race.
    api.feed { feed = $0; group.leave() }
    group.enter()
    api.alerts { alerts = $0; group.leave() }
    group.notify(queue: .main) { completion(Dashboard(feed: feed, alerts: alerts)) }
}

// After: fixed number of children, so async let.
func loadDashboard() async throws -> Dashboard {
    async let feed = api.feed()
    async let alerts = api.alerts()
    return try await Dashboard(feed: feed, alerts: alerts)
}

// After: dynamic number of children, so a task group with ordered results.
func loadThumbnails(for ids: [Post.ID]) async throws -> [Thumbnail] {
    try await withThrowingTaskGroup(of: (Int, Thumbnail).self) { group in
        for (index, id) in ids.enumerated() {
            group.addTask { (index, try await api.thumbnail(for: id)) }
        }
        var results = [Thumbnail?](repeating: nil, count: ids.count)
        for try await (index, thumbnail) in group { results[index] = thumbnail }
        return results.compactMap { $0 }
    }
}
```

Differences worth saying out loud: the group version propagates the first error and cancels the siblings, which `DispatchGroup` never did; cancelling the parent cancels the children; and the compiler checks that results are not written from several threads, which the original code left to the programmer.

### Step 4: replace semaphores

```swift
// `api` and `uploader` are app services.

// ❌ Before: making async work synchronous. Blocks a thread; inside async code
// it can deadlock the cooperative pool, on the main thread it freezes the UI.
func currentUserBlocking() -> User? {
    let semaphore = DispatchSemaphore(value: 0)
    var user: User?
    api.currentUser { result in
        user = result
        semaphore.signal()
    }
    semaphore.wait()
    return user
}

// ✅ After: the caller becomes async. There is no safe synchronous version.
func currentUser() async throws -> User {
    try await api.currentUser()
}

// ❌ Before: a semaphore used as a concurrency limiter inside async code.
func uploadAllBlocking(_ files: [URL]) async {
    let limiter = DispatchSemaphore(value: 3)
    await withTaskGroup(of: Void.self) { group in
        for file in files {
            group.addTask {
                limiter.wait() // blocks a cooperative thread
                defer { limiter.signal() }
                try? await uploader.upload(file)
            }
        }
    }
}

// ✅ After: a sliding window, at most three children alive at once.
func uploadAll(_ files: [URL], maxConcurrent: Int = 3) async {
    await withTaskGroup(of: Void.self) { group in
        var iterator = files.makeIterator()
        for _ in 0..<maxConcurrent {
            guard let file = iterator.next() else { break }
            group.addTask { try? await uploader.upload(file) }
        }
        while await group.next() != nil {
            if let file = iterator.next() {
                group.addTask { try? await uploader.upload(file) }
            }
        }
    }
}
```

### Main-thread work

```swift
// Sync context (delegate callback, target-action) that needs async work.
@MainActor
final class SettingsViewController: UIViewController {
    private var saveTask: Task<Void, Never>?

    @objc private func saveTapped() {
        saveTask?.cancel()
        saveTask = Task { // inherits @MainActor from the enclosing method
            do {
                try await settingsService.save(currentSettings())
                showSavedBanner() // already on the main actor, no hop needed
            } catch where Task.isCancelled {
                // Replaced by a newer save. URLSession throws URLError(.cancelled) then.
            } catch {
                showError(error)
            }
        }
    }
}

// A callback that an SDK documents as main-thread-only, but whose type is not annotated.
legacySDK.onReady = {
    MainActor.assumeIsolated { // traps if the documentation was wrong
        viewModel.markReady()
    }
}

// Inside nonisolated async code that needs one UI update.
func finishImport(_ count: Int, model: ImportModel) async {
    await MainActor.run { model.importedCount = count }
}
```

Prefer annotating the function or type with `@MainActor` over sprinkling `MainActor.run`; the annotation is checked at every call site, while `MainActor.run` is a local patch.

### Bridging a blocking legacy API

```swift
// A synchronous C library call that can take seconds. Do not run it on the
// cooperative pool; give it its own thread and suspend while it runs.
final class LegacyIndexer: @unchecked Sendable { // only touched on `queue`
    private let queue = DispatchQueue(label: "legacy.indexer", qos: .utility)

    func rebuildIndex(at path: String) async throws -> Int {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                continuation.resume(with: Result { try legacy_rebuild_index(path) })
            }
        }
    }
}

func legacy_rebuild_index(_ path: String) throws -> Int { 0 } // stand-in for the C call
```

Running long blocking work on a dedicated dispatch queue is legitimate. It is the GCD world doing what it is good at, while the async world suspends instead of blocking.

### Testing during migration

```swift
import Foundation
import Testing

struct StubClient: HTTPClient {
    func get<T: Decodable & Sendable>(_ path: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: Data(#"{"name":"Ada"}"#.utf8))
    }
}

@Suite struct ProfileServiceTests {
    @Test func loadsProfile() async throws {
        let service = ProfileService(client: StubClient())
        let profile = try await service.profile(id: "42")
        #expect(profile.name == "Ada")
    }

    // The old API must keep working while callers migrate.
    @Test func completionWrapperStillCallsBack() async {
        let service = ProfileService(client: StubClient())
        await confirmation("completion called once") { called in
            await withCheckedContinuation { continuation in
                service.profile(id: "42") { _ in
                    called()
                    continuation.resume()
                }
            }
        }
    }
}
```

Testing habits that pay off during a migration:

- Run the test suite with **Thread Sanitizer** on CI for the modules being migrated; TSan finds the races that `@unchecked Sendable` hides.
- Set the environment variable `LIBDISPATCH_COOPERATIVE_POOL_STRICT=1` in a debug scheme. It restricts the cooperative pool so code that blocks waiting on other tasks deadlocks immediately and reproducibly instead of rarely on older phones.
- Inject clocks (`any Clock<Duration>`) so debounce, timeout and retry tests advance time instead of sleeping.
- Use `confirmation` in Swift Testing (or `XCTestExpectation` with `fulfillment(of:timeout:)` in XCTest) for callback APIs, never a `sleep`.
- Use the Swift Concurrency template in Instruments to see tasks, actor queues and where tasks wait.

### Worked example: migrating an image download service

The original service is typical of a 2018-era codebase:

```swift
final class LegacyImageLoader {
    static let shared = LegacyImageLoader()
    private let queue = DispatchQueue(label: "image.loader", attributes: .concurrent)
    private var cache: [URL: UIImage] = [:]
    private var waiting: [URL: [(UIImage?) -> Void]] = [:]

    func load(_ url: URL, completion: @escaping (UIImage?) -> Void) {
        if let cached = queue.sync(execute: { cache[url] }) {
            completion(cached)
            return
        }
        var isFirst = false
        queue.sync(flags: .barrier) {
            waiting[url, default: []].append(completion)
            isFirst = waiting[url]?.count == 1
        }
        guard isFirst else { return }

        URLSession.shared.dataTask(with: url) { data, _, _ in
            let image = data.flatMap(UIImage.init(data:))?.preparingForDisplay()
            var callbacks: [(UIImage?) -> Void] = []
            self.queue.sync(flags: .barrier) {
                if let image { self.cache[url] = image }
                callbacks = self.waiting.removeValue(forKey: url) ?? []
            }
            DispatchQueue.main.async { callbacks.forEach { $0(image) } }
        }.resume()
    }
}
```

Problems a reviewer would list: the unbounded dictionary cache never evicts; nothing is cancellable, so fast scrolling downloads every image ever shown; the cached path calls back synchronously while the network path calls back asynchronously on main (a classic source of "sometimes the cell shows the wrong image"); errors are swallowed; and the type cannot be `Sendable` without `@unchecked`.

The migrated version:

```swift
import UIKit

protocol DataLoader: Sendable {
    func fetch(_ url: URL) async throws -> Data
}

extension URLSession: DataLoader {
    func fetch(_ url: URL) async throws -> Data {
        let (data, response) = try await data(from: url)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        return data
    }
}

actor ImagePipeline {
    static let shared = ImagePipeline(loader: URLSession.shared)

    private let loader: any DataLoader
    private let memory = NSCache<NSURL, UIImage>() // evicts under memory pressure
    private var inFlight: [URL: Task<UIImage, any Error>] = [:]

    init(loader: any DataLoader) {
        self.loader = loader
        memory.countLimit = 300
    }

    func image(for url: URL) async throws -> UIImage {
        if let cached = memory.object(forKey: url as NSURL) { return cached }
        if let task = inFlight[url] { return try await task.value }

        let loader = loader
        let task = Task {
            let data = try await loader.fetch(url)
            return try await Self.decode(data)
        }
        // Registered before the first await below: a reentrant call for the
        // same URL finds this task instead of starting a second download.
        inFlight[url] = task
        defer { inFlight[url] = nil }

        let image = try await task.value
        memory.setObject(image, forKey: url as NSURL)
        return image
    }

    // Decoding and decompression are CPU work: keep them off the actor and the main thread.
    @concurrent
    private static func decode(_ data: Data) async throws -> UIImage {
        guard let image = UIImage(data: data)?.preparingForDisplay() else {
            throw URLError(.cannotDecodeContentData)
        }
        return image
    }
}
```

On a Swift 6.0 or 6.1 compiler, write `nonisolated private static func decode` instead of `@concurrent`; before nonsending-by-default, a nonisolated async function already ran on the concurrent pool.

The call site in a reusable cell:

```swift
final class AvatarCell: UICollectionViewCell {
    private let imageView = UIImageView()
    private var loadTask: Task<Void, Never>?

    func configure(with url: URL) {
        loadTask?.cancel()
        imageView.image = nil
        loadTask = Task { [weak self] in // inherits @MainActor from UIKit
            let image = try? await ImagePipeline.shared.image(for: url)
            guard !Task.isCancelled else { return } // cell was reused meanwhile
            self?.imageView.image = image
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        loadTask?.cancel()
        loadTask = nil
    }
}
```

And the test that proves de-duplication, which the old code never had:

```swift
import Testing
import UIKit

actor CountingLoader: DataLoader {
    private(set) var calls = 0
    private let payload: Data
    init(payload: Data) { self.payload = payload }

    func fetch(_ url: URL) async throws -> Data {
        calls += 1
        try await Task.sleep(for: .milliseconds(50)) // keep the request in flight
        return payload
    }
}

@Test func concurrentRequestsForOneURLShareADownload() async throws {
    let png = UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2)).pngData { context in
        UIColor.red.setFill()
        context.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
    }
    let loader = CountingLoader(payload: png)
    let pipeline = ImagePipeline(loader: loader)
    let url = URL(string: "https://example.com/avatar.png")!

    async let first = pipeline.image(for: url)
    async let second = pipeline.image(for: url)
    _ = try await (first, second)

    #expect(await loader.calls == 1)
}
```

> [!SENIOR]
> The migrated pipeline still has a policy decision hidden in it: when the only caller waiting for a download is cancelled (the cell scrolled away), the shared `Task` keeps downloading, because awaiting `task.value` does not cancel an unstructured task. For a grid of avatars that is usually right, the image will probably be needed again soon. For large photos it wastes bandwidth. The fix is to count waiters per URL inside the actor, wrap the wait in `withTaskCancellationHandler`, and cancel the shared task when the count drops to zero. Mention this trade-off unprompted; it shows you think about the user's data plan, not just correctness.

## Pitfalls and interview traps

> [!TRAP]
> "An actor is a drop-in replacement for a serial queue." It is reentrant at every `await` and does not guarantee FIFO order across callers. A `check, await, act` sequence that was safe inside one serial-queue block is a race inside an actor method. Re-check state after each `await`, or record the in-flight work before the first `await`, as the image pipeline does.

> [!WARNING]
> `semaphore.wait()`, `group.wait()`, `queue.sync` onto a busy queue, `Thread.sleep` and synchronous network calls inside async code block a cooperative thread. With a few of them in flight, the pool is exhausted and everything that needs it stops. Some blocking APIs are annotated `noasync` and produce a warning in async contexts (an error in Swift 6 mode), but most are not, so code review and the strict pool environment variable are your detectors.

> [!TRAP]
> "Wrap it in `Task { }` and it runs in the background." From a `@MainActor` context, `Task { }` inherits the main actor. The closure body runs on the main thread; only the parts that `await` other isolations leave it. CPU work inside it still blocks the UI. Use a `@concurrent` function for the heavy part.

> [!TRAP]
> "Our migration made the app slower, so async/await is slow." The usual cause is a loop of small `await`s that each hop between the main actor and another actor (for example awaiting an actor property 500 times while building a list). Each hop is a suspension and possibly a thread switch. Batch the work: one call that returns all 500 values.

> [!WARNING]
> Flipping a module to Swift 6 mode adds runtime isolation checks. Delegate methods and completion handlers that an SDK calls off the main thread, previously a silent race, now trap. Treat the switch as a release with its own QA pass on callback-heavy flows.

> [!TRAP]
> "`DispatchWorkItem.cancel()` and `Task.cancel()` behave the same." A work item that has started runs to the end; cancel only prevents a pending one from starting. A task's cancellation is a flag that your code, `Task.sleep`, `URLSession` and task groups check cooperatively, and it propagates to child tasks. Neither stops code forcibly.

> [!TRAP]
> "Adding `@MainActor` to everything fixes the Sendable flood." It moves the flood: every background caller now needs `await`, and work that used to run in parallel now runs on the main thread. Start from ownership: UI state on the main actor, models as `Sendable` value types, services as actors or `Sendable` classes.

## Interview questions

### Q1. How would you plan the migration of a large app with forty modules from GCD to Swift concurrency?

I treat it as a program with phases, not a rewrite.

1. **Toolchain first**: move everyone to the current Xcode with all modules in Swift 5 mode, so the Swift 6 compiler's region-based isolation and newer diagnostics are available without breaking the build.
2. **Map the graph**: list modules bottom-up, note which ones own shared mutable state, which bridge Objective-C or C, and which sit on crash-heavy paths.
3. **Complete checking per module, leaves first**: set strict concurrency to `complete` in Swift 5 mode, so issues are warnings. Fix by family: make models `Sendable`, isolate UI types, fix globals, wrap state in actors or `Mutex`.
4. **Convert APIs bottom-up**: add `async` functions next to completion handlers, deprecate the old ones with `renamed:`, migrate callers feature by feature.
5. **Swift 6 mode module by module**, starting from leaves with zero warnings, with a QA pass for the new runtime checks.
6. **Adopt approachable concurrency** in app and UI modules (default `MainActor`, nonsending by default), which removes many remaining diagnostics in one step.
7. **Remove escape hatches**: track `@unchecked Sendable`, `nonisolated(unsafe)` and `@preconcurrency` counts on a dashboard and burn them down.

Throughout, feature work continues; new code is written async-first, and the warning count per module only goes down, enforced in CI.

### Q2. Why migrate leaf modules first, and can a Swift 6 module depend on a Swift 5 module?

Leaf modules (networking, persistence, utilities, design system) are imported by everything else. When they declare their types `Sendable` and their services as actors or `Sendable` classes, the diagnostics in every importing module drop, because the compiler no longer has to assume the worst about their types. Migrating top-down does the opposite: the app target fights warnings about types it does not own, and people reach for `@preconcurrency` and `@unchecked`.

Yes, mixed modes work. The language mode is per module. A Swift 6 module can import a Swift 5 module and vice versa; the importer sees the declarations as annotated. Missing annotations in a Swift 5 dependency produce diagnostics in the Swift 6 importer, which `@preconcurrency import` softens until that dependency is migrated. Third-party packages follow the same rule, which is why the order often depends on when vendors ship annotated releases.

### Q3. Translate these quickly: `main.async`, serial queue, `DispatchGroup`, semaphore limiter, `asyncAfter`, `DispatchWorkItem`.

- `DispatchQueue.main.async`: annotate the function or type `@MainActor`; from synchronous code use `Task { @MainActor in }`.
- Serial queue protecting state: an actor, or a `Mutex` when the critical sections are short and callers must stay synchronous.
- `DispatchGroup`: `async let` for a fixed number of operations, `withTaskGroup` for a dynamic number. Errors and cancellation propagate, which they never did with groups.
- Semaphore as a limiter: a task group with a sliding window, adding a child each time one finishes.
- `asyncAfter`: `try await Task.sleep(for:)` inside a task, which also responds to cancellation.
- `DispatchWorkItem` with `cancel()`: a stored `Task` with `cancel()`, with the difference that cancellation is cooperative and reaches child tasks.

The point to add: each translation changes a semantic detail (ordering, reentrancy, blocking, cancellation), so it is a review item, not a search-and-replace.

### Q4. Is an actor a drop-in replacement for a serial queue?

No, for three reasons. **Reentrancy**: while an actor method awaits, other calls run on the actor, so invariants checked before the `await` can be broken after it. A serial-queue block holds the queue until it finishes. **Ordering**: a serial queue is FIFO; an actor runs one job at a time but does not promise the order in which calls from different tasks arrive or run. **Synchronous access**: `queue.sync` let callers read state synchronously; an actor makes every external access `async`.

So when I replace a serial queue, I check three things: does any method check state, await, then act (fix with re-checks or by recording intent before the await); does anything depend on ordering (funnel the work through one `AsyncStream` consumer, which processes in order); and do callers need synchronous access (then a `Mutex` is the better replacement).

### Q5. When would you use a `Mutex` instead of an actor?

When the protected work is short and synchronous and callers should not become async: counters, caches read from synchronous code, a registry looked up in `cellForItemAt`, a logger called from everywhere. `Mutex` (from the `Synchronization` module, iOS 18+) gives exclusive access with no suspension and no actor hop, works from synchronous and async code, and keeps a class's `Sendable` conformance checked by the compiler. On iOS 16 and 17, `OSAllocatedUnfairLock` plays the same role.

Rules: never `await` inside the lock (you cannot, `withLock` takes a synchronous closure, which is the point), keep the critical section tiny, and do not call out to unknown code while holding it.

Use an actor when operations are inherently async (they touch the network or disk), when the state's invariants span awaits, or when you want the type system to force every access through one domain. A common design combines both: an actor for the workflow and a `Mutex`-backed cache that synchronous code can read.

### Q6. What changes when you replace a `DispatchGroup` with a task group?

Four things improve and one thing needs care.

Improvements: **errors** propagate, with a throwing group the first error cancels the remaining children and is rethrown; **cancellation** of the parent cancels all children; **results** are returned through the group instead of being written to shared variables from callbacks, which removes the data race you get when several callbacks append to one array; and **lifetime** is structured, the group cannot return while children are still running.

The thing that needs care is that scope: the group waits for every child before returning, even after an error or cancellation. A child that ignores cancellation (a legacy blocking call, a continuation without a cancellation handler) holds the whole operation open. So the conversion usually comes with making the leaf operations cancellation-aware.

Also, results arrive in completion order, not submission order. If order matters, return the index with each result, as in `(index, value)`, and place them in an array.

### Q7. Why is a semaphore inside async code a bug?

Because `wait()` blocks the thread, and in async code that thread belongs to the cooperative pool, which has one thread per CPU core and never grows. If the code that will call `signal()` needs a pool thread to run, and enough tasks are blocked in `wait()`, no thread is left: the app deadlocks. On a device with more cores it may work, which is why these bugs ship.

It also hides the dependency from the runtime. When a task awaits another task, the runtime knows who is waiting for whom and can escalate priority. A semaphore is opaque, so a high-priority task can wait behind a low-priority one indefinitely.

The replacements: to wait for async work, `await` it and make the caller async. To limit concurrency, use a sliding-window task group or an async semaphore built on continuations, which suspends instead of blocking. If a truly synchronous API must call async code, restructure so the boundary is at a natural async entry point, because there is no safe way to block on async work.

### Q8. How do you call async code from synchronous code during the migration?

With an unstructured `Task { }` at the boundary: a button action, a delegate callback, `viewDidLoad`. The task inherits the current actor and priority, so in a view controller it runs on the main actor, and I store the handle when the work should be cancellable (`saveTask?.cancel()` before starting a new one, cancel in `viewDidDisappear`).

What I avoid: blocking to get a result synchronously; `Task.detached` unless I truly want to drop isolation, priority and task-locals; and fire-and-forget tasks that capture `self` strongly in long-lived loops.

Where the result must come back to synchronous code, the code shape changes: instead of returning the value, the task updates state (`self.profile = try await ...`) and the UI reacts to the state. In SwiftUI the `.task` modifier is the boundary and handles cancellation for you.

### Q9. `DispatchQueue.main.async`, `@MainActor`, `MainActor.run`, `MainActor.assumeIsolated`: when do you use each?

- **`@MainActor` on the type or function**: the default. It is checked at every call site, and async callers get the hop automatically with `await`.
- **`await MainActor.run { }`**: a local hop from nonisolated async code for one or two statements. Useful during migration, but a sign the surrounding code might want its own isolation.
- **`Task { @MainActor in }`**: from synchronous nonisolated code, such as a callback on a background queue, to schedule main-actor work.
- **`MainActor.assumeIsolated { }`**: synchronous code that you know runs on the main thread but the compiler cannot prove it, typically an unannotated SDK callback documented as main-thread. It checks at runtime and traps if wrong; it does not hop.
- **`DispatchQueue.main.async`**: still valid in code that is not migrated yet, but inside Swift concurrency code it loses the compiler's checking and does not participate in task priority. One difference matters for puzzles: it always defers to a later run loop turn, whereas calling a `@MainActor` function from code already on the main actor runs immediately.

### Q10. How do you keep completion-handler APIs working for Objective-C and unmigrated callers?

I make the async version the implementation and the completion-handler version a thin wrapper that starts a `Task`, awaits the async function and calls the completion with a `Result`. The wrapper is marked `@available(*, deprecated, renamed: "newName(...)")`, which points callers at the replacement and lets me count remaining call sites with the compiler.

For Objective-C callers, the opposite direction is automatic: an `@objc` async method is exposed to Objective-C as a method with a completion handler, and Objective-C methods with a trailing completion block are imported to Swift as `async`. I still check which queue the completion arrives on, because Objective-C callers often assume the main thread; if they do, the wrapper calls the completion from a `@MainActor` context.

When the deprecated wrapper has no callers left, I delete it. Keeping both forever doubles the testing surface.

### Q11. After migration, the app occasionally hangs on older devices. How do you investigate?

A hang that depends on device class smells like cooperative pool exhaustion: something blocks pool threads, and devices with fewer cores run out first.

Steps: capture a hang report or pause in the debugger and look at all threads; blocked pool threads show frames like `semaphore_wait`, `dispatch_group_wait`, `pthread_mutex_lock` or `_dispatch_sync_f_slow` under Swift task frames. Reproduce deterministically by running a debug scheme with `LIBDISPATCH_COOPERATIVE_POOL_STRICT=1`, which shrinks the pool so the deadlock happens every time. The Swift Concurrency instrument shows tasks stuck "waiting" and which actors are busy.

Typical culprits: a semaphore or `DispatchGroup.wait()` left in code that is now called from async contexts, a `queue.sync` into a queue whose work awaits, a synchronous file or network API called inside a task, or a continuation that is never resumed (a hang of one feature rather than the whole app). The fix is to suspend instead of block, or to move genuinely blocking calls to a dedicated dispatch queue bridged with a continuation.

### Q12. Scrolling got slower after you converted a data source to an actor. Why, and how do you fix it?

Two common reasons. First, **chatty hops**: the main actor awaits the actor for each item, so building a snapshot of 500 rows performs 500 suspensions and possibly thread switches. Second, **actor contention**: the actor is also busy with background work such as parsing, and the main actor's requests queue behind it, so the UI waits for unrelated work.

Fixes: batch the API, one `await store.snapshot()` returning a `Sendable` array of value types; keep the data the UI renders on the main actor (the view model owns a copy) and let the actor push updates; move CPU work out of the actor into `@concurrent` functions so the actor's critical sections stay short; and for synchronous lookups in `cellForItemAt`, use a `Mutex`-protected cache instead of an actor.

Measure with the Swift Concurrency instrument (actor queue depth, task states) and the SwiftUI or Time Profiler instruments for main-thread time.

### Q13. How do you test concurrent code during the migration without flaky tests?

I remove real time and real scheduling from unit tests. Time comes from an injected `Clock`, so debounce, retry and timeout logic runs instantly with a test clock. Dependencies are protocols with fake implementations, often actors that count calls or suspend until the test releases them, so I can assert intermediate states. Callback APIs are tested with `confirmation` in Swift Testing or expectations with `fulfillment(of:timeout:)` in XCTest, never with sleeps.

For races, I write tests that start many concurrent calls with `async let` or a task group, like the image pipeline de-duplication test, and run them under Thread Sanitizer on CI. For deadlocks, a debug scheme with the strict cooperative pool. For old completion APIs, a test per wrapper until it is deleted.

Some teams also use a main-serial-executor helper from an open-source concurrency extras package to make task interleaving deterministic in tests; it is useful, but I keep it to logic tests because it changes scheduling.

### Q14. Should everything move to Swift concurrency? What stays on GCD?

No. GCD remains the right tool in a few places:

- **`DispatchQueue.concurrentPerform`** for synchronous, CPU-bound data-parallel loops (image filters, parsing chunks). It is simple and efficient.
- **Dispatch sources** for low-level events: file system monitoring, signals, memory pressure.
- **Long blocking calls into C libraries or legacy SDKs**, isolated on a dedicated queue and bridged with a continuation.
- **Real-time and audio threads**, where neither GCD nor Swift concurrency belongs and you use lock-free code.
- **Objective-C code** that you are not rewriting; it keeps its queues and exposes async-friendly Swift APIs at the boundary.

The goal is a clean boundary: inside Swift code, async/await, actors and `Sendable` types; at the edges, a few well-documented bridges. A migration that tries to delete every `DispatchQueue` usually spends months on code with no bugs.

### Q15. How do you measure progress and keep the risk visible to leadership?

I report a few numbers per module on a dashboard generated in CI: strict-concurrency warnings, count of `@unchecked Sendable`, `nonisolated(unsafe)` and `@preconcurrency`, remaining deprecated completion-handler call sites, and the module's language mode. Warning counts are ratcheted: a pull request may not increase them.

For risk, I tie the migration to outcomes leadership cares about: crash-free sessions and hang rate from crash reporting (data races often show up as rare `EXC_BAD_ACCESS` in collection code), plus incidents traced to threading. Each module flip to Swift 6 mode ships behind normal release QA with a checklist for callback-heavy flows, and I watch hang and crash metrics for that release.

The message is: this is not a rewrite, it is a measurable reduction in a class of production bugs, done alongside feature work, with each step reversible per module.

## Recap

- Plan bottom-up: current toolchain in Swift 5 mode, complete checking per module, leaves first, then Swift 6 mode module by module.
- Language mode is per module; mixed graphs work, `@preconcurrency import` softens unannotated dependencies.
- The cooperative pool has one thread per core and never grows: semaphores, `group.wait()` and blocking calls inside async code can deadlock it.
- Actors are reentrant at `await`, not FIFO, and async-only; a `Mutex` replaces serial queues that guarded short synchronous state.
- `DispatchGroup` becomes `async let` or a task group, gaining error and cancellation propagation; groups wait for every child.
- Wrap completion handlers with continuations, keep deprecated wrappers with `renamed:` until callers move, then delete them.
- Prefer `@MainActor` annotations over `main.async` and `MainActor.run`; `assumeIsolated` checks, it does not hop.
- Test with injected clocks, fakes, Thread Sanitizer and `LIBDISPATCH_COOPERATIVE_POOL_STRICT=1`.
- Keep GCD where it fits: `concurrentPerform`, dispatch sources, isolated blocking legacy calls.
