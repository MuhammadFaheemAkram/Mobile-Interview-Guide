---
title: Callbacks, RxJava & Coroutine Interop
summary: Wrapping one-shot callbacks with suspendCancellableCoroutine and listeners with callbackFlow, bridging futures and Play Services Tasks, exposing coroutines to Java, the RxJava essentials interviewers still ask (types, schedulers, subscribeOn versus observeOn, disposables, backpressure), mapping Rx operators to Flow, kotlinx-coroutines-rx3, and a migration strategy for a large Rx codebase.
level: advanced
tags: [android, kotlin, coroutines, callbackflow, rxjava, interop, migration, futures]
checked: 2026-12-23
---

## Overview

Most of the Android platform and many SDKs predate coroutines. Location, sensors, Bluetooth, billing, camera, maps and analytics SDKs speak callbacks, listeners, `ListenableFuture` or Play Services `Task`. Many large apps were also built on RxJava between roughly 2015 and 2020 and still have thousands of Rx chains. A senior Android engineer is expected to do three things well:

1. **Wrap** callback APIs into suspend functions and flows correctly: resume exactly once, propagate cancellation to the SDK, unregister listeners, and choose a buffering policy.
2. **Read and reason about RxJava** when an interviewer or an existing codebase uses it: the five types, schedulers, `subscribeOn` versus `observeOn`, disposal, backpressure and error handling.
3. **Plan a migration** from Rx to coroutines in an app that cannot stop shipping: where to start, how to bridge, how to keep behaviour identical, and how to know you are done.

The Coroutines Under the Hood topic owns the internals of `suspendCancellableCoroutine`; this topic owns how to apply it, plus everything at the boundary between coroutine code and the rest of the world.

## How it works under the hood

### Four shapes of asynchronous API, four bridges

| API shape | Example | Coroutine form | Bridge |
| --- | --- | --- | --- |
| One-shot callback | `Geocoder.getFromLocation(..., listener)`, a billing query | `suspend fun` | `suspendCancellableCoroutine` |
| Listener with register and unregister | `SensorManager`, `LocationCallback`, a chat SDK's message listener | `Flow<T>` | `callbackFlow` with `awaitClose { unregister }` |
| Future or task | `ListenableFuture` (CameraX, WorkManager), Play Services `Task`, `CompletableFuture` | `suspend fun` | `.await()` extensions from kotlinx-coroutines modules |
| Reactive stream | RxJava `Observable`, `Flowable`, `Single` | `Flow<T>` or `suspend fun` | kotlinx-coroutines-rx3 (`asFlow`, `await`, `asObservable`, `rxSingle`) |

Each bridge has to answer the same four questions: who resumes or emits, on which thread, what happens if the coroutine is cancelled first, and what happens if the callback fires more than once or never.

### One-shot callbacks: the checklist

```kotlin
suspend fun <T> awaitSdkCall(): T = suspendCancellableCoroutine { cont ->
    val handle = sdk.start(object : SdkCallback<T> {
        override fun onSuccess(value: T) { cont.resume(value) }
        override fun onError(error: Throwable) { cont.resumeWithException(error) }
    })
    cont.invokeOnCancellation { handle.cancel() }   // cancellation reaches the SDK
}
```

The checklist interviewers want to hear:

- **Use `suspendCancellableCoroutine`, not `suspendCoroutine`.** The latter ignores cancellation: the caller stays suspended until the SDK answers, even if its screen is gone.
- **Propagate cancellation** with `invokeOnCancellation`. If the SDK has no cancel, at least unregister the callback so it does not hold the continuation (and everything it captures) alive.
- **Resume exactly once.** A second `resume` throws `IllegalStateException`. SDKs that call `onSuccess` then `onComplete`, or retry internally, need a guard (`if (cont.isActive)`, or an `AtomicBoolean` when callbacks can race on two threads).
- **Never block a callback thread waiting for the coroutine.** Resume and return.
- **Bound the wait.** An SDK that never calls back suspends the caller forever; wrap calls in `withTimeout` at the call site or inside the wrapper.
- **Resources delivered by a callback** (a cursor, a connection) need `cont.resume(value) { _, v, _ -> v.close() }` so they are closed if cancellation wins the race and the value is never used.
- **The thread does not matter to the caller.** The continuation resumes through the caller's dispatcher, so a callback on an SDK thread still resumes the coroutine on main if that is where it was suspended.

### Multi-shot listeners: `callbackFlow`

`callbackFlow { }` creates a cold flow. Each collector runs the block in a `ProducerScope`, which is a `CoroutineScope` plus a `SendChannel`. The listener sends values into the channel with `trySend` (non-suspending, safe from any thread), and the collector receives them in its own context.

```mermaid
sequenceDiagram
  participant C as Collector
  participant F as callbackFlow
  participant S as SDK
  C->>F: collect starts the block
  F->>S: register listener
  F->>F: awaitClose suspends the block
  S->>F: callback on SDK thread, trySend value
  F->>C: value delivered in collector context
  C->>F: collector cancelled or scope ends
  F->>S: awaitClose lambda unregisters listener
```

The rules:

- **`awaitClose { unregister() }` is mandatory.** If the block returns without it, `callbackFlow` throws `IllegalStateException` telling you to use `awaitClose`. It suspends until the flow is closed or the collector is cancelled, then runs the lambda: that is where the listener is removed.
- **Errors close the channel.** Inside the listener's error callback, call `close(exception)`; the collector sees the exception. Do not throw from a callback on an SDK thread.
- **Buffering is part of the API.** The channel defaults to `Channel.BUFFERED` (64 elements). When the buffer is full, `trySend` fails and the value is dropped silently unless you check the result. Choose explicitly by applying `.buffer(capacity, onBufferOverflow)` or `.conflate()` right after `callbackFlow`; the operator fuses into the underlying channel rather than adding a second one.
- **Cold means one registration per collector.** Two collectors register two listeners. To share one registration, use `shareIn` or `stateIn` in a long-lived scope.
- **`trySendBlocking`** gives backpressure to a callback that arrives on a background thread you are allowed to block. Never use it from a main-thread callback.

| Data | Overflow policy | Why |
| --- | --- | --- |
| Location fix, sensor reading, connectivity state | `conflate()` | Only the latest matters |
| Chat messages, purchases, analytics events | `buffer(Channel.UNLIMITED)` or a large buffer with monitoring | Every item matters, volume is bounded |
| High-rate stream that must be lossless | `trySendBlocking` from an owned background thread | Backpressure to the producer |

### Futures and tasks

kotlinx.coroutines ships `await()` bridges for the common future types. Each is cancellable in both directions where the future supports it.

| Type | Artifact | Suspend bridge | Reverse bridge |
| --- | --- | --- | --- |
| `CompletableFuture`, `CompletionStage` | `kotlinx-coroutines-core` (JVM) | `kotlinx.coroutines.future.await()` | `scope.future { }`, `Deferred.asCompletableFuture()` |
| Guava `ListenableFuture` | `kotlinx-coroutines-guava` | `kotlinx.coroutines.guava.await()` | `scope.future { }` (guava), `Deferred.asListenableFuture()` |
| Play Services `Task` | `kotlinx-coroutines-play-services` | `Task.await()`, also an overload taking a `CancellationTokenSource` | `Deferred.asTask()` |

AndroidX libraries increasingly offer suspend versions directly (WorkManager has `await()` on its operations, CameraX added suspend helpers), so check before writing a bridge.

### Exposing coroutine code to Java

A Kotlin `suspend fun load(): User` compiles to `Object load(Continuation<? super User>)`. Java callers can technically implement a `Continuation`, but it is unidiomatic and error-prone. If a module has Java callers (an SDK, a legacy feature, a Java team), expose a Java-friendly facade:

- A `CompletableFuture` or `ListenableFuture` via `scope.future { load() }`; cancelling the future cancels the coroutine.
- A callback API returning a handle with `cancel()`.
- For streams, a listener registration returning `AutoCloseable` that cancels a collecting `Job`.

Keep the facade thin and in its own file, and keep the Kotlin API as the source of truth.

### RxJava essentials

RxJava 3 is the current major version. The types:

| Type | Emits | Terminal events | Coroutine equivalent |
| --- | --- | --- | --- |
| `Observable<T>` | 0..N | `onComplete` or `onError` | `Flow<T>` |
| `Flowable<T>` | 0..N with backpressure (Reactive Streams `Publisher`) | `onComplete` or `onError` | `Flow<T>` (backpressure by suspension) |
| `Single<T>` | exactly 1 | success or `onError` | `suspend fun (): T` |
| `Maybe<T>` | 0 or 1 | success, `onComplete` or `onError` | `suspend fun (): T?` |
| `Completable` | nothing | `onComplete` or `onError` | `suspend fun ()` |

**Schedulers** are Rx's dispatchers: `Schedulers.io()` (unbounded cached pool for blocking I/O), `Schedulers.computation()` (one thread per core for CPU work), `Schedulers.single()`, `Schedulers.newThread()`, `Schedulers.trampoline()` (current thread, queued), `Schedulers.from(executor)`, and RxAndroid's `AndroidSchedulers.mainThread()`.

**`subscribeOn` versus `observeOn`.** This is the most asked Rx question.

- `subscribeOn(s)` decides on which scheduler the **subscription** happens, which for most sources is where the source does its work. It affects the chain upstream of it. Only the one closest to the source has an effect on where the source runs; adding more further down mostly changes nothing (they only shift where the subscription call travels).
- `observeOn(s)` switches the thread for everything **downstream** of it. Each `observeOn` switches again.

```mermaid
flowchart LR
  A["Source: api.fetch"] --> B["map: parse"]
  B --> C["subscribeOn io"]
  C --> D["observeOn mainThread"]
  D --> E["map: toUiModel"]
  E --> F["subscribe: render"]
  C -.->|"source and parse run on io"| A
  D -.->|"toUiModel and render run on main"| E
```

**Disposables.** `subscribe()` returns a `Disposable`; disposing it unsubscribes and releases the chain. Android code collects them in a `CompositeDisposable` and calls `clear()` in `onCleared`, `onDestroyView` or `onStop`. Forgetting to dispose is the Rx version of a leaked coroutine, and there is no structure to catch it: nothing cancels a subscription automatically.

**Backpressure.** `Observable` has none: a fast producer on one thread and a slow `observeOn` consumer grows an unbounded queue until `OutOfMemoryError`. `Flowable` implements Reactive Streams request-n: subscribers request a number of items, and sources that cannot slow down need a strategy (`onBackpressureBuffer`, `onBackpressureDrop`, `onBackpressureLatest`, or `toFlowable(BackpressureStrategy.LATEST)`). Flow gets backpressure for free because `emit` suspends until the collector is ready, with `buffer` and `conflate` as explicit opt-outs.

**Hot sources.** `PublishSubject` (no replay), `BehaviorSubject` (latest value, like `StateFlow` but without equality conflation and allowing no initial value), `ReplaySubject`, and `share()`, `publish().refCount()`, `replay(1).refCount()` to multicast a cold source.

**Errors.** `onError` is terminal: the stream is over. Handling operators: `onErrorReturn`, `onErrorResumeNext`, `retry`, `retryWhen`. A subscriber without an `onError` lambda turns errors into `OnErrorNotImplementedException`, which goes to `RxJavaPlugins`' error handler and crashes. Errors that occur after disposal cannot be delivered and become `UndeliverableException`; apps typically install `RxJavaPlugins.setErrorHandler` to log the expected ones (interrupted I/O after dispose) instead of crashing.

**The Rx contract.** `onNext` calls are serialised: an operator never receives two concurrent `onNext` calls. Custom sources must honour it (`Observable.create` with `serialize()` when emitting from several threads).

### Mapping Rx to Flow and coroutines

| RxJava | Coroutines and Flow | Note |
| --- | --- | --- |
| `Single.fromCallable { }` | `suspend fun` | One-shot work is just a suspend call |
| `Observable.create { emitter -> }` | `callbackFlow { trySend(); awaitClose { } }` | Cleanup in `awaitClose`, like `emitter.setCancellable` |
| `subscribeOn(io)` | `flowOn(io)` or `withContext(io)` inside the source | `flowOn` affects upstream only |
| `observeOn(main)` | Collect in a main-thread scope | No operator needed: the collector's context decides |
| `map`, `filter`, `take`, `skip`, `distinctUntilChanged`, `debounce`, `sample` | Same names | `debounce` and `sample` take a duration or milliseconds |
| `flatMap` | `flatMapMerge` (concurrency limit, default 16) | `Observable.flatMap` is unbounded by default; `Flowable`'s default is 128 |
| `concatMap` | `flatMapConcat` | |
| `switchMap` | `flatMapLatest` or `mapLatest` | |
| `combineLatest` | `combine` | |
| `zip` | `zip` | |
| `merge` | `merge` | |
| `startWith(x)` | `onStart { emit(x) }` | |
| `doOnNext`, `doOnSubscribe`, `doFinally` | `onEach`, `onStart`, `onCompletion` | |
| `onErrorReturn`, `onErrorResumeNext` | `catch { emit(fallback) }`, `catch { emitAll(other) }` | `catch` only sees upstream errors |
| `retryWhen` | `retryWhen { cause, attempt -> }` | Suspend predicate can `delay` for backoff |
| `throttleFirst` | No built-in; a small custom operator | |
| `share()`, `replay(1).refCount()` | `shareIn(scope, WhileSubscribed())`, `stateIn(...)` | Needs an explicit scope |
| `BehaviorSubject` | `MutableStateFlow` | StateFlow requires an initial value and skips equal values |
| `PublishSubject` | `MutableSharedFlow()` | |
| `CompositeDisposable.clear()` | Cancel the scope (automatic with `viewModelScope`) | Structured concurrency replaces manual bookkeeping |
| `Flowable` backpressure strategies | Suspension, `buffer`, `conflate` | |
| `Single.zip(a, b)` | `coroutineScope { awaitAll(async { a() }, async { b() }) }` or two `async` | |
| `timeout` | `withTimeout`, or `timeout` on Flow (preview operator) | |

### What changes semantically

The table makes migration look mechanical; these differences are where bugs appear:

- **Lifetime.** Rx subscriptions live until disposed. Coroutines live until their scope ends. Code that "forgot to dispose" and accidentally kept a background sync alive will stop when ported to `viewModelScope`. That is usually a fix but can change behaviour.
- **Threading defaults.** Rx without `subscribeOn` runs synchronously on the subscribing thread. A Flow without `flowOn` runs in the collector's context. Both mean "on main" in UI code; neither is automatically off main.
- **Error type and cancellation.** Rx disposal is silent; coroutine cancellation is a `CancellationException` that generic `catch (e: Exception)` blocks can swallow. Ported Rx `onErrorReturn` logic written as broad `catch` blocks must rethrow cancellation.
- **Equality.** A `BehaviorSubject` emits every `onNext`, including equal values; `StateFlow` drops equal consecutive values. A UI that relied on re-emitting the same value to "refresh" will stop refreshing.
- **Concurrency of `flatMap`.** `Observable.flatMap` subscribes to all inner sources at once (unbounded by default; `Flowable.flatMap` allows 128). Flow's `flatMapMerge` defaults to 16 concurrent inner flows.
- **Synchronous emission.** Some Rx sources emit during `subscribe`. A `StateFlow` emits its current value on collection, which is similar to `BehaviorSubject` but not to `PublishSubject`.

### kotlinx-coroutines-rx3

The bridge library converts in both directions so old and new code can coexist:

| Direction | Function |
| --- | --- |
| Rx to suspend | `SingleSource.await()`, `MaybeSource.awaitSingleOrNull()`, `CompletableSource.await()`, `ObservableSource.awaitFirst()` and friends |
| Rx to Flow | `ObservableSource.asFlow()`, `Flowable.asFlow()` (via kotlinx-coroutines-reactive) |
| Suspend to Rx | `rxSingle { }`, `rxMaybe { }`, `rxCompletable { }` |
| Coroutine producer to Rx | `rxObservable { send(x) }`, `rxFlowable { send(x) }` |
| Flow to Rx | `Flow.asObservable()`, `Flow.asFlowable()` |
| Schedulers | `Scheduler.asCoroutineDispatcher()`, `CoroutineDispatcher.asScheduler()` |

Cancellation and disposal are connected: disposing an `rxSingle` cancels its coroutine, cancelling a coroutine that is `await`ing a `Single` disposes the subscription. `rxSingle` and friends run in `GlobalScope`-like fashion with the given context (default `Dispatchers.Default`), because an Rx subscription has no parent scope; the subscription's disposal is what ends it.

### Migration strategy for a large Rx codebase

```mermaid
flowchart TD
  A["Freeze: new code uses coroutines, lint blocks new Rx"] --> B["Bridge at the boundaries with kotlinx-coroutines-rx3"]
  B --> C["Data layer first: suspend and Flow APIs, Rx adapters for old callers"]
  C --> D["Feature by feature: ViewModels move to StateFlow, delete adapters"]
  D --> E["Cross-cutting last: event buses, schedulers in DI, RxJavaPlugins handler"]
  E --> F["Remove RxJava dependency, keep a guard in lint"]
```

1. **Stop the bleeding.** New code uses coroutines and Flow. A lint or detekt rule (or a dependency rule in convention plugins) flags new Rx imports outside an allow-list.
2. **Bridge at the seams.** Use rx3 interop at module boundaries so no team has to migrate in lock-step.
3. **Inside out, by default.** Convert data sources and repositories first: they have the fewest callers per change and the most test coverage. Each converted repository exposes `Flow`/`suspend` as its primary API and temporary `asObservable()`/`rxSingle` adapters for existing callers, marked `@Deprecated` with a `ReplaceWith`.
4. **Feature by feature at the top.** Migrate a ViewModel only when its dependencies are already coroutine-native, so it never needs adapters going down. Its tests switch from `TestScheduler`/`TestObserver` to `runTest` and Turbine.
5. **Cross-cutting pieces last.** Event buses built on `PublishSubject`, scheduler providers in DI, `RxJavaPlugins` hooks, and custom operators.
6. **Measure.** Track the number of Rx imports per module and the number of adapter call sites on a dashboard; a migration without a visible burndown stalls.
7. **Remove the dependency** and keep the lint rule.

The opposite order (outside in: UI first) is useful when the UI layer is being rewritten anyway, for example during a Compose migration, because ViewModels exposing `StateFlow` fit Compose directly. Then the ViewModel uses `asFlow()`/`await()` on Rx repositories until those migrate.

## Code examples

### One-shot callback: `Geocoder` on API 33+

```kotlin
import android.location.Address
import android.location.Geocoder
import android.os.Build
import androidx.annotation.RequiresApi
import java.io.IOException
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.*

class AddressLookup(private val geocoder: Geocoder, private val io: CoroutineDispatcher) {

    suspend fun addressFor(lat: Double, lng: Double): Address? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            withTimeoutOrNull(5_000) { geocodeAsync(lat, lng) }     // the platform has no cancel
        } else {
            withContext(io) {                                       // old API blocks: move it off main
                @Suppress("DEPRECATION")
                geocoder.getFromLocation(lat, lng, 1)?.firstOrNull()
            }
        }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private suspend fun geocodeAsync(lat: Double, lng: Double): Address? =
        suspendCancellableCoroutine { cont ->
            geocoder.getFromLocation(lat, lng, 1, object : Geocoder.GeocodeListener {
                override fun onGeocode(addresses: MutableList<Address>) {
                    if (cont.isActive) cont.resume(addresses.firstOrNull()) { _, _, _ -> }
                }
                override fun onError(errorMessage: String?) {
                    if (cont.isActive) cont.resumeWithException(IOException(errorMessage ?: "geocode failed"))
                }
            })
            // No way to cancel the platform request: we just stop waiting for it.
        }
}
```

Two practical points. The listener-based Geocoder overload exists from API 33; on older versions the synchronous call blocks and must run on an IO dispatcher. And because the platform request cannot be cancelled, the timeout only stops the caller waiting: the result arrives later and is discarded by the `isActive` guard.

### A sensor listener as a conflated Flow

```kotlin
fun SensorManager.readings(sensorType: Int, periodUs: Int = SensorManager.SENSOR_DELAY_UI): Flow<FloatArray> =
    callbackFlow {
        val sensor = getDefaultSensor(sensorType)
            ?: run { close(IllegalStateException("No sensor of type $sensorType")); return@callbackFlow }

        val listener = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) {
                trySend(event.values.copyOf())       // copy: the platform reuses the array
            }
            override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit
        }
        registerListener(listener, sensor, periodUs)
        awaitClose { unregisterListener(listener) }
    }.conflate()                                     // UI wants the latest reading only
```

Note the early `return@callbackFlow` after `close`: when the sensor is missing, the block ends without registering anything. That is the one case where returning without `awaitClose` is fine, because the channel is already closed.

### A listener with errors and an explicit buffer

```kotlin
interface ChatSdk {
    fun addMessageListener(listener: MessageListener): Registration
}
interface MessageListener {
    fun onMessage(message: ChatMessage)
    fun onDisconnected(cause: Throwable)
}
fun interface Registration { fun remove() }

fun ChatSdk.messages(): Flow<ChatMessage> = callbackFlow {
    val registration = addMessageListener(object : MessageListener {
        override fun onMessage(message: ChatMessage) {
            val result = trySend(message)
            if (result.isFailure && !result.isClosed) {
                // Buffer full: never silently lose chat messages.
                close(IllegalStateException("Message buffer overflow"))
            }
        }
        override fun onDisconnected(cause: Throwable) {
            close(cause)                               // the collector sees the exception
        }
    })
    awaitClose { registration.remove() }
}.buffer(capacity = 1_000)                             // fused into the callbackFlow channel
```

### Futures and Play Services tasks

```kotlin
import kotlinx.coroutines.guava.await
import kotlinx.coroutines.tasks.await

// CameraX: ListenableFuture -> suspend
suspend fun cameraProvider(context: Context): ProcessCameraProvider =
    ProcessCameraProvider.getInstance(context).await()

// Play Services: Task -> suspend, with cancellation forwarded via a token
suspend fun currentLocation(client: FusedLocationProviderClient): Location? {
    val cancellation = CancellationTokenSource()
    return client
        .getCurrentLocation(Priority.PRIORITY_BALANCED_POWER_ACCURACY, cancellation.token)
        .await(cancellation)               // cancelling the coroutine cancels the token
}
```

### Exposing a suspend API to Java callers

```kotlin
// close() is redeclared without a checked exception, so Java callers need no try/catch.
fun interface Subscription : AutoCloseable { override fun close() }

class UserService(
    private val repo: UserRepository,
    private val scope: CoroutineScope,       // owned by whoever owns the service
) {
    // Kotlin API: the source of truth.
    suspend fun user(id: String): User = repo.user(id)

    // Java facade: a CompletableFuture; cancel(true) on it cancels the coroutine.
    fun userAsync(id: String): CompletableFuture<User> = scope.future { user(id) }

    // Java facade for a stream: returns a handle Java code closes.
    fun observeUser(id: String, listener: Consumer<User>): Subscription {
        val job = scope.launch(Dispatchers.Main.immediate) {
            repo.observeUser(id).collect { listener.accept(it) }
        }
        return Subscription { job.cancel() }
    }
}
```

```java
// Java caller
CompletableFuture<User> future = userService.userAsync("42");
future.thenAcceptAsync(this::render, ContextCompat.getMainExecutor(context));   // render on main

Subscription handle = userService.observeUser("42", this::render);
// later, e.g. in onStop:
handle.close();
```

### A typical RxJava chain, for reading legacy code

```kotlin
class LegacyProfileViewModel(
    private val api: ProfileApiRx,                 // fun profile(id: String): Single<ProfileDto>
    private val dao: ProfileDaoRx,                 // fun observe(id: String): Flowable<ProfileEntity>
) : ViewModel() {

    private val disposables = CompositeDisposable()
    val state = MutableLiveData<ProfileUi>()

    fun load(id: String) {
        disposables += dao.observe(id)             // += is RxKotlin's operator for add()
            .map(ProfileEntity::toUi)              // off main: before observeOn
            .subscribeOn(Schedulers.io())
            .observeOn(AndroidSchedulers.mainThread())
            .subscribe(state::setValue) { e -> Log.w("Profile", "observe failed", e) }

        disposables += api.profile(id)
            .flatMapCompletable { dto -> dao.upsert(dto.toEntity()) }
            .subscribeOn(Schedulers.io())
            .retry(2)
            .subscribe({}, { e -> Log.w("Profile", "refresh failed", e) })
    }

    override fun onCleared() = disposables.clear()
}
```

### The same ViewModel with coroutines

```kotlin
class ProfileViewModel(
    private val api: ProfileApi,                   // suspend fun profile(id: String): ProfileDto
    private val dao: ProfileDao,                   // fun observe(id: String): Flow<ProfileEntity>
    private val id: String,
) : ViewModel() {

    val state: StateFlow<ProfileUi?> = dao.observe(id)
        .map(ProfileEntity::toUi)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initialValue = null)

    init { refresh() }

    fun refresh() {
        viewModelScope.launch {
            try {
                retrying(times = 2) { dao.upsert(api.profile(id).toEntity()) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {               // as in the Rx version: uncaught, it would crash
                Log.w("Profile", "refresh failed", e)
            }
        }
    }
}

suspend fun <T> retrying(times: Int, block: suspend () -> T): T {
    repeat(times) {
        try { return block() } catch (e: IOException) { /* retry */ }
    }
    return block()                                 // last attempt propagates its error
}
```

No disposables, no schedulers: Room and Retrofit are main-safe, collection follows the UI lifecycle, and `viewModelScope` replaces `CompositeDisposable`. Note that `retrying` catches only `IOException`, so cancellation passes through (Rx `retry(2)` retried every error).

### Bridging in both directions during migration

```kotlin
import kotlinx.coroutines.rx3.asFlow
import kotlinx.coroutines.rx3.asObservable
import kotlinx.coroutines.rx3.await
import kotlinx.coroutines.rx3.rxSingle

class CartRepository(private val api: CartApi, private val dao: CartDao) {

    // New primary API.
    fun cart(): Flow<Cart> = dao.observeCart().map { it.toDomain() }
    suspend fun addItem(sku: String) { dao.insert(api.add(sku).toEntity()) }

    // Temporary adapters for Rx callers, deleted when the last caller migrates.
    @Deprecated("Use cart()", ReplaceWith("cart()"))
    fun cartRx(): Observable<Cart> = cart().asObservable()

    @Deprecated("Use addItem()", ReplaceWith("addItem(sku)"))
    fun addItemRx(sku: String): Single<Unit> = rxSingle { addItem(sku) }
}

// A new ViewModel consuming a not-yet-migrated Rx repository.
class WishlistViewModel(private val legacy: WishlistRepositoryRx) : ViewModel() {
    val items: StateFlow<List<Item>> = legacy.observeItems()          // Observable<List<Item>>
        .asFlow()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun remove(id: String) = viewModelScope.launch {
        legacy.remove(id).await()                                      // Completable -> suspend
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"`suspendCoroutine` is fine for wrapping callbacks."** It is not cancellable: if the caller's scope is cancelled, the coroutine stays suspended until the SDK answers, and the SDK request keeps running. Use `suspendCancellableCoroutine` with `invokeOnCancellation`.

> [!TRAP]
> **"`callbackFlow` without `awaitClose` just finishes early."** It throws `IllegalStateException` at runtime, by design, because returning from the block without suspending means the listener is never unregistered. `awaitClose { unregister() }` must be the last statement.

> [!TRAP]
> **"`trySend` always succeeds."** It fails when the buffer is full (default 64) or the channel is closed, and the default code ignores the result. Decide the overflow policy explicitly: `conflate()` for state, a large buffer and a check for events that must not be lost.

> [!TRAP]
> **"Adding `subscribeOn` again lower in the chain moves the work."** Only the `subscribeOn` closest to the source decides where the source runs. To move downstream work, use `observeOn`. The Flow equivalent of `subscribeOn` is `flowOn`, and there is no `observeOn`: the collector's context decides.

> [!TRAP]
> **"A `BehaviorSubject` maps one to one onto `MutableStateFlow`."** StateFlow needs an initial value and drops equal consecutive values; BehaviorSubject does neither. UI that relied on re-emitting an equal value to trigger work breaks silently after migration.

> [!TRAP]
> **"Rx `flatMap` equals Flow `flatMapMerge`."** `Observable.flatMap` subscribes to every inner source concurrently with no limit by default (`Flowable.flatMap` allows 128); `flatMapMerge` defaults to 16. For ordered processing use `flatMapConcat` (Rx `concatMap`); for latest-only use `flatMapLatest` (Rx `switchMap`).

> [!WARNING]
> **Resuming twice.** Some SDKs call both a success and a completion callback, or call back again after an internal retry. The second `resume` throws "Already resumed" on an SDK thread, which crashes the app far from your code. Guard with `isActive` or an atomic flag, or model the API as a flow.

> [!WARNING]
> **Undisposed Rx subscriptions and `UndeliverableException`.** An Rx chain that is not added to a `CompositeDisposable` keeps running after the screen is gone. Errors raised after disposal become `UndeliverableException`, which crashes by default. Install a `RxJavaPlugins.setErrorHandler` that logs expected cases (interrupted I/O after dispose) and rethrows real bugs.

## Interview questions

### Q1. How do you convert a one-shot callback API into a suspend function?

With `suspendCancellableCoroutine`. Inside the block, start the SDK call and resume the continuation from the callbacks: `resume(value)` on success, `resumeWithException(error)` on failure. Register `invokeOnCancellation { handle.cancel() }` so that if the caller is cancelled, the SDK request is cancelled or at least the callback is unregistered.

Then cover the edge cases: guard against double callbacks (resuming twice throws), add a timeout if the SDK can fail to call back, and for resources returned by the callback use the `resume(value) { _, v, _ -> v.close() }` overload so the resource is released if cancellation wins. The caller resumes on its own dispatcher, whatever thread the SDK calls back on.

### Q2. Why `suspendCancellableCoroutine` rather than `suspendCoroutine`?

`suspendCoroutine` creates a continuation that does not react to cancellation. If the coroutine's job is cancelled while waiting, nothing happens until the SDK calls back; the caller stays suspended, the SDK work continues, and anything captured stays in memory. `suspendCancellableCoroutine` resumes the caller with `CancellationException` as soon as it is cancelled, and gives you `invokeOnCancellation` to stop the underlying operation. On Android, where screens are cancelled constantly, there is almost never a reason to use `suspendCoroutine`.

### Q3. How does `callbackFlow` work, and why is `awaitClose` required?

`callbackFlow` builds a cold flow backed by a channel. Each collector runs the block in a `ProducerScope`: you register a listener whose callbacks call `trySend`, then call `awaitClose { unregister() }`. `awaitClose` suspends the block for as long as the flow is collected; when the collector is cancelled or the channel is closed, it runs the lambda, which removes the listener.

It is required because without it the block would return immediately, the channel would close, and the listener would stay registered forever, leaking it and everything it captures. The library enforces this by throwing `IllegalStateException` if the block completes without `awaitClose` while the channel is still open.

### Q4. How do you choose the buffer policy of a `callbackFlow`?

By asking whether each value matters or only the latest. The default is a 64-element buffer where `trySend` fails silently when full. For state-like data (location, sensor values, connectivity) apply `conflate()`: the collector always gets the newest value and never falls behind. For event-like data where loss is a bug (chat messages, purchase updates), use a larger buffer and check `trySend`'s result, treating overflow as an error to surface, or use `Channel.UNLIMITED` if volume is naturally bounded. If the callback comes on a background thread you own and the stream must be lossless at high rate, `trySendBlocking` gives real backpressure. Applying `buffer` or `conflate` right after `callbackFlow` fuses into the same channel.

### Q5. A `callbackFlow` is collected by three screens. How many listeners are registered, and how do you share one?

Three: the flow is cold, so each collection runs the block and registers its own listener. To share one registration, convert it to a hot flow in a long-lived scope: `shareIn(appScope, SharingStarted.WhileSubscribed(5_000), replay = 1)` for events with a last value, or `stateIn` for state. The upstream registers once when the first subscriber arrives and unregisters a few seconds after the last leaves. Put the shared flow in a singleton repository so every screen gets the same instance; calling a function that builds a new `shareIn` per call defeats the purpose.

### Q6. How do you bridge `ListenableFuture`, Play Services `Task` and `CompletableFuture`?

With the `await()` extensions from kotlinx.coroutines: `kotlinx-coroutines-guava` for `ListenableFuture`, `kotlinx-coroutines-play-services` for `Task`, and the JVM core module for `CompletableFuture`. They suspend until the future completes and propagate cancellation: cancelling the coroutine cancels the future (for `Task`, use the overload that takes a `CancellationTokenSource`, because a `Task` itself cannot be cancelled). In the other direction, `scope.future { }` builds a future from a coroutine, and `Deferred.asListenableFuture()` or `asTask()` convert an existing deferred. Before writing a bridge, check whether the AndroidX library already offers a suspend API.

### Q7. How do you expose a suspend function or Flow to Java callers?

Java cannot call a suspend function idiomatically, because the compiled signature takes a `Continuation`. Provide a facade: `fun loadAsync(): CompletableFuture<T> = scope.future { load() }`, whose `cancel()` cancels the coroutine; or a callback API that returns a cancellable handle. For flows, a registration method that launches a collector and returns an `AutoCloseable` that cancels it.

> [!SENIOR]
> The scope choice is the hard part. The facade must not use `GlobalScope`; it takes a scope owned by the component's owner, so shutting down the component cancels all outstanding Java calls. I would also keep the Java facade in a separate file, annotate it `@JvmName` or `@JvmOverloads` where helpful, and test it from Java once, because nullability and checked-exception surprises only appear from the Java side.

### Q8. What are the RxJava base types and their coroutine equivalents?

`Observable` emits zero to many items with no backpressure; `Flowable` does the same with Reactive Streams backpressure; both map to `Flow`. `Single` emits exactly one item or an error: a `suspend fun` returning `T`. `Maybe` emits zero or one: a `suspend fun` returning `T?`. `Completable` signals completion or error: a `suspend fun` returning `Unit`. Hot types: `BehaviorSubject` maps to `MutableStateFlow` (with equality and initial-value differences), `PublishSubject` to `MutableSharedFlow`.

### Q9. Explain `subscribeOn` versus `observeOn`.

`subscribeOn` chooses the scheduler on which the subscription happens, and therefore on which the source does its work. It affects the chain upstream of where the source runs, and only the `subscribeOn` closest to the source matters for the source's thread. `observeOn` switches the thread for all operators and the subscriber downstream of it; each `observeOn` switches again.

```kotlin
api.fetch()                                   // runs on io (because of subscribeOn)
    .map { parse(it) }                        // still io
    .subscribeOn(Schedulers.io())
    .observeOn(AndroidSchedulers.mainThread())
    .map { toUi(it) }                         // main
    .subscribe(::render)                      // main
```

In Flow terms, `subscribeOn` is close to `flowOn`, which changes the context of everything upstream of it. There is no `observeOn`: downstream operators and the collector always run in the collector's context, which is the context preservation rule.

### Q10. How does backpressure differ between `Observable`, `Flowable` and `Flow`?

`Observable` has none. If the producer is faster than a consumer behind `observeOn`, the internal queue grows without bound until memory runs out. `Flowable` implements request-n: subscribers request items and sources honour the demand; sources that cannot slow down (UI events, sensors) need an explicit strategy such as `onBackpressureLatest` or `onBackpressureBuffer`. `Flow` gets backpressure from suspension: `emit` does not return until the collector has processed the value, so a slow collector naturally slows the producer. Decoupling is explicit with `buffer`, `conflate` or `collectLatest`. That makes Flow simpler: you opt into buffering rather than out of unbounded queues.

### Q11. How do you manage subscriptions in Rx versus coroutines on Android?

In Rx, every `subscribe` returns a `Disposable` you must keep and dispose: typically adding to a `CompositeDisposable` and calling `clear()` in `onCleared` or `onDestroyView`. Forgetting one leaks the chain and anything it captured, and nothing warns you.

In coroutines, structured concurrency does the bookkeeping. Work launched in `viewModelScope` is cancelled when the ViewModel is cleared; collection inside `repeatOnLifecycle` stops on `ON_STOP`. You only manage `Job`s explicitly for "latest wins" patterns. That shift, from remembering to dispose to choosing the right scope, is the main reason teams migrate.

### Q12. How are errors handled differently in RxJava and Flow?

Both treat an error as terminal for the stream. In Rx, `onError` ends the chain and handling operators (`onErrorReturn`, `onErrorResumeNext`, `retryWhen`) replace or restart it; a subscriber without an error callback crashes via `OnErrorNotImplementedException`; errors after disposal become `UndeliverableException` routed to `RxJavaPlugins`. In Flow, exceptions propagate as ordinary exceptions: `catch` handles upstream errors only (exception transparency), `retry`/`retryWhen` restart the upstream, and an unhandled exception fails the collecting coroutine, which in a `launch` reaches the uncaught exception handler. The extra rule in coroutines is cancellation: a broad `catch (e: Exception)` around a suspend call swallows `CancellationException`, which has no Rx equivalent and must be rethrown.

### Q13. What does kotlinx-coroutines-rx3 give you, and how does cancellation cross the bridge?

Conversions in both directions: `await()` and `awaitSingleOrNull()` to consume Rx single-value types from coroutines, `asFlow()` to consume `Observable` and `Flowable`, `rxSingle`, `rxMaybe`, `rxCompletable`, `rxObservable`, `rxFlowable` to produce Rx types from coroutine code, `asObservable()` and `asFlowable()` for flows, and scheduler/dispatcher conversions.

Cancellation and disposal are linked: cancelling a coroutine suspended in `single.await()` disposes the subscription; disposing an `rxSingle { }` cancels its coroutine; `asFlow()` disposes the Rx subscription when collection is cancelled. Since an Rx subscription has no parent job, `rxSingle` coroutines are not children of any scope; disposal is their only cancellation path, so Rx callers must still dispose.

### Q14. How would you convert this Rx search chain to Flow?

```kotlin
queryRelay
    .debounce(300, TimeUnit.MILLISECONDS)
    .distinctUntilChanged()
    .switchMapSingle { q -> api.search(q).subscribeOn(Schedulers.io()) }
    .observeOn(AndroidSchedulers.mainThread())
    .subscribe(::render, ::showError)
```

```kotlin
private val query = MutableStateFlow("")

val results: StateFlow<SearchUi> = query
    .debounce(300)
    .distinctUntilChanged()                       // redundant on StateFlow input, harmless after debounce
    .mapLatest { q -> SearchUi.Results(api.search(q)) as SearchUi }   // switchMap: cancels the stale call
    .catch { emit(SearchUi.Error) }
    .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SearchUi.Idle)
```

Differences to call out: `BehaviorRelay` or `PublishRelay` becomes `MutableStateFlow`; `switchMapSingle` becomes `mapLatest` (or `flatMapLatest` for inner flows), which cancels the previous Retrofit call at the socket; no schedulers because Retrofit is main-safe and the collector runs on main. One bug both versions share: in the Rx version, an error terminates the chain and search stops working until the screen is recreated, and in the Flow version as written, `catch` also ends the upstream. In real code I would catch per query inside `mapLatest`, so one failed search does not kill the stream.

### Q15. How do you migrate a large app from RxJava to coroutines without a big-bang rewrite?

Freeze, bridge, convert, measure. Freeze: new code uses coroutines, and a lint rule blocks new Rx outside an allow-list. Bridge: add kotlinx-coroutines-rx3 so converted and unconverted code interoperate at module boundaries. Convert inside out: repositories and data sources first, each exposing `Flow`/`suspend` as primary API with deprecated Rx adapters for existing callers; then ViewModels whose dependencies are already converted, rewriting their tests with `runTest` and Turbine; cross-cutting pieces (event buses, scheduler providers, `RxJavaPlugins`) last. Measure: count Rx imports and adapter call sites per module on a dashboard, and remove the dependency when it reaches zero.

> [!SENIOR]
> The senior part is risk management. I would pick a pilot feature with good test coverage, write down the semantic differences (BehaviorSubject equality, error termination, `flatMap` concurrency, lifetime changes from structured concurrency) as a checklist for reviewers, migrate behind the existing tests rather than rewriting tests and code together, and budget it as a percentage of each team's capacity rather than a separate project, so it does not stall when priorities shift.

### Q16. What semantic differences cause bugs during an Rx to Flow migration?

Five recurring ones. Equality: `StateFlow` drops equal values that `BehaviorSubject` would re-emit. Initial values: `StateFlow` needs one, `BehaviorSubject` does not, so a placeholder state appears that the UI may render. Lifetime: chains that were never disposed (and accidentally kept working in the background) now stop with `viewModelScope`. Concurrency: `flatMap` without limit becomes `flatMapMerge` with a default of 16, and `concatMap` must become `flatMapConcat`. Cancellation: broad `catch` blocks copied from `onErrorReturn` logic swallow `CancellationException`. Threading is usually fine because both default to the subscriber's or collector's context, but `observeOn` calls disappear and code that relied on a thread hop for ordering can behave differently.

### Q17. When would you still choose RxJava today?

Rarely for new Android code. Coroutines and Flow are the platform's direction: Jetpack libraries expose suspend and Flow APIs, Compose and the Lifecycle libraries integrate with them, and Kotlin Multiplatform shares them across platforms. Reasons to keep Rx: a large, stable codebase where migration cost outweighs the benefit for a module that rarely changes; a Java-only library whose callers expect Rx types; or a team with deep Rx operator expertise working on complex event processing. Even then, new modules should expose coroutine APIs and adapt to Rx at the edge, not the other way around.

### Q18. An SDK delivers callbacks on its own thread and sometimes calls `onSuccess` twice. How do you wrap it safely?

```kotlin
suspend fun Sdk.fetchToken(): String = suspendCancellableCoroutine { cont ->
    val resumed = AtomicBoolean(false)
    val request = requestToken(object : TokenCallback {
        override fun onSuccess(token: String) {
            if (resumed.compareAndSet(false, true)) cont.resume(token) { _, _, _ -> }
        }
        override fun onFailure(error: Exception) {
            if (resumed.compareAndSet(false, true)) cont.resumeWithException(error)
        }
    })
    cont.invokeOnCancellation { request.cancel() }
}
```

The `AtomicBoolean` makes "first callback wins" atomic even when two callbacks race on different SDK threads; `cont.isActive` alone is a check-then-act that two threads can pass together. The caller resumes on its own dispatcher regardless of the SDK thread. I would add a timeout at the call site and report the duplicate callback to the SDK owner, because it usually signals a real bug on their side.

## Problem solving

### Problem 1: A shared, reconnecting chat stream

A chat SDK exposes `connect()`, `disconnect()`, `addListener(listener): Registration` with `onMessage` and `onError` callbacks on an SDK thread. Several screens need the message stream. Requirements: connect once when the first screen subscribes, disconnect a few seconds after the last one leaves, reconnect with backoff on errors, never drop messages silently.

#### Solution

```kotlin
class ChatRepository @Inject constructor(
    private val sdk: ChatSdk,
    @ApplicationScope private val appScope: CoroutineScope,
) {
    private fun rawMessages(): Flow<ChatMessage> = callbackFlow {
        val registration = sdk.addListener(object : ChatListener {
            override fun onMessage(message: ChatMessage) {
                val result = trySend(message)
                if (result.isFailure && !result.isClosed) {
                    close(IllegalStateException("Chat buffer overflow"))   // never drop silently
                }
            }
            override fun onError(error: Throwable) { close(error) }
        })
        sdk.connect()
        awaitClose {
            registration.remove()
            sdk.disconnect()
        }
    }.buffer(capacity = 512)

    val messages: SharedFlow<ChatMessage> = rawMessages()
        .retryWhen { cause, attempt ->
            if (cause is CancellationException) return@retryWhen false
            delay(backoff(attempt))
            true                                           // reconnect forever while subscribed
        }
        .shareIn(appScope, SharingStarted.WhileSubscribed(stopTimeoutMillis = 5_000), replay = 0)

    private fun backoff(attempt: Long): Long =
        (1_000L shl attempt.coerceAtMost(5).toInt()).coerceAtMost(30_000L) +
            kotlin.random.Random.nextLong(0, 500)          // jitter avoids reconnect storms
}
```

How it works: `rawMessages` registers the listener and connects per collection; `awaitClose` unregisters and disconnects. `shareIn` makes one collection shared by every screen, started on the first subscriber and stopped five seconds after the last (the stop cancels the upstream, which runs `awaitClose`). `retryWhen` restarts the upstream after an error with capped exponential backoff and jitter; because a restart re-runs the `callbackFlow` block, the reconnect is just "collect again".

Trade-offs: `replay = 0` means a screen that subscribes later does not see older messages; message history belongs in Room, with this stream writing into it, and screens observe the database. Overflow closes the stream (and triggers a reconnect) instead of dropping messages silently; with history in Room, a reconnect followed by a delta sync recovers anything missed. `retryWhen`'s `attempt` counts every failure since collection started, so after several drops in a long session each reconnect waits the full cap; to avoid that, keep your own counter and reset it when a connection succeeds.

### Problem 2: Port an Rx repository with a cache

```kotlin
class PricesRepositoryRx(private val api: PricesApiRx) {
    private val cache = BehaviorSubject.create<Map<String, Price>>()

    fun prices(): Observable<Map<String, Price>> =
        cache.hide()
            .doOnSubscribe { if (!cache.hasValue()) refresh().subscribe() }

    fun refresh(): Completable =
        api.fetchPrices()                                   // Single<List<PriceDto>>
            .map { list -> list.associate { it.sku to it.toPrice() } }
            .doOnSuccess(cache::onNext)
            .ignoreElement()
            .subscribeOn(Schedulers.io())
}
```

Port it to coroutines, keeping behaviour, and list the behaviour changes you made deliberately.

#### Solution

```kotlin
class PricesRepository(
    private val api: PricesApi,                             // suspend fun fetchPrices(): List<PriceDto>
    @ApplicationScope private val appScope: CoroutineScope,
) {
    private val cache = MutableStateFlow<Map<String, Price>?>(null)
    private val refreshMutex = Mutex()

    fun prices(): Flow<Map<String, Price>> = cache
        .onStart { if (cache.value == null) appScope.launch { runCatchingNonCancel { refresh() } } }
        .filterNotNull()

    suspend fun refresh() = refreshMutex.withLock {         // no overlapping refreshes
        val fresh = api.fetchPrices().associate { it.sku to it.toPrice() }
        cache.value = fresh
    }
}

private suspend inline fun runCatchingNonCancel(block: () -> Unit) {
    try { block() } catch (e: CancellationException) { throw e } catch (e: Exception) { /* log */ }
}
```

Mapping: `BehaviorSubject` without an initial value becomes `MutableStateFlow<T?>` plus `filterNotNull()`; `doOnSubscribe` becomes `onStart`; `subscribeOn(io)` disappears because Retrofit is main-safe; the fire-and-forget `refresh().subscribe()` becomes a launch in the injected application scope, so it is not cancelled when the first subscriber leaves and is not a leak like the original undisposed subscription.

Deliberate behaviour changes to tell the reviewer: StateFlow drops a refresh that returns identical prices (the Rx version re-emitted; fine here because consumers render the same thing); concurrent refreshes are serialised by the mutex (the Rx version could run two at once and race on `onNext`); errors in the background refresh are logged, where the original's `subscribe()` without an `onError` would have crashed the app through `OnErrorNotImplementedException`.

### Problem 3: Make a coroutine-first SDK usable from Java and Rx clients

Your team owns an analytics SDK rewritten in Kotlin with `suspend fun flush()` and `fun events(): Flow<Event>`. Some host apps are Java, some use RxJava 3. Design the public API.

#### Solution

Keep one Kotlin core with a Java-friendly surface that needs no extra dependencies (`CompletableFuture` and `future {}` are in the JDK and coroutines core), and put the Rx facade in its own artifact so only Rx hosts pull RxJava:

```kotlin
// :analytics (Kotlin-first core plus Java-friendly methods)
class Analytics internal constructor(
    private val engine: Engine,
    private val scope: CoroutineScope,         // SupervisorJob + Dispatchers.Default, owned by the SDK
) {
    // Kotlin API: the source of truth.
    suspend fun flush() = engine.flush()
    fun events(): Flow<Event> = engine.events
    fun shutdown() = scope.cancel()

    // Java API: no Continuation, no Flow in signatures.
    @JvmName("flushAsync")
    fun flushFuture(): CompletableFuture<Void?> = scope.future { flush(); null }

    // Subscription: an AutoCloseable whose close() declares no checked exception, as in UserService above.
    fun observeEvents(executor: Executor, listener: Consumer<Event>): Subscription {
        val job = scope.launch(executor.asCoroutineDispatcher()) {
            events().collect { listener.accept(it) }
        }
        return Subscription { job.cancel() }
    }
}

// :analytics-rx3 (depends on :analytics, RxJava 3 and kotlinx-coroutines-rx3)
fun Analytics.flushCompletable(): Completable = rxCompletable { flush() }
fun Analytics.eventsObservable(): Observable<Event> = events().asObservable()
```

Design decisions:

- **One source of truth**: the Kotlin API. Adapters contain no logic, so behaviour cannot diverge.
- **Separate Rx artifact**: Java-only and Kotlin hosts do not pull RxJava or kotlinx-coroutines-rx3; Rx hosts get idiomatic types. Note that `rxCompletable` must not be given a context containing a `Job` (it throws), because an Rx subscription is its own lifetime.
- **Threading is explicit for Java callbacks**: the caller passes an `Executor` (for example `ContextCompat.getMainExecutor(context)`), because Java developers expect to control the callback thread.
- **Cancellation is wired through**: cancelling the `CompletableFuture`, closing the `Subscription` or disposing the Rx type cancels the coroutine, and `shutdown()` cancels everything.
- **Minimal coroutine exposure in the Java facade**: no `Continuation`, no `Flow` in signatures.

Complexity is mostly in testing: each facade gets a small test in its own language (a Java test and an Rx `TestObserver` test) to catch nullability and lifecycle surprises that Kotlin tests cannot see.

## Recap

- Four bridges: one-shot callback to `suspendCancellableCoroutine`, listener to `callbackFlow`, future or `Task` to `await()`, Rx to kotlinx-coroutines-rx3.
- One-shot wrappers: cancellable continuation, `invokeOnCancellation`, resume exactly once (atomic guard if callbacks race), timeout if the SDK may never answer.
- `callbackFlow`: `trySend` from callbacks, `close(error)` for failures, mandatory `awaitClose { unregister }`, explicit `conflate()` or `buffer()`; cold, so share with `shareIn` or `stateIn`.
- Expose coroutine APIs to Java through futures or cancellable handles built on a scope the component owns.
- Rx types: `Observable`/`Flowable` to `Flow`, `Single` to `suspend T`, `Maybe` to `suspend T?`, `Completable` to `suspend Unit`; `BehaviorSubject` to `MutableStateFlow`, `PublishSubject` to `MutableSharedFlow`.
- `subscribeOn` affects where the source runs (closest to source wins), `observeOn` switches downstream; in Flow, `flowOn` is upstream-only and the collector's context decides the rest.
- Rx needs manual disposal and explicit backpressure strategies; coroutines use scopes and suspension.
- Migration: freeze new Rx, bridge with rx3, convert data layer first with deprecated adapters, then ViewModels, then cross-cutting pieces; track a burndown; watch equality, initial values, `flatMap` concurrency, lifetime and cancellation differences.
