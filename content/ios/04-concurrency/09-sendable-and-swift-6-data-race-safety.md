---
title: Sendable & Swift 6 Data-Race Safety
summary: How Swift proves at compile time that values crossing isolation boundaries are safe, from Sendable and region-based isolation to Swift 6 language mode and the Swift 6.2 approachable concurrency defaults.
level: senior
tags: [swift, concurrency, sendable, swift6, data-race-safety, actors, mainactor, migration]
checked: 2026-12-23
---

## Overview

Switching the app target to the Swift 6 language mode took one line, gave no warnings, and crashed the scanner screen on the first barcode. In Swift 5 mode the same code had run for years.

```swift
@MainActor
final class ScannerModel {
    private let scanner = ScannerSDK()   // old SDK, no concurrency annotations
    private var lastCode = ""

    func start() {
        scanner.start { code in          // called on the SDK's own queue
            self.lastCode = code
        }
    }
}
```

The bug was always there: the closure writes main-actor state from a background thread. The compiler cannot warn, because nothing in the SDK says where it calls back. Swift 6 mode adds a check at the start of the closure, and the check stops the app, with `_dispatch_assert_queue_fail` at the top of the crash log. A race that nobody had noticed is now a crash that everybody sees.

Swift 6 turned data-race safety from a runtime hope into a compile-time guarantee. In Swift 6 language mode, checked code that could let two threads touch the same mutable memory without synchronisation does not compile. The machinery behind that guarantee is small but subtle:

- **Isolation domains**: every piece of code runs either on an actor (a specific actor instance or a global actor such as `MainActor`) or is `nonisolated`.
- **`Sendable`**: a promise that a type's values can be used from several isolation domains at once.
- **Region-based isolation** and **`sending`**: rules that let a non-`Sendable` value move into another domain once, as long as the sender never touches it again.

Interviewers want to hear you explain why a diagnostic appears, choose between four possible fixes, and say when `@unchecked Sendable` is honest. Since Swift 6.2 they also ask about "approachable concurrency": default `MainActor` isolation, `nonisolated(nonsending)` and `@concurrent`, which changed where async functions run.

## How it works under the hood

### Isolation domains and boundaries

The compiler assigns every function, closure and stored property an isolation:

| Isolation | Examples | Who may touch mutable state |
| --- | --- | --- |
| Actor instance | methods and properties of `actor ImageCache` | only code running on that actor |
| Global actor | `@MainActor` types, functions, globals | only code on that global actor's executor |
| `nonisolated` | free functions, most value types, `nonisolated` members | anyone, so it may only touch `Sendable` or local state |
| Task-local region | a non-`Sendable` value created inside a task | that task, until it is sent elsewhere |

A **boundary crossing** happens whenever a value moves between domains: an argument to an actor method called from outside, a result returned from it, a capture in a closure that runs elsewhere (`Task`, `Task.detached`, `addTask`, a `@Sendable` closure), or a global read from several domains. At each crossing the compiler asks one question: can the value be used safely on both sides? It answers yes when the value is `Sendable`, or when region analysis proves the sender gives it up.

```mermaid
flowchart LR
  A["MainActor domain"] -- "Sendable value: always ok" --> B["actor ImageCache"]
  A -- "non-Sendable value: ok only if sent and never used again" --> B
  C["nonisolated async code"] -- "await call crosses boundary" --> B
  B -- "result must be Sendable or a sending result" --> A
```

### `Sendable` is a marker protocol

`Sendable` has no requirements and no runtime representation. It exists only for the type checker, so it costs nothing at runtime, but it also means you cannot write `value is Sendable` or `as? any Sendable` to test it dynamically. Conformance is checked when you declare it:

- **Value types** (structs, enums, tuples) are `Sendable` when all stored properties or associated values are `Sendable`. Copies are independent, so sharing a copy is safe.
- **Actors** are always `Sendable`: their state is protected by isolation.
- **Global-actor-isolated classes** (`@MainActor final class ViewModel`) are `Sendable`: every access is forced onto one executor.
- **Classes** can be `Sendable` only if they are `final`, inherit from nothing (or `NSObject`), and have only immutable `let` properties of `Sendable` types. A `let` holding a `Mutex` counts, because `Mutex` is itself `Sendable`.
- **Functions and closures** are `Sendable` when their type is `@Sendable`.
- **Metatypes** of concrete types (since Swift 6.2, a generic `T.Type` whose `T` is constrained to a protocol also needs `T: SendableMetatype`), `Duration`, `URL`, `String`, `Data`, numeric types and the standard collections of `Sendable` elements all conform.

### Implicit versus explicit conformance

Non-public structs and enums get **implicit** `Sendable` conformance when their members qualify. Public types do not (unless they are `@frozen`), because inferring it would make `Sendable` part of the module's API without the author choosing it; adding a non-`Sendable` property later would silently break clients. For public types in a package you write `: Sendable` explicitly. Classes that are not isolated to a global actor never get implicit conformance.

Generic types get conditional conformance the same way: `Array<Element>` is `Sendable` where `Element: Sendable`. Your own generic wrapper should say `extension Box: Sendable where Value: Sendable {}`.

### Region-based isolation (SE-0414)

Before Swift 6, complete checking flagged every non-`Sendable` value crossing a boundary, including in many correct programs. Swift 6 runs a **flow-sensitive analysis on SIL** (after type checking) that groups non-`Sendable` values into **regions**: sets of values that might reference each other. A region is **disconnected** if nothing outside the current function can reach it, for example an object you just created. A disconnected region can be **sent** across a boundary, after which every use on the sending side is an error.

Because this analysis runs late in the pipeline, region diagnostics often appear only after you fix the type-checking errors, which surprises people during migration: the error count can go up after you fix the first batch.

### `sending` (SE-0430)

`sending` makes the region rule explicit in signatures:

- A **`sending` parameter** promises the callee receives a value in a disconnected region, so the callee may send it on, for example into a `Task` or another actor. The caller must not use it afterwards.
- A **`sending` result** promises the caller receives a fresh, disconnected value, so a non-`Sendable` object can be returned from an actor to the caller.

The standard library adopted it widely. `Task.init` and `TaskGroup.addTask` take a `sending` closure instead of `@Sendable`, which is why a `Task` can capture a non-`Sendable` local as long as you do not touch it again. `CheckedContinuation.resume(returning:)` takes a `sending` value. `Mutex.withLock` gives its body `inout sending Value`.

### Swift 6 language mode versus Swift 5 mode with complete checking

| | Swift 5 mode, strict concurrency `complete` | Swift 6 language mode |
| --- | --- | --- |
| Data-race diagnostics | Warnings | Errors. Misuse of SDK API stays a warning, for example a `UIView` touched off the main actor, or a non-`Sendable` value captured in `DispatchQueue.async` |
| Region-based isolation | On (with a Swift 6 compiler) | On |
| Global variable checks and isolated default values (`GlobalConcurrency`, `IsolatedDefaultValues`) | On, as warnings | On |
| Other Swift 6 upcoming features (for example `InferSendableFromCaptures`, `DisableOutwardActorInference`) | Opt in one by one | On |
| Dynamic actor isolation checks at boundaries with unchecked code | Off | On |
| Use | Migration step, see the warnings without breaking the build | Target state |

The **dynamic checks** matter in production. In Swift 6 mode, when a `@MainActor` closure or method is handed to code the compiler cannot check (an Objective-C framework callback, a `@preconcurrency` conformance), the compiler inserts a runtime assertion that it really runs on the expected executor. If a framework calls it on a background thread, the app traps instead of silently racing. Teams that flip a module to Swift 6 without testing the callback-heavy paths see crashes that never happened in Swift 5 mode.

### Approachable concurrency in Swift 6.2

Swift 6.2 (Xcode 26) changed the defaults so that single-threaded code stays single-threaded until you ask for parallelism:

1. **Default actor isolation** (SE-0466): a module setting, `MainActor` or `nonisolated`. With `MainActor`, every declaration without explicit isolation is `@MainActor`. New app targets created in Xcode 26 use it.
2. **`nonisolated(nonsending)`** (SE-0461): a `nonisolated` async function runs on the **caller's** actor instead of hopping to the global concurrent executor. With the `NonisolatedNonsendingByDefault` feature this becomes the default for every nonisolated async function.
3. **`@concurrent`**: the explicit opt-in to the old behaviour. A `@concurrent` function always runs on the concurrent pool, so its arguments and results must be `Sendable` or `sending`.
4. **Isolated conformances** (SE-0470): `extension Model: @MainActor Equatable` declares a conformance that is only usable on the main actor. With `InferIsolatedConformances`, conformances of global-actor-isolated types are inferred isolated.

The Xcode **Approachable Concurrency** build setting turns on the upcoming features (`NonisolatedNonsendingByDefault`, `InferIsolatedConformances` and a few smaller ones); **Default Actor Isolation** is a separate setting.

```mermaid
flowchart TD
  A["Caller on MainActor awaits nonisolated async func"] --> B{"Swift version and features"}
  B -- "Swift 6.0 or 6.1" --> C["Hops to global concurrent executor"]
  B -- "6.2 with NonisolatedNonsendingByDefault" --> D["Stays on MainActor"]
  D --> E{"Function marked @concurrent?"}
  E -- "Yes" --> C
  E -- "No" --> F["Runs on caller's executor, no boundary crossing"]
```

## Code examples

### Making types Sendable honestly

```swift
import Foundation
import Synchronization

// Implicitly Sendable: internal struct, all members Sendable.
struct Coordinate {
    let latitude: Double
    let longitude: Double
}

// Public types in a package must say it explicitly.
public struct Rider: Sendable, Hashable {
    public let id: UUID
    public var name: String // var is fine in a struct: copies are independent
}

// Final class, immutable Sendable state: checked conformance.
final class APIConfiguration: Sendable {
    let baseURL: URL
    let timeout: Duration
    init(baseURL: URL, timeout: Duration) {
        self.baseURL = baseURL
        self.timeout = timeout
    }
}

// Mutable shared state behind a Mutex (iOS 18+): still a checked conformance,
// because the only stored property is a `let` of a Sendable type.
final class RequestCounter: Sendable {
    private let count = Mutex(0)
    func increment() -> Int {
        count.withLock { value in
            value += 1
            return value
        }
    }
}

// Generic wrapper: conditional conformance.
struct Page<Item> {
    let items: [Item]
    let nextCursor: String?
}
extension Page: Sendable where Item: Sendable {}
```

### `@Sendable` closures

```swift
final class Logger { // not Sendable
    var lines: [String] = []
}

func schedule(_ work: @escaping @Sendable () -> Void) {
    DispatchQueue.global().async(execute: work)
}

func example(logger: Logger) {
    var attempts = 0
    let limit = 3
    schedule {
        print(limit)         // ✅ captured let of a Sendable type
        // attempts += 1     // ❌ mutation of captured var in concurrently-executing code
        // logger.lines.append("x") // ❌ capture of non-Sendable 'logger'
    }
    attempts += 1
}
```

A `@Sendable` closure may run on another thread at the same time as the code that created it, so it can capture only `Sendable` values, and only by value: a captured `var` would be shared mutable memory.

### Region-based isolation: what compiles in Swift 6

```swift
final class Draft { // not Sendable
    var title = ""
    var body = ""
}

actor DraftStore {
    private var drafts: [Draft] = []
    func save(_ draft: Draft) { drafts.append(draft) }
    // Returning a non-Sendable value out of the actor needs `sending`.
    func makeTemplate() -> sending Draft {
        let draft = Draft()
        draft.title = "Untitled"
        return draft // fresh and disconnected, so the caller may own it
    }
}

func compose(store: DraftStore) async {
    let draft = Draft()      // disconnected region: nobody else can reach it
    draft.title = "Hello"
    await store.save(draft)  // ✅ Swift 6: the region is sent to the actor
    // draft.body = "World"  // ❌ 'draft' used after being sent; risks a data race

    let template = await store.makeTemplate() // ✅ sending result
    template.body = "Ready"
}

func startUploadBroken(_ draft: Draft) {
    // draft is a parameter: its region belongs to the caller, so it cannot be sent.
    // Task { print(draft.title) } // ❌ sending 'draft' risks causing data races
}

func startUpload(_ draft: sending Draft) {
    Task { print(draft.title) } // ✅ the caller promised to give it up
}
```

In Swift 5.10 with complete checking, `await store.save(draft)` was flagged (a warning there, an error in Swift 6 mode without this analysis) because `Draft` is not `Sendable`. Region-based isolation accepts it because the compiler can prove nothing else holds `draft`.

### Swift 6.2: nonisolated async before and after

```swift
final class ThumbnailRenderer { // not Sendable
    func render(_ data: Data) async -> Data {
        data // imagine resizing here
    }
}

@MainActor
final class GalleryModel {
    private let renderer = ThumbnailRenderer()
    private(set) var thumbnail: Data?

    func load(_ data: Data) async {
        // Swift 6.0 and 6.1: error, roughly "sending 'self.renderer' risks causing
        // data races": render is nonisolated async, so it runs on the global
        // executor while the main actor still owns renderer.
        //
        // Swift 6.2 with NonisolatedNonsendingByDefault: compiles. render runs on
        // the main actor, so nothing crosses a boundary.
        thumbnail = await renderer.render(data)
    }
}
```

The 6.2 version compiles, but the resize now runs on the main thread. When the work is heavy, move it off explicitly and make the type safe to share:

```swift
struct ThumbnailRenderer: Sendable { // stateless value type
    @concurrent
    func render(_ data: Data) async -> Data {
        // Runs on the concurrent pool regardless of the caller.
        data
    }
}
```

Before 6.2 you got the same "inherit the caller" behaviour with an isolated parameter, a pattern you still see in libraries that support older compilers:

```swift
func measure<T>(
    isolation: isolated (any Actor)? = #isolation,
    _ operation: () async throws -> T
) async rethrows -> T {
    let start = ContinuousClock.now
    defer { print("took \(ContinuousClock.now - start)") }
    return try await operation() // runs on the caller's actor, no crossing
}
```

### Isolated conformances

```swift
@MainActor
final class CartViewModel {
    var itemIDs: [UUID] = []
}

// Swift 6.0: error, a main actor-isolated '==' cannot satisfy a nonisolated requirement.
// Swift 6.2: declare the conformance as main-actor isolated.
extension CartViewModel: @MainActor Equatable {
    static func == (lhs: CartViewModel, rhs: CartViewModel) -> Bool {
        lhs.itemIDs == rhs.itemIDs
    }
}

@MainActor func hasChanged(_ a: CartViewModel, _ b: CartViewModel) -> Bool {
    a != b // ✅ used on the main actor
}

nonisolated func compareInBackground(_ a: CartViewModel, _ b: CartViewModel) -> Bool {
    // a == b // ❌ main actor-isolated conformance used in a nonisolated context
    false
}
```

Before isolated conformances you had three bad options: make `==` `nonisolated` (then it cannot read `itemIDs`), use `@preconcurrency Equatable` (a runtime assertion instead of a compile-time proof), or move the logic into a `Sendable` snapshot struct.

### Global and static variables

```swift
import Foundation
import Synchronization

// ❌ var 'requestCount' is not concurrency-safe because it is
//    nonisolated global shared mutable state
// var requestCount = 0

enum AppEnvironment {
    // ✅ immutable and Sendable: lazily and atomically initialised once
    static let defaultTimeout: Duration = .seconds(30)

    // ✅ isolate it: all access goes through the main actor
    @MainActor static var featureFlags: [String: Bool] = [:]

    // ✅ protect it: synchronous access from anywhere (iOS 18+)
    static let sessionCount = Mutex(0)

    // Escape hatch: you promise to synchronise it yourself
    nonisolated(unsafe) static var legacyFormatter = DateFormatter()
}
```

Swift initialises globals and static properties lazily with `swift_once`, so initialisation is thread-safe. Every later mutation is not, which is why Swift 6 rejects a mutable or non-`Sendable` global unless it is isolated, protected or explicitly marked unsafe. In a module with default `MainActor` isolation, `var requestCount = 0` compiles because it is implicitly `@MainActor`, which also means a `@concurrent` function must `await` to read it.

### Package and project settings

```swift
// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "AppCore",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "Networking", targets: ["Networking"]),
        .library(name: "ProfileFeature", targets: ["ProfileFeature"]),
    ],
    targets: [
        // Library: stays nonisolated by default, adopts nonsending semantics.
        .target(
            name: "Networking",
            swiftSettings: [
                .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
            ]
        ),
        // UI feature: main actor by default, like a new Xcode 26 app target.
        .target(
            name: "ProfileFeature",
            dependencies: ["Networking"],
            swiftSettings: [
                .defaultIsolation(MainActor.self),
                .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
                .enableUpcomingFeature("InferIsolatedConformances"),
            ]
        ),
        // Legacy module still migrating: Swift 5 mode, warnings only.
        .target(
            name: "LegacyAnalytics",
            swiftSettings: [
                .swiftLanguageMode(.v5),
                .enableUpcomingFeature("StrictConcurrency"),
            ]
        ),
    ],
    swiftLanguageModes: [.v6]
)
```

In an Xcode target the equivalents are **Swift Language Version** (`SWIFT_VERSION`), **Strict Concurrency Checking** (`SWIFT_STRICT_CONCURRENCY = complete`), **Default Actor Isolation** (`SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor`) and **Approachable Concurrency** (`SWIFT_APPROACHABLE_CONCURRENCY = YES`).

### `@preconcurrency`

```swift
@preconcurrency import LegacyPaymentsSDK // Sendable diagnostics about its types become
                                         // warnings or disappear until it adopts concurrency

@MainActor
final class CheckoutViewController: UIViewController {}

// The SDK's delegate protocol is nonisolated, but it always calls back on main.
extension CheckoutViewController: @preconcurrency PaymentSheetDelegate {
    func paymentSheetDidFinish(_ result: PaymentResult) {
        // The compiler accepts the main-actor method as the witness and inserts
        // a runtime check that the SDK really calls on the main actor.
        dismiss(animated: true)
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`Sendable` makes a type thread-safe." It does not add any synchronisation. It is a promise, checked by the compiler for value types and final immutable classes, that the type is already safe to share. `@unchecked Sendable` is the same promise with the checking switched off.

> [!TRAP]
> "Value types are always `Sendable`." A struct holding a class reference, a closure that is not `@Sendable`, or `any SomeProtocol` without a `Sendable` constraint is not `Sendable`. Neither is a public struct in another module that never declared the conformance, even if its members qualify.

> [!TRAP]
> "Mark the class `@MainActor` and the warning goes away, so that is the fix." It often is, but it also forces every caller onto the main actor and every async caller to `await`. For a parser or a cache that has nothing to do with UI, that adds hops and main-thread work. Choose isolation by who owns the state, not by which annotation silences the compiler.

> [!WARNING]
> `@unchecked Sendable` on a class that guards its state with a serial `DispatchQueue` is honest only if **every** read and write, including in extensions and subclasses, goes through that queue. One forgotten getter is a real data race that neither the compiler nor review will catch. Prefer a `Mutex` or an actor, which the compiler can check.

> [!TRAP]
> "`nonisolated` means background thread." Before Swift 6.2 a nonisolated **async** function did run on the global executor, but a nonisolated **synchronous** function always ran on whatever thread called it. With `NonisolatedNonsendingByDefault`, nonisolated async functions also run on the caller's actor. Only `@concurrent` (or `Task.detached`) guarantees leaving the caller's actor.

> [!WARNING]
> Flipping a module to Swift 6 mode turns on dynamic isolation checks. A `@MainActor` closure passed to a framework that calls it on a background queue now traps at runtime. Test the callback paths (delegates, notification observers, completion handlers from Objective-C SDKs) before shipping the switch.

> [!TRAP]
> "`nonisolated(unsafe)` is fine because we only write it once at launch." If you only write it once, make it a `let`. `nonisolated(unsafe)` is for state whose synchronisation the compiler cannot see, and it should come with a comment explaining what does synchronise it.

## Interview questions

### Q1. What is `Sendable`, and why is it a marker protocol?

`Sendable` marks types whose values can be safely used from more than one isolation domain at the same time. It has no methods and no runtime representation; it exists only so the compiler can check every place where a value crosses a boundary, such as an argument to an actor method or a capture in a `Task`.

Being a marker protocol has two consequences. It is free at runtime: no witness table, no dynamic dispatch. And you cannot test for it dynamically: `value is Sendable` is not allowed, so generic code must express it as a constraint (`T: Sendable`) instead of a runtime check.

The compiler verifies conformance where it can: structs and enums need `Sendable` members; classes must be `final` with immutable `Sendable` stored properties; actors and global-actor-isolated classes conform automatically because isolation protects their state. Where it cannot verify, you write `@unchecked Sendable` and take responsibility yourself.

### Q2. Which types are `Sendable` implicitly, and which need you to write it?

Implicit: non-public structs and enums whose stored properties or associated values are all `Sendable`; actors; classes isolated to a global actor such as `@MainActor`; tuples of `Sendable` elements; metatypes of concrete types; and, since Swift 6, key path literals and method references that capture only `Sendable` values.

Explicit: public structs and enums (unless `@frozen`), because inferring the conformance would quietly make it part of the module's API and a later non-`Sendable` property would break clients; all non-isolated classes, which must be `final` with `let` properties of `Sendable` types; and generic types, which usually declare a conditional conformance, `extension Box: Sendable where Value: Sendable {}`.

In a package, a common review rule is: every public value type in the domain layer states `Sendable` explicitly, so the API contract is visible and tested by the compiler.

### Q3. How do you make a class with mutable state `Sendable`?

You have four options, in order of preference:

1. **Turn it into an actor** if callers can tolerate `await`. The compiler then guarantees exclusive access.
2. **Isolate it to a global actor**, usually `@MainActor`, if it is UI state. It becomes `Sendable` and every access hops to the main actor.
3. **Keep it a final class and store state in a `Mutex`** (iOS 18+) or `OSAllocatedUnfairLock` (iOS 16+). With either, keep the state inside the lock and the conformance stays checked, because the only stored property is a `let` of a `Sendable` type.
4. **`@unchecked Sendable`** with manual synchronisation, for example a serial queue or `NSLock`, when you cannot use the above, typically in older code that must stay synchronous.

The choice depends on the API shape: if callers are synchronous (a logger called from everywhere, a metrics counter), a lock keeps the API synchronous and avoids actor hops. If the state is touched across `await`s or by long operations, an actor fits better.

### Q4. What does `@Sendable` on a closure enforce?

A `@Sendable` closure may be called concurrently with the code that created it, possibly on another thread, possibly several times in parallel. So the compiler enforces three things: every captured value must be `Sendable`; captured variables are captured by value, so you cannot mutate a captured `var`; and the closure cannot be isolated to the creator's actor implicitly.

`@Sendable` function types are themselves `Sendable`, which is why you can store them in a `Sendable` struct or pass them across actors. `DispatchQueue.async` and many Foundation callbacks are imported as `@Sendable`. In Swift 6, `Task.init` and `TaskGroup.addTask` take `sending` closures instead, which is more permissive: the closure may capture a non-`Sendable` value, provided the creator never uses it again.

### Q5. When is `@unchecked Sendable` honest, and when is it a lie?

It is honest when the type really is safe and you can name the mechanism that makes it safe:

- All mutable state is guarded by one lock or serial queue, on every path, including extensions.
- The object is immutable after initialisation, but the compiler cannot see it, for example a class that wraps an immutable Objective-C object.
- The type wraps a thread-safe system object, such as an `NSCache`-backed store whose own API is documented as thread-safe.

It is a lie when it is added to silence a diagnostic: a view model with `var` properties touched from tasks, a class "only used on one thread" with nothing enforcing that, a wrapper around `NSMutableDictionary`. The compiler then stops checking, and the race remains.

My rule for reviews: every `@unchecked Sendable` needs a comment naming the synchronisation, a test that hammers it under Thread Sanitizer, and an owner. And if the deployment target allows `Mutex`, the class usually does not need `@unchecked` at all.

### Q6. What is region-based isolation? Show code that Swift 6 accepts but Swift 5.10 flagged.

Region-based isolation (SE-0414) is a flow-sensitive analysis that lets non-`Sendable` values cross isolation boundaries when the compiler can prove no one else can reach them. It groups values into regions; a value you just created is in a **disconnected** region. Sending it to an actor or a task transfers the whole region, and any later use on the sending side is an error.

```swift
final class Order { var items: [String] = [] } // not Sendable

actor OrderQueue {
    private var pending: [Order] = []
    func enqueue(_ order: Order) { pending.append(order) }
}

func submit(queue: OrderQueue) async {
    let order = Order()
    order.items.append("coffee")
    await queue.enqueue(order) // Swift 5.10 complete: warning. Swift 6: ok.
    // order.items.append("tea") // Swift 6: error, used after being sent
}
```

Swift 5.10 with complete checking warned about the call purely because `Order` is not `Sendable`. Swift 6 accepts it because `order` was created locally and is never touched after the call. The analysis runs on SIL after type checking, which is why these diagnostics sometimes appear only once other errors are fixed.

### Q7. What does `sending` mean, and how is it different from `Sendable`?

`Sendable` is a property of a **type**: every value of it is always safe to share. `sending` is a property of a **specific parameter or result**: this particular value is handed over in a disconnected region, so ownership moves with it.

A `sending` parameter lets the callee pass the value on to another domain, for example capture it in a `Task`, because the caller promised not to use it again. A `sending` result lets an actor return a fresh non-`Sendable` object to a caller on a different actor.

```swift
final class XMLParserState { func run() {} } // not Sendable

actor ParserPool {
    func makeParser() -> sending XMLParserState { XMLParserState() }
}
func process(_ state: sending XMLParserState) {
    Task { state.run() }
}
```

The standard library uses it heavily: `Task.init`, `addTask`, `CheckedContinuation.resume(returning:)`, and `Mutex.withLock`'s `inout sending` body. It is the reason so much Swift 5.10 friction disappeared in Swift 6 without making types `Sendable` that should not be.

### Q8. What is the difference between Swift 6 language mode and Swift 5 mode with strict concurrency set to complete?

Both run the same data-race analysis. In Swift 5 mode with `complete`, violations are **warnings** and the build still succeeds; in Swift 6 mode they are **errors** (misuse of SDK API such as UIKit or `DispatchQueue.async` stays a warning). Global variable checking and isolated default values are part of complete checking too. Swift 6 mode also enables the other Swift 6 upcoming features as a bundle, such as inferring `Sendable` for method references and key paths, and removing actor inference from property wrappers.

The subtle difference is runtime behaviour. Swift 6 mode inserts **dynamic isolation checks** where isolated code meets code the compiler cannot verify, for example a `@MainActor` closure passed to an Objective-C API or a `@preconcurrency` conformance. If the callback arrives on the wrong thread, the app traps.

So the migration path is: complete checking in Swift 5 mode to see and burn down warnings while shipping, then Swift 6 mode per module, with extra testing of callback-heavy paths because of the new runtime assertions.

### Q9. What does `@preconcurrency` do on an import and on a conformance?

On an **import**, `@preconcurrency import SomeSDK` tells the compiler that the module predates concurrency annotations. Diagnostics about its types not being `Sendable` are downgraded or suppressed, because the module author has not had the chance to state their intent. Once the SDK adopts `Sendable`, the compiler tells you the attribute has no effect and you remove it.

On a **conformance**, `extension VC: @preconcurrency SomeDelegate` lets main-actor-isolated methods satisfy a nonisolated protocol's requirements. The compiler wraps each witness with a runtime check that the call arrives on the main actor. You use it for delegate protocols from older frameworks that always call back on the main thread but do not say so.

On a **declaration in your own API**, `@preconcurrency` keeps old clients compiling after you add `@Sendable` or `@MainActor` to a public signature: clients in Swift 5 mode see the old signature.

All three are migration tools. Each one should have a ticket to remove it, and since Swift 6.2 isolated conformances replace many `@preconcurrency` conformances with a compile-time guarantee.

### Q10. How do you fix "static property 'shared' is not concurrency-safe because it is nonisolated global shared mutable state"?

First ask what the property is for:

- **It never changes after creation**: make it `static let`. If the type is `Sendable`, you are done. Singletons like `static let shared = APIClient()` are fine when `APIClient` is `Sendable`.
- **It holds UI state**: isolate it, `@MainActor static var current: Theme`.
- **It is mutated from many places and must stay synchronous**: `static let state = Mutex(State())`.
- **It is a service with async operations**: make the type an actor and keep `static let shared`.
- **It is legacy and protected by something the compiler cannot see**: `nonisolated(unsafe) static var`, with a comment and a plan.

The underlying reason: Swift initialises globals lazily and atomically with `swift_once`, but nothing synchronises later mutations. Swift 6 rejects global mutable state that is neither isolated nor `Sendable`-and-immutable. In a module with default `MainActor` isolation, the same `static var` compiles because it becomes main-actor isolated, which moves the cost to background callers that now need `await`.

### Q11. What does this print with Swift 6.0, and with Swift 6.2 approachable concurrency?

```swift
func onMainThread() -> Bool { Thread.isMainThread }

nonisolated func work() async -> Bool { onMainThread() }
@concurrent func heavyWork() async -> Bool { onMainThread() }

@MainActor func run() async {
    print(await work())
    print(await heavyWork())
}
```

(`@concurrent` only exists from Swift 6.2; in a 6.0 build imagine it removed.)

Swift 6.0: `false`, `false`. A nonisolated async function always runs on the global concurrent executor (SE-0338), so `work()` leaves the main actor.

Swift 6.2 with `NonisolatedNonsendingByDefault`: `true`, `false`. `work()` is now `nonisolated(nonsending)`: it runs on the caller's actor, which is the main actor. `heavyWork()` is `@concurrent`, so it explicitly runs on the concurrent pool.

Why the change: the old rule surprised people in both directions. Code that looked single-threaded, such as a non-`Sendable` helper's async method, silently crossed to the pool and produced "sending risks data races" errors. The new rule keeps code on the caller's actor until you say `@concurrent`, which makes parallelism an explicit decision and removes most of those errors. The trade-off is that heavy work in a nonisolated async function now runs on the main thread if a main-actor caller awaits it, so CPU-bound functions need `@concurrent`.

### Q12. What is default `MainActor` isolation, and how do you decide each module's default?

It is a per-module setting (SE-0466): with `MainActor`, every declaration in the module that does not state its isolation is treated as `@MainActor`. Types, functions, global variables and inferred conformances all become main-actor isolated. You opt out with `nonisolated` (allowed on types and extensions since Swift 6.1) or with `@concurrent` on async functions.

My split:

- **App target and UI feature modules: `MainActor`.** Most of their code touches UIKit or SwiftUI anyway, so the default removes hundreds of annotations and most diagnostics. Heavy work goes into `@concurrent` functions or into lower modules.
- **Networking, persistence, domain and utility packages: `nonisolated`.** A library should not force its clients onto the main thread. Its value types are `Sendable`, services are actors or `Sendable` classes, and with nonsending-by-default its async functions run wherever the caller is.

The classic trap: Codable models declared in a `MainActor`-default module get main-actor-isolated `Decodable` conformances, so a `@concurrent` decoder in the networking layer cannot use them. Mark such models `nonisolated` or keep them in the domain package.

### Q13. What is an isolated conformance and what problem does it solve?

Before Swift 6.2, a `@MainActor` type could not conform to a nonisolated protocol like `Equatable`, `Hashable` or a delegate protocol using main-actor methods: the protocol promises the method can be called from anywhere, but the method needs the main actor. You had to make the witness `nonisolated` (losing access to state), use `@preconcurrency` (a runtime check), or restructure.

An isolated conformance (SE-0470) says the conformance itself is isolated: `extension CartViewModel: @MainActor Equatable`. The compiler lets you use `==` freely on the main actor and rejects any use where the conformance could escape to another isolation, such as from a nonisolated function or through a generic that needs to send the type's metatype across domains.

With the `InferIsolatedConformances` feature (part of approachable concurrency), conformances of main-actor types are inferred isolated, so in a `MainActor`-default module most of this just works without the annotation. It is one of the changes that made default main-actor isolation practical.

### Q14. After moving a module to Swift 6 mode, a delegate callback crashes with an executor assertion. Why, and how do you fix it?

In Swift 6 mode the compiler adds dynamic isolation checks wherever isolated code is entered from code it cannot verify. The delegate method lives on a `@MainActor` view controller, the SDK's protocol is not annotated, and the SDK calls the method from a background queue. In Swift 5 mode that was a silent data race; in Swift 6 mode the inserted check stops the app, with `_dispatch_assert_queue_fail` at the top of the crash log.

Fixes, from best to worst:

1. Make the conformance `nonisolated` and hop explicitly: implement the method as `nonisolated`, copy out `Sendable` data, then `Task { @MainActor in ... }`.
2. If the SDK offers a callback queue parameter, pass `.main`, then the check holds.
3. If the SDK documents main-thread delivery and it is a bug, report it and keep the hop as a defence.

Do not wrap it in `MainActor.assumeIsolated`: that performs the same check and crashes the same way. The deeper lesson is that the crash revealed a real race; Swift 6 mode just made it visible.

### Q15. A teammate proposes adding `@unchecked Sendable` and `nonisolated(unsafe)` everywhere to reach zero warnings before a release. How do you respond?

I would not accept it as a blanket change, but I would not block the release either. Zero warnings achieved that way is worse than a hundred honest warnings: it deletes the compiler's map of where races may exist, and the escape hatches are hard to find later.

What I would propose instead:

- Keep the module in Swift 5 mode with complete checking so the build passes and warnings stay visible.
- Triage warnings by family. Many disappear with structural fixes: making value types `Sendable`, isolating UI types to `@MainActor`, turning globals into `let`, adopting approachable concurrency defaults, which removes a large share of "sending" errors in one setting change.
- Allow escape hatches only with a comment naming the synchronisation and a lint rule that counts them, so the number can only go down.
- Prioritise modules on crash-prone paths (networking, persistence, image pipelines) for Swift 6 mode first, because there the runtime checks and compile-time errors pay off most.

The senior point is to treat warnings as a backlog with a burn-down chart and an owner, not as noise to suppress before a deadline.

## Recap

- Isolation domains: actor, global actor, nonisolated. Every boundary crossing needs `Sendable` or a proof that the value is given up.
- `Sendable` is a marker protocol: free at runtime, checked at compile time, cannot be tested dynamically.
- Implicit for internal structs and enums, actors and global-actor classes; explicit for public types and final immutable classes; `Mutex` keeps mutable classes checked.
- `@Sendable` closures capture only `Sendable` values, by value; `Task` and `addTask` take `sending` closures, which are more permissive.
- Region-based isolation lets fresh non-`Sendable` values move once; `sending` states it in signatures, for parameters and results.
- Swift 6 mode equals complete checking as errors, plus bundled upcoming features and runtime isolation checks at unchecked boundaries.
- `@preconcurrency` on imports, conformances and declarations is a migration tool with an expiry date.
- Swift 6.2: default `MainActor` isolation, nonisolated async functions run on the caller's actor, `@concurrent` opts into the pool, isolated conformances such as `@MainActor Equatable`.
- Module defaults: `MainActor` for app and UI modules, `nonisolated` for networking, persistence and domain packages.
- Global mutable state must be `let` and `Sendable`, actor-isolated, lock-protected, or explicitly `nonisolated(unsafe)` with a reason.
