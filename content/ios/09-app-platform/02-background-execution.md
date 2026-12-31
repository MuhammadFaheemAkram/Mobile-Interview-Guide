---
title: Background Execution
summary: What suspension means, background modes, finishing work with background task assertions, BGTaskScheduler, continued processing on iOS 26, background URL sessions, silent push, location, and why background work does not run when you expect.
level: advanced
tags: [background, bgtaskscheduler, urlsession, silent-push, location, live-activities, lifecycle]
checked: 2026-12-23
---

## Overview

iOS does not give apps a general right to run in the background. When the user leaves your app, you get a few seconds, then the process is **suspended**: still in memory, but frozen. Everything you want to do later must go through a specific, system-scheduled mechanism, each with its own budget and rules.

That is why interviewers like this topic. A candidate who says "I'll run a timer in the background to sync every 5 minutes" has never shipped background work on iOS. A senior candidate can list the mechanisms, say which one fits which job, explain the time limits and heuristics, and explain how to test something the system schedules whenever it likes.

The mechanisms, from shortest to longest lived:

| Need | Mechanism |
| --- | --- |
| Finish what the user just started (save, upload a small file) | `beginBackgroundTask(withName:expirationHandler:)` |
| Keep content fresh occasionally | `BGAppRefreshTask` |
| Heavy maintenance when the device is idle (index, clean up, train a model) | `BGProcessingTask` |
| A long job the user explicitly started, with visible progress (iOS 26+) | `BGContinuedProcessingTask` |
| Large uploads and downloads that must finish even if the app dies | Background `URLSession` |
| Server tells the app new data exists | Background (silent) push |
| Continuous audio, navigation, calls | Background modes: audio, location, VoIP with CallKit |
| Show live progress on the Lock Screen without running | Live Activities, updated by push |

## How it works under the hood

### What suspension means

A suspended app keeps its memory but gets no CPU time: threads are frozen mid-instruction, timers do not fire, `DispatchQueue.asyncAfter` blocks do not run, run loops do not turn. Network sockets may be reclaimed by the system. A suspended app can be terminated at any moment without a callback, usually by jetsam when memory is needed. When the user returns, threads resume where they stopped, which is why code after a suspension sometimes sees timeouts on connections that silently died.

The decision of when your background work runs is made by system daemons, not by your app. `BGTaskScheduler` requests go to the **Duet Activity Scheduler** (`dasd`), which weighs your request against battery level, charging state, thermal state, network conditions, Low Power Mode, the Background App Refresh setting, and, above all, how often the user opens your app and at what times of day. Background URL sessions are executed by a separate daemon (`nsurlsessiond`) that keeps transferring while your process is suspended or terminated.

```mermaid
flowchart TD
  A["App submits BGTaskRequest"] --> B["dasd: Duet Activity Scheduler"]
  B --> C{"Conditions met? battery, network, usage pattern, setting, Low Power Mode"}
  C -- "No" --> B
  C -- "Yes" --> D["System launches or resumes app in background"]
  D --> E["Registered launch handler runs"]
  E --> F["setTaskCompleted or expiration handler"]
  F --> G["App suspended again"]
  H["App starts background URLSession task"] --> I["nsurlsessiond transfers data"]
  I --> J["Transfer done: app relaunched in background"]
  J --> K["handleEventsForBackgroundURLSession"]
```

### Finishing work: background task assertions

`UIApplication.beginBackgroundTask(withName:expirationHandler:)` tells the system "I am in the middle of something, please do not suspend me yet". It returns an identifier you must pass to `endBackgroundTask(_:)` when the work is done. The extra time is limited and undocumented as a fixed number; in current iOS versions it is in the region of 30 seconds after the app enters the background, and `backgroundTimeRemaining` tells you what is left. Shortly before time runs out, the system calls the expiration handler, where you must stop work and end the task. If you do not end it, the system terminates the app, and repeated offenders get a crash report about background task assertions held too long.

Use it for short, user-initiated completion: saving a document, finishing a small upload, committing a database transaction. You can begin it in the foreground before starting work that must not be interrupted halfway, which is often the right place.

### Background modes

`UIBackgroundModes` in Info.plist (the Background Modes capability in Xcode) declares which long-running kinds of background work the app performs. App Review checks that you actually need them.

| Mode | What it allows | Note |
| --- | --- | --- |
| `audio` | Keep running while playing or recording audio | Needs an active `AVAudioSession` in a playback or record category |
| `location` | Receive location updates in the background | Shows a location indicator; needs the right authorisation |
| `voip` | Receive PushKit VoIP pushes | Every VoIP push must be reported to CallKit as an incoming call, unless its metadata says otherwise (`mustReport` is `false`, iOS 26.4+) |
| `remote-notification` | Be woken by background (silent) pushes | Delivery is throttled |
| `fetch` | Run `BGAppRefreshTask` | The old `setMinimumBackgroundFetchInterval` API is deprecated |
| `processing` | Run `BGProcessingTask` | |
| `bluetooth-central`, `bluetooth-peripheral`, `external-accessory` | Accessory communication | |

### BGTaskScheduler

Introduced in iOS 13, `BGTaskScheduler` replaced background fetch with two request types, and iOS 26 added a third:

| Type | Runs when | Runtime | Typical use |
| --- | --- | --- | --- |
| `BGAppRefreshTask` | The system predicts the user will open the app soon | Short, around 30 seconds | Fetch a feed, update a widget's data |
| `BGProcessingTask` | The device is idle, often at night and charging | Minutes; can require external power and network | Database cleanup, ML model updates, large index builds |
| `BGContinuedProcessingTask` (iOS 26+) | Immediately, started by a user action in the foreground | As long as it makes progress and resources allow | Export a video, process a batch of photos |

The rules for refresh and processing tasks:

- List each identifier in `BGTaskSchedulerPermittedIdentifiers` in Info.plist and enable the matching background mode (`fetch` or `processing`).
- **Register every handler before the app finishes launching** (in `didFinishLaunching` or the SwiftUI `App` initialiser), and only once: a second registration of the same identifier kills the app. A launch handler registered later is not found when the system launches the app to run the task.
- `submit(_:)` a request with an `earliestBeginDate`. That date is a lower bound, never a schedule. Submitting again with the same identifier replaces the pending request. iOS 27 deprecates `submit(_:)` in favour of `submitTaskRequest(_:)`, which has `async` and completion-handler forms.
- Requests are one-shot. To keep refreshing, submit the next request inside the handler.
- Set an `expirationHandler` that cancels your work, and always call `setTaskCompleted(success:)`. Not completing tasks makes the scheduler give you fewer opportunities.

SwiftUI wraps this with the `.backgroundTask(.appRefresh("identifier")) { await ... }` scene modifier (iOS 16+), where the closure's task is cancelled on expiration.

### BGContinuedProcessingTask (iOS 26)

Continued processing covers a gap that was always awkward on iOS: work the user explicitly starts, that takes minutes, and that should keep going if they switch apps. Examples are exporting a video, applying filters to a batch of photos, or uploading a large project.

- The task **starts in the foreground**, in response to a user action such as tapping Export. You cannot schedule it for later.
- You create a `BGContinuedProcessingTaskRequest(identifier:title:subtitle:)` whose identifier is prefixed with your bundle ID and unique for the job. Info.plist's permitted identifiers can use a wildcard such as `com.example.app.export.*`, so each job gets its own identifier. Register a handler for that exact identifier just before submitting; a wildcard handler is not supported.
- The system shows the task's title, subtitle and progress in a system Live Activity, where the user can cancel it.
- You **must report progress** through the task's `progress` property (`ProgressReporting`). Under resource pressure the system terminates tasks that show little or no progress first.
- `strategy` is `.queue` by default (start as soon as possible if the system is busy) or `.fail` (fail immediately if it cannot start now).
- On supported devices, setting `requiredResources = .gpu` allows background GPU use; it needs the background GPU entitlement and a check of `BGTaskScheduler.supportedResources`.
- If the user cancels from the system UI, the expiration handler runs. If the user closes the app in the app switcher, running tasks are cancelled without the app being told.

### Background URLSession

A session created with `URLSessionConfiguration.background(withIdentifier:)` hands transfers to `nsurlsessiond`, which performs them out of process. The transfer continues while your app is suspended and even after the system terminates it. When transfers finish, the system relaunches or resumes your app in the background and calls `application(_:handleEventsForBackgroundURLSession:completionHandler:)`. You recreate the session with the same identifier, receive the delegate callbacks, and call the stored completion handler from `urlSessionDidFinishEvents(forBackgroundURLSession:)`.

Constraints worth knowing: only upload and download tasks (no data tasks once the app is suspended); uploads must come from a file; completion-handler and `async` convenience methods are not supported, so you use a delegate; `isDiscretionary` lets the system wait for Wi-Fi and power; the system may retry and resume transfers itself. If the user force-quits the app, its background transfers are cancelled.

### Background (silent) push

A push with `"content-available": 1`, no alert, `apns-push-type: background` and `apns-priority: 5` wakes the app in the background and calls `application(_:didReceiveRemoteNotification:fetchCompletionHandler:)`. You have about 30 seconds and must call the completion handler. Silent pushes are explicitly low priority: the system may delay or coalesce them, limits how many it delivers (Apple's guidance is to not send more than two or three per hour), and does not deliver them to an app the user has force-quit. They are a hint to fetch, never a reliable delivery channel.

### Location in the background

- **Continuous updates**: the `location` background mode plus either `allowsBackgroundLocationUpdates = true` on a `CLLocationManager`, or on iOS 17+ the async `CLLocationUpdate.liveUpdates()` sequence together with a `CLBackgroundActivitySession` created while the app is in the foreground. The user sees a location indicator.
- **Low-power triggers**: significant-change monitoring, visit monitoring and region (geofence) monitoring, or `CLMonitor` on iOS 17+. These can relaunch a terminated app in the background when the event happens.
- **Authorisation**: "When In Use" plus a background activity session covers navigation-style apps; "Always" is needed for region monitoring and relaunch. On iOS 18+, `CLServiceSession` declares what authorisation a feature needs.

### Live Activities, briefly

A Live Activity (ActivityKit) shows real-time state on the Lock Screen and in the Dynamic Island. It does **not** keep your app running. The UI is rendered by the system from your widget extension, and you update it from the app while it is running or, more usefully, with ActivityKit push notifications from your server. An activity can be active for up to 8 hours and stays on the Lock Screen for up to 4 more hours after it ends. For long-running jobs on iOS 26, `BGContinuedProcessingTask` gives you a system-provided progress Live Activity without writing one.

## Code examples

### A safe background task wrapper

```swift
import UIKit

/// Runs async work with extra background time. Ends the assertion exactly once,
/// whether the work finishes or the system expires it.
@MainActor
func withBackgroundTime<T: Sendable>(
    named name: String,
    _ work: @escaping @Sendable () async throws -> T
) async throws -> T {
    let task = Task { try await work() }
    let assertion = BackgroundAssertion()
    assertion.id = UIApplication.shared.beginBackgroundTask(withName: name) {
        // Expiration: called on the main thread shortly before time runs out.
        task.cancel()
        assertion.end()      // end now, even if the work ignores cancellation
    }
    defer { assertion.end() }
    return try await withTaskCancellationHandler {
        try await task.value
    } onCancel: {
        task.cancel()        // the caller was cancelled: pass it on
    }
}

/// Ends the assertion exactly once, from whichever path gets there first.
@MainActor
private final class BackgroundAssertion {
    var id: UIBackgroundTaskIdentifier = .invalid
    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}

// Usage, for example when the scene enters the background:
// try await withBackgroundTime(named: "save-draft") { try await drafts.flush() }
```

The work runs in its own task so the expiration handler can cancel it. The small main-actor box makes ending idempotent: the expiration handler ends the assertion at once, and `defer` ends it on the normal path, whichever comes first. The work should still honour cancellation, or it keeps running after the assertion has ended and may be frozen mid-way by suspension.

### Registering and scheduling an app refresh task

```swift
import BackgroundTasks
import Foundation

enum FeedRefresh {
    static let identifier = "com.example.app.feed-refresh"   // also in Info.plist

    /// Call from didFinishLaunching, before launch completes.
    static func register(store: FeedStore) {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            handle(task, store: store)
        }
    }

    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 30 * 60)   // a lower bound
        do {
            // iOS 27 replacement: try await submitTaskRequest(request)
            try BGTaskScheduler.shared.submit(request)
        } catch {
            // e.g. Background App Refresh disabled, or too many pending requests.
            print("Could not schedule refresh: \(error)")
        }
    }

    private static func handle(_ task: BGAppRefreshTask, store: FeedStore) {
        schedule()                                   // chain the next one first
        let handle = TaskHandle(task: task)
        let work = Task {
            do {
                try await store.refresh()
                handle.task.setTaskCompleted(success: true)
            } catch {
                handle.task.setTaskCompleted(success: false)
            }
        }
        task.expirationHandler = { work.cancel() }   // cancellation ends with success: false
    }
}

/// BGTask is not Sendable. This wrapper is the one reviewed exception:
/// the task is only used to report completion, which is safe from any thread.
private struct TaskHandle: @unchecked Sendable {
    let task: BGAppRefreshTask
}

final class FeedStore: Sendable {
    func refresh() async throws { /* fetch, save, reload widget timelines */ }
}
```

> [!NOTE]
> `BGTask` is not `Sendable`, so Swift 6 rejects capturing it directly in a `Task`. Keep the exception in one small, reviewed wrapper like `TaskHandle`, or use the SwiftUI `.backgroundTask(.appRefresh(...))` modifier, which gives you an `async` closure and handles completion for you. The launch handler runs on a background queue (`using: nil`), so if this code is main-actor isolated (for example through MainActor default isolation), mark the closure `@Sendable` and the code it calls `nonisolated`, or it traps at runtime.

### Continued processing for a user-initiated export (iOS 26+)

```swift
import BackgroundTasks
import Foundation
import Synchronization

/// Set by the expiration handler on any thread, read by the export loop.
final class CancellationFlag: Sendable {
    private let value = Atomic<Bool>(false)
    func cancel() { value.store(true, ordering: .relaxed) }
    var isCancelled: Bool { value.load(ordering: .relaxed) }
}

@MainActor
final class ExportController {
    private let prefix = "com.example.app.export."   // Info.plist: com.example.app.export.*

    func userTappedExport(projectID: String, frames: Int) {
        // Unique per run: registering the same identifier twice kills the app.
        let identifier = "\(prefix)\(projectID)-\(UUID().uuidString)"
        // @Sendable: the handler runs on a background queue, not on the main actor.
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { @Sendable task in
            guard let task = task as? BGContinuedProcessingTask else { return }
            Self.run(task, frames: frames)
        }

        let request = BGContinuedProcessingTaskRequest(
            identifier: identifier,
            title: "Exporting video",
            subtitle: "Preparing"
        )
        request.strategy = .fail                     // do not queue a user action for later
        if BGTaskScheduler.supportedResources.contains(.gpu) {
            request.requiredResources = .gpu         // needs the background GPU entitlement
        }
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            // Fall back to a foreground export with an in-app progress view.
        }
    }

    nonisolated private static func run(_ task: BGContinuedProcessingTask, frames: Int) {
        let flag = CancellationFlag()
        task.expirationHandler = { flag.cancel() }   // user cancelled or system expired
        task.progress.totalUnitCount = Int64(frames)

        for frame in 0..<frames where !flag.isCancelled {
            renderFrame(frame)
            task.progress.completedUnitCount = Int64(frame + 1)   // report progress often
            if frame.isMultiple(of: 30) {
                task.updateTitle(task.title, subtitle: "Frame \(frame + 1) of \(frames)")
            }
        }
        task.setTaskCompleted(success: !flag.isCancelled)
    }

    nonisolated private static func renderFrame(_ index: Int) { /* encode one frame */ }
}
```

The handler is registered just before submitting, with the job's unique identifier. Progress drives both the system UI and the system's decision about which tasks to terminate under pressure. The cancellation flag is an `Atomic` (iOS 18+, `Synchronization` module) because the expiration handler can run on a different thread from the export loop.

### A background download manager

```swift
import Foundation
import UIKit

final class BackgroundDownloads: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    // @unchecked: the only mutable state, the lazy session and the stored
    // completion, is main-actor isolated.
    static let shared = BackgroundDownloads()
    static let identifier = "com.example.app.downloads"

    @MainActor private var systemCompletion: (() -> Void)?
    @MainActor private lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        config.isDiscretionary = false
        config.sessionSendsLaunchEvents = true
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        return URLSession(configuration: config, delegate: self, delegateQueue: queue)
    }()

    @MainActor
    func download(_ url: URL) {
        session.downloadTask(with: url).resume()
    }

    /// From the app delegate's handleEventsForBackgroundURLSession (main thread).
    @MainActor
    func reconnect(completion: @escaping () -> Void) {
        systemCompletion = completion
        _ = session                              // touching `session` recreates it
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        // Move the file now: `location` is deleted when this method returns.
        let destination = URL.documentsDirectory.appending(path: downloadTask.response?.suggestedFilename ?? UUID().uuidString)
        try? FileManager.default.removeItem(at: destination)   // moveItem fails if a file exists
        try? FileManager.default.moveItem(at: location, to: destination)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        Task { @MainActor in
            let completion = self.systemCompletion
            self.systemCompletion = nil
            completion?()                        // tells the system to snapshot and suspend
        }
    }
}

// In the app delegate:
// func application(_ application: UIApplication,
//                  handleEventsForBackgroundURLSession identifier: String,
//                  completionHandler: @escaping () -> Void) {
//     BackgroundDownloads.shared.reconnect(completion: completionHandler)
// }
```

### Testing background tasks in the debugger

Run on a real device, because the Simulator does not schedule background tasks. Pause the app in Xcode after it has submitted a request, then run these in the LLDB console (they are documented by Apple for development and only work under the debugger):

```bash
# Launch the registered handler for a pending request.
e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"com.example.app.feed-refresh"]

# While the handler runs, pause again and simulate expiration.
e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateExpirationForTaskWithIdentifier:@"com.example.app.feed-refresh"]
```

For background URL sessions, start a large download on a device, background the app, and stop it from Xcode's stop button (a system-style termination, not a force-quit); the transfer continues and the app is relaunched when it finishes. For silent pushes, send a real push through the sandbox environment or the Push Notifications Console and watch the device log for the app's handler.

## Pitfalls and interview traps

> [!TRAP]
> "I'll use a `Timer` to sync every few minutes in the background." Timers do not fire in a suspended app. There is no general periodic background execution on iOS. Use `BGAppRefreshTask` and accept that the system decides when.

> [!TRAP]
> "`earliestBeginDate` schedules the task at that time." It is only the earliest allowed time. The task may run hours later, or not at all if the user rarely opens the app, has Background App Refresh off, is in Low Power Mode, or force-quit the app.

> [!WARNING]
> Registering `BGTaskScheduler` handlers lazily, for example in a view controller, means the system launches your app for the task, finds no handler and the task is lost (or the app crashes with an assertion about an unregistered identifier). Register all handlers before launch finishes.

> [!TRAP]
> "Silent push is a reliable way to sync." It is throttled, coalesced, delayed by the system, and not delivered to force-quit apps. Treat it as a hint. Your app must still sync on launch and foreground.

> [!WARNING]
> Not calling `endBackgroundTask` or `setTaskCompleted(success:)` on every path, including errors and expiration, gets the app terminated and makes the scheduler give it fewer chances in future. Use `defer` or a single exit path.

> [!TRAP]
> "Background URLSession works with `async` `data(for:)`." It does not; background sessions need upload or download tasks with a delegate, and uploads must come from a file.

> [!WARNING]
> Holding a file lock on a SQLite database in an App Group container when the app suspends gets it killed (the `0xdead10cc` termination). Finish or cancel database work inside a background task assertion before suspension.

## Interview questions

### Q1. What happens to your app when the user goes to the home screen?

The scene moves to inactive, then to the background, and the app gets `sceneDidEnterBackground` (or a `scenePhase` change). After that it has a short time to finish; if it has not requested more time with a background task assertion and has no active background mode, the system suspends it. Suspended means the process stays in memory but receives no CPU time: threads, timers and run loops are frozen. The system can then terminate the suspended app at any time without a callback, typically to reclaim memory. When the user returns, a still-suspended app resumes exactly where it was; a terminated one cold launches and should restore state.

### Q2. How does `beginBackgroundTask` work, and how long do you get?

It asks the system to delay suspension while you finish something. It returns an identifier, and you must call `endBackgroundTask` with it when done, from every code path. The amount of time is not a documented constant; in current iOS versions it is roughly 30 seconds after entering the background, and `backgroundTimeRemaining` reports what is left. Before time runs out, the expiration handler runs, and there you must cancel the work and end the task, or the app is terminated. It is meant for finishing user-initiated work, not for starting new long jobs. I often begin it in the foreground right before a critical write, so the write cannot be cut in half if the user leaves at that moment.

### Q3. Compare `BGAppRefreshTask` and `BGProcessingTask`.

Both are scheduled by the system through `BGTaskScheduler` and both need registration before launch completes, a permitted identifier in Info.plist and a background mode. A refresh task is short (around 30 seconds) and runs when the system predicts the user will open the app soon, so it suits fetching fresh content or updating widget data. A processing task can run for minutes, typically when the device is idle and often charging, can require network connectivity and external power, and suits maintenance: database compaction, re-indexing, downloading ML models, uploading analytics batches. Neither runs at a time you choose; `earliestBeginDate` is only a lower bound. Both need an expiration handler and `setTaskCompleted(success:)`.

### Q4. What is `BGContinuedProcessingTask` and when would you use it?

It is a task type added in iOS 26 for long work the user explicitly starts in the foreground, such as exporting a video or processing a batch of photos, which should keep running if they leave the app. You submit a `BGContinuedProcessingTaskRequest` with a bundle-prefixed unique identifier, a title and a subtitle; the system shows the progress in a Live Activity where the user can cancel. You must report progress through the task's `Progress`, because the system terminates tasks with little progress first under resource pressure. You can choose to queue or fail if it cannot start immediately, and request background GPU access on supported devices with an entitlement. It is not for scheduled or maintenance work: that is what refresh and processing tasks are for.

### Q5. How do background URL sessions work, and what are their constraints?

A background session hands transfers to a system daemon, so uploads and downloads continue while the app is suspended or even terminated by the system. When the transfers finish, the system launches the app in the background and calls `handleEventsForBackgroundURLSession` with the session identifier and a completion handler. You recreate the session with the same identifier and the same delegate, process the delegate events (move downloaded files immediately, since the temporary file is deleted), and call the stored completion handler in `urlSessionDidFinishEvents(forBackgroundURLSession:)`. Constraints: only upload and download tasks, uploads from files, delegate-based API with no completion handlers or `async` methods, transfers cancelled if the user force-quits, and the system may defer discretionary transfers to Wi-Fi and power.

### Q6. What are silent pushes good for, and what are their limits?

A silent push is a background notification with `content-available: 1`, no alert, push type `background` and priority 5. It wakes or launches the app in the background to fetch new data, with about 30 seconds to run and a completion handler to call. Limits: the system treats them as low priority, may delay or coalesce them, caps how many it delivers per hour (Apple suggests no more than two or three), and does not deliver them to an app the user force-quit. So they are good for "there is something new, prefetch it so the next launch is instant", and bad for anything that must arrive, such as security revocation or chat messages that the user expects to see. For user-visible messages, send an alert push and use a Notification Service Extension for processing.

### Q7. Which background modes exist, and how does App Review treat them?

The main ones are audio (playing or recording), location (continuous updates), voip (PushKit pushes for calls), remote-notification (silent pushes), fetch and processing (BGTaskScheduler), and the Bluetooth and external accessory modes. Each is declared in `UIBackgroundModes`. App Review rejects apps that declare a mode they do not use for its intended purpose, for example playing silent audio to stay alive or using location to keep a sync loop running. Since iOS 13, a VoIP push must be reported to CallKit as an incoming call immediately, otherwise the system terminates the app and eventually stops delivering VoIP pushes to it, which ended the old trick of using VoIP pushes as a general wake-up channel. iOS 26.4 added one exception: the new PushKit delegate method passes metadata whose `mustReport` property says whether this push has to be reported.

### Q8. How do you track location in the background with modern APIs?

On iOS 17+, iterate `CLLocationUpdate.liveUpdates()` for an async sequence of updates, and create a `CLBackgroundActivitySession` while the app is in the foreground so updates continue in the background; the user sees the location indicator, and "When In Use" authorisation is enough. Add the `location` background mode. For low-power triggers, use region monitoring through `CLMonitor`, significant-change or visit monitoring, which can relaunch a terminated app when the event occurs but require "Always" authorisation. On iOS 18+, `CLServiceSession` declares the authorisation a feature needs. Battery is the real constraint: choose the coarsest accuracy and the least frequent mechanism that meets the product need, and stop updates as soon as the feature ends.

### Q9. Why do background tasks not run when you expect?

Because the scheduler, not your app, decides. The common causes: the user rarely opens the app, so the system predicts no need to refresh it; Background App Refresh is off globally or for the app; Low Power Mode is on; the device is hot or the battery is low; the user force-quit the app, which stops refresh tasks and silent pushes until the next manual launch (processing tasks may still run, which Apple does not document); the handler was registered too late; the app never calls `setTaskCompleted` or overruns its time and is given fewer opportunities; or the app submits the request again on every launch, which replaces the pending one and pushes its earliest date back. On a development device, the debugger simulation command proves the handler works, and the device log for the scheduler daemon shows the scheduling decisions.

### Q10. How do you test background execution?

At three levels. Unit-test the work itself as a plain async function with injected dependencies, independent of how it is triggered. Integration-test the handler with the LLDB commands Apple documents for simulating the launch and expiration of a `BGTaskScheduler` task while paused in the debugger. Test system behaviour on real devices: background a large download and stop the app from Xcode to confirm relaunch, send silent pushes through the sandbox APNs environment or the Push Notifications Console, and log handler runs with `Logger` so they show up in Console. In the field, record when refresh tasks actually ran and how long they took in analytics, because the distribution in production is the only honest picture of how often the system grants your app time.

### Q11. What is the `0xdead10cc` termination?

It is the exception code for an app terminated because it held a file lock in a shared container, typically on a SQLite database in an App Group, at the moment it was suspended. The system kills it to prevent a deadlock with other processes such as extensions that use the same file. The fix is to make sure database transactions finish before suspension: wrap writes started near backgrounding in a background task assertion, close or checkpoint the database on entering the background, and avoid long write transactions. Core Data and SwiftData stores in App Group containers shared with widgets are the usual source.

### Q12. Do Live Activities run your code in the background?

No. A Live Activity is rendered by the system from SwiftUI views in your widget extension, using the content state you provide. Your app updates it while it is running, or your server updates it with ActivityKit push notifications using the activity's push token, which is the reliable path when the app is suspended. An activity can be active for up to 8 hours and remains on the Lock Screen for up to 4 more after ending. Updates are budgeted by priority, so frequent high-priority updates need the frequent-updates Info.plist key and still may be throttled. For long user-initiated work on iOS 26, the system's continued processing UI is a simpler alternative to building your own activity.

### Q13. A user says the app's data is stale every morning. How do you design the refresh?

First accept that background refresh is opportunistic and design for "fast on open", not "always fresh". On launch and on each foreground transition, show cached data immediately and refresh in parallel. Schedule a `BGAppRefreshTask` with an `earliestBeginDate` that fits the user's pattern, and re-submit it from each run; the system learns when the user opens the app and tends to run refreshes shortly before. If freshness really matters at a known time, the server can send a silent push before then, accepting that it may be throttled, or an alert push if the content is user-facing. For heavier preparation, a `BGProcessingTask` overnight while charging can prefetch large content. Measure in production how old the data is at the first screen render, and set a goal for that number.

### Q14. How would you design a reliable upload of user-generated media?

Write the media to a file in the app's container first, so it survives termination, and record an upload job in a persistent queue. Start uploads with a background `URLSession` upload task from the file, so the transfer continues when the app is suspended or terminated. Use resumable or chunked uploads on the server side for large files, with an idempotency key per job so retries never create duplicates. Process completion in the delegate, update the persistent queue, and notify the UI. If the user explicitly started a long processing step before the upload, such as transcoding, use `BGContinuedProcessingTask` on iOS 26 with honest progress. On every launch, reconcile the queue with the session's existing tasks with `getAllTasks`, so nothing is lost or uploaded twice.

### Q15. As a lead, how do you keep background work from draining battery and hurting app ratings?

I treat background execution as a budget with an owner. Every background job is listed with its trigger, expected frequency, runtime and data use, and new jobs go through review. We prefer the cheapest mechanism: work on foreground first, then refresh tasks, then processing tasks while charging, and push-driven updates instead of polling. Location uses the coarsest accuracy and stops as soon as the feature is done. We measure with MetricKit (CPU time, disk writes, cellular data, background exits by reason) and Xcode Organizer's energy reports, and alert on regressions per release. Users see battery usage per app in Settings, so excessive background activity turns directly into uninstalls and one-star reviews.

> [!SENIOR]
> The senior framing is that iOS background execution is a negotiation with the system. You state your intent with the most specific API, you prove good behaviour (short runs, completion on time, honest progress), and the system rewards you with more opportunities. Apps that fight the system with fake audio or abused modes lose that trust in App Review and with users.

## Problem solving

### Problem 1: Choose the mechanism

For each requirement, name the mechanism and justify it in one sentence: (a) save a draft when the user leaves the editor; (b) download a 2 GB offline map; (c) update a stock widget during market hours; (d) compress 300 photos the user selected for a shared album; (e) rebuild a full-text search index once a day.

#### Solution

```swift
// (a) beginBackgroundTask around the save, started when the scene enters the
//     background or before the write begins: short, user-initiated completion.
// (b) Background URLSession download task: transfers out of process, survives
//     suspension and system termination, resumable.
// (c) Push updates from the server (alert or background push, or WidgetKit
//     push-driven reloads where available) plus timeline entries with
//     Text date styles; refresh tasks are too unpredictable for minute-level data.
// (d) BGContinuedProcessingTask (iOS 26+): user-initiated, long, needs progress;
//     on older systems, foreground processing with beginBackgroundTask to finish
//     the current photo.
// (e) BGProcessingTask with requiresExternalPower = true: heavy, deferrable,
//     best done while idle and charging.
```

The pattern interviewers look for: match the trigger (user action, schedule, server event) and the duration (seconds, minutes, hours) to the mechanism, and say what happens when the system does not cooperate.

### Problem 2: A debounced, guaranteed save on backgrounding

An editor writes to disk at most once every two seconds while the user types. When the app goes to the background, any pending changes must be saved immediately and completely. Implement the store.

#### Solution

```swift
import Foundation
import UIKit

@MainActor
final class DraftStore {
    private var pendingText: String?
    private var saveTask: Task<Void, Never>?      // the debounce
    private var writeTask: Task<Void, Never>?     // the latest disk write
    private var backgroundSaveID: UIBackgroundTaskIdentifier = .invalid
    private let fileURL = URL.documentsDirectory.appending(path: "draft.txt")

    func textChanged(_ text: String) {
        pendingText = text
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            await flush()
        }
    }

    /// Call from sceneDidEnterBackground or scenePhase == .background.
    func appDidEnterBackground() {
        saveTask?.cancel()
        // A save already running here also picks up the new text (see the loop).
        guard backgroundSaveID == .invalid else { return }
        backgroundSaveID = UIApplication.shared.beginBackgroundTask(withName: "draft-save") { [weak self] in
            self?.endBackgroundSave()            // expired: never hold the assertion
        }
        Task {
            repeat { await flush() } while pendingText != nil
            endBackgroundSave()
        }
    }

    private func endBackgroundSave() {
        guard backgroundSaveID != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundSaveID)
        backgroundSaveID = .invalid
    }

    private func flush() async {
        if let text = pendingText {
            pendingText = nil
            let url = fileURL
            let previous = writeTask
            // Write off the main actor; atomic write avoids a half-written file.
            writeTask = Task.detached(priority: .userInitiated) {
                await previous?.value                // an older text never lands last
                try? Data(text.utf8).write(to: url, options: .atomic)
            }
        }
        await writeTask?.value                       // also waits for a write in progress
    }
}
```

Typing restarts a two-second debounce. Backgrounding cancels the debounce and saves at once inside a background task assertion, so suspension cannot cut the write short. The atomic write goes to a temporary file and renames it, so a termination mid-write never leaves a corrupt draft. `pendingText` is cleared before writing, so a second flush does not repeat the work, but it still waits for a write already in progress; otherwise the assertion could end while the debounced write is running. In production, also log a failed write and keep the text for a retry.

## Recap

- Leaving the app means background, then suspension: frozen threads, no timers, termination without notice.
- `beginBackgroundTask` buys a short, undocumented amount of time (about 30 seconds today); always end it, on every path.
- `BGAppRefreshTask` for short freshness work, `BGProcessingTask` for heavy idle work, `BGContinuedProcessingTask` (iOS 26+) for long user-started jobs with progress.
- Register task handlers before launch completes, list identifiers in Info.plist, re-submit refresh requests, call `setTaskCompleted`.
- Background `URLSession` transfers run out of process and relaunch the app when done; delegate API only, files for uploads.
- Silent push is a throttled hint, not delivery. Force-quit stops silent pushes, refresh tasks and background transfers.
- Location: `CLLocationUpdate` and `CLBackgroundActivitySession` (iOS 17+) for continuous updates, monitors and significant changes for low-power triggers.
- Live Activities show state, they do not run code; update them by push.
- The scheduler weighs usage, battery, network, Low Power Mode and good behaviour. Test with the LLDB simulation commands and measure in production.
