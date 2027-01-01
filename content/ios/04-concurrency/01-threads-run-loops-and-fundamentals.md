---
title: Threads, Run Loops & Concurrency Fundamentals
summary: Processes, threads, the main thread rule, how the run loop drives events, layout and drawing, and which concurrency tool fits which job.
level: core
tags: [ios, concurrency, threads, run-loop, main-thread, core-animation, gcd]
checked: 2026-12-23
---

## Overview

Every concurrency question in an iOS interview eventually lands on the same few ideas: what a thread is, why UIKit and SwiftUI insist on the main thread, and what the main thread is actually doing when it is "idle". The answer to the last one is the **run loop**, and it explains a surprising number of everyday bugs:

- A `Timer` that stops ticking while the user scrolls.
- A view change made on a background thread that appears seconds later, or never.
- `layoutSubviews` and `draw(_:)` running "later" instead of when you set a property.
- Combine pipelines that deliver late when you use `RunLoop.main` as a scheduler.
- Hangs, watchdog kills and "the app froze but there is no crash".

Interviewers start here because GCD, `OperationQueue` and Swift Concurrency are all built on top of threads, and the main actor is built on top of the main queue, which is serviced by the main run loop. If you can explain that stack from the bottom up, every later answer sounds grounded.

This topic covers the fundamentals. The next topics go deep on GCD queues and QoS, groups, barriers and semaphores, and `OperationQueue`. Swift Concurrency (async/await, tasks, actors, `Sendable`) has its own topics later in this section.

## How it works under the hood

### Processes, threads and what they share

A **process** is a running program with its own virtual address space, file descriptors and Mach ports. On iOS each app is one process in its own sandbox. A **thread** is a path of execution inside a process. All threads of a process share the heap, globals and open files, and each thread has its own:

- **Stack** for local variables and call frames. On iOS the main thread gets about 1 MB and secondary threads 512 KB by default (you can change it with `Thread.stackSize` before starting a thread).
- **Registers and program counter**, saved and restored by the kernel on every context switch.
- **Thread-local storage**, for example the current autorelease pool, the current run loop and `Thread.current.threadDictionary`.

Under Foundation, every thread is a POSIX `pthread` backed by a Mach thread in the XNU kernel. The kernel scheduler decides which thread runs on which core and for how long. Apple silicon has performance and efficiency cores; the thread's **quality of service** is one of the main inputs into where it runs and how much CPU and I/O priority it gets.

Creating a thread is not free: a kernel object, a reserved stack, and scheduling work on every switch. That cost is the reason GCD and Swift Concurrency use **pools** of reusable threads instead of one thread per task.

### Concurrency, parallelism, sync and async

| Term | Meaning | iOS example |
| --- | --- | --- |
| Concurrency | Several tasks are in progress over the same period. They may interleave on one core. | The main thread handling a touch while a download is in flight |
| Parallelism | Several tasks literally execute at the same instant on different cores | `DispatchQueue.concurrentPerform` resizing images on 6 cores |
| Synchronous | The caller waits until the work finishes | `queue.sync { }`, a blocking `Data(contentsOf:)` |
| Asynchronous | The caller continues; the result arrives later | `queue.async { }`, `URLSession` completion handlers, `await` |

Concurrency is about **structure** (how work is split and coordinated); parallelism is about **execution** (how many cores are used). An `async` call is not automatically parallel: `await` on the main actor still runs the code after it on the main thread.

### The main thread rule

UIKit, AppKit and SwiftUI views must be created, read and changed on the main thread. Three reasons, from shallow to deep:

1. **No locks inside UIKit.** UIKit's view hierarchy, responder chain and layout engine keep a lot of mutable state. Making every property access thread-safe would cost locks on hot paths that run thousands of times per frame. Apple chose a single-threaded model instead: one thread owns the UI, so no locks are needed.
2. **Events arrive on the main run loop.** Touches, keyboard input, accessibility and app lifecycle callbacks are delivered on the main thread by the main run loop. Handling them anywhere else would require cross-thread synchronisation for every event.
3. **Core Animation commits once per run loop turn.** Every layer change is recorded in an implicit `CATransaction` that belongs to the current thread. On the main thread, Core Animation commits that transaction at the end of the run loop iteration. A background thread usually has no running run loop, so its implicit transaction may be committed late or never. That is why "I set `label.text` on a background thread and it showed up five seconds later" is a classic symptom, and why the console sometimes prints a warning about a thread that exited with an uncommitted `CATransaction`.

Since Swift 5.5, UIKit types such as `UIView` and `UIViewController` are annotated `@MainActor`, and since the iOS 18 SDK SwiftUI's `View` protocol is `@MainActor` too. With strict concurrency checking (and in the Swift 6 language mode) the compiler finds many main thread violations before they become runtime surprises. In Swift 6 mode they are errors for your own `@MainActor` types, but for the API of UIKit and SwiftUI still only warnings, so read them.

A few UIKit-adjacent APIs are safe to use off the main thread, for example `UIImage`, `UIColor`, `UIFont`, `UIBezierPath` and `UIGraphicsImageRenderer`. Decoding and drawing images in the background and handing the result to the main thread is a standard optimisation.

### The run loop

A run loop is an event-processing loop attached to a thread. It waits for something to happen, handles it, and goes back to sleep. While it sleeps, the thread uses **no CPU**: it is parked in the `mach_msg` kernel trap waiting for a message on one of its ports.

There is at most one run loop per thread. Foundation's `RunLoop` wraps Core Foundation's `CFRunLoop`. The main thread's run loop is created and run for you by `UIApplicationMain`. A secondary thread's run loop is created lazily the first time you touch `RunLoop.current` or `CFRunLoopGetCurrent()`, and it does **nothing** until you run it.

#### Structure: modes, sources, timers and observers

```mermaid
flowchart TD
  RL["CFRunLoop: one per thread"] --> M1["Mode: kCFRunLoopDefaultMode"]
  RL --> M2["Mode: UITrackingRunLoopMode"]
  RL --> CM["Common modes set: default + tracking on the main thread"]
  M1 --> S0["Source0: signalled manually, e.g. UIKit event handling, performSelector"]
  M1 --> S1["Source1: Mach port based, wakes the thread, e.g. CADisplayLink ticks"]
  M1 --> T["Timers: Timer, performSelector afterDelay"]
  M1 --> O["Observers: entry, beforeTimers, beforeSources, beforeWaiting, afterWaiting, exit"]
```

- A **mode** is a named set of sources, timers and observers. The run loop always runs in exactly one mode, and only items registered in that mode are serviced.
- **Source0** sources are not port based. Someone marks them as signalled and wakes the run loop. `performSelector(onMainThread:)` and UIKit's internal event dispatch use them.
- **Source1** sources wrap a Mach port. A message on the port wakes the thread directly. Touches reach the app this way up to iOS 26: a private UIKit event-fetch thread receives them on a port, then signals a source0 on the main run loop for processing. In iOS 27 a private dispatch queue receives them instead.
- **Timers** (`Timer`, delayed `perform` calls) fire at or after their fire date. A `CADisplayLink` is also registered per mode, but it is driven by the display through a port, not by a run loop timer.
- **Observers** are callbacks for run loop activities. UIKit and Core Animation are big users of them.

Common modes:

| Mode | Swift name | Used for |
| --- | --- | --- |
| `kCFRunLoopDefaultMode` | `RunLoop.Mode.default` | Normal state of the main thread |
| `UITrackingRunLoopMode` | `RunLoop.Mode.tracking` | While a scroll view is tracking a finger or decelerating, UIKit runs the main loop in this mode |
| `kCFRunLoopCommonModes` | `RunLoop.Mode.common` | Not a real mode. A set: adding a timer to it adds it to every mode in the set (on the main thread, default and tracking) |

That is the full explanation of the **timer that stops while scrolling**: `Timer.scheduledTimer` adds the timer to the current run loop in the default mode. While the user drags a table view, UIKit switches the main run loop to the tracking mode, where the timer is not registered, so it does not fire until scrolling ends. Add the timer to `.common` and it fires in both.

#### One iteration of the loop

```mermaid
flowchart TD
  A["Notify observers: entry"] --> B["Notify: beforeTimers"]
  B --> C["Notify: beforeSources"]
  C --> D["Run blocks and signalled source0 sources"]
  D --> E{"Source1 message already waiting?"}
  E -- "Yes" --> H["Handle the wake-up"]
  E -- "No" --> F["Notify: beforeWaiting. CA commits the transaction here"]
  F --> G["Sleep in mach_msg until a port, timer or wake-up"]
  G --> G2["Notify: afterWaiting"]
  G2 --> H
  H --> I["Fire timers, drain the main dispatch queue, or handle the source1"]
  I --> J{"Stopped, timed out, or mode empty?"}
  J -- "No" --> B
  J -- "Yes" --> K["Notify: exit"]
```

Two details worth saying out loud in an interview:

- The **main dispatch queue** is serviced by the main run loop. When you call `DispatchQueue.main.async`, libdispatch wakes the main run loop through a port, and the run loop drains the main queue during the wake-up step. The main queue is serviced in the common modes, so main-queue blocks still run while the user scrolls.
- A run loop with **no sources and no timers** in the requested mode exits immediately. That is why `RunLoop.current.run()` on a fresh background thread returns at once unless you add a port or a timer first.

### How the main run loop drives events, layout and drawing

A touch on the screen travels through several processes before your code sees it. The digitiser reports to the system's HID event handling, the system decides which app is frontmost, and sends the event to that app over a Mach port. In the app, UIKit receives the message on a background thread and wakes the main run loop by signalling a source0. UIKit then converts the raw event into a `UIEvent`, hit-tests the window, and calls your gesture recognisers or `touchesBegan`.

Your handler then changes state: `view.frame = ...`, `label.text = ...`, `setNeedsLayout()`, `setNeedsDisplay()`. None of that renders immediately. It marks layers dirty inside the thread's implicit `CATransaction`.

Core Animation registers a run loop observer for `beforeWaiting` and `exit`. When the run loop is about to sleep, that observer commits the transaction:

1. **Layout**: layers marked as needing layout run `layoutSublayers`, which calls `layoutSubviews` on views, top down. Auto Layout's engine solves constraints here.
2. **Display**: layers marked as needing display call `display`, which calls `draw(_:)` for views that implement it, producing backing images.
3. **Prepare**: images are decoded if needed.
4. **Commit**: the layer tree is encoded and sent to the **render server**, a separate system process that composites the frame with the GPU and presents it on the next vsync.

The run loop also puts an autorelease pool around each piece of your code that it calls, which is why autoreleased objects on the main thread are released at the latest when the iteration ends. (Older articles describe UIKit observers that push and pop one pool per iteration. iOS 26 and 27 have no such observers.)

```mermaid
sequenceDiagram
  participant Sys as "System event server"
  participant RL as "Main run loop"
  participant App as "UIKit and your code"
  participant CA as "Core Animation observer"
  participant RS as "Render server"
  Sys->>RL: "Mach message: touch, received by UIKit off the main thread"
  RL->>App: "source0: sendEvent"
  App->>App: "Change state, setNeedsLayout, setNeedsDisplay"
  RL->>CA: "beforeWaiting"
  CA->>App: "layoutSubviews, draw"
  CA->>RS: "Commit layer tree"
  RS->>RS: "Composite on GPU, present at vsync"
  RL->>RL: "Sleep in mach_msg"
```

The consequences:

- All the changes you make in one run loop turn are rendered together. Setting a frame twice in a row costs one layout, not two.
- If your handler takes 200 ms, the commit happens 200 ms late, the render server misses about 12 frames at 60 Hz (24 at 120 Hz), and the user sees a hitch.
- `layoutIfNeeded()` forces the layout step now, synchronously, which is what you do inside an animation block.
- `CATransaction.flush()` forces a commit outside the normal cycle; you rarely need it, but it explains how background threads with no run loop eventually get their changes out.

### Thread explosion

If you hand blocking work to a concurrent system and each blocked unit occupies a thread, the system creates more threads to keep the CPUs busy. That is **thread explosion**:

- GCD sees that a worker thread is blocked (in `sleep`, a semaphore wait, synchronous I/O) and brings up another one, up to a per-process limit.
- Each new thread costs a stack (512 KB reserved), kernel memory, and context switches. With dozens of threads on a six-core phone, the CPUs spend time switching rather than working.
- When the pool limit is reached, work that would unblock the waiting threads cannot get a thread to run on, and the process deadlocks.

Swift Concurrency avoids this by design: its global executor uses a cooperative pool with at most one thread per CPU core, and tasks must never block a thread; they suspend instead. That design is why blocking primitives such as `DispatchSemaphore.wait` inside an async function are so dangerous (covered in the next topics).

### Main Thread Checker and related tools

| Tool | Catches | How it works |
| --- | --- | --- |
| Main Thread Checker | UIKit, AppKit and some other framework calls made off the main thread | A dynamic library loaded at launch replaces main-thread-only methods with versions that first check the current thread. On by default for debug runs in Xcode. Overhead is small (around 1 to 2 percent) |
| Thread Sanitizer (TSan) | Data races: two threads touching the same memory without synchronisation, at least one writing | Compiler instrumentation of every memory access plus a runtime that tracks happens-before. Slows the app 2 to 20 times, so use it in tests and debug sessions |
| Thread Performance Checker | Priority inversions and non-UI work on the main thread that risks hangs | Runtime diagnostics in Xcode, shown as purple issues |
| Hang reporting | The main run loop not responding for 250 ms or more | Xcode Organizer hang reports, MetricKit hang diagnostics, on-device hang detection in Developer settings |

Main Thread Checker only knows about framework methods. It will not tell you that your own view model's `@Published` property was set from a background thread, although SwiftUI prints its own runtime warning for that case, and the Swift 6 compiler catches it statically if the type is `@MainActor`.

### The iOS concurrency toolbox

| Tool | Level | Strengths | When it fits today |
| --- | --- | --- | --- |
| `Thread` / `pthread` | Lowest. You own the thread's life | Full control: stack size, priority, own run loop | Almost never in app code. Long-lived threads with a run loop (legacy socket or streaming APIs), real-time audio threads set up by the system |
| GCD (`DispatchQueue`) | Queues on a managed thread pool | Cheap blocks, serial queues as locks, QoS, sources, barriers, groups | Synchronising legacy code, wrapping C or callback APIs, timers and file sources, short serialised critical sections |
| `OperationQueue` | Objects on top of GCD | Dependencies, cancellation state, max concurrency, KVO observable state | Existing pipelines with dependencies, codebases that predate async/await |
| Swift Concurrency | Language-level tasks and actors | Structured lifetimes, automatic cancellation propagation, compile-time data race safety, no thread explosion | The default for new code: async APIs, parallel work with task groups, shared mutable state in actors |
| Locks (`Mutex`, `OSAllocatedUnfairLock`, `NSLock`) | Synchronisation primitive, not a scheduler | Fastest protection for tiny critical sections, works from sync and async code | Protecting a small piece of state that is touched from many contexts |

> [!SENIOR]
> A strong answer does not rank these tools as "old" and "new". It explains layering: Swift Concurrency's default executor and the main actor sit on top of the same kernel threads and, on Apple platforms, on top of libdispatch. Then it gives a decision rule: async/await and actors for new code, GCD where you bridge callback or C APIs or need dispatch sources, a lock for a tiny synchronous critical section, and `Thread` only when you need a thread with its own run loop. Mention migration cost too: rewriting a working `OperationQueue` pipeline is a business decision, not a style preference.

## Code examples

### Moving work off the main thread and back

```swift
import UIKit

final class AvatarViewController: UIViewController {
    private let imageView = UIImageView()

    // Modern: async/await. The decode runs off the main actor,
    // the assignment back on it.
    func loadAvatar(from url: URL) {
        Task {
            let image = try? await decodeImage(at: url)
            imageView.image = image // back on the main actor: the class is @MainActor
        }
    }

    // @concurrent (Swift 6.2+) makes sure this runs on the concurrent pool,
    // even when approachable concurrency makes nonisolated async functions
    // run on the caller's actor by default.
    @concurrent
    nonisolated func decodeImage(at url: URL) async throws -> UIImage? {
        let data = try Data(contentsOf: url)              // file URL: short blocking read, off main
        return UIImage(data: data)?.preparingForDisplay() // decode off main
    }

    // Classic GCD version that interviewers still expect you to read.
    func loadAvatarGCD(from url: URL) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let image = (try? Data(contentsOf: url)).flatMap(UIImage.init(data:))?
                .preparingForDisplay()
            DispatchQueue.main.async { [weak self] in
                self?.imageView.image = image
            }
        }
    }
}
```

### A Main Thread Checker violation

```swift
import UIKit

final class StatusViewController: UIViewController {
    let statusLabel = UILabel()

    func refresh() {
        URLSession.shared.dataTask(with: URL(string: "https://example.com/status")!) { data, _, _ in
            // URLSession calls this on its own delegate queue, not the main thread.
            let text = data.flatMap { String(data: $0, encoding: .utf8) } ?? "offline"
            // ❌ Main Thread Checker: UILabel.text must be used from main thread only.
            // In Swift 6 mode the compiler warns about this line, but it is not an error.
            // self.statusLabel.text = text

            // ✅ hop to the main queue
            DispatchQueue.main.async {
                self.statusLabel.text = text
            }
        }.resume()
    }
}
```

### Inspecting threads and the run loop

```swift
import Foundation

func describeCurrentContext(_ label: String) {
    let thread = Thread.current
    print("""
    \(label)
      main thread: \(Thread.isMainThread)
      name: \(thread.name ?? "-")
      qos: \(thread.qualityOfService.rawValue)
      run loop mode: \(RunLoop.current.currentMode?.rawValue ?? "not running")
    """)
}
```

Calling this from a scroll view delegate during a drag prints `UITrackingRunLoopMode`; from a button action it prints `kCFRunLoopDefaultMode`; from a GCD worker thread it prints `not running`.

### Observing run loop activity

```swift
import Foundation

/// Logs every activity of the main run loop. Run it for a second in a debug build
/// to see entry, timers, sources, beforeWaiting (CA commit) and sleep cycles.
@MainActor
func traceMainRunLoop() -> CFRunLoopObserver? {
    let observer = CFRunLoopObserverCreateWithHandler(
        kCFAllocatorDefault,
        CFRunLoopActivity.allActivities.rawValue,
        true, // repeats
        0     // order: lower runs earlier among observers of the same activity
    ) { _, activity in
        switch activity {
        case .entry: print("entry")
        case .beforeTimers: print("beforeTimers")
        case .beforeSources: print("beforeSources")
        case .beforeWaiting: print("beforeWaiting: about to sleep")
        case .afterWaiting: print("afterWaiting: woke up")
        case .exit: print("exit")
        default: break
        }
    }
    CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
    return observer // remove it later with CFRunLoopRemoveObserver
}
```

### A timer that keeps firing while scrolling

```swift
import UIKit

@MainActor
final class LiveClockView: UIView {
    private var timer: Timer?
    private let label = UILabel()

    func start() {
        // ❌ Timer.scheduledTimer adds to .default only: it pauses during scrolling.
        // ✅ Create it unscheduled and add it to the common modes.
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            // Timer blocks are @Sendable; we know they run on the main run loop.
            MainActor.assumeIsolated { self?.tick() }
        }
        timer.tolerance = 0.1 // lets the system coalesce wake-ups and save power
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func stop() {
        timer?.invalidate() // Timer retains its target or block until invalidated
        timer = nil
    }

    private func tick() {
        label.text = Date.now.formatted(date: .omitted, time: .standard)
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`Thread.isMainThread` means I am on the main queue." Not always. `DispatchQueue.global().sync { }` called from the main thread usually runs the block **on the main thread** while it is not the main queue. Some frameworks check for the main queue, not the main thread. If you need queue identity, put a key on the main queue with `setSpecific` and read it with `DispatchQueue.getSpecific`. `dispatchPrecondition(condition: .onQueue(.main))` and `MainActor.assertIsolated()` do not see the difference: both pass inside that `sync` block.

> [!TRAP]
> "The run loop is a thread." It is not. It is a loop object that a thread runs. A thread can exist without ever running its run loop, and then timers, `perform(_:)` blocks and port-based delegates on that thread never fire.

> [!TRAP]
> "A `Timer` fires exactly on time." It fires at the first run loop iteration after its fire date, within its tolerance, and only in the modes it is registered in. If the thread is busy, the timer fires late; if it misses a whole interval, a repeating timer skips that tick rather than firing twice. Compute elapsed time from a fixed deadline instead of counting ticks.

> [!WARNING]
> `Timer` and `CADisplayLink` strongly retain their target (or block captures). A repeating timer that targets `self` keeps the view controller alive forever. Invalidate it in `viewWillDisappear` or, for `Timer`, use the block API with `[weak self]`.

> [!TRAP]
> "Calling `setNeedsLayout()` lays out the view." It only marks it dirty. Layout happens in the Core Animation commit at the end of the run loop turn, or immediately if you call `layoutIfNeeded()`.

> [!WARNING]
> Blocking the main thread is not only a frame drop. If the app does not respond to system events at launch, on resume or on suspension within the allowed time, the system watchdog terminates it with the `0x8badf00d` exception code. Synchronous network calls, large disk reads and semaphore waits on the main thread at launch are the usual causes.

> [!TRAP]
> "Async means another thread." `DispatchQueue.main.async` runs later, on the **same** main thread. A `@MainActor` async function stays on the main thread before and after every `await`. Only code that is not isolated to the main actor can run elsewhere: `@concurrent` functions, other actors, and, without the approachable concurrency settings, plain `nonisolated` async functions. Asynchrony is about when, not where.

## Interview questions

### Q1. What is the difference between a process and a thread?

A process is an instance of a program with its own virtual address space, file descriptors and Mach ports; on iOS each app runs as one sandboxed process. A thread is a unit of execution inside a process. All threads in a process share the heap, global variables and open files, so they can communicate cheaply through memory, which is also why they can race. Each thread has its own stack (around 1 MB for the main thread and 512 KB for secondary threads on iOS), its own registers and its own thread-local storage, such as the current autorelease pool and run loop. The kernel schedules threads, not processes, onto cores. Creating a thread costs kernel resources and memory, which is why iOS gives you thread pools (GCD, Swift Concurrency's cooperative pool) instead of encouraging one thread per job.

### Q2. Explain concurrency versus parallelism with an iOS example.

Concurrency means multiple tasks are in progress during the same period; parallelism means they execute at the same instant on different cores. The main thread handling scroll events while three downloads are pending is concurrency: the downloads mostly wait on the network and the CPU work interleaves. Resizing 200 photos with `DispatchQueue.concurrentPerform` or a task group on a six-core device is parallelism: several cores do CPU work simultaneously. You can have concurrency on a single core (interleaving through suspension), and parallelism is one way to execute concurrent work. In Swift, `await` gives you concurrency; whether you also get parallelism depends on the executor the code runs on.

### Q3. Why must UIKit be used only from the main thread?

UIKit is not thread-safe by design. Its view hierarchy, layout engine and responder chain hold mutable state without internal locks, because locking every property access on paths that run thousands of times per frame would be expensive. Instead, UIKit has a single owner: the main thread. Event delivery also happens on the main run loop, so handling UI there avoids cross-thread synchronisation for every touch. Finally, Core Animation records layer changes in a per-thread implicit transaction and commits the main thread's transaction at the end of each run loop iteration. A background thread usually has no running run loop, so its changes may be committed late or never, and concurrent mutation of the same view from two threads can corrupt state or crash. Swift enforces the rule with `@MainActor` on UIKit types, and Main Thread Checker catches violations at runtime.

### Q4. What is a run loop and what does the main thread do when the app is idle?

A run loop is an event-processing loop attached to a thread. In each iteration it notifies observers, fires due timers, runs signalled sources and blocks, and when nothing is left it puts the thread to sleep in the `mach_msg` kernel call, waiting for a message on one of its ports or a timer deadline. When the app is idle, the main thread is exactly there: asleep, using no CPU. A touch, a timer, a `DispatchQueue.main.async` or a port message wakes it. `UIApplicationMain` creates and runs the main run loop for the app's lifetime. Secondary threads get a run loop lazily on first access, but it only runs if you run it and it has at least one source or timer in the current mode.

### Q5. Why does a `Timer` stop firing while a table view scrolls, and how do you fix it?

A run loop runs in one mode at a time and only services the sources and timers registered in that mode. `Timer.scheduledTimer(...)` registers the timer in the default mode. While the user drags or the scroll view decelerates, UIKit runs the main run loop in `UITrackingRunLoopMode`, which keeps scrolling smooth by ignoring default-mode work. The timer is not in that mode, so it waits until scrolling stops.

```swift
let timer = Timer(timeInterval: 1, repeats: true) { _ in /* tick */ }
RunLoop.main.add(timer, forMode: .common) // default + tracking
```

`.common` is a set of modes, not a mode; adding to it registers the timer in every mode of the set. Alternatives are a `CADisplayLink` added to `.common` for frame-synchronised updates, or a `DispatchSourceTimer`, which does not depend on run loop modes. For countdowns, also compute remaining time from a deadline so a late tick does not drift.

### Q6. What are run loop modes, and which ones matter on iOS?

A mode is a named collection of sources, timers and observers; running the loop in a mode filters what it services. That lets UIKit prioritise: during touch tracking only tracking-mode items run. The ones that matter are `default` (normal state), `UITrackingRunLoopMode` (scroll tracking and deceleration) and the pseudo-mode `common`, which on the main thread includes both. Apps can create custom modes and run the loop in them, which is how modal loops worked historically, but that is rare in modern code. Practical rule: anything that must keep running during scrolling (timers, display links, `perform(inModes:)` blocks) goes into `.common`. Note that the main dispatch queue is serviced in the common modes, so `DispatchQueue.main.async` work still runs during scrolling, whereas `RunLoop.main.perform { }` without modes uses the default mode only.

### Q7. Walk me through what happens between a tap and the pixels changing.

The system's event server receives the touch from the hardware, determines the frontmost app and sends the event to it over a Mach port. UIKit receives the message on a background thread and wakes the main run loop by signalling a source0. UIKit turns the event into a `UIEvent`, hit-tests the window, runs gesture recognisers and calls your action. Your code changes state, which only marks layers as needing layout or display inside the thread's implicit `CATransaction`. When the run loop has no more work and is about to sleep, Core Animation's `beforeWaiting` observer commits the transaction: it runs `layoutSubviews` top down (Auto Layout solves here), then `draw(_:)` for dirty layers, decodes images if needed, and sends the encoded layer tree to the render server process. The render server composites the frame on the GPU and presents it at the next vsync. If your action handler takes too long, the commit is late and frames are dropped.

### Q8. What does `setNeedsLayout` do versus `layoutIfNeeded`?

`setNeedsLayout()` sets a dirty flag on the view's layer and returns immediately. The actual layout runs during the next Core Animation commit at the end of the current run loop iteration, so many changes in one turn coalesce into a single layout pass. `layoutIfNeeded()` forces any pending layout for that view and its subtree to run synchronously now, walking up to find dirty ancestors. You use it when you need correct frames immediately, for example inside `UIView.animate` after changing constraints, so the animation interpolates from the old frames to the solved new frames. Calling `layoutIfNeeded()` in a loop or on every scroll callback defeats the coalescing and is a common performance bug. The same pattern applies to `setNeedsDisplay()`, which schedules `draw(_:)` for the next commit.

### Q9. Can a background thread have a run loop? When would you need one?

Yes. Every thread can have one run loop, created lazily by `RunLoop.current`. It does nothing until you run it, and it exits immediately if the mode has no sources or timers, so you typically add a port first and then loop on `run(mode:before:)`. You need one when an API delivers callbacks through the run loop of the thread that set it up: `Timer` scheduled on that thread, `perform(_:on:with:waitUntilDone:)`, older stream and socket APIs scheduled with `schedule(in:forMode:)`, or `NSURLConnection` in old code. In modern code you almost never need one: GCD sources, `URLSession` delegate queues and Swift Concurrency deliver work without a run loop. A long-lived run loop thread is also a thread you own, with its stack and wake-ups, so it should be justified.

### Q10. What is thread explosion and how do GCD and Swift Concurrency differ here?

Thread explosion happens when lots of work items block their threads and the system keeps creating new threads to keep cores busy. With GCD, if you submit 100 blocks to a concurrent queue and each waits on a semaphore or synchronous I/O, libdispatch notices blocked workers and spawns more, up to a per-process limit. You pay in memory for stacks, kernel objects and context switches, and if every worker blocks waiting for work that cannot get a thread, the app deadlocks. Swift Concurrency's cooperative pool has at most one thread per core and never grows. Tasks do not block; at an `await` they suspend and free the thread for another task. That removes thread explosion, but it moves the responsibility to you: never block a cooperative thread with a semaphore, a lock held across an `await`, or synchronous I/O, because the pool will not compensate.

### Q11. How does Main Thread Checker work, and what does it not catch?

It is a dynamic library that Xcode loads when you run with the diagnostic enabled (it is on by default for debug runs). At launch it replaces the implementations of known main-thread-only methods in UIKit, AppKit and some other frameworks with versions that check whether the call is on the main thread, and it reports a purple runtime issue with a backtrace when it is not. Overhead is low, so you can keep it on, including in CI UI test runs. It does not catch races in your own code, writes to your own properties from the wrong thread, or framework methods not on its list. For races you need Thread Sanitizer; for your own types the best tool is `@MainActor` isolation, which turns the check into a compile-time error under strict concurrency.

### Q12. Is `Thread.isMainThread` the same as being on the main queue?

No. The main queue always runs on the main thread, but the main thread can also run work that is not on the main queue. The most common case: calling `someQueue.sync { }` from the main thread usually executes the block on the main thread as an optimisation, so inside it `Thread.isMainThread` is true while the current queue is `someQueue`. Code that dispatches based on `isMainThread` (for example "if main thread, run inline, else dispatch to main") can then run main-queue-only code inside another queue's block. Some frameworks have historically asserted on the main queue rather than the main thread. To tell them apart, set a `DispatchSpecificKey` on the main queue and check `DispatchQueue.getSpecific(key:)`. `dispatchPrecondition(condition: .onQueue(.main))` also passes in this case, because the main thread owns the main queue while it waits in `sync`, and so does `MainActor.assertIsolated()`. In modern code, rely on `@MainActor` isolation so the question does not come up.

### Q13. Choose a tool: Thread, GCD, OperationQueue or Swift Concurrency?

My default for new code is Swift Concurrency: async functions for I/O, task groups for parallel CPU work, actors or `@MainActor` for state, because it gives structured lifetimes, automatic cancellation propagation and compile-time race checks. I still use GCD to bridge callback or C APIs, for dispatch sources (timers, file and memory-pressure events), and occasionally a private serial queue to protect state in code that is synchronous and called from many places, although a `Mutex` (iOS 18+) or `OSAllocatedUnfairLock` is usually simpler. `OperationQueue` fits when existing code depends on its dependency graphs, KVO state or `maxConcurrentOperationCount`, and rewriting it brings no user value. `Thread` is only for the rare case that needs a dedicated thread with its own run loop. The real skill is not picking one, but knowing where they meet: `withCheckedContinuation` to wrap a GCD API, and never blocking cooperative threads with GCD primitives.

### Q14. Why do autoreleased objects matter on background threads?

In Objective-C based APIs, many methods return autoreleased objects that are released when the enclosing autorelease pool drains. On the main thread, the run loop puts a pool around each piece of code that it calls, so memory is reclaimed regularly. On a background thread you control, nothing drains the pool until the thread exits, and on a GCD global queue it drains at some unspecified later point. A loop that processes 10,000 images through `UIImage` or Core Image APIs can grow memory into hundreds of megabytes and get the app killed for memory. The fix is `autoreleasepool { }` around each iteration, or a dispatch queue created with `autoreleaseFrequency: .workItem` so each block runs inside its own pool. Pure Swift objects use ARC without autorelease, but bridged Foundation and UIKit calls still produce autoreleased objects, so the issue is real in Swift too.

### Q15. How would you detect and diagnose main thread hangs in production?

First, measure: Apple defines a hang as the main run loop not responding for 250 ms or more. Xcode Organizer collects hang reports with aggregated main thread stacks from users who share diagnostics, and MetricKit delivers `MXHangDiagnostic` payloads with call stacks, which you can upload to your own backend. On-device, developers can enable hang detection in Developer settings to get notifications during testing. For custom telemetry, a run loop observer on the main thread records when the loop wakes (`afterWaiting`) and when it goes back to sleep (`beforeWaiting`), and a watchdog on a background queue checks whether the main loop has been busy longer than a threshold. Then fix by category: synchronous I/O or decoding on main (move it off), lock or semaphore waits on main (remove the wait, or check priority inversion), excessive layout (profile with Instruments' Hangs and Time Profiler, and the SwiftUI instrument for view updates).

> [!SENIOR]
> Tie hangs to business metrics. Launch hangs correlate with abandonment, and watchdog terminations look like crashes to users but do not appear in crash-free rate unless you track them. A lead should own a hang budget (for example "no hang over 500 ms in the top five flows"), a dashboard from MetricKit or the Organizer, and a CI performance test for launch, so regressions are caught before release rather than in reviews.

### Q16. What happens to Core Animation changes made on a background thread?

Core Animation is technically thread-aware: each thread has its own implicit `CATransaction`, and layer property changes are recorded there. On the main thread the transaction commits at the end of each run loop iteration. On a GCD worker or plain `Thread` there is usually no run loop iteration to hook into, so the implicit transaction may only be committed when the thread's work ends, when something else flushes it, or at an arbitrary later point. Visibly, the change appears late, out of order with main thread changes, or not at all, and the console can warn that a thread exited with an uncommitted transaction. For `CALayer` objects that are not backing UIKit views you can technically wrap changes in an explicit `CATransaction.begin()` and `commit()` on a background thread, but for anything owned by a `UIView` the rule is simple: mutate on the main thread.

## Problem solving

### Problem 1: Build a main thread hang detector

Write a component that reports whenever the main run loop stays busy for longer than a threshold (for example 250 ms). It must not run its checks on the main thread, it must report each hang once, and it must keep working while the user scrolls.

#### Solution

```swift
import Foundation
import os

/// Reports when the main run loop stays busy longer than the threshold.
/// Call start() and stop() on the main thread.
final class MainThreadHangDetector: @unchecked Sendable {
    private struct State {
        var busySince: UInt64?  // uptime in ns when the loop woke up
        var reported = false
    }

    private let state = OSAllocatedUnfairLock(initialState: State())
    private let thresholdNanos: UInt64
    private let onHang: @Sendable (_ milliseconds: UInt64) -> Void
    // Only touched on the main thread, in start() and stop().
    private var observer: CFRunLoopObserver?
    private var watchdog: DispatchSourceTimer?

    init(thresholdMilliseconds: UInt64 = 250,
         onHang: @escaping @Sendable (UInt64) -> Void) {
        self.thresholdNanos = thresholdMilliseconds * 1_000_000
        self.onHang = onHang
    }

    func start() {
        dispatchPrecondition(condition: .onQueue(.main))
        let activities: CFRunLoopActivity = [.afterWaiting, .beforeWaiting, .exit]
        let observer = CFRunLoopObserverCreateWithHandler(
            kCFAllocatorDefault, activities.rawValue, true, 0
        ) { [state = self.state] _, activity in
            let now = DispatchTime.now().uptimeNanoseconds
            state.withLock { s in
                if activity == .afterWaiting {
                    s.busySince = now      // woke up: busy period starts
                    s.reported = false
                } else {
                    s.busySince = nil      // going to sleep or leaving: idle
                }
            }
        }
        // Common modes so the detector also works during scroll tracking.
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        self.observer = observer

        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        timer.schedule(deadline: .now(), repeating: .milliseconds(50), leeway: .milliseconds(10))
        timer.setEventHandler { [weak self] in self?.check() }
        timer.resume()
        watchdog = timer
    }

    func stop() {
        dispatchPrecondition(condition: .onQueue(.main))
        if let observer {
            CFRunLoopRemoveObserver(CFRunLoopGetMain(), observer, .commonModes)
        }
        observer = nil
        watchdog?.cancel()
        watchdog = nil
        // Else the next start() would report the time in between as a hang.
        state.withLock { $0 = State() }
    }

    private func check() {
        let threshold = thresholdNanos
        let elapsed: UInt64? = state.withLock { s in
            // Read inside the lock: an earlier `now` could be smaller than
            // `busySince`, and the UInt64 subtraction would trap.
            let now = DispatchTime.now().uptimeNanoseconds
            guard let since = s.busySince, !s.reported, now - since >= threshold else {
                return nil
            }
            s.reported = true
            return now - since
        }
        if let elapsed { onHang(elapsed / 1_000_000) }
    }
}
```

The busy period of the main thread is the time between waking up (`afterWaiting`) and going back to sleep (`beforeWaiting`). The observer only writes timestamps, which costs almost nothing on the main thread. The watchdog runs on a utility queue, so it keeps checking even while the main thread is stuck. The lock is an `OSAllocatedUnfairLock` (iOS 16+), which is tiny and owner-aware. In production you would capture the main thread's stack at the moment of the report with a crash reporting library, or rely on MetricKit's hang diagnostics, because knowing that a hang happened is only half the answer.

### Problem 2: A worker thread with its own run loop

Some legacy APIs need to be scheduled on a run loop (for example stream or socket classes that take `schedule(in:forMode:)`). Write a small class that owns one background thread, keeps its run loop alive, lets callers submit blocks to it, and shuts it down cleanly.

#### Solution

```swift
import Foundation

final class RunLoopWorker: @unchecked Sendable {
    private var runLoop: CFRunLoop?
    private var thread: Thread?
    private let started = DispatchSemaphore(value: 0)

    init(name: String) {
        let thread = Thread { [unowned self] in
            self.runLoop = CFRunLoopGetCurrent()
            // A run loop with no sources returns immediately. A port keeps it alive.
            RunLoop.current.add(Port(), forMode: .default)
            self.started.signal()
            while !Thread.current.isCancelled {
                // Returns after a source is handled or CFRunLoopStop is called.
                _ = RunLoop.current.run(mode: .default, before: .distantFuture)
            }
        }
        thread.name = name
        thread.qualityOfService = .utility
        self.thread = thread
        thread.start()
        started.wait() // short, one-off wait so runLoop is set before init returns
    }

    /// Runs the block on the worker thread's run loop.
    func perform(_ block: @escaping @Sendable () -> Void) {
        guard let runLoop else { return }
        CFRunLoopPerformBlock(runLoop, CFRunLoopMode.defaultMode.rawValue, block)
        CFRunLoopWakeUp(runLoop) // a performed block does not wake a sleeping loop
    }

    /// The run loop to pass to APIs such as Stream.schedule(in:forMode:).
    /// Only use it from blocks submitted with perform(_:).
    var foundationRunLoop: RunLoop? {
        guard Thread.current == thread else { return nil }
        return RunLoop.current
    }

    func stop() {
        thread?.cancel()
        perform { CFRunLoopStop(CFRunLoopGetCurrent()) }
    }
}
```

Key points to say: the port is what keeps the loop from exiting; `CFRunLoopPerformBlock` needs a `CFRunLoopWakeUp` or the block waits until something else wakes the loop; `RunLoop` (the Foundation class) is not thread-safe, so the only cross-thread calls are Core Foundation functions documented as safe (`CFRunLoopPerformBlock`, `CFRunLoopWakeUp`, `CFRunLoopStop`). The one-off semaphore wait in `init` is acceptable because it is short and bounded, but you would not call this initialiser from an async context.

### Problem 3: A countdown that survives scrolling, backgrounding and late ticks

A checkout screen shows "Offer expires in 04:59". The countdown must keep updating while the user scrolls the product list, must be correct after the app returns from the background, and must not drift.

#### Solution

```swift
import UIKit

@MainActor
final class CountdownController {
    private let deadline: Date
    private var timer: Timer?
    var onUpdate: ((String) -> Void)?
    var onExpire: (() -> Void)?

    init(deadline: Date) {
        self.deadline = deadline
    }

    func start() {
        stop()
        let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.render() }
        }
        timer.tolerance = 0.1
        RunLoop.main.add(timer, forMode: .common) // keeps firing during scroll tracking
        self.timer = timer
        render()
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }

    private func render() {
        // Derive from the deadline, never from a tick counter:
        // late ticks, skipped ticks and time spent in background are all handled.
        let remaining = max(0, Int(deadline.timeIntervalSinceNow.rounded(.up)))
        onUpdate?(String(format: "%02d:%02d", remaining / 60, remaining % 60))
        if remaining == 0 {
            stop()
            onExpire?()
        }
    }
}
```

Three bugs are avoided: the default-mode timer that pauses while scrolling (fixed with `.common`), drift from counting ticks (fixed by deriving from the deadline), and wrong values after backgrounding (timers do not fire while the app is suspended, but the next render reads the real time). Firing every 0.5 seconds keeps the displayed second boundary accurate within half a second. Call `stop()` when the screen disappears, because the run loop retains the timer and the timer keeps its block alive. If the deadline must also resist users changing the device clock, take it from the server and measure with `ContinuousClock` instead of `Date` (not `DispatchTime`, which pauses while the device sleeps).

## Recap

- Threads share the heap and have their own stacks; creating them is costly, so iOS uses pools: GCD's worker pool and Swift Concurrency's cooperative pool sized to the core count.
- Concurrency is structure (tasks in progress together), parallelism is simultaneous execution; `async` does not imply another thread.
- UIKit and SwiftUI are main-thread only because UIKit has no internal locks, events arrive on the main run loop, and Core Animation commits the main thread's implicit transaction once per run loop turn.
- A run loop sleeps in `mach_msg` and wakes for ports, timers and blocks; it runs in one mode at a time, which is why a default-mode `Timer` pauses during scroll tracking. Use `.common`.
- The main dispatch queue is drained by the main run loop in the common modes; `RunLoop.main.perform` without modes uses the default mode only.
- `setNeedsLayout` and `setNeedsDisplay` only mark dirty; the Core Animation `beforeWaiting` observer does layout, display and commit to the render server.
- Thread explosion comes from blocking pooled threads; Swift Concurrency never grows its pool, so never block inside async code.
- `Thread.isMainThread` is not main-queue identity; use a queue-specific key if you must check, or `@MainActor`.
- Tools: Main Thread Checker for UIKit misuse, Thread Sanitizer for races, Thread Performance Checker for inversions, Organizer and MetricKit for hangs (250 ms or more).
