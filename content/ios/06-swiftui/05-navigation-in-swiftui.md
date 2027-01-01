---
title: Navigation in SwiftUI
summary: Data-driven navigation with NavigationStack and NavigationPath, split views, every kind of modal presentation, tabs, a router for deep links, and mixing with UIKit navigation.
level: advanced
tags: [swiftui, navigation, navigationstack, deep-linking, router, sheets, tabs, state-restoration]
checked: 2026-12-23
---

## Overview

Navigation in SwiftUI changed fundamentally in iOS 16. The old `NavigationView` with `NavigationLink(destination:)` coupled each link to a destination view built eagerly, and programmatic navigation required awkward `isActive` bindings. `NavigationStack` made navigation **data-driven**: the stack is an array of values, links append values, and `navigationDestination(for:)` maps values to views. That one change made deep linking, state restoration and testable routing practical.

Interviewers use this topic to check:

- Whether you treat navigation as state: "the screen stack is a function of an array".
- How you design programmatic navigation and deep linking at app scale, with a router or coordinator object instead of scattered booleans.
- Whether you know the modal options (sheets, full-screen covers, popovers, alerts) and how item-based presentation avoids state bugs.
- Whether you can combine SwiftUI with an existing UIKit navigation structure without double navigation bars and lifecycle surprises.
- The common bugs: destinations declared in the wrong place, path mutations during dismissal, deep links arriving while a sheet is open.

## How it works under the hood

### `NavigationStack` and value-based links

```swift
NavigationStack(path: $path) {                         // path: [Route]
    ProductList()
        .navigationDestination(for: Route.self) { route in
            switch route {
            case .product(let id): ProductDetail(id: id)
            case .reviews(let id): ReviewList(productID: id)
            }
        }
}
```

- The stack owns a **root view** plus a **path**: a collection of `Hashable` values. Each value in the path is one pushed screen.
- `NavigationLink(value: Route.product(id)) { ProductRow(...) }` does not create a destination. When tapped it appends the value to the path.
- `navigationDestination(for: Route.self)` registers a mapping from values of that type to views. When the path contains a value, the stack looks up the destination for the value's type and builds the view lazily, only when it is pushed.
- Mutating the path is navigation: append to push, `removeLast()` to pop, `removeAll()` to pop to root, assign a whole array to jump to a deep state.

```mermaid
flowchart LR
  P["path: product 42, reviews 42"] --> S["NavigationStack"]
  S --> R["Root: ProductList"]
  S --> D1["destination for product 42: ProductDetail"]
  S --> D2["destination for reviews 42: ReviewList"]
  L["NavigationLink value"] -- "append" --> P
  B["Back button or swipe"] -- "removeLast" --> P
```

The back button and the interactive pop gesture write back to the path through the binding, so the array and the screen stack never disagree.

Other destination forms:

- `navigationDestination(isPresented:destination:)` (iOS 16) pushes one view while a `Bool` is true.
- `navigationDestination(item:destination:)` (iOS 17) pushes a view while an optional value is non-nil, and sets it to `nil` on pop.

### `[Route]` versus `NavigationPath`

| | Typed array `[Route]` | `NavigationPath` |
| --- | --- | --- |
| Element types | One enum (or one type) | Any mix of `Hashable` types |
| Inspect contents | Yes, it is an array | Only `count` and `isEmpty` |
| Codable | If `Route: Codable` | `path.codable` gives a `CodableRepresentation?` when every element is `Codable` |
| Best for | An app or feature that owns its routes | Modular apps where features register their own destination types |

`NavigationPath` is a type-erased list. Features can push their own value types without the app knowing them, as long as a matching `navigationDestination(for:)` is registered somewhere in the stack. The price is that you cannot inspect or pattern-match the path. Most apps are better served by a typed enum per stack, and modular apps can still use `NavigationPath` at the shell with typed routes inside each feature.

### State restoration with a codable path

`NavigationPath.codable` returns `nil` if any element is not `Codable`; otherwise you encode the representation with `JSONEncoder` and store `Data`, typically in `@SceneStorage`, then rebuild with `NavigationPath(representation)`. With a typed `[Route]` where `Route: Codable`, you encode the array directly. Store **identifiers**, not models: restore `product(id)` and let the destination load the product, because the stored model may be stale or deleted.

### `NavigationSplitView`

`NavigationSplitView` builds two- or three-column interfaces (sidebar, content, detail). On iPad and Mac it shows columns side by side; on iPhone and in compact width it **collapses into a stack**, driven by selection. Key parts:

- Column contents are usually driven by selection bindings: `List(selection: $selectedCategory)` in the sidebar, `List(selection: $selectedItem)` in the content column.
- `columnVisibility: $visibility` controls which columns show (`.all`, `.doubleColumn`, `.detailOnly`, `.automatic`).
- `preferredCompactColumn` (iOS 17) decides which column shows first when collapsed.
- You can put a `NavigationStack` inside the detail column for further drill-down within the detail.

### Modal presentation

| API | Use | Notes |
| --- | --- | --- |
| `.sheet(isPresented:)` | Simple modal | Card style on iPhone; supports detents |
| `.sheet(item:)` | Modal for a specific value | Preferred: the content receives the value, no optional unwrapping |
| `.fullScreenCover(isPresented:)` / `(item:)` | Immersive flows: onboarding, camera, checkout | No swipe-down dismissal |
| `.popover(isPresented:)` | Anchored content on iPad and Mac | Adapts to a sheet in compact width unless `.presentationCompactAdaptation(.popover)` (iOS 16.4) |
| `.alert` / `.confirmationDialog` | Short decisions | Item-based variants were awkward; Xcode 27 adds versions that take an item binding |
| `.inspector` (iOS 17) | Trailing side panel on iPad and Mac | Becomes a sheet in compact width |

Sheet details worth knowing: `.presentationDetents([.medium, .large])` (iOS 16) for half-height sheets, `.presentationDragIndicator`, `.interactiveDismissDisabled(isDirty)` to protect unsaved changes, `.presentationBackgroundInteraction(.enabled(upThrough: .medium))` (iOS 16.4) for map-style sheets, and `@Environment(\.dismiss)` inside the content to close it.

**Item-based presentation** avoids a whole class of bugs. With `isPresented` plus a separate `selectedItem`, you can present a sheet before the item is set, or show stale content. With `.sheet(item: $selectedOrder) { order in OrderView(order) }`, the sheet exists exactly when there is an item, and changing the item to one with a different ID while the sheet is up makes SwiftUI dismiss the sheet and present a new one.

Presentations happen **one at a time**: a view that already presents a sheet cannot present a second one, so several `.sheet` modifiers driven by separate booleans compete (before iOS 14.5, two on the same view did not even work). A router that models "the current sheet" as one optional enum makes that explicit.

### Tabs

`TabView` with a `selection` binding switches between top-level destinations. Each tab normally owns its own `NavigationStack` and path, so switching tabs preserves each tab's stack.

iOS 18 introduced the `Tab` type:

```swift
TabView(selection: $selectedTab) {
    Tab("Home", systemImage: "house", value: AppTab.home) { HomeStack() }
    Tab("Orders", systemImage: "bag", value: AppTab.orders) { OrdersStack() }
    TabSection("Library") {
        Tab("Saved", systemImage: "bookmark", value: AppTab.saved) { SavedStack() }
    }
    Tab(value: AppTab.search, role: .search) { SearchStack() }
}
.tabViewStyle(.sidebarAdaptable)   // tab bar on iPhone, sidebar option on iPad
```

`Tab` gives typed values, `TabSection` groups tabs in the sidebar, `role: .search` places search in its system position, and `.tabViewStyle(.sidebarAdaptable)` lets iPad users switch between a tab bar and a sidebar. The older `.tabItem { Label(...) }` API still works. iOS 26's Liquid Glass tab bar adds behaviours such as minimising the bar on scroll (`.tabBarMinimizeBehavior`).

### Programmatic navigation and deep linking with a router

At app scale, navigation state belongs in one place per scene: a **router** (also called a coordinator or navigation model). Views ask it to navigate; it mutates paths, the selected tab and the presented sheet. Deep links, push notification taps, Handoff and Spotlight all go through the same router, so every entry point produces the same state.

```mermaid
flowchart TD
  U["URL, push notification, widget tap"] --> P["DeepLinkParser: URL to DeepLink enum"]
  P --> R["Router.handle"]
  V["View intent: showProduct"] --> R
  R --> T["selectedTab"]
  R --> PA["per-tab path arrays"]
  R --> SH["presented sheet"]
  T --> UI["TabView and NavigationStacks render state"]
  PA --> UI
  SH --> UI
```

The flow: `onOpenURL` (or a notification delegate) hands the URL to a **parser** that turns it into a typed `DeepLink` value, rejecting anything invalid. The router then translates the link into state: dismiss any presented sheet, select the right tab, set that tab's path. Because it is all plain data, the whole flow is unit-testable without UI.

### Mixing with UIKit navigation

In a UIKit app, SwiftUI screens usually arrive as `UIHostingController`s pushed onto an existing `UINavigationController`. Rules that avoid pain:

- Do **not** put a `NavigationStack` inside a hosting controller that is already inside a `UINavigationController`: you get two navigation bars and two back stacks. Let UIKit own the stack.
- `navigationTitle` and `toolbar` modifiers on the root SwiftUI view are bridged to the hosting controller's `navigationItem` when it sits in a navigation controller.
- For navigation **from** SwiftUI **into** UIKit flows, inject a closure or a coordinator protocol into the SwiftUI view (`onSelectProduct: (Product.ID) -> Void`) and let the UIKit coordinator push the next controller. Do not reach for the hosting controller from inside the view.
- In a SwiftUI app, wrap UIKit screens with `UIViewControllerRepresentable` and push them as normal destinations.

The interop topic covers this boundary in depth.

## Code examples

### A typed router with tabs, paths and sheets

```swift
import SwiftUI
import Observation

enum AppTab: Hashable { case home, orders, account }

enum HomeRoute: Hashable, Codable {
    case category(Category.ID)
    case product(Product.ID)
}

enum OrdersRoute: Hashable, Codable {
    case order(Order.ID)
    case tracking(Order.ID)
}

enum AppSheet: Identifiable {
    case signIn
    case share(Product.ID)
    var id: String {
        switch self {
        case .signIn: "signIn"
        case .share(let id): "share-\(id)"
        }
    }
}

@Observable @MainActor
final class Router {
    var selectedTab: AppTab = .home
    var homePath: [HomeRoute] = []
    var ordersPath: [OrdersRoute] = []
    var sheet: AppSheet?

    func showProduct(_ id: Product.ID) {
        selectedTab = .home
        homePath.append(.product(id))
    }

    func popToRoot(of tab: AppTab) {
        switch tab {
        case .home: homePath.removeAll()
        case .orders: ordersPath.removeAll()
        case .account: break
        }
    }
}

struct RootView: View {
    @State private var router = Router()

    var body: some View {
        @Bindable var router = router
        TabView(selection: $router.selectedTab) {
            Tab("Home", systemImage: "house", value: AppTab.home) {
                NavigationStack(path: $router.homePath) {
                    HomeScreen()
                        .navigationDestination(for: HomeRoute.self) { route in
                            switch route {
                            case .category(let id): CategoryScreen(id: id)
                            case .product(let id): ProductScreen(id: id)
                            }
                        }
                }
            }
            Tab("Orders", systemImage: "bag", value: AppTab.orders) {
                NavigationStack(path: $router.ordersPath) {
                    OrdersScreen()
                        .navigationDestination(for: OrdersRoute.self) { route in
                            switch route {
                            case .order(let id): OrderScreen(id: id)
                            case .tracking(let id): TrackingScreen(orderID: id)
                            }
                        }
                }
            }
            Tab("Account", systemImage: "person", value: AppTab.account) { AccountScreen() }
        }
        .sheet(item: $router.sheet) { sheet in
            switch sheet {
            case .signIn: SignInScreen()
            case .share(let id): ShareSheet(productID: id)
            }
        }
        .environment(router)
    }
}

struct ProductRow: View {
    let product: Product
    var body: some View {
        // Value-based link: appends to the enclosing stack's path.
        NavigationLink(value: HomeRoute.product(product.id)) {
            Text(product.name)
        }
    }
}
```

Destinations are registered once, at the root of each stack, outside any lazy container. Any view can read the router from the environment and call intent methods.

### Deep link parsing and handling

```swift
enum DeepLink: Equatable {
    case product(Product.ID)
    case order(Order.ID, showTracking: Bool)
    case signIn
}

struct DeepLinkParser {
    // Accepts myshop://product/42 and https://shop.example.com/orders/7/tracking
    func parse(_ url: URL) -> DeepLink? {
        let parts = url.host() == "shop.example.com" || url.scheme == "myshop"
            ? pathParts(of: url) : []
        switch parts.first {
        case "product":
            guard parts.count == 2, let id = Product.ID(parts[1]) else { return nil }
            return .product(id)
        case "orders":
            guard parts.count >= 2, let id = Order.ID(parts[1]) else { return nil }
            return .order(id, showTracking: parts.count == 3 && parts[2] == "tracking")
        case "signin":
            return .signIn
        default:
            return nil
        }
    }

    private func pathParts(of url: URL) -> [String] {
        // For custom schemes the first segment arrives as the host.
        let head = url.scheme == "myshop" ? [url.host() ?? ""] : []
        return head + url.pathComponents.filter { $0 != "/" }
    }
}

extension Router {
    func handle(_ link: DeepLink) {
        sheet = nil                                  // a modal would hide the destination
        switch link {
        case .product(let id):
            selectedTab = .home
            homePath = [.product(id)]                // replace, do not append
        case .order(let id, let showTracking):
            selectedTab = .orders
            ordersPath = showTracking ? [.order(id), .tracking(id)] : [.order(id)]
        case .signIn:
            sheet = .signIn
        }
    }
}

// In RootView:
// .onOpenURL { url in
//     if let link = DeepLinkParser().parse(url) { router.handle(link) }
// }
```

`Product.ID` and `Order.ID` are assumed to be `LosslessStringConvertible` (for example `Int`). The parser is a pure function, so it gets exhaustive unit tests; the router's `handle` is plain state mutation, so it is tested by asserting on `selectedTab`, the paths and `sheet`.

### Restoring the navigation path per scene

```swift
struct HomeStack: View {
    @State private var path: [HomeRoute] = []
    @SceneStorage("home.path") private var storedPath: Data?

    var body: some View {
        NavigationStack(path: $path) {
            HomeScreen()
                .navigationDestination(for: HomeRoute.self) { HomeDestination(route: $0) }
        }
        .task {
            if let storedPath, let restored = try? JSONDecoder().decode([HomeRoute].self, from: storedPath) {
                path = restored
            }
        }
        .onChange(of: path) { _, newPath in
            storedPath = try? JSONEncoder().encode(newPath)
        }
    }
}
```

With `NavigationPath`, encode `path.codable` instead (it is `nil` if any element is not `Codable`) and rebuild with `NavigationPath(representation)`.

### Presenting after a dismissal

```swift
struct CheckoutButton: View {
    @Environment(Router.self) private var router
    @State private var showsPayment = false
    @State private var paidOrderID: Order.ID?

    var body: some View {
        Button("Pay") { showsPayment = true }
            .sheet(isPresented: $showsPayment, onDismiss: {
                // Runs after the sheet has finished dismissing: safe to navigate now.
                guard let id = paidOrderID else { return }
                paidOrderID = nil
                router.selectedTab = .orders
                router.ordersPath = [.order(id)]
            }) {
                PaymentSheet(onPaid: { orderID in
                    paidOrderID = orderID
                    showsPayment = false
                })
            }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Put `navigationDestination` next to the link that uses it." If the link is inside a `List` or `LazyVStack` row, the modifier is inside a lazy container and may not be registered when the stack needs it. SwiftUI logs a warning. Register destinations on a view that is always loaded, typically the root of the stack.

> [!WARNING]
> Registering two `navigationDestination(for:)` modifiers for the same type in one stack means only the one declared closest to the root is used, with a runtime warning. Keep one mapping per type per stack.

> [!TRAP]
> "Navigation is the `NavigationLink`'s job." With `NavigationStack`, navigation is the path's job. Links only append values. Anything that changes the path, a button, a deep link, a test, navigates.

> [!WARNING]
> Mutating the path or presenting another modal while a sheet is still animating its dismissal can be ignored or produce a broken state. Navigate in `onDismiss`, or set the sheet to `nil` and apply the path in the same update when the destination is under the sheet.

> [!TRAP]
> "Pushing three screens means appending three times with delays." Assigning a whole array (`path = [.a, .b, .c]`) builds the stack in one update; only the top screen animates in. Delayed appends create janky, racy deep links.

> [!WARNING]
> A `NavigationStack` inside a `UIHostingController` that is pushed onto a `UINavigationController` produces two navigation bars and two back stacks. Let one framework own each stack.

> [!TRAP]
> "Storing the model in the route is convenient." Routes should hold identifiers. A model in the path makes the route large, breaks `Codable` restoration, and shows stale data when the destination appears after the model changed.

> [!WARNING]
> Using `NavigationLink(destination:)` (the view-based initialiser) inside a stack driven by `path` mixes two systems: those pushes are not represented in the path, so programmatic pops and restoration get out of sync.

## Interview questions

### Q1. What problem did `NavigationStack` solve compared with `NavigationView`?

`NavigationView` tied navigation to links: each `NavigationLink(destination:)` built its destination eagerly, and programmatic navigation needed one `isActive` boolean per link, which became unmanageable for deep links and multi-level jumps. `NavigationStack` represents the stack as data: a path of `Hashable` values. Links append values, `navigationDestination(for:)` maps values to views lazily, and any code can navigate by mutating the path, including jumping several levels at once or popping to root. That makes navigation testable, restorable and driven from one source of truth. `NavigationView` is deprecated, and `NavigationSplitView` replaced its column behaviour.

### Q2. How does a value-based `NavigationLink` find its destination?

When tapped, the link appends its value to the enclosing stack's path (or an internal path if the stack has no binding). The stack then needs a view for that value, so it looks up the `navigationDestination(for:)` registered for the value's **type** somewhere in the stack's content, and calls that closure with the value. The destination view is only built at that moment. If no destination is registered for the type, SwiftUI logs a warning and the link does nothing useful. That is why destinations must be registered on views that are always loaded, not inside lazy rows.

### Q3. When would you use `NavigationPath` instead of a typed array?

When the stack must contain values of different types that the stack's owner does not know about, typically in a modular app where each feature module defines its own route types and registers its own destinations. `NavigationPath` erases types, so the shell can push `ProfileRoute` and `PaymentsRoute` values into one stack. The cost is that you cannot inspect elements or switch over them; you only get `count`, `append`, `removeLast` and a `codable` representation. For a single feature or an app with a central route enum, I prefer `[Route]`: it is inspectable, easy to assert in tests and simple to encode.

### Q4. How would you implement deep linking in a SwiftUI app?

I separate parsing from navigation. `onOpenURL` (and the notification and Spotlight entry points) pass incoming data to a parser that returns a typed `DeepLink` enum, validating every parameter and rejecting unknown or malformed links. A router object owned at scene level then translates the link into navigation state: dismiss any presented modal, select the right tab, and **replace** that tab's path with the target stack in one assignment. Destinations load data from IDs, so a link can land before data is available and show loading states. Both parser and router are plain Swift, so they get exhaustive unit tests. For authenticated destinations, the router stores the pending link, presents sign-in, and replays the link after success.

### Q5. What is a router (or coordinator) in SwiftUI, and why use one?

It is an observable object, usually main-actor isolated and owned per scene, that holds all navigation state: the selected tab, one path per stack, the current sheet or full-screen cover. Views call intent methods (`router.showProduct(id)`) instead of owning booleans, and deep links, notifications and tests drive the same methods. Benefits: one source of truth for "where is the user", entry points that cannot disagree, modal conflicts modelled explicitly (one optional sheet enum instead of three booleans), and navigation logic testable without UI. The trade-off is a central type that grows with the app; in a large app I give each feature its own small router for its stack and keep only cross-feature concerns in the app router.

### Q6. Why is `.sheet(item:)` preferable to `.sheet(isPresented:)` with a separate selected value?

With a boolean plus a separate optional, the two can disagree: the sheet can present while the selection is still `nil` (a common race when both are set in one action), or it can show a previous selection. `.sheet(item:)` makes the sheet's existence and its content the same state: when the binding is non-nil the sheet shows content built from that value, and when the user dismisses it SwiftUI sets the binding to `nil`. Changing the item while presented replaces the sheet with one for the new item. Modelling all sheets of a screen as one optional enum with `Identifiable` also prevents two sheets from fighting.

### Q7. What is the difference between `sheet`, `fullScreenCover` and `popover`?

A sheet is a card presented over the current context; on iPhone it can be dismissed by swiping down and supports detents such as `.medium` for half-height. A full-screen cover takes the whole screen and cannot be swiped away, which suits immersive or must-complete flows like onboarding, camera capture or checkout. A popover is anchored to a source view on iPad and Mac and adapts to a sheet in compact width unless you request `.presentationCompactAdaptation(.popover)`. For unsaved changes in a sheet, use `interactiveDismissDisabled(isDirty)` and offer an explicit confirmation.

### Q8. Where should `navigationDestination` modifiers go, and what goes wrong otherwise?

On a view inside the `NavigationStack` that is always loaded, typically directly on the stack's root view, one per route type. If you attach one inside a `List` row or `LazyVStack` cell, the modifier exists only while that row is materialised, so the stack may not find it when a value is pushed, and SwiftUI warns about destinations inside lazy containers. If you attach it outside the stack, it is not part of any stack and is ignored. Duplicates for the same type lead to one being ignored. In modular apps each feature exposes a modifier like `.registerOrderDestinations()` that the stack applies once.

### Q9. How do you restore navigation state after the app is relaunched?

Make the path `Codable` and persist it per scene. With a typed `[Route]` where `Route: Codable`, encode the array to `Data` in `@SceneStorage` whenever it changes and decode it on appear. With `NavigationPath`, use `path.codable`, which is `nil` if any element is not `Codable`, encode the representation, and rebuild with `NavigationPath(representation)`. Routes must hold identifiers rather than models so restored screens reload fresh data and handle deleted entities gracefully. I also version the route encoding, because a renamed case in an app update otherwise fails to decode; failing to decode should simply start at the root.

### Q10. How does `NavigationSplitView` behave on iPhone?

In compact width it collapses its columns into a single navigation stack. Selection drives the collapse: the sidebar or content list is shown, and selecting an item pushes the next column as if it were a navigation push; clearing the selection pops. `preferredCompactColumn` (iOS 17) chooses which column is visible initially when collapsed. That makes a split view a good default for list-detail apps that run on both iPhone and iPad, as long as the columns are driven by selection bindings rather than by links that only make sense side by side.

### Q11. A deep link arrives while a sheet is presented. What do you do?

The destination is usually behind the sheet, so navigating without dismissing gives the user no visible change, and presenting a second sheet fails because a view can present only one thing at a time. In the router I set `sheet = nil` and apply the new tab and path in the same update; SwiftUI dismisses the sheet and the stack underneath is already in the right state when it becomes visible. If the link itself needs a sheet and both go through one `.sheet(item:)`, I just assign the new item and SwiftUI swaps the sheets. If a different modifier presents it, I dismiss first and present in the first sheet's `onDismiss`, to avoid the "attempt to present while a presentation is in progress" class of bugs. If the sheet holds unsaved work, the product decision may be to queue the link and ask the user first.

### Q12. How do tabs and navigation stacks fit together?

Each tab owns its own `NavigationStack` and path, so switching tabs preserves each tab's history, which is what users expect. The router holds the selected tab and one path per tab. Common behaviours: tapping the already-selected tab pops its stack to root (implemented by observing reselection or by a custom tab selection binding), and deep links set the selected tab and that tab's path together. Since iOS 18, the `Tab` API gives typed tab values, `TabSection` groups for the iPad sidebar and a search role; `.sidebarAdaptable` lets iPad users switch between a tab bar and a sidebar.

### Q13. How do you add SwiftUI screens to an app whose navigation is UIKit?

I keep UIKit as the owner of navigation and present SwiftUI screens as `UIHostingController`s pushed onto the existing `UINavigationController`. The SwiftUI view never contains its own `NavigationStack`, so there is one bar and one back stack; its `navigationTitle` and `toolbar` are bridged to the hosting controller's navigation item. Navigation out of the SwiftUI screen goes through closures or a coordinator protocol injected at creation, and the UIKit coordinator pushes the next screen, whichever framework implements it. Once a whole flow is SwiftUI, I can host a `NavigationStack` at that flow's root and present it modally, giving SwiftUI ownership of that sub-tree. This keeps migration incremental and reversible.

### Q14. How would you structure navigation for a large modular app with many feature teams?

Each feature module owns its route enum and exposes two things: a view modifier that registers its destinations on a stack, and an entry API such as `OrdersFeature.route(for: DeepLink)`. The app shell owns the tabs and one stack per tab, using `NavigationPath` at the shell if features push each other's routes, or a shell enum that wraps feature routes (`case orders(OrdersRoute)`) for type safety. Cross-feature navigation goes through a protocol (for example `ProductNavigating`) implemented by the shell, so features do not import each other. Deep links are parsed centrally, then dispatched to features. Every feature's routing is unit-tested, and the shell has integration tests for the top deep links. This keeps compile times and ownership boundaries clean.

> [!SENIOR]
> Navigation architecture is mostly an ownership question. If every team can push anything from anywhere, you get untestable flows and inconsistent back stacks. Agree on who owns each stack, how features request navigation (an interface, not direct pushes), and that every entry point (link, push notification, widget, shortcut) goes through the same router. Then measure it: log deep link resolution failures in production, because broken links are silent bugs.

### Q15. What happens in this code when the button is tapped, and why?

```swift
struct Screen: View {
    @State private var path: [Int] = []
    var body: some View {
        NavigationStack(path: $path) {
            List(1...3, id: \.self) { n in
                NavigationLink("Item \(n)", value: n)
                    .navigationDestination(for: Int.self) { Text("Detail \($0)") }
            }
            .toolbar { Button("Jump") { path = [1, 2] } }
        }
    }
}
```

It pushes two screens, but each of them shows only a warning sign instead of "Detail". Tapping a row does nothing at all. The destination is registered inside a `List` row, which is a lazy container, so the stack does not use it, and SwiftUI logs that a navigation destination does not belong there. That is what iOS 26 and 27 do. On older versions it may seem to work while a row is on screen, so don't trust a quick test there. It is also registered three times for the same type. The fix is to move the single `navigationDestination(for: Int.self)` onto the `List` itself, outside the rows. With that fix, tapping "Jump" builds a stack of two detail screens in one update, animating only the top one, and back goes to "Detail 1" then the list.

## Problem solving

### Problem 1: Authenticated deep links

Extend the router so that deep links to protected destinations (orders) when the user is signed out present the sign-in sheet first, then continue to the original destination after a successful sign-in. A cancelled sign-in should leave the user where they were.

#### Solution

```swift
@Observable @MainActor
final class AuthAwareRouter {
    var selectedTab: AppTab = .home
    var ordersPath: [OrdersRoute] = []
    var homePath: [HomeRoute] = []
    var sheet: AppSheet?

    @ObservationIgnored private var pendingLink: DeepLink?
    @ObservationIgnored private let session: Session

    init(session: Session) { self.session = session }

    func handle(_ link: DeepLink) {
        if link.requiresAuth && !session.isSignedIn {
            pendingLink = link
            sheet = .signIn
            return
        }
        apply(link)
    }

    func signInFinished(success: Bool) {
        sheet = nil
        guard success, let link = pendingLink else { pendingLink = nil; return }
        pendingLink = nil
        apply(link)                    // same update as the dismissal: stack is ready underneath
    }

    // Call from the sheet's onDismiss: covers a swipe down, where signInFinished never runs.
    func sheetDismissed() {
        if sheet == nil { pendingLink = nil }
    }

    private func apply(_ link: DeepLink) {
        sheet = nil
        switch link {
        case .product(let id):
            selectedTab = .home
            homePath = [.product(id)]
        case .order(let id, let tracking):
            selectedTab = .orders
            ordersPath = tracking ? [.order(id), .tracking(id)] : [.order(id)]
        case .signIn:
            sheet = .signIn
        }
    }
}

extension DeepLink {
    var requiresAuth: Bool {
        if case .order = self { return true }
        return false
    }
}

// Test sketch with Swift Testing:
// @Test @MainActor func protectedLinkWaitsForSignIn() {
//     let router = AuthAwareRouter(session: .signedOut)
//     router.handle(.order(7, showTracking: true))
//     #expect(router.sheet?.id == "signIn")
//     #expect(router.ordersPath.isEmpty)
//     router.signInFinished(success: true)
//     #expect(router.selectedTab == .orders)
//     #expect(router.ordersPath == [.order(7), .tracking(7)])
// }
```

The pending link is stored outside observation because no view renders it. Success applies the link in the same update that dismisses the sheet, so the orders stack is already built when the sheet slides away. Cancellation clears the pending link and changes nothing else. A swipe down only sets the sheet binding to `nil`, so pass `onDismiss: router.sheetDismissed` to the `.sheet`; otherwise the old link would be replayed after a later, unrelated sign-in.

### Problem 2: Pop to root on tab reselection

Users expect tapping the selected tab again to pop that tab's stack to root. `TabView(selection:)` does not report reselection. Implement it.

#### Solution

```swift
struct RootTabs: View {
    @Environment(Router.self) private var router

    var body: some View {
        // A custom binding sees every write, including a write of the current value.
        let selection = Binding<AppTab>(
            get: { router.selectedTab },
            set: { newTab in
                if newTab == router.selectedTab {
                    router.popToRoot(of: newTab)
                }
                router.selectedTab = newTab
            }
        )

        TabView(selection: selection) {
            Tab("Home", systemImage: "house", value: AppTab.home) { HomeStack() }
            Tab("Orders", systemImage: "bag", value: AppTab.orders) { OrdersStack() }
            Tab("Account", systemImage: "person", value: AppTab.account) { AccountScreen() }
        }
    }
}
```

The tab bar writes the selection on every tap, even when the value does not change. A hand-built binding intercepts that write, compares it with the current tab, and pops the stack if they are equal. Because the paths live in the router, popping is a plain array mutation and the stack animates back to its root. Verify the reselection write on every OS version you support, since this relies on the tab bar writing the binding again; a UIKit `UITabBarControllerDelegate` hook is the fallback in hybrid apps.

## Recap

- `NavigationStack` makes navigation data: the path is an array of values, links append, destinations map types to views lazily.
- Prefer a typed `[Route]`; use `NavigationPath` when unrelated modules push their own types.
- Register one `navigationDestination(for:)` per type on an always-loaded view, never inside lazy rows.
- Routes hold IDs, not models, and are `Codable` so `@SceneStorage` can restore them.
- Prefer item-based presentation; model a screen's modals as one optional enum.
- A scene-level router owns tabs, paths and sheets; deep links are parsed into a typed enum and applied by replacing state in one update.
- Dismiss modals before navigating underneath them; navigate in `onDismiss` when presenting another modal.
- In hybrid apps, one framework owns each stack: no `NavigationStack` inside a hosting controller in a `UINavigationController`.
