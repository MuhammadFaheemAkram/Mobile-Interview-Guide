---
title: Dependency Injection & Modularisation
summary: DI forms, composition roots, containers vs manual DI, SwiftUI environment and swift-dependencies, protocols vs structs of closures, and modularising a large app with Swift Package Manager, interface modules, linking choices and mergeable libraries.
level: senior
tags: [architecture, dependency-injection, composition-root, swift-dependencies, spm, modularization, build-times, linking]
checked: 2026-12-23
---

## Overview

Two drivers share one work phone. The first signs out at the end of a shift. The second signs in, opens the home screen, and sees the first driver's last ten trips, with a customer's home address in each one.

```swift
@MainActor
final class RecentTrips {
    static let shared = RecentTrips()
    var trips: [Trip] = []
}
```

`signOut()` clears the token and the profile. Nobody added this class to it, because any file in the app can reach `RecentTrips.shared` and no list says who does. Adding one more line to `signOut()` fixes today's leak and leaves the next one possible. The better questions are who creates this object, who receives it, and what makes it disappear when the session ends.

**Dependency injection (DI)** means an object receives its collaborators from outside instead of creating them or reaching for a singleton. **Modularisation** means splitting the app into modules (Swift packages or framework targets) whose dependencies are declared and enforced by the build system. They solve two halves of the same problem:

- DI decides **how objects find each other at runtime**: who creates the `HTTPClient`, how a view model gets a repository, how a test swaps in a fake.
- Modularisation decides **which code may know about which other code at compile time**: whether the booking feature can import the payments implementation, which files recompile when you edit one, and how long a clean build takes.

Typical senior prompts are "Singleton or DI, defend your choice", "How would you structure a 60-engineer iOS codebase?" and "How do features navigate to each other without importing each other?". A strong answer connects both halves: the composition root lives in the app target, which is the only module that sees every implementation.

## How it works under the hood

### The three forms of injection

| Form | Shape | Verdict |
| --- | --- | --- |
| Initialiser (constructor) injection | `init(repository: TripRepository)` | Default. Dependencies are explicit, required, immutable and compiler-checked |
| Property (setter) injection | `controller.analytics = analytics` after creation | Use only when you do not control the initialiser: storyboard-created controllers, `NSObject` subclasses created by the system. The object exists half-configured until set |
| Method injection | `func render(at date: Date, locale: Locale)` | For values that change per call or belong to the caller: time, locale, a request context |

Swift makes initialiser injection cheap: default arguments (`clock: any Clock<Duration> = ContinuousClock()`) give production defaults while tests pass fakes, and memberwise initialisers on structs remove boilerplate.

### The composition root

The **composition root** is the single place where the object graph is assembled: concrete types are chosen, lifetimes decided and everything wired together. On iOS it is the app target: the `@main` `App` struct or the `SceneDelegate`, plus one factory or container per feature. Everything outside it **receives** dependencies; nothing outside it **creates** infrastructure.

```mermaid
flowchart TD
  Root["App target: composition root"] --> Infra["Infrastructure: HTTPClient, Keychain, SwiftData container, Analytics"]
  Root --> Session["Session scope: user, auth tokens, socket"]
  Session --> F1["Booking feature factory"]
  Session --> F2["Payments feature factory"]
  F1 --> VM1["View models per screen"]
  F2 --> VM2["View models per screen"]
```

### Lifetimes and scopes

| Lifetime | Meaning | Use for |
| --- | --- | --- |
| App (singleton by ownership) | One instance owned by the root for the process lifetime | `HTTPClient`, `URLSession`, analytics, feature flags, the SwiftData `ModelContainer` |
| Session | Created on sign-in, released on sign-out | Current user, authenticated API client, caches of user data, a chat socket |
| Flow | Lives as long as a coordinator or router flow | Draft booking, checkout basket |
| Transient | New per use | View models, formatters with per-screen configuration |

"Singleton by ownership" is not the same as the **Singleton pattern** (`static let shared`). The first is one instance passed explicitly; the second is a global access point that any code can reach, which hides dependencies and makes tests share state. The most common production bug from global singletons in mobile apps is **data surviving logout**: a `UserCache.shared` that still holds the previous user's trips after a different user signs in. Session scoping fixes it structurally: sign-out drops the session container, and everything inside it is released.

### Containers versus manual DI

| Approach | How it resolves | Missing dependency found | Notes |
| --- | --- | --- | --- |
| Manual DI (pure DI) | You write the factories and initialiser calls | Compile time | No library; explicit; can get verbose in huge apps, solved with per-feature factories |
| Runtime container (for example Swinject) | Register factories by type, resolve by type at runtime | Runtime crash or optional | Flexible scopes; easy to hide dependencies behind `resolve` calls inside classes (service locator) |
| Property-wrapper containers (for example Factory) | Keyed factories on a container type, `@Injected(\.service)` | Compile time for keys, runtime for scoping mistakes | Lightweight; still global access unless disciplined |
| Code-generated, compile-time checked (for example Needle) | Generated code from declared component dependencies | Compile time | Scales to very large apps; adds a generator step |
| SwiftUI environment | Values flow down the view tree by key or type | Key-based: compile time with a default; type-based `@Environment(Type.self)`: runtime crash if missing | Natural for SwiftUI; scoped by the view hierarchy |
| swift-dependencies | Keyed values in task-local storage, `@Dependency(\.client)` | Compile time for keys; tests fail on unoverridden endpoints | Works outside views and in effects; overrides propagate through async work |

The line that matters in interviews is **DI versus service locator**. If a class calls `container.resolve(...)` inside its methods, its dependencies are invisible from its initialiser, and every test must configure a global container. Containers are fine at the composition root; inside business code, prefer receiving dependencies.

### Protocols versus structs of closures

| | Protocol + class | Struct of closures |
| --- | --- | --- |
| Declaring | `protocol PlacesService { func search(_ q: String) async throws -> [Place] }` | `struct PlacesClient { var search: @Sendable (String) async throws -> [Place] }` |
| Test double | New type per behaviour, or a configurable fake class | Inline: `PlacesClient(search: { _ in [.airport] })` |
| Overriding one endpoint | Subclass or a fake with stored closures | `client.search = { ... }` |
| Existential cost | `any PlacesService` dispatch through witness tables, or generics | Direct closure call; no existential |
| Sendable | Every conformer must be `Sendable` | Struct of `@Sendable` closures is `Sendable` |
| Discoverability | Familiar to every iOS engineer, good for large interfaces with shared state | Unusual at first; ideal for small, stateless capability sets |
| Stateful implementations | Natural (a class holds state) | Closures capture a shared object for state |

Both are valid. Structs of closures shine for **clients of external systems** (APIs, location, clocks, keychain) where tests want to override single endpoints. Protocols shine for **rich domain abstractions** with several cooperating methods and for teams that prefer conventional OOP.

### Modules in Swift: what a module boundary means

A Swift **module** is the unit of compilation and of `internal` visibility. Each target in a package or project is a module. A boundary gives you:

- **Encapsulation**: `internal` and `private` types are invisible outside; only `public` (or `package`) API can be used.
- **Enforced dependencies**: a module should only `import` modules it declares, so architecture rules become build errors. SwiftPM can miss an undeclared import between targets of the **same package** when that module is already built; `swift build --explicit-target-dependency-import-check error` in CI closes the gap.
- **Incremental builds**: when a module's implementation changes but its public interface does not, dependents do not need to recompile against a new interface. When the interface changes, everything downstream rebuilds.
- **Parallel builds**: independent modules compile in parallel; a long chain of dependencies serialises the build.

Access control levels relevant to modularisation:

| Level | Visible to |
| --- | --- |
| `private`, `fileprivate` | The declaration's scope or file |
| `internal` (default) | The same module |
| `package` (Swift 5.9+) | Other modules in the same package |
| `public` | Any importing module; not subclassable or overridable outside the module |
| `open` | Any importing module; subclassable and overridable |

`package` is useful when a feature package has several targets (domain, data, presentation) that need to share helpers without making them `public` to the whole app. Swift 6 also adds **access-level imports**: `internal import Networking` makes it an error to expose `Networking` types in your public API. A plain `import` is still public by default, even in Swift 6 mode; the `InternalImportsByDefault` upcoming feature makes it `internal`, and then you must write `public import` when your public API exposes the imported types.

### Interface and implementation modules

The single biggest build-time and coupling win in a large app is splitting each feature into an **interface** module and an **implementation** module.

- `BookingInterface`: tiny. Public protocols and value types other features need: `BookingEntry` (a factory protocol that returns the flow's entry view or view controller), route types, shared models.
- `Booking`: the implementation. Screens, view models, repositories. Depends on `BookingInterface` and core modules.
- Other features depend only on `BookingInterface`. The app target depends on both and injects the implementation.

Effects: a change inside `Booking` recompiles `Booking` and relinks the app, but no other feature recompiles, because the interface they depend on did not change. Features cannot reach each other's internals, and each feature can have a small **demo app** that depends on its implementation and fakes of the interfaces it needs, which builds in seconds.

### A module graph for a large app

```mermaid
flowchart TD
  App["App: composition root"] --> Booking["Booking"]
  App --> Payments["Payments"]
  App --> History["TripHistory"]
  Booking --> BookingI["BookingInterface"]
  Booking --> PaymentsI["PaymentsInterface"]
  Payments --> PaymentsI
  History --> BookingI
  History --> HistoryI["TripHistoryInterface"]
  Booking --> DS["DesignSystem"]
  Payments --> DS
  History --> DS
  Booking --> Net["Networking"]
  Payments --> Net
  History --> Persist["Persistence"]
  Booking --> Domain["CoreDomain"]
  Payments --> Domain
  History --> Domain
  Net --> Domain
  Persist --> Domain
  BookingI --> Domain
  PaymentsI --> Domain
  HistoryI --> Domain
```

Rules that keep the graph healthy:

1. **Dependencies point downward**: app, then feature implementations, then feature interfaces and shared UI, then core infrastructure, then core domain. Never upward.
2. **Feature implementations never depend on other feature implementations**, only on interfaces.
3. **No cycles.** SwiftPM rejects target cycles; Xcode projects can sometimes hide them through implicit dependencies, which is another reason to prefer packages.
4. **Core modules stay small and stable.** A "Common" or "Utils" module that everything imports and everyone edits rebuilds the whole app on every change. Split it by purpose.
5. **The graph should be wide and shallow**, not deep, so modules build in parallel.

### Static and dynamic linking

| | Static library or framework | Dynamic framework |
| --- | --- | --- |
| Where the code goes | Copied into the binary that links it at build time | Separate binary embedded in the app bundle, loaded by dyld at launch |
| Launch cost | None extra | Each embedded dynamic framework adds loading and symbol binding work at launch |
| App size with extensions | Code duplicated into each binary that links it (app and each extension) | Shared by the app and its extensions |
| Global state | Duplicated if linked into two dynamic images: two copies of every static variable and singleton | One copy |
| Resources | A static library cannot hold any, so they go in a separate bundle; SwiftPM generates one and the `Bundle.module` accessor | Live inside the framework bundle |
| Build and link time | Final link includes everything, so it can be slower | Faster incremental relinks of the app during development |

SwiftPM library products default to `.automatic`, which in practice links statically into the target that uses them. You can force `.dynamic` per product.

The duplication row is a real production bug: a static `Analytics` library linked into both a dynamic `Core` framework and the app gives you two `Analytics` instances, two sets of statics and two different "shared" objects. The rule is to link each static library into exactly one image in a process.

### Mergeable libraries (Xcode 15+)

Mergeable libraries remove the trade-off for framework targets you own. You set the app target to **create a merged binary**. With `MERGED_BINARY_TYPE = automatic`, Xcode makes the app's direct framework dependencies from the same project mergeable and merges them. With `manual`, only the frameworks you mark with `MERGEABLE_LIBRARY = YES` are merged. In **debug** builds, Xcode keeps them as dynamic libraries so incremental builds only relink the changed framework. In **release** builds, it merges their code into the app binary, like static linking, so there is no per-framework launch cost. The frameworks remain separate modules in your project; only the final linking changes.

### Resources in packages

- Declare them per target: `resources: [.process("Resources"), .copy("Fixtures/trips.json")]`. `.process` optimises them (asset catalogues compiled, string catalogues and storyboards processed); `.copy` keeps the file or folder as is.
- Access them with `Bundle.module`, which SwiftPM generates for each target that has resources. Never use `Bundle.main` inside a package; it is the app's bundle, not yours.
- SwiftUI and UIKit APIs need the bundle explicitly: `Image("pin", bundle: .module)`, `Color("brand", bundle: .module)`, `String(localized: "trip.title", bundle: .module)`.
- Set `defaultLocalization` in the manifest for localised resources.
- A design system package often exposes typed accessors (`Image.DS.pin`) so feature code never spells bundle or asset names.

### Build times: where modularisation helps and where it hurts

It helps when it enables **parallelism** (wide graphs), **avoids recompilation** (stable interfaces, interface modules), and **lets engineers build less** (feature demo apps, focused test schemes). Xcode's build timeline and `-Xfrontend -warn-long-function-bodies=200` find the slow parts.

It hurts when modules are too small (each has fixed overhead: module interface emission, dependency scanning, linking), when one hub module changes often, or when generics and inlining across boundaries are needed for performance. Cross-module calls to generic code cannot be specialised unless the code is `@inlinable` or the optimiser's cross-module optimisation can see it, so hot generic code in a separate module can be slower in release builds.

## Code examples

### Initialiser, property and method injection

```swift
import Foundation
import Observation
import UIKit

protocol TripRepository: Sendable { func trips() async throws -> [Trip] }
protocol Analytics: Sendable { func track(_ event: String, _ properties: [String: String]) }

// Initialiser injection: the default.
@MainActor
@Observable
final class TripHistoryModel {
    private(set) var rows: [String] = []
    private let repository: TripRepository
    private let analytics: Analytics
    private let now: @Sendable () -> Date            // a tiny dependency: injectable time

    init(repository: TripRepository, analytics: Analytics, now: @escaping @Sendable () -> Date = Date.init) {
        self.repository = repository
        self.analytics = analytics
        self.now = now
    }

    func load() async {
        guard let trips = try? await repository.trips() else { return }   // keep old rows on failure
        rows = trips.map(\.dropoff)
        analytics.track("trip_history_loaded", ["at": now().ISO8601Format()])
    }
}

// Property injection: only where the system creates the object.
final class ReceiptViewController: UIViewController {
    var analytics: Analytics!            // set by the coordinator right after instantiation from a storyboard
}

// Method injection: the value belongs to the call, not the object.
struct FareFormatter {
    func format(minorUnits: Int, currency: String, locale: Locale) -> String {
        (Decimal(minorUnits) / 100).formatted(.currency(code: currency).locale(locale))
    }
}
```

### A manual composition root with session scope

```swift
import SwiftUI

@MainActor
final class AppContainer {
    let config: AppConfig
    let analytics: Analytics
    let tokenStore: TokenStore
    let httpClient: HTTPClient
    private(set) var session: SessionContainer?

    init(config: AppConfig) {
        self.config = config
        self.analytics = config.isDebug ? ConsoleAnalytics() : RemoteAnalytics(key: config.analyticsKey)
        self.tokenStore = KeychainTokenStore(service: config.bundleID)
        self.httpClient = URLSessionHTTPClient(baseURL: config.apiURL, tokens: tokenStore)
    }

    func startSession(for user: User) -> SessionContainer {
        let session = SessionContainer(user: user, app: self)
        self.session = session
        return session
    }

    func endSession() async {
        await tokenStore.clear()
        session = nil                       // releases every session-scoped object
    }
}

@MainActor
final class SessionContainer {
    let user: User
    private unowned let app: AppContainer
    private lazy var tripRepository: TripRepository = CachedTripRepository(
        remote: RemoteTripRepository(client: app.httpClient),
        cache: InMemoryTripCache()          // session-scoped: gone after sign-out
    )

    init(user: User, app: AppContainer) {
        self.user = user
        self.app = app
    }

    // One factory method per screen or flow: the only place that knows concrete types.
    func makeTripHistoryModel() -> TripHistoryModel {
        TripHistoryModel(repository: tripRepository, analytics: app.analytics)
    }
}

@main
struct RideApp: App {
    @State private var container = AppContainer(config: .current)

    var body: some Scene {
        WindowGroup {
            RootView(container: container)
        }
    }
}
```

`unowned` is safe here because the app container lives for the whole process, so no session container can outlive it. Factories are plain methods, so a missing dependency is a compile error, and the code reads top to bottom.

### Environment-based DI in SwiftUI

```swift
import SwiftUI

// Key-based: a default value means a missing injection never crashes.
extension EnvironmentValues {
    @Entry var analytics: any Analytics = NoopAnalytics()
    @Entry var fareFormatter: FareFormatter = FareFormatter()
}

// Type-based for @Observable objects (iOS 17+).
@MainActor @Observable final class SessionStore { var user: User? }

struct RootView: View {
    let container: AppContainer
    @State private var session = SessionStore()

    var body: some View {
        TripHistoryScreen()
            .environment(\.analytics, container.analytics)
            .environment(session)
    }
}

struct TripHistoryScreen: View {
    @Environment(\.analytics) private var analytics
    @Environment(SessionStore.self) private var session   // crashes at runtime if not provided

    var body: some View {
        Text(session.user?.name ?? "Guest")
            .onAppear { analytics.track("trip_history_viewed", [:]) }
    }
}
```

The environment is ideal for **values the view layer needs** (formatters, theme, analytics, session state). It is a poor fit for **view model dependencies**, because view models are created outside `body` and cannot read the environment directly; pass those through initialisers from a factory instead. A common hybrid: the environment carries a feature factory, and screens ask it for their view model.

### swift-dependencies style: a struct of closures with live and test values

```swift
import Dependencies
import DependenciesMacros
import Foundation
import Observation

struct Place: Equatable, Sendable { let id: String; let name: String }

@DependencyClient
struct PlacesClient: Sendable {
    var search: @Sendable (_ query: String) async throws -> [Place]
    var details: @Sendable (_ id: String) async throws -> Place
}

extension PlacesClient: DependencyKey {
    static let liveValue: PlacesClient = {
        let session = URLSession(configuration: .default)
        return PlacesClient(
            search: { query in try await PlacesAPI.search(query, session: session) },
            details: { id in try await PlacesAPI.details(id, session: session) }
        )
    }()
    static let testValue = PlacesClient()            // unimplemented: fails the test if called
    static let previewValue = PlacesClient(
        search: { _ in [Place(id: "1", name: "Allama Iqbal Airport")] },
        details: { _ in Place(id: "1", name: "Allama Iqbal Airport") }
    )
}

extension DependencyValues {
    var places: PlacesClient {
        get { self[PlacesClient.self] }
        set { self[PlacesClient.self] = newValue }
    }
}

@MainActor
@Observable
final class PickupModel {
    @ObservationIgnored @Dependency(\.places) private var places
    private(set) var results: [Place] = []

    func search(_ query: String) async {
        guard let found = try? await places.search(query), !Task.isCancelled else { return }
        results = found                    // a cancelled older search never overwrites a newer one
    }
}

// In a test
// let model = withDependencies {
//     $0.places.search = { _ in [Place(id: "9", name: "Packages Mall")] }
// } operation: {
//     PickupModel()
// }
```

The dependency is captured when the model is created inside `withDependencies`, so later calls, including those inside tasks, see the override.

### The same capability as a protocol and as a struct of closures

```swift
// Protocol style
protocol LocationProviding: Sendable {
    func currentLocation() async throws -> Coordinate
    func updates() -> AsyncStream<Coordinate>
}

final class StubLocation: LocationProviding {
    let fixed: Coordinate
    init(fixed: Coordinate) { self.fixed = fixed }
    func currentLocation() async throws -> Coordinate { fixed }
    func updates() -> AsyncStream<Coordinate> { AsyncStream { $0.yield(fixed); $0.finish() } }
}

// Struct-of-closures style
struct LocationClient: Sendable {
    var currentLocation: @Sendable () async throws -> Coordinate
    var updates: @Sendable () -> AsyncStream<Coordinate>
}

extension LocationClient {
    static func fixed(_ c: Coordinate) -> Self {
        Self(currentLocation: { c }, updates: { AsyncStream { $0.yield(c); $0.finish() } })
    }
}

// Overriding one endpoint for a single test is one line:
// var client = LocationClient.fixed(.lahore)
// client.currentLocation = { throw LocationError.denied }
```

### A modular Package.swift with interface and implementation targets

```swift
// swift-tools-version: 6.2
import PackageDescription

let strict: [SwiftSetting] = [
    .enableUpcomingFeature("InternalImportsByDefault"),
    .defaultIsolation(MainActor.self),            // Swift 6.2: UI-heavy modules default to the main actor
]

let package = Package(
    name: "Features",
    defaultLocalization: "en",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "BookingInterface", targets: ["BookingInterface"]),
        .library(name: "Booking", targets: ["Booking"]),
        .library(name: "PaymentsInterface", targets: ["PaymentsInterface"]),
        .library(name: "Payments", targets: ["Payments"]),
    ],
    dependencies: [
        .package(path: "../Core"),                 // CoreDomain, Networking, DesignSystem
    ],
    targets: [
        .target(name: "BookingInterface",
                dependencies: [.product(name: "CoreDomain", package: "Core")],
                swiftSettings: strict),
        .target(name: "Booking",
                dependencies: [
                    "BookingInterface",
                    "PaymentsInterface",           // only the interface of another feature
                    .product(name: "Networking", package: "Core"),
                    .product(name: "DesignSystem", package: "Core"),
                ],
                resources: [.process("Resources")],
                swiftSettings: strict),
        .testTarget(name: "BookingTests", dependencies: ["Booking"]),

        .target(name: "PaymentsInterface",
                dependencies: [.product(name: "CoreDomain", package: "Core")],
                swiftSettings: strict),
        .target(name: "Payments",
                dependencies: ["PaymentsInterface", .product(name: "Networking", package: "Core")],
                swiftSettings: strict),
    ]
)
```

The interface module exposes an entry point and the types other features need:

```swift
// BookingInterface
public import SwiftUI
public import CoreDomain

@MainActor
public protocol BookingEntry {
    func makeBookingFlow(onFinish: @escaping (BookingOutcome) -> Void) -> AnyView
}

public enum BookingOutcome: Sendable { case booked(RideID), cancelled }
```

```swift
// Booking (implementation)
public import BookingInterface
public import PaymentsInterface   // public: the public initialiser exposes PaymentsEntry
public import SwiftUI             // public: the public API returns AnyView
internal import DesignSystem      // used only inside the implementation

public struct LiveBookingEntry: BookingEntry {
    private let payments: any PaymentsEntry       // another feature, through its interface
    public init(payments: any PaymentsEntry) { self.payments = payments }

    public func makeBookingFlow(onFinish: @escaping (BookingOutcome) -> Void) -> AnyView {
        AnyView(BookingFlowView(payments: payments, onFinish: onFinish))
    }
}

// package-visible helper shared with other targets in this package, not with the app
package enum BookingFormat {
    package static func eta(_ minutes: Int) -> String { "\(minutes) min" }
}
```

The app target wires concrete entries:

```swift
// App target: the only place that imports the Booking and Payments implementations.
// It names the protocols too, so it also imports the interfaces: `public import` doesn't re-export them.
import Booking
import BookingInterface
import Payments
import PaymentsInterface

@MainActor
func makeEntries(container: AppContainer) -> (booking: any BookingEntry, payments: any PaymentsEntry) {
    let payments = LivePaymentsEntry(client: container.httpClient)
    let booking = LiveBookingEntry(payments: payments)
    return (booking, payments)
}
```

Navigation between features goes through these entries: the home feature holds `any BookingEntry` and asks it for the flow. Neither feature imports the other's implementation.

### Mergeable libraries in build settings

```bash
# App target (xcconfig): merge every direct framework dependency from this project
MERGED_BINARY_TYPE = automatic

# Or choose: set manual on the app target, and mark each framework to merge
# MERGED_BINARY_TYPE = manual          (app target)
# MERGEABLE_LIBRARY = YES              (framework target)

# Debug builds keep the frameworks dynamic for fast relinking;
# Release builds merge them into the app binary, removing their launch cost.
```

## Pitfalls and interview traps

> [!TRAP]
> "We use DI, everything goes through `Container.shared.resolve()`." That is a service locator. The class's real dependencies are hidden, tests must configure a global, and a missing registration crashes at runtime. Resolve at the composition root and pass dependencies through initialisers; containers are a wiring tool, not a lookup inside business code.

> [!TRAP]
> "Singletons are always wrong." Process-wide, stateless or thread-safe services (`URLSession.shared`, a logger) are fine **if** the classes that use them receive them as dependencies, so tests can substitute them. The problem is global **access**, not a single **instance**.

> [!WARNING]
> Session data held by app-lifetime objects leaks between users. After sign-out, the previous user's trips, tokens or socket must be unreachable. Scope them to a session container that is released on sign-out, and add a test: sign in as A, sign out, sign in as B, assert no data from A is visible.

> [!WARNING]
> `Bundle.main` inside a package finds nothing; resources live in the package's generated bundle. Use `Bundle.module` and pass it explicitly to `Image`, `Color`, `UIImage(named:in:with:)` and `String(localized:bundle:)`. Previews and tests are where this usually breaks first.

> [!TRAP]
> Linking the same static library into two dynamic frameworks (or into a framework and the app) duplicates its code and its globals. Symptoms: two "shared" instances, notification observers that never fire, `is` checks that fail because a type exists twice. Link each static library into exactly one image, or make the shared module dynamic or mergeable.

> [!WARNING]
> A `Core` or `Common` module that everything depends on and everyone edits turns every change into a full rebuild. Split hubs by purpose (`CoreDomain`, `Networking`, `DesignSystem`, `Analytics`), keep them stable, and put fast-changing code in leaf modules.

> [!TRAP]
> "More modules is always faster." Each module has fixed costs (scanning, interface emission, linking), and deep chains serialise the build. Past a point, hundreds of tiny modules slow clean builds and complicate the graph. Measure with the build timeline before and after.

## Interview questions

### Q1. What is dependency injection and why does it matter on iOS?

An object receives its collaborators from outside instead of creating them or reaching for globals. The view model takes a `TripRepository` in its initialiser instead of calling `APIClient.shared`. It matters for three reasons: **testability** (substitute fakes for network, clock, keychain), **flexibility** (swap implementations per environment, feature flag or target, such as a widget extension with a lighter repository) and **clarity** (the initialiser documents what a class needs, and the compiler enforces it). It also enables correct lifetimes, such as releasing session data on sign-out.

### Q2. Compare initialiser, property and method injection.

Initialiser injection is the default: dependencies are required, immutable (`let`), visible in one place and checked by the compiler. Property injection sets dependencies after construction; I use it only when the system creates the object, such as storyboard-instantiated view controllers, because the object exists half-configured and a forgotten assignment is a runtime crash. Method injection passes a value per call, which suits things that belong to the call rather than the object: the current date, a locale, a request ID. With Swift default arguments, initialiser injection costs almost nothing at call sites.

### Q3. What is a composition root, and where is it in an iOS app?

The single place where the object graph is assembled: concrete types are chosen, lifetimes decided and objects wired together. In an iOS app it is the app target: the `@main App` or the `SceneDelegate`, an app-level container and one factory per feature or flow. Coordinators or routers act as local composition roots for their flows. Everything else receives dependencies and never constructs infrastructure. Keeping construction in one place means swapping an implementation (a new analytics vendor) touches one file, and in a modular app the root is the only module that imports feature implementations.

### Q4. Manual DI or a DI container: which do you prefer and why?

For most apps, manual DI with an app container, a session container and feature factories. It is explicit, needs no library, and a missing dependency is a compile error. Its cost is wiring code, which grows with the app but stays straightforward when split per feature.

Containers (Swinject, Factory) help with many registrations, scopes and environment-specific overrides, but most resolve at runtime, so mistakes surface as crashes, and they tempt teams into service-locator usage inside business code. For very large apps, a compile-time checked generator such as Needle gives container convenience with compile-time safety. For SwiftUI and TCA code, swift-dependencies is a good fit. Whatever the tool, the rule is the same: resolve at the root, inject through initialisers.

### Q5. How do you do DI in SwiftUI?

Three mechanisms, each for a different job. Initialiser injection for view models and anything a screen owns: a factory builds `TripHistoryModel(repository:)` and passes it to the view, which keeps it in `@State`. The environment for values the view layer needs across the tree: key-based entries declared with `@Entry` (with defaults, so a missing injection is safe), and type-based `@Environment(SessionStore.self)` for `@Observable` objects (which crashes if missing, so inject at the root). And previews get their own dependencies, usually preview implementations of the same protocols or clients. I avoid reading the environment to build view model dependencies inside `body`, because `body` runs often and view models should not be recreated.

### Q6. What is the difference between DI and the service locator pattern?

With DI, a class is given its dependencies and its initialiser lists them. With a service locator, a class asks a global registry for them inside its methods (`Locator.resolve(Analytics.self)`). Both decouple from concrete types, but the locator hides the dependencies: you cannot tell from the outside what a class needs, tests must configure global state, and missing registrations fail at runtime. Containers become service locators when business code calls them directly. Using a container only at the composition root, and injecting the results, keeps you on the DI side.

### Q7. Protocol or struct of closures for a dependency: how do you decide?

Protocols suit rich abstractions with several related methods and shared state, are familiar to every iOS engineer, and work well with classes. Structs of `@Sendable` closures suit clients of external systems (APIs, location, keychain, clock). They are `Sendable` by construction, avoid existential dispatch, and let a test override a single endpoint in one line (`client.search = { _ in [] }`), with no extra fake type. The swift-dependencies library and TCA standardise the closure style with `liveValue`, `testValue` and `previewValue`. In one codebase I pick one style per kind of dependency and document it, so engineers do not mix both for the same thing.

### Q8. How do you manage lifetimes and scopes, for example on sign-out?

I model scopes as containers owned by their parent: an app container for process-lifetime services (HTTP client, analytics, feature flags), a session container created on sign-in for user-specific objects (authenticated client, caches, sockets), and flow-level state owned by coordinators or routers. View models are transient. Sign-out clears credentials and releases the session container, and everything inside it disappears with it. No user data lives in app-lifetime singletons. I back this with a test that signs in as one user, signs out, signs in as another and checks that nothing from the first user is visible, and with the memory graph debugger to confirm session objects are freed.

### Q9. Why modularise an iOS app, and what are the costs?

Benefits: enforced boundaries (a feature cannot import another's internals; the dependency rule becomes a build error), faster incremental builds (changes recompile only affected modules), parallel builds, clear ownership (a team owns a package, with CODEOWNERS on its folder), faster feature iteration through small demo apps, and reuse in extensions, widgets and App Clips.

Costs: initial migration effort, `public` API design for every boundary, `Bundle.module` for resources, more complex project configuration, fixed per-module build overhead, and potential runtime cost from cross-module generics unless code is `@inlinable`. It pays off once several teams work in one app or clean builds get slow; for a small app with two engineers, folders and discipline are enough.

### Q10. How do interface and implementation modules reduce build times and coupling?

Each feature gets a thin interface module (entry-point protocols, routes, shared models) and an implementation module. Other features depend only on the interface. Editing the implementation does not change the interface, so no dependent feature recompiles; only the implementation module rebuilds and the app relinks. Without the split, a change to the booking module's public API can rebuild every module that imports it, and then the modules above those. Coupling drops too: features talk through narrow protocols, so implementations can change freely, and each feature can be built and tested alone with fakes for the interfaces it needs. The app target, as the composition root, injects concrete implementations.

### Q11. How do features navigate to each other without depending on each other?

Through interfaces resolved at the composition root. The home feature depends on `BookingInterface`, which declares a `BookingEntry` protocol with a method that returns the booking flow (a view or view controller) and reports a typed outcome. The app target creates `LiveBookingEntry` from the `Booking` implementation and injects it into home. Home calls `bookingEntry.makeBookingFlow(onFinish:)` and pushes or presents the result. For deep links, a router in the app target maps URLs to entries. With SwiftUI `NavigationPath`, features can also register destination builders for their own route types at startup. The key property is that no feature implementation imports another.

### Q12. Static or dynamic linking for your modules, and what are mergeable libraries?

Static linking puts module code into the binary that links it: no launch cost, but code is duplicated into each extension that links it, and linking a static library into two dynamic images duplicates its globals. Dynamic frameworks are loaded by dyld at launch: shared by app and extensions, faster incremental relinks, but each one adds launch work. SwiftPM defaults to automatic linking, which is usually static.

Mergeable libraries (Xcode 15+) give both: frameworks are built mergeable, and the app creates a merged binary. Debug builds keep them dynamic for fast iteration; release builds merge their code into the app, so there is no per-framework launch cost. For framework targets you own, it is usually the best choice when launch time and iteration speed both matter.

### Q13. How do resources work in Swift packages?

Each target declares resources in the manifest, with `.process` (optimised: asset catalogues compiled, string catalogues processed) or `.copy` (kept as is). SwiftPM builds a resource bundle for the target and generates a `Bundle.module` accessor. Code must use `Bundle.module`, never `Bundle.main`, and pass it to APIs that take a bundle: `Image("pin", bundle: .module)`, `String(localized:bundle:)`. Set `defaultLocalization` for localised content. Design system packages usually wrap assets in typed accessors so features never deal with bundles or asset names. Building those accessors on Xcode's generated asset symbols (Xcode 15+) also makes a missing asset a compile error rather than a blank image.

### Q14. What does the `package` access level solve, and what are access-level imports?

`package` (Swift 5.9+) makes a declaration visible to every module in the same package but not to clients outside it. A feature package with domain, data and presentation targets can share helpers between its own targets without making them `public` to the whole app, which used to force either duplication or underscored `@_spi` tricks.

Access-level imports (Swift 6) let you mark an import as `internal`, `package` or `public`. `internal import Networking` means the module uses `Networking` privately: the compiler rejects any public API that exposes its types. Clients still need `Networking` available to compile, unless the module is built for library evolution, in which case the dependency is hidden from them. A plain `import` is public by default. With the `InternalImportsByDefault` feature, imports are internal unless you write `public import`, which keeps dependency graphs honest.

### Q15. Our clean build takes 25 minutes and incremental builds 3 minutes. What do you do?

Measure first: Xcode's build timeline, a build with `-Xfrontend -warn-long-function-bodies=200` and `-warn-long-expression-type-checking`, and a look at the critical path in the module graph. Typical findings and fixes: a hub module that everything imports and that changes often (split it, move volatile code to leaves); features importing other features' implementations (introduce interface modules); a deep serial chain (flatten the graph so modules build in parallel); slow type-checking in a few functions (add type annotations, break up large expressions and big SwiftUI `body` builders); heavy code generation or script phases running every build (make them incremental with declared inputs and outputs); and everyone building the whole app (feature demo apps and focused test schemes). On CI, cache derived data or use a remote cache where the build system supports it. I report before and after numbers, because build time work is easy to justify with data.

### Q16. How many modules is too many?

When the overhead exceeds the benefit. Signs: modules with a handful of files that always change together (merge them), clean builds getting slower as module count grows because of per-module overhead, engineers unable to tell where code belongs, and hot generic code paying cross-module costs. Signs of too few: a few huge modules that rebuild on every change and that several teams edit. A practical shape for a large app is one interface and one implementation module per feature, a small set of focused core modules (domain, networking, persistence, design system, analytics, utilities split by purpose), and the app target. That is often 30 to 100 modules for a big product. The real rule is ownership and change frequency: a module should be owned by one team and change for one reason.

> [!SENIOR]
> When asked to modularise a monolith, describe the sequence, not just the end state: extract leaf infrastructure first (design system, networking, analytics), because nothing depends on features; then carve one feature into an interface and implementation with a demo app; then require new features to start as packages; enforce rules in CI with a script that reads the package graph; and track clean and incremental build times on every main build. Leads are judged on how they get a 100-engineer codebase from here to there without stopping product work.

## Problem solving

### Problem 1: A small, type-safe DI container with scopes

Write a minimal container that supports singleton and transient registrations, resolves by type, and makes a missing registration a clear failure. Then explain why you would still inject the resolved values through initialisers.

#### Solution

```swift
import Foundation

@MainActor
final class Container {
    enum Scope { case singleton, transient }

    private struct Registration {
        let scope: Scope
        let factory: (Container) -> Any
    }

    private var registrations: [ObjectIdentifier: Registration] = [:]
    private var singletons: [ObjectIdentifier: Any] = [:]
    private let parent: Container?

    init(parent: Container? = nil) { self.parent = parent }

    func register<T>(_ type: T.Type, scope: Scope = .transient, factory: @escaping (Container) -> T) {
        registrations[ObjectIdentifier(type)] = Registration(scope: scope, factory: { factory($0) })
    }

    func resolve<T>(_ type: T.Type = T.self) -> T {
        let key = ObjectIdentifier(type)
        if let cached = singletons[key] as? T { return cached }
        guard let registration = registrations[key] else {
            if let parent { return parent.resolve(type) }       // session scope falls back to app scope
            preconditionFailure("No registration for \(T.self). Register it in the composition root.")
        }
        let instance = registration.factory(self) as! T
        if registration.scope == .singleton { singletons[key] = instance }
        return instance
    }
}

// Composition root
@MainActor
func makeAppContainer(config: AppConfig) -> Container {
    let app = Container()
    app.register(HTTPClient.self, scope: .singleton) { _ in URLSessionHTTPClient(baseURL: config.apiURL) }
    app.register(Analytics.self, scope: .singleton) { _ in RemoteAnalytics(key: config.analyticsKey) }
    return app
}

@MainActor
func makeSessionContainer(app: Container) -> Container {
    let session = Container(parent: app)                       // released on sign-out
    session.register(TripRepository.self, scope: .singleton) { c in
        RemoteTripRepository(client: c.resolve(HTTPClient.self))
    }
    session.register(TripHistoryModel.self) { c in
        TripHistoryModel(repository: c.resolve(), analytics: c.resolve())
    }
    return session
}
```

Resolution happens only in the composition root and factories; `TripHistoryModel` still takes its dependencies in its initialiser and never sees the container. That keeps classes honest about what they need and testable without the container. The parent chain models scopes: dropping the session container on sign-out releases its singletons, while app-level services survive. The weakness, compared with manual factories, is that a missing registration is found at runtime, so add a test that resolves every registered root type at start-up.

### Problem 2: Enforce module dependency rules in CI

Write a Swift script that reads the output of `swift package dump-package` and fails if any feature implementation target depends on another feature's implementation. Interface targets end in `Interface`; feature targets are listed in a set.

#### Solution

```swift
// check-deps.swift. Usage: swift package dump-package | swift check-deps.swift
import Foundation

let featureImplementations: Set<String> = ["Booking", "Payments", "TripHistory", "Profile"]

struct Violation: CustomStringConvertible {
    let target: String
    let dependency: String
    var description: String { "\(target) depends on \(dependency); depend on \(dependency)Interface instead" }
}

/// dump-package encodes each dependency as a one-key object whose value is an array
/// starting with the name, for example {"byName": ["Booking", null]} or {"product": ["Networking", "Core", ...]}.
func dependencyNames(of target: [String: Any]) -> [String] {
    let deps = target["dependencies"] as? [[String: Any]] ?? []
    return deps.compactMap { entry in
        guard let value = entry.values.first as? [Any] else { return nil }
        return value.first as? String
    }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let manifest = try? JSONSerialization.jsonObject(with: input) as? [String: Any],
      let targets = manifest["targets"] as? [[String: Any]] else {
    FileHandle.standardError.write(Data("Could not parse package description\n".utf8))
    exit(2)
}

var violations: [Violation] = []
for target in targets {
    guard let name = target["name"] as? String, featureImplementations.contains(name) else { continue }
    for dependency in dependencyNames(of: target) where featureImplementations.contains(dependency) && dependency != name {
        violations.append(Violation(target: name, dependency: dependency))
    }
}

if violations.isEmpty {
    print("Module rules OK: \(targets.count) targets checked")
} else {
    violations.forEach { print("error: \($0)") }
    exit(1)
}
```

Run it in CI for each feature package. The parsing is deliberately tolerant of the exact JSON shape of each dependency kind. Extend the same script with more rules: core modules must not depend on features, interfaces must not depend on implementations, and no target may depend on the app. Tools such as Tuist can also print or validate the graph, but a 40-line script checked into the repository is easy for everyone to read and change.

### Problem 3: Convert a protocol-based service into a dependency client and test one endpoint

You have `protocol FareService { func estimate(from: Place, to: Place) async throws -> Int; func surge(at: Place) async -> Double }` with a class implementation. Convert it into a struct-of-closures client with live and test values, and write a test for a view model where only `surge` matters.

#### Solution

```swift
import Foundation
import Observation
import Testing

struct FareClient: Sendable {
    var estimate: @Sendable (_ from: Place, _ to: Place) async throws -> Int
    var surge: @Sendable (_ at: Place) async -> Double
}

extension FareClient {
    /// Adapts the existing class, so the migration does not touch its internals.
    static func live(_ service: some FareService & Sendable) -> FareClient {
        FareClient(
            estimate: { try await service.estimate(from: $0, to: $1) },
            surge: { await service.surge(at: $0) }
        )
    }

    /// Every endpoint fails loudly unless a test overrides it.
    static let failing = FareClient(
        estimate: { _, _ in Issue.record("estimate not overridden"); return 0 },
        surge: { _ in Issue.record("surge not overridden"); return 1 }
    )
}

@MainActor
@Observable
final class SurgeBannerModel {
    private(set) var message: String?
    private let fares: FareClient
    init(fares: FareClient) { self.fares = fares }

    func refresh(at place: Place) async {
        let multiplier = await fares.surge(place)
        message = multiplier > 1.2 ? "Fares are \(multiplier.formatted())x higher nearby" : nil
    }
}

@MainActor
@Test func highSurgeShowsBanner() async {
    var client = FareClient.failing
    client.surge = { _ in 1.8 }                       // override only what this test needs
    let model = SurgeBannerModel(fares: client)
    await model.refresh(at: Place(id: "1", name: "Liberty"))
    #expect(model.message == "Fares are 1.8x higher nearby")
}
```

The adapter lets you migrate call sites gradually: existing code keeps the protocol, new code takes `FareClient`, and both use the same implementation. The `failing` value means a test that unexpectedly calls `estimate` reports an issue instead of silently returning a default, which is the same safety the swift-dependencies `testValue` gives. (In production code keep `Issue.record` out of the app target by placing `failing` in a test support module.)

## Recap

- DI: objects receive collaborators; prefer initialiser injection, use property injection only for system-created objects, method injection for per-call values.
- The composition root in the app target builds the graph; coordinators and routers are local roots for flows.
- Scope lifetimes: app, session (released on sign-out), flow, transient; global singletons leak user data between sessions.
- Containers are wiring tools at the root; calling them inside business code is a service locator.
- SwiftUI: initialisers for view models, `@Entry` keys and `@Environment(Type.self)` for view-layer values; swift-dependencies for task-local overrides in models and effects.
- Structs of `@Sendable` closures suit external-system clients; protocols suit rich domain abstractions.
- Modularise with feature interface and implementation modules, focused core modules, a wide and shallow graph, no feature-to-feature implementation imports.
- `package` access shares code within a package; access-level imports stop dependencies leaking; `Bundle.module` for resources.
- Static links are fast at launch but duplicate code and globals; dynamic frameworks cost launch time; mergeable libraries (Xcode 15+) give dynamic debug and merged release builds.
- Measure build times before and after; enforce module rules in CI; module count follows ownership and change frequency.
