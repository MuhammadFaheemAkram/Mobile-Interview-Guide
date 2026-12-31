---
title: App and Scene Lifecycle
summary: What happens from a tap on the icon to the first frame, the app and scene states, app delegate versus scene delegate, SwiftUI scenePhase, termination, jetsam and state restoration.
level: core
tags: [lifecycle, uiscene, uiapplication, swiftui, launch, jetsam, state-restoration]
checked: 2026-12-23
---

## Overview

Every iOS interview has a lifecycle question, and senior interviews push it further: what runs before `main`, why `applicationWillTerminate` almost never runs, why a deep link works when the app is running but not on a cold start, and what you must change when Apple makes the scene-based lifecycle mandatory.

The model has two layers since iOS 13:

- The **application** (one per process): process launch, push token registration, background URL session events, scene configuration. Handled by `UIApplicationDelegate`.
- **Scenes** (one per window or UI instance): foreground, background, URLs, user activities, state restoration. Handled by `UISceneDelegate` and `UIWindowSceneDelegate`, or in SwiftUI by `Scene` types and `scenePhase`.

This split is no longer optional. Apple's technote TN3187 says, and Apple engineers have repeated on the developer forums, that beginning with iOS 27, apps built with the latest SDK must adopt the scene-based life cycle or they fail to launch. Apps built with older SDKs keep running, but the App Store raises the minimum SDK for uploads every year, so every UIKit app that still relies only on the app delegate for its window has to migrate. SwiftUI apps that use the `App` protocol already use scenes.

## How it works under the hood

### From tap to first frame

```mermaid
sequenceDiagram
  participant User as "User"
  participant SB as "SpringBoard and launchd"
  participant Dyld as "dyld"
  participant App as "UIApplicationMain"
  participant Del as "App delegate"
  participant Scene as "Scene delegate"
  User->>SB: "tap icon"
  SB->>Dyld: "spawn process, map executable"
  Dyld->>Dyld: "load dylibs, fixups, ObjC setup, +load, static initialisers"
  Dyld->>App: "call main"
  App->>Del: "willFinishLaunching, didFinishLaunching"
  App->>Del: "configurationForConnecting"
  App->>Scene: "scene willConnectTo"
  App->>Scene: "sceneWillEnterForeground"
  App->>Scene: "sceneDidBecomeActive"
  Scene-->>User: "first frame committed, launch screen removed"
```

1. **Process creation.** SpringBoard asks launchd to spawn the process. The kernel maps the executable, sets up the sandbox and hands control to **dyld**, the dynamic linker.
2. **dyld work (pre-main).** dyld loads every dynamic library and framework the app links, applies **fixups** (rebasing pointers for address space layout randomisation and binding symbols to other images), registers Objective-C classes and categories with the runtime, runs `+load` methods, and runs static initialisers (C++ constructors, `__attribute__((constructor))` functions). Modern dyld caches a precomputed launch plan (a launch closure), so much of the symbol resolution is precomputed after the first launch, but the number of dylibs and the amount of work in `+load` and initialisers still cost time on every cold launch. This is why large apps merge frameworks or link statically.
3. **`main`.** In Swift, `@main` on your `App` struct or `UIApplicationDelegate` class generates `main`, which calls `UIApplicationMain`. It creates the `UIApplication` singleton and your app delegate, sets up the main run loop, and starts delivering lifecycle events.
4. **App delegate launch callbacks.** `application(_:willFinishLaunchingWithOptions:)`, then `application(_:didFinishLaunchingWithOptions:)`. With scenes, the `launchOptions` no longer carry URLs or user activities for the UI; those go to the scene.
5. **Scene connection.** UIKit asks `application(_:configurationForConnecting:options:)` for a configuration (or reads the `UIApplicationSceneManifest` in Info.plist), instantiates the scene delegate, and calls `scene(_:willConnectTo:options:)`. You create the window here. `connectionOptions` carries the URL contexts, user activities, notification response and shortcut item that caused the launch.
6. **Foreground and active.** `sceneWillEnterForeground`, then `sceneDidBecomeActive`. The first frame is committed through Core Animation to the render server, and the system replaces the launch screen with your UI.

> [!NOTE]
> Since iOS 15 the system can **prewarm** an app: it runs part of the launch sequence, then leaves the process waiting. When the user later taps the icon, launch is faster, but the process start time, and possibly anything you timestamp before `UIApplicationMain` (older Apple docs allowed prewarming to run up to that call; current ones say it stops before any app code), may be minutes or hours old. The environment variable `ActivePrewarm` is `1` early in a prewarmed launch; UIKit clears it afterwards, so read it before `UIApplicationMain` runs.

### Cold launch, warm launch and resume

| Kind | Process | What is cached | Cost |
| --- | --- | --- | --- |
| Cold launch | Not running, not recently run | Little: dylibs and data must be paged in from storage | Slowest; what users feel after a reboot or a long time |
| Warm launch | Not running, but recently terminated | Pages of the app and its frameworks are still in the file cache | Faster pre-main, same post-main work |
| Resume | Suspended in memory | Everything | Not a launch: you get `sceneWillEnterForeground` and `sceneDidBecomeActive` only |

The commonly quoted target is a first frame in about 400 ms for a cold launch. Xcode Organizer and MetricKit (`MXAppLaunchMetric`) report launch time from real devices, which is what you should track, not a stopwatch in the simulator.

### App states and scene states

The app has five states: **not running**, **inactive** (in the foreground but not receiving events, for example during a call banner or when Control Center is pulled down), **active**, **background** (running code but not visible) and **suspended** (in memory, no CPU time). With scenes, each scene has its own state (`unattached`, `foregroundInactive`, `foregroundActive`, `background`), and the app's state is derived: it is active if any scene is active, background if all scenes are in the background.

```mermaid
flowchart LR
  NR["Not running"] -- "launch" --> IN["Inactive"]
  IN -- "becomes active" --> AC["Active"]
  AC -- "interruption or leaving" --> IN
  IN -- "moves to background" --> BG["Background"]
  BG -- "returns to foreground" --> IN
  BG -- "no work left" --> SU["Suspended"]
  SU -- "user returns" --> BG
  SU -- "memory pressure, jetsam" --> NR
  BG -- "terminated" --> NR
  NR -- "background launch: push, fetch, location, URL session" --> BG
```

The last edge matters: the system can launch your app **directly into the background** for a silent push, a background task, a location event or a finished background URL session. `didFinishLaunching` runs, but no scene may be connected. Code that assumes a window exists at launch crashes or does pointless work in those launches.

### Which delegate gets what

| Event | App delegate | Scene delegate or SwiftUI |
| --- | --- | --- |
| Process launch, SDK setup | `didFinishLaunchingWithOptions` | `App.init` |
| Remote notification registration and token | `didRegisterForRemoteNotificationsWithDeviceToken` | `@UIApplicationDelegateAdaptor` |
| Background URL session events | `handleEventsForBackgroundURLSession` | adaptor |
| Scene configuration, discarded sessions | `configurationForConnecting`, `didDiscardSceneSessions` | `WindowGroup`, `Window`, `DocumentGroup` |
| Window creation | no (in a scene app) | `scene(_:willConnectTo:options:)` / `WindowGroup` |
| Foreground, active, background | no (in a scene app) | `sceneWillEnterForeground`, `sceneDidBecomeActive`, `sceneWillResignActive`, `sceneDidEnterBackground` / `scenePhase` |
| Custom URL scheme | no (in a scene app) | `scene(_:openURLContexts:)`, `connectionOptions.urlContexts` / `onOpenURL` |
| Universal link, Handoff, Spotlight | no (in a scene app) | `scene(_:continue:)`, `connectionOptions.userActivities` / `onOpenURL` for universal links, `onContinueUserActivity` for the rest |
| Home screen quick action | no (in a scene app) | `windowScene(_:performActionFor:completionHandler:)`, `connectionOptions.shortcutItem` |
| State restoration | legacy coder APIs | `stateRestorationActivity(for:)` / `@SceneStorage` |
| Notification taps | `UNUserNotificationCenterDelegate`, set before launch finishes | same |

> [!TRAP]
> Once your app adopts scenes, `application(_:open:options:)` and `application(_:continue:restorationHandler:)` on the app delegate are **not called** for UI events. URLs arrive at the scene delegate, and on a cold launch they arrive only in `connectionOptions` of `willConnectTo`, not in `openURLContexts`. Forgetting the cold-launch path is the most common deep link bug.

### Termination, jetsam and the watchdog

- **`applicationWillTerminate`** can run only when the app is terminated while its process is running, not when it is suspended. Suspended apps are killed without any callback, which is the common case. Save state when entering the background, not at termination.
- **Jetsam** is the kernel's memory pressure mechanism. When memory runs low, it kills processes by priority: suspended background apps first, then background apps doing work, and as a last resort the foreground app. An app that exceeds its own memory limit, which depends on the device, is also killed, which looks like a crash with no crash log in your crash reporter, only a jetsam event report on the device.
- **The watchdog** kills an app that blocks the main thread for too long during launch, resume, suspension or a background launch. Its crash reports carry the exception code `0x8badf00d`. Synchronous network calls, heavy database migrations and large file reads in `didFinishLaunching` are the usual cause.
- **User swipe-up in the app switcher** terminates the process and discards the scene sessions. A suspended app gets no callback; one that is still running may get `sceneDidDisconnect` and `applicationWillTerminate`, so never depend on either. If the app was not running, you learn about the discarded sessions in `application(_:didDiscardSceneSessions:)` on the next launch. Background work such as background URL sessions and `BGTaskScheduler` tasks is also stopped for an app the user force-quit until they open it again.

> [!SENIOR]
> In production, terminations you never see are the real lifecycle bugs. MetricKit's `MXAppExitMetric` counts foreground and background exits by reason: normal, memory limit, memory pressure, watchdog, CPU resource limit, suspended with locked file, bad access, illegal instruction. A spike in "suspended with locked file" points straight at a shared SQLite database in an App Group being held open while the app suspends.

### State restoration

When the system terminates a suspended app, users still expect to return to where they were. Scene-based apps restore through `NSUserActivity`:

1. In `stateRestorationActivity(for:)`, return an activity describing the scene's state (selected tab, open item ID, scroll anchor).
2. UIKit archives it with the scene session.
3. On the next connection, `session.stateRestorationActivity` holds it in `scene(_:willConnectTo:options:)`, and you rebuild the navigation stack.

In SwiftUI, `@SceneStorage("key")` persists small values per scene automatically, and `NavigationPath` has a `Codable` representation for restoring navigation. Restoration data is discarded when the user force-quits the app, which is intended: force-quit means "start fresh".

## Code examples

### A complete scene delegate that handles cold and warm deep links

```swift
import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let router = AppRouter()

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = router.rootViewController
        self.window = window
        window.makeKeyAndVisible()

        // Restore first, then apply whatever launched us on top of it.
        if let activity = session.stateRestorationActivity {
            router.restore(from: activity)
        }
        // Cold launch: these never arrive in openURLContexts or continue.
        if let url = connectionOptions.urlContexts.first?.url {
            router.handle(url: url)
        } else if let activity = connectionOptions.userActivities.first {
            router.handle(activity: activity)
        } else if let item = connectionOptions.shortcutItem {
            router.handle(shortcut: item.type)
        }
    }

    // Warm: app already running.
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url { router.handle(url: url) }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        router.handle(activity: userActivity)
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        router.persistDrafts()           // the last reliable moment to save
    }

    func stateRestorationActivity(for scene: UIScene) -> NSUserActivity? {
        router.currentActivity()
    }
}

@MainActor
final class AppRouter {
    let rootViewController = UINavigationController(rootViewController: UIViewController())
    func restore(from activity: NSUserActivity) { /* rebuild navigation */ }
    func handle(url: URL) { /* parse into a route and navigate */ }
    func handle(activity: NSUserActivity) {
        if let url = activity.webpageURL { handle(url: url) }
    }
    func handle(shortcut type: String) { }
    func persistDrafts() { }
    func currentActivity() -> NSUserActivity? {
        let activity = NSUserActivity(activityType: "com.example.app.browsing")
        activity.userInfo = ["tab": "orders"]
        return activity
    }
}
```

### An app delegate that does only process-level work

```swift
import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        // Must be set before this method returns, or a notification tap that
        // launched the app is lost.
        UNUserNotificationCenter.current().delegate = NotificationRouter.shared
        BackgroundTasks.registerHandlers()     // BGTaskScheduler must register here
        Analytics.configureDeferred()          // keep launch cheap
        return true
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default", sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }

    func application(_ application: UIApplication,
                     didDiscardSceneSessions sessions: Set<UISceneSession>) {
        // Release per-scene resources, such as drafts keyed by session ID.
    }
}

@MainActor
final class NotificationRouter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationRouter()
}
enum BackgroundTasks { static func registerHandlers() {} }
enum Analytics { static func configureDeferred() {} }
```

### SwiftUI: App, scenes and `scenePhase`

```swift
import SwiftUI

@main
struct ShopApp: App {
    // Reuse the delegate above without @main and without configurationForConnecting:
    // a SceneDelegate that creates its own window would replace the WindowGroup's.
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var appPhase   // aggregate of all scenes
    @State private var store = OrderStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .onOpenURL { url in store.route(to: url) }        // URLs and universal links
        }
        .onChange(of: appPhase) { _, phase in
            switch phase {
            case .background: store.saveDrafts()
            case .active: store.refreshIfStale()
            case .inactive: break      // transient: do not do heavy work here
            @unknown default: break
            }
        }
    }
}

struct RootView: View {
    @Environment(\.scenePhase) private var phase      // this window's phase
    @SceneStorage("selectedTab") private var selectedTab = "home"

    var body: some View {
        TabView(selection: $selectedTab) {
            Text("Home").tag("home")
            Text("Orders").tag("orders")
        }
        .blur(radius: phase == .active ? 0 : 12)   // hide content in the app switcher
    }
}

@MainActor @Observable
final class OrderStore {
    func route(to url: URL) {}
    func saveDrafts() {}
    func refreshIfStale() {}
}
```

Read at the `App` level, `scenePhase` is the aggregate: `.active` if any scene is active, `.background` only when every scene is in the background. Read inside a view, it is that window's own phase.

### Detecting a prewarmed launch when measuring launch time

```swift
import Foundation
import os

@MainActor
enum LaunchTimer {
    private(set) static var isPrewarmed = false
    private static let log = Logger(subsystem: "com.example.app", category: "launch")

    /// Call before UIApplicationMain, from main.swift. UIKit clears the variable
    /// during launch, so a lazy static read at the first frame would miss it.
    static func recordPrewarm() {
        isPrewarmed = ProcessInfo.processInfo.environment["ActivePrewarm"] == "1"
    }

    /// Call from the first view's onAppear or viewDidAppear.
    static func firstFrameShown(processStart: Date) {
        guard !isPrewarmed else {
            log.info("Prewarmed launch, skipping launch metric")
            return
        }
        let ms = Date().timeIntervalSince(processStart) * 1000
        log.info("First frame after \(ms, format: .fixed(precision: 0)) ms")
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`applicationWillTerminate` is where I save data." It is almost never called, because most terminations happen while the app is suspended. Save in `sceneDidEnterBackground` (or on `scenePhase == .background`), and save incrementally as the user works.

> [!TRAP]
> "`didFinishLaunching` means the UI is about to appear." Not in a background launch for a silent push, background task or location event, where no scene connects. Keep UI work in the scene delegate and keep `didFinishLaunching` cheap and UI-free.

> [!WARNING]
> Handling deep links only in `scene(_:openURLContexts:)` or `scene(_:continue:)` breaks cold launches. On a cold launch the URL or activity is in `connectionOptions` and those methods are not called for it.

> [!TRAP]
> "Inactive and background are the same." Inactive is foreground without input: an incoming call banner, Control Center, the app switcher, Face ID prompts. Pausing a game is right; tearing down resources or saving large files on every inactive transition makes the app flicker and wastes battery.

> [!WARNING]
> Under the scene lifecycle, `UIApplication.shared.windows` and `keyWindow` are deprecated and wrong with multiple windows. Get the window from the scene (`view.window?.windowScene`) or from the scene delegate, never from a global.

> [!TRAP]
> "A force-quit is a good way to test termination." It is not the same path. Force-quit discards scene sessions and restoration data and stops background transfers. To test a system termination, background the app and stop it from Xcode, or simulate memory pressure.

## Interview questions

### Q1. Describe the app states and the transitions between them.

Not running: no process. Inactive: in the foreground but not receiving events, which happens briefly during launch and on interruptions like an incoming call banner or Control Center. Active: in the foreground and receiving events. Background: executing code without being visible, for a short time after the user leaves, or longer with a background mode or a background task. Suspended: in memory but given no CPU time; the system moves you there without telling you and can terminate you from there without telling you either. Normal flow: not running, inactive, active; leaving goes active, inactive, background, suspended. The system can also launch the app straight into the background for silent pushes, background tasks, location events or finished background downloads. With scenes, each window has its own foreground or background state, and the app's state is derived from its scenes.

### Q2. What happens before `main` runs, and how do you make it faster?

The kernel creates the process and maps the executable, then dyld loads all linked dynamic libraries, applies fixups (rebasing for address randomisation and binding symbols across images), registers Objective-C classes and categories, runs `+load` methods and static initialisers, and finally calls `main`. To make it faster: link fewer dynamic frameworks (merge them, or link static libraries and use mergeable libraries), remove or defer work in `+load` and static initialisers (use `+initialize` or lazy statics), avoid large global constructors in C++ dependencies, and strip unused code. Then measure with the App Launch template in Instruments and with MetricKit launch metrics on real devices, because prewarming and file caching make local measurements misleading.

### Q3. What is the difference between the app delegate and the scene delegate?

The app delegate handles process-level events: launch, push token registration, background URL session events, scene configuration and discarded sessions. The scene delegate handles everything about one instance of the UI: creating its window, foreground and background transitions, URLs, user activities, quick actions and state restoration. The split exists because since iOS 13 one process can show several windows of the same app on iPad, in Stage Manager, on an external display or in CarPlay, and each window needs its own lifecycle. In a scene-based app, the app delegate's old UI lifecycle methods (`applicationDidBecomeActive`, `application(_:open:options:)`) are not called, which surprises people porting old code.

### Q4. Is adopting the scene-based lifecycle optional?

Not any more. Since iOS 18.4, UIKit logs a warning for apps that have not adopted scenes, and the message in iOS 26 says failure to adopt will become an assert. Apple's technote TN3187 states that in the release after iOS 26, the scene lifecycle is required when building with the latest SDK, otherwise the app does not launch, and Apple has since confirmed this for iOS 27. Only adoption of the scene lifecycle is required, not support for multiple windows. The migration is mechanical for most apps: add a `UIApplicationSceneManifest` to Info.plist or implement `configurationForConnecting`, move window creation to `scene(_:willConnectTo:options:)`, move foreground and background code to the scene delegate, and move URL, user activity and quick action handling, including the cold-launch paths through `connectionOptions`. Then test Split View, Stage Manager and external displays on iPad.

### Q5. Where should a deep link be handled so it works on both cold and warm launch?

Both places, funnelled into one router. On a cold launch, the URL arrives in `connectionOptions.urlContexts` (custom schemes) or `connectionOptions.userActivities` (universal links, Handoff, Spotlight) inside `scene(_:willConnectTo:options:)`. When the app is already running, it arrives in `scene(_:openURLContexts:)` or `scene(_:continue:)`. In SwiftUI, `onOpenURL` and `onContinueUserActivity` cover both cases. The router parses the URL into a typed route and applies it once the UI is ready; if the user must log in first, it stores the route as pending and applies it after login. Unit tests feed URLs to the parser, and a UI test launches the app with a URL to cover the cold path.

### Q6. Why is `applicationWillTerminate` unreliable, and what do you do instead?

It can only be called if the app is terminated while its process is running. Most terminations happen to suspended apps under memory pressure, during an OS update or when the user force-quits, and suspended apps get no callback. Swiping away in the app switcher calls it only if the app has not been suspended yet, so you cannot depend on it there either. So you treat entering the background as the last guaranteed moment: save drafts and state in `sceneDidEnterBackground` or on `scenePhase` changing to `.background`, wrap the save in a background task assertion so it can finish, and better still save incrementally as the user edits so there is little to save at all.

### Q7. What is jetsam, and how do you detect jetsam terminations in production?

Jetsam is the kernel mechanism that terminates processes when memory is low. Each process has a priority band; suspended background apps are killed first, then background apps doing work, and the foreground app last. Separately, each process has its own memory limit, much lower for extensions, and exceeding it gets the process killed even when the device has free memory. A jetsam kill is a `SIGKILL`, so crash reporters that install signal handlers see nothing; the device keeps a jetsam event report instead. In production you detect it with MetricKit's `MXAppExitMetric`, which counts foreground and background exits caused by the memory limit and memory pressure, and indirectly by noticing sessions that end without a crash or a background transition. To reduce it: lower peak memory (downsample images, cap caches with `NSCache`, release resources in the background), and respond to memory warnings.

### Q8. What does the watchdog do and what is `0x8badf00d`?

The watchdog terminates an app that does not respond in time during lifecycle transitions: launch, resume, entering the background, or handling a background launch. If the main thread is blocked for too long, for example by synchronous networking, a large database migration or decoding a big file in `didFinishLaunching`, the system kills the app and the crash report shows exception code `0x8badf00d` ("ate bad food"). The fix is never to block the main thread during these transitions: move work to a background task or actor, show the UI first with a placeholder, perform migrations lazily or in stages, and measure launch on the slowest supported device. The watchdog is disabled under the debugger, so these bugs often appear only in TestFlight or production.

### Q9. How does `scenePhase` work in SwiftUI, and why can two reads disagree?

`scenePhase` is an environment value with three cases: `.active`, `.inactive` and `.background`. Its meaning depends on where you read it. Inside a view, it reflects that view's scene. In the `App` body, it is an aggregate: active if any scene is active, inactive if any is inactive and none active, and background only when all scenes are in the background. On an iPad with two windows, one window can be active while another is inactive, so a view-level read and an app-level read disagree. Use the app-level value for app-wide work like saving or pausing sync, and the view-level value for per-window behaviour like blurring content in the app switcher. Process-level events that are not scene phases, such as the push token, still need `@UIApplicationDelegateAdaptor`.

### Q10. What should and should not happen in `didFinishLaunching`?

It should register things that must exist before launch completes: the `UNUserNotificationCenter` delegate (so a notification tap that launched the app is delivered), `BGTaskScheduler` handlers (required before launch finishes), and the minimum configuration of crash reporting. It should not create UI in a scene-based app, perform network calls, run database migrations synchronously, initialise every SDK eagerly, or read large files. Each of those either delays the first frame or risks a watchdog kill. I defer analytics and optional SDKs until after the first frame or to a low-priority task, and keep a launch budget enforced by a performance test in CI so regressions are caught before release.

### Q11. Explain cold launch, warm launch and resume, and how you measure each.

A cold launch starts a process whose code and data are not in memory, so pages are read from storage: it is the slowest and is what users see after a reboot. A warm launch starts a new process for an app that ran recently, so many pages are still in the file cache; pre-main is faster, post-main is the same. A resume brings a suspended process back to the foreground and is not a launch at all, only scene foreground callbacks. Measure launches with the App Launch instrument, with `XCTApplicationLaunchMetric` in a performance test, and in the field with MetricKit's launch histograms and Xcode Organizer. Prewarming means the time from process creation to first frame is not a valid metric on its own; measure from the app delegate's launch callbacks or exclude prewarmed launches. Resume time is measured separately, for example with MetricKit's resume metrics.

### Q12. How do you implement state restoration in a scene-based app?

Each scene saves a description of its UI state as an `NSUserActivity` returned from `stateRestorationActivity(for:)`: the selected tab, the identifier of the open item, a draft ID. UIKit stores it with the scene session. When the scene reconnects after a system termination, `session.stateRestorationActivity` contains it, and in `scene(_:willConnectTo:options:)` you rebuild the navigation stack from identifiers, re-fetching the data rather than archiving it. In SwiftUI, `@SceneStorage` handles small values per scene and a `Codable` `NavigationPath` restores navigation. Two rules: store identifiers, not data, and treat restoration as best-effort, because a deleted item or a force-quit means there is nothing to restore.

### Q13. What happens when the app is launched by tapping a notification?

If the app is not running, the system launches it, calls `didFinishLaunching`, connects a scene, and then calls the `UNUserNotificationCenterDelegate` method `userNotificationCenter(_:didReceive:withCompletionHandler:)` (or its async form) with the response. For that to work, the delegate must be assigned before `didFinishLaunching` returns. The scene's `connectionOptions.notificationResponse` also carries the response. If the app is running or suspended, the same delegate method is called after the app comes to the foreground. The handler should translate the payload into the same route type the deep link router uses, so notification taps, universal links and widgets share one navigation path, and it should defer navigation until the UI is ready on a cold start.

### Q14. How would you support multiple windows on iPad, and what breaks?

Set `UIApplicationSupportsMultipleScenes` to true and make the UI scene-scoped. Each scene gets its own window, navigation state and view models, created in `willConnectTo`. Shared data moves to an app-level model that all scenes observe. New windows are opened with `UIApplication.shared.activateSceneSession(for:errorHandler:)` and a `UISceneSessionActivationRequest` carrying an `NSUserActivity`, or in SwiftUI with `openWindow`. What breaks: singletons that hold UI state ("the current screen"), code that reads `UIApplication.shared.keyWindow` or `windows.first`, notifications that every window handles and duplicates, and assumptions that the app goes to the background when one window does. Each scene also needs its own state restoration activity.

### Q15. A user reports that the app "forgets" where they were. How do you investigate?

First separate the cases: the app was terminated by the system while suspended (expected to restore), the user force-quit it (restoration is discarded by design), or the app crashed or was killed by jetsam or the watchdog (restoration may not have been saved). MetricKit exit metrics tell me how often each happens in the field; a high memory-pressure exit rate means users lose state often, which turns a restoration bug into a memory problem. Then I check the implementation: is `stateRestorationActivity(for:)` returning current state, is it saved before suspension, and does restoration handle a missing item. I would also reduce the need for restoration: lower memory so the app is killed less often, and save drafts continuously so nothing depends on the restoration path.

> [!SENIOR]
> Lifecycle work is where small apps and large apps differ most. In a large app, launch is owned like a product feature: a launch time budget per release, an allow-list of what may run before the first frame, MetricKit dashboards for launch and exits, and a review gate for any code added to `didFinishLaunching`.

## Recap

- Launch: process creation, dyld (dylibs, fixups, ObjC setup, `+load`, static initialisers), `main`, `UIApplicationMain`, app delegate launch callbacks, scene connection, foreground, active, first frame.
- App states: not running, inactive, active, background, suspended. Apps can be launched directly into the background without a scene.
- The app delegate handles the process; the scene delegate or SwiftUI `Scene` handles each window. Apps built with the iOS 27 SDK must adopt the scene lifecycle or they do not launch.
- Deep links, user activities and quick actions arrive in `connectionOptions` on cold launch and in `openURLContexts` or `continue` when running. Handle both through one router.
- `applicationWillTerminate` rarely runs. Save on entering the background and incrementally.
- Jetsam kills for memory, the watchdog kills for an unresponsive main thread (`0x8badf00d`); MetricKit exit metrics make both visible.
- `scenePhase` is per window inside views and aggregated at the `App` level.
- State restoration stores identifiers in an `NSUserActivity` or `@SceneStorage`, and is discarded on force-quit.
- Prewarming means process start time is not launch time. Measure first frame on real devices.
