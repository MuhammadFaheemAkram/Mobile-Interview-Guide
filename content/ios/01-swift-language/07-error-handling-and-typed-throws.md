---
title: Error Handling and Typed Throws
summary: How Swift errors work at the ABI level, try variants, rethrows, Result, typed throws in Swift 6, errors in async code, Objective-C bridging and how to design an app's error model.
level: advanced
tags: [swift, errors, typed-throws, result, async, nserror, architecture]
checked: 2026-12-23
---

## Overview

Swift's error handling looks like exceptions (`throw`, `try`, `catch`) but behaves like a return value. A throwing function hands its error back to the caller through a dedicated register, the caller checks it, and nothing unwinds the stack behind your back. Every call that can throw is marked with `try`, so control flow stays visible.

At senior level the questions move past syntax:

- What does `throws` cost, and what does `throws(MyError)` change?
- When is `Result` still the right tool now that we have `async throws`?
- What happens to an error thrown inside an unstructured `Task` or a task group child?
- How does `NSError` bridging map domains and codes?
- How would you design the error model of an app so the UI never shows "The operation couldn't be completed. (NSURLErrorDomain error -1009.)"?

This topic answers those, up to the Swift 6.4 addition of `await` inside `defer`.

## How it works under the hood

### Errors are returned, not unwound

A function declared `throws` gets an extra, hidden error result. On arm64 the compiler uses a callee-preserved register (`x21`, the "swifterror" register) to return it. The caller tests that register after the call and branches to its `catch` block or propagates. Consequences:

- No unwind tables are consulted and no stack frames are scanned. A throw costs about as much as returning an optional.
- The happy path costs one register test per `try`.
- `defer` blocks run on every exit path, including error exits, because the compiler emits them on each path.

### What an untyped error costs

Untyped `throws` means `throws(any Error)`. `any Error` is a special existential: one pointer to a reference-counted box that holds the value, its type metadata and its `Error` conformance. Throwing a value of your own error type therefore usually means a **heap allocation** for the box. That is fine for app code (errors are rare), and it is one reason typed throws exists for embedded and performance-sensitive code.

`Error` is one of the few protocols whose existential conforms to the protocol itself, so `any Error` can be used where a generic `E: Error` is expected, for example `Result<Data, any Error>`. `Error` refines `Sendable` (since Swift 5.5), so every error type you declare must be `Sendable`, which matters when an error stores an underlying value. A violation is only a warning, even in Swift 6 mode, unless you also write `Sendable` yourself.

### The `try` family

| Form | Result type | On error |
| --- | --- | --- |
| `try f()` | `T` | Propagates to the enclosing `catch` or throwing function |
| `try? f()` | `T?` | Returns `nil`, error discarded |
| `try! f()` | `T` | Traps (crash) |
| `try await f()` | `T` | Propagates, after suspending |

Since Swift 5 (SE-0230), `try?` flattens: if `f()` returns `Int?`, `try? f()` is `Int?`, not `Int??`.

### `rethrows`

`rethrows` means "I only throw if a closure argument throws". `sorted(by:)`, `first(where:)` and `reduce` use it, and `map` used to, so that `[1, 2].map { $0 * 2 }` needs no `try`. A `rethrows` function can only throw errors thrown by its closure parameters (it may catch them and throw a different error, which is a known loophole). With typed throws, parts of the standard library now express the same idea more precisely with a generic error type.

### Typed throws (Swift 6.0, SE-0413)

```swift
func parse(_ text: String) throws(ParseError) -> Config
```

The function can only throw `ParseError`. Inside a typed block, `do throws(ParseError) { try parse(x) } catch { ... }`, the caught `error` has type `ParseError`, so you can `switch` exhaustively without casting, and a call made directly from another `throws(ParseError)` function propagates it unchanged.

The model is unified:

- `throws` is `throws(any Error)`.
- A non-throwing function is `throws(Never)`.
- A generic function can propagate exactly the closure's error type:

```swift
func mapValues<T, E: Error>(_ items: [Int], _ transform: (Int) throws(E) -> T) throws(E) -> [T]
```

With a non-throwing closure, `E` is inferred as `Never` and the call needs no `try`. This is how `map` is declared since Swift 6.0 (and `filter` in current toolchains), while `sorted(by:)`, `reduce` and others still use `rethrows`. It replaces `rethrows` with something the type checker can reason about.

Mechanically, a typed error is returned **in place**, as a concrete value in an indirect result slot, so there is no `any Error` box and no allocation. That is why embedded Swift relies on typed throws.

Rules worth knowing:

- Inside a `throws(ParseError)` function, any `try` of something that throws a different type must be caught and converted. The compiler will not convert for you.
- A `do` block can declare its thrown type explicitly: `do throws(ParseError) { ... } catch { ... }`. In a plain `do`, if every `try` call inside throws the same concrete type, `error` already has that type; with mixed types, or a `throw` statement written directly in the `do`, it is `any Error`. Inferring those `throw` statements (and closures) precisely is the upcoming feature `FullTypedThrows`.
- A list of pattern clauses (`catch .empty`, `catch .outOfRange`) is never treated as exhaustive, even if it names every case. End with a plain `catch`, or `switch` over `error` inside one.
- `Result` gained a typed `init(catching:)`, so `Result { () throws(ParseError) in ... }` is a `Result<Config, ParseError>`.
- Unstructured `Task` and task groups still use untyped `any Error` for their failure.

### Errors in async code

`async throws` functions behave like synchronous ones: the error propagates through `try await`. Concurrency adds three behaviours you must know:

```mermaid
flowchart TD
  A["Child task throws"] --> B{"Where was it created?"}
  B -- "async let" --> C["Error rethrown at try await of that binding"]
  C --> C2["If never awaited, the task is cancelled and awaited at scope exit, error dropped"]
  B -- "Task group child" --> D["Error delivered when the parent calls next or iterates"]
  D --> D2["If the group body throws, remaining children are cancelled and awaited"]
  B -- "Unstructured Task" --> E["Error stored in the Task"]
  E --> E2["Only seen through try await task.value; otherwise lost silently"]
```

- **`async let`**: the error surfaces when you `try await` the binding.
- **Task groups**: `withThrowingTaskGroup` collects child results; a child's error is rethrown when you call `next()` or iterate the group. If the body exits by throwing, the remaining children are cancelled and the group waits for them before rethrowing. If you want partial success, have children return `Result` instead of throwing.
- **Unstructured `Task { }`**: the error is stored in the task. If nobody awaits `task.value`, it disappears, although Swift 6.4 (SE-0520) warns when you ignore the handle of a throwing `Task`. Handle errors inside the task body.

Cancellation is cooperative and expressed through errors: `try Task.checkCancellation()` throws `CancellationError`, and many system APIs throw their own (`URLError(.cancelled)`). Treat cancellation as a normal outcome: never show an alert for it.

### Async cleanup: `await` in `defer` (Swift 6.4)

Before Swift 6.4, `defer` bodies could not `await`, so async cleanup such as closing a connection needed duplicated code on every exit path or a wrapper helper. SE-0493 allows `await` inside `defer` in async functions. Cleanup still runs on every exit, including throws. If the task has been cancelled, cleanup that itself checks cancellation may bail out early; Swift 6.4's `withTaskCancellationShield` lets you run the cleanup as if not cancelled.

### Bridging with Objective-C and `NSError`

Objective-C methods that follow the Cocoa convention, a trailing `NSError **` parameter with a `BOOL` or nullable object return, are imported as `throws`:

```objectivec
- (BOOL)writeToURL:(NSURL *)url error:(NSError **)error;
- (nullable NSData *)loadDataAndReturnError:(NSError **)error;
```

become `func write(to url: URL) throws` and `func loadData() throws -> Data`. `NS_SWIFT_NOTHROW` opts out, and the `swift_error` attribute handles unusual conventions.

In the other direction, an `@objc` Swift method that `throws` is exported with an `error:` out-parameter (`...AndReturnError:` when there are no other arguments). Any Swift error crossing into Objective-C becomes an `NSError`:

- the **domain** defaults to the module-qualified type name, for example `MyApp.ParseError`;
- the **code** is derived from the enum case unless you provide one;
- `LocalizedError` properties answer `localizedDescription`, `localizedFailureReason` and friends; `userInfo` itself stays empty;
- `CustomNSError` lets you set `errorDomain`, `errorCode` and `errorUserInfo` explicitly, which you should do when codes are logged or matched on.

System `NSError`s arrive in Swift as bridged structs with typed codes: `URLError`, `CocoaError`, `POSIXError`, so you can write `catch let error as URLError where error.code == .notConnectedToInternet`.

### `LocalizedError` and `localizedDescription`

`error.localizedDescription` is implemented through `NSError` bridging. For your own types, it returns `errorDescription` if you conform to `LocalizedError`, otherwise a generic "The operation couldn't be completed. (MyApp.ParseError error 1.)". Conforming to `CustomStringConvertible` does **not** change it.

## Code examples

### A layered error model with mapping at boundaries

```swift
import Foundation

// Transport layer: what really happened on the wire.
enum TransportError: Error {
    case offline
    case timeout
    case http(status: Int, body: Data)
    case decoding(any Error)
    case cancelled
}

// Domain layer: what the feature cares about. Small, closed, Sendable.
enum ProfileError: Error, Equatable {
    case notSignedIn
    case notFound
    case unavailable(retryable: Bool)
    case cancelled
}

extension ProfileError: LocalizedError {
    var errorDescription: String? {
        switch self {
        case .notSignedIn: "Please sign in again."
        case .notFound: "This profile no longer exists."
        case .unavailable(true): "You appear to be offline. Try again in a moment."
        case .unavailable(false): "Something went wrong on our side."
        case .cancelled: nil   // never shown
        }
    }
}

struct ProfileRepository: Sendable {
    let client: @Sendable (URLRequest) async throws(TransportError) -> Data

    func profile(id: String) async throws(ProfileError) -> Data {
        let request = URLRequest(url: URL(string: "https://api.example.com/users/\(id)")!)
        do throws(TransportError) {
            return try await client(request)
        } catch {
            throw Self.map(error)   // error is TransportError here
        }
    }

    // The single place where transport becomes domain.
    static func map(_ error: TransportError) -> ProfileError {
        switch error {
        case .offline, .timeout: .unavailable(retryable: true)
        case .http(401, _), .http(403, _): .notSignedIn
        case .http(404, _): .notFound
        case .http, .decoding: .unavailable(retryable: false)
        case .cancelled: .cancelled
        }
    }
}
```

Because the `do` block declares `throws(TransportError)`, `error` in the `catch` is a `TransportError` and the `switch` in `map` is exhaustive. Adding a transport case forces you to decide its domain meaning.

### Presentation: turning errors into state, not alerts everywhere

```swift
import Foundation
import Observation

@MainActor
@Observable
final class ProfileViewModel {
    enum State { case idle, loading, loaded(Data), failed(message: String, canRetry: Bool) }

    private(set) var state: State = .idle
    private let repository: ProfileRepository

    init(repository: ProfileRepository) { self.repository = repository }

    func load(id: String) async {
        state = .loading
        do throws(ProfileError) {
            state = .loaded(try await repository.profile(id: id))
        } catch .cancelled {
            state = .idle                       // user navigated away: no message
        } catch {
            let canRetry = if case .unavailable(true) = error { true } else { false }
            state = .failed(message: error.localizedDescription, canRetry: canRetry)
        }
    }
}
```

`catch .cancelled` works as a pattern because the `do` block is typed, so the error is known to be `ProfileError`.

### Partial failure in a task group with `Result`

```swift
struct ThumbnailLoader: Sendable {
    let fetch: @Sendable (URL) async throws -> Data

    func loadAll(_ urls: [URL]) async -> [URL: Result<Data, any Error>] {
        await withTaskGroup(of: (URL, Result<Data, any Error>).self) { group in
            for url in urls {
                group.addTask {
                    do { return (url, .success(try await fetch(url))) }
                    catch { return (url, .failure(error)) }   // one failure does not cancel the rest
                }
            }
            var results: [URL: Result<Data, any Error>] = [:]
            for await (url, result) in group { results[url] = result }
            return results
        }
    }
}
```

With `withThrowingTaskGroup` and throwing children, the first error you rethrow would cancel every sibling. That is right for "all or nothing" work and wrong for a gallery of thumbnails.

### Typed throws in a small parser

```swift
import Foundation

enum ParseError: Error, Equatable {
    case empty
    case invalidNumber(String)
    case outOfRange(Int)
}

func parsePercent(_ text: String) throws(ParseError) -> Int {
    let trimmed = text.trimmingCharacters(in: .whitespaces)
    guard !trimmed.isEmpty else { throw .empty }
    guard let value = Int(trimmed.dropLast(trimmed.hasSuffix("%") ? 1 : 0)) else {
        throw .invalidNumber(trimmed)
    }
    guard (0...100).contains(value) else { throw .outOfRange(value) }
    return value
}

func describe(_ text: String) -> String {
    do throws(ParseError) {
        return "\(try parsePercent(text))%"
    } catch {
        switch error {   // ParseError, so the switch is exhaustive without a default
        case .empty: return "missing"
        case .invalidNumber(let raw): return "not a number: \(raw)"
        case .outOfRange(let value): return "out of range: \(value)"
        }
    }
}

let percents = try ["10", "20%"].map { (s: String) throws(ParseError) -> Int in try parsePercent(s) }
```

The plain `catch` handles everything, so `describe` does not need to throw, and the `switch` breaks the build if someone adds a case. Three separate `catch .case` clauses would not compile here, because the compiler does not check `catch` patterns for exhaustiveness. The `map` call propagates `ParseError` exactly, because the standard library's `map` is generic over the closure's error type.

### Objective-C interop and stable codes

```swift
import Foundation

enum SyncError: Int, Error, CustomNSError, LocalizedError {
    case conflict = 409
    case quotaExceeded = 507

    static var errorDomain: String { "com.example.sync" }
    var errorCode: Int { rawValue }
    var errorDescription: String? {
        switch self {
        case .conflict: "This item was changed on another device."
        case .quotaExceeded: "Your storage is full."
        }
    }
}

@objc final class SyncBridge: NSObject {
    // Exported to Objective-C as: - (BOOL)syncAndReturnError:(NSError **)error;
    @objc func sync() throws { throw SyncError.conflict }
}

let nsError = SyncError.conflict as NSError
print(nsError.domain, nsError.code)          // com.example.sync 409
print(nsError.localizedDescription)          // This item was changed on another device.
```

### Async cleanup with `await` in `defer` (Swift 6.4)

```swift
actor Connection {
    func send(_ message: String) async throws { /* ... */ }
    func close() async { /* flush and close the socket */ }
}

func upload(_ lines: [String], over connection: Connection) async throws {
    defer { await connection.close() }   // Swift 6.4: runs on success, throw or cancellation
    for line in lines {
        try Task.checkCancellation()
        try await connection.send(line)
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Swift errors are exceptions, so throwing is expensive." Swift does not unwind the stack with tables like C++ or Objective-C exceptions. The error is returned in a register and checked by the caller. Untyped errors may allocate a box; typed errors do not.

> [!WARNING]
> Errors thrown inside `Task { }` vanish if nobody awaits `task.value`. Swift 6.4 warns when the handle is ignored. Fire-and-forget tasks must catch and handle errors inside their body (update state, log), or the failure is silent.

> [!TRAP]
> `try?` hides the reason for failure. Using it on network or persistence calls turns "server returned 500" and "no internet" into the same `nil`. Use it only when the reason genuinely does not matter.

> [!TRAP]
> Conforming to `CustomStringConvertible` does not change `localizedDescription`. Only `LocalizedError.errorDescription` (or an `NSError` userInfo value) does.

> [!WARNING]
> Typed throws in a **public** API is a commitment. Adding a case to the thrown enum breaks every client that switches exhaustively, and you cannot later throw a wrapped underlying error. Prefer untyped `throws` at module boundaries unless the error domain is truly closed.

> [!TRAP]
> Showing an alert for `CancellationError` or `URLError(.cancelled)` is a common bug when a user leaves a screen mid-request. Treat cancellation as a normal outcome, not a failure.

> [!WARNING]
> `Error` refines `Sendable`. An error enum with a payload of a non-Sendable class gets only a warning, even in Swift 6 mode, so it is easy to miss. Store `any Error` (which is Sendable) or a Sendable summary instead of the original object.

## Interview questions

### Q1. How is Swift error handling different from exceptions in other languages, and what does it cost?

Swift errors are values returned through a hidden result. A throwing function places the error in a dedicated register and returns normally; the caller checks that register after each `try` and either jumps to its `catch` or propagates. There is no stack unwinding through unwind tables, no scanning of frames, and every call that can fail is marked with `try` at the call site, so control flow is explicit.

Costs: on the happy path, one register test per call. On the error path, about the cost of a return. For untyped `throws`, the error is stored in an `any Error` box, which is usually a heap allocation. Typed throws returns the concrete error value directly, with no allocation.

Contrast with Objective-C exceptions (`@throw`), which do unwind, leak objects under ARC by default, and are reserved for programmer errors. In Swift, programmer errors are traps (`precondition`, `fatalError`, `try!`), and recoverable errors are thrown.

### Q2. When do you use `try`, `try?` and `try!`?

`try` is the default: it propagates the error so a caller with context can handle it. `try?` converts failure to `nil` and discards the error; use it when you truly do not care why something failed, for example reading an optional cache file or parsing an optional field where absence and invalidity mean the same thing. Since Swift 5 it flattens optionals, so `try?` on a function returning `Int?` gives `Int?`.

`try!` traps on failure. Use it only when failure is a programmer error that should crash in development, such as decoding a JSON file bundled with the app or compiling a constant regex. Never use it for input from the network, the user or the file system.

In code review I look for `try?` on network, persistence and decoding paths, because it hides the information you need when something goes wrong in production.

### Q3. What does `rethrows` mean, and how do typed throws change it?

`rethrows` declares that a function throws only if one of its closure arguments throws. Callers passing a non-throwing closure do not need `try`. `first(where:)`, `reduce` and `sorted(by:)` use it, and `map` did before Swift 6.

Its limits: it is all or nothing (any error type), and its rule is loose (a `rethrows` function can catch the closure's error and throw a different one). Typed throws expresses the same idea precisely with generics:

```swift
func map<T, E: Error>(_ transform: (Element) throws(E) -> T) throws(E) -> [T]
```

If the closure throws `ParseError`, `map` throws exactly `ParseError`. If it does not throw, `E` is `Never`, which is the same as not throwing, so no `try` is needed. The standard library uses this form for `map` (and now `filter`), while many other higher-order functions are still `rethrows`. `rethrows` still works and is fine in app code; typed generic throws is what you reach for when you want callers to keep the precise error type.

### Q4. What does this print?

```swift
enum E: Error { case boom }

func value(_ fail: Bool) throws -> Int? {
    defer { print("defer \(fail)") }
    if fail { throw E.boom }
    return 1
}

let a = try? value(false)
let b = try? value(true)
print(type(of: a), a as Any, b as Any)
```

Output:

```bash
defer false
defer true
Optional<Int> Optional(1) nil
```

`defer` runs on every exit path, normal return and throw alike, so both calls print. Since Swift 5, `try?` flattens: `value` returns `Int?`, so `try? value(...)` is `Int?`, not `Int??`. The successful call gives `Optional(1)`, the failing one `nil`. Note that with flattening you can no longer tell "returned nil" from "threw" through `try?`; if that distinction matters, use `do`/`catch` or `Result`.

### Q5. Is `Result` still useful now that Swift has `async throws`?

Less than before, but yes. `async throws` replaced `Result` in completion handlers, which was its main use. `Result` still fits when you need to **store or pass** an outcome rather than propagate it:

- collecting per-item outcomes from a task group so one failure does not cancel the rest;
- caching the last outcome of an operation, for example in a view model or a memoised loader;
- bridging to callback-based or Combine APIs (`Future` delivers a `Result`);
- sending outcomes across a boundary that cannot throw, such as a delegate method or `AsyncStream` element;
- testing, where comparing `Result` values is convenient.

`Result(catching:)` converts a throwing call to a value and `get()` converts back. In Swift 6, `Result(catching:)` is typed, so a closure that throws `ParseError` gives `Result<T, ParseError>`. For control flow, prefer `throws`; it composes better with `try`, `defer` and structured concurrency.

### Q6. What are typed throws and how do they work?

Typed throws (Swift 6.0, SE-0413) lets a function declare the exact error type it throws: `func parse() throws(ParseError) -> Config`. A caller that catches it in a `do throws(ParseError)` block sees `error` as `ParseError`, so it can switch exhaustively without casting or a default case.

They unify the model: `throws` means `throws(any Error)` and a non-throwing function is `throws(Never)`. That lets generic code be precise: `func run<E: Error>(_ body: () throws(E) -> Void) throws(E)` throws exactly what the closure throws, and nothing if the closure is non-throwing.

Under the hood, a typed error is returned as a concrete value, without boxing into `any Error`, so there is no heap allocation. Inside a typed function, the compiler requires you to catch and convert any other error type: it never converts implicitly. A `do` block can declare its own type with `do throws(ParseError) { ... }`; a plain `do` infers the type when all its `try` calls throw the same one, and full inference, including `throw` statements inside the block, is behind the upcoming feature `FullTypedThrows`.

### Q7. When would you use typed throws, and when would you avoid them?

Use them when the set of failures is **closed and stable**, and callers benefit from handling each case:

- internal module boundaries, such as a repository mapping transport errors to a feature's domain error;
- parsers and validators with a fixed set of failure reasons;
- generic code that must propagate a caller's error type unchanged (the `throws(E)` pattern);
- embedded or performance-critical code where avoiding the `any Error` allocation matters.

Avoid them, and use plain `throws`, when:

- the function is public API whose error set may grow: adding a case breaks clients that switch exhaustively;
- the function calls into several subsystems whose errors you would only wrap in a catch-all case anyway;
- callers mostly log or display the error rather than branch on it.

The proposal itself recommends untyped throws as the default. In an app, I use typed throws at the domain layer, where it makes UI mapping exhaustive and reviewable, and untyped at the edges.

### Q8. What happens to an error thrown inside `Task { }`?

It is stored as the task's failure. The only way to observe it is `try await task.value` (or `task.result`). If no one does that, which is the usual case for `Task { }` launched from a button handler or `onAppear`, the error is silently dropped. No crash, no log; the only hint is the compile-time warning Swift 6.4 added for an ignored throwing `Task`.

```swift
Button("Save") {
    Task {
        do { try await model.save() }
        catch { model.presentError(error) }   // ✅ handle inside the task
    }
}
```

So every fire-and-forget task must handle its errors in its own body. In SwiftUI, prefer `.task { }` with a `do`/`catch`, or a view model method that is `async` but non-throwing and converts errors into state. In code review I treat `Task { try await ... }` without a `do` as a bug.

### Q9. How do errors behave in task groups and `async let`?

With `withThrowingTaskGroup`, each child can throw. The error is rethrown in the parent when it calls `next()` or iterates the group. If the parent lets that error escape the group body, the group cancels all remaining children and waits for them to finish before rethrowing. That gives "fail fast, all or nothing" semantics.

With `async let`, the error is rethrown when you `try await` the binding. If you leave the scope without awaiting it (for example because an earlier `try` threw), the child is cancelled and implicitly awaited, and its error is discarded.

When you want partial results (load 50 thumbnails, show what succeeded), use a non-throwing `withTaskGroup` whose children return `Result`, or catch inside each child. Errors are untyped in both APIs: task group failures are `any Error`.

### Q10. How should an app treat cancellation errors?

As a normal outcome, not a failure. Swift's cancellation is cooperative: `Task.checkCancellation()` throws `CancellationError`, `Task.sleep` throws it when cancelled, and many system APIs throw their own form, such as `URLError` with code `.cancelled`. When a user leaves a screen, SwiftUI cancels the `.task`, and the in-flight request throws.

Practical rules:

- catch cancellation explicitly and do nothing visible: no alert, no error state, no error analytics;
- map all forms of cancellation to one domain case (`.cancelled`) at the boundary, so the UI layer has one thing to ignore;
- do not swallow cancellation and continue expensive work; return early;
- for cleanup that must finish even after cancellation (closing a file, sending a final event), use `defer`, and in Swift 6.4 `withTaskCancellationShield` if the cleanup itself would otherwise stop on cancellation.

### Q11. What does `localizedDescription` return for your own error, and how do you control it?

`localizedDescription` comes from `NSError` bridging. For a Swift error that does not conform to `LocalizedError`, you get a generic message like "The operation couldn't be completed. (MyApp.ParseError error 1.)": the module-qualified type name and a code. Conforming to `CustomStringConvertible` or `CustomDebugStringConvertible` does not change it.

To control it, conform to `LocalizedError` and implement `errorDescription` (plus optionally `failureReason`, `recoverySuggestion`, `helpAnchor`). The bridged `NSError` returns those values from `localizedDescription`, `localizedFailureReason` and friends, so `NSAlert(error:)` on macOS shows them, and SwiftUI's `alert(isPresented:error:)` takes a `LocalizedError` directly.

In practice I keep user-facing strings out of transport and data-layer errors entirely, and provide `errorDescription` only on the domain or presentation error that the UI shows, using String Catalogs for localisation.

### Q12. How do Swift errors and `NSError` bridge in both directions?

**Objective-C to Swift**: methods with a trailing `NSError **` parameter that return `BOOL` or a nullable object import as `throws`, with the error parameter removed. System errors arrive as bridged structs with typed codes, `URLError`, `CocoaError`, `POSIXError`, so you can match `error.code == .fileNoSuchFile`. Anything else you can cast to `NSError` to read `domain`, `code` and `userInfo`.

**Swift to Objective-C**: an `@objc` throwing method is exported with an `error:` out-parameter and a `BOOL` or nullable return. A Swift error becomes an `NSError` whose domain is the module-qualified type name and whose code is derived from the case. `LocalizedError` answers `localizedDescription` and friends, but leaves `userInfo` empty. `CustomNSError` lets you set `errorDomain`, `errorCode` and `errorUserInfo` explicitly.

Senior detail: if domains and codes are logged, sent to analytics or matched by Objective-C code, define them explicitly with `CustomNSError`. The defaults depend on type names and case order, so a rename or a reordered enum silently changes what your dashboards see.

### Q13. Design the error model for a mid-size app. How do errors flow from the network to the UI?

I use three layers and map at each boundary.

1. **Transport errors** in the networking module: offline, timeout, HTTP status with body, decoding failure, TLS failure, cancelled. These describe what happened technically and keep the underlying error for logging.
2. **Domain errors** per feature: small closed enums such as `notSignedIn`, `notFound`, `conflict`, `unavailable(retryable:)`, `validation([Field: Reason])`, `cancelled`. The repository is the only place that maps transport to domain, often with typed throws so the mapping is exhaustive.
3. **Presentation state** in the view model: the domain error becomes a state with a message, a retry action, or nothing at all for cancellation. Cross-cutting cases (session expired) are routed to an app-level coordinator rather than handled on every screen.

Alongside that: one logging and analytics path that records the underlying error with privacy-safe metadata (`Logger` with `privacy: .private` for personal data), non-fatal reporting for unexpected cases, and a rule that UI code never inspects `URLError` or HTTP codes directly.

> [!SENIOR]
> The trade-off to call out is granularity. One giant `AppError` enum becomes a dumping ground that every module depends on and every change recompiles. Per-feature domain errors keep modules decoupled, at the cost of some mapping code. I accept the mapping code, because it is exactly where product decisions live ("is a 409 a conflict dialog or a silent retry?").

### Q14. How do you do asynchronous cleanup when a function exits, including on error?

Until Swift 6.4, `defer` could not contain `await`, so async cleanup was awkward: you either duplicated the cleanup on every exit path, wrapped the body in a helper like `withConnection { }` that awaited cleanup after the closure returned or threw, or launched an unstructured `Task` from `defer`, which breaks ordering guarantees.

Swift 6.4 (SE-0493) allows `await` inside `defer` in async functions:

```swift
func export(_ file: FileHandleActor) async throws {
    defer { await file.close() }
    try await file.write(header)
    try await file.write(body)
}
```

The cleanup runs on every exit, success, throw or cancellation, in order, before the function returns. If the task is cancelled and the cleanup calls APIs that check for cancellation, they may stop early; `withTaskCancellationShield` lets the cleanup run as if the task were not cancelled. On older toolchains the scoped-helper pattern is still the right answer.

### Q15. A crash and error reporting dashboard shows thousands of "The operation couldn't be completed" non-fatals with no detail. How do you fix error observability?

The message tells me errors are being reported through `localizedDescription` of bridged errors with default domains and codes, and that the underlying cause is thrown away during mapping.

Steps:

1. **Preserve causes**: domain errors that wrap transport errors keep the underlying error (as `any Error`, which is Sendable) so logging can see it even when the UI cannot.
2. **Stable identifiers**: give every reported error a stable domain and code via `CustomNSError`, or report a structured event (`feature`, `operation`, `errorKind`, `httpStatus`, `urlErrorCode`) instead of a string.
3. **Filter noise**: never report cancellation or expected states (offline, 401 that triggers re-login) as non-fatals; count them as metrics instead.
4. **One reporting path**: a single `ErrorReporter` called at the presentation boundary, so the same error is not reported three times by three layers.
5. **Privacy**: log with `Logger` and privacy annotations; never send response bodies or personal data.

After that, dashboards group by meaningful kinds, and alerts fire on changes in rate rather than on raw counts.

## Problem solving

### Problem 1: Retry with backoff that respects error kinds and cancellation

Write `retrying(maxAttempts:_:)` that retries an async throwing operation only for retryable errors, with exponential backoff, stops immediately on cancellation and rethrows the last error.

#### Solution

```swift
protocol RetryClassifiable: Error {
    var isRetryable: Bool { get }
}

func retrying<T: Sendable>(
    maxAttempts: Int = 3,
    initialDelay: Duration = .milliseconds(300),
    _ operation: @Sendable () async throws -> T
) async throws -> T {
    precondition(maxAttempts > 0)
    var delay = initialDelay
    for attempt in 1...maxAttempts {
        do {
            return try await operation()
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as RetryClassifiable where error.isRetryable && attempt < maxAttempts {
            try await Task.sleep(for: delay)        // throws CancellationError if cancelled
            delay *= 2
        } catch {
            throw error                             // not retryable, or out of attempts
        }
    }
    preconditionFailure("unreachable")
}
```

Retries happen only for errors that declare themselves retryable, so a 401 or a validation error fails fast. `Task.sleep(for:)` is cancellation-aware, so leaving the screen stops the loop. The last attempt's error is rethrown unchanged, keeping the real cause for the caller.

### Problem 2: Collect validation errors instead of failing on the first

A sign-up form has three fields. Validation must report all problems at once, and the result must be usable in a typed way by the UI.

#### Solution

```swift
enum Field: Hashable { case email, password, age }

enum FieldProblem: Equatable {
    case required
    case invalidFormat
    case tooShort(minimum: Int)
    case outOfRange(ClosedRange<Int>)
}

struct ValidationFailed: Error, Equatable {
    let problems: [Field: FieldProblem]
}

struct SignUp {
    var email: String
    var password: String
    var age: Int?

    func validate() throws(ValidationFailed) {
        var problems: [Field: FieldProblem] = [:]
        if email.isEmpty { problems[.email] = .required }
        else if !email.contains("@") { problems[.email] = .invalidFormat }
        if password.count < 8 { problems[.password] = .tooShort(minimum: 8) }
        if let age, !(13...120).contains(age) { problems[.age] = .outOfRange(13...120) }
        guard problems.isEmpty else { throw ValidationFailed(problems: problems) }
    }
}

let form = SignUp(email: "ana", password: "123", age: 9)
do throws(ValidationFailed) {
    try form.validate()
} catch {
    // error is ValidationFailed: typed, no cast needed
    print(error.problems.count)   // 3
}
```

One typed error carries every problem, keyed by field, so the UI can mark each field. Typed throws fits because the error is local, closed and always handled by the form screen.

## Recap

- Swift errors are returned through a register and checked by the caller; there is no stack unwinding, and `defer` runs on every exit.
- Untyped `throws` boxes the error in `any Error`; typed `throws(E)` returns it in place without allocation.
- `try?` flattens optionals and discards the reason; `try!` traps; prefer `try` on network and persistence paths.
- Typed throws suit closed, internal domains and generic propagation (`throws(E)` replacing `rethrows`); keep public APIs untyped unless the error set is stable.
- `Result` is for storing and passing outcomes: partial failures in task groups, caches, callbacks.
- Errors in an unawaited `Task { }` are lost; task groups cancel siblings when an error escapes the body.
- Treat cancellation (`CancellationError`, `URLError.cancelled`) as a normal outcome, never an alert.
- Map errors at boundaries: transport to domain in repositories, domain to UI state in view models; keep underlying causes for logging.
- `NSError` bridging derives domain and code from the type; set them explicitly with `CustomNSError` and user text with `LocalizedError`.
- Swift 6.4 allows `await` in `defer`; `withTaskCancellationShield` lets cleanup finish after cancellation.
