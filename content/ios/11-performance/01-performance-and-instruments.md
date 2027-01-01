---
title: Performance & Instruments
summary: The frame budget, commit and render hitches, hangs, launch time, the Instruments you actually use, MetricKit, and how to run a performance investigation end to end.
level: senior
tags: [ios, performance, instruments, hitches, launch-time, metrickit, signposts]
checked: 2026-12-23
---

## Overview

"The feed still stutters on my old phone." The team had already spent two days on that complaint. They moved JSON decoding off the main thread, and Time Profiler now shows that thread almost idle during a scroll. The feed stutters as before.

```swift
card.layer.cornerRadius = 12
card.layer.shadowOpacity = 0.15
card.layer.shadowRadius = 8
```

These three lines cost the app almost nothing. The work happens in another process, the **render server**, which must draw each card offscreen to find its shape before it can draw the shadow. Setting `shadowPath` would have told it the shape. The two days went into the wrong half of the frame, because nobody had asked which half was late.

iOS performance work answers two questions: **did every frame arrive on time**, and **did the main thread stay responsive**? At 60 Hz a frame has **16.67 ms**, on a ProMotion display at 120 Hz it has **8.33 ms**. Miss the deadline and the user sees a **hitch**: a frame that shows up late during a scroll or animation. Block the main thread for a quarter of a second and the user sees a **hang**: taps that do nothing.

Senior interviews do not stop at "use Instruments". They expect you to:

- Say which side a hitch came from: your process or the render server.
- Pick the right instrument for a symptom and read it correctly (Release build, real device, oldest supported hardware).
- Break launch time into pre-main and post-main.
- Use signposts to connect a trace to your own code.
- Watch production with MetricKit and the Xcode Organizer, so that a fixed problem stays fixed.

## How it works under the hood

### The render loop

Every frame goes through the same pipeline. Your app owns the first part; a separate system process, the **render server** (it lives in `backboardd`), owns the rest.

1. **Event**: a touch, timer, network callback or display link fires on the main run loop. Your code changes state.
2. **Commit** (in your process, on the main thread). Core Animation runs the transaction that was implicitly opened by your changes:
   - **Layout**: `layoutSubviews`, Auto Layout solving, SwiftUI layout.
   - **Display**: `draw(_:)`, text layout, any Core Graphics drawing into a layer's backing store.
   - **Prepare**: image decoding and format conversion for images that are not yet in a displayable format.
   - **Commit**: the layer tree is encoded and sent to the render server over IPC.
3. **Render prepare** and **render execute** (in the render server): the layer tree is turned into GPU commands and the GPU draws it.
4. **Display**: the finished frame buffer is shown at the next vsync.

```mermaid
flowchart LR
  E["Event on main run loop"] --> C["Commit: layout, display, prepare, encode"]
  C --> RP["Render server: render prepare"]
  RP --> RE["GPU: render execute"]
  RE --> D["Display at vsync"]
```

Commit for frame N+1 overlaps with rendering of frame N, so each stage has roughly one frame of budget. The system normally runs **double buffered**; when it detects it is falling behind it can switch to triple buffering to absorb a spike, at the cost of one extra frame of latency.

### Commit hitches and render hitches

A hitch is a frame that is displayed later than expected. Apple splits them by where the time went:

| | Commit hitch | Render hitch |
| --- | --- | --- |
| Where | Your process, main thread | Render server and GPU |
| Typical causes | Heavy `layoutSubviews`, deep Auto Layout, expensive `cellForItemAt`, synchronous image decoding, text measurement, large SwiftUI body re-evaluation, JSON parsing on main | Offscreen passes: shadows without `shadowPath`, `mask`, `cornerRadius` with `masksToBounds` on complex content, group opacity, `UIVisualEffectView` stacks, very large layers |
| Fix by | Doing less on main per frame: cache, precompute, move off main, prefetch | Telling the GPU the shape up front (`shadowPath`), flattening, rasterising static content, removing nested blur |
| Instrument | Animation Hitches template: Hitches track, main thread in Time Profiler | Animation Hitches template: render server track, GPU track |

**Offscreen rendering** is the usual render-hitch cause. When the render server cannot draw a layer directly into the frame buffer (because it needs the layer's final shape to draw a shadow, or must clip children to a mask), it allocates an offscreen texture, renders into it, then composites it back. Each switch of render target is expensive. The Simulator's **Debug > Color Off-screen Rendered** option tints these layers so you can spot them; confirm the cost on a device with the Animation Hitches template.

### Hitch time ratio

Counting dropped frames is misleading on variable refresh rate displays, so Apple measures **hitch time ratio**: milliseconds of hitch per second of scrolling or animation.

| Hitch ratio | Meaning |
| --- | --- |
| Under 5 ms/s | Good; users rarely notice |
| 5 to 10 ms/s | Warning; users notice interruptions |
| Over 10 ms/s | Critical; scrolling feels broken |

The Xcode Organizer's **Scrolling** metric and MetricKit's `MXAnimationMetric` report this ratio from real devices.

### Hangs

A **hang** is the main thread failing to respond to user input. Apple uses **250 ms** as the threshold for reporting hangs in the Organizer and MetricKit; anything under about 100 ms feels instant. A hitch is a late frame during motion; a hang is an unresponsive app. They often share a cause (main-thread work), but the tools differ:

- Instruments' **Hangs** track (part of Time Profiler and other templates in recent Xcode) marks intervals where the main thread did not service its run loop.
- **Settings > Developer > Hang Detection** on a device shows a banner when a hang happens during development.
- **Thread Performance Checker** (Xcode 14+, in the scheme's Diagnostics) flags priority inversions and non-UI work on the main thread at runtime.
- The Organizer's **Hangs** report groups production hangs by call stack; MetricKit's `MXHangDiagnostic` gives you the stack in your own pipeline.

Hang rate in the Organizer is **seconds of hang per hour of foreground use**.

### What a hang usually is

Hangs are rarely "the CPU was busy". In practice they are:

- **Synchronous waits**: `queue.sync` from main onto a busy queue, `semaphore.wait()` on main, a lock held by a background thread, `Data(contentsOf:)` on a network URL, a synchronous XPC call into a system framework (Keychain, file coordination, `UserDefaults` with a large plist).
- **Priority inversion**: main thread waits on work running at a lower QoS.
- **Unbounded work**: decoding a large JSON array, building a huge attributed string, a diff over thousands of items.

Time Profiler shows the CPU case. For the waiting case, look at the thread state (blocked) and use the **System Trace** template, which shows thread states, system calls and which thread unblocked yours.

### Launch time

There are three launch kinds: **cold** (process not in memory, nothing cached, after reboot or long idle), **warm** (process not running, but its pages and dyld caches are partially in memory) and **resume** (app was suspended, not a launch at all). Apple's guidance is to reach the first frame in **under 400 ms**, which leaves room for the system's launch animation.

```mermaid
flowchart LR
  K["Kernel: exec, map binary"] --> DY["dyld: load dylibs, fixups"]
  DY --> OBJ["ObjC runtime setup"]
  OBJ --> INIT["Static initialisers and +load"]
  INIT --> MAIN["main and UIApplicationMain"]
  MAIN --> DEL["App delegate and scene setup"]
  DEL --> FF["First frame committed"]
  FF --> EXT["Extended launch: content usable"]
```

**Pre-main** (before `main` runs):

- **dyld loads every dynamic library** your binary links, recursively. System frameworks come from the shared cache and are cheap. Your own embedded dynamic frameworks are not; each costs time to open, map, verify the code signature and bind.
- **Fixups**: rebasing pointers (because of ASLR) and binding symbols to other images. **Chained fixups** (deployment target iOS 13.4+) and page-in linking (iOS 16+) make this much cheaper, but the number of images still matters.
- **Objective-C runtime setup**: registering classes, categories and selectors.
- **Initialisers**: `+load` methods, C++ static constructors and `__attribute__((constructor))` functions run here, on the main thread, before your first line of `main`. Swift globals and `static let` are **lazy** and do not run here.

**Post-main**: `UIApplicationMain`, `application(_:didFinishLaunchingWithOptions:)`, scene connection, the root view controller or SwiftUI `App` body, and layout and render of the first frame. This is usually where most time goes in a mature app: SDK initialisation, dependency container setup, synchronous disk reads, feature flag fetches, database migrations.

**Prewarming** (iOS 15+): the system may create your process ahead of the user tapping the icon, then suspend it. Apple's current documentation says it stops after loading your libraries, before any app code runs; earlier versions said it ran up to, but not including, `UIApplicationMain`. So process start, and possibly pre-main code, can come long before the user launches. Never measure launch from the process start time or a timestamp taken in a static initialiser, and never assume pre-main code has a UI or protected data available.

### Reducing dynamic library cost: mergeable libraries

Modular codebases often end up with dozens of dynamic frameworks because they are convenient for development (faster incremental builds, shared between app and extensions). Each costs launch time. Options:

- Link modules **statically** into the app binary (Swift packages are static by default unless declared `.dynamic`).
- **Mergeable libraries** (Xcode 15+): build frameworks as dynamic in Debug for fast iteration, and let the linker **merge** them into the app binary in Release. Set `MERGED_BINARY_TYPE = automatic` on the app target, or mark specific frameworks with `MERGEABLE_LIBRARY = YES` and use `manual`.
- Keep a dynamic framework only where it is shared between the app and several extensions and the size saving is worth it.

### The Instruments you actually use

| Instrument or template | Question it answers | Reading tips |
| --- | --- | --- |
| **Time Profiler** | Where is CPU time going? | Sampling profiler (a stack sample per thread every 1 ms by default). Filter to the main thread, invert the call tree, hide system libraries to see your frames, then un-hide to see what the system was doing for you |
| **Animation Hitches** | Which frames were late and why? | Shows each hitch, whether it was commit or render, and the main-thread work during it |
| **Hangs** track | Where did the main thread stop responding? | Combine with Time Profiler (busy) or System Trace (blocked) |
| **SwiftUI** (Xcode 26+) | Which view bodies update, how often and why? | Long View Body Updates and Long Representable Updates lanes; the Cause and Effect graph shows which state change caused an update |
| **Allocations** | What is allocated, by whom, and is it growing? | Use **Mark Generation** around a repeated action (open and close a screen); growth that survives every generation is abandoned memory |
| **Leaks** | Unreachable allocations | Only finds memory with no references. A retain cycle that is still reachable from a cache is not a leak to this tool |
| **VM Tracker** | Dirty, compressed and clean memory by region | See the memory topic for footprint |
| **Network** (HTTP Traffic) | What requests ran, when, how long, with what payload? | Useful for N+1 request bugs and waterfalls at launch |
| **Core Data** | Fetches, saves, faults, cache misses | Faults firing in `cellForRowAt` are a classic hitch source |
| **Swift Concurrency** (Swift Tasks, Swift Actors; Swift Executors in Xcode 27) | How many tasks exist, their states, which actor queues are backed up | Tasks stuck in "suspended" or a long actor queue point to contention or a missing `await` boundary |
| **System Trace** | Thread states, syscalls, context switches, priority | The tool for "main thread blocked waiting on something" |
| **App Launch** | Launch phases with a Time Profiler and thread states | Profiles a cold launch from process creation to first frame |
| **Power Profiler** (Xcode 26+) | CPU, GPU, display and networking power impact | See the energy topic |

Always profile:

- A **Release** build (the Profile action uses Release by default). Debug Swift is often ten times slower and lies about hotspots.
- On a **real device**, ideally the oldest you support. The Simulator runs on a Mac CPU and a different GPU path.
- With a device that is **not thermally throttled** and not charging from a hot cable, and after a couple of warm-up runs for anything except cold launch.

### Signposts and Points of Interest

Instruments knows nothing about your business logic. **Signposts** mark your own intervals and events in the trace so that "feed load took 900 ms" shows up next to the CPU samples.

- `OSSignposter` (iOS 15+) is the modern Swift API: `beginInterval`, `endInterval`, `emitEvent`, and `withIntervalSignpost`.
- Use the **Points of Interest** category (`OSLog.Category.pointsOfInterest`) and your intervals appear in the Points of Interest track of every template automatically.
- Signposts are cheap when nobody is recording (a few nanoseconds to check if the log is enabled), so you can leave them in Release builds.
- XCTest can measure signpost intervals with `XCTOSSignpostMetric`, so the same marks feed your performance tests.

### Production metrics: MetricKit and the Organizer

Instruments shows what happens on your device. Real users have older devices, full disks, bad networks and Low Power Mode.

- The **Xcode Organizer** shows aggregated metrics from users who share analytics: launch time, hang rate, scrolling hitch rate, memory, disk writes, battery usage and terminations, split by device and version, with **regression** flags and **Hangs** and **Disk Writes** reports grouped by stack.
- **MetricKit** delivers the same kind of data to your app: `MXMetricPayload` about once a day (launch histograms in `MXAppLaunchMetric`, hang time histogram in `MXAppResponsivenessMetric`, hitch ratio in `MXAnimationMetric`, peak memory, exits by reason in `MXAppExitMetric`) and `MXDiagnosticPayload` (hang, crash, CPU exception and disk write exception diagnostics with call stacks; delivered promptly since iOS 15). You upload them to your own backend and slice them by app version, feature flag and cohort, which the Organizer cannot do. These `MX` types are the older API: in the iOS 27 SDK, `MetricManager` replaces `MXMetricManager` and delivers `MetricReport` and `DiagnosticReport` values as async sequences.

## Code examples

### Signposts around a feed load

```swift
import os

enum Perf {
    static let signposter = OSSignposter(
        subsystem: "com.example.app",
        category: .pointsOfInterest   // shows in the Points of Interest track
    )
}

struct FeedLoader {
    let api: FeedAPI
    let decoder = JSONDecoder()

    func load() async throws -> [Post] {
        let id = Perf.signposter.makeSignpostID()
        let state = Perf.signposter.beginInterval("Feed load", id: id)
        defer { Perf.signposter.endInterval("Feed load", state) }

        let data = try await api.fetchFeed()
        Perf.signposter.emitEvent("Feed bytes received", id: id, "\(data.count) bytes")

        // Decode inside its own interval so Instruments separates network from parsing.
        return try Perf.signposter.withIntervalSignpost("Decode feed", id: id) {
            try decoder.decode([Post].self, from: data)
        }
    }
}
```

### Keeping heavy work off the main actor

```swift
import SwiftUI

@MainActor
@Observable
final class ReportViewModel {
    private(set) var rows: [ReportRow] = []

    func load(raw: Data) async {
        // ❌ Runs on the main actor: Task inherits the caller's isolation.
        // Task { rows = try parseReport(raw) }

        // ✅ The parse runs on the concurrent pool, only the assignment is on main.
        let parsed = await Self.parse(raw)
        rows = parsed
    }

    @concurrent   // Swift 6.2+: explicitly leave the caller's actor
    nonisolated static func parse(_ data: Data) async -> [ReportRow] {
        (try? JSONDecoder().decode([ReportRow].self, from: data)) ?? []
    }
}

struct ReportRow: Decodable, Sendable, Identifiable {
    let id: Int
    let title: String
}
```

Before Swift 6.2 (or without approachable concurrency), a `nonisolated async` function already ran on the concurrent pool. With `NonisolatedNonsendingByDefault` enabled it runs on the caller's actor, which is why `@concurrent` is there.

### A MetricKit subscriber

```swift
import MetricKit
import os

final class MetricsCollector: NSObject, MXMetricManagerSubscriber {
    private let log = Logger(subsystem: "com.example.app", category: "metrics")
    private let uploader: MetricsUploader

    init(uploader: MetricsUploader) {
        self.uploader = uploader
        super.init()
        MXMetricManager.shared.add(self)   // keep a strong reference for the app's lifetime
    }

    // About once a day: aggregated metrics for the previous 24 hours.
    func didReceive(_ payloads: [MXMetricPayload]) {
        for payload in payloads {
            if let launch = payload.applicationLaunchMetrics {
                log.info("Launch histogram buckets: \(launch.histogrammedTimeToFirstDraw.totalBucketCount)")
            }
            uploader.upload(json: payload.jsonRepresentation(), kind: "metrics")
        }
    }

    // Hang, crash, CPU and disk-write diagnostics with call stacks.
    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            uploader.upload(json: payload.jsonRepresentation(), kind: "diagnostics")
        }
    }
}

protocol MetricsUploader {
    func upload(json: Data, kind: String)
}
```

This is the API for iOS 26 and earlier. On iOS 27, create one `MetricManager`, keep it for the app's lifetime, and iterate it in long-lived tasks: `for await report in manager.metricReports` and `for await report in manager.diagnosticReports`. Reports are `Codable`, so `JSONEncoder` replaces `jsonRepresentation()`.

### Making a shadow cheap for the render server

```swift
import UIKit

final class CardView: UIView {
    override func layoutSubviews() {
        super.layoutSubviews()
        layer.cornerRadius = 12
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.15
        layer.shadowRadius = 8
        layer.shadowOffset = CGSize(width: 0, height: 4)
        // ✅ Without this, the render server must render the layer offscreen
        // to discover its shape before it can draw the shadow, every frame.
        layer.shadowPath = UIBezierPath(
            roundedRect: bounds,
            cornerRadius: layer.cornerRadius
        ).cgPath
    }
}
```

### A scrolling performance checklist

Use this as a checklist in code review for any list or grid:

1. Cells are reused, and configuration does no I/O, no parsing and no date formatter creation.
2. Images are decoded and downsampled off the main thread to the cell's pixel size, and cached decoded (see the memory topic).
3. Self-sizing cells have cheap, unambiguous constraints, or heights are cached per item.
4. Prefetching (`prefetchItemsAt` in `UICollectionViewDataSourcePrefetching`) starts image and data work before cells appear; prefetch is cancelled in `cancelPrefetchingForItemsAt`.
5. Diffable data source snapshots are applied with `animatingDifferences` only when needed, and reconfigure (`reconfigureItems`) instead of reload where identity is unchanged.
6. Shadows have a `shadowPath`; no `masksToBounds` plus shadow on the same layer; no stacked blur views.
7. Text is not measured twice per pass; attributed strings are built once per model, not per configure.
8. In SwiftUI, rows have stable identity, small bodies, and do not read observable state they do not display.
9. The list was profiled with Animation Hitches on the oldest supported device, and the hitch ratio is under 5 ms/s.

## Pitfalls and interview traps

> [!TRAP]
> "I profiled in the Simulator and it was fine." The Simulator uses the Mac's CPU, memory and GPU. Hitches, launch time and memory limits are only meaningful on a device, in a Release build.

> [!TRAP]
> "`Task { }` moves the work off the main thread." A `Task` created from main-actor code inherits main-actor isolation. A synchronous heavy function inside it still runs on main. Use a `nonisolated` (and in Swift 6.2+ `@concurrent`) async function, `Task.detached`, or a dedicated actor.

> [!TRAP]
> "Leaks shows nothing, so we have no memory problem." Leaks only finds memory that is unreachable. Abandoned memory (an ever-growing cache, a view controller kept by a singleton's array) is still reachable. Use Allocations with Mark Generation.

> [!WARNING]
> Time Profiler samples, it does not trace. A function that takes 0.5 ms but runs 10,000 times per scroll looks the same as one that takes 5 s once. Read the call tree as "where did time go", then use signposts or counters to understand frequency.

> [!TRAP]
> "Swift `static let` slows down pre-main." Swift globals and static properties are initialised lazily on first access with `swift_once`. The pre-main cost comes from Objective-C `+load`, C++ static constructors and the number of dynamic libraries.

> [!WARNING]
> Measuring launch from a timestamp captured in a static initialiser or `main` is wrong with prewarming: the process can be created long before the user taps the icon. Use the App Launch instrument, `XCTApplicationLaunchMetric` and MetricKit's time-to-first-draw.

## Interview questions

### Q1. What is the frame budget on iOS, and what is a hitch?

The frame budget is the time you have to produce each frame before the next display refresh: 16.67 ms at 60 Hz and 8.33 ms at 120 Hz on ProMotion devices. ProMotion is variable, so the system can lower the rate when nothing moves and raise it for scrolling and animations; `CADisplayLink.preferredFrameRateRange` lets you ask for a range.

A hitch is a frame that appears on screen later than expected. The user sees a stutter during a scroll, a transition or an animation. Hitches are measured as **hitch time**: how many milliseconds late the frame was. Because the refresh rate varies, a single "dropped frame" count is not comparable across devices, so Apple uses the hitch time ratio (milliseconds of hitch per second of motion).

The budget is shared: your app's commit phase and the render server's work each need to fit in roughly one frame, because they are pipelined. A frame can be late because your main thread took too long, or because the render server and GPU did.

### Q2. What is the difference between a commit hitch and a render hitch?

A **commit hitch** happens in your process. The main thread took too long to finish the Core Animation transaction: layout, drawing, image decoding and encoding the layer tree. Causes are expensive `layoutSubviews`, Auto Layout with many or ambiguous constraints, synchronous image decoding in `cellForItemAt`, building attributed strings, or a SwiftUI body that recomputes a large subtree.

A **render hitch** happens in the render server and GPU. Your commit was on time, but the layer tree was expensive to render. The classic cause is **offscreen rendering**: shadows without `shadowPath`, masks, rounded corners with `masksToBounds` over complex content, group opacity and stacked visual effect views. Each forces a separate render target.

You tell them apart with the **Animation Hitches** template, which labels each hitch and shows the main thread and render server tracks. The fixes differ: commit hitches need less main-thread work per frame; render hitches need a simpler layer tree, explicit shadow paths, or rasterisation of static content.

### Q3. What is the hitch time ratio and what values are acceptable?

Hitch time ratio is total hitch time divided by the duration of the motion, in milliseconds per second. If a 2-second scroll had 30 ms of hitches, the ratio is 15 ms/s.

Apple's guidance: **under 5 ms/s** is good and hard to notice; **5 to 10 ms/s** is noticeable; **over 10 ms/s** is critical and the scroll feels broken.

It is better than frame counting because it is independent of refresh rate and duration, and because it counts milliseconds late, not frames, a long hitch weighs more than a tiny one. You see it in Instruments (Animation Hitches), in XCTest performance tests with `XCTOSSignpostMetric.scrollingAndDecelerationMetric` and, on iOS 26+, `XCTHitchMetric`, and in production in the Organizer's Scrolling metric and MetricKit's `MXAnimationMetric`.

> [!SENIOR]
> Put the ratio on a dashboard per screen and per device class. A team that tracks "home feed hitch ratio on the oldest supported iPhone" catches regressions from a new card design before users do.

### Q4. What is the difference between a hitch and a hang? How do you find each?

A **hitch** is a late frame during motion: the app is responsive but animation stutters. A **hang** is the main thread not responding to input for a noticeable time; Apple reports hangs of **250 ms** or longer.

Finding hitches: Animation Hitches template in Instruments, scroll performance tests, Organizer Scrolling metric.

Finding hangs: the Hangs track in Instruments, Hang Detection in the device's Developer settings, Thread Performance Checker in the scheme, and in production the Organizer's Hangs report and MetricKit's `MXHangDiagnostic`, which include main-thread call stacks.

The important distinction inside hangs is **busy versus blocked**. If the main thread is busy, Time Profiler shows the hot code. If it is blocked (waiting on a lock, a semaphore, `DispatchQueue.sync`, a synchronous IPC call into a system service), Time Profiler shows almost nothing on main; you need System Trace to see the thread state and what it waited for. Many production hangs are the blocked kind.

### Q5. Walk me through how Time Profiler works and how you read it.

Time Profiler is a **sampling** profiler. At a fixed interval (1 ms by default, with a high-frequency option) it records the call stack of every running thread. The call tree aggregates those samples, so a function's weight is how many samples it appeared in, which approximates CPU time.

How I read it:

1. Profile a Release build on a device, record only the interaction I care about, and select that time range in the timeline.
2. **Separate by thread** and focus on the main thread for UI problems.
3. **Invert call tree** to see the heaviest leaf functions first, then expand to find which of my functions called them.
4. **Hide system libraries** to collapse framework frames into the app frame that called them, then turn it off again to see what the framework was doing (often image decoding, text layout or Auto Layout).
5. Use signposts to align samples with my own intervals.

Limits: it shows CPU time, not waiting time, so a blocked thread is invisible; it cannot tell you how many times a cheap function ran; and inlining in optimised builds can attribute time to the caller. For blocked threads I switch to System Trace.

### Q6. What are signposts and why use Points of Interest?

Signposts are lightweight log events that Instruments can display as intervals and markers. You create them with `OSSignposter` (iOS 15+) or the older `os_signpost` functions. An interval has a begin and end with an ID so overlapping intervals are matched correctly; an event is a single point in time.

Using the **Points of Interest** category makes them appear in a dedicated track in every Instruments template, so you do not have to add a custom instrument. You can then select "Feed load" and see exactly which CPU samples, network requests and hitches happened inside it.

They are designed to be cheap: when no tool is recording, a signpost call checks whether the log is enabled and returns. That means you can ship them in Release and use the same intervals in `XCTOSSignpostMetric` performance tests. I instrument launch milestones, screen loads, and expensive operations like decoding and diffing.

### Q7. What happens during app launch before `main` runs, and what makes it slow?

The kernel creates the process and maps the executable, then **dyld** takes over:

1. Loads every dynamic library the app links, recursively. System frameworks come from the dyld shared cache and are cheap; embedded frameworks must be opened, mapped and signature-checked.
2. Applies **fixups**: rebases internal pointers for ASLR and binds symbols to other images. Chained fixups and page-in linking (iOS 16+) made this cheaper, but the cost still scales with images and symbols.
3. Sets up the **Objective-C runtime**: registers classes, categories and selectors.
4. Runs **initialisers**: Objective-C `+load`, C++ static constructors and `__attribute__((constructor))` functions.

Slow pre-main usually means too many embedded dynamic frameworks or initialisers that do real work (a `+load` that swizzles and reads a file, an SDK that starts itself in a constructor). Swift globals are lazy and are not part of this.

Fixes: link statically or use **mergeable libraries**, move `+load` work to `+initialize` or explicit setup, remove unused frameworks. Measure with the App Launch template, not with timestamps, because of prewarming.

### Q8. How do you reduce post-main launch time in a large app?

Treat launch as a budget with a critical path. Only what is needed to show the first meaningful screen stays on it.

1. **Measure**: App Launch template, signposts at each milestone (delegate start, container ready, first screen created, first frame, content shown), MetricKit time-to-first-draw percentiles.
2. **Classify** each piece of startup work: needed before first frame, needed before first interaction, or can wait.
3. **Defer**: initialise analytics, crash reporting extras, remote config refresh, prefetching and non-critical SDKs after the first frame or lazily on first use. Many third-party SDKs offer a deferred start.
4. **Avoid synchronous I/O** on main: large `UserDefaults` reads, Keychain queries, database migrations, reading big JSON from the bundle.
5. **Show cached content** first and refresh in the background rather than waiting for the network.
6. **Lazy dependency container**: resolve services on first use instead of building the whole graph eagerly.

Then guard it: a launch test with `XCTApplicationLaunchMetric`, and an owner for the launch budget so that new SDKs need a reason to sit on the critical path.

### Q9. What does this code do to the main thread?

```swift
@MainActor
final class ImageViewModel {
    var image: UIImage?

    func load(url: URL) {
        Task {
            let data = try Data(contentsOf: url)   // remote URL
            image = UIImage(data: data)
        }
    }
}
```

It blocks the main thread. The `Task` inherits the `@MainActor` isolation of `load`, so its body runs on the main actor. `Data(contentsOf:)` is synchronous: for a remote URL it waits for the whole download on main, which is a hang that can last seconds. `UIImage(data:)` then decodes lazily at first draw, which may cause a commit hitch too.

The fix is to use `URLSession.shared.data(from:)`, which suspends instead of blocking, and to decode and downsample off the main actor in a `nonisolated` (and in Swift 6.2+ `@concurrent`) function, assigning only the result on main:

```swift
func load(url: URL) async throws {
    let (data, _) = try await URLSession.shared.data(from: url)
    image = await Self.decode(data)
}

@concurrent nonisolated static func decode(_ data: Data) async -> UIImage? {
    UIImage(data: data)?.preparingForDisplay()
}
```

### Q10. How do you diagnose SwiftUI performance problems?

SwiftUI performance problems are almost always **too many body evaluations** or **expensive body evaluations**.

Tools:

- The **SwiftUI instrument** (Xcode 26+) shows view body updates over time, highlights long view body updates and long representable updates, and its Cause and Effect graph shows which state change triggered which updates. Earlier Xcode versions have the older View Body and View Properties instruments.
- `Self._printChanges()` inside a body, in Debug only, prints which property caused that body to run.
- Time Profiler for the cost inside a body.

Common causes and fixes:

- A view reads a large observable object and re-runs for unrelated changes. With `@Observable` (iOS 17+), tracking is per property read, so split views so each reads only what it shows.
- Expensive work in `body` (formatters, sorting, filtering). Move it to the model and cache.
- Unstable identity in `ForEach` (`id: \.self` on mutable values, or new UUIDs each time) makes SwiftUI destroy and recreate rows.
- `AnyView` and large conditional trees that hide structure.
- Before Xcode 27, an `@Observable` object created inline in `@State` was re-initialised on every parent re-init (only the first instance was kept, but the init cost ran). Built with Xcode 27, `@State` is a macro and creates it once per view lifetime, back-deployed to iOS 17.

### Q11. What does the Swift Concurrency instrument show you?

The Swift Concurrency template has two main instruments. **Swift Tasks** shows how many tasks are alive, running, suspended or waiting over time, and a task forest that links child tasks to parents, with the creation backtrace of each task. **Swift Actors** shows each actor's queue: how many jobs are waiting to run on it and how long they waited. Xcode 27 adds **Swift Executors**, which shows work on the main actor, the global concurrent executor and custom executors.

What I use it for:

- **Actor contention**: a long queue on one actor (often the main actor or a shared "database actor") means work is serialised. Fix by making read paths `nonisolated` where the state is immutable, splitting the actor, or moving CPU work out of it.
- **Task explosion**: thousands of tasks from an unbounded `for` loop of `Task { }`. Fix with a task group that limits concurrency.
- **Unexpected main-actor work**: tasks that should be on the pool showing on main because they inherited isolation.
- **Leaked tasks**: tasks still suspended long after the screen closed, usually an `AsyncStream` that is never finished or a task never cancelled.

### Q12. How do you build a scrolling performance checklist for `UICollectionView`?

I check the work per cell, per frame:

1. **Configuration is cheap**: no I/O, parsing, formatter creation or synchronous Core Data faults in `cellForItemAt` or the cell registration handler.
2. **Images**: downsampled to the cell's pixel size and decoded off main, cached decoded, cancelled on reuse.
3. **Layout**: compositional layout with estimated sizes, simple self-sizing constraints, cached heights where content is expensive to measure.
4. **Prefetching**: data and images start in `prefetchItemsAt` and are cancelled in `cancelPrefetchingForItemsAt`.
5. **Updates**: diffable snapshots applied without unnecessary animations, `reconfigureItems` (iOS 15+) instead of `reloadItems` so the cell is reused rather than recreated.
6. **Rendering**: shadow paths, no masks over dynamic content, opaque backgrounds where possible, no nested blur.

Then I verify, not guess: Animation Hitches on the oldest supported device and a scroll performance test with a hitch metric in CI.

### Q13. Instruments, Organizer, MetricKit: when do you use which?

They answer different questions.

- **Instruments** is for **diagnosis**: you reproduce a problem on your device and see exactly why it happens, down to the call stack and thread state. It cannot tell you how often users hit it.
- The **Xcode Organizer** is for **trend and triage**: aggregated metrics from consenting users per app version and device, with regression detection and top hang, disk write and crash signatures. It costs nothing to adopt but you cannot slice it by your own dimensions.
- **MetricKit** is the **raw data** behind similar metrics, delivered to your app so you can send it to your own backend and join it with your data: app version, feature flags, A/B cohort, account type. It also gives you diagnostics with stacks for hangs and exceptions.

A mature workflow: MetricKit or the Organizer flags that launch p90 rose 20% on 5.12; you split by flag cohort in your dashboard and find the new onboarding SDK; you reproduce with the App Launch template and fix; the next release's metrics confirm it.

### Q14. How would you keep performance from regressing in a team of 20 iOS engineers?

Fixing performance once is easy; keeping it is the senior problem. I set up four layers:

1. **Budgets with owners**: cold launch p90, home feed hitch ratio, memory high-water mark, app download size. Each has a number and a named owner.
2. **Automated checks in CI**: XCTest performance tests for launch (`XCTApplicationLaunchMetric`) and key scrolls (signpost or hitch metrics), run on a dedicated real device on a nightly schedule because results on shared CI simulators are noisy. Size checks on every pull request with the app thinning size report.
3. **Production monitoring**: MetricKit uploaded to our analytics, dashboards per version and device class, alerts on regressions in the first days of a phased release.
4. **Review culture**: a checklist for lists and images, signposts required around new expensive features, and a rule that new SDKs at launch need sign-off.

> [!SENIOR]
> Performance tests on shared CI machines produce noisy numbers. Run them on dedicated devices, compare against a rolling baseline with a tolerance, and track trends rather than failing a pull request on one run. Otherwise the team learns to ignore red builds.

### Q15. Tell me about a performance problem you diagnosed. (Model answer)

A strong answer follows **symptom, measurement, root cause, fix, verification, prevention**. For example:

"After we added author avatars and a card shadow to our feed, support tickets mentioned stuttering on older phones. The Organizer showed the scrolling hitch ratio for that version jump from about 4 to 18 ms/s on older devices.

I recorded the feed scroll with Animation Hitches on the oldest supported iPhone. Most hitches were commit hitches. Time Profiler on the main thread during those frames showed image decoding in ImageIO under `CA::Layer::prepare_commit`: the avatars were full-size 1024 px JPEGs decoded lazily on main at first display. The remaining hitches were render hitches from the new card shadow without a `shadowPath`.

I moved decoding and downsampling to a background task using ImageIO thumbnails at the cell's pixel size, cached the decoded images, set an explicit shadow path, and cancelled loads on reuse. The hitch ratio on the same device dropped to about 3 ms/s, and the next release's Organizer data matched.

To prevent a repeat, we added a scroll performance test on a device in the nightly run and an image-loading rule to our review checklist."

Interviewers listen for numbers, the right instrument, distinguishing commit from render, and the prevention step.

## Problem solving

### Problem 1: A main-thread watchdog

Write a small watchdog for internal and beta builds that detects when the main thread is unresponsive for longer than a threshold and reports it, so you can catch hangs before users do. It must not itself cause work on the main thread beyond a tiny ping.

#### Solution

```swift
import Foundation
import os

/// Pings the main queue from a background thread. If the ping is not answered
/// within `threshold`, the main thread is busy or blocked: report a hang.
final class MainThreadWatchdog: @unchecked Sendable {
    private let threshold: TimeInterval
    private let onHang: @Sendable (TimeInterval) -> Void
    private let queue = DispatchQueue(label: "watchdog", qos: .utility)
    private let state = OSAllocatedUnfairLock(initialState: State())

    private struct State {
        var pingSent: Date?
        var reported = false
        var running = false
        var looping = false   // after stop(), the loop ends at its next tick
    }

    init(threshold: TimeInterval = 0.25,
         onHang: @escaping @Sendable (TimeInterval) -> Void) {
        self.threshold = threshold
        self.onHang = onHang
    }

    func start() {
        let alreadyLooping = state.withLock { state in
            state.running = true
            defer { state.looping = true }
            return state.looping
        }
        if !alreadyLooping { tick() }   // a second start() must not create a second loop
    }

    func stop() {
        state.withLock { $0.running = false }
    }

    private func tick() {
        let goesOn = state.withLock { state in
            state.looping = state.running
            return state.running
        }
        guard goesOn else { return }
        let now = Date()
        state.withLock { $0.pingSent = now; $0.reported = false }

        DispatchQueue.main.async { [weak self] in
            // Main thread answered: clear the ping.
            self?.state.withLock { $0.pingSent = nil }
        }

        queue.asyncAfter(deadline: .now() + threshold) { [weak self] in
            self?.check()
        }
    }

    private func check() {
        let pending: Date? = state.withLock { state in
            guard let sent = state.pingSent, !state.reported else { return nil }
            state.reported = true
            return sent
        }
        if let sent = pending {
            onHang(Date().timeIntervalSince(sent))
            // Wait for the main thread to recover before pinging again.
            queue.asyncAfter(deadline: .now() + threshold) { [weak self] in self?.check() }
            return
        }
        // If the previous ping was answered, send the next one.
        if state.withLock({ $0.pingSent == nil }) { tick() }
        else { queue.asyncAfter(deadline: .now() + threshold) { [weak self] in self?.check() } }
    }
}
```

The watchdog thread sends one tiny block to the main queue and checks after the threshold whether it ran. If not, it reports once per hang, with the time blocked so far, and waits for recovery. A hang shorter than two thresholds can fall between pings and be missed. Call `stop()` when the app enters the background, because time spent suspended would look like a hang. In a real tool `onHang` would capture the main thread's stack (with a crash reporting SDK or `thread_get_state` tooling); in production, prefer MetricKit's `MXHangDiagnostic`, which the system collects without any polling cost. `OSAllocatedUnfairLock` needs iOS 16+; on iOS 18+ you can use `Mutex` from the Synchronization module.

### Problem 2: Defer non-critical launch work until after the first frame

Your app delegate initialises eight services synchronously. Design a small launch scheduler that runs critical work before the first screen, then runs the rest after the first frame has been committed, with signposts so the effect is visible in Instruments.

#### Solution

```swift
import UIKit
import os

@MainActor
final class LaunchScheduler {
    enum Phase { case critical, afterFirstFrame, idle }

    private var work: [Phase: [(String, @MainActor () -> Void)]] = [:]
    private let signposter = OSSignposter(subsystem: "com.example.app", category: .pointsOfInterest)

    func add(_ name: String, phase: Phase, _ body: @escaping @MainActor () -> Void) {
        work[phase, default: []].append((name, body))
    }

    /// Call from application(_:didFinishLaunchingWithOptions:).
    func runCritical() {
        run(.critical)
    }

    /// Call from the root screen's viewDidAppear. SwiftUI's onAppear also works,
    /// but it runs before the first frame appears, so the yield below matters more.
    func scheduleDeferred() {
        // Yield the main queue so the first frame can be committed. This is not a
        // hard guarantee: confirm the order in an App Launch trace.
        DispatchQueue.main.async { [weak self] in
            self?.run(.afterFirstFrame)
            // Idle work is queued at low priority, but still runs on the main actor.
            Task(priority: .background) { @MainActor [weak self] in
                self?.run(.idle)
            }
        }
    }

    private func run(_ phase: Phase) {
        for (name, body) in work[phase] ?? [] {
            let state = signposter.beginInterval("Launch task", "\(name)")
            body()
            signposter.endInterval("Launch task", state)
        }
        work[phase] = nil
    }
}

// Usage in the app delegate:
// scheduler.add("Crash reporting", phase: .critical) { CrashReporter.start() }
// scheduler.add("Analytics", phase: .afterFirstFrame) { Analytics.start() }
// scheduler.add("Warm image cache", phase: .idle) { ImageCache.shared.warm() }
```

Crash reporting stays critical so you capture launch crashes. Analytics and remote config move after the first frame, and cache warming becomes idle work. The signposts let you compare before and after in the App Launch template. Note that `idle` work isolated to the main actor still runs on main, just later; truly heavy idle work should be `nonisolated` and run on the pool.

### Problem 3: Find the bug

A teammate reports that this list hitches badly on older devices even though "the images are cached". Find the problems.

```swift
final class PhotoCell: UICollectionViewCell {
    let imageView = UIImageView()

    func configure(with url: URL, cache: NSCache<NSURL, NSData>) {
        if let data = cache.object(forKey: url as NSURL) {
            imageView.image = UIImage(data: data as Data)
        }
        contentView.layer.cornerRadius = 16
        contentView.layer.masksToBounds = true
        layer.shadowOpacity = 0.2
        layer.shadowRadius = 10
    }
}
```

#### Solution

1. The cache stores **encoded** data, so every configure creates a new `UIImage` that is decoded lazily on the main thread at first render, at full resolution. That is a commit hitch per cell appearance. Cache decoded, downsampled `UIImage`s (prepared with `preparingForDisplay()` or ImageIO thumbnails off main), keyed by URL plus target size.
2. The shadow has no `shadowPath`, so the render server renders each cell offscreen to compute the shape: render hitches. Set `layer.shadowPath` in `layoutSubviews`.
3. Corner radius with `masksToBounds` on `contentView` clips a whole subtree, which can need an offscreen pass per cell. Rounding only the image view (one layer with its own contents) is usually cheaper; or pre-render rounded images once.
4. Missing reuse handling: no cancellation of an in-flight load and no reset of `image` in `prepareForReuse`, which can show wrong images.

## Recap

- Frame budget: 16.67 ms at 60 Hz, 8.33 ms at 120 Hz. Your commit and the render server's work are pipelined and each must fit.
- Commit hitch: main thread too slow (layout, drawing, decoding). Render hitch: render server or GPU too slow (offscreen passes, shadows without paths, masks).
- Hitch ratio under 5 ms/s is good, over 10 ms/s is critical. Hangs are 250 ms or more of unresponsive main thread; check busy (Time Profiler) versus blocked (System Trace).
- Launch: pre-main is dyld, fixups, ObjC setup and initialisers; reduce dynamic frameworks (mergeable libraries) and `+load` work. Post-main is usually the bigger cost: defer everything not needed for the first screen.
- Prewarming can create the process early, so measure with App Launch, `XCTApplicationLaunchMetric` and MetricKit.
- Pick the instrument by question: Time Profiler, Animation Hitches, SwiftUI, Allocations with generations, Leaks, Network, Core Data, Swift Concurrency, System Trace.
- Signposts in Points of Interest connect traces to your code and feed performance tests.
- Production truth comes from the Organizer and MetricKit; keep it with budgets, device-based CI tests and dashboards.
