---
title: Structural Patterns
summary: Adapter, decorator, facade, proxy, composite, bridge and flyweight in Swift, shown on analytics SDKs, caching and retrying clients, media facades, weak timer proxies, the view hierarchy and cell reuse.
level: advanced
tags: [architecture, design-patterns, structural, adapter, decorator, facade, proxy, composite, flyweight, swift]
checked: 2026-12-23
---

## Overview

**Structural patterns** are about how objects are wrapped and combined to form larger structures without making every piece know about every other. In iOS work you use them constantly:

- Every third-party SDK you integrate should sit behind an **adapter**, or the vendor's API leaks into 60 files.
- Caching, logging, metrics and retries are cleanest as **decorators** stacked around a repository or HTTP client.
- AVFoundation, PassKit and StoreKit are powerful and fiddly; a **facade** gives your features a handful of simple methods.
- `Timer` and `CADisplayLink` retain their targets; a weak **proxy** breaks the cycle.
- The view hierarchy is a **composite**, and `UITableView` cell reuse is a **flyweight** plus an object pool.

Interviewers probe two things. First, can you tell the wrapping patterns apart by **intent**, since adapter, decorator, facade and proxy all look like "a class holding another class"? Second, can you build them correctly in Swift: protocol-based wrappers that compose, continuations that resume exactly once, caches that do not duplicate in-flight work, and proxies that do not crash when the target is gone.

## How it works under the hood

### Same shape, different intent

| Pattern | Intent | Interface it exposes | iOS example |
| --- | --- | --- | --- |
| Adapter | Make an incompatible interface fit the one you need | A **different** interface (yours) | Third-party analytics SDK behind `AnalyticsTracking`; completion API behind `async` |
| Decorator | Add behaviour without changing the interface | The **same** interface | `CachingRepository` wrapping `RemoteRepository` |
| Facade | Simplify a complex subsystem | A **smaller** interface over many objects | `AudioPlayback` over `AVAudioSession`, `AVPlayer`, `MPNowPlayingInfoCenter` |
| Proxy | Control access to an object | The **same** interface | Lazy image loading, weak timer target, permission checks |
| Composite | Treat a tree of objects like one object | The **same** interface for leaf and group | `UIView` hierarchy, `CompositeTracker` |
| Bridge | Let abstraction and implementation vary independently | Two hierarchies joined by composition | Logger front end with interchangeable sinks |
| Flyweight | Share fine-grained objects to save memory | Shared intrinsic state, extrinsic state passed in | Cell reuse, `UIImage(named:)` cache, shared formatters |

### Wrapping in Swift: protocols, generics and the Objective-C runtime

In Swift, most structural patterns are a type that conforms to a protocol and holds another value conforming to the same (or a different) protocol. Two implementation details matter:

- **Existential versus generic wrappers.** `struct LoggingRepository { let wrapped: any ArticleRepository }` stores an existential box and calls through a witness table. `struct LoggingRepository<Base: ArticleRepository> { let wrapped: Base }` is specialised by the compiler, so a stack of three decorators can compile down to direct calls, at the cost of longer type names (`Logging<Caching<Remote>>`). In app code the existential form is usually the right trade for readability; in hot paths (a parser, an image pipeline), generics win.
- **Message forwarding.** Objective-C gives you a dynamic proxy mechanism Swift lacks. When an object does not implement a selector, and `resolveInstanceMethod(_:)` does not add one, the runtime calls `forwardingTarget(for:)` (fast path: return another object to send the message to), then `methodSignatureForSelector:` and `forwardInvocation:` (slow path, Objective-C only). `NSProxy` is a root class built for this, but you cannot usefully subclass it in Swift: it has no initialiser to call, and `NSInvocation` is unavailable. From Swift you subclass `NSObject` and override `forwardingTarget(for:)`.

### The view hierarchy is a composite

`UIView` treats a single label and a screen with 300 subviews identically: both respond to `layoutSubviews`, `draw(_:)`, `hitTest(_:with:)`, `sizeThatFits(_:)` and `isHidden`. Operations recurse down the tree. Hit-testing is the clearest case:

```mermaid
flowchart TD
  W["UIWindow hitTest"] --> C{"Point inside, visible, interactive?"}
  C -- "No" --> N["Return nil"]
  C -- "Yes" --> S["Ask subviews in reverse order, frontmost first"]
  S --> H{"A subview returned a view?"}
  H -- "Yes" --> R["Return that deepest view"]
  H -- "No" --> Self["Return self"]
```

Each `CALayer` tree mirrors the view tree, and the render server composites the layer tree into the frame. The composite pattern is why `view.alpha = 0.5` fades the whole subtree and why `isUserInteractionEnabled = false` on a container disables everything inside it.

### Flyweight in the frameworks

- **Cell reuse.** A table view keeps a reuse queue per identifier. Only enough cells to fill the screen plus a small buffer exist; scrolling re-binds existing cells with new data. The cell's structure (subviews, constraints) is the shared intrinsic state; the row's model is extrinsic state passed in when you configure it.
- **`UIImage(named:)`** caches decoded images in a system cache keyed by name, so 50 cells showing the same icon share one image. `UIImage(contentsOfFile:)` does not cache.
- **Tagged pointers and small strings.** `NSNumber` and short `NSString` values can be encoded inside the pointer itself, and Swift `String` stores up to 15 UTF-8 bytes inline on 64-bit platforms. Not the GoF flyweight exactly, but the same idea: avoid allocating many tiny objects.

## Code examples

### Adapter: a third-party analytics SDK

Vendor SDKs have their own naming, `[String: Any]` dictionaries, static entry points and threading rules. An adapter translates **your** domain events into the vendor's calls, so features never import the SDK and a vendor change touches one file.

```swift
import Foundation

// Shape of a typical vendor API (stands in for the real SDK module)
final class VendorAnalytics {
    static func logEvent(_ name: String, parameters: [String: Any]?) { /* vendor code */ }
    static func setUserID(_ id: String?) { /* vendor code */ }
}

// Your domain vocabulary, owned by an Analytics interface module
enum AppEvent: Sendable, Equatable {
    case productViewed(id: String, price: Decimal)
    case checkoutStarted(itemCount: Int)
    case signedIn(method: String)
}

protocol AnalyticsTracking: Sendable {
    func track(_ event: AppEvent)
    func identify(userID: String?)
}

// The adapter: the only file that imports the vendor SDK
struct VendorAnalyticsAdapter: AnalyticsTracking {
    func track(_ event: AppEvent) {
        let (name, parameters) = Self.translate(event)
        VendorAnalytics.logEvent(name, parameters: parameters)
    }

    func identify(userID: String?) { VendorAnalytics.setUserID(userID) }

    // Pure and testable: the mapping is where vendor naming rules live.
    static func translate(_ event: AppEvent) -> (String, [String: Any]) {
        switch event {
        case let .productViewed(id, price):
            ("view_item", ["item_id": id, "value": NSDecimalNumber(decimal: price).doubleValue])
        case let .checkoutStarted(count):
            ("begin_checkout", ["items": count])
        case let .signedIn(method):
            ("login", ["method": method])
        }
    }
}
```

### Adapter: a legacy completion-handler API to async/await

```swift
import Foundation

struct Profile: Sendable, Equatable { let id: String; let name: String }
enum ProfileError: Error { case malformed }

// Legacy Objective-C era API: completion on an arbitrary queue, untyped payload
final class LegacyProfileAPI {
    func fetchProfile(userID: String, completion: @escaping (NSDictionary?, NSError?) -> Void) {
        /* existing networking */
    }
}

protocol ProfileFetching: Sendable {
    func profile(userID: String) async throws -> Profile
}

// @unchecked because LegacyProfileAPI predates Sendable; it is documented as thread-safe.
struct LegacyProfileAdapter: ProfileFetching, @unchecked Sendable {
    let api: LegacyProfileAPI

    func profile(userID: String) async throws -> Profile {
        try await withCheckedThrowingContinuation { continuation in
            api.fetchProfile(userID: userID) { dictionary, error in
                // Every path resumes exactly once. A missed resume leaks the task forever;
                // a double resume traps at run time with a checked continuation.
                if let error {
                    continuation.resume(throwing: error)
                } else if let id = dictionary?["id"] as? String, let name = dictionary?["name"] as? String {
                    continuation.resume(returning: Profile(id: id, name: name))
                } else {
                    continuation.resume(throwing: ProfileError.malformed)
                }
            }
        }
    }
}
```

The rest of the app sees `ProfileFetching` with `async throws` and typed models. When the backend team replaces the legacy API, you write a new conformer and delete the adapter.

### Decorator: caching, logging and retrying around the same interface

A decorator conforms to the same protocol as the object it wraps, adds one behaviour, and delegates the rest. Because each decorator has one job, you can stack them in the composition root and test each one alone.

```mermaid
flowchart LR
  VM["ArticleViewModel"] --> L["LoggingArticleRepository"]
  L --> C["CachingArticleRepository"]
  C --> R["RemoteArticleRepository"]
  R --> H["RetryingHTTPClient"]
  H --> U["URLSessionHTTPClient"]
```

```swift
import Foundation
import os

struct Article: Sendable, Equatable { let id: String; let title: String }

protocol ArticleRepository: Sendable {
    func article(id: String) async throws -> Article
}

// Caching decorator with a time-to-live and de-duplication of concurrent requests.
actor CachingArticleRepository: ArticleRepository {
    private let wrapped: any ArticleRepository
    private let ttl: Duration
    private let clock = ContinuousClock()
    private var cache: [String: (article: Article, storedAt: ContinuousClock.Instant)] = [:]
    private var inFlight: [String: Task<Article, any Error>] = [:]

    init(wrapping wrapped: any ArticleRepository, ttl: Duration = .seconds(300)) {
        self.wrapped = wrapped
        self.ttl = ttl
    }

    func article(id: String) async throws -> Article {
        if let entry = cache[id], clock.now - entry.storedAt < ttl { return entry.article }
        if let task = inFlight[id] { return try await task.value }   // join, do not refetch

        let task = Task { try await wrapped.article(id: id) }
        inFlight[id] = task
        defer { inFlight[id] = nil }

        let article = try await task.value
        cache[id] = (article, clock.now)
        return article
    }
}

// Logging decorator: same interface, adds timing and error logging.
struct LoggingArticleRepository: ArticleRepository {
    let wrapped: any ArticleRepository
    private let logger = Logger(subsystem: "com.example.reader", category: "articles")

    init(wrapping wrapped: any ArticleRepository) { self.wrapped = wrapped }

    func article(id: String) async throws -> Article {
        let start = ContinuousClock.now
        do {
            let article = try await wrapped.article(id: id)
            let elapsed = ContinuousClock.now - start
            logger.debug("article \(id, privacy: .public) in \(String(describing: elapsed), privacy: .public)")
            return article
        } catch {
            logger.error("article \(id, privacy: .public) failed: \(error.localizedDescription, privacy: .public)")
            throw error
        }
    }
}

// Composition root: the order is a design decision (see Q5).
// let repository = LoggingArticleRepository(wrapping:
//     CachingArticleRepository(wrapping: RemoteArticleRepository(client: client)))
```

Note the actor reentrancy handling: while the first call is suspended at `await task.value`, another caller can enter `article(id:)`. Because the task is registered **before** the suspension point, the second caller finds it and joins instead of starting a duplicate request.

A retrying HTTP client is the same pattern one layer down:

```swift
import Foundation

protocol HTTPClient: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

struct RetryingHTTPClient: HTTPClient {
    let wrapped: any HTTPClient
    var maxAttempts = 3
    var baseDelay: Duration = .milliseconds(300)

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var attempt = 0
        while true {
            attempt += 1
            let canRetry = attempt < maxAttempts && request.isIdempotent
            do {
                let result = try await wrapped.send(request)
                guard canRetry, (500...599).contains(result.1.statusCode) else { return result }
            } catch let error as URLError where canRetry && error.isTransient {
                // fall through to back off and retry
            }
            // Exponential backoff with jitter; Task.sleep throws if the caller cancels.
            let factor = pow(2, Double(attempt - 1)) * Double.random(in: 0.8...1.2)
            try await Task.sleep(for: baseDelay * factor)
        }
    }
}

extension URLRequest {
    var isIdempotent: Bool { ["GET", "HEAD", "PUT", "DELETE", "OPTIONS"].contains(httpMethod ?? "GET") }
}

extension URLError {
    // .notConnectedToInternet is left out: retrying while offline fails again and costs battery.
    var isTransient: Bool {
        [.timedOut, .networkConnectionLost, .cannotConnectToHost].contains(code)
    }
}
```

> [!SENIOR]
> Retries multiply load. If 100,000 clients each retry three times while the backend is overloaded, you have quadrupled the traffic on a struggling service. Production retry decorators need jitter, a cap on attempts, respect for `Retry-After` headers on 429 and 503 responses, no retries for other 4xx errors or cancellation, and idempotency keys for any `POST` you do want to retry, such as payments. Agree the policy with the backend team; it is a system property, not a client detail.

### Facade: one simple API over AVFoundation and MediaPlayer

Playing audio properly touches the audio session category, an `AVPlayer`, the lock-screen Now Playing info, remote commands from headphones and CarPlay, and interruptions from phone calls. Features should not know any of that. A facade exposes what the product needs.

```swift
import AVFoundation
import MediaPlayer

struct Track: Sendable { let url: URL; let title: String; let artist: String; let duration: TimeInterval }

@MainActor
final class AudioPlayback {
    private let player = AVPlayer()
    private var current: Track?
    private(set) var isPlaying = false

    init() { configureRemoteCommands() }

    func play(_ track: Track) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .spokenAudio)
        try session.setActive(true)
        player.replaceCurrentItem(with: AVPlayerItem(url: track.url))
        current = track
        resume()
    }

    func resume() {
        player.play()
        isPlaying = true
        publishNowPlaying()
    }

    func pause() {
        player.pause()
        isPlaying = false
        publishNowPlaying()
    }

    func skip(by seconds: Double) async {
        let target = player.currentTime() + CMTime(seconds: seconds, preferredTimescale: 600)
        _ = await player.seek(to: target)
        publishNowPlaying()
    }

    private func publishNowPlaying() {
        guard let current else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: current.title,
            MPMediaItemPropertyArtist: current.artist,
            MPMediaItemPropertyPlaybackDuration: current.duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: player.currentTime().seconds,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
        ]
    }

    private func configureRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in self?.resume(); return .success }
        center.pauseCommand.addTarget { [weak self] _ in self?.pause(); return .success }
        // A full implementation also observes AVAudioSession.interruptionNotification
        // and route changes (headphones unplugged should pause).
    }
}
```

Features call `play`, `pause`, `resume` and `skip(by:)`. The facade does not prevent advanced use: a feature that genuinely needs `AVPlayer` can still use AVFoundation directly. A facade **simplifies**; it does not forbid.

The same shape works for payments: a `PaymentsFacade.pay(cart:) async throws -> Receipt` that hides Apple Pay sheet presentation, the card SDK's tokenisation, 3-D Secure challenges and the backend confirmation call behind one method.

### Proxy: lazy loading and weak targets

A **virtual proxy** stands in for an expensive object and creates it on first use.

```swift
import UIKit

protocol ImageDataLoading: Sendable { func data(from url: URL) async throws -> Data }

/// Stands in for an image that has not been downloaded or decoded yet.
actor LazyRemoteImage {
    private let url: URL
    private let loader: any ImageDataLoading
    private var loaded: UIImage?
    private var loading: Task<UIImage, any Error>?

    init(url: URL, loader: any ImageDataLoading) {
        self.url = url
        self.loader = loader
    }

    func image() async throws -> UIImage {
        if let loaded { return loaded }
        if let loading { return try await loading.value }
        let task = Task {
            let data = try await loader.data(from: url)
            guard let image = UIImage(data: data)?.preparingForDisplay() else { throw URLError(.cannotDecodeContentData) }
            return image
        }
        loading = task
        defer { loading = nil }
        let image = try await task.value
        loaded = image
        return image
    }
}
```

`preparingForDisplay()` (iOS 15+) decodes synchronously on the thread that calls it. Here that is the actor, not the main thread, so the first frame that shows the image does not pay for decoding.

A **weak proxy** solves a retain cycle that `[weak self]` cannot reach. `Timer(target:selector:)` and `CADisplayLink(target:selector:)` **strongly retain their target**, and the run loop retains the timer or display link. A view that stores the display link and passes itself as target is not deallocated until someone invalidates the link.

```swift
import UIKit

/// Forwards messages to a weakly held target. Breaks target-selector retain cycles.
final class WeakProxy: NSObject {
    private weak var target: NSObjectProtocol?

    init(_ target: NSObjectProtocol) {
        self.target = target
        super.init()
    }

    override func responds(to aSelector: Selector!) -> Bool {
        (target?.responds(to: aSelector) ?? false) || super.responds(to: aSelector)
    }

    // Fast forwarding path: the runtime resends the message to the returned object.
    override func forwardingTarget(for aSelector: Selector!) -> Any? { target }
}

final class PulsingDotView: UIView {
    private var displayLink: CADisplayLink?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            displayLink?.invalidate()   // also removes the run loop's strong reference
            displayLink = nil
        } else if displayLink == nil {
            let link = CADisplayLink(target: WeakProxy(self), selector: #selector(step(_:)))
            link.add(to: .main, forMode: .common)
            displayLink = link
        }
    }

    @objc private func step(_ link: CADisplayLink) {
        let phase = link.targetTimestamp.truncatingRemainder(dividingBy: 1)
        alpha = 0.5 + 0.5 * sin(phase * 2 * .pi)
    }
}
```

The Objective-C version uses `NSProxy`, a root class designed for forwarding. Returning a dummy value from `forwardInvocation:` means a message sent after the target is gone is swallowed instead of crashing:

```objectivec
@interface WeakProxy : NSProxy
+ (instancetype)proxyWithTarget:(id)target;
@property (nonatomic, weak, readonly) id target;
@end

@implementation WeakProxy
+ (instancetype)proxyWithTarget:(id)target {
    WeakProxy *proxy = [WeakProxy alloc];
    proxy->_target = target;
    return proxy;
}
- (id)forwardingTargetForSelector:(SEL)selector { return _target; }
- (BOOL)respondsToSelector:(SEL)selector { return [_target respondsToSelector:selector]; }
// Slow path, reached only when _target is nil: swallow the message.
- (NSMethodSignature *)methodSignatureForSelector:(SEL)selector {
    return [NSObject instanceMethodSignatureForSelector:@selector(init)];
}
- (void)forwardInvocation:(NSInvocation *)invocation {
    void *nothing = NULL;
    [invocation setReturnValue:&nothing];
}
@end
```

> [!TIP]
> For `Timer`, prefer the block API (`Timer.scheduledTimer(withTimeInterval:repeats:block:)`, iOS 10+) with `[weak self]`, and invalidate it when the owner goes off screen. For periodic async work, a `Task` with `try await Task.sleep(for:)` in a loop, cancelled in `onDisappear` or by SwiftUI's `.task` modifier, avoids the problem entirely. The weak proxy remains the standard fix for target-selector APIs such as `CADisplayLink`.

A **protection proxy** checks access before delegating, for example a `GatedCamera` that conforms to `CameraCapturing` and checks `AVCaptureDevice.authorizationStatus(for: .video)` and a feature flag before forwarding to the real capture service.

### Composite: one tracker that fans out to many

```swift
struct CompositeTracker: AnalyticsTracking {
    let children: [any AnalyticsTracking]

    func track(_ event: AppEvent) { children.forEach { $0.track(event) } }
    func identify(userID: String?) { children.forEach { $0.identify(userID: userID) } }
}

struct ConsoleTracker: AnalyticsTracking {
    func track(_ event: AppEvent) { print("[analytics]", event) }
    func identify(userID: String?) {}
}

// Composition root: features hold one AnalyticsTracking and never know there are three.
// let tracker = CompositeTracker(children: [
//     VendorAnalyticsAdapter(),
//     InternalWarehouseTracker(client: client),
//     ConsoleTracker(),          // debug builds only
// ])
```

Because `CompositeTracker` conforms to the same protocol as its children, composites can nest: a `CompositeTracker` for marketing vendors inside the root composite. A simplified version of the view hierarchy's composite hit-testing looks like this:

```swift
import UIKit

extension UIView {
    /// Roughly what UIKit's hitTest(_:with:) does, written out to show the recursion.
    func sketchHitTest(_ point: CGPoint) -> UIView? {
        guard !isHidden, isUserInteractionEnabled, alpha > 0.01, self.point(inside: point, with: nil) else {
            return nil
        }
        for subview in subviews.reversed() {                 // frontmost first
            let converted = subview.convert(point, from: self)
            if let hit = subview.sketchHitTest(converted) { return hit }
        }
        return self
    }
}
```

### Bridge, briefly: logging front end and sinks

Bridge separates an abstraction from its implementation so both can grow independently. A logging system has an **abstraction** side (levels, categories, redaction, sampling) and an **implementation** side (where logs go: `os.Logger`, a file, a remote collector). Without a bridge you get `RedactedFileLogger`, `SampledRemoteLogger` and every other combination.

```swift
import os

protocol LogSink: Sendable { func write(level: OSLogType, category: String, message: String) }

struct UnifiedLoggingSink: LogSink {
    func write(level: OSLogType, category: String, message: String) {
        Logger(subsystem: "com.example.app", category: category).log(level: level, "\(message, privacy: .public)")
    }
}

struct AppLogger: Sendable {
    let category: String
    let sinks: [any LogSink]
    var redact: @Sendable (String) -> String = { $0 }

    func info(_ message: String) { emit(.info, message) }
    func error(_ message: String) { emit(.error, message) }

    private func emit(_ level: OSLogType, _ message: String) {
        let clean = redact(message)
        sinks.forEach { $0.write(level: level, category: category, message: clean) }
    }
}
```

The difference from an adapter is timing and intent: an adapter is retrofitted to make two existing interfaces fit; a bridge is designed up front so two dimensions of variation stay independent.

### Flyweight: shared images, shared formatters, reused cells

```swift
import UIKit

/// Thumbnails keyed by URL and pixel size. NSCache evicts under memory pressure
/// and is internally thread-safe, hence @unchecked Sendable on this thin wrapper.
final class ThumbnailCache: @unchecked Sendable {
    static let shared = ThumbnailCache()
    private let cache = NSCache<NSString, UIImage>()

    init(costLimitBytes: Int = 50 * 1024 * 1024) {
        cache.totalCostLimit = costLimitBytes
    }

    private func key(_ url: URL, _ size: CGSize) -> NSString {
        "\(url.absoluteString)#\(Int(size.width))x\(Int(size.height))" as NSString
    }

    func image(for url: URL, size: CGSize) -> UIImage? { cache.object(forKey: key(url, size)) }

    func insert(_ image: UIImage, for url: URL, size: CGSize) {
        let cost = Int(image.size.width * image.scale * image.size.height * image.scale * 4)  // decoded bytes
        cache.setObject(image, forKey: key(url, size), cost: cost)
    }
}
```

Formatters are the other classic flyweight. `DateFormatter` and `NumberFormatter` are expensive to create, so older code keeps one per format string. Modern code uses `FormatStyle` (`date.formatted(.dateTime.day().month())`), which is a cheap value type with caching handled by Foundation, so you get the flyweight benefit without managing it.

Cell reuse is flyweight plus an object pool. The bug that comes with it is **stale extrinsic state**: a reused cell still shows the previous row's image while the new one loads. Reset it in `prepareForReuse()` (or rebuild the content configuration each time) and tie image loads to the cell's current item so a late response for an old row is ignored.

## Pitfalls and interview traps

> [!TRAP]
> "Adapter, decorator and proxy are the same thing." They share a shape but differ by intent and interface. Adapter changes the interface. Decorator keeps the interface and adds behaviour. Proxy keeps the interface and controls access (lazily, safely or remotely). Facade offers a new, smaller interface over many objects.

> [!WARNING]
> A continuation that is never resumed leaves the awaiting task suspended forever, with no crash. A checked continuation logs a misuse warning when it is dropped; an unsafe one gives you nothing. A continuation resumed twice traps with `withCheckedContinuation` and is undefined behaviour with `withUnsafeContinuation`. In an adapter, write every branch of the callback with an explicit resume, including "no data and no error".

> [!TRAP]
> "`[weak self]` fixes my `CADisplayLink` leak." The display link API takes a target and selector, not a closure, and retains the target. `[weak self]` has nothing to apply to. You need a weak proxy as the target, plus `invalidate()` when the owner goes off screen.

> [!WARNING]
> A caching decorator without in-flight de-duplication causes a thundering herd: ten cells asking for the same avatar fire ten requests before the first one completes. Store the in-flight `Task` before the first `await`, and let later callers await it.

> [!TRAP]
> "A facade must wrap everything in the subsystem." A facade covers the common path. Trying to expose every AVFoundation option through it turns it into a worse copy of AVFoundation. Keep it small and let advanced features use the subsystem directly.

> [!WARNING]
> Retrying non-idempotent requests (a `POST` that creates an order) can double-charge a customer if the first attempt succeeded but the response was lost. Retry only idempotent methods, or use an idempotency key the backend honours.

## Interview questions

### Q1. Adapter, decorator, proxy and facade all wrap another object. How do you tell them apart?

By intent and by the interface they expose. An **adapter** converts one interface into another that the client expects: the vendor's `logEvent(_:parameters:)` behind your `AnalyticsTracking.track(_:)`, or a completion-handler API behind `async throws`. A **decorator** exposes the same interface as the wrapped object and adds behaviour such as caching, logging or retrying; you can stack several. A **proxy** also exposes the same interface but controls access to the real object: it may create it lazily, check permissions, hold it weakly or represent something remote. A **facade** exposes a new, smaller interface over a whole subsystem of objects, such as a four-method `AudioPlayback` over `AVAudioSession`, `AVPlayer` and the MediaPlayer framework.

A useful test: if the client could swap the wrapper for the wrapped object without code changes, it is a decorator or proxy. If the wrapper's whole purpose is that the client never sees the wrapped API, it is an adapter or facade. Decorators add responsibilities; proxies gate access.

### Q2. How would you integrate a third-party analytics SDK so it can be replaced later?

Define the analytics vocabulary in your own interface module: an `AppEvent` enum (or typed event structs) and an `AnalyticsTracking` protocol with `track` and `identify`. Features depend only on that module. Write one adapter per vendor that translates `AppEvent` into vendor names and parameter dictionaries; it is the only file that imports the SDK. Combine adapters with a composite if several vendors receive events, and configure everything at the composition root.

This gives three wins. Replacing a vendor means a new adapter and a one-line change at the root. The event-to-vendor mapping is a pure function you can unit test, which catches renamed events before they silently break dashboards. And feature modules do not link the SDK, which keeps build times and binary dependencies contained.

Two details matter in production. The SDK's initialisation and consent handling (privacy settings, App Tracking Transparency where relevant) belong in the adapter or its setup, not in features. And event names should be reviewed as a contract with the data team, because the adapter is where renames happen.

### Q3. How do you adapt a completion-handler or delegate-based API to async/await?

For a **single result**, wrap the call in `withCheckedThrowingContinuation` and resume exactly once on every path: success, error, and the awkward "neither data nor error" case. Checked continuations trap on a double resume and log if a continuation is dropped without being resumed, which makes mistakes visible in development. Many Apple APIs already have async versions generated from Objective-C completion handlers, so check before writing an adapter.

For **multiple values over time**, such as delegate callbacks from `CLLocationManager` or a Bluetooth peripheral, use `AsyncStream` or `AsyncThrowingStream`. Store the continuation, `yield` from each delegate callback, call `finish` when the source ends, and set `onTermination` so cancelling the consuming task stops the underlying work, for example calling `stopUpdatingLocation()`.

Threading needs care: delegate callbacks arrive on whatever queue the API documents, so in Swift 6 mark delegate methods `nonisolated` and hop or assert isolation explicitly. And choose a buffering policy deliberately: `.bufferingNewest(1)` suits location, while an unbounded buffer can grow without limit if the consumer is slow.

### Q4. Write a caching decorator for a repository. How do you prevent duplicate in-flight requests?

The decorator conforms to the same `ArticleRepository` protocol and wraps another conformer. I make it an `actor` so its dictionaries are protected. On each call it checks the cache and returns a fresh-enough entry. If not, it checks a dictionary of in-flight `Task`s keyed by ID and awaits an existing task if one is there. Otherwise it creates a `Task` that calls the wrapped repository, stores it in the in-flight dictionary **before** awaiting it, awaits the value, stores the result with a timestamp, and removes the in-flight entry in a `defer`.

The ordering is the key detail. Actors are reentrant: while one call is suspended on `await`, another call can run. If the task were stored only after the `await`, ten concurrent callers would all miss the cache and all start requests. Registering the task before the first suspension makes the second caller find and join it.

Further decisions for production: a TTL appropriate to the data, an eviction policy or size cap, whether errors are cached (usually not, or only briefly), and invalidation hooks when the user edits the entity. For images, an `NSCache` with cost limits replaces the dictionary so the system can evict under memory pressure.

### Q5. You stack logging, caching, retry and authentication decorators. In what order, and why?

Order changes behaviour, so I decide it deliberately. A typical stack, from the caller inward: **logging or metrics** outermost if I want to measure what the feature experiences (including cache hits), then **caching**, then the repository's remote implementation, which uses an HTTP client stacked as **authentication** (adds the token, refreshes on 401, replays once) outside **retry** (handles transient network errors and 5xx with backoff) outside the raw `URLSession` client.

Reasons: caching should sit outside retry and auth so cache hits skip the network logic entirely. Retry should sit inside auth so a retry reuses the current token rather than triggering a refresh per attempt, and so a 401 is handled by auth rather than retried blindly. Logging placement depends on the question: outer logging measures user-perceived latency; inner logging measures each network attempt. Many teams have both, at different levels.

I keep the stack visible in one function in the composition root and test each decorator alone with a stub underneath. Hiding the order inside a framework makes these behaviours hard to reason about during an incident.

### Q6. What should a retrying client never retry, and how do you avoid making outages worse?

It should not retry non-idempotent requests unless the backend supports idempotency keys, because a lost response to a successful `POST` would create a duplicate order or payment. It should not retry 4xx errors (the request is wrong and will fail again), except 408 and 429 with care, nor cancellation (`CancellationError`, `URLError.cancelled`), since the user or the system no longer wants the result. It should not retry decoding errors.

To avoid amplifying outages: cap attempts (two or three), use exponential backoff with jitter so clients do not retry in lockstep, honour `Retry-After` on 429 and 503, and stop retrying after a budget of time, not just a count. At larger scale, a client-side circuit breaker that stops calling a failing endpoint for a while protects both the backend and the battery. Retries should also respect `waitsForConnectivity` and reachability: retrying while offline only drains power.

And make retries observable: log the attempt count and final outcome so you can tell from production data whether retries are hiding a real problem.

### Q7. What is a facade, and when does it turn into a god object?

A facade gives a simple, purpose-built interface over a complex subsystem, so clients do the common thing without knowing the subsystem's objects and rules. `AudioPlayback` with `play`, `pause` and `skip` hides audio session categories, `AVPlayer` item management, Now Playing info and remote commands. A `PaymentsFacade.pay(cart:)` hides Apple Pay, card tokenisation, 3-D Secure and server confirmation.

It turns into a god object when it accumulates responsibilities that belong to different subsystems or features: the media facade starts handling downloads, analytics, subscription checks and playlist persistence, and every team edits it. Warning signs are many unrelated methods, many dependencies in its initialiser, and frequent merge conflicts on its file.

To keep it healthy, scope a facade to one subsystem and one capability, keep it thin (it orchestrates; it does not contain business rules), let it be composed of smaller services, and allow clients with advanced needs to use the subsystem directly. If the facade's interface starts mirroring the subsystem's, it is no longer simplifying anything.

### Q8. Name the kinds of proxy and give an iOS example of each.

A **virtual proxy** defers creating an expensive object until it is needed: a `LazyRemoteImage` that downloads and decodes only when a cell first asks for the image, or a lazily loaded heavy view controller behind a placeholder.

A **protection proxy** checks access before delegating: a camera service wrapper that checks `AVCaptureDevice.authorizationStatus(for:)` and a feature flag, or a repository wrapper that blocks writes in a read-only demo mode.

A **remote proxy** represents an object in another address space: on macOS, `NSXPCConnection.remoteObjectProxy` returns an object that conforms to your protocol and forwards each call across the process boundary to a helper. On iOS the everyday equivalent is a generated API client that stands in for a server-side resource.

A **smart reference** adds bookkeeping on access, such as reference counting or weak holding. The weak proxy used as a `CADisplayLink` target is one: it holds the real target weakly and forwards messages to it.

Under the hood, Objective-C's forwarding mechanism makes dynamic proxies cheap: `forwardingTarget(for:)` redirects a message to another object, and `NSProxy` exists specifically as a root class for this.

### Q9. Why do `Timer` and `CADisplayLink` cause retain cycles, and how does a weak proxy fix them?

The target-selector initialisers for `Timer` and `CADisplayLink` retain their target strongly, and the run loop retains a scheduled timer or added display link. If a view controller creates a display link with `target: self` and stores it in a property, the run loop keeps the link alive, the link keeps the controller alive, and `deinit` never runs, so you cannot even invalidate the link in `deinit`. `[weak self]` does not help because there is no closure.

A weak proxy is a small `NSObject` subclass that holds the real target `weak` and overrides `forwardingTarget(for:)` to return it, plus `responds(to:)` so the runtime finds the selector. The display link retains the proxy, not the controller, so the controller can be deallocated. You still invalidate the link when the owner goes off screen (in `didMoveToWindow` or `viewDidDisappear`), because after the target is gone the Swift proxy returns `nil` from forwarding and the message would crash with "unrecognized selector".

In Objective-C the classic implementation subclasses `NSProxy` and swallows messages in `forwardInvocation:` once the target is gone. For `Timer`, the block-based API with `[weak self]` avoids the proxy entirely.

### Q10. How is the UIView hierarchy an example of the composite pattern?

A single label and a container with hundreds of subviews share the `UIView` interface, and operations recurse through the tree uniformly. Layout runs `layoutSubviews` top-down, each view positioning its children and then each child laying out its own. Hit-testing calls `hitTest(_:with:)` on the window, which checks that the point is inside and the view is visible and interactive, then asks subviews in reverse order (frontmost first) and returns the deepest view that claims the point. Properties such as `alpha`, `isHidden`, `transform` and `isUserInteractionEnabled` apply to the whole subtree. The layer tree mirrors the view tree, and the render server composites it into the final frame.

Knowing the recursion helps with real problems. Enlarging a small button's touch area means overriding `point(inside:with:)`. A child extending outside its parent's bounds receives no touches unless the parent's `hitTest` is overridden. A deep, wide tree costs layout and rendering time, which is why flattening hierarchies helps scrolling. The same composite thinking applies to your own code: a composite tracker or validator that holds children conforming to the same protocol.

### Q11. What is the flyweight pattern, and how does cell reuse relate to it?

Flyweight shares objects that would otherwise exist in large numbers, by separating **intrinsic** state (shared and immutable) from **extrinsic** state (supplied by the client per use). `UIImage(named:)` is a direct example: every call for the same asset name returns an image from a system cache, so 200 rows showing the same icon share one decoded image.

Cell reuse is flyweight combined with an object pool. The table or collection view keeps a reuse queue per identifier and only creates enough cells to fill the visible area plus a buffer. Each cell's view structure is the reused part; the row's model is extrinsic state you bind when the cell is dequeued. This keeps memory and allocation cost flat regardless of the number of rows.

The classic bug is leftover state: a reused cell briefly shows the previous row's image or keeps a selected style. Fixes are resetting in `prepareForReuse()`, rebuilding content configurations each time, cancelling the old image request, and checking when an image arrives that the cell still represents the same item. With diffable data sources, configuring cells from the current item identifier makes this check natural.

### Q12. Why use `NSCache` rather than a dictionary for an image cache?

`NSCache` is built for caches of objects that can be recreated. It evicts entries automatically under memory pressure, supports a `countLimit` and a `totalCostLimit` where you pass a cost per object (decoded image bytes are the right cost for images), and it is thread-safe, so concurrent readers and writers do not need your own lock. It also does not copy its keys the way `NSMutableDictionary` does.

A dictionary grows until the app receives a memory warning and is killed if you do not clear it, and in Swift it needs a lock or actor for concurrent access.

Trade-offs: `NSCache` eviction is not strictly LRU and its exact policy is not documented, so do not depend on it for correctness. Entries can disappear at any time, so treat it as a hint and be ready to reload. It also needs class-type keys and values (`NSString`, `UIImage`), so Swift value types need wrapping. For a predictable policy, such as an LRU memory cache backed by a disk cache, teams write their own or use an image library, and still respond to memory warnings.

### Q13. Are property wrappers decorators?

They are decorators of **storage**: a property wrapper wraps the get and set of a property with extra behaviour while the property keeps its type. `@Clamped(0...100) var volume` validates on set, `@AppStorage("theme")` persists to `UserDefaults` and invalidates the SwiftUI view, `@Published` emits to subscribers on `willSet`, and a hand-written `@Atomic` would put a lock around access. The compiler synthesises a backing `_volume` of the wrapper type and an accessor that forwards to its `wrappedValue`, plus `$volume` for its `projectedValue`.

They differ from object decorators in scope: they decorate one property, are fixed at compile time, and cannot be stacked dynamically at the composition root. Composition of several wrappers on one property is allowed but ordered and can be confusing.

There are traps. A lock-based `@Atomic` wrapper makes each get and set atomic, but `count += 1` is a get then a set, so it is still a race. And in SwiftUI, Observation (`@Observable`) is a macro, not a property wrapper: it rewrites stored properties into tracked accessors, which is why it can track reads per property while `@Published` could not.

### Q14. What is the bridge pattern, and how is it different from adapter?

Bridge splits a concept into two independent hierarchies, an **abstraction** and an **implementation**, connected by composition, so you can add to either side without a combinatorial explosion of subclasses. A logging system is a good iOS example: the abstraction side handles levels, categories, redaction and sampling (`AppLogger`), the implementation side handles where logs go (`os.Logger`, a rotating file, a remote collector). Any logger configuration can use any combination of sinks. Without the bridge you end up with `RedactedFileLogger`, `SampledRemoteLogger` and so on.

Adapter has a similar structure but different timing and intent. An adapter is applied **after the fact** to make an existing interface fit a client that expects something else, such as a vendor SDK behind your protocol. A bridge is a **design decision up front** to keep two dimensions of change independent. In practice a bridge's implementation side is often filled by adapters: a `RemoteLogSink` that adapts a vendor's logging SDK to your `LogSink` protocol.

### Q15. Design the networking stack of a large app using structural patterns. Where does each concern go?

I build it as a chain of small types around one `HTTPClient` protocol, assembled in the composition root. The base is a `URLSessionHTTPClient` over a session with a custom configuration and a delegate; certificate pinning, if required, lives in that delegate's authentication challenge handler because that is where the trust evaluation happens. Around it go decorators: **retry** with backoff and jitter for idempotent requests, **authentication** that injects the access token and, on a 401, refreshes once through a single-flight actor so concurrent requests share one refresh, **metrics** that record latency and status per endpoint, and **logging** with redaction of headers and bodies.

Above the client, each feature has repositories that adapt endpoints into domain models and may have their own caching decorators. Third-party SDKs that make network calls (analytics, crash reporting) sit behind adapters in their own modules. For UI tests and previews, a stub client or a `URLProtocol` subclass replaces the base layer without changing anything above it.

The trade-offs I would call out: explicit decorator order makes behaviour reviewable; too many layers make stack traces long, so keep each decorator small and named after its concern; and policies like retries and timeouts are agreed with the backend team because they affect server load, not just the client.

## Problem solving

### Problem 1: Test a retry decorator without real delays

Using the `HTTPClient` protocol and `RetryingHTTPClient` above, write tests proving that a GET is retried on a 503 until it succeeds, and that a POST is never retried. Tests must not wait for real backoff delays.

#### Solution

Make the delay injectable so tests run instantly. A clean way is to inject a sleep function.

```swift
import Foundation
import Testing

struct RetryingHTTPClient: HTTPClient {
    let wrapped: any HTTPClient
    var maxAttempts = 3
    var baseDelay: Duration = .milliseconds(300)
    var sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var attempt = 0
        while true {
            attempt += 1
            let canRetry = attempt < maxAttempts && request.isIdempotent
            do {
                let result = try await wrapped.send(request)
                guard canRetry, (500...599).contains(result.1.statusCode) else { return result }
            } catch let error as URLError where canRetry && error.isTransient {}
            try await sleep(baseDelay * pow(2, Double(attempt - 1)))
        }
    }
}

/// Returns scripted status codes in order and counts calls.
actor ScriptedClient: HTTPClient {
    private var statuses: [Int]
    private(set) var calls = 0
    init(_ statuses: [Int]) { self.statuses = statuses }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        calls += 1
        let status = statuses.isEmpty ? 200 : statuses.removeFirst()
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        return (Data(), response)
    }
}

@Test func getIsRetriedUntilSuccess() async throws {
    let scripted = ScriptedClient([503, 503, 200])
    let client = RetryingHTTPClient(wrapped: scripted, sleep: { _ in })
    let (_, response) = try await client.send(URLRequest(url: URL(string: "https://x.test/a")!))
    #expect(response.statusCode == 200)
    #expect(await scripted.calls == 3)
}

@Test func postIsNeverRetried() async throws {
    let scripted = ScriptedClient([503, 200])
    let client = RetryingHTTPClient(wrapped: scripted, sleep: { _ in })
    var request = URLRequest(url: URL(string: "https://x.test/orders")!)
    request.httpMethod = "POST"
    let (_, response) = try await client.send(request)
    #expect(response.statusCode == 503)
    #expect(await scripted.calls == 1)
}
```

The decorator is tested against a scripted inner client, which is the main payoff of the pattern: each layer is testable alone. Injecting `sleep` (or a `Clock`) removes real time from the test, so the suite stays fast and deterministic.

### Problem 2: Adapt `CLLocationManager` to an `AsyncStream`

Write an adapter that exposes location updates as `AsyncStream<CLLocation>`, starts updates when the stream is requested, and stops them when the consuming task is cancelled.

#### Solution

```swift
import CoreLocation

@MainActor
final class LocationStreamAdapter: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var continuation: AsyncStream<CLLocation>.Continuation?
    private var streamID = 0

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    }

    func updates() -> AsyncStream<CLLocation> {
        continuation?.finish()   // one consumer at a time; end any previous stream
        streamID += 1
        let id = streamID
        return AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
            self.continuation = continuation
            continuation.onTermination = { [weak self] _ in
                Task { @MainActor in self?.stopStream(id) }
            }
            manager.requestWhenInUseAuthorization()
            manager.startUpdatingLocation()
        }
    }

    private func stopStream(_ id: Int) {
        guard id == streamID else { return }   // a newer stream took over: leave it running
        manager.stopUpdatingLocation()
        continuation = nil
    }

    // CLLocationManager calls its delegate on the thread it was created on, the main thread here.
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated {
            locations.forEach { continuation?.yield($0) }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
        // locationUnknown is temporary: Core Location keeps trying, so keep the stream open.
        if let error = error as? CLError, error.code == .locationUnknown { return }
        MainActor.assumeIsolated { continuation?.finish() }
    }
}

// Usage in a view model:
// for await location in adapter.updates() { route.append(location.coordinate) }
// Cancelling the task (for example SwiftUI's .task ending) triggers onTermination.
```

The adapter turns a delegate protocol into the shape modern code consumes, with lifetime tied to the consumer: when the `for await` loop's task is cancelled, `onTermination` stops the hardware. `.bufferingNewest(1)` drops stale fixes if the consumer is slow, which is the right policy for location. On iOS 17+, `CLLocationUpdate.liveUpdates()` is Apple's own async sequence and makes this adapter unnecessary for new code; the pattern still applies to any delegate API without an async version, such as many Bluetooth and accessory SDKs.

## Recap

- Adapter changes the interface, decorator adds behaviour behind the same interface, proxy controls access behind the same interface, facade offers a smaller interface over a subsystem.
- Put every third-party SDK behind an adapter in its own module; keep the event mapping pure and tested.
- Continuations must resume exactly once on every path; use `AsyncStream` with `onTermination` for delegate-style APIs.
- Stack caching, logging, auth and retry as decorators in the composition root, and decide their order deliberately.
- Caching decorators must de-duplicate in-flight requests by storing the task before the first `await`.
- Retry only idempotent requests and transient failures, with capped attempts, backoff, jitter and `Retry-After`.
- `Timer` and `CADisplayLink` retain their targets; use a weak proxy (`forwardingTarget(for:)` or `NSProxy`) and invalidate off screen.
- The view hierarchy is a composite; hit-testing and layout recurse, frontmost subview first for touches.
- Flyweight shows up as cell reuse, `UIImage(named:)` and shared formatters; reset extrinsic state on reuse and prefer `NSCache` with costs for images.
