---
title: API Layer Design & Codable
summary: Designing a testable, concurrency-safe API client with endpoints, middleware, token refresh and retries, plus Codable in depth for the payloads real servers send.
level: advanced
tags: [ios, networking, api-client, codable, json, token-refresh, pagination, testing, urlprotocol]
checked: 2026-12-23
---

## Overview

On a Tuesday afternoon the orders screen goes empty for every customer who has had a refund. Nobody has released a new app version. The server answers 200 with a full list, and the app logs this:

```text
DecodingError.dataCorrupted: Data was corrupted.
Path: orders[2].status. Debug description:
Cannot initialize OrderStatus from invalid String value refunded
```

The backend team launched refunds and added one new status. `OrderStatus` is a plain `String` enum with three cases, so the third order could not be decoded. An array fails when one element fails, so this customer lost the two good orders as well. A fixed app needs days to reach everyone. The client has to expect values it has never seen, before the server sends them.

That is the **Codable** half of this topic: nested objects you want flattened, dates with fractional seconds, unknown enum values, arrays where one bad element should not empty the screen, and polymorphic feeds. Each has a standard answer and a standard trap. Senior candidates also know what Codable costs at scale and how Swift 6.2's default main-actor isolation changes where decoding runs.

The other half is the client itself: "how would you build the networking layer?". The interviewer is not looking for a wrapper around `URLSession.data(for:)`. They want to see where responsibilities sit (building requests, authentication, retries, logging, decoding, error mapping), how the design behaves under concurrency (ten requests get a 401 at once), and how you test it without a server.

## How it works under the hood

### Layers of a client

```mermaid
flowchart LR
  Feature["Feature: repository or view model"] -->|"Endpoint of Response"| Client["APIClient"]
  Client --> Build["Build URLRequest: base URL, path, query, body"]
  Build --> MW["Middleware chain: logging, auth, retry"]
  MW --> Transport["Transport: URLSession"]
  Transport --> Validate["Validate status code"]
  Validate --> Decode["Decode off the main actor"]
  Decode --> Map["Map to domain model or APIError"]
  Map --> Feature
```

- **Endpoint** describes one call as a value: method, path, query, headers, body and the response type. Because it is generic over `Response`, the call site gets a typed result without casting.
- **Client** turns an endpoint into a `URLRequest`, runs it through middleware, validates the response and decodes.
- **Middleware** (also called interceptors) is a chain of responsibility. Each one receives the request and a `next` function, so it can modify the request, call `next` zero or more times (retries), and inspect or transform the response. Order matters: logging placed outside retry logs one line per call, placed inside it logs every attempt; auth must sit inside retry so a retried request gets a fresh token.
- **Transport** is URLSession, hidden behind the chain so tests can replace it or use `URLProtocol`.
- **Error mapping** turns `URLError`, HTTP status codes, server error bodies and `DecodingError` into a small domain enum the UI can act on.

Keep DTOs (shapes of the JSON) separate from domain models. DTOs absorb server quirks; domain models stay clean and stable when the API changes version.

### Token refresh and concurrency

The hard case: the access token expires, five requests fire at once, all get 401. A naive client refreshes five times, and with rotating refresh tokens the second refresh invalidates the first, logging the user out. The fix is **single-flight refresh**: an actor holds the current token and, while a refresh is running, an in-flight `Task<Token, Error>`. Every caller that needs a refresh awaits the same task. Actor reentrancy is what makes this work: while the first caller is suspended on the refresh, other callers enter the actor, see the in-flight task and await it instead of starting another.

```mermaid
sequenceDiagram
  participant A as "Request A"
  participant B as "Request B"
  participant T as "TokenStore actor"
  participant S as "Auth server"
  A->>T: "refresh after 401"
  T->>S: "POST /token with refresh token"
  B->>T: "refresh after 401"
  T-->>B: "await same in-flight task"
  S-->>T: "new access and refresh tokens"
  T-->>A: "new token"
  T-->>B: "new token"
  A->>A: "retry once with new token"
  B->>B: "retry once with new token"
```

A second subtlety: request B may get its 401 **after** A's refresh completed, because it was sent with the old token. B must not refresh again. Pass the token that failed into the store: if the store's current token is different, return it without refreshing.

### Retries

Retry only what is safe to repeat. GET, HEAD, PUT and DELETE are idempotent by HTTP semantics; POST is not, unless the request carries an `Idempotency-Key` the server honours. Retry on transient failures: `URLError.timedOut`, `.networkConnectionLost`, `.cannotConnectToHost`, HTTP 408, 429, 502, 503, 504. Do not retry 4xx client errors. Use exponential backoff with jitter and a small cap (two or three retries), and honour `Retry-After` on 429 and 503. Retries multiply load during an outage, so a senior design also includes a circuit breaker or at least server-driven backoff.

### How Codable works

`Codable` is `Encodable & Decodable`. When all stored properties are Codable, the compiler synthesises:

- a private nested `enum CodingKeys: String, CodingKey` with one case per stored property (unless you declare it yourself),
- `init(from decoder: Decoder)` that opens a **keyed container** and calls `decode(_:forKey:)` for each non-optional property and `decodeIfPresent(_:forKey:)` for each optional,
- `encode(to:)` symmetrically.

A `Decoder` offers three container kinds: **keyed** (JSON objects), **unkeyed** (arrays, read sequentially with a cursor) and **single value** (a scalar or a value that decodes itself from the whole node). `nestedContainer(keyedBy:forKey:)` lets you step into a child object without declaring a type for it. Every value type conforms through the same three primitives, which is why a custom `init(from:)` can reshape any JSON into any Swift type.

`JSONDecoder` first parses the bytes into an internal representation, then the synthesised initialisers walk it. Since iOS 17 the Foundation JSON coders are implemented in Swift and are noticeably faster than the older Objective-C based ones, but they still allocate per value, and key strategies such as `convertFromSnakeCase` transform every key string on every decode.

### Synthesis rules that surprise people

| Declaration | Synthesised decoding behaviour |
| --- | --- |
| `let name: String` | Required. Missing key throws `keyNotFound`; `null` throws `valueNotFound` |
| `let name: String?` | `decodeIfPresent`: missing key or `null` gives `nil` |
| `var count: Int = 0` | **Still required**. The default value is not used when the key is missing |
| `let id = UUID()` | Not decoded at all (immutable with initial value); compiler warns |
| Property not in a custom `CodingKeys` | Skipped; must have a default value or the synthesis fails |

### Decoding and isolation in Swift 6.2

In a target that uses default actor isolation `MainActor` (the default for new Xcode 26 app targets), every type you declare is implicitly `@MainActor`, and with approachable concurrency its `Decodable` conformance is inferred as a **main-actor isolated conformance**. That conformance cannot be used from a `@concurrent` function, so "decode on a background thread" stops compiling. Mark DTOs `nonisolated` so their conformances are usable anywhere:

```swift
nonisolated struct ArticleDTO: Decodable, Sendable {
    let id: Int
    let title: String
}
```

Then decode in a `@concurrent` function so large payloads never block the main actor.

## Code examples

### Endpoint and client

```swift
import Foundation

nonisolated enum HTTPMethod: String, Sendable { case get = "GET", post = "POST", put = "PUT", patch = "PATCH", delete = "DELETE" }

nonisolated struct Endpoint<Response: Sendable>: Sendable {
    var method: HTTPMethod
    var path: String
    var query: [URLQueryItem] = []
    var headers: [String: String] = [:]
    var body: Data?
    let decode: @Sendable (Data) throws -> Response
}

nonisolated extension Endpoint where Response: Decodable {
    init(_ method: HTTPMethod, _ path: String, query: [URLQueryItem] = [], body: Data? = nil) {
        self.init(method: method, path: path, query: query, body: body) { data in
            try JSONDecoder.api.decode(Response.self, from: data)
        }
    }
}

nonisolated extension JSONDecoder {
    static var api: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .flexibleISO8601
        return decoder
    }
}

// Feature code reads like a table of contents of the API:
enum ArticlesAPI {
    static func list(cursor: String?) -> Endpoint<Page<ArticleDTO>> {
        Endpoint(.get, "/v2/articles", query: cursor.map { [URLQueryItem(name: "cursor", value: $0)] } ?? [])
    }
    static func like(id: Int) -> Endpoint<Void> {
        Endpoint(method: .post, path: "/v2/articles/\(id)/like") { _ in () }
    }
}

nonisolated struct Page<Item: Decodable & Sendable>: Decodable, Sendable {
    let items: [Item]
    let nextCursor: String?
}
```

### Middleware chain

```swift
import Foundation
import os

typealias Next = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

protocol Middleware: Sendable {
    func intercept(_ request: URLRequest, next: Next) async throws -> (Data, HTTPURLResponse)
}

struct LoggingMiddleware: Middleware {
    private let log = Logger(subsystem: "com.example.app", category: "api")
    func intercept(_ request: URLRequest, next: Next) async throws -> (Data, HTTPURLResponse) {
        let clock = ContinuousClock()
        let start = clock.now
        do {
            let result = try await next(request)
            log.debug("\(request.httpMethod ?? "") \(request.url?.path ?? "", privacy: .public) \(result.1.statusCode) in \(clock.now - start)")
            return result
        } catch {
            log.error("\(request.url?.path ?? "", privacy: .public) failed: \(error.localizedDescription)")
            throw error
        }
    }
}

/// Login and token requests go through a client built without this middleware.
struct AuthMiddleware: Middleware {
    let tokens: TokenStore
    func intercept(_ request: URLRequest, next: Next) async throws -> (Data, HTTPURLResponse) {
        let token = try await tokens.validToken()
        var authed = request
        authed.setValue("Bearer \(token.access)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await next(authed)
        guard response.statusCode == 401 else { return (data, response) }

        // Refresh once, shared with every other request that hit 401, then retry once.
        let fresh = try await tokens.refresh(replacing: token)
        authed.setValue("Bearer \(fresh.access)", forHTTPHeaderField: "Authorization")
        return try await next(authed)
    }
}
```

### Single-flight token refresh with an actor

```swift
import Foundation

nonisolated struct Token: Sendable, Equatable {
    let access: String
    let refresh: String
    let expiresAt: Date
    var isExpired: Bool { expiresAt.addingTimeInterval(-30) < .now } // 30 s safety margin
}

/// The refresher throws `loggedOut` only when the auth server rejects the refresh token.
enum AuthError: Error { case loggedOut }

actor TokenStore {
    private var current: Token?
    private var inFlight: Task<Token, Error>?
    private let refresher: @Sendable (String) async throws -> Token

    init(initial: Token?, refresher: @escaping @Sendable (String) async throws -> Token) {
        self.current = initial
        self.refresher = refresher
    }

    func validToken() async throws -> Token {
        if let inFlight { return try await inFlight.value }
        guard let current else { throw AuthError.loggedOut }
        if !current.isExpired { return current }
        return try await refresh(replacing: current)
    }

    /// `failed` is the token the caller used. If someone already replaced it, reuse the new one.
    func refresh(replacing failed: Token) async throws -> Token {
        if let inFlight { return try await inFlight.value }
        if let current, current != failed { return current }
        guard let refreshToken = current?.refresh else { throw AuthError.loggedOut }

        let task = Task { try await refresher(refreshToken) }
        inFlight = task
        defer { inFlight = nil }
        do {
            let new = try await task.value     // other callers re-enter the actor here
            current = new
            return new
        } catch AuthError.loggedOut {
            current = nil                      // session really over: force login
            throw AuthError.loggedOut
        }                                      // offline, timeout, 5xx: rethrown, session kept
    }
}
```

### Retry middleware with backoff and Retry-After

```swift
import Foundation

struct RetryMiddleware: Middleware {
    var maxRetries = 2
    private static let retryableStatus: Set<Int> = [408, 429, 502, 503, 504]
    private static let retryableURLErrors: Set<URLError.Code> = [.timedOut, .networkConnectionLost, .cannotConnectToHost]

    func intercept(_ request: URLRequest, next: Next) async throws -> (Data, HTTPURLResponse) {
        let idempotent = ["GET", "HEAD", "PUT", "DELETE"].contains(request.httpMethod ?? "GET")
            || request.value(forHTTPHeaderField: "Idempotency-Key") != nil
        var attempt = 0
        while true {
            do {
                let (data, response) = try await next(request)
                guard idempotent, attempt < maxRetries, Self.retryableStatus.contains(response.statusCode) else {
                    return (data, response)
                }
                try await Task.sleep(for: delay(attempt: attempt, retryAfter: response.value(forHTTPHeaderField: "Retry-After")))
            } catch let error as URLError where idempotent && attempt < maxRetries && Self.retryableURLErrors.contains(error.code) {
                try await Task.sleep(for: delay(attempt: attempt, retryAfter: nil))
            }
            attempt += 1
        }
    }

    private func delay(attempt: Int, retryAfter: String?) -> Duration {
        if let retryAfter, let seconds = Double(retryAfter) { return .seconds(min(seconds, 30)) }
        let base = 0.5 * pow(2, Double(attempt))                 // 0.5, 1, 2 ...
        return .seconds(Double.random(in: base / 2 ... base))    // jitter
    }
}
```

### The client, error mapping and decoding off the main actor

```swift
import Foundation

enum APIError: Error, Sendable {
    case offline
    case cancelled
    case unauthorized
    case server(status: Int, message: String?)
    case decoding(String)
    case transport(URLError)
}

final class APIClient: Sendable {
    private let baseURL: URL
    private let chain: Next

    init(baseURL: URL, session: URLSession, middleware: [any Middleware]) {
        self.baseURL = baseURL
        let transport: Next = { request in
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            return (data, http)
        }
        // First middleware in the array is the outermost layer. (`next` has its type written out because
        // Swift 5 mode with the main actor by default, a new app project, can't work it out.)
        self.chain = middleware.reversed().reduce(transport) { (next: @escaping Next, layer) in
            { @Sendable request in try await layer.intercept(request, next: next) }
        }
    }

    func send<R>(_ endpoint: Endpoint<R>) async throws(APIError) -> R {
        var components = URLComponents(url: baseURL.appending(path: endpoint.path), resolvingAgainstBaseURL: false)!
        if !endpoint.query.isEmpty { components.queryItems = endpoint.query }
        var request = URLRequest(url: components.url!)
        request.httpMethod = endpoint.method.rawValue
        request.httpBody = endpoint.body
        if endpoint.body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        endpoint.headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }   // can override the default

        do {
            let (data, response) = try await chain(request)
            switch response.statusCode {
            case 200..<300: return try await Self.decode(data, with: endpoint.decode)
            case 401: throw APIError.unauthorized
            default:
                let message = try? JSONDecoder().decode(ServerError.self, from: data).message
                throw APIError.server(status: response.statusCode, message: message)
            }
        } catch let error as APIError {
            throw error
        } catch let error as URLError {
            switch error.code {
            case .cancelled: throw APIError.cancelled
            case .notConnectedToInternet, .dataNotAllowed: throw APIError.offline
            default: throw APIError.transport(error)
            }
        } catch is CancellationError {
            throw APIError.cancelled
        } catch is AuthError {
            throw APIError.unauthorized
        } catch let error as DecodingError {
            throw APIError.decoding(String(describing: error))
        } catch {
            throw APIError.decoding(error.localizedDescription)
        }
    }

    /// Runs on the concurrent pool, never on the caller's actor.
    @concurrent
    private static func decode<R: Sendable>(_ data: Data, with decode: @Sendable (Data) throws -> R) async throws -> R {
        try decode(data)
    }
}

nonisolated private struct ServerError: Decodable { let message: String }
```

`throws(APIError)` (typed throws, Swift 6.0) gives the UI an exhaustive `switch` over failures. The cost is that every error inside must be mapped, which is exactly the point here; for internal helpers untyped `throws` stays simpler.

### Codable recipes for real payloads

```swift
import Foundation

// 1. Flatten nested JSON: {"id": 7, "profile": {"display_name": "Ana", "avatar": {"url": "https://..."}}}
nonisolated struct User: Decodable, Sendable {
    let id: Int
    let name: String
    let avatarURL: URL?

    private enum CodingKeys: String, CodingKey { case id, profile }
    private enum ProfileKeys: String, CodingKey { case displayName = "display_name", avatar }
    private enum AvatarKeys: String, CodingKey { case url }

    init(from decoder: any Decoder) throws {
        let root = try decoder.container(keyedBy: CodingKeys.self)
        id = try root.decode(Int.self, forKey: .id)
        let profile = try root.nestedContainer(keyedBy: ProfileKeys.self, forKey: .profile)
        name = try profile.decode(String.self, forKey: .displayName)
        avatarURL = try? profile.nestedContainer(keyedBy: AvatarKeys.self, forKey: .avatar)
            .decode(URL.self, forKey: .url)
    }
}

// 2. Unknown enum values do not crash old app versions.
nonisolated enum RideStatus: Decodable, Sendable, Equatable {
    case requested, accepted, completed
    case unknown(String)

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        switch raw {
        case "requested": self = .requested
        case "accepted": self = .accepted
        case "completed": self = .completed
        default: self = .unknown(raw)
        }
    }
}

// 3. Default values for missing keys, without writing init(from:) by hand.
nonisolated protocol DefaultProvider { associatedtype Value: Decodable & Sendable; static var value: Value { get } }
nonisolated enum False: DefaultProvider { static var value: Bool { false } }
nonisolated enum EmptyList<T: Decodable & Sendable>: DefaultProvider { static var value: [T] { [] } }

@propertyWrapper
nonisolated struct Default<P: DefaultProvider>: Decodable, Sendable {
    var wrappedValue: P.Value
    init(wrappedValue: P.Value) { self.wrappedValue = wrappedValue }
    init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        wrappedValue = c.decodeNil() ? P.value : try c.decode(P.Value.self)
    }
}

nonisolated extension KeyedDecodingContainer {
    // Synthesised code calls decode(_:forKey:); this overload makes a missing key use the default.
    func decode<P>(_ type: Default<P>.Type, forKey key: Key) throws -> Default<P> {
        try decodeIfPresent(type, forKey: key) ?? Default(wrappedValue: P.value)
    }
}

// `nonisolated struct` does not compile with wrapped `var` properties,
// so nest the DTO in a nonisolated type, which has the same effect.
nonisolated enum SettingsAPI {
    struct Settings: Decodable, Sendable {
        @Default<False> var marketingOptIn: Bool
        @Default<EmptyList<String>> var tags: [String]
    }
}

// 4. Dates with and without fractional seconds (needed before iOS 26, harmless after).
nonisolated extension JSONDecoder.DateDecodingStrategy {
    static let flexibleISO8601: JSONDecoder.DateDecodingStrategy = .custom { decoder in
        let container = try decoder.singleValueContainer()
        let string = try container.decode(String.self)
        if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(string) { return date }
        if let date = try? Date.ISO8601FormatStyle().parse(string) { return date }
        throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid date: \(string)")
    }
}
```

### Mocking the network with URLProtocol

```swift
import Foundation
import Synchronization
import Testing

nonisolated final class MockURLProtocol: URLProtocol {
    typealias Handler = @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)
    // Keyed by a per-test host so Swift Testing can run tests in parallel. (A token header in
    // the session's `httpAdditionalHeaders` works as a key too: it is visible here.)
    private static let handlers = Mutex<[String: Handler]>([:])

    static func register(host: String, handler: @escaping Handler) {
        handlers.withLock { $0[host] = handler }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let host = request.url?.host() ?? ""
        guard let handler = Self.handlers.withLock({ $0[host] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL)); return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

@Test func refreshesOnceForConcurrent401s() async throws {
    let host = "\(UUID().uuidString.lowercased()).test"
    let refreshCount = Counter()
    MockURLProtocol.register(host: host) { request in
        let ok = request.value(forHTTPHeaderField: "Authorization") == "Bearer new"
        let response = HTTPURLResponse(url: request.url!, statusCode: ok ? 200 : 401, httpVersion: nil, headerFields: nil)!
        return (response, Data(#"{"items":[],"next_cursor":null}"#.utf8))
    }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [MockURLProtocol.self]

    let tokens = TokenStore(initial: Token(access: "old", refresh: "r1", expiresAt: .distantFuture)) { _ in
        await refreshCount.increment()
        try await Task.sleep(for: .milliseconds(50))
        return Token(access: "new", refresh: "r2", expiresAt: .distantFuture)
    }
    let client = APIClient(baseURL: URL(string: "https://\(host)")!,
                           session: URLSession(configuration: config),
                           middleware: [AuthMiddleware(tokens: tokens)])

    try await withThrowingTaskGroup(of: Void.self) { group in
        for _ in 0..<5 { group.addTask { _ = try await client.send(ArticlesAPI.list(cursor: nil)) } }
        try await group.waitForAll()
    }
    #expect(await refreshCount.value == 1)
}

actor Counter {
    private(set) var value = 0
    func increment() { value += 1 }
}
```

`Mutex` needs iOS 18; on older deployment targets use `OSAllocatedUnfairLock` (iOS 16+) the same way.

### Cursor pagination in a view model

```swift
import Observation

@MainActor
@Observable
final class FeedViewModel {
    private(set) var items: [ArticleDTO] = []
    private(set) var isLoading = false
    private var cursor: String?
    private var reachedEnd = false
    private let client: APIClient

    init(client: APIClient) { self.client = client }

    /// Call in a `Task` from each row's `.onAppear`; loads when the user nears the end.
    func loadMoreIfNeeded(current item: ArticleDTO?) async {
        if let item, items.suffix(5).contains(where: { $0.id == item.id }) == false { return }
        guard !isLoading, !reachedEnd else { return }   // main actor makes this check-then-set safe
        isLoading = true
        defer { isLoading = false }
        do {
            let page = try await client.send(ArticlesAPI.list(cursor: cursor))
            let known = Set(items.map(\.id))
            items += page.items.filter { !known.contains($0.id) }   // dedupe across pages
            cursor = page.nextCursor
            reachedEnd = page.nextCursor == nil
        } catch {
            // surface error state; keep cursor so a retry continues from the same page
        }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`var retries: Int = 3` in a `Decodable` struct defaults to 3 when the key is missing." It does not. Synthesised decoding calls `decode`, not `decodeIfPresent`, for non-optional properties, so a missing key throws `keyNotFound`. Make it optional, write `init(from:)`, or use a `@Default` wrapper with the `KeyedDecodingContainer` overload.

> [!TRAP]
> Lossy array decoding with `try? container.decode(Element.self)` in a `while !isAtEnd` loop is an infinite loop when an element fails. A failed decode does not advance the unkeyed container's index. You must decode something that always succeeds (an empty placeholder type) to skip the bad element.

> [!TRAP]
> `convertFromSnakeCase` turns `user_id` into `userId`, not `userID`. A property named `userID` silently fails to match. Either name it `userId` or give an explicit `CodingKeys` raw value, which with this strategy must be the **converted** form (`case userID = "userId"`).

> [!WARNING]
> Before iOS 26, the `.iso8601` date strategy rejects fractional seconds (`2026-03-01T10:00:00.123Z`): one backend change and every decode fails on those devices. iOS 26 made `ISO8601FormatStyle` parsing accept both forms. While you support older versions, use a custom strategy that tries both formats.

> [!WARNING]
> Inside `URLProtocol.startLoading`, `request.httpBody` is usually `nil`: URLSession converts the body to `httpBodyStream`. Tests that assert on the body must read the stream.

> [!TRAP]
> "Retry everything that fails." Retrying a non-idempotent POST without an idempotency key can create two orders. Retrying 4xx errors never helps. Retrying without backoff and jitter turns a short outage into a self-inflicted denial of service.

## Interview questions

### Q1. How would you design the networking layer of a new app?

I separate four concerns. **Endpoints** are values that describe one call and its response type, grouped per feature, so the API surface reads like a table of contents. An **APIClient** builds `URLRequest`s, runs them through a **middleware chain** (logging, auth, retry, metrics), validates status codes, decodes off the main actor and maps every failure into a small `APIError`. **Repositories** use the client and map DTOs to domain models, and may combine network with a local cache. View models only see repositories through protocols.

The client depends on URLSession through the chain's terminal function, so tests either inject a fake transport or use `URLProtocol` with a real session. Concurrency-wise the client is a `Sendable` final class with immutable state, token state lives in an actor, and UI state lives in `@MainActor` view models. I avoid a giant `enum API` with a switch per case, because every new endpoint touches the same file and merge conflicts follow; generic `Endpoint<Response>` values scale better across teams.

### Q2. Why model an endpoint as a generic value type instead of an enum with cases?

A generic `Endpoint<Response>` ties the request to its response type at compile time, so `client.send(UsersAPI.me())` returns `UserDTO` with no casting and no chance of decoding the wrong type. It is a plain value, so you can build it in tests, log it, compare it, and add fields (timeouts, cache policy, priority) without touching every case.

The enum style (`case user(id: Int)`, with computed `path`, `method` and so on in switches) keeps everything in one place, which is pleasant for small apps, but each property is a switch over every case, the response type is not encoded, and in a modular app the enum becomes a dependency hotspot. Many teams end up with a protocol-based middle ground: `protocol Request { associatedtype Response: Decodable; var path: String { get } }`, with one struct per endpoint. That is equally type-safe; the generic struct just needs less boilerplate.

### Q3. How do interceptors or middleware work, and why does their order matter?

Each middleware gets the request and a `next` function representing the rest of the chain. It can modify the request before calling `next`, call `next` more than once (retry), not call it at all (serve from a cache, short-circuit when offline), and inspect or transform the response. Composition is a fold over the array, producing nested closures like an onion.

Order defines semantics. Logging outermost logs one line per logical call; logging innermost logs every attempt including retries. Retry must wrap auth, so each retry gets a currently valid token. Metrics should sit next to the transport to measure the wire. A common production bug is putting auth outside retry: a retry after a token expiry reuses the expired header and fails again. I document the order in the client's initialiser and have one test that asserts it.

### Q4. Ten requests get a 401 at the same time. How do you refresh the token only once?

Hold token state in an actor with the current token and an optional in-flight `Task<Token, Error>`. When a request gets 401, it calls `refresh(replacing: theTokenItUsed)`. If a refresh is in flight, the caller awaits that task's value. If the store's current token differs from the failed one, another request has already refreshed, so return the current token. Otherwise start the refresh task, store it, await it, update the token and clear the task.

Actor reentrancy is the mechanism: while the first caller is suspended awaiting the network, other callers enter the actor and find the in-flight task. Each request then retries once with the new token; if the auth server rejects the refresh token, or the fresh token also gets a 401, clear credentials and route to login. A refresh that fails because of a 5xx or no network is not a logout: keep the tokens and report the error. This matters most with rotating refresh tokens, where two parallel refreshes invalidate each other and log the user out. Add a proactive refresh a little before expiry to avoid most 401s in the first place.

### Q5. Which requests is it safe to retry, and how?

Only idempotent ones: GET, HEAD, PUT, DELETE, and POSTs that carry an `Idempotency-Key` the server deduplicates on. Retry only transient failures: timeouts, lost connections, 408, 429 and 5xx gateway errors such as 502, 503, 504. Never retry other 4xx errors, decoding errors or cancellation.

Use exponential backoff with jitter (for example 0.5 s, 1 s, 2 s, each randomised between half and full), cap the number of attempts at two or three, cap total time so the user is not left waiting, and honour `Retry-After`. Check `Task.isCancelled` between attempts by using `Task.sleep`, which throws on cancellation. At scale, retries amplify outages, so mobile clients should back off further when many calls fail and the server can send a global "slow down" signal. For user-visible writes, an outbox with idempotency keys is the robust version of "retry".

### Q6. Explain what the compiler synthesises for Codable.

For a type whose stored properties are all Codable, the compiler generates a private `CodingKeys` enum with a string case per property, an `init(from:)` that opens a keyed container and decodes each property, and an `encode(to:)` that does the reverse. Non-optional properties use `decode(_:forKey:)`, optionals use `decodeIfPresent`. For enums with a raw type that declare the conformance, the raw value is coded through a single value container; for enums without a raw type, including those with associated values (Swift 5.5+), a nested keyed format is generated.

You customise at three levels. Rename keys with your own `CodingKeys` or a decoder-wide `keyDecodingStrategy`. Exclude properties by leaving them out of `CodingKeys` (they need defaults). Reshape entirely with a hand-written `init(from:)` using nested and unkeyed containers. Because generics conform conditionally (`Array: Decodable where Element: Decodable`), small conformances compose into big ones without extra code.

### Q7. What does this print?

```swift
struct Config: Decodable {
    var retries: Int = 3
    let name: String
}

let json = Data(#"{"name": "prod"}"#.utf8)
do {
    let config = try JSONDecoder().decode(Config.self, from: json)
    print(config.retries)
} catch {
    print("failed: \(error)")
}
```

It prints `failed: ` followed by a `keyNotFound` error for `retries`: `keyNotFound(CodingKeys(stringValue: "retries", ...` on older systems, and the friendlier `DecodingError.keyNotFound: Key 'retries' not found in keyed decoding container...` since Swift 6.3 (SE-0489). The default value of `retries` only affects the memberwise initialiser. Synthesised `init(from:)` decodes every non-optional stored `var` with `decode(_:forKey:)`, which throws when the key is missing.

Fixes, in order of preference: make it `Int?` and apply the default in the domain mapping; write `init(from:)` with `decodeIfPresent(...) ?? 3`; or use a `@Default` property wrapper plus a `KeyedDecodingContainer.decode` overload for that wrapper type, which the synthesised code picks up. Note that `let retries = 3` would compile with a warning and never be decoded at all, which is a different surprise.

### Q8. How do you stop a new enum value from the server crashing old app versions?

A synthesised `String`-backed enum throws `dataCorrupted` for an unknown value, which fails the whole response, so a backend adding `"cancelled_by_driver"` breaks every installed version. Add an `unknown(String)` case and a custom `init(from:)` that reads the raw string from a single value container and maps unrecognised values to `.unknown`. Keep the raw value so you can log it and, when encoding, send it back unchanged.

The UI then needs a sensible fallback for `.unknown`: a generic label, a hidden row, or an "update the app" hint. This is part of a broader contract: clients must be tolerant readers (ignore unknown fields, tolerate unknown enum values, treat new optional fields as optional), and servers must never remove or retype a field old clients rely on. Senior candidates mention adding a contract test in CI that decodes recorded production payloads.

### Q9. How do you decode an array where some elements may be invalid?

Write a `LossyArray<Element>` (or a custom `init(from:)`) that opens an unkeyed container and loops while `!isAtEnd`. Try to decode `Element`; on failure, decode a placeholder type whose `init(from:)` does nothing, so the container advances past the bad element, and record the error for logging.

```swift
nonisolated struct LossyArray<Element: Decodable & Sendable>: Decodable, Sendable {
    var elements: [Element] = []
    private struct Skip: Decodable { init(from decoder: any Decoder) throws {} }

    init(from decoder: any Decoder) throws {
        var container = try decoder.unkeyedContainer()
        while !container.isAtEnd {
            if let element = try? container.decode(Element.self) { elements.append(element) }
            else { _ = try container.decode(Skip.self) }   // advances the index
        }
    }
}
```

The trap is that a failed `decode` does not move the cursor, so without the skip you loop forever. Whether to be lossy is a product decision: dropping one bad product from a list is fine, dropping one line of a bank statement is not.

### Q10. How do you decode a polymorphic feed where each item has a type field?

Model the feed item as an enum with associated values, one case per type plus `unknown`. In `init(from:)`, open a keyed container, read only the `type` key, then switch and decode the matching payload type from the **same decoder**, so each payload struct sees the full object.

```swift
nonisolated enum FeedItem: Decodable, Sendable {
    case post(PostDTO), ad(AdDTO), unknown(String)
    private enum CodingKeys: String, CodingKey { case type }

    init(from decoder: any Decoder) throws {
        let type = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .type)
        switch type {
        case "post": self = .post(try PostDTO(from: decoder))
        case "ad": self = .ad(try AdDTO(from: decoder))
        default: self = .unknown(type)
        }
    }
}
```

Enums beat class hierarchies here: switches are exhaustive, values are `Sendable`, and the UI renders each case with its own cell. If the payload is nested under a `data` key, decode it from a nested container instead. Combine with a lossy array so one malformed item does not empty the feed.

### Q11. How do you handle dates in JSON?

Agree on ISO 8601 in UTC with the backend and decode with a custom `dateDecodingStrategy` that accepts both with and without fractional seconds, because the built-in `.iso8601` strategy rejects fractional seconds before iOS 26. `Date.ISO8601FormatStyle` (iOS 15+) is a `Sendable` value, cheaper than creating `DateFormatter`s and safe to share. For Unix timestamps use `.secondsSince1970` or `.millisecondsSince1970`, and confirm which one, because getting it wrong yields dates in 1970 or the year 50,000.

Two senior points. Dates without a time zone ("2026-12-19") are calendar dates, not instants; decode them into a dedicated type or `DateComponents`, never into a `Date` at midnight UTC, or users west of Greenwich see the previous day. And when one payload mixes formats, decode those fields as `String` in the DTO and convert in the mapping layer where you can log and recover.

### Q12. How do you make decoding of large payloads fast and keep the UI smooth?

First, move it off the main actor: decode in a `@concurrent` function (Swift 6.2) or a detached task, with DTOs marked `nonisolated` so their conformances are not main-actor isolated. A 5 MB JSON can take tens of milliseconds on a phone, which is several dropped frames if done on the main actor.

Then reduce the work. Ask the server for less (pagination, field selection). Avoid `convertFromSnakeCase` on hot paths, since it transforms every key, and use explicit `CodingKeys`. Decode only what you show: smaller DTOs skip unknown keys cheaply. Reuse decoders rather than configuring new ones per call if profiling shows it matters. For huge streams (newline-delimited JSON, exports), decode incrementally with `bytes(for:).lines`. Measure with Instruments' Time Profiler on a release build on an older device, since debug builds of Codable code are much slower than release.

### Q13. Under Swift 6.2 default MainActor isolation, why might "decode on a background thread" stop compiling?

With default actor isolation set to `MainActor`, every type declared in the module is implicitly `@MainActor`, and with approachable concurrency its protocol conformances, including `Decodable`, are inferred as **isolated conformances** bound to the main actor (SE-0470). The compiler then rejects using that conformance from a nonisolated or `@concurrent` context, because calling `init(from:)` would require the main actor.

The fix is to opt DTOs out with `nonisolated struct ArticleDTO: Decodable, Sendable`. They are pure data, so they belong nowhere in particular. View models stay main-actor by default, which is what you want. This is a nice example of the 6.2 model: default to the main actor for app code, and be explicit about the small set of types and functions meant to run elsewhere.

### Q14. Cursor-based or offset-based pagination: which do you prefer and why?

Cursor-based. Offset pagination (`page=3&limit=20`) breaks when the list changes between requests: inserts at the top shift items so the client sees duplicates, deletes make it skip items. It also gets slower on the server for deep offsets. A cursor is an opaque token pointing at a position (often an encoded sort key and ID), so the next page starts exactly after the last item seen, regardless of inserts.

On the client: store the cursor returned with each page, guard against concurrent loads (a flag on a main-actor view model is enough), deduplicate by ID anyway, keep the cursor on failure so retry continues, and stop when the server returns no cursor. Trigger loading a few rows before the end. Offsets are still fine for small, stable, jump-to-page lists such as search results with page numbers. For pull-to-refresh at the top of a cursor feed, request "newer than first item" separately rather than resetting everything.

### Q15. How do you test an API layer without a real server?

At two levels. Feature code depends on repository or client **protocols**, so unit tests inject fakes and never touch networking. The client itself is tested with a real `URLSession` whose configuration registers a `URLProtocol` subclass in `protocolClasses`. The protocol intercepts every request and returns canned responses, so you test request building, headers, middleware order, retries, token refresh, status mapping and decoding end to end, fast and offline.

Practical details: Swift Testing runs tests in parallel, so a single static handler is a data race; key handlers by a per-test host behind a `Mutex`. Read the body from `httpBodyStream`, not `httpBody`. Record real payloads (scrubbed) as JSON fixtures and decode them in tests, so a backend contract change shows up in CI. For timing-dependent code such as backoff, inject a clock or sleeping function. End-to-end tests against a staging server are worth having, but keep them few and do not let a flaky one block every merge.

### Q16. GraphQL versus REST, from the iOS client's point of view?

GraphQL lets each screen ask for exactly the fields it needs in one round trip, which removes over-fetching and the "three requests to build one screen" problem. With Apollo iOS you get code generation of typed Swift models per query, so the schema becomes a compile-time contract, and a normalised cache that updates every screen showing the same object when one mutation returns it.

The costs: queries are usually POSTs, so HTTP caching and CDNs need persisted queries to work; the normalised cache is powerful but its invalidation rules are another thing to learn; codegen adds a build step; error handling is mixed (HTTP 200 with partial `errors`); and a poorly designed schema can let clients write expensive queries. REST is simpler, caches naturally with `Cache-Control` and ETags, and is easier to observe. My rule: a product with many screens composing the same entities and a backend team committed to a schema benefits from GraphQL; a simpler app or a public API stays REST, often with a backend-for-frontend endpoint per screen.

## Problem solving

### Problem 1: Decode a messy order history

The server returns:

```json
{
  "orders": [
    {"id": "a1", "status": "delivered", "total_cents": 1250, "placed_at": "2026-11-02T09:15:30.120Z"},
    {"id": "a2", "status": "returned_partially", "total_cents": 800, "placed_at": "2026-11-03T10:00:00Z"},
    {"id": 3, "status": "delivered"},
    {"id": "a4", "status": "pending", "total_cents": 450, "placed_at": "2026-11-04T08:00:00Z", "gift": true}
  ]
}
```

Decode it so that unknown statuses are preserved, both date formats work, `gift` defaults to `false`, and the malformed third order is skipped and counted, not fatal.

#### Solution

```swift
import Foundation

nonisolated enum OrderStatus: Decodable, Sendable, Equatable {
    case pending, delivered, unknown(String)
    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = switch raw {
        case "pending": .pending
        case "delivered": .delivered
        default: .unknown(raw)
        }
    }
}

nonisolated struct OrderDTO: Decodable, Sendable {
    let id: String
    let status: OrderStatus
    let totalCents: Int
    let placedAt: Date
    let gift: Bool

    private enum CodingKeys: String, CodingKey { case id, status, totalCents, placedAt, gift }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        status = try c.decode(OrderStatus.self, forKey: .status)
        totalCents = try c.decode(Int.self, forKey: .totalCents)
        placedAt = try c.decode(Date.self, forKey: .placedAt)
        gift = try c.decodeIfPresent(Bool.self, forKey: .gift) ?? false
    }
}

nonisolated struct OrdersResponse: Decodable, Sendable {
    let orders: [OrderDTO]
    let skipped: Int

    private enum CodingKeys: String, CodingKey { case orders }
    private struct Skip: Decodable { init(from decoder: any Decoder) throws {} }

    init(from decoder: any Decoder) throws {
        var list = try decoder.container(keyedBy: CodingKeys.self).nestedUnkeyedContainer(forKey: .orders)
        var orders: [OrderDTO] = []
        var skipped = 0
        while !list.isAtEnd {
            if let order = try? list.decode(OrderDTO.self) { orders.append(order) }
            else { _ = try list.decode(Skip.self); skipped += 1 }
        }
        self.orders = orders
        self.skipped = skipped
    }
}

@concurrent
func decodeOrders(_ data: Data) async throws -> OrdersResponse {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase   // total_cents -> totalCents
    decoder.dateDecodingStrategy = .flexibleISO8601
    return try decoder.decode(OrdersResponse.self, from: data)
}
```

The result has three orders, one of them with `.unknown("returned_partially")`, `gift == false` where the key is missing, and `skipped == 1`. Report `skipped` to telemetry: a sudden rise means the contract changed. `CodingKeys` raw values are the converted camel case names because `convertFromSnakeCase` runs before key lookup.

### Problem 2: Request coalescing

Several screens may ask for the same user profile at the same moment. Write an actor that ensures only one network request per key is in flight, and every caller receives the same result.

#### Solution

```swift
actor RequestCoalescer<Key: Hashable & Sendable, Value: Sendable> {
    private var inFlight: [Key: Task<Value, Error>] = [:]

    func value(for key: Key, load: @escaping @Sendable () async throws -> Value) async throws -> Value {
        if let existing = inFlight[key] { return try await existing.value }
        let task = Task { try await load() }
        inFlight[key] = task
        defer { inFlight[key] = nil }
        return try await task.value
    }
}

// Usage
let profiles = RequestCoalescer<Int, UserDTO>()
// let user = try await profiles.value(for: 42) { try await client.send(UsersAPI.user(id: 42)) }
```

The actor serialises access to the dictionary, and because the first caller suspends on `task.value`, later callers re-enter and find the entry. The entry is removed when the first caller resumes, so the next request after completion goes to the network again (pair it with a cache if you want reuse). One caveat: the shared task is unstructured, so cancelling one caller does not cancel the load for the others, which is usually what you want for shared data.

## Recap

- Split the layer into endpoints (typed values), a client, a middleware chain, a transport and error mapping; keep DTOs separate from domain models.
- Middleware order is semantics: retry wraps auth, logging placement decides whether you see attempts or calls.
- Single-flight token refresh in an actor: share one in-flight task, compare the failed token, retry once, and log out only when the session is really over, not on a failed refresh call.
- Retry only idempotent requests on transient failures, with backoff, jitter, a cap and `Retry-After`.
- Synthesised Codable uses `decode` for non-optionals: default values do not help when a key is missing.
- Tolerant reading: `unknown` enum cases, lossy arrays with a skip placeholder, flexible ISO 8601 dates, defaults via wrappers or `decodeIfPresent`.
- Decode off the main actor; under Swift 6.2 default isolation mark DTOs `nonisolated`.
- Prefer cursor pagination; guard concurrent loads and deduplicate by ID.
- Test the client with `URLProtocol` keyed per test, and feature code with protocol fakes.
