---
title: SOLID & Design Principles
summary: SOLID, DRY, KISS, YAGNI, composition, the Law of Demeter, cohesion and coupling and protocol-oriented design, each shown as a real Swift violation, its refactor and what it does for your tests.
level: advanced
tags: [architecture, solid, design-principles, protocol-oriented, swift, code-review]
checked: 2026-12-23
---

## Overview

Design principles are rules of thumb for one goal: **keeping the cost of change low**. A codebase where a new payment method touches 14 files, where a view model cannot be tested without a network, or where renaming a property in the profile model breaks checkout has a design problem, and principles give you the vocabulary to name it and fix it.

Interviewers ask about SOLID and friends for three reasons:

- It is a quick filter. Many candidates can recite the acronym; fewer can show a violation from their own code, refactor it, and explain what the refactor bought in tests and team velocity.
- It tests whether you understand Swift's tools for design: protocols, protocol extensions, value types, generics versus existentials, access control and module boundaries. These change how the principles look compared with Java-style textbooks.
- At senior level it tests **judgement**. Every principle has a cost. Abstraction adds indirection, dynamic dispatch and files to read. A senior engineer knows when a protocol with one conformer is a testing seam worth having and when it is ceremony.

This page goes principle by principle with a real iOS violation, a refactor, and the test it unlocks, then covers the wider principles and how to apply them in code review without becoming the person who blocks every pull request.

## How it works under the hood

### Abstraction has a runtime cost in Swift

Every principle that says "depend on an abstraction" turns into a protocol, a closure or a generic parameter in Swift. These are not free, and knowing how they dispatch lets you choose deliberately.

| Call shape | Dispatch | Cost and optimisation |
| --- | --- | --- |
| Method on a struct, enum or `final` class | Static | Direct call, can be inlined |
| Overridable class method | V-table | One indirect call; whole-module optimisation can devirtualise if no subclass exists |
| Protocol requirement called through `any P` | Witness table | Indirect call through the protocol witness table; value lives in an existential container |
| Protocol requirement called through `some P` or a generic `T: P` | Witness table, often specialised | The optimiser can specialise the generic for the concrete type and then inline it |
| Method declared only in a protocol extension | Static | Chosen by the **static** type, never overridden (a classic trap, see Q8) |
| `@objc dynamic` method | Objective-C message send | `objc_msgSend`, swizzlable, slowest |

An `any P` existential is a box: a three-word inline buffer for the value, a pointer to the type's metadata and one pointer per protocol witness table. Values larger than three words are moved to the heap. That hidden cost is why Swift 5.6 introduced the explicit `any` spelling (required since 5.7 for protocols with associated types or `Self` requirements, optional for the rest) and why `some P` in parameters is the default recommendation: it keeps the abstraction at the source level while letting the compiler generate concrete code.

> [!NOTE]
> In app code the cost of a witness-table call is almost never what makes a screen slow. The point is not to avoid protocols; it is to know that "protocol everything" has a price in compile time, binary size, indirection and readability, and to pay it where you get something back.

### Modules turn principles into compiler errors

Principles are easy to break when everything lives in one target, because every type can see every other type. Swift's access control (`private`, `fileprivate`, `internal`, `package`, `public`, `open`) combined with Swift Package Manager targets turns design rules into build failures:

- A feature target that does not depend on `Networking` **cannot** call `URLSession`-based clients directly. It must receive an abstraction.
- `internal` by default means a type is invisible outside its module unless you decide otherwise.
- `package` (Swift 5.9+) lets several targets in one package share types without making them public API.
- `final` and `public` without `open` stop external subclassing, which removes a whole class of Liskov problems.

```mermaid
flowchart LR
  App["App target: composition root"] --> Feature["ProfileFeature"]
  App --> Net["Networking"]
  Feature --> Domain["ProfileDomain: protocols and models"]
  Net --> Domain
  Feature -.->|"cannot import"| Net
```

The arrow from `Networking` to `ProfileDomain` is dependency inversion made physical: the low-level module depends on the high-level module's abstraction, not the other way round. Only the app target knows both and wires them together.

### Principles are about who changes the code

Most principles reduce to one question: **when this requirement changes, how many places do I edit and how many people do I need to coordinate with?** High cohesion means one change lands in one place. Low coupling means that change does not ripple. SRP, ISP and the Law of Demeter are all ways to keep that number small.

## Code examples

### S: Single Responsibility Principle

"A module should have one, and only one, reason to change." The modern reading (Robert Martin's later wording) is that a module should be responsible to **one actor**: one group of people who request changes. A view controller that formats prices (finance team), decides layout (design team), calls the API (backend contract) and logs events (analytics team) has four actors.

Violation, the Massive View Controller every iOS engineer has met:

```swift
import UIKit

// ❌ Four reasons to change in one type
final class OrderSummaryViewController: UIViewController {
    private let totalLabel = UILabel()
    private var order: Order?

    override func viewDidLoad() {
        super.viewDidLoad()
        Task {
            let url = URL(string: "https://api.example.com/orders/42")!
            let (data, _) = try await URLSession.shared.data(from: url)      // backend contract
            let order = try JSONDecoder().decode(Order.self, from: data)
            self.order = order
            let formatter = NumberFormatter()                                 // finance rules
            formatter.numberStyle = .currency
            formatter.currencyCode = order.currency
            let total = order.items.reduce(Decimal(0)) { $0 + $1.price * Decimal($1.quantity) }
            totalLabel.text = formatter.string(from: total as NSDecimalNumber)
            UserDefaults.standard.set(order.id, forKey: "lastOrder")          // persistence
            Analytics.shared.track("order_summary_viewed", ["id": order.id])  // analytics
        }
    }
}
```

Refactor: split by actor, keep each piece small and testable.

```swift
import Foundation
import Observation

struct Order: Decodable, Sendable {
    struct Item: Decodable, Sendable { let price: Decimal; let quantity: Int }
    let id: String
    let currency: String
    let items: [Item]
}

// Backend contract
protocol OrderLoading: Sendable {
    func order(id: String) async throws -> Order
}

// Finance rules: a pure value-level function, the easiest thing in the world to test
enum OrderPricing {
    static func total(of order: Order) -> Decimal {
        order.items.reduce(0) { $0 + $1.price * Decimal($1.quantity) }
    }
}

struct PriceFormatter {
    func string(for amount: Decimal, currency: String, locale: Locale = .current) -> String {
        amount.formatted(.currency(code: currency).locale(locale))
    }
}

// Analytics contract
enum AnalyticsEvent: Sendable { case orderSummaryViewed(id: String) }
protocol EventTracking: Sendable { func track(_ event: AnalyticsEvent) }

// Presentation logic: owns screen state, coordinates the others
@MainActor @Observable
final class OrderSummaryViewModel {
    private(set) var totalText = ""
    private let loader: any OrderLoading
    private let tracker: any EventTracking
    private let formatter = PriceFormatter()

    init(loader: any OrderLoading, tracker: any EventTracking) {
        self.loader = loader
        self.tracker = tracker
    }

    func load(id: String) async {
        guard let order = try? await loader.order(id: id) else { return }
        totalText = formatter.string(for: OrderPricing.total(of: order), currency: order.currency)
        tracker.track(.orderSummaryViewed(id: order.id))
    }
}
```

Test benefit: pricing is now a pure function and the view model runs against stubs, with no network, no `UserDefaults` and no UIKit.

```swift
import Testing

@Test func totalMultipliesPriceByQuantity() {
    let order = Order(id: "1", currency: "EUR",
                      items: [.init(price: 2.5, quantity: 4), .init(price: 1, quantity: 1)])
    #expect(OrderPricing.total(of: order) == 11)
}
```

> [!SENIOR]
> SRP is not "one method per class" and not "a class under 200 lines". Splitting by technical layer alone (one file for all formatting in the app) can make things worse, because a change for one actor now touches a shared file another actor also edits. Split along the lines where change requests actually arrive. In a team, that often matches ownership in your `CODEOWNERS` file.

### O: Open/Closed Principle

"Open for extension, closed for modification." Adding a new behaviour should mean **adding** code, not editing a working switch statement in five files.

Violation: every new payment method edits checkout, the receipt screen and analytics.

```swift
// ❌ Adding Klarna means editing this switch and every one like it
enum PaymentMethod { case card, applePay, payPal }

func authorise(_ method: PaymentMethod, amount: Decimal) async throws -> String {
    switch method {
    case .card:     return try await CardGateway().charge(amount)
    case .applePay: return try await ApplePayGateway().charge(amount)
    case .payPal:   return try await PayPalGateway().charge(amount)
    }
}
```

Refactor: each method is a type that conforms to one protocol; checkout depends only on the protocol, and a registry is built in one place.

```swift
protocol PaymentProvider: Sendable {
    var id: String { get }
    var displayName: String { get }
    func authorise(amount: Decimal, currency: String) async throws -> PaymentReceipt
}

struct PaymentReceipt: Sendable { let transactionID: String }

struct PaymentRegistry: Sendable {
    let all: [any PaymentProvider]   // keeps the display order; dictionary order is random
    private let byID: [String: any PaymentProvider]

    init(_ providers: [any PaymentProvider]) {
        all = providers
        byID = Dictionary(uniqueKeysWithValues: providers.map { ($0.id, $0) })
    }

    func provider(id: String) -> (any PaymentProvider)? { byID[id] }
}

// Adding Klarna: one new file, one line in the composition root. Checkout is untouched.
struct KlarnaProvider: PaymentProvider {
    let id = "klarna"
    let displayName = "Pay later"
    func authorise(amount: Decimal, currency: String) async throws -> PaymentReceipt {
        // call the Klarna SDK here
        PaymentReceipt(transactionID: UUID().uuidString)
    }
}
```

> [!SENIOR]
> In Swift this is the **expression problem**. An `enum` with exhaustive `switch` makes adding a new **operation** cheap (write one new function, the compiler checks every case) but adding a new **case** expensive. A protocol makes adding a new **type** cheap but adding a new **operation** expensive (every conformer must change). Choose by what actually grows. Ride states, network errors and navigation routes are closed sets: use enums and let the compiler find every switch. Payment providers, analytics backends and feature modules grow over time: use protocols.

### L: Liskov Substitution Principle

"Subtypes must be substitutable for their base types." Formally: a conformer may not **strengthen preconditions**, **weaken postconditions** or break invariants the caller relies on. In Swift this applies to protocol conformances at least as much as to subclasses.

Violation: a read-only store that conforms to a read-write protocol and crashes on write.

```swift
protocol DocumentStore {
    func load(_ name: String) throws -> Data
    func save(_ data: Data, as name: String) throws
}

// ❌ Bundled templates are read-only, so callers that save will crash at runtime
struct BundledDocumentStore: DocumentStore {
    func load(_ name: String) throws -> Data {
        guard let url = Bundle.main.url(forResource: name, withExtension: "json") else {
            throw CocoaError(.fileNoSuchFile)
        }
        return try Data(contentsOf: url)
    }
    func save(_ data: Data, as name: String) throws {
        fatalError("Bundle is read-only")   // precondition strengthened: "never call save"
    }
}
```

Refactor: model the capability honestly, so the type system rejects the wrong substitution at compile time.

```swift
protocol DocumentReading { func load(_ name: String) throws -> Data }
protocol DocumentWriting { func save(_ data: Data, as name: String) throws }
typealias DocumentStoring = DocumentReading & DocumentWriting

struct BundledTemplates: DocumentReading { /* load only */
    func load(_ name: String) throws -> Data { Data() }
}

struct SandboxDocuments: DocumentStoring {
    let directory: URL
    func load(_ name: String) throws -> Data { try Data(contentsOf: directory.appending(path: name)) }
    func save(_ data: Data, as name: String) throws {
        try data.write(to: directory.appending(path: name), options: .atomic)
    }
}

// An editor needs both; a template picker only needs reading.
struct TemplatePicker { let source: any DocumentReading }
struct DocumentEditor { let storage: any DocumentStoring }
```

Test benefit: every conformer can be run through one **contract test suite**, so a new conformer proves it is substitutable before it ships.

```swift
import Testing
import Foundation

// Add every new conformer to the list
@Test(arguments: [makeSandbox()] as [any DocumentStoring & Sendable])
func savedDocumentsCanBeLoaded(store: any DocumentStoring & Sendable) throws {
    try store.save(Data("hi".utf8), as: "a.txt")
    #expect(try store.load("a.txt") == Data("hi".utf8))
}

func makeSandbox() -> SandboxDocuments {
    let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return SandboxDocuments(directory: dir)
}
```

LSP breaks you will meet in iOS code, beyond `fatalError`:

- A `Hashable` conformance where two equal values produce different hashes, so `Set` and `Dictionary` misbehave.
- A custom `Collection` whose `subscript` is O(n) or that can only be iterated once (`Collection` promises multi-pass; a plain `Sequence` does not, so there the caller who iterates twice is wrong).
- A mock `NetworkClient` that returns synchronously where the real one is asynchronous, hiding ordering bugs.
- A `UIView` subclass that overrides `layoutSubviews` without calling `super`, or changes `intrinsicContentSize` without `invalidateIntrinsicContentSize()`.

### I: Interface Segregation Principle

"Clients should not be forced to depend on methods they do not use." Apple applies it everywhere: `UITableViewDataSource` and `UITableViewDelegate` are split, `UICollectionViewDataSourcePrefetching` is separate again, and `Codable` is just `Decodable & Encodable`.

Violation: one fat service protocol that every screen and every mock must carry.

```swift
// ❌ A settings screen that only toggles notifications depends on 9 methods
protocol UserService {
    func profile() async throws -> Profile
    func updateName(_ name: String) async throws
    func uploadAvatar(_ data: Data) async throws -> URL
    func deleteAccount() async throws
    func notificationSettings() async throws -> NotificationSettings
    func setNotifications(_ settings: NotificationSettings) async throws
    func blockedUsers() async throws -> [Profile]
    func block(_ id: String) async throws
    func exportData() async throws -> URL
}
```

Refactor: small role protocols, composed where a client needs more than one. One concrete class can still implement all of them.

```swift
protocol ProfileReading: Sendable { func profile() async throws -> Profile }
protocol ProfileEditing: Sendable { func updateName(_ name: String) async throws }
protocol NotificationPreferences: Sendable {
    func notificationSettings() async throws -> NotificationSettings
    func setNotifications(_ settings: NotificationSettings) async throws
}

struct Profile: Sendable { let id: String; var name: String }
struct NotificationSettings: Sendable, Equatable { var marketing: Bool; var orders: Bool }

@MainActor @Observable
final class NotificationSettingsViewModel {
    var settings = NotificationSettings(marketing: false, orders: true)
    private let preferences: any NotificationPreferences
    init(preferences: any NotificationPreferences) { self.preferences = preferences }

    func toggleMarketing() async {
        settings.marketing.toggle()
        try? await preferences.setNotifications(settings)
    }
}

// Test double implements two methods, not nine.
actor SpyPreferences: NotificationPreferences {
    private(set) var saved: [NotificationSettings] = []
    func notificationSettings() async throws -> NotificationSettings { .init(marketing: false, orders: true) }
    func setNotifications(_ settings: NotificationSettings) async throws { saved.append(settings) }
}
```

### D: Dependency Inversion Principle

"High-level modules should not depend on low-level modules; both should depend on abstractions. Abstractions should not depend on details." The second half matters most: the **protocol belongs to the consumer** (the feature or domain layer), and the networking or database layer conforms to it.

Violation: a view model that reaches for global, concrete infrastructure.

```swift
// ❌ Untestable without a network and a shared UserDefaults
@MainActor @Observable
final class FeedViewModel {
    var posts: [Post] = []
    func refresh() async {
        let url = URL(string: "https://api.example.com/feed")!
        guard let (data, _) = try? await URLSession.shared.data(from: url),
              let posts = try? JSONDecoder().decode([Post].self, from: data) else { return }
        self.posts = posts
        UserDefaults.standard.set(Date.now, forKey: "feed.lastRefresh")
    }
}
```

Refactor: the feature declares what it needs; the details conform; the composition root wires them.

```swift
// In the Feed feature or domain module
struct Post: Decodable, Sendable, Identifiable { let id: String; let title: String }

protocol FeedRepository: Sendable {
    func latestPosts() async throws -> [Post]
}

// Not named `Clock`: the standard library already has a `Clock` protocol
protocol WallClock: Sendable { var now: Date { get } }
struct SystemClock: WallClock { var now: Date { .now } }

@MainActor @Observable
final class FeedViewModel {
    private(set) var posts: [Post] = []
    private(set) var lastRefresh: Date?
    private let repository: any FeedRepository
    private let clock: any WallClock

    init(repository: any FeedRepository, clock: any WallClock = SystemClock()) {
        self.repository = repository
        self.clock = clock
    }

    func refresh() async {
        guard let posts = try? await repository.latestPosts() else { return }
        self.posts = posts
        lastRefresh = clock.now
    }
}

// In the Networking module, which imports the Feed domain module
struct RemoteFeedRepository: FeedRepository {
    let session: URLSession
    let baseURL: URL
    func latestPosts() async throws -> [Post] {
        let (data, _) = try await session.data(from: baseURL.appending(path: "feed"))
        return try JSONDecoder().decode([Post].self, from: data)
    }
}
```

Test benefit: deterministic time, no network, millisecond test.

```swift
import Testing
import Foundation

struct StubFeed: FeedRepository {
    let posts: [Post]
    func latestPosts() async throws -> [Post] { posts }
}
struct FixedClock: WallClock { let now: Date }

@MainActor
@Test func refreshStoresPostsAndTimestamp() async {
    let date = Date(timeIntervalSince1970: 1_000)
    let vm = FeedViewModel(repository: StubFeed(posts: [.init(id: "1", title: "Hi")]),
                           clock: FixedClock(now: date))
    await vm.refresh()
    #expect(vm.posts.map(\.id) == ["1"])
    #expect(vm.lastRefresh == date)
}
```

> [!TIP]
> Keep the three terms apart. **Dependency inversion** is the design rule about which way source dependencies point. **Dependency injection** is the technique of passing dependencies in (initialiser, property, method, environment). **Inversion of control** is the broader idea that a framework calls your code. UIKit's lifecycle is IoC; passing a repository into an initialiser is DI; defining `FeedRepository` in the feature module is DIP.

### DRY: duplicate code versus duplicate knowledge

"Don't Repeat Yourself" is about **knowledge**, not characters. Two functions that look alike but change for different reasons are not duplication. Two places that encode the same business rule are, even if the code looks different.

```swift
// ❌ The email rule lives in sign-up (regex), profile edit (contains "@") and invite (NSDataDetector).
// They drift, and support tickets follow.

// ✅ One type owns the knowledge. Parse once, then the type proves validity.
struct EmailAddress: Hashable, Sendable {
    let rawValue: String

    init?(_ input: String) {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard trimmed.wholeMatch(of: /[^@\s]+@[^@\s]+\.[^@\s]+/) != nil else { return nil }
        rawValue = trimmed
    }
}

func sendInvite(to email: EmailAddress) { /* cannot receive an invalid address */ }
```

The **rule of three** helps: tolerate the second copy, extract on the third, once you can see what actually varies. Duplication is cheaper than the wrong abstraction: a shared helper with six boolean flags, edited by three teams, is worse than three 20-line copies.

### KISS: the simplest thing that works

```swift
// ❌ Generic repository framework for an app with three endpoints
protocol Repository {
    associatedtype Entity: Identifiable & Sendable
    associatedtype Query
    func fetch(_ query: Query, policy: CachePolicy, retry: RetryPolicy) async throws -> [Entity]
}
// ... plus AnyRepository type erasure, a QueryBuilder and a policy DSL

// ✅ Concrete and readable. Generalise when the third repository shows the pattern.
struct ArticleRepository {
    let client: APIClient
    func articles(page: Int) async throws -> [Article] {
        try await client.get("articles", query: ["page": "\(page)"])
    }
}
```

KISS does not mean "no structure". It means the structure should be the simplest one that meets today's real constraints: team size, test needs, number of modules.

### YAGNI: you aren't gonna need it

Building a plugin architecture for analytics "in case we add more providers" when there is one provider, no roadmap item and no date is YAGNI. A protocol in front of that one provider is **not** YAGNI if you need it today for tests or to keep the SDK out of feature modules. The question is always: what do I need now, and what is cheap to add later? Seams at module boundaries are expensive to add later; internal generality is cheap to add later.

### Composition over inheritance

UIKit tempts you into deep hierarchies: `BaseViewController` grows loading spinners, error alerts, keyboard handling, analytics and pull-to-refresh, and every screen inherits all of it.

```swift
import UIKit

// ❌ Fragile base class: one change ripples into 80 screens, and every screen pays for features it does not use
class BaseViewController: UIViewController {
    func showLoading() { /* ... */ }
    func showError(_ error: Error) { /* ... */ }
    func trackScreen() { /* ... */ }
    func observeKeyboard() { /* ... */ }
}

// ✅ Compose small, independent pieces. A child view controller owns the loading overlay.
final class LoadingOverlayController: UIViewController {
    private let spinner = UIActivityIndicatorView(style: .large)
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground.withAlphaComponent(0.6)
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spinner)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
        spinner.startAnimating()
    }
}

extension UIViewController {
    func embed(_ child: UIViewController) {
        addChild(child)
        child.view.frame = view.bounds
        child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(child.view)
        child.didMove(toParent: self)
    }
    func unembed(_ child: UIViewController) {
        child.willMove(toParent: nil)
        child.view.removeFromSuperview()
        child.removeFromParent()
    }
}
```

SwiftUI makes composition the default: views are structs (no inheritance at all), and cross-cutting behaviour is a `ViewModifier`.

```swift
import SwiftUI

struct LoadingOverlay: ViewModifier {
    let isLoading: Bool
    func body(content: Content) -> some View {
        content.overlay { if isLoading { ProgressView().controlSize(.large) } }
    }
}

extension View {
    func loadingOverlay(_ isLoading: Bool) -> some View { modifier(LoadingOverlay(isLoading: isLoading)) }
}
```

Inheritance is still right when the framework requires it (`UIView`, `UIViewController`, `NSManagedObject`) and when the subtype is genuinely an "is-a" with a stable base. Keep it one level deep from the framework class and mark your own classes `final` by default.

### Law of Demeter: talk to your neighbours

"Only talk to your immediate friends": a method should call methods on itself, its parameters, objects it creates and its own properties, not reach through them.

```swift
// ❌ Checkout knows how orders store customers, how customers hold wallets, and how wallets debit
func pay(order: Order) throws {
    try order.customer.wallet.debit(order.total)
}

// ✅ Tell, don't ask. The wallet structure can now change without touching checkout.
extension CheckoutOrder {
    func charge() throws { try customer.charge(total) }
}
func pay(order: CheckoutOrder) throws { try order.charge() }
```

Not every dot chain is a violation. Navigating **plain data** (`response.user.address.city` on a decoded value type), fluent builders (`request.with(header:).with(timeout:)`) and SwiftUI modifier chains all return values, not collaborators with behaviour. The law is about reaching through objects to **command** them.

### Cohesion and coupling

| Kind | Example | Healthier alternative |
| --- | --- | --- |
| Content coupling | Module A mutates B's internals via `@testable import` in production or KVC strings | Public API, `internal` by default |
| Global coupling | `Session.shared.user` read from 40 screens | Inject the user or a `SessionReading` protocol |
| Control coupling | `load(showSpinner: true, skipCache: false, isRetry: true)` | Separate methods or a strategy |
| Stamp coupling | Passing the whole `AppState` to a cell that needs a name | Pass the name |
| Data coupling | Passing exactly the values needed | This is the goal |

**Cohesion** is the inverse view: do the things in a type or module change together? A `Utils.swift` with date formatting, haptics and keychain access has coincidental cohesion. A `Checkout` module with its screens, view models, pricing rules and API client has functional cohesion. At module level, aim for **feature modules with high internal cohesion and narrow public APIs**, and watch the dependency graph: a "Core" module that everything imports and that imports everything is a coupling hub that rebuilds the world on every change.

### Protocol-oriented design as a principle

Swift's protocols with extensions, associated types and conditional conformances let you design around **capabilities** rather than class hierarchies:

```swift
protocol Identified { var id: String { get } }
protocol Timestamped { var updatedAt: Date { get } }

extension Collection where Element: Timestamped {
    func mostRecent() -> Element? { self.max { $0.updatedAt < $1.updatedAt } }
}

extension Collection where Element: Identified {
    func indexedByID() -> [String: Element] {
        Dictionary(map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }
}

struct Message: Identified, Timestamped { let id: String; let updatedAt: Date; let text: String }
// [Message] gets both behaviours with no base class and no inheritance.
```

Protocol-oriented design works well for **shared behaviour on value types** and for **seams between modules**. It works badly when every type gets a protocol "just because", when protocols carry `associatedtype` requirements that force type erasure all over the app, or when default implementations in extensions hide which code actually runs.

## Pitfalls and interview traps

> [!TRAP]
> "SRP means a class should do one thing." Ask "one thing at what level?" and the definition collapses. The useful definition is **one reason to change**, meaning one actor who requests changes. A `PriceFormatter` with five methods can be perfectly single-responsibility.

> [!TRAP]
> "Every class should have a protocol." A protocol with one conformer that is never substituted, not even in tests, adds a file, an indirection and an existential for nothing. Add the seam where you need substitution: module boundaries, I/O, time, randomness, third-party SDKs.

> [!TRAP]
> "Protocol extension methods are overridable defaults." Only methods that are also declared as **requirements** in the protocol are dynamically dispatched. A method that exists only in the extension is statically dispatched on the declared type, so a conformer's version is silently ignored when called through the protocol.

> [!WARNING]
> Over-applying DRY across modules creates a shared "Common" or "Core" module that every team edits. Build times grow, merge conflicts grow, and a small change to a helper forces every feature to rebuild and retest. Duplicating a small mapper in two feature modules is often the better trade.

> [!TRAP]
> "Dependency injection requires a container." Initialiser injection with a hand-written composition root is DI. Containers and DI libraries (Swinject, Factory, swift-dependencies) are a convenience with their own costs: a graph that is harder to see and debug and, with runtime containers such as Swinject, resolution failures at run time.

> [!WARNING]
> Inheriting from your own base view controller to share behaviour makes every screen depend on every feature in the base. Removing a method later requires checking 80 subclasses. Prefer child view controllers, view modifiers, small helper types and protocol extensions constrained to `UIViewController`.

## Interview questions

### Q1. What is SOLID and why should an iOS engineer care about it?

SOLID is five design principles: **Single responsibility** (one reason to change), **Open/closed** (extend by adding code, not editing working code), **Liskov substitution** (conformers must honour the contract they claim), **Interface segregation** (clients depend only on what they use) and **Dependency inversion** (policy depends on abstractions it owns; details conform to them).

An iOS engineer cares because the platform pushes you towards the opposite. UIKit makes it easy to put networking, formatting, navigation and state into one view controller; singletons like `URLSession.shared`, `UserDefaults.standard` and `NotificationCenter.default` are one keystroke away; and a single app target lets every file see every other file. The results are untestable view controllers, slow builds and features that break each other. SOLID gives you a shared vocabulary to explain why a change is risky and a set of refactors to make it safer. At senior level, the point is not the acronym but the outcome: smaller blast radius per change, fast unit tests, and modules that teams can own independently.

### Q2. Show me an SRP violation from iOS code and how you would split it.

The classic is the Massive View Controller: it fetches data with `URLSession`, decodes JSON, applies business rules (pricing, eligibility), formats strings, writes to `UserDefaults`, tracks analytics and navigates. Each of those has a different actor requesting changes: backend contract, product rules, design, analytics.

I split along those actors. A repository or loader behind a protocol owns the backend contract. Business rules become pure functions or small value types (`OrderPricing.total(of:)`), which are trivial to test. Formatting goes into a formatter type or `FormatStyle`. Screen state and orchestration go into a view model that receives the repository and tracker through its initialiser. Navigation moves to a coordinator or router. The view controller ends up binding state to views and forwarding user events.

The test benefit is concrete: pricing tests run in microseconds with no setup, and view model tests run against stubs with no network or simulator UI. I would not split further than that until a real second reason to change appears.

### Q3. How does the Open/Closed Principle fit with Swift enums and exhaustive switches?

They pull in opposite directions, and choosing between them is the expression problem. An enum with exhaustive `switch` is **closed for new cases but open for new operations**: adding a new function over the enum is easy and the compiler checks every case, but adding a case means editing every switch. A protocol is **open for new types but closed for new operations**: adding a conformer is one new file, but adding a requirement means editing every conformer.

So I ask what grows. Navigation routes, a checkout state machine, API error categories and ride states are fixed sets that we reason about exhaustively; enums are right, and the compiler error on a new case is a feature, not a violation. Payment providers, analytics backends, feed card types driven by the server and feature plugins grow independently, often owned by different teams; protocols plus a registry built in the composition root are right. A mixed approach also works: a protocol for providers, with each provider exposing an enum of its own capabilities.

### Q4. Explain Liskov substitution with a Swift example. Does it only apply to subclasses?

LSP says code written against a type must keep working with any of its subtypes. Formally, a subtype may not strengthen preconditions, weaken postconditions or break invariants. In Swift it applies to **protocol conformances** just as much as to class inheritance, because a protocol is a contract.

A typical violation is a `BundledDocumentStore` conforming to a `DocumentStore` protocol with `load` and `save`, where `save` calls `fatalError` because the bundle is read-only. Every caller that saves crashes at runtime. The fix is to model capabilities honestly: split into `DocumentReading` and `DocumentWriting`, compose them as `DocumentReading & DocumentWriting` where both are needed, and the compiler now rejects passing a read-only store to an editor.

Other Swift LSP breaks: a `Hashable` type where equal values hash differently, a `Collection` with O(n) subscripts or one that can only be iterated once (a plain `Sequence` is allowed to be single-pass), and test fakes that behave synchronously where the real implementation is asynchronous. A good defence is a shared contract test suite that every conformer runs, including the fakes.

### Q5. Where does Apple apply Interface Segregation, and how do you apply it in your own code?

Apple splits table and collection view responsibilities into `UITableViewDataSource`, `UITableViewDelegate`, `UITableViewDataSourcePrefetching`, `UITableViewDragDelegate` and so on, so a simple list implements two required data source methods and nothing else. `Codable` is a composition of `Decodable` and `Encodable`, so a type that only decodes does not have to encode. `Sequence` and `Collection` are layered so you adopt only the guarantees you can provide.

In my own code, the usual smell is a `UserService` protocol with ten methods. Every view model that uses one method depends on all ten, and every mock implements all ten, often with `fatalError` stubs. I split it into role protocols such as `ProfileReading`, `ProfileEditing` and `NotificationPreferences`, keep one concrete class that conforms to all of them, and compose with `&` where a client needs several. Mocks shrink to the methods under test, and changes to account deletion no longer recompile the notification settings screen.

### Q6. What is the difference between dependency inversion, dependency injection and inversion of control?

**Dependency inversion** is a design principle about the direction of source code dependencies: high-level policy (a feature or domain module) defines an abstraction, and low-level details (networking, persistence) depend on and conform to it. It is visible in your module graph.

**Dependency injection** is a technique: an object receives its collaborators from outside instead of creating them. In Swift the main forms are initialiser injection (preferred, makes dependencies explicit and immutable), property injection (needed for storyboard-created view controllers before iOS 13's `instantiateViewController(identifier:creator:)`), method injection, and environment injection in SwiftUI.

**Inversion of control** is the general idea that a framework calls your code rather than you calling it. UIKit calling `viewDidLoad` and a DI container constructing your objects are both IoC.

You can do DI without DIP (injecting a concrete `RemoteFeedRepository` class) and get some testability but not module independence. You get the full benefit when you combine them: inject an abstraction that the consuming module owns.

### Q7. In dependency inversion, which module should own the protocol, and why?

The **consumer**, meaning the high-level module that needs the capability. If `FeedFeature` needs posts, `FeedRepository` lives in `FeedFeature` (or a small `FeedDomain` module), and the `Networking` module imports it and provides `RemoteFeedRepository`. The composition root, usually the app target, is the only place that imports both and wires them.

If instead `Networking` defines `NetworkFeedRepositoryProtocol` and the feature imports `Networking`, you have the same coupling with an extra protocol. Changes to networking still ripple into features, the feature cannot build without networking, and the protocol tends to mirror the implementation (exposing request builders and HTTP status codes) instead of describing what the feature needs.

Consumer-owned protocols also stay small and in domain language (`latestPosts()`), which keeps ISP for free. The trade-off is that a widely used capability may be declared in several consumers; for truly shared capabilities, a thin domain or interface module that both sides depend on is the standard compromise.

### Q8. What does this print, and why?

```swift
protocol Greeter { func greet() -> String }

extension Greeter {
    func greet() -> String { "Hello" }
    func farewell() -> String { "Bye" }
}

struct French: Greeter {
    func greet() -> String { "Bonjour" }
    func farewell() -> String { "Au revoir" }
}

let a: any Greeter = French()
print(a.greet(), a.farewell())
let b = French()
print(b.greet(), b.farewell())
```

It prints `Bonjour Bye` then `Bonjour Au revoir`.

`greet()` is a **protocol requirement**, so it has an entry in `French`'s protocol witness table, and calling it through `any Greeter` dispatches dynamically to `French.greet()`. `farewell()` exists **only in the extension**, so it has no witness table entry. A call through `any Greeter` is resolved statically against the extension. Through the concrete type `French`, the compiler sees `French.farewell()` and calls it.

The design lesson: if you want conformers to customise a default, declare it as a requirement. Otherwise, treat extension-only methods as final helpers and do not shadow them in conformers.

### Q9. DRY is a core principle. When is duplication the right call?

DRY is about duplicated **knowledge**, a business rule or contract encoded in two places that must change together. Duplicated **code** that changes for different reasons is not a DRY violation, and merging it creates coupling.

I deliberately duplicate in three situations. First, across module boundaries: two features each having their own small DTO-to-model mapper is better than a shared `Common` module both teams edit and both rebuild on every change. Second, before the pattern is clear: I tolerate a second copy and extract on the third, when I can see what actually varies (the rule of three). Third, in tests: explicit, slightly repetitive test setup is easier to read than a clever fixture builder that hides what each test is about.

The failure mode I watch for in reviews is the "wrong abstraction": a helper that started shared, then grew boolean parameters as callers diverged. When I see that, I inline it back into callers and let each one simplify.

### Q10. Why favour composition over inheritance in iOS, and when is inheritance still right?

Inheritance couples the subclass to the base class's implementation, not only its interface. In iOS this shows up as the `BaseViewController` that grows a spinner, alerts, analytics and keyboard handling. Every screen inherits everything, a change to the base ripples into every subclass, and you cannot mix behaviours from two bases because Swift classes have single inheritance.

Composition gives you the same reuse with independent pieces: child view controllers for overlays and empty states, helper objects such as a `KeyboardAvoider`, protocol extensions constrained to `UIViewController` for small helpers, and in SwiftUI, view modifiers and container views. Each piece is testable alone and screens opt in to what they use.

Inheritance remains right when the framework requires it (`UIView`, `UIViewController`, `UICollectionViewCell`, `NSManagedObject`) and for genuine "is-a" relationships with a stable base. I keep custom hierarchies shallow, one level below the framework class, and make my own classes `final` by default, which also lets the compiler devirtualise calls.

### Q11. What is the Law of Demeter and when is a dot chain acceptable?

The Law of Demeter says a method should only call methods on itself, its parameters, objects it creates and its direct properties. Code like `order.customer.wallet.debit(amount)` knows the internal structure of three objects. If wallets move from customers to accounts, checkout breaks. The fix is "tell, don't ask": `order.charge()` delegates to the customer, which delegates to the wallet, and each layer can change its internals.

A chain is fine when it navigates **values rather than commanding collaborators**. Reading `response.user.address.city` from a decoded struct is just data access. Fluent builders and SwiftUI modifiers return new values (`.padding().background(.red)`). Combine and `AsyncSequence` operator chains are a pipeline on one stream.

In code review I flag chains that end in a mutating or side-effecting call through objects that have behaviour, and chains through view hierarchies such as `navigationController?.viewControllers.first as? HomeViewController`, which couple screens to each other's position in the stack.

### Q12. How do you think about cohesion and coupling at the module level in a large iOS app?

At module level, cohesion means a module groups code that changes together, typically by feature (Checkout, Search, Profile) rather than by layer (all view models in one target). Coupling means how many other modules a change forces to rebuild, retest or change.

I look at the dependency graph produced by the package manifest. Warning signs are a `Core` or `Common` module that most modules import and that itself imports many others (a coupling hub where any change rebuilds everything), cycles worked around with notification strings or `NSClassFromString`, and feature modules importing each other directly. The healthy shape is layered: an app shell at the top, feature modules that depend on small interface or domain modules, and infrastructure modules (networking, storage, design system) at the bottom with no knowledge of features. Features talk to each other through interface modules or a router.

Useful measures are incremental build time after touching each module, the number of modules that rebuild after a change, and the fan-in and fan-out per module. These numbers make an architecture discussion concrete rather than a matter of taste.

### Q13. Is protocol-oriented programming always better than object-oriented programming in Swift?

No. Protocol-oriented design is excellent for shared behaviour on **value types** (no base class needed), for capability modelling with constrained extensions (`extension Collection where Element: Timestamped`), and for seams between modules. It also avoids single-inheritance limits because a type can conform to many protocols.

It has real costs. Protocols with `associatedtype` or `Self` requirements cannot be used as plain existentials without `any`, and spreading them across an app leads to type erasure boilerplate (`AnyRepository`) and generic signatures that hurt readability and compile times. Calls through `any P` go through an existential container and witness table, with possible heap allocation for large values. Extension-only methods are statically dispatched, which surprises people. And some problems are naturally reference-typed with identity and lifecycle (a player, a socket connection), where a `final class` is the honest model.

My default: structs and enums for data, `final class` or `actor` for things with identity and lifecycle, protocols at boundaries and for genuine capabilities, `some` over `any` where the concrete type is fixed per call site, and no protocol for a type that is never substituted.

### Q14. How do you apply these principles in code review without being dogmatic?

I review for **cost of change**, and I use principles to explain a concern, not as a rule to cite. A comment like "this violates SRP" helps nobody. "This view model now changes when pricing rules change and when the backend contract changes; if we move pricing into a pure function we can test the rounding rules directly" explains the cost and proposes the fix.

I sort comments by severity. Blocking: wrong dependency direction across modules, global mutable state added, a conformer that breaks a protocol contract, untestable logic in a critical flow such as payments. Suggestions: extracting a formatter, splitting a protocol. Nits: naming. I mark which is which so authors know what must change before merge.

I also push back on over-engineering in review: a generic repository for one endpoint, a protocol with one conformer and no test using it, a plugin system for a single provider. YAGNI and KISS are principles too. And I prefer to encode recurring decisions in tooling (module boundaries in the package graph, SwiftLint rules, a short architecture decision record) so review is about the change, not re-arguing the same principle every week.

### Q15. You inherit a 4,000-line view controller in a payments flow. How do you approach it?

First, I make it safe to change. I add characterisation tests around the behaviour that matters most: snapshot or UI tests for the main states, and unit tests for any logic I can reach. I check crash and analytics data to learn which paths users actually hit.

Then I extract along the seams with the least risk and highest value, one pull request at a time, keeping behaviour identical. Usually pure logic first (pricing, validation, formatting), because it moves into pure functions with no dependency changes and gains tests immediately. Next the I/O: networking and persistence go behind consumer-owned protocols injected through the initialiser. Then screen state moves into a view model that the view controller observes. Navigation moves to a coordinator last, because it touches the most callers.

I would not rewrite from scratch, would not mix refactoring with feature work in one PR, and would put risky steps behind a feature flag so we can roll back without a release. Throughout, I measure the outcome: coverage on the critical logic, size of the view controller, and how long the next payment feature takes compared with the last one. That is the argument for continuing the investment.

## Problem solving

### Problem 1: Make a checkout view model testable

This view model is impossible to unit test. Refactor it with SOLID principles and write a Swift Testing test that proves a failed payment shows an error and does not clear the cart.

```swift
@MainActor @Observable
final class CheckoutViewModel {
    var errorMessage: String?
    var cart: [CartItem] = CartStore.shared.items

    func pay() async {
        let total = cart.reduce(0) { $0 + $1.price }
        do {
            _ = try await StripeSDK.shared.charge(amount: total)
            CartStore.shared.clear()
            cart = []
        } catch {
            errorMessage = "Payment failed"
        }
    }
}
```

#### Solution

```swift
import Foundation
import Observation

struct CartItem: Sendable, Equatable { let id: String; let price: Decimal }

protocol CartStoring: Sendable {
    func items() async -> [CartItem]
    func clear() async
}

protocol PaymentCharging: Sendable {
    func charge(amount: Decimal) async throws -> String
}

@MainActor @Observable
final class CheckoutViewModel {
    private(set) var errorMessage: String?
    private(set) var cart: [CartItem] = []
    private(set) var isPaying = false
    private let store: any CartStoring
    private let payments: any PaymentCharging

    init(store: any CartStoring, payments: any PaymentCharging) {
        self.store = store
        self.payments = payments
    }

    var total: Decimal { cart.reduce(0) { $0 + $1.price } }

    func load() async { cart = await store.items() }

    func pay() async {
        guard !isPaying else { return }   // a double tap must not charge twice
        isPaying = true
        defer { isPaying = false }
        errorMessage = nil
        do {
            _ = try await payments.charge(amount: total)
            await store.clear()
            cart = []
        } catch {
            errorMessage = "Payment failed"
        }
    }
}

// Tests
import Testing

actor InMemoryCart: CartStoring {
    private var stored: [CartItem]
    private(set) var clearCount = 0
    init(_ items: [CartItem]) { stored = items }
    func items() async -> [CartItem] { stored }
    func clear() async { stored = []; clearCount += 1 }
}

struct FailingPayments: PaymentCharging {
    struct Declined: Error {}
    func charge(amount: Decimal) async throws -> String { throw Declined() }
}

@MainActor
@Test func failedPaymentKeepsCartAndShowsError() async {
    let cart = InMemoryCart([.init(id: "a", price: 10)])
    let vm = CheckoutViewModel(store: cart, payments: FailingPayments())
    await vm.load()

    await vm.pay()

    #expect(vm.errorMessage == "Payment failed")
    #expect(vm.cart.count == 1)
    #expect(await cart.clearCount == 0)
}
```

What changed: the two singletons became consumer-owned protocols (DIP), each with one job (ISP). The SDK is wrapped by a small adapter in the payments module that conforms to `PaymentCharging`, so the view model never imports it. State is `private(set)` so views cannot corrupt it. The test is deterministic and needs no network, SDK or UI. The `isPaying` guard closes a gap the original also had: a second tap during the `await` would have charged twice.

### Problem 2: Fix a Liskov violation in a cache hierarchy

A team has `class Cache<Key: Hashable, Value>` with `set` and `value(for:)`, and a subclass `NoOpCache` used in previews that ignores `set`. A feature that does "set then read" works in production but returns `nil` in previews and tests, so a bug slipped through. Redesign it.

#### Solution

The subclass weakens the postcondition "after `set(v, for: k)`, `value(for: k)` returns `v`". Callers cannot rely on the base contract, so `NoOpCache` is not substitutable. Fix it by making the contract explicit and providing a fake that honours it, and keep "no caching" as an explicit policy rather than a broken subtype.

```swift
protocol KeyValueCache<Key, Value>: AnyObject {
    associatedtype Key: Hashable
    associatedtype Value
    func value(for key: Key) -> Value?
    func set(_ value: Value, for key: Key)
}

final class MemoryCache<Key: Hashable, Value>: KeyValueCache {
    private var storage: [Key: Value] = [:]
    func value(for key: Key) -> Value? { storage[key] }
    func set(_ value: Value, for key: Key) { storage[key] = value }
}

// "No caching" is a decision of the caller, expressed as an optional dependency.
final class ProfileLoader {
    private let cache: (any KeyValueCache<String, String>)?
    init(cache: (any KeyValueCache<String, String>)?) { self.cache = cache }

    func displayName(for id: String, fetch: (String) -> String) -> String {
        if let cached = cache?.value(for: id) { return cached }
        let name = fetch(id)
        cache?.set(name, for: id)
        return name
    }
}

// Contract test that every cache implementation must pass
import Testing

@Test func cacheReturnsWhatWasStored() {
    let cache: any KeyValueCache<String, Int> = MemoryCache<String, Int>()
    cache.set(1, for: "a")
    #expect(cache.value(for: "a") == 1)
}
```

The primary associated types (`KeyValueCache<Key, Value>`, Swift 5.7+) let callers write `any KeyValueCache<String, String>` without a hand-written type eraser. Previews and tests now use `MemoryCache` (which honours the contract) or pass `nil` when they genuinely want no caching, and running the contract test against every new conformer catches one that cheats. If the contract allows eviction, as `NSCache` does, a miss is always legal, and the bug is in the feature that assumes a hit.

## Recap

- Principles exist to lower the cost of change: fewer files per change, fewer teams per change, faster tests.
- SRP means one actor or reason to change; split view controllers by backend contract, rules, formatting, state and navigation.
- Open/closed in Swift is the expression problem: enums for closed sets that gain operations, protocols for open sets that gain types.
- LSP applies to protocol conformances; `fatalError` stubs, broken `Hashable` and dishonest fakes are violations. Use contract tests.
- ISP: small role protocols composed with `&`; Apple's table view protocols are the model.
- DIP: the consumer owns the protocol, details conform, only the composition root knows both; DI is the delivery technique.
- Protocol extension methods that are not requirements are statically dispatched; declare customisable behaviour as a requirement.
- DRY is about knowledge; duplicate across modules rather than build a shared hub, and extract on the third copy.
- Prefer composition (child view controllers, view modifiers, helpers) and keep inheritance one level below the framework, `final` by default.
- In review, explain the cost of change, mark severity, and push back on abstraction without a present need as firmly as on missing seams.
