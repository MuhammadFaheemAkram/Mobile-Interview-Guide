---
title: Rapid-Fire Revision
summary: Over 150 short iOS questions with one-to-three sentence answers across Swift, memory, Objective-C, GCD, Swift concurrency, UIKit, SwiftUI, Combine, data, lifecycle, architecture, performance, testing, delivery, security and system design, plus the numbers to know and the red-flag answers to avoid.
level: core
tags: [revision, flashcards, swift, uikit, swiftui, concurrency, rapid-fire]
checked: 2026-12-23
---

## Overview

This page is for the evening before an interview, or the 30 minutes before a call. Every question has a short answer: the kind you give in a screening round, or the first sentence of a longer deep-dive answer. Turn on Practice mode, read each question, answer out loud, then reveal.

It does not replace the full topics. When an answer here feels thin or unfamiliar, go back to its section. Each question starts with its area (`Swift:`, `GCD:`, `SwiftUI:` and so on), and the areas follow the order of the guide, so a weak area points straight to the section to revisit.

## How it works under the hood

### How to use this page

1. Turn on Practice mode so answers are hidden.
2. Go area by area. Answer each question out loud in one or two sentences.
3. Reveal and compare. If you missed the key term or the mechanism, note the question number.
4. Do a second pass of only the noted questions.
5. Read the numbers table and the red-flag list last, just before you stop.

### The rapid-fire answer formula

A good short answer has three beats: **what it is, how it works one level down, one trade-off**. "An actor serialises access to its state through its own executor; callers from outside must `await`, and because actors are reentrant, state can change across a suspension point." That is one breath, and it invites the follow-up you want.

```mermaid
flowchart LR
  A["What it is: one clause"] --> B["Mechanism: one level down"]
  B --> C["Trade-off or gotcha"]
  C --> D["Pause and let them dig"]
```

> [!TIP]
> In a real interview the rapid-fire answer is your opening line, not the whole answer. Say it, then pause. If the interviewer wants more, they ask, and you continue with an example and the trade-off.

## Code examples

### Numbers and versions to know

| Item | Value |
| --- | --- |
| Current toolchain | Swift 6.4, Xcode 27, iOS 27 (September 2026) |
| Swift 6.3 | March 2026: official Android SDK, `@c` for C interop |
| Swift 6.2 | Xcode 26 and iOS 26 (September 2025): approachable concurrency, default `MainActor` isolation, `@concurrent`, `InlineArray`, `Span` |
| Swift 6.0 | Xcode 16 and iOS 18 (September 2024): Swift 6 language mode, typed throws, `Mutex` and `Atomic`, Swift Testing |
| Swift 5.9 | Xcode 15 and iOS 17 (2023): macros, `@Observable`, `~Copyable`, `if` and `switch` expressions |
| Swift 5.5 | 2021: `async`/`await`, actors, `Sendable`; back-deployed to iOS 13 |
| Minimum OS for key APIs | `NavigationStack` iOS 16; `@Observable` and SwiftData iOS 17; `Mutex` and `Atomic` iOS 18; Liquid Glass iOS 26 |
| Frame budget | 16.67 ms at 60 Hz, 8.33 ms at 120 Hz (ProMotion) |
| Hang | Main thread unresponsive for 250 ms or more |
| Launch goal | First frame in about 400 ms; the system watchdog kills a launch that takes around 20 seconds |
| Extra background time | About 30 seconds with `beginBackgroundTask` |
| Push payload | 4 KB for regular notifications, 5 KB for VoIP |
| Notification service extension | About 30 seconds to modify content |
| Live Activity | Up to 8 hours active, then up to 4 more hours on the Lock Screen |
| Widget refreshes | Roughly 40 to 70 reloads a day for a frequently viewed widget |
| Touch target | At least 44 by 44 points |
| Dynamic Type | 12 sizes: 7 standard and 5 accessibility sizes |
| Cellular download prompt | Apps over 200 MB ask before downloading on cellular |
| TestFlight | 100 internal testers, up to 10,000 external testers, builds expire after 90 days |
| Phased release | 7 days for automatic updates: 1, 2, 5, 10, 20, 50, 100 percent; can be paused |
| App Review | Most submissions reviewed within about a day |
| Cooperative thread pool | About one thread per CPU core |
| Privacy manifests | Since May 2024, App Store Connect rejects apps that use required-reason APIs without declaring the reasons |
| CocoaPods | Trunk read-only since 2 December 2026: existing pods still install, no new versions; use Swift Package Manager |

### Five snippets to be able to write from memory

An actor-protected cache with in-flight deduplication:

```swift
actor ImageCache {
    private var images: [URL: Data] = [:]
    private var inFlight: [URL: Task<Data, any Error>] = [:]

    func data(for url: URL) async throws -> Data {
        if let cached = images[url] { return cached }
        if let running = inFlight[url] { return try await running.value }
        let task = Task { try await URLSession.shared.data(from: url).0 }
        inFlight[url] = task
        defer { inFlight[url] = nil }
        let data = try await task.value
        images[url] = data   // Re-check state after await: actors are reentrant.
        return data
    }
}
```

Bridging a callback API with a checked continuation:

```swift
struct Profile: Sendable { let id: String; let name: String }

// A callback-based client we do not own.
protocol LegacyProfileClient: Sendable {
    func fetchProfile(id: String, completion: @escaping @Sendable (Result<Profile, any Error>) -> Void)
}

extension LegacyProfileClient {
    func profile(id: String) async throws -> Profile {
        try await withCheckedThrowingContinuation { continuation in
            fetchProfile(id: id) { result in
                continuation.resume(with: result)   // Resume exactly once on every path.
            }
        }
    }
}
```

Bridging a multi-value callback with `AsyncStream`:

```swift
protocol FeedToken: Sendable { func cancel() }

protocol PriceFeed: Sendable {
    /// Calls `onPrice` for every update until the returned token is cancelled.
    func subscribe(_ onPrice: @escaping @Sendable (Decimal) -> Void) -> any FeedToken
}

extension PriceFeed {
    var prices: AsyncStream<Decimal> {
        AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
            let token = subscribe { continuation.yield($0) }
            continuation.onTermination = { _ in token.cancel() }   // Consumer cancelled or stream ended.
        }
    }
}
```

A task owned by a view controller, cancelled with its view:

```swift
import UIKit

final class FeedViewController: UIViewController {
    private var loadTask: Task<Void, Never>?

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        loadTask?.cancel()   // A cancelled swipe-back appears again without disappearing.
        loadTask = Task { [weak self] in
            guard let items = try? await FeedAPI.load() else { return }
            self?.render(items)
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        loadTask?.cancel()
    }

    private func render(_ items: [String]) { /* apply snapshot */ }
}

enum FeedAPI { static func load() async throws -> [String] { [] } }
```

A Swift Testing parameterised test:

```swift
import Testing

struct PriceFormatterTests {
    @Test("Formats minor units", arguments: [(0, "0.00"), (5, "0.05"), (12_345, "123.45")])
    func formats(minorUnits: Int, expected: String) {
        #expect(PriceFormatter.format(minorUnits: minorUnits) == expected)
    }
}

enum PriceFormatter {
    static func format(minorUnits: Int) -> String {
        String(format: "%d.%02d", minorUnits / 100, minorUnits % 100)
    }
}
```

## Pitfalls and interview traps

### Red-flag answers

These answers cost candidates their level. Know them, and know what to say instead.

| Red-flag answer | Say instead |
| --- | --- |
| "`atomic` makes a property thread-safe." | It makes a single get or set atomic; compound operations still race. |
| "`async` code runs on a background thread." | It runs where its isolation says; `await` suspends without blocking, and nonisolated async functions run on the caller's actor under approachable concurrency. |
| "I wait for the async call with a `DispatchSemaphore`." | Never block a thread to wait for async work; it can deadlock the main thread or starve the cooperative pool. |
| "I use `unowned` everywhere because it is faster." | `unowned` traps if the object is gone; use it only when lifetimes are guaranteed. `weak` is the safe default. |
| "`@unchecked Sendable` fixes the error." | It silences the compiler; you must prove the type is thread-safe with a lock or immutability. |
| "Wrap it in `DispatchQueue.main.async` to fix it." | That hides an ordering bug; find which state is read too early. |
| "Structs always live on the stack." | Storage depends on context: escaping captures, existentials and class properties put values on the heap. |
| "Combine is deprecated." | It is supported but gets no new features; new code prefers `async`/`await`, `AsyncSequence` and Observation. |
| "We roll back the release." | You cannot roll back installed apps; pause phased release, turn off flags, ship a fix. |
| "The API key is safe because it is obfuscated." | Anything in the binary can be extracted; secrets belong on the server. |
| "Jailbreak detection protects the app." | It is a weak signal; use App Attest verified on the server for high-value actions. |
| "We need 100 percent code coverage." | Cover logic and risky paths; coverage as a target gets gamed. |
| "I use `AnyView` to fix type errors." | It erases identity and hurts diffing; use `@ViewBuilder`, `Group` or conditional modifiers. |
| "`Task.detached` to get off the main actor." | Prefer a `@concurrent` function or a nonisolated type; detached drops priority, task-locals and cancellation inheritance. |
| "I would rewrite it." | Replace incrementally behind flags, module by module, with a metric. |

> [!TRAP]
> **Outdated answers.** `ObservableObject` is not the default for new code on iOS 17+, `NavigationView` is replaced by `NavigationStack`, `viewWillAppear` is not where geometry is valid (use `viewIsAppearing`), and new unit tests usually use Swift Testing. Interviewers notice old answers.

> [!SENIOR]
> Even in rapid fire, say the trade-off. "Actors remove data races but add suspension points, so I re-check state after every `await`" sounds senior. "Actors are thread-safe" does not.

## Interview questions

Questions are grouped by area in guide order; the area is the first word of each question.

### Q1. Swift: When do you choose a struct over a class?

By default. Structs have value semantics, no shared mutable state and no reference counting for the value itself. Choose a class when you need identity, shared mutable state, inheritance, `deinit` or Objective-C interop.

### Q2. Swift: How does copy-on-write work?

Standard collections keep their elements in a heap buffer shared between copies, and copy it only when you mutate a copy whose buffer is not uniquely referenced (`isKnownUniquelyReferenced`). Your own structs do not get copy-on-write automatically.

### Q3. Swift: What is the difference between `some P` and `any P`?

`some P` is an opaque type: one concrete type chosen by the implementation, known to the compiler, statically dispatched. `any P` is an existential box that can hold any conforming type, with dynamic dispatch and a possible heap allocation.

### Q4. Swift: How are methods dispatched in Swift?

Statically for structs, enums, `final` and `private` members and protocol extension methods that are not requirements; through a vtable for overridable class methods; through a witness table for protocol requirements; and through `objc_msgSend` for `@objc dynamic` members.

### Q5. Swift: What does this print?

```swift
protocol Greeter {}
extension Greeter { func hello() -> String { "protocol" } }
struct English: Greeter { func hello() -> String { "struct" } }

let greeter: any Greeter = English()
print(greeter.hello())
```

It prints `protocol`. `hello()` is not a protocol requirement, so the call is statically dispatched on the static type `any Greeter`. Declare it in the protocol to get `struct`.

### Q6. Swift: What are primary associated types?

Swift 5.7 lets a protocol name an associated type in angle brackets, as in `Collection<Element>`, so you can write `some Collection<Int>` or `any Sequence<String>` without a generic `where` clause.

### Q7. Swift: What are typed throws?

Since Swift 6.0, `throws(ParseError)` declares the exact error type, so a `catch` gets a `ParseError` without casting. Plain `throws` remains the right default for most APIs, because typed errors make evolution harder.

### Q8. Swift: What is a result builder?

An attribute (`@resultBuilder`) that transforms the statements of a closure into calls such as `buildBlock` and `buildEither`. SwiftUI's `@ViewBuilder` is one, which is why `if`/`else` inside `body` produces a conditional view type, and `if` without `else` an optional one.

### Q9. Swift: Property wrappers or macros?

A property wrapper wraps storage access with a wrapper type at runtime. A macro (Swift 5.9+) expands source code at compile time; `@Observable` is a macro that rewrites stored properties into tracked accessors. You can inspect a macro's output with Expand Macro in Xcode.

### Q10. Swift: What is a noncopyable type?

A type marked `~Copyable` has exactly one owner; it is moved, not copied, and `consume`, `borrowing` and `consuming` control ownership. Swift 6.0 added noncopyable generics, and Swift 6.4 lets noncopyable types conform to `Equatable`, `Comparable` and `Hashable`.

### Q11. Swift: What do `InlineArray` and `Span` give you?

Both arrived in Swift 6.2. `InlineArray<4, Int>` is a fixed-size array stored inline, with no heap allocation. `Span` is a safe, non-owning, non-escapable view over contiguous memory, a safe replacement for many unsafe buffer pointer uses.

### Q12. Swift: What is the difference between escaping and non-escaping closures?

A non-escaping closure (the default for parameters) cannot outlive the call, so it needs no heap context and cannot form retain cycles. An `@escaping` closure is stored or called later, so its captures are retained and you think about `[weak self]`.

### Q13. Swift: What does `@autoclosure` do?

It wraps an argument expression in a closure automatically, so it is evaluated only if needed. `assert`, `??` and `&&` use it to avoid evaluating the right-hand side.

### Q14. Swift: What does this print?

```swift
func run() {
    defer { print("1") }
    defer { print("2") }
    print("3")
}
run()
```

`3`, then `2`, then `1`. `defer` blocks run when the scope exits, in reverse order of declaration. Since Swift 6.4 a `defer` block in an async function may also `await`.

### Q15. Swift: Is `lazy var` thread-safe?

No. Two threads reading an uninitialised `lazy` property at the same time can both run the initialiser. Global variables and `static let` are different: they are initialised lazily and exactly once, thread-safely.

### Q16. Swift: What is an `indirect` enum?

An enum case marked `indirect` stores its payload in a heap box, which allows recursive types such as a tree or a linked list. Without it, a value type cannot directly contain itself.

### Q17. Swift: When are `Equatable` and `Hashable` synthesised?

When you declare the conformance on a struct or enum whose stored properties or associated values all conform. The conformance must be declared in the type's file for synthesis; classes never get it. Enums without associated values get both without declaring anything.

### Q18. Memory: How does ARC work?

The compiler inserts retain and release calls around uses of class references; an object is freed when its strong count reaches zero. It is deterministic and has no collector, so it cannot break reference cycles on its own.

### Q19. Memory: `weak` or `unowned`?

`weak` is optional and becomes `nil` when the object is freed. `unowned` is non-optional and traps if accessed after the object is freed; use it only when the referenced object always outlives the reference, such as a child pointing to its owner.

### Q20. Memory: How do you break a closure retain cycle?

Capture `self` weakly with `[weak self]` and unwrap with `guard let self else { return }`, or capture only the values you need. Cycles happen when an object stores a closure that strongly captures that same object.

### Q21. Memory: Does `Task { }` in a view controller leak?

Not permanently by itself: the task retains `self` only until it finishes. It leaks when the task never finishes, such as a `for await` loop over an endless stream, so keep a reference, cancel it when the view disappears, and use `[weak self]` in long-lived loops.

### Q22. Memory: Why are delegates `weak`?

The delegate usually owns the object that holds the delegate reference, so a strong reference would form a cycle. The protocol must be class-constrained (`AnyObject`) to allow `weak`.

### Q23. Memory: How can a `Timer` leak a view controller?

The run loop retains a scheduled timer, and a target-based timer retains its target, so the controller is never freed while the timer is valid. Use the block-based API with `[weak self]` and call `invalidate()`.

### Q24. Memory: What is a side table?

An out-of-line structure Swift allocates for an object when it first gets a weak reference or its reference counts overflow the inline field. Weak references point at the side table, which is how they can become `nil` safely.

### Q25. Memory: When do you still need `autoreleasepool` in Swift?

In loops that create many Objective-C autoreleased objects, such as loading or transforming images with Foundation or UIKit APIs. Draining a pool each iteration keeps peak memory low.

### Q26. Memory: How do you find a leak?

The Xcode Memory Graph Debugger shows objects still alive and the reference paths that keep them; Instruments Leaks and Allocations confirm it over time. A `deinit` log on key controllers is a cheap smoke test.

### Q27. Memory: What does this print?

```swift
final class A { var b: B?; deinit { print("A deinit") } }
final class B { weak var a: A?; deinit { print("B deinit") } }

var a: A? = A()
a?.b = B()
a?.b?.a = a
a = nil
```

`A deinit`, then `B deinit`. `B` holds `A` weakly, so there is no cycle; `A` is freed, and releasing its `b` property frees `B`.

### Q28. Objective-C: What happens when you send a message?

`objc_msgSend` looks up the selector in the class's method cache, then its method lists and superclasses. If nothing is found, the runtime tries dynamic method resolution, then forwarding, and finally raises `unrecognized selector`.

### Q29. Objective-C: What happens when you message `nil`?

Nothing crashes: the message returns zero, `nil` or a zeroed struct. It is convenient and also hides bugs.

### Q30. Objective-C: Category or class extension?

A category adds methods to an existing class, even one you do not own, but cannot add stored instance variables (associated objects are the workaround). A class extension is an anonymous category in the implementation file that can declare private properties and ivars.

### Q31. Objective-C: What is method swizzling, and when is it acceptable?

Exchanging method implementations at runtime with `method_exchangeImplementations`, usually in `+load` with `dispatch_once`. It is acceptable in narrow tooling such as analytics or debugging, and risky in app logic because it is global and fragile across OS versions.

### Q32. Objective-C: Does `atomic` make a property thread-safe?

No. It only guarantees that a single getter or setter returns a whole value. Read-modify-write sequences, and the object's internal state, still need a lock.

### Q33. Objective-C: Why `copy` for `NSString` and block properties?

`copy` protects you from a caller passing an `NSMutableString` and mutating it later. For blocks, `copy` historically moved a stack block to the heap; under ARC it is still the conventional attribute.

### Q34. Objective-C: How do nullability annotations affect Swift?

`nonnull` imports as a non-optional, `nullable` as an optional, and unannotated pointers as implicitly unwrapped optionals. `NS_ASSUME_NONNULL_BEGIN` sets the default for a header.

### Q35. Objective-C: How does KVO work under the hood?

The runtime creates a dynamic subclass of the observed object and swaps its `isa` pointer, overriding setters to send change notifications. In Swift, a property must be `@objc dynamic` to be observable this way.

### Q36. Objective-C: How do Swift and Objective-C see each other in one app?

Objective-C headers listed in the bridging header (or a module map for frameworks) are visible to Swift. Swift declarations marked `@objc` and visible to Objective-C appear in the generated `ModuleName-Swift.h` header.

### Q37. GCD: Serial or concurrent queue?

A serial queue runs one block at a time in FIFO order; a concurrent queue can run several at once. A private serial queue is the simplest way to protect state in GCD code.

### Q38. GCD: What is the difference between `sync` and `async`?

`async` enqueues the block and returns immediately. `sync` enqueues it and blocks the calling thread until it finishes.

### Q39. GCD: What happens if you call `DispatchQueue.main.sync` from the main thread?

Deadlock: the main thread waits for a block that can only run on the main thread. libdispatch detects this case and crashes rather than hanging. The same applies to `sync` onto any serial queue from that queue.

### Q40. GCD: What does this print?

```swift
let queue = DispatchQueue(label: "serial")
print("1")
queue.async { print("2") }
print("3")
queue.sync { print("4") }
print("5")
```

`1` first, then `2` and `3` in either order (usually `3` first), then `4` and `5`. The serial queue guarantees `2` before `4`, and `sync` guarantees `4` before `5`.

### Q41. GCD: What are the QoS classes?

`userInteractive`, `userInitiated`, `default`, `utility` and `background`, in decreasing priority. QoS affects CPU scheduling, timer coalescing and I/O priority, and it propagates through `sync` calls and some async hops.

### Q42. GCD: When do you use `DispatchGroup`?

To know when a set of tasks finishes: `enter` and `leave` (or `async(group:)`), then `notify` for a callback. Avoid `wait()` on the main thread; in new code, `async let` or a task group replaces it.

### Q43. GCD: What is a barrier for?

A reader-writer pattern on a private concurrent queue: reads use `sync`, writes use `async(flags: .barrier)`, which waits for running blocks and runs alone. Barriers have no effect on global queues.

### Q44. GCD: What is thread explosion?

When many blocks on concurrent queues block (on locks, semaphores or synchronous I/O), GCD creates more threads to keep cores busy, up to an internal limit, which wastes memory and adds context switches. Swift concurrency avoids it with a fixed cooperative pool.

### Q45. GCD: Why is `DispatchSemaphore` risky?

It blocks a thread, does not propagate priority (so it causes priority inversion), and deadlocks when used on the main thread to wait for main-thread work. Never use it inside Swift concurrency code.

### Q46. GCD: What do target queues do?

Every queue forwards its work to a target queue, ending at a global queue. Setting several serial queues to the same serial target serialises them together, which limits concurrency without merging their code.

### Q47. GCD: `OperationQueue` or GCD?

`OperationQueue` adds dependencies between operations, cancellation state, `maxConcurrentOperationCount` and observable state, on top of GCD. Use it when work has a dependency graph; plain GCD is lighter otherwise.

### Q48. Concurrency: What happens at an `await`?

The function may suspend: its state is saved in an async frame on the heap and its thread is released to run other work. When the awaited work completes, the continuation is scheduled on the right executor, possibly on a different thread.

### Q49. Concurrency: What is the cooperative thread pool?

The global concurrent executor uses about one thread per CPU core and relies on tasks never blocking. Blocking a pool thread with a semaphore or synchronous wait can starve or deadlock the system.

### Q50. Concurrency: `Task` or `Task.detached`?

`Task { }` inherits priority, task-local values and the current actor isolation (inside an actor instance, only if the closure uses `self`). `Task.detached` inherits none of them; it is rarely needed, and a `@concurrent` function is usually the better way to leave the main actor.

### Q51. Concurrency: What is structured concurrency?

Child tasks created with `async let` or a task group are bound to their parent's scope: the parent cannot return until they finish, cancellation propagates down, and errors propagate up. `Task { }` creates unstructured tasks with none of those guarantees.

### Q52. Concurrency: `async let` or a task group?

`async let` for a fixed, known number of concurrent child tasks with different types. A task group for a dynamic number of tasks of the same result type, often collected as they finish.

### Q53. Concurrency: How does cancellation work?

It is cooperative: cancelling sets a flag on the task and its children, and code must check `Task.isCancelled` or call `try Task.checkCancellation()`. Many system APIs respond by throwing: `Task.sleep` throws `CancellationError`, `URLSession` throws `URLError.cancelled`.

### Q54. Concurrency: What is an actor?

A reference type that protects its mutable state by running isolated code on its own serial executor. Calls from outside the actor are asynchronous and must `await`, which removes data races on that state.

### Q55. Concurrency: What is actor reentrancy?

While an actor method is suspended at an `await`, other calls can run on the actor and change its state. Re-check assumptions after every `await`, and deduplicate in-flight work, for example by storing a `Task` per key.

### Q56. Concurrency: What is `@MainActor`?

A global actor whose executor is the main thread. Annotating a type or function with it makes the compiler check that callers are on the main actor or `await` it, replacing manual `DispatchQueue.main.async` calls.

### Q57. Concurrency: What does `Sendable` mean?

That a value can be shared across isolation domains without data races. Value types with `Sendable` members, actors and immutable `final` classes qualify; mutable classes need internal locking and `@unchecked Sendable`, which the compiler then trusts.

### Q58. Concurrency: What do region-based isolation and `sending` add?

Swift 6 tracks regions of non-`Sendable` values, so a value that is never used again after being passed can safely cross into another isolation domain. `sending` on a parameter or result states that transfer in the signature.

### Q59. Concurrency: What is approachable concurrency in Swift 6.2?

Two build settings, on by default for new Xcode 26 app targets: Default Actor Isolation set to `MainActor`, and Approachable Concurrency, which makes `nonisolated(nonsending)` the default so nonisolated async functions run on the caller's actor. You opt into parallelism explicitly with `@concurrent`.

### Q60. Concurrency: What does `@concurrent` do?

It marks an async function to always run on the global concurrent executor, off the caller's actor. Use it for CPU-heavy work such as decoding or image processing.

### Q61. Concurrency: What does this print?

```swift
@MainActor
func start() {
    Task { print("A") }
    Task.immediate { print("B") }
    print("C")
}
```

`B`, `C`, `A`. `Task.immediate` (Swift 6.2) runs synchronously on the current executor until its first suspension. The plain `Task` is enqueued on the main actor and can only run after `start()` returns.

### Q62. Concurrency: How do you bridge a completion handler to `async`?

Wrap it in `withCheckedContinuation` or `withCheckedThrowingContinuation` and resume exactly once on every path. The checked variants detect resuming twice (a crash) and never resuming (a runtime warning).

### Q63. Concurrency: What is `AsyncStream` for?

Turning a callback or delegate that produces many values into an `AsyncSequence`. Set a buffering policy and clean up in `onTermination`, which runs when the consumer cancels or the stream finishes.

### Q64. Concurrency: `Mutex` or actor?

`Mutex` (Synchronization module, iOS 18+) protects state synchronously for short critical sections and cannot be held across an `await`. An actor protects state asynchronously and suits state that is used together with async work.

### Q65. Concurrency: What are task-local values?

Values declared with `@TaskLocal` that are bound for the duration of a scope and inherited by child tasks and `Task { }`. They suit request IDs, tracing context and test configuration.

### Q66. Concurrency: What is new for cleanup in Swift 6.4?

`await` is allowed inside `defer`, and `withTaskCancellationShield` (iOS 27+) lets cleanup code finish even when the task has been cancelled, such as flushing a log or closing a connection.

### Q67. Concurrency: What is an isolated conformance?

A conformance that can be used only on its actor. Since Swift 6.2 a main-actor type can declare `extension Model: @MainActor Equatable`, and the compiler rejects using that conformance off the main actor. It removes the old need for `nonisolated` workarounds on conformances.

### Q68. UIKit: What is the view controller appearance order?

`loadView`, `viewDidLoad`, `viewWillAppear`, `viewIsAppearing`, layout (`viewWillLayoutSubviews`, `viewDidLayoutSubviews`), `viewDidAppear`, then `viewWillDisappear` and `viewDidDisappear`. `viewDidLoad` runs once; the appearance methods can run many times.

### Q69. UIKit: Why use `viewIsAppearing`?

It runs after the view is in the hierarchy with valid traits and geometry, but before it is visible. It was added in iOS 17 and back-deployed to iOS 13, and it is the right place for geometry-dependent setup that used to go in `viewWillAppear`.

### Q70. UIKit: `setNeedsLayout` or `layoutIfNeeded`?

`setNeedsLayout` marks the view so `layoutSubviews` runs in the next update cycle. `layoutIfNeeded` runs pending layout immediately, which you need inside an animation block to animate constraint changes.

### Q71. UIKit: Frame or bounds?

`frame` is the view's rectangle in its superview's coordinate space; `bounds` is the rectangle in its own coordinate space. A scroll view scrolls by changing its `bounds.origin`.

### Q72. UIKit: What are content hugging and compression resistance?

Priorities that tell Auto Layout how strongly a view resists growing beyond, or shrinking below, its intrinsic content size. They resolve ambiguity between labels side by side.

### Q73. UIKit: How do you avoid wrong images in reused cells?

Cancel or ignore the old request when the cell is reused, and before setting the image check that the cell still shows the same item ID. Reset state in `prepareForReuse` or configure every property on each dequeue.

### Q74. UIKit: Why use diffable data sources?

You apply snapshots of item identifiers and UIKit computes the inserts, deletes and moves, which removes the classic batch-update crash. Use `reconfigureItems` to update a visible cell's content without replacing the cell.

### Q75. UIKit: How does hit testing work?

`hitTest(_:with:)` starts at the window and asks subviews in reverse order, front-most first, using `point(inside:with:)`; hidden, transparent or non-interactive views are skipped. The deepest view that contains the point gets the touch, and unhandled events travel up the responder chain.

### Q76. UIKit: What is the relationship between UIView and CALayer?

Every view is backed by a layer; the view handles events and layout, the layer holds the content and geometry. Layer trees are committed at the end of the run loop and composited by the render server in a separate process.

### Q77. UIKit: What causes offscreen rendering?

Effects the GPU cannot draw in one pass, such as `masksToBounds` with rounded corners over complex content, masks, and shadows without a `shadowPath`. Set `shadowPath` and prefer simpler effects in scrolling content.

### Q78. UIKit: What did iOS 26 add for `@Observable` in UIKit?

UIKit automatically tracks `@Observable` properties read in methods such as `layoutSubviews`, `viewWillLayoutSubviews` and the new `updateProperties()`, and invalidates when they change. A view model can then drive UIKit and SwiftUI the same way.

### Q79. SwiftUI: How does SwiftUI update the screen?

Views are lightweight value descriptions. When a dependency changes, SwiftUI re-evaluates the `body` of affected views, diffs the result against its attribute graph by identity, and updates only what changed in the underlying rendering.

### Q80. SwiftUI: What is view identity?

Structural identity comes from the view's position and type in the hierarchy; explicit identity comes from `.id()` or `ForEach` IDs. Identity decides the lifetime of state: a new identity means new `@State` and fresh `onAppear` and `task`.

### Q81. SwiftUI: Why avoid `AnyView`?

It erases the concrete type, so SwiftUI loses the structural information it uses to diff, and swapping content inside it can reset state. Use `@ViewBuilder`, `Group` or a generic parameter instead.

### Q82. SwiftUI: `@State`, `@Binding`, `@Environment`?

`@State` is storage owned by the view, kept by SwiftUI across re-evaluations. `@Binding` is read-write access to state owned elsewhere. `@Environment` reads values or objects provided by an ancestor.

### Q83. SwiftUI: `@Observable` or `ObservableObject`?

`@Observable` (iOS 17+) tracks which properties each view actually reads, so only those views update. `ObservableObject` publishes a single `objectWillChange` for any `@Published` change, which updates every observing view.

### Q84. SwiftUI: How should you own an `@Observable` model in a view?

Store it in `@State` in the view that creates it, pass it down as a plain property, and use `@Bindable` where you need bindings. With Xcode 27, `@State` is a macro, and a model written as the property's default value is created once per view lifetime (back-deployed to iOS 17). A model built in the view's `init` is still constructed on every `init`, and SwiftUI keeps only the first.

### Q85. SwiftUI: `@StateObject` or `@ObservedObject`?

For `ObservableObject` models: `@StateObject` creates and owns the object once for the view's lifetime; `@ObservedObject` only observes an object owned elsewhere. Creating an object with `@ObservedObject` recreates it whenever the parent re-evaluates.

### Q86. SwiftUI: `task` or `onAppear`?

`.task` starts an async task when the view is about to appear and cancels it automatically when the view disappears; `.task(id:)` restarts it when the ID changes. `onAppear` is synchronous and needs manual task management.

### Q87. SwiftUI: How does layout work?

The parent proposes a size, the child chooses its own size, and the parent places the child. The `Layout` protocol (iOS 16+) lets you write custom containers with the same contract.

### Q88. SwiftUI: How do you find out why a view updates too often?

Call `let _ = Self._printChanges()` in `body` during debugging, and use the SwiftUI instrument in Instruments (Xcode 26+) to see update causes and long view body evaluations. Then split views so each reads only the state it needs.

### Q89. SwiftUI: What is a `PreferenceKey`?

A way to pass values up from children to an ancestor, such as sizes or anchor positions, which the ancestor reads with `onPreferenceChange` or `overlayPreferenceValue`.

### Q90. SwiftUI: How does data-driven navigation work?

`NavigationStack(path:)` binds to an array or `NavigationPath`, and `navigationDestination(for:)` maps each value type to a destination. Pushing is appending to the path, so deep links and state restoration become data operations.

### Q91. SwiftUI: What does `@Entry` do?

A macro introduced with Xcode 16 that declares a custom environment value in one line inside `extension EnvironmentValues`, replacing the hand-written `EnvironmentKey` boilerplate. It also works for focused values and transaction values.

### Q92. SwiftUI: `List` or `LazyVStack`?

`List` is backed by platform collection views with cell reuse, selection, swipe actions and editing. `LazyVStack` creates views lazily but keeps them, so it suits custom designs, while very long lists usually perform better in `List`.

### Q93. SwiftUI: What did Xcode 27 change for SwiftUI performance and collections?

A unified `@ContentBuilder` reduces type-checking time whatever your deployment target. Three additions need iOS 27 at runtime: `.reorderable()` on `ForEach`, `.swipeActions` on rows outside `List`, and `AsyncImage` that respects HTTP cache headers and accepts a `URLRequest`.

### Q94. Combine: What are the core pieces?

A `Publisher` emits values and a completion, a `Subscriber` receives them, and a `Subscription` connects them and carries demand, which is Combine's back-pressure. Operators are publishers that wrap other publishers.

### Q95. Combine: What does `AnyCancellable` do?

It cancels the subscription when it is deallocated. Store it, usually in a `Set<AnyCancellable>`, or the pipeline ends immediately.

### Q96. Combine: `PassthroughSubject` or `CurrentValueSubject`?

`PassthroughSubject` only forwards values sent after you subscribe. `CurrentValueSubject` holds a current value and replays it to each new subscriber.

### Q97. Combine: `receive(on:)` or `subscribe(on:)`?

`receive(on:)` changes the scheduler for everything downstream, typically to the main queue for UI. `subscribe(on:)` changes where subscription and upstream work start.

### Q98. Combine: How do you build search-as-you-type?

`debounce`, `removeDuplicates`, then `map` each query to a request publisher and `switchToLatest`, so a new query cancels the previous request. The async equivalent is a task per query that cancels the previous task.

### Q99. Combine: Why does `@Published` sometimes give the old value?

It emits in `willSet`, so a subscriber that reads the property on the object instead of the emitted value still sees the old value. Use the emitted value.

### Q100. Combine: Is Combine still worth using in 2026?

It is supported and common in existing codebases, but it has had no new features for years. New code usually uses `async`/`await`, `AsyncSequence` and Observation, and `publisher.values` bridges Combine into async code.

### Q101. Networking: Which `URLSession` configurations exist?

`default` uses disk caches and the shared cookie store, `ephemeral` keeps everything in memory, and `background` hands transfers to a system daemon so they continue after the app is suspended or terminated.

### Q102. Networking: How do background sessions work?

Uploads and downloads run in a system process; when they finish, the app is woken or relaunched in the background and receives `handleEventsForBackgroundURLSession`. They require a delegate, not the async convenience methods, and file-based uploads.

### Q103. Networking: How does HTTP caching work in `URLSession`?

`URLCache` stores responses according to `Cache-Control`, `ETag` and `Last-Modified`, and revalidates with conditional requests. Size the shared cache deliberately; the defaults are small.

### Q104. Networking: How do you make retries safe?

Retry only idempotent requests, or send an idempotency key so the server can deduplicate, and use exponential backoff with jitter. Do not retry client errors such as 400 or 401 blindly.

### Q105. Networking: How do you customise `Codable`?

Use `CodingKeys` for renamed fields, decoder strategies such as `convertFromSnakeCase` and `dateDecodingStrategy`, and a custom `init(from:)` for defaults or polymorphic payloads. Decode into DTOs and map to domain models.

### Q106. Networking: How do you implement certificate pinning?

Declaratively with `NSPinnedDomains` in the App Transport Security settings, or by validating the server trust in a `URLSessionDelegate` challenge. By default don't pin. If a rule demands it, pin public keys you control, ship a backup pin, set an expiry, and keep a remote way to disable pinning.

### Q107. Data: What are the Core Data threading rules?

A managed object and its context belong to one queue: use `viewContext` on the main queue and `perform` on background contexts. Pass `NSManagedObjectID` between contexts, never objects.

### Q108. Data: What is SwiftData built on, and how do you use it off the main actor?

SwiftData (iOS 17+) uses `@Model` classes, a `ModelContainer` and `ModelContext`, with Core Data's store by default and custom stores since iOS 18. For background work, use a `@ModelActor` with its own context and pass persistent identifiers.

### Q109. Data: Keychain or `UserDefaults`?

Keychain for secrets such as tokens and credentials, encrypted and with access control. `UserDefaults` for small, non-sensitive preferences; it is a plain plist.

### Q110. Data: Which Keychain accessibility class do you pick for a refresh token?

Usually `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` if background refresh needs it, or `WhenUnlockedThisDeviceOnly` if it is only used in the foreground. `ThisDeviceOnly` keeps it out of backups restored to other devices.

### Q111. Lifecycle: What are the app states?

Not running, inactive, active, background and suspended. A suspended app is in memory but runs no code, and the system can terminate it at any time without notice.

### Q112. Lifecycle: App delegate or scene delegate?

The app delegate handles process-level events such as launch, push registration and background URL session events. Scene delegates (iOS 13+) handle each window's UI lifecycle, and SwiftUI apps observe `scenePhase`.

### Q113. Lifecycle: How do you finish work when the app goes to the background?

Call `beginBackgroundTask` for about 30 seconds of extra time and end it when done. For later work, schedule `BGAppRefreshTask` or `BGProcessingTask`, and in iOS 26 `BGContinuedProcessingTask` for user-started work with visible progress.

### Q114. Lifecycle: Are silent pushes reliable?

No. Pushes with `content-available` are throttled by the system and are not delivered if the user force-quit the app. Use them as a hint to refresh, never for guaranteed delivery.

### Q115. Lifecycle: What is a jetsam event?

The system terminating an app for memory pressure. It produces no crash report, so track it with MetricKit exit metrics and the Xcode Organizer, and reduce peak memory.

### Q116. Lifecycle: What happens during launch?

Before `main`: the kernel maps the binary, dyld loads and binds dynamic libraries, and static initialisers run. After `main`: the app and scene delegates run and the first frame renders. iOS can prewarm the process long before the user taps the icon, so process start is not a valid starting point for launch time.

### Q117. Lifecycle: How do universal links work?

The app declares associated domains, the domain serves an `apple-app-site-association` file at `/.well-known/`, and the system routes matching URLs to the app instead of Safari. Treat every incoming link as untrusted input.

### Q118. Architecture: Why does MVC become Massive View Controller?

Because the view controller becomes the default home for networking, formatting, navigation and state. Move logic into view models or reducers, navigation into coordinators or routers, and data access into repositories.

### Q119. Architecture: What does MVVM look like in 2026?

An `@Observable` view model, usually main-actor isolated, holding screen state and calling async use cases or repositories injected through its initialiser. Views stay thin and the view model is tested without UI.

### Q120. Architecture: What are the trade-offs of The Composable Architecture?

It gives unidirectional data flow, exhaustively testable reducers and consistent structure across a large team. The costs are a steep learning curve, a big dependency to keep upgraded, and performance care with very frequent actions.

### Q121. Architecture: What problem does the coordinator pattern solve?

It takes navigation decisions out of view controllers, so screens do not know what comes next and can be reused and tested. In SwiftUI, a router that owns a `NavigationPath` plays the same role.

### Q122. Architecture: How do you do dependency injection without a framework?

Initialiser injection of protocols, wired in a composition root per app or feature. SwiftUI's environment works for view-level dependencies; libraries such as swift-dependencies add convenience for large codebases.

### Q123. Architecture: What does a repository do?

It hides where data comes from, such as network, cache or database, behind one interface, and owns the caching and sync policy. View models ask for data and do not care about its source.

### Q124. Architecture: VIPER in one sentence?

View, Interactor, Presenter, Entity and Router: very strict separation that suits large UIKit teams but adds many files per screen and is rarely chosen for new SwiftUI code.

### Q125. Performance: What is a hitch?

A frame that is not ready by its display deadline, so the previous frame stays on screen. Hitches come from long main-thread work or expensive rendering, and Instruments reports them as hitch time.

### Q126. Performance: Which Instruments do you use first?

Time Profiler for CPU and main-thread work, Allocations and Leaks for memory, the Hangs and Animation Hitches instruments for responsiveness, and the SwiftUI instrument for view update costs.

### Q127. Performance: How do you speed up app launch?

Defer SDK and analytics setup until after the first frame, avoid heavy work in static initialisers and `+load`, reduce the number of dynamic frameworks, and render cached content first. Measure with `XCTApplicationLaunchMetric` on an older device.

### Q128. Performance: How do you show large images without huge memory use?

Downsample with ImageIO (`CGImageSourceCreateThumbnailAtIndex`) to the display size, decode off the main thread, and cache the downsampled images. A decoded image costs width times height times 4 bytes regardless of the file size.

### Q129. Performance: What is MetricKit?

A framework that delivers aggregated daily metrics (launch, hangs, memory, disk writes, battery) and diagnostics (crashes, hangs with call stacks) from real users. It is the production counterpart to Instruments. In the iOS 27 SDK the async `MetricManager` replaces `MXMetricManager`.

### Q130. Performance: How do you reduce app size?

Audit with the App Thinning size report, remove unused assets and dependencies, use asset catalogues so devices get only their variants, strip debug symbols from release builds, and download large optional content on demand.

### Q131. Testing: Swift Testing or XCTest?

New unit tests usually use Swift Testing: `@Test`, `#expect`, `#require`, traits, parameterised tests, parallel by default. XCTest remains for UI tests and performance tests, and the two can live in the same target.

### Q132. Testing: `#expect` or `#require`?

`#expect` records a failure and continues. `#require` throws and stops the test, and it also unwraps optionals, so use it for preconditions the rest of the test depends on.

### Q133. Testing: How do you test async code?

Make the test `async` and `await` the code directly. For callbacks or events, use Swift Testing's `confirmation` (or `XCTestExpectation` in XCTest), and inject clocks and dependencies so nothing waits on real time.

### Q134. Testing: Why do some Swift Testing suites fail only in parallel?

Tests run in parallel by default, so shared mutable state such as singletons, `UserDefaults` or files interferes between tests. Remove the shared state, or mark the suite `.serialized` as a temporary measure; that orders only the tests inside it, and other suites still run alongside.

### Q135. Testing: How do you make UI tests reliable?

Use accessibility identifiers, launch arguments to stub the network and reset state, wait for elements with `waitForExistence(timeout:)` instead of sleeping, and keep UI tests to a few critical journeys.

### Q136. Testing: What are snapshot tests good for?

Catching visual regressions in components across light and dark mode, Dynamic Type sizes and locales. Record them on one simulator and OS version in CI, or rendering differences cause noise.

### Q137. Testing: What are exit tests?

A Swift Testing feature (Swift 6.2) that runs code in a child process and checks how it exits, so you can test that a `precondition` or `fatalError` actually fires. They run on macOS, Linux and Windows, not on iOS devices or simulators, so use them in packages tested on the Mac.

### Q138. Delivery: What does code signing need?

A signing certificate with its private key, a provisioning profile that ties the app ID, team, entitlements and (for development) devices together, and matching entitlements in the build. Teams manage them with automatic signing, Xcode Cloud, or fastlane `match` in CI.

### Q139. Delivery: How do you build for release from the command line?

`xcodebuild archive` with the scheme and configuration, then `xcodebuild -exportArchive` with an export options plist, then upload the build to App Store Connect, for example with fastlane, Transporter or Xcode Cloud. Upload the dSYMs to the crash reporter in the same pipeline.

### Q140. Delivery: How does TestFlight work?

Internal testers on your team (up to 100) get builds immediately; external testers (up to 10,000) need the first build of a version to pass Beta App Review. Builds expire after 90 days.

### Q141. Delivery: What is phased release?

App Store Connect releases an update to automatic updaters over seven days (1, 2, 5, 10, 20, 50, 100 percent). You can pause it if metrics move, but anyone can still update manually, and you cannot roll back.

### Q142. Delivery: What is a privacy manifest?

A `PrivacyInfo.xcprivacy` file declaring the data an app or SDK collects, tracking domains, and the reasons it uses required-reason APIs such as `UserDefaults` or file timestamps. Since May 2024, App Store Connect rejects apps that call those APIs without a declared reason.

### Q143. Delivery: What do you check on every pull request in iOS CI?

Build, lint and format, unit tests of changed modules, strict concurrency diagnostics, and a size check. UI tests, performance tests and full test runs usually go to nightly or merge pipelines to keep pull request CI under about 10 minutes.

### Q144. Security: What does App Transport Security enforce?

HTTPS with TLS 1.2 or later and strong ciphers, by default, for connections made through `URLSession` and the APIs built on it. Exceptions are declared per domain in `Info.plist` and should be rare and justified.

### Q145. Security: How do you verify the app is genuine?

App Attest (`DCAppAttestService`) creates a hardware-backed key and attestation that your server verifies, then signs requests with assertions. Client-side jailbreak checks alone are easy to bypass.

### Q146. Security: How do you protect data with Face ID properly?

Store the secret in the Keychain with an access control such as `.biometryCurrentSet`, so the system requires a biometric match to release it. A `LAContext` check that returns a boolean can be bypassed on a compromised device.

### Q147. Security: What must never appear in logs?

Tokens, passwords, personal data and full payment or identity numbers. `os.Logger` redacts interpolated dynamic strings by default, but numbers and booleans are public, so mark sensitive ones `.private` and only safe strings `.public`.

### Q148. System design: Offline-first in one sentence?

The local database is the source of truth for the UI, writes go to an outbox with idempotency keys, and a sync engine pushes and pulls when connectivity and background time allow, with an explicit conflict policy.

### Q149. System design: What goes in an image loading pipeline?

A memory cache (`NSCache`), a disk cache, request deduplication for the same URL, downsampling to display size, decoding off the main thread, and cancellation when a cell is reused.

### Q150. System design: How do you paginate a feed?

Cursor-based pages from the server, prefetching before the user reaches the end, diffable updates keyed by stable IDs, and a local cache so the first page renders instantly on the next launch.

### Q151. System design: How do you keep a chat app up to date?

A WebSocket (`URLSessionWebSocketTask`) while in the foreground, APNs when in the background, a local store ordered by server sequence numbers, and optimistic sends with client-generated IDs that are reconciled on acknowledgement.

### Q152. System design: How do you avoid many parallel token refreshes?

Put the auth state in an actor that holds a single in-flight refresh `Task`; every request that gets a 401 awaits that same task, then retries once with the new token.

### Q153. System design: How do feature flags work on iOS without slowing launch?

Ship defaults in the binary, start with the last cached values, fetch new values asynchronously after launch, and apply them at a safe point such as the next screen or the next launch, never mid-flow.

### Q154. System design: How do you force users to upgrade?

The app checks a minimum supported version from the server or remote config at launch and, below it, shows a blocking screen that links to the App Store. Keep the backend compatible with every version still above the minimum.

### Q155. System design: How do you design an analytics SDK?

An in-memory queue persisted to disk, batched uploads on a timer and when the app goes to the background, bounded storage that drops the oldest events, no work on the main thread, and a privacy manifest that matches what it collects.

### Q156. System design: How do you show live ride or delivery progress on the Lock Screen?

A Live Activity started with ActivityKit and updated with ActivityKit push notifications from the server, with location updates in the app only while it is needed. Keep the payload under 4 KB and end the activity when the trip ends.

## Recap

- Lead each answer with one clear sentence, then the mechanism, then a trade-off, then pause.
- Value types by default; know copy-on-write, `some` versus `any`, and static versus dynamic dispatch.
- ARC has no cycle collector: `weak` for delegates and escaping closures, cancel long-lived tasks.
- Never block to wait for async work; `sync` to your own serial queue deadlocks.
- Swift 6: actors and `Sendable` remove data races at compile time; actors are reentrant, so re-check after `await`.
- Swift 6.2 approachable concurrency: main-actor default isolation, `nonisolated(nonsending)`, `@concurrent` for real parallelism.
- SwiftUI is identity plus dependencies; `@Observable` in `@State` on iOS 17+, `.task` for async work.
- You cannot roll back an iOS release: phased release, flags, kill switches, forced upgrade.
- Secrets stay on the server; App Attest and Keychain access control, not jailbreak checks.
- Know the numbers: 16.67 and 8.33 ms frames, 250 ms hangs, about 400 ms launch, 4 KB push, 30-second background time.
