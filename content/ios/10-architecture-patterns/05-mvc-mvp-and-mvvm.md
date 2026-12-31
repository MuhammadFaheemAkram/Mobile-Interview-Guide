---
title: MVC, MVP & MVVM
summary: Apple's MVC and the massive view controller, MVP with passive views, MVVM with closures, Combine and @Observable, input/output view models, testing, and the mistakes that turn a view model into a god object.
level: advanced
tags: [architecture, mvc, mvp, mvvm, observation, combine, uikit, swiftui, testing]
checked: 2026-12-23
---

## Overview

"We use MVVM, because it keeps view controllers small and testable." It is a good sentence, and the interviewer nods. Then they open the candidate's take-home project at this file and ask for a unit test that proves the empty state appears.

```swift
import UIKit

@MainActor
final class TripHistoryViewModel {
    weak var viewController: TripHistoryViewController?

    func show(_ trips: [Trip]) {
        viewController?.spinner.stopAnimating()
        viewController?.emptyLabel.isHidden = !trips.isEmpty
        viewController?.tableView.reloadData()
    }
}
```

There is nothing to assert on. The class has no state of its own, and without a real view controller all three lines do nothing. The code moved to a new file, but it still depends on the screen. What matters is **who knows about whom**, and the name of the class does not decide that.

MVC, MVP and MVVM are **presentation patterns**. They answer one narrow question: where does the code that turns data into something on screen, and turns taps into actions, live? None of them says anything about networking, persistence, caching or navigation. That is why a serious iOS codebase pairs one of them with a data layer (repositories, services) and usually a navigation layer (coordinators or a router).

Interviewers check three things:

- **Vocabulary.** Why Apple's MVC produced the "massive view controller", and how MVP and MVVM move logic out of `UIViewController`.
- **Judgement.** A view model that is testable, has no UIKit import and does not grow into a 1,500-line god object.
- **Platform fluency.** How binding works in each era: closures, KVO, Combine's `@Published`, and Observation's `@Observable` (iOS 17+), including UIKit's automatic observation tracking in iOS 26.

This topic builds **one feature, a trip history screen**, in MVC, MVP and three flavours of MVVM so you can compare them line by line. It loads past rides, shows loading, empty and error states with retry, and opens a trip when tapped.

## How it works under the hood

### Apple's MVC is not Smalltalk MVC

In the original Smalltalk MVC the view observed the model directly, and the controller only interpreted input. Apple's Cocoa MVC is a **mediating controller** variant: the view and the model never talk to each other, and the controller sits between them, observing the model and updating the view.

```mermaid
flowchart LR
  V["View: UIView, cells"] -- "target-action, delegate" --> C["Controller: UIViewController"]
  C -- "updates" --> V
  C -- "reads, writes" --> M["Model: structs, services"]
  M -- "notifications, KVO, callbacks" --> C
```

The problem is that `UIViewController` is **already a view object**. It owns the root view, receives lifecycle callbacks (`viewDidLoad`, `viewWillAppear`, trait changes), is the table view data source and delegate, handles keyboard notifications and presents other controllers. When you add networking, parsing, formatting, validation and navigation on top, you get the **massive view controller**. The cause is not "bad developers": it is that Apple's templates and sample code made the controller the default home for everything, and the controller is the one class you cannot unit test without instantiating UIKit.

### What each pattern moves out of the controller

| Concern | MVC (Apple) | MVP | MVVM |
| --- | --- | --- | --- |
| Rendering | View controller | View controller (passive view) | View controller or SwiftUI view |
| UI logic: loading, empty, error, formatting | View controller | Presenter | View model |
| Who updates the view | Controller sets labels | Presenter calls `view.show...()` | View observes view model state |
| Presentation layer knows the view | Yes, it is the view | Yes, through a protocol | No |
| Testable without UIKit | No | Yes, with a fake view | Yes, assert on state |
| Lifecycle coupling | Full | Presenter must handle view lifecycle | View model lives as long as the screen holds it |

The key difference between MVP and MVVM is the **direction of knowledge**. A presenter holds a (weak) reference to a view protocol and pushes into it. A view model knows nothing about any view; the view pulls or observes. That one change removes a whole class of bugs (calling a deallocated view, forgetting to call `view.hideLoading()` on one path) and is why MVVM fits SwiftUI so naturally.

### Binding mechanisms, from oldest to newest

| Mechanism | How the view learns about changes | Cost |
| --- | --- | --- |
| Closures (`var onChange: ((State) -> Void)?`) | View model calls the closure after each change | Zero dependencies; one listener; you manage `[weak self]` |
| Delegate | View model calls `delegate?.didUpdate(...)` | Same as closures with more ceremony; drifts towards MVP |
| KVO | `@objc dynamic` properties on an `NSObject` subclass | Objective-C runtime, stringly typed in the past, easy to crash on teardown |
| Combine `@Published` + `ObservableObject` | `objectWillChange` publisher fires before any `@Published` changes | Coarse: every subscriber hears every property change |
| Observation `@Observable` (iOS 17+) | Access tracking: only views that **read** a property during their update are invalidated | Fine-grained, no publishers, works in SwiftUI and (iOS 26+) UIKit |
| `Observations` async sequence (Swift 6.2, iOS 26) | `for await` over a closure that reads observable properties | Async consumption of changes outside views |

### How Observation tracks reads

`@Observable` is a macro. It rewrites each stored property into a computed property backed by private storage, and inserts calls to an `ObservationRegistrar`: `access(_:keyPath:)` in the getter and `withMutation(of:keyPath:_:)` around the setter. SwiftUI evaluates `body` inside `withObservationTracking { ... } onChange: { ... }`. Every getter called during that evaluation is recorded. When any recorded property is mutated, the onChange closure fires once and SwiftUI schedules that view for an update. A property the view never read cannot invalidate it.

```mermaid
sequenceDiagram
  participant S as SwiftUI or UIKit
  participant VM as Observable view model
  participant R as ObservationRegistrar
  S->>R: withObservationTracking starts
  S->>VM: read state.trips in body
  VM->>R: access keyPath trips
  S->>R: tracking ends, trips recorded
  VM->>R: withMutation keyPath trips
  R-->>S: onChange fires once
  S->>S: schedule view update, track again
```

In iOS 26 UIKit runs the same tracking around `viewWillLayoutSubviews()`, `layoutSubviews()`, `updateProperties()` and a few other update methods, so a view controller that reads an `@Observable` view model in `updateProperties()` is updated automatically when the values it read change. On iOS 18 you can opt in with the `UIObservationTrackingEnabled` Info.plist key.

### What belongs in a view model

| Belongs in the view model | Does not belong |
| --- | --- |
| Screen state: loading, loaded, empty, error | `UIColor`, `UIFont`, `UIImage`, `UIView`, `UIViewController` |
| Display-ready values: "12 Dec, 18:40", "PKR 1,250" | URLSession calls, JSON decoding, Core Data or SwiftData fetches |
| User intents: `refresh()`, `select(_:)`, `retry()` | Pushing or presenting view controllers directly |
| Validation that drives UI (is the form submittable?) | Business rules shared by several screens (that is a use case or domain service) |
| Calling repositories or use cases and mapping their results | Caching policy and retry policy (that is the repository) |
| Emitting navigation intents to a coordinator | Global singletons accessed inside methods |

> [!NOTE]
> "No UIKit import" is a proxy rule. The real rule is that the view model must be **constructible and testable in a plain unit test without a window, a screen or a run loop turning**. Importing `Foundation` and `Observation` is fine; importing `SwiftUI` just to use `Color` or `Image` is a smell, because it pulls rendering types into the presentation logic and blocks reuse between UIKit and SwiftUI.

## Code examples

The shared pieces used by every version:

```swift
import Foundation

struct Trip: Identifiable, Hashable, Sendable {
    let id: UUID
    let pickup: String
    let dropoff: String
    let date: Date
    let fareMinorUnits: Int   // 125000 = PKR 1,250.00
    let currencyCode: String
}

protocol TripRepository: Sendable {
    func trips() async throws -> [Trip]
}

/// Display model: everything the cell needs, already formatted.
struct TripRow: Identifiable, Hashable, Sendable {
    let id: UUID
    let route: String
    let dateText: String
    let fareText: String
}

enum TripRowMapper {
    static func row(for trip: Trip, locale: Locale = .current) -> TripRow {
        let fare = Decimal(trip.fareMinorUnits) / 100
        return TripRow(
            id: trip.id,
            route: "\(trip.pickup) → \(trip.dropoff)",
            dateText: trip.date.formatted(.dateTime.day().month(.abbreviated).hour().minute().locale(locale)),
            fareText: fare.formatted(.currency(code: trip.currencyCode).locale(locale))
        )
    }
}
```

### 1. MVC: the massive view controller

Everything lives in the controller. It works, and for a two-screen app it is fine, but none of the logic can be tested without UIKit, and every new requirement edits this one class.

```swift
import UIKit

final class TripHistoryViewController: UITableViewController {
    private var trips: [Trip] = []
    private let spinner = UIActivityIndicatorView(style: .large)

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "cell")
        load()
    }

    private func load() {
        tableView.backgroundView = spinner
        spinner.startAnimating()
        Task {
            do {
                // ❌ networking, decoding and mapping inside the controller
                let (data, _) = try await URLSession.shared.data(from: URL(string: "https://api.example.com/trips")!)
                trips = try JSONDecoder().decode([Trip].self, from: data) // assume Trip: Decodable
                tableView.backgroundView = trips.isEmpty ? makeEmptyLabel() : nil
                tableView.reloadData()
            } catch {
                // ❌ presenting UI from the error path, untestable
                let alert = UIAlertController(title: "Error", message: error.localizedDescription, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "Retry", style: .default) { _ in self.load() })
                present(alert, animated: true)
            }
            spinner.stopAnimating()
        }
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { trips.count }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "cell", for: indexPath)
        let row = TripRowMapper.row(for: trips[indexPath.row]) // ❌ formatting per cell
        var content = cell.defaultContentConfiguration()
        content.text = row.route
        content.secondaryText = "\(row.dateText) · \(row.fareText)"
        cell.contentConfiguration = content
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        // ❌ navigation hard-coded: this controller knows the next screen
        navigationController?.pushViewController(TripDetailViewController(trip: trips[indexPath.row]), animated: true)
    }

    private func makeEmptyLabel() -> UILabel { let l = UILabel(); l.text = "No trips yet"; l.textAlignment = .center; return l }
}
```

Four reasons to change live here: the endpoint, the formatting, the error UX and the navigation. That is the SRP violation interviewers want you to name.

### 2. MVP with a passive view

The presenter owns every decision. The view controller implements a protocol of dumb commands and forwards events.

```swift
@MainActor
protocol TripHistoryView: AnyObject {
    func showLoading(_ isLoading: Bool)
    func show(rows: [TripRow])
    func showEmpty()
    func showError(message: String)
}

@MainActor
final class TripHistoryPresenter {
    weak var view: TripHistoryView?            // weak: the view owns the presenter
    var onTripSelected: ((Trip) -> Void)?       // navigation goes out, not in
    private let repository: TripRepository
    private var trips: [Trip] = []
    private var loadTask: Task<Void, Never>?

    init(repository: TripRepository) { self.repository = repository }

    func viewDidLoad() { load() }
    func didTapRetry() { load() }
    func didSelectRow(at index: Int) { onTripSelected?(trips[index]) }

    private func load() {
        loadTask?.cancel()
        view?.showLoading(true)
        loadTask = Task {
            // Every path must remember the view, except a cancelled load:
            // a newer one replaced it and now owns the spinner.
            defer { if !Task.isCancelled { view?.showLoading(false) } }
            do {
                let loaded = try await repository.trips()
                guard !Task.isCancelled else { return }
                trips = loaded
                if trips.isEmpty {
                    view?.showEmpty()
                } else {
                    view?.show(rows: trips.map { TripRowMapper.row(for: $0) })
                }
            } catch {
                guard !Task.isCancelled else { return }   // URLSession throws URLError.cancelled
                view?.showError(message: "Could not load your trips.")
            }
        }
    }
}
```

A test uses a spy view that records calls:

```swift
import Testing

@MainActor
final class SpyTripHistoryView: TripHistoryView {
    var calls: [String] = []
    func showLoading(_ isLoading: Bool) { calls.append("loading(\(isLoading))") }
    func show(rows: [TripRow]) { calls.append("rows(\(rows.count))") }
    func showEmpty() { calls.append("empty") }
    func showError(message: String) { calls.append("error") }
}
```

MVP's strength is total testability of UI logic. Its costs are the protocol per screen, the presenter's need to know about view lifecycle (`viewDidLoad`, `viewWillAppear`), and tests that assert **call sequences** rather than state, which break when you reorder harmless calls.

### 3. MVVM with closures

The view model exposes a single state value and calls one closure when it changes. No framework, works on every iOS version.

```swift
@MainActor
final class TripHistoryViewModel {
    enum State: Equatable {
        case idle, loading, loaded([TripRow]), empty, failed(String)
    }

    private(set) var state: State = .idle { didSet { onStateChange?(state) } }
    var onStateChange: ((State) -> Void)?
    var onTripSelected: ((Trip) -> Void)?       // coordinator listens

    private let repository: TripRepository
    private var trips: [Trip] = []

    init(repository: TripRepository) { self.repository = repository }

    func load() async {
        state = .loading
        do {
            trips = try await repository.trips()
            state = trips.isEmpty ? .empty : .loaded(trips.map { TripRowMapper.row(for: $0) })
        } catch {
            state = .failed("Could not load your trips.")
        }
    }

    func select(id: Trip.ID) {
        guard let trip = trips.first(where: { $0.id == id }) else { return }
        onTripSelected?(trip)
    }
}

// In the view controller
// viewModel.onStateChange = { [weak self] state in self?.render(state) }
// Task { await viewModel.load() }
```

One enum for state removes impossible combinations such as `isLoading == true` with an error message showing. The view's `render(_:)` is a single `switch`.

### 4. MVVM with Combine

Still common in codebases that target iOS 13 to 16 or already use Combine heavily.

```swift
import Combine

@MainActor
final class TripHistoryCombineViewModel: ObservableObject {
    @Published private(set) var state: TripHistoryViewModel.State = .idle
    let tripSelected = PassthroughSubject<Trip, Never>()   // one-off event, not state

    private let repository: TripRepository
    private var trips: [Trip] = []

    init(repository: TripRepository) { self.repository = repository }

    func load() async {
        state = .loading
        do {
            trips = try await repository.trips()
            state = trips.isEmpty ? .empty : .loaded(trips.map { TripRowMapper.row(for: $0) })
        } catch {
            state = .failed("Could not load your trips.")
        }
    }
}

// UIKit binding
final class TripHistoryCombineViewController: UIViewController {
    private let viewModel: TripHistoryCombineViewModel
    private var cancellables = Set<AnyCancellable>()

    init(viewModel: TripHistoryCombineViewModel) {
        self.viewModel = viewModel
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        viewModel.$state
            .removeDuplicates()
            .sink { [weak self] in self?.render($0) }   // already on main: VM is @MainActor
            .store(in: &cancellables)
        Task { await viewModel.load() }
    }

    private func render(_ state: TripHistoryViewModel.State) { /* switch over state */ }
}
```

> [!NOTE]
> `$state` publishes in **willSet**, before the property has the new value. Reading `viewModel.state` inside the sink gives the **old** value; use the value passed to the closure. This is a classic "what does this print" question.

### 5. MVVM with @Observable (iOS 17+) in SwiftUI and UIKit

```swift
import Observation

@MainActor
@Observable
final class TripHistoryModel {
    private(set) var state: TripHistoryViewModel.State = .idle
    var selectedTrip: Trip?                         // drives navigation in SwiftUI

    private let repository: TripRepository          // a let is never tracked
    @ObservationIgnored private var trips: [Trip] = []

    init(repository: TripRepository) { self.repository = repository }

    func load() async {
        if case .loaded = state {} else { state = .loading }   // keep rows on refresh
        do {
            trips = try await repository.trips()
            state = trips.isEmpty ? .empty : .loaded(trips.map { TripRowMapper.row(for: $0) })
        } catch {
            guard !Task.isCancelled else { return }   // .task was cancelled: not an error to show
            state = .failed("Could not load your trips.")
        }
    }

    func select(id: Trip.ID) { selectedTrip = trips.first { $0.id == id } }
}
```

SwiftUI view:

```swift
import SwiftUI

struct TripHistoryView: View {
    @State private var model: TripHistoryModel   // owned by this view; see the @State pitfall below

    init(repository: TripRepository) {
        _model = State(initialValue: TripHistoryModel(repository: repository))
    }

    var body: some View {
        Group {
            switch model.state {
            case .idle, .loading: ProgressView()
            case .empty: ContentUnavailableView("No trips yet", systemImage: "car")
            case .failed(let message):
                ContentUnavailableView {
                    Label(message, systemImage: "wifi.exclamationmark")
                } actions: {
                    Button("Retry") { Task { await model.load() } }
                }
            case .loaded(let rows):
                List(rows) { row in
                    Button { model.select(id: row.id) } label: {
                        VStack(alignment: .leading) {
                            Text(row.route).font(.headline)
                            Text("\(row.dateText) · \(row.fareText)").foregroundStyle(.secondary)
                        }
                    }
                }
                .refreshable { await model.load() }
            }
        }
        .task { await model.load() }          // cancelled automatically when the view goes away
        .navigationTitle("Your trips")
    }
}
```

The same model drives a UIKit controller on iOS 26 with no binding code at all:

```swift
final class TripHistoryObservingViewController: UIViewController {
    private let model: TripHistoryModel
    init(model: TripHistoryModel) { self.model = model; super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        Task { await model.load() }
    }

    // iOS 26: UIKit tracks every @Observable property read here and calls this
    // method again when one of them changes.
    override func updateProperties() {
        super.updateProperties()
        render(model.state)
    }

    private func render(_ state: TripHistoryViewModel.State) { /* apply snapshot, show empty view */ }
}
```

### Input/output view models

Teams coming from RxSwift often use a `transform(input:) -> Output` shape. All inputs arrive as streams, all outputs leave as streams, and the view model has no mutable public surface at all.

```swift
import Combine

@MainActor
final class TripSearchViewModel {
    struct Input {
        let query: AnyPublisher<String, Never>
        let refresh: AnyPublisher<Void, Never>
    }
    struct Output {
        let rows: AnyPublisher<[TripRow], Never>
        let isLoading: AnyPublisher<Bool, Never>
    }

    private let repository: TripRepository
    private var cancellables = Set<AnyCancellable>()
    private var loadTask: Task<Void, Never>?

    init(repository: TripRepository) { self.repository = repository }

    func transform(_ input: Input) -> Output {
        let loading = CurrentValueSubject<Bool, Never>(false)
        let allTrips = CurrentValueSubject<[Trip], Never>([])

        // Every refresh (plus one on start) reloads; a newer refresh cancels the older one.
        input.refresh
            .prepend(())
            .sink { [weak self] in
                guard let self else { return }
                loadTask?.cancel()
                loadTask = Task {
                    loading.send(true)
                    let trips = (try? await self.repository.trips()) ?? []
                    guard !Task.isCancelled else { return }   // the newer load owns `loading`
                    allTrips.send(trips)
                    loading.send(false)
                }
            }
            .store(in: &cancellables)

        let rows = input.query
            .debounce(for: .milliseconds(300), scheduler: RunLoop.main)
            .removeDuplicates()
            .combineLatest(allTrips)
            .map { query, trips in
                trips
                    .filter { query.isEmpty || $0.dropoff.localizedCaseInsensitiveContains(query) }
                    .map { TripRowMapper.row(for: $0) }
            }
            .eraseToAnyPublisher()

        return Output(rows: rows, isLoading: loading.removeDuplicates().eraseToAnyPublisher())
    }
}
```

The shape is very testable (feed subjects, collect outputs) and makes data flow explicit. Its costs are a steep reading curve for new joiners and verbose code for simple screens. With `@Observable` most teams now prefer **plain intent methods plus observable state**, and reserve streams for genuinely stream-shaped inputs such as search-as-you-type.

### Testing a view model with Swift Testing

```swift
import Testing

struct StubTripRepository: TripRepository {
    var result: Result<[Trip], Error>
    func trips() async throws -> [Trip] { try result.get() }
}

@MainActor
@Suite struct TripHistoryModelTests {
    static let trip = Trip(id: UUID(), pickup: "DHA", dropoff: "Airport",
                           date: Date(timeIntervalSince1970: 0), fareMinorUnits: 125_000, currencyCode: "PKR")

    @Test func loadsRows() async {
        let model = TripHistoryModel(repository: StubTripRepository(result: .success([Self.trip])))
        await model.load()
        guard case .loaded(let rows) = model.state else {
            Issue.record("expected loaded, got \(model.state)"); return
        }
        #expect(rows.count == 1)
        #expect(rows[0].route == "DHA → Airport")
    }

    @Test func emptyListShowsEmptyState() async {
        let model = TripHistoryModel(repository: StubTripRepository(result: .success([])))
        await model.load()
        #expect(model.state == .empty)
    }

    @Test func failureShowsMessage() async {
        struct Boom: Error {}
        let model = TripHistoryModel(repository: StubTripRepository(result: .failure(Boom())))
        await model.load()
        #expect(model.state == .failed("Could not load your trips."))
    }

    @Test func selectingAnIdSetsSelectedTrip() async {
        let model = TripHistoryModel(repository: StubTripRepository(result: .success([Self.trip])))
        await model.load()
        model.select(id: Self.trip.id)
        #expect(model.selectedTrip == Self.trip)
    }
}
```

The tests read as specifications: given this repository result, the state is this. No UIKit, no expectations, no waiting.

## Pitfalls and interview traps

> [!TRAP]
> "MVVM means two-way data binding." On iOS there is no binding engine like WPF or Android data binding. SwiftUI's `Binding` is two-way for a single value, but MVVM on iOS means **separation**: the view model exposes state and intents, the view observes and forwards. Say that, then mention which observation mechanism you use.

> [!TRAP]
> A view model that `import UIKit` to return `UIColor` or `UIImage`, or holds a `weak var viewController`, has become a presenter with extra steps. Return semantic values (`.warning`, `.success`, an SF Symbol name) and let the view map them to colours and images.

> [!WARNING]
> **God view models.** One view model per tab with 40 properties, 25 methods and five repositories is a massive view controller that moved house. Split by sub-feature (a `FareSummaryModel` and a `DriverCardModel` composed by the screen), extract shared business rules into use cases, and keep formatting in small mappers like `TripRowMapper`.

> [!TRAP]
> Modelling state as separate booleans (`isLoading`, `hasError`, `items`) allows impossible states such as loading and error at once. An enum (`.loading`, `.loaded`, `.failed`) makes them unrepresentable and turns `render` into an exhaustive switch the compiler checks.

> [!WARNING]
> Holding an `@Observable` model in a SwiftUI view as a plain `let` or `var` and creating it in `init` means a new model every time the parent re-evaluates, losing state. `@State` keeps the first instance, but before Xcode 27 it still ran your initialiser on every parent update. The `@State` macro in Xcode 27 creates a model written as the property's default value once per view lifetime, back-deployed to iOS 17. A model built in the view's `init` with `State(initialValue:)`, as above, is still constructed every time and discarded, so keep its initialiser cheap, or create expensive models in the parent or lazily in `.task`.

> [!TRAP]
> Navigation is an **event**, not state, in UIKit MVVM. Exposing `@Published var navigateToTrip: Trip?` and pushing in the sink fires again on re-subscription and needs manual resetting. Use a closure or a `PassthroughSubject` that the coordinator consumes. In SwiftUI, by contrast, navigation **is** state (`selectedTrip`, a path array) because the framework renders it.

## Interview questions

### Q1. What is Apple's version of MVC, and how does it differ from classic MVC?

Apple's MVC is a mediating-controller design. The view and the model never communicate directly; the controller observes the model (through callbacks, notifications or KVO) and updates the view, and the view reports user input to the controller through target-action and delegates. In classic Smalltalk MVC the view observed the model itself and the controller only translated input.

The practical consequence on iOS is that `UIViewController` is both the controller and a large part of the view: it owns the root view, the lifecycle callbacks, data source and delegate conformances and presentation of other screens. Because of that double role, anything you add to "the controller" lands in a class that cannot be tested without UIKit, which is the root of the massive view controller problem.

### Q2. Why do view controllers become massive, and what do you move out first?

Because the view controller is the only object the templates give you, and it already has many responsibilities by design. Teams add networking, parsing, formatting, validation, analytics and navigation because there is nowhere else obvious to put them.

I move things out in order of payoff. First, **data access**: networking and persistence go behind a repository protocol, which immediately makes logic testable. Second, **presentation logic**: loading, empty and error states and formatting go into a view model with an enum state. Third, **navigation**: the controller emits "trip selected" and a coordinator decides what to show. Fourth, **reusable UI**: data sources (diffable data sources), child view controllers and custom views. After that the controller mostly binds state to views and forwards events, typically under 200 lines.

### Q3. What is a passive view in MVP, and what are MVP's trade-offs?

A passive view has no logic at all. It implements a protocol of commands such as `showLoading(_:)`, `show(rows:)` and `showError(message:)`, and forwards every user event to the presenter. The presenter decides everything and calls those commands through a weak reference.

Benefits: all UI logic is in a plain class, testable with a spy view, and the view can be swapped (UIKit, a test double). Costs: one protocol per screen, the presenter must be aware of view lifecycle and of whether the view still exists, and tests often assert call order rather than resulting state, which makes them brittle. Every code path must remember to update every relevant view element; forgetting `showLoading(false)` on the error path is a classic MVP bug. MVVM removes that class of bug by making the view render a single state.

### Q4. How does MVVM differ from MVP in one sentence, and why does it matter?

A presenter knows its view (through a protocol) and pushes into it, while a view model knows nothing about any view and is observed. It matters because the view model has no lifecycle coupling, can be shared by UIKit and SwiftUI views, can be tested by asserting on state alone, and cannot call into a view that has been deallocated. It also matches SwiftUI's model, where the UI is a function of state.

### Q5. What belongs in a view model and what does not?

It owns screen state (ideally an enum), display-ready values, user intents as methods, UI validation, and the calls to repositories or use cases that feed the screen. It emits navigation intents but does not navigate.

It does not own rendering types (`UIColor`, `UIImage`, `UIView`), networking or decoding, caching or retry policy (repository), business rules shared across screens (use case or domain service) or direct presentation of other screens. My test is: can I construct it in a unit test with fake dependencies and assert on its state without a window? If not, something rendering-related or infrastructural has leaked in.

### Q6. How do you bind a view model to a UIKit view controller? Compare the options.

Four common choices. **Closures**: the view model calls `onStateChange` after each change. No dependencies, one listener, you manage `[weak self]`. **Combine**: `@Published` state and `sink` in the controller, storing `AnyCancellable`s. Good with existing Combine pipelines, but `@Published` fires in `willSet` and every subscriber hears every change. **RxSwift**: `BehaviorRelay` and `Driver`s, common in older codebases. **Observation**: an `@Observable` view model read inside `updateProperties()` or `viewWillLayoutSubviews()` on iOS 26, where UIKit tracks reads and re-runs the method on change; on iOS 18 you opt in with an Info.plist key.

For a new app targeting iOS 26 I use Observation. For apps supporting older versions, closures or Combine with a single `State` enum, so the binding is one subscription and one `render` function.

### Q7. What does this print?

```swift
import Combine

final class VM: ObservableObject {
    @Published var count = 0
}

let vm = VM()
let c = vm.$count.sink { value in
    print("sink:", value, "property:", vm.count)
}
vm.count = 1
```

It prints `sink: 0 property: 0` on subscription, then `sink: 1 property: 0`. `@Published` emits on `willSet`, so inside the sink the stored property still holds the old value. The value passed to the closure is the new one. This catches people who read `self.viewModel.someProperty` inside a sink, and is one reason teams prefer a single published `State` and render from the closure argument. Observation does not have this problem because SwiftUI and UIKit re-read the values during the next update.

### Q8. How does @Observable differ from ObservableObject in performance and semantics?

`ObservableObject` exposes one `objectWillChange` publisher. Any `@Published` change sends it, and every view that holds the object with `@ObservedObject` or `@StateObject` is invalidated, even if it never reads the changed property. `@Observable` tracks **reads**: during `body`, the registrar records which properties were accessed, and only changes to those properties invalidate that view. Large models therefore stop causing whole-screen updates.

Semantically, `@Observable` works with plain `let` and `var` references, `@State` for ownership, `@Bindable` for bindings and `@Environment(Type.self)` for injection, and needs iOS 17+. Arrays and nested observable objects are tracked through the properties you read. Use `@ObservationIgnored` for dependencies and caches that should not trigger updates.

### Q9. How do you handle one-off events such as navigation, toasts or haptics?

Separate events from state. In UIKit MVVM I expose closures or a `PassthroughSubject` (`tripSelected`) that the coordinator or controller consumes once. State is replayed to new subscribers; events must not be, otherwise a re-subscription would navigate again.

In SwiftUI navigation is state: `selectedTrip` or a path array that the view binds to `navigationDestination`, and the framework clears it on back. For toasts I model them as an optional value the view clears after showing, or as an `AsyncStream` consumed in `.task`. The anti-pattern is a `@Published var shouldShowAlert: Bool` that someone forgets to reset, which re-shows the alert on the next update.

### Q10. How do you test a view model, and what do you fake?

As plain Swift with Swift Testing. I inject fakes or stubs for repositories, clocks and analytics through the initialiser, call intents (`await model.load()`), and assert on the resulting state with `#expect`. Because intents are `async`, the test awaits them directly, with no expectations or sleeps. For debounce or timers I inject a clock (`any Clock<Duration>`) and use a test clock.

I prefer hand-written fakes over mocking libraries: a `StubTripRepository` with a `Result` is clearer than verifying call counts. I do verify interactions when the interaction is the behaviour, for example "tapping retry calls the repository again" or "selecting emits the trip to the coordinator". I avoid testing formatting through the view model when a mapper can be tested directly.

### Q11. MVVM in SwiftUI versus UIKit: what changes?

In UIKit the view model is a separate, necessary layer, and you must write the binding. In SwiftUI the view is already a declarative function of state and `@State`, `@Environment` and `.task` cover a lot of what view models do in UIKit. So in SwiftUI, small leaf views often need no view model at all; screens with async loading, business-driven state and intents still benefit from an `@Observable` model for testability.

Two other differences: in SwiftUI navigation is state that the model can own (a path or selection), while in UIKit navigation is imperative and belongs to a coordinator. And SwiftUI views are recreated constantly, so ownership matters: keep the model in `@State` or inject it from a parent, never create it in `body`.

### Q12. What is an input/output view model, and when would you use one?

A view model with a single `transform(input:) -> Output` function, where `Input` is a struct of publishers (taps, text changes, refresh) and `Output` a struct of publishers (rows, loading, errors). It has no public mutable state; all behaviour is a function from input streams to output streams. It came from RxSwift codebases.

It makes data flow explicit and is easy to test by feeding subjects. It shines when inputs are naturally streams: search-as-you-type with debounce, `switchToLatest` or task cancellation to drop stale requests, combining several form fields. It costs readability for simple screens and onboarding time for engineers new to reactive code. With Observation and async/await, I default to intent methods plus observable state, and use a stream transform only for the stream-shaped parts.

### Q13. What are the most common MVVM mistakes you see in code review?

One: the view model imports UIKit or SwiftUI and returns colours, images or views. Two: god view models that own a whole tab, several repositories and formatting for six sections. Three: booleans for state instead of an enum, producing impossible combinations. Four: business rules duplicated across view models instead of living in a use case. Five: view models that navigate by holding a controller reference. Six: tasks started in `init` with no cancellation, so leaving the screen leaves a request running and keeps the model alive until it finishes. Seven: `[weak self]` forgotten in closures stored by the view model, creating a cycle between the controller and the model. I fix them with a review checklist and a reference feature that new screens copy.

### Q14. How do you split a large view model?

By responsibility, following the screen's sections or sub-features. A trip detail screen becomes a parent `TripDetailModel` that owns the loaded trip and composes child models: `FareBreakdownModel`, `DriverCardModel`, `ReceiptActionsModel`. Each child gets only the data and dependencies it needs, and each has its own tests. Shared business logic moves down into use cases (`ResendReceipt`, `RateDriver`), and formatting into mappers. With Observation, child views that read only their child model update independently, which also improves performance. The parent coordinates events between children, for example refreshing the fare after a tip is added.

> [!SENIOR]
> In a lead interview, tie the pattern to team outcomes. "We moved 60 screens from MVC to MVVM over two quarters, screen by screen when touched for product work. Each migrated screen got view model tests, and crash-free sessions on those screens improved because the state enum removed impossible states. We tracked progress by counting view controllers over 400 lines, and a lint rule blocked `URLSession` in files under `Presentation/`." Concrete migration mechanics beat a theoretical defence of MVVM.

### Q15. Would you still choose MVVM for a new SwiftUI app in 2026?

Usually yes, as the presentation pattern, with clear limits. I would use `@Observable` models for screens that load data or contain non-trivial logic, plain SwiftUI state for leaf views, repositories behind protocols, a router for navigation, and dependency injection through initialisers or the environment. That is a small, familiar architecture that most iOS engineers can work in on day one.

I would consider TCA instead if the team already knows it, if the app has many features with complex, interacting state and side effects, or if exhaustive testing of effects is a priority. I would not pick VIPER for a SwiftUI app. Whatever I choose, I write a short decision record, build one reference feature, and make it the template, because consistency across 50 screens matters more than the choice itself.

## Problem solving

### Problem 1: Refactor a massive view controller into MVVM

You are given the MVC `TripHistoryViewController` above. Refactor it so that the logic is testable, without changing behaviour. Show the view model, the slimmed controller, and one test.

#### Solution

```swift
import UIKit

final class TripHistoryMVVMViewController: UITableViewController {
    private let viewModel: TripHistoryViewModel
    private var rows: [TripRow] = []

    init(viewModel: TripHistoryViewModel) {
        self.viewModel = viewModel
        super.init(style: .plain)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "cell")
        viewModel.onStateChange = { [weak self] in self?.render($0) }
        Task { await viewModel.load() }
    }

    private func render(_ state: TripHistoryViewModel.State) {
        switch state {
        case .idle, .loading:
            tableView.backgroundView = UIActivityIndicatorView(style: .large)
            (tableView.backgroundView as? UIActivityIndicatorView)?.startAnimating()
        case .empty:
            tableView.backgroundView = label("No trips yet")
            rows = []
        case .failed(let message):
            tableView.backgroundView = nil
            rows = []
            showRetryAlert(message)
        case .loaded(let newRows):
            tableView.backgroundView = nil
            rows = newRows
        }
        tableView.reloadData()
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "cell", for: indexPath)
        var content = cell.defaultContentConfiguration()
        content.text = rows[indexPath.row].route
        content.secondaryText = "\(rows[indexPath.row].dateText) · \(rows[indexPath.row].fareText)"
        cell.contentConfiguration = content
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        viewModel.select(id: rows[indexPath.row].id)   // coordinator decides what happens
    }

    private func showRetryAlert(_ message: String) {
        let alert = UIAlertController(title: "Error", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Retry", style: .default) { [weak self] _ in
            Task { await self?.viewModel.load() }
        })
        present(alert, animated: true)
    }

    private func label(_ text: String) -> UILabel {
        let l = UILabel(); l.text = text; l.textAlignment = .center; l.numberOfLines = 0; return l
    }
}
```

```swift
import Testing

@MainActor
@Test func selectingRowEmitsTripToCoordinator() async {
    let trip = TripHistoryModelTests.trip
    let vm = TripHistoryViewModel(repository: StubTripRepository(result: .success([trip])))
    var emitted: Trip?
    vm.onTripSelected = { emitted = $0 }
    await vm.load()
    vm.select(id: trip.id)
    #expect(emitted == trip)
}
```

The controller now has one responsibility: rendering state and forwarding events. Networking sits behind `TripRepository`, formatting in `TripRowMapper`, navigation behind `onTripSelected`. Every decision the old controller made (empty, error, loaded, selection) can now be unit tested.

### Problem 2: Debounced search view model without Combine

Write an `@Observable` view model for a place search field. Typing updates `query`; results should load 300 ms after the user stops typing, stale requests must be cancelled, and the test must not sleep for real.

#### Solution

```swift
import Observation

protocol PlaceSearching: Sendable { func search(_ query: String) async throws -> [String] }

@MainActor
@Observable
final class PlaceSearchModel {
    var query = "" { didSet { scheduleSearch() } }
    private(set) var results: [String] = []
    private(set) var isSearching = false

    private let service: PlaceSearching
    private let clock: any Clock<Duration>
    @ObservationIgnored private var searchTask: Task<Void, Never>?

    init(service: PlaceSearching, clock: any Clock<Duration> = ContinuousClock()) {
        self.service = service
        self.clock = clock
    }

    private func scheduleSearch() {
        searchTask?.cancel()                         // drop the previous keystroke's work
        let query = query.trimmingCharacters(in: .whitespaces)
        guard !query.isEmpty else { results = []; isSearching = false; return }
        searchTask = Task {
            do {
                try await clock.sleep(for: .milliseconds(300))   // throws on cancel
                isSearching = true
                let found = try await service.search(query)
                try Task.checkCancellation()          // a newer query may have started
                results = found
            } catch {
                // cancellation or failure: keep previous results
            }
            if !Task.isCancelled { isSearching = false }
        }
    }

    /// Exposed for tests so they can await the in-flight search.
    func waitForSearch() async { await searchTask?.value }
}
```

In tests, inject a manual test clock (for example `TestClock` from swift-clocks, or your own) so you can advance time by 300 ms without sleeping. Cancellation of the previous `Task` gives "switch to latest" semantics, and `checkCancellation()` after the await protects against a slow response for an old query overwriting newer results.

## Recap

- MVC, MVP and MVVM are presentation patterns; all still need repositories below and navigation beside them.
- Apple's MVC makes `UIViewController` both controller and view, which is why controllers become massive and untestable.
- MVP: the presenter drives a passive view through a protocol; fully testable but lifecycle-coupled and assertion-heavy.
- MVVM: the view model knows no view; the view observes state. Model state as one enum to rule out impossible combinations.
- Binding options: closures, Combine `@Published` (fires in `willSet`), Observation `@Observable` (read tracking, iOS 17+; UIKit automatic tracking in iOS 26).
- Navigation and toasts are events in UIKit MVVM and state in SwiftUI.
- View models import no UIKit, own no networking, and are tested with Swift Testing by awaiting intents and asserting state.
- Split god view models by sub-feature, move shared rules into use cases and formatting into mappers.
- Choose one pattern per app, build a reference feature, and enforce it with review checklists and lint rules.
