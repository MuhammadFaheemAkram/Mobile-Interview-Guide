---
title: UI, Snapshot & Performance Tests
summary: How XCUITest drives your app, writing stable UI tests with identifiers, page objects and stubbed launches, snapshot testing across devices and traits, performance tests with baselines, and a test strategy and CI setup for a whole team.
level: senior
tags: [ios, testing, xcuitest, snapshot-testing, performance-tests, ci, test-strategy]
checked: 2026-12-23
---

## Overview

Unit tests prove that logic is correct. They do not prove that the login button is visible on the smallest iPhone, that the layout survives the largest Dynamic Type size, that checkout still works end to end, or that a refactor did not make the feed scroll worse. Three kinds of tests cover that gap:

- **UI tests** (XCUITest): drive the real app like a user, through the accessibility layer.
- **Snapshot tests**: render a view in a known state and compare it with a reference image or text.
- **Performance tests**: measure time, memory, launch or hitches against a baseline.

Each is slower and more fragile than a unit test, so the senior questions are about **judgement**: what deserves a UI test, how to keep them deterministic, how to run them in CI without blocking every pull request, and what to do with tests that fail one run in fifty.

## How it works under the hood

### How XCUITest drives the app

A UI test target builds a separate **test runner app**. When a test calls `XCUIApplication().launch()`, the runner launches your app as a **separate process** and talks to it through the system's testing and accessibility services:

```mermaid
sequenceDiagram
  participant Test as "Test runner process"
  participant XCT as "XCTest automation"
  participant App as "App under test"
  Test->>XCT: "app.buttons login.submit .tap"
  XCT->>App: "wait until app is idle"
  XCT->>App: "snapshot accessibility hierarchy"
  App-->>XCT: "elements with identifiers, frames, traits"
  XCT->>XCT: "resolve query to one element"
  XCT->>App: "synthesise touch at element frame"
  App-->>Test: "UI updates, next query resolves again"
```

Consequences:

- UI tests are **black box**. You cannot `@testable import` the app or reach its objects. To control state you pass **launch arguments** and **launch environment**, which the app reads at startup.
- Elements are found through the **accessibility hierarchy**, so what XCUITest sees is what VoiceOver sees: labels, values, traits, frames and `accessibilityIdentifier`.
- **Queries are lazy**. `app.buttons["login.submit"]` is a description, not an element. It is resolved against a fresh snapshot each time you use it, so it always reflects the current screen. The cost is that every resolution takes a round trip.
- Before each action, XCTest **waits for the app to become idle**: the main run loop quiet and animations finished. A `UIView.animate` with `.repeat` never finishes, so every action waits until a timeout (two minutes per tap on iOS 26 and 27), which is a common cause of very slow UI tests. Repeating layer animations, `UIActivityIndicatorView` and SwiftUI's `repeatForever` don't hold it up.

### Finding elements

| API | Behaviour |
| --- | --- |
| `app.buttons["id"]` | Matches by identifier, label, title or value; identifiers are the stable choice |
| `app.descendants(matching: .any)["id"]` | Any element type; slower because it searches everything |
| `.firstMatch` | Stops at the first match instead of checking uniqueness; faster on large screens |
| `.element(boundBy: n)` | The n-th match; fragile if order changes |
| `.matching(NSPredicate(...))` | Predicate queries, for example `label BEGINSWITH 'Order'` |
| `.exists`, `.isHittable`, `.label`, `.value` | State checks; `isHittable` also requires the element to be on screen and not covered |

Use **accessibility identifiers** for tests. Labels are user-facing, localised and should be written for VoiceOver users; identifiers are invisible to users and stable across languages. In UIKit set `accessibilityIdentifier`; in SwiftUI use `.accessibilityIdentifier("feed.row.\(id)")`. A naming convention such as `screen.element` keeps them unique and searchable.

### Waiting correctly

XCTest waits for idle before actions, but not for your data to arrive. For asynchronous UI changes, wait for a **condition**, never a fixed time:

- `element.waitForExistence(timeout: 5)` returns a Bool.
- `element.waitForNonExistence(timeout: 5)` (Xcode 16+) for spinners and dismissed sheets.
- `element.wait(for: \.isHittable, toEqual: true, timeout: 5)` (Xcode 16+) for any key path.
- `XCTNSPredicateExpectation` with `XCTWaiter` for complex conditions.

Timeouts are upper bounds: on success, the wait returns as soon as the condition holds, so a generous timeout costs nothing on a fast run and saves the slow one.

### Controlling the app: launch arguments and environment

The app under test must start in a known state with no real network. The usual design:

1. The test sets `app.launchArguments` (for example `-uiTesting`, `-resetState`) and `app.launchEnvironment` (for example `UITEST_SCENARIO=emptyFeed`).
2. The app's **composition root** reads `ProcessInfo.processInfo` at startup and, only in debug or internal builds, swaps real dependencies for test ones: an in-memory store, a stubbed HTTP client returning fixtures for the scenario, disabled animations, fixed date and locale.
3. Each test launches a fresh app with its own scenario, so tests are independent and can run in parallel.

Launch arguments of the form `-key value` also land in the `UserDefaults` argument domain, so `-AppleLanguages (de)` and `-AppleLocale de_DE` set language and region for that launch.

The alternative is a **local mock server** (the app points at `localhost` in UI test mode). It exercises the real networking stack, but needs a process on the CI machine and careful port handling for parallel runs.

### Flakiness causes

UI tests fail intermittently for a short list of reasons:

| Cause | Fix |
| --- | --- |
| Real network or backend data | Stub every request; fixtures per scenario |
| Fixed sleeps | Wait for conditions |
| Animations and transitions | Disable in UI test mode (`UIView.setAnimationsEnabled(false)`, SwiftUI `Transaction` with animations disabled) |
| System alerts (permissions, notifications) | Pre-grant with `xcrun simctl privacy` (photos, location, contacts and similar, but not notifications), or handle with `addUIInterruptionMonitor`, or tap through `XCUIApplication(bundleIdentifier: "com.apple.springboard")` |
| State leaking between tests (Keychain, defaults, files) | `-resetState` argument that clears everything at launch |
| Element off screen or covered | Scroll to it, check `isHittable`, dismiss the keyboard |
| Ambiguous queries | Unique identifiers |
| Locale, time zone, keyboard differences on CI | Set them explicitly with launch arguments |
| Simulator under load in parallel runs | Fewer workers, more generous timeouts, pre-booted clean simulators |

### Snapshot testing

A snapshot test renders a view in a known state and compares the result with a **reference** stored in the repository. The first run **records** the reference (and fails, to tell you that it recorded); later runs fail if the output differs. The widely used library is the open-source **swift-snapshot-testing**:

- **Strategies** decide what is captured: `.image` (a rendered PNG), `.recursiveDescription` (the UIKit view hierarchy as text), `.dump` (a textual dump of any value), `.json` for encodable values. Text snapshots are fast and diffable; images catch visual regressions.
- `assertSnapshot(of: view, as: .image(on: .iPhone13))` renders a view controller with a device configuration (size, safe areas, traits). For SwiftUI views, `.image(layout: .device(config: .iPhone13))` or a fixed size.
- **Traits**: pass a `UITraitCollection` for dark mode, Dynamic Type sizes and layout direction, so one test can cover a matrix.
- **Recording mode**: `withSnapshotTesting(record: .missing) { ... }` records only missing references; `.all` re-records everything; `.failed` re-records failures (review the diff before committing); `.never` for CI. With Swift Testing, a suite trait such as `.snapshots(record: .missing)` sets it for a suite.
- **Precision**: `precision` is the fraction of pixels that must match exactly; `perceptualPrecision` compares colours perceptually (a per-pixel colour difference threshold), which tolerates the tiny anti-aliasing and GPU differences between machines without hiding real changes. A value around 0.98 is a common starting point.

Image snapshots depend on the **rendering environment**: simulator model, OS version, scale, fonts. A reference recorded on iOS 26 may differ from one rendered on iOS 27 even if your code did not change. Pin the simulator model and OS for snapshot runs in CI, and re-record deliberately when upgrading.

### SwiftUI previews as a testing aid

Previews are not tests, because nothing asserts. But they are the fastest feedback loop for visual states, and with a little discipline they feed real tests:

- `#Preview` (Xcode 15+) with preview data for each state: loading, empty, error, long text, many items. `@Previewable` (Xcode 16+) lets a preview hold `@State`.
- Preview traits for layout (`.sizeThatFitsLayout`, orientation), and `PreviewModifier` (iOS 18+) to share expensive environment setup such as an in-memory `ModelContainer` across previews.
- The same **view state fixtures** used in previews are used in snapshot tests, so every state you design is also a regression test. Some open-source tools generate snapshot tests directly from previews.
- Previews that need the network or real persistence are a design smell; they mean the view is not driven by injectable state.

### Performance tests in XCTest

`measure` runs a block several times and reports statistics. Since Xcode 11 you choose metrics:

| Metric | Measures |
| --- | --- |
| `XCTClockMetric` | Wall-clock time (the default) |
| `XCTCPUMetric` | CPU time, cycles and instructions retired |
| `XCTMemoryMetric` | Physical memory change and peak |
| `XCTStorageMetric` | Bytes written to disk |
| `XCTApplicationLaunchMetric` | App launch duration; `waitUntilResponsive: true` measures until the app accepts input |
| `XCTOSSignpostMetric` | Duration of signpost intervals: your own, or built-ins such as `scrollingAndDecelerationMetric` and `navigationTransitionMetric` (`scrollDecelerationMetric` is deprecated) |
| `XCTHitchMetric` (iOS 26+) | Hitches in an app driven by a UI test |

A performance test only **fails** when it has a **baseline**: a reference average and an allowed deviation from it (10% by default), stored per device model in the project's shared data. Without a baseline, `measure` just reports numbers. Set baselines on the dedicated device that runs the tests, never on a laptop.

`XCTMeasureOptions` controls iterations, and `invocationOptions: [.manuallyStart, .manuallyStop]` with `startMeasuring()` and `stopMeasuring()` excludes setup from the measured region.

## Code examples

### App side: a composition root that understands UI test launches

```swift
import SwiftUI

enum LaunchConfiguration {
    static let isUITesting = ProcessInfo.processInfo.arguments.contains("-uiTesting")
    static var scenario: String? { ProcessInfo.processInfo.environment["UITEST_SCENARIO"] }
}

@main
struct ShopApp: App {
    private let dependencies: AppDependencies

    init() {
        #if DEBUG
        if LaunchConfiguration.isUITesting {
            UIView.setAnimationsEnabled(false)
            if ProcessInfo.processInfo.arguments.contains("-resetState") {
                AppDependencies.resetPersistentState()
            }
            dependencies = .uiTesting(scenario: LaunchConfiguration.scenario ?? "default")
            return
        }
        #endif
        dependencies = .live
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(dependencies)
                .transaction {
                    if LaunchConfiguration.isUITesting {
                        $0.animation = nil             // explicit withAnimation
                        $0.disablesAnimations = true   // implicit .animation(_:value:)
                    }
                }
        }
    }
}
```

`AppDependencies.uiTesting(scenario:)` returns an HTTP client that serves bundled JSON fixtures for the scenario and an in-memory store. The `#if DEBUG` guard keeps test hooks out of App Store builds.

### Test side: page objects

```swift
import XCTest

@MainActor   // XCUIElement APIs are main-actor isolated
struct LoginScreen {
    let app: XCUIApplication

    var email: XCUIElement { app.textFields["login.email"] }
    var password: XCUIElement { app.secureTextFields["login.password"] }
    var submit: XCUIElement { app.buttons["login.submit"] }
    var errorBanner: XCUIElement { app.staticTexts["login.error"] }

    @discardableResult
    func logIn(email: String, password: String) -> HomeScreen {
        self.email.tap()
        self.email.typeText(email)
        self.password.tap()
        self.password.typeText(password)
        submit.tap()
        return HomeScreen(app: app)
    }
}

@MainActor
struct HomeScreen {
    let app: XCUIApplication
    var greeting: XCUIElement { app.staticTexts["home.greeting"] }

    func waitUntilVisible(file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(greeting.waitForExistence(timeout: 5),
                      "Home screen did not appear", file: file, line: line)
    }
}

final class LoginUITests: XCTestCase {
    @MainActor
    private func launchApp(scenario: String) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-resetState",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launchEnvironment["UITEST_SCENARIO"] = scenario
        app.launch()
        return app
    }

    @MainActor
    func test_validCredentials_showHome() {
        let app = launchApp(scenario: "loginSuccess")

        LoginScreen(app: app)
            .logIn(email: "ana@example.com", password: "correct-horse")
            .waitUntilVisible()
    }

    @MainActor
    func test_wrongPassword_showsError() {
        let app = launchApp(scenario: "loginWrongPassword")

        let login = LoginScreen(app: app)
        login.logIn(email: "ana@example.com", password: "wrong")
        XCTAssertTrue(login.errorBanner.waitForExistence(timeout: 5))
        XCTAssertTrue(login.submit.isHittable)   // still on the login screen
    }
}
```

Tests read as user stories; identifiers and queries live in one place per screen. When the login screen changes, only `LoginScreen` changes.

### Snapshot tests across a trait matrix

```swift
import SnapshotTesting
import SwiftUI
import Testing
@testable import Shop

@MainActor
@Suite(.snapshots(record: .missing))
struct ProductCardSnapshotTests {
    static let configurations: [(name: String, traits: UITraitCollection)] = [
        ("light", UITraitCollection(userInterfaceStyle: .light)),
        ("dark", UITraitCollection(userInterfaceStyle: .dark)),
        ("ax-xxxl", UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)),
        ("rtl", UITraitCollection(layoutDirection: .rightToLeft)),
    ]

    @Test(arguments: ["regular", "longTitle", "outOfStock"])
    func productCard(state: String) {
        let view = ProductCard(product: .fixture(state))   // same fixtures as #Preview
            .frame(width: 375)
        for config in Self.configurations {
            assertSnapshot(
                of: UIHostingController(rootView: view),
                as: .image(on: .iPhone13, perceptualPrecision: 0.98, traits: config.traits),
                named: "\(state)-\(config.name)"
            )
        }
    }
}
```

Three states times four configurations gives twelve references, each named so a failing diff is obvious in review. References live in a `__Snapshots__` folder next to the test file.

### Performance tests: logic, launch and scrolling

```swift
import XCTest

final class PerformanceTests: XCTestCase {
    // Unit-level: measure only the sort, not the fixture setup.
    func test_sortLargeCatalog() {
        let products = Catalog.fixture(count: 50_000)
        let options = XCTMeasureOptions()
        options.invocationOptions = [.manuallyStart, .manuallyStop]

        measure(metrics: [XCTClockMetric(), XCTCPUMetric()], options: options) {
            var copy = products
            startMeasuring()
            copy.sort(by: Catalog.relevance)
            stopMeasuring()
        }
    }

    // UI-level: launch of a terminated app until the app responds to input.
    @MainActor
    func test_launchTime() {
        measure(metrics: [XCTApplicationLaunchMetric(waitUntilResponsive: true)]) {
            XCUIApplication().launch()
        }
    }

    // UI-level: scrolling the feed, using built-in scroll signposts.
    @MainActor
    func test_feedScrolling() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting"]
        app.launchEnvironment["UITEST_SCENARIO"] = "longFeed"
        app.launch()
        let feed = app.collectionViews["feed.list"]

        let options = XCTMeasureOptions()
        options.invocationOptions = [.manuallyStop]
        measure(metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric], options: options) {
            feed.swipeUp(velocity: .fast)
            stopMeasuring()
            feed.swipeDown(velocity: .fast)   // reset position, not measured
        }
    }
}
```

The launch and scroll tests run in a UI test target. Results become meaningful once baselines are set for the CI device model.

### Running tests in CI

```bash
# 1. Build once.
xcodebuild build-for-testing \
  -workspace Shop.xcworkspace -scheme Shop \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=latest' \
  -derivedDataPath build

# 2. Unit tests on every pull request: parallel, fast, retry once to surface flakes.
xcodebuild test-without-building \
  -xctestrun build/Build/Products/Shop_Unit_iphonesimulator.xctestrun \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=latest' \
  -parallel-testing-enabled YES -parallel-testing-worker-count 4 \
  -retry-tests-on-failure -test-iterations 2 \
  -resultBundlePath results/unit.xcresult

# 3. UI tests sharded across machines: each shard runs a subset of classes.
xcodebuild test-without-building \
  -xctestrun build/Build/Products/Shop_UISmoke_iphonesimulator.xctestrun \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=latest' \
  -only-testing:ShopUITests/LoginUITests \
  -only-testing:ShopUITests/CheckoutUITests \
  -resultBundlePath results/ui-shard-1.xcresult

# 4. Extract results for the CI dashboard.
xcrun xcresulttool get test-results summary --path results/unit.xcresult
```

The `.xctestrun` file name includes the test plan name when the scheme uses test plans (the real name also carries the SDK version and architecture, so CI scripts usually glob for it), so each plan (Unit, UISmoke, Snapshots) can be run independently from one build.

## Pitfalls and interview traps

> [!TRAP]
> "Use `sleep(2)` until the screen loads." Fixed sleeps are both slow and flaky. Wait for a condition with `waitForExistence`, `waitForNonExistence` or `wait(for:toEqual:timeout:)`; on success they return immediately.

> [!TRAP]
> "Find the button by its label." Labels are localised and should change when copy changes. Tests should use accessibility identifiers, which users never see.

> [!WARNING]
> A skeleton shimmer built with `UIView.animate` and `.repeat` keeps the app from ever becoming idle, so every XCUITest action waits for the idle timeout. Disable such animations in UI test mode with `UIView.setAnimationsEnabled(false)`.

> [!TRAP]
> "Snapshot tests failed on CI but pass on my Mac, so CI is broken." Image snapshots depend on the simulator model, OS version and rendering stack. Record and verify on the same pinned configuration, use perceptual precision for tiny rendering noise, and treat OS upgrades as a deliberate re-record.

> [!TRAP]
> "Our performance tests never fail, so performance is fine." `measure` without a baseline only reports numbers. Set baselines for the device model that runs the tests, and run them on dedicated hardware, not shared simulators.

> [!WARNING]
> Automatic retries without tracking turn flaky tests into invisible ones. Every test that passed only on retry should be reported, counted and owned, or the suite slowly loses its value.

## Interview questions

### Q1. How does XCUITest work, and why can't a UI test call into the app's code?

A UI test target builds a separate test runner app. `XCUIApplication().launch()` starts your app in **its own process**; the runner drives it through the system's automation and accessibility services. A query like `app.buttons["login.submit"]` is resolved against a snapshot of the app's **accessibility hierarchy**, and a tap is synthesised as a real touch at that element's frame. Before each action, XCTest waits for the app to be idle.

Because the app is a different process, the test cannot `@testable import` it, read its objects or call its functions. That is by design: UI tests are black-box tests of what a user can see and do. To control the app you pass **launch arguments and environment variables**, which the app reads at startup to select stubbed dependencies, a scenario, a locale and a clean state.

This also explains why UI tests depend on good accessibility: an element without a label, identifier or correct trait is hard for both VoiceOver users and tests to find.

### Q2. Why use accessibility identifiers instead of labels?

An **accessibility label** is what VoiceOver reads to users. It is localised, should describe the element for a person, and changes whenever product copy changes. Tests that match labels break on every copy edit and cannot run in other languages without separate expectations.

An **accessibility identifier** exists for automation. Users never see or hear it, it is not localised, and it only changes when engineers change it. Tests that match identifiers are stable across languages, copy changes and A/B text variants.

Use a convention such as `screen.element` (`checkout.payButton`) or `screen.list.row.<id>` for dynamic rows, and keep them in one place per screen (a page object, or a shared enum used by both app and tests). Do not abuse labels to make tests pass, because that degrades the VoiceOver experience.

### Q3. How do XCUITest queries resolve, and what makes them slow or ambiguous?

Queries are **lazy descriptions**. `app.cells.containing(.staticText, identifier: "Order 42")` describes how to find an element; it is resolved when you access a property or perform an action, against a fresh accessibility snapshot. That is why the same `XCUIElement` variable works after the screen changes.

Each resolution is a round trip to the app, and broad queries are expensive: `descendants(matching: .any)` walks the whole tree. When a query matches more than one element and you perform an action, the test fails with an ambiguity error, unless you use `firstMatch`, which also stops searching early and is faster.

Practical rules: query by unique identifiers, scope queries to a container (`app.tables["orders.list"].cells[...]`) when screens are large, use `firstMatch` where uniqueness is not the point, and avoid `element(boundBy:)` for anything whose order can change.

### Q4. How do you wait correctly in UI tests, and what does XCTest wait for automatically?

Automatically, before each action and many queries, XCTest waits for the app to be **idle**: its main run loop quiet and animations completed. It does **not** know about your network calls or background work; when a response arrives later and updates the UI, the test must wait for that state.

Wait for **conditions**, not time:

- `waitForExistence(timeout:)` for an element to appear.
- `waitForNonExistence(timeout:)` (Xcode 16+) for spinners or dismissed sheets.
- `wait(for: \.isHittable, toEqual: true, timeout:)` (Xcode 16+) for any key path, such as a button becoming enabled.
- `XCTNSPredicateExpectation` for compound conditions.

A wait returns as soon as the condition holds, so generous timeouts cost nothing on fast runs. `sleep(2)` always costs two seconds and still fails when CI needs three. If waits regularly approach their timeouts, the real fix is in the app: stubbed responses that return immediately, and no endless `UIView` animations in test mode.

### Q5. How do you make the app start in a known state for UI tests?

Through a **test-aware composition root**, enabled by launch arguments:

1. The test sets `launchArguments` such as `-uiTesting` and `-resetState`, plus `launchEnvironment["UITEST_SCENARIO"] = "emptyCart"`, and pins language and region with `-AppleLanguages (en)` and `-AppleLocale en_US`.
2. At startup the app, only in debug or internal builds, swaps dependencies: an HTTP client serving bundled fixtures for the scenario (or an in-process `URLProtocol` stub), an in-memory database, a fixed clock, disabled animations, and onboarding and permission prompts skipped.
3. `-resetState` clears `UserDefaults`, Keychain items and files written by previous runs, so tests do not depend on order.

Each test launches a fresh process with its own scenario, which allows parallel runs. A local mock server is the alternative when you want the real networking stack, at the cost of running a server in CI. Either way, UI tests must never depend on a shared staging backend, because its data changes under you.

### Q6. What makes UI tests flaky, and how do you fix it?

The usual causes, roughly in order of frequency:

1. **Real network or shared backend data**: stub every request.
2. **Timing**: fixed sleeps, or no wait for asynchronous updates. Wait for conditions.
3. **Animations**: transitions that are still running when the next action happens, or endless `UIView` animations that stop the app from becoming idle. Disable them in test mode.
4. **System alerts**: permission and notification prompts covering the UI. Pre-grant what `xcrun simctl privacy` supports (not notifications), handle with `addUIInterruptionMonitor`, or tap through the springboard application.
5. **Leaked state**: Keychain, defaults or files from a previous test. Reset at launch.
6. **Hit-testing**: the element exists but is off screen, behind the keyboard or covered. Scroll to it and check `isHittable`.
7. **Environment**: locale, time zone, hardware keyboard settings or simulator load differing on CI. Set them explicitly and limit parallel workers.

The process matters as much: record videos and screenshots on failure (the result bundle includes them), track flake rates per test, and quarantine with an owner rather than retrying forever.

### Q7. What is the page object pattern, and why use it?

A **page object** (or screen object) wraps one screen of the app in a type that exposes its elements and user-level actions: `LoginScreen.logIn(email:password:)` returns a `HomeScreen`. Tests then read as user journeys and contain no queries:

```swift
LoginScreen(app: app)
    .logIn(email: "ana@example.com", password: "secret")
    .openOrders()
    .assertOrderVisible(id: "42")
```

Benefits:

- **One place to change** when a screen changes: identifiers and queries are not duplicated across fifty tests.
- **Readable tests** that product and QA engineers can review.
- **Reusable waits and assertions** with the right timeouts, written once.

Keep page objects thin: they describe the screen and its actions, while the test decides what to assert. The **robot pattern** is a close variant with fluent, chained actions and assertions. Either way, the key is separating "what the user does" from "how the UI is queried".

### Q8. What is snapshot testing, and when is it worth it?

A snapshot test renders a view in a fixed state and compares the output with a stored reference. The first run records the reference; later runs fail on any difference beyond the tolerance, and the failure includes the reference, the new image and a diff.

It is worth it for:

- **Design system components** in all their variants, where visual regressions are easy to introduce and hard to catch in review.
- **Key screens in their main states** (loading, empty, error, full), across dark mode, large Dynamic Type and right-to-left.
- **Refactors** of layout code, for example moving a screen from UIKit to SwiftUI, where "looks identical" is the requirement.

Limits: snapshots do not test behaviour or interaction; image references depend on the rendering environment; and a team that re-records failures without looking at the diff turns them into noise. Text strategies (view hierarchy descriptions, dumps of view models) are cheaper and more stable for non-visual regressions.

### Q9. How do you choose the device and trait matrix, and how do you handle recording?

Cover the combinations most likely to break layout, not every possible combination:

- **Sizes**: the smallest supported iPhone and a large one; iPad if supported.
- **Appearance**: light and dark.
- **Dynamic Type**: default and one of the largest accessibility sizes.
- **Layout direction**: right-to-left if you ship RTL languages.
- **Content**: long localised strings (German, or a pseudo-language that doubles length).

That is a handful of configurations per screen, each named in the reference file. Explode the matrix only for core components.

Recording rules: record on the same pinned simulator model and OS that CI uses; commit references with the code change that caused them, so reviewers see the visual diff in the pull request; use `.missing` locally so new tests record automatically, `.never` on CI so missing references fail; and re-record everything deliberately in a separate pull request when you upgrade Xcode or the simulator OS.

### Q10. What are `precision` and `perceptualPrecision`, and where do you store snapshots?

`precision` is the fraction of pixels that must match **exactly**. At 1.0, one different pixel fails the test; at 0.99, up to 1% may differ. It is crude: it cannot tell a slightly different anti-aliased edge from a missing icon.

`perceptualPrecision` compares colours **perceptually** for each pixel, so tiny differences invisible to the eye (sub-pixel anti-aliasing, GPU rounding between machines) pass while real changes fail. Combining a strict `precision` with a `perceptualPrecision` around 0.98 is a common setup that removes most machine-to-machine noise.

Storage: swift-snapshot-testing writes references to a `__Snapshots__` folder next to the test file. They belong in the repository so changes are reviewed with the code. With hundreds of images, use **Git LFS** to keep clones fast, and have CI upload the failure artifacts (reference, actual, diff) so reviewers can see them without running tests locally.

### Q11. How do SwiftUI previews help testing, and why are they not tests?

Previews give the fastest feedback on visual states: change the code, see every state in the canvas. They help testing when you treat them as a catalogue of **states driven by fixtures**: `#Preview("Empty") { OrdersView(state: .empty) }`, `#Preview("Error")`, `#Preview("Long names")`, with `@Previewable` for interactive state and `PreviewModifier` (iOS 18+) for shared environments.

They are not tests because nothing asserts and nothing runs in CI by default. The useful move is to **share the fixtures**: the same `OrdersView.State` values used in previews feed snapshot tests, so every designed state becomes a regression check. Some teams generate snapshot tests from previews automatically.

A preview that cannot render without the network or a real database is a design signal: the view owns too much. Views that render from injectable state are easy to preview, snapshot and test.

### Q12. How do XCTest performance tests work, and why do they need baselines?

`measure(metrics:options:block:)` runs the block several times and records each metric: wall-clock time, CPU, memory, storage writes, app launch, signpost intervals (including built-in scroll and navigation transition metrics) and, on iOS 26+, hitches with `XCTHitchMetric`. Xcode shows the average and the standard deviation across iterations.

A test **fails only against a baseline**: a stored average with an allowed deviation (10% by default), saved per device model in the project's shared data. Without one, it only reports. Baselines must come from the hardware that runs the test, because a value from an M-series Mac simulator means nothing for an iPhone.

Make them reliable: exclude setup with `.manuallyStart` and `startMeasuring()`, measure Release-like builds (a separate configuration that still compiles the UI test hooks), run on a dedicated device with nothing else running, and treat a single slow run as noise and a trend as a signal. In practice teams run performance tests nightly and alert on sustained regressions rather than blocking pull requests on them.

### Q13. Design a test strategy for a 20-engineer iOS team.

I would shape it as a pyramid, with explicit budgets:

| Layer | Scope | When | Budget |
| --- | --- | --- | --- |
| Unit (Swift Testing) | Domain, view models, data mapping, per module | Every pull request, only changed modules plus dependents | Seconds per module |
| Integration | Networking layer with `URLProtocol` stubs, persistence with in-memory stores, contract tests for fakes | Every pull request | A few minutes |
| Snapshot | Design system components, key screens and states | Every pull request touching UI | A few minutes |
| UI smoke | 10 to 20 critical journeys: launch, log in, browse, checkout, settings | Every pull request, sharded | Under 10 minutes |
| UI full and performance | Wider journeys, launch and scroll performance on devices | Nightly | Hours are fine |

Supporting rules: test targets per feature module owned by the feature team; shared test utilities (fixtures, builders, stub clients, page objects) in a testing module; no real network, time or shared state in any automated test; a flaky test policy with quarantine and owners; and pull request CI under about 15 minutes, because slower pipelines get bypassed.

> [!SENIOR]
> The pyramid is a means, not a goal. The measure of a test strategy is whether the team ships confidently: escaped defects per release, time from merge to release, flaky rate, and how often engineers skip CI. Revisit the layers when those numbers move.

### Q14. How do you run iOS tests efficiently in CI?

1. **Build once, test many**: `xcodebuild build-for-testing` produces `.xctestrun` files; `test-without-building` runs them, on the same or different machines.
2. **Test plans** separate suites (Unit, Snapshots, UISmoke, Performance) and configurations (sanitizers, locales) so each CI job runs what it needs.
3. **Parallel testing**: `-parallel-testing-enabled YES` clones the simulator and distributes test classes across clones; Swift Testing also runs tests in parallel inside each process. Tune `-parallel-testing-worker-count` to the machine; too many workers make UI tests flaky.
4. **Sharding** across machines with `-only-testing:` (by class or by tag-based plan), balanced by historical duration.
5. **Selective testing**: in a modular codebase, run only the test targets of changed modules and their dependents on pull requests, everything on main.
6. **Clean, pre-booted simulators** with fixed locale and settings, erased between jobs.
7. **Result bundles** (`-resultBundlePath`) uploaded as artifacts, parsed with `xcresulttool` for dashboards, with screenshots and videos of UI failures.

Cache derived data and package resolution where your CI allows it, and keep simulator runtimes pinned so results are comparable over time.

### Q15. A test fails one run in fifty. What is your policy for retries and quarantine?

A flaky test is worse than no test: it trains people to ignore red builds. My policy:

1. **Detect**: CI retries failed tests once (`-retry-tests-on-failure`), but a test that passes only on retry is **reported** as flaky, not hidden. Track flake rate per test over time.
2. **Quarantine** quickly: move a test above a flake threshold out of the blocking suite (skip it in the pull request test plan, or tag it and exclude the tag), with a ticket, an owner and a deadline. It keeps running in a non-blocking nightly job so you can see whether a fix works.
3. **Fix the cause**, not the symptom: real time, shared state, unstubbed network, animations, ordering assumptions or a real race in the app. Sometimes the flake is a genuine concurrency bug in production code, which makes it the most valuable test you have.
4. **Delete** tests that stay quarantined past the deadline with no owner, and record what coverage was lost.
5. **Report** the flaky count on the team dashboard so it stays visible.

> [!SENIOR]
> Run the unit suite occasionally with random ordering and repeated iterations (`-test-iterations 50 -run-tests-until-failure`), and Thread Sanitizer nightly. Flakes found that way before they reach pull request CI cost far less than flakes discovered by frustrated engineers.

## Problem solving

### Problem 1: Make this UI test reliable

This test fails about 10% of the time on CI. Identify the problems and rewrite it.

```swift
func testCheckout() {
    let app = XCUIApplication()
    app.launch()
    app.buttons["Add to cart"].tap()
    sleep(2)
    app.tabBars.buttons.element(boundBy: 2).tap()
    app.buttons["Pay now"].tap()
    XCTAssertTrue(app.staticTexts["Thank you!"].exists)
}
```

#### Solution

Problems: it uses the real backend and whatever state the last run left; it queries by localised labels; `sleep(2)` races the network; `element(boundBy: 2)` depends on tab order; the final check reads `exists` once without waiting for the payment response; and there is no handling for a possible permission prompt.

```swift
import XCTest

final class CheckoutUITests: XCTestCase {
    @MainActor
    func test_payWithSavedCard_showsConfirmation() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-resetState",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launchEnvironment["UITEST_SCENARIO"] = "checkoutSavedCard"
        app.launch()

        let addToCart = app.buttons["product.addToCart"]
        XCTAssertTrue(addToCart.waitForExistence(timeout: 5))
        addToCart.tap()

        let cartCount = app.staticTexts["product.cartCount"]
        XCTAssertTrue(cartCount.wait(for: \.label, toEqual: "1", timeout: 5))

        app.tabBars.buttons["tab.cart"].tap()

        let pay = app.buttons["cart.pay"]
        XCTAssertTrue(pay.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        pay.tap()

        XCTAssertTrue(app.staticTexts["checkout.confirmation"].waitForExistence(timeout: 10))
    }
}
```

The scenario makes the app serve fixtures and start with an empty cart and a saved card, so the test needs no backend. Identifiers replace labels and positions. The tab bar button gets its identifier from `tabBarItem.accessibilityIdentifier` in UIKit. In SwiftUI, a `Tab` with a `value` passes its identifier on in iOS 27, but not in iOS 26, where you look the button up by its label. Each step waits for the specific state it depends on, so the test is as fast as the app allows and tolerant of a slow CI machine. In a larger suite, the steps would move into page objects.

### Problem 2: A snapshot helper for a team-wide matrix

Your team wants every screen snapshot to cover the same agreed matrix (small and large iPhone, dark mode, an accessibility text size), with consistent names, without each engineer writing loops. Write a helper on top of swift-snapshot-testing.

#### Solution

```swift
import SnapshotTesting
import SwiftUI
import UIKit

struct SnapshotConfig: Sendable {
    let name: String
    let device: ViewImageConfig
    let traits: UITraitCollection

    static let standardMatrix: [SnapshotConfig] = [
        .init(name: "se-light", device: .iPhoneSe,
              traits: UITraitCollection(userInterfaceStyle: .light)),
        .init(name: "pro-max-dark", device: .iPhone13ProMax,
              traits: UITraitCollection(userInterfaceStyle: .dark)),
        .init(name: "se-ax-large", device: .iPhoneSe,
              traits: UITraitCollection(preferredContentSizeCategory: .accessibilityLarge)),
    ]
}

@MainActor
func assertScreenSnapshots<V: View>(
    _ view: V,
    state: String,
    matrix: [SnapshotConfig] = SnapshotConfig.standardMatrix,
    fileID: StaticString = #fileID,
    filePath: StaticString = #filePath,
    testName: String = #function,
    line: UInt = #line,
    column: UInt = #column
) {
    for config in matrix {
        let controller = UIHostingController(rootView: view)
        assertSnapshot(
            of: controller,
            as: .image(on: config.device, perceptualPrecision: 0.98, traits: config.traits),
            named: "\(state)-\(config.name)",
            fileID: fileID, file: filePath, testName: testName, line: line, column: column
        )
    }
}

// Usage in a test:
// assertScreenSnapshots(OrdersView(state: .fixtureEmpty), state: "empty")
// assertScreenSnapshots(OrdersView(state: .fixtureFull), state: "full")
```

Passing the caller's file, test name and line through means failures point at the test that called the helper, and references are stored next to that test with names like `empty-se-light`. Changing the matrix in one place updates every screen, which is exactly what you want when the team agrees to add right-to-left later. The parameter names follow recent versions of the library; check them against the version your project pins.

### Problem 3: Shard UI tests by duration

You have 120 UI test classes and 4 CI machines. Durations from the last run are in a JSON file mapping class name to seconds. Write a function that assigns classes to shards so total durations are as even as possible, and outputs the `-only-testing` arguments for each shard.

#### Solution

```swift
import Foundation

struct ShardPlan {
    var classes: [String] = []
    var total: Double = 0
}

/// Greedy longest-processing-time-first: sort by duration descending,
/// always give the next class to the currently lightest shard.
func makeShards(durations: [String: Double], shardCount: Int, target: String) -> [[String]] {
    var shards = Array(repeating: ShardPlan(), count: shardCount)
    // Break ties by name: dictionary order differs between processes, and every
    // CI machine must compute the same plan or classes are skipped or run twice.
    let sorted = durations.sorted {
        $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key
    }
    for (name, seconds) in sorted {
        let lightest = shards.indices.min { shards[$0].total < shards[$1].total }!
        shards[lightest].classes.append(name)
        shards[lightest].total += seconds
    }
    return shards.map { shard in
        shard.classes.sorted().map { "-only-testing:\(target)/\($0)" }
    }
}

// Example
let durations: [String: Double] = ["LoginUITests": 95, "CheckoutUITests": 240, "SearchUITests": 130,
                 "ProfileUITests": 60, "OrdersUITests": 180, "SettingsUITests": 45]
for (index, args) in makeShards(durations: durations, shardCount: 2, target: "ShopUITests").enumerated() {
    print("shard \(index + 1):", args.joined(separator: " "))
}
// shard 1: -only-testing:ShopUITests/CheckoutUITests -only-testing:ShopUITests/LoginUITests -only-testing:ShopUITests/SettingsUITests
// shard 2: -only-testing:ShopUITests/OrdersUITests -only-testing:ShopUITests/ProfileUITests -only-testing:ShopUITests/SearchUITests
```

Longest-first greedy assignment is a classic approximation for balancing load (it is within a third of optimal), and in practice it gives near-even shards. Shard 1 totals 380 s and shard 2 totals 370 s here. Classes with no history should get the average duration. Recompute from the latest result bundles regularly, because durations drift as tests are added.

## Recap

- XCUITest runs your app in a separate process and drives it through accessibility; tests are black box and control the app through launch arguments and environment.
- Use accessibility identifiers, scoped queries and `firstMatch`; wait for conditions (`waitForExistence`, `waitForNonExistence`, `wait(for:toEqual:)`), never fixed sleeps.
- A test-aware composition root (scenario fixtures, in-memory storage, reset state, disabled animations, pinned locale) is what makes UI tests deterministic and parallel.
- Page objects keep queries in one place and make tests read as user journeys.
- Snapshot tests catch visual regressions across a chosen device and trait matrix; pin the rendering environment, use perceptual precision, review diffs, and re-record deliberately.
- Previews are a fast state catalogue; share their fixtures with snapshot tests.
- Performance tests need baselines from the device that runs them; run them nightly on dedicated hardware and track trends.
- Team strategy: a pyramid with budgets, per-module tests, build once and shard in CI, and a visible flaky test policy with retries that report, quarantine with owners, and real fixes.
