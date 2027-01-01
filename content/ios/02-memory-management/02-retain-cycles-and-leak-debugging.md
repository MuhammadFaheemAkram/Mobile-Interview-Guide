---
title: Retain Cycles & Leak Debugging
summary: The cycles that leak real iOS apps, how to choose between weak and unowned, and how to find leaks with the Memory Graph, Instruments and automated tests.
level: advanced
tags: [swift, arc, retain-cycle, memory-leak, closures, combine, instruments, testing]
checked: 2026-12-23
---

## Overview

One phone sends five identical order status requests every three seconds, and the backend team asks why. Its owner had opened and closed the order screen five times. The screen polls with a repeating timer, and the code to stop the timer is there:

```swift
override func viewDidLoad() {
    super.viewDidLoad()
    timer = Timer.scheduledTimer(timeInterval: 3, target: self,
                                 selector: #selector(refreshStatus),
                                 userInfo: nil, repeats: true)
}

isolated deinit { timer?.invalidate() }   // never runs
```

The run loop keeps the timer alive, the timer keeps its target alive, and the target is the screen. `deinit` can only run after the timer lets go, and the timer only lets go in `deinit`. Five closed screens are still in memory, and each one still polls.

A retain cycle is a loop of strong references. ARC frees an object when its strong count reaches zero, and in a loop every member keeps the next one above zero, so none of them is ever freed. Nothing crashes at first. Memory grows, and eventually the system terminates the app for using too much of it.

Every iOS interview has a retain cycle question, and the junior answer is "add `[weak self]`". The senior answer knows **which** references form the loop, when `[weak self]` is unnecessary or even insufficient, and how to prove a leak exists and is fixed. This topic covers:

- the cycles that show up in production code: stored closures, delegates, timers, display links, notification observers, Combine, long-lived tasks, `URLSession`, parent and child objects,
- the weak versus unowned decision,
- the tools: the Memory Graph Debugger, Instruments Leaks and Allocations, malloc stack logging, and leak checks in unit tests,
- a walkthrough of debugging a view controller that never deinitialises.

## How it works under the hood

### Anatomy of a cycle

The textbook cycle is two objects that own each other. The real-world cycle is usually longer and runs through something you do not think of as an owner, like a closure or a framework object.

```mermaid
flowchart LR
  VC["ProfileViewController"] -->|"strong: viewModel"| VM["ProfileViewModel"]
  VM -->|"strong: onUpdate closure"| CL["Closure context"]
  CL -->|"strong: captured self"| VC
```

A closure is a reference-counted heap object (a context) holding everything it captured. Capturing `self` in a closure stores a strong reference to `self` in that context. If the closure is then stored, directly or indirectly, by something `self` owns, you have a loop.

A cycle needs **storage**. A closure that is executed and discarded (a `map` body, `UIView.animate`, a one-shot `DispatchQueue.main.async`) cannot form a cycle, because nothing keeps the closure alive after it runs. It can only **extend** `self`'s lifetime until it finishes.

What one weak reference changes is easiest to see when a screen is closed:

```play
retain-cycle
```

### Roots and why "leaked" is not the same as "abandoned"

The leak detectors work like a tracing collector run on demand. They scan memory from **roots** (globals, thread stacks, registers) and report heap blocks that nothing reachable points to. That definition matters:

- A **leak** in the tool's sense is an unreachable block: a cycle with no outside references. The Leaks instrument and the Memory Graph's purple warnings find these.
- **Abandoned memory** is still reachable but never used again: a cache that only grows, a singleton holding an array of dismissed view controllers, a notification centre block that keeps a screen alive. Leak tools do not flag it, because a root still reaches it. You find it with Allocations generations or by inspecting the Memory Graph for objects that should not exist.

In interviews, saying this distinction out loud is a strong signal.

### The usual suspects

| Source | The strong edge you forget | Fix |
| --- | --- | --- |
| Closure stored on `self` or on something `self` owns | Closure context retains `self` | `[weak self]`, or do not store the closure |
| Delegate | `child.delegate = parent` declared strong | `weak var delegate`, protocol constrained to `AnyObject` |
| `Timer` with target/selector | Timer retains target; run loop retains repeating timer | Block API with `[weak self]`, invalidate when hidden |
| `CADisplayLink` | Display link retains target; run loop retains link | Weak proxy target, `invalidate()` when done |
| `NotificationCenter` block observer | Centre retains block; block retains `self` | `[weak self]`, remove the token |
| Combine `sink` stored in `cancellables` | `self` owns cancellable owns subscriber owns closure owns `self` | `[weak self]`, or `assign(to: &$property)` |
| `assign(to:on: self)` | Retains `self` strongly | `assign(to: &$property)` on iOS 14+ |
| Long-lived `Task` with an infinite loop | Task closure retains `self` until the task ends | `[weak self]` inside the loop, cancel the task |
| `URLSession(configuration:delegate:delegateQueue:)` | Session retains its delegate until invalidated | `finishTasksAndInvalidate()` or `invalidateAndCancel()` |
| Child holding parent | `child.parent` declared strong | `weak` or `unowned` back-reference |
| `lazy var` stored closure that uses `self` | Stored closure property retains `self` | `[weak self]` or `[unowned self]` |

### Timers and display links in detail

A repeating `Timer` scheduled on a run loop is retained by that run loop until it is invalidated. The target/selector API also retains the **target**. So the chain is run loop → timer → view controller. The controller's `deinit` would invalidate the timer, but `deinit` never runs because the timer keeps the controller alive. The block-based API (`Timer.scheduledTimer(withTimeInterval:repeats:block:)`, iOS 10+) does not retain a target, so `[weak self]` in the block breaks the loop. You should still invalidate it, otherwise the timer keeps firing an empty block forever.

`CADisplayLink` has only a target/selector API (plus a run loop), with exactly the same problem. The standard fix is a small proxy object that holds the real target weakly.

### Notification observers

`addObserver(_:selector:name:object:)` does **not** retain the observer, and since iOS 9 the centre stops sending to deallocated observers, so no removal is needed. `addObserver(forName:object:queue:using:)` is different: the centre retains the **block** until you pass the returned token to `removeObserver(_:)`. If the block captures `self` strongly, the screen is kept alive by a global singleton. That is abandoned memory, not a leak the tool will flag.

The async alternative, `for await note in NotificationCenter.default.notifications(named:)` inside a `Task`, keeps the task (and whatever it captured) alive until the task is cancelled.

### Tasks capture `self`, and that is usually fine

`Task { ... }` closures are allowed to use `self` implicitly. The closure captures `self` strongly, but the task does not store itself on `self` unless you do it, and when the task finishes the closure is released. A task that loads data and finishes merely **extends** the lifetime of `self` until the load completes, which is often what you want.

It becomes a leak when the task never finishes. Two forms are common:

1. Nobody stores the task: `for await` over a stream that never ends, or a `while true` polling loop, keeps `self` alive forever.
2. `self` stores the handle of such a task and plans to call `task.cancel()` in `deinit`. The task holds `self` strongly, so `deinit` never runs.

The fix for infinite loops is a weak capture **and** a strong reference only per iteration:

```swift
listenTask = Task { [weak self] in
    for await event in events {
        guard let self else { return }   // strong only inside this iteration
        self.handle(event)
    }
}
```

If you write `guard let self` **before** the loop, `self` is strong for the whole loop and the weak capture achieves nothing.

### `URLSession` retains its delegate

`URLSession` keeps a strong reference to its delegate until the session is invalidated. A class that creates its own session with `delegate: self` and never calls `finishTasksAndInvalidate()` or `invalidateAndCancel()` leaks itself and the session. The shared session and sessions without a delegate do not have this problem; per-task delegates (`URLSessionTaskDelegate` passed to async APIs like `data(for:delegate:)`) are retained only for the duration of the task.

### Weak or unowned

Both break a cycle. The choice is about what happens if your lifetime assumption is wrong:

| Question | Weak | Unowned |
| --- | --- | --- |
| Can the referenced object die first? | Allowed, reads `nil` | Crash on access |
| Optional | Yes | No (or `unowned T?`) |
| Cost | Side table on the target | Unowned count update |
| Good for | Delegates, parents, closures that may outlive `self` | Structural relationships where the target always outlives the reference |

Use `unowned` only when you can point at the code that makes the lifetime guarantee, for example a parent that owns and destroys its children. For any closure that is called asynchronously, use `weak`.

## Code examples

### Delegates must be weak, and the protocol must be class-bound

```swift
@MainActor
protocol CheckoutViewDelegate: AnyObject {        // AnyObject: required for `weak`
    func checkoutViewDidTapPay(_ view: CheckoutView)
}

final class CheckoutView: UIView {
    weak var delegate: (any CheckoutViewDelegate)?   // the owner sets itself as delegate

    @objc private func payTapped() {
        delegate?.checkoutViewDidTapPay(self)
    }
}

final class CheckoutViewController: UIViewController, CheckoutViewDelegate {
    private let checkoutView = CheckoutView()        // strong: VC owns the view

    override func viewDidLoad() {
        super.viewDidLoad()
        checkoutView.delegate = self                 // weak back edge, no cycle
        view.addSubview(checkoutView)
    }

    func checkoutViewDidTapPay(_ view: CheckoutView) { /* ... */ }
}
```

Without `AnyObject`, the protocol could be adopted by a struct, and `weak` is meaningless for value types, so the compiler refuses `weak var delegate: (any CheckoutViewDelegate)?`.

### Timer: the leak and the fix

```swift
final class CountdownViewController: UIViewController {
    private var timer: Timer?
    private var remaining = 60

    // ❌ leaks: run loop -> timer -> self, and deinit never runs to invalidate it
    func startLeaky() {
        timer = Timer.scheduledTimer(timeInterval: 1, target: self,
                                     selector: #selector(tick), userInfo: nil, repeats: true)
    }

    // ✅ no cycle: the block holds self weakly
    func start() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }   // scheduled on the main run loop
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        timer?.invalidate()             // stop firing even though there is no cycle
        timer = nil
    }

    @objc private func tick() { remaining -= 1 }
}
```

### A weak proxy for `CADisplayLink`

```swift
import UIKit

final class DisplayLinkProxy {
    private weak var target: AnyObject?
    private let action: (AnyObject, CADisplayLink) -> Void

    init<Target: AnyObject>(target: Target, action: @escaping (Target, CADisplayLink) -> Void) {
        self.target = target
        self.action = { object, link in action(object as! Target, link) }
    }

    @objc func step(_ link: CADisplayLink) {
        guard let target else {
            link.invalidate()            // target is gone: tear down automatically
            return
        }
        action(target, link)
    }
}

final class WaveView: UIView {
    private var link: CADisplayLink?

    func startAnimating() {
        let proxy = DisplayLinkProxy(target: self) { view, link in
            view.advance(by: link.targetTimestamp - link.timestamp)
        }
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.step(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link                 // the link retains the proxy, not the view
    }

    isolated deinit { link?.invalidate() }   // Swift 6.2+; runs now, because nothing keeps the view alive

    private func advance(by delta: CFTimeInterval) { setNeedsDisplay() }
}
```

### Combine: `sink` and `assign`

```swift
import Combine

@MainActor
final class SearchViewModel: ObservableObject {
    @Published var query = ""
    @Published private(set) var results: [String] = []
    @Published private(set) var isEmpty = true
    private var cancellables = Set<AnyCancellable>()
    private var searchTask: Task<Void, Never>?

    init(search: @escaping @Sendable (String) async -> [String]) {
        // ❌ cycle: self -> cancellables -> sink -> closure -> self
        // $query.sink { self.log($0) }.store(in: &cancellables)

        // ❌ cycle too: assign(to:on:) retains its object strongly
        // $results.map(\.isEmpty).assign(to: \.isEmpty, on: self).store(in: &cancellables)

        // ✅ assign(to: &$property) ties the subscription to the @Published storage, no AnyCancellable
        $results.map(\.isEmpty).assign(to: &$isEmpty)

        // ✅ weak capture in a stored sink
        $query
            .debounce(for: .milliseconds(300), scheduler: RunLoop.main)
            .removeDuplicates()
            .sink { [weak self] text in
                guard let self else { return }
                self.searchTask?.cancel()        // a newer query replaces the older search
                self.searchTask = Task { [weak self] in
                    let found = await search(text)
                    guard !Task.isCancelled else { return }
                    self?.results = found
                }
            }
            .store(in: &cancellables)
    }
}
```

### Notification block observer

```swift
final class PlayerViewController: UIViewController {
    private var token: (any NSObjectProtocol)?

    override func viewDidLoad() {
        super.viewDidLoad()
        token = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification,
            object: nil, queue: .main
        ) { [weak self] _ in                     // the centre retains this block
            MainActor.assumeIsolated { self?.pause() }
        }
    }

    isolated deinit {                            // Swift 6.2+: runs on the main actor
        if let token { NotificationCenter.default.removeObserver(token) }
    }

    private func pause() {}
}
```

> [!NOTE]
> A `UIViewController` or `UIView` is main-actor isolated, but a plain `deinit` is nonisolated, so in Swift 6 mode it cannot read a non-`Sendable` stored property such as an observer token or a `CADisplayLink`. `isolated deinit` fixes that from Swift 6.2 on, and for the main actor it works with older deployment targets too. With an older compiler, store the token in a `nonisolated(unsafe)` property or remove the observer on a lifecycle event instead.

### `URLSession` with a delegate

```swift
@MainActor
final class DownloadManager: NSObject, URLSessionDownloadDelegate {
    private lazy var session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
    // The session now retains self until it is invalidated.

    func start(_ url: URL) { session.downloadTask(with: url).resume() }

    func shutDown() {
        session.finishTasksAndInvalidate()        // breaks session -> delegate after tasks end
    }

    // The session calls its delegate on its own queue, so this method is nonisolated.
    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                                didFinishDownloadingTo location: URL) {}
}
```

### Leak checks in unit tests

```swift
import XCTest

extension XCTestCase {
    /// Fails the test if `instance` is still alive when the test tears down.
    @MainActor
    func trackForMemoryLeaks(_ instance: AnyObject,
                             file: StaticString = #filePath, line: UInt = #line) {
        addTeardownBlock { [weak instance] in
            XCTAssertNil(instance, "Potential memory leak: instance was not deallocated.",
                         file: file, line: line)
        }
    }
}

final class ProfileViewModelTests: XCTestCase {
    @MainActor
    func test_load_doesNotLeak() async {
        let api = StubProfileAPI()
        let sut = ProfileViewModel(api: api)
        trackForMemoryLeaks(sut)
        trackForMemoryLeaks(api)

        await sut.load()

        XCTAssertEqual(sut.name, "Ada")
    }
}
```

Swift Testing has no `addTeardownBlock`, so scope the object and check a weak reference afterwards:

```swift
import Testing

@MainActor
@Test func profileViewModelIsReleased() async {
    weak var weakSUT: ProfileViewModel?
    do {
        let sut = ProfileViewModel(api: StubProfileAPI())
        weakSUT = sut
        await sut.load()
        #expect(sut.name == "Ada")
    }
    #expect(weakSUT == nil, "ProfileViewModel leaked")
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Every closure that uses `self` needs `[weak self]`." Only **stored** or long-lived closures can form cycles. `UIView.animate`, `map`, `DispatchQueue.main.async` and a `Task` that finishes only extend `self`'s lifetime. Sprinkling `[weak self]` everywhere adds optional handling and can hide real ownership problems.

> [!TRAP]
> `[weak self]` on the **inner** closure does not help if the **outer** closure is the one stored. To capture `self` weakly in the inner closure, the outer closure must capture `self` first, and it does so strongly. Put `[weak self]` on the outermost stored closure.

> [!TRAP]
> `guard let self else { return }` at the top of a long-running `Task` or before an infinite `for await` loop makes `self` strong for the whole loop. Unwrap inside each iteration instead.

> [!TRAP]
> "The Leaks instrument shows nothing, so there is no leak." Leaks only finds **unreachable** memory. A screen kept alive by a singleton, a notification centre block or a growing cache is reachable, so it is invisible to Leaks. Use Allocations generations and the Memory Graph.

> [!WARNING]
> Invalidating a repeating `Timer` or `CADisplayLink` in `deinit` is a common "fix" that does nothing: `deinit` never runs while the timer keeps the target alive. Invalidate on a lifecycle event, or break the strong edge with a block or a weak proxy first.

> [!WARNING]
> `assign(to:on:)` retains the object you pass. Assigning to a property of `self` and storing the cancellable on `self` is a guaranteed cycle. Use `assign(to: &$property)`.

> [!TRAP]
> "`unowned self` is faster, so use it in closures." If the closure can run after `self` is gone (network callbacks, timers, notifications), `unowned` turns a harmless no-op into a crash. The performance difference is negligible in UI code.

## Interview questions

### Q1. What is a retain cycle and why doesn't ARC clean it up?

A retain cycle is a set of objects that reference each other strongly in a loop, for example a view controller that owns a view model whose stored closure captures the view controller. ARC frees an object only when its strong count reaches zero. Inside a loop, each object holds the next one's count at one or above, so even when the rest of the app drops all references to the group, none of them reaches zero.

ARC is pure reference counting: it never traces the object graph from roots, so it has no way to notice that a group is unreachable. That is the price of deterministic, pause-free deallocation. The fix is always to make one edge in the loop non-owning (`weak` or `unowned`), or to break the edge explicitly at a known lifecycle point (invalidate a timer, cancel a task, remove an observer).

### Q2. Why must delegates be `weak`, and why does the protocol need `AnyObject`?

The usual relationship is owner and owned: a view controller owns a table view and sets itself as the table's delegate. If the delegate reference were strong, the table would own the controller and the controller would own the table: a cycle. Making the back edge weak means the owner can be freed, and the delegate reference simply becomes `nil`.

`weak` only makes sense for reference types, because only class instances have a reference count and a side table. A protocol without a class constraint could be adopted by a struct, so `weak var delegate: (any MyDelegate)?` is a compile error. Declaring `protocol MyDelegate: AnyObject` restricts it to classes and makes `weak` legal. (Older code uses `: class`, which means the same thing.)

The exception is a delegate that the object is expected to own, like `URLSession`'s delegate, which is retained by design until invalidation.

### Q3. Does `DispatchQueue.main.async { self.update() }` need `[weak self]`?

No, not for correctness. The queue retains the closure only until it runs, and then releases it, so there is no cycle. The only effect is that `self` lives until the block executes, which is usually a few milliseconds later.

Use `[weak self]` when extending the lifetime is undesirable: `asyncAfter` with a long delay where the work is pointless if the screen is gone, or work whose side effects (analytics, navigation) should not happen after dismissal. That is a behavioural decision, not a memory-safety one. In Swift 6 code you would more often write `Task { @MainActor in ... }` or call a `@MainActor` method directly, and the same reasoning applies.

### Q4. When does a `Task` cause a leak, and why don't most tasks need `[weak self]`?

A `Task` closure captures `self` strongly (implicit `self` is allowed there), but nothing stores the closure after the task finishes. A task that awaits a network call and updates state merely keeps `self` alive until it completes. That is not a leak and is often desired.

It leaks when the task does not finish: an infinite `for await` over a stream, a polling `while !Task.isCancelled` loop, or a task awaiting something that never resumes. If `self` stores the task handle to cancel it in `deinit`, you get a true cycle: the task holds `self`, so `deinit` never runs, so the task is never cancelled.

The fix: capture `[weak self]`, unwrap strongly **inside** each iteration, cancel the task on a lifecycle event (`viewDidDisappear`, `onDisappear`), and in SwiftUI prefer the `.task` modifier, which cancels automatically when the view disappears.

### Q5. Find the leak.

```swift
final class ChatViewController: UIViewController {
    private let socket = ChatSocket()

    override func viewDidLoad() {
        super.viewDidLoad()
        socket.onMessage = { message in
            DispatchQueue.main.async { [weak self] in
                self?.append(message)
            }
        }
    }
    private func append(_ message: String) {}
}
```

The view controller owns `socket`, which stores `onMessage`. The inner closure captures `self` weakly, but to make `self` available to the inner closure, the **outer** closure must capture `self` itself, and it captures it strongly. So the stored outer closure holds the controller: controller → socket → outer closure → controller.

Fix by moving the capture list to the stored closure:

```swift
socket.onMessage = { [weak self] message in
    DispatchQueue.main.async { self?.append(message) }   // inner captures the weak optional
}
```

The rule: put `[weak self]` on the closure that is stored, which is usually the outermost one.

### Q6. How do `Timer` and `CADisplayLink` create cycles, and how do you fix them?

Both are retained by the run loop while scheduled, and the target/selector APIs retain their target. So the chain is run loop → timer → target. If the target is a view controller that plans to invalidate the timer in `deinit`, `deinit` never runs: the run loop is a root, so this is abandoned memory that keeps firing.

Fixes, in order of preference:

- For `Timer`, use the block-based API (iOS 10+) with `[weak self]`, and still invalidate it when the screen disappears so it stops firing.
- For `CADisplayLink`, which has no block API, use a proxy object that holds the real target weakly and invalidates the link when the target is gone.
- Tie the lifetime to visibility: start in `viewDidAppear`, invalidate in `viewDidDisappear`.
- In async code, replace the timer with a `Task` loop using `Task.sleep(for:)` and cancel the task.

### Q7. How do Combine subscriptions leak, and what is the difference between `assign(to:on:)` and `assign(to:)`?

`sink` returns an `AnyCancellable` that owns the subscriber, which owns the closure. Storing that cancellable in `self.cancellables` while the closure captures `self` strongly gives self → set → cancellable → subscriber → closure → self. The fix is `[weak self]` in the sink.

`assign(to: \.property, on: object)` retains `object` strongly for the lifetime of the subscription. When `object` is `self` and the cancellable is stored on `self`, it is a cycle you cannot fix with a capture list.

`assign(to: &$property)` (iOS 14+) republishes into a `@Published` property. It returns no cancellable; the subscription's lifetime is tied to the `@Published` property's storage and ends when the owning object is deallocated. That is the right way to bind a pipeline into a property of the same object.

### Q8. Does a `NotificationCenter` observer leak?

It depends on the API. `addObserver(_:selector:name:object:)` does not retain the observer, and since iOS 9 you no longer need to remove it before the observer deallocates.

`addObserver(forName:object:queue:using:)` retains the **block** until you call `removeObserver` with the returned token. If the block captures `self` strongly, the notification centre (a global singleton) keeps `self` alive. This is abandoned memory rather than a cycle, so the Leaks instrument will not report it, but the screen stays in memory and keeps reacting to notifications.

The async API, `NotificationCenter.default.notifications(named:)`, is an `AsyncSequence`; iterating it in a `Task` keeps that task running until it is cancelled, with the same capture concerns as any long-lived task.

### Q9. How do you choose between `weak` and `unowned`?

Ask: "Can the referenced object ever be deallocated before this reference is used?" If yes, or if you are not sure, use `weak`: it becomes `nil` and the code can handle that. If no, and the guarantee is structural (the referenced object owns the referencing one and destroys it), `unowned` is acceptable and removes optional handling.

Good `unowned` cases: a child view model whose parent owns it and is guaranteed to outlive it; a `lazy var` closure stored on `self` that cannot run after `self` dies. Bad cases: anything asynchronous (network callbacks, timers, notifications, animations completing after dismissal), because those can run after the owner is gone.

The costs are both small: weak forces a side table and an extra indirection, unowned an extra count. The decision is about failure mode: `nil` versus a crash.

> [!SENIOR]
> On a team I treat `unowned` as a code-review flag: allowed, but the author must point at the line that guarantees the lifetime. Most `unowned` crashes I have seen came from a refactor that changed presentation or ownership months after the original code was written.

### Q10. A view controller never deinitialises. Walk me through how you debug it.

1. **Confirm it**: add a `deinit { print(...) }` or a breakpoint, push and pop the screen a few times. If no `deinit` appears, something still owns it.
2. **Capture the graph**: repeat the push and pop three times, then click **Debug Memory Graph** in Xcode. Filter the navigator by the controller's class name. Three instances alive when the screen is closed confirms it.
3. **Read the incoming references**: select an instance. The graph shows who points at it. Follow strong edges (bold lines) back until you find either a loop (a cycle) or a root such as a singleton, the notification centre, a run loop or a timer (abandoned memory).
4. **Get allocation backtraces**: enable Malloc Stack Logging (Scheme, Run, Diagnostics, Live Allocations Only). The inspector then shows where each object in the chain was created, for example the line that created the closure context or the `AnyCancellable`.
5. **Fix the edge**: make the back edge weak, add `[weak self]` to the stored closure, invalidate the timer, remove the observer token or cancel the task.
6. **Prove it**: repeat step 2 and see zero instances, then add an automated leak check in a unit test or UI flow so it does not regress.

Closure contexts appear in the graph as nodes named after the closure or as `Swift closure context`, which is the usual clue that a captured `self` is the problem.

### Q11. What is the difference between the Leaks instrument and Allocations generations?

**Leaks** periodically scans the process like a tracing collector: it starts from roots (globals, stacks, registers) and reports heap blocks nothing reachable points to. It finds classic cycles that nothing outside references. It does not find memory that is still reachable.

**Allocations** records every allocation with its backtrace. With **Mark Generation** you take a snapshot, perform an action that should be memory neutral (open and close a screen), mark again, and repeat. Each generation lists objects created in that interval that are still alive. If every open-close cycle leaves a `ProfileViewController`, a view model and some images behind, that is growth, whether or not the objects are technically reachable.

I use generations for "memory grows every time I do X" problems and Leaks plus the Memory Graph for "this object should be gone".

### Q12. How do you write an automated test that catches retain cycles?

Create the object under test inside the test, hold a weak reference to it, exercise it, then assert that the weak reference is `nil` after the strong references are gone.

In XCTest the common helper registers `addTeardownBlock { [weak instance] in XCTAssertNil(instance) }`, which runs after the test method returns and its locals are released. Call it for the system under test and its important collaborators.

In Swift Testing there is no teardown block, so scope the object in a `do { }` block (or a helper function), capture it weakly, and `#expect(weakRef == nil)` after the scope ends.

Caveats: tasks the object started may still be running and legitimately holding it, so await them or cancel them first; autoreleased Objective-C objects may need an `autoreleasepool` around the scope; and singletons injected into the object will keep their own references. These tests are cheap and catch most regressions from refactors.

### Q13. What does `URLSession` do with its delegate, and why does it matter?

A `URLSession` created with `init(configuration:delegate:delegateQueue:)` keeps a **strong** reference to its delegate until the session is invalidated. That is documented behaviour, so the session can deliver callbacks without the delegate disappearing. If a manager class creates a session with `delegate: self` and stores the session, you have self → session → self, and even without storing it, the session (held internally by the system while it has tasks, and until invalidation) keeps the delegate alive.

The fix is to call `finishTasksAndInvalidate()` (lets running tasks finish) or `invalidateAndCancel()` when the owner is done, for example in a `shutDown()` method called from the owning screen's teardown. For simple requests use `URLSession.shared` with async APIs, and for per-request callbacks use the task-level delegate parameter on the async methods, which is held only for that task.

### Q14. Find the leak in this SwiftUI code.

```swift
@Observable @MainActor
final class LiveScoreModel {
    var score = 0
    @ObservationIgnored private var task: Task<Void, Never>?

    func start(feed: AsyncStream<Int>) {
        task = Task {
            for await value in feed {
                score = value
            }
        }
    }

    deinit { task?.cancel() }
}
```

The task closure uses `score`, which implicitly captures `self` strongly. If the feed never finishes, the task runs forever and keeps the model alive, and the model stores the task, so `deinit` never runs to cancel it.

```swift
func start(feed: AsyncStream<Int>) {
    task?.cancel()
    task = Task { [weak self] in
        for await value in feed {
            guard let self else { return }   // strong only for this iteration
            self.score = value
        }
    }
}
```

Now the model can be freed between elements, `deinit` cancels the task, and cancellation finishes the `for await`. (`Task` is `Sendable`, so even the nonisolated `deinit` of a main-actor class may read the stored handle and cancel it. That needs `@ObservationIgnored`: without it, `@Observable` turns `task` into a main-actor computed property that `deinit` cannot touch.) Even better: let the view own the work with `.task { await model.listen(to: feed) }`, which SwiftUI cancels when the view disappears.

### Q15. How would you stop leaks from coming back across a large team?

Treat it as a process problem, not a one-off fix:

- **Automated checks**: a `trackForMemoryLeaks` helper (or Swift Testing equivalent) applied to every view model and coordinator test by convention; a UI test or debug-only screen tracker that counts live view controllers after a navigation flow and fails if the count does not return to the baseline.
- **Debug instrumentation**: a debug-build tracker that logs any view controller still alive a few seconds after it was dismissed (`viewDidDisappear` plus `isMovingFromParent` or `isBeingDismissed`, then a weak check later).
- **Lint rules**: flag `assign(to:on: self)`, target/selector `Timer` APIs, and block-based notification observers without token storage.
- **Code review guidance**: `[weak self]` on stored closures, weak delegates, `unowned` only with a stated lifetime guarantee.
- **Production signals**: memory footprint and out-of-memory terminations from MetricKit, broken down by app version, so a leak introduced in a release is visible.

> [!SENIOR]
> The highest-value item is usually the dismissed-screen tracker. It catches the leaks users actually hit (whole screens with their images and caches) and points straight at the class, without anyone running Instruments.

## Problem solving

### Problem 1: Fix three leaks in one screen

Find every leak in this view controller and fix it without changing behaviour.

```swift
final class FeedViewController: UIViewController {
    private let viewModel = FeedViewModel()
    private var refreshTimer: Timer?
    private var cancellables = Set<AnyCancellable>()

    override func viewDidLoad() {
        super.viewDidLoad()
        viewModel.onError = { error in
            self.showAlert(error)
        }
        viewModel.$items
            .sink { items in self.render(items) }
            .store(in: &cancellables)
        refreshTimer = Timer.scheduledTimer(timeInterval: 30, target: self,
                                            selector: #selector(refresh),
                                            userInfo: nil, repeats: true)
    }

    isolated deinit { refreshTimer?.invalidate() }

    @objc private func refresh() { viewModel.reload() }
    private func showAlert(_ error: Error) {}
    private func render(_ items: [String]) {}
}
```

#### Solution

```swift
import Combine
import UIKit

final class FeedViewController: UIViewController {
    private let viewModel = FeedViewModel()
    private var refreshTimer: Timer?
    private var cancellables = Set<AnyCancellable>()

    override func viewDidLoad() {
        super.viewDidLoad()
        // 1. self -> viewModel -> onError -> self: weak capture on the stored closure
        viewModel.onError = { [weak self] error in
            self?.showAlert(error)
        }
        // 2. self -> cancellables -> sink closure -> self: weak capture
        viewModel.$items
            .sink { [weak self] items in self?.render(items) }
            .store(in: &cancellables)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // 3. run loop -> timer -> target self: block API with weak self, tied to visibility
        refreshTimer?.invalidate()
        refreshTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        refreshTimer?.invalidate()
        refreshTimer = nil
    }

    private func refresh() { viewModel.reload() }
    private func showAlert(_ error: Error) {}
    private func render(_ items: [String]) {}
}
```

The original `deinit` could never run, so invalidating there was dead code. Moving the timer to the visibility lifecycle also stops background refreshes for a hidden screen, which is a behaviour improvement worth mentioning.

### Problem 2: A leak-detecting screen tracker for debug builds

Write a debug-only helper that warns when a view controller is still alive two seconds after it was popped or dismissed.

#### Solution

```swift
import UIKit
import os

#if DEBUG
@MainActor
enum LeakTracker {
    private static let log = Logger(subsystem: "app", category: "leaks")

    /// Call from viewDidDisappear.
    static func checkIfDismissed(_ controller: UIViewController) {
        let isLeaving = controller.isMovingFromParent
            || controller.isBeingDismissed
            || controller.navigationController?.isBeingDismissed == true
        guard isLeaving else { return }

        let name = String(describing: type(of: controller))
        Task { [weak controller] in
            try? await Task.sleep(for: .seconds(2))
            if controller != nil {
                log.fault("Possible leak: \(name, privacy: .public) is alive 2s after dismissal")
                assertionFailure("Possible leak: \(name)")
            }
        }
    }
}
#endif

// Outside the #if, so subclasses still compile in release builds.
class TrackedViewController: UIViewController {
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        #if DEBUG
        LeakTracker.checkIfDismissed(self)
        #endif
    }
}
```

The task captures the controller **weakly**, so the tracker itself never extends its lifetime. Two seconds covers dismissal animations and short in-flight work. The visible controller of a dismissed navigation stack is covered by the third check. Children of a custom container are not: when the container is popped or dismissed, their own `isMovingFromParent` stays `false`, so check each child when the container fires.

## Recap

- A cycle needs a loop of strong references, and one-shot closures cannot form one; they only extend lifetime.
- Delegates are `weak` and their protocols are `AnyObject`-constrained.
- Timers and display links are retained by the run loop and retain their target; `deinit` invalidation never runs, so break the edge first.
- Block-based notification observers are retained by the centre until the token is removed.
- Combine: `[weak self]` in stored `sink`s, `assign(to: &$property)` instead of `assign(to:on: self)`.
- Tasks capture `self` strongly; only never-ending tasks leak. Unwrap `self` inside each loop iteration, cancel on lifecycle events.
- `URLSession` retains its delegate until invalidated.
- Prefer `weak`; use `unowned` only with a structural lifetime guarantee.
- Leaks finds unreachable memory; Allocations generations and the Memory Graph find abandoned memory.
- Automate: weak-reference checks in tests and a dismissed-screen tracker in debug builds.
