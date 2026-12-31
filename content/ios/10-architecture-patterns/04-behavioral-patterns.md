---
title: Behavioral Patterns
summary: Delegate, observer, strategy, command, state, chain of responsibility, template method, iterator, mediator and coordinator in Swift, shown on steppers, carts, pricing, undo stacks, player state machines, deep links and paged APIs.
level: advanced
tags: [architecture, design-patterns, behavioral, delegate, observer, strategy, command, state-machine, responder-chain, swift]
checked: 2026-12-23
---

## Overview

**Behavioural patterns** describe how objects communicate and share responsibility at run time. They are the patterns you use most in iOS, often without naming them. Every `UITableViewDelegate` is a delegate. Every `NotificationCenter` post, KVO observation, `@Published` property and `@Observable` model is an observer. The responder chain is a chain of responsibility. `UIViewController`'s lifecycle is a template method. `UndoManager` is built on commands. Every `for-in` loop uses an iterator.

Interviewers use these patterns to test two things:

- **Framework mechanics.** Why delegates are `weak`, how KVO works without you writing any notification code, how `@Observable` knows which views to update, how a `nil`-targeted action finds its handler, why `UndoManager` behaves oddly in unit tests.
- **Modelling behaviour.** Can you model a checkout or media player as an explicit state machine instead of six booleans, swap pricing rules as strategies, queue offline actions as commands, and route deep links through a chain of handlers? These are the designs that hold up when a product grows.

This page covers each pattern with how the framework uses it, a full Swift example, when to choose it, and the interview questions that follow.

## How it works under the hood

### Delegates: weak references and optional methods

A delegate is an object that another object calls to ask for decisions or report events. Two runtime details matter:

- **Ownership.** The object with the delegate (a table view, a custom control) is usually owned, directly or indirectly, by its delegate (the view controller). A strong `delegate` property would create a cycle, so delegate properties are `weak`. In Swift that requires the protocol to be class-constrained (`: AnyObject`), because `weak` only applies to references.
- **Optional methods.** Objective-C protocols can mark methods `@optional`. The caller checks `respondsToSelector:` before calling, which UIKit caches in a bitfield when you set the delegate. Swift protocols have no optional requirements unless they are `@objc`; the Swift idiom is a protocol extension that provides a default implementation.

### Four observer mechanisms, four delivery models

| Mechanism | How it works | Delivery | Lifetime |
| --- | --- | --- | --- |
| `NotificationCenter` | Global bus keyed by name and optional sender | Synchronous, on the **posting** thread; the order of observers is undefined | Selector observers auto-removed since iOS 9; block observers return a token you must keep and remove |
| KVO | Runtime creates a hidden subclass (`NSKVONotifying_ClassName`) and swaps the object's class pointer (isa-swizzling); overridden setters call `willChangeValue(forKey:)` and `didChangeValue(forKey:)` | Synchronous, on the thread that changed the value | `NSKeyValueObservation` token; observation ends when the token is deallocated |
| Combine (`@Published`, `PassthroughSubject`) | Publishers and subscribers with demand (back-pressure); `@Published` sends in `willSet` | Synchronous on the sending thread unless you add `receive(on:)` | `AnyCancellable` cancels on deinit |
| Observation (`@Observable`, iOS 17+) | Macro rewrites stored properties into accessors that report reads and writes to an `ObservationRegistrar`; `withObservationTracking` records which properties a closure **read** | `onChange` fires **once**, in `willSet`, before the new value is stored; SwiftUI then schedules a view update | Tracking is one-shot; the observer re-registers on each evaluation (SwiftUI does this every body run) |

KVO in Swift needs the observed property to be `@objc dynamic` on an `NSObject` subclass, because the mechanism depends on Objective-C message dispatch to reach the overridden setter.

Observation's per-property tracking is why it replaced `ObservableObject` for new SwiftUI code: with `ObservableObject`, any `@Published` change invalidated every view observing the object; with `@Observable`, a view is invalidated only if its `body` read the property that changed. Since iOS 26, UIKit uses the same mechanism: `@Observable` properties read in `layoutSubviews`, `updateProperties()` and similar update methods are tracked, and UIKit re-runs the method when they change. Swift 6.2 added the `Observations` async sequence (iOS 26+) for observing outside UI frameworks.

### The responder chain

`UIResponder` has a `next` property, and responders link into a chain: a view's `next` is its view controller (if it is the controller's root view) or its superview; a view controller's `next` is its view's superview or its presenting controller; then the window, its window scene, the `UIApplication`, and the app delegate if it is a responder.

```mermaid
flowchart LR
  B["UIButton"] --> C["UICollectionViewCell"]
  C --> CV["UICollectionView"]
  CV --> VC["ProductListViewController"]
  VC --> NC["UINavigationController"]
  NC --> W["UIWindow"]
  W --> S["UIWindowScene"]
  S --> A["UIApplication"]
  A --> D["App delegate"]
```

Two things travel along it. **Events** (touches, presses, motion) go to the first responder or hit-tested view and are passed up via `next` if unhandled. **Actions** sent with a `nil` target, through `UIApplication.sendAction(_:to:from:for:)` or `addTarget(nil, action:for:)`, start at the first responder (or the sender if there is none) and walk the chain, asking each responder `target(forAction:withSender:)`, which by default checks `canPerformAction(_:withSender:)`. The first one that implements the selector handles it. Menus, keyboard shortcuts (`UIKeyCommand`) and Edit menu actions all work this way.

### Iteration in Swift

`for item in collection` is compiler sugar for:

```swift
var iterator = collection.makeIterator()
while let item = iterator.next() {
    // loop body
}
```

`Sequence` only promises `makeIterator()`, so a sequence may be **single-pass** (a stream of network pages). `Collection` adds indices, multi-pass iteration and non-destructive access. `AsyncSequence` mirrors `Sequence` with `next() async throws`, and `for await` desugars the same way. Swift 6.4 adds a borrowing iteration protocol so `for-in` also works over noncopyable containers without copying their elements.

## Code examples

### Delegate, closure or stream: callbacks from a custom control

A quantity stepper needs to tell its owner about changes and ask permission before incrementing past stock.

```swift
import UIKit

@MainActor
protocol QuantityStepperDelegate: AnyObject {
    func stepper(_ stepper: QuantityStepper, didChangeTo quantity: Int)
    func stepperCanIncrement(_ stepper: QuantityStepper, from quantity: Int) -> Bool
}

extension QuantityStepperDelegate {
    // Swift's answer to @optional: a default implementation.
    func stepperCanIncrement(_ stepper: QuantityStepper, from quantity: Int) -> Bool { true }
}

final class QuantityStepper: UIControl {
    weak var delegate: (any QuantityStepperDelegate)?   // weak: the owner usually owns us
    private(set) var quantity = 1 { didSet { label.text = "\(quantity)" } }
    private let label = UILabel()

    func increment() {
        guard delegate?.stepperCanIncrement(self, from: quantity) ?? true else { return }
        quantity += 1
        delegate?.stepper(self, didChangeTo: quantity)
        sendActions(for: .valueChanged)                 // also the target-action pattern
    }

    func decrement() {
        guard quantity > 1 else { return }
        quantity -= 1
        delegate?.stepper(self, didChangeTo: quantity)
        sendActions(for: .valueChanged)
    }
}
```

The same control with closures, which suits one or two callbacks and SwiftUI-style configuration:

```swift
final class ClosureQuantityStepper: UIControl {
    var onChange: ((Int) -> Void)?
    var canIncrement: (Int) -> Bool = { _ in true }
    private(set) var quantity = 1

    func increment() {
        guard canIncrement(quantity) else { return }
        quantity += 1
        onChange?(quantity)
    }
}

// Owner side: capture weakly, or the controller retains the stepper which retains the closure which retains the controller.
// stepper.onChange = { [weak self] quantity in self?.updateTotal(quantity) }
```

| Callback style | Best for | Watch out for |
| --- | --- | --- |
| Delegate protocol | Several related callbacks, especially ones that return values ("should I?"), UIKit-style components | More boilerplate; one delegate per object |
| Closure properties | One or two callbacks, configuration at creation | Retain cycles if the closure captures the owner strongly; easy to forget to set |
| Target-action (`UIControl`) | Standard control events, many targets | Selector-based, no payload beyond the sender |
| Combine publisher or `AsyncStream` | A stream of values over time, transformation (debounce, map); Combine also serves many subscribers, while an `AsyncStream` has one consumer | Lifetime and cancellation management; more machinery than a single callback needs |
| `async` function | A single result in the future | Not for repeated events |

### Observer: four mechanisms in practice

**NotificationCenter** for system-wide events. The async sequence API ties the observation to a task, so it stops when the view's task is cancelled:

```swift
import SwiftUI
import UIKit

struct InboxView: View {
    @State private var model = InboxModel()

    var body: some View {
        List(model.threads) { Text($0.subject) }
            .task {
                // Cancelled automatically when the view disappears.
                // map drops the Notification, which is not Sendable.
                let activations = NotificationCenter.default
                    .notifications(named: UIApplication.didBecomeActiveNotification)
                    .map { _ in () }
                for await _ in activations {
                    await model.refresh()
                }
            }
    }
}
```

**KVO** for Objective-C-based framework objects that expose observable properties, such as `AVPlayer`:

```swift
import AVFoundation

final class PlaybackStatusObserver {
    private var observation: NSKeyValueObservation?

    func start(_ player: AVPlayer, onChange: @escaping @Sendable (AVPlayer.TimeControlStatus) -> Void) {
        // .initial delivers the current value immediately, then every change.
        observation = player.observe(\.timeControlStatus, options: [.initial, .new]) { player, _ in
            onChange(player.timeControlStatus)
        }
    }

    func stop() { observation = nil }   // deallocating the token removes the observer
}
```

**Combine** for transforming a stream of values with time-based operators:

```swift
import Combine
import Foundation

@MainActor
final class SearchViewModel: ObservableObject {
    @Published var query = ""
    @Published private(set) var results: [String] = []

    init(catalog: [String]) {
        $query
            .debounce(for: .milliseconds(300), scheduler: RunLoop.main)
            .removeDuplicates()
            .map { query in query.isEmpty ? [] : catalog.filter { $0.localizedCaseInsensitiveContains(query) } }
            .assign(to: &$results)   // no AnyCancellable needed, and no retain cycle
    }
}
```

**Observation** for model-to-view updates, in SwiftUI and, since iOS 26, UIKit:

```swift
import UIKit
import Observation

struct CartItem: Sendable, Identifiable { let id: String; let price: Decimal }

@MainActor @Observable
final class CartModel {
    var items: [CartItem] = []
    var promoCode: String?
    var total: Decimal { items.reduce(0) { $0 + $1.price } }   // computed: tracked via items
}

final class CartBadgeViewController: UIViewController {
    private let cart: CartModel
    private let badge = UILabel()

    init(cart: CartModel) {
        self.cart = cart
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    // iOS 26+: UIKit records the @Observable properties read here and calls it again when they change.
    override func updateProperties() {
        super.updateProperties()
        badge.text = "\(cart.items.count)"
        // promoCode is not read, so changing it does not re-run this method.
    }
}
```

Outside UI code, Swift 6.2's `Observations` turns property changes into an async sequence (iOS 26+):

```swift
@MainActor
func logCartTotals(_ cart: CartModel) async {
    for await total in Observations({ cart.total }) {
        print("total is now", total)
    }
}
```

### Strategy: swappable pricing, validation and layout

A strategy is a family of interchangeable algorithms behind one interface, chosen at run time. Pricing is the classic: standard, surge, subscription and promotional rules all answer "what does this cost?".

```swift
import Foundation

struct PriceContext: Sendable {
    let subtotal: Decimal
    let itemCount: Int
    let isMember: Bool
    let demandMultiplier: Decimal   // 1.0 normally, higher at peak
}

protocol PricingStrategy: Sendable {
    func total(for context: PriceContext) -> Decimal
}

struct StandardPricing: PricingStrategy {
    let deliveryFee: Decimal
    func total(for context: PriceContext) -> Decimal { context.subtotal + deliveryFee }
}

struct PeakPricing: PricingStrategy {
    let base: any PricingStrategy
    let cap: Decimal
    func total(for context: PriceContext) -> Decimal {
        let multiplier = min(context.demandMultiplier, cap)
        return base.total(for: context) * multiplier
    }
}

struct MembershipPricing: PricingStrategy {
    func total(for context: PriceContext) -> Decimal {
        context.subtotal >= 15 ? context.subtotal : context.subtotal + 1.99   // free delivery from 15
    }
}

// The client depends on the abstraction; the composition root or a remote flag picks the strategy.
struct Checkout {
    var pricing: any PricingStrategy
    func quote(_ context: PriceContext) -> Decimal { pricing.total(for: context) }
}

// A string, because the literal 2.49 would go through Double and become 2.490000000000000512
let checkout = Checkout(pricing: PeakPricing(base: StandardPricing(deliveryFee: Decimal(string: "2.49")!), cap: 1.5))
```

Each strategy is a pure function of its input, so testing is a table of inputs and expected totals. When a strategy is a single function with no configuration, a closure is a lighter strategy: `struct Validator { let rule: @Sendable (String) -> ValidationError? }`.

Layout is a strategy too. A compositional layout's section provider can choose a layout per section kind and size class:

```swift
import UIKit

@MainActor
protocol SectionLayoutStrategy {
    func section(for environment: any NSCollectionLayoutEnvironment) -> NSCollectionLayoutSection
}

@MainActor
struct GridStrategy: SectionLayoutStrategy {
    func section(for environment: any NSCollectionLayoutEnvironment) -> NSCollectionLayoutSection {
        let columns = environment.container.effectiveContentSize.width > 600 ? 4 : 2
        let item = NSCollectionLayoutItem(layoutSize: .init(widthDimension: .fractionalWidth(1.0 / CGFloat(columns)),
                                                            heightDimension: .fractionalHeight(1)))
        item.contentInsets = .init(top: 4, leading: 4, bottom: 4, trailing: 4)
        let group = NSCollectionLayoutGroup.horizontal(
            layoutSize: .init(widthDimension: .fractionalWidth(1), heightDimension: .absolute(220)),
            repeatingSubitem: item, count: columns)
        return NSCollectionLayoutSection(group: group)
    }
}

@MainActor
func makeLayout(strategies: [Int: any SectionLayoutStrategy], fallback: any SectionLayoutStrategy) -> UICollectionViewLayout {
    UICollectionViewCompositionalLayout { sectionIndex, environment in
        (strategies[sectionIndex] ?? fallback).section(for: environment)
    }
}
```

### Command: undo with `UndoManager` and an offline action queue

A command turns a request into an object you can store, queue, log, undo or replay. `UndoManager` is Apple's command stack: you register the **inverse** of each change, and while undoing, any registration is recorded as the redo.

```swift
import Foundation
import Observation

struct Todo: Identifiable, Sendable, Equatable {
    let id = UUID()
    var title: String
}

// UndoManager and its undo handlers are main-actor isolated, so the model is too.
@MainActor @Observable
final class TodoListModel {
    private(set) var items: [Todo] = []
    let undoManager: UndoManager

    init(undoManager: UndoManager = UndoManager()) { self.undoManager = undoManager }

    func add(_ title: String) {
        insert(Todo(title: title), at: items.endIndex, actionName: "Add Item")
    }

    func delete(at index: Int) {
        remove(at: index, actionName: "Delete Item")
    }

    private func insert(_ todo: Todo, at index: Int, actionName: String) {
        items.insert(todo, at: index)
        // Inverse of insert is remove. When this runs during undo, remove() registers
        // an insert, which UndoManager files as the redo.
        undoManager.registerUndo(withTarget: self) { model in
            model.remove(at: index, actionName: actionName)
        }
        undoManager.setActionName(actionName)   // shown as "Undo Add Item"
    }

    private func remove(at index: Int, actionName: String) {
        let todo = items.remove(at: index)
        undoManager.registerUndo(withTarget: self) { model in
            model.insert(todo, at: index, actionName: actionName)
        }
        undoManager.setActionName(actionName)
    }
}
```

In SwiftUI, read the window's undo manager from `@Environment(\.undoManager)` and pass it to the model, so shake-to-undo and keyboard shortcuts work. `UIAction`, `UIKeyCommand` and `UIBarButtonItem` actions are commands too: objects that bundle a title, image and handler, and that menus and the responder chain can query and invoke.

The second classic use is an **offline action queue**: user intents are stored as `Codable` commands and executed when the network is back.

```swift
import Foundation

enum PendingAction: Codable, Sendable, Equatable {
    case like(postID: String)
    case comment(postID: String, text: String, clientID: UUID)   // clientID makes retries idempotent
    case deletePost(id: String)
}

protocol ActionExecuting: Sendable {
    func execute(_ action: PendingAction) async throws
}

actor OfflineActionQueue {
    private var pending: [PendingAction]
    private var isFlushing = false
    private let executor: any ActionExecuting
    private let fileURL: URL

    init(executor: any ActionExecuting, fileURL: URL) {
        self.executor = executor
        self.fileURL = fileURL
        pending = (try? JSONDecoder().decode([PendingAction].self, from: Data(contentsOf: fileURL))) ?? []
    }

    func enqueue(_ action: PendingAction) {
        pending.append(action)
        persist()
    }

    /// Executes in order. Stops at the first failure so later actions never overtake earlier ones.
    func flush() async {
        guard !isFlushing else { return }   // actor reentrancy: a second caller must not run the same action
        isFlushing = true
        defer { isFlushing = false }

        while let action = pending.first {
            do {
                try await executor.execute(action)
                pending.removeFirst()
                persist()
            } catch {
                break   // retry later; permanent failures need a dead-letter list (see Q16)
            }
        }
    }

    var count: Int { pending.count }

    private func persist() {
        try? JSONEncoder().encode(pending).write(to: fileURL, options: .atomic)
    }
}
```

### State: a media player as an explicit state machine

Six booleans (`isLoading`, `isPlaying`, `isPaused`, `hasError`, `isBuffering`, `isStopped`) allow 64 combinations, most of them impossible. An enum with associated values allows only the real states, and each state carries exactly the data valid in it.

```mermaid
flowchart LR
  I["idle"] -->|"load"| L["loading"]
  L -->|"ready"| P["playing"]
  L -->|"fail"| F["failed"]
  L -->|"stop"| I
  P -->|"pause"| Pa["paused"]
  Pa -->|"play"| P
  P -->|"fail"| F
  F -->|"load"| L
  P -->|"stop"| I
  Pa -->|"stop"| I
```

```swift
import Foundation

enum PlayerState: Equatable, Sendable {
    case idle
    case loading(URL)
    case playing(URL, position: TimeInterval)
    case paused(URL, position: TimeInterval)
    case failed(URL, message: String)
}

enum PlayerEvent: Sendable {
    case load(URL)
    case ready
    case play
    case pause
    case progress(TimeInterval)
    case fail(String)
    case stop
}

extension PlayerState {
    /// Pure transition function. Returns nil for an event that is invalid in this state.
    func next(on event: PlayerEvent) -> PlayerState? {
        switch (self, event) {
        case (.idle, .load(let url)), (.failed, .load(let url)):
            .loading(url)
        case (.loading(let url), .ready):
            .playing(url, position: 0)
        case (.loading(let url), .fail(let message)), (.playing(let url, _), .fail(let message)):
            .failed(url, message: message)
        case (.playing(let url, let position), .pause):
            .paused(url, position: position)
        case (.paused(let url, let position), .play):
            .playing(url, position: position)
        case (.playing(let url, _), .progress(let position)):
            .playing(url, position: position)
        case (.playing, .stop), (.paused, .stop), (.loading, .stop):
            .idle
        default:
            nil
        }
    }
}
```

The transition function is pure, so you test the whole state machine with a table of `(state, event, expected)` rows. An `@Observable` player class holds the current state, applies events through `next(on:)`, ignores (and logs) invalid ones, and performs side effects such as calling `AVPlayer` when the state changes. That split, a pure core and an imperative shell, is what makes state machines robust: the rules are in one switch. Note the cost of `default: nil`: a new state or event is rejected until you add its row, with no compiler error. Code that renders the state should switch without a `default`, so a new state does stop it compiling.

> [!SENIOR]
> Explicit state machines pay off most where bugs are expensive: checkout, payments, ride or delivery lifecycles, media playback, authentication flows and offline sync. They also give you a shared language with product and backend teams. A state diagram in the design doc, mirrored one-to-one in an enum, makes "what happens if the user backgrounds the app during 3-D Secure?" a question you can answer by pointing at a row.

### Chain of responsibility: responder chain, interceptors and deep links

**The responder chain** lets a button deep inside a cell trigger an action on whichever controller handles it, without delegates threaded through every layer:

```swift
import UIKit

@MainActor @objc protocol FavouriteActions {
    func toggleFavourite(_ sender: Any?)
}

final class ProductCell: UICollectionViewCell {
    let favouriteButton = UIButton(type: .system)

    override init(frame: CGRect) {
        super.init(frame: frame)
        contentView.addSubview(favouriteButton)
        // nil target: UIKit walks the chain from the first responder (or this button if there is none).
        favouriteButton.addTarget(nil, action: #selector(FavouriteActions.toggleFavourite(_:)), for: .touchUpInside)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
}

final class ProductListViewController: UIViewController, FavouriteActions {
    @objc func toggleFavourite(_ sender: Any?) {
        guard let view = sender as? UIView,
              let cell = view.firstAncestor(of: ProductCell.self) else { return }
        // map the cell to its index path and item, then update the model
        _ = cell
    }
}
```

`firstAncestor(of:)` is defined in the iterator section below. The trade-off: the link between button and handler is a selector, not a type-checked reference, so it is invisible in code navigation. It shines for menu and keyboard commands that the currently focused screen should handle.

**Request interceptors** form an explicit chain where each link can modify the request, short-circuit with a response, or pass it on:

```swift
import Foundation

protocol HTTPClient: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

typealias Next = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

protocol RequestInterceptor: Sendable {
    func intercept(_ request: URLRequest, next: Next) async throws -> (Data, HTTPURLResponse)
}

struct InterceptorChain: HTTPClient {
    let interceptors: [any RequestInterceptor]
    let terminal: any HTTPClient

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try await run(request, at: 0)
    }

    private func run(_ request: URLRequest, at index: Int) async throws -> (Data, HTTPURLResponse) {
        guard index < interceptors.count else { return try await terminal.send(request) }
        return try await interceptors[index].intercept(request) { try await self.run($0, at: index + 1) }
    }
}

struct UserAgentInterceptor: RequestInterceptor {
    let value: String
    func intercept(_ request: URLRequest, next: Next) async throws -> (Data, HTTPURLResponse) {
        var request = request
        request.setValue(value, forHTTPHeaderField: "User-Agent")
        return try await next(request)
    }
}

struct MaintenanceInterceptor: RequestInterceptor {
    let isInMaintenance: @Sendable () -> Bool
    func intercept(_ request: URLRequest, next: Next) async throws -> (Data, HTTPURLResponse) {
        if isInMaintenance() {   // short-circuit: the rest of the chain never runs
            let response = HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil, headerFields: nil)!
            return (Data(), response)
        }
        return try await next(request)
    }
}
```

**Deep link handling** is a chain where each handler recognises one family of URLs, and the first match wins:

```swift
import Foundation

enum Route: Equatable, Sendable {
    case product(id: String)
    case order(id: String)
    case promo(code: String)
    case home
}

protocol DeepLinkHandler: Sendable {
    func route(for url: URL) -> Route?
}

struct ProductLinkHandler: DeepLinkHandler {
    func route(for url: URL) -> Route? {
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 2, parts[0] == "p" else { return nil }
        return .product(id: parts[1])
    }
}

struct OrderLinkHandler: DeepLinkHandler {
    func route(for url: URL) -> Route? {
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 2, parts[0] == "orders" else { return nil }
        return .order(id: parts[1])
    }
}

struct PromoLinkHandler: DeepLinkHandler {
    func route(for url: URL) -> Route? {
        guard let code = URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "promo" })?.value else { return nil }
        return .promo(code: code)
    }
}

struct DeepLinkRouter: Sendable {
    let allowedHosts: Set<String>
    let handlers: [any DeepLinkHandler]

    func route(for url: URL) -> Route {
        guard let host = url.host(), allowedHosts.contains(host) else { return .home }
        return handlers.lazy.compactMap { $0.route(for: url) }.first ?? .home
    }
}
```

Each feature module can contribute its own handler, and the router only knows the protocol. The router's output is a `Route` value that a coordinator turns into navigation, which keeps parsing testable and separate from UIKit or SwiftUI.

### Template method: a fixed algorithm with customisable steps

`UIViewController` is a template method: UIKit owns the algorithm (`loadView`, `viewDidLoad`, `viewWillAppear`, layout, `viewDidAppear`) and you override steps, calling `super`. `Operation.main()` and `UIView.draw(_:)` are the same idea.

In Swift you can express a template method without inheritance: protocol **requirements** are the customisable steps, and a protocol **extension method** that is not a requirement is the fixed skeleton, which conformers cannot override.

```swift
import Foundation

protocol SyncJob: Sendable {
    associatedtype Record: Sendable
    var name: String { get }
    func lastSyncDate() async -> Date?
    func fetchChanges(since date: Date?) async throws -> [Record]
    func apply(_ records: [Record]) async throws
    func saveSyncDate(_ date: Date) async
}

extension SyncJob {
    /// The template method: the skeleton every sync job follows.
    /// Not a protocol requirement, so it is statically dispatched and cannot be overridden.
    @discardableResult
    func run(now: Date = .now) async throws -> Int {
        let since = await lastSyncDate()
        let changes = try await fetchChanges(since: since)
        guard !changes.isEmpty else { return 0 }
        try await apply(changes)
        await saveSyncDate(now)   // only after a successful apply
        return changes.count
    }
}
```

Every job (contacts, messages, settings) implements four small steps, and the ordering rule "save the sync date only after a successful apply" lives in one place.

### Iterator: walking chains and paging through APIs

The standard library's `sequence(first:next:)` builds an iterator from a seed and a step function, which is perfect for walking linked structures such as the responder chain:

```swift
import UIKit

extension UIResponder {
    /// Walks self, next, next.next... and returns the first responder of the given type.
    func firstAncestor<T: UIResponder>(of type: T.Type) -> T? {
        sequence(first: self, next: \.next).lazy.compactMap { $0 as? T }.first
    }
}

// let controller = button.firstAncestor(of: ProductListViewController.self)
```

`AsyncSequence` turns a cursor-based API into something a caller can `for await` over, fetching the next page only when the consumer asks:

```swift
import Foundation

struct Page<Item: Sendable>: Sendable {
    let items: [Item]
    let nextCursor: String?
}

struct PagedSequence<Item: Sendable>: AsyncSequence {
    typealias Element = [Item]
    let fetch: @Sendable (_ cursor: String?) async throws -> Page<Item>

    struct AsyncIterator: AsyncIteratorProtocol {
        let fetch: @Sendable (String?) async throws -> Page<Item>
        var cursor: String?
        var finished = false

        mutating func next() async throws -> [Item]? {
            guard !finished else { return nil }
            try Task.checkCancellation()
            let page = try await fetch(cursor)
            cursor = page.nextCursor
            finished = page.nextCursor == nil
            return page.items
        }
    }

    func makeAsyncIterator() -> AsyncIterator { AsyncIterator(fetch: fetch, cursor: nil) }
}

// for try await batch in PagedSequence(fetch: api.orders) { allOrders += batch }
```

The consumer controls the pace: nothing is fetched beyond what it iterates, and breaking out of the loop stops paging.

### Mediator: coordinating components that should not know each other

A checkout screen has an address form, shipping options and a payment picker. Changing the country changes shipping options; choosing express shipping disables cash on delivery. If each component talks to the others directly, you get a web of references. A mediator owns the interactions, and components only talk to it.

```swift
import Foundation
import Observation

struct ShippingOption: Sendable, Equatable { let id: String; let isExpress: Bool }

protocol ShippingCatalog: Sendable {
    func options(forCountry code: String) async -> [ShippingOption]
}

@MainActor @Observable final class AddressForm { var countryCode = "GB" }
@MainActor @Observable final class ShippingPicker { var options: [ShippingOption] = []; var selected: ShippingOption? }
@MainActor @Observable final class PaymentPicker { var allowsCashOnDelivery = true }

@MainActor @Observable
final class CheckoutMediator {
    let address = AddressForm()
    let shipping = ShippingPicker()
    let payment = PaymentPicker()
    private let catalog: any ShippingCatalog

    init(catalog: any ShippingCatalog) { self.catalog = catalog }

    // Components report changes here; only the mediator knows the cross-component rules.
    func countryChanged(to code: String) async {
        address.countryCode = code
        let options = await catalog.options(forCountry: code)
        guard address.countryCode == code else { return }   // the country changed again while loading
        shipping.options = options
        shipping.selected = shipping.options.first
        updatePaymentRules()
    }

    func shippingSelected(_ option: ShippingOption) {
        shipping.selected = option
        updatePaymentRules()
    }

    private func updatePaymentRules() {
        payment.allowsCashOnDelivery = shipping.selected?.isExpress == false
    }
}
```

A view controller managing its subviews is the everyday mediator in UIKit. The risk is the same as with a facade: a mediator that absorbs every rule becomes a god object, so keep one per screen or flow.

### Coordinator: navigation as a behavioural pattern

A coordinator is a mediator for navigation: view controllers report intents ("user selected product 42", "checkout finished") and the coordinator decides what to show next, so screens do not know about each other.

```swift
import UIKit

@MainActor
final class ShopCoordinator {
    private let navigation: UINavigationController
    private let makeProduct: (String) -> UIViewController

    init(navigation: UINavigationController, makeProduct: @escaping (String) -> UIViewController) {
        self.navigation = navigation
        self.makeProduct = makeProduct
    }

    func handle(_ route: Route) {
        switch route {
        case .product(let id): navigation.pushViewController(makeProduct(id), animated: true)
        case .home:            navigation.popToRootViewController(animated: true)
        case .order, .promo:   break   // delegated to child coordinators in a full app
        }
    }
}
```

The deep link router above produces a `Route`, and the coordinator consumes it: a chain of responsibility feeding a mediator. Parent and child coordinators, back-swipe detection and SwiftUI navigation as state are covered in full in the coordinators and Clean Architecture topic of this section.

## Pitfalls and interview traps

> [!TRAP]
> "Delegates are weak because of performance." They are weak to avoid a retain cycle: the view controller owns the table view and is its delegate. A delegate that is **not** owned by anyone else (a standalone helper object assigned as delegate) will be deallocated immediately if the property is weak, which is a common bug with `CLLocationManager` and custom delegate objects. Keep a strong reference somewhere.

> [!TRAP]
> "NotificationCenter delivers on the main thread." It delivers synchronously on the thread that **posted** the notification. A notification posted from a background queue runs your observer there, and touching UIKit in it is a bug. With Swift 6, isolate the handler or use the async `notifications(named:)` sequence from a main-actor task.

> [!WARNING]
> KVO only works for properties that change through KVO-compliant setters. In Swift the property must be `@objc dynamic` on an `NSObject` subclass. Mutating the backing storage directly, or leaving out `dynamic`, silently produces no notifications. Calling `observe(_:)` with a key path to a property that is not `@objc` compiles but traps at run time.

> [!TRAP]
> "`withObservationTracking` calls `onChange` after every change." It fires **once**, for the first change to any property read in the `apply` closure, and it fires in `willSet`, so the model still holds the old value at that moment. You must re-register to keep observing, which SwiftUI does on each body evaluation.

> [!WARNING]
> `UndoManager` groups registrations by run loop event (`groupsByEvent` is `true`). In unit tests there is no event loop turn between your actions, so they all land in one group and a single `undo()` reverts every one of them. In tests, set `groupsByEvent = false` and wrap each action in `beginUndoGrouping()` and `endUndoGrouping()`.

> [!TRAP]
> "Modelling state with booleans is simpler." It is simpler to write and harder to keep correct: `isLoading && hasError` is representable and meaningless. An enum with associated values makes impossible states unrepresentable, and an exhaustive `switch` with no `default` turns a new state into a compile error everywhere it matters.

> [!WARNING]
> An actor-based queue or cache is reentrant. If `flush()` awaits inside a loop, a second call to `flush()` can start while the first is suspended and execute the same command twice. Guard with an `isFlushing` flag or a single stored `Task`.

## Interview questions

### Q1. When would you use a delegate, a closure, Combine or an async sequence for callbacks?

I pick by the shape of the communication. A **delegate protocol** fits a component with several related callbacks, especially ones that return answers ("should this row be selectable?", "how tall is this section?"), and long-lived relationships, which is why UIKit uses it for table views and text fields. A **closure** fits one or two callbacks configured at creation, such as `onSelect` on a cell or a completion handler, with less boilerplate.

For **a single future result**, I use an `async` function instead of either. For **a stream of values over time**, I use an `AsyncStream` or another `AsyncSequence` in new code, remembering that an `AsyncStream` has one consumer. I use Combine where several subscribers share the stream, where the codebase already relies on it, or where its operators (debounce, combine latest) are needed. For **model-to-UI state**, I use `@Observable` rather than any of these.

Costs to mention: delegates need a class-constrained protocol and a `weak` property; closures risk retain cycles unless they capture `[weak self]`; Combine and streams need explicit lifetime management through `AnyCancellable` or task cancellation.

### Q2. Why are delegate properties weak, and what goes wrong if you get it wrong?

Because the delegate usually owns the delegating object, directly or indirectly. A view controller owns its view, which owns the table view; the table view's delegate is the view controller. If `delegate` were strong, the table view would retain the view controller, forming a cycle, and neither would ever be deallocated. In Swift, a `weak` property needs a reference type, so the protocol must be constrained to `AnyObject`.

There are two failure modes. Making it **strong** leaks the whole screen, and anything it observes keeps firing. Making it weak when **nothing else owns the delegate** deallocates the delegate immediately: a classic bug is creating a helper object, assigning it as the delegate of a `CLLocationManager`, and storing it only in a local variable, so callbacks never arrive.

Some Apple APIs deliberately retain their delegate, such as `URLSession` with its delegate until the session is invalidated, and `CAAnimation`. Know which you are dealing with: a session that is never invalidated keeps its delegate alive.

### Q3. How does KVO work under the hood?

KVO uses isa-swizzling. When you add the first observer to an object, the Objective-C runtime creates (once per class) a hidden subclass named like `NSKVONotifying_Player`, and changes the observed object's class pointer to it. That subclass overrides the setter of each observed property to call `willChangeValueForKey:`, then the original setter, then `didChangeValueForKey:`, and the observation machinery notifies observers synchronously on the thread that made the change. It also overrides `class` to return the original class, so the swap is mostly invisible.

Consequences: in Swift, the property must be `@objc dynamic` so that sets go through Objective-C dispatch and reach the overridden setter. Changes made by writing the instance variable directly are not observed unless you call the will and did methods manually. Dependent keys (`fullName` depends on `firstName` and `lastName`) are declared with `keyPathsForValuesAffecting<Key>`.

Swift's `observe(_:options:changeHandler:)` returns an `NSKeyValueObservation` token, and the observation ends when the token is deallocated, which removes the old crash-prone `removeObserver` bookkeeping. I use KVO today mainly for Objective-C framework objects such as `AVPlayer`, `AVPlayerItem`, `WKWebView.estimatedProgress` and `Progress`.

### Q4. On which thread are NotificationCenter observers called, and how do you manage their lifetime?

Synchronously, on the thread that posted the notification, before `post` returns. The order in which observers are called is undefined, so never depend on it. If a background networking layer posts, your observer runs on that background thread. The block-based API lets you pass an `OperationQueue` (for example `.main`) on which the block runs instead.

For lifetime: selector-based observers registered with `addObserver(_:selector:name:object:)` are removed automatically when the observer deallocates (since iOS 9), though removing explicitly in a matching lifecycle method is still clearer. Block-based observers return an opaque token, which you must store and pass to `removeObserver(_:)`; the block usually captures `self`, so capture it weakly or you leak. The modern option is `NotificationCenter.default.notifications(named:)`, an async sequence consumed in a task, whose lifetime is the task's: in SwiftUI's `.task` modifier, it ends when the view disappears.

Design-wise, I keep NotificationCenter for system events and genuinely global broadcasts. For app-level state, a typed observable model or stream is easier to trace than a string-named bus.

### Q5. How does `@Observable` know which views to update, and what did it fix compared with `ObservableObject`?

The `@Observable` macro rewrites each stored property into a computed property backed by private storage, and adds an `ObservationRegistrar`. The getter calls `access(keyPath:)` and the setter wraps the write in `withMutation(keyPath:)`. `withObservationTracking(_:onChange:)` runs a closure while recording every key path accessed through any registrar; when one of those properties is about to change, it calls `onChange` once. SwiftUI evaluates each view's `body` inside such tracking, so it knows precisely which properties each view read.

With `ObservableObject`, the object had one `objectWillChange` publisher. Any `@Published` change invalidated every view observing the object, even views that never read that property, which caused unnecessary body evaluations in large screens. `@Observable` invalidates only views that read the changed property, works through computed properties and nested observable objects, and needs no `@Published`, `@ObservedObject` or `@StateObject` wrappers: `@State` holds an owned model, and plain properties or `@Bindable` pass it down.

Since iOS 26, UIKit uses the same tracking in `layoutSubviews`, `updateProperties()` and other update methods, which brings automatic invalidation to UIKit code.

### Q6. What does this print?

```swift
import Observation

@Observable final class Counter {
    var value = 0
    var other = 0
}

let counter = Counter()
withObservationTracking {
    _ = counter.value
} onChange: {
    print("changed")
}

print("A")
counter.other = 1
print("B")
counter.value = 1
print("C")
counter.value = 2
print("D")
```

It prints `A`, `B`, `changed`, `C`, `D`.

`other` was never read inside the tracking closure, so changing it does not trigger anything. Setting `value` to 1 triggers `onChange`, synchronously, from inside the setter before the new value is stored (it has `willSet` timing), so `changed` prints before `C`. Setting `value` to 2 prints nothing because tracking is **one-shot**: after `onChange` fires, the observation is gone until someone calls `withObservationTracking` again.

This is exactly what SwiftUI relies on: each `body` evaluation re-registers tracking for the properties it read this time. It is also why you should not read the model's new value inside `onChange` expecting the updated value; for that, schedule work after the change, or use Swift 6.2's `Observations` async sequence, which delivers values after changes settle.

### Q7. For new code, would you choose Combine, async/await or Observation?

Each solves a different problem, so I use them together rather than pick one. **Observation** is for state that UI renders: `@Observable` models with SwiftUI or, on iOS 26, UIKit's automatic tracking. **async/await** is for one-shot work, such as a request, a database query or a permission prompt, with structured cancellation. **AsyncSequence and `AsyncStream`** are for event streams: socket messages, location updates, download progress, notifications.

Combine remains supported but has had no new features in years, and Apple's new APIs are async and Observation-based. I still use it where its operators earn their keep, such as `debounce`, `combineLatest` and `throttle` in search or form validation, and in codebases already built on it, where rewriting working pipelines is rarely worth the risk. The Swift Async Algorithms package covers many of those operators for async sequences if a team wants to move away from Combine.

What I avoid is mixing them carelessly: a Combine sink that spawns unstructured tasks, or a model that publishes the same value through both `@Observable` and a Combine subject, creates two sources of truth and confusing lifetimes.

### Q8. Explain the strategy pattern with an iOS example. When is a closure enough?

Strategy defines a family of interchangeable algorithms behind one interface so the client can switch between them at run time without conditionals. Pricing is a good example: `StandardPricing`, `PeakPricing` that wraps another strategy and applies a capped multiplier, and `MembershipPricing` with a free-delivery threshold all conform to `PricingStrategy.total(for:)`. Checkout depends on the protocol; the composition root, an experiment or remote config chooses which one. Other iOS examples: validation rules for form fields, image resizing policies, retry policies, and layout strategies in a compositional layout's section provider (grid on iPad, list on compact width).

The benefits: no `if isMember ... else if isPeak ...` chain spread through checkout, each strategy is a pure function you test with a table of inputs, and new rules are new types.

A closure is enough when the strategy is a single function with no state or configuration worth naming, such as `sortBy: (Item, Item) -> Bool` or a validator `(String) -> ValidationError?`. I move to a protocol when the strategy has several methods, needs configuration, has a name worth showing in logs or analytics, or must be `Codable` to come from the server.

### Q9. How does `UndoManager` implement undo and redo, and what are the pitfalls?

`UndoManager` keeps two stacks of command groups. When you change the model, you register the **inverse** operation with `registerUndo(withTarget:handler:)`. Calling `undo()` pops the latest group and runs its handlers; while undoing, any registrations are pushed onto the redo stack instead. So if the inverse of "insert" is a "remove" that itself registers an "insert", redo works automatically, which is why the cleanest pattern is pairs of private methods that register each other.

Grouping: by default `groupsByEvent` is `true`, so all registrations in one run loop event form one undoable step. You can group explicitly with `beginUndoGrouping()` and `endUndoGrouping()`, and set a user-facing name with `setActionName(_:)`, which feeds menu titles like "Undo Delete Item".

Pitfalls: in unit tests there is no event loop turn, so automatic grouping puts every action in one group and a single `undo()` reverts them all; set `groupsByEvent = false` and group explicitly. Registrations hold captured values, so capturing large objects keeps them alive; use `levelsOfUndo` to cap memory. Clear the stacks with `removeAllActions(withTarget:)` when the document changes underneath. And in SwiftUI, use the window's undo manager from the environment so system gestures and keyboard shortcuts work.

### Q10. How do you model a checkout flow as a state machine, and why not use booleans?

I list the real states with the data each one needs: `browsingCart(Cart)`, `enteringAddress(Cart)`, `choosingPayment(Cart, Address)`, `authorising(Order)`, `awaitingThreeDS(Order, challengeURL)`, `confirmed(Receipt)`, `failed(Order?, reason)`. Then I write a pure transition function `(State, Event) -> State?` with one `switch` over both, returning `nil` for invalid transitions such as `confirm` while browsing. A thin observable shell applies events, performs side effects (API calls, presenting the 3-D Secure sheet), and logs invalid events.

Booleans (`isLoading`, `hasAddress`, `isPaying`, `didFail`) allow combinations that make no sense, such as paying with no address, and every screen must re-derive what state it is in. Bugs appear as impossible UI: a spinner over an error message. With an enum, impossible states cannot be represented, each state carries only valid data (you cannot read an order before it exists), and adding a state is a compile error at every `switch` without a `default`, such as the one that picks the screen.

Testing becomes a table of transitions, and the enum mirrors the state diagram in the design doc, which makes product and QA conversations concrete. For complex flows I also persist the state so a killed app can resume, for example after returning from a banking app.

### Q11. How does a `nil`-targeted action find its handler through the responder chain?

When a control sends an action with a `nil` target, UIKit calls `UIApplication.sendAction(_:to:from:for:)` with `to: nil`. UIKit starts at the first responder (or the sender if there is none) and walks the responder chain via `next`: subviews to superviews, a view controller's root view to the view controller, child controllers to parents, presented to presenting controllers, then the window, its window scene, the application and the app delegate. At each step it asks `target(forAction:withSender:)`, whose default implementation returns `self` if `canPerformAction(_:withSender:)` says yes (which by default means the responder implements the selector), and otherwise continues up the chain.

This is how a button deep inside a cell can trigger `toggleFavourite(_:)` on the list controller without delegates passed through each layer, and how menu commands, `UIKeyCommand` shortcuts and Edit menu actions like Copy reach whichever screen is focused. Overriding `canPerformAction` lets a responder enable or disable commands dynamically, which drives menu item validation on iPad and Mac Catalyst.

The trade-off is discoverability: the link is a selector string, not a typed reference, and nothing fails at compile time if no one handles it. I use it for commands and menus, and typed delegates or closures for core data flow.

### Q12. Design deep link handling for an app with ten feature modules.

I separate parsing from navigation. Parsing is a chain of responsibility: each feature module contributes a `DeepLinkHandler` that returns a `Route?` for URLs it recognises, and a `DeepLinkRouter` asks handlers in order and falls back to `.home`. Before any handler runs, the router validates the host against an allow list, because deep links are untrusted input. The output is a plain `Route` enum value, which is trivial to unit test with a table of URLs.

Navigation is the coordinator's job: the app coordinator receives a `Route`, decides whether prerequisites are met (signed in, onboarding done, feature enabled), stores the route as pending if not, and delegates to the right child coordinator, which builds the stack (for example, orders list then order detail, so the back button makes sense). In SwiftUI, the route becomes an append to a typed navigation path.

The same pipeline handles every entry point: universal links from `scene(_:continue:)`, custom schemes from `scene(_:openURLContexts:)` (both arrive in the connection options of `scene(_:willConnectTo:options:)` on a cold launch), push notification taps, widgets and App Intents and Spotlight. I add analytics on unmatched URLs, which catches marketing links that do not match any handler before customers report them.

### Q13. Where does UIKit use the template method pattern, and how do you write one in Swift?

UIKit's view controller lifecycle is a template method: UIKit runs a fixed algorithm (`loadView`, `viewDidLoad`, `viewWillAppear`, `viewIsAppearing`, layout passes, `viewDidAppear`) and you override individual steps. `UIView.draw(_:)`, `layoutSubviews`, `Operation.main()` and `UICollectionViewLayout.prepare()` are the same: the framework owns when, you supply what. The rule that comes with it is to call `super` where documented, because the base class's step does real work.

In Swift I prefer expressing it with protocols rather than abstract base classes, which Swift does not have. The customisable steps are protocol **requirements** (`fetchChanges(since:)`, `apply(_:)`), and the skeleton is a method in a protocol **extension** that is **not** a requirement (`run()`). Because extension-only methods are statically dispatched, conformers cannot override the skeleton, which is exactly what a template method wants: the order "fetch, apply, then save the sync date" lives in one place. Optional hooks become requirements with default implementations.

The trap is the reverse case: if a team means a method to be customisable and forgets to declare it as a requirement, a conformer's version is silently ignored when called through the protocol.

### Q14. How does `for-in` work in Swift, and what is the difference between `Sequence`, `Collection` and `AsyncSequence`?

`for x in s` compiles to `var it = s.makeIterator(); while let x = it.next() { ... }`. `IteratorProtocol` has one mutating method, `next()`, returning the next element or `nil` when finished.

`Sequence` only requires `makeIterator()`, so it promises a single pass: iterating twice may produce different results or nothing, as with a sequence reading from a stream. `Collection` adds indices, a `startIndex` and `endIndex`, subscripting, and guarantees multi-pass, non-destructive iteration; `BidirectionalCollection` and `RandomAccessCollection` add backwards traversal and O(1) index offsets, which algorithms like `reversed()` and `count` rely on. `AsyncSequence` is the async mirror: its iterator's `next()` is `async` and may throw, and `for await` (or `for try await`) desugars the same way. It is pull-based, so a paged API fetches the next page only when the consumer asks.

Practical uses: `sequence(first:next:)` to walk the responder chain or a linked list, `zip` and `stride` as lazy iterators, and custom `AsyncSequence` types for cursor pagination. Swift 6.4 also adds borrowing iteration so `for-in` works over noncopyable containers without copying elements.

### Q15. How do mediator, observer and coordinator differ?

All three reduce direct coupling, but with different topology and intent. **Observer** is one-to-many broadcast: a subject notifies whoever is listening and does not know or care what they do. It is ideal when the source should not depend on its consumers, such as a model notifying views.

**Mediator** is many-to-many coordination through a hub: components report events to the mediator, and the mediator applies the rules that connect them ("country changed, so reload shipping options and update payment availability"). Components do not know each other. A view controller managing its subviews is the everyday UIKit mediator.

**Coordinator** is a mediator specialised for navigation and flow. Screens report intents ("product selected", "checkout finished") and the coordinator decides what to show next, owning the navigation controller and child flows. That keeps screens reusable in different flows and makes deep links possible, because the coordinator can build any stack from a route.

The shared risk is the hub becoming a god object. I scope mediators to one screen and coordinators to one flow, with parent and child coordinators for larger journeys.

### Q16. Design an offline action queue for an app used by field workers with poor connectivity.

I model each user intent as a `Codable` command, an enum like `PendingAction.submitInspection(id, payload, clientID)`, and append it to a persistent queue before updating the UI optimistically. The queue is an actor that writes to disk atomically after every change (or uses SQLite or SwiftData for large payloads), so a crash or force-quit loses nothing.

Execution rules: process in order per entity so a later edit never overtakes an earlier create; stop at the first retryable failure and resume on connectivity changes (`NWPathMonitor`), app foreground, or a `BGTaskScheduler` background task; guard against reentrancy so two flushes cannot send the same command; and give every command a client-generated ID that the backend treats as an idempotency key, so a retry after a lost response does not duplicate data.

Failures split into retryable (timeouts, 5xx) with backoff, and permanent (validation errors, 409 conflicts), which move the command to a dead-letter list and surface it to the user with a way to fix or discard it. For conflicts I agree a policy per entity with the backend: server wins, last write wins with timestamps, or field-level merge. I expose queue state (pending count, last sync time, failed items) in the UI, add observability on queue age and failure rates, and test with network link conditioner profiles and kill-and-relaunch scenarios.

## Problem solving

### Problem 1: Checkout state machine with table-driven tests

Model a checkout with states `cart`, `address`, `payment`, `authorising`, `confirmed` and `failed`, and events `proceed`, `back`, `submit`, `succeeded(receiptID)` and `declined(reason)`. A declined payment returns to `payment` after the user acknowledges it with `retry`. Write the transition function and Swift Testing tests that cover valid and invalid transitions in one parameterised test.

#### Solution

```swift
import Testing

enum CheckoutState: Equatable, Sendable {
    case cart
    case address
    case payment
    case authorising
    case confirmed(receiptID: String)
    case failed(reason: String)
}

enum CheckoutEvent: Equatable, Sendable {
    case proceed
    case back
    case submit
    case succeeded(receiptID: String)
    case declined(reason: String)
    case retry
}

extension CheckoutState {
    func next(on event: CheckoutEvent) -> CheckoutState? {
        switch (self, event) {
        case (.cart, .proceed):                  .address
        case (.address, .proceed):               .payment
        case (.address, .back):                  .cart
        case (.payment, .back):                  .address
        case (.payment, .submit):                .authorising
        case (.authorising, .succeeded(let id)): .confirmed(receiptID: id)
        case (.authorising, .declined(let why)): .failed(reason: why)
        case (.failed, .retry):                  .payment
        default:                                 nil   // includes back while authorising, anything after confirmed
        }
    }
}

struct Transition: Sendable, CustomTestStringConvertible {
    let from: CheckoutState
    let event: CheckoutEvent
    let expected: CheckoutState?
    var testDescription: String { "\(from) + \(event) -> \(String(describing: expected))" }
}

let transitions: [Transition] = [
    .init(from: .cart, event: .proceed, expected: .address),
    .init(from: .address, event: .back, expected: .cart),
    .init(from: .payment, event: .submit, expected: .authorising),
    .init(from: .authorising, event: .succeeded(receiptID: "R1"), expected: .confirmed(receiptID: "R1")),
    .init(from: .authorising, event: .declined(reason: "card"), expected: .failed(reason: "card")),
    .init(from: .failed(reason: "card"), event: .retry, expected: .payment),
    // invalid transitions
    .init(from: .cart, event: .submit, expected: nil),
    .init(from: .authorising, event: .back, expected: nil),
    .init(from: .confirmed(receiptID: "R1"), event: .back, expected: nil),
]

@Test(arguments: transitions)
func checkoutTransition(_ transition: Transition) {
    #expect(transition.from.next(on: transition.event) == transition.expected)
}
```

The transition function is the single source of truth for the flow. Blocking `back` during `authorising` prevents the user from leaving mid-payment, a rule that would otherwise be scattered across button handlers. The parameterised test reports each row separately, so a failing transition is named in the test output.

### Problem 2: Test undo and redo for the to-do list

Using `TodoListModel` from the command example, write Swift Testing tests that add two items, delete one, then undo and redo, checking the list and the undo menu title at each step.

#### Solution

```swift
import Foundation
import Testing

@MainActor @Suite struct TodoUndoTests {
    /// UndoManager groups by run loop event by default. A test has no loop turn between
    /// actions, so they would form one undo step: disable automatic grouping and group each user action explicitly.
    private func makeModel() -> (TodoListModel, UndoManager) {
        let undo = UndoManager()
        undo.groupsByEvent = false
        return (TodoListModel(undoManager: undo), undo)
    }

    private func perform(_ undo: UndoManager, _ action: () -> Void) {
        undo.beginUndoGrouping()
        action()
        undo.endUndoGrouping()
    }

    @Test func undoAndRedoDelete() {
        let (model, undo) = makeModel()
        perform(undo) { model.add("Milk") }
        perform(undo) { model.add("Eggs") }
        perform(undo) { model.delete(at: 0) }

        #expect(model.items.map(\.title) == ["Eggs"])
        #expect(undo.undoMenuItemTitle == "Undo Delete Item")

        undo.undo()
        #expect(model.items.map(\.title) == ["Milk", "Eggs"])
        #expect(undo.redoMenuItemTitle == "Redo Delete Item")

        undo.redo()
        #expect(model.items.map(\.title) == ["Eggs"])
    }

    @Test func undoingEverythingEmptiesTheList() {
        let (model, undo) = makeModel()
        perform(undo) { model.add("Milk") }
        perform(undo) { model.add("Eggs") }

        while undo.canUndo { undo.undo() }

        #expect(model.items.isEmpty)
        #expect(undo.canRedo)
    }
}
```

The tests rely on the paired private methods registering each other's inverse: undoing a delete calls `insert`, which registers a `remove`, and `UndoManager` files that registration as the redo. Explicit grouping makes each user action one undo step, exactly as automatic grouping does in a running app. `undoMenuItemTitle` checks that `setActionName` was called in the right place, which is what users see in the Edit menu and the shake-to-undo alert.

## Recap

- Delegates are `weak` to break ownership cycles and need `AnyObject` protocols; use closures for one or two callbacks, async functions for single results, streams for values over time.
- NotificationCenter delivers synchronously on the posting thread; KVO works by isa-swizzling and needs `@objc dynamic`; Combine sends in `willSet`; Observation tracks reads per property.
- `withObservationTracking` is one-shot with `willSet` timing; SwiftUI re-registers on every body run, and iOS 26 UIKit tracks reads in `updateProperties()` and `layoutSubviews`.
- Strategy swaps pure algorithms behind one interface (pricing, validation, layout); a closure is enough for a single stateless function.
- Commands make actions storable: `UndoManager` registers inverses, offline queues persist `Codable` intents with idempotency keys and a reentrancy guard.
- Model flows as enum state machines with a pure transition function; impossible states become unrepresentable and transitions become a test table.
- Chain of responsibility covers the responder chain (`nil`-targeted actions), request interceptors and deep link handlers that each return `Route?`.
- Template method in Swift: requirements are the steps, a non-requirement extension method is the fixed skeleton.
- `for-in` is `makeIterator()` plus `next()`; `Sequence` may be single-pass, `Collection` is multi-pass, `AsyncSequence` is pull-based and ideal for pagination.
- Mediator and coordinator centralise interactions and navigation; keep each scoped to one screen or flow to avoid god objects.
