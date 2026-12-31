---
title: Creational Patterns
summary: Singleton and its testing cost, factory method, abstract factory for white-label theming, builders for requests and views, prototype, and dependency injection as the modern way to create objects in Swift.
level: advanced
tags: [architecture, design-patterns, creational, singleton, factory, builder, dependency-injection, swift]
checked: 2026-12-23
---

## Overview

**Creational patterns** decide who creates an object, when, and with which collaborators. In an iOS codebase that question is everywhere: who builds the `URLSession` and its configuration, who creates the view model for a detail screen and passes it the repository, how one codebase produces five branded apps, how a test swaps the real analytics SDK for a spy.

Interviewers use creational patterns to probe:

- **Singletons**, because almost every iOS app has too many and almost every candidate has opinions. A senior answer explains `static let` initialisation, Swift 6 concurrency checking, and how to make a shared instance injectable without a big-bang rewrite.
- **Factories**, because coordinators, cell registration, white-label theming and `UIViewRepresentable` all use them.
- **Builders**, because Swift has default arguments, memberwise initialisers and result builders, so the classic Java builder is often unnecessary. Knowing when it still pays is a judgement question.
- **Dependency injection**, which is the creational pattern that matters most in modern apps, and its relationship with service locators and DI containers.

## How it works under the hood

### How `static let` and globals are initialised

A `static let` (or a global `let`) in Swift is **lazily initialised on first access** and the initialisation is **thread-safe**. The compiler emits an accessor that calls `swift_once` (built on `dispatch_once` on Apple platforms), so the initialiser runs exactly once even if two threads race to read it. That is why the idiomatic singleton is one line:

```swift
final class Analytics: Sendable {   // Swift 6 mode needs `Sendable` or isolation here, see below
    static let shared = Analytics()
    private init() {}
}
```

Two things this does **not** give you:

- Thread safety of the object's **state**. `swift_once` protects creation only. An unprotected `var events: [Event]` inside a singleton is a data race if two threads mutate it (Swift 6 mode rejects it in a `Sendable` class).
- Control over **when** it is created. The first caller pays the cost, which may be on the main thread during launch.

### Singletons under Swift 6 strict concurrency

Swift 6 language mode checks global and static state. A `static let shared` whose type is not `Sendable` and not isolated to an actor is an error: the compiler cannot prove that two concurrent tasks will not race on it. You have four honest fixes:

| Fix | When it fits | Cost |
| --- | --- | --- |
| Isolate to the main actor (`@MainActor final class`) | UI-facing state, most app services that are touched from views | Callers off the main actor must `await` |
| Make it an `actor` | Mutable shared state used from many tasks (token store, cache) | Every call is `await`; reentrancy to think about |
| Make it `Sendable` with internal locking (`Mutex` iOS 18+, `OSAllocatedUnfairLock` iOS 16+) | Hot, synchronous paths such as an in-memory cache | You own lock correctness; keep critical sections tiny |
| Make it immutable (`let` properties of `Sendable` types) | Configuration, `FormatStyle` values | None |

`nonisolated(unsafe) static let shared` silences the error without fixing anything. It is acceptable only for a type you have proven safe some other way, with a comment explaining how. In a codebase that uses Swift 6.2 approachable concurrency with default `MainActor` isolation, an unannotated singleton in an app target is already main-actor isolated, which is usually what you want for UI services and wrong for something a background task needs.

### Where Apple uses creational patterns

| Pattern | In Apple frameworks |
| --- | --- |
| Singleton (one instance only) | `UIApplication.shared`, `UIDevice.current`, `UIScreen.main` (discouraged since iOS 16 and deprecated in the iOS 26 SDK in favour of the window scene's screen) |
| Shared default instance (more can be created) | `URLSession.shared`, `FileManager.default`, `NotificationCenter.default`, `UserDefaults.standard` |
| Factory method | `UIView.layerClass`, `UICollectionViewLayout.layoutAttributesClass`, `UIViewRepresentable.makeUIView(context:)` and `makeCoordinator()`, `UIColor(named:)`, `UIFont.preferredFont(forTextStyle:)` |
| Class cluster (abstract factory in disguise) | `NSNumber`, `NSString`, `NSArray`: `NSNumber(value: true)` returns a private subclass chosen at runtime |
| Builder | `URLComponents`, `UIButton.Configuration`, `UIListContentConfiguration`, `NSAttributedString` via `AttributedString`, `@ViewBuilder` and every `@resultBuilder` |
| Prototype | `NSCopying` and `copy()`, every Swift value type, `UIListContentConfiguration.cell()` then mutate the copy |
| Abstract factory | SwiftUI styles (`ButtonStyle`, `ToggleStyle`, `LabelStyle`) produce a family of looks injected through the environment |

### Dependency injection as a creational pattern

Every creational pattern answers "who calls the initialiser". Dependency injection gives a uniform answer: **objects do not create their collaborators; one place, the composition root, creates everything and passes it down**. Factories and builders then become tools the composition root uses, not things scattered through features.

```mermaid
flowchart TD
  Root["Composition root: App or SceneDelegate"] --> Net["URLSession and APIClient"]
  Root --> Store["Persistence"]
  Root --> F["Screen factories"]
  Net --> F
  Store --> F
  F --> VM["View models"]
  VM --> V["Views and view controllers"]
```

## Code examples

### Singleton done safely in Swift 6

```swift
import Foundation
import Synchronization   // iOS 18+, macOS 15+

/// A process-wide in-memory image data cache.
/// Sendable because all mutable state sits behind a Mutex.
final class ImageDataCache: Sendable {
    static let shared = ImageDataCache()

    private let storage = Mutex<[URL: Data]>([:])
    private let limit: Int

    init(limit: Int = 200) { self.limit = limit }   // not private: tests create their own

    func data(for url: URL) -> Data? {
        storage.withLock { $0[url] }
    }

    func insert(_ data: Data, for url: URL) {
        storage.withLock { cache in
            // Simple bound: drops an arbitrary entry, not the least recently used one
            if cache[url] == nil, cache.count >= limit, let first = cache.keys.first { cache.removeValue(forKey: first) }
            cache[url] = data
        }
    }
}
```

The initialiser is deliberately **not** private. A "shared instance" that tests and previews can also create fresh is far easier to live with than a strict singleton. Make `init` private only when a second instance would be a bug, as with `UIApplication`.

For state touched from many tasks with async work in between, an actor is simpler:

```swift
actor AuthTokenStore {
    static let shared = AuthTokenStore()
    private var token: String?
    private var refreshTask: Task<String, any Error>?

    func validToken(refresh: @Sendable @escaping () async throws -> String) async throws -> String {
        if let token { return token }
        if let refreshTask { return try await refreshTask.value }   // join an in-flight refresh
        let task = Task { try await refresh() }
        refreshTask = task
        defer { refreshTask = nil }
        let newToken = try await task.value
        token = newToken
        return newToken
    }

    // Pass the token the server rejected, so a late 401 for an old token cannot drop a newer one
    func invalidate(_ rejected: String) { if token == rejected { token = nil } }
}
```

### Why shared instances hurt testing

```swift
// ❌ Hidden dependency: nothing in the signature says this talks to analytics or the network
@MainActor @Observable
final class ProductViewModel {
    func addToCart(_ id: String) async {
        try? await APIClient.shared.post("cart", body: ["id": id])
        Analytics.shared.track("add_to_cart", ["id": id])
    }
}
```

The costs are concrete:

- **Invisible dependencies.** You learn what a type needs by reading its body, not its initialiser.
- **Shared state between tests.** One test leaves a token in `AuthTokenStore.shared` and the next test passes or fails depending on order.
- **Parallel tests.** Swift Testing runs tests in parallel by default. Two tests that swap a global mock at the same time make each other flaky.
- **No substitution.** You cannot run the view model against a fake client without the real one being initialised first.

### Making a singleton injectable, step by step

You rarely get to delete a singleton used in 200 places. Migrate incrementally: extract a protocol, inject it with the shared instance as the **default**, and move call sites over time.

```swift
// Step 1: a protocol for what callers need
protocol EventTracking: Sendable {
    func track(_ name: String, _ properties: [String: String])
}

// Step 2: the existing singleton conforms (it must already be Sendable); no call site changes yet
extension Analytics: EventTracking {}

// Step 3: new and touched code receives it through the initialiser, defaulting to the shared instance
@MainActor @Observable
final class ProductViewModel {
    private let tracker: any EventTracking
    private let cart: any CartAdding

    init(tracker: any EventTracking = Analytics.shared, cart: any CartAdding) {
        self.tracker = tracker
        self.cart = cart
    }

    func addToCart(_ id: String) async {
        try? await cart.add(productID: id)
        tracker.track("add_to_cart", ["id": id])
    }
}

protocol CartAdding: Sendable { func add(productID: String) async throws }
```

For deep call stacks where threading a parameter through ten layers is impractical, a **task-local** override keeps tests isolated even when they run in parallel, because each test's value is bound to its own task tree:

```swift
enum Current {
    @TaskLocal static var tracker: any EventTracking = Analytics.shared
}

// Production code reads Current.tracker instead of Analytics.shared.
func logCheckoutStarted() { Current.tracker.track("checkout_started", [:]) }

// Test: the override applies only inside this task and its child tasks.
import Testing

final class SpyTracker: EventTracking, @unchecked Sendable {   // test-only; accessed from one task
    var names: [String] = []
    func track(_ name: String, _ properties: [String: String]) { names.append(name) }
}

@Test func checkoutStartIsTracked() {
    let spy = SpyTracker()
    Current.$tracker.withValue(spy) { logCheckoutStarted() }
    #expect(spy.names == ["checkout_started"])
}
```

> [!NOTE]
> Task-local values are inherited by child tasks and by unstructured `Task {}` created inside the scope, but **not** by `Task.detached`. That is a feature: a detached task explicitly opts out of the current context.

### Factory method

The factory method pattern lets a subclass or conformer decide which concrete type is created, while the caller works with the abstraction. UIKit's cleanest example is `layerClass`: `UIView` asks its own class which `CALayer` subclass to create as its backing layer.

```swift
import UIKit

final class GradientView: UIView {
    // UIView calls this factory method when it creates the backing layer.
    override class var layerClass: AnyClass { CAGradientLayer.self }

    private var gradientLayer: CAGradientLayer { layer as! CAGradientLayer }

    var colors: [UIColor] = [] {
        didSet { gradientLayer.colors = colors.map(\.cgColor) }
    }
}
```

The `as!` is safe because `layerClass` guarantees the type, and you avoid adding a sublayer and syncing its frame in `layoutSubviews`. `UIViewRepresentable.makeUIView(context:)` is the same idea in SwiftUI: the framework owns the lifecycle and calls your factory method when it needs the view.

In app architecture, the factory method most teams use is a **screen factory** that coordinators call. It keeps view controllers ignorant of how their dependencies are built.

```swift
import UIKit

struct Product: Sendable, Identifiable { let id: String; let name: String }

protocol ProductRepository: Sendable {
    func products() async throws -> [Product]
    func product(id: String) async throws -> Product
}

@MainActor
protocol ProductScreenFactory {
    func makeList(onSelect: @escaping (Product.ID) -> Void) -> UIViewController
    func makeDetail(id: Product.ID) -> UIViewController
}

@MainActor
struct LiveProductScreenFactory: ProductScreenFactory {
    let repository: any ProductRepository

    func makeList(onSelect: @escaping (Product.ID) -> Void) -> UIViewController {
        let viewModel = ProductListViewModel(repository: repository)
        return ProductListViewController(viewModel: viewModel, onSelect: onSelect)
    }

    func makeDetail(id: Product.ID) -> UIViewController {
        ProductDetailViewController(viewModel: ProductDetailViewModel(id: id, repository: repository))
    }
}

@MainActor
final class ProductCoordinator {
    private let navigation: UINavigationController
    private let factory: any ProductScreenFactory

    init(navigation: UINavigationController, factory: any ProductScreenFactory) {
        self.navigation = navigation
        self.factory = factory
    }

    func start() {
        let list = factory.makeList { [weak self] id in self?.showDetail(id) }
        navigation.setViewControllers([list], animated: false)
    }

    private func showDetail(_ id: Product.ID) {
        navigation.pushViewController(factory.makeDetail(id: id), animated: true)
    }
}
```

`ProductListViewModel`, `ProductListViewController` and the detail types are ordinary classes that take their dependencies in `init`. In tests you give the coordinator a factory that returns plain `UIViewController` instances and assert on the navigation stack.

Smaller **static factory methods** are just as useful and need no protocol:

```swift
extension JSONDecoder {
    static func api() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}

extension URLSessionConfiguration {
    static func api(timeout: TimeInterval = 20) -> URLSessionConfiguration {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = timeout
        config.waitsForConnectivity = true
        config.httpAdditionalHeaders = ["Accept": "application/json"]
        return config
    }
}
```

### Abstract factory: white-label theming

An abstract factory creates a **family of related objects** that must match each other. A white-label app shipped to several brands is the textbook case: each brand needs buttons, colours, fonts, logos and empty-state illustrations that belong together, and mixing brand A's button with brand B's palette is a bug.

```swift
import UIKit

enum EmptyState { case noResults, offline, noOrders }

@MainActor
protocol BrandKit {
    var name: String { get }
    var primaryColor: UIColor { get }
    func makePrimaryButton(title: String) -> UIButton
    func makeLogoView() -> UIView
    func illustration(for state: EmptyState) -> UIImage?
}

@MainActor
struct HarbourBrand: BrandKit {
    let name = "Harbour"
    let primaryColor = UIColor(red: 0.05, green: 0.36, blue: 0.55, alpha: 1)

    func makePrimaryButton(title: String) -> UIButton {
        var config = UIButton.Configuration.filled()
        config.title = title
        config.baseBackgroundColor = primaryColor
        config.cornerStyle = .capsule
        return UIButton(configuration: config)
    }

    func makeLogoView() -> UIView { UIImageView(image: UIImage(named: "harbour-logo")) }

    func illustration(for state: EmptyState) -> UIImage? {
        switch state {
        case .noResults: UIImage(named: "harbour-empty-search")
        case .offline:   UIImage(named: "harbour-offline")
        case .noOrders:  UIImage(named: "harbour-no-orders")
        }
    }
}

@MainActor
struct MeadowBrand: BrandKit {
    let name = "Meadow"
    let primaryColor = UIColor.systemGreen

    func makePrimaryButton(title: String) -> UIButton {
        var config = UIButton.Configuration.borderedProminent()
        config.title = title
        config.baseBackgroundColor = primaryColor
        config.cornerStyle = .medium
        return UIButton(configuration: config)
    }

    func makeLogoView() -> UIView { UIImageView(image: UIImage(named: "meadow-logo")) }
    func illustration(for state: EmptyState) -> UIImage? { UIImage(named: "meadow-\(state)") }
}

// Chosen once, at the composition root, from a build setting set per target or scheme.
@MainActor
enum BrandResolver {
    static func current(bundle: Bundle = .main) -> any BrandKit {
        switch bundle.object(forInfoDictionaryKey: "BrandID") as? String {
        case "meadow": MeadowBrand()
        default:       HarbourBrand()
        }
    }
}
```

Screens receive `any BrandKit` and never check which brand they are in. Adding a brand is a new conformer plus an asset catalog, with no `if brand == ...` scattered through features.

> [!SENIOR]
> Decide what varies at **build time** and what varies at **run time**. Bundle IDs, entitlements, app icons, push certificates and which SDKs are linked must be per target or per `xcconfig`. Colours, copy and feature toggles can be runtime data from a brand config file or remote config, which means one binary can be tested once. An abstract factory is the seam that lets you move a decision from compile time to run time later without touching features.

### Builder: a value-type request builder

Swift's default arguments and memberwise initialisers remove the need for most builders. A builder still pays when construction is **multi-step, validated, or reused as a template**. `URLRequest` construction is a good example: base URL, path, query, headers, body encoding and timeout, with auth headers shared across hundreds of requests.

```swift
import Foundation

enum HTTPMethod: String, Sendable { case get = "GET", post = "POST", put = "PUT", delete = "DELETE" }

enum RequestBuilderError: Error, Equatable { case invalidURL }

struct RequestBuilder: Sendable {
    private var components: URLComponents
    private var method: HTTPMethod = .get
    private var headers: [String: String] = [:]
    private var body: Data?
    private var timeout: TimeInterval = 30

    init(baseURL: URL) {
        components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) ?? URLComponents()
    }

    func path(_ path: String) -> Self {
        var copy = self
        let base = copy.components.path.isEmpty ? "/" : copy.components.path   // with a host, the path must start with "/"
        copy.components.path = (base as NSString).appendingPathComponent(path)
        return copy
    }

    func method(_ method: HTTPMethod) -> Self { var copy = self; copy.method = method; return copy }

    func query(_ name: String, _ value: String?) -> Self {
        guard let value else { return self }
        var copy = self
        copy.components.queryItems = (copy.components.queryItems ?? []) + [URLQueryItem(name: name, value: value)]
        return copy
    }

    func header(_ name: String, _ value: String) -> Self {
        var copy = self
        copy.headers[name] = value
        return copy
    }

    func jsonBody(_ value: some Encodable, encoder: JSONEncoder = JSONEncoder()) throws -> Self {
        var copy = self
        copy.body = try encoder.encode(value)
        copy.headers["Content-Type"] = "application/json"
        return copy
    }

    func timeout(_ seconds: TimeInterval) -> Self { var copy = self; copy.timeout = seconds; return copy }

    func build() throws(RequestBuilderError) -> URLRequest {
        guard let url = components.url else { throw .invalidURL }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method.rawValue
        request.httpBody = body
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        return request
    }
}

// The partially configured builder is a reusable template, because it is a value type.
let api = RequestBuilder(baseURL: URL(string: "https://api.example.com/v2")!)
    .header("Accept", "application/json")
    .timeout(15)

let search = try api.path("search").query("q", "coffee").query("page", "2").build()
let rate = try api.path("orders/42/rating").method(.post).jsonBody(["stars": 5]).build()
```

Because every step returns a modified copy, `api` is never mutated, the builder is `Sendable`, and you can hand the base template to many tasks safely. The typed `throws(RequestBuilderError)` (Swift 6) tells callers exactly what can fail.

### Builder at the language level: result builders

`@resultBuilder` (Swift 5.4) is a compiler-supported builder: the compiler rewrites a closure's statements into calls to your static `build...` methods. `@ViewBuilder` is the one you use every day. Writing your own is worth it for declarative construction of a tree, such as menus:

```swift
import UIKit

@resultBuilder
enum MenuBuilder {
    static func buildExpression(_ element: UIMenuElement) -> [UIMenuElement] { [element] }
    static func buildBlock(_ parts: [UIMenuElement]...) -> [UIMenuElement] { parts.flatMap { $0 } }
    static func buildOptional(_ part: [UIMenuElement]?) -> [UIMenuElement] { part ?? [] }
    static func buildEither(first part: [UIMenuElement]) -> [UIMenuElement] { part }
    static func buildEither(second part: [UIMenuElement]) -> [UIMenuElement] { part }
    static func buildArray(_ parts: [[UIMenuElement]]) -> [UIMenuElement] { parts.flatMap { $0 } }
}

@MainActor
func makeMenu(title: String = "", @MenuBuilder _ children: () -> [UIMenuElement]) -> UIMenu {
    UIMenu(title: title, children: children())
}

@MainActor
func orderMenu(canCancel: Bool, recentAddresses: [String]) -> UIMenu {
    makeMenu {
        UIAction(title: "Share receipt", image: UIImage(systemName: "square.and.arrow.up")) { _ in }
        if canCancel {
            UIAction(title: "Cancel order", attributes: .destructive) { _ in }
        }
        makeMenu(title: "Deliver to") {
            for address in recentAddresses { UIAction(title: address) { _ in } }
        }
    }
}
```

### Prototype: copying a configured instance

The prototype pattern creates new objects by copying an existing, configured one. In Swift, **every value type is a prototype**: assignment copies, and copy-on-write keeps it cheap for arrays, dictionaries and strings. UIKit's configuration APIs are designed this way:

```swift
import UIKit

@MainActor
func configure(_ cell: UICollectionViewListCell, title: String, isUnread: Bool) {
    var content = cell.defaultContentConfiguration()  // a fully styled prototype, returned by value
    content.text = title
    content.textProperties.font = isUnread ? .preferredFont(forTextStyle: .headline)
                                           : .preferredFont(forTextStyle: .body)
    cell.contentConfiguration = content               // assigning copies again
}
```

For reference types, the Objective-C route is `NSCopying`, and it needs care: you must decide which properties are deep-copied and which are shared.

```swift
final class DrawingLayer: NSObject, NSCopying {
    var strokes: [[CGPoint]] = []      // value type: copied
    var style: StrokeStyle             // reference type: must decide

    init(style: StrokeStyle) { self.style = style }

    func copy(with zone: NSZone? = nil) -> Any {
        let copy = DrawingLayer(style: style.copy() as! StrokeStyle)  // deep copy, so edits do not leak
        copy.strokes = strokes
        return copy
    }
}

final class StrokeStyle: NSObject, NSCopying {
    var width: CGFloat = 2
    func copy(with zone: NSZone? = nil) -> Any { let s = StrokeStyle(); s.width = width; return s }
}
```

If you find yourself writing `NSCopying` in new Swift code, ask whether the type should be a struct.

### Dependency injection: the composition root

The modern creational tool is not a pattern you sprinkle around; it is one place that builds the object graph. In a SwiftUI app:

```swift
import SwiftUI

@MainActor
final class AppDependencies {
    let session: URLSession
    let productRepository: any ProductRepository

    init(config: AppConfig) {
        session = URLSession(configuration: .api())
        productRepository = RemoteProductRepository(session: session, baseURL: config.baseURL)
    }

    // Factories close over shared dependencies, so screens never build infrastructure.
    func makeProductListModel() -> ProductListViewModel {
        ProductListViewModel(repository: productRepository)
    }
}

struct AppConfig { let baseURL: URL }

@main
struct ShopApp: App {
    @State private var dependencies = AppDependencies(
        config: AppConfig(baseURL: URL(string: "https://api.example.com")!)
    )

    var body: some Scene {
        WindowGroup {
            // The view keeps the model in @State, so a model built by a later body run is discarded
            ProductListView(model: dependencies.makeProductListModel())
        }
    }
}
```

`RemoteProductRepository` conforms to `ProductRepository` from earlier. In a UIKit app the same root lives in `SceneDelegate.scene(_:willConnectTo:options:)`, which builds the dependencies and the first coordinator. For SwiftUI-only cross-cutting values, environment injection with `@Entry` (introduced with the iOS 18 SDK; because it is a macro it also works on older deployment targets) is the idiomatic tool.

### Service locator versus dependency injection

```swift
// Service locator: objects ask a global registry for what they need
@MainActor
final class Services {
    static let shared = Services()
    private var factories: [ObjectIdentifier: () -> Any] = [:]

    func register<T>(_ type: T.Type, factory: @escaping () -> T) {
        factories[ObjectIdentifier(type)] = factory
    }

    func resolve<T>(_ type: T.Type = T.self) -> T {
        guard let make = factories[ObjectIdentifier(type)], let value = make() as? T else {
            fatalError("No registration for \(T.self)")   // found at run time, not compile time
        }
        return value
    }
}

// The dependency is hidden inside the type:
// let repo: any ProductRepository = Services.shared.resolve()
```

| Concern | Service locator | Dependency injection |
| --- | --- | --- |
| Where dependencies are visible | Inside method bodies | In the initialiser signature |
| Missing dependency | Crash or error at run time | Compile error |
| Tests | Register fakes in a global, risk of cross-test leaks under parallel tests | Pass fakes in |
| Boilerplate | Low, especially in deep graphs | Higher; factories and roots to maintain |
| Typical tools | Swinject used with `resolve` everywhere, hand-rolled registries | Hand-written composition root, Needle (compile-time, code generation), swift-dependencies (task-local based) |

A DI container is not automatically a service locator. Swinject used **only** in the composition root is DI; Swinject's `resolve` called from inside view models is a service locator.

## Pitfalls and interview traps

> [!TRAP]
> "`static let shared` makes my singleton thread-safe." It makes **creation** thread-safe through `swift_once`. Mutable state inside the instance still needs an actor, a lock or main-actor isolation, and Swift 6 will tell you so.

> [!TRAP]
> "Add `nonisolated(unsafe)` to fix the Swift 6 error on my shared instance." That only silences the checker. If the type has mutable state, you still have a data race, now hidden. Fix it with isolation, an actor, a lock or immutability.

> [!WARNING]
> Heavy work in a singleton's initialiser runs on whichever thread touches it first. If that is `application(_:didFinishLaunchingWithOptions:)`, you add to launch time. If it is a background thread, a UIKit call inside the initialiser crashes or warns. Keep initialisers cheap and do setup explicitly.

> [!TRAP]
> "Builder is a must for objects with many parameters." In Swift, default argument values and memberwise initialisers already give you named, optional parameters. Use a builder only for multi-step construction, validation across fields, or a reusable template.

> [!TRAP]
> Confusing factory method with abstract factory. Factory method is **one** creation method that a subclass or conformer overrides (`layerClass`). Abstract factory is an **interface for a family** of related objects that must match (`BrandKit`).

> [!WARNING]
> Global mocks for singletons (`APIClient.shared = MockClient()`) break as soon as tests run in parallel, which Swift Testing does by default. Use initialiser injection or task-local overrides, because `.serialized` only orders the tests inside one suite: other suites still run alongside it and see the same global.

## Interview questions

### Q1. How do you write a singleton in Swift, and is it thread-safe?

The idiomatic form is a `final class` with `static let shared = Type()` and, if a second instance must never exist, a `private init()`. Swift initialises a `static let` lazily on first access, and the generated accessor uses `swift_once`, which is `dispatch_once` underneath on Apple platforms, so creation happens exactly once even under concurrent access.

That covers creation only. Any mutable state inside the instance is shared by the whole process, so it needs protection: main-actor isolation for UI-facing services, an `actor` for state used across tasks, or a lock such as `Mutex` (iOS 18+) or `OSAllocatedUnfairLock` (iOS 16+) for hot synchronous paths. In Swift 6 language mode the compiler enforces this: a `static let` of a non-`Sendable`, non-isolated type is an error.

I also question whether it should be a singleton at all. Most "singletons" are really shared default instances, like `URLSession.shared`, and I keep their initialiser accessible so tests and previews can make their own.

### Q2. What changed for singletons with Swift 6 strict concurrency?

Swift 6 checks global and static variables for data races. A `static let shared = Cache()` where `Cache` has mutable state and is neither `Sendable` nor isolated is an error ("not concurrency-safe"), because any task could access it concurrently. `static var` globals are errors unless isolated.

The fixes map to the nature of the type. UI services become `@MainActor`; callers off the main actor then need `await`. Shared mutable state used from many tasks becomes an `actor`. Hot synchronous caches become `final class ...: Sendable` with a `Mutex` or atomic inside. Pure configuration becomes immutable `let` properties of `Sendable` types. `nonisolated(unsafe)` exists for cases you can prove safe some other way, but it is a promise to the compiler, not a fix.

With Swift 6.2's approachable concurrency and default `MainActor` isolation in new app targets, unannotated singletons in the app module are main-actor isolated automatically. That is right for most app services, but a cache used from a background image decoding task then needs to be `nonisolated` and `Sendable` explicitly.

### Q3. Why do singletons hurt testability, concretely?

Four reasons. First, they are **hidden dependencies**: a view model that calls `APIClient.shared` inside a method does not declare that dependency, so a test does not know what it must control. Second, they hold **shared state across tests**: a token cached by one test changes the result of another, which gives order-dependent failures. Third, **parallel execution**: Swift Testing runs tests in parallel by default, and swapping a global mock in one test affects another running at the same time, which shows up as flaky CI. Fourth, **no substitution**: if the type is concrete and its initialiser is private, you cannot run the code against a fake at all, and the real instance may hit the network or the keychain.

The fix is not "never share an instance". Sharing one `URLSession` or one image cache across the app is correct. The fix is to make the **consumer** depend on a protocol injected through its initialiser, with the shared instance passed in by the composition root. Sharing is then a wiring decision, not something baked into every call site.

### Q4. How would you make an existing singleton injectable without touching 200 call sites at once?

Incrementally. First, extract a protocol for what callers actually use, `EventTracking` with `track(_:_:)`, and make the singleton conform in an extension. Nothing changes at call sites yet. Second, for new code and every file touched for other reasons, take the protocol through the initialiser with the shared instance as the **default argument**: `init(tracker: any EventTracking = Analytics.shared)`. Production behaviour is identical, and tests can now pass a spy. Third, add a lint rule (a SwiftLint custom regex rule) that flags new `Analytics.shared` usages outside the composition root so the number only goes down.

For deep call chains where adding a parameter is impractical, a `@TaskLocal` holder (`Current.tracker`) defaulting to the shared instance gives per-test overrides that are safe under parallel tests, because each override is bound to the test's task tree. Once usage is low enough, remove the default argument so the composition root must pass it explicitly, and finally consider making the initialiser the only way in.

### Q5. What is the difference between `UIApplication.shared` and `URLSession.shared`?

`UIApplication.shared` is a **true singleton**: UIKit creates exactly one instance per process in `UIApplicationMain`, and trying to create another raises an exception. It represents something that genuinely exists once, the running app.

`URLSession.shared` is a **shared default instance**: a convenient, preconfigured session, but you can create as many `URLSession` objects as you like with your own configuration and delegate. The shared one has no session delegate and you cannot change its configuration, which is exactly why production networking code usually creates its own session with timeouts, caching policy, `waitsForConnectivity` and possibly certificate pinning through a delegate.

The distinction matters for design. Most of your own "singletons" should be shared defaults: one instance wired by the composition root, but creatable in tests. Reserve private initialisers for real process-wide uniqueness.

### Q6. Explain factory method versus abstract factory with iOS examples.

**Factory method** is a single creation method that subclasses or conformers override to choose the concrete type, while the caller works with the base type. `UIView.layerClass` is the purest UIKit example: `UIView` calls `type(of: self).layerClass` to create its backing layer, and a `GradientView` overrides it to return `CAGradientLayer`. `UIViewRepresentable.makeUIView(context:)` and `makeCoordinator()` are factory methods that SwiftUI calls at the right point in the lifecycle. In app code, a `ScreenFactory.makeDetail(id:)` used by a coordinator is a factory method.

**Abstract factory** is an interface for creating a **family** of related objects that must be consistent. A white-label `BrandKit` with `makePrimaryButton`, `makeLogoView`, `primaryColor` and `illustration(for:)` is one: each brand's conformer produces parts that match each other. SwiftUI's styles behave like an abstract factory too: `.buttonStyle(.borderedProminent)` sets a factory in the environment that every `Button` below uses to build its appearance.

The difference is scope: one product with a variation point versus a consistent family of products.

### Q7. Where do UIKit and SwiftUI use creational patterns that you rely on daily?

Factory methods: `layerClass`, `UICollectionViewLayout.layoutAttributesClass`, `UIViewRepresentable.makeUIView` and `makeCoordinator`, `UIFont.preferredFont(forTextStyle:)`, `UIColor(named:)`. Cell dequeueing is a factory backed by a pool: `dequeueConfiguredReusableCell(using:for:item:)` either reuses or creates a cell from a registration.

Builders: `URLComponents` assembles URLs safely; `UIButton.Configuration` and `UIListContentConfiguration` are value-type builders you mutate then apply; `@ViewBuilder` is a result builder that turns your `body` statements into a tree of `TupleView` (`TupleContent` with an iOS 27 target) and `_ConditionalContent`.

Prototypes: `defaultContentConfiguration()` returns a styled configuration by value for you to adjust; every Swift value type copies on assignment.

Class clusters, a Foundation form of abstract factory: `NSNumber(value:)`, `NSString` and `NSArray` return private subclasses optimised for the content, such as tagged pointers for small numbers.

Shared instances: `URLSession.shared`, `FileManager.default`, `NotificationCenter.default`, `UserDefaults.standard`.

### Q8. When is a builder justified in Swift, given default arguments and memberwise initialisers?

Usually it is not. A struct with defaulted properties and a memberwise initialiser already gives named, optional parameters with compile-time checking, which is what Java builders exist to simulate.

A builder pays off in three cases. **Multi-step construction with validation across fields**: a `URLRequest` needs a valid URL from components, consistent `Content-Type` for its body, and a method, and the final `build()` is where you validate. **Reusable templates**: a value-type builder configured with base URL, auth headers and timeout can be copied and extended for each request, which is the prototype and builder patterns working together. **Declarative tree construction**: result builders give a DSL for menus, attributed strings, layouts or test fixtures that reads like the structure it produces.

I prefer value-type builders whose methods return a modified copy (`func header(...) -> Self`). They are `Sendable`, a partially built template can be shared safely, and there is no "forgot to reset the builder" bug.

### Q9. What is a result builder and how does the compiler use it?

A result builder is a type annotated with `@resultBuilder` that provides static methods such as `buildBlock`, `buildExpression`, `buildOptional`, `buildEither(first:)`, `buildEither(second:)`, `buildArray` and `buildLimitedAvailability`. When a closure or function body is marked with that builder, the compiler rewrites each statement into calls to those methods: expressions go through `buildExpression`, an `if` without `else` becomes `buildOptional`, `if`/`else` and `switch` become nested `buildEither` calls, and `for` loops become `buildArray`.

`@ViewBuilder` is the main example. A `body` with two views becomes `buildBlock(a, b)`, producing a `TupleView` (`TupleContent` when you target iOS 27), and an `if`/`else` becomes `_ConditionalContent<A, B>`. That is why SwiftUI view types are long nested generics and why branches produce **structurally different** views with different identity.

Costs: complex builder bodies slow down type checking, which Xcode 27's unified `@ContentBuilder` reduces for SwiftUI code, and compiler diagnostics inside builders can point at the wrong line. Keep builder bodies small and extract subviews or helper functions.

### Q10. How does the prototype pattern look in Swift compared with Objective-C?

In Objective-C, prototype means `NSCopying`: you implement `copyWithZone:` and decide for each property whether to share or deep-copy. Mistakes are common, for example a shallow copy that shares a mutable array so edits to the copy leak into the original. `NSMutableCopying` adds `mutableCopy` for class clusters.

In Swift, value types make prototype the default behaviour. Assigning a struct copies it, and the standard library's copy-on-write collections share storage until one side mutates, so copying a configured value is cheap. UIKit's modern APIs lean on this: `cell.defaultContentConfiguration()` returns a fully styled configuration that you modify and assign back, and `UIButton.Configuration.filled()` returns a template you adjust.

So in Swift I rarely implement prototype explicitly. I model configurable things as structs, expose static templates (`static let compact = CardStyle(...)`), and derive variants by copying and changing one property. I reach for `NSCopying` only when interoperating with Objective-C APIs that require it, such as custom keys in an `NSDictionary`, which copies its keys.

### Q11. Service locator or dependency injection? Defend your choice.

I default to constructor dependency injection with a hand-written composition root, and I accept a service locator only in narrow, controlled places.

DI makes dependencies visible in the initialiser, so a reader and a test know exactly what a type needs; a missing dependency is a compile error; and tests pass fakes directly, which stays safe under parallel test execution. The cost is wiring: factories and a root to maintain, and long initialisers in deep graphs.

A service locator removes the wiring, but every type can reach anything, dependencies are discovered by reading method bodies, missing registrations crash at run time, and tests must mutate a global registry, which leaks between tests running in parallel.

Middle grounds exist and I would pick by team size. Point-Free's swift-dependencies uses task-local storage, so overrides are scoped to a task and safe in parallel tests, with compile-time keys. Compile-time containers with code generation, such as Uber's Needle, validate the graph at build time. A runtime container like Swinject is fine if `resolve` is only called in the composition root.

### Q12. Where should objects be created in a large iOS app?

In a **composition root**: one place per app, or per scene and per feature module, that knows concrete types and builds the graph. For SwiftUI that is the `App` struct (or an `AppDependencies` object it holds in `@State`); for UIKit it is `SceneDelegate.scene(_:willConnectTo:options:)`, which builds dependencies and starts the root coordinator.

Below the root, features receive **factories** rather than infrastructure. A coordinator gets a `ScreenFactory` that closes over the repositories; a SwiftUI parent gets a closure `makeDetail: (Item.ID) -> DetailModel`. Feature modules export a small public entry point (`ProfileFeature.makeRoot(dependencies:)`) that takes a dependencies struct of protocols, so each feature has its own mini root and the app root only assembles features.

The rule I enforce in review: no `URLSession(...)`, `UserDefaults.standard`, `.shared` or concrete repository initialisers inside views, view models or view controllers. If a type needs it, it arrives through `init`. That keeps creation in one place and makes swapping implementations (a mock server for UI tests, a different backend per brand) a change to one file.

### Q13. How do you create a dependency that needs asynchronous setup, such as a database or remote config?

Do not hide async work in a synchronous initialiser or a lazily initialised singleton. Swift initialisers can be `async`, so give the type an async factory: `static func open(at url: URL) async throws -> Database` or an `async throws` initialiser, and make the composition root await it.

That forces a decision about the launch flow, which is the real design question. Typically the root view shows a lightweight launch state while an `AppBootstrapper` awaits the database, migrations and cached remote config with a short timeout, then builds the main dependency graph and swaps the root. Remote config should start from cached or bundled defaults so the app never blocks on the network at launch, and fetch fresh values in the background for the next session.

If some features can start before setup completes, inject an actor that owns the setup task and lets callers `await` readiness: callers that need the database wait on one shared `Task`, and nobody triggers setup twice. What I avoid is a singleton that starts async work in `init` and exposes a half-initialised object; it creates races that only appear on slow devices.

### Q14. When would you adopt a DI container rather than hand-written wiring?

When the cost of manual wiring is real and measurable: many feature modules, dozens of developers, and a graph where adding a dependency to a leaf type means editing five intermediate initialisers. Even then, I want the container's benefits without turning it into a service locator.

Criteria I use: **compile-time safety** (does a missing dependency fail the build or crash at launch?), **scoping** (app, session, screen lifetimes, and clearing session-scoped objects on logout), **test overrides** that are safe under parallel tests, **build-time cost** of any code generation, and **debuggability** (can a new engineer find where an object is created?).

For a mid-sized app I usually keep hand-written roots plus per-feature dependency structs; it is boring and transparent. For large modular apps, a compile-time solution or a task-local based library is a good trade. A runtime container is acceptable if `resolve` is confined to composition roots and a launch-time test resolves every registration so misconfiguration fails CI instead of production.

### Q15. Design object creation for one codebase that ships ten branded apps.

I split variation by when it can change. **Build-time** variation goes into one Xcode target per brand (or one target with per-brand `xcconfig` files and schemes): bundle ID, display name, app icon, entitlements, push and associated domains, which SDKs are linked, and a `BrandID` key in `Info.plist`. **Run-time** variation goes into data: a brand configuration file in each brand's bundle (colours, fonts, copy, feature flags, API base URL), optionally overridden by remote config.

In code, the composition root reads `BrandID` once and builds a `BrandKit` abstract factory that produces the matching family: palette, typography, button styles, illustrations and any brand-specific screen variants. Feature modules depend only on the `BrandKit` protocol from a design system module, so no feature contains `if brand == ...`. SwiftUI screens receive the theme through the environment; UIKit screens get it from their factory.

For quality, I add a snapshot test matrix that renders key screens for every brand in light and dark mode, a CI job that builds every brand target, and a lint rule that forbids brand checks outside the design system module. Adding brand eleven should be an asset catalog, a config file and a target, with no feature code changes.

## Problem solving

### Problem 1: Make a hard-wired analytics singleton testable

The app has `final class Analytics { static let shared = Analytics(); private init() {}; func track(_ name: String) }` called from 200 places, including `CheckoutViewModel.placeOrder()`. Write the smallest change that lets you test "placing an order tracks `order_placed` once" with Swift Testing, safely in parallel, without changing other call sites.

#### Solution

```swift
import Foundation
import Observation

// 1. Existing type, untouched apart from conformance
final class Analytics: Sendable {
    static let shared = Analytics()
    private init() {}
    func track(_ name: String) { /* sends to SDK */ }
}

// 2. Consumer-facing protocol, and the singleton conforms
protocol EventTracking: Sendable { func track(_ name: String) }
extension Analytics: EventTracking {}

protocol OrderPlacing: Sendable { func placeOrder() async throws }

// 3. Inject with the shared instance as default, so other call sites keep compiling
@MainActor @Observable
final class CheckoutViewModel {
    private(set) var isPlaced = false
    private let orders: any OrderPlacing
    private let tracker: any EventTracking

    init(orders: any OrderPlacing, tracker: any EventTracking = Analytics.shared) {
        self.orders = orders
        self.tracker = tracker
    }

    func placeOrder() async {
        do {
            try await orders.placeOrder()
            isPlaced = true
            tracker.track("order_placed")
        } catch {
            tracker.track("order_failed")
        }
    }
}

// 4. Test with a per-test spy; no globals, so parallel execution is safe
import Testing

actor TrackerSpy: EventTracking {
    private(set) var events: [String] = []
    nonisolated func track(_ name: String) { Task { await record(name) } }
    private func record(_ name: String) { events.append(name) }
}

struct AcceptingOrders: OrderPlacing { func placeOrder() async throws {} }

final class RecordingTracker: EventTracking, @unchecked Sendable {
    // Simple synchronous spy guarded by a lock; avoids the async hop of the actor version.
    private let lock = NSLock()
    private var storage: [String] = []
    var events: [String] { lock.withLock { storage } }
    func track(_ name: String) { lock.withLock { storage.append(name) } }
}

@MainActor
@Test func placingOrderTracksOnce() async {
    let tracker = RecordingTracker()
    let vm = CheckoutViewModel(orders: AcceptingOrders(), tracker: tracker)

    await vm.placeOrder()

    #expect(vm.isPlaced)
    #expect(tracker.events == ["order_placed"])
}
```

The actor spy is shown for contrast: because `track` is synchronous in the protocol, an actor must hop with an unstructured `Task`, which makes the assertion racy. The lock-based spy records synchronously, so the assertion is deterministic. The default argument means none of the other 199 call sites change; you migrate them as you touch them.

### Problem 2: A per-environment `URLSession` factory

Write a factory that builds the networking stack for `debug`, `staging` and `production`. Debug should log requests through a custom `URLProtocol`, staging and production should use the same session configuration with different base URLs, and UI tests should be able to inject a stub `URLProtocol` that returns canned responses. Show the stub.

#### Solution

```swift
import Foundation

enum AppEnvironment: String, Sendable {
    case debug, staging, production, uiTest

    var baseURL: URL {
        switch self {
        case .debug, .staging, .uiTest: URL(string: "https://staging.api.example.com")!
        case .production:               URL(string: "https://api.example.com")!
        }
    }

    static func fromProcess(_ info: ProcessInfo = .processInfo) -> AppEnvironment {
        if info.arguments.contains("-ui-testing") { return .uiTest }
        #if DEBUG
        return .debug
        #else
        // Info.plist value set per build configuration; installed apps get no custom environment variables
        let name = Bundle.main.object(forInfoDictionaryKey: "AppEnvironment") as? String
        return name.flatMap(AppEnvironment.init(rawValue:)) ?? .production
        #endif
    }
}

struct APIClient: Sendable {
    let session: URLSession
    let baseURL: URL
}

enum NetworkFactory {
    static func makeClient(for environment: AppEnvironment) -> APIClient {
        let configuration = URLSessionConfiguration.api()          // shared static factory from above
        switch environment {
        case .debug:
            configuration.protocolClasses = [LoggingURLProtocol.self] + (configuration.protocolClasses ?? [])
        case .uiTest:
            configuration.protocolClasses = [StubURLProtocol.self]
            configuration.urlCache = nil
        case .staging, .production:
            break
        }
        return APIClient(session: URLSession(configuration: configuration), baseURL: environment.baseURL)
    }
}

/// Returns canned JSON for known paths; everything else is a 404. Used by UI tests.
final class StubURLProtocol: URLProtocol {
    // UI tests run in another process, so the test passes path-to-JSON pairs in app.launchEnvironment["STUBS"]
    static let responses: [String: Data] = {
        let json = Data((ProcessInfo.processInfo.environment["STUBS"] ?? "{}").utf8)
        let bodies = (try? JSONDecoder().decode([String: String].self, from: json)) ?? [:]
        return bodies.mapValues { Data($0.utf8) }
    }()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let path = request.url?.path ?? ""
        let body = Self.responses[path]
        let response = HTTPURLResponse(url: request.url!, statusCode: body == nil ? 404 : 200,
                                       httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if let body { client?.urlProtocol(self, didLoad: body) }
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// Logs and passes through. `canInit` can run more than once per request, so lines may repeat;
/// a real implementation would forward with its own URLSession.
final class LoggingURLProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool {
        print("[net]", request.httpMethod ?? "GET", request.url?.absoluteString ?? "")
        return false   // log only; let the default handlers load it
    }
}
```

Explanation: the environment is resolved once at the composition root, and `NetworkFactory` is the only place that knows how sessions differ. Features receive an `APIClient` and never check the environment. `URLProtocol` is the system's own extension point for intercepting loading (a chain of responsibility, covered in behavioural patterns), so UI tests get deterministic data without a mock server. The stub responses are an immutable `static let` read once from the launch environment, because a UI test cannot set a static in the app's process; immutability also means no lock and no `nonisolated(unsafe)`.

## Recap

- `static let shared` is lazy and created once via `swift_once`; the object's mutable state still needs an actor, a lock or main-actor isolation.
- Swift 6 rejects non-`Sendable`, non-isolated globals; fix with isolation, actors, `Mutex` or immutability, not `nonisolated(unsafe)`.
- Prefer shared default instances with accessible initialisers over strict singletons; reserve private `init` for real uniqueness.
- Migrate singletons incrementally: protocol, conformance, injected default argument, lint rule; use `@TaskLocal` for deep stacks and parallel-safe test overrides.
- Factory method is one overridable creation point (`layerClass`, `makeUIView`, screen factories); abstract factory builds a matching family (`BrandKit`, SwiftUI styles).
- Builders pay for multi-step validated construction, reusable templates and DSLs; value-type builders returning copies are `Sendable` and double as prototypes.
- Swift value types are prototypes by default; `NSCopying` is for Objective-C interop and needs deliberate deep-copy decisions.
- Dependency injection with a composition root is the modern creational tool; service locators hide dependencies and fail at run time.
- Async-initialised dependencies get async factories and an explicit launch state, never a half-initialised singleton.
