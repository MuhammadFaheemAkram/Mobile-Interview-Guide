---
title: Observability & Release Quality
summary: How crash reports are produced and symbolicated, common crash and termination types, Xcode Organizer and MetricKit, os.Logger and signposts, analytics vs telemetry, feature flags, staged rollouts, kill switches, crash-free SLOs, bad-release incidents and App Review rejections.
level: senior
tags: [ios, observability, crash-reporting, metrickit, organizer, logging, signposts, feature-flags, release-health, incident-response, app-review]
checked: 2026-12-23
---

## Overview

After release, your app runs on millions of devices you cannot attach a debugger to. You learn what is happening only from what the app and the system report: crash reports, hang and termination data, MetricKit payloads, logs, analytics and server-side metrics broken down by app version.

iOS adds a hard constraint: **you cannot roll back a binary**. A bad build stays on devices until users update, and a fix goes through App Review. The safety net is therefore built in advance: symbols uploaded for every build, release-health dashboards, remote flags and kill switches, a phased release you watch, and a rehearsed incident process.

Senior interviews probe whether you can read a crash report, explain a watchdog kill or a jetsam event, set and defend a crash-free target, design feature flags properly, and run the first hour of a bad release calmly.

## How it works under the hood

### How a crash report is produced

```mermaid
sequenceDiagram
  participant T as "App thread"
  participant K as "Kernel"
  participant H as "In-process crash SDK handlers"
  participant R as "System ReportCrash"
  participant D as "Next launch"
  T->>K: "Invalid memory access or trap instruction"
  K->>K: "Raise Mach exception, e.g. EXC_BAD_ACCESS"
  K->>H: "Mach exception port or BSD signal handler"
  H->>H: "Write minimal report with async-signal-safe code"
  K->>R: "Process terminates, system writes .ips report"
  D->>D: "SDK finds saved report, symbolicates server-side, uploads"
  R-->>D: "Organizer and MetricKit receive the system report later"
```

1. A thread does something illegal: dereferences a bad pointer, hits a trap instruction (Swift's runtime checks compile to `brk` on arm64), or calls `abort()` after an uncaught Objective-C exception.
2. The kernel raises a **Mach exception** (`EXC_BAD_ACCESS`, `EXC_BREAKPOINT`, `EXC_CRASH`), which is also translated into a **Unix signal** (`SIGSEGV`, `SIGBUS`, `SIGTRAP`, `SIGABRT`).
3. Third-party crash SDKs install handlers for both. Inside the handler the process is in an unknown state, so the SDK may only use async-signal-safe operations: it walks thread stacks and writes raw addresses to a pre-opened file. No allocation, no locks, no Objective-C.
4. The process dies. The system's crash reporter writes its own report (`.ips`, JSON since iOS 15) with exception type, codes, termination reason, every thread's backtrace and the list of **binary images with UUIDs and load addresses**.
5. On next launch the SDK uploads its report; the server symbolicates with your dSYMs. Apple's report reaches the Xcode Organizer for users who share analytics with developers, and your app through MetricKit.

Some terminations produce no report a third-party SDK can catch: watchdog kills (`SIGKILL` cannot be handled), jetsam memory kills and user force-quits. You see those only through system data: Organizer, MetricKit exit metrics and device logs.

### Reading the important fields

| Field | Example | What it tells you |
| --- | --- | --- |
| Exception Type | `EXC_BAD_ACCESS (SIGSEGV)` | Category of failure |
| Exception Codes | `KERN_INVALID_ADDRESS at 0x0000000000000010` | For bad access: the faulting address; near zero means a nil-ish pointer plus offset |
| Termination Reason | `FRONTBOARD 2343432205` (`0x8badf00d`) | Who killed the process and why |
| Triggered by Thread | `0` | Thread 0 is the main thread |
| Last Exception Backtrace | Frames inside `-[NSArray objectAtIndex:]` | For uncaught Objective-C exceptions: where it was thrown |
| Binary Images | `0x104b28000 - ... Rides arm64 <uuid>` | Which dSYM is needed to symbolicate |

### Common crash and termination types

| Type | Typical cause in iOS apps |
| --- | --- |
| `EXC_BREAKPOINT (SIGTRAP)` | Swift runtime trap: force unwrap of `nil`, array index out of range, integer overflow, `fatalError`, `preconditionFailure`, misuse of libdispatch |
| `EXC_BAD_ACCESS (SIGSEGV or SIGBUS)` | Invalid memory: use after free via `unowned(unsafe)` or unsafe pointers, data races corrupting objects, Objective-C messages to deallocated objects, stack overflow from deep recursion |
| `EXC_CRASH (SIGABRT)` | `abort()`: uncaught `NSException` (`NSInvalidArgumentException`, `NSInternalInconsistencyException` from table or collection view batch updates), C++ exceptions, a failed Swift `as!`, reading a Swift `unowned` reference after deallocation, failed assertions in system frameworks |
| `EXC_CRASH (SIGKILL)` with `0x8badf00d` | **Watchdog**: the main thread did not respond in time during launch, scene creation, backgrounding or foregrounding |
| `0xdead10cc` | App suspended while holding a file lock or SQLite lock on a file in a **shared App Group container** |
| `0xc00010ff` | Killed for thermal reasons |
| `EXC_RESOURCE` | Exceeded CPU, wakeups or memory limits, often in extensions or background |
| Jetsam (no crash report) | Killed for **memory pressure** or exceeding the per-app memory limit; recorded as a JetsamEvent and in MetricKit exit counts |

Jetsam deserves attention because it is invisible to crash SDKs. A photo-heavy app with an image cache that ignores memory warnings can have a perfect crash-free rate and still lose many sessions to jetsam in the foreground, which users experience as a crash.

### Xcode Organizer and MetricKit

**Xcode Organizer** shows data Apple collects from users who opt in to share analytics: **Crashes** (symbolicated if Xcode has the dSYMs), **Hangs**, **Energy**, **Launch Time**, **Memory**, **Disk Writes**, **Scrolling** (hitch rate), **Terminations** (counts by reason, including memory limit and watchdog), plus TestFlight feedback. Metrics are shown by version and percentile, which makes regressions between versions easy to spot. No code is required.

**MetricKit** gives the same family of data to your own app, so you can route it into your observability pipeline:

| Payload | Delivered | Contents |
| --- | --- | --- |
| `MXMetricPayload` | About once a day, aggregated over 24 hours | Launch time histograms, hang time (`MXAppResponsivenessMetric`), scroll hitch ratio (`MXAnimationMetric`), memory, CPU, disk writes, network, exit counts by reason (`MXAppExitMetric`), custom signpost metrics |
| `MXDiagnosticPayload` | Promptly on iOS 15+; a crash arrives on the next launch | `MXCrashDiagnostic`, `MXHangDiagnostic`, `MXCPUExceptionDiagnostic`, `MXDiskWriteExceptionDiagnostic`, `MXAppLaunchDiagnostic`, each with a call stack tree of binary UUIDs and offsets |

These `MX` types are the older API: in the iOS 27 SDK, `MetricManager` replaces `MXMetricManager` and delivers `MetricReport` and `DiagnosticReport` values as async sequences.

Call stacks in MetricKit are **unsymbolicated**: you send the payload's JSON to your backend and symbolicate with the dSYMs you uploaded. MetricKit's biggest value is the **exit metrics**: it is the one API that tells you how often the app was killed by the watchdog or by memory limits, which crash SDKs cannot see.

### Logging and signposts

`os.Logger` writes to the unified logging system, which is fast (messages are formatted lazily and stored in a compact binary form), structured by subsystem and category, and privacy-aware. Levels: `debug` (not persisted by default), `info` (kept in memory, persisted only around faults), `notice` (default, persisted), `error`, and `fault`. You read logs in Console.app, with `log stream`, or through sysdiagnoses users send. On-device logs are not uploaded automatically, so production diagnostics still need your own breadcrumb trail in crash reports.

**Signposts** (`OSSignposter`, iOS 15+) mark intervals and events that Instruments shows on a timeline: "feed load", "image decode", "checkout submit". They cost very little when not recording. With MetricKit you can also emit `mxSignpost` intervals that are aggregated into `MXSignpostMetric` for real users.

### Analytics vs telemetry

| | Product analytics | Operational telemetry |
| --- | --- | --- |
| Question | What do users do? Which variant converts better? | Is the app healthy? Where is it slow or failing? |
| Data | Events, funnels, experiments, user properties | Crashes, hangs, exits, latency, error rates, logs, traces |
| Owner | Product and data teams | Engineering |
| Privacy | Often personal data; consent; tracking rules and App Tracking Transparency if data is linked across companies | Should be designed to avoid personal data; privacy manifest still declares it |
| Sampling | Usually every event | Often sampled, especially traces and logs |

Mixing them causes trouble: product tools are poor at debugging, and engineering logs are a privacy risk if they leak user behaviour. Keep separate pipelines with a shared release and device dimension so you can join "error rate up" with "checkout conversion down" for the same app version.

### Feature flags, remote config and kill switches

| Flag type | Purpose | Lifetime |
| --- | --- | --- |
| Release toggle | Ship code dark, launch independently of App Review | Weeks; removed after full rollout |
| Kill switch | Turn off a feature or integration during an incident | Long-lived for risky areas such as payments, new SDKs, heavy screens |
| Experiment | A/B variants | Length of the experiment |
| Operational config | Timeouts, polling intervals, page sizes, retry limits | Long-lived |
| Minimum version gate | Force or suggest an update below a version | Permanent mechanism |

Design rules: **defaults in the binary** that are safe offline and on first launch; **deterministic bucketing** from a stable ID and the flag key so a user stays in one group; **activation at safe points** (next launch or screen entry) so UI does not change under a finger; flags evaluated in one service, not scattered string lookups; **expiry and ownership** per flag so dead flags get removed.

### Staged rollouts on iOS

You have two layers:

1. **Phased release** of the binary: seven days, 1% to 100% of automatic updates, pausable, but manual updates and new installs bypass it.
2. **Server-side or flag-based rollout** of features: the binary ships to everyone, the feature turns on for 1%, 10%, 50% and 100% of users by flag, with instant rollback by turning it off.

The second layer is the real control. A good release has new risky features behind flags so the binary rollout and the feature rollout are independent.

### Release health: crash-free rate and SLOs

- **Crash-free users**: share of users who had no crash in a period. **Crash-free sessions**: share of sessions without a crash, usually higher. Mature consumer apps aim for 99.9% crash-free users or better; many treat 99.5% as the floor.
- Track **per version**, compare against the previous version at the same age (early adopters skew numbers), and include **hang rate**, **watchdog and memory exits**, launch time p90 and API error rate by version. A version with fewer crashes but twice the jetsam kills is not healthier.
- Express it as an **SLO** with an error budget: "99.9% crash-free users over 7 days for each release with more than 5% adoption". Burning the budget pauses the phased release and freezes risky launches until fixed.

### When a release goes bad

```mermaid
flowchart TD
  A["Alert: crash-free users for 5.12.0 below SLO"] --> B["Confirm: new signature, version-specific, which devices and OS"]
  B --> C["Mitigate within minutes"]
  C --> C1["Pause phased release in App Store Connect"]
  C --> C2["Flip kill switch or flag for the feature"]
  C --> C3["Server-side workaround, e.g. stop sending a bad payload"]
  C1 --> D["Fix on release branch, add a test, build hotfix"]
  C2 --> D
  C3 --> D
  D --> E["Submit with expedited review request"]
  E --> F["Phased or full release of the hotfix, keep monitoring"]
  F --> G["Blameless postmortem and follow-ups"]
```

If the crash is in a path no flag covers and it hits launch, the options narrow: a server-side change that avoids the crashing input, a minimum-version gate pointing users at the fixed build once it is live, and communicating with users. That scenario is why launch paths should depend on as little remote data as possible and why new launch-time code goes behind flags.

### App Review rejections worth knowing

| Guideline | Common reason |
| --- | --- |
| 2.1 App Completeness | Crashes during review, placeholder content, broken links, no demo account in review notes |
| 2.3 Accurate Metadata | Screenshots or description that do not match the app, hidden features |
| 2.5.1 Software Requirements | Use of non-public APIs |
| 2.5.4 Background modes | Declaring background modes the app does not need (location, audio, VoIP) |
| 3.1.1 In-App Purchase | Selling digital content without IAP where IAP is required; external purchase link rules differ by storefront and have changed recently, so check the current guidelines |
| 4.2 Minimum Functionality | A thin wrapper around a website |
| 4.3 Spam | Many near-identical apps from one template |
| 4.8 Login Services | Third-party social login without an equivalent privacy-focused login option |
| 5.1.1 Data Collection and Storage | Vague permission purpose strings, requiring data the feature does not need, no in-app account deletion for apps that support account creation |
| 5.1.2 Data Use and Sharing | Tracking without App Tracking Transparency consent |

Upload-time checks catch other problems before review, such as a missing privacy manifest or undeclared required reason API use, or building with an SDK older than the current minimum.

## Code examples

### A MetricKit subscriber that forwards payloads

```swift
import MetricKit
import os

final class MetricsCollector: NSObject, MXMetricManagerSubscriber {
    private let uploader: TelemetryUploader
    private let logger = Logger(subsystem: "com.example.rides", category: "metrics")

    init(uploader: TelemetryUploader) {
        self.uploader = uploader
        super.init()
        MXMetricManager.shared.add(self) // register early in launch
    }

    deinit { MXMetricManager.shared.remove(self) }

    // Roughly daily, aggregated over the previous 24 hours.
    func didReceive(_ payloads: [MXMetricPayload]) {
        for payload in payloads {
            if let exits = payload.applicationExitMetrics?.foregroundExitData {
                logger.notice("""
                    Foreground exits: memory=\(exits.cumulativeMemoryResourceLimitExitCount) \
                    watchdog=\(exits.cumulativeAppWatchdogExitCount) \
                    abnormal=\(exits.cumulativeAbnormalExitCount)
                    """)
            }
            uploader.enqueue(kind: "metrics", json: payload.jsonRepresentation())
        }
    }

    // Soon after a hang or exception (iOS 15+); on the next launch after a crash.
    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                logger.error("Crash: type=\(crash.exceptionType?.intValue ?? -1) signal=\(crash.signal?.intValue ?? -1)")
            }
            // Stacks are binary UUID plus offset; symbolicate on the server with uploaded dSYMs.
            uploader.enqueue(kind: "diagnostics", json: payload.jsonRepresentation())
        }
    }
}

protocol TelemetryUploader: Sendable {
    func enqueue(kind: String, json: Data)
}
```

This is the API for iOS 26 and earlier. On iOS 27, keep one `MetricManager` for the app's lifetime and iterate `metricReports` and `diagnosticReports` in long-lived tasks; reports are `Codable`.

MetricKit calls these methods on a background queue. The uploader should persist to disk first and send later, because the app may be terminated soon after launch.

### Signposts around a critical path

```swift
import os

enum Perf {
    static let signposter = OSSignposter(subsystem: "com.example.rides", category: .pointsOfInterest)
}

func loadHomeFeed(api: FeedAPI) async throws -> [FeedItem] {
    let id = Perf.signposter.makeSignpostID()
    let state = Perf.signposter.beginInterval("HomeFeedLoad", id: id)
    defer { Perf.signposter.endInterval("HomeFeedLoad", state) }

    let items = try await api.fetchFeed()
    Perf.signposter.emitEvent("HomeFeedDecoded", id: id, "\(items.count) items")
    return items
}

protocol FeedAPI: Sendable { func fetchFeed() async throws -> [FeedItem] }
struct FeedItem: Sendable, Identifiable { let id: String }
```

The `pointsOfInterest` category makes the intervals appear in the Points of Interest track in Instruments without extra setup.

### Feature flags with safe defaults and stable bucketing

```swift
import CryptoKit
import Foundation

struct FlagDefinition: Sendable, Decodable {
    let key: String
    let enabled: Bool
    let rolloutPercent: Double   // 0...100
}

actor FeatureFlags {
    enum Flag: String, CaseIterable, Sendable {
        case newCheckout = "new_checkout"
        case liveActivityTracking = "live_activity_tracking"

        /// Safe default when there is no remote value: offline, first launch, fetch failure.
        var defaultValue: Bool {
            switch self {
            case .newCheckout: false
            case .liveActivityTracking: true
            }
        }
    }

    private var active: [String: FlagDefinition] = [:]  // used for evaluation
    private var pending: [String: FlagDefinition]?      // fetched, applied at next safe point
    private let stableID: String                        // install ID or user ID, never hashValue

    init(stableID: String) { self.stableID = stableID }

    func isEnabled(_ flag: Flag) -> Bool {
        guard let definition = active[flag.rawValue] else { return flag.defaultValue }
        guard definition.enabled else { return false }   // kill switch path
        return bucket(for: flag.rawValue) < definition.rolloutPercent
    }

    func receive(_ definitions: [FlagDefinition]) {
        // Not uniqueKeysWithValues: that traps if the server sends a duplicate key.
        pending = Dictionary(definitions.map { ($0.key, $0) }, uniquingKeysWith: { _, last in last })
    }

    /// Call at launch or when entering a screen boundary, not mid-interaction.
    func activatePending() {
        if let pending { active = pending }
        pending = nil
    }

    /// Deterministic 0..<100 bucket: same user and flag give the same answer on every launch.
    private func bucket(for key: String) -> Double {
        let digest = SHA256.hash(data: Data("\(key):\(stableID)".utf8))
        let value = digest.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
        return Double(value % 10_000) / 100.0
    }
}
```

A kill switch is a flag whose remote `enabled` can be set to false for everyone instantly. Real systems also cache the last known config on disk so a kill switch survives an offline launch.

### A minimum version gate

```swift
import Foundation

struct VersionPolicy: Decodable, Sendable {
    let minimumSupported: String   // below this: blocking update screen
    let recommended: String        // below this: dismissible prompt
}

enum UpdateRequirement: Equatable { case none, recommended, required }

func updateRequirement(current: String, policy: VersionPolicy) -> UpdateRequirement {
    func isLower(_ a: String, than b: String) -> Bool {
        a.compare(b, options: .numeric) == .orderedAscending // "5.9.0" < "5.10.0"
    }
    if isLower(current, than: policy.minimumSupported) { return .required }
    if isLower(current, than: policy.recommended) { return .recommended }
    return .none
}

// updateRequirement(current: "5.9.2", policy: .init(minimumSupported: "5.10.0", recommended: "5.12.0"))
// returns .required
```

Comparing version strings with `<` would say `"5.9.0" > "5.10.0"`; the `.numeric` option compares the numbers. Always use the same number of components, because `"5.10"` still counts as lower than `"5.10.0"`.

### Pausing a phased release from a health check

```bash
#!/bin/bash
# Pause the current phased release through the App Store Connect API.
# PHASED_RELEASE_ID comes from GET /v1/appStoreVersions/{id}/appStoreVersionPhasedRelease.
# ASC_JWT is a short-lived token signed with the team API key.
set -euo pipefail

curl --fail -sS -X PATCH \
  "https://api.appstoreconnect.apple.com/v1/appStoreVersionPhasedReleases/${PHASED_RELEASE_ID}" \
  -H "Authorization: Bearer ${ASC_JWT}" \
  -H "Content-Type: application/json" \
  -d "{\"data\":{\"type\":\"appStoreVersionPhasedReleases\",\"id\":\"${PHASED_RELEASE_ID}\",\"attributes\":{\"phasedReleaseState\":\"PAUSED\"}}}"
```

Teams wire this to a release-health job: if crash-free users for the new version drop below the SLO with enough sessions to be significant, pause automatically and page the release manager.

## Pitfalls and interview traps

> [!TRAP]
> "Our crash-free rate is 99.95%, so stability is fine." Crash SDKs cannot see watchdog kills or jetsam memory kills, and they miss crashes that happen before the SDK starts. Check Organizer terminations and MetricKit exit metrics, and initialise crash reporting as early as possible in launch.

> [!TRAP]
> "We'll roll back the release." There is no rollback on iOS. You can pause the phased release, flip flags, change server behaviour and ship a hotfix through review. Plan those levers before release, not during the incident.

> [!WARNING]
> Bucketing users with Swift's `hashValue` is a bug: `Hasher` is seeded randomly per process launch, so a user moves between experiment groups on every launch. Use a stable hash such as SHA-256 of the flag key and a persistent ID.

> [!TRAP]
> "A watchdog crash means our code crashed." It means the main thread did not respond during a lifecycle transition, so the system killed the app. The stack shows what the main thread was doing at that moment, usually synchronous I/O, a lock, a synchronous network call or heavy work in `application(_:didFinishLaunchingWithOptions:)`. The fix is to move that work off the critical path, not to catch an error.

> [!WARNING]
> Logging at `info` or `debug` level and expecting to find those lines in a user's sysdiagnose later often fails: those levels are not persisted by default. Use `notice` or higher for breadcrumbs you need after the fact, and keep personal data out of them.

> [!TRAP]
> "We compare crash-free users of the new version against the old version today." The new version's early users are different (people with automatic updates and recent devices), and new crashes appear over time. Compare against the previous version at the same age and adoption.

## Interview questions

### Q1. Walk through what happens between a crash and the report on your dashboard.

The faulting thread raises a Mach exception in the kernel, such as `EXC_BAD_ACCESS` for invalid memory or `EXC_BREAKPOINT` for a Swift runtime trap, which is also delivered as a Unix signal. The crash SDK's handlers run in a broken process, so they use only async-signal-safe code to capture thread stacks and binary image addresses into a pre-allocated file. The process terminates and the system writes its own `.ips` report. On the next launch the SDK uploads its saved report with the app version and build. The backend matches each image's UUID to an uploaded dSYM, symbolicates the frames, groups the crash into an issue by its top frames and shows it on the dashboard. Apple's system report reaches Xcode Organizer and MetricKit diagnostics separately.

### Q2. What is the difference between EXC_BAD_ACCESS and EXC_BREAKPOINT?

`EXC_BAD_ACCESS` means the CPU tried to access memory it could not: an address that is unmapped or not allowed. Typical causes are use after free (an `unowned(unsafe)` reference, unsafe pointer misuse, a message to a deallocated Objective-C object), data races corrupting memory, and stack overflow. The exception codes include the faulting address, and an address close to zero hints at a nil base pointer plus an offset.

`EXC_BREAKPOINT` on arm64 means the code executed a trap instruction on purpose. Swift inserts these for runtime checks: force unwrapping `nil`, index out of range, arithmetic overflow and `fatalError`. (A failed `as!`, or reading an `unowned` reference after its object died, also stops the app on purpose, but through `abort()`, so it shows as `SIGABRT`.) So it is usually a precondition failure with a clear message in the report, not memory corruption.

### Q3. What is 0x8badf00d and how do you fix it?

It is the termination code for a **watchdog** kill: the system's scene and lifecycle manager gave the app a time limit for launch, scene creation, or moving between foreground and background, and the main thread did not respond in time, so it was killed with `SIGKILL`. No crash SDK can catch it. The report's main thread stack shows what it was doing: often synchronous file or database work, decoding a large JSON, a synchronous network request, waiting on a semaphore or lock held by a background thread, or too much SDK initialisation in `didFinishLaunching`. The fix is to make the launch path minimal: defer non-critical initialisation, move I/O off the main actor, never block the main thread waiting on other work, and measure launch with signposts and MetricKit's launch metrics.

### Q4. What is jetsam and how do you detect and reduce it?

Jetsam is the kernel mechanism that kills processes under memory pressure or when an app exceeds its memory limit. It sends `SIGKILL`, so there is no crash report a crash SDK can see; the system records a JetsamEvent. You detect it through Xcode Organizer's Terminations and Memory panes and MetricKit's `MXAppExitMetric`, which counts memory resource limit exits in foreground and background.

To reduce it: profile peak memory with Instruments (Allocations, VM Tracker), downsample images to display size with ImageIO instead of decoding full-resolution images, bound caches with `NSCache` or explicit limits and clear them on memory warnings, avoid loading whole datasets into memory, and watch extensions closely because their limits are much lower than the app's.

### Q5. What do Xcode Organizer and MetricKit give you that a crash SDK does not?

They report data from the **system**, not from inside your process, so they include terminations a crash SDK cannot catch: watchdog kills, memory limit exits, CPU resource exceptions and suspended-with-locked-file exits. They also report performance from real devices: launch time histograms, hang rate, scroll hitch ratio, disk writes and energy, broken down by version and percentile. Organizer requires no code and is good for trends and version comparisons. MetricKit delivers the same family of data to your app as daily metric payloads and per-event diagnostic payloads, so you can join them with your own dimensions (feature flags, experiments) in your backend. The limits: Organizer data covers only users who share analytics with developers, and MetricKit stacks are unsymbolicated.

### Q6. How do you choose log levels and keep logs useful in production?

I use `os.Logger` with a subsystem and category per feature. `debug` for development noise, which is not persisted by default; `info` for helpful context that is only kept around faults; `notice` (the default) for events I want to see in a sysdiagnose, such as "checkout started"; `error` for recoverable failures; `fault` for bugs that should never happen. Privacy defaults stay on: dynamic strings are redacted unless a value is explicitly safe. Because on-device logs are not uploaded automatically, I also keep a small ring buffer of breadcrumbs (screen changes, key actions, request outcomes without bodies) that is attached to crash and error reports. Signposts mark intervals that matter for performance.

### Q7. What is the difference between analytics and telemetry, and why keep them separate?

Analytics measure user behaviour for product decisions: funnels, retention, experiment results. Telemetry measures system health for engineering: crashes, hangs, latency, error rates, logs and traces. They differ in owner, retention, sampling, and especially privacy: analytics often involve personal data, consent and possibly App Tracking Transparency, while telemetry should avoid personal data altogether. Keeping separate pipelines avoids leaking user behaviour into engineering logs and avoids debugging from a product dashboard that samples or aggregates away the detail. They share common dimensions (app version, OS, device class, flag states) so you can correlate a spike in errors with a drop in conversion for the same release.

### Q8. How do you design a feature flag system for an iOS app?

A single `FeatureFlags` service with typed flags, not string lookups across the codebase. Each flag has a safe **default compiled into the binary** for first launch and offline use, and the last fetched config is cached on disk. Remote values are fetched in the background and **activated at safe points**, such as next launch or entering a screen, so UI does not change mid-interaction. Rollouts use **deterministic bucketing** from a stable ID and the flag key with a stable hash, so users do not flip between groups. Each flag has an owner and an expiry, and dead flags are removed in regular clean-ups. Long-lived **kill switches** guard risky features and third-party SDKs, and a version policy gives a minimum supported version for emergencies.

### Q9. Phased release vs feature flag rollout: how do they differ?

Phased release controls who receives the **binary** through automatic updates over seven days. You can pause it, but manual updates and new installs get the new version anyway, and nothing can be taken back. A feature flag rollout controls who sees a **feature** inside binaries that are already installed: you choose the percentage, target segments, and can turn it off instantly for everyone. I use both: every release goes out phased so a broken build reaches few users through auto-update, and every risky feature ships dark and is rolled out by flag, so most incidents are solved by flipping a flag rather than by a hotfix.

### Q10. What crash-free target would you set, and how do you use it?

For a mature consumer app I'd set an SLO such as 99.9% crash-free users per release over a seven-day window, measured once the release has meaningful adoption, with 99.5% as a hard floor that stops the rollout. The exact number depends on the app's history and the business impact of a crash; payments or ride flows deserve stricter targets for those paths. I pair it with hang rate, watchdog and memory exits, and launch time, because a release can be crash-free and still unusable. The SLO is used as an **error budget**: when a release burns it, we pause the phased release, prioritise fixes over features and hold risky launches. It turns stability into a decision rule rather than a debate.

### Q11. A new release shows a spike in crashes two hours after reaching 5% of users. What do you do?

First confirm: is it a new signature, specific to the new version, and on which devices and OS versions? Is it in a flagged feature? Then mitigate within minutes: pause the phased release, and if the crash is in a flagged path, turn the flag off and watch the crash rate drop. If it is caused by a backend response, fix or roll back the server change. In parallel, reproduce with the symbolicated stack and breadcrumbs, write a failing test, fix on the release branch, and submit a hotfix with an expedited review request explaining the user impact. Communicate status to support and stakeholders throughout. After it is resolved, hold a blameless postmortem: why tests and TestFlight missed it, and which guardrail would have caught it.

### Q12. What if the crash is on launch and no flag covers it?

Options are fewer, which is the lesson. I'd pause the phased release immediately to limit automatic updates. If the crash depends on remote data (a config value, a cached response shape), change the server so it stops sending the crashing input, which often fixes installed apps without a release. Then ship a hotfix with an expedited review, and once it is live, raise the recommended or minimum version so affected users are prompted to update. Long term: keep launch independent of remote data where possible, parse remote config defensively with fallbacks, put new launch-time code behind flags, and add a "crash loop" detector that skips optional startup work after consecutive early crashes.

### Q13. Which App Review rejections have you seen, and how do you prevent them?

The common ones: **2.1** for crashes or missing demo credentials, **5.1.1** for vague permission purpose strings or missing in-app account deletion, **4.8** for social login without an equivalent privacy-focused option, **3.1.1** for selling digital goods outside in-app purchase where IAP is required, **2.3** for screenshots that do not match the app, and **2.5.4** for unnecessary background modes. Prevention is a release checklist: review notes with a working demo account and instructions for hidden flows, purpose strings reviewed by a product owner, account deletion reachable from settings, purchase flows tested in sandbox, metadata reviewed with screenshots updated per release, and background modes justified. When a rejection is a misunderstanding, a clear reply in Resolution Center often resolves it without a new build.

### Q14. How do you instrument performance from real users?

I use MetricKit for system metrics (launch, hangs, hitch ratio, memory, exits) and add custom intervals with `mxSignpost` for app-specific flows such as "time to first ride option". I also time key flows in app code and send them as telemetry with dimensions like device class, network type and app version, sampled to control volume. Server-side, request latency is broken down by app version. Dashboards show p50 and p90 per version, with alerts on regressions against the previous version. Locally, the same flows are marked with `OSSignposter` so engineers see them in Instruments, which keeps lab and field measurements aligned.

### Q15. As a lead, how do you make release quality a team habit?

Make health visible and owned: a release dashboard per version with crash-free users, exits, hangs, launch time and key business metrics, reviewed daily during rollouts by the release manager. Every new crash signature above a threshold gets an owner within a day. Quality gates before release: TestFlight soak time, no new top crashes in internal builds, performance checks on reference devices. Risky features ship behind flags with kill switches, and every incident ends with a blameless postmortem whose actions are tracked. Finally, protect time: reserve capacity for stability work so it does not lose to features every sprint.

> [!SENIOR]
> What separates a senior answer is preparation. Because iOS cannot roll back, everything that saves you during an incident (dSYMs uploaded, flags around new code, kill switches for SDKs, a version gate, a health-based pause, a practised runbook) has to exist before the release. Interviewers listen for whether you built those levers, not whether you can describe a heroic midnight fix.

## Problem solving

### Problem 1: Diagnose three crash reports

For each excerpt, name the cause and the fix.

```bash
# A
Exception Type:  EXC_BREAKPOINT (SIGTRAP)
Termination Reason: SIGNAL 5 Trace/BPT trap
Thread 0 Crashed:
0  Rides  CartViewModel.total.getter + 212 (CartViewModel.swift:48)
1  Rides  CartView.body.getter + 340

# B
Exception Type:  EXC_CRASH (SIGKILL)
Termination Reason: FRONTBOARD 2343432205
<RBSTerminateContext| domain:10 code:0x8BADF00D explanation:scene-create watchdog transgression ...>
Thread 0:
0  libsystem_kernel.dylib  __psynch_cvwait
1  libsystem_pthread.dylib _pthread_cond_wait
2  Foundation  -[NSCondition wait]
3  Rides  TokenStore.currentToken() (TokenStore.swift:31)
4  Rides  AppDelegate.application(_:didFinishLaunchingWithOptions:)

# C
Exception Type:  EXC_CRASH (SIGKILL)
Termination Reason: RUNNINGBOARD 0xdead10cc
Thread 3:
0  libsqlite3.dylib  ...
```

#### Solution

- **A**: a Swift runtime trap in `CartViewModel.total` at line 48: a force unwrap of `nil`, an index out of range, or arithmetic overflow, for example summing prices into an `Int` that overflows or indexing `items[0]` on an empty cart. Fix the precondition (use optional binding, `first`, or overflow-safe types such as `Decimal` for money) and add a unit test with the failing input.
- **B**: a watchdog kill during scene creation. The main thread is blocked in `NSCondition.wait` inside `TokenStore.currentToken()`, called synchronously from `didFinishLaunching`, probably waiting for a Keychain read or token refresh on another thread. Fix: never block launch on a condition or semaphore; load the token asynchronously, show the UI immediately (a skeleton or cached state) and update when the token is ready.
- **C**: the app was suspended while holding a SQLite lock on a database in a shared App Group container. Fix: finish or cancel database transactions before suspension (wrap them in a background task so they can complete), close or checkpoint the connection on `didEnterBackground`, or move the database out of the shared container if extensions do not need it.

### Problem 2: Automatic release-health gate

Design a job that runs every 30 minutes during a phased release and pauses it when the new version is unhealthy. Define the inputs, the rule and the actions.

#### Solution

Inputs, all for the new version and the previous version at the same age since release:

- Crash-free users and sessions from the crash reporter API.
- Foreground memory and watchdog exits from MetricKit aggregates in your backend.
- API error rate by app version from server metrics.
- Session count, to avoid deciding on too little data.

```swift
struct HealthSample: Sendable {
    let sessions: Int
    let crashFreeUsers: Double      // 0...1
    let abnormalExitRate: Double    // watchdog plus memory exits per session
    let apiErrorRate: Double
}

enum GateDecision: Equatable { case continueRollout, pause(reason: String), insufficientData }

func evaluate(new: HealthSample, baseline: HealthSample,
              minSessions: Int = 5_000, crashFreeFloor: Double = 0.995) -> GateDecision {
    guard new.sessions >= minSessions else { return .insufficientData }
    if new.crashFreeUsers < crashFreeFloor {
        return .pause(reason: "crash-free users \(new.crashFreeUsers) below floor")
    }
    if new.crashFreeUsers < baseline.crashFreeUsers - 0.002 {
        return .pause(reason: "crash-free users regressed versus previous version")
    }
    if new.abnormalExitRate > baseline.abnormalExitRate * 1.5 {
        return .pause(reason: "watchdog or memory exits up 50%")
    }
    if new.apiErrorRate > baseline.apiErrorRate * 2 {
        return .pause(reason: "API errors doubled for this version")
    }
    return .continueRollout
}
```

Actions: on `pause`, call the App Store Connect API to set the phased release state to `PAUSED`, post the reason to the release channel and page the release manager. Never auto-resume: a human decides after investigating. On `insufficientData`, wait. Keep the thresholds in config, review them after every release, and log every decision so the gate itself can be audited.

## Recap

- Crashes become Mach exceptions and signals; SDKs capture stacks with async-signal-safe code; reports are symbolicated server-side with dSYMs by UUID.
- `EXC_BREAKPOINT` is a Swift runtime trap; `EXC_BAD_ACCESS` is invalid memory; `SIGABRT` is usually an uncaught exception.
- `0x8badf00d` is a watchdog kill for a blocked main thread during lifecycle transitions; `0xdead10cc` is a lock held in a shared container at suspension.
- Jetsam and watchdog kills are invisible to crash SDKs: use Organizer terminations and MetricKit exit metrics.
- MetricKit: daily metric payloads and prompt diagnostic payloads (crashes on the next launch), unsymbolicated stacks; `MetricManager` replaces `MXMetricManager` in the iOS 27 SDK.
- `os.Logger` levels and privacy; `OSSignposter` for intervals; keep analytics and telemetry separate.
- Flags with binary defaults, stable bucketing, safe activation, owners and expiry; kill switches for risky features and SDKs.
- Phased release limits auto-update spread; flags are the real rollback; there is no binary rollback.
- Crash-free users as an SLO with an error budget, plus hangs, exits and launch time per version.
- Bad release: confirm, pause, flip flags, fix server-side, hotfix with expedited review, postmortem.
