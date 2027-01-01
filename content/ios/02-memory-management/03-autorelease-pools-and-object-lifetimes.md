---
title: Autorelease Pools & Object Lifetimes
summary: Deferred release in Objective-C and why it still matters in Swift, autorelease pools in loops, Unmanaged and Core Foundation ownership, memory warnings, NSCache and weak collections.
level: advanced
tags: [swift, objective-c, autorelease, unmanaged, core-foundation, nscache, memory]
checked: 2026-12-23
---

## Overview

Swift code rarely autoreleases anything, yet autorelease pools still decide the peak memory of many iOS apps. The reason is that UIKit, Foundation, Core Graphics wrappers and a lot of Apple's internals are Objective-C, and Objective-C uses **autorelease** to return objects without handing ownership to the caller. Those objects are released later, when the current autorelease pool drains. In a loop that processes a thousand images, "later" can mean after the loop, by which point the app has been terminated for exceeding its memory limit.

This topic also covers the other places where you manage object lifetime by hand, or at least have to know who owns what:

- `Unmanaged` for passing Swift objects through C APIs and for unannotated Core Foundation functions,
- Core Foundation ownership rules (Create and Copy versus Get) and the Objective-C bridging casts,
- memory warnings, `NSCache` and a short introduction to jetsam,
- weak collections: `NSHashTable` and `NSMapTable`.

Interviewers use these questions to check depth below Swift: "when would you write `autoreleasepool` in Swift?", "what does `__bridge_transfer` do?", "how do you pass `self` as a `void *` context safely?".

## How it works under the hood

### What autorelease means

In manual and ARC Objective-C, a method that is not in the `alloc`, `new`, `copy`, `mutableCopy` or `init` family returns an object the caller does not own (+0). The callee still has to release its own reference, but it cannot do so before returning, or the object would die before the caller sees it. So it calls `autorelease`: "release this later". The object is added to the **current autorelease pool** and receives its `release` when that pool is popped.

```objectivec
// Conceptually, under manual reference counting:
- (NSString *)displayName {
    NSString *name = [[NSString alloc] initWithFormat:@"%@ %@", self.first, self.last]; // +1
    return [name autorelease];   // caller gets +0; the pool releases it later
}
```

### Pools are a per-thread stack

The runtime keeps a stack of autorelease pages per thread, stored in thread-local storage. `objc_autoreleasePoolPush()` pushes a boundary marker and returns a token; each `autorelease` appends a pointer to the top page; `objc_autoreleasePoolPop(token)` sends `release` to every object above the marker and removes them. Pools nest, and `@autoreleasepool { }` in Objective-C or `autoreleasepool { }` in Swift is just a push at the start and a pop at the end.

### Who drains pools for you

| Context | When the pool drains |
| --- | --- |
| Main thread | At the latest when the run loop iteration ends: the loop puts a pool around each callout (a touch, a timer, the blocks waiting on the main queue) |
| Custom `DispatchQueue` | Depends on `autoreleaseFrequency`: `.inherit` (default), `.workItem` (pool around every block), `.never` |
| Global queues and the Swift concurrency thread pool | Pools exist and are drained, but not necessarily after each block or job; do not rely on the timing |
| A thread you create with `Thread` or pthreads | You should create a pool; the runtime will create one lazily and drain it at thread exit, which may be far too late |

```mermaid
flowchart TD
  A["Run loop wakes up"] --> B["Push a pool for one callout: touch, timer, source"]
  B --> C["Your code runs; framework calls autorelease temporaries"]
  C --> D["Callout returns: pop the pool, temporaries released"]
  D --> E{"More work in this turn?"}
  E -- "Yes" --> B
  E -- "No" --> F["Sleep until next event"]
  F --> A
```

So on the main thread, everything autoreleased while handling one tap is released when its handler has returned, at the latest at the end of that run loop turn. A single event handler that loops many times accumulates everything until it returns. (Older articles describe run loop observers that push and pop one pool per turn. iOS 26 and 27 have no such observers.)

### The return value handshake, and why Swift still sees autorelease

ARC optimises the common pattern. The callee returns through `objc_autoreleaseReturnValue`, and if the caller immediately calls `objc_retainAutoreleasedReturnValue`, the two cooperate through thread-local storage: the callee skips the autorelease and the caller skips the retain. Swift calling an Objective-C method that returns +0 uses the same handshake, so many calls never touch the pool.

Autoreleased objects still appear because:

- framework code autoreleases its **own internal temporaries** (intermediate strings, image representations, dictionaries) no matter how the caller receives the result,
- manually reference-counted code takes part in the handshake only when it is optimised and the method ends with `return [object autorelease]`,
- bridging an Objective-C collection or string into Swift can create autoreleased intermediates.

The practical result: a Swift loop that calls UIKit or Foundation heavily can grow its memory steadily until the end of the run loop turn. You see a sawtooth in the memory gauge, or a spike that ends in termination.

### Swift's `autoreleasepool`

On Apple platforms Swift provides:

```swift
func autoreleasepool<E, Result>(
    invoking body: () throws(E) -> Result
) throws(E) -> Result where E: Error, Result: ~Copyable
```

It pushes a pool, runs the closure synchronously, and pops. Because the body is a synchronous closure, you cannot `await` inside it. In async code, put the synchronous, framework-heavy part of each iteration inside the pool and keep the `await` outside.

### Core Foundation ownership

Core Foundation is a C API with manual reference counting (`CFRetain`, `CFRelease`). Its naming rule:

- **Create rule**: a function with `Create` or `Copy` in its name returns an object you own (+1). You must release it.
- **Get rule**: any other function returns +0. Retain it if you keep it.

In **Swift**, almost all CF and Core Graphics APIs are annotated, so their results are managed automatically: `CGImageSourceCreateWithURL` returns a `CGImageSource` that ARC releases for you. Only unannotated functions return `Unmanaged<T>`, and you must say which rule applies by calling `takeRetainedValue()` (Create/Copy, +1) or `takeUnretainedValue()` (Get, +0) exactly once.

In **Objective-C with ARC**, ARC does not manage CF types at all, so moving an object between the two worlds needs a bridging cast:

| Cast | Function form | Ownership |
| --- | --- | --- |
| `(__bridge T)x` | none | No transfer: the pointer changes type, nobody retains or releases |
| `(__bridge_retained CFTypeRef)objcObject` | `CFBridgingRetain(obj)` | ARC to CF: you now own a +1 and must `CFRelease` it |
| `(__bridge_transfer id)cfObject` | `CFBridgingRelease(cf)` | CF to ARC: ARC takes over the +1 and releases it for you |

### `Unmanaged` for C callbacks

C APIs that take a callback usually take a `void *` context, and a C function pointer in Swift (`@convention(c)`) cannot capture anything. To get back to a Swift object inside the callback, you turn the object into a raw pointer and back:

- `Unmanaged.passUnretained(obj).toOpaque()`: no retain. You must guarantee `obj` outlives the registration (and unregister in `deinit`).
- `Unmanaged.passRetained(obj).toOpaque()`: +1. The C side now keeps the object alive; you must balance it with `release()` or `takeRetainedValue()` when the registration ends.
- Inside the callback: `Unmanaged<MyType>.fromOpaque(ptr).takeUnretainedValue()` to borrow it without changing counts.

### Memory warnings, NSCache and jetsam

iOS has no swap for app memory on iPhone (M-series iPads have had some since iPadOS 16). When the system is under pressure it first asks apps to shrink (memory warnings), then terminates processes, starting with background ones and ending with the foreground app if it exceeds its own limit. This mechanism is called **jetsam**. Termination for memory leaves no crash report from your code; it shows up as a jetsam event in device logs and in MetricKit exit metrics. The detail belongs in the performance section; the essentials:

- Your limit depends on the device. `os_proc_available_memory()` (iOS 13+) tells you how much headroom you have right now.
- The number that counts is the **footprint**: dirty and compressed memory, not virtual size. Decoded images are the usual culprit.
- Memory warnings arrive as `UIApplication.didReceiveMemoryWarningNotification`, `applicationDidReceiveMemoryWarning(_:)` and `UIViewController.didReceiveMemoryWarning()`. Drop caches and anything you can rebuild.

`NSCache` is the built-in answer to "cache that gives memory back": it is thread-safe, evicts automatically under memory pressure, does not copy its keys, and supports `countLimit` and `totalCostLimit` (treated as guidelines, not strict limits). Its keys and values must be objects, so Swift value-type keys need wrapping in an `NSObject` subclass with `isEqual` and `hash`.

### Weak collections

`Array`, `Set` and `Dictionary` hold strong references. When you need a collection that does not keep its members alive (observers, a registry of live objects), Foundation offers:

| Type | Factory | Behaviour |
| --- | --- | --- |
| `NSHashTable` | `.weakObjects()` | A set of weak references; `allObjects` returns the live ones |
| `NSMapTable` | `.strongToWeakObjects()` | Strong keys, weak values: entries disappear when values die |
| `NSMapTable` | `.weakToStrongObjects()` | Weak keys, strong values: values are **not** released immediately when the key dies; they linger until the table purges, for example when it resizes |

`count` on these collections can include entries whose objects have died. Use `allObjects`, or enumerate and skip `nil`, for an exact answer.

## Code examples

### An autorelease pool around a heavy loop

```swift
import UIKit

/// Re-encodes photos for upload. Without the inner pool, every decoded image and
/// encoded buffer can stay alive until the end of the current run loop turn.
func compressForUpload(_ urls: [URL], quality: CGFloat = 0.7) -> [Data] {
    var output: [Data] = []
    output.reserveCapacity(urls.count)

    for url in urls {
        autoreleasepool {
            guard let image = UIImage(contentsOfFile: url.path) else { return }
            let size = CGSize(width: 1280, height: 1280 * image.size.height / image.size.width)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let resized = UIGraphicsImageRenderer(size: size, format: format).image { _ in
                image.draw(in: CGRect(origin: .zero, size: size))
            }
            if let data = resized.jpegData(compressionQuality: quality) {
                output.append(data)      // only the result escapes the pool
            }
        }
    }
    return output
}
```

`autoreleasepool` returns the closure's result, so you can also write `let data = autoreleasepool { ... }`. For very cheap iterations, draining every 50 or 100 items is enough; the cost of a push and pop is small but not zero.

### Autorelease pools in async code

```swift
func importLargeArchive(_ files: [URL], store: ImportStore) async throws {
    for file in files {
        try Task.checkCancellation()
        // Synchronous, framework-heavy part inside the pool...
        let record = try autoreleasepool { try parseRecord(at: file) }
        // ...and the suspension point outside it. `await` is not allowed inside the closure.
        try await store.save(record)
    }
}

struct Record: Sendable { let id: String }
actor ImportStore { func save(_ record: Record) async throws {} }
func parseRecord(at url: URL) throws -> Record { Record(id: url.lastPathComponent) }
```

### Objective-C: `@autoreleasepool` and a dedicated queue

```objectivec
- (void)exportRows:(NSArray<NSDictionary *> *)rows toURL:(NSURL *)url {
    NSOutputStream *stream = [NSOutputStream outputStreamWithURL:url append:NO];
    [stream open];
    for (NSDictionary *row in rows) {
        @autoreleasepool {
            NSData *line = [NSJSONSerialization dataWithJSONObject:row options:0 error:NULL];
            [stream write:line.bytes maxLength:line.length];
        }   // line and JSON temporaries are released here, every iteration
    }
    [stream close];
}

// A serial queue that wraps every block in its own pool.
dispatch_queue_attr_t attr = dispatch_queue_attr_make_with_autorelease_frequency(
    DISPATCH_QUEUE_SERIAL, DISPATCH_AUTORELEASE_FREQUENCY_WORK_ITEM);
dispatch_queue_t exportQueue = dispatch_queue_create("com.example.export", attr);
```

The Swift equivalent is `DispatchQueue(label: "export", autoreleaseFrequency: .workItem)`.

### `Unmanaged` with a C callback

```swift
import Foundation

/// Listens for a Darwin notification posted by an app extension.
final class ExtensionSignalListener {
    private let name: CFNotificationName
    var onSignal: (() -> Void)?

    init(name: String) {
        self.name = CFNotificationName(name as CFString)
        let center = CFNotificationCenterGetDarwinNotifyCenter()
        // passUnretained: the centre does not keep us alive, so we must unregister in deinit.
        let observer = Unmanaged.passUnretained(self).toOpaque()

        CFNotificationCenterAddObserver(center, observer, { _, observer, _, _, _ in
            guard let observer else { return }
            // Borrow the instance back without changing its reference count.
            let listener = Unmanaged<ExtensionSignalListener>.fromOpaque(observer).takeUnretainedValue()
            listener.onSignal?()
        }, self.name.rawValue, nil, .deliverImmediately)
    }

    deinit {
        let center = CFNotificationCenterGetDarwinNotifyCenter()
        let observer = Unmanaged.passUnretained(self).toOpaque()
        CFNotificationCenterRemoveObserver(center, observer, name, nil)
    }
}
```

The callback literal is a `@convention(c)` function: it cannot capture `self`, which is exactly why the context pointer exists. If the registration could outlive the object, use `passRetained` and balance it with `Unmanaged<...>.fromOpaque(ptr).release()` when unregistering.

### An unannotated API that returns `Unmanaged`

```swift
import MobileCoreServices

// A legacy, unannotated function: the "Copy" in its name means +1.
func preferredExtension(forUTI uti: String) -> String? {
    guard let unmanaged = UTTypeCopyPreferredTagWithClass(uti as CFString, kUTTagClassFilenameExtension) else {
        return nil
    }
    return unmanaged.takeRetainedValue() as String   // consume the +1 exactly once
}
```

New code uses `UTType` from UniformTypeIdentifiers instead; the example shows the pattern you meet in older code.

### Objective-C bridging casts with the Keychain

```objectivec
NSData *ReadToken(NSString *account) {
    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrAccount: account,
        (__bridge id)kSecReturnData: @YES,
    };
    CFTypeRef result = NULL;
    // __bridge: lend the dictionary to a CF API, no ownership change.
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    if (status != errSecSuccess) return nil;
    // "Copy" returned +1; CFBridgingRelease hands that +1 to ARC.
    return CFBridgingRelease(result);
}
```

### `NSCache` with a value-type key and cost

```swift
import UIKit

final class ThumbnailCache: @unchecked Sendable {   // NSCache is thread-safe
    private final class Key: NSObject {
        let id: String
        let size: Int
        init(id: String, size: Int) { self.id = id; self.size = size }
        override var hash: Int { id.hashValue ^ size }
        override func isEqual(_ object: Any?) -> Bool {
            guard let other = object as? Key else { return false }
            return id == other.id && size == other.size
        }
    }

    private let cache = NSCache<Key, UIImage>()

    init(megabytes: Int = 50) {
        cache.totalCostLimit = megabytes * 1_024 * 1_024
    }

    func image(id: String, size: Int) -> UIImage? {
        cache.object(forKey: Key(id: id, size: size))
    }

    func insert(_ image: UIImage, id: String, size: Int) {
        // Cost = decoded bytes, which is what actually uses memory.
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        cache.setObject(image, forKey: Key(id: id, size: size), cost: cost)
    }

    func removeAll() { cache.removeAllObjects() }
}
```

### A multicast delegate with `NSHashTable`

```swift
import Foundation

@MainActor
protocol ConnectivityObserver: AnyObject {
    func connectivityChanged(isOnline: Bool)
}

@MainActor
final class ConnectivityHub {
    private let observers = NSHashTable<AnyObject>.weakObjects()

    func add(_ observer: any ConnectivityObserver) { observers.add(observer) }
    func remove(_ observer: any ConnectivityObserver) { observers.remove(observer) }

    func broadcast(isOnline: Bool) {
        // allObjects is a strong snapshot of the live members only.
        for case let observer as any ConnectivityObserver in observers.allObjects {
            observer.connectivityChanged(isOnline: isOnline)
        }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Swift does not use autorelease, so `autoreleasepool` is obsolete." Swift's own objects are not autoreleased, but UIKit, Foundation and many system frameworks autorelease temporaries internally. A loop that calls them heavily still grows until the pool drains.

> [!TRAP]
> "ARC releases autoreleased objects at the end of the scope." They are released when the **pool** pops, which on the main thread is at the latest at the end of the run loop turn. An `autoreleasepool` block is how you make that the end of an iteration.

> [!WARNING]
> You cannot `await` inside `autoreleasepool { }`: the closure is synchronous. Keep the suspension outside, and wrap only the synchronous work of each iteration.

> [!TRAP]
> `takeRetainedValue()` versus `takeUnretainedValue()` is not a style choice. Use the wrong one and you either leak (+1 never released) or over-release (crash later, often far from the bug). Follow the Create/Copy rule, and call `take...` exactly once per `Unmanaged` value.

> [!WARNING]
> `passUnretained(self)` in a C registration is a promise that `self` outlives the registration. If the object can die first, the callback reads a freed object. Unregister in `deinit`, or use `passRetained` and release when unregistering.

> [!TRAP]
> "`NSCache` is a dictionary with a size limit." Its limits are not strict, it can evict at any time (including objects you just inserted), it does not copy keys, and enumeration is not supported. Never use it as the only copy of data you cannot recreate.

> [!TRAP]
> "`NSMapTable.weakToStrongObjects()` frees the value when the key dies." The key entry is zeroed, but the strong value can stay in memory until the table purges. For "attach data to an object for its lifetime", associated objects or a value stored on the object itself are more reliable.

## Interview questions

### Q1. What is autorelease, and why does Objective-C need it?

`autorelease` means "release this object later, when the current autorelease pool drains". It exists because of the ownership convention: methods outside the `alloc`, `new`, `copy`, `mutableCopy` and `init` families return objects the caller does not own. The callee created the object and holds a +1 on it, but it cannot release before returning or the object would die. So it autoreleases: the object is registered in the current pool and gets its `release` when the pool is popped, by which time the caller has either retained it or finished with it.

Under ARC you never write `autorelease`, but the compiler still emits it in the same situations, and an optimisation (the return value handshake) removes it when caller and callee are both ARC and cooperate.

### Q2. When are autorelease pools drained on the main thread, and on background threads?

On the main thread, the run loop puts a pool around each callout: a touch, a timer fire, the blocks waiting on the main queue. In practice, everything autoreleased while handling one event is released when its handler has returned, at the latest at the end of that run loop turn. You may still hear that run loop observers pop one pool per turn; iOS 26 and 27 have no such observers.

GCD queues manage pools according to `autoreleaseFrequency`: `.workItem` wraps each block, `.inherit` takes the target queue's behaviour, `.never` does nothing per block. Global queues and the Swift concurrency pool drain pools, but not at a point you should rely on. Threads you create yourself must set up a pool; otherwise the runtime creates one lazily and drains it only at thread exit. The rule of thumb: if a block of code autoreleases a lot, give it its own pool rather than reasoning about who drains when.

### Q3. When would you write `autoreleasepool` in a Swift app?

When a single synchronous stretch of code calls Objective-C framework APIs many times and produces large temporaries. Typical cases:

- a loop that decodes, resizes or encodes images (`UIImage`, `UIGraphicsImageRenderer`, `jpegData`),
- parsing or serialising many records through Foundation (`JSONSerialization`, `NSString` APIs, `PropertyListSerialization`),
- iterating a large directory tree with `FileManager`,
- long-running work on a thread or queue that does not drain its pool per item.

The symptom is a memory graph that climbs throughout the loop and drops only at the end, or a jetsam termination during an import. The fix is `autoreleasepool { }` around the body of each iteration (or every N iterations). I confirm the effect with the Allocations instrument rather than adding pools speculatively, because for pure-Swift code they do nothing.

### Q4. Does the return value optimisation mean Swift never autoreleases?

No. The handshake (`objc_autoreleaseReturnValue` in the callee, `objc_retainAutoreleasedReturnValue` in the caller, coordinated through thread-local storage) removes the autorelease for the **returned object** when both sides participate. Swift's calls into Objective-C use it, so many results never enter a pool.

But the framework method itself may autorelease many **internal** temporaries while computing the result: intermediate strings, image representations, dictionaries, bridged collections. Those go into the current pool regardless of how the caller receives the result. Code compiled without ARC uses the handshake only when it is optimised and the method ends with `return [object autorelease]`, and some bridging paths do not use it at all. So "Swift calling Cocoa in a loop" is still the main reason to use pools in Swift.

### Q5. Can you use `autoreleasepool` with async/await?

Not across a suspension point. `autoreleasepool(invoking:)` takes a synchronous closure, so `await` inside it does not compile. That is deliberate: a pool belongs to a thread, and an async function can resume on a different thread after a suspension, so a pool spanning an `await` would make no sense.

The pattern is to split each iteration: do the synchronous, framework-heavy part inside `autoreleasepool { }` and return a plain value, then `await` with that value outside the pool. If the heavy part itself is async (for example, a network call returning a large payload), the payload is a Swift value or a retained object, not an autoreleased one, so it is released normally when it goes out of use.

### Q6. Explain the Core Foundation Create and Get rules.

Core Foundation uses manual reference counting with a naming convention. A function whose name contains `Create` or `Copy` returns an object you own (+1): you must `CFRelease` it, or hand ownership to ARC. Any other function (the Get rule, like `CFArrayGetValueAtIndex`) returns an object you do not own (+0): if you want to keep it, retain it.

In Swift, nearly all CF and Core Graphics APIs are annotated, so Swift applies the rule automatically and you never call `CFRelease`. Only unannotated functions come in as `Unmanaged<T>`, and then the rule tells you whether to call `takeRetainedValue()` (Create/Copy) or `takeUnretainedValue()` (Get). Getting it wrong leaks or over-releases, and the over-release crashes later, far from the cause.

### Q7. What do `__bridge`, `__bridge_retained` and `__bridge_transfer` do?

They tell Objective-C ARC what happens to ownership when a pointer moves between an Objective-C object type and a Core Foundation type, because ARC manages the first and not the second.

- `__bridge`: a pure type cast. No retain, no release. Use it to lend an ARC object to a CF function for the duration of a call (`(__bridge CFDictionaryRef)query`), or to look at a CF object you do not own.
- `__bridge_retained` (or `CFBridgingRetain`): ARC object to CF with a +1. You now own a CF reference and must `CFRelease` it.
- `__bridge_transfer` (or `CFBridgingRelease`): CF object you own (+1, from a Create or Copy function) to ARC. ARC takes over that +1 and releases it when the variable goes away.

A common correct combination: `NSData *data = CFBridgingRelease(copiedResult);` after `SecItemCopyMatching`. A common bug: using `__bridge` on a Copy result, which leaks it.

### Q8. How do you pass a Swift object through a C API's `void *` context?

Convert it to an opaque pointer with `Unmanaged`, and convert back in the callback:

```swift
let context = Unmanaged.passUnretained(self).toOpaque()           // UnsafeMutableRawPointer
// in the @convention(c) callback:
let owner = Unmanaged<Owner>.fromOpaque(context).takeUnretainedValue()
```

The key decision is ownership. `passUnretained` does not retain, so you promise the object outlives the registration and you unregister in `deinit`. `passRetained` adds a +1 that the C side holds, which keeps the object alive as long as it is registered, and you must balance it with `release()` (or one `takeRetainedValue()`) when you unregister, otherwise it leaks.

You need this because a `@convention(c)` function pointer cannot capture context. A Swift closure literal passed to such an API compiles only if it captures nothing.

### Q9. What does this code do wrong?

```swift
func registerObserver() {
    let handler = EventHandler()
    let ctx = Unmanaged.passUnretained(handler).toOpaque()
    legacy_register_callback(ctx) { ctx in
        Unmanaged<EventHandler>.fromOpaque(ctx!).takeUnretainedValue().handle()
    }
}
```

`handler` is a local, and `passUnretained` does not retain it. As soon as `registerObserver` returns (or earlier, after its last use), `handler` is freed, but the C library keeps the dangling pointer and calls back into freed memory later. That is a use-after-free that may crash randomly or corrupt memory.

Fix it by making ownership explicit. Either keep `handler` alive somewhere with a known lifetime (a property of a long-lived object) and unregister before it dies, or transfer a +1 to the C side:

```swift
let ctx = Unmanaged.passRetained(handler).toOpaque()
// ...when unregistering:
Unmanaged<EventHandler>.fromOpaque(ctx).release()
```

### Q10. How do you respond to memory warnings, and what is `NSCache` good for?

Memory warnings arrive through `UIApplication.didReceiveMemoryWarningNotification`, the app delegate and `UIViewController.didReceiveMemoryWarning()`. They mean the system is short of memory and is about to terminate processes. The right response is to drop anything you can rebuild: decoded image caches, precomputed layouts, prefetched data. Modern view controllers no longer unload their views on warnings, so this is entirely your code's job.

`NSCache` does much of that for you. It evicts objects automatically under memory pressure, is thread-safe without extra locking, does not copy keys, and supports `countLimit` and `totalCostLimit` with a cost you supply (I use decoded byte size for images). Limits are guidelines, and objects can disappear at any time, so it is only for data you can recreate. It is not a source of truth and you cannot enumerate it. Many teams still also clear their own caches on the memory warning notification because the eviction timing is not under your control.

### Q11. What is jetsam, and how does it relate to the topics above?

Jetsam is the kernel mechanism that terminates processes when the device is low on memory, or when a single app exceeds its per-device memory limit. iPhones do not swap app memory to disk; iOS compresses it, then kills processes. Your app gets no exception and no crash report from your code. You see it as a jetsam event in device logs, and in production through MetricKit's exit metrics (memory-limit terminations in foreground and background).

What counts is the footprint: dirty plus compressed memory. Autoreleased temporaries piling up in a loop, a decoded image cache without limits, and leaked screens all add to it. That is why autorelease pools in import loops, `NSCache` with real costs, and leak fixing are really jetsam prevention. `os_proc_available_memory()` lets you check headroom before a big operation. Detailed footprint analysis belongs in the performance topics.

### Q12. When would you use `NSHashTable` or `NSMapTable`?

When you need a collection that does not keep its members alive. `NSHashTable.weakObjects()` is a set of weak references, ideal for a multicast delegate or a list of observers: observers that die simply disappear, and `allObjects` gives a strong snapshot of the live ones to iterate safely.

`NSMapTable` supports any combination of strong and weak keys and values. `strongToWeakObjects()` maps identifiers to live objects without retaining them, for example an identity map of loaded models. `weakToStrongObjects()` is tempting for "data attached to an object", but the strong values are not released immediately when the key dies; they wait until the table purges. Also, `count` may include dead entries.

In pure Swift, an array of a small `struct Weak<T: AnyObject> { weak var value: T? }` with periodic compaction is a common alternative that keeps type safety.

### Q13. A photo import crashes on older devices with no crash log. How do you investigate?

No crash log plus a memory-heavy feature points to a jetsam termination. Steps:

1. Confirm: check device logs for a jetsam event naming the app, or MetricKit memory-limit exits for that build. In Xcode, the debugger stops with an `EXC_RESOURCE` memory limit exception when running attached.
2. Reproduce with the Allocations instrument and the memory gauge on the oldest supported device. Look for the shape: steady growth through the import loop and a drop at the end means autoreleased temporaries; growth that never drops means retained data (an unbounded array of decoded images, a leak).
3. Fix accordingly: wrap each iteration in `autoreleasepool`; decode at display size with ImageIO thumbnails instead of full-size `UIImage`s; keep encoded data or file URLs rather than decoded images; process in bounded batches; check `os_proc_available_memory()` before large steps.
4. Verify with the same instrument run that the peak is flat, then watch the memory exit metrics in the next release.

> [!SENIOR]
> The most common root cause I have seen is not the pool but holding decoded images: a 12-megapixel photo is about 48 MB decoded at 4 bytes per pixel. The pool fixes the sawtooth; downsampling fixes the peak. Mention both.

## Problem solving

### Problem 1: Bound the memory of a directory scan

This function walks every file under a folder and records its size by name. On a large folder its memory climbs with every file it visits. Rewrite it so the peak stays flat, and explain why your change works.

```swift
func fingerprint(of root: URL) -> [String: Int] {
    var result: [String: Int] = [:]
    let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.fileSizeKey])!
    for case let url as URL in enumerator {
        let values = try? url.resourceValues(forKeys: [.fileSizeKey])
        let name = (url.lastPathComponent as NSString).deletingPathExtension
        result[name] = values?.fileSize ?? 0
    }
    return result
}
```

#### Solution

```swift
import Foundation

func fingerprint(of root: URL) -> [String: Int] {
    var result: [String: Int] = [:]
    guard let enumerator = FileManager.default.enumerator(
        at: root,
        includingPropertiesForKeys: [.fileSizeKey]
    ) else { return result }

    var done = false
    while !done {
        // Drain autoreleased URLs, resource dictionaries and NSString temporaries every 200 items.
        autoreleasepool {
            for _ in 0..<200 {
                guard let url = enumerator.nextObject() as? URL else {
                    done = true
                    return
                }
                let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
                let name = url.deletingPathExtension().lastPathComponent
                result[name] = size
            }
        }
    }
    return result
}
```

`FileManager`'s enumerator is Objective-C: each `nextObject()` returns a URL and builds resource-value dictionaries and strings, many of them autoreleased. In a single synchronous call they all stay alive until the run loop turn ends. Batching iterations inside `autoreleasepool` releases them every 200 items, so the peak is proportional to the batch, not to the folder. The result dictionary holds only Swift strings and integers, which escape the pool normally. Using `deletingPathExtension()` on `URL` also avoids an explicit `NSString` bridge.

### Problem 2: A safe C callback registration

A C library exposes `void tick_register(void *ctx, void (*cb)(void *ctx))` and `void tick_unregister(void *ctx)`. Write a Swift wrapper class that forwards ticks to a closure, cannot be used after free, and does not leak.

#### Solution

```swift
// Imported from C:
// func tick_register(_ ctx: UnsafeMutableRawPointer?, _ cb: (@convention(c) (UnsafeMutableRawPointer?) -> Void)?)
// func tick_unregister(_ ctx: UnsafeMutableRawPointer?)

final class TickSubscription {
    private let onTick: () -> Void
    private var context: UnsafeMutableRawPointer?

    init(onTick: @escaping () -> Void) {
        self.onTick = onTick
    }

    func start() {
        guard context == nil else { return }
        // Unretained: the subscription's owner controls its lifetime, and deinit unregisters.
        let ctx = Unmanaged.passUnretained(self).toOpaque()
        context = ctx
        tick_register(ctx) { ctx in
            guard let ctx else { return }
            Unmanaged<TickSubscription>.fromOpaque(ctx).takeUnretainedValue().onTick()
        }
    }

    func stop() {
        guard let ctx = context else { return }
        tick_unregister(ctx)
        context = nil
    }

    deinit { stop() }   // the C side never holds a pointer to a freed object
}
```

The C library never owns the object, so there is no retain to balance and no leak. Safety comes from the invariant that registration never outlives the object: `deinit` always unregisters. If the library can deliver a callback on another thread while `tick_unregister` runs, or **after** it returns, this is not enough; you would then use `passRetained` and release the +1 in the library's "unregistered" callback, so the object stays alive until the last callback is done.

## Recap

- Autorelease means "release when the pool drains"; Objective-C uses it for +0 return values.
- Pools are a per-thread stack; the main run loop drains at least once per turn; GCD follows `autoreleaseFrequency`; your own threads need a pool.
- Swift still meets autorelease through framework internals; use `autoreleasepool { }` around heavy Cocoa loops, never across an `await`.
- Create and Copy return +1, Get returns +0; Swift handles annotated CF APIs and gives you `Unmanaged` for the rest.
- `__bridge` changes type only, `__bridge_retained` gives CF a +1, `__bridge_transfer` hands a +1 to ARC.
- `Unmanaged.passUnretained` for context pointers needs a guaranteed unregister; `passRetained` needs a balancing release.
- Memory warnings mean drop rebuildable data; `NSCache` evicts automatically but is never a source of truth.
- Jetsam kills on footprint without a crash report; decoded images are the usual cause.
- `NSHashTable.weakObjects()` and `NSMapTable` give weak collections; weak-keyed map values can linger.
