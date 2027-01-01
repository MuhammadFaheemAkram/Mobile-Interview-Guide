---
title: Unit Testing with XCTest & Swift Testing
summary: How XCTest and Swift Testing discover and run tests, assertions, expectations and confirmations, traits and parameterized tests, migrating between them, and what makes a unit test worth keeping.
level: core
tags: [ios, testing, xctest, swift-testing, unit-tests, test-plans, coverage]
checked: 2026-12-23
---

## Overview

iOS has two unit testing frameworks today:

- **XCTest**, the framework since the beginning, built on Objective-C: subclasses of `XCTestCase`, methods starting with `test`, `XCTAssert...` functions and `XCTestExpectation`. It is still required for UI tests and performance tests.
- **Swift Testing**, shipped with the Swift 6 toolchain and Xcode 16 (2024): `@Test` functions, `#expect` and `#require` macros, suites as plain types, traits, parameterized tests, parallel execution by default. It is open source, cross-platform, and the default for new unit tests.

Both run in the same test target and the same `xcodebuild test` command. Interviewers ask about this topic to see whether you know the mechanics (instance per test, parallelism, how async tests wait), whether you have opinions on what a good test is, and how you would move a large codebase from one framework to the other without stopping feature work.

## How it works under the hood

### How XCTest finds and runs tests

On Apple platforms XCTest uses the **Objective-C runtime**: it enumerates subclasses of `XCTestCase` and their instance methods whose names start with `test` and take no arguments. For each test method it creates a **new instance** of the class, so instance properties never leak between tests. All these instances are created before the first test runs and are kept while the suite runs, which is why tests set large objects to `nil` in `tearDown`.

The lifecycle for one class:

```mermaid
sequenceDiagram
  participant Runner as "XCTest runner"
  participant Class as "Test class"
  participant Inst as "New instance per test"
  Runner->>Inst: "init with selector, one per test method"
  Runner->>Class: "class setUp, once"
  loop "for each test method"
    Runner->>Inst: "setUp async throws, then setUp"
    Runner->>Inst: "test method"
    Runner->>Inst: "teardown blocks, last added first"
    Runner->>Inst: "tearDown, then tearDown async throws"
  end
  Runner->>Class: "class tearDown, once"
```

Details worth knowing:

- `setUp() async throws` and `tearDown() async throws` exist since Xcode 13, alongside the synchronous versions.
- `addTeardownBlock` registers cleanup from inside a test; blocks run in reverse order of registration, before `tearDown`.
- A failed `XCTAssert` records a failure and **continues** by default. Set `continueAfterFailure = false` to stop the test at the first failure, or use `XCTUnwrap` and `throws` to stop where it matters.
- **Hosted** unit tests run inside your app: the test runner launches the app, then injects the test bundle. That gives access to the app's environment but means your `AppDelegate` and its launch work run before tests. **Hostless** tests (no host application, common for frameworks and packages) start faster and avoid that coupling.
- `@testable import MyApp` lets tests see `internal` symbols; it requires the module to be built with testability enabled (the Debug default).

### Waiting in XCTest: expectations

For callback-based code, XCTest uses `XCTestExpectation`: create it, `fulfill()` it from the callback, and wait with `wait(for:timeout:)` (synchronous tests) or `await fulfillment(of:timeout:)` (async tests; `wait(for:)` is unavailable from async contexts because it blocks the thread). Useful variants:

- `expectedFulfillmentCount` for callbacks that should fire several times, with `assertForOverFulfill`.
- `isInverted = true` to assert something does **not** happen within the timeout.
- `enforceOrder: true` when several expectations must be fulfilled in a specific sequence.
- `XCTNSNotificationExpectation`, `XCTKVOExpectation` and `XCTNSPredicateExpectation` for notifications, KVO and polling a condition.

For `async` code, you usually need no expectation at all: mark the test `async throws` and `await` the call.

### How Swift Testing works

Swift Testing is built on **macros** and **Swift concurrency**, not on the Objective-C runtime:

- `@Test` is an attached macro. It generates code that registers the function as test content in the binary, and the runner discovers it at runtime. That is why it works the same way on Linux and Windows, and why a test can be a free function, a method on a struct, or `async`, `throws` and isolated to an actor.
- A **suite** is any type that contains `@Test` functions. `@Suite` is optional and adds a display name or traits. For each test function in a suite, the runner creates a **new instance** of the suite type: `init` is your setup, and `deinit` (for classes and actors) is your teardown. Prefer structs; reach for a class only when you need `deinit`.
- `#expect(condition)` is an **expression macro**. It sees the source of the expression and captures the values of its subexpressions, so `#expect(cart.total == 30)` reports the actual value of `cart.total`. One macro replaces the whole `XCTAssertEqual`, `XCTAssertTrue`, `XCTAssertNil` family.
- `#require(condition)` does the same but **throws** on failure, ending the test. `try #require(optional)` unwraps an optional or fails.
- Tests run **in parallel by default**, using Swift concurrency on the test process. They also run in no guaranteed order. XCTest by contrast runs tests serially within a process unless you turn on parallel testing, which spreads classes across several simulator clones.

```mermaid
flowchart LR
  M["@Test macro expansion"] --> R["Test record in binary"]
  R --> D["Runner discovers tests at runtime"]
  D --> P["Plan: apply traits, filter by tags"]
  P --> X["Run cases in parallel as tasks"]
  X --> I["Issues and attachments reported to Xcode"]
```

### Traits

Traits attach behaviour and metadata to a test or a suite:

| Trait | Effect |
| --- | --- |
| `.tags(.networking)` | Groups tests across files; filter by tag in the test navigator and test plans |
| `.enabled(if: condition)` / `.disabled("reason")` | Skip conditionally or always, with a recorded reason |
| `.bug("https://...", "Title")` | Links a test to an issue tracker entry |
| `.timeLimit(.minutes(1))` | Fails a test that runs too long (granularity is minutes) |
| `.serialized` | Runs the test cases of a parameterized test, or the tests of a suite, one at a time. It does not make the whole run serial |
| Custom traits conforming to `TestScoping` (Swift 6.1+) | Run code around each test, for example setting a task-local dependency |

Tags are declared as static members: `extension Tag { @Tag static var networking: Self }`.

### Parameterized tests

`@Test(arguments:)` turns one function into many **test cases**, each reported separately, run in parallel and re-runnable on its own:

- One collection: one case per element.
- Two collections: the **Cartesian product** (every combination). Use `zip(a, b)` to pair elements instead.
- Arguments must be `Sendable`. To re-run one specific case from Xcode, the argument should be `Codable` (or conform to `CustomTestArgumentEncodable`) or be `Identifiable` with a stable ID.

### Waiting in Swift Testing: confirmations

`confirmation(_:expectedCount:)` checks that an event happened a number of times **during** the closure you pass it. It does **not** wait after the closure returns. That is deliberate: Swift Testing expects you to `await` asynchronous work inside the closure rather than sleep for a timeout. For callback APIs, wrap the callback in `withCheckedContinuation` first, then `await` it inside the confirmation. Since Swift 6.1, `expectedCount` can also be a range.

### Recent additions

- **Swift 6.2** (Xcode 26): **exit tests**, `await #expect(processExitsWith: .failure) { ... }`, which run code in a child process to test `precondition` and `fatalError` paths. They are supported on macOS, Linux, FreeBSD and Windows, not on iOS devices or simulators, so you use them in packages tested on the Mac. **Attachments**, `Attachment.record(value, named:)`, save `Attachable` values (strings, `Data`, and your own types that are `Encodable` and declare `Attachable`) to the test report.
- **Swift 6.3** (Xcode 26.4): image attachments for `UIImage`, `CGImage` and friends.
- **Swift 6.4** (Xcode 27): **interoperability** between the frameworks. An XCTest assertion called from a Swift Testing test (for example inside a shared helper) is reported as a cross-framework issue instead of being silently ignored, and `#expect`, `#require` and `Issue.record` work inside XCTest tests. A test plan setting chooses how strictly XCTest issues inside Swift Testing are treated: **limited** (warnings; the default for older test plans), **complete** (errors; the default for new Xcode 27 projects), **strict** (a `fatalError`, to help you find XCTest calls to replace) or **none**.

### XCTest compared with Swift Testing

| | XCTest | Swift Testing |
| --- | --- | --- |
| Declaring tests | `XCTestCase` subclass, methods named `test...` | `@Test` on any function; display names allowed |
| Suites | Classes only | Structs (preferred), classes, actors, or none |
| Setup and teardown | `setUp`, `tearDown`, `addTeardownBlock` | `init` and `deinit`, or a `TestScoping` trait |
| Assertions | About 40 `XCTAssert...` functions | `#expect` and `#require` with captured values |
| Stopping on failure | `continueAfterFailure = false`, `XCTUnwrap` | `try #require(...)` |
| Async waiting | `XCTestExpectation`, `fulfillment(of:)` | `await` directly; `confirmation` for event counts |
| Parameterized tests | No (loops inside one test) | `@Test(arguments:)`, one case per argument |
| Parallelism | Serial in-process; optional parallel testing across simulator clones | Parallel in-process by default; `.serialized` to opt out |
| Skipping | `XCTSkip`, `XCTSkipIf` | `.enabled(if:)`, `.disabled`; `Test.cancel` in recent toolchains |
| Known failures | `XCTExpectFailure` | `withKnownIssue` |
| Organisation | Classes and test plans | Suites, tags and test plans |
| UI and performance tests | Yes | No, use XCTest |
| Platforms | Apple; Linux via corelibs | Apple, Linux, Windows, FreeBSD |

## Code examples

### An XCTest class

```swift
import XCTest
@testable import Checkout

final class CartTests: XCTestCase {
    private var cart: Cart!

    override func setUp() async throws {
        cart = Cart(taxRate: 0.1)
    }

    override func tearDown() async throws {
        cart = nil
    }

    func test_total_withTwoItems_includesTax() throws {
        cart.add(Item(name: "Book", price: 20))
        cart.add(Item(name: "Pen", price: 5))

        XCTAssertEqual(cart.total, 27.5, accuracy: 0.001)
    }

    func test_applyCoupon_unknownCode_throws() {
        XCTAssertThrowsError(try cart.apply(coupon: "NOPE")) { error in
            XCTAssertEqual(error as? CouponError, .unknownCode)
        }
    }

    func test_firstItem_afterAdding_isBook() throws {
        cart.add(Item(name: "Book", price: 20))
        let first = try XCTUnwrap(cart.items.first)   // fails cleanly instead of crashing
        XCTAssertEqual(first.name, "Book")
    }
}
```

### The same tests in Swift Testing

```swift
import Testing
@testable import Checkout

@Suite("Cart")
struct CartTests {
    let cart = Cart(taxRate: 0.1)   // a fresh instance for every test

    @Test("Total includes tax")
    func totalIncludesTax() {
        cart.add(Item(name: "Book", price: 20))
        cart.add(Item(name: "Pen", price: 5))
        #expect(abs(cart.total - 27.5) < 0.001)
    }

    @Test("Unknown coupon throws")
    func unknownCouponThrows() {
        #expect(throws: CouponError.unknownCode) {
            try cart.apply(coupon: "NOPE")
        }
    }

    @Test func firstItemIsBook() throws {
        cart.add(Item(name: "Book", price: 20))
        let first = try #require(cart.items.first)   // stops the test if nil
        #expect(first.name == "Book")
    }
}
```

`Cart` is a class here, so `let cart` can still be mutated through its methods. With a struct model you would declare `var cart` and mark the tests `mutating`.

### Parameterized tests, tags and traits

```swift
import Testing
@testable import Checkout

extension Tag {
    @Tag static var pricing: Self
}

@Suite(.tags(.pricing))
struct DiscountTests {
    // One test case per element, each reported and re-runnable separately.
    @Test(arguments: [
        (subtotal: 50.0, expected: 0.0),
        (subtotal: 100.0, expected: 10.0),
        (subtotal: 250.0, expected: 37.5),
    ])
    func tieredDiscount(subtotal: Double, expected: Double) {
        #expect(DiscountPolicy.tiered.discount(for: subtotal) == expected)
    }

    // zip pairs elements; without zip this would run 3 × 3 = 9 cases.
    @Test(arguments: zip(["SAVE10", "SAVE20", "FREESHIP"], [0.10, 0.20, 0.0]))
    func couponRate(code: String, rate: Double) throws {
        let coupon = try #require(Coupon(code: code))
        #expect(coupon.rate == rate)
    }

    @Test(.enabled(if: FeatureFlags.isEnabled(.loyaltyPricing)),
          .timeLimit(.minutes(1)))
    func loyaltyDiscount() async throws {
        let price = try await LoyaltyPricing().price(for: .gold, subtotal: 100)
        #expect(price < 100)
    }
}
```

### Confirmations, known issues and attachments

```swift
import Testing
import Foundation
@testable import Checkout

struct EventTests {
    @Test func checkoutEmitsTwoAnalyticsEvents() async {
        await confirmation("analytics events", expectedCount: 2) { confirm in
            let tracker = AnalyticsTracker { _ in confirm() }
            let flow = CheckoutFlow(tracker: tracker)
            await flow.start()      // emits "checkout_started"
            await flow.complete()   // emits "checkout_completed"
        }   // the count is checked here; it does not wait for later events
    }

    @Test func receiptEncodesAsExpected() throws {
        let receipt = Receipt(id: "R-1", total: 27.5)
        let data = try JSONEncoder().encode(receipt)
        Attachment.record(data, named: "receipt.json")   // Swift 6.2+: saved with the result
        #expect(data.count > 0)
    }

    @Test func legacyRoundingBug() {
        withKnownIssue("Rounding differs for JPY, tracked in PAY-412") {
            #expect(Money(1, currency: "JPY").formatted() == "¥1")
        }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I set a property in one test and read it in the next." Both frameworks create a **new instance** per test. XCTest instance properties are reset; a Swift Testing suite's stored properties are reinitialised. Only `static` state survives, and shared static state is exactly what breaks parallel tests.

> [!TRAP]
> Before Swift 6.4, calling `XCTAssertEqual` inside a `@Test` function did **nothing**: the failure was not reported, so the test passed. Teams migrating helper functions shipped broken tests this way. Swift 6.4's interoperability modes report these as issues; on older toolchains, convert helpers to `Issue.record` or `#expect`.

> [!TRAP]
> "`confirmation` waits like an expectation." It does not. It checks the count when the closure returns. If the event happens later in a callback you did not await, the confirmation fails. `await` the work inside the closure.

> [!WARNING]
> Swift Testing runs tests in parallel inside one process. A static mock, a shared `URLProtocol` handler, a singleton, `UserDefaults.standard` or a file at a fixed path will make tests interfere randomly. Inject dependencies per test, or isolate the suite with `.serialized` as a temporary measure.

> [!TRAP]
> "100% coverage means the code is tested." Coverage only says a line ran. A test with no assertions gives full coverage of the code it calls.

> [!WARNING]
> `wait(for:timeout:)` inside an `async` test can deadlock, and the compiler warns about it or rejects it, because it blocks the thread the awaited work needs. Use `await fulfillment(of:timeout:)`.

## Interview questions

### Q1. What does this XCTest print, and why?

```swift
final class CounterTests: XCTestCase {
    var count = 0
    nonisolated(unsafe) static var staticCount = 0   // needed in Swift 6 mode

    func testA() { count += 1; Self.staticCount += 1; print("A", count, Self.staticCount) }
    func testB() { count += 1; Self.staticCount += 1; print("B", count, Self.staticCount) }
}
```

It prints `A 1 1` then `B 1 2` (XCTest runs methods of a class in alphabetical order by default when not randomised).

XCTest creates a **separate instance of `CounterTests` for each test method**, so `count` starts at 0 in both tests. `staticCount` belongs to the type, so it survives across tests and reaches 2.

The lesson: instance state is safe per test, static state is shared and order-dependent. If the test plan enables random execution order, or parallel testing distributes classes across processes, static state produces different results on different runs. Swift Testing behaves the same way for suite instances (a new one per test), and because it runs tests in parallel by default, shared static state is even more dangerous there.

### Q2. What do `XCTUnwrap` and `continueAfterFailure` solve?

By default an XCTest assertion failure is recorded and the test **keeps running**. That is useful for seeing several failures at once, but dangerous when later lines depend on an earlier condition: if an optional is `nil`, a force unwrap crashes the whole test process. Xcode has to relaunch it to run the remaining tests, and `swift test` simply stops.

`XCTUnwrap(optional)` returns the value or throws a failure, so the test stops cleanly at that line with a clear message. It requires the test method to be `throws`.

`continueAfterFailure = false` (set in `setUp`) makes every assertion failure stop the current test. I use it in UI tests, where continuing after a failed step only produces confusing follow-on failures. In unit tests I prefer targeted stops with `XCTUnwrap` or `throws`.

Swift Testing has the same split: `#expect` records and continues, `#require` throws and stops.

### Q3. How do XCTest expectations work, and how do you test that something does not happen?

An `XCTestExpectation` is a counter with a description. You create it, call `fulfill()` from the asynchronous callback, then wait. In a synchronous test, `wait(for: [exp], timeout: 1)` spins the run loop until it is fulfilled or the timeout expires. In an `async` test, use `await fulfillment(of: [exp], timeout: 1)`; the blocking `wait` is unavailable there because it would block the thread the async work needs.

Options: `expectedFulfillmentCount` for multiple callbacks, `assertForOverFulfill` to fail on extra calls, and `enforceOrder` for sequences.

To test that something does **not** happen, use an **inverted** expectation: `exp.isInverted = true`. The wait fails if it is fulfilled within the timeout. Keep that timeout short, because an inverted expectation always waits for the full duration when the test passes.

For code that is already `async`, skip expectations and `await` the result directly. That is faster and cannot time out spuriously.

### Q4. What is Swift Testing, and how is it different from XCTest under the hood?

Swift Testing is the modern testing library that ships with the Swift 6 toolchain. Tests are functions marked `@Test`, grouped in suites that can be structs, and checked with the `#expect` and `#require` macros.

Under the hood the differences are:

- **Discovery** uses macros that record tests in the binary, not the Objective-C runtime. That allows free functions, structs, actor-isolated tests and the same behaviour on Linux and Windows.
- **Expectations are macros**, so a failure shows the expression and the captured values of its parts, not just "XCTAssertEqual failed".
- **Execution** is built on Swift concurrency: tests run in parallel inside one process by default, as tasks, in no guaranteed order.
- **Traits** carry metadata and behaviour (tags, conditions, time limits, serialisation, custom scoping) instead of subclassing and overriding.
- **Parameterized tests** are first class.

XCTest is still needed for UI tests with `XCUIApplication` and for performance tests with `measure`.

### Q5. When do you use `#expect` and when `#require`?

`#expect(condition)` records an issue if the condition is false and **continues** the test. Use it for the actual checks, so one run shows every failing property.

`try #require(condition)` records an issue and **throws**, ending the test. Use it for preconditions that make the rest of the test meaningless: a response must decode, an array must not be empty, a value must not be `nil`. `try #require(optional)` also unwraps, replacing `XCTUnwrap`.

```swift
@Test func profileLoads() async throws {
    let profile = try #require(await repository.profile(id: "42"))  // stop if nil
    #expect(profile.name == "Ana")      // both checks reported if both fail
    #expect(profile.isVerified)
}
```

Both have throwing variants: `#expect(throws: SomeError.self) { ... }` and `try #require(throws:)`. Since Swift 6.1 both return the error for further checks: `#expect` as an optional, `#require` as a non-optional value.

### Q6. How do setup and teardown work in Swift Testing?

There are no `setUp` and `tearDown` methods. The suite type itself is the setup:

- For each test function, the runner creates a **new instance** of the suite. Its `init` (which can be `async throws`) is setup, and stored properties initialised there are fresh per test.
- For teardown, make the suite a `class` or `actor` and use `deinit`, or a noncopyable struct with `deinit`. `deinit` cannot be `async`, so asynchronous cleanup goes elsewhere.
- For setup that should wrap the test, such as setting a task-local dependency or a temporary directory that must be removed after the test finishes, write a custom trait that conforms to `TestScoping` (Swift 6.1+) and implements `provideScope(for:testCase:performing:)`.

Because suites are usually structs with `let` properties, the common case is simply: build the system under test and its fakes in stored property initialisers, and there is nothing to tear down.

### Q7. Which Swift Testing traits do you use, and what does `.serialized` really do?

- `.tags(...)`: group tests across files and suites (`.networking`, `.slow`, `.critical`) so you can run or skip them in test plans and CI.
- `.enabled(if:)` and `.disabled("reason")`: conditional or permanent skips with a recorded reason, which shows in reports.
- `.bug(...)`: links to the issue tracker.
- `.timeLimit(.minutes(n))`: fails a hung test instead of blocking CI.
- `.serialized`: makes the **cases of that parameterized test**, or the **tests in that suite** (including nested suites), run one after another.

The trap with `.serialized` is thinking it makes the whole run serial. Other suites still run in parallel with it. If two different suites share mutable global state, `.serialized` on one of them does not help; the fix is to stop sharing the state. I treat `.serialized` as a temporary marker on tests that still depend on a shared resource while we refactor them.

### Q8. How do parameterized tests work, and what are their pitfalls?

`@Test(arguments: collection)` runs the function once per element. Each run is a separate **test case**: reported individually, executed in parallel, and re-runnable from Xcode if the argument is encodable or identifiable.

Pitfalls:

- **Two collections create the Cartesian product**. `@Test(arguments: inputs, outputs)` with three of each runs nine cases, pairing every input with every output, which is almost never what you meant for input and expected output. Use `zip(inputs, outputs)` or an array of tuples.
- Arguments must be `Sendable`, because cases run concurrently.
- Too many cases (thousands generated at runtime) slow the run and bloat reports; property-style exploration belongs in a dedicated test.
- Logic in the test that recomputes the expected value with the same algorithm as production tests nothing. Expected values should be literal.

Compared with a `for` loop inside one XCTest method, the big wins are that each failing input is reported as its own case, a thrown error in one input does not stop the others, and you can re-run one failing case.

### Q9. Swift Testing runs tests in parallel. What breaks, and how do you design for it?

Anything shared between tests breaks: singletons, `static var` mocks, a `URLProtocol` stub with a static handler, `UserDefaults.standard`, the Keychain, files at fixed paths, `NotificationCenter.default` observers, global feature flags. Two tests changing the same thing at the same time produce random failures that disappear when you run one test alone.

Design for it:

- **Inject everything** the code under test reads: a `UserDefaults(suiteName: UUID().uuidString)`, a temporary directory per test, a mock client per instance.
- Make stubs **per instance**, not static. For `URLProtocol`, route requests to a handler keyed by an ID in a header or by the session.
- Use **task-local values** (through a `TestScoping` trait) for dependencies that must be ambient.
- Mark tests that need `@MainActor` explicitly; tests isolated to the main actor take turns on it, which is slower, and they can still interleave at every `await`, so shared state is not safe there either.

As a stopgap, `.serialized` on a suite keeps its tests sequential, and you can disable parallelism in the test plan, but both hide the real coupling.

### Q10. How do `confirmation` and `XCTestExpectation` differ?

An `XCTestExpectation` is fulfilled at some point and you **wait** for it with a timeout. The test thread waits, possibly for the whole timeout.

`confirmation` in Swift Testing counts how many times `confirm()` is called **while its closure runs**, and checks the count when the closure returns. It never waits beyond that. The design pushes you to make asynchrony explicit with `await` rather than hoping a callback arrives within an arbitrary time.

For a callback-based API you therefore bridge it first:

```swift
@Test func downloadCallsCompletion() async {
    await confirmation { confirm in
        await withCheckedContinuation { continuation in
            downloader.start { _ in
                confirm()
                continuation.resume()
            }
        }
    }
}
```

`expectedCount: 0` asserts something never happens during the closure, which replaces an inverted expectation without any timeout.

### Q11. What are exit tests and attachments?

**Exit tests** (Swift 6.2) let you test code paths that terminate the process, such as `precondition`, `fatalError` or a deliberate `exit`. `await #expect(processExitsWith: .failure) { ... }` runs the closure in a **child process** and checks how it exited, so a crash does not take down the test run. Because they spawn processes, they are available on macOS, Linux, FreeBSD and Windows, not on iOS. In an iOS codebase you use them for logic in Swift packages that you test on the Mac.

**Attachments** (Swift 6.2) save extra data with a test result: `Attachment.record(value, named:)` for any `Attachable` value, such as a string, `Data`, or an `Encodable` model that you also declare `Attachable` (saved as JSON by default). Swift 6.3 added image attachments. They appear in Xcode's test report and in the result bundle on CI, which makes a failing test far easier to diagnose: attach the server response that failed to decode, or the rendered image that did not match.

### Q12. How would you migrate a large XCTest suite to Swift Testing?

Incrementally, never as a big-bang rewrite:

1. **Both frameworks coexist** in the same target and even the same file. New tests are written in Swift Testing from day one.
2. **Keep in XCTest** what must stay there: UI tests, performance tests with `measure`, and tests relying on XCTest-only APIs.
3. **Migrate shared helpers first**, because helpers that call `XCTAssert` silently did nothing inside `@Test` functions before Swift 6.4. Convert them to `Issue.record(..., sourceLocation:)` or `#expect` with a `sourceLocation` parameter.
4. **Use Swift 6.4 interoperability** (Xcode 27): set the test plan to **complete** mode so XCTest assertions inside Swift Testing tests are errors, and briefly to **strict** to find every remaining XCTest call. Packages get complete mode with `swift-tools-version: 6.4`.
5. **Convert file by file** when you touch them, replacing loops with parameterized tests and `setUp` with `init`.
6. **Watch for parallelism bugs**: tests that passed serially in XCTest may fail in parallel because they shared static state. Fix the coupling; use `.serialized` only as a temporary marker.

> [!SENIOR]
> Set the rule in one sentence the team can follow: "new tests use Swift Testing; touch an XCTest file, migrate it in the same pull request if it takes under 30 minutes." Then track the remaining XCTest count on a dashboard. Migration happens as a side effect of normal work.

### Q13. What makes a good unit test, and how do you name it?

A good unit test is **fast** (milliseconds), **isolated** (no network, disk, clock or shared state unless injected), **repeatable** (same result every run, any order, in parallel), **self-validating** (passes or fails without reading logs) and tests **one behaviour** through the public API.

Structure it as **Arrange, Act, Assert** (or Given, When, Then), with one clear act. Assert on outcomes the user or caller cares about (returned values, published state, calls made to collaborators), not on private implementation details, so refactoring does not break tests.

Naming should read as a specification. In XCTest, a common convention is `test_subject_condition_expectedResult`, for example `test_login_withExpiredToken_showsReauthPrompt`. In Swift Testing, use a display name: `@Test("Expired token shows re-authentication prompt")`. When it fails in CI, the name alone should tell you what broke.

Red flags: tests with no assertions, tests that sleep, tests that need to run in a specific order, and tests that duplicate the production algorithm to compute the expected value.

### Q14. How do you use code coverage, and what are its limits?

Enable coverage in the scheme's test action or test plan, choosing which targets to gather for, and read it in the report navigator or with `xcrun xccov view --report` on the result bundle. On CI, export it to your coverage service.

What it is good for: **finding untested code**, especially critical paths like payment calculations or token refresh that have no tests at all, and spotting dead code.

Limits:

- Coverage measures **execution, not verification**. A test that calls a function and asserts nothing covers it fully.
- It does not tell you whether edge cases (empty input, errors, concurrency) are tested.
- Chasing a global percentage pushes people to test trivial getters and view code, while complex logic stays thinly tested.

I prefer per-module targets: high for the domain and data layers, lower for UI glue that is covered by snapshot and UI tests, and a rule that coverage must not **decrease** on changed files in a pull request. Mutation testing, where available, is a better measure of test strength than line coverage.

### Q15. What are test plans and how do you organise tests in a large project?

A **test plan** (`.xctestplan`, a JSON file) describes what to run and how, separately from the scheme:

- Which test targets, and which tests or tags to include or skip.
- **Configurations**: the same tests run under different settings, such as another language and region, Address Sanitizer or Thread Sanitizer, environment variables, or launch arguments.
- Execution options: random ordering, parallelisation, timeouts, and repetition modes (run N times, until failure, retry on failure).
- Code coverage settings and, from Xcode 27, the Swift Testing and XCTest interoperability mode.

For a large app, I would define several plans: **Unit** (all module test targets, parallel, fast, every pull request), **Snapshot**, **UI-Smoke** (a few critical flows on every pull request), **UI-Full** and **Performance** (nightly on devices), and a **Sanitizers** configuration run nightly with Thread Sanitizer. Tags like `.slow` and `.network` let you keep a pull request run under ten minutes without deleting anything.

> [!SENIOR]
> Put tests next to the code they test: one test target per feature module, so a change to the Payments module runs Payments tests first and CI can select test targets by changed modules. That scales far better than one giant `AppTests` target that every engineer edits.

## Problem solving

### Problem 1: Test a password validator with parameterized tests

A `PasswordValidator` returns the list of rules a password breaks: at least 8 characters, one digit, one uppercase letter, no spaces. Write a compact Swift Testing suite that covers valid passwords, each rule on its own, and a password breaking several rules.

#### Solution

```swift
import Testing

enum PasswordRule: Equatable, Sendable {
    case tooShort, missingDigit, missingUppercase, containsSpace
}

struct PasswordValidator {
    func violations(in password: String) -> [PasswordRule] {
        var result: [PasswordRule] = []
        if password.count < 8 { result.append(.tooShort) }
        if !password.contains(where: \.isNumber) { result.append(.missingDigit) }
        if !password.contains(where: \.isUppercase) { result.append(.missingUppercase) }
        if password.contains(" ") { result.append(.containsSpace) }
        return result
    }
}

@Suite("Password validation")
struct PasswordValidatorTests {
    let validator = PasswordValidator()

    @Test("Valid passwords have no violations",
          arguments: ["Secret123", "ABCdefg9", "Zz12345678"])
    func valid(password: String) {
        #expect(validator.violations(in: password).isEmpty)
    }

    @Test("Each rule is detected on its own", arguments: [
        ("Ab1", PasswordRule.tooShort),
        ("Abcdefgh", .missingDigit),
        ("abcdefg1", .missingUppercase),
        ("Abc defg1", .containsSpace),
    ])
    func singleRule(password: String, rule: PasswordRule) {
        #expect(validator.violations(in: password) == [rule])
    }

    @Test("Several rules are reported in a stable order")
    func multipleRules() {
        #expect(validator.violations(in: "a b") ==
                [.tooShort, .missingDigit, .missingUppercase, .containsSpace])
    }
}
```

Each valid password and each rule is its own test case, so a regression in one rule shows exactly which input failed. The expected values are literals, not recomputed. The tuple array pairs inputs with expectations, avoiding the Cartesian product.

### Problem 2: A scoping trait that injects a dependency per test

Your code reads the current date through a task-local `Environment.now`. Write a trait so that tests can declare `@Test(.fixedDate(...))` and run with that date, safely in parallel.

#### Solution

```swift
import Testing
import Foundation

enum Environment {
    @TaskLocal static var now: @Sendable () -> Date = { Date() }
}

struct FixedDateTrait: TestTrait, SuiteTrait, TestScoping {
    let date: Date

    func provideScope(
        for test: Test,
        testCase: Test.Case?,
        performing function: @concurrent @Sendable () async throws -> Void
    ) async throws {
        // Task-local: visible to this test and its child tasks only,
        // so parallel tests with different dates do not interfere.
        try await Environment.$now.withValue({ [date] in date }) {
            try await function()
        }
    }
}

extension Trait where Self == FixedDateTrait {
    static func fixedDate(_ iso8601: String) -> Self {
        FixedDateTrait(date: ISO8601DateFormatter().date(from: iso8601)!)
    }
}

struct Greeting {
    func text() -> String {
        let hour = Calendar(identifier: .gregorian).dateComponents(
            in: TimeZone(identifier: "UTC")!, from: Environment.now()
        ).hour ?? 0
        return hour < 12 ? "Good morning" : "Good afternoon"
    }
}

struct GreetingTests {
    @Test(.fixedDate("2026-12-19T08:00:00Z"))
    func morning() { #expect(Greeting().text() == "Good morning") }

    @Test(.fixedDate("2026-12-19T15:00:00Z"))
    func afternoon() { #expect(Greeting().text() == "Good afternoon") }
}
```

`TestScoping` (Swift 6.1+) runs code around each test. Its `function` parameter is `@concurrent` (you can write that since Swift 6.2). Without the word, the trait doesn't conform in a target with approachable concurrency, which new Xcode projects turn on. A task-local value is the right carrier because it is scoped to the test's task tree, unlike a static variable, which parallel tests would overwrite. The same pattern works for a locale, a feature flag set or an in-memory database. Note that task-locals do not flow into work started on other threads outside structured concurrency, such as a `DispatchQueue` callback.

## Recap

- XCTest discovers `test...` methods through the Objective-C runtime and creates a new `XCTestCase` instance per test; static state is shared.
- XCTest async: mark tests `async throws` and `await`; for callbacks use expectations and `await fulfillment(of:)`, never blocking `wait` in async tests. Inverted expectations test that something does not happen.
- Swift Testing uses macros: `@Test`, suites as structs with `init`/`deinit`, `#expect` (continue) and `#require` (stop and unwrap) with captured values.
- Swift Testing runs in parallel and in any order by default; `.serialized` only serialises one suite or parameterized test.
- Traits: tags, enabled and disabled, bug, time limit, serialized, and custom `TestScoping` traits. Parameterized tests run per case; use `zip` to avoid Cartesian products.
- `confirmation` checks counts during its closure; it does not wait. Exit tests (6.2, not on iOS), attachments (6.2, images 6.3).
- Migrate incrementally: both frameworks coexist; Swift 6.4 interop modes (limited, complete, strict, none) catch XCTest assertions inside Swift Testing.
- Good tests are fast, isolated, repeatable and test behaviour through the public API; coverage finds gaps but does not prove quality; test plans organise configurations, tags and repetition.
