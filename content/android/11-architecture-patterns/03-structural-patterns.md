---
title: Structural Design Patterns
summary: Adapter, decorator, facade, proxy, composite, bridge and flyweight in Kotlin, shown on RecyclerView and Retrofit call adapters, OkHttp interceptors and class delegation, repositories, dynamic proxies and AIDL, the View and Compose trees, Media3 and Drawable sharing.
level: advanced
tags: [android, kotlin, design-patterns, structural, adapter, decorator, facade, proxy, composite, bridge, flyweight]
checked: 2026-12-23
---

## Overview

**Structural patterns** describe how objects are wrapped and combined into larger structures without every piece knowing about every other. Android is built out of them, and so is every well-organised Android codebase:

- `RecyclerView.Adapter` adapts your data to views, and Retrofit's `CallAdapter` adapts its `Call<T>` into another type, such as an RxJava `Single` or a sealed result. Every third-party SDK you integrate should sit behind an **adapter** of your own.
- OkHttp interceptors, `ContextWrapper`, Okio's `BufferedSource` and the Compose `Modifier` chain are **decorators**. Caching, logging and metrics around a repository are cleanest as decorators, and Kotlin's class delegation (`by`) makes them cheap to write.
- A repository is a **facade** over Room, Retrofit and DataStore. CameraX is a facade over Camera2, and WorkManager is a facade over JobScheduler and AlarmManager.
- `Retrofit.create()` returns a JVM **dynamic proxy**; AIDL generates a **remote proxy** that turns method calls into Binder transactions; `dagger.Lazy` and `by lazy` give **virtual proxies**.
- The View hierarchy and the Compose `LayoutNode` tree are **composites**.
- Media3's `PlayerView` working with any `Player`, and the Compose runtime working with any node tree through an `Applier`, are **bridges**.
- Drawables loaded from the same resource share a `ConstantState`, which is a **flyweight**, and forgetting `mutate()` is a real bug.

Interviewers probe two things. First, can you tell the wrapping patterns apart by **intent**, because adapter, decorator, proxy and facade all look like "a class holding another class"? Second, can you build them correctly in Kotlin: delegation that does not surprise you, decorators that de-duplicate in-flight work, proxies that understand `suspend`, and composites that isolate failures.

> [!NOTE]
> OkHttp's interceptor chain is both a decorator stack and a **chain of responsibility**. This page treats it as decoration; the ordering and short-circuit semantics are on the **Behavioral Design Patterns** page, and OkHttp internals are in **Networking & Data**.

## How it works under the hood

### Same shape, different intent

| Pattern | Intent | Interface it exposes | Android example |
| --- | --- | --- | --- |
| Adapter | Make an incompatible interface fit the one you need | A **different** interface (yours) | `RecyclerView.Adapter`, Retrofit `CallAdapter`, a vendor SDK behind `AnalyticsTracker` |
| Decorator | Add behaviour without changing the interface | The **same** interface | OkHttp interceptors, `ContextThemeWrapper`, `CachingRepository` |
| Facade | Simplify a complex subsystem | A **smaller** interface over many objects | Repository over Room, Retrofit and DataStore; CameraX over Camera2 |
| Proxy | Control access to an object | The **same** interface | Retrofit service proxy, AIDL `Stub.Proxy`, `dagger.Lazy` |
| Composite | Treat a tree of objects like one object | The **same** interface for leaf and group | `View` and `ViewGroup`, Compose `LayoutNode`, Timber's forest |
| Bridge | Let an abstraction and its implementation vary independently | Two hierarchies joined by composition | Media3 `PlayerView` and `Player`, Compose runtime and `Applier` |
| Flyweight | Share fine-grained objects to save memory | Shared intrinsic state, extrinsic state passed in | `Drawable.ConstantState`, cached `ImageVector` icons, bitmap memory cache |

A quick test you can use out loud: if the client could swap the wrapper for the wrapped object without changing code, it is a decorator or a proxy. If the whole point is that the client never sees the wrapped API, it is an adapter or a facade.

### Wrapping in Kotlin: class delegation and what it compiles to

Most structural patterns in Kotlin are a class that implements an interface and holds another object. Kotlin's **class delegation** removes the boilerplate:

```kotlin
class LoggingRepository(
    private val inner: ArticleRepository,
) : ArticleRepository by inner {
    // Only the overridden member is written; every other member is forwarded.
    override suspend fun refresh() {
        Log.d("Repo", "refresh start")
        inner.refresh()
    }
}
```

The compiler generates a forwarding method for every interface member you do not override, each one calling the same method on a stored delegate: the `inner` field itself here, because it is a `private val`, and otherwise a hidden `$$delegate_0` field. Three consequences matter in interviews:

- **The delegate is fixed at construction.** `by inner` captures the value of the expression once. Delegating to a `var` and reassigning it later does not change where calls go.
- **There is no "self" call back into the wrapper.** If the inner object's `refresh()` calls its own `article(id)`, it calls the inner `article`, not your decorated one. This is the classic **self problem** of delegation; inheritance would have dispatched to the override. A decorator only sees calls that come through it.
- **Delegation works only for interfaces.** You cannot write `: SomeOpenClass by x`. This is one more reason to put an interface at a seam you expect to wrap.

Extension functions are **not** decorators. They are static functions resolved at compile time from the declared type; they cannot intercept calls to existing members and cannot be swapped at runtime.

### Dynamic proxies on the JVM

The JVM can create an implementation of any **interface** at runtime: `java.lang.reflect.Proxy.newProxyInstance(classLoader, interfaces, handler)` returns an object whose every method call, including `equals`, `hashCode` and `toString`, goes to `InvocationHandler.invoke(proxy, method, args)`. That is how `Retrofit.create(ApiService::class.java)` works:

```mermaid
sequenceDiagram
    participant Caller
    participant Proxy as ServiceProxy
    participant Cache as MethodCache
    participant SM as HttpServiceMethod
    participant Ok as OkHttpCall
    Caller->>Proxy: api.user with id 42
    Proxy->>Cache: loadServiceMethod for user
    Cache-->>Proxy: parsed annotations, cached after first call
    Proxy->>SM: invoke with args
    SM->>Ok: build Request with converters
    SM-->>Caller: CallAdapter adapts the call, or suspends until the body arrives
```

Points worth knowing:

- Annotations are parsed **once per method** and cached in a concurrent map, so the reflection cost is paid on first use. `Retrofit.Builder().validateEagerly(true)` moves that cost (and the errors) to `create()`, which is useful in debug builds and tests.
- A `suspend` function looks, on the JVM, like a method whose last parameter is a `Continuation`. Retrofit detects that parameter and routes the call through its coroutine support instead of returning a `Call`.
- Dynamic proxies work for interfaces only, and they are invisible to R8's static analysis. Retrofit ships consumer keep rules so the interface methods and their generic signatures survive shrinking. Your own reflective proxies need the same care.

### The framework is built from these patterns

| Framework type | Pattern | What it shows |
| --- | --- | --- |
| `ContextWrapper`, `ContextThemeWrapper` | Decorator | Every call forwards to `mBase`; a subclass overrides `getTheme()` or `getResources()` to change behaviour for one subtree |
| `View` and `ViewGroup` | Composite | `measure`, `layout`, `draw` and touch dispatch recurse through children |
| `InsetDrawable`, `DrawableWrapper` | Decorator | Same `Drawable` interface, adds insets or tinting |
| `LayerDrawable` | Composite | A drawable made of drawables |
| `Drawable.ConstantState` | Flyweight | Many drawable instances share one state object |
| AIDL `Stub.Proxy` | Remote proxy | Method calls become `Parcel` transactions over Binder |
| `RecyclerView.Adapter` | Adapter | Turns a data set into views for a `LayoutManager` |
| CameraX, WorkManager, Media3 | Facade | Small APIs over large, version-dependent subsystems |
| Compose `Applier` | Bridge | One composition runtime drives different node trees |

### The View tree and the Compose tree are composites

A `ViewGroup` **is a** `View` and **has** child `View`s. Clients call `measure()`, `layout()`, `draw()` and `dispatchTouchEvent()` on the root without knowing whether it is a leaf or a container; containers implement each operation by recursing into children.

```mermaid
flowchart TD
    D["DecorView, a FrameLayout"] --> C["ConstraintLayout"]
    C --> T["Toolbar"]
    C --> R["RecyclerView"]
    C --> F["FloatingActionButton"]
    R --> I1["Item ViewGroup"]
    R --> I2["Item ViewGroup"]
    I1 --> TV["TextView"]
    I1 --> IV["ImageView"]
```

Compose has the same shape one level down: composable functions emit `LayoutNode`s into a tree, and measurement, placement, drawing and hit testing recurse through it. The composite gives uniform operations; the cost is that a deep tree multiplies work, which is why "flatten your hierarchy" was View-era advice and why nested intrinsic measurements are expensive in Compose.

### The Compose `Modifier` chain is a decorator stack

Each modifier wraps the content it applies to. `Modifier.padding(16.dp).background(Color.Red)` pads first, then paints the background inside the padding; swapping the order paints the background under the padding. Internally, `then` builds a chain of elements that Compose turns into a list of `Modifier.Node` objects attached to the layout node, and layout and draw modifiers wrap the inner measurement and drawing in order. Order matters for exactly the same reason it matters in a decorator stack: each layer sees only what the layers inside it produce.

### Bridge: the Compose runtime does not know about Android views

The Compose runtime (`androidx.compose.runtime`) knows how to run composable functions, track state and compute changes. It applies those changes through an `Applier<N>`, which knows how to insert, move and remove nodes of type `N`. Compose UI supplies an applier for `LayoutNode`; vector graphics use a different node tree; third-party projects use the same runtime for terminal UIs or other targets. The abstraction (composition) and the implementation (the node tree) vary independently: that is the bridge pattern, and it is why the runtime is not tied to Android.

## Code examples

### Adapter: a vendor SDK behind your own interface

The adapter is the pattern you should use most often in app code. Without it, the analytics vendor's API, its naming rules and its threading model leak into every feature module.

```kotlin
// core/analytics/api: what features depend on. No vendor types here.
data class AnalyticsEvent(
    val name: String,
    val params: Map<String, Any> = emptyMap(),
)

fun interface AnalyticsTracker {
    fun track(event: AnalyticsEvent)
}

// core/analytics/firebase: the only module that depends on the SDK.
class FirebaseTrackerAdapter @Inject constructor(
    private val firebase: FirebaseAnalytics,
) : AnalyticsTracker {

    override fun track(event: AnalyticsEvent) {
        firebase.logEvent(event.name.toVendorName(), event.params.toBundle())
    }

    // Vendor rules live in the adapter: Firebase event names are limited to
    // 40 characters of letters, digits and underscores, starting with a letter.
    private fun String.toVendorName(): String =
        replace(Regex("[^A-Za-z0-9_]"), "_").take(40)

    private fun Map<String, Any>.toBundle(): Bundle = Bundle().apply {
        forEach { (key, value) ->
            when (value) {
                is String -> putString(key, value.take(100))
                is Int -> putLong(key, value.toLong())
                is Long -> putLong(key, value)
                is Double -> putDouble(key, value)
                is Boolean -> putString(key, value.toString())
                else -> putString(key, value.toString().take(100))
            }
        }
    }
}
```

What this buys you:

- Features depend on `core/analytics/api`, a small pure Kotlin module. Replacing or adding a vendor touches one module.
- Tests use a `RecordingTracker` that stores events in a list, with no Firebase on the JVM.
- The translation rules (name sanitising, value types, length limits) are in one place and unit-testable.

### Adapter: Retrofit `CallAdapter` that returns a sealed result

Retrofit's `CallAdapter.Factory` adapts the library's `Call<T>` into whatever return type your interface declares. A common senior exercise is to make `suspend` functions return a sealed result instead of throwing.

```kotlin
sealed interface ApiResult<out T> {
    data class Success<T>(val value: T) : ApiResult<T>
    data class HttpError(val code: Int, val body: String?) : ApiResult<Nothing>
    data class NetworkError(val cause: IOException) : ApiResult<Nothing>
}

interface UserApi {
    // Retrofit sees a suspend function returning X as a Call<X>.
    @GET("users/{id}")
    suspend fun user(@Path("id") id: String): ApiResult<UserDto>
}

class ApiResultCallAdapterFactory : CallAdapter.Factory() {
    override fun get(
        returnType: Type,
        annotations: Array<out Annotation>,
        retrofit: Retrofit,
    ): CallAdapter<*, *>? {
        if (getRawType(returnType) != Call::class.java) return null
        val callType = getParameterUpperBound(0, returnType as ParameterizedType)
        if (getRawType(callType) != ApiResult::class.java) return null
        // The body type converters must produce, for example UserDto.
        val bodyType = getParameterUpperBound(0, callType as ParameterizedType)
        return ApiResultCallAdapter<Any>(bodyType)
    }
}

private class ApiResultCallAdapter<T : Any>(
    private val bodyType: Type,
) : CallAdapter<T, Call<ApiResult<T>>> {
    override fun responseType(): Type = bodyType
    override fun adapt(call: Call<T>): Call<ApiResult<T>> = ApiResultCall(call)
}

// The adapted call is itself a decorator over the original Call.
private class ApiResultCall<T : Any>(
    private val delegate: Call<T>,
) : Call<ApiResult<T>> {

    override fun enqueue(callback: Callback<ApiResult<T>>) {
        delegate.enqueue(object : Callback<T> {
            override fun onResponse(call: Call<T>, response: Response<T>) {
                val body = response.body()
                val result: ApiResult<T> = when {
                    response.isSuccessful && body != null -> ApiResult.Success(body)
                    response.isSuccessful -> ApiResult.HttpError(response.code(), "empty body")
                    else -> ApiResult.HttpError(response.code(), response.errorBody()?.string())
                }
                callback.onResponse(this@ApiResultCall, Response.success(result))
            }

            override fun onFailure(call: Call<T>, t: Throwable) {
                if (t is IOException) {
                    callback.onResponse(this@ApiResultCall, Response.success(ApiResult.NetworkError(t)))
                } else {
                    // Programming errors (a broken converter, a bad mapping) must still crash
                    // loudly instead of turning into a quiet "network error" in the UI.
                    callback.onFailure(this@ApiResultCall, t)
                }
            }
        })
    }

    override fun execute(): Response<ApiResult<T>> =
        throw UnsupportedOperationException("Use suspend functions or enqueue")

    override fun clone(): Call<ApiResult<T>> = ApiResultCall(delegate.clone())
    override fun isExecuted(): Boolean = delegate.isExecuted
    override fun cancel() = delegate.cancel()
    override fun isCanceled(): Boolean = delegate.isCanceled
    override fun request(): Request = delegate.request()
    override fun timeout(): Timeout = delegate.timeout()
}

val retrofit: Retrofit = Retrofit.Builder()
    .baseUrl("https://api.example.com/")
    .addCallAdapterFactory(ApiResultCallAdapterFactory())
    .addConverterFactory(Json.asConverterFactory("application/json".toMediaType()))
    .build()
```

Two design points to say in the interview. Only `IOException` becomes `NetworkError`; deserialisation and programming errors still throw, so they reach crash reporting. And cancellation still works: when the coroutine is cancelled, Retrofit cancels the underlying OkHttp call, which calls `onFailure` with an `IOException`, but the coroutine has already finished with cancellation, so nobody observes a fake `NetworkError`.

One gap to mention: Retrofit gives a 204 a `null` body, so this version reports it as `HttpError(204, "empty body")`. If endpoints return `ApiResult<Unit>`, pass `bodyType` into the call and map an empty 2xx to `Success(Unit)` when the type is `Unit`.

> [!TIP]
> The factory pattern decides **whether** this adapter applies (by returning `null` for types it does not handle); the adapter does the conversion. Retrofit asks each registered factory in order, so put the most specific factories first.

### Adapter: `RecyclerView.Adapter` in one paragraph

`RecyclerView` knows how to lay out and recycle views; it knows nothing about your data. The adapter bridges the two interfaces: `getItemCount()`, `getItemViewType(position)`, `onCreateViewHolder` and `onBindViewHolder` translate "a list of `Product`" into "views at positions". `ListAdapter` adds a diffing strategy on a background thread. The pattern is the same as the SDK adapter above: an interface someone else defined (`RecyclerView`'s) satisfied by translating from an interface you own (your list). RecyclerView internals are covered in **The View System**.

### Decorator: caching, metrics and logging around a repository

Decorators let you add cross-cutting behaviour without touching the real implementation and without each feature remembering to do it.

```kotlin
interface ArticleRepository {
    fun observeFeed(): Flow<List<Article>>
    suspend fun article(id: String): Article
    suspend fun refresh()
}

// Times every call and reports it. Everything else is forwarded by `by`.
class MeasuredArticleRepository(
    private val inner: ArticleRepository,
    private val metrics: Metrics,
) : ArticleRepository by inner {

    override suspend fun article(id: String): Article =
        metrics.time("repo.article") { inner.article(id) }

    override suspend fun refresh() =
        metrics.time("repo.refresh") { inner.refresh() }
}

class Metrics(val clock: () -> Long = System::nanoTime) {
    // inline so the block may suspend inside a suspend caller.
    // A public inline function can only touch public members, so clock is public.
    inline fun <T> time(name: String, block: () -> T): T {
        val start = clock()
        try {
            return block()
        } finally {
            record(name, clock() - start)
        }
    }

    fun record(name: String, nanos: Long) { /* send to a histogram */ }
}
```

The decorator stack is assembled at the composition root, so each layer is unaware of the others:

```kotlin
@Module
@InstallIn(SingletonComponent::class)
object ArticleRepositoryModule {

    @Provides
    @Singleton
    fun articleRepository(
        remote: RemoteArticleRepository,
        metrics: Metrics,
        @ApplicationScope scope: CoroutineScope,
    ): ArticleRepository =
        MeasuredArticleRepository(
            inner = CachingArticleRepository(remote, scope),
            metrics = metrics,
        )
}
```

```mermaid
flowchart LR
    VM["ViewModel"] --> M["MeasuredArticleRepository"]
    M --> C["CachingArticleRepository"]
    C --> R["RemoteArticleRepository"]
    R --> API["Retrofit ArticleApi"]
```

Here, `MeasuredArticleRepository` sits outside the cache, so it measures what the user experiences (cache hits are fast). Put it inside the cache and it measures only network calls. Neither is wrong; the order is a decision you make deliberately.

### Decorator: a cache that de-duplicates in-flight requests

The decorator that interviewers like most is a cache that also prevents a **thundering herd**: ten callers asking for the same item before the first response arrives should produce one network call, not ten.

```kotlin
class CachingArticleRepository(
    private val inner: ArticleRepository,
    // Application-scoped with a SupervisorJob: one caller's cancellation must not cancel
    // a fetch other callers are waiting on, and one failure must not cancel the scope.
    private val scope: CoroutineScope,
    private val clock: () -> Long = System::currentTimeMillis,
    private val ttlMillis: Long = 60_000,
) : ArticleRepository by inner {

    private data class Entry(val article: Article, val storedAt: Long)

    private val mutex = Mutex()
    private val cache = HashMap<String, Entry>()
    private val inFlight = HashMap<String, Deferred<Article>>()

    override suspend fun article(id: String): Article {
        val pending: Deferred<Article> = mutex.withLock {
            val cached = cache[id]
            if (cached != null && clock() - cached.storedAt < ttlMillis) {
                return cached.article // non-local return is fine: withLock is inline
            }
            inFlight.getOrPut(id) {
                scope.async {
                    try {
                        inner.article(id).also { fresh ->
                            mutex.withLock { cache[id] = Entry(fresh, clock()) }
                        }
                    } finally {
                        mutex.withLock { inFlight.remove(id) }
                    }
                }
            }
        }
        // A failure is rethrown to every waiting caller; the entry is removed so
        // the next call retries.
        return pending.await()
    }

    override suspend fun refresh() {
        inner.refresh()
        // Clear after the refresh: a read during it may have cached old data. A fetch still
        // in flight here can store its older result, but for at most one TTL.
        mutex.withLock { cache.clear() }
    }
}
```

The key line is that the `Deferred` is stored **while holding the lock**, before anything suspends on the network. Later callers find it in `inFlight` and await the same result. A `Mutex` is used rather than `synchronized` because the critical section is in suspending code; `Mutex` is not reentrant, which is why the `async` body takes it separately rather than from inside the outer block.

> [!WARNING]
> Launching the shared fetch in the **caller's** scope (`coroutineScope { async { ... } }`) looks simpler but is wrong: when the first caller's screen closes, its scope is cancelled, the shared `Deferred` is cancelled, and every other waiter gets a `CancellationException` it did not ask for.

### Decorator: `ContextThemeWrapper` and Compose modifiers

The framework's own decorator is `ContextWrapper`. `ContextThemeWrapper` changes only the theme, so you can inflate one subtree with a different theme without touching the Activity:

```kotlin
// Inflate a dialog body with a dark theme inside a light Activity.
val themed = ContextThemeWrapper(activity, R.style.ThemeOverlay_App_Dark)
val view = LayoutInflater.from(themed).inflate(R.layout.dialog_body, null, false)
```

Every call except `getTheme()` and theme-related resolution is forwarded to the base context. AppCompat itself relies on this to apply per-app locales and day-night configuration.

In Compose, each modifier decorates what is inside it, and the order is the meaning:

```kotlin
@Composable
fun Badge(text: String) {
    Text(
        text = text,
        modifier = Modifier
            .padding(8.dp)               // outer spacing: not painted
            .clip(RoundedCornerShape(50)) // clips what follows
            .background(MaterialTheme.colorScheme.primary)
            .padding(horizontal = 12.dp, vertical = 4.dp), // inner spacing: painted
        color = MaterialTheme.colorScheme.onPrimary,
    )
}
```

Moving `background` before the first `padding` paints the background under the outer spacing too. Moving `clickable` before or after `padding` changes the touch target. Reading a modifier chain from top to bottom as "outermost decorator first" is the way to reason about it.

### Facade: a repository over Room, Retrofit and DataStore

A facade gives callers a small, intention-revealing API over a subsystem with many moving parts. The repository is the facade every Android app has:

```kotlin
class OfflineFirstArticleRepository @Inject constructor(
    private val db: AppDatabase,              // Room
    private val dao: ArticleDao,
    private val api: ArticleApi,              // Retrofit
    private val syncPrefs: SyncPreferences,   // DataStore wrapper
    @IoDispatcher private val io: CoroutineDispatcher,
) : ArticleRepository {

    // Callers see "a feed". They do not know it comes from SQLite and is refreshed over HTTP.
    override fun observeFeed(): Flow<List<Article>> =
        dao.observeFeed().map { rows -> rows.map(ArticleEntity::toDomain) }

    override suspend fun article(id: String): Article =
        dao.article(id)?.toDomain()
            ?: api.article(id).toDomain().also { dao.upsert(it.toEntity()) }

    override suspend fun refresh(): Unit = withContext(io) {
        val since = syncPrefs.lastSync()
        val changes = api.feed(updatedSince = since)
        db.withTransaction {
            dao.upsertAll(changes.items.map { it.toEntity() })
            dao.deleteByIds(changes.deletedIds)
        }
        // The server's timestamp, not the device clock: a wrong clock, or a change made
        // while the response was on its way, would be skipped by the next delta.
        syncPrefs.setLastSync(changes.serverTime)
    }
}
```

The facade owns the policy (read from the database, refresh with a delta, write in one transaction). Its callers own nothing but "observe the feed" and "refresh". The framework has its own facades on the same principle: CameraX hides Camera2 sessions, surfaces and device quirks behind `bindToLifecycle(owner, selector, preview, imageCapture)`; WorkManager hides whether JobScheduler or AlarmManager runs your work.

> [!TIP]
> A facade covers the **common path**. When the payments repository grows a method for every corner of the payments SDK, it has become a god object. Split by use (`CheckoutPayments`, `SavedCards`), or let rare advanced features depend on the subsystem directly.

### Proxy: a JVM dynamic proxy, and the `suspend` trap

Writing a small dynamic proxy is the best way to explain how Retrofit works. This one times every call on any interface:

```kotlin
// T must be an interface: a JVM proxy cannot implement a class.
inline fun <reified T : Any> timed(
    target: T,
    crossinline report: (method: String, nanos: Long) -> Unit,
): T {
    val handler = InvocationHandler { _, method, args ->
        val start = System.nanoTime()
        try {
            method.invoke(target, *args.orEmpty())
        } catch (e: InvocationTargetException) {
            throw e.targetException // rethrow the real exception, not the reflective wrapper
        } finally {
            report(method.name, System.nanoTime() - start)
        }
    }
    return Proxy.newProxyInstance(
        T::class.java.classLoader,
        arrayOf(T::class.java),
        handler,
    ) as T
}

val api: UserApi = timed(retrofit.create(UserApi::class.java)) { name, nanos ->
    Log.d("Timing", "$name took ${nanos / 1_000_000} ms")
}
```

> [!TRAP]
> For a `suspend` method this proxy measures almost nothing. On the JVM the call returns the `COROUTINE_SUSPENDED` marker at the first suspension point, so `finally` runs before the network call completes. Timing suspend functions requires wrapping the `Continuation` argument (what Retrofit and tracing libraries do internally) or, far simpler, a hand-written decorator with `override suspend fun`.

### Proxy: virtual, protection and remote proxies

A **virtual proxy** stands in for an expensive object and creates it on first use. Dagger and Hilt give you one for free with `dagger.Lazy`:

```kotlin
class CheckoutViewModel @Inject constructor(
    // The fraud SDK initialises native code and reads files. Creating it only
    // when the user reaches payment keeps it off the startup path.
    private val fraudChecker: dagger.Lazy<FraudChecker>,
    private val payments: PaymentsRepository,
) : ViewModel() {

    fun pay(order: Order) = viewModelScope.launch {
        // Created here on first use, then cached. Off the main thread, because it reads files.
        val checker = withContext(Dispatchers.IO) { fraudChecker.get() }
        payments.pay(order, checker.assess(order))
    }
}
```

`Provider<T>` is different: it asks the graph each time, which returns a new instance for unscoped bindings. Use `Lazy` for "create once, later" and `Provider` for "create many" or to break a dependency cycle.

A **protection proxy** controls whether calls reach the real object:

```kotlin
class ConsentGatedTracker(
    private val real: AnalyticsTracker,
    private val consent: ConsentRepository,
) : AnalyticsTracker {
    override fun track(event: AnalyticsEvent) {
        if (consent.current().analyticsAllowed) real.track(event)
    }
}
```

The interface is the same as the decorator's; the intent differs. A decorator adds behaviour to every call; a proxy decides whether and when the call happens.

A **remote proxy** represents an object in another process. Given an AIDL interface, the build generates a `Stub` (the server side) and a `Stub.Proxy` (the client side):

```text
// IRemoteCounter.aidl
package com.example.counter;

interface IRemoteCounter {
    int increment(int by);
}
```

```kotlin
private val connection = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
        // Same process: returns the real Stub. Other process: returns Stub.Proxy,
        // which writes arguments into a Parcel and calls binder.transact().
        counter = IRemoteCounter.Stub.asInterface(binder)
    }

    override fun onServiceDisconnected(name: ComponentName) {
        counter = null // the remote process died; the proxy is now useless
    }
}

// Each call is a synchronous Binder transaction: never call it on the main thread
// if the service may be slow, and catch RemoteException (DeadObjectException).
suspend fun incrementSafely(by: Int): Int? = withContext(Dispatchers.IO) {
    try {
        counter?.increment(by)
    } catch (e: RemoteException) {
        null
    }
}
```

The remote proxy hides marshalling, but it cannot hide the **distribution**: calls can block, the other process can die, and arguments are copied. A senior answer says that a proxy's interface may look local while its failure modes are not.

### Composite: one tracker that fans out to many

A composite implements the same interface as its children and forwards each operation to all of them. It is how you send one analytics event to several vendors without the caller knowing how many exist.

```kotlin
class CompositeTracker(
    private val children: List<AnalyticsTracker>,
    private val onChildFailure: (Throwable) -> Unit,
) : AnalyticsTracker {

    override fun track(event: AnalyticsEvent) {
        // Failure isolation: one broken SDK must not stop the others.
        for (child in children) {
            try {
                child.track(event)
            } catch (t: Exception) {
                onChildFailure(t)
            }
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
abstract class TrackerBindings {
    @Binds @IntoSet
    abstract fun firebase(impl: FirebaseTrackerAdapter): AnalyticsTracker

    @Binds @IntoSet
    abstract fun product(impl: ProductAnalyticsAdapter): AnalyticsTracker
}

@Module
@InstallIn(SingletonComponent::class)
object TrackerModule {
    @Provides
    @Singleton
    fun tracker(
        children: Set<@JvmSuppressWildcards AnalyticsTracker>,
        consent: ConsentRepository,
        crashReporter: CrashReporter,
    ): AnalyticsTracker =
        ConsentGatedTracker(
            real = CompositeTracker(children.toList(), crashReporter::recordNonFatal),
            consent = consent,
        )
}
```

The result is a small tree: a proxy at the top, a composite below it, adapters at the leaves. Each class does one job. Timber's `Timber.plant(tree)` is the same idea in a popular library: logging calls go to a forest object that forwards them to every planted `Tree`.

### Composite: walking the View tree

Because `ViewGroup` is a `View`, recursive operations are natural. core-ktx gives you `children` and `descendants`:

```kotlin
// Disable every input control under a form while a request is in flight.
fun ViewGroup.setInputsEnabled(enabled: Boolean) {
    descendants
        .filter { it is EditText || it is CompoundButton || it is Button }
        .forEach { it.isEnabled = enabled }
}

// The same recursion written by hand, to show the composite structure.
fun View.countLeaves(): Int =
    if (this is ViewGroup) children.sumOf { it.countLeaves() } else 1
```

The Compose version is composition itself: a `Column` composable takes a content lambda and emits a layout node with children, and you never walk the tree by hand. When you need to reason about the whole tree in Compose (accessibility, tests), you use the **semantics tree**, a parallel composite the test framework queries.

### Bridge: two dimensions that vary independently

Use a bridge when you would otherwise get a class for every combination of two dimensions. Error reporting is a typical case: several kinds of report (non-fatal exception, breadcrumb, performance trace) and several destinations (Logcat in debug, a crash vendor in release, a file for QA builds).

```kotlin
// Implementor: where reports go. Small, low-level interface.
interface ReportSink {
    fun write(level: Int, tag: String, message: String, throwable: Throwable? = null)
}

class LogcatSink : ReportSink {
    override fun write(level: Int, tag: String, message: String, throwable: Throwable?) {
        Log.println(level, tag, message + (throwable?.let { "\n" + Log.getStackTraceString(it) } ?: ""))
    }
}

class CrashVendorSink(private val vendor: CrashVendorAdapter) : ReportSink {
    override fun write(level: Int, tag: String, message: String, throwable: Throwable?) {
        if (throwable != null) vendor.recordException(throwable, mapOf("tag" to tag, "message" to message))
        else vendor.log("$tag: $message")
    }
}

// Abstraction: what features want to say. Holds an implementor, does not subclass it.
abstract class Reporter(protected val sink: ReportSink)

class NonFatalReporter(sink: ReportSink) : Reporter(sink) {
    fun report(feature: String, error: Throwable) =
        sink.write(Log.ERROR, feature, error.message ?: error::class.java.simpleName, error)
}

class BreadcrumbReporter(sink: ReportSink) : Reporter(sink) {
    fun leave(screen: String, action: String) =
        sink.write(Log.INFO, "breadcrumb", "$screen:$action")
}

// Composition root picks the sink per build type; reporters never change.
val sink: ReportSink = if (BuildConfig.DEBUG) LogcatSink() else CrashVendorSink(crashVendor)
val nonFatal = NonFatalReporter(sink)
```

Three reporter kinds and three sinks give six classes instead of nine, and adding a sink does not touch any reporter. The framework example to name is **Media3**: `PlayerView` (the UI abstraction) works with any `Player` implementation (ExoPlayer locally, a cast player remotely, a `ForwardingPlayer` decorator around either), and both sides evolve independently.

> [!NOTE]
> Bridge and adapter look alike in code. The difference is timing and intent: an **adapter** is applied after the fact to make two existing interfaces fit; a **bridge** is designed up front so that two dimensions can vary independently.

### Flyweight: shared Drawable state and the `mutate()` bug

When you load the same drawable resource twice, you get two `Drawable` objects that share one `Drawable.ConstantState` (the parsed path data or bitmap, and some drawing state). That is a flyweight: intrinsic state shared, extrinsic state (bounds, callback) per instance.

```kotlin
val favourite = AppCompatResources.getDrawable(context, R.drawable.ic_star)!!
val rating = AppCompatResources.getDrawable(context, R.drawable.ic_star)!!
// favourite !== rating, but they may share one ConstantState.

// Bug: on some drawable types, tint or alpha lives in the shared state,
// so this can change every star in the app that was loaded from the same resource.
favourite.setTint(Color.RED)

// Fix: mutate() gives this instance its own copy of the state before changing it.
val redStar = AppCompatResources.getDrawable(context, R.drawable.ic_star)!!.mutate()
redStar.setTint(Color.RED)
```

Other flyweights you meet daily:

- **Bitmaps in the image cache.** Coil or Glide keep one decoded bitmap per key and size in the memory cache and hand it to every `ImageView` or composable that shows that image. The bitmap is intrinsic; the scale type and bounds are extrinsic.
- **Material icons in Compose.** `Icons.Filled.Star` is built once and cached in a property; every `Icon(Icons.Filled.Star, tint = ...)` passes size and tint as extrinsic state.
- **Immutable formatters.** `java.time.format.DateTimeFormatter` is immutable and thread-safe, so one shared instance per pattern is correct. `java.text.SimpleDateFormat` is mutable and not thread-safe, so sharing it is a bug.

```kotlin
object Formatters {
    // Safe to share: immutable. A localised formatter (ofLocalizedDate) keeps the locale it was
    // created with, so do not cache that one across a language change.
    val isoDate: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd", Locale.ROOT)
}

// Not safe to share across threads: SimpleDateFormat keeps a mutable Calendar inside.
private val legacy = ThreadLocal.withInitial { SimpleDateFormat("yyyy-MM-dd", Locale.US) }
```

Flyweight differs from object pooling (covered in **Creational Design Patterns**): a pooled object is used by one client at a time and handed back, while a flyweight is shared by many clients at the same time, so it must be immutable or treated as such.

## Pitfalls and interview traps

> [!TRAP]
> **"Adapter, decorator and proxy are the same thing."** They share a shape but differ by intent and interface. Adapter changes the interface. Decorator keeps the interface and adds behaviour. Proxy keeps the interface and controls access (lazily, conditionally or remotely). Facade offers a new, smaller interface over many objects.

> [!TRAP]
> **Assuming `by` delegation routes internal calls through the decorator.** The delegate calls its own methods directly, so a decorator overriding `article()` is bypassed when the inner `refresh()` calls `article()`. If behaviour must apply to internal calls too, it belongs inside the implementation or in a lower layer such as an interceptor.

> [!WARNING]
> **A caching decorator without in-flight de-duplication.** Twenty list items requesting the same avatar or profile fire twenty requests before the first returns. Store the `Deferred` (or a shared flow) under a lock before the first suspension, and run the shared work in a scope no single caller can cancel.

> [!TRAP]
> **Timing a `suspend` method with a dynamic proxy.** The proxied call returns at the first suspension point, so the measured time is close to zero. Use a hand-written decorator or wrap the `Continuation`.

> [!WARNING]
> **Mutating a shared drawable.** Changing alpha or tint on a drawable loaded from a resource without `mutate()` can change other instances that share its `ConstantState`, producing "why did every icon turn red?" bugs. Call `mutate()` before changing state, or use view-level tinting such as `imageTintList` or Compose `Icon(tint = ...)`.

> [!TRAP]
> **"A facade must expose everything the subsystem can do."** A facade covers the common path. Exposing every option of the payments SDK through the repository turns it into a worse copy of the SDK. Keep it small and let rare advanced uses depend on the subsystem directly.

> [!WARNING]
> **Composite without failure isolation.** If one vendor's `track()` throws, a naive loop skips every tracker after it, and the analytics gap is silent. Catch per child and report the failure as a non-fatal.

> [!TRAP]
> **Treating a remote proxy as local.** An AIDL call is a blocking Binder transaction that can throw `DeadObjectException` when the other process dies. Call it off the main thread, catch `RemoteException`, and handle `onServiceDisconnected`.

> [!WARNING]
> **Reflection-based proxies and R8.** An interface used only through `Proxy.newProxyInstance` or `Retrofit.create` can lose methods or generic signatures under R8 full mode. Libraries ship consumer keep rules; your own reflective code needs its own, and a release-build test that exercises it.

## Interview questions

### Q1. Adapter, decorator, proxy and facade all wrap another object. How do you tell them apart?

By intent and by the interface they expose.

An **adapter** converts an interface into the one the client expects: the vendor's `logEvent(name, bundle)` behind your `AnalyticsTracker.track(event)`, or Retrofit's `Call<T>` behind a `suspend` function returning `ApiResult<T>`. A **decorator** exposes the same interface as the wrapped object and adds behaviour such as caching, metrics or logging, and you can stack several. A **proxy** also exposes the same interface but controls access: it creates the real object lazily (`dagger.Lazy`), checks consent, or represents something in another process (AIDL `Stub.Proxy`). A **facade** exposes a new, smaller interface over a whole subsystem, such as a repository over Room, Retrofit and DataStore, or CameraX over Camera2.

A test I use: if the client could swap the wrapper for the wrapped object without code changes, it is a decorator or proxy; if the point is that the client never sees the wrapped API, it is an adapter or facade.

### Q2. How does Kotlin class delegation (`by`) help with these patterns, and what are its limits?

`class Logging(inner: Repo) : Repo by inner` makes the compiler generate a forwarding method for every interface member you do not override. That makes decorators, proxies and adapters that only change one or two methods almost free to write, and it is composition, so you avoid deep inheritance.

The limits: it works only for interfaces; the delegate expression is evaluated once at construction, so delegating to a `var` does not follow reassignment; and there is no self call back into the wrapper. If the inner object calls one of its own methods, your override is bypassed. With inheritance, that internal call would have dispatched to the subclass override. That difference is sometimes an advantage (the inner object's behaviour stays predictable) and sometimes a surprise (metrics miss internal calls).

### Q3. Where does the Android framework itself use the decorator pattern?

`ContextWrapper` is the clearest one: `Activity`, `Service` and `Application` are all `ContextWrapper`s that forward to a base `ContextImpl`, and `ContextThemeWrapper` overrides only theme handling so a subtree can be inflated with a different theme. `DrawableWrapper` and `InsetDrawable` decorate drawables. Okio's `BufferedSource` decorates a raw `Source`, as Java's `BufferedInputStream` decorates an `InputStream`. OkHttp interceptors decorate the call. And the Compose `Modifier` chain is a decorator stack where each modifier wraps the measurement and drawing of what is inside it.

The practical takeaway is that `attachBaseContext` is a decoration point: libraries that changed locales or fonts used it to wrap the Activity's base context, which is why the order of those wrappers once caused bugs.

### Q4. How does `Retrofit.create()` work?

It returns a JVM dynamic proxy. `Proxy.newProxyInstance` generates a class implementing your interface, and every method call goes to Retrofit's `InvocationHandler`. The handler runs `Object` methods and default interface methods directly; for the rest it loads a `ServiceMethod` for the called `Method`: it parses the HTTP annotations and parameter annotations once, chooses a converter for the body and a call adapter for the return type, and caches the result in a concurrent map. Invoking it builds an OkHttp request from the arguments.

For a `suspend` function, the compiled method has a trailing `Continuation` parameter; Retrofit detects it and awaits the call through its coroutine extension rather than returning a `Call`. `validateEagerly(true)` parses every method at `create()` time, which surfaces annotation mistakes early. Because the interface is used only reflectively, it needs keep rules under R8, which Retrofit ships as consumer rules.

> [!SENIOR]
> Mention the cost model: reflection runs once per method, then it is a map lookup. Startup-sensitive apps can call `create()` lazily or validate eagerly only in debug builds, and some teams move to code-generated clients (Ktorfit, generated OpenAPI clients) to avoid reflection entirely.

### Q5. Write a Retrofit adapter that turns errors into a sealed result. What should not be converted?

I would write a `CallAdapter.Factory` that matches `Call<ApiResult<T>>` (which is how Retrofit sees `suspend fun x(): ApiResult<T>`), returns a body type of `T` to the converters, and wraps the call in a `Call<ApiResult<T>>` whose `enqueue` maps outcomes: a 2xx with a body becomes `Success`, a non-2xx becomes `HttpError` with code and error body, and an `IOException` becomes `NetworkError`. The wrapping call is itself a decorator over the original call, forwarding `cancel`, `clone`, `request` and `timeout`.

What should not be converted: anything that is not an `IOException`. A serialisation exception or a mapping bug is a programming error; turning it into "no network" hides it from crash reporting and shows users the wrong message. Cancellation should also keep propagating as cancellation, which happens naturally because the coroutine is already cancelled when OkHttp reports the cancelled call.

### Q6. Write a caching decorator for a repository. How do you prevent duplicate in-flight requests?

Hold a map of cached values and a map of in-flight `Deferred`s, both behind a `Mutex`. On a request, under the lock: return a fresh cached value if there is one; otherwise get or create the in-flight `Deferred` for that key. Release the lock and `await` it. The `Deferred` runs in an application-level scope with a `SupervisorJob`, stores the result in the cache and removes itself from the in-flight map in `finally`.

The important details are storing the `Deferred` **before** the first suspension, so concurrent callers find it; running it in a scope no single caller owns, so one screen closing does not cancel everyone's request; and removing it on failure so the next call retries. For streams, the equivalent is `shareIn` or `stateIn` on an application scope.

> [!SENIOR]
> Add that time-to-live, invalidation on writes, and memory bounds (an `LruCache` with a size function) are part of the design, and that a cache in front of a repository whose source of truth is already Room is usually unnecessary: Room is the cache.

### Q7. What is a facade, and when does a repository facade turn into a god object?

A facade gives callers a small, intention-revealing API over a subsystem with many parts. A repository is the canonical Android facade: the ViewModel calls `observeFeed()` and `refresh()`, and the repository coordinates the DAO, the API, the sync timestamp in DataStore and the transaction. CameraX, WorkManager and Media3's `MediaController` are facades the platform gives you.

It turns into a god object when it grows a method for every use of every caller: a `UserRepository` with forty methods spanning profile, settings, friends and payments. Signs are many unrelated dependencies, tests that need ten fakes, and merge conflicts from several teams. The fix is splitting by use or by aggregate (`ProfileRepository`, `FriendsRepository`), or adding use cases that combine several smaller repositories.

### Q8. Name the kinds of proxy and give an Android example of each.

| Kind | Purpose | Android example |
| --- | --- | --- |
| Virtual | Create an expensive object on first use | `dagger.Lazy<T>`, a `by lazy` wrapper, a lazily initialised SDK |
| Protection | Decide whether a call is allowed | Consent-gated analytics, a feature-flag-gated implementation |
| Remote | Represent an object in another process | AIDL `Stub.Proxy` over Binder, a Retrofit service as a proxy for a server |
| Smart reference or logging | Add bookkeeping on access | A proxy counting calls or measuring time in debug builds |
| Caching | Return stored results instead of calling through | An HTTP cache in OkHttp, an image memory cache |

The common thread is the same interface and controlled access. Retrofit's service object is technically a dynamic proxy that also acts as a remote proxy for the HTTP API.

### Q9. How do AIDL proxies work, and what does the abstraction hide badly?

Compiling an AIDL interface generates an abstract `Stub` class (extends `Binder`, implemented by the service) and a nested `Stub.Proxy` (implements the interface on the client). `Stub.asInterface(binder)` returns the local `Stub` if the binder lives in the same process, otherwise a `Proxy`. Each proxy method writes an interface token and the arguments into a `Parcel`, calls `transact()` with a method code, and reads the reply; on the service side `onTransact()` reads the code and dispatches to your implementation on a Binder thread pool thread.

What it hides badly: calls are synchronous and can block, so they must not run on the main thread for slow services; the other process can die, which surfaces as `DeadObjectException` and `onServiceDisconnected`; arguments are copied, and Binder transactions have a size limit (the buffer is about 1 MB shared across in-flight transactions for a process), so large payloads fail with `TransactionTooLargeException`. Service implementations also run on multiple Binder threads, so they must be thread-safe.

### Q10. How is the View hierarchy an example of the composite pattern? What does it cost?

`ViewGroup` extends `View` and contains child `View`s, so a client treats a leaf and a container identically: `measure`, `layout`, `draw` and `dispatchTouchEvent` are called on the root and recurse. Each container implements the operation by delegating to children, adding its own logic (a `LinearLayout` distributing weight, a `RecyclerView` deciding which children exist at all).

The cost is that work grows with depth and with repeated passes. A `RelativeLayout` or weighted `LinearLayout` can measure children twice, and nesting them multiplies measurements (double taxation), which is why `ConstraintLayout` and flat hierarchies were the advice. Compose keeps the composite shape but enforces single-pass measurement, so the multiplication cannot happen unless you opt into intrinsics.

### Q11. Is the Compose `Modifier` chain a decorator? Why does order matter?

Yes, in effect. Each modifier element wraps the content it is applied to, and Compose builds a chain of `Modifier.Node`s on the layout node in that order. Layout modifiers change the constraints passed inward and the size reported outward; draw modifiers draw before or after the content inside them; pointer input modifiers receive events within their bounds.

Order matters because each layer only sees what the layers inside it produce. `padding(16.dp).background(Red)` leaves the padding unpainted; `background(Red).padding(16.dp)` paints it. `clickable().padding()` makes the padding clickable; `padding().clickable()` does not. `size(48.dp).padding(8.dp)` gives 32 dp of content; the reverse gives 48 dp of content inside a 64 dp box. Reading the chain top to bottom as "outermost first" answers most of these questions.

### Q12. What is the bridge pattern and how does it differ from adapter? Give an Android example.

A bridge separates an abstraction from its implementation so both can vary independently, joining two hierarchies by composition instead of multiplying subclasses. Media3 is the cleanest example: `PlayerView` and `MediaSession` are written against the `Player` interface, and implementations range from ExoPlayer to a cast player to a `ForwardingPlayer` that decorates another player. The Compose runtime and its `Applier` are another: the same composition engine drives the Android `LayoutNode` tree or a completely different node type.

An adapter is applied after the fact to make an existing interface fit another; a bridge is designed in from the start to keep two dimensions independent. In code they can look the same (a class holding an interface), so the answer is about intent and timing.

### Q13. What is the flyweight pattern? Give Android examples and the classic bug.

A flyweight shares fine-grained objects among many users, keeping the shared (intrinsic) state inside the object and passing the per-use (extrinsic) state in from outside. Android examples: drawables loaded from the same resource share a `Drawable.ConstantState`; image loaders keep one decoded bitmap per key and size and hand it to every view showing it; Compose's `Icons.Filled.*` are built once and tinted per use; immutable `DateTimeFormatter`s are shared.

The classic bug is mutating shared state: calling `setAlpha` or `setTint` on a drawable without `mutate()` can change every other instance that shares its constant state. The general rule is that a flyweight must be immutable, or every user must copy before changing it.

### Q14. How would you integrate a third-party SDK so it can be replaced later?

Define an interface in a small API module that speaks in your terms (`AnalyticsTracker.track(AnalyticsEvent)`, `CrashReporter.recordNonFatal(Throwable)`), then implement it with an adapter in a separate module that is the only one depending on the SDK. Bind it with DI at the app module. Keep the mapping logic (names, parameter types, limits, consent) in the adapter and unit-test it with a fake SDK wrapper where possible.

Then add the structural pieces around it as needed: a composite if several vendors receive the same events, a consent proxy at the top, a decorator for sampling or debug logging. Features depend only on the API module, so replacing the vendor is one module change and a DI binding, and the build graph proves no one else imports the SDK.

> [!SENIOR]
> Add the organisational side: put an owner on the adapter module, make the event schema a reviewed contract (a sealed hierarchy or a generated catalogue), and enforce the boundary with a lint or dependency rule so a new feature cannot import the vendor SDK directly.

### Q15. You stack logging, metrics, caching and authentication around a client. In what order, and why?

Order decides what each layer sees, so I decide it per question I want answered. For a repository: metrics outside the cache measure user-perceived latency (hits included), metrics inside measure only backend calls. Logging is usually outermost so every call is visible, cache hits included; to see each retry, log inside the retry layer. For HTTP, authentication belongs close to the network (an OkHttp interceptor or `Authenticator`) so every retry gets a fresh token, and a cache must sit outside retry logic so a cached response is not retried.

In OkHttp terms: application interceptors run once per call and see the original request; network interceptors run per network attempt, after redirects and the cache, and see the request that actually goes on the wire. Logging as an application interceptor shows one entry per call; as a network interceptor it shows each redirect and the real headers.

### Q16. When is a dynamic proxy the right tool, and when is it not?

It is right when you need uniform behaviour across many methods of an interface you do not want to hand-write: generating API clients from annotations (Retrofit), test fakes that record calls, or debug-only tracing of a large interface. It is wrong for most app code: it is reflection, it is invisible to static analysis and R8 without keep rules, it handles `suspend` functions poorly (the call returns at the first suspension), and the errors surface at runtime instead of compile time.

In Kotlin, `by` delegation plus a handful of overrides covers most cases a dynamic proxy would, with type safety, and code generation (KSP) covers the rest at build time.

### Q17. Design the networking and data stack of a large app using structural patterns. Where does each concern go?

From the outside in: features depend on **repository facades** that expose domain types and flows. Behind each repository, **decorators** add caching or metrics where the database is not already the source of truth. The repository uses a Retrofit service, which is a **dynamic proxy** with a **call adapter** producing sealed results and **converters** adapting JSON to DTOs; mappers adapt DTOs to domain models at the boundary. Below Retrofit, OkHttp interceptors (decorators and a chain of responsibility) handle headers, auth refresh, logging and the HTTP cache. Analytics and crash reporting are **adapters** over vendor SDKs, combined with a **composite** and gated by a consent **proxy**. Expensive SDKs are injected through **virtual proxies** (`dagger.Lazy`) to keep them off the startup path.

> [!SENIOR]
> A senior answer then talks about boundaries: which Gradle module owns each piece (API modules with interfaces, implementation modules with vendors), how the DI graph assembles decorator stacks in one place, and how the team enforces it (module dependency rules, review checklists), because the patterns only help if the boundaries hold as fifty engineers add code.

## Problem solving

### Problem 1: Test that a caching decorator de-duplicates concurrent requests

Write a test proving that three concurrent calls to `CachingArticleRepository.article("42")` make exactly one call to the inner repository, that a later call within the TTL is served from cache, and that a call after the TTL fetches again. The test must not use real time.

#### Solution

Use `runTest` so `delay` uses virtual time, pass `backgroundScope` as the decorator's scope (it is cancelled automatically at the end of the test), and drive the clock from the test scheduler.

```kotlin
class FakeArticleRepository : ArticleRepository {
    var calls = 0
        private set

    override fun observeFeed(): Flow<List<Article>> = emptyFlow()
    override suspend fun refresh() = Unit

    override suspend fun article(id: String): Article {
        calls++
        delay(100) // simulate network latency in virtual time
        return Article(id = id, title = "Title $id")
    }
}

class CachingArticleRepositoryTest {

    @Test
    fun `concurrent requests share one fetch and later calls hit the cache`() = runTest {
        val fake = FakeArticleRepository()
        val repo = CachingArticleRepository(
            inner = fake,
            scope = backgroundScope,
            clock = { testScheduler.currentTime },
            ttlMillis = 1_000,
        )

        val results = List(3) { async { repo.article("42") } }.awaitAll()

        assertEquals(1, fake.calls)
        assertTrue(results.all { it.id == "42" })

        advanceTimeBy(500)
        repo.article("42")
        assertEquals(1, fake.calls) // within TTL: cache hit

        advanceTimeBy(1_000)
        repo.article("42")
        assertEquals(2, fake.calls) // TTL expired: fetched again
    }
}
```

Why this design works: the three `async` blocks start, the first takes the lock and stores the in-flight `Deferred`, and the other two find it and await it. `backgroundScope` stands in for the application scope with no leak between tests. Driving the clock from `testScheduler.currentTime` keeps TTL logic deterministic. Complexity of each lookup is O(1) plus lock contention; the lock is held only for map operations, never across the network call.

A useful extra test: make the fake throw on the first call and verify that the error reaches all waiting callers and that the next call retries (the `finally` block removed the in-flight entry). For that test, give the decorator its own supervisor, `CoroutineScope(backgroundScope.coroutineContext + SupervisorJob(backgroundScope.coroutineContext.job))`: `runTest` fails the test when a coroutine launched directly in `backgroundScope` fails.

### Problem 2: Make an analytics pipeline vendor-independent, consent-aware and failure-isolated

Your app calls `FirebaseAnalytics.getInstance(context).logEvent(...)` directly in 120 places. Product wants a second vendor, legal requires that nothing is sent before consent, and one vendor's SDK has crashed in production when given a long string. Design the replacement and the migration.

#### Solution

The structure is adapter at the leaves, composite in the middle, proxy at the top:

```kotlin
// api module
data class AnalyticsEvent(val name: String, val params: Map<String, Any> = emptyMap())
fun interface AnalyticsTracker { fun track(event: AnalyticsEvent) }

// adapters, one module per vendor
class FirebaseTrackerAdapter @Inject constructor(
    private val firebase: FirebaseAnalytics,
) : AnalyticsTracker { /* sanitises names and lengths, builds a Bundle */ }

class ProductAnalyticsAdapter @Inject constructor(
    private val client: ProductAnalyticsClient,
) : AnalyticsTracker { /* maps to the second vendor's API */ }

// composition root
@Provides @Singleton
fun tracker(
    children: Set<@JvmSuppressWildcards AnalyticsTracker>,
    consent: ConsentRepository,
    crash: CrashReporter,
): AnalyticsTracker = ConsentGatedTracker(
    real = CompositeTracker(children.toList(), crash::recordNonFatal),
    consent = consent,
)
```

Design decisions to state:

- **Sanitising lives in each adapter**, because each vendor has different limits; the long-string crash is fixed once, in one class, with a unit test.
- **The composite catches per child**, so one vendor's failure does not drop events for the others, and the failure is visible as a non-fatal.
- **Consent is a proxy at the top**, so no adapter can forget it. If events before consent must be kept and replayed, the proxy can buffer a bounded queue instead of dropping.
- **Threading**: if a vendor SDK does disk I/O on the calling thread, the adapter moves it to a background dispatcher; callers must be able to call `track` from the main thread.

Migration: introduce the interface and bind it first, with the composite holding only the Firebase adapter (no behaviour change). Replace the 120 call sites mechanically, feature by feature, using a structural search or IDE refactoring, and add a lint rule that flags new imports of `FirebaseAnalytics` outside the adapter module. Add the second vendor's adapter last, behind a remote flag, so it can be turned off without a release.

### Problem 3: Every star icon turns red

A product list shows a star icon on each row. Tapping "favourite" on one row calls `binding.star.drawable.setTint(Color.RED)`, and after scrolling, stars on other rows (and on another screen) appear red too. Explain both causes and fix them.

#### Solution

There are two flyweight-style sharing effects at once.

1. **Shared drawable state.** Drawables inflated from the same resource can share a `ConstantState`. On some drawable types the tint is stored there, so tinting one instance tints all of them, including on other screens.
2. **View recycling.** `RecyclerView` reuses the same `ImageView` for different rows. Even with a private drawable, a row bound later inherits the red tint unless `onBindViewHolder` sets the tint for **every** row, favourite or not.

```kotlin
override fun onBindViewHolder(holder: ProductViewHolder, position: Int) {
    val item = getItem(position)
    holder.binding.title.text = item.title
    // Extrinsic state set on every bind, through the view, not the shared drawable.
    val tint = if (item.isFavourite) R.color.favourite else R.color.icon_default
    ImageViewCompat.setImageTintList(
        holder.binding.star,
        ContextCompat.getColorStateList(holder.itemView.context, tint),
    )
}
```

Tinting through the view (`imageTintList`) keeps the shared drawable untouched; if you must change the drawable itself, call `mutate()` first. Deriving the tint from the bound model on every bind (state in the model, not in the view) fixes the recycling half. In Compose the same bug cannot happen this way, because `Icon(Icons.Filled.Star, tint = ...)` passes tint as a parameter on every composition, which is the flyweight pattern applied correctly.

## Recap

- Adapter changes the interface, decorator adds behaviour behind the same interface, proxy controls access behind the same interface, facade offers a smaller interface over a subsystem.
- Kotlin `by` delegation makes wrappers cheap, but the delegate is fixed at construction and internal calls do not route back through the wrapper.
- Put every third-party SDK behind your own interface with an adapter in its own module; Retrofit `CallAdapter`s and `RecyclerView.Adapter` are the framework's adapters.
- Stack decorators at the composition root and choose their order deliberately; caching decorators must de-duplicate in-flight work in a scope no caller owns.
- `Retrofit.create()` is a JVM dynamic proxy with per-method caching; dynamic proxies need keep rules and mis-time `suspend` calls. AIDL `Stub.Proxy` is a remote proxy whose failures are not local.
- `dagger.Lazy` is a virtual proxy for expensive dependencies; consent and feature flags are protection proxies.
- The View tree and the Compose node tree are composites; the `Modifier` chain is a decorator stack read outermost first. A composite of trackers must isolate failures.
- Media3's `PlayerView` with any `Player`, and the Compose runtime with an `Applier`, are bridges.
- Flyweights must be immutable or copied before change: call `mutate()` on shared drawables and set extrinsic state on every bind.
