---
title: Networking with URLSession
summary: How URLSession is built (sessions, configurations, tasks, delegate queues), what happens on the wire when you send a request, and how caching, background transfers, WebSockets and metrics really work.
level: core
tags: [ios, networking, urlsession, http, caching, background-transfer, websocket, network-framework]
checked: 2026-12-23
---

## Overview

The backend team and the iOS team disagree about a slow home screen. The server logs say 40 ms per request. The app, on mobile data, measures almost 200 ms for the same requests, and the screen makes six of them in a row. Both teams are right. The difference comes from this helper:

```swift
func fetch(_ request: URLRequest) async throws -> Data {
    let session = URLSession(configuration: .default)
    return try await session.data(for: request).0
}
```

Open connections belong to the session. A new session has none, so every call pays for a new TCP and TLS handshake before the first byte of the request leaves the phone. With one long-lived session, the second request would reuse the connection that the first one opened.

`URLSession` is the Foundation API almost every iOS networking stack sits on, including Alamofire and most generated API clients. A candidate who has only called `URLSession.shared.data(from:)` cannot answer the usual follow-ups: which queue does the delegate run on, why do background sessions refuse data tasks, what does `waitsForConnectivity` change, and why did the response not come from the cache.

At senior level the questions shift to design and diagnosis. How do you resume a 2 GB download after the app was killed? How do you measure DNS and TLS time in production, or know whether a request used HTTP/3? What does certificate pinning cost operationally? This page goes one level below the API on each of those.

## How it works under the hood

### The four objects

```mermaid
flowchart LR
  Config["URLSessionConfiguration: copied at init"] --> Session["URLSession"]
  Session --> Pool["Connection pool per host, HTTP/2 and HTTP/3 multiplexing"]
  Session --> Tasks["Tasks: data, upload, download, stream, WebSocket"]
  Session --> DQ["Delegate queue: serial OperationQueue"]
  Session --> Stores["URLCache, HTTPCookieStorage, URLCredentialStorage"]
  Tasks --> Pool
```

- **`URLSessionConfiguration`** holds policy: timeouts, cache, cookie storage, extra headers, cellular and constrained-network rules, connection limits, protocol classes. The session **copies** it at initialisation. Changing the configuration object afterwards has no effect on the session.
- **`URLSession`** owns a connection pool, the stores, and a delegate. It is designed to be long-lived and shared by many tasks. A session strongly retains its delegate until you call `finishTasksAndInvalidate()` or `invalidateAndCancel()`, which is a classic leak if you create sessions per screen.
- **Tasks** are the units of work: `URLSessionDataTask`, `URLSessionUploadTask`, `URLSessionDownloadTask`, `URLSessionStreamTask` and `URLSessionWebSocketTask`. They start suspended in the completion-handler and delegate APIs and run when you call `resume()`. The async APIs create and resume a task for you.
- **The delegate queue** is where delegate callbacks and completion handlers run. If you pass `nil`, the session creates a **serial** `OperationQueue`. It is never the main queue unless you pass `.main`. The async APIs resume your function on whatever executor it was isolated to, so a `@MainActor` view model gets its result back on the main actor.

### Configurations

| Configuration | Storage | Survives app exit | Typical use |
| --- | --- | --- | --- |
| `URLSession.shared` | Shared disk cache, shared cookie store | No | Quick requests with no custom policy or delegate |
| `.default` | Disk cache and persistent cookies/credentials | No | Your main API session with custom headers and timeouts |
| `.ephemeral` | In-memory cache, cookies and credentials only | No | Private browsing style flows, auth flows you do not want on disk |
| `.background(withIdentifier:)` | Transfers run in a system daemon (`nsurlsessiond`) | Yes | Large uploads and downloads that must finish while suspended or after termination |

`URLSession.shared` cannot have a delegate and you cannot change its configuration. It is fine for a sample app and wrong for a production client that needs auth challenges, metrics or a custom cache.

### Async APIs (iOS 15+)

`data(for:)`, `data(from:)`, `upload(for:from:)`, `upload(for:fromFile:)`, `download(for:)`, `download(from:)`, `download(resumeFrom:)` and `bytes(for:)` / `bytes(from:)`. Each takes an optional per-task `delegate:` (a `URLSessionTaskDelegate`) for auth challenges, metrics and redirection on just that call. They respect Swift task cancellation: cancelling the enclosing `Task` cancels the underlying `URLSessionTask` and the call throws `URLError(.cancelled)` (not `CancellationError`).

`bytes(for:)` returns `URLSession.AsyncBytes`, an `AsyncSequence` of `UInt8` with a `.lines` view. It is how you consume server-sent events or newline-delimited JSON without buffering the whole body.

The async APIs are **not** supported on background sessions. A background session must use a delegate because the app may not be running when the transfer finishes.

### What happens when you tap send

```mermaid
sequenceDiagram
  participant App as "App task"
  participant Sess as "URLSession"
  participant DNS as "Resolver"
  participant Srv as "Server"
  App->>Sess: "data for request"
  Sess->>Sess: "check URLCache by policy"
  Sess->>Sess: "reuse pooled connection if one fits host and protocol"
  Sess->>DNS: "resolve host, Happy Eyeballs IPv6 and IPv4"
  Sess->>Srv: "TCP handshake, or QUIC for HTTP/3"
  Sess->>Srv: "TLS 1.3 handshake, ALPN picks h2 or http/1.1"
  Sess->>Sess: "evaluate server trust, ATS, pinning delegate"
  Sess->>Srv: "HTTP request headers and body"
  Srv-->>Sess: "response headers, then body"
  Sess->>Sess: "store in cache, cookies"
  Sess-->>App: "Data and URLResponse"
```

1. **Cache lookup.** Depending on the request's `cachePolicy`, the session may answer from `URLCache` without the network, or add `If-None-Match` / `If-Modified-Since` to revalidate.
2. **Connection reuse.** If an open connection to the same host, port and TLS settings exists in the pool, the request goes on it. With HTTP/2 and HTTP/3 many requests share one connection as streams, so the next steps are skipped. This is the single biggest latency win and the reason you keep one session.
3. **DNS.** The system resolver (with any configured encrypted DNS) resolves the host. The Network framework races IPv6 and IPv4 ("Happy Eyeballs") and uses whichever connects first.
4. **Transport.** TCP three-way handshake for HTTP/1.1 and HTTP/2. HTTP/3 runs over QUIC on UDP, which combines transport and TLS handshakes and avoids TCP head-of-line blocking.
5. **TLS.** TLS 1.2 or 1.3. App Transport Security (ATS) requires TLS 1.2+ and forward secrecy by default. ALPN negotiates `h2` or `http/1.1`. The server certificate chain is evaluated against the system trust store, and your delegate gets a `NSURLAuthenticationMethodServerTrust` challenge if it implements one.
6. **Request and response.** Headers, body, then response headers (`didReceive response`), then body chunks. Redirects go through `willPerformHTTPRedirection`. Cookies are stored, the response may be cached, and the task completes.

### HTTP/2, HTTP/3 and connection reuse

- **HTTP/2** multiplexes many streams over one TCP connection with header compression. A lost TCP packet stalls every stream on that connection (TCP head-of-line blocking).
- **HTTP/3** runs over QUIC: streams are independent, loss on one stream does not stall others, handshakes are faster, and connection migration survives a Wi-Fi to cellular switch. `URLSession` supports HTTP/3 and uses it when the server advertises it with an `Alt-Svc` header (or an HTTPS DNS record). The first request to a host usually goes over HTTP/2 and later ones switch. `URLRequest.assumesHTTP3Capable` skips that discovery when you control the server.
- `httpMaximumConnectionsPerHost` limits HTTP/1.1 connections. It matters little for HTTP/2 and HTTP/3, where one connection carries everything.
- Connection pools are **per session**. Ten sessions to the same host means ten handshakes and ten pools. One long-lived session per configuration is the rule.

### Timeouts and connectivity

- `timeoutIntervalForRequest` (default 60 seconds) is an **idle** timeout: the maximum time between packets. A slow download that keeps receiving bytes never hits it.
- `timeoutIntervalForResource` (default 7 days) is the maximum time for the whole transfer including retries and waiting.
- `waitsForConnectivity = true` (iOS 11+) changes failure behaviour: when there is no usable path, the task **waits** instead of failing immediately with `notConnectedToInternet`, and the delegate gets `urlSession(_:taskIsWaitingForConnectivity:)` once, which is where you show "Waiting for network". The resource timeout still bounds the wait. Background sessions always wait.
- `allowsExpensiveNetworkAccess` and `allowsConstrainedNetworkAccess` (iOS 13+) let you respect Low Data Mode and personal hotspot; `allowsCellularAccess` blocks cellular entirely.

### Reachability with NWPathMonitor

`NWPathMonitor` (Network framework) reports the current path: `status` (`satisfied`, `unsatisfied`, `requiresConnection`), interface types, `isExpensive` and `isConstrained`. Use it to **inform UI** ("You are offline", "Sync paused on Low Data Mode") and to trigger a sync when the path becomes satisfied. Do not use it as a preflight gate before every request: the path can say satisfied while the server is unreachable (captive portal, DNS failure) and unsatisfied paths can recover between the check and the request. Send the request with `waitsForConnectivity` and handle the error.

### Caching

`URLCache` implements HTTP caching on top of an in-memory and on-disk store. For a response to be stored, roughly all of these must hold: the request is a GET, the response is a 2xx (or certain cacheable codes), `Cache-Control` does not say `no-store`, the session has a cache, and the response is not too large (about 5 percent of the disk cache). Your delegate's `urlSession(_:dataTask:willCacheResponse:)` can modify or veto it.

| `URLRequest.CachePolicy` | Behaviour |
| --- | --- |
| `.useProtocolCachePolicy` (default) | Follow HTTP semantics: fresh responses come from cache, stale ones are revalidated with ETag / Last-Modified |
| `.reloadIgnoringLocalCacheData` | Always go to the network |
| `.returnCacheDataElseLoad` | Use any cached response, even stale; load if missing |
| `.returnCacheDataDontLoad` | Cache only; fail if missing (an offline mode) |
| `.reloadRevalidatingCacheData` | Always revalidate with the server |

A 304 Not Modified is handled inside `URLSession`: you receive a 200 with the cached body. That is why you rarely see 304s in app code.

### Cookies and authentication challenges

`HTTPCookieStorage` stores and sends cookies automatically when `httpShouldSetCookies` is true. The default configuration shares the app's cookie storage; ephemeral sessions keep their own in memory; `WKWebView` uses a separate `WKHTTPCookieStore`, so syncing cookies between web views and `URLSession` is manual.

Authentication challenges arrive at `urlSession(_:didReceive:)` (session level, for server trust, client certificates, NTLM and Negotiate) or `urlSession(_:task:didReceive:)` (task level, for HTTP Basic and Digest). The async variant returns `(URLSession.AuthChallengeDisposition, URLCredential?)`. Most apps only handle **server trust**, for certificate pinning, and send bearer tokens in a header rather than through the challenge system.

**Certificate pinning**, in short: you constrain which keys can authenticate your server, either declaratively with `NSPinnedDomains` in `Info.plist` (iOS 14+, SPKI SHA-256 hashes for leaf or CA identities) or in code by evaluating `SecTrust` in the server-trust challenge. By default don't pin. If a rule demands it, pin public keys (SPKI) you control, not the certificate and not a CA's intermediate, always ship a backup pin, and have an expiry and a rotation plan. The security topic covers it in full.

### Background sessions

A background session hands transfers to a system daemon. The app can be suspended or terminated (not force-quit by the user) and the transfer continues. When it finishes, the system relaunches the app in the background and calls `application(_:handleEventsForBackgroundURLSession:completionHandler:)`. You recreate the session with the **same identifier**, the delegate receives the pending events, and in `urlSessionDidFinishEvents(forBackgroundURLSession:)` you call the stored completion handler so the system can take a new snapshot and suspend you.

Rules that come up in interviews:

- Only **upload tasks from a file** and **download tasks** are supported. Data tasks and uploads from `Data` in memory are not, because the app's memory may be gone.
- Use delegate callbacks, not completion handlers or async APIs.
- `isDiscretionary = true` lets the system wait for Wi-Fi and power. Transfers started while the app is in the background are discretionary anyway.
- `sessionSendsLaunchEvents = true` (default) relaunches the app on completion.
- If the user force-quits from the app switcher, pending background transfers are cancelled.
- `earliestBeginDate` and `countOfBytesClientExpectsToSend/Receive` help the scheduler.

### Downloads, resume data and resumable uploads

A download task writes to a temporary file and gives you its URL in `didFinishDownloadingTo`. That file is deleted when the method returns, so move it synchronously. To resume, call `cancel(byProducingResumeData:)` or read `NSURLSessionDownloadTaskResumeData` from the error's `userInfo`, persist it, and create `downloadTask(withResumeData:)` or call `download(resumeFrom:)`. Resume works only when the server supports byte ranges and returned an `ETag` or `Last-Modified` validator, and the resource has not changed.

iOS 17 added **resumable uploads** for servers that implement the resumable upload protocol draft: an upload task can produce resume data and continue from the last acknowledged offset, and background upload tasks resume automatically after failures.

### WebSockets

`URLSessionWebSocketTask` (iOS 13+) sends and receives `.string` or `.data` messages with async `send(_:)` and `receive()`, supports `sendPing(pongReceiveHandler:)`, `cancel(with:reason:)` and a `maximumMessageSize` (1 MB by default). It shares the session's configuration, proxy and TLS stack. It does **not** reconnect, buffer offline messages or detect half-open connections for you: you write the receive loop, ping timer, reconnection with backoff, and resubscription logic.

### Metrics

Implement `urlSession(_:task:didFinishCollecting:)` to receive `URLSessionTaskMetrics`. Each redirect and retry is a `URLSessionTaskTransactionMetrics` with timestamps for `domainLookupStart/End`, `connectStart/End`, `secureConnectionStart/End`, `requestStart/End`, `responseStart/End`, plus `networkProtocolName` (`"h2"`, `"h3"`, `"http/1.1"`), `isReusedConnection`, `isProxyConnection`, `resourceFetchType` (network, local cache, server push) and byte counts. This is how you answer "is our latency DNS, TLS or server time?" with data instead of guessing.

## Code examples

### One configured session for the app

```swift
import Foundation

enum Networking {
    /// One long-lived session per policy. Connection pools, caches and
    /// HTTP/2 or HTTP/3 connections are reused across every request.
    static let api: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 20          // idle timeout between packets
        config.timeoutIntervalForResource = 120        // whole request, including waiting
        config.waitsForConnectivity = true             // wait instead of failing offline
        config.allowsConstrainedNetworkAccess = true   // Low Data Mode allowed for API calls
        config.httpAdditionalHeaders = [
            "Accept": "application/json",
            "Accept-Language": Locale.preferredLanguages.prefix(3).joined(separator: ", ")
        ]
        config.urlCache = URLCache(
            memoryCapacity: 10 * 1024 * 1024,
            diskCapacity: 100 * 1024 * 1024
        )
        config.requestCachePolicy = .useProtocolCachePolicy
        return URLSession(configuration: config)
    }()
}

struct Article: Decodable, Sendable {
    let id: Int
    let title: String
}

func loadArticles() async throws -> [Article] {
    var request = URLRequest(url: URL(string: "https://api.example.com/articles")!)
    request.assumesHTTP3Capable = true  // only if you know the server speaks HTTP/3
    let (data, response) = try await Networking.api.data(for: request)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
        throw URLError(.badServerResponse)
    }
    return try JSONDecoder().decode([Article].self, from: data)
}
```

### Streaming lines with `bytes(for:)`

```swift
import Foundation

/// Reads server-sent events line by line without buffering the whole body.
func streamEvents(from url: URL) -> AsyncThrowingStream<String, Error> {
    AsyncThrowingStream { continuation in
        let task = Task {
            do {
                var request = URLRequest(url: url)
                request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                let (bytes, _) = try await Networking.api.bytes(for: request)
                for try await line in bytes.lines where line.hasPrefix("data:") {
                    continuation.yield(String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces))
                }
                continuation.finish()
            } catch {
                continuation.finish(throwing: error)
            }
        }
        // Cancelling the consumer cancels the URLSession task too.
        continuation.onTermination = { _ in task.cancel() }
    }
}
```

### Multipart upload from a file

```swift
import Foundation
import UniformTypeIdentifiers

struct MultipartForm {
    let boundary = "Boundary-\(UUID().uuidString)"

    /// Writes the body to a temporary file so large uploads never sit in memory,
    /// and so the same file works with a background session.
    func writeBody(fields: [String: String], fileURL: URL, fieldName: String) throws -> URL {
        let out = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        FileManager.default.createFile(atPath: out.path, contents: nil)
        let handle = try FileHandle(forWritingTo: out)
        defer { try? handle.close() }

        func write(_ string: String) throws { try handle.write(contentsOf: Data(string.utf8)) }

        for (name, value) in fields {
            try write("--\(boundary)\r\n")
            try write("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n")
        }
        let mime = UTType(filenameExtension: fileURL.pathExtension)?.preferredMIMEType
            ?? "application/octet-stream"
        try write("--\(boundary)\r\n")
        try write("Content-Disposition: form-data; name=\"\(fieldName)\"; filename=\"\(fileURL.lastPathComponent)\"\r\n")
        try write("Content-Type: \(mime)\r\n\r\n")
        try handle.write(contentsOf: try Data(contentsOf: fileURL, options: .mappedIfSafe))
        try write("\r\n--\(boundary)--\r\n")
        return out
    }
}

func uploadPhoto(_ photo: URL, to url: URL) async throws -> HTTPURLResponse {
    let form = MultipartForm()
    let body = try form.writeBody(fields: ["caption": "Sunset"], fileURL: photo, fieldName: "photo")
    defer { try? FileManager.default.removeItem(at: body) }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("multipart/form-data; boundary=\(form.boundary)", forHTTPHeaderField: "Content-Type")
    let (_, response) = try await Networking.api.upload(for: request, fromFile: body)
    return response as! HTTPURLResponse
}
```

### Background download handling

```swift
import UIKit

final class BackgroundTransfers: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    static let shared = BackgroundTransfers()
    static let identifier = "com.example.app.background-downloads"

    // Set by the AppDelegate when the system relaunches us, and called inside
    // DispatchQueue.main.async below, so only the main thread touches it.
    var systemCompletion: (() -> Void)?

    lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        config.isDiscretionary = false
        config.sessionSendsLaunchEvents = true
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    func download(_ url: URL) {
        let task = session.downloadTask(with: url)
        task.countOfBytesClientExpectsToReceive = 50 * 1024 * 1024
        task.resume()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        // The temporary file is deleted when this method returns: move it now.
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        // Unlike Documents, this folder may not exist yet.
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent(downloadTask.originalRequest?.url?.lastPathComponent ?? UUID().uuidString)
        try? FileManager.default.removeItem(at: target)
        try? FileManager.default.moveItem(at: location, to: target)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error = error as? URLError,
              let resume = error.userInfo[NSURLSessionDownloadTaskResumeData] as? Data else { return }
        ResumeStore.save(resume, for: task.originalRequest?.url)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async { [weak self] in
            self?.systemCompletion?()   // lets the system snapshot and suspend the app
            self?.systemCompletion = nil
        }
    }
}

enum ResumeStore {
    static func save(_ data: Data, for url: URL?) { /* persist keyed by URL */ }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        guard identifier == BackgroundTransfers.identifier else { return }
        BackgroundTransfers.shared.systemCompletion = completionHandler
        _ = BackgroundTransfers.shared.session   // recreate with the same identifier
    }
}
```

### Reachability for UI, not as a gate

```swift
import Network
import Observation

@MainActor
@Observable
final class ConnectivityMonitor {
    private(set) var isOnline = true
    private(set) var isConstrained = false
    private let monitor = NWPathMonitor()

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in
                self?.isOnline = path.status == .satisfied
                self?.isConstrained = path.isConstrained   // Low Data Mode
            }
        }
        monitor.start(queue: DispatchQueue(label: "connectivity"))
    }

    deinit { monitor.cancel() }
}
```

### Collecting metrics

```swift
import Foundation
import os

final class MetricsDelegate: NSObject, URLSessionTaskDelegate {
    private let log = Logger(subsystem: "com.example.app", category: "network")

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    didFinishCollecting metrics: URLSessionTaskMetrics) {
        for t in metrics.transactionMetrics where t.resourceFetchType == .networkLoad {
            let dns = t.domainLookupEndDate?.timeIntervalSince(t.domainLookupStartDate ?? .now) ?? 0
            let tls = t.secureConnectionEndDate?.timeIntervalSince(t.secureConnectionStartDate ?? .now) ?? 0
            let ttfb = t.responseStartDate?.timeIntervalSince(t.requestStartDate ?? .now) ?? 0
            log.info("""
            \(t.request.url?.path ?? "-", privacy: .public) \
            proto=\(t.networkProtocolName ?? "?", privacy: .public) \
            reused=\(t.isReusedConnection) dns=\(dns) tls=\(tls) ttfb=\(ttfb)
            """)
        }
    }
}

// Per-call delegate with the async API:
// let (data, _) = try await session.data(for: request, delegate: MetricsDelegate())
```

## Pitfalls and interview traps

> [!TRAP]
> "I create a `URLSession` per request so each has its own settings." Every session has its own connection pool, so you pay DNS, TCP and TLS on every call and lose HTTP/2 multiplexing. Sessions with delegates also retain the delegate until invalidated, which leaks. Use one session per configuration and per-request settings on `URLRequest`.

> [!TRAP]
> "`timeoutIntervalForRequest = 30` means the request fails after 30 seconds." It is an idle timeout between packets. A slow transfer that keeps trickling in can run far longer. Use `timeoutIntervalForResource` for a hard upper bound.

> [!TRAP]
> "Check reachability before sending." The path can be satisfied while the server is unreachable, and an unsatisfied path can recover a moment later. Send the request with `waitsForConnectivity` and handle the error; use `NWPathMonitor` only for UI and sync triggers.

> [!WARNING]
> In `didFinishDownloadingTo`, the temporary file is deleted as soon as the method returns. Dispatching the move to another queue or `Task` loses the file.

> [!TRAP]
> "Cancelling a Swift `Task` throws `CancellationError` from `data(for:)`." It throws `URLError(.cancelled)`. Code that only catches `CancellationError` will show a spurious error alert when a screen disappears.

> [!WARNING]
> A background session must be recreated with the same identifier on relaunch, and you must call the system's completion handler after `urlSessionDidFinishEvents`. Forget the first and you never receive the events; forget the second and the system cannot tell that you have finished.

> [!TRAP]
> "The completion handler runs on the main thread." It runs on the session's delegate queue, which is a background serial queue unless you passed `.main`. Updating UIKit from it is a main-thread violation.

## Interview questions

### Q1. Describe the architecture of URLSession.

A `URLSession` is created from a `URLSessionConfiguration`, which it copies, so policy is fixed for the session's lifetime. The session owns a connection pool per host, a cache, cookie and credential stores, an optional delegate, and a delegate queue. Work is expressed as tasks: data, upload, download, stream and WebSocket tasks. Tasks share the session's connections, so HTTP/2 and HTTP/3 requests to the same host are multiplexed over one connection.

Delegate callbacks and completion handlers run on the delegate queue, a serial `OperationQueue` created for you when you pass `nil`. With the async APIs, the result is delivered back to the caller's isolation, so a `@MainActor` function resumes on the main actor. The design pushes you towards a few long-lived sessions configured once, with per-request differences carried on `URLRequest`. The trade-off is flexibility: a different cache, cookie policy or background behaviour means a different session.

### Q2. When would you use shared, default, ephemeral and background configurations?

`URLSession.shared` is for simple requests that need no delegate and no custom policy: prototypes, a one-off image fetch. A **default** configuration is the base for your main API session: disk cache, persistent cookies and credentials, plus your timeouts and headers. **Ephemeral** keeps cache, cookies and credentials in memory only, which suits a login flow you do not want persisted, or anything you would call "private". **Background** sessions hand transfers to a system daemon so they continue while the app is suspended or after it is terminated by the system; use them for large downloads and uploads, media, backups and offline content packs. Background sessions only support download tasks and uploads from files, require a delegate, and have scheduling latency, so they are wrong for ordinary API calls the user is waiting on.

### Q3. On which thread does a URLSession completion handler run, and what about async/await?

Completion handlers and delegate methods run on the session's delegate queue. If you passed `nil`, that is a serial background `OperationQueue` the session created; it is the main queue only if you passed `OperationQueue.main`. So `dataTask(with:completionHandler:)` code that touches UIKit must hop to the main queue.

With `try await session.data(for:)`, the network work happens on URLSession's own threads, and your function resumes on its own executor. In a `@MainActor` view model, the line after `await` runs on the main actor, so no hop is needed. In a nonisolated async function under the `nonisolated(nonsending)` default (part of approachable concurrency, which new Xcode 26 and later projects turn on), it resumes on the caller's actor; in a `@concurrent` function, on the global concurrent pool. That is why decoding large responses in a `@concurrent` helper keeps the main actor free.

### Q4. Walk me through what happens between tapping Send and getting a response.

First the session checks `URLCache` according to the cache policy, possibly answering immediately or adding revalidation headers. Then it looks for a reusable connection in its pool. If none fits, it resolves DNS through the system resolver, racing IPv6 and IPv4 with Happy Eyeballs. It opens a TCP connection, or a QUIC connection over UDP for HTTP/3, and performs the TLS handshake, where ALPN chooses HTTP/2 or HTTP/1.1. ATS rules are enforced and server trust is evaluated, giving your delegate a chance to pin.

Then the request headers and body go out, the server responds with headers and a body, redirects are followed through the delegate, cookies are stored, the response may be cached, and the task completes. On a warm HTTP/2 or HTTP/3 connection, almost all of that is skipped and only the request round trip remains, which is why connection reuse matters more than most micro-optimisations. `URLSessionTaskMetrics` gives you timestamps for each phase so you can see which part dominates.

### Q5. What is the difference between timeoutIntervalForRequest and timeoutIntervalForResource?

`timeoutIntervalForRequest` (default 60 seconds) is an idle timeout. The timer resets every time data arrives, so it catches a stalled connection, not a slow one. `URLRequest.timeoutInterval` sets the same thing per request. `timeoutIntervalForResource` (default 7 days) bounds the whole resource load, including time spent waiting for connectivity and any retries.

For an API session, a request timeout of 15 to 30 seconds and a resource timeout of one to a few minutes is typical, so the user is never stuck for a week behind `waitsForConnectivity`. For a background download session you leave the resource timeout long, because the system may legitimately wait for Wi-Fi overnight. A common bug is setting only the request timeout and assuming a big file upload will fail after 30 seconds; it will not, as long as bytes keep moving.

### Q6. How should an app handle "no internet"? What does waitsForConnectivity change?

Without `waitsForConnectivity`, a request made with no usable path fails immediately with `URLError.notConnectedToInternet`. With it set to true, the task waits for a path, calls `urlSession(_:taskIsWaitingForConnectivity:)` once so you can show a waiting state, and starts when connectivity returns, bounded by the resource timeout.

The recommended approach is: do not preflight with reachability; send the request and handle errors. Use `NWPathMonitor` to drive UI such as an offline banner and to trigger sync when the path becomes satisfied. Respect `isExpensive` and `isConstrained` for large optional transfers by setting `allowsExpensiveNetworkAccess` and `allowsConstrainedNetworkAccess` on the configuration or request. For user writes, an offline-first design with a local outbox is better than both, because the user's action succeeds locally and the network becomes an implementation detail.

### Q7. A GET returns the same JSON every time but is never served from URLCache. Why?

Check, in order: does the session have a `urlCache` with enough capacity (a response larger than roughly 5 percent of the disk cache is not stored); does the server send `Cache-Control: no-store` or `private` with no freshness info; is the response a 2xx GET; does the request use `.reloadIgnoringLocalCacheData`; does a delegate's `willCacheResponse` return `nil`; and is there an `Authorization` header with server headers that forbid caching.

Also remember that freshness is decided by the server: without `max-age`, `Expires` or a validator, the cache may store the response but revalidate or refetch every time. A 304 from revalidation looks like a normal 200 to your code, so "it hit the network" might actually be a cheap revalidation. Use metrics' `resourceFetchType` to see `localCache` versus `networkLoad`. The senior answer: fix it at the server with proper `Cache-Control` and `ETag` headers rather than forcing `.returnCacheDataElseLoad`, which serves stale data forever.

### Q8. Explain how a background download completes when the app is not running.

You create a session with `URLSessionConfiguration.background(withIdentifier:)` and a delegate, and start a download task. The transfer is owned by a system daemon. If the app is suspended or terminated by the system, the daemon continues. When the transfer completes, the system relaunches the app in the background and calls `application(_:handleEventsForBackgroundURLSession:completionHandler:)` with the identifier.

You store the completion handler and recreate the session with the same identifier and a delegate. The session then delivers the queued events: `didFinishDownloadingTo` (move the file before returning), `didCompleteWithError`, progress. When all events are delivered, `urlSessionDidFinishEvents(forBackgroundURLSession:)` fires and you call the stored completion handler on the main queue, which tells the system you are done and it may snapshot and suspend you. If the user force-quits the app, the system cancels its background transfers and does not relaunch the app; nothing transfers until the user opens it again and you restart the downloads.

### Q9. How do you resume a large download that failed halfway?

When a download task fails or you cancel it with `cancel(byProducingResumeData:)`, URLSession can provide resume data: an opaque blob describing the URL, the partially downloaded temporary file and the validators. For failures, it is in the error's `userInfo` under `NSURLSessionDownloadTaskResumeData`. Persist it, and later call `downloadTask(withResumeData:)` or `try await session.download(resumeFrom:)`.

Resume only works if the server supports HTTP range requests and returned an `ETag` or `Last-Modified`, and if the resource has not changed since. Otherwise you get a fresh download. The partial file lives in the system's temporary area, so resume data can go stale after a while or a reboot; treat it as an optimisation, not a guarantee. For uploads, iOS 17 added resumable uploads when the server implements the resumable upload protocol draft, so a large upload continues from the last acknowledged offset.

### Q10. How would you upload a 500 MB video reliably?

Never load it into `Data`. Write the request body to a file (or use the video file directly if the endpoint takes a raw body) and upload with `uploadTask(with:fromFile:)`, which streams from disk. Use a background session with a delegate (the async `upload(for:fromFile:)` works only in a foreground session) so the upload survives suspension and, with system scheduling, waits for suitable conditions; set `isDiscretionary` according to urgency and respect Low Data Mode.

For true reliability, use chunked or resumable uploads: either the iOS 17 resumable upload support with a compatible server, or an application-level protocol (create an upload session, send chunks with offsets, commit), which most video platforms use. Each chunk is idempotent, so retries are safe, and the client persists the last acknowledged offset. Add a checksum to the commit request so the server can verify integrity. Report progress through `didSendBodyData`, and on the product side make sure the user can leave the screen.

### Q11. How does cancellation work with URLSession and Swift concurrency?

The async APIs install a cancellation handler on the current task. When the Swift `Task` is cancelled, for example because a SwiftUI `.task` modifier's view disappeared, URLSession cancels the underlying `URLSessionTask`, the connection stream is reset, and the call throws `URLError(.cancelled)`. This is cooperative at the Swift level but immediate at the URLSession level.

Two details matter in practice. First, catch `URLError.cancelled` along with `CancellationError` so you do not show an error UI on navigation. Second, cancellation propagates down the task tree, so a `TaskGroup` fetching ten images is cancelled as a whole when its parent is. With completion-handler APIs you keep the `URLSessionTask` reference and call `cancel()` yourself, and the completion handler still runs with a cancelled error.

```swift
.task(id: query) {
    do { results = try await api.search(query) }
    catch is CancellationError { /* ignore */ }
    catch let error as URLError where error.code == .cancelled { /* ignore */ }
    catch { self.error = error }
}
```

### Q12. When would you choose a WebSocket over polling or server-sent events, and what does URLSessionWebSocketTask not do for you?

Use a **WebSocket** when you need low-latency, bidirectional messaging: chat, live driver location, collaborative editing, trading tickers. Use **server-sent events** (via `bytes(for:)`) when data flows only from server to client and you want plain HTTP semantics, proxies and HTTP/2 multiplexing. Use **polling** or push notifications when updates are rare and battery matters more than latency.

`URLSessionWebSocketTask` gives you framing, TLS, ping and close. It does not reconnect, detect a half-open connection unless you ping, resubscribe to channels after reconnecting, buffer outgoing messages while offline, order or deduplicate messages across reconnects, or pause when the app backgrounds. Sockets do not survive suspension, so you disconnect on background and rely on push notifications, and on foreground you reconnect and fetch what you missed through a REST "since" endpoint. That reconcile step is the part interviewers want to hear.

### Q13. What do HTTP/2 and HTTP/3 change for a mobile client, and how do you know which one was used?

HTTP/2 multiplexes many requests on one TCP connection with header compression, so parallel requests no longer need several connections. Its weakness on mobile is TCP head-of-line blocking: one lost packet stalls every stream. HTTP/3 runs over QUIC on UDP: streams are independent, handshakes are combined with TLS 1.3, and connection migration lets a connection survive moving from Wi-Fi to cellular, which is exactly the mobile case.

URLSession negotiates HTTP/2 through ALPN and switches to HTTP/3 after the server advertises it with `Alt-Svc` or an HTTPS DNS record, so the first request may be HTTP/2. `assumesHTTP3Capable` skips discovery for servers you control. You verify with `URLSessionTaskTransactionMetrics.networkProtocolName` (`"h2"`, `"h3"`) and `isReusedConnection`. The practical point for app code: because one connection carries everything, a single long-lived session matters even more, and request prioritisation, not connection count, becomes the lever.

### Q14. How do you implement certificate pinning with URLSession, and what are the risks?

Two options. Declarative: `NSPinnedDomains` under `NSAppTransportSecurity` in `Info.plist` (iOS 14+), listing SPKI SHA-256 hashes for leaf or CA identities per domain; the system enforces it for URLSession (test `WKWebView` separately, because developers have reported pins being ignored there). Programmatic: implement the server-trust challenge, evaluate `SecTrust` with the default policy first, then compare the hash of the server's public key against your pinned set, and call `.cancelAuthenticationChallenge` on mismatch.

The risks are operational. If the server rotates its key and the app does not know the new pin, every installed version loses connectivity until users update. So by default I don't pin. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security.

If a rule or a contract demands it, mitigate by pinning public keys you control rather than certificates, shipping at least one backup pin for a key held offline, setting an expiry in the delegate, monitoring failures through telemetry, and having a remote kill switch that is itself not behind the pinned endpoint. Pinning also blocks debugging proxies, so teams usually disable it in debug builds only.

### Q15. How would you measure and improve network performance of an app in production?

Collect `URLSessionTaskMetrics` for a sample of requests and send aggregates to your analytics: DNS, connect, TLS, time to first byte, transfer time, protocol, connection reuse, bytes, and error codes, segmented by endpoint, network type and region. That turns "the app is slow" into "cold-start requests spend 400 ms in TLS on cellular in this region".

Typical improvements follow from the data: keep one long-lived session so connections are reused; preconnect or warm the session at launch; make the server HTTP/3 capable; reduce payload size with compression and field selection; batch requests that always happen together; set proper `Cache-Control` and ETags so revalidations are cheap; prioritise above-the-fold requests and lower priority (`URLSessionTask.priority`) for prefetching; and move decoding off the main actor. On the device, Instruments' Network template and the HTTP traffic instrument show each task's timeline.

> [!SENIOR]
> A strong senior answer pairs the client metrics with server-side tracing using a request ID header. When the client says time to first byte is 900 ms and the server says it handled the request in 80 ms, the problem is in the edge or the network path, not in the backend team's code. That alignment saves weeks of cross-team blame.

## Problem solving

### Problem 1: Download manager with progress as an AsyncStream

Write a small type that downloads a file with a delegate-based download task and exposes progress and completion as an `AsyncThrowingStream`, so a SwiftUI view can `for try await` over it. Cancellation of the consumer must cancel the download.

#### Solution

```swift
import Foundation

enum DownloadEvent: Sendable {
    case progress(Double)
    case finished(URL)
}

final class StreamingDownloader: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    // Accessed only on the session's serial delegate queue.
    private var continuations: [Int: AsyncThrowingStream<DownloadEvent, Error>.Continuation] = [:]
    private var session: URLSession!   // set once in init, never changed afterwards
    private let queue: OperationQueue = {
        let q = OperationQueue()
        q.maxConcurrentOperationCount = 1
        return q
    }()

    override init() {
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: queue)
    }

    /// The session retains its delegate (this object) until it is invalidated.
    func invalidate() { session.finishTasksAndInvalidate() }

    func download(_ url: URL) -> AsyncThrowingStream<DownloadEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = session.downloadTask(with: url)
            queue.addOperation { self.continuations[task.taskIdentifier] = continuation }
            continuation.onTermination = { termination in
                if case .cancelled = termination { task.cancel() }
            }
            task.resume()
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                    totalBytesExpectedToWrite: Int64) {
        guard totalBytesExpectedToWrite > 0 else { return }
        continuations[downloadTask.taskIdentifier]?
            .yield(.progress(Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)))
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        do {
            // An HTTP error page also "downloads" successfully, so check the status.
            guard let http = downloadTask.response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                throw URLError(.badServerResponse)
            }
            try FileManager.default.moveItem(at: location, to: target) // must happen before returning
            continuations[downloadTask.taskIdentifier]?.yield(.finished(target))
        } catch {
            continuations[downloadTask.taskIdentifier]?.finish(throwing: error)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let continuation = continuations.removeValue(forKey: task.taskIdentifier)
        if let error { continuation?.finish(throwing: error) } else { continuation?.finish() }
    }
}
```

The delegate queue is serial (`maxConcurrentOperationCount = 1`), so the dictionary is only touched from one queue, and the session never changes after `init`, which is what justifies `@unchecked Sendable`. The session keeps the downloader alive, so its owner calls `invalidate()` when it is done. The file is moved synchronously inside `didFinishDownloadingTo`. Consumer cancellation reaches `onTermination`, which cancels the task, and `didCompleteWithError` then cleans up the continuation.

### Problem 2: WebSocket client with reconnect and backoff

Write an actor that keeps a WebSocket connected, exposes incoming text messages as an `AsyncStream`, reconnects with exponential backoff and jitter, and sends a ping every 20 seconds to detect dead connections.

#### Solution

```swift
import Foundation

actor LiveSocket {
    private let url: URL
    private let session = URLSession(configuration: .default)
    private var task: URLSessionWebSocketTask?
    private var runner: Task<Void, Never>?
    private let continuation: AsyncStream<String>.Continuation
    nonisolated let messages: AsyncStream<String>

    init(url: URL) {
        self.url = url
        (messages, continuation) = AsyncStream.makeStream(of: String.self)
    }

    // Not finished in stop(), so the same stream keeps working after a restart.
    deinit { continuation.finish() }

    func start() {
        guard runner == nil else { return }
        runner = Task { await self.runLoop() }
    }

    func stop() {
        runner?.cancel()
        runner = nil
        task?.cancel(with: .goingAway, reason: nil)
    }

    func send(_ text: String) async throws {
        try await task?.send(.string(text))
    }

    private func runLoop() async {
        var attempt = 0
        while !Task.isCancelled {
            let socket = session.webSocketTask(with: url)
            task = socket
            socket.resume()
            let pinger = Task { await self.pingForever(socket) }
            do {
                while !Task.isCancelled {
                    let message = try await socket.receive()
                    attempt = 0                                  // healthy again
                    if case .string(let text) = message { continuation.yield(text) }
                }
            } catch {
                // Fall through to reconnect.
            }
            pinger.cancel()
            socket.cancel(with: .abnormalClosure, reason: nil)
            attempt += 1
            let base = min(30.0, pow(2.0, Double(attempt)))     // 2, 4, 8 ... capped at 30 s
            let delay = Double.random(in: base / 2 ... base)     // jitter avoids thundering herd
            try? await Task.sleep(for: .seconds(delay))
        }
    }

    private func pingForever(_ socket: URLSessionWebSocketTask) async {
        while true {
            do { try await Task.sleep(for: .seconds(20)) } catch { return }   // cancelled
            // On a half-open connection no pong and no error arrives, so set a deadline.
            let deadline = Task {
                try await Task.sleep(for: .seconds(10))
                socket.cancel(with: .abnormalClosure, reason: nil)
            }
            socket.sendPing { error in
                deadline.cancel()
                if error != nil { socket.cancel(with: .abnormalClosure, reason: nil) }
            }
        }
    }
}
```

A failed ping, or one with no pong within 10 seconds, cancels the socket, which makes the pending `receive()` throw, and the loop reconnects. Backoff with jitter prevents every client hammering the server at the same instant after an outage. In a real app you would also resubscribe to channels after reconnecting and fetch missed messages through a REST endpoint with a cursor, and call `stop()` when the app moves to the background and `start()` when it returns.

## Recap

- One long-lived `URLSession` per configuration: the configuration is copied, and connection pools, caches and HTTP/2 or HTTP/3 connections live in the session.
- Delegate callbacks run on the delegate queue (serial background by default); async APIs resume on the caller's executor and throw `URLError(.cancelled)` on task cancellation.
- `.default`, `.ephemeral` and `.background` differ in where state is stored and whether transfers outlive the app; background sessions need delegates, files and the relaunch handshake.
- A request goes cache, connection pool, DNS, TCP or QUIC, TLS with trust evaluation, HTTP; connection reuse removes most of that cost.
- `timeoutIntervalForRequest` is an idle timeout; `timeoutIntervalForResource` bounds the whole load. Prefer `waitsForConnectivity` over reachability preflights.
- `URLCache` follows HTTP semantics; fix caching with server headers, and check `resourceFetchType` in metrics.
- Downloads resume with resume data when the server supports ranges and validators; iOS 17 adds resumable uploads.
- WebSockets need your own reconnect, ping, resubscribe and catch-up logic.
- `URLSessionTaskMetrics` turns latency complaints into DNS, TLS and TTFB numbers per protocol and network.
