---
title: Deep Links, Extensions and Widgets
summary: URL schemes versus universal links, a deep link routing architecture, the app extension model with App Groups and shared Keychain, share extensions, WidgetKit timelines and interactive widgets, App Intents, Spotlight and Handoff.
level: advanced
tags: [deep-links, universal-links, app-extensions, app-groups, widgetkit, app-intents, spotlight, handoff]
checked: 2026-12-23
---

## Overview

Modern iOS apps are not one process with one entry point. Users reach your content from a link in Messages, a widget on the Home Screen, a Siri phrase, a Spotlight result, a share sheet in another app, a notification or a Handoff from their Mac. Each of these is either a way into your app (deep links, user activities) or a separate piece of your app running in another process (extensions).

Interviewers use this area to test two things. First, platform knowledge: how universal links are verified, why an extension cannot simply read the app's database, what a widget's reload budget is. Second, architecture: whether you build one routing layer that every entry point feeds, and one shared data layer that the app and its extensions can safely use.

## How it works under the hood

### Custom URL schemes versus universal links

| | Custom scheme (`myapp://orders/42`) | Universal link (`https://example.com/orders/42`) |
| --- | --- | --- |
| Registration | `CFBundleURLTypes` in Info.plist | Associated Domains entitlement plus a file on your web server |
| Ownership | Any app can claim the same scheme; no verification | Verified: the domain declares which app IDs may open which paths |
| App not installed | The link fails | The link opens the website, a natural fallback |
| User experience | Safari shows a confirmation prompt | Opens the app directly when tapped |
| Delivered as | A URL: `scene(_:openURLContexts:)`, `onOpenURL` | An `NSUserActivity` of type `NSUserActivityTypeBrowsingWeb` with `webpageURL`, or a URL in `onOpenURL` |
| Good for | App-to-app callbacks (OAuth redirects, payment SDKs), internal links from widgets | Anything shared with users: email, SMS, social, marketing |

Because custom schemes are unverified, a malicious app can register your scheme and receive links meant for you. Never put secrets or tokens in custom scheme URLs, and use `ASWebAuthenticationSession` (which returns the callback URL directly to the session, not through the system's URL routing) for OAuth.

### How universal links are verified

1. You add `applinks:example.com` to the Associated Domains entitlement.
2. You host `https://example.com/.well-known/apple-app-site-association`: JSON, served over HTTPS with a valid certificate, with no redirects, as `application/json`, with no file extension.
3. Since iOS 14, devices do not download the file from your server directly. Apple's CDN fetches and caches it, and the device asks the CDN when the app is installed or updated. Changes therefore take time to propagate. During development, the entitlement entry `applinks:example.com?mode=developer` plus Associated Domains Development in the device's Developer settings makes the device fetch directly from your server.
4. When the user taps a matching link, the system opens your app instead of Safari.

```mermaid
flowchart TD
  A["App installed or updated"] --> B["Device asks Apple CDN for AASA of each associated domain"]
  B --> C["CDN returns cached apple-app-site-association"]
  C --> D["Device stores path patterns per app"]
  E["User taps https link in Messages or Mail"] --> F{"Domain and path match a pattern?"}
  F -- "Yes" --> G["Open app with NSUserActivity webpageURL"]
  F -- "No" --> H["Open in Safari"]
  G --> I["Router parses URL into a route"]
  I --> J{"Route valid and user allowed?"}
  J -- "Yes" --> K["Navigate"]
  J -- "No" --> L["Fallback screen or open the web page"]
```

Rules that surprise people: a link typed into Safari's address bar does not open the app; navigation within the same domain in Safari stays in Safari; a JavaScript redirect without a user gesture does not trigger the app; and if the user chooses to open a universal link in Safari through the banner, iOS remembers that choice for the domain until they choose the app again. Pattern matching uses the first matching component, so exclusions must come before broader rules.

### Deep link routing architecture

Every entry point should feed one pipeline: **parse, validate, gate, navigate**.

- **Parse** a URL or `NSUserActivity` into a typed `Route` enum. Parsing is a pure function, unit tested with a table of URLs. Unknown or malformed URLs produce `nil`, never a crash.
- **Validate** identifiers and parameters. A link is untrusted input from anywhere on the internet.
- **Gate**: if the route requires a signed-in user, a feature flag or a specific account, store it as pending and complete it after the gate (login, consent, onboarding). Drop pending routes after a timeout so a stale link does not navigate an hour later.
- **Navigate** by mutating navigation state (a `NavigationPath`, a coordinator's stack, the selected tab), not by presenting view controllers from wherever the link arrived. That keeps deep links working whether the app was cold launched, running, or showing a modal.
- **Observe**: log route resolutions and failures with the source (push, widget, universal link, Spotlight), so marketing links that break after a redesign are detected.

The same `Route` type should be produced by universal links, custom schemes, notification payloads, widget taps (`widgetURL`, `Link`), Spotlight continuations, Handoff and App Intents that open the app.

### The app extension model

An extension is a separate bundle (`.appex`) inside your app, launched in **its own process** by a host: the share sheet, Notification Center, the Home Screen, Messages, Safari. Consequences:

- **No shared memory with the app.** Singletons, caches and in-memory state of the app do not exist in the extension. Data is shared through files and the Keychain only.
- **Separate sandbox container.** By default, the extension cannot see the app's files. An **App Group** (`group.com.example.app`) gives both a shared container: `FileManager.containerURL(forSecurityApplicationGroupIdentifier:)` for files and databases, `UserDefaults(suiteName:)` for small settings.
- **Shared Keychain** through a keychain access group entitlement; pass `kSecAttrAccessGroup` when writing items that extensions must read (auth tokens, encryption keys).
- **Strict memory limits**, far lower than the app's (tens of megabytes for widgets and notification extensions). Exceeding them kills the extension silently. Decode images downsampled, avoid loading the full app framework stack.
- **Restricted APIs.** Extensions cannot use `UIApplication.shared` and other APIs marked unavailable for extensions; the "Require Only App-Extension-Safe API" build setting enforces this for shared frameworks.
- **Short and host-controlled lifetime.** The host can terminate an extension at any time; long work must go to a background URL session with a shared container identifier.
- **Concurrency between processes.** The app and an extension can write the same files at the same time. Use SQLite in WAL mode through Core Data, SwiftData or GRDB with care, `NSFileCoordinator` for plain files, and finish writes before suspension to avoid `0xdead10cc` terminations. Notify the other side with Darwin notifications (no payload) or by reloading widget timelines.

### WidgetKit

A widget is a SwiftUI view rendered by the system, **not a running app**. Your widget extension provides a **timeline** of entries; the system renders each entry's view into an archived snapshot at the entry's date. Your code does not run while the widget is on screen.

- `placeholder(in:)`: a synchronous, generic entry for the redacted placeholder.
- `getSnapshot` / `snapshot(for:in:)`: a single entry for the widget gallery; return quickly with sample data if real data is slow.
- `getTimeline` / `timeline(for:in:)`: an array of future entries and a **reload policy**: `.atEnd`, `.after(date)` or `.never`.

Timelines are budgeted. Apple's guidance is that a frequently viewed widget typically gets **40 to 70 reloads a day**, roughly every 15 to 60 minutes. Reloads do not count against the budget when the containing app is in the foreground, has an active audio or navigation session, when the system locale or accessibility settings change, and when an interactive widget's App Intent runs. `WidgetCenter.shared.reloadTimelines(ofKind:)` from the app is the main way to refresh after data changes. iOS 26 also lets your server trigger widget reloads with WidgetKit push notifications (`apns-push-type: widgets`), which are budgeted the same way.

Because the view is rendered ahead of time, you cannot scroll, play video, use `AsyncImage` or load data in the view. Load images in the provider. For time that must update every second, use `Text(date, style: .timer)` or `.relative`, which the system renders live without a reload. iOS 17 requires `containerBackground(for: .widget)` so the system can adapt the widget for StandBy and other contexts.

**Interactive widgets** (iOS 17+) support only `Button(intent:)` and `Toggle(isOn:intent:)` driven by an `AppIntent`. Tapping runs the intent's `perform()` (in the widget extension's process by default), then the system reloads the timeline. `invalidatableContent()` marks views that should show a pending state until the new timeline arrives.

### App Intents, Shortcuts and Siri

App Intents (iOS 16+) is the Swift-first way to expose actions and content to the system. An `AppIntent` declares a title, parameters and an async `perform()`. One intent definition powers Shortcuts, Siri phrases, Spotlight, interactive widgets, widget configuration (`AppIntentConfiguration`), Control Center controls (iOS 18), the Action button, and Focus filters. `AppShortcutsProvider` registers **App Shortcuts** that work with no user setup as soon as the app is installed; each phrase must include the app's name. `AppEntity` types with an `EntityQuery` let the system refer to your content ("open the Groceries list"), and on iOS 18+ entities conforming to `IndexedEntity` can be indexed in Spotlight.

### Spotlight and Handoff

- **Core Spotlight**: index content with `CSSearchableItem` and a `CSSearchableItemAttributeSet` through `CSSearchableIndex`. Group items with a `domainIdentifier` so you can delete them in bulk on logout. When the user taps a result, the app receives an `NSUserActivity` of type `CSSearchableItemActionType` with the item's identifier in `userInfo[CSSearchableItemActivityIdentifier]`.
- **NSUserActivity**: describes what the user is doing. With `isEligibleForSearch` it can appear in Spotlight, with `isEligibleForHandoff` it continues on another device signed in to the same Apple Account (types listed in `NSUserActivityTypes`), and with `webpageURL` a Mac without the app opens the web page instead.

## Code examples

### apple-app-site-association

```json
{
  "applinks": {
    "details": [
      {
        "appIDs": ["ABCDE12345.com.example.app"],
        "components": [
          { "/": "/account/delete", "exclude": true, "comment": "Web only" },
          { "/": "/orders/*", "comment": "Order details" },
          { "/": "/products/*" },
          { "/": "/search", "?": { "q": "?*" } }
        ]
      }
    ]
  },
  "webcredentials": {
    "apps": ["ABCDE12345.com.example.app"]
  }
}
```

### Entitlements for links, App Group and shared Keychain

```xml
<key>com.apple.developer.associated-domains</key>
<array>
    <string>applinks:example.com</string>
    <string>applinks:example.com?mode=developer</string>
    <string>webcredentials:example.com</string>
</array>
<key>com.apple.security.application-groups</key>
<array>
    <string>group.com.example.app</string>
</array>
<key>keychain-access-groups</key>
<array>
    <string>$(AppIdentifierPrefix)com.example.shared</string>
</array>
```

### A typed route parser

```swift
import Foundation

enum Route: Equatable, Sendable {
    case home
    case order(id: Int)
    case product(slug: String)
    case search(query: String)
}

struct RouteParser: Sendable {
    let webHosts: Set<String> = ["example.com", "www.example.com"]
    let scheme = "myapp"

    func route(from url: URL) -> Route? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        // Normalise both forms to path segments:
        // https://example.com/orders/42 and myapp://orders/42
        let segments: [String]
        switch components.scheme?.lowercased() {
        case "https":
            guard let host = components.host?.lowercased(), webHosts.contains(host) else { return nil }
            segments = components.path.split(separator: "/").map(String.init)
        case scheme:
            // In myapp://orders/42 the first segment is parsed as the host.
            // An empty host (myapp:// or myapp:///orders/42) is not a segment.
            segments = [components.host].compactMap { $0 }.filter { !$0.isEmpty }
                + components.path.split(separator: "/").map(String.init)
        default:
            return nil
        }

        switch segments.first {
        case nil:
            return .home
        case "orders":
            guard segments.count == 2, let id = Int(segments[1]), id > 0 else { return nil }
            return .order(id: id)
        case "products":
            guard segments.count == 2,
                  segments[1].allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" }) else { return nil }
            return .product(slug: segments[1])
        case "search":
            let query = components.queryItems?.first { $0.name == "q" }?.value ?? ""
            let trimmed = query.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty, trimmed.count <= 100 else { return nil }
            return .search(query: trimmed)
        default:
            return nil
        }
    }
}
```

### Applying routes with login gating in SwiftUI

```swift
import SwiftUI

@MainActor
@Observable
final class AppRouter {
    var path = NavigationPath()
    var isSignedIn = false
    private var pending: (route: Route, received: Date)?
    private let parser = RouteParser()

    func open(_ url: URL, source: String) {
        guard let route = parser.route(from: url) else {
            print("Unhandled link from \(source): \(url.path())")   // log, do not crash
            return
        }
        guard isSignedIn else {
            pending = (route, .now)                // complete after login
            return
        }
        apply(route)
    }

    func didSignIn() {
        isSignedIn = true
        if let pending, Date.now.timeIntervalSince(pending.received) < 300 {
            apply(pending.route)                   // ignore links older than 5 minutes
        }
        pending = nil
    }

    private func apply(_ route: Route) {
        path = NavigationPath()                    // reset, then build the stack
        switch route {
        case .home: break
        case .order(let id): path.append(OrderDestination(id: id))
        case .product(let slug): path.append(ProductDestination(slug: slug))
        case .search(let query): path.append(SearchDestination(query: query))
        }
    }
}

struct OrderDestination: Hashable { let id: Int }
struct ProductDestination: Hashable { let slug: String }
struct SearchDestination: Hashable { let query: String }

struct RootView: View {
    @State private var router = AppRouter()

    var body: some View {
        NavigationStack(path: $router.path) {
            Text("Home")
                .navigationDestination(for: OrderDestination.self) { Text("Order \($0.id)") }
                .navigationDestination(for: ProductDestination.self) { Text($0.slug) }
                .navigationDestination(for: SearchDestination.self) { Text("Results for \($0.query)") }
        }
        // Universal links and custom schemes both arrive here in SwiftUI.
        .onOpenURL { router.open($0, source: "url") }
    }
}
```

### Sharing data with extensions through an App Group

```swift
import Foundation

struct SharedStore: Sendable {
    static let groupID = "group.com.example.app"

    private var containerURL: URL {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.groupID)!
    }

    /// Small settings: shared UserDefaults suite.
    var defaults: UserDefaults? { UserDefaults(suiteName: Self.groupID) }

    /// A JSON snapshot written by the app and read by the widget.
    func writeSnapshot(_ data: Data) throws {
        let url = containerURL.appending(path: "widget-snapshot.json")
        var coordinationError: NSError?
        var writeError: (any Error)?
        // Coordination orders writers in different processes; the atomic write
        // means a reader that does not coordinate never sees half a file.
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing,
                                       error: &coordinationError) { target in
            do { try data.write(to: target, options: .atomic) } catch { writeError = error }
        }
        if let error = coordinationError ?? writeError { throw error }
    }

    func readSnapshot() -> Data? {
        try? Data(contentsOf: containerURL.appending(path: "widget-snapshot.json"))
    }
}
```

### A share extension that receives URLs

```swift
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Task { await handleInput() }
    }

    private func handleInput() async {
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? [])
            .flatMap { $0.attachments ?? [] }

        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            // Not loadItem(forTypeIdentifier:): for some apps it returns Data, so the link would
            // get lost, and iOS 27 deprecates it.
            let url = await withCheckedContinuation { continuation in
                _ = provider.loadObject(ofClass: URL.self) { url, _ in continuation.resume(returning: url) }
            }
            if let url {
                // Write to the App Group queue; the app or a background
                // URLSession with a sharedContainerIdentifier uploads it.
                SharedQueue.enqueue(url)
            }
        }
        extensionContext?.completeRequest(returningItems: nil)
    }
}

enum SharedQueue {
    // Simplified: this read-modify-write is not atomic across processes. One file
    // per share is safer if the app can drain the queue at the same time.
    static func enqueue(_ url: URL) {
        let defaults = UserDefaults(suiteName: "group.com.example.app")
        var urls = defaults?.stringArray(forKey: "pendingShares") ?? []
        urls.append(url.absoluteString)
        defaults?.set(urls, forKey: "pendingShares")
    }
}
```

The activation rule in the extension's Info.plist decides when it appears in the share sheet:

```xml
<key>NSExtensionAttributes</key>
<dict>
    <key>NSExtensionActivationRule</key>
    <dict>
        <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
        <integer>1</integer>
    </dict>
</dict>
```

### A widget with a timeline and an interactive button

```swift
import AppIntents
import SwiftUI
import WidgetKit

struct TaskEntry: TimelineEntry {
    let date: Date
    let remaining: Int
}

struct TaskProvider: TimelineProvider {
    func placeholder(in context: Context) -> TaskEntry {
        TaskEntry(date: .now, remaining: 3)
    }

    func getSnapshot(in context: Context, completion: @escaping (TaskEntry) -> Void) {
        completion(TaskEntry(date: .now, remaining: TaskStore.remainingCount()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TaskEntry>) -> Void) {
        let entry = TaskEntry(date: .now, remaining: TaskStore.remainingCount())
        // The app reloads us when tasks change; otherwise check again in an hour.
        completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(3600))))
    }
}

struct CompleteNextTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Complete Next Task"

    func perform() async throws -> some IntentResult {
        TaskStore.completeNext()          // writes to the App Group store
        return .result()                  // WidgetKit reloads the timeline afterwards
    }
}

struct TaskWidgetView: View {
    let entry: TaskEntry

    var body: some View {
        VStack(alignment: .leading) {
            Text("\(entry.remaining) left")
                .font(.title2)
                .invalidatableContent()   // shows pending state after a tap
            Button(intent: CompleteNextTaskIntent()) {
                Label("Done", systemImage: "checkmark")
            }
        }
        .containerBackground(.fill.tertiary, for: .widget)
        .widgetURL(URL(string: "myapp://tasks"))   // tap elsewhere opens the app
    }
}

struct TaskWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TaskWidget", provider: TaskProvider()) { entry in
            TaskWidgetView(entry: entry)
        }
        .configurationDisplayName("Tasks")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

enum TaskStore {
    static func remainingCount() -> Int {
        UserDefaults(suiteName: "group.com.example.app")?.integer(forKey: "remaining") ?? 0
    }
    static func completeNext() {
        let defaults = UserDefaults(suiteName: "group.com.example.app")
        let count = defaults?.integer(forKey: "remaining") ?? 0
        defaults?.set(max(0, count - 1), forKey: "remaining")
    }
}

// In the app, after the task list changes:
// WidgetCenter.shared.reloadTimelines(ofKind: "TaskWidget")
```

### App Shortcuts and Spotlight

```swift
import AppIntents
import CoreSpotlight
import UniformTypeIdentifiers

struct StartWorkoutIntent: AppIntent {
    static let title: LocalizedStringResource = "Start Workout"
    static let openAppWhenRun = true      // iOS 26+: use supportedModes = .foreground instead

    @Parameter(title: "Minutes", default: 30)
    var minutes: Int

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        // Hand off to the same router the deep links use.
        return .result(dialog: "Starting a \(minutes) minute workout")
    }
}

struct FitnessShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: StartWorkoutIntent(),
            phrases: ["Start a workout in \(.applicationName)"],
            shortTitle: "Start Workout",
            systemImageName: "figure.run"
        )
    }
}

func indexOrder(id: Int, title: String) async throws {
    let attributes = CSSearchableItemAttributeSet(contentType: .content)
    attributes.title = title
    attributes.contentDescription = "Order \(id)"
    let item = CSSearchableItem(
        uniqueIdentifier: "order-\(id)",
        domainIdentifier: "orders",            // delete in bulk on logout
        attributeSet: attributes
    )
    try await CSSearchableIndex.default().indexSearchableItems([item])
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Universal links don't work, so the AASA file must be wrong." Often the file is fine but cached: since iOS 14 the device reads it from Apple's CDN, so changes are not instant. Use the developer mode entitlement during development, and check redirects, content type and HTTPS first.

> [!TRAP]
> "I typed the link into Safari and the app didn't open, so universal links are broken." Typing into the address bar and same-domain navigation intentionally stay in Safari. Test by tapping the link in Notes or Messages.

> [!WARNING]
> Custom URL schemes are not owned by you. Another app can register the same scheme. Never send OAuth codes or tokens through a custom scheme without PKCE, and prefer `ASWebAuthenticationSession`.

> [!TRAP]
> "The widget can read the app's singleton or cache." The widget runs in a different process. It sees only what is in the App Group container, shared defaults and the shared Keychain.

> [!WARNING]
> Calling `WidgetCenter.shared.reloadAllTimelines()` on every small change in the background burns the reload budget, and the widget then stops updating for hours. Reload the specific kind, when data the widget shows has actually changed.

> [!TRAP]
> "I'll load the image in the widget view with `AsyncImage`." Widget views are rendered into a snapshot; asynchronous loading in the view never completes. Download and downsample images in the timeline provider.

> [!WARNING]
> Extensions have small memory limits and are killed without a crash report you can easily see. Linking the whole app framework (analytics, networking, image pipeline) into a widget or notification extension is a common cause.

## Interview questions

### Q1. What is the difference between a custom URL scheme and a universal link?

A custom scheme is registered in Info.plist and any app can claim the same scheme, so it is unverified; if the app is not installed the link simply fails, and Safari asks for confirmation before opening it. A universal link is a normal HTTPS URL on a domain you control: the app declares the domain in the Associated Domains entitlement and the domain declares the app and paths in the `apple-app-site-association` file, so ownership is verified both ways. If the app is installed, tapping the link opens it; if not, the website opens, which is a natural fallback. Use universal links for anything shared with users, and custom schemes only for app-to-app callbacks and internal links, such as from your own widget.

### Q2. Walk through how universal link verification works and how you debug it.

The app's entitlement lists `applinks:example.com`. The server hosts `/.well-known/apple-app-site-association` over HTTPS, without redirects, as JSON, listing app IDs (team ID plus bundle ID) and path components, with exclusions first because the first match wins. Since iOS 14 the device fetches the file through Apple's CDN when the app is installed or updated, not directly. To debug: check the file with an HTTPS request (status 200, no redirect, correct content type, valid JSON, correct team ID), use `?mode=developer` in the entitlement with Associated Domains Development on the device to bypass the CDN, and test by tapping a link from Notes or Messages, not by typing it in Safari. Then check that the app handles the activity in both `connectionOptions` and `scene(_:continue:)`, or in `onOpenURL`, because a link that opens the app on the home screen usually means the routing failed, not the verification.

### Q3. How would you architect deep link handling in a large app?

One routing pipeline for every entry point: universal links, custom schemes, notification payloads, widgets, Spotlight, Handoff and App Intents all produce a URL or activity that a pure parser turns into a typed `Route`. A router validates the route, applies gates (sign-in, onboarding, feature flags, account type) by storing a pending route and completing it after the gate, and then navigates by setting navigation state, a `NavigationPath` or coordinator stack, rather than presenting screens from wherever the link arrived. It handles cold launch by queuing the route until the UI is ready. Feature modules register their own route patterns, so the router does not know about every screen. Parsing is unit tested with a table of URLs, routing with a fake navigator, and every resolution is logged with its source so broken marketing links show up in dashboards.

### Q4. Why does a deep link work while the app is running but not on cold launch?

Because on a cold launch the URL or user activity is delivered in `connectionOptions` of `scene(_:willConnectTo:options:)`, and `scene(_:openURLContexts:)` and `scene(_:continue:)` are not called for it. Apps that only implement the "running" callbacks miss it. A second cause is timing: even when the URL is read on cold launch, the router may try to navigate before the root view, the session restore or the login check is ready, and the navigation is lost. The fix is to read both paths into one router and queue the route until the UI signals that it is ready. In SwiftUI, `onOpenURL` covers both paths, but the timing issue still applies if the destination depends on data that is still loading.

### Q5. Explain the app extension model.

An extension is a separate bundle inside the app that the system runs in its own process on behalf of a host: the share sheet, Notification Center, the Home Screen, a keyboard. It does not share memory with the app, has its own sandbox container, has much lower memory limits, cannot call APIs unavailable to extensions such as `UIApplication.shared`, and its lifetime is controlled by the host, which can terminate it at any time. To share data with the app, both join an App Group, which gives a shared container for files and databases and a shared `UserDefaults` suite, and a keychain access group for credentials. Long work such as uploads goes to a background `URLSession` with a shared container identifier, so it survives the extension being terminated.

### Q6. What can go wrong when the app and an extension share a database?

Three things. Concurrent writes from two processes: SQLite handles this with file locks, but you must use WAL mode and a persistence layer that reopens or refreshes contexts when the other process writes, otherwise each side sees stale data; for Core Data, persistent history tracking lets the app merge changes made by the extension. Suspension with a lock held: if the app is suspended while holding a database lock in the shared container, the system terminates it with `0xdead10cc`, so writes must finish before suspension inside a background task assertion. And migrations: if the app updates the schema while an old extension process still has the database open, or the extension runs first after an update, both sides must handle the migration safely. For small data, I often avoid the problem by having the app write an immutable JSON snapshot that the widget only reads.

### Q7. How does a widget get its content, and why can't it fetch data in the view?

The widget extension provides a timeline: an array of entries, each with a date and the data to show, plus a reload policy. The system calls the provider, renders each entry's SwiftUI view into an archived snapshot ahead of time, and swaps snapshots at the entry dates. Your code is not running while the widget is visible, so there is nothing to execute an `AsyncImage` load or a `task` modifier in the view. All data, including images, must be fetched in `getTimeline` or `timeline(for:in:)` and baked into the entries. For live-looking time, `Text` with date styles such as `.timer` and `.relative` is rendered by the system without reloads. Placeholders and snapshots must return quickly with sample data so the gallery and loading states look right.

### Q8. What is the widget reload budget, and how do you work within it?

The system limits how often a widget's timeline is reloaded. Apple's guidance is that a frequently viewed widget typically gets 40 to 70 reloads per day, roughly every 15 to 60 minutes, and rarely viewed widgets get fewer. Reloads are free when the containing app is in the foreground, has an active audio or navigation session, when system locale or accessibility settings change, and when an interactive widget's App Intent runs. To work within it: provide several future entries per timeline when you know future states (a calendar), reload only the affected kind when data actually changes, reload from the app while it is in the foreground, use date-styled `Text` for countdowns, and on iOS 26 use WidgetKit push notifications from the server for content that changes remotely, accepting that those are budgeted too.

### Q9. How do interactive widgets work?

Since iOS 17, widgets can contain `Button(intent:)` and `Toggle(isOn:intent:)` backed by an `AppIntent`. When the user taps, the system runs the intent's `perform()`, by default in the widget extension's process, which typically writes to the shared App Group store; then WidgetKit reloads the widget's timeline, and that reload does not count against the budget. Because there is a delay between tap and new snapshot, toggles update optimistically and `invalidatableContent()` lets other views show a pending state. The intent must be fast and must not depend on the app's in-memory state, since the app may not be running; it shares data through the App Group and notifies the app if needed, for example with a Darwin notification or simply by the app reading the store when it becomes active.

### Q10. What are App Intents, and why do they matter beyond Siri?

App Intents is the framework for describing your app's actions (`AppIntent`) and content (`AppEntity`) to the system in Swift. A single intent can be run from Shortcuts, Siri, Spotlight, an interactive widget, a Control Center control (iOS 18+), the Action button or a Focus filter, and it can configure widgets with `AppIntentConfiguration`. `AppShortcutsProvider` exposes App Shortcuts with spoken phrases that work as soon as the app is installed. Entities with queries let users and the system refer to specific objects, and indexed entities can appear in Spotlight. Architecturally, intents should be thin: they call the same domain services and router as the app, so an intent that opens the app reuses the deep link route instead of duplicating navigation.

### Q11. How do you build a share extension that uploads large files reliably?

The share extension reads the input items from its `extensionContext`, loads the attachments through `NSItemProvider` (preferring file representations to avoid loading large data into the extension's small memory), copies them into the App Group container, and records an upload job there. It then starts the upload with a background `URLSession` whose configuration has `sharedContainerIdentifier` set to the App Group, so the system daemon performs the transfer even after the extension is terminated, and calls `completeRequest` quickly so the host's UI is not blocked. The containing app, when launched, reconciles the job queue with the session's tasks and shows the result. The activation rule in Info.plist is specific (for example, at most one URL or ten images), because App Review rejects overly broad rules.

### Q12. How do Spotlight indexing and user activities bring users back into the app?

With Core Spotlight you index items explicitly: a `CSSearchableItem` with a unique identifier, a domain identifier for bulk deletion, and an attribute set with title, description and thumbnail. When the user taps a result, the app receives an `NSUserActivity` of type `CSSearchableItemActionType` whose `userInfo` contains the item identifier, which the router maps to a route. `NSUserActivity` can also be marked eligible for search and for Handoff as the user navigates, so recently viewed content appears in search and continues on their other devices. Privacy matters: index only content the user should find, delete by domain identifier on logout, and do not index sensitive data on shared devices.

### Q13. How does Handoff work?

The app publishes an `NSUserActivity` describing what the user is doing (an activity type declared in `NSUserActivityTypes`, a title, `userInfo` and optionally a `webpageURL`) and marks it eligible for Handoff, either by making it current or with SwiftUI's `userActivity(_:isActive:)` modifier. Nearby devices signed in to the same Apple Account with Bluetooth and Wi-Fi on advertise it, and the user can continue on another device, where your app receives it through `scene(_:continue:)` or `onContinueUserActivity`. If the other device does not have the app, the `webpageURL` opens in the browser. Keep `userInfo` small and send identifiers, not content, and fetch the actual data on the receiving side.

### Q14. A marketing team reports that half of their campaign links open the home screen instead of the product. How do you investigate?

First, reproduce with the exact links. If the app opens but lands on the home screen, verification worked and routing failed: check the parser against those URLs (tracking parameters, trailing slashes, uppercase paths, new path formats from the campaign tool), the cold launch path through `connectionOptions`, and whether a gate such as login or onboarding dropped the pending route. If the links open Safari instead, check the AASA components for the new paths, redirects through a link-shortening or tracking domain that is not in the associated domains (a very common cause: the tap goes to the tracker's domain first), and the user's saved "open in Safari" choice. Then fix it structurally: route-resolution logging with the source, an alert when unknown-route rates rise, and a shared contract test with marketing's URL formats.

> [!SENIOR]
> Treat every entry point as a product surface with an owner and a test. Deep links, widgets, notifications and intents are where redesigns break silently, because the main app flows still work and nobody taps the old links in QA. A route table with contract tests and production logging turns these silent failures into visible ones.

## Problem solving

### Problem 1: Test the route parser

Write Swift Testing tests for `RouteParser` that cover web and custom-scheme forms, invalid input, and unknown hosts, using a parameterised test.

#### Solution

```swift
import Foundation
import Testing

@Suite struct RouteParserTests {
    let parser = RouteParser()

    @Test(arguments: [
        ("https://example.com/orders/42", Route.order(id: 42)),
        ("https://www.example.com/orders/42", Route.order(id: 42)),
        ("myapp://orders/42", Route.order(id: 42)),
        ("https://example.com/products/blue-shirt", Route.product(slug: "blue-shirt")),
        ("https://example.com/search?q=%20shoes%20", Route.search(query: "shoes")),
        ("https://example.com/", Route.home),
    ])
    func parsesValidLinks(url: String, expected: Route) throws {
        let link = try #require(URL(string: url))
        #expect(parser.route(from: link) == expected)
    }

    @Test(arguments: [
        "https://evil.example.org/orders/42",      // unknown host
        "https://example.com/orders/abc",          // not a number
        "https://example.com/orders/-1",           // invalid id
        "https://example.com/orders/42/extra",     // too many segments
        "https://example.com/products/<script>",   // unsafe slug
        "https://example.com/search?q=",           // empty query
        "ftp://example.com/orders/42",             // wrong scheme
    ])
    func rejectsInvalidLinks(url: String) throws {
        let link = try #require(URL(string: url))
        #expect(parser.route(from: link) == nil)
    }
}
```

The parser is a pure function, so a table of inputs covers it completely and runs in milliseconds. Rejecting cases are as important as accepted ones, because links are untrusted input. When marketing or the web team adds a URL format, they add a row here, which turns the URL contract into a test.

### Problem 2: Design the data flow for a "today" widget backed by a server

The app shows a list of today's deliveries from an API. A medium widget must show the next three deliveries and their ETA, stay reasonably fresh, and work when the app has not been opened for a day. Describe the design and write the provider.

#### Solution

```swift
import AppIntents
import Foundation
import WidgetKit

struct Delivery: Codable, Sendable { let title: String; let eta: Date }

struct DeliveryEntry: TimelineEntry {
    let date: Date
    let upcoming: [Delivery]
    let isStale: Bool
}

struct DeliveryConfiguration: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Deliveries"
}

/// AppIntentTimelineProvider (iOS 17+) gives async requirements, which fit
/// network loading better than completion handlers.
struct DeliveryProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> DeliveryEntry {
        DeliveryEntry(date: .now, upcoming: [], isStale: false)
    }

    func snapshot(for configuration: DeliveryConfiguration, in context: Context) async -> DeliveryEntry {
        DeliveryEntry(date: .now, upcoming: Self.cached(), isStale: false)
    }

    func timeline(for configuration: DeliveryConfiguration, in context: Context) async -> Timeline<DeliveryEntry> {
        // Try the network with a short timeout; fall back to the cached snapshot.
        let fresh = try? await Self.fetch()
        let now = Date.now
        // Drop past deliveries: the cache can be a day old.
        let deliveries = (fresh ?? Self.cached()).filter { $0.eta > now }
        let stale = fresh == nil

        // One entry per upcoming ETA, so the list advances without reloads.
        var entries = [DeliveryEntry(date: now, upcoming: Array(deliveries.prefix(3)), isStale: stale)]
        for delivery in deliveries {
            let remaining = deliveries.filter { $0.eta > delivery.eta }
            entries.append(DeliveryEntry(date: delivery.eta, upcoming: Array(remaining.prefix(3)), isStale: stale))
        }
        return Timeline(entries: entries, policy: .after(now.addingTimeInterval(30 * 60)))
    }

    private static func fetch() async throws -> [Delivery] {
        var request = URLRequest(url: URL(string: "https://api.example.com/deliveries/today")!)
        request.timeoutInterval = 10
        // The auth token is read from the shared Keychain access group.
        let (data, _) = try await URLSession.shared.data(for: request)
        let deliveries = try JSONDecoder().decode([Delivery].self, from: data)
        return deliveries.sorted { $0.eta < $1.eta }
    }

    private static func cached() -> [Delivery] {
        guard let data = SharedStore().readSnapshot() else { return [] }
        return (try? JSONDecoder().decode([Delivery].self, from: data)) ?? []
    }
}
```

The design: the app writes a JSON snapshot to the App Group whenever it loads deliveries and calls `reloadTimelines(ofKind:)` while in the foreground (free reloads). The widget fetches on its own with a short timeout, using the auth token from the shared Keychain, so it stays fresh even if the app is not opened, and falls back to the snapshot offline, marking the entry stale so the view can say that it may be out of date. Future entries at each ETA advance the list without spending reloads, and the `.after(30 minutes)` policy keeps the request rate within the budget. On iOS 26, the server can additionally send a WidgetKit push when a delivery changes.

## Recap

- Custom schemes are unverified and fail when the app is missing; universal links are verified HTTPS links with a website fallback.
- AASA lives at `/.well-known/apple-app-site-association`, served over HTTPS without redirects; devices read it through Apple's CDN since iOS 14; use developer mode while testing.
- One routing pipeline for all entry points: parse to a typed `Route`, validate, gate with pending routes, navigate by setting state, log the source.
- Extensions run in separate processes with small memory limits; share data through App Groups, shared `UserDefaults` and keychain access groups, and coordinate writes across processes.
- Widgets are timelines rendered ahead of time: no live code, no async loading in views, 40 to 70 reloads a day for frequently viewed widgets, free reloads from the foreground app and from App Intents.
- Interactive widgets (iOS 17+) use `Button` and `Toggle` with `AppIntent`; iOS 26 adds WidgetKit push reloads.
- App Intents describe actions and entities once for Shortcuts, Siri, Spotlight, widgets and controls; App Shortcuts work without setup.
- Core Spotlight and `NSUserActivity` bring users back into the app and power Handoff; route their activities through the same router.
