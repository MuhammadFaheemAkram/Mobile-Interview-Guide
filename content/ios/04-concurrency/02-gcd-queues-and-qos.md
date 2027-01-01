---
title: GCD Queues, Deadlocks & Quality of Service
summary: Serial and concurrent queues, sync and async, deadlocks, queue identity, QoS and its propagation, priority inversion, target queues and the GCD thread pool, with print-order and deadlock puzzles.
level: advanced
tags: [ios, gcd, dispatch, queues, qos, deadlock, priority-inversion, concurrency]
checked: 2026-12-23
---

## Overview

Only people who search a lot see this crash, because it comes with their 51st search. No tester had ever searched that often. The crash log says `dispatch_sync called on queue already owned by current thread`.

```swift
private let queue = DispatchQueue(label: "recent-searches")

func removeOldest() {
    queue.sync { _ = items.removeFirst() }
}
func add(_ text: String) {
    queue.sync {
        items.append(text)
        if items.count > 50 { removeOldest() }
    }
}
```

Each method is correct alone. Together they wait for each other: the outer block holds the serial queue until the inner `sync` returns, and the inner `sync` waits for the queue to be free. Here libdispatch noticed and crashed the app. The section on deadlocks shows the shapes that it does not notice, where the app just hangs.

Grand Central Dispatch (libdispatch) is the C library that schedules blocks of work onto a pool of threads managed together with the kernel. Even in a Swift 6 codebase built on async/await, GCD is still everywhere: the main actor runs on the main queue, `URLSession` and Core Data use queues internally, and most callback APIs you wrap with continuations deliver on a dispatch queue.

Senior interviews hand you ten lines of code and ask "what does this print?" or "does this deadlock?", then "why?" and "how would you fix it?". Behind those puzzles sit four ideas:

1. What a queue is (a FIFO of blocks with a width) versus what a thread is.
2. What `sync` and `async` actually do to the **caller**.
3. How quality of service travels with work and how GCD avoids priority inversion.
4. Why the number of queues and the shape of the queue graph matter for performance (target queues, thread explosion).

## How it works under the hood

### Queues are not threads

A dispatch queue is a FIFO list of work items plus a **width**: a serial queue runs at most one item at a time, a concurrent queue may run several. Queues do not own threads. When a queue has work, libdispatch asks the kernel's workqueue subsystem for a worker thread at the right QoS, drains some items from the queue on that thread, and returns the thread to the pool. Two consecutive blocks on the same serial queue may run on different threads; they are only guaranteed to run **one after the other**.

```mermaid
flowchart LR
  subgraph App["Your queues"]
    Q1["Serial: com.app.db"]
    Q2["Serial: com.app.images"]
    Q3["Concurrent: com.app.parse"]
  end
  subgraph Root["Global root queues per QoS"]
    R1["userInitiated"]
    R2["utility"]
    R3["background"]
  end
  Q1 --> R2
  Q2 --> R1
  Q3 --> R2
  Root --> P["Kernel workqueue: pool of worker threads"]
  M["Main queue"] --> MT["Main thread via the main run loop"]
```

There are four kinds of queue you deal with:

| Queue | Width | Runs on | Notes |
| --- | --- | --- | --- |
| `DispatchQueue.main` | Serial | Always the main thread | Drained by the main run loop. The main actor's executor submits to it |
| `DispatchQueue.global(qos:)` | Concurrent | Pool threads | Shared by the whole process, including frameworks. One per QoS class |
| `DispatchQueue(label:)` | Serial by default | Pool threads | Your own queue. Cheap, but not free |
| `DispatchQueue(label:attributes: .concurrent)` | Concurrent | Pool threads | Required for barriers to mean anything |

Every queue you create **targets** another queue. By default a custom queue targets the global root queue for its QoS. A block only runs when every queue on the path to the root allows it, which is what makes target queue hierarchies useful (below).

### What `sync` and `async` mean

`async` and `sync` describe what happens to the **caller**, not to the queue:

- `queue.async { }` appends the block to the queue and returns immediately. The block runs later on some thread.
- `queue.sync { }` appends the block and **blocks the calling thread** until the block has run. As an optimisation, libdispatch usually runs a sync block **on the calling thread** once the queue is free, instead of handing it to a worker and waiting. The exception is the main queue: a block sent to it always runs on the main thread.

That gives four combinations:

| | Serial queue | Concurrent queue |
| --- | --- | --- |
| `async` | Caller continues. Blocks run one at a time, in order | Caller continues. Blocks start in FIFO order, may run in parallel and finish in any order |
| `sync` | Caller waits for everything queued before it, then its block, which usually runs on the caller's thread. Used as a lock | Caller waits only for its own block (and for any barrier ahead of it). Other blocks keep running in parallel |

### Deadlocks

A deadlock is a cycle of waiting. With GCD the usual shapes are:

1. **`sync` onto the queue you are already running on (serial).** The outer block holds the queue; the inner `sync` waits for the queue to become free; the queue cannot become free until the outer block returns. Current libdispatch detects the simplest form and crashes deliberately with "dispatch_sync called on queue already owned by current thread" (you see `EXC_BREAKPOINT` or `EXC_BAD_INSTRUCTION` in `__DISPATCH_WAIT_FOR_QUEUE__`). A crash you can see is better than a silent hang.
2. **`DispatchQueue.main.sync` from the main thread.** The same cycle, with the main queue: the main thread waits for the main queue, which only the main thread can drain. It crashes the same way.
3. **Lock-ordering cycles between queues.** Thread 1 runs on queue A and calls `B.sync`; thread 2 runs on queue B and calls `A.sync`. Neither queue is owned by the waiting thread, so nothing detects it. The app just hangs.
4. **Main thread waits on something that needs the main thread.** The main thread calls `semaphore.wait()` (or `group.wait()`) for work whose completion handler is dispatched back to the main queue. Classic with `URLSession` configured with the main delegate queue, or with code that does `DispatchQueue.main.async { semaphore.signal() }`.
5. **Barrier plus `sync` from inside the barrier.** A barrier block owns a concurrent queue exclusively; a `sync` onto the same queue from inside it waits for the barrier to finish. This is detected and crashes like the first shape.

### Queue identity: `setSpecific`, `getSpecific` and why "current queue" checks fail

People often want "run inline if I am already on my queue, otherwise `sync`". The old way was `dispatch_get_current_queue()`, deprecated since iOS 6 because the question has no single answer:

- With target queues, a block is executing on its own queue **and** on every queue up its target chain at the same time.
- With nested `sync`, a thread can be inside queue A's block while executing queue B's block. The "current" queue is B, yet A is also held by this thread. Code that checks "current == A? no, so `A.sync`" waits for itself, and libdispatch crashes the app.

The supported tool is a queue-specific key:

- `queue.setSpecific(key:value:)` attaches a value to a queue.
- `DispatchQueue.getSpecific(key:)` looks it up on the current queue and then **walks the target queue chain**. So a key set on a parent queue is visible from blocks running on its children.

It is better than comparing queues, but it still cannot see a queue held further up the call stack through a `sync` on an unrelated queue. The robust fix is design: do not build reentrant `sync` APIs; keep a clear "outside the queue" public API and "inside the queue" private helpers. For assertions, use `dispatchPrecondition(condition: .onQueue(q))` or `.notOnQueue(q)`, which follows the target chain and also sees queues held by callers waiting in `sync`. The checks stay active in normal release builds (`-O`) and are removed only with `-Ounchecked`.

### Quality of service

QoS tells the system how important work is to the user. It drives CPU scheduling priority, whether a thread prefers performance or efficiency cores, I/O priority, timer coalescing and, at the low end, throttling.

| QoS class | Raw value | Meaning | Expected duration | Examples |
| --- | --- | --- | --- | --- |
| `userInteractive` | 0x21 | Work that makes the UI respond right now | Effectively instant | The main thread itself, animations, event handling |
| `userInitiated` | 0x19 | The user started it and waits for the result | Up to a few seconds | Opening a document, decoding the image the user tapped |
| `default` | 0x15 | Fallback between the two groups | | Work with no explicit QoS |
| `utility` | 0x11 | Long-running, the user may see progress but is not blocked | Seconds to minutes | Downloads with a progress bar, imports |
| `background` | 0x09 | Not visible to the user | Minutes to hours | Prefetching, indexing, backups, cleanup |
| `unspecified` | 0x00 | No QoS information | | Threads that set their own priority with an older API such as `pthread_setschedparam`. A plain `Thread` runs at `default` |

Background QoS work gets the strongest I/O throttling and may be deferred aggressively, for example in Low Power Mode. Putting user-visible work there is a common cause of "it is slow only sometimes".

### How QoS propagates

QoS is attached in three places: the **thread** that submits work, the **queue**, and the **work item**. The rules libdispatch applies:

- **Capture at submission.** When you call `async`, libdispatch captures the QoS of the submitting thread together with the block. User-interactive is lowered to user-initiated when captured, so work started from the main thread does not run at UI priority by accident.
- **Asynchronous submission prefers the queue's QoS.** If the target queue has an assigned QoS, the block runs at the queue's QoS. The captured QoS is used only when the queue has none (custom queues created without a `qos:` argument, and `DispatchQueue.global()`). This is the `.inheritQoS` behaviour and it is the default for `async`.
- **Synchronous submission keeps the caller's QoS.** A `sync` block normally runs on the caller's thread and at the caller's QoS, even if the queue's QoS is higher. On a serial queue, the waiting thread's priority is effectively lent to the work it waits for.
- **Overrides.** `DispatchWorkItem(qos:flags: .enforceQoS)` makes the item's own QoS win over the queue's when it is higher. `.detached` drops the captured context, `.noQoS` runs without one.

The practical advice: give every queue you create an explicit QoS that matches its purpose, and use per-item QoS only for exceptions.

### Priority inversion and how GCD resolves it

Priority inversion happens when high-priority work waits on low-priority work, and medium-priority work keeps the low-priority work from running, so the important work waits indefinitely.

GCD fixes the cases where it knows **who** is being waited on, by temporarily raising (overriding) the QoS of the blocking work:

| Situation | Resolved automatically? | How |
| --- | --- | --- |
| A high-QoS block is `async`ed to a serial queue with low-QoS blocks ahead of it | Yes | The queue's QoS is raised until the high-QoS block has run |
| A high-QoS thread calls `queue.sync` on a serial queue running low-QoS work | Yes | The queue and the thread draining it are boosted to the waiter's QoS |
| `workItem.wait()` on an item in a serial queue | Yes | The item is known, so it and the blocks ahead of it are boosted. On a concurrent queue they are not |
| `os_unfair_lock`, `Mutex`, `OSAllocatedUnfairLock` | Yes | The lock records its owner thread, so the kernel boosts the owner |
| `DispatchSemaphore.wait()` | No | A semaphore has no owner; any thread may signal it |
| `DispatchGroup.wait()` | No | The group does not know which threads will call `leave()` |

That table is the strongest argument against using semaphores to wait for results. Xcode's Thread Performance Checker reports a priority inversion when a high-QoS thread waits on a semaphore that a lower-QoS thread will signal.

### Target queues and queue hierarchies

A queue's **target** is the queue its blocks actually drain into. If you point several serial queues at one serial queue, all of their blocks are serialised by that root: at most one block from the whole tree runs at a time, on one thread.

```mermaid
flowchart TD
  ROOT["Serial: com.app.sync, QoS utility"]
  A["Serial: com.app.sync.database"] --> ROOT
  B["Serial: com.app.sync.files"] --> ROOT
  C["Serial: com.app.sync.network-parse"] --> ROOT
  ROOT --> G["Global utility root queue"]
```

Why you build hierarchies:

- **Bound concurrency for a subsystem.** Ten fine-grained serial queues that each get work at the same time can occupy ten threads, because custom serial queues target **overcommit** root queues that may get a new thread even when all cores are busy. With one root, the subsystem uses one thread and the kernel does far fewer context switches.
- **Mutual exclusion across components.** Database and file blocks never run in parallel, without a lock.
- **Ordering and priority in one place.** The root's QoS is the minimum for the whole tree. A block can still run higher: sent from the main thread to a child without its own QoS, it runs at `userInitiated`.
- **Labels for debugging.** Each child keeps its own label, so crash logs and Instruments still show which component ran.

Set the target at creation with `DispatchQueue(label:qos:attributes:autoreleaseFrequency:target:)`, or create the queue `.initiallyInactive`, call `setTarget(queue:)`, then `activate()`. Changing the target of a queue that is already active crashes with "Cannot change the target of this object after it has been activated".

### The thread pool and its limits

libdispatch maintains worker threads through the kernel's workqueue mechanism:

- The **non-overcommit** global queues aim for roughly one active thread per core per QoS band. Custom concurrent queues target these.
- The **overcommit** root queues, which custom serial queues target, may get a thread even if all cores are already busy, because a serial queue implies "someone wants this to make progress independently".
- When a worker blocks in the kernel (semaphore, synchronous I/O, `sleep`), the workqueue can bring up another thread to keep cores busy. That is the mechanism behind thread explosion.
- There is a per-process cap on worker threads (observed in practice at around 64 for non-overcommit work; overcommit threads for serial queues can go well past that, up to around 512). Beyond it, new blocks wait. If every worker is blocked waiting for a block that cannot get a thread, the process deadlocks.

The rules that follow: do not create a queue per object (thousands of queues is a design smell), do not block worker threads, and prefer a small number of well-defined queue hierarchies, one per subsystem.

### `autoreleaseFrequency`

A queue can wrap its blocks in autorelease pools:

| Value | Behaviour |
| --- | --- |
| `.inherit` | Default for queues you create. Behaves like the target queue |
| `.workItem` | Pushes and pops a pool around every block submitted with `async`. Use for queues that call Objective-C APIs returning autoreleased objects in a loop |
| `.never` | No pool per item. The global concurrent queues behave this way; the worker thread's pool drains at some later point |

Long-lived serial queues that process images or call Foundation and UIKit APIs in a loop should use `.workItem`, or wrap each iteration in `autoreleasepool { }`, otherwise memory peaks can be large even though nothing leaks.

### `DispatchQueue.main` versus `RunLoop.main` as schedulers

Both satisfy Combine's `Scheduler` protocol and both run on the main thread, but they behave differently:

| | `DispatchQueue.main` | `RunLoop.main` |
| --- | --- | --- |
| Mechanism | `DispatchQueue.main.async` | `RunLoop.main.perform` in the default mode |
| During scroll tracking | Runs, because the main queue is serviced in the common modes | Deferred until scrolling stops |
| Ordering with other main queue work | FIFO with all other main queue blocks, including the main actor's jobs | Separate list serviced in the run loop's block phase |
| Typical use | Delivering results to UI state: `receive(on: DispatchQueue.main)` | Deliberately deferring work until the user stops scrolling, such as expensive image loading in cells |

Both always schedule asynchronously, even if you are already on the main thread, so `receive(on:)` adds one hop. In modern code the equivalent of "deliver on main" is `@MainActor` isolation.

## Code examples

### Creating queues the right way

```swift
import Foundation

enum Queues {
    /// One root per subsystem. Children share its single thread; its QoS is their minimum.
    static let sync = DispatchQueue(label: "com.example.sync", qos: .utility)

    static let syncDatabase = DispatchQueue(label: "com.example.sync.database", target: sync)
    static let syncFiles = DispatchQueue(
        label: "com.example.sync.files",
        autoreleaseFrequency: .workItem, // calls Foundation APIs in a loop
        target: sync
    )

    /// Concurrent queue for parallel parsing, capped by the global pool width.
    static let parsing = DispatchQueue(
        label: "com.example.parsing",
        qos: .userInitiated,
        attributes: .concurrent
    )
}

// An inactive queue lets you configure it before any block can run.
let configurable = DispatchQueue(label: "com.example.late", attributes: .initiallyInactive)
configurable.setTarget(queue: Queues.sync)
configurable.activate()
```

### A serial queue as a lock

```swift
import Foundation

/// Classic pre-actor pattern: every access goes through one serial queue.
final class SessionStore: @unchecked Sendable {
    // @unchecked: we guarantee safety ourselves by confining `tokens` to `queue`.
    private let queue = DispatchQueue(label: "com.example.session-store", qos: .userInitiated)
    private var tokens: [String: String] = [:]

    func token(for user: String) -> String? {
        queue.sync { tokens[user] }              // read: wait for a consistent value
    }

    func set(_ token: String, for user: String) {
        queue.async { self.tokens[user] = token } // write: no need to wait
    }

    func removeAll(completion: @escaping @Sendable () -> Void) {
        queue.async {
            self.tokens.removeAll()
            completion()
        }
    }
}
```

The `sync` read waits for every write queued before it, so readers always see their own writes. In new code an `actor` or a `Mutex` (iOS 18+) expresses the same thing with compiler checking.

### Asserting and detecting queue identity

```swift
import Foundation

final class Database: @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.example.db", qos: .utility)
    private let queueKey = DispatchSpecificKey<UInt8>()
    private var rows: [Int: String] = [:]

    init() {
        queue.setSpecific(key: queueKey, value: 1)
    }

    /// Public API: callers are always outside the queue.
    func value(for id: Int) -> String? {
        dispatchPrecondition(condition: .notOnQueue(queue)) // traps on reentrant calls
        return queue.sync { rows[id] }
    }

    /// Escape hatch for code that may be called from both sides.
    /// getSpecific also sees keys set on target queues up the chain.
    func performSync<T>(_ work: () throws -> T) rethrows -> T {
        if DispatchQueue.getSpecific(key: queueKey) != nil {
            return try work()       // already on our queue: run inline
        }
        return try queue.sync(execute: work)
    }
}
```

### Reading the current QoS

```swift
import Foundation

func logQoS(_ label: String) {
    let qos = DispatchQoS.QoSClass(rawValue: qos_class_self()) ?? .unspecified
    print(label, qos)
}

let utilityQueue = DispatchQueue(label: "com.example.utility", qos: .utility)
let plainQueue = DispatchQueue(label: "com.example.plain") // no QoS assigned

// Called from the main thread (userInteractive):
utilityQueue.async { logQoS("queue with QoS") }  // utility: the queue's QoS wins for async
plainQueue.async { logQoS("queue without QoS") } // userInitiated: captured from main, lowered
utilityQueue.sync { logQoS("sync") }              // userInteractive: sync keeps the caller's QoS

// Without @Sendable this block belongs to the main actor, and in Swift 6 mode
// the app stops when another queue runs it.
let urgent = DispatchWorkItem(qos: .userInitiated, flags: .enforceQoS) { @Sendable in
    logQoS("enforced")                            // userInitiated: item wins because it is higher
}
utilityQueue.async(execute: urgent)
```

### Print-order and deadlock puzzles

Each of these appears in some form in senior interviews. Read them, predict, then check the explanation in the questions below.

```swift
import Foundation

// Puzzle A: serial queue, async then sync (run from any thread)
let serial = DispatchQueue(label: "com.example.serial")
print("1")
serial.async { print("2") }
print("3")
serial.sync { print("4") }
print("5")

// Puzzle B: run on the main thread
print("A")
DispatchQueue.main.async { print("B") }
DispatchQueue.global().sync { print("C: main thread? \(Thread.isMainThread)") }
print("D")

// Puzzle C: run on the main thread
DispatchQueue.main.async {
    print("1")
    DispatchQueue.main.async { print("2") }
    print("3")
}
DispatchQueue.main.async { print("4") }
```

## Pitfalls and interview traps

> [!TRAP]
> "A serial queue runs on one thread." It runs **one block at a time**, not on one thread. Consecutive blocks can run on different worker threads. Thread-local state (thread dictionaries, `Thread.current` checks) is not stable across blocks of the same serial queue.

> [!TRAP]
> "`sync` makes the block run on another thread." Usually the opposite: libdispatch runs a `sync` block on the calling thread once the queue is free. Only the main queue forces execution on the main thread.

> [!TRAP]
> "Concurrent queue means my blocks finish in order." They **start** in FIFO order but can finish in any order. If order matters, use a serial queue, a barrier, or collect results by index.

> [!WARNING]
> `DispatchQueue.main.sync` from a background thread is legal but dangerous: if the main thread is at that moment waiting on the background thread (a semaphore, a `sync` onto the background queue, a lock), both wait forever. Prefer `async` to the main queue, or `await MainActor.run { }` in async code.

> [!TRAP]
> "Barriers work on global queues." They do not. A barrier submitted to a global concurrent queue behaves like a normal `async`, because the global queues are shared with the whole process and cannot be blocked by your code. Barriers only mean something on a concurrent queue you created.

> [!WARNING]
> Creating a new `DispatchQueue` per object (per cell, per request, per model) with async work on each can spin up many threads, because custom serial queues may overcommit the pool. Share a small set of queues, or use target hierarchies.

> [!TRAP]
> "Higher QoS makes my code faster." QoS changes scheduling priority, not the speed of the CPU. Marking everything `userInteractive` removes the system's ability to prioritise the work that the user is waiting for, increases energy use and can starve the main thread.

## Interview questions

### Q1. What is the difference between a serial and a concurrent queue?

Both are FIFO lists of work items; they differ in width. A serial queue starts the next block only after the previous one has finished, so blocks on it never overlap. That makes it a natural mutual-exclusion mechanism: if all access to some state goes through one serial queue, no two accesses race. A concurrent queue may start the next block before earlier ones finish, so blocks can run in parallel on several threads and complete in any order, although they still start in FIFO order. Neither kind owns a thread. Both borrow worker threads from the GCD pool, which is why two blocks on the same serial queue may run on different threads. The main queue is a special serial queue bound to the main thread. Custom concurrent queues are needed for barriers, which turn one block into a temporarily exclusive section.

### Q2. What are the global queues and how are they different from your own queues?

`DispatchQueue.global(qos:)` returns one of the process-wide concurrent root queues, one per QoS class. They are shared with every framework in your process, they cannot be suspended, and they ignore barriers. You use them for fire-and-forget parallel work at a given QoS. Your own queues are created with a label, optionally a QoS, attributes (`.concurrent`, `.initiallyInactive`), an autorelease frequency and a target. They give you serialisation (serial queues), exclusive sections (barriers on your concurrent queue), suspension, queue-specific data and a meaningful label in crash logs and Instruments. Custom queues ultimately drain into the global root queues, so they do not add parallelism; they add structure. A good codebase uses a few named queues per subsystem, not ad hoc global queue calls everywhere.

### Q3. Explain sync versus async and the four combinations with serial and concurrent queues.

`async` returns immediately and the block runs later; `sync` blocks the caller until the block has run. Serial plus async: blocks run one at a time in order, caller continues, the standard way to serialise writes. Serial plus sync: the caller waits for everything ahead of it and then for its block, which usually executes on the caller's own thread; it acts like taking a lock and is the standard way to read protected state. Concurrent plus async: blocks start in order and run in parallel, completion order is undefined. Concurrent plus sync: the caller waits only for its own block and any barrier ahead of it, while other blocks continue in parallel, which is how the reader side of a reader-writer pattern works. The common mistake is thinking `sync` means "run on that queue's thread"; it means "do not return until it has run on that queue".

### Q4. What does Puzzle A print?

```swift
let serial = DispatchQueue(label: "com.example.serial")
print("1")
serial.async { print("2") }
print("3")
serial.sync { print("4") }
print("5")
```

It prints `1`, then `2` and `3` in either order, then `4`, then `5`. `1` is synchronous. `serial.async` enqueues `2` and returns; the block runs on a worker thread at some point, racing with the caller's `print("3")`. In practice `3` usually wins because the worker needs a moment to start, but you cannot rely on it. `serial.sync` puts `4` behind `2` on the serial queue and blocks the caller until `4` has run, so `4` always comes after `2`, and `5` always comes after `4`. The lesson interviewers look for: "async" does not mean "after the next line", it means "concurrently with the rest of the caller", and only the queue's ordering guarantees hold.

### Q5. What does Puzzle B print when run on the main thread?

```swift
print("A")
DispatchQueue.main.async { print("B") }
DispatchQueue.global().sync { print("C: main thread? \(Thread.isMainThread)") }
print("D")
```

Output: `A`, `C: main thread? true`, `D`, `B`. `A` prints first. `main.async` enqueues `B` on the main queue, which cannot run until the main thread returns to its run loop. `global().sync` blocks the main thread until `C` runs; libdispatch runs a sync block on the calling thread when it can, so `C` executes on the main thread even though it is "on" the global queue, and `Thread.isMainThread` is true. Then `D` prints. Only after the current main thread work finishes does the run loop drain the main queue and print `B`. Two takeaways: `sync` does not imply another thread, and `isMainThread` is not the same as being on the main queue.

### Q6. Why does `DispatchQueue.main.sync` from the main thread fail, and what does it do today?

`sync` blocks the calling thread until the block has run on the target queue. The main queue is serial and only the main thread drains it. If the main thread calls `main.sync`, it blocks waiting for the main queue, and the main queue can only make progress when the main thread returns to the run loop. That is a cycle, so it can never complete. Older systems simply hung. Current libdispatch tags the main queue as owned by the main thread, detects that the waiter is the owner, and crashes immediately with "dispatch_sync called on queue already owned by current thread". The same detection applies to `sync` onto a serial queue from a block already running on it. Indirect cycles (queue A waits on B while B waits on A on different threads) are not detected and hang. The fix is to call `async`, or to restructure so the code never needs to block on the main queue.

### Q7. Do these deadlock?

```swift
let s = DispatchQueue(label: "s")
let c = DispatchQueue(label: "c", attributes: .concurrent)

// 1
s.sync { s.sync { print("inner") } }
// 2
c.sync { c.sync { print("inner") } }
// 3
c.async(flags: .barrier) { c.sync { print("inner") } }
// 4
s.async { DispatchQueue.main.sync { print("main") } }   // main thread is free
```

1: Yes. The outer block owns the serial queue and the inner `sync` waits for it; libdispatch detects this and crashes. 2: No. A concurrent queue lets another block start while the outer one runs, so the inner block executes (on the same thread) and `inner` prints. 3: Yes. The barrier holds the concurrent queue exclusively until it returns, and the inner `sync` waits for the barrier to finish; libdispatch detects this one too and crashes. 4: No, as long as the main thread is not itself waiting on `s`; the main thread picks up the block on its next run loop turn and the background thread then continues. It becomes a deadlock the moment the main thread does `s.sync` while that block is pending. The general rule: deadlock needs a cycle of waits, and a concurrent queue only breaks the cycle when no barrier is involved.

### Q8. How do you know which queue you are on? Why was `dispatch_get_current_queue` deprecated?

You usually should not need to, and when you do, use queue-specific data or a precondition. `dispatch_get_current_queue` was deprecated because "the current queue" is ambiguous: with target queues a block runs on its queue and all its ancestors simultaneously, and with nested `sync` calls a thread can hold several unrelated queues at once. Code that says "if current queue is X, run inline, else `X.sync`" crashes when X is held further up the stack, because the thread would wait for itself. The supported approach is `queue.setSpecific(key:value:)` and `DispatchQueue.getSpecific(key:)`, which checks the current queue and walks its target chain, so it works with hierarchies. For assertions, use `dispatchPrecondition(condition: .onQueue(queue))`, which also accounts for callers waiting in `sync`. The best answer adds design advice: keep public APIs always "outside the queue" and private helpers "inside", rather than building reentrant `sync` APIs. Core Data's `performAndWait` is the well-known example of a reentrant API done deliberately.

### Q9. What are the QoS classes and what does QoS actually change?

There are five meaningful classes plus `unspecified`: `userInteractive` for work on the critical path of the UI (the main thread runs at it), `userInitiated` for work the user started and waits on (seconds at most), `default` as a fallback, `utility` for longer work with visible progress (seconds to minutes) and `background` for invisible maintenance work (minutes to hours). QoS changes how the scheduler treats the thread: CPU priority, preference for performance or efficiency cores on Apple silicon, I/O priority (background is heavily throttled), timer coalescing and, under thermal pressure or Low Power Mode, how aggressively work is deferred. It does not change correctness or the speed of an individual instruction. Choosing well is an energy decision as much as a responsiveness one: prefetching at `userInitiated` competes with the work the user actually waits for and drains the battery.

### Q10. How does QoS propagate when you dispatch work?

When you call `async`, libdispatch captures the submitting thread's QoS with the block; user-interactive is lowered to user-initiated on capture. If the destination queue has an assigned QoS, asynchronous blocks run at the queue's QoS (the default `.inheritQoS` behaviour); the captured value is used only when the queue has no QoS. `sync` works the other way: the block normally runs on the caller's thread and at the caller's QoS, and the queue's own QoS does not count. You can override per item: `DispatchWorkItem(qos:flags: .enforceQoS)` makes the item's QoS win when it is higher than the queue's, `.detached` drops the captured context, `.noQoS` runs without one. Swift Concurrency has the same idea: a child task inherits its parent's priority, and an unstructured `Task { }` inherits the priority of the context that created it. The practical rule is to assign an explicit QoS to every queue you own and treat per-item overrides as exceptions.

### Q11. What is priority inversion, and how does GCD handle it?

Priority inversion is when high-priority work is stuck behind low-priority work that holds something it needs, while medium-priority work starves the low-priority holder. On iOS the typical case is the main thread waiting on a background-QoS queue. GCD resolves it when it knows the dependency: if you `sync` onto a serial queue, it boosts that queue and the thread draining it to your QoS; if you `async` a high-QoS block onto a serial queue with low-QoS blocks ahead, it raises the queue's QoS until your block has run; `workItem.wait()` boosts that item if it is on a serial queue. Kernel-level locks that record an owner (`os_unfair_lock`, `Mutex`, `OSAllocatedUnfairLock`) let the kernel boost the owner. Semaphores and `group.wait()` cannot be resolved because they have no owner, so any thread could signal them. That is why "wait on a semaphore for an async result" is called out by Xcode's Thread Performance Checker as a priority inversion risk.

> [!SENIOR]
> Give a production example: a main-thread `sync` read into a cache queue that was created with `.background` QoS, because "the cache is not important". Every scroll triggered reads, and under load the main thread waited behind background disk writes. The fix was not raising everything to `userInitiated`, but separating reads (in-memory, lock-protected, no queue hop) from writes (asynchronous, utility QoS), and adding an Instruments check to the performance test plan.

### Q12. What are target queues and why would you build a queue hierarchy?

Every queue has a target, the queue into which its blocks are drained; custom queues default to the global root queue for their QoS. If you point several serial queues at one serial root, the root serialises everything below it: at most one block from the whole tree runs at a time on one thread, while each child keeps its own label, order and suspend state. You build hierarchies to bound a subsystem's concurrency (custom serial queues target overcommit roots and can each get their own thread, so ten independent queues can mean ten threads), to get mutual exclusion across components without locks, and to set a minimum QoS in one place. Apple's guidance since around 2017 is to use a small, fixed number of queue hierarchies, typically one per subsystem, rather than many independent queues. Set targets at creation or on an `.initiallyInactive` queue before `activate()`, never on an active queue: that crashes.

### Q13. How many threads does GCD use? What happens when you block them?

GCD does not create a thread per queue. It requests worker threads from the kernel's workqueue mechanism, which aims for about one running thread per core per priority band for non-overcommit queues (the global concurrent queues and custom concurrent queues). Custom serial queues target overcommit root queues, which may get a thread even when cores are busy. When a worker blocks in the kernel, for example on a semaphore, a lock or synchronous I/O, the workqueue may bring up another thread to keep cores busy. Repeated blocking leads to thread explosion: dozens of threads, each with a 512 KB stack reservation, lots of context switches, and eventually the per-process cap (observed around 64 worker threads for non-overcommit queues, more for serial ones). At the cap, new blocks wait, and if the blocked threads are waiting for those blocks, the process deadlocks. The cure is not to block worker threads: use asynchronous APIs, completion handlers or async/await, and limit concurrency explicitly.

### Q14. What is `autoreleaseFrequency` and when do you set it?

It controls whether a queue wraps blocks in autorelease pools. `.inherit` (the default for queues you create) follows the target queue; `.workItem` pushes and pops a pool around each asynchronously submitted block; `.never` sets no pool per item, which is how the global concurrent queues behave, so autoreleased objects created there are freed only when the worker thread's pool drains at some later point. Many Foundation, UIKit and Core Graphics calls still return autoreleased objects even when called from Swift. A serial queue that processes hundreds of images, or parses files with Foundation APIs in a loop, can reach a high memory peak and be terminated by the system even without leaks. Setting `.workItem` on such a queue, or wrapping each iteration in `autoreleasepool { }`, keeps the peak flat. It is a small detail that shows you understand memory as well as threading.

### Q15. In Combine, should you use `DispatchQueue.main` or `RunLoop.main` with `receive(on:)`?

For UI state updates, `DispatchQueue.main`. Both run on the main thread, but `RunLoop.main` schedules through `RunLoop.perform` in the default mode, so while a scroll view is tracking (the main run loop is in the tracking mode) delivery is deferred until scrolling stops. `DispatchQueue.main` is serviced in the common modes, so values arrive during scrolling. That difference can be useful: delivering expensive cell image updates on `RunLoop.main` is a cheap way to defer work until the user lifts the finger. Both schedulers always hop asynchronously, even if you are already on the main thread, which adds one run loop turn. In tests, neither is controllable; inject a scheduler (`AnyScheduler` or a test scheduler) so you can advance time deterministically. In Swift Concurrency code the equivalent is `@MainActor` isolation, and the question disappears.

### Q16. What does Puzzle C print when run from the main thread?

```swift
DispatchQueue.main.async {
    print("1")
    DispatchQueue.main.async { print("2") }
    print("3")
}
DispatchQueue.main.async { print("4") }
```

Output: `1 3 4 2`. Both outer blocks are enqueued on the main queue in order before either runs. When the main run loop drains the queue, the first block prints `1`, enqueues the `2` block at the **end** of the main queue (behind `4`), and prints `3`. Then the second outer block prints `4`. Finally the newly enqueued block prints `2`. The main queue is a strict FIFO and a block that is already running finishes before anything else on the queue starts. This is also why "dispatch async to main to run after layout" is unreliable: you only get "after the blocks already queued", not "after the next frame". For "after the current layout", use `layoutIfNeeded()` or the view's own lifecycle methods.

## Problem solving

### Problem 1: Fix the deadlock in a thread-safe store

The following code hangs or crashes when `incrementAll` is called. Explain why and fix it without changing the public API.

```swift
final class Counter: @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.example.counter")
    private var values: [String: Int] = [:]

    func value(for key: String) -> Int {
        queue.sync { values[key, default: 0] }
    }

    func increment(_ key: String) {
        queue.sync { values[key] = value(for: key) + 1 } // ❌ calls back into queue.sync
    }

    func incrementAll(_ keys: [String]) {
        queue.sync { keys.forEach(increment) }           // ❌ nested again
    }
}
```

#### Solution

```swift
import Foundation

final class Counter: @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.example.counter")
    private var values: [String: Int] = [:]

    // MARK: Public API: always called from outside the queue.

    func value(for key: String) -> Int {
        dispatchPrecondition(condition: .notOnQueue(queue))
        return queue.sync { unsafeValue(for: key) }
    }

    func increment(_ key: String) {
        dispatchPrecondition(condition: .notOnQueue(queue))
        queue.sync { unsafeIncrement(key) }
    }

    func incrementAll(_ keys: [String]) {
        dispatchPrecondition(condition: .notOnQueue(queue))
        queue.sync { keys.forEach(unsafeIncrement) } // one hop for the whole batch
    }

    // MARK: Private helpers: must only run on `queue`.

    private func unsafeValue(for key: String) -> Int {
        dispatchPrecondition(condition: .onQueue(queue))
        return values[key, default: 0]
    }

    private func unsafeIncrement(_ key: String) {
        dispatchPrecondition(condition: .onQueue(queue))
        values[key, default: 0] += 1
    }
}
```

`increment` calls `value(for:)` from inside a block that already owns the serial queue, so the inner `sync` waits on itself; libdispatch crashes with "already owned by current thread". The fix splits the API in two layers: public methods hop onto the queue exactly once, private helpers assume they are already on it, and preconditions document and enforce the contract. The batch method also does one hop instead of one per key. In new code, an `actor` gives you the same split for free: inside the actor you call methods synchronously, from outside you `await`.

### Problem 2: Bound a subsystem's thread usage

A photo library feature creates one serial queue per album (`DispatchQueue(label: "album.\(id)")`) and does thumbnail work on each. With 80 albums visible, Instruments shows over 60 threads and heavy context switching. Redesign it so albums still process their own work in order, but the feature uses a bounded number of threads.

#### Solution

```swift
import Foundation

final class ThumbnailScheduler: @unchecked Sendable {
    /// A small fixed set of serial roots: the feature never uses more threads than this.
    private let roots: [DispatchQueue]
    private let lock = NSLock()
    private var albumQueues: [String: DispatchQueue] = [:]

    init(width: Int = max(2, ProcessInfo.processInfo.activeProcessorCount - 1)) {
        roots = (0..<width).map {
            DispatchQueue(label: "com.example.thumbnails.root.\($0)",
                          qos: .utility,
                          autoreleaseFrequency: .workItem)
        }
    }

    /// Each album keeps its own serial queue (order, label, suspend),
    /// but it targets one of the shared roots.
    private func queue(for albumID: String) -> DispatchQueue {
        lock.lock()
        defer { lock.unlock() }
        if let existing = albumQueues[albumID] { return existing }
        let index = Int(UInt(bitPattern: albumID.hashValue) % UInt(roots.count))
        let queue = DispatchQueue(label: "com.example.thumbnails.album.\(albumID)",
                                  qos: .utility, // the root's QoS is only a minimum
                                  target: roots[index])
        albumQueues[albumID] = queue
        return queue
    }

    func schedule(albumID: String, work: @escaping @Sendable () -> Void) {
        queue(for: albumID).async(execute: work)
    }
}
```

Each album queue keeps FIFO order for its own work and a useful label, but all of them drain into a handful of serial roots, so the feature uses at most `width` threads regardless of album count. The roots carry the `.workItem` autorelease frequency, so image work does not build up memory. The album queues name their QoS themselves, because work sent from the main thread would otherwise run at `userInitiated`. A senior follow-up: in Swift Concurrency the same goal is reached with a task group that keeps at most N child tasks in flight, and the cooperative pool already caps threads at the core count.

### Problem 3: Predict and explain

Run from the main thread. What prints, and in what order?

```swift
let queue = DispatchQueue(label: "com.example.q")
queue.async {
    print("1")
    DispatchQueue.main.async { print("2") }
    queue.async { print("3") }
    print("4")
}
queue.sync { print("5") }
print("6")
```

#### Solution

```swift
// Guaranteed: 1 4 first, then 5 before 6 before 2. Where 3 lands is a race.
// Typical run: 1 4 5 6 3 2
//
// 1. queue.async enqueues block X. queue.sync enqueues block Y behind X
//    and blocks the main thread until Y has run.
// 2. A worker runs X: prints 1, enqueues "2" on the main queue (the main
//    thread is busy, so it must wait), enqueues "3" on `queue`, prints 4.
//    "3" is normally BEHIND Y. If the worker reaches this line before the
//    main thread calls queue.sync, "3" is ahead of Y: 1 4 3 5 6 2.
// 3. Y runs (on the main thread, the sync optimisation): prints 5.
// 4. In the normal case the queue then hands "3" to a worker thread while
//    the main thread continues and prints 6. Those two race.
// 5. "2" can only run once the main thread returns to its run loop,
//    so it is always after 6. Its order relative to 3 is not guaranteed.
```

The point being tested: `sync` waits only for what is ahead of it in the queue, blocks enqueued from inside a running block go to the back of whatever is queued at that moment, and nothing on the main queue can run while the main thread is blocked in `sync`.

## Recap

- A queue is a FIFO with a width; it borrows threads from the pool. Serial means one block at a time, not one thread.
- `async` returns at once; `sync` blocks the caller and usually runs the block on the caller's thread (except for the main queue).
- Deadlock is a cycle of waits: `sync` onto your own serial queue or `main.sync` from main (detected, crashes), cross-queue lock ordering (hangs), main thread waiting for work that needs main.
- Do not compare "current queue"; use `dispatchPrecondition`, or `setSpecific`/`getSpecific`, which walks the target chain. Better: design non-reentrant APIs.
- QoS from high to low: userInteractive, userInitiated, default, utility, background. It drives CPU, core type, I/O priority and throttling.
- Async blocks run at the queue's QoS if it has one, else at the captured QoS (userInteractive lowered to userInitiated); sync runs at the caller's QoS; `.enforceQoS` lets an item's higher QoS win.
- GCD resolves priority inversion for `sync` and `workItem.wait()` on serial queues, serial queue backlogs and owner-aware locks; semaphores and `group.wait()` are not resolved.
- Use a few target-queue hierarchies per subsystem; custom serial queues can overcommit and many of them cause thread explosion.
- `autoreleaseFrequency: .workItem` keeps memory flat for Objective-C heavy loops on a queue.
- `DispatchQueue.main` delivers during scrolling; `RunLoop.main` defers to the default mode.
