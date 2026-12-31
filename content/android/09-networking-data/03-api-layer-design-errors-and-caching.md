---
title: API Layer Design, Errors & Caching
summary: Designing the data layer behind a repository, DTO and domain models with mappers, modelling errors as sealed results, safe retries and idempotency keys, HTTP caching versus app caching with ETags, pagination contracts, GraphQL with Apollo Kotlin, WebSockets, SSE, gRPC and observing network state.
level: senior
tags: [android, kotlin, architecture, repository, networking, errors, caching, etag, graphql, websockets, grpc, retries]
checked: 2026-12-23
---

## Overview

Most Android interview loops have a question that starts with "how would you structure the networking layer?" and then drills down: where DTOs end, how errors reach the UI, when a request may be retried, what the HTTP cache does that Room does not, which pagination contract you want from the backend, and when you would reach for GraphQL, WebSockets or gRPC instead of REST.

The libraries (Retrofit, OkHttp, Ktor, kotlinx.serialization) are covered in the previous two topics. This topic is about **design**: the contracts between layers and between client and server that keep an app correct when the network is slow, flaky, or returns something unexpected. It is a favourite senior topic because the answers are trade-offs, and because the bugs it prevents (double charges, stale screens, a crash on a new enum value, a retry storm that takes down the backend) are expensive.

The architecture follows Google's recommended app architecture: a UI layer, an optional domain layer and a data layer made of repositories and data sources. Section 11 covers the architecture itself; this topic zooms into the data layer's network side. Offline-first sync is the next topic.

## How it works under the hood

### The shape of the data layer

```mermaid
flowchart LR
  VM["ViewModel"] --> UC["Use case, optional"]
  UC --> R["Repository: public API, domain models, error policy"]
  VM --> R
  R --> RDS["Remote data source: Retrofit or Ktor, DTOs"]
  R --> LDS["Local data source: Room, DataStore, memory"]
  RDS --> NET["OkHttp: interceptors, HTTP cache, pinning"]
```

Responsibilities, from the bottom:

| Layer | Owns | Exposes | Must not |
| --- | --- | --- | --- |
| HTTP client (OkHttp or Ktor engine) | Connections, TLS, HTTP cache, auth headers, logging | Raw calls | Know about screens or domain rules |
| Remote data source | Endpoint definitions, DTOs, transport exception mapping | `suspend` functions returning DTOs or typed failures | Leak `Response<T>`, `HttpException` or DTOs upward |
| Local data source | DAO, entities, DataStore | `Flow` of entities, `suspend` writes | Make network calls |
| Repository | Combining sources, caching policy, mapping to domain, retries, dedup | `Flow<Domain>` for reads, `suspend` results for writes | Hold UI state or Android UI types |
| ViewModel | Screen state | `StateFlow<UiState>` | Call the network directly |

Two rules make this work. **Repositories are the only entry point to data**: ViewModels never touch Retrofit or DAOs. **Each layer has its own model**: the network shape, the storage shape and the domain shape evolve for different reasons, so they are separate types joined by mappers.

### DTOs, entities and domain models

| Model | Example | Changes when | Annotated with |
| --- | --- | --- | --- |
| DTO (network) | `NetworkArticle` | The API contract changes | `@Serializable`, `@SerialName` |
| Entity (storage) | `ArticleEntity` | The database schema changes (needs a migration) | `@Entity`, `@ColumnInfo` |
| Domain (external) | `Article` | Product requirements change | Nothing; plain Kotlin |

Mappers are plain extension functions next to the model they convert from: `NetworkArticle.asEntity()`, `ArticleEntity.asExternalModel()`. Now in Android uses exactly this naming.

Why not one model for everything? Because a single class annotated for Room, kotlinx.serialization and used by the UI couples three change cycles: a backend rename forces a database migration, a database index change ripples into UI code, and nullable network fields leak `?` checks into every composable. Mappers are where you **validate and normalise**: parse dates, turn empty strings into `null`, default unknown enum values, drop items that cannot be rendered. The UI should receive data it can trust.

The cost is boilerplate and allocation. For a small app with one screen per endpoint, a single model may be fine; say so in an interview, then explain when you would split (persistence, multiple consumers, a public API you do not control).

### Error modelling

Failures from a network call fall into a few categories, and each needs different handling:

| Category | Examples | Retry? | Typical UI |
| --- | --- | --- | --- |
| Connectivity | No network, DNS failure, connection reset, timeout | Yes, with backoff, or when connectivity returns | "You're offline", cached data, retry button |
| Server (5xx, 429) | 500, 502, 503, 429 Too Many Requests | Yes, honouring `Retry-After` | "Something went wrong, try again" |
| Client (4xx) | 400 validation, 404, 409 conflict, 422 | No (the same request will fail again) | Field errors, "not found", conflict resolution |
| Auth | 401 after the refresh token was rejected, 403 | No; sign out (401) or show "no access" (403) | Route to sign-in, or a message |
| Contract | JSON does not match the model | No; it is a bug | Generic error, alert the team |
| Cancellation | Scope cancelled | Never handled as an error | Nothing |

There are three common ways to carry these through the layers:

| Approach | How | Pros | Cons |
| --- | --- | --- | --- |
| Exceptions | Let `IOException`, `HttpException` propagate, catch in the ViewModel | No wrapper types, natural with `Flow.catch` | Invisible in signatures, easy to forget, transport types leak into UI |
| `kotlin.Result<T>` | `runCatching { }` at the boundary | Standard library, `fold`, `getOrElse` | Error is untyped `Throwable`; `runCatching` catches `CancellationException` |
| Sealed result | `sealed interface DataResult<out T, out E>` with typed errors | Exhaustive `when`, typed domain errors, testable | Some boilerplate, need helper operators |

A pragmatic, common design: data sources convert transport exceptions into a **typed failure** at the edge; repositories return a sealed result whose error type is a **domain error** (`ProfileError.NotFound`, `CheckoutError.CardDeclined`) rather than an HTTP status; ViewModels map domain errors to UI messages. Programming errors (null where impossible, illegal state) stay exceptions and crash, because hiding them in a result type hides bugs.

The single most important rule: **never catch `CancellationException`** as a failure. `runCatching` and `catch (e: Exception)` both do. A cancelled coroutine that "handles" its cancellation as an error keeps running and can write stale data.

### Retries, backoff and idempotency

A retry is only safe if the request is **idempotent**: sending it twice has the same effect as sending it once.

| Method | Idempotent by HTTP semantics | Safe to auto-retry |
| --- | --- | --- |
| `GET`, `HEAD`, `OPTIONS` | Yes | Yes |
| `PUT` (full replace) | Yes | Yes, if the server implements it as a replace |
| `DELETE` | Yes | Yes (a second delete returns 404, handle it as success) |
| `POST` | No | Only with an idempotency key |
| `PATCH` | Not guaranteed | Only with an idempotency key or a version precondition |

The dangerous case is the **ambiguous failure**: the request reached the server, the server processed it, and the response was lost (timeout, connection reset). The client cannot tell whether the order was placed. Retrying a plain `POST /orders` can create a second order.

The fix is an **idempotency key**: the client generates a unique ID for each logical operation (not for each attempt), sends it in a header such as `Idempotency-Key`, and the server stores the result of the first request under that key. A retry with the same key returns the stored result instead of executing again. An IETF draft standardises the header name, and large payment APIs have used the pattern for years. Two client-side details make or break it:

- The key is generated **once per user intent** and **persisted** with the pending operation (in Room), so a retry after process death reuses it.
- The key is tied to the request body. Sending the same key with a different body should be rejected by the server.

Backoff rules:

- **Exponential backoff with jitter**: delay = random between 0 and min(cap, base x 2^attempt). Without jitter, thousands of clients that failed at the same moment retry at the same moment, and the backend sees synchronised waves ("thundering herd").
- **Honour `Retry-After`** on 429 and 503. It is either a number of seconds or an HTTP date. If it is longer than you are willing to wait, stop and return the error instead of retrying early.
- **Cap attempts and total time.** A retry loop that runs for minutes while the user stares at a spinner is worse than an error.
- **Retry in one layer only.** OkHttp's `retryOnConnectionFailure`, a Ktor `HttpRequestRetry`, a repository loop and WorkManager's backoff stacked together turn 3 retries into 3 x 3 x 3 requests.
- **Do not retry client errors** (4xx except 408 and 429). They will fail again.

### HTTP caching versus an app cache

There are two different caches, and interviewers like to see that you know which does what.

**The HTTP cache** (OkHttp's `Cache` on disk, Ktor's `HttpCache` in memory unless you give it file storage) stores responses keyed by URL and obeys HTTP headers. It is transparent to the app: Retrofit calls the same endpoint and sometimes gets a cached response.

| Header | Meaning for the client |
| --- | --- |
| `Cache-Control: max-age=60` | Fresh for 60 seconds: served from cache without a request |
| `Cache-Control: no-cache` | May be stored, but must be revalidated before every use |
| `Cache-Control: no-store` | Must not be stored at all (use for personal or sensitive data) |
| `Cache-Control: private` | Only the end client may cache it, not shared proxies |
| `ETag: "abc123"` | Opaque version of the resource, sent back as `If-None-Match` |
| `Last-Modified` | Timestamp, sent back as `If-Modified-Since` |
| `304 Not Modified` | Revalidation succeeded: the cached body is still valid, no body sent |
| `Vary: Accept-Language` | The cache key includes these request headers |

Revalidation with an ETag saves bandwidth, not round trips:

```mermaid
sequenceDiagram
  participant App
  participant Cache as OkHttpCache
  participant Server
  App->>Cache: GET /config
  Cache->>Server: GET /config with If-None-Match abc123
  alt resource unchanged
    Server-->>Cache: 304 Not Modified, no body
    Cache-->>App: cached body, marked as revalidated
  else resource changed
    Server-->>Cache: 200 with new body and ETag def456
    Cache-->>App: new body, cache updated
  end
```

OkHttp caches only `GET` responses, needs a `Cache` with a directory and size, and lets a request force behaviour with `CacheControl.FORCE_CACHE` (returns 504 if nothing is cached) or `FORCE_NETWORK`.

**The app cache** is data you store yourself: Room tables, DataStore, an in-memory `Map` in a repository. It is keyed by domain identity (article ID, user ID), queryable, observable with `Flow`, survives in a shape the UI can use, and is under your control rather than the server's headers.

| | HTTP cache | App cache (Room or memory) |
| --- | --- | --- |
| Keyed by | URL and `Vary` headers | Domain ID, query |
| Controlled by | Server headers | App logic |
| Granularity | Whole response | Individual records, partial updates |
| Observable | No | Yes, `Flow` from Room |
| Works offline for UI | Only for the exact same URL | Yes, any query over stored data |
| Good for | Static config, catalogue pages, images, public content | User data, feeds, anything offline-first |
| Risk | Serving personal data across accounts if headers are wrong | Staleness if you never invalidate |

A senior answer uses both: the HTTP cache with ETags for public, URL-shaped content (remote config, catalogue, images through the image loader), and Room as the source of truth for user data. ETags can also be stored manually in Room next to the data (`etag` column) and sent with `If-None-Match` by the repository, which combines cheap revalidation with an app-level store.

> [!WARNING]
> The HTTP cache directory is per app, not per user. If an endpoint returns personal data with a cacheable `Cache-Control` and the URL does not contain the user ID, a second user on the same device can receive the first user's cached response. Personal endpoints should send `private, no-store` or the client must clear the cache on sign-out (`cache.evictAll()`).

### Pagination contracts

The client's paging logic is only as good as the server's contract.

| Contract | Request | Problem it has | Good for |
| --- | --- | --- | --- |
| Offset / page number | `?page=3&size=20` or `?offset=40&limit=20` | Inserts and deletes shift items: duplicates or gaps while scrolling; deep pages are slow on the database | Static data, admin tables, jumping to page N |
| Cursor (opaque token) | `?after=eyJpZCI6...&limit=20`, response has `nextCursor` | Cannot jump to page N; cursor must stay valid | Feeds, chats, anything that changes while scrolling |
| Keyset | `?before_id=9812&limit=20` or by `(created_at, id)` | Needs a stable, unique sort key | Timelines sorted by time, simple to implement |
| Time window or sync token | `?since=token` | Not for scrolling; for incremental sync | Delta sync (next topic) |

What to ask for in an interview design: an opaque cursor in the response (`nextCursor`, `null` at the end), a server-defined maximum page size, stable ordering with a tiebreaker, and items that carry their own IDs so the client can deduplicate. On the client, Paging 3 (`PagingSource` for network-only, `RemoteMediator` with Room for cached lists) consumes it; the Paging topic in section 08 covers the client side.

### REST, GraphQL, gRPC and realtime channels

| | REST + JSON | GraphQL (Apollo Kotlin) | gRPC (protobuf over HTTP/2) |
| --- | --- | --- | --- |
| Shape decided by | Server per endpoint | Client per query | Service definition (`.proto`) |
| Over and under fetching | Common; needs BFF or many endpoints | Solved: ask for what the screen needs | Per RPC design |
| Typing | OpenAPI codegen optional | Generated models from schema and queries | Generated stubs and messages |
| Caching | HTTP cache works naturally | Normalised client cache; HTTP cache awkward (mostly `POST`) | No HTTP cache; app cache only |
| Streaming | SSE, WebSockets alongside | Subscriptions (usually over WebSocket) | Native client, server and bidirectional streaming |
| Payload size | Text, verbose | Text, smaller because of field selection | Binary, compact |
| Tooling burden | Low | Schema registry, codegen in build | Proto management, HTTP/2 end to end |

**Apollo Kotlin** generates Kotlin models from your `.graphql` operations and the schema, so a query's result type has exactly the fields the query selected. Its normalised cache splits responses into records keyed by a cache ID that you declare (usually type plus `id`, through `@typePolicy(keyFields: "id")` in the schema extensions or a cache key generator), so an update to `User:42` from one query is visible to every other query that references it, and a watcher `Flow` re-emits. Apollo Kotlin 5 (May 2026) shipped a new normalised cache with TTL, garbage collection and pagination support. GraphQL has its own error model: a response can contain `data` and `errors` at the same time (partial success), and HTTP status is usually 200, so error handling must look inside the body.

**gRPC on Android** uses protobuf-lite messages, the `grpc-okhttp` transport (the recommended Android transport for grpc-java) and, for Kotlin, grpc-kotlin's coroutine stubs where unary calls are `suspend` functions and streams are `Flow`s. Square's Wire is an alternative that generates idiomatic Kotlin and includes a gRPC client on OkHttp. Practical issues: every proxy and load balancer on the path must support HTTP/2 end to end, debugging binary payloads needs tooling, and browsers cannot call gRPC directly, which matters if the same backend serves the web.

**Realtime channels**:

| Channel | Direction | Transport | Android notes |
| --- | --- | --- | --- |
| Polling | Client pulls | Ordinary requests | Simple, wasteful, battery cost; fine with long intervals |
| Long polling | Server holds request | HTTP | Mostly replaced by SSE |
| Server-Sent Events | Server to client | One long HTTP response, `text/event-stream` | Can resume with `Last-Event-ID`, works through HTTP proxies; Ktor `SSE` can reconnect for you, with `okhttp-sse` you reconnect and send the header yourself |
| WebSocket | Both ways | Upgraded HTTP connection | Chat, live tracking, collaboration; OkHttp `newWebSocket` or Ktor `WebSockets`; you own heartbeats and reconnection |
| FCM data message | Server to device | Google Play services | Works when the app is not running; the only option for background wake-ups |

None of the socket options survive the app going to the background for long: the process may be frozen or killed, and Doze defers network access. The standard pattern is **socket while in the foreground, FCM for background delivery, and a sync on reconnect** to fetch anything missed.

### Observing network state

`ConnectivityManager.registerDefaultNetworkCallback` reports the default network and its `NetworkCapabilities`. The capabilities that matter:

- `NET_CAPABILITY_INTERNET`: the network claims to reach the internet.
- `NET_CAPABILITY_VALIDATED`: the system actually checked it (captive portals fail this).
- `NET_CAPABILITY_NOT_METERED`: safe for large downloads.

Uses: show an offline banner, trigger a sync when connectivity returns, pause large downloads on metered networks. Misuse: **checking connectivity before every request**. The state is a hint and can be wrong in both directions (validated Wi-Fi that drops a second later, a "not validated" network that works). Always make the request and handle the failure; use the monitor to drive UX and to resume queued work. For queued work, WorkManager's `NetworkType.CONNECTED` constraint is better than your own monitor because it survives process death.

Other limits: an app may have at most 100 outstanding network callbacks, so leaked registrations eventually throw; and apps targeting Android 17 need the `ACCESS_LOCAL_NETWORK` permission to reach devices on the local network (casting, printers, IoT), which affects LAN-discovery features rather than ordinary internet APIs.

## Code examples

### DTOs, entities, domain models and mappers

```kotlin
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.time.Instant

// Network model: mirrors the JSON contract, tolerant of missing fields.
@Serializable
data class NetworkArticle(
    val id: String,
    val title: String,
    val summary: String? = null,
    @SerialName("author_ids") val authorIds: List<String> = emptyList(),
    @SerialName("published_at") val publishedAt: String,     // ISO-8601 string on the wire
    @SerialName("hero_image") val heroImage: String? = null,
    val kind: String = "article",                            // free text; validated in the mapper
)

// Storage model: shaped for queries and indices (lives in the Room module).
// @Entity(tableName = "articles")
data class ArticleEntity(
    val id: String,
    val title: String,
    val summary: String,
    val publishedAtEpochMs: Long,
    val heroImageUrl: String?,
    val kind: String,
    val etag: String?,           // for conditional refresh
)

// Domain model: what the rest of the app trusts. No nulls that mean "unknown".
data class Article(
    val id: String,
    val title: String,
    val summary: String,
    val publishedAt: Instant,
    val heroImageUrl: String?,
    val kind: ArticleKind,
)

enum class ArticleKind { STANDARD, VIDEO, LIVE, UNKNOWN }

// Mappers validate and normalise. They return null for records the UI cannot render.
fun NetworkArticle.asEntity(etag: String?): ArticleEntity? {
    val published = runCatching { Instant.parse(publishedAt) }.getOrNull() ?: return null
    return ArticleEntity(
        id = id,
        title = title.trim(),
        summary = summary?.takeIf { it.isNotBlank() } ?: "",
        publishedAtEpochMs = published.toEpochMilli(),
        heroImageUrl = heroImage?.takeIf { it.startsWith("https://") },
        kind = kind,
        etag = etag,
    )
}

fun ArticleEntity.asExternalModel(): Article = Article(
    id = id,
    title = title,
    summary = summary,
    publishedAt = Instant.ofEpochMilli(publishedAtEpochMs),
    heroImageUrl = heroImageUrl,
    kind = when (kind) {
        "article" -> ArticleKind.STANDARD
        "video" -> ArticleKind.VIDEO
        "live" -> ArticleKind.LIVE
        else -> ArticleKind.UNKNOWN        // new server kinds do not crash old apps
    },
)
```

### A typed error model and a safe call wrapper

```kotlin
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.SerializationException
import retrofit2.HttpException
import java.io.IOException

// Transport-level failure, produced by data sources only.
sealed interface NetworkFailure {
    data class Connectivity(val cause: IOException) : NetworkFailure
    data class Http(val code: Int, val errorCode: String?, val retryAfterSeconds: Long?) : NetworkFailure
    data class Contract(val cause: Throwable) : NetworkFailure
}

sealed interface DataResult<out T, out E> {
    data class Success<T>(val value: T) : DataResult<T, Nothing>
    data class Failure<E>(val error: E) : DataResult<Nothing, E>
}

inline fun <T, E, R> DataResult<T, E>.map(transform: (T) -> R): DataResult<R, E> = when (this) {
    is DataResult.Success -> DataResult.Success(transform(value))
    is DataResult.Failure -> this
}

inline fun <T, E, F> DataResult<T, E>.mapError(transform: (E) -> F): DataResult<T, F> = when (this) {
    is DataResult.Success -> this
    is DataResult.Failure -> DataResult.Failure(transform(error))
}

// The only place that knows about Retrofit and IOException.
suspend fun <T> safeApiCall(
    errorCodeParser: (String) -> String? = { null },
    block: suspend () -> T,
): DataResult<T, NetworkFailure> = try {
    DataResult.Success(block())
} catch (e: CancellationException) {
    throw e                                        // cancellation is not a failure
} catch (e: HttpException) {
    val body = runCatching { e.response()?.errorBody()?.string() }.getOrNull()
    DataResult.Failure(
        NetworkFailure.Http(
            code = e.code(),
            errorCode = body?.let(errorCodeParser),
            retryAfterSeconds = e.response()?.headers()?.get("Retry-After")?.toLongOrNull(),
        )
    )
} catch (e: IOException) {
    DataResult.Failure(NetworkFailure.Connectivity(e))   // includes SocketTimeoutException
} catch (e: SerializationException) {
    DataResult.Failure(NetworkFailure.Contract(e))
}

// Domain errors for one feature, owned by the repository.
sealed interface ProfileError {
    data object Offline : ProfileError
    data object NotFound : ProfileError
    data object SessionExpired : ProfileError
    data class Unexpected(val reason: String) : ProfileError
}

fun NetworkFailure.toProfileError(): ProfileError = when (this) {
    is NetworkFailure.Connectivity -> ProfileError.Offline
    is NetworkFailure.Http -> when (code) {
        401 -> ProfileError.SessionExpired
        404 -> ProfileError.NotFound
        else -> ProfileError.Unexpected("http_$code")
    }
    is NetworkFailure.Contract -> ProfileError.Unexpected("contract")  // also reported to monitoring
}
```

The ViewModel maps `ProfileError` to UI text with an exhaustive `when`. When a new error is added, the compiler lists every screen that must handle it.

### A repository with an in-memory cache, request coalescing and a policy

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.job
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeSource

data class Profile(val id: String, val name: String)
data class ProfileDto(val id: String, val name: String) {
    fun toDomain() = Profile(id, name)
}

interface ProfileRemoteDataSource {
    suspend fun profile(id: String): DataResult<ProfileDto, NetworkFailure>
}

class ProfileRepository(
    private val remote: ProfileRemoteDataSource,
    private val appScope: CoroutineScope,             // outlives screens, injected, with a SupervisorJob
    private val ttl: Duration = 5.minutes,
) {
    private data class Entry(val profile: Profile, val fetchedAt: TimeSource.Monotonic.ValueTimeMark)

    private val mutex = Mutex()
    private val cache = mutableMapOf<String, Entry>()
    private val inFlight = mutableMapOf<String, Deferred<DataResult<Profile, ProfileError>>>()

    suspend fun profile(id: String, forceRefresh: Boolean = false): DataResult<Profile, ProfileError> {
        val request: Deferred<DataResult<Profile, ProfileError>> = mutex.withLock {
            val cached = cache[id]
            if (!forceRefresh && cached != null && cached.fetchedAt.elapsedNow() < ttl) {
                return DataResult.Success(cached.profile)       // fresh hit, no network
            }
            // Coalesce: ten screens asking for the same profile share one request.
            inFlight[id] ?: appScope.async {
                val self = coroutineContext.job
                var fresh: Profile? = null
                try {
                    remote.profile(id)
                        .map { it.toDomain() }
                        .mapError { it.toProfileError() }
                        .also { if (it is DataResult.Success) fresh = it.value }
                } finally {
                    // Runs after a crash or cancellation too, or a dead Deferred would be served forever.
                    withContext(NonCancellable) {
                        mutex.withLock {
                            if (inFlight[id] === self) {       // false after clear(): do not cache for the next user
                                inFlight.remove(id)
                                fresh?.let { cache[id] = Entry(it, TimeSource.Monotonic.markNow()) }
                            }
                        }
                    }
                }
            }.also { inFlight[id] = it }
        }
        return request.await()
    }

    suspend fun clear() = mutex.withLock {        // on sign-out
        cache.clear()
        inFlight.values.forEach { it.cancel() }
        inFlight.clear()
    }
}
```

The shared request runs in `appScope`, so one caller leaving the screen does not cancel a request other callers wait on, while each caller's `await()` stays cancellable. For tests, inject a `TimeSource` (the coroutines test scheduler exposes one) instead of using `TimeSource.Monotonic` directly. For data that must survive process death or be observed, the cache is Room rather than a map; the policy (TTL, force refresh, coalescing) stays the same.

### Retry with exponential backoff, jitter and Retry-After

```kotlin
import kotlinx.coroutines.delay
import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

data class RetryPolicy(
    val maxAttempts: Int = 3,
    val baseDelay: Duration = 500.milliseconds,
    val maxDelay: Duration = 10.seconds,
)

fun NetworkFailure.isRetryable(): Boolean = when (this) {
    is NetworkFailure.Connectivity -> true
    is NetworkFailure.Http -> code == 408 || code == 429 || code in 500..599
    is NetworkFailure.Contract -> false        // retrying a bug does not fix it
}

suspend fun <T> retrying(
    policy: RetryPolicy = RetryPolicy(),
    random: Random = Random.Default,
    block: suspend (attempt: Int) -> DataResult<T, NetworkFailure>,
): DataResult<T, NetworkFailure> {
    var attempt = 0
    while (true) {
        val result = block(attempt)
        val failure = (result as? DataResult.Failure)?.error ?: return result
        attempt++
        if (attempt >= policy.maxAttempts || !failure.isRetryable()) return result

        // Server instruction wins; otherwise "full jitter" exponential backoff.
        val serverDelay = (failure as? NetworkFailure.Http)?.retryAfterSeconds?.seconds
        if (serverDelay != null && serverDelay > policy.maxDelay) return result   // too long to wait here
        val exponentialCap = minOf(policy.maxDelay, policy.baseDelay * (1 shl attempt))
        val wait = serverDelay ?: (exponentialCap.inWholeMilliseconds * random.nextDouble()).milliseconds
        delay(wait)                              // cancellable; virtual time in runTest
    }
}
```

Full jitter (a uniform random delay between zero and the cap) spreads retries from many clients across the whole window. The function is the single retry layer; OkHttp's own retry is limited to connection-level failures, and no retry interceptor or Ktor `HttpRequestRetry` is installed alongside it.

### Idempotency keys for writes

```kotlin
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST
import java.util.UUID

@Serializable data class CreateOrderRequest(val cartId: String, val paymentMethodId: String)
@Serializable data class OrderDto(val id: String, val status: String)

interface OrderService {
    @POST("orders")
    suspend fun createOrder(
        @Header("Idempotency-Key") idempotencyKey: String,
        @Body body: CreateOrderRequest,
    ): OrderDto
}

// The pending write, persisted before the first attempt (a Room entity in practice).
data class PendingOrder(
    val localId: String,
    val idempotencyKey: String,          // generated once, reused for every attempt
    val request: CreateOrderRequest,
)

class CheckoutRepository(
    private val service: OrderService,
    private val pendingStore: PendingOrderStore,
) {
    private val mutex = Mutex()

    suspend fun placeOrder(cartId: String, paymentMethodId: String): DataResult<OrderDto, NetworkFailure> {
        // Reuse the key if this cart already has a pending order (double tap, process death).
        val pending = mutex.withLock {                 // two taps must not both find "nothing pending"
            pendingStore.findByCart(cartId) ?: PendingOrder(
                localId = UUID.randomUUID().toString(),
                idempotencyKey = UUID.randomUUID().toString(),
                request = CreateOrderRequest(cartId, paymentMethodId),
            ).also { pendingStore.save(it) }
        }

        val result = retrying { safeApiCall { service.createOrder(pending.idempotencyKey, pending.request) } }
        val error = (result as? DataResult.Failure)?.error
        // Definitive "no" (card declined, validation): the next attempt is a new intent with a new key.
        // Not 401 (never processed) or 409 (the first attempt may still be running): keep the key.
        val rejected = error is NetworkFailure.Http && !error.isRetryable() && error.code !in setOf(401, 409)
        if (result is DataResult.Success || rejected) pendingStore.delete(pending.localId)
        return result                                  // any other failure: "pending", never "failed"
    }
}

interface PendingOrderStore {
    suspend fun findByCart(cartId: String): PendingOrder?
    suspend fun save(order: PendingOrder)
    suspend fun delete(localId: String)
}
```

Because the key is persisted before the first attempt, a timeout, a retry, a double tap or a restart after process death all send the same key, and the server returns the original order instead of creating a second one. The row is deleted only on a definitive answer, success or rejection; while it exists, the UI shows the order as pending.

### HTTP cache configuration and conditional requests

```kotlin
import android.content.Context
import okhttp3.Cache
import okhttp3.OkHttpClient
import java.io.File

fun buildOkHttp(context: Context): OkHttpClient = OkHttpClient.Builder()
    .cache(Cache(File(context.cacheDir, "http"), maxSize = 50L * 1024 * 1024)) // 50 MiB
    .build()
// OkHttp now honours Cache-Control and revalidates with If-None-Match / If-Modified-Since
// automatically for GET requests. Clear it on sign-out: okHttpClient.cache?.evictAll()
```

When the data lives in Room, the repository can do the revalidation itself and keep the ETag next to the rows:

```kotlin
import retrofit2.Response
import retrofit2.http.GET
import retrofit2.http.Header

interface ArticleService {
    @GET("articles/latest")
    suspend fun latest(@Header("If-None-Match") etag: String?): Response<List<NetworkArticle>>
}

interface ArticleDao {
    suspend fun latestEtag(): String?
    suspend fun replaceLatest(articles: List<ArticleEntity>)
}

class ArticleRefresher(private val service: ArticleService, private val dao: ArticleDao) {

    /** Returns true if the local data changed. */
    suspend fun refresh(): DataResult<Boolean, NetworkFailure> = safeApiCall {
        val response = service.latest(etag = dao.latestEtag())
        when {
            response.code() == 304 -> false                    // unchanged: no body, no DB write
            response.isSuccessful -> {
                val etag = response.headers()["ETag"]
                val entities = response.body().orEmpty().mapNotNull { it.asEntity(etag) }
                dao.replaceLatest(entities)                    // Room Flow observers re-emit
                true
            }
            else -> throw retrofit2.HttpException(response)    // mapped by safeApiCall
        }
    }
}
```

Note that when an OkHttp `Cache` is installed and you send your own `If-None-Match`, OkHttp passes the 304 straight to you instead of serving its cached copy, which is what this code wants.

### Observing network state as a Flow

```kotlin
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged

enum class Connectivity { OFFLINE, ONLINE_METERED, ONLINE_UNMETERED }

class NetworkMonitor(context: Context) {
    private val cm = context.getSystemService(ConnectivityManager::class.java)

    // Requires ACCESS_NETWORK_STATE. Share it app-wide with shareIn/stateIn: one callback, many collectors.
    val status: Flow<Connectivity> = callbackFlow {
        fun NetworkCapabilities?.toStatus(): Connectivity = when {
            this == null -> Connectivity.OFFLINE
            !hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ||
                !hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) -> Connectivity.OFFLINE
            hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) -> Connectivity.ONLINE_UNMETERED
            else -> Connectivity.ONLINE_METERED
        }

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                trySend(caps.toStatus())
            }
            override fun onLost(network: Network) {
                trySend(Connectivity.OFFLINE)
            }
        }

        // Initial value, then updates for the default network only.
        trySend(cm.getNetworkCapabilities(cm.activeNetwork).toStatus())
        cm.registerDefaultNetworkCallback(callback)
        awaitClose { cm.unregisterNetworkCallback(callback) }   // never leak the callback
    }.distinctUntilChanged().conflate()
}
```

### A WebSocket as a reconnecting Flow

```kotlin
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.retryWhen
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.IOException
import kotlin.random.Random

class SocketClosedException(code: Int) : IOException("socket closed: $code")

// The OkHttpClient should set pingInterval (for example 20 seconds) so dead
// connections are detected instead of hanging until the OS times them out.
fun OkHttpClient.socketMessages(url: String): Flow<String> = callbackFlow {
    val socket = newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
        override fun onMessage(webSocket: WebSocket, text: String) {
            // 64-item buffer full: reconnect and sync instead of losing a message silently.
            if (trySend(text).isFailure) close(IOException("collector too slow"))
        }
        // onClosing, not onClosed: onClosed only fires after we close our side too (awaitClose does it).
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            close(SocketClosedException(code))  // ends the flow with an error so retryWhen reconnects
        }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            close(t)
        }
    })
    awaitClose { socket.close(1000, "collector cancelled") }
}.retryWhen { cause, attempt ->
    if (cause !is IOException) return@retryWhen false
    // attempt counts all reconnects of this collection; it does not reset after a healthy connection.
    val cap = minOf(30_000L, 1_000L shl attempt.toInt().coerceAtMost(5))
    delay(Random.nextLong(cap))                  // jittered backoff before reconnecting
    true                                         // the caller syncs missed messages on reconnect
}
```

Collect it from a scope tied to the foreground (`repeatOnLifecycle(STARTED)` in the UI layer, or a process-lifecycle-aware repository), not from a long-lived global scope, so the socket closes when the app goes to the background. After every reconnect, ask the server for messages since the last acknowledged ID: sockets lose messages during the gap.

## Pitfalls and interview traps

> [!TRAP]
> **"We retry every failed request three times."** Retrying a non-idempotent `POST` after an ambiguous failure (timeout, reset) can duplicate payments, orders or messages. Retry automatically only idempotent requests, or attach an idempotency key that is generated once per user action and persisted, and that the server honours.

> [!TRAP]
> **"Check `isConnected` before making a request."** Connectivity state is a hint, not a guarantee, and it races with reality. Make the request and handle the failure. Use the monitor for UX (offline banner) and to resume queued work, preferably through WorkManager's network constraint.

> [!TRAP]
> **"`runCatching` is a clean way to wrap API calls."** It catches `CancellationException`, so a cancelled request becomes a "failure" and the coroutine carries on. Use a wrapper that rethrows cancellation, or catch specific exception types.

> [!TRAP]
> **"`no-cache` means do not cache."** It means "store, but revalidate before using". `no-store` is the directive that forbids storage. Confusing them either leaks personal data to disk or throws away free 304s.

> [!TRAP]
> **"The HTTP cache makes the app work offline."** It serves cached responses only for the exact URL and only while the cache policy allows (or when you force it). It cannot answer a query over stored data, does not notify observers, and may be evicted at any time. Offline-first apps use a database as the source of truth.

> [!TRAP]
> **"Offset pagination is fine for a feed."** New posts arriving at the top shift every offset, so scrolling produces duplicates or skips items. Feeds need cursor or keyset pagination with stable ordering, and the client should still deduplicate by ID.

> [!TRAP]
> **"GraphQL errors come back as HTTP 4xx."** Usually not: a GraphQL server returns 200 with an `errors` array, possibly alongside partial `data`. Error mapping that only looks at the status code reports success for failed queries.

> [!WARNING]
> **Stacked retries multiply.** OkHttp's connection retry, a client plugin, a repository loop and WorkManager backoff on the same call can turn one user action into dozens of requests during an outage, exactly when the backend is weakest. Decide on one retry owner per call path and document it.

> [!WARNING]
> **Leaking HTTP and transport types to the UI.** A ViewModel that checks `e is HttpException && e.code() == 404` is coupled to Retrofit; swapping to Ktor or adding a cache rewrites every screen. Map at the data layer boundary to domain errors.

> [!WARNING]
> **Sockets kept open in the background.** A WebSocket collected from a global scope keeps the radio active, drains battery and is killed by the system anyway. Tie it to the foreground, rely on FCM in the background, and resync on reconnect.

## Interview questions

### Q1. How do you structure the networking layer of an Android app?

In layers with one-way dependencies. At the bottom, one shared HTTP client (OkHttp, or Ktor on the OkHttp engine) owns connections, the HTTP cache, auth headers, pinning and logging. Above it, **remote data sources** define endpoints and DTOs, and convert transport exceptions into typed failures. **Local data sources** wrap Room and DataStore. **Repositories** are the public API of the data layer: they combine sources, own caching and retry policy, map DTOs and entities to domain models, and expose `Flow` for reads and `suspend` functions returning results for writes. ViewModels only talk to repositories (or use cases) and turn domain data into UI state.

The two rules that matter: the repository is the single entry point, and no transport type (`Response`, `HttpException`, DTOs) crosses it. That is what lets me swap Retrofit for Ktor, add a cache, or fake the whole layer in tests without touching UI code.

### Q2. Why separate DTOs, entities and domain models? Is it worth the boilerplate?

Because they change for different reasons. DTOs follow the API contract, entities follow the database schema (and every change needs a migration), and domain models follow product requirements. One class for all three means a backend field rename forces a migration, and nullable network fields leak into every composable.

Mappers are also where validation lives: parse dates once, drop records the UI cannot render, map unknown enum values to `UNKNOWN`, normalise empty strings. The UI receives trustworthy data.

Is it worth it? For an offline-first app with Room, yes, always. For a tiny app that shows API data directly with no persistence, a single model can be fine, and I would say so. The deciding factors are persistence, the number of consumers, and how much control you have over the API.

### Q3. How do you model errors from the network layer to the UI?

As typed results at layer boundaries, with categories that drive behaviour. Data sources produce a transport failure: connectivity, HTTP with status and server error code, or contract (parse) failure. Repositories map those to **domain errors** for the feature, for example `CheckoutError.CardDeclined` or `ProfileError.NotFound`, returned in a sealed `Result`-like type. ViewModels map domain errors to UI state with an exhaustive `when`, so adding an error makes the compiler point at every screen that must handle it.

What stays an exception: programming errors (they should crash and be fixed) and `CancellationException` (it must propagate). I avoid `kotlin.Result` across layers because its error is an untyped `Throwable`, and I avoid letting raw exceptions reach ViewModels because that couples UI to Retrofit.

> [!SENIOR]
> Each error category has an owner: connectivity errors drive offline UX, 4xx errors carry product copy, contract errors page the team because a backend deploy broke shipped clients. I would add a metric per category so a spike in contract errors is visible within minutes of a backend release.

### Q4. Which requests are safe to retry automatically?

Idempotent ones: `GET`, `HEAD`, `PUT` and `DELETE` by HTTP semantics, provided the server implements them that way. `POST` and `PATCH` are not idempotent, so retrying them after an ambiguous failure (a timeout or reset after the server may have processed the request) can duplicate the effect.

Also only some failures: connectivity errors, 408, 429 and 5xx. Not other 4xx (the same request fails again) and not parse errors (a bug does not fix itself).

To make a `POST` retryable, the client sends an idempotency key, the server stores the result under it, and retries return the stored result.

### Q5. What is an idempotency key, and how do you implement it on the client?

A unique identifier for one logical operation, sent in a header such as `Idempotency-Key`. The server records the first request's outcome under the key; any later request with the same key returns that outcome instead of executing again.

Client rules: generate the key **once per user intent**, not per attempt, and **persist it before the first attempt** together with the pending operation (a Room row in an outbox). Then a retry after a timeout, a double tap, a WorkManager retry, or a restart after process death all reuse the same key. Delete the pending row only after a definitive answer. If the user changes the order (different cart), that is a new intent and a new key.

The server side needs a TTL on stored keys and must reject the same key with a different body. In an interview I would also mention that the UI should disable the button while a request is pending, but that the key is the real guarantee because UI guards do not survive process death.

### Q6. How do you implement backoff, and why jitter?

Exponential backoff with a cap and full jitter: wait a random time between zero and `min(maxDelay, base * 2^attempt)`. Exponential growth gives a struggling server room to recover; the cap bounds user-visible latency; jitter spreads retries from many clients over the window. Without jitter, every client that failed during an outage retries at the same instants, producing synchronised load spikes that can keep the backend down.

On 429 and 503 I honour `Retry-After`, which overrides my computed delay. I limit attempts (three is typical for interactive calls) and total time, use coroutine `delay` so cancellation works and tests can use virtual time, and keep retries in exactly one layer. For background sync, WorkManager's own exponential backoff is the retry layer instead.

### Q7. What is the difference between the HTTP cache and an app-level cache?

The HTTP cache (OkHttp `Cache` on disk, Ktor `HttpCache` in memory by default) stores whole responses keyed by URL and follows the server's `Cache-Control`, `ETag` and `Last-Modified` headers. It is transparent and great for public, URL-shaped resources: remote config, catalogue pages, images.

An app cache is data I store myself, usually in Room: keyed by domain IDs, queryable, observable with `Flow`, partially updatable, and fully under app control. It is what makes an app work offline and keeps screens consistent when one record changes.

I use both. The HTTP cache for content where the server is the authority on freshness, and Room as the single source of truth for user data, sometimes with ETags stored next to the rows so refreshes can still be conditional.

### Q8. Explain ETags and conditional requests.

An ETag is an opaque version identifier the server sends with a response. On the next request, the client sends `If-None-Match: <etag>`. If the resource has not changed, the server replies `304 Not Modified` with no body and the client reuses its copy; otherwise it returns `200` with the new body and a new ETag. `Last-Modified` and `If-Modified-Since` do the same with timestamps, at one-second resolution.

It saves bandwidth and server work (no serialisation, no transfer), not the round trip. OkHttp does it automatically for cached `GET` responses. When the data lives in Room, I store the ETag in a column and send it myself; a 304 then means "no database write", which also avoids re-emitting identical data to observers.

Weak ETags (`W/"..."`) mean semantically equivalent rather than byte-identical; for client revalidation that distinction rarely matters.

### Q9. Which pagination contract would you ask the backend for, and why?

For anything that changes while the user scrolls (feeds, chats, notifications), **cursor-based pagination**: the response contains the items and an opaque `nextCursor`, `null` at the end. The cursor encodes the position (typically the sort key of the last item), so inserts at the top do not shift pages, and the server can change its implementation without breaking clients.

Offset pagination produces duplicates and gaps when items are inserted or deleted, and deep offsets are slow on the database. It is acceptable for static or admin data where jumping to page N matters.

I would also ask for stable ordering with a unique tiebreaker, a server-enforced maximum page size, and item IDs so the client can deduplicate. On the client, Paging 3 with a `RemoteMediator` writing into Room consumes it.

### Q10. How do you observe network connectivity correctly on Android?

With `ConnectivityManager.registerDefaultNetworkCallback`, wrapped in `callbackFlow` and shared app-wide with `stateIn`. I look at `NetworkCapabilities`: `NET_CAPABILITY_INTERNET` and `NET_CAPABILITY_VALIDATED` for "really online" (captive portals fail validation), and `NET_CAPABILITY_NOT_METERED` for large downloads. `awaitClose` unregisters the callback, which matters because an app is limited to 100 outstanding callbacks.

What I do with it: offline banners, resuming paused downloads, triggering a sync when connectivity returns. What I do not do: gate requests on it. The state can be stale either way, so I always attempt the call and handle the failure. For deferred work that must run when online, WorkManager with `NetworkType.CONNECTED` is better than my own monitor because it survives process death.

### Q11. When would you choose GraphQL over REST on mobile?

When many screens need differently shaped slices of the same graph of data and the backend team supports a schema. GraphQL lets each screen ask for exactly the fields it renders in one round trip, which removes over-fetching and the "N requests per screen" problem, and Apollo Kotlin generates typed models per query, so the compiler catches schema mismatches. Its normalised cache keeps entities consistent across screens.

Costs: schema and codegen in the build, harder HTTP caching (queries are usually `POST`, though persisted queries can use `GET`), a different error model (HTTP 200 with an `errors` array and possibly partial data), and server-side concerns about query cost. REST stays simpler when endpoints map well to screens, when HTTP caching and CDNs matter, or when the API is public.

A middle path many teams take is a backend-for-frontend: REST endpoints shaped per screen by a server the mobile team controls.

### Q12. How does Apollo Kotlin's normalised cache work?

Apollo splits each response into records and stores fields per record. Records are keyed by a cache ID that I declare, usually `__typename` plus `id` via `@typePolicy(keyFields: "id")` or a cache key generator; without one, records are keyed by their path in the response and are not shared between queries. Queries become views over records. When any query or mutation updates `User:42`, every watched query that references that user re-emits through its `Flow`, so a name change made on the profile screen shows up in the feed without refetching it.

You choose a fetch policy per call: cache first, network first, cache only, network only, or cache and network (emit cached, then fresh). Apollo Kotlin 5, released in May 2026, ships a new normalised cache with TTL, garbage collection and pagination support. The trade-off is the same as any normalised store: cache IDs must be correct (a missing `id` in a selection breaks normalisation), and memory or disk use must be bounded.

### Q13. WebSocket, SSE, polling or push: how do you choose a realtime channel?

By direction, frequency and app state. If only the server talks (live scores, order status, notifications while in the app), **SSE** is simplest: one HTTP response streamed as events, works through proxies, can resume with `Last-Event-ID`. If both sides talk frequently with low latency (chat typing indicators, live location, collaboration), a **WebSocket**. If updates are rare, **polling** with a long interval or simply refreshing on resume. If the app may not be running, **FCM data messages**, because no socket survives in the background.

The production pattern combines them: a socket or SSE while the app is in the foreground, FCM to wake or notify in the background, and a delta sync after every reconnect because sockets lose messages during gaps. WebSockets also need heartbeats (OkHttp `pingInterval`), reconnection with jittered backoff and message IDs for deduplication.

### Q14. How would you use gRPC in an Android app, and what are the pitfalls?

Define services in `.proto` files, generate protobuf-lite messages and Kotlin coroutine stubs (grpc-kotlin, or Square's Wire), and use the `grpc-okhttp` transport, which is the recommended transport for Android. Unary calls are `suspend` functions, server streams are `Flow`s. Benefits: compact binary payloads, a strict contract with generated code on both sides, and native streaming.

Pitfalls: HTTP/2 must work end to end (some corporate proxies and older load balancers break it), there is no HTTP cache, debugging binary traffic needs tooling, channels are long-lived and must be shut down and reconnected on network changes (grpc-android's `AndroidChannelBuilder` helps), and protobuf evolution has rules: never reuse a field number, treat missing fields as defaults, and handle unknown enum values. Web clients cannot call gRPC directly, so a shared backend often adds gRPC-Web or the Connect protocol.

### Q15. A screen shows stale data after the user edits it on another screen. How do you design to avoid this?

By having one source of truth that every screen observes. Reads come from a `Flow` on Room (or an in-memory `StateFlow` in a repository singleton); writes go through the repository, which updates the source of truth, and every observer re-emits. Screens never cache their own copy beyond their UI state.

Typical root causes when it fails: each ViewModel calls the API and holds the result, two repository instances (missing singleton scope in DI), an HTTP cache serving a stale `GET` after a `PUT` (the response for the old URL was cacheable), or a GraphQL query whose selection lacks the `id` so the normalised cache cannot link records.

### Q16. How do you prevent a burst of identical requests, for example ten list items each loading the same user?

Request coalescing in the repository: keep a map of in-flight `Deferred`s keyed by request identity, guarded by a `Mutex`. The first caller starts the request in an application-scoped coroutine and stores the `Deferred`; later callers await the same one; the entry is removed on completion. Combined with a short TTL cache, ten items produce one request.

The request runs in an application scope so that one caller being cancelled (its list item scrolled away) does not cancel the shared work; each caller's `await` is still cancellable. For lists, an even better fix is a batch endpoint (`GET /users?ids=...`) or including the needed user fields in the list response, which is a contract conversation with the backend.

### Q17. How would you design the API layer for a checkout flow where double charges are unacceptable?

Writes for payment go through an online-only path (the user must see the result) but with full idempotency:

1. When the user confirms, create a pending operation in Room with a fresh idempotency key and the exact request body, before any network call.
2. Send `POST /orders` with `Idempotency-Key`. Retry only on connectivity errors, 408, 429 and 5xx, with jittered backoff and a short cap, always with the same key.
3. On an ambiguous failure the UI shows "confirming your order" rather than "failed", and the app can query `GET /orders?idempotencyKey=...` or retry with the same key to get the definitive outcome.
4. On success, store the order, delete the pending row, and only then show the confirmation.
5. On a definitive 4xx (card declined), delete the pending row and show the error; a new attempt is a new intent with a new key.

> [!SENIOR]
> The senior points are that the key is persisted (process death between tap and response is a real case), that the UI distinguishes "failed" from "unknown", that the server contract (key TTL, same-key-different-body rejection, a lookup endpoint) is agreed with backend before the client is built, and that this flow gets dedicated monitoring: duplicate-key hits and ambiguous outcomes are metrics, not just logs.

### Q18. How would you design networking for a large team with many feature modules?

A **core network module** owns the single `OkHttpClient` (or Ktor client), the `Json` configuration, interceptors for auth, request IDs, user agent and logging, the error model and the retry helper. It exposes factories, not endpoints. Each **feature data module** declares its own Retrofit service interfaces or Ktor API classes and DTOs, and its repository; features never import another feature's DTOs. Shared domain types live in core model modules.

Conventions enforced by the platform team: one HTTP client instance through DI (no ad-hoc `OkHttpClient.Builder()` in features, enforced with a lint rule), standard timeouts with per-endpoint overrides via tags, a single retry owner, error mapping through the shared helper, and contract tests per feature against recorded fixtures. API versioning and deprecation are coordinated through a backend contract (OpenAPI or a GraphQL schema) checked in CI, so a breaking backend change fails a build rather than a release.

## Problem solving

### Problem 1: Design the error model for a "send money" screen

The screen sends money to a contact. Product requirements: if the user is offline, say so and keep the form; if the balance is insufficient, show the server's message and highlight the amount field; if the recipient cannot receive money, show a specific message; if the result is unknown (timeout), never let the user send again blindly. Design the types from data source to UI state, and show the ViewModel mapping.

#### Solution

```kotlin
// Domain errors: what the feature cares about, not HTTP.
sealed interface TransferError {
    data object Offline : TransferError
    data class InsufficientFunds(val serverMessage: String?) : TransferError
    data object RecipientUnavailable : TransferError
    data object OutcomeUnknown : TransferError          // the server may have processed it
    data class Unexpected(val code: String) : TransferError
}

data class TransferReceipt(val transferId: String)

// Repository maps transport failures to domain errors.
// serverMessage is read from the error body, next to errorCode.
fun NetworkFailure.toTransferError(requestWasSent: Boolean, serverMessage: String?): TransferError = when (this) {
    is NetworkFailure.Connectivity ->
        if (requestWasSent) TransferError.OutcomeUnknown else TransferError.Offline
    is NetworkFailure.Http -> when {
        errorCode == "insufficient_funds" -> TransferError.InsufficientFunds(serverMessage)
        errorCode == "recipient_unavailable" -> TransferError.RecipientUnavailable
        code == 408 || code >= 500 -> TransferError.OutcomeUnknown      // a 504 may hide a completed transfer
        else -> TransferError.Unexpected("http_$code")
    }
    is NetworkFailure.Contract -> TransferError.OutcomeUnknown          // 2xx we could not read: it probably went through
}

// UI state: everything the screen renders.
data class TransferUiState(
    val amount: String = "",
    val isSubmitting: Boolean = false,
    val amountError: String? = null,
    val banner: Banner? = null,
    val canSubmit: Boolean = true,
)

sealed interface Banner {
    data object Offline : Banner
    data class Error(val message: String) : Banner
    data object CheckingStatus : Banner
}

fun TransferUiState.withError(error: TransferError): TransferUiState = when (error) {
    TransferError.Offline -> copy(isSubmitting = false, banner = Banner.Offline)
    is TransferError.InsufficientFunds -> copy(
        isSubmitting = false,
        amountError = error.serverMessage ?: "Not enough balance",
    )
    TransferError.RecipientUnavailable -> copy(
        isSubmitting = false,
        banner = Banner.Error("This contact can't receive money right now"),
    )
    TransferError.OutcomeUnknown -> copy(
        isSubmitting = false,
        banner = Banner.CheckingStatus,
        canSubmit = false,                 // block resubmission until the status is known
    )
    is TransferError.Unexpected -> copy(isSubmitting = false, banner = Banner.Error("Something went wrong"))
}
```

How "request was sent" is known: a connect failure or DNS failure happens before the body is sent (`ConnectException`, `UnknownHostException`), while a read timeout or reset after writing the body is ambiguous. In practice it is safer to treat any failure after the connection was established as unknown, and the same goes for 5xx answers and for a success response the app cannot parse. The `OutcomeUnknown` path triggers a status check using the persisted idempotency key (retry with the same key, or a lookup endpoint), and the button stays disabled until it resolves. The exhaustive `when` means a new `TransferError` variant fails compilation until the UI decides how to show it. Cost: a few small types per feature, which is the point: the decisions are written down.

### Problem 2: Cache with stale-while-revalidate semantics

Implement a repository function `observeConfig(): Flow<Config>` that emits the cached config immediately if one exists (even if old), then refreshes from the network if the cache is older than 10 minutes, emitting the new value when it arrives. Network failures must not end the flow if a cached value was emitted. Concurrent collectors must not trigger duplicate refreshes.

#### Solution

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlin.time.Duration.Companion.minutes

data class Config(val flags: Map<String, Boolean>)
data class StoredConfig(val config: Config, val fetchedAtEpochMs: Long, val etag: String?)

interface ConfigStore {                         // DataStore or Room in practice
    fun observe(): Flow<StoredConfig?>
    suspend fun save(value: StoredConfig)
}

sealed interface ConfigFetch {
    data class Updated(val config: Config, val etag: String?) : ConfigFetch
    data object NotModified : ConfigFetch
}

interface ConfigApi { suspend fun fetch(etag: String?): DataResult<ConfigFetch, NetworkFailure> }

class ConfigRepository(
    private val store: ConfigStore,
    private val api: ConfigApi,
    private val appScope: CoroutineScope,       // the refresh outlives a collector that leaves
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val refreshMutex = Mutex()
    private val maxAgeMs = 10.minutes.inWholeMilliseconds

    fun observeConfig(): Flow<Config> = flow {
        // Do not block the cached emission: refresh on the side, the store's Flow is the output.
        appScope.launch { refreshIfStale() }
        emitAll(store.observe().filterNotNull().map { it.config }.distinctUntilChanged())
    }

    private suspend fun refreshIfStale() {
        // Someone is already refreshing: the result reaches every collector through the store.
        if (!refreshMutex.tryLock()) return
        try {
            // Check inside the lock: another collector may have just refreshed.
            val latest = store.observe().first()
            if (latest != null && now() - latest.fetchedAtEpochMs <= maxAgeMs) return
            when (val result = api.fetch(latest?.etag)) {
                is DataResult.Success -> when (val fetch = result.value) {
                    is ConfigFetch.Updated -> store.save(StoredConfig(fetch.config, now(), fetch.etag))
                    ConfigFetch.NotModified -> latest?.let { store.save(it.copy(fetchedAtEpochMs = now())) }
                }
                is DataResult.Failure -> Unit   // keep serving the cached value; log the failure
            }
        } finally {
            refreshMutex.unlock()
        }
    }
}
```

The stale value is emitted at once, because the refresh runs beside the flow instead of before it; the new value arrives through the store when the refresh saves it. That is stale-while-revalidate. Awaiting the refresh first would delay the cached emission by one request. `tryLock` plus the age check inside it turns concurrent refresh attempts into one network call. Failures never terminate the flow because they are values, not exceptions; with nothing cached and no network the flow stays silent until a later refresh succeeds, so the screen needs its own loading or offline state. A 304 only bumps the timestamp, and `distinctUntilChanged` on the config hides that from observers.

### Problem 3: Duplicated posts in an offset-paginated feed

Your feed shows posts from `GET /posts?page=N` (offset based, 20 per page). Users report duplicated posts while scrolling during busy hours. The backend can add one parameter. What do you ask for, and how do you make the client robust in the meantime?

#### Solution

Root cause: new posts are inserted at the top between page requests, so every later page shifts down. Page 2 starts with posts the user already saw at the end of page 1.

Ask for a **cursor**: the response includes `nextCursor`, an opaque token encoding the sort key of the last returned item (for example `(created_at, id)`), and the next request passes `?after=<cursor>`. The server queries `WHERE (created_at, id) < (:ts, :id) ORDER BY created_at DESC, id DESC LIMIT 20`, which is stable under inserts and efficient with an index.

Client mitigation until then:

```kotlin
// Deduplicate while appending pages; keeps first occurrence order.
fun <T, K> List<T>.appendDistinct(next: List<T>, key: (T) -> K): List<T> {
    val seen = HashSet<K>(size + next.size)
    forEach { seen.add(key(it)) }
    return this + next.filter { seen.add(key(it)) }
}
```

With Paging 3 and a `RemoteMediator`, deduplication happens naturally if posts are written to Room with the post ID as primary key (`OnConflictStrategy.REPLACE`) and the UI reads from Room ordered by `created_at`: a duplicate on the wire is an upsert of the same row. The cost of client-only dedup is that items can still be **skipped** when deletions shift pages the other way, which only the cursor contract fixes. That is the argument to bring to the backend team.

## Recap

- The data layer is remote and local data sources behind repositories; repositories are the only entry point and no transport type crosses them.
- Keep DTOs, entities and domain models separate; mappers validate, normalise and default unknown values so the UI receives trustworthy data.
- Model failures by category (connectivity, server, client, auth, contract) and map them to typed domain errors; never treat `CancellationException` as a failure, which rules out bare `runCatching`.
- Retry only idempotent requests on retryable failures, with capped exponential backoff, full jitter, `Retry-After`, and exactly one retry layer.
- Make writes retryable with an idempotency key generated once per user intent and persisted before the first attempt.
- The HTTP cache follows server headers and suits public, URL-shaped data; Room is the app cache and source of truth; ETags give cheap revalidation in both. `no-cache` revalidates, `no-store` forbids storage; clear personal caches on sign-out.
- Ask the backend for cursor pagination with stable ordering for anything that changes while scrolling, and deduplicate by ID on the client.
- GraphQL (Apollo Kotlin, normalised cache, errors in the body), gRPC (protobuf, HTTP/2, coroutine stubs) and realtime channels (SSE, WebSockets, FCM) are tools with clear trade-offs; sockets are for the foreground, FCM for the background, with a resync on reconnect.
- Observe connectivity with a default network callback for UX and resuming work, never as a gate before requests.
