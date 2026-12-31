---
title: Retrofit & OkHttp
summary: "How Retrofit turns an annotated interface into HTTP calls with dynamic proxies, converters, call adapters and suspend support, and how OkHttp executes them: the interceptor chain, application vs network interceptors, dispatcher, connection pool, HTTP/2, caching and timeouts, plus token refresh with an Authenticator, pinning, logging, multipart and retries."
level: advanced
tags: [android, kotlin, networking, retrofit, okhttp, interceptors, http, coroutines]
checked: 2026-12-23
---

## Overview

Every morning the app asks the same customers to sign in again. The auth server's log shows why:

```text
08:02:11.210  POST /auth/refresh  token=A  200  issued B
08:02:11.214  POST /auth/refresh  token=A  401  A was already used
08:02:11.214  session revoked
```

The home screen sends four requests. The access token expired overnight, so all four get a 401, and each one starts its own refresh. This server accepts a refresh token once and treats a second use as theft. Four correct requests signed the user out. Something in the client has to let one call refresh and make the others wait for its result.

Retrofit and OkHttp are the default HTTP stack on Android. **OkHttp** is the HTTP client: it owns sockets, TLS, HTTP/1.1 and HTTP/2, connection pooling, caching, redirects, retries on connection failure and the **interceptor chain**. **Retrofit** sits on top: you declare an annotated interface, and Retrofit generates an implementation at runtime that builds OkHttp `Request`s, converts bodies (kotlinx.serialization, Moshi, Gson) and adapts the result to the return type you declared (a `suspend` function, `Call<T>`, `Response<T>`, RxJava types or your own).

Senior questions go under the hood: how an interface becomes an implementation, why application and network interceptors see different things, what limits concurrency (the dispatcher's 64 and 5), and what happens to a request when its coroutine is cancelled.

Current versions, December 2026: Retrofit **3.0** (May 2025) moved from OkHttp 3.14 to 4.12, so it brings a transitive Kotlin dependency; its API is the same as 2.x. OkHttp **5** has been stable since July 2025 (separate JVM and Android artifacts, `mockwebserver3`, Happy Eyeballs, a Kotlin `Request` constructor, and later the `QUERY` method, Zstandard and `Request.toCurl()`). Many apps declare OkHttp 5 next to Retrofit 3; check its changelog for APIs you rely on.

Neighbouring topics: Ktor Client & kotlinx.serialization, API Layer Design, Errors & Caching, and Android Security for pinning.

## How it works under the hood

### The layers of one request

```mermaid
flowchart TD
  A["suspend fun getUser id"] --> B["Retrofit dynamic proxy: InvocationHandler"]
  B --> C["ServiceMethod cache: parsed annotations"]
  C --> D["RequestFactory: build okhttp3.Request"]
  C --> E["Converter: body to RequestBody"]
  D --> F["OkHttpCall wraps okhttp3.Call"]
  F --> G["CallAdapter or suspend await: Call, Rx, custom"]
  G --> H["OkHttp Dispatcher: async queue, 64 total, 5 per host"]
  H --> I["Interceptor chain"]
  I --> J["Connection pool, TLS, HTTP/1.1 or HTTP/2"]
  J --> K["Response"]
  K --> L["Converter: ResponseBody to User"]
  L --> M["Continuation resumed on caller dispatcher"]
```

### Retrofit: from interface to implementation

`retrofit.create(UserApi::class.java)` returns a **`java.lang.reflect.Proxy`**: a class generated at runtime that implements your interface and forwards every call to an `InvocationHandler`. On each call, the handler:

1. Short-circuits `Object` methods (`equals`, `toString`) and default interface methods.
2. Looks up a **`ServiceMethod`** for the `Method` in a cache (`ConcurrentHashMap`). The first call parses the annotations through reflection: HTTP method and relative URL, parameter annotations, whether it is a `suspend` function, the return type. Parsing is cached, so it costs once per method. `Retrofit.Builder().validateEagerly(true)` parses every method at `create()` time, which is useful in debug builds to catch annotation mistakes at startup.
3. The `ServiceMethod` (an `HttpServiceMethod`) holds three things chosen at parse time: a **`RequestFactory`** that builds an `okhttp3.Request` from the arguments, a **response `Converter`** for the body type, and a **`CallAdapter`** for the return type.
4. It wraps a new `OkHttpCall` and hands it to the call adapter, whose result is returned to you.

Because the interface methods are found by reflection, R8 must keep them and their generic signatures. Retrofit ships consumer keep rules, and the unreleased section of its changelog after 3.0 lists an optional `RetrofitService` marker interface to make keeping service interfaces explicit; the R8 topic owns the details.

### Converters and call adapters

Both are found by asking each registered factory **in order** whether it can handle a type; the first non-null answer wins.

| Factory kind | Question it answers | Examples |
| --- | --- | --- |
| `Converter.Factory` | How do I turn `T` into a `RequestBody`, or a `ResponseBody` into `T`, or a parameter into a `String`? | kotlinx.serialization (`converter-kotlinx-serialization`, first party since 2.10), Moshi, Gson, scalars, protobuf |
| `CallAdapter.Factory` | How do I turn a `Call<R>` into the declared return type? | Built-in default (`Call<T>`), suspend support, RxJava 3, custom `Result` or `Either` adapters |

Order matters for converters: a JSON converter claims every type, so a `ScalarsConverterFactory` registered **after** it never sees `String` bodies. Register specific converters first.

Built in: `ResponseBody`, `RequestBody`, `Unit` (2.10+) and `Void` need no converter, and `Optional` support is available.

### How `suspend` functions work in Retrofit

Retrofit detects a suspend function because the compiled method has a trailing `Continuation` parameter. It then wraps the `Call` and calls an extension like `Call<T>.await()`, which is built on `suspendCancellableCoroutine`:

- It calls `call.enqueue(callback)`, so the request runs on **OkHttp's dispatcher threads**, not on the calling thread.
- `onResponse` with a 2xx resumes with the converted body; a non-2xx resumes with `HttpException`; `onFailure` resumes with the `IOException`.
- `invokeOnCancellation { call.cancel() }` cancels the HTTP call when the coroutine is cancelled, which closes the stream and makes the network thread fail fast.

So a Retrofit suspend call is **main-safe**: you can call it from `viewModelScope.launch` on `Dispatchers.Main` without `withContext(Dispatchers.IO)`. Body conversion also happens on the OkHttp thread. The continuation resumes on the caller's dispatcher.

| Declared return type | 2xx | Non-2xx | Network failure |
| --- | --- | --- | --- |
| `suspend fun get(): User` | `User` (a `null` body throws) | Throws `HttpException` | Throws `IOException` |
| `suspend fun get(): Response<User>` | `Response` with body | `Response` with `errorBody()`, no throw | Throws `IOException` |
| `suspend fun delete(): Unit` (2.10+) | `Unit`, body discarded | Throws `HttpException` | Throws `IOException` |
| `fun get(): Call<User>` | You call `execute()` or `enqueue()` | In `Response` | In `onFailure` or thrown |

A `suspend fun` returning `Call<User>` is rejected eagerly since 2.10: the two models do not mix.

### OkHttp: Call, Dispatcher and threads

`OkHttpClient.newCall(request)` creates a `RealCall`. `execute()` runs the chain on the calling thread (blocking). `enqueue(callback)` hands it to the **`Dispatcher`**, which runs async calls on an internal executor with two limits:

| Setting | Default | Effect |
| --- | --- | --- |
| `maxRequests` | 64 | Async calls running at once; the rest wait in `readyAsyncCalls` |
| `maxRequestsPerHost` | 5 | Async calls per host at once; others for that host wait |
| Executor | Cached thread pool | One thread per running async call |

Synchronous `execute()` calls are **not** limited by these numbers; they are only tracked. This difference is the root of a classic deadlock in token refresh, explained below.

The per-host limit surprises people with HTTP/2: even though one HTTP/2 connection can multiplex many streams, the dispatcher still allows only five concurrent async calls per host by default. An app that fires 30 image or API requests at one host sees them queue in the dispatcher, not in the network. Raise `maxRequestsPerHost` deliberately if the server can take it.

### The interceptor chain

Every call, sync or async, runs through `RealInterceptorChain`, a list of `Interceptor`s where each one calls `chain.proceed(request)` to invoke the next and receives the response on the way back:

```mermaid
sequenceDiagram
  participant App as App interceptors
  participant Retry as RetryAndFollowUp
  participant Bridge as Bridge
  participant Cache as Cache
  participant Connect as Connect
  participant Net as Network interceptors
  participant Server as CallServer
  App->>Retry: proceed once per call
  Retry->>Bridge: may loop for redirects, auth, retries
  Bridge->>Cache: adds Host, Accept-Encoding gzip, cookies
  Cache->>Connect: if not served from cache
  Connect->>Net: connection acquired
  Net->>Server: proceed
  Server-->>Net: response from the wire
  Net-->>Connect: may inspect connection and headers
  Connect-->>Cache: store if cacheable
  Cache-->>Bridge: unzips gzip, saves cookies
  Bridge-->>Retry: follow-up decision
  Retry-->>App: final response
```

1. **Application interceptors** (`addInterceptor`), in the order added.
2. **`RetryAndFollowUpInterceptor`**: retries recoverable connection failures (if `retryOnConnectionFailure` is true, the default) and follows redirects and authentication challenges (calling your `Authenticator` on 401), up to 20 follow-ups.
3. **`BridgeInterceptor`**: turns the user request into a network request: `Host`, `Content-Length`, `User-Agent`, cookies from the `CookieJar`, and transparent gzip (adds `Accept-Encoding: gzip` and decompresses the response if it added it).
4. **`CacheInterceptor`**: serves from the HTTP cache, or makes a conditional request, and stores cacheable responses.
5. **`ConnectInterceptor`**: finds or creates a connection (pool, DNS, Happy Eyeballs in OkHttp 5, TLS handshake, ALPN for HTTP/2).
6. **Network interceptors** (`addNetworkInterceptor`), in the order added.
7. **`CallServerInterceptor`**: writes the request and reads the response on the connection.

### Application vs network interceptors

| | Application interceptor | Network interceptor |
| --- | --- | --- |
| Invoked | Once per call | Once per network request, so again for each redirect and retry |
| Cache hit | Invoked | Not invoked |
| Sees | The request as the app built it | The request as sent: `Host`, gzip, cookies, final URL after redirects |
| Can short-circuit (return without `proceed`) | Yes (mock responses, offline cache rules) | No, it must call `proceed` exactly once |
| Has `chain.connection()` | `null` | The connection (route, protocol, TLS handshake) |
| Typical use | Auth headers, logging the logical call, headers common to all requests, retries, fake responses in debug | Logging what goes on the wire, rewriting cache headers from a server that sends bad ones, metrics per network attempt |

Rule of thumb: put almost everything in application interceptors. Use a network interceptor only when you need to see or alter what actually goes over the network.

### Connections, the pool and HTTP/2

OkHttp keeps a `ConnectionPool` of idle connections for reuse, by default **5 idle connections kept for 5 minutes**. Reuse avoids DNS, TCP and TLS handshakes, which on a mobile network can be several round trips. With HTTP/2 (negotiated through ALPN during TLS), one connection carries many concurrent streams, so an app talking to one API host typically uses a single connection.

Two practical consequences:

- **Share one `OkHttpClient`** across the app. Each client created with `OkHttpClient()` has its own pool and dispatcher, which throws away connection reuse and multiplies threads. To customise per feature, derive with `client.newBuilder()`: the derived client shares the pool and dispatcher.
- Connections are tied to the network: when the device switches from Wi-Fi to mobile data, pooled connections may be dead, the first call fails with an `IOException`, and `retryOnConnectionFailure` usually recovers transparently.

### Timeouts

| Timeout | Default | Covers |
| --- | --- | --- |
| `connectTimeout` | 10 s | TCP connect only (the TLS handshake is bounded by `readTimeout`) |
| `readTimeout` | 10 s | Maximum wait for each read from the socket, TLS handshake included (not the total) |
| `writeTimeout` | 10 s | Maximum time between two writes of the request body |
| `callTimeout` | 0 (none) | The entire call: DNS, connect, redirects, retries, body |
| `pingInterval` | 0 (off) | HTTP/2 and WebSocket keep-alive pings |

`readTimeout` is per read, so a server that trickles one byte every 9 seconds never times out. If you need "this request must finish in 15 seconds", set `callTimeout` (or wrap the suspend call in `withTimeout`, which cancels the coroutine and therefore the call). Uploads and downloads of large files need longer read and write timeouts, typically on a derived client used only for those endpoints.

### HTTP caching

With `Cache(directory, maxSize)` installed, `CacheInterceptor` implements standard HTTP caching semantics (RFC 7234, now RFC 9111): it stores cacheable `GET` responses, serves them while fresh (`Cache-Control: max-age`), and revalidates stale ones with `If-None-Match` (ETag) or `If-Modified-Since`, turning a `304 Not Modified` into the cached body without downloading it again. The client controls it per request with `CacheControl` (`FORCE_CACHE` for offline, `FORCE_NETWORK`, `max-stale`).

It only works if the server sends good headers. When it does not, a network interceptor can rewrite `Cache-Control` on responses, and an application interceptor can add `max-stale` when offline. For anything structured that the app queries (lists, details shown offline), Room is the better cache; the HTTP cache shines for static or read-mostly resources. API Layer Design owns that comparison.

### Authentication: interceptor plus Authenticator

Two complementary hooks:

- An **application interceptor** adds `Authorization: Bearer <token>` to every request. It can also refresh **proactively** when the stored token is known to be expired.
- An **`Authenticator`** is called by `RetryAndFollowUpInterceptor` when a response is **401**. It returns a new request (with a fresh token) to retry, or `null` to give up and deliver the 401. (A `proxyAuthenticator` handles 407.)

The hard part is concurrency. When a token expires, many in-flight calls get 401 at once, and each calls `authenticate` on its own OkHttp thread:

```mermaid
sequenceDiagram
  participant C1 as Call A
  participant C2 as Call B
  participant Auth as Authenticator
  participant Store as TokenStore
  participant API as Auth server
  C1->>Auth: 401 with token v1
  C2->>Auth: 401 with token v1
  Auth->>Auth: A enters lock, B waits
  Auth->>Store: current token is v1, same as A used
  Auth->>API: refresh with refresh token, synchronous call
  API-->>Auth: token v2
  Auth->>Store: save v2
  Auth-->>C1: retry with v2
  Auth->>Store: B enters lock, current token is v2, differs from v1
  Auth-->>C2: retry with v2, no second refresh
```

The rules: serialise refreshes with a lock; inside the lock, compare the token the failed request used with the current one, and if they differ someone already refreshed, so just retry with the current token; perform the refresh **synchronously** with a client that does not have this authenticator (or a request marked to skip it); give up after a retry with a fresh token still gets 401 (count the 401s in the `priorResponse` chain); and when the refresh token itself is rejected, clear the session and route the user to sign in. A refresh that fails because of a timeout, no network or a 5xx is not a rejection: the call fails, the user stays signed in.

The deadlock to mention: `authenticate` runs on an OkHttp dispatcher thread that is still counted as a running call for its host. If five calls to `api.example.com` are blocked inside `authenticate`, and the refresh is made with `enqueue` (for example a Retrofit suspend call wrapped in `runBlocking`) to the same host on the same client, the refresh waits for a per-host slot that never frees. A synchronous `execute()` is not limited by the dispatcher, which is one more reason to refresh with a blocking call on a separate client.

### Retries

OkHttp's own retry (`retryOnConnectionFailure`) covers connection-level failures: a stale pooled connection, an unreachable route with alternatives, some TLS failures. It does **not** retry read timeouts or HTTP errors such as 500 (the narrow exceptions are one repeat of a 408, and of a 503 that carries `Retry-After: 0`). It does not look at the method: a `POST` sent on a pooled connection that dies before a response arrives is sent again, unless its body is one-shot. Since the first copy may already have reached the server, a `POST` is only safe if the server is idempotent (an `Idempotency-Key` header), or with `retryOnConnectionFailure(false)` on the client that sends it.

Application-level retries (backoff on 503 and 429, honour `Retry-After`) belong either in an application interceptor for a narrow, idempotent set of requests, or better in the repository with coroutines (`retry` with `delay`), where cancellation and backoff are natural and the decision is visible in code. Background retries belong to WorkManager.

### Certificate pinning (brief)

`CertificatePinner` makes OkHttp reject TLS connections whose certificate chain does not include one of the given **SPKI SHA-256 hashes** for a host. It defends against a compromised or mis-issued CA, at the operational cost of bricking networking if certificates rotate without the app knowing. By default don't pin: Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. If a rule demands it, pin public keys you control plus at least one backup, with an expiry and a way to turn it off. The platform alternative is a `<pin-set>` with an expiration in the network security config. On Android 17, Certificate Transparency checks are on by default for apps targeting API 37. Android Security owns the full discussion.

### Logging and observability

`HttpLoggingInterceptor` (`logging-interceptor` artifact) logs at `NONE`, `BASIC`, `HEADERS` or `BODY`. Use `BODY` only in debug builds: it buffers bodies in memory, breaks streaming, and leaks personal data and tokens into logcat. Call `redactHeader("Authorization")` and `redactHeader("Cookie")` regardless.

For production metrics, an **`EventListener`** receives callbacks for each phase of a call (`callStart`, `dnsStart`/`dnsEnd`, `connectStart`, `secureConnectStart`, `requestHeadersStart`, `responseHeadersEnd`, `callEnd`, `callFailed`, and cache hits and misses). It is the right place to measure DNS and TLS cost, connection reuse and time to first byte, and to sample them into analytics.

### Multipart and streaming

`@Multipart` with `@Part` parameters builds a `multipart/form-data` body; files go as `MultipartBody.Part.createFormData(name, filename, requestBody)` with `file.asRequestBody(mediaType)`, which streams the file from disk instead of loading it into memory. Upload progress needs a custom `RequestBody` that wraps the sink and counts bytes. For downloads, `@Streaming` with a `ResponseBody` return type stops Retrofit from buffering the whole body, so you can copy `body.source()` to a file in chunks and report progress. Large or long transfers belong in a worker (WorkManager & Background Work).

## Code examples

### Dependencies and one shared client

```toml
[versions]
retrofit = "3.0.0"
okhttp = "5.5.1"
kotlinx-serialization = "1.13.0"

[libraries]
retrofit = { module = "com.squareup.retrofit2:retrofit", version.ref = "retrofit" }
retrofit-kotlinx-serialization = { module = "com.squareup.retrofit2:converter-kotlinx-serialization", version.ref = "retrofit" }
okhttp-bom = { module = "com.squareup.okhttp3:okhttp-bom", version.ref = "okhttp" }
okhttp = { module = "com.squareup.okhttp3:okhttp" }
okhttp-logging = { module = "com.squareup.okhttp3:logging-interceptor" }
okhttp-mockwebserver3 = { module = "com.squareup.okhttp3:mockwebserver3" }
kotlinx-serialization-json = { module = "org.jetbrains.kotlinx:kotlinx-serialization-json", version.ref = "kotlinx-serialization" }
```

Versions here are examples; take current ones from each project's releases. The OkHttp BOM keeps `okhttp`, `logging-interceptor` and `mockwebserver3` aligned.

```kotlin
@Module
@InstallIn(SingletonComponent::class)
object NetworkModule {

    @Provides @Singleton
    fun json(): Json = Json {
        ignoreUnknownKeys = true      // the server may add fields; do not crash old app versions
        explicitNulls = false
    }

    @Provides @Singleton
    fun okHttp(
        @ApplicationContext context: Context,
        auth: AuthInterceptor,
        authenticator: TokenAuthenticator,
    ): OkHttpClient = OkHttpClient.Builder()
        .cache(Cache(File(context.cacheDir, "http"), 50L * 1024 * 1024))
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)                 // hard ceiling for a whole call
        .addInterceptor(UserAgentInterceptor(BuildConfig.VERSION_NAME))
        .addInterceptor(auth)                              // application: once per call
        .authenticator(authenticator)                      // reactive refresh on 401
        .apply {
            if (BuildConfig.DEBUG) {
                addInterceptor(HttpLoggingInterceptor().apply {
                    level = HttpLoggingInterceptor.Level.BODY
                    redactHeader("Authorization")
                    redactHeader("Cookie")
                })
            }
        }
        .build()

    @Provides @Singleton
    fun retrofit(client: OkHttpClient, json: Json): Retrofit = Retrofit.Builder()
        .baseUrl("https://api.example.com/v1/")            // must end with a slash
        .client(client)
        .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
        .validateEagerly(BuildConfig.DEBUG)                // catch annotation errors at startup in debug
        .build()

    @Provides @Singleton
    fun userApi(retrofit: Retrofit): UserApi = retrofit.create()

    // Uploads need longer timeouts: derive, so the pool and dispatcher are shared.
    @Provides @Singleton @UploadClient
    fun uploadClient(base: OkHttpClient): OkHttpClient = base.newBuilder()
        .writeTimeout(2, TimeUnit.MINUTES)
        .callTimeout(0, TimeUnit.SECONDS)
        .build()
}
```

The logging interceptor is added **last** among application interceptors so it logs the request after the auth header was added (redacted). Adding it as a network interceptor instead would log what went on the wire, including redirects and the gzip header.

### A service interface that shows the annotation surface

```kotlin
interface UserApi {
    @GET("users/{id}")
    suspend fun user(@Path("id") id: String): UserDto                    // 2xx body or throws

    @GET("users")
    suspend fun search(
        @Query("q") query: String,
        @Query("limit") limit: Int = 20,
        @Query("after") cursor: String? = null,                          // null query params are omitted
    ): Response<PageDto<UserDto>>                                         // inspect headers and error bodies

    @POST("users/{id}/follow")
    suspend fun follow(
        @Path("id") id: String,
        @Header("Idempotency-Key") key: String,                           // makes retries safe server-side
    ): Unit                                                               // 2.10+: body ignored

    @PATCH("users/me")
    suspend fun updateProfile(@Body patch: ProfilePatchDto): UserDto

    @Multipart
    @POST("users/me/avatar")
    suspend fun uploadAvatar(
        @Part("caption") caption: RequestBody,
        @Part avatar: MultipartBody.Part,
    ): UserDto

    @Headers("$NO_AUTH_HEADER: 1")                                      // the URL may point to another host: no token
    @Streaming
    @GET
    suspend fun download(@Url absoluteUrl: String): ResponseBody          // not buffered in memory

    @GET("users/{id}")
    suspend fun userWithTag(@Path("id") id: String, @Tag trace: TraceTag): UserDto // visible to interceptors
}

@Serializable data class UserDto(val id: String, val name: String, val avatarUrl: String? = null)
@Serializable data class PageDto<T>(val items: List<T>, val nextCursor: String? = null)
@Serializable data class ProfilePatchDto(val name: String? = null, val bio: String? = null)
```

Paths are resolved against the base URL like links in HTML: `"users"` appends to `/v1/`, while `"/users"` would replace the path and drop `/v1`. An absolute `@Url` argument overrides the base URL entirely, so make sure your auth interceptor does not send the token to that host.

### Auth interceptor and a concurrency-safe Authenticator

```kotlin
/** In-memory copy of the tokens, persisted to DataStore asynchronously. Readable from any thread. */
@Singleton
class TokenStore @Inject constructor(private val persisted: TokenDataStore) {
    @Volatile var tokens: Tokens? = null
        private set

    fun update(new: Tokens?) {
        tokens = new
        persisted.saveAsync(new)
    }
}

class AuthInterceptor @Inject constructor(private val store: TokenStore) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (request.header(NO_AUTH_HEADER) != null) {
            return chain.proceed(request.newBuilder().removeHeader(NO_AUTH_HEADER).build())
        }
        val token = store.tokens?.access ?: return chain.proceed(request)
        return chain.proceed(request.newBuilder().header("Authorization", "Bearer $token").build())
    }
}

class TokenAuthenticator @Inject constructor(
    private val store: TokenStore,
    private val authApi: AuthApi,          // built on a separate OkHttpClient WITHOUT this authenticator
    private val session: SessionManager,
) : Authenticator {

    private val lock = Any()

    override fun authenticate(route: Route?, response: Response): Request? {
        // Already retried with a fresh token and still 401: give up, deliver the 401.
        if (response.responseCount() >= 2) return null

        // No token on the failed request: it opted out, or OkHttp dropped the header on a redirect to another host.
        val usedToken = response.request.header("Authorization")?.removePrefix("Bearer ") ?: return null

        synchronized(lock) {
            val current = store.tokens
            // Another thread refreshed while this request was in flight: just retry with the new token.
            if (current != null && current.access != usedToken) {
                return response.request.withBearer(current.access)
            }

            val refreshToken = current?.refresh ?: return null       // another call already ended the session

            // Synchronous call on another client: not limited by the main client's dispatcher.
            // Offline or timeout is not a rejected session: fail this call as an IOException, stay signed in.
            val result = runCatching { authApi.refresh(refreshToken).execute() }
                .getOrElse { throw IOException("token refresh failed", it) }
            return when {
                result.isSuccessful && result.body() != null -> {
                    val body = result.body()!!
                    store.update(Tokens(body.accessToken, body.refreshToken))
                    response.request.withBearer(body.accessToken)
                }
                result.code() == 400 || result.code() == 401 -> {    // refresh token revoked or expired
                    store.update(null)
                    session.expire()                                 // emits to UI: go to sign-in
                    null
                }
                else -> throw IOException("token refresh failed: HTTP ${result.code()}")   // 5xx, 429: stay signed in
            }
        }
    }

    private fun Request.withBearer(token: String) =
        newBuilder().header("Authorization", "Bearer $token").build()

    private fun Response.responseCount(): Int =             // only 401s: redirects are in the chain too
        generateSequence(this) { it.priorResponse }.count { it.code == 401 }
}

interface AuthApi {
    @FormUrlEncoded
    @POST("oauth/token")
    fun refresh(
        @Field("refresh_token") refreshToken: String,
        @Field("grant_type") grantType: String = "refresh_token",
    ): Call<TokenResponse>   // Call, not suspend: executed synchronously inside authenticate()
}

const val NO_AUTH_HEADER = "X-No-Auth"
```

What makes this safe: one lock, a "did someone else already refresh" check by comparing tokens, a synchronous refresh on a separate client (no recursion into this authenticator, no dispatcher deadlock), a retry cap through `priorResponse`, a clear sign-out path only when the refresh token is rejected, and tokens read from memory rather than from DataStore with `runBlocking` on an OkHttp thread. If the server returns 403 for an expired token instead of 401, the `Authenticator` is never called; that case needs an interceptor.

### A bounded retry interceptor for idempotent requests

```kotlin
class RetryInterceptor(
    private val maxRetries: Int = 2,
    private val baseDelayMs: Long = 500,
) : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        // Only retry methods that are safe to repeat, or requests that carry an idempotency key.
        val retryable = request.method in setOf("GET", "HEAD", "PUT", "DELETE") ||
            request.header("Idempotency-Key") != null

        var attempt = 0
        var response = chain.proceed(request)
        while (retryable && attempt < maxRetries && response.code in RETRY_CODES && !chain.call().isCanceled()) {
            val waitMs = response.retryAfterMillis() ?: (baseDelayMs shl attempt)
            if (waitMs > MAX_WAIT_MS) return response           // do not block a thread for long: let the caller decide
            response.close()                                    // free the connection before retrying
            Thread.sleep(waitMs)                                // runs on an OkHttp thread, never main
            attempt++
            response = chain.proceed(request)
        }
        return response
    }

    private fun Response.retryAfterMillis(): Long? =
        header("Retry-After")?.toLongOrNull()?.times(1_000)    // seconds form only

    private companion object {
        val RETRY_CODES = setOf(429, 502, 503, 504)
        const val MAX_WAIT_MS = 5_000L
    }
}
```

An interceptor retry blocks an OkHttp thread while sleeping and is invisible to the caller. For anything beyond a small, bounded retry of idempotent calls, retry in the repository with coroutines, where `delay` does not block a thread, cancellation stops the loop, and the policy is visible.

### Upload with progress and a streaming download

```kotlin
class ProgressRequestBody(
    private val delegate: RequestBody,
    private val onProgress: (written: Long, total: Long) -> Unit,
) : RequestBody() {
    override fun contentType() = delegate.contentType()
    override fun contentLength() = delegate.contentLength()
    override fun isOneShot() = delegate.isOneShot()

    override fun writeTo(sink: BufferedSink) {
        val total = contentLength()
        val counting = object : ForwardingSink(sink) {
            var written = 0L
            override fun write(source: Buffer, byteCount: Long) {
                super.write(source, byteCount)
                written += byteCount
                onProgress(written, total)
            }
        }.buffer()
        delegate.writeTo(counting)
        counting.flush()
    }
}

suspend fun uploadAvatar(api: UserApi, file: File, caption: String, onProgress: (Int) -> Unit): UserDto {
    val body = ProgressRequestBody(file.asRequestBody("image/jpeg".toMediaType())) { written, total ->
        if (total > 0) onProgress((written * 100 / total).toInt())
    }
    val part = MultipartBody.Part.createFormData("avatar", file.name, body)
    return api.uploadAvatar(caption.toRequestBody("text/plain".toMediaType()), part)
}

suspend fun download(api: UserApi, url: String, target: File, onProgress: (Long, Long) -> Unit) {
    // Reading a streaming body is blocking I/O on the caller's thread, so move it off Main.
    withContext(Dispatchers.IO) {
        api.download(url).use { response ->                     // headers received; the body is not read yet
            val total = response.contentLength()
            target.sink().buffer().use { sink ->
                val source = response.source()
                var read = 0L
                while (true) {
                    ensureActive()                              // checked between reads
                    val n = source.read(sink.buffer, 8_192)
                    if (n == -1L) break
                    read += n
                    sink.emitCompleteSegments()
                    onProgress(read, total)
                }
            }
        }
    }
}
```

`writeTo` can be called more than once (a logging interceptor at `BODY` level reads the body, and a retry writes it again), so progress can appear to go past 100% or restart; mark one-shot bodies with `isOneShot()` and keep body logging off for uploads. With `@Streaming`, Retrofit returns as soon as headers arrive, and reading the body is the caller's job, on an I/O dispatcher.

### An EventListener for production network metrics

```kotlin
class MetricsEventListener(private val report: (NetworkTiming) -> Unit) : EventListener() {
    private var callStart = 0L
    private var dnsStart = 0L
    private var dnsMs = -1L
    private var tlsStart = 0L
    private var tlsMs = -1L
    private var protocol: Protocol? = null
    private var newConnection = false

    override fun callStart(call: Call) { callStart = System.nanoTime() }
    override fun dnsStart(call: Call, domainName: String) { dnsStart = System.nanoTime() }
    override fun dnsEnd(call: Call, domainName: String, inetAddressList: List<InetAddress>) { dnsMs = since(dnsStart) }
    override fun connectStart(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy) { newConnection = true }
    override fun secureConnectStart(call: Call) { tlsStart = System.nanoTime() }
    override fun secureConnectEnd(call: Call, handshake: Handshake?) { tlsMs = since(tlsStart) }
    override fun connectionAcquired(call: Call, connection: Connection) { protocol = connection.protocol() }

    override fun callEnd(call: Call) = report(timing(call, failed = false))
    override fun callFailed(call: Call, ioe: IOException) = report(timing(call, failed = true))

    private fun timing(call: Call, failed: Boolean) = NetworkTiming(
        path = call.request().url.encodedPath,   // never log query strings: they may hold personal data
        totalMs = since(callStart), dnsMs = dnsMs, tlsMs = tlsMs,
        protocol = protocol?.toString(), failed = failed,
        reusedConnection = protocol != null && !newConnection,   // false for cache hits and failed connects
    )

    private fun since(start: Long) = (System.nanoTime() - start) / 1_000_000
}

// A new listener per call, because it keeps per-call state.
val client = baseClient.newBuilder()
    .eventListenerFactory { MetricsEventListener(reporter::record) }
    .build()
```

Sampled into analytics, these numbers answer questions that crash reports cannot: how often connections are reused, how much of the slow tail is DNS or TLS on mobile networks, whether HTTP/2 is negotiated.

### Testing the stack with MockWebServer

```kotlin
class TokenRefreshTest {
    private val server = MockWebServer()
    private lateinit var api: UserApi
    private val store = TokenStore(FakeTokenDataStore()).apply { update(Tokens(access = "old", refresh = "r1")) }

    @Before
    fun setUp() {
        server.start()
        val json = Json { ignoreUnknownKeys = true }
        val converter = json.asConverterFactory("application/json".toMediaType())

        val authApi = Retrofit.Builder().baseUrl(server.url("/")).client(OkHttpClient())
            .addConverterFactory(converter).build().create<AuthApi>()

        val client = OkHttpClient.Builder()
            .addInterceptor(AuthInterceptor(store))
            .authenticator(TokenAuthenticator(store, authApi, FakeSessionManager()))
            .build()
        api = Retrofit.Builder().baseUrl(server.url("/")).client(client)
            .addConverterFactory(converter).build().create()
    }

    @After fun tearDown() = server.close()

    @Test
    fun `expired token is refreshed once and the call is retried`() = runTest {
        server.enqueue(MockResponse.Builder().code(401).build())                                   // user call
        server.enqueue(MockResponse.Builder().code(200)
            .body("""{"accessToken":"new","refreshToken":"r2"}""").build())                       // refresh
        server.enqueue(MockResponse.Builder().code(200).body("""{"id":"1","name":"Ada"}""").build()) // retry

        val user = api.user("1")

        assertThat(user.name).isEqualTo("Ada")
        assertThat(server.requestCount).isEqualTo(3)
        assertThat(server.takeRequest().headers["Authorization"]).isEqualTo("Bearer old")
        server.takeRequest()                                                                        // refresh call
        assertThat(server.takeRequest().headers["Authorization"]).isEqualTo("Bearer new")
        assertThat(store.tokens?.refresh).isEqualTo("r2")
    }
}
```

MockWebServer runs a real HTTP server on localhost, so the whole stack (Retrofit parsing, converters, interceptors, authenticator, OkHttp) is exercised. `mockwebserver3` is the OkHttp 5 artifact; the older `okhttp3.mockwebserver` package still works but is obsolete. The concurrent variant of this test (several calls getting 401 at once, exactly one refresh) is worth having: launch ten calls with `async`, enqueue responses with a `Dispatcher` on the server, and assert that the refresh endpoint was hit once.

## Pitfalls and interview traps

> [!TRAP]
> **"Retrofit suspend calls must be wrapped in `withContext(Dispatchers.IO)`."** They do not need it: Retrofit enqueues the call on OkHttp's dispatcher threads and converts the body there, then resumes on the caller's dispatcher. Wrapping is harmless but signals a misunderstanding. The exception is reading a `@Streaming` `ResponseBody`, which is blocking I/O on the caller's thread.

> [!TRAP]
> **"Creating an `OkHttpClient` per request or per repository is fine."** Each client has its own connection pool, dispatcher and thread pool, so you lose connection reuse (extra TLS handshakes on every call) and pile up idle threads and sockets. Use one client and `newBuilder()` for variants; derived clients share the pool and dispatcher.

> [!WARNING]
> Refreshing tokens without a lock and a "token changed" check sends N refresh requests when N calls get 401 together. Many auth servers rotate refresh tokens and revoke the family when one is reused, so the second refresh logs the user out. Serialise refreshes and compare tokens.

> [!WARNING]
> Doing the token refresh with an async call (`enqueue`, or a suspend function inside `runBlocking`) on the same client from inside `authenticate` can deadlock: the blocked calls hold all five per-host dispatcher slots, and the refresh waits for one. Use a synchronous `execute()` on a separate client.

> [!TRAP]
> **"Network interceptors see every request."** They are skipped for cache hits, and application interceptors are skipped for nothing but see only the original request. Conversely, a network interceptor runs again for each redirect and retry, so a counter there over-counts logical calls.

> [!TRAP]
> **"`readTimeout` of 10 seconds means a request fails after 10 seconds."** It is the maximum gap between reads. A slow trickle never trips it. Use `callTimeout` or `withTimeout` for an end-to-end deadline.

> [!WARNING]
> `HttpLoggingInterceptor` at `BODY` level in release builds logs tokens, personal data and full payloads to logcat, buffers whole bodies in memory and breaks streaming and upload progress. Gate it on debug builds and redact `Authorization` and `Cookie` even there.

> [!TRAP]
> **"A suspend function returning `User` handles a 204."** A `null` body for a non-null return type throws. Declare `Unit` (2.10+) or `Response<Unit>` for endpoints that return no content. Declaring `User?` does not help (Retrofit cannot see Kotlin nullability and throws anyway); read an optional body through `Response<User>`.

> [!TRAP]
> **"Converter order does not matter."** Factories are asked in order and JSON converters accept every type, so a scalars converter added after the JSON converter is never used. Add specific converters first.

> [!WARNING]
> Forgetting to `close()` a `Response` when reading a `ResponseBody` manually, or when an interceptor replaces it with another one, leaks the connection; OkHttp logs "A connection to ... was leaked" and the pool slowly runs out. An interceptor that calls `proceed` again while the first body is still open gets an `IllegalStateException`. Use `use { }` on bodies and close responses you discard.

> [!TRAP]
> **"Certificate pinning is a free security win."** A pin on a leaf certificate breaks every installed app version when the certificate rotates. A pin on a CA's intermediate breaks when the CA changes it. By default don't pin. If a rule demands it, pin keys you control (with a backup pin), plan rotation and an escape hatch, and remember that on Android 17 Certificate Transparency is already on by default for apps targeting 37.

## Interview questions

### Q1. What is the division of labour between Retrofit and OkHttp?

OkHttp is the HTTP client: it owns connections and the pool, TLS, HTTP/1.1 and HTTP/2, the dispatcher and its threads, caching, redirects, connection-failure retries, cookies, gzip and the interceptor chain. Retrofit is a type-safe layer over it: it turns an annotated interface into `okhttp3.Request`s, converts bodies with pluggable converters, and adapts results to the return type you declare, including `suspend` functions.

So "how is the request sent" questions (timeouts, interceptors, pooling, caching) are OkHttp questions, and "how do I describe the API and get typed results" questions are Retrofit questions. You can use OkHttp alone, and many apps do for downloads or WebSockets.

### Q2. How does Retrofit create an implementation of an interface?

With a JDK dynamic proxy: `Proxy.newProxyInstance` creates a class at runtime implementing the interface and routes every call to an `InvocationHandler`. On the first call of each method, Retrofit parses its annotations and generic return type by reflection into a `ServiceMethod` (request factory, response converter, call adapter) and caches it. Each call then builds a new `OkHttpCall` with the arguments and passes it to the call adapter.

Consequences worth saying: the first call of a method pays a parsing cost (`validateEagerly` moves it to startup, useful in debug); R8 must keep interface methods and generic signatures (Retrofit ships keep rules, but your DTOs still need serializer or reflection-friendly rules); and there is no code generation, which keeps builds fast but defers errors to runtime.

### Q3. What are converters and call adapters, and why does their order matter?

A converter factory turns types to and from HTTP bodies (and parameters to strings): kotlinx.serialization, Moshi, Gson, scalars, protobuf. A call adapter factory turns Retrofit's `Call<R>` into the declared return type: `Call<T>` by default, RxJava types, or custom wrappers such as a `Result` adapter. Suspend support is built into Retrofit's service method rather than a separately registered factory.

Retrofit asks each registered factory in order and takes the first that answers. JSON converters accept any type, so they must come after specific converters like scalars or protobuf. The same applies to call adapters that claim broad types.

### Q4. How do suspend functions work in Retrofit, and are they main-safe?

Retrofit sees the trailing `Continuation` parameter, keeps the declared return type, and awaits the call with `suspendCancellableCoroutine`: it calls `enqueue`, so the request runs on OkHttp's dispatcher threads; it resumes with the body, an `HttpException` for non-2xx, or the `IOException`; and `invokeOnCancellation` cancels the OkHttp call.

So yes, they are main-safe: call them from `Dispatchers.Main` without `withContext(IO)`. Cancellation propagates: cancelling the coroutine (leaving the screen cancels `viewModelScope`) cancels the HTTP call and frees the connection's stream. The one blocking exception is consuming a `@Streaming` body, which happens on the caller's thread.

### Q5. `suspend fun get(): User` vs `suspend fun get(): Response<User>`: when do you use each?

`User` is the concise form: success gives the body; any non-2xx throws `HttpException` (with `code()` and `response()?.errorBody()`), network failures throw `IOException`. Use it when the caller only cares about success and a central layer maps exceptions.

`Response<User>` never throws for HTTP errors: you read `isSuccessful`, `code()`, headers (pagination links, rate-limit headers, ETags) and `errorBody()` for structured error payloads. Use it when headers matter or 4xx responses carry business meaning. Both still throw `IOException` and serialisation exceptions. Many teams wrap either in a sealed result at the repository boundary; API Layer Design owns that.

### Q6. Explain the OkHttp interceptor chain in order.

Application interceptors (as added), then `RetryAndFollowUpInterceptor` (connection-failure retries, redirects, auth challenges with the `Authenticator`, up to 20 follow-ups), `BridgeInterceptor` (adds `Host`, `Content-Length`, cookies, transparent gzip), `CacheInterceptor` (serve, revalidate or store), `ConnectInterceptor` (get a connection from the pool or open one, TLS, ALPN), network interceptors (as added), and `CallServerInterceptor` (write the request, read the response). Each calls `chain.proceed` and sees the response on the way back.

It is the chain of responsibility pattern, and the order explains behaviour: an application interceptor runs once even when there are redirects; a network interceptor runs per network attempt, never on cache hits, and sees the gzip and cookie headers the bridge added.

### Q7. Application interceptor or network interceptor: how do you decide?

Application interceptors for logic about the **call**: auth headers, common headers, logging the logical request, short-circuiting with fake responses, bounded retries. They run once, can skip `proceed`, and see the request as the app built it. Network interceptors for logic about the **wire**: observing the actual connection and protocol, final redirected URLs, rewriting broken cache headers from a server before `CacheInterceptor` stores the response, per-attempt metrics. They must call `proceed` exactly once.

> [!SENIOR]
> Mention the subtle effects: an auth interceptor as a network interceptor would re-add headers on each redirect, possibly to another host; a metrics counter as a network interceptor over-counts; and fixing cache headers only works from a network interceptor because the cache sits between the two.

### Q8. What does the OkHttp Dispatcher limit, and why might requests queue even on HTTP/2?

It limits **async** calls to 64 in total and 5 per host by default, running them on a cached thread pool; extra calls wait in a ready queue. Synchronous `execute()` calls are not limited.

On HTTP/2 the network could multiplex many streams over one connection, but the dispatcher's per-host limit still applies, so the sixth concurrent request to the same host waits in the client, not on the wire. If profiling shows queueing (for example a feed firing many API calls at once), you can raise `maxRequestsPerHost` on the shared dispatcher, ideally after checking server capacity, or reduce the number of calls by batching.

### Q9. How does connection pooling work, and why share one client?

The `ConnectionPool` keeps idle connections (5 by default, for up to 5 minutes) keyed by address, so later calls skip DNS, TCP and TLS. HTTP/2 connections are shared by many concurrent calls to the same host.

A client owns its pool and dispatcher. Many clients mean many pools (no reuse across them), more handshakes, more threads, and wasted memory. One application-wide `OkHttpClient`, with `newBuilder()` for per-feature variants (different timeouts, extra interceptors), keeps the shared pool and dispatcher. That is also why DI scopes the client as a singleton.

### Q10. Which timeouts exist and which one gives an end-to-end deadline?

`connectTimeout` (the TCP connect), `readTimeout` and `writeTimeout` (each the maximum wait for one I/O operation; the read one also bounds the TLS handshake), all 10 seconds by default, and `callTimeout` (the whole call including redirects and retries, disabled by default). Only `callTimeout` bounds the total time.

In coroutine code, `withTimeout` around the suspend call gives a deadline too, because cancellation cancels the OkHttp call. I set sensible connect and read timeouts globally, a `callTimeout` on interactive endpoints, and longer read and write timeouts on a derived client for uploads and downloads.

### Q11. How do you implement token refresh when many requests fail with 401 at the same time?

Add the token in an application interceptor; handle 401 in an `Authenticator`. Inside `authenticate`: give up if the response chain shows we already retried with a fresh token; take a lock; compare the token the failed request used with the current stored token, and if it changed, another thread already refreshed, so retry with the current token; otherwise refresh **synchronously** with a separate client that has no authenticator, store the new tokens, and retry. If the refresh token is rejected, clear the session and signal sign-out; if the refresh fails for any other reason (offline, timeout, 5xx), fail the call but keep the session.

Details that make it production-grade: tokens cached in memory so the OkHttp thread never blocks on disk; refresh not through the main client (recursion and the dispatcher deadlock); proactive refresh in the interceptor when the expiry is known, so most users never see a 401 round trip; and a test with concurrent calls asserting a single refresh.

> [!SENIOR]
> Name the failure modes you have designed against: thundering-herd refreshes, refresh token rotation revoking the session on reuse, the per-host dispatcher deadlock, infinite 401 loops, and servers that use 403 for expiry (no `Authenticator` call). That list is what distinguishes experience from a blog-post answer.

### Q12. How does HTTP caching work in OkHttp, and when is it the right cache?

Install `Cache(dir, size)`. The `CacheInterceptor` follows HTTP rules: fresh responses (by `max-age`, `Expires`) are served without the network; stale ones are revalidated with `If-None-Match` or `If-Modified-Since`, and a `304` refreshes the stored entry without a body download. Requests can force behaviour with `CacheControl.FORCE_CACHE` (offline), `FORCE_NETWORK`, or `max-stale`.

It is the right cache for resources the server describes well with headers: configuration, static content, read-mostly endpoints with ETags. It is the wrong tool for data the app queries and mutates (lists, user content) or must show offline in structured form; that belongs in Room with the repository as the single source of truth.

### Q13. How would you add retries, and what makes a retry safe?

OkHttp already retries connection-level failures (`retryOnConnectionFailure`), for `POST` too, so a create endpoint needs an idempotency key even if I write no retry code. For HTTP-level retries (429, 503 with `Retry-After`, 502 and 504), I retry only idempotent requests (`GET`, `PUT`, `DELETE`) or `POST`s with an idempotency key the server deduplicates, with exponential backoff, jitter and a small cap. A request that reached the server and timed out on the response may have been applied; without idempotency a retry can double-charge or double-post.

Where to put it: a bounded application interceptor is acceptable for a few hundred milliseconds of backoff, but it blocks an OkHttp thread. Usually the repository is the better place (coroutines `delay`, cancellation, visible policy), and WorkManager owns retries that must survive the screen or the process.

### Q14. How do you upload a large file with progress, and download one without running out of memory?

Upload: `@Multipart` with a `MultipartBody.Part` whose `RequestBody` comes from `file.asRequestBody(type)`, which streams from disk. For progress, wrap it in a `RequestBody` whose `writeTo` uses a counting `ForwardingSink`. Keep body logging off (it reads the body twice) and use a client with a longer write timeout.

Download: `@Streaming` with `ResponseBody`, then copy `body.source()` to a file sink in chunks on `Dispatchers.IO`, checking for cancellation and reporting progress. Without `@Streaming`, Retrofit buffers the whole body in memory. For multi-hundred-megabyte transfers that must survive backgrounding, run them in a long-running worker or a user-initiated data transfer job, and support HTTP range requests for resume.

### Q15. What is certificate pinning, and what are its risks?

Pinning makes the client accept a server only if its certificate chain contains a public key whose SHA-256 hash is in a pin list (`CertificatePinner` in OkHttp, or `<pin-set>` in the network security config). It protects against attacks with certificates mis-issued by a trusted CA or a user-installed CA.

The risk is operational: if the server's keys change to ones not pinned, every installed app version loses connectivity until users update. So by default I don't pin. Certificate Transparency (on by default for apps targeting Android 17) and the platform trust store cover most of the threat, and Google advises against pinning since December 2026, because CAs are changing their keys for post-quantum security. If a rule or contract demands it, I pin public keys we control plus a backup, never a CA's intermediate, use the network security config's `expiration`, coordinate rotation with the backend, and plan how to turn it off. Android Security goes deeper.

### Q16. How do you test networking code?

At the API and interceptor level, MockWebServer (`mockwebserver3` in OkHttp 5): a real local HTTP server where you enqueue responses or install a dispatcher, point Retrofit's base URL at it, call the API, and assert on parsed results and on recorded requests (path, headers, body). It exercises converters, interceptors and the authenticator together, including failure cases: malformed JSON, 401 then 200, slow responses with throttling, disconnects.

Above that, repositories and ViewModels are tested with fake API implementations (the interface makes that easy), not MockWebServer. Retrofit's `validateEagerly` in a unit test that creates every service catches annotation mistakes early. Robolectric & Integration Tests owns the broader setup.

### Q17. A screen shows "Unexpected end of stream" and "connection leaked" warnings in production logs. How do you investigate?

"Connection leaked" means a `Response` or `ResponseBody` was not closed: look for interceptors that replace a response without closing it, manual `ResponseBody` reads without `use`, and early returns in error paths. "Unexpected end of stream" usually means a pooled connection was closed by the server or a middlebox while idle and was reused; OkHttp resends most of these automatically, whatever the method, so it surfaces when there is no retry left: `retryOnConnectionFailure` was disabled, the body is one-shot, the fresh connection failed too, or the server cut the response in the middle of the body.

Steps: enable an `EventListener` in a debug build or a sampled production cohort to see `connectionAcquired` for reused connections and `callFailed` reasons; check the server's keep-alive timeout against the client pool's 5 minutes (a server that closes idle connections after, say, 60 seconds can be matched with a shorter pool keep-alive); fix unclosed responses; and give `POST`s an idempotency key so a resend is safe.

### Q18. You lead an app with 15 feature teams calling dozens of APIs. How do you organise the networking layer?

One core networking module owns the `OkHttpClient` (single pool and dispatcher), base interceptors (auth, user agent, tracing headers), the authenticator, the `Json` configuration, error mapping and the `EventListener` metrics. Feature modules declare their own Retrofit interfaces and DTOs in their data modules and receive a configured `Retrofit` (or a factory for other base URLs) through DI; they cannot create clients. Per-feature needs (upload timeouts) use derived clients from the core.

Conventions enforced by code review and lint: DTOs separate from domain models, `ignoreUnknownKeys` on, nothing logged at `BODY` in release, idempotency keys on retried `POST`s, MockWebServer tests for each service. Observability: per-endpoint latency and error rates from the `EventListener` and status codes, dashboards per team. That gives teams autonomy over their APIs while connection reuse, security and auth behaviour stay consistent.

> [!SENIOR]
> The lead-level point is that networking is a shared platform concern: one client is a performance requirement, and centralising auth, retries and observability is what prevents 15 slightly different token refresh implementations.

## Problem solving

### Problem 1: Find the bugs in this networking setup

```kotlin
class ProfileRepository(private val tokenProvider: TokenProvider) {

    private fun api(): ProfileApi = Retrofit.Builder()                                   // 1
        .baseUrl("https://api.example.com/v2")                                            // 2
        .addConverterFactory(GsonConverterFactory.create())
        .addConverterFactory(ScalarsConverterFactory.create())                            // 3
        .client(
            OkHttpClient.Builder()
                .addNetworkInterceptor { chain ->                                          // 4
                    val token = runBlocking { tokenProvider.readFromDataStore() }          // 5
                    chain.proceed(chain.request().newBuilder().header("Authorization", "Bearer $token").build())
                }
                .addInterceptor(HttpLoggingInterceptor().apply { level = Level.BODY })    // 6
                .build()
        )
        .build()
        .create(ProfileApi::class.java)

    suspend fun profile(): Profile = withContext(Dispatchers.IO) {                        // 7
        api().profile()
    }
}
```

#### Solution

1. **A new Retrofit and OkHttpClient per call**: no connection reuse, new thread pools each time, parsing cost repeated. Build one client and one Retrofit at app level (DI singleton) and inject the API.
2. **Base URL without a trailing slash**: Retrofit rejects it with `IllegalArgumentException` ("baseUrl must end in /"). And relative paths in the interface must not start with `/` or `/v2` is dropped.
3. **Converter order**: Gson accepts every type, so the scalars converter registered after it is never used for `String` bodies. Register scalars first. (Also prefer kotlinx.serialization or Moshi over Gson for Kotlin: Gson ignores Kotlin nullability and default values.)
4. **Auth header in a network interceptor**: it is re-applied on every redirect, including redirects to other hosts, leaking the token; it does not run for cache hits. Use an application interceptor.
5. **`runBlocking` on DataStore inside an interceptor**: blocks an OkHttp thread on disk I/O for every request. Keep tokens in memory (updated from DataStore) and read synchronously.
6. **`BODY` logging unconditionally**: tokens and personal data in release logcat, bodies buffered in memory. Debug builds only, with `redactHeader("Authorization")`.
7. **`withContext(Dispatchers.IO)` around a suspend Retrofit call** is unnecessary: the call is already main-safe. Harmless, but remove it to keep the code honest.

Also missing: no 401 handling (an `Authenticator`), no timeouts beyond defaults, and no error mapping at the repository boundary.

### Problem 2: Single-flight token refresh with coroutines

The team's API layer is built on suspend functions, and they want proactive refresh before sending a request when the token expires within 60 seconds. Write a component that guarantees only one refresh runs at a time, with every caller waiting for its result.

#### Solution

```kotlin
class TokenManager(
    private val store: TokenStore,          // in-memory tokens with expiry, persisted elsewhere
    private val authApi: SuspendAuthApi,    // separate client, no auth interceptor
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val mutex = Mutex()

    /** Returns a valid access token, refreshing once if needed. Safe to call from many coroutines. */
    suspend fun validAccessToken(): String? {
        store.tokens?.takeIf { !it.expiresSoon() }?.let { return it.access }

        return mutex.withLock {
            // Double-check inside the lock: another caller may have refreshed while we waited.
            val current = store.tokens ?: return@withLock null
            if (!current.expiresSoon()) return@withLock current.access

            try {
                val fresh = authApi.refresh(current.refresh)
                val tokens = Tokens(fresh.accessToken, fresh.refreshToken, clock() + fresh.expiresInSec * 1_000)
                store.update(tokens)
                tokens.access
            } catch (e: CancellationException) {
                throw e
            } catch (e: HttpException) {
                if (e.code() == 400 || e.code() == 401) {
                    store.update(null) // refresh token rejected: sign out
                    null
                } else {
                    current.access // 5xx, 429: still signed in, try with the old token
                }
            } catch (e: IOException) {
                current.access // offline: try with the old token; the server decides
            }
        }
    }

    private fun Tokens.expiresSoon() = expiresAtMillis - clock() < 60_000
}

// The interceptor stays synchronous and only reads memory; proactive refresh happens before the call.
class AuthorizedApi(private val tokens: TokenManager, private val api: UserApi) {
    suspend fun user(id: String): UserDto {
        tokens.validAccessToken() // refresh ahead of time if needed; the interceptor then reads the stored token
        return api.user(id)
    }
}
```

Why it works: `Mutex.withLock` serialises refreshes, the double-check inside the lock turns waiting callers into readers of the fresh token, and cancellation is respected (a waiting coroutine that is cancelled leaves the queue). Trade-offs: one subtle issue is that if the coroutine performing the refresh is cancelled (the user leaves the screen), the refresh is abandoned and the next caller starts it again, and if the server had already rotated the refresh token, the new one is lost and the user is signed out; running the refresh in an application-scoped coroutine (`appScope.async`) shared through a `Deferred` makes it survive individual callers. Proactive refresh complements, not replaces, the `Authenticator`: clocks drift and servers revoke tokens, so a 401 path is still required, and both paths must share one lock, or a proactive and a reactive refresh can run at the same time and spend the same refresh token twice.

### Problem 3: Decide where each concern lives

For each requirement, say whether it belongs in an application interceptor, a network interceptor, the `Authenticator`, an `EventListener`, the repository, or WorkManager: (a) add `Accept-Language` to every request; (b) the server sends `Cache-Control: no-store` on an endpoint that is safe to cache for 5 minutes; (c) measure TLS handshake time per call; (d) retry a `POST /orders` that timed out; (e) swap the token after a 401; (f) upload analytics batches that failed while offline; (g) return a canned response for an endpoint in a debug build.

#### Solution

| Requirement | Place | Reason |
| --- | --- | --- |
| (a) `Accept-Language` | Application interceptor | Once per logical call, applies to all requests |
| (b) Fix cache headers | Network interceptor | Must rewrite the response before `CacheInterceptor` stores it |
| (c) TLS timing | `EventListener` | Has `secureConnectStart` and `secureConnectEnd` callbacks per call |
| (d) Retry `POST /orders` | Repository, with the same idempotency key as the first attempt | Not safe to retry blindly; the decision and key belong in domain code |
| (e) Swap token on 401 | `Authenticator` | Called exactly for 401 challenges, integrated with follow-up limits |
| (f) Offline analytics | WorkManager with a network constraint | Must survive process death and wait for connectivity |
| (g) Canned debug response | Application interceptor in a debug source set | Can short-circuit without calling `proceed` |

## Recap

- OkHttp is the HTTP engine (connections, TLS, HTTP/2, pool, dispatcher, cache, interceptors); Retrofit is the typed layer that turns annotated interfaces into OkHttp requests through dynamic proxies, converters and call adapters.
- Retrofit 3.0 runs on OkHttp 4.12 with the same API as 2.x; OkHttp 5 (July 2025) adds separate JVM and Android artifacts, `mockwebserver3` and Happy Eyeballs.
- Suspend Retrofit calls enqueue on OkHttp's threads and cancel the call when the coroutine is cancelled, so they are main-safe; only streaming body reads need `Dispatchers.IO`.
- Return `T` to throw on non-2xx, `Response<T>` to inspect codes, headers and error bodies, `Unit` for empty bodies.
- Interceptor order: application, retry and follow-up, bridge, cache, connect, network, call server; application interceptors run once per call, network interceptors per attempt and never on cache hits.
- The dispatcher allows 64 async calls and 5 per host by default; the pool keeps 5 idle connections for 5 minutes; share one client and derive variants with `newBuilder()`.
- `read` and `write` timeouts are per I/O operation; use `callTimeout` or `withTimeout` for a real deadline.
- Token refresh: interceptor adds the token, `Authenticator` handles 401 with a lock, a "token changed" check, a synchronous refresh on a separate client, a retry cap, and sign-out only when the refresh token is rejected.
- Retry only idempotent requests or ones with idempotency keys; prefer repository-level retries with coroutines and WorkManager for retries that must outlive the screen.
- Don't pin by default; if a rule demands it, pin your own keys with a backup, an expiry and a rotation plan. Log bodies only in debug with redaction, measure with `EventListener`, test with MockWebServer.
