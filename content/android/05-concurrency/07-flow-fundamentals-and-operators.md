---
title: Flow Fundamentals & Operators
summary: Cold flows from the interface up, builders, context preservation and flowOn, the operator families (transform, flatten, combine, time-based), backpressure with buffer, conflate and collectLatest, and exception transparency with catch, retry and onCompletion.
level: advanced
tags: [android, kotlin, coroutines, flow, operators, backpressure, flowon]
checked: 2026-12-23
---

## Overview

The title updates, the list stays empty, and there is no error anywhere. Each flow works when it is tried alone.

```kotlin
lifecycleScope.launch {
    repeatOnLifecycle(Lifecycle.State.STARTED) {
        viewModel.title.collect { toolbar.title = it }
        viewModel.orders.collect { adapter.submitList(it) }
    }
}
```

It looks like two subscriptions. But `collect` is an ordinary suspend function: it returns when the flow ends, and a flow of screen state never ends. The second line is never reached. Each `collect` needs its own `launch`. If you came from RxJava, where `subscribe` returns at once, this is the habit to unlearn.

`Flow<T>` is Kotlin's asynchronous stream: a sequence of values produced by suspending code and consumed by suspending code. Room DAOs, DataStore and repositories expose `Flow`, and ViewModels turn those into UI state.

A plain `Flow` is **cold**: nothing runs until a terminal operator such as `collect` is called, and every collector runs the producer from the start. It is also **sequential** by default: one value travels through the whole operator chain before the next is produced, in one coroutine, with no threads or queues involved unless you add them.

Interviewers test the mechanism more than the operator list: why `withContext` inside `flow {}` crashes, what `catch` does and does not catch, how `flatMapLatest`, `flatMapMerge` and `flatMapConcat` differ, why `combine` emits nothing for a while, and how a slow collector affects a fast producer. Hot flows (`StateFlow`, `SharedFlow`, `stateIn`) are covered in the next topic; channels in the one after it.

## How it works under the hood

### Two interfaces and a suspend call

The entire abstraction is two single-method interfaces:

```kotlin
public interface Flow<out T> {
    public suspend fun collect(collector: FlowCollector<T>)
}

public fun interface FlowCollector<in T> {
    public suspend fun emit(value: T)
}
```

A flow is an object that, when you call `collect`, calls `emit` on your collector for every value. `emit` is an ordinary suspend call into the collector's lambda. There is no queue, no subscription object and no scheduler: the producer **calls** the consumer, and because both are suspend functions, the producer is suspended while the consumer processes a value.

That is why backpressure is free in Kotlin Flow. A slow collector naturally slows the producer, because `emit` does not return until the collector's block finishes.

```mermaid
sequenceDiagram
    participant C as Collector
    participant M as map
    participant F as filter
    participant P as flow builder
    C->>M: collect
    M->>F: collect
    F->>P: collect
    P->>F: emit 1
    F->>M: emit 1 passes
    M->>C: emit mapped 1
    C-->>P: returns, producer resumes
    P->>F: emit 2
    F-->>P: dropped, returns at once
    P->>F: emit 3
```

Each intermediate operator is a new `Flow` that, when collected, collects its upstream and emits transformed values downstream. `collect` travels **up** the chain; values travel **down**. All of it runs in the coroutine that called the terminal operator.

### Cold means "a function, not a value"

Think of a cold flow as a suspend function that can return many values. Calling `collect` twice runs the producer twice:

```kotlin
val users: Flow<List<User>> = flow {
    emit(api.fetchUsers())          // a network call per collector
}

users.collect { render(it) }        // request 1
users.collect { cache(it) }         // request 2
```

This is a feature (each collector gets a fresh, independent stream with its own cancellation) and a source of bugs (two collectors on a screen mean two network calls). Sharing one upstream between collectors needs a hot flow, which is what `shareIn` and `stateIn` create.

### Builders

| Builder | What it creates | Use it for |
| --- | --- | --- |
| `flow { emit(x) }` | `SafeFlow`: a cold flow with context and exception checks | Almost everything: sequential production |
| `flowOf(a, b, c)` | Cold flow of fixed values | Tests, constants, `flatMapLatest` branches |
| `iterable.asFlow()`, `range.asFlow()` | Cold flow over a collection or sequence | Adapting existing data |
| `suspend { load() }.asFlow()` | One-value flow from a suspend lambda | Turning a single call into a stream |
| `channelFlow { send(x) }` | Cold flow backed by a channel, allows concurrent producers and `withContext` | Merging several sources, emitting from other coroutines |
| `callbackFlow { trySend(x); awaitClose { } }` | `channelFlow` that must end with `awaitClose` | Wrapping listener APIs (the interop topic owns the depth) |
| `emptyFlow()` | Completes at once | Disabled features, defaults |

### The `flow {}` builder and `SafeCollector`

`flow {}` does not hand your block the raw downstream collector. It wraps it in a `SafeCollector`, which checks two invariants on every `emit`:

1. **Context preservation**: the value must be emitted from the same coroutine context the collector is running in (same `Job` hierarchy, same dispatcher). Calling `withContext(Dispatchers.IO) { emit(x) }` or emitting from another launched coroutine throws `IllegalStateException: Flow invariant is violated`.
2. **Exception transparency**: if downstream threw an exception, the flow must not catch it and keep emitting. Emitting after a downstream failure throws `IllegalStateException` with a message that the flow exception transparency is violated.

`SafeCollector` also calls `ensureActive()` on each emit, so a `flow {}` producer stops at the next emission when the collector is cancelled. Flows built with `asFlow()` on ranges and collections, and `flowOf`, skip that check for speed; add `.cancellable()` if a tight loop over such a flow must react to cancellation.

### Why context preservation exists

The rule means the **collector** decides where its own code runs. A ViewModel can call `collect` on the main thread and be certain its lambda runs there, whatever the repository does upstream. Without it, a repository that switched threads internally would silently move the UI update off the main thread. Rx needed `observeOn` to undo upstream thread switches; Flow makes it impossible to leak a thread switch downstream.

### `flowOn`: changing the upstream context

`flowOn(context)` changes the context of everything **above** it, up to the previous `flowOn`. Everything below runs in the collector's context.

```mermaid
flowchart TD
  A["flow builder: reads disk"] --> B["map: parse JSON"]
  B --> C["flowOn Dispatchers.IO"]
  C --> D["filter: visible items"]
  D --> E["collect in viewModelScope, Main"]
  C -.->|"upstream of flowOn runs on IO"| A
  D -.->|"downstream runs on Main"| E
```

Mechanically, `flowOn` with a different dispatcher starts a **new coroutine** for the upstream in the given context and connects it to the downstream through a channel with the default buffer (64 elements). So `flowOn` also introduces concurrency: the producer can run ahead of the collector by up to the buffer size. If the context only differs in elements that do not need a new coroutine (for example a `CoroutineName`), no channel is created.

Adjacent `flowOn`, `buffer`, `conflate` and `channelFlow` calls **fuse** into a single channel: `flowOn(IO).buffer(10)` creates one channel with capacity 10, not two channels.

### Intermediate operators by family

| Family | Operators | Notes |
| --- | --- | --- |
| Transform one value | `map`, `mapNotNull`, `filter`, `filterIsInstance`, `onEach`, `transform`, `withIndex` | `transform` can emit zero, one or many values per input |
| Accumulate | `scan`, `runningFold`, `runningReduce` | Emit every intermediate accumulation |
| Limit | `take`, `takeWhile`, `drop`, `dropWhile`, `transformWhile` | `take` cancels upstream with an internal exception once satisfied |
| Deduplicate | `distinctUntilChanged`, `distinctUntilChangedBy` | Consecutive duplicates only, by `equals` or a key |
| Time-based | `debounce`, `sample`, `timeout` | Preview APIs, need `@OptIn(FlowPreview::class)` |
| Flatten | `flatMapConcat`, `flatMapMerge`, `flatMapLatest`, `flattenConcat`, `flattenMerge` | Experimental, need `@OptIn(ExperimentalCoroutinesApi::class)` |
| Latest | `mapLatest`, `transformLatest`, `collectLatest` | Cancel work for the previous value when a new one arrives |
| Combine | `combine`, `zip`, `merge`, `combineTransform` | Different semantics, see below |
| Concurrency and buffering | `buffer`, `conflate`, `flowOn`, `produceIn`, `chunked` | `chunked(size)` was added in kotlinx.coroutines 1.9 (experimental) |
| Lifecycle | `onStart`, `onCompletion`, `onEmpty`, `onSubscription` (hot flows) | Run code at the edges of collection |
| Errors | `catch`, `retry`, `retryWhen` | Exception transparency applies |

Terminal operators: `collect`, `collectLatest`, `collectIndexed`, `launchIn`, `first`, `firstOrNull`, `single`, `last`, `toList`, `toSet`, `fold`, `reduce`, `count`, `any`, `all`, `none` (added in 1.10), and the map-building family `associate`, `associateBy`, `associateWith` (added in 1.11).

### Flattening: three strategies for a flow of flows

When each upstream value maps to another flow (a query per search term, a request per ID), you must decide what happens when a new inner flow arrives while the previous one is still running.

| Operator | Behaviour | Ordering | Typical use |
| --- | --- | --- | --- |
| `flatMapConcat` | Collects inner flows one at a time, in order | Preserved | Sequential uploads, ordered processing |
| `flatMapMerge(concurrency)` | Collects up to `concurrency` inner flows at once (default 16) | Interleaved | Parallel downloads with a cap |
| `flatMapLatest` | Cancels the previous inner flow when a new value arrives | Only the latest matters | Search, selected item details, user switches |

The default concurrency of `flatMapMerge` is `DEFAULT_CONCURRENCY`, 16, configurable with the system property `kotlinx.coroutines.flow.defaultConcurrency`.

```mermaid
sequenceDiagram
    participant Q as query flow
    participant L as flatMapLatest
    participant S as search inner flow
    participant UI as collector
    Q->>L: "ko"
    L->>S: start search "ko"
    Q->>L: "kot"
    L->>S: cancel search "ko"
    L->>S: start search "kot"
    S->>L: results for "kot"
    L->>UI: results for "kot"
```

### `combine`, `zip` and `merge`

| Operator | Emits when | Waits for | Completes when |
| --- | --- | --- | --- |
| `combine(a, b)` | Any source emits, using the latest value of each | Every source to emit at least once | All sources complete |
| `zip(a, b)` | Both sides have a new value, pairing them in order | A partner for each value | Either side completes (the other is cancelled) |
| `merge(a, b)` | Any source emits, forwarding the value as is | Nothing | All sources complete |

`combine` is the workhorse for UI state: "the latest user, the latest settings and the latest list, whenever any changes". Its gotcha is the first emission: if one source never emits, `combine` never emits. `zip` is rare in apps because it pairs by position; the faster side is suspended until its value gets a partner. `merge` interleaves several flows of the same type, for example user actions from several sources.

`combine` is also conflating in practice: each source is collected in its own coroutine and the combining lambda sees only the latest values, so if two sources update in quick succession you may see one combined emission, not two.

### Backpressure: suspension first, buffers by choice

By default, `emit` suspends until the collector is done. When producer and consumer run at different speeds you choose one of three policies:

| Policy | Operator | Effect on a fast producer and slow collector |
| --- | --- | --- |
| Queue | `buffer(capacity)` | Producer runs ahead in its own coroutine until the buffer is full, then suspends. Nothing is lost |
| Keep latest | `conflate()` (same as `buffer(CONFLATED)`) | Producer never suspends. The collector gets the most recent value when it is ready; intermediate values are dropped |
| Restart on new | `collectLatest`, `mapLatest` | Each new value cancels the collector's work on the previous value and starts again |

`buffer` also takes `onBufferOverflow` (`SUSPEND`, `DROP_OLDEST`, `DROP_LATEST`). `conflate` is good for "render the latest progress"; `collectLatest` is good when processing a stale value is wasted work, such as rendering a large diff for a list that has already changed again.

### Exception transparency, `catch` and `onCompletion`

The rule: **a flow must never swallow an exception thrown by its downstream**. Exceptions travel up the chain (from the collector's lambda, through every operator, into the producer at its `emit` call). If the producer catches that exception and keeps emitting, it hides a bug in the consumer.

That is why error handling uses operators that only see **upstream** failures:

- `catch { e -> }` catches exceptions from operators **above** it. It does not see exceptions from below, including from the `collect` lambda. Inside it you can `emit` a fallback value, rethrow, or log and complete.
- `retry(n) { e -> predicate }` and `retryWhen { cause, attempt -> }` resubscribe to the upstream (re-run the cold producer) when it fails.
- `onCompletion { cause -> }` runs when the flow completes for any reason: normally (`cause == null`), with an exception, or by cancellation. It **observes** but does not handle: the exception continues downstream after it runs. Unlike `catch`, it also sees downstream exceptions.
- Cancellation of the collecting coroutine passes through `catch` untouched; it is not an error to recover from. A `CancellationException` thrown while the coroutine is still active, such as the `TimeoutCancellationException` of a `withTimeout` inside the upstream, **is** caught.

```mermaid
flowchart LR
  A["producer"] --> B["map"]
  B --> C["catch"]
  C --> D["onEach"]
  D --> E["collect"]
  A -.->|"failures here are caught"| C
  B -.->|"failures here are caught"| C
  D -.->|"failures here are NOT caught"| C
  E -.->|"failures here are NOT caught"| C
```

The declarative pattern for "handle errors from the collector too" is to move the work into `onEach`, put `catch` after it, and finish with `collect()` or `launchIn(scope)`.

### How `launchIn` fits

`flow.onEach { ... }.launchIn(scope)` is shorthand for `scope.launch { flow.collect() }`. It returns the `Job`. It reads well in a chain, especially next to `catch`, and makes it obvious that collection is a separate coroutine. Prefer it when you collect several flows in an `init` block, so one long-running `collect` does not block the next line.

## Code examples

### A repository flow with `flowOn`

```kotlin
class ArticleRepository(
    private val dao: ArticleDao,                  // Room: fun observeAll(): Flow<List<ArticleEntity>>
    private val ioDispatcher: CoroutineDispatcher // injected, so tests can pass a test dispatcher
) {
    fun observeArticles(): Flow<List<Article>> =
        dao.observeAll()
            .map { entities -> entities.map(ArticleEntity::toDomain) } // mapping can be heavy
            .distinctUntilChanged()                                   // Room re-emits on any table write
            .flowOn(ioDispatcher)                                     // everything above runs on IO
}
```

Room already runs its query off the main thread, so `flowOn` here is about the mapping work. `distinctUntilChanged` matters because Room's invalidation tracker re-runs the query whenever the table changes, even if the rows this query returns did not.

### Search with debounce, dedupe and `flatMapLatest`

```kotlin
@OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
class SearchViewModel(private val repo: SearchRepository) : ViewModel() {

    private val query = MutableStateFlow("")

    val results: StateFlow<SearchUiState> = query
        .map { it.trim() }
        .debounce(300)                                  // wait for typing to pause
        .distinctUntilChanged()                         // "kot" then "kot " is one search
        .flatMapLatest { term ->
            if (term.length < 2) {
                flowOf(SearchUiState.Idle)
            } else {
                flow {
                    emit(SearchUiState.Loading)
                    emit(SearchUiState.Results(repo.search(term)))  // cancelled if term changes
                }.catch { e -> emit(SearchUiState.Error(e.message)) } // per-search, keeps the outer flow alive
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SearchUiState.Idle)

    fun onQueryChanged(text: String) { query.value = text }
}
```

Two details carry this answer. `catch` is inside `flatMapLatest`, so a failed search emits an error state and the outer flow keeps listening for new queries; a `catch` on the outer chain would complete the whole pipeline after the first failure. And `flatMapLatest` cancels the in-flight `repo.search` when a new term arrives, which cancels the underlying Retrofit or Ktor call.

### Building UI state with `combine`

```kotlin
data class ProfileUiState(
    val user: User? = null,
    val settings: Settings = Settings.Default,
    val unread: Int = 0,
)

class ProfileViewModel(
    users: UserRepository,
    settings: SettingsRepository,
    inbox: InboxRepository,
) : ViewModel() {

    val uiState: StateFlow<ProfileUiState> = combine(
        users.observeCurrentUser(),          // Flow<User>
        settings.observe(),                  // Flow<Settings>, DataStore
        inbox.observeUnreadCount(),          // Flow<Int>, Room
    ) { user, prefs, unread ->
        ProfileUiState(user = user, settings = prefs, unread = unread)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ProfileUiState())
}
```

`combine` emits only after all three sources have emitted once. If `observeUnreadCount` comes from a network call that may hang, wrap it with `onStart { emit(0) }` so the screen is not blocked on the slowest source. For more than five sources, use the `combine(listOf(...)) { array -> }` overload or group related sources first.

### Retry with exponential backoff

```kotlin
fun <T> Flow<T>.retryWithBackoff(
    maxRetries: Long = 3,                            // up to 4 attempts in total
    initialDelayMs: Long = 500,
    maxDelayMs: Long = 8_000,
    shouldRetry: (Throwable) -> Boolean = { it is IOException },
): Flow<T> = retryWhen { cause, attempt ->
    if (attempt >= maxRetries || !shouldRetry(cause)) return@retryWhen false
    val backoff = (initialDelayMs shl attempt.toInt()).coerceAtMost(maxDelayMs)
    val jitter = Random.nextLong(backoff / 4 + 1)    // spread retries from many devices
    delay(backoff + jitter)                          // suspends, so it is cancellable
    true
}

// Usage: re-runs the cold upstream (the network call) on IOException only.
val prices: Flow<Prices> = flow { emit(api.prices()) }
    .retryWithBackoff()
    .catch { emit(Prices.Unavailable) }              // after retries are exhausted
```

`retryWhen` resubscribes to the upstream, which for a cold flow means running the producer again. Its lambda is not called when the collecting coroutine is cancelled, and a `catch` placed after it handles the final failure.

### Merging concurrent sources with `channelFlow`

```kotlin
// Emit cached data immediately and fresh data when it arrives, from two concurrent coroutines.
fun observeFeed(): Flow<FeedState> = channelFlow {
    val cached = launch {
        cache.read()?.let { send(FeedState.Cached(it)) }     // usually fast, local
    }
    launch {
        val fresh = runCatching { api.feed() }               // slow, remote
        cached.join()                                        // the old copy must never land after the fresh one
        fresh.onSuccess { cache.write(it); send(FeedState.Fresh(it)) }
            .onFailure { if (it is CancellationException) throw it; send(FeedState.Offline) }
    }
    // channelFlow completes when its block and all launched children complete.
}
```

A plain `flow {}` cannot do this: launching a coroutine and calling `emit` from it violates context preservation. `channelFlow` gives the block a `ProducerScope` and a channel, so any child coroutine can `send`, and `withContext` is allowed inside it. The cost is a channel hop for each value.

### `buffer`, `conflate` and `collectLatest` side by side

```kotlin
fun ticks(): Flow<Int> = flow {
    repeat(5) { i ->
        delay(100)                 // producer: a value every 100 ms
        emit(i)
    }
}

suspend fun slowRender(i: Int) = delay(250)  // collector: 250 ms per value

suspend fun demo() {
    // 1) Default: fully sequential. About 5 x (100 + 250) = 1750 ms. Renders 0,1,2,3,4.
    ticks().collect { slowRender(it) }

    // 2) buffer(): producer runs ahead in its own coroutine. About 100 + 5 x 250 = 1350 ms.
    //    Renders 0,1,2,3,4, nothing lost.
    ticks().buffer().collect { slowRender(it) }

    // 3) conflate(): collector takes the latest value when it is free.
    //    0 renders from 100 to 350 ms; 1 and 2 arrived meanwhile, so 2 renders next;
    //    3 and 4 arrive during that, so 4 renders last. Renders 0, 2, 4 in about 850 ms.
    ticks().conflate().collect { slowRender(it) }

    // 4) collectLatest: every new value cancels the render in progress.
    //    Only 4 finishes rendering, about 750 ms.
    ticks().collectLatest { slowRender(it) }
}
```

The exact values for `conflate` depend on timing, which is the point to make in an interview: conflation is "latest available when the collector is free", not "every Nth value".

### Writing a custom operator

```kotlin
/** Emits the first value, then ignores values for [windowMs]. Useful for double-tap protection. */
fun <T> Flow<T>.throttleFirst(windowMs: Long, clock: () -> Long = { SystemClock.elapsedRealtime() }): Flow<T> =
    flow {
        var windowStart = Long.MIN_VALUE
        collect { value ->                       // collect upstream inside a new flow
            val now = clock()
            if (windowStart == Long.MIN_VALUE || now - windowStart >= windowMs) {
                windowStart = now
                emit(value)                      // emit from the same coroutine: allowed
            }
        }
    }

/** Batches values: emits a list when [size] items arrive. The final partial batch is emitted at completion. */
fun <T> Flow<T>.batch(size: Int): Flow<List<T>> = flow {
    require(size > 0)
    val buffer = ArrayList<T>(size)
    collect { value ->
        buffer += value
        if (buffer.size == size) { emit(buffer.toList()); buffer.clear() }
    }
    if (buffer.isNotEmpty()) emit(buffer.toList())
}
```

Writing an operator is "a new `flow {}` that collects the upstream and emits": no subclassing, no subscription management. Injecting the clock keeps it testable with virtual time. In current versions you would use the library `chunked(size)` for the second one, after opting in.

### Exception handling, done three ways

```kotlin
// 1) Upstream errors become a value. catch only sees map and the producer.
repo.observeOrders()
    .map { it.toUi() }
    .catch { e -> emit(OrdersUi.Error(e)) }
    .collect { render(it) }                      // a crash in render is NOT caught

// 2) Catch collector errors too: move the work into onEach, then catch, then launchIn.
repo.observeOrders()
    .onEach { render(it.toUi()) }
    .catch { e -> logger.error("orders stream failed", e) }
    .launchIn(viewModelScope)

// 3) Model results explicitly: the failure becomes the last value, then the stream completes.
//    To survive a failure, catch around each unit of work (inside flatMapLatest) or retry.
fun <T> Flow<T>.asResult(): Flow<Result<T>> =
    map { Result.success(it) }
        .catch { e -> emit(Result.failure(e)) }

// onCompletion observes every ending, including cancellation, and rethrows.
repo.observeOrders()
    .onStart { showSpinner() }
    .onCompletion { cause -> hideSpinner(); if (cause != null) logger.warn("ended: $cause") }
    .catch { emit(emptyList()) }
    .collect { render(it) }
```

## Pitfalls and interview traps

> [!TRAP]
> **"Use `withContext(Dispatchers.IO)` inside `flow {}` to emit from a background thread."** It throws `IllegalStateException: Flow invariant is violated`. Do the work inside `withContext` and emit outside it, or use `flowOn(Dispatchers.IO)` on the flow. If you genuinely need to emit from several coroutines, use `channelFlow`.

> [!TRAP]
> **"`flowOn` moves the whole flow, including `collect`, to that dispatcher."** It affects only the operators above it. The collector always runs in the coroutine that called `collect`. Two `flowOn` calls split the chain into regions; the one closest to the producer wins for the producer.

> [!TRAP]
> **"`catch` catches everything in the chain."** It only catches exceptions from upstream. An exception in a `map` placed after it, or in the `collect` lambda, passes straight through. Move work into `onEach` before `catch` if you need it covered.

> [!TRAP]
> **"Wrap `emit` in try/catch to make the flow resilient."** That catches exceptions thrown by the downstream collector and violates exception transparency. If you then emit again, the flow throws `IllegalStateException`. Catch only around your own producing code, not around `emit`, or use the `catch` operator.

> [!TRAP]
> **"A flow is a value you can collect many times for free."** A cold flow re-runs its producer for every collector. Two `collect` calls on a network-backed flow make two network calls. Share it with `stateIn` or `shareIn` if several collectors need the same upstream.

> [!TRAP]
> **"`combine` emits as soon as one source emits."** It emits only after every source has emitted at least once. A source that never emits (a network flow that hangs, a `MutableSharedFlow` with no replay) blocks the whole combined state. Give slow sources a starting value with `onStart`.

> [!TRAP]
> **"`flatMapMerge` keeps the order of the input."** It interleaves results by completion time. Use `flatMapConcat` for order, or carry an index and sort, or use `flatMapLatest` when only the latest matters.

> [!WARNING]
> Collecting a flow in `lifecycleScope.launch { }` from an Activity keeps collecting while the app is in the background, which wastes work and can update views that are stopped. Use `repeatOnLifecycle(Lifecycle.State.STARTED)` or `collectAsStateWithLifecycle` in Compose. The Coroutines on Android topic covers this in depth.

> [!WARNING]
> `launchIn(scope)` without `onEach` collects and throws the values away. And `collect` on an infinite flow never returns, so a second `collect` on the next line of the same coroutine never runs. Launch each collection separately.

> [!TRAP]
> **"`(1..1_000_000).asFlow()` stops at once when cancelled."** Collection-based flows skip the per-emission cancellation check for speed. A tight loop over them is cancelled only at the next suspension point that checks. Add `.cancellable()`.

## Interview questions

### Q1. What is a cold flow, and how is it different from a hot stream?

A cold flow is a description of how to produce values. Nothing runs until a terminal operator collects it, and every collector gets its own independent execution of the producer from the beginning. When the collector stops, the producer stops with it, because they run in the same coroutine.

A hot stream exists independently of collectors. It produces values whether or not anyone listens, and collectors see values from the moment they subscribe (plus any replay). In Kotlin, `StateFlow`, `SharedFlow` and channels are hot.

The practical consequence: a cold `flow { emit(api.load()) }` collected by two collectors performs two loads. For a single upstream shared by many collectors you convert it with `stateIn` or `shareIn`. Cold flows are the right default for repositories and data sources, because each consumer controls its own lifetime and nothing runs when nobody needs it.

### Q2. How does Flow implement backpressure?

By suspension. `emit` is a suspend call into the collector's lambda, and it does not return until the collector has processed the value. So a slow collector automatically slows the producer down. There is no request(n) protocol as in Reactive Streams, because the call stack itself is the protocol.

When you want something other than lockstep, you add an operator that puts a channel between producer and collector and runs the producer in a separate coroutine: `buffer(n)` queues values, `conflate()` keeps only the latest, and `collectLatest` or `mapLatest` cancel work on stale values. `buffer` can also drop values on overflow with `onBufferOverflow`.

This is simpler than RxJava, where `Observable` had no backpressure and `Flowable` needed explicit strategies, and it is one of the main reasons teams moved to Flow.

### Q3. What is context preservation, and why does `withContext` inside `flow {}` throw?

Context preservation is the rule that a flow emits values in the coroutine context of its collector. The `flow {}` builder enforces it: its `SafeCollector` checks on each `emit` that the current context matches the collector's, and throws `IllegalStateException: Flow invariant is violated` otherwise.

`withContext(Dispatchers.IO) { emit(x) }` switches context, so the emission happens on a different dispatcher from the collector and the check fails. Launching a coroutine inside `flow {}` and emitting from it fails for the same reason.

The rule exists so the collector controls where its code runs. A ViewModel collecting on Main is guaranteed to receive values on Main even if the repository switched threads upstream. The correct tools are `flowOn` to move the upstream, or `channelFlow` when you really need to emit from several coroutines.

### Q4. Where does `flowOn` apply, and how does it work internally?

`flowOn(context)` changes the context of the operators **above** it, up to the previous `flowOn`. Everything below it, including the collector, runs in the collector's context.

Internally, if the dispatcher changes, `flowOn` launches a new coroutine for the upstream in the new context, and the two coroutines communicate through a channel with the default buffer size. That has two effects people miss: the upstream can run ahead of the downstream by the buffer size, and `flowOn` is fused with adjacent `buffer`, `conflate` and `channelFlow` into one channel.

```kotlin
flow { emit(readFile()) }   // IO
    .map { parse(it) }       // IO
    .flowOn(Dispatchers.IO)
    .map { toUi(it) }        // collector's context (Main)
    .collect { show(it) }    // Main
```

In a layered app, the convention is that the layer that does blocking or heavy work applies `flowOn` with an injected dispatcher, so callers never need to know.

### Q5. Explain `flatMapConcat`, `flatMapMerge` and `flatMapLatest`, with a use case for each.

All three map each upstream value to an inner flow and flatten the results. They differ in what happens when a new inner flow arrives while one is running.

`flatMapConcat` collects inner flows strictly one after another. Order is preserved and there is no concurrency. Use it for ordered work such as uploading a queue of photos one at a time.

`flatMapMerge(concurrency)` collects up to `concurrency` inner flows at the same time (16 by default) and emits values as they arrive, so order is lost. Use it for parallel downloads with a cap.

`flatMapLatest` cancels the current inner flow as soon as a new upstream value arrives and switches to the new one. Use it for search-as-you-type, for "details of the selected item", or for anything keyed by the current user, so stale results never reach the UI.

All three are marked `@ExperimentalCoroutinesApi` in the current library, which in practice means "API shape may still change", not "unreliable". The library documentation also suggests not reaching for `flatMapConcat` when a suspending `map` would do, because linear chains are easier to read.

### Q6. What is the difference between `combine`, `zip` and `merge`?

`combine` emits whenever any source emits, passing the latest value of every source. It waits until each source has emitted at least once. Use it to build UI state from several independent streams.

`zip` pairs values by position: the first of A with the first of B, the second with the second. It waits for a partner for each value and completes when either side completes. It is rarely right for app state; it suits cases like pairing requests with responses in order.

`merge` interleaves several flows of the same type into one, forwarding values as they arrive with no combining. Use it to fold events from several sources into one stream.

The trap is the first emission of `combine`: one source that never emits blocks the whole result. Seed slow sources with `onStart { emit(default) }`.

### Q7. What does `catch` catch, and what is exception transparency?

`catch` catches exceptions thrown by the operators and producer **upstream** of it. It does not catch exceptions from operators below it or from the collector's lambda, and it does not intercept cancellation of the collecting coroutine.

Exception transparency is the rule behind that design: a flow must not swallow exceptions thrown by its downstream. When the collector throws, the exception propagates up through `emit` into the producer. If the producer caught it and kept emitting, it would hide a consumer bug and break the collector's expectations. The `flow {}` builder detects an emit after a downstream failure and throws `IllegalStateException`.

So the pattern is declarative. Put `catch` after the operators you want to protect, emit a fallback or log inside it, and move collector work into `onEach` before `catch` when that work must be covered too.

### Q8. How do `onCompletion`, `catch` and `finally` relate?

`onCompletion { cause -> }` runs when the flow completes for any reason: normal completion with `cause == null`, an exception, or cancellation. It is the declarative `finally`. It observes but does not handle: after it runs, an exception continues to propagate. It also sees exceptions from downstream, unlike `catch`.

`catch` handles upstream exceptions and can turn them into values. A `try/finally` around `collect` in imperative code does the same job as `onCompletion` from the collector's side.

Order matters. `onCompletion` before `catch` sees the original exception; after `catch`, it sees a normal completion if `catch` handled it. A common use is hiding a loading indicator in `onCompletion` and mapping the error to UI state in `catch`.

### Q9. What do `buffer`, `conflate` and `collectLatest` do, and when do you use each?

All three decouple a fast producer from a slow collector.

`buffer(capacity)` runs the producer in a separate coroutine and queues values in a channel. The producer suspends only when the buffer is full. Nothing is lost. Use it when every value matters but producer and consumer can overlap, such as reading and writing in a file copy.

`conflate()` keeps only the latest value. The producer never suspends, and the collector receives the most recent value whenever it finishes the previous one. Use it for progress, sensor readings or positions, where only the current value matters.

`collectLatest` cancels the collector's block for the previous value when a new value arrives. Use it when processing is expensive and stale work is wasted, for example rendering or diffing a list.

The difference between the last two: `conflate` lets the current processing finish and skips the values in between; `collectLatest` interrupts the current processing.

### Q10. What do `debounce` and `sample` do, and how do they differ from `throttleFirst`?

`debounce(timeout)` emits a value only after the upstream has been silent for `timeout`. Every new value resets the timer. The last value is always emitted when the upstream completes. It suits search fields: wait for the user to stop typing.

`sample(period)` emits the latest value at fixed intervals, if a new one arrived in that interval. It suits high-frequency data shown at a fixed rate, such as a sensor value redrawn every 100 ms.

`throttleFirst` is not in the library: it emits the first value and ignores others for a window. It suits button clicks, where the first tap should act immediately and the duplicates should be dropped. It is a few lines as a custom operator.

`debounce` and `sample` are `@FlowPreview` APIs and need an opt-in. In tests, all three work with virtual time from `kotlinx-coroutines-test`, so a 300 ms debounce is tested with `advanceTimeBy`, not real waiting.

### Q11. When do you need `channelFlow` instead of `flow`?

When values are produced by more than one coroutine, or when the producer needs to switch context while emitting. `flow {}` enforces that every `emit` happens in the collector's coroutine, so launching a child coroutine and emitting from it throws.

`channelFlow {}` gives the block a `ProducerScope`, which is both a `CoroutineScope` and a `SendChannel`. You can `launch` several children that `send` concurrently, and use `withContext`. The flow completes when the block and all its children finish. It is still cold: each collector gets its own channel and its own run.

`callbackFlow` is a `channelFlow` meant for wrapping callback APIs; it requires `awaitClose { unregister() }` at the end and throws if the block returns without it, which prevents leaking a listener.

The cost is a channel between producer and collector, which buffers (64 by default) and adds a little overhead per value. Use plain `flow` for sequential producers.

### Q12. How do you retry a failing flow with backoff?

`retry(n) { cause -> shouldRetry }` and `retryWhen { cause, attempt -> }` catch an upstream exception and resubscribe to the upstream, which for a cold flow re-runs the producer, for example the network call.

`retryWhen` is the general form. Its lambda is a suspend function, so you can `delay` for an exponential backoff with jitter and return `true` to retry or `false` to let the exception through. Cancelling the collector stops everything, including a backoff `delay`.

Production details: retry only on transient errors such as `IOException` or HTTP 5xx, never on 4xx; cap the delay; add jitter so many devices that failed together do not retry together; and place a `catch` after the retry to map the final failure to a UI state. If the request is not idempotent (a payment), every attempt must send the same idempotency key, saved before the first try, and the server must honour it.

### Q13. Is a flow cancellable? What happens to the producer when the collector stops?

Yes. Producer and collector run in the same coroutine (unless a buffer or `flowOn` splits them into two coroutines in the same scope), so cancelling the collector's coroutine cancels the producer.

`flow {}` checks cancellation on every `emit`, and any suspending call inside it (a `delay`, a Retrofit call) is cancellable. Terminal operators such as `first()` and `take(n)` stop the upstream early by throwing an internal `AbortFlowException`, which the operators handle; the producer sees it as cancellation, so a `finally` block in the producer runs.

The gaps are flows built from collections with `asFlow()` or `flowOf`, which skip the per-emission check for speed (add `.cancellable()`), and blocking code inside the producer, which cannot be interrupted by coroutine cancellation at all (use `runInterruptible` or check `ensureActive()`).

### Q14. How would you write a custom Flow operator?

As an extension that returns a new `flow {}` which collects the upstream and emits whatever it decides. Because collection and emission happen in the same coroutine, there is nothing else to manage: no subscriptions, no disposal, and cancellation and exceptions propagate correctly.

```kotlin
fun <T> Flow<T>.pairwise(): Flow<Pair<T, T>> = flow {
    var previous: Any? = NO_VALUE
    collect { value ->
        if (previous !== NO_VALUE) {
            @Suppress("UNCHECKED_CAST")
            emit(previous as T to value)
        }
        previous = value
    }
}
private val NO_VALUE = Any()
```

The rules: never emit from another coroutine (use `channelFlow` for that), never wrap `emit` in a try/catch that swallows downstream exceptions, keep state local to the `flow {}` block so each collection is independent, and inject time sources for testing. For many cases `transform`, `scan` or `runningFold` already do the job without a new operator.

### Q15. A screen shows a list from Room and a "last refreshed" label from DataStore. The list sometimes appears late. What do you check?

First, `combine`. If the list and the label are combined, nothing renders until both sources emit once. A DataStore read that is slow on first launch delays the list. Fix it by giving the label a starting value with `onStart` or making it nullable in the state.

Second, the collector. If the screen collects in a `lifecycleScope.launch` block that also collects another infinite flow first, the second `collect` never starts. Each flow needs its own coroutine, or a combined state.

Third, threading and work. Heavy mapping in the collector on Main, without `flowOn`, delays the first frame. And Room re-emits on every write to the table; without `distinctUntilChanged` before the heavy mapping, each unrelated write repeats that work.

> [!SENIOR]
> A senior answer brings a method, not a guess: add `onEach` logging with timestamps per source, or a Perfetto trace section around the first emission, then fix the slowest source. Then encode the lesson in the architecture: every UI state has a sensible initial value, and the ViewModel exposes one `StateFlow` built with `stateIn`.

### Q16. How do you test a flow that uses `debounce` and `flatMapLatest`?

With `runTest` and virtual time. Inject the dispatcher, drive the input with a `MutableStateFlow`, and advance the test scheduler instead of sleeping. Turbine makes the assertions readable.

```kotlin
@Test
fun `only the last query is searched`() = runTest {
    val repo = FakeSearchRepository()               // records terms; search() delays, or Loading may be conflated away
    val vm = SearchViewModel(repo)
    vm.results.test {
        assertEquals(SearchUiState.Idle, awaitItem())
        vm.onQueryChanged("ko")
        advanceTimeBy(100)
        vm.onQueryChanged("kotlin")                 // within the debounce window
        advanceTimeBy(301)
        assertEquals(SearchUiState.Loading, awaitItem())
        assertIs<SearchUiState.Results>(awaitItem())
        assertEquals(listOf("kotlin"), repo.searchedTerms)
        cancelAndIgnoreRemainingEvents()
    }
}
```

The points to say out loud: the ViewModel uses `viewModelScope`, so the test needs `Dispatchers.setMain` with a test dispatcher (a JUnit rule); a `StateFlow` built with `WhileSubscribed` only runs while Turbine is subscribed; and virtual time makes a 300 ms debounce test run in milliseconds. The testing section owns the details.

### Q17. How does Flow compare with RxJava for an interviewer who still uses Rx?

Conceptually they are close: cold streams, operators, hot subjects. The mechanics differ in ways that matter.

| Concern | RxJava | Flow |
| --- | --- | --- |
| Backpressure | `Flowable` with strategies, `Observable` has none | Built in through suspension |
| Threading | `subscribeOn` and `observeOn`, easy to leak threads downstream | `flowOn` for upstream only, context preservation for downstream |
| Cancellation | `Disposable`, must be stored and cleared | Structured: cancelling the scope cancels collection |
| Errors | `onError` terminates the stream | Exceptions propagate, `catch` and `retry` operators |
| Hot streams | Subjects, `share`, `replay` | `SharedFlow`, `StateFlow`, `shareIn`, `stateIn` |
| Single values | `Single`, `Maybe`, `Completable` | Plain `suspend` functions |

The strongest argument for Flow on Android is structured cancellation tied to `viewModelScope` and the lifecycle, and the fact that single results are just suspend functions. The interop topic covers migration.

### Q18. Design the data flow for a screen that shows cached data immediately, refreshes from the network, and handles offline.

The database is the single source of truth. The repository exposes `Flow<List<Item>>` from Room; the UI never reads the network directly. A separate `suspend fun refresh()` fetches from the network and writes to the database; Room's invalidation then re-emits the list.

The ViewModel combines three things: the Room flow, a refresh status (`MutableStateFlow<RefreshState>`), and connectivity as a `Flow<Boolean>` from a `callbackFlow` around `ConnectivityManager`. `combine` produces one `UiState`, and `stateIn(viewModelScope, WhileSubscribed(5_000), initial)` shares it. Refresh is triggered on start and when connectivity returns, through `connectivity.filter { it }.onEach { refresh() }.launchIn(viewModelScope)`.

Errors from refresh update the refresh status and never complete the Room flow, so cached data stays on screen with an "offline, showing saved data" banner.

> [!SENIOR]
> The senior points: separate the read path (a long-lived Flow) from the write path (one-shot suspend calls or WorkManager for guaranteed sync), seed every source so `combine` never stalls, use `distinctUntilChanged` because Room re-emits on unrelated writes, and make refresh idempotent and deduplicated so reconnect storms do not fire ten refreshes. The offline-first topic covers sync in depth.

## Problem solving

### Problem 1: Implement `throttleFirst` and explain why it cannot use `debounce`

Button clicks should trigger an action immediately, and further clicks within 500 ms should be ignored. Implement `Flow<T>.throttleFirst(windowMs)` without wall-clock dependencies in tests, and explain why `debounce(500)` is the wrong tool.

#### Solution

```kotlin
fun <T> Flow<T>.throttleFirst(
    windowMs: Long,
    now: () -> Long,                     // inject: SystemClock.elapsedRealtime in prod, testScheduler.currentTime in tests
): Flow<T> = flow {
    require(windowMs > 0)
    var lastEmission: Long? = null
    collect { value ->
        val t = now()
        val last = lastEmission
        if (last == null || t - last >= windowMs) {
            lastEmission = t
            emit(value)
        }
    }
}

// Test with virtual time
@Test
fun throttles() = runTest {
    val clicks = flow {
        emit(1); delay(100); emit(2); delay(500); emit(3)
    }
    val result = clicks.throttleFirst(500) { testScheduler.currentTime }.toList()
    assertEquals(listOf(1, 3), result)
}
```

`debounce` waits for silence, so the first click would only act after 500 ms of no clicks, which feels laggy, and a user who taps repeatedly would delay the action indefinitely. Throttle-first acts on the leading edge and drops followers.

Complexity is O(1) per value with O(1) state. The state lives inside the `flow {}` block, so each collector has its own window. `elapsedRealtime` is the right production clock because it is monotonic, unlike `System.currentTimeMillis`, which jumps when the user changes the time.

### Problem 2: Typeahead with loading, errors and stale-result protection

Build a `StateFlow<SearchState>` from a `StateFlow<String>` of query text. Requirements: ignore queries shorter than 2 characters, wait 300 ms after typing, never show results for an older query, show a loading state, show an error for a failed search but keep searching for later queries, and cache results per query for the lifetime of the ViewModel.

#### Solution

```kotlin
sealed interface SearchState {
    data object Idle : SearchState
    data class Loading(val query: String) : SearchState
    data class Results(val query: String, val items: List<Hit>) : SearchState
    data class Failed(val query: String, val message: String) : SearchState
}

@OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
fun searchState(
    queries: Flow<String>,
    search: suspend (String) -> List<Hit>,
    scope: CoroutineScope,
): StateFlow<SearchState> {
    val cache = mutableMapOf<String, List<Hit>>()       // never touched by two coroutines at once

    return queries
        .map { it.trim().lowercase() }
        .debounce(300)
        .distinctUntilChanged()
        .flatMapLatest { q ->
            when {
                q.length < 2 -> flowOf(SearchState.Idle)
                q in cache -> flowOf(SearchState.Results(q, cache.getValue(q)))
                else -> flow {
                    emit(SearchState.Loading(q))
                    val hits = search(q)                 // cancelled if a newer query arrives
                    cache[q] = hits
                    emit(SearchState.Results(q, hits))
                }.catch { e -> emit(SearchState.Failed(q, e.message ?: "Search failed")) }
            }
        }
        .stateIn(scope, SharingStarted.WhileSubscribed(5_000), SearchState.Idle)
}
```

Why each piece is there: `debounce` limits requests to pauses in typing; `distinctUntilChanged` after normalisation avoids searching "Kotlin" and "kotlin " twice; `flatMapLatest` cancels the in-flight request, so a slow response for "ko" can never overwrite "kotlin"; the inner `catch` keeps the outer pipeline alive after a failure. One gap remains: during the 300 ms debounce the previous search is still running and may deliver, which is why every state carries its `query`, so the UI can compare it with the text field.

The cache is safe without a lock because `flatMapLatest` runs one inner flow at a time (it cancels the previous one and waits for it to finish before starting the next), and nothing else touches the map. An unbounded map is fine for a screen; for longer lifetimes, use an `LruCache`. Requests per typing burst drop from one per keystroke to one per pause.

### Problem 3: Predict the output

What does this print, and roughly how long does it take?

```kotlin
fun main() = runBlocking {
    val start = System.currentTimeMillis()
    flow {
        for (i in 1..3) {
            println("emit $i on ${Thread.currentThread().name}")
            emit(i)
        }
    }
        .map { it * 10 }
        .flowOn(Dispatchers.Default)
        .onEach { delay(100) }
        .collect { println("got $it on ${Thread.currentThread().name}") }
    println("took ~${System.currentTimeMillis() - start} ms")
}
```

#### Solution

```text
emit 1 on DefaultDispatcher-worker-1
emit 2 on DefaultDispatcher-worker-1
emit 3 on DefaultDispatcher-worker-1
got 10 on main
got 20 on main
got 30 on main
took ~300 ms
```

The three `emit` lines come first (their worker thread name may vary) because `flowOn(Dispatchers.Default)` runs the producer and `map` in a separate coroutine connected by a buffered channel. The producer does no waiting, so it fills the buffer with all three values immediately, long before the collector finishes its first 100 ms delay.

`onEach` and `collect` are below `flowOn`, so they run in the `runBlocking` coroutine on `main`. Total time is about 3 x 100 ms because the producer's work overlaps with the collector's delays.

Remove `flowOn` and the output interleaves (`emit 1`, `got 10`, `emit 2`, `got 20`...) on `main`, still about 300 ms here because the producer is instant. With a producer that also takes 100 ms per value, the version without `flowOn` takes about 600 ms and the version with it about 400 ms: that is the concurrency `flowOn` introduces.

## Recap

- `Flow` is two interfaces: `collect` calls `emit` on the collector, and both suspend. Backpressure is suspension, with no protocol on top.
- Cold flows run the producer once per collector; share an upstream with `stateIn` or `shareIn`.
- The `flow {}` builder enforces context preservation and exception transparency. No `withContext` or child coroutines around `emit`; use `flowOn` or `channelFlow`.
- `flowOn` affects only upstream operators and adds a buffered channel and a second coroutine; it fuses with `buffer` and `conflate`.
- Flattening: `flatMapConcat` for order, `flatMapMerge` for bounded parallelism (default 16), `flatMapLatest` for "only the newest matters".
- `combine` uses the latest of each source but waits for every source to emit once; `zip` pairs by position; `merge` interleaves.
- `buffer` queues, `conflate` keeps the latest and lets current work finish, `collectLatest` cancels current work.
- `catch` sees only upstream failures, not the collector's own cancellation; `onCompletion` observes every ending; `retryWhen` resubscribes, with backoff and jitter in production.
- `debounce` and `sample` are `FlowPreview`; the flatMap family and `chunked` are experimental. 1.10 added `any`, `all`, `none`; 1.11 added `associate`-style terminal operators.
