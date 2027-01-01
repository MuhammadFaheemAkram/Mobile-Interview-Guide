---
title: Coordinators, VIPER & Clean Architecture
summary: MVVM-C with app and child coordinators, a full ride booking flow, SwiftUI routers with NavigationPath, VIPER's roles and cost, and Clean Architecture layers, use cases, repositories, mapping and the dependency rule.
level: senior
tags: [architecture, coordinator, mvvm-c, router, navigationstack, viper, clean-architecture, use-cases, repositories]
checked: 2026-12-23
---

## Overview

MVVM answers "where does presentation logic live?". It does not answer **"who decides which screen comes next?"** or **"where do business rules live so that three screens can share them?"**. This topic covers the patterns that answer those two questions:

- **Coordinators (MVVM-C)** take navigation out of view controllers. Each flow (onboarding, booking, checkout) has an object that creates screens, injects their dependencies and decides what comes next.
- **Routers in SwiftUI** do the same job with `NavigationStack`, a path array or `NavigationPath`, and sheets as state.
- **VIPER** splits each screen into View, Interactor, Presenter, Entity and Router. It is the most granular of the common iOS architectures and the most expensive.
- **Clean Architecture** organises the whole app into layers (domain, data, presentation) with dependencies pointing inward. It is about **the app**, not one screen, and combines with MVVM, MVVM-C or TCA at the presentation layer.

Senior interviews use these topics to probe judgement: can you build a flow that survives the back-swipe gesture without leaking a coordinator, explain why VIPER fell out of favour, and say when Clean Architecture is the right call and when it is ceremony for a five-screen app?

## How it works under the hood

### Why navigation does not belong in a view controller

In plain UIKit, `TripListViewController` pushes `TripDetailViewController` itself. That means it imports the next screen, knows how to build it (including all of its dependencies) and decides the transition style. Three consequences follow:

1. **Screens cannot be reused in another flow.** The trip list used inside "Support" needs a different detail screen; now the list has an `if`.
2. **Dependencies leak.** To build the detail screen the list must hold the detail screen's dependencies, so they propagate down the whole stack.
3. **Flows are invisible.** The checkout flow is spread across five controllers' `didSelect` methods; nobody can read it in one place.

A coordinator inverts this. View controllers (or their view models) only **emit intents** ("pickup confirmed", "vehicle chosen"). The coordinator holds the flow as readable code.

### The coordinator tree

```mermaid
flowchart TD
  App["AppCoordinator: owns UIWindow"] --> Auth["AuthCoordinator"]
  App --> Main["MainTabCoordinator: owns UITabBarController"]
  Main --> Home["HomeCoordinator: nav stack 1"]
  Main --> History["HistoryCoordinator: nav stack 2"]
  Home --> Booking["BookingCoordinator: child flow"]
  Booking --> Payment["PaymentMethodCoordinator: modal child"]
```

Rules that keep the tree healthy:

- **A parent strongly owns its children** in a `children` array. Nothing else retains a coordinator, because view controllers do not know coordinators exist.
- **Children report back through a closure or delegate** (`onFinish`), and the parent removes the child. A child that is never removed is a **leak**: it holds its view models and services for the life of the parent.
- **Every exit path must finish the flow**: the "Done" button, the close button, a successful booking, the interactive back swipe and a modal swipe-down. The last two are the ones people forget, because UIKit performs them without asking your code.
- **Coordinators own construction.** They are the local composition root for their flow: they build view models with the dependencies the flow needs.

### Detecting system-driven exits

| Exit | How you detect it |
| --- | --- |
| Back button or edge swipe in a push flow | `UINavigationControllerDelegate.navigationController(_:didShow:animated:)` and check whether the flow's first controller is no longer in `viewControllers` |
| Modal swipe-down | `UIAdaptivePresentationControllerDelegate.presentationControllerDidDismiss(_:)` |
| Programmatic dismissal | Your own code, so call `finish` directly |
| Tab switch | Usually not an exit; tab coordinators live as long as the tab bar |

An alternative to the navigation delegate is a small `UIViewController` subclass or a `didMove(toParent:)` hook that calls back when removed, but the delegate is the most widely understood approach.

### Coordinators in SwiftUI: navigation as state

SwiftUI navigation is **declarative**: the stack is a value. `NavigationStack(path:)` binds to an array of `Hashable` routes or to a type-erased `NavigationPath`. Pushing is `path.append(route)`, popping is `path.removeLast()`, popping to root is `path.removeAll()` (`path.removeLast(path.count)` for a `NavigationPath`), and a deep link is assigning a whole array. Sheets and full-screen covers are optional state (`sheet(item:)`).

So the SwiftUI equivalent of a coordinator is a **router**: an `@Observable` object that owns `path` and presentation state, exposes intents (`showVehicles(for:)`), and maps routes to destination views. There is no need to detect the back swipe: SwiftUI removes the element from `path` for you.

| | UIKit coordinator | SwiftUI router |
| --- | --- | --- |
| Stack representation | `UINavigationController.viewControllers` (imperative) | `[Route]` or `NavigationPath` (value) |
| Back swipe handling | Delegate callback, manual cleanup | Automatic, the path shrinks |
| Deep link | Build and push several controllers | Assign `path = [.a, .b, .c]` |
| State restoration | Manual | `NavigationPath.CodableRepresentation` or `Codable` routes |
| Child flows | Child coordinators | Nested routers, or one router per `NavigationStack` |
| Testing | Fake navigation controller, inspect the stack | Assert on `router.path` |

### VIPER roles and wiring

```mermaid
flowchart LR
  V["View: UIViewController"] -- "user events" --> P["Presenter"]
  P -- "display commands" --> V
  P -- "requests" --> I["Interactor"]
  I -- "results" --> P
  I --> E["Entity: plain models"]
  P -- "navigate" --> R["Router or Wireframe"]
  R -- "builds and presents modules" --> V
```

| Role | Responsibility | Knows about |
| --- | --- | --- |
| **View** | Displays what the presenter says, forwards user events | Presenter protocol |
| **Interactor** | Business logic for one use case: fetch, validate, compute | Entities, services, repositories |
| **Presenter** | Turns interactor results into view models, decides what to show, asks router to navigate | View, interactor and router protocols |
| **Entity** | Plain data models | Nothing |
| **Router (wireframe)** | Builds modules and performs navigation | UIKit navigation, other modules' builders |

A **builder** (or assembly) creates the view, interactor, presenter and router and wires them, because they hold references to each other through protocols (entities are just the data they pass around). The memory graph has to be designed: the view strongly holds the presenter, the presenter weakly holds the view, the presenter strongly holds the interactor and router, the router weakly holds the view controller it navigates from.

### Clean Architecture and the dependency rule

Clean Architecture arranges code in concentric layers. The **dependency rule**: source code dependencies point only inward. Inner layers do not import, name or know anything in outer layers.

```mermaid
flowchart LR
  subgraph Outer["Frameworks and drivers"]
    UI["UIKit, SwiftUI"]
    Net["URLSession, SwiftData, Keychain"]
  end
  subgraph Adapters["Interface adapters"]
    VM["View models, presenters"]
    Repo["Repository implementations, DTOs, mappers"]
  end
  subgraph Domain["Domain: innermost"]
    UC["Use cases"]
    Ent["Entities"]
    Proto["Repository protocols"]
  end
  UI --> VM
  VM --> UC
  Net --> Repo
  Repo --> Proto
  UC --> Proto
  UC --> Ent
```

The trick that makes the arrows work is **dependency inversion**. The use case needs data from the network, but the domain cannot import the data layer. So the **domain declares the protocol** (`RideRepository`) and the **data layer implements it**. At runtime the call goes domain to data; at compile time the dependency goes data to domain.

On iOS the three practical layers are:

| Layer | Contains | Imports |
| --- | --- | --- |
| **Domain** | Entities, value types, use cases, repository protocols, domain errors | Foundation only (ideally not even that for pure logic) |
| **Data** | Repository implementations, API clients, DTOs, persistence models, mappers, caching | Domain, networking, SwiftData or GRDB, Keychain |
| **Presentation** | View models, views, coordinators or routers, display mappers | Domain, UIKit or SwiftUI |

The **app target** (composition root) is the only place that imports all three and wires concrete data implementations into presentation.

### Mapping between layers

Each boundary has its own model, and mapping happens at the boundary:

| Boundary | From | To | Who maps |
| --- | --- | --- | --- |
| Network to data | JSON | `RideDTO: Decodable` | `JSONDecoder` |
| Data to domain | `RideDTO`, `RideRecord` (SwiftData) | `Ride` entity | Repository or a dedicated mapper |
| Domain to presentation | `Ride`, `Money` | `RideRow` with formatted strings | View model or display mapper |
| Errors | `URLError`, HTTP 4xx, decoding errors | `RideError.noDriversAvailable` | Repository |

Mapping costs code but buys independence: a renamed JSON field changes one DTO and one mapper, not 40 views. Errors deserve the same treatment; a view model that switches over `URLError.Code` has a data-layer dependency in disguise.

## Code examples

### Shared domain types for the booking flow

```swift
import Foundation

struct Place: Hashable, Sendable { let name: String; let latitude: Double; let longitude: Double }
struct VehicleOption: Hashable, Sendable, Identifiable { let id: String; let name: String; let etaMinutes: Int }
struct Quote: Hashable, Sendable {
    let id: UUID
    let pickup: Place
    let dropoff: Place
    let vehicle: VehicleOption
    let fareMinorUnits: Int
    let surgeMultiplier: Double
}
struct RideID: Hashable, Sendable { let rawValue: String }
enum PaymentMethod: Hashable, Sendable { case cash, card(last4: String), wallet }

enum BookingOutcome: Sendable { case booked(RideID), cancelled }
```

### MVVM-C in UIKit: the coordinator protocol and the app coordinator

```swift
import UIKit

@MainActor
protocol Coordinator: AnyObject {
    var children: [any Coordinator] { get set }
    func start()
}

extension Coordinator {
    func add(_ child: any Coordinator) { children.append(child) }
    func remove(_ child: any Coordinator) { children.removeAll { $0 === child } }
}

@MainActor
final class AppCoordinator: Coordinator {
    var children: [any Coordinator] = []
    private let window: UIWindow
    private let dependencies: AppDependencies

    init(window: UIWindow, dependencies: AppDependencies) {
        self.window = window
        self.dependencies = dependencies
    }

    func start() {
        dependencies.session.isSignedIn ? showMain() : showAuth()
        window.makeKeyAndVisible()
    }

    private func showAuth() {
        let navigation = UINavigationController()
        let auth = AuthCoordinator(navigation: navigation, dependencies: dependencies)
        auth.onFinish = { [weak self, weak auth] in
            guard let self, let auth else { return }
            remove(auth)                       // release the finished flow
            showMain()
        }
        add(auth)
        auth.start()
        window.rootViewController = navigation
    }

    private func showMain() {
        let main = MainTabCoordinator(dependencies: dependencies)
        main.onSignOut = { [weak self, weak main] in
            guard let self, let main else { return }
            remove(main)
            showAuth()
        }
        children.removeAll()                    // drop auth and any stale flows
        add(main)
        main.start()
        window.rootViewController = main.rootViewController
    }
}
```

The `SceneDelegate` creates `AppCoordinator` and keeps it in a strong property. That single strong reference is the root of the whole tree.

### A full ride booking flow with a child coordinator

The flow: choose pickup, choose vehicle, review and confirm (with an optional payment method change in a modal child flow), then hand over to trip tracking. The flow can end by booking, by the close button, or by the user swiping back from the first screen.

```swift
@MainActor
final class BookingCoordinator: NSObject, Coordinator {
    var children: [any Coordinator] = []
    var onFinish: ((BookingOutcome) -> Void)?

    private let navigation: UINavigationController
    private let deps: BookingDependencies
    private weak var firstScreen: UIViewController?
    private var entered = false                 // the first screen has been on the stack
    private var paymentMethod: PaymentMethod = .cash
    private var finished = false

    init(navigation: UINavigationController, deps: BookingDependencies) {
        self.navigation = navigation
        self.deps = deps
    }

    func start() {
        navigation.delegate = self
        let model = PickupViewModel(places: deps.places)
        model.onPickupConfirmed = { [weak self] pickup, dropoff in self?.showVehicles(pickup: pickup, dropoff: dropoff) }
        let screen = PickupViewController(viewModel: model)
        firstScreen = screen
        navigation.pushViewController(screen, animated: true)
    }

    private func showVehicles(pickup: Place, dropoff: Place) {
        let model = VehicleSelectionViewModel(pickup: pickup, dropoff: dropoff, quotes: deps.quotes)
        model.onQuoteChosen = { [weak self] quote in self?.showConfirmation(quote) }
        navigation.pushViewController(VehicleSelectionViewController(viewModel: model), animated: true)
    }

    private func showConfirmation(_ quote: Quote) {
        let model = ConfirmRideViewModel(quote: quote, payment: paymentMethod, requestRide: deps.requestRide)
        model.onChangePayment = { [weak self, weak model] in
            self?.showPaymentPicker { method in model?.update(payment: method) }
        }
        model.onBooked = { [weak self] rideID in self?.finish(.booked(rideID)) }
        model.onClose = { [weak self] in self?.finish(.cancelled) }
        navigation.pushViewController(ConfirmRideViewController(viewModel: model), animated: true)
    }

    private func showPaymentPicker(completion: @escaping (PaymentMethod) -> Void) {
        let child = PaymentMethodCoordinator(presenter: navigation, wallet: deps.wallet)
        child.onFinish = { [weak self, weak child] method in
            guard let self, let child else { return }
            remove(child)
            if let method { paymentMethod = method; completion(method) }
        }
        add(child)
        child.start()
    }

    private func finish(_ outcome: BookingOutcome) {
        guard !finished else { return }           // several exits can race; finish once
        finished = true
        if navigation.delegate === self { navigation.delegate = nil }
        onFinish?(outcome)
    }
}

extension BookingCoordinator: UINavigationControllerDelegate {
    func navigationController(_ navigationController: UINavigationController,
                              didShow viewController: UIViewController, animated: Bool) {
        // Look at the stack, not only at the "from" controller: the back button's long-press menu
        // and popToRoot can remove several screens at once. A nil firstScreen was popped and freed.
        if let firstScreen, navigationController.viewControllers.contains(firstScreen) { entered = true; return }
        guard entered else { return }               // an older transition's didShow: our screen isn't on the stack yet
        finish(.cancelled)                          // user went back out of the flow
    }
}
```

The parent starts it and decides what happens next:

```swift
@MainActor
final class HomeCoordinator: Coordinator {
    var children: [any Coordinator] = []
    let navigation = UINavigationController()
    private let deps: AppDependencies

    init(deps: AppDependencies) { self.deps = deps }

    func start() {
        let model = HomeViewModel(location: deps.location)
        model.onBookRide = { [weak self] in self?.startBooking() }
        navigation.setViewControllers([HomeViewController(viewModel: model)], animated: false)
    }

    private func startBooking() {
        let booking = BookingCoordinator(navigation: navigation, deps: deps.booking)
        booking.onFinish = { [weak self, weak booking] outcome in
            guard let self, let booking else { return }
            remove(booking)
            switch outcome {
            case .booked(let rideID): showTracking(rideID)   // replace the booking screens
            case .cancelled: navigation.popToRootViewController(animated: true)
            }
        }
        add(booking)
        booking.start()
    }

    private func showTracking(_ rideID: RideID) {
        let tracking = TripTrackingViewController(viewModel: TripTrackingViewModel(rideID: rideID, tracker: deps.tracker))
        navigation.setViewControllers([navigation.viewControllers[0], tracking], animated: true)
    }
}
```

The modal child flow finishes on its own close button, on selection and on swipe-down:

```swift
@MainActor
final class PaymentMethodCoordinator: NSObject, Coordinator, UIAdaptivePresentationControllerDelegate {
    var children: [any Coordinator] = []
    var onFinish: ((PaymentMethod?) -> Void)?
    private weak var presenter: UIViewController?
    private let wallet: WalletService

    init(presenter: UIViewController, wallet: WalletService) {
        self.presenter = presenter
        self.wallet = wallet
    }

    func start() {
        let model = PaymentMethodsViewModel(wallet: wallet)
        model.onSelect = { [weak self] method in self?.dismiss(with: method) }
        model.onClose = { [weak self] in self?.dismiss(with: nil) }
        let navigation = UINavigationController(rootViewController: PaymentMethodsViewController(viewModel: model))
        navigation.presentationController?.delegate = self
        presenter?.present(navigation, animated: true)
    }

    private func dismiss(with method: PaymentMethod?) {
        presenter?.dismiss(animated: true)
        onFinish?(method)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        onFinish?(nil)                              // swipe-down: no selection
    }
}
```

> [!WARNING]
> `navigation.delegate = self` steals the delegate. If the parent also needs it (for custom transitions, for example), you get silent bugs. Larger apps use **one** navigation delegate object per navigation controller that forwards "controller popped" events to whichever coordinator registered the popped controller, or a router object that wraps `UINavigationController` and stores a completion closure per pushed controller.

### Coordinators in SwiftUI: a router with a typed path

```swift
import SwiftUI

enum BookingRoute: Hashable {
    case vehicles(pickup: Place, dropoff: Place)
    case confirm(Quote)
}

enum BookingSheet: Identifiable {
    case paymentMethods
    var id: Self { self }
}

@MainActor
@Observable
final class BookingRouter {
    var path: [BookingRoute] = []
    var sheet: BookingSheet?
    var onFinish: ((BookingOutcome) -> Void)?

    func showVehicles(pickup: Place, dropoff: Place) { path.append(.vehicles(pickup: pickup, dropoff: dropoff)) }
    func showConfirmation(_ quote: Quote) { path.append(.confirm(quote)) }
    func showPaymentMethods() { sheet = .paymentMethods }
    func dismissSheet() { sheet = nil }
    func finish(_ outcome: BookingOutcome) { onFinish?(outcome) }

    /// Deep link: open the confirmation screen directly with the right back stack.
    func restore(pickup: Place, dropoff: Place, quote: Quote) {
        path = [.vehicles(pickup: pickup, dropoff: dropoff), .confirm(quote)]
    }
}

struct BookingFlowView: View {
    @State private var router = BookingRouter()
    let deps: BookingDependencies
    let onFinish: (BookingOutcome) -> Void

    var body: some View {
        NavigationStack(path: $router.path) {
            PickupScreen(places: deps.places)
                .navigationDestination(for: BookingRoute.self) { route in
                    switch route {
                    case let .vehicles(pickup, dropoff):
                        VehicleSelectionScreen(pickup: pickup, dropoff: dropoff, quotes: deps.quotes)
                    case let .confirm(quote):
                        ConfirmRideScreen(quote: quote, requestRide: deps.requestRide)
                    }
                }
        }
        .sheet(item: $router.sheet) { sheet in
            switch sheet {
            case .paymentMethods: PaymentMethodsScreen(wallet: deps.wallet)
            }
        }
        .environment(router)                        // screens call router intents
        .onAppear { router.onFinish = onFinish }
    }
}

// Simplified to show routing: the real screen uses a view model (see ConfirmRideViewModel below)
// for the chosen payment method, error messages and blocking double taps.
struct ConfirmRideScreen: View {
    @Environment(BookingRouter.self) private var router
    let quote: Quote
    let requestRide: RequestRideUseCase

    var body: some View {
        VStack {
            Button("Change payment") { router.showPaymentMethods() }
            Button("Confirm ride") {
                Task {
                    if let id = try? await requestRide(quote: quote, payment: .cash) { router.finish(.booked(id)) }
                }
            }
        }
    }
}
```

Screens never import each other. They call intents on the router, which they get from the environment, so a screen can be reused in another flow that provides a router with the same intents (usually through a small protocol). With `[BookingRoute]` the path is typed and easy to assert on in tests; `NavigationPath` is the type-erased alternative when one stack must hold routes from several modules that do not share an enum.

> [!TIP]
> For state restoration, make routes `Codable`, encode `path` to `Data` and keep it in `@SceneStorage` or on disk. With `NavigationPath`, use `path.codable` to get a `CodableRepresentation`, which is non-nil only if every element is `Codable`.

### VIPER: one module, wired by a builder

```swift
import UIKit

// MARK: Contracts
@MainActor protocol TripListView: AnyObject { func display(_ rows: [TripRow]); func displayError(_ message: String) }
@MainActor protocol TripListPresenting { func viewDidLoad(); func didSelectRow(at index: Int) }
protocol TripListInteracting: Sendable { func fetchTrips() async throws -> [Trip] }
@MainActor protocol TripListRouting { func showDetail(for trip: Trip) }

// MARK: Interactor: business logic for this use case
struct TripListInteractor: TripListInteracting {
    let repository: TripRepository
    func fetchTrips() async throws -> [Trip] {
        try await repository.trips().sorted { $0.date > $1.date }   // rule: newest first
    }
}

// MARK: Presenter: maps results to display, decides navigation
@MainActor
final class TripListPresenter: TripListPresenting {
    weak var view: TripListView?
    private let interactor: TripListInteracting
    private let router: TripListRouting
    private var trips: [Trip] = []

    init(interactor: TripListInteracting, router: TripListRouting) {
        self.interactor = interactor
        self.router = router
    }

    func viewDidLoad() {
        Task {
            do {
                trips = try await interactor.fetchTrips()
                view?.display(trips.map { TripRowMapper.row(for: $0) })
            } catch {
                view?.displayError("Could not load trips.")
            }
        }
    }

    func didSelectRow(at index: Int) { router.showDetail(for: trips[index]) }
}

// MARK: Router: builds the next module and navigates
@MainActor
final class TripListRouter: TripListRouting {
    weak var viewController: UIViewController?
    func showDetail(for trip: Trip) {
        viewController?.navigationController?.pushViewController(TripDetailModule.build(trip: trip), animated: true)
    }
}

// MARK: Builder: the only place that knows all concrete types
@MainActor
enum TripListModule {
    static func build(repository: TripRepository) -> UIViewController {
        let router = TripListRouter()
        let presenter = TripListPresenter(interactor: TripListInteractor(repository: repository), router: router)
        let view = TripListViewController(presenter: presenter)   // view holds presenter strongly
        presenter.view = view                                       // presenter holds view weakly
        router.viewController = view                                // router holds view weakly
        return view
    }
}
```

Count the pieces: four protocols, four concrete types, one builder, for a list that loads and navigates. That is the boilerplate cost. Classic VIPER is even heavier because the interactor reports back through an `InteractorOutput` protocol instead of `async` return values, and many teams generate modules with Xcode templates or a code generator.

### Clean Architecture: domain, data and presentation for "request a ride"

Domain: pure Swift, owns the rules and the contracts.

```swift
// Domain module. Quote, PaymentMethod and RideID live here too and are public.
public struct Money: Hashable, Sendable { public let minorUnits: Int; public let currency: String }

public enum RideRequestError: Error, Equatable, Sendable {
    case surgeNotAccepted(multiplier: Double)
    case paymentDeclined
    case noDriversAvailable
    case network
}

public protocol RideRepository: Sendable {
    func request(quoteID: UUID, payment: PaymentMethod) async throws(RideRequestError) -> RideID
}

public protocol PaymentEligibility: Sendable {
    func canPay(_ amount: Money, with method: PaymentMethod) async -> Bool
}

/// One business operation; reusable from the booking flow, a widget intent or Siri.
public struct RequestRideUseCase: Sendable {
    private let rides: RideRepository
    private let payments: PaymentEligibility
    private let surgeLimit: Double

    public init(rides: RideRepository, payments: PaymentEligibility, surgeLimit: Double = 2.0) {
        self.rides = rides
        self.payments = payments
        self.surgeLimit = surgeLimit
    }

    public func callAsFunction(quote: Quote, payment: PaymentMethod,
                               surgeAccepted: Bool = false) async throws(RideRequestError) -> RideID {
        if quote.surgeMultiplier > surgeLimit && !surgeAccepted {
            throw .surgeNotAccepted(multiplier: quote.surgeMultiplier)
        }
        let fare = Money(minorUnits: quote.fareMinorUnits, currency: "PKR")
        guard await payments.canPay(fare, with: payment) else { throw .paymentDeclined }
        return try await rides.request(quoteID: quote.id, payment: payment)
    }
}
```

Data: implements the domain protocol, owns DTOs and error mapping.

```swift
// Data module: imports Domain
import Foundation

struct RideRequestDTO: Encodable { let quote_id: String; let payment_type: String; let card_last4: String? }
struct RideResponseDTO: Decodable { let ride_id: String }

struct RemoteRideRepository: RideRepository {
    let client: HTTPClient                         // protocol over URLSession, also in Data

    func request(quoteID: UUID, payment: PaymentMethod) async throws(RideRequestError) -> RideID {
        let body = RideRequestDTO(quote_id: quoteID.uuidString,
                                  payment_type: payment.wireName,
                                  card_last4: payment.last4)
        do {
            let dto: RideResponseDTO = try await client.post("/v2/rides", body: body)
            return RideID(rawValue: dto.ride_id)        // DTO to entity
        } catch let error as HTTPError where error.status == 409 {
            throw .noDriversAvailable                    // transport error to domain error
        } catch let error as HTTPError where error.status == 402 {
            throw .paymentDeclined
        } catch {
            throw .network
        }
    }
}

private extension PaymentMethod {
    var wireName: String {
        switch self {
        case .cash: "cash"
        case .card: "card"
        case .wallet: "wallet"
        }
    }
    var last4: String? { if case let .card(last4) = self { last4 } else { nil } }
}
```

Presentation: the view model depends on the use case, never on the repository implementation.

```swift
// Presentation module: imports Domain only
import Observation

@MainActor
@Observable
final class ConfirmRideViewModel {
    enum State: Equatable { case ready, requesting, needsSurgeConsent(String), failed(String) }

    private(set) var state: State = .ready
    private(set) var payment: PaymentMethod
    var onBooked: ((RideID) -> Void)?
    var onClose: (() -> Void)?
    var onChangePayment: (() -> Void)?

    private let quote: Quote
    private let requestRide: RequestRideUseCase

    init(quote: Quote, payment: PaymentMethod, requestRide: RequestRideUseCase) {
        self.quote = quote
        self.payment = payment
        self.requestRide = requestRide
    }

    func update(payment: PaymentMethod) { self.payment = payment }

    func confirm(surgeAccepted: Bool = false) async {
        state = .requesting
        do {
            let id = try await requestRide(quote: quote, payment: payment, surgeAccepted: surgeAccepted)
            onBooked?(id)
        } catch .surgeNotAccepted(let multiplier) {
            state = .needsSurgeConsent("Fares are \(multiplier.formatted())x higher right now.")
        } catch .paymentDeclined {
            state = .failed("Your payment method was declined.")
        } catch .noDriversAvailable {
            state = .failed("No drivers nearby. Try again in a minute.")
        } catch {
            state = .failed("Something went wrong.")
        }
    }
}
```

With typed throws, the `catch` clauses can match `RideRequestError` cases directly, and the view model never sees `URLError` or an HTTP status. The compiler does not check a list of `catch` patterns for exhaustiveness, so the final plain `catch` is still required; use `catch { switch error { ... } }` if you want every case checked.

### Folder and module structure

A feature-first structure with layers inside each feature scales better than a layer-first one, because a feature can later become its own package without moving files across the tree.

```bash
App/                       # composition root: AppDelegate, SceneDelegate, AppCoordinator, DI wiring
Packages/
  Core/
    Sources/Domain/        # shared entities: Money, Place, PaymentMethod, RideID
    Sources/Networking/    # HTTPClient, HTTPError, auth interceptor
    Sources/Persistence/   # SwiftData stack, Keychain wrapper
    Sources/DesignSystem/  # colours, typography, reusable components
  Features/
    Booking/
      Sources/BookingDomain/        # RequestRideUseCase, RideRepository protocol
      Sources/BookingData/          # RemoteRideRepository, DTOs, mappers
      Sources/BookingPresentation/  # view models, screens, BookingCoordinator or router
      Tests/BookingDomainTests/
      Tests/BookingPresentationTests/
    TripHistory/
    Payments/
```

The dependency rule is now enforced by the build: `BookingDomain` has no dependency on `BookingData` in `Package.swift`, so an accidental `import BookingData` should fail. One gap to know: between targets of the **same package**, an undeclared import can still compile if that module happens to be built already, so run CI with `swift build --explicit-target-dependency-import-check error` or put the layers in separate packages.

## Pitfalls and interview traps

> [!TRAP]
> "Coordinators leak because of retain cycles." Usually they leak because **nobody removes the finished child**: the parent's `children` array keeps it forever. The other classic leak is the reverse, a coordinator that disappears too early because only a local variable held it. Show the ownership rule: parents own children, children report back, parents remove them, and every exit (including back swipe and modal swipe-down) calls finish exactly once.

> [!TRAP]
> In SwiftUI, building your own "coordinator" that holds `UIViewController`s or calls `UIHostingController` pushes for every screen often fights the framework. Use `NavigationStack` with a path as the single source of truth and a router that mutates it. Reach for UIKit coordinators hosting SwiftUI screens only when you need UIKit navigation features (custom transitions, an existing UIKit shell).

> [!WARNING]
> `navigationDestination(for:)` must be attached **inside** the `NavigationStack` and **not** inside a lazy container such as `List` or `LazyVStack`, otherwise the destination may not be registered when you push, and SwiftUI logs that it cannot find a matching destination.

> [!TRAP]
> "VIPER is Clean Architecture." VIPER applies Clean ideas **per screen** (interactor as use case, entities, router), but it is a presentation-level module structure. Clean Architecture is app-wide layering with a dependency rule. You can have Clean Architecture with MVVM-C and no VIPER at all, which is what most teams do.

> [!WARNING]
> **Anaemic use cases** that only forward to a repository (`func execute() { repository.fetch() }`) add a file and a test per screen and no value. Create a use case when there is a business rule, an orchestration of several repositories, or logic shared by several screens. Otherwise let the view model call the repository protocol directly.

> [!TRAP]
> Putting `Codable` conformance and JSON keys on domain entities "to save mapping code" couples the domain to the API. It feels cheap until the backend renames a field or a second source (a cache, a socket) has a different shape. Keep DTOs in the data layer and map.

## Interview questions

### Q1. What problem does the coordinator pattern solve?

It removes navigation and screen construction from view controllers. Without it, each controller imports and builds the next screen, holds dependencies it does not use just to pass them on, and the flow is scattered across `didSelect` methods. A coordinator owns a flow: it creates view controllers and view models, injects dependencies, listens for their intents ("vehicle chosen") and decides what comes next. View controllers become reusable in different flows, flows become readable in one file, and navigation logic becomes testable with a fake navigation controller. It pairs naturally with MVVM, which is why the combination is called MVVM-C.

### Q2. How do you structure parent and child coordinators, and how do you avoid leaks?

The app coordinator is owned by the scene delegate. Each coordinator strongly owns its children in a `children` array; nothing else retains coordinators. A child reports completion through an `onFinish` closure (or delegate) and the parent removes it. Closures capture `[weak self, weak child]` to avoid cycles. Every exit path must call finish exactly once: explicit buttons, successful completion, back swipe (detected via `UINavigationControllerDelegate`) and modal swipe-down (via `presentationControllerDidDismiss`). A `finished` flag guards against two exits racing. I verify with the memory graph debugger or a `deinit` log in debug builds: after leaving a flow, its coordinator and view models should be gone.

### Q3. How do you detect that the user swiped back out of a coordinator's flow?

Set the coordinator (or a shared navigation delegate) as the `UINavigationController` delegate and implement `navigationController(_:didShow:animated:)`. Check whether the flow's first screen is still in `viewControllers`. If it was there and is gone, the flow was popped and the coordinator calls finish with a cancelled outcome. Remember that it was there: a flow that starts while another transition runs first gets the `didShow` of that transition, when its own screen isn't on the stack yet. Many tutorials instead read the "from" controller with `transitionCoordinator?.viewController(forKey: .from)` and compare it with the first screen, but that misses pops that remove several screens at once, such as the back button's long-press menu or `popToRootViewController`. For modal flows, use `UIAdaptivePresentationControllerDelegate.presentationControllerDidDismiss(_:)`, which is called only for user-initiated dismissal such as swipe-down.

### Q4. How do coordinators pass data between screens and back to the parent?

Forward through constructor injection, backward through closures. The coordinator receives the pickup from the first screen's `onPickupConfirmed` and passes it into the second screen's view model initialiser. Results go back to the parent through the child's `onFinish(outcome)` with a typed enum (`.booked(RideID)`, `.cancelled`). For a modal child that returns a value (choose a payment method), the parent passes a completion closure and updates the view model that asked for it. I avoid shared mutable "flow state" singletons; if a flow has a lot of shared state, the coordinator owns a small flow model and passes it to the screens.

### Q5. How does the coordinator pattern translate to SwiftUI?

As a router that owns navigation state. `NavigationStack(path:)` binds to an array of `Hashable` routes or to `NavigationPath`; the router exposes intents that append to or replace the path, and sets optional sheet state for modals. Screens receive the router through the environment or a closure-based protocol and never reference each other. The router maps routes to destination views in `navigationDestination(for:)`. Because the path is a value, deep links are assignments, popping to root is emptying the path, back swipes update the path automatically, and tests assert on `router.path` instead of inspecting view controllers.

### Q6. Typed route array or NavigationPath: which do you choose?

A typed array (`[BookingRoute]`) when one stack has a known set of routes, which is most flows. It is `Equatable`, easy to assert on, easy to make `Codable`, and the compiler checks exhaustive handling. `NavigationPath` when the stack must contain values of several unrelated types, typically in a modular app where feature modules register their own destinations and do not share one route enum. The cost is type erasure: you cannot inspect elements, only count, append and remove, and restoration needs every element to be `Codable`.

### Q7. Explain VIPER's roles and how they communicate.

View displays what it is told and forwards events to the presenter. Presenter receives events, asks the interactor for data, turns results into display models, tells the view what to show and asks the router to navigate. Interactor holds the business logic for one use case, working with entities and services. Entity is plain data. Router builds modules and performs navigation. They communicate through protocols: the view holds the presenter strongly, the presenter holds the view weakly and the interactor and router strongly, and the router holds the view controller weakly. A builder or assembly creates and wires them, and is the only place that knows the concrete types.

### Q8. When does VIPER pay off and when does it not?

It pays off in very large UIKit codebases with many engineers where strict, uniform boundaries per screen are worth the cost: each piece is small, testable in isolation and owned clearly, and code review can enforce the structure mechanically. It also helped teams that needed testability before Swift had good tools for it.

It does not pay off for small or medium apps, for SwiftUI (where the view is already a function of state and a passive-view presenter fights the framework), or when screens are simple CRUD. The cost is four or five files and several protocols per screen, a lot of indirection for new joiners, and templates to keep it consistent. Most teams today get the same benefits with MVVM-C plus Clean Architecture layers, or TCA in SwiftUI.

### Q9. What is the dependency rule in Clean Architecture, and how do you satisfy it when a use case needs network data?

Source code dependencies point only inward: presentation and data depend on domain, domain depends on nothing outside itself. A use case cannot import the networking layer. So the domain declares a protocol for what it needs (`RideRepository`) and the data layer implements it (`RemoteRideRepository`). At runtime the call flows from domain into data; at compile time data depends on domain. The composition root injects the concrete repository into the use case. This is dependency inversion applied at layer level, and with Swift packages the build enforces it, because the domain target simply does not list data as a dependency.

### Q10. What is a use case, and when is it worth creating one?

A use case (or interactor) represents one business operation, such as `RequestRideUseCase` or `ApplyPromoCodeUseCase`. It orchestrates repositories and applies business rules that do not belong to any one screen: the surge consent threshold, payment eligibility, ordering of steps. It returns domain entities and domain errors.

It is worth creating when there is a real rule, when several repositories must be coordinated, or when several entry points need the same operation (the booking screen, a widget intent, a Siri shortcut). It is not worth creating when it only forwards one repository call; then the view model can depend on the repository protocol directly. I let teams add a use case when the second caller appears or when a rule appears.

### Q11. What is a repository's job, and how is it different from an API client?

An API client knows one source: endpoints, request building, authentication headers, decoding. A repository is the **source of truth for one kind of data** from the app's point of view. It decides where data comes from (memory cache, disk, network), implements caching and refresh policy, merges sources, maps DTOs and persistence models to domain entities, and translates transport errors to domain errors. Callers ask the repository for `Ride`s and never know whether it hit the network. The repository's protocol lives in the domain; its implementation, the API client and the persistence code live in the data layer.

### Q12. Why map between DTOs, entities and view data instead of using one model everywhere?

Because each boundary changes for a different reason. The API shape changes with backend versions, entities change with business rules, and display data changes with design. One shared model means a renamed JSON field or a new display format ripples through every layer and forces optional fields to satisfy everyone. Separate models also keep framework types out of the domain (`Codable` keys, SwiftData `@Model` classes, which are reference types bound to a context and not `Sendable`). The cost is mapping code, which is boring but simple and testable. For tiny apps I allow sharing a model between data and domain; I never let the API model reach views.

### Q13. When is Clean Architecture overkill?

When the app is small, short-lived or mostly a thin client over an API: a prototype, a five-screen internal tool, a marketing app. Three layers, protocols for every repository and mapping at every boundary can double the code for little benefit. Warning signs are use cases that only forward calls, protocols with exactly one implementation and no test double, and mappers that copy identical fields. In those cases I keep two layers (presentation and a data layer with repositories behind protocols for testing) and introduce a domain layer when business rules appear. Architecture should grow with the product, and the cheapest point to add a layer is when a second consumer of a rule appears.

### Q14. How would you combine MVVM-C and Clean Architecture in a large UIKit app?

Clean Architecture for the vertical layering: domain (entities, use cases, repository protocols), data (repositories, API clients, persistence, DTOs) and presentation. MVVM-C inside presentation: view controllers render state, view models call use cases and expose state and intents, coordinators own flows and construction. Each feature is a package with its domain, data and presentation targets. The app target is the composition root: it builds shared services, creates the app coordinator and gives each feature coordinator a dependency container for that feature. Features navigate to each other only through coordinator interfaces exposed by lightweight interface modules, so features do not depend on each other's implementations.

> [!SENIOR]
> A strong lead answer adds the governance: a reference feature that shows the full stack with tests, a module template generated by a script, `Package.swift` dependency rules reviewed by owners (CODEOWNERS on `Package.swift`), and a lint that fails if `URLSession` or `UIKit` appears in a domain target. Architecture that is not enforced by tooling erodes within a year of team growth.

### Q15. How would you migrate an app with navigation inside view controllers to coordinators?

Incrementally, flow by flow. First introduce the app coordinator at the scene delegate with the existing root controller, which changes nothing visible. Then pick one self-contained flow with a clear start and end (onboarding or checkout) and give it a coordinator: replace `pushViewController` calls inside its controllers with closures, have the coordinator build the screens, handle back swipe and finish. Ship it, then repeat for the next flow when it is touched for product work. Old controllers that still push can coexist with coordinated flows. For a new SwiftUI area inside a UIKit app, the UIKit coordinator can host a `UIHostingController` whose SwiftUI content uses a router internally and reports completion through a closure.

### Q16. What does a deep link to the ride confirmation screen look like in each approach?

In UIKit with coordinators, the app coordinator parses the URL into a route, makes sure the right tab is selected, and asks the home coordinator to start the booking coordinator with a pre-filled state; the booking coordinator pushes pickup, vehicles and confirmation without animation so the back stack is correct, after fetching the quote if needed. In SwiftUI with a router, it is an assignment: `router.restore(pickup:dropoff:quote:)` sets `path = [.vehicles(...), .confirm(quote)]`. In both cases parsing is separate from navigation: a `DeepLinkParser` turns a URL into a typed route enum and is unit tested on its own, and navigation code only handles typed routes. If the user is not signed in, the app coordinator stores the pending route and replays it after authentication.

## Problem solving

### Problem 1: A navigation router for UIKit that finishes flows reliably

Coordinators that each set `navigationController.delegate` fight over it. Write a `NavigationRouter` that wraps a `UINavigationController`, lets coordinators push controllers with an optional `onPop` closure, and calls that closure when the controller is popped by any means (back button, swipe, `popToRoot`).

#### Solution

```swift
import UIKit

@MainActor
final class NavigationRouter: NSObject, UINavigationControllerDelegate {
    let navigationController: UINavigationController
    private var popHandlers: [ObjectIdentifier: () -> Void] = [:]
    private var onStack: Set<ObjectIdentifier> = []   // as of the last didShow

    init(navigationController: UINavigationController = UINavigationController()) {
        self.navigationController = navigationController
        super.init()
        navigationController.delegate = self      // the only delegate, owned by the router
    }

    func push(_ viewController: UIViewController, animated: Bool = true, onPop: (() -> Void)? = nil) {
        if let onPop { popHandlers[ObjectIdentifier(viewController)] = onPop }
        navigationController.pushViewController(viewController, animated: animated)
    }

    func pop(animated: Bool = true) {
        navigationController.popViewController(animated: animated)
    }

    func popToRoot(animated: Bool = true) {
        navigationController.popToRootViewController(animated: animated)
    }

    func navigationController(_ navigationController: UINavigationController,
                              didShow viewController: UIViewController, animated: Bool) {
        // Any controller that was on the stack at the last didShow and is gone now was popped.
        // A handler alone proves nothing: a push can still wait for a running transition.
        let alive = Set(navigationController.viewControllers.map { ObjectIdentifier($0) })
        let popped = onStack.subtracting(alive)
        onStack = alive
        for id in popped {
            popHandlers.removeValue(forKey: id)?()
        }
    }
}

// Usage in a coordinator: register the first screen of the flow.
// router.push(pickupScreen, onPop: { [weak self] in self?.finish(.cancelled) })
```

Comparing the whole stack with the last one on every `didShow` handles single pops, swipe-back and `popToRoot` that removes several controllers at once. It also survives two pushes in quick succession, where `didShow` for the first arrives before the second screen is on the stack. Cancelling an interactive swipe halfway does not trigger the handler, because the controller is still on the stack when `didShow` fires. Keys are `ObjectIdentifier`s, so the router does not retain popped controllers.

### Problem 2: Test the booking router's deep link and finish behaviour

Write Swift Testing tests for `BookingRouter` that check the deep link back stack, the payment sheet, and that finishing passes the outcome to the parent.

#### Solution

```swift
import Foundation
import Testing

@MainActor
@Suite struct BookingRouterTests {
    let pickup = Place(name: "Gulberg", latitude: 31.52, longitude: 74.35)
    let dropoff = Place(name: "Airport", latitude: 31.52, longitude: 74.40)

    var quote: Quote {
        Quote(id: UUID(), pickup: pickup, dropoff: dropoff,
              vehicle: VehicleOption(id: "mini", name: "Mini", etaMinutes: 4),
              fareMinorUnits: 90_000, surgeMultiplier: 1.0)
    }

    @Test func deepLinkBuildsBackStack() {
        let router = BookingRouter()
        let q = quote
        router.restore(pickup: pickup, dropoff: dropoff, quote: q)
        #expect(router.path == [.vehicles(pickup: pickup, dropoff: dropoff), .confirm(q)])
    }

    @Test func paymentSheetOpensAndCloses() {
        let router = BookingRouter()
        router.showPaymentMethods()
        #expect(router.sheet == .paymentMethods)
        router.dismissSheet()
        #expect(router.sheet == nil)
    }

    @Test func finishReportsOutcome() {
        let router = BookingRouter()
        var received: BookingOutcome?
        router.onFinish = { received = $0 }
        router.finish(.booked(RideID(rawValue: "r-42")))
        guard case .booked(let id) = received else { Issue.record("no outcome"); return }
        #expect(id.rawValue == "r-42")
    }
}
```

Because navigation is a value, the tests need no UI at all. This is the strongest practical argument for routers over view-controller-driven navigation.

### Problem 3: Test the RequestRide use case rules

Using fakes, test that the use case rejects high surge without consent, rejects ineligible payment, and passes through repository errors.

#### Solution

```swift
import Foundation
import Testing

struct FakeRides: RideRepository {
    var result: Result<RideID, RideRequestError>
    func request(quoteID: UUID, payment: PaymentMethod) async throws(RideRequestError) -> RideID {
        try result.get()
    }
}

struct FakePayments: PaymentEligibility {
    var allowed: Bool
    func canPay(_ amount: Money, with method: PaymentMethod) async -> Bool { allowed }
}

@Suite struct RequestRideUseCaseTests {
    func quote(surge: Double) -> Quote {
        Quote(id: UUID(), pickup: Place(name: "A", latitude: 0, longitude: 0),
              dropoff: Place(name: "B", latitude: 0, longitude: 0),
              vehicle: VehicleOption(id: "go", name: "Go", etaMinutes: 3),
              fareMinorUnits: 50_000, surgeMultiplier: surge)
    }

    @Test func highSurgeNeedsConsent() async {
        let useCase = RequestRideUseCase(rides: FakeRides(result: .success(RideID(rawValue: "1"))),
                                         payments: FakePayments(allowed: true))
        await #expect(throws: RideRequestError.surgeNotAccepted(multiplier: 2.5)) {
            try await useCase(quote: quote(surge: 2.5), payment: .cash)
        }
    }

    @Test func consentAllowsHighSurge() async throws {
        let useCase = RequestRideUseCase(rides: FakeRides(result: .success(RideID(rawValue: "1"))),
                                         payments: FakePayments(allowed: true))
        let id = try await useCase(quote: quote(surge: 2.5), payment: .cash, surgeAccepted: true)
        #expect(id.rawValue == "1")
    }

    @Test func ineligiblePaymentIsDeclined() async {
        let useCase = RequestRideUseCase(rides: FakeRides(result: .success(RideID(rawValue: "1"))),
                                         payments: FakePayments(allowed: false))
        await #expect(throws: RideRequestError.paymentDeclined) {
            try await useCase(quote: quote(surge: 1.0), payment: .card(last4: "4242"))
        }
    }

    @Test(arguments: [RideRequestError.noDriversAvailable, .network])
    func repositoryErrorsPassThrough(error: RideRequestError) async {
        let useCase = RequestRideUseCase(rides: FakeRides(result: .failure(error)),
                                         payments: FakePayments(allowed: true))
        await #expect(throws: error) { try await useCase(quote: quote(surge: 1.0), payment: .cash) }
    }
}
```

The domain tests run in milliseconds, need no simulator, and document the business rules. The parameterised test covers every repository error with one function.

## Recap

- Coordinators move navigation and screen construction out of view controllers; MVVM-C pairs them with view models that emit intents.
- Parents own children, children report back with a typed outcome, parents remove them; every exit, including back swipe and swipe-down, finishes exactly once.
- Share one navigation delegate per stack (a router object) instead of letting coordinators fight over it.
- In SwiftUI, a router owns `path` and sheet state; deep links are assignments, back swipes need no code, and tests assert on values.
- VIPER splits a screen into View, Interactor, Presenter, Entity and Router, wired by a builder; it pays off only in large UIKit teams that want strict uniformity.
- Clean Architecture: domain (entities, use cases, repository protocols), data (implementations, DTOs, mapping), presentation; dependencies point inward through dependency inversion.
- Create use cases for real rules or shared operations, not to forward one call; repositories are the source of truth and translate errors.
- Map at every boundary; keep `Codable` and persistence models out of the domain.
- Use feature-first packages with layer targets so the compiler enforces the dependency rule; scale the layering down for small apps.
