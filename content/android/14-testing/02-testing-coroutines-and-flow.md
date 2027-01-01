---
title: Testing Coroutines & Flow
summary: How kotlinx-coroutines-test works (the scheduler, virtual time, runTest, StandardTestDispatcher versus UnconfinedTestDispatcher, TestScope and backgroundScope), replacing Dispatchers.Main, injecting dispatchers, testing StateFlow and SharedFlow, Turbine, and testing timeouts, debounce and retries deterministically.
level: advanced
tags: [android, kotlin, coroutines, flow, testing, runtest, turbine, stateflow, virtual-time]
checked: 2026-12-23
---

## Overview

Coroutine code is asynchronous by design, and naive tests for it are either slow (real `delay`), flaky (real threads), or silently wrong (the assertion runs before the coroutine did). `kotlinx-coroutines-test` fixes this with three ideas: a **scheduler with virtual time**, **test dispatchers** that run work only when the scheduler says so, and **`runTest`**, which runs a test body in that world and checks that nothing leaked or failed.

Interviewers use this topic to see whether you understand coroutines deeply enough to control them. Typical questions: "Why does `advanceTimeBy(300)` not trigger my 300 ms debounce?", "What is the difference between `StandardTestDispatcher` and `UnconfinedTestDispatcher`?", "Why does my test never see the Loading state?", "Why does this test hang for 60 seconds?", "How do you test a `stateIn(WhileSubscribed)` flow?", and "Why must dispatchers be injected?".

This page builds on the concurrency section (*Dispatchers & Thread Switching*, *Flow Fundamentals & Operators*, *StateFlow, SharedFlow & Hot Flows*) and on *Testing Strategy, JUnit & MockK*. The examples use kotlinx.coroutines 1.11 and Turbine 1.2.

## How it works under the hood

### Why `runBlocking` is not enough

`runBlocking` runs a coroutine on the current thread and blocks until it completes. In a test it has three problems:

1. **Real time.** `delay(5_000)` in the code under test takes five real seconds. A suite of retry and debounce tests takes minutes.
2. **No control over ordering.** You cannot say "run what is ready now, but not the timer that fires in 300 ms", so you cannot assert intermediate states.
3. **Leaks and lost failures.** Coroutines launched into other scopes (a `viewModelScope`, an injected application scope) keep running after the test, and their exceptions go to the global handler instead of failing the test.

### The scheduler and virtual time

At the centre is `TestCoroutineScheduler`. It keeps a priority queue of **tasks ordered by virtual time**, then by insertion order, and a `currentTime` that starts at 0. Nothing in it is real time: a `delay(1_000)` on a test dispatcher does not sleep, it enqueues the continuation at `currentTime + 1000`.

The scheduler only moves when asked:

| Call | What it does |
| --- | --- |
| `runCurrent()` | Runs every task scheduled at the current virtual time, including tasks those tasks schedule at the same time. Time does not move |
| `advanceTimeBy(n)` | Runs tasks scheduled **strictly before** `currentTime + n`, then sets the time to `currentTime + n`. Tasks scheduled exactly at that moment are not run |
| `advanceUntilIdle()` | Runs tasks, jumping time forward to each next task, until nothing is left except work in `backgroundScope`, which it does not wait for |
| `currentTime` | The virtual time in milliseconds |
| `timeSource` / `testTimeSource` | A `TimeSource` backed by virtual time, for code that measures durations |

```mermaid
flowchart LR
  subgraph Q["Scheduler queue ordered by virtual time"]
    T0["t=0: resume launch A"]
    T1["t=300: debounce fires"]
    T2["t=1000: retry after backoff"]
  end
  RC["runCurrent"] -->|"runs"| T0
  ATB["advanceTimeBy 300"] -->|"runs tasks before 300 only"| T0
  AUI["advanceUntilIdle"] -->|"runs all, time ends at 1000"| T2
```

The "strictly before" rule of `advanceTimeBy` is the most common surprise. After `advanceTimeBy(300)`, a task at exactly 300 has *not* run; call `runCurrent()` (or advance by 301). The design lets you assert the state **just before** a timer fires and then **at** the moment it fires.

### Test dispatchers

A test dispatcher is a `CoroutineDispatcher` that, instead of using threads, hands every dispatched task to a scheduler. Two flavours:

| | `StandardTestDispatcher` | `UnconfinedTestDispatcher` |
| --- | --- | --- |
| New coroutine (`launch`, `async`) | Queued; runs when the scheduler runs (the test yields, `runCurrent`, `advance*`) | Starts **eagerly**, in place, until its first suspension |
| Resumption after `delay` | Through the scheduler at the virtual time | Through the scheduler at the virtual time |
| Ordering | Realistic, like a single-threaded event loop | Like `Dispatchers.Unconfined`: depends on who resumes whom |
| Good for | Default for code under test; asserting intermediate states | Collectors that must subscribe immediately; `Dispatchers.Main` replacement when you want `launch` to run at once |
| Risk | Forgetting to advance, so nothing happens | Hides ordering bugs that a real dispatcher would expose |

Both take a `scheduler` parameter. **All test dispatchers in one test must share one scheduler**, otherwise there are two independent virtual clocks and `runTest` fails with an error about different schedulers. That is why you write `StandardTestDispatcher(testScheduler)` inside `runTest`.

### `runTest`

`runTest { }` does the following:

1. Creates a `TestScope` with a `StandardTestDispatcher` (unless you pass a dispatcher), a fresh scheduler, and an exception handler that collects uncaught exceptions.
2. Runs the body as a coroutine on that dispatcher. Whenever the body suspends and nothing is ready at the current time, the scheduler **automatically advances virtual time** to the next task. So inside `runTest`, a `delay(10_000)` in the body itself returns instantly with `currentTime == 10_000`.
3. When the body finishes, it keeps running the scheduler and **waits for all child coroutines of the test scope** to complete.
4. Cancels `backgroundScope`, then runs whatever other scopes (such as `viewModelScope`) still have queued on the scheduler.
5. Rethrows the first failure, with others attached as suppressed: from the body, from children, or uncaught exceptions from other coroutines that reached the handler while the test ran.
6. Fails if the whole test does not finish within a **real-time timeout**, 60 seconds by default, configurable with `runTest(timeout = 10.seconds)` or the `kotlinx.coroutines.test.default_timeout` system property. The error lists the coroutines that were still active.

```mermaid
sequenceDiagram
  participant T as Test method
  participant RT as runTest
  participant S as Scheduler
  participant B as Test body
  T->>RT: runTest with body
  RT->>B: start body on StandardTestDispatcher
  B->>S: launch and delay enqueue tasks
  S-->>B: run tasks, auto advance time when body waits
  B-->>RT: body returns
  RT->>S: run tasks until all children complete
  RT->>RT: cancel backgroundScope, run remaining tasks
  RT-->>T: rethrow collected failures or pass
```

Rules that follow from this:

- `runTest` must be **the return value** of the test function (`fun test() = runTest { }`). On the JVM it returns `TestResult` (an alias for `Unit`); on JS it is a promise, and the same code is multiplatform only if you return it.
- Call it **once per test**. Do not nest it or mix it with `runBlocking`.
- A child that never completes (collecting an infinite flow, `awaitCancellation()`) makes `runTest` wait until the real timeout. Put such work in `backgroundScope`.

### `TestScope` and `backgroundScope`

`TestScope` is the receiver of the `runTest` body. It exposes `testScheduler`, `currentTime`, `advanceTimeBy`, `advanceUntilIdle`, `runCurrent`, `testTimeSource` and `backgroundScope`.

`backgroundScope` is a scope for coroutines that should live for the whole test and then be **cancelled without failing it**: collectors of hot flows, a DataStore's scope, an application scope injected into a repository. An exception inside it still fails the test, but its never-ending nature does not.

### `Dispatchers.Main` in tests

On a JVM test there is no Android main looper, so touching `Dispatchers.Main` throws an `IllegalStateException` that tells you to call `Dispatchers.setMain`. `viewModelScope` and `lifecycleScope` use `Dispatchers.Main.immediate`, so every ViewModel test needs a replacement.

`Dispatchers.setMain(dispatcher)` installs a `TestMainDispatcher` that delegates to your dispatcher; `Dispatchers.resetMain()` removes it. Two important details:

- If Main is set to a **test dispatcher**, then `runTest`, and any test dispatcher created without an explicit scheduler, **reuse Main's scheduler**. That is how a `MainDispatcherRule` and `runTest` end up on the same virtual clock without passing schedulers around.
- `Main.immediate` on the test Main dispatcher is the same test dispatcher. With a `StandardTestDispatcher`, `viewModelScope.launch` is **queued** (not immediate as on a device); with an `UnconfinedTestDispatcher`, it runs eagerly, which is closer to `Main.immediate` when called from the main thread. That is why many projects, Now in Android among them, default the rule to `UnconfinedTestDispatcher`.

Wrap set and reset in a JUnit rule (or a JUnit 5 extension) so no test can forget the reset and leak a test dispatcher into the next test.

### Injecting dispatchers

Code that hard-codes `Dispatchers.IO` or `Dispatchers.Default` escapes the test scheduler: that work runs on real threads, real delays take real time, and the test races it. The convention from Android's coroutine guidance is to **inject dispatchers** (constructor parameter, a qualifier in Hilt such as `@IoDispatcher`, or a small provider interface) and keep `withContext` inside the class that does the blocking work, making its functions main-safe.

In tests, pass `StandardTestDispatcher(testScheduler)` (or `UnconfinedTestDispatcher(testScheduler)`), so `withContext(io)` becomes a hop on the same virtual clock. The *Dispatchers & Thread Switching* topic covers the production side.

The same applies to **scopes**: a repository that launches into an application-lifetime scope should take that scope as a parameter so a test can pass `backgroundScope` and have it cancelled.

### Testing hot flows

**StateFlow conflates and skips equal values.** If the ViewModel sets `Loading` then `Success` before the collector gets a chance to run, the collector only sees `Success`. Whether intermediate states are observable depends on the dispatchers:

- With the code under test on `StandardTestDispatcher` and a collector on `UnconfinedTestDispatcher`, the collector runs immediately on each value as it is set, so it sees every distinct state, even two set in the same task. Turbine collects this way.
- If the collector cannot run in between, it only sees the last value. That happens when it is queued itself, and also when the ViewModel runs on an `UnconfinedTestDispatcher` as Main and the fake repository returns synchronously (no suspension): the resumed collector waits until the eager coroutine is done, so `Loading` is lost. Make the fake controllable (a `CompletableDeferred`, a `MutableSharedFlow` the test drives) so the test decides when the data arrives.

**`stateIn(scope, WhileSubscribed(...), initial)` only runs its upstream while there is a subscriber.** Reading `value` without any collector returns the initial value forever. A test must subscribe: collect in `backgroundScope` (with an unconfined dispatcher so it subscribes at once), or use Turbine.

**`SharedFlow` with `replay = 0` drops values emitted with no subscribers.** Subscribe first, then act. With Turbine, start `test {}` before triggering the event; with a manual collector, launch it on an unconfined dispatcher in `backgroundScope` first.

### Turbine

Turbine (`app.cash.turbine`) turns a flow into a queue of events you can await:

| Function | Meaning |
| --- | --- |
| `flow.test { }` | Collects the flow for the duration of the block and validates at the end |
| `awaitItem()` | Suspends until the next value arrives; fails if the next event is completion or error |
| `awaitComplete()`, `awaitError()` | Expect completion or an exception |
| `skipItems(n)` | Consume and ignore n items |
| `expectMostRecentItem()` | Consume all items received so far and return the last one |
| `expectNoEvents()` | Assert nothing has arrived (yet) |
| `cancelAndIgnoreRemainingEvents()` | Stop collecting and ignore anything unconsumed |
| `cancelAndConsumeRemainingEvents()` | Stop and return the unconsumed events for assertion |
| `turbineScope { flow.testIn(backgroundScope) }` | Test several flows at once |
| `Turbine<T>()` | A standalone channel-like test helper, useful inside fakes to record calls |

Under the hood `test {}` launches a collector that **starts eagerly** and pushes every event into a channel; `awaitItem()` receives from it. When the block ends, Turbine cancels the collection and **fails if there are unconsumed events**, which catches "the screen emitted an extra state I did not expect".

Two timing facts:

- Inside `runTest`, while `awaitItem()` suspends the test body, the scheduler runs queued work and auto-advances virtual time, so a debounce or a delay in the code under test is skipped and the item arrives.
- Turbine's own timeout (3 seconds by default, `test(timeout = ...)` to change it) is **wall-clock** time. If an item never arrives, the test fails after 3 real seconds with "No value produced", not after the 60 second `runTest` timeout.

### Timeouts, debounce and retries

All of these are `delay` underneath, so all of them are virtual in `runTest` provided the code runs on a test dispatcher:

- `withTimeout(5_000) { ... }`: if the block suspends forever, the timeout fires when virtual time reaches 5000, in microseconds of real time.
- `debounce(300)`: emissions inside 300 ms are dropped; advance by 299 and assert nothing, then advance past 300 and assert the item. Remember `advanceTimeBy` is strictly before.
- Retry with exponential backoff: assert the number of calls and the `currentTime` when each happened, without waiting.

What is **not** virtual: `Thread.sleep`, `System.currentTimeMillis()`, real dispatchers, OkHttp timeouts, Room's own executors, and Turbine's timeout. Code that measures elapsed time should take a `TimeSource` or clock so a test can pass `testTimeSource`.

### Old APIs and recent changes

The 1.5-era API (`runBlockingTest`, `TestCoroutineDispatcher`, `TestCoroutineScope`) was replaced in 1.6 by `runTest`, `StandardTestDispatcher`, `UnconfinedTestDispatcher` and `TestScope`, mainly because `runBlockingTest` ran everything eagerly (hiding ordering) and advanced time in surprising ways. 1.7 replaced `dispatchTimeoutMs` with a whole-test `timeout`, and 1.8 set its default to 60 seconds. The old API was deprecated step by step and is no longer in the 1.11 artifact, so code that still uses it does not compile: migrate to `runTest`.

Compose UI tests made the same move: the v2 test rules (package `androidx.compose.ui.test.junit4.v2`) run effects on a `StandardTestDispatcher`, while the deprecated original rules use an `UnconfinedTestDispatcher`. That surfaces the same ordering assumptions there; *Compose UI Tests & Espresso* covers it.

## Code examples

### Dependencies

```toml
[libraries]
kotlinx-coroutines-test = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-test", version = "1.11.0" }
turbine = { module = "app.cash.turbine:turbine", version = "1.2.1" }
```

```kotlin
dependencies {
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.turbine)
}
```

### A `MainDispatcherRule` and a JUnit 5 extension

```kotlin
// core/testing: JUnit 4 rule
class MainDispatcherRule(
    val testDispatcher: TestDispatcher = UnconfinedTestDispatcher(),
) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(testDispatcher)
    override fun finished(description: Description) = Dispatchers.resetMain()
}
```

```kotlin
// core/testing: JUnit 5/6 extension with the same behaviour
class MainDispatcherExtension(
    private val testDispatcher: TestDispatcher = UnconfinedTestDispatcher(),
) : BeforeEachCallback, AfterEachCallback {
    override fun beforeEach(context: ExtensionContext) = Dispatchers.setMain(testDispatcher)
    override fun afterEach(context: ExtensionContext) = Dispatchers.resetMain()
}

// Usage: @JvmField @RegisterExtension val main = MainDispatcherExtension()
```

Because Main is a test dispatcher, `runTest` in the same test reuses its scheduler, so `advanceUntilIdle()` also drives `viewModelScope`.

### Injecting dispatchers

```kotlin
@Qualifier @Retention(AnnotationRetention.BINARY) annotation class IoDispatcher
@Qualifier @Retention(AnnotationRetention.BINARY) annotation class DefaultDispatcher

@Module
@InstallIn(SingletonComponent::class)
object DispatchersModule {
    @Provides @IoDispatcher fun io(): CoroutineDispatcher = Dispatchers.IO
    @Provides @DefaultDispatcher fun default(): CoroutineDispatcher = Dispatchers.Default
}

class ReportRepository @Inject constructor(
    private val dao: ReportDao,
    @IoDispatcher private val io: CoroutineDispatcher,
    @DefaultDispatcher private val cpu: CoroutineDispatcher,
) {
    // Main-safe: callers do not need to know about threads.
    suspend fun exportCsv(): String {
        val rows = withContext(io) { dao.allRowsBlocking() }
        return withContext(cpu) { rows.joinToString("\n") { it.toCsvLine() } }
    }
}

class ReportRepositoryTest {
    @Test
    fun `exports rows as csv`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)   // same virtual clock
        val repo = ReportRepository(FakeReportDao(rows = 2), io = dispatcher, cpu = dispatcher)

        assertThat(repo.exportCsv().lines()).hasSize(2)
    }
}
```

### Virtual time, step by step

```kotlin
@Test
fun `virtual time semantics`() = runTest {
    val log = mutableListOf<String>()

    launch {                              // queued on StandardTestDispatcher
        log += "start@$currentTime"
        delay(300)
        log += "after300@$currentTime"
        delay(700)
        log += "after1000@$currentTime"
    }

    assertThat(log).isEmpty()             // launch has not run yet

    runCurrent()
    assertThat(log).containsExactly("start@0")

    advanceTimeBy(300)                    // runs tasks strictly before t=300
    assertThat(log).containsExactly("start@0")
    assertThat(currentTime).isEqualTo(300)

    runCurrent()                          // now the task at t=300 runs
    assertThat(log).containsExactly("start@0", "after300@300")

    advanceUntilIdle()
    assertThat(log).containsExactly("start@0", "after300@300", "after1000@1000")
}
```

The whole test runs in a few milliseconds of real time.

### Standard versus Unconfined ordering

```kotlin
@Test
fun `standard dispatcher queues new coroutines`() = runTest {
    val order = mutableListOf<Int>()
    launch { order += 2 }
    order += 1
    advanceUntilIdle()
    assertThat(order).containsExactly(1, 2).inOrder()
}

@Test
fun `unconfined dispatcher starts them eagerly`() = runTest(UnconfinedTestDispatcher()) {
    val order = mutableListOf<Int>()
    launch { order += 2 }                 // runs now, up to its first suspension
    order += 1
    assertThat(order).containsExactly(2, 1).inOrder()
}
```

### Seeing every UI state with a controllable fake

```kotlin
class ArticleViewModel(private val repo: ArticleRepository) : ViewModel() {
    private val _state = MutableStateFlow<ArticleUiState>(ArticleUiState.Idle)
    val state: StateFlow<ArticleUiState> = _state.asStateFlow()

    fun load(id: String) {
        viewModelScope.launch {
            _state.value = ArticleUiState.Loading
            _state.value = repo.article(id).fold(
                onSuccess = { ArticleUiState.Content(it) },
                onFailure = { ArticleUiState.Error(it.message ?: "error") },
            )
        }
    }
}

class ControllableArticleRepository : ArticleRepository {
    private val pending = CompletableDeferred<Result<Article>>()
    fun complete(result: Result<Article>) = pending.complete(result)
    override suspend fun article(id: String): Result<Article> = pending.await()  // suspends until the test says so
}

class ArticleViewModelTest {
    @get:Rule val main = MainDispatcherRule()

    @Test
    fun `shows loading, then content`() = runTest {
        val repo = ControllableArticleRepository()
        val vm = ArticleViewModel(repo)

        vm.state.test {
            assertThat(awaitItem()).isEqualTo(ArticleUiState.Idle)

            vm.load("42")
            assertThat(awaitItem()).isEqualTo(ArticleUiState.Loading)

            repo.complete(Result.success(Article("42", "Title")))
            assertThat(awaitItem()).isEqualTo(ArticleUiState.Content(Article("42", "Title")))
        }
    }
}
```

With a fake that returned immediately (and Main unconfined, as here), `Loading` would be overwritten before the collector ran and the second `awaitItem()` would receive `Content`. The controllable fake makes the test express the real sequence.

### Testing `stateIn(WhileSubscribed)` without Turbine

```kotlin
class FeedViewModel(repo: FeedRepository) : ViewModel() {
    val uiState: StateFlow<FeedUiState> = repo.feed
        .map { FeedUiState.Ready(it) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), FeedUiState.Loading)
}

class FeedViewModelTest {
    @get:Rule val main = MainDispatcherRule()

    @Test
    fun `ui state follows repository`() = runTest {
        val repo = FakeFeedRepository()
        val vm = FeedViewModel(repo)

        // Without a subscriber the upstream never starts and value stays Loading.
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.uiState.collect()
        }

        repo.emit(listOf(Post("a")))
        assertThat(vm.uiState.value).isEqualTo(FeedUiState.Ready(listOf(Post("a"))))

        repo.emit(listOf(Post("a"), Post("b")))
        assertThat(vm.uiState.value).isEqualTo(FeedUiState.Ready(listOf(Post("a"), Post("b"))))
    }
}
```

The collector lives in `backgroundScope`, so `runTest` cancels it at the end instead of waiting for it forever.

### Turbine with several flows and with expectations of silence

```kotlin
@Test
fun `selecting a filter updates list and title together`() = runTest {
    val vm = InboxViewModel(FakeInboxRepository(sampleMessages))

    turbineScope {
        val list = vm.messages.testIn(backgroundScope)
        val title = vm.title.testIn(backgroundScope)

        assertThat(list.awaitItem()).hasSize(5)
        assertThat(title.awaitItem()).isEqualTo("All")

        vm.selectFilter(Filter.Unread)

        assertThat(list.awaitItem()).hasSize(2)
        assertThat(title.awaitItem()).isEqualTo("Unread")

        vm.selectFilter(Filter.Unread)    // same filter again
        list.expectNoEvents()             // StateFlow skips equal values
        title.expectNoEvents()

        list.cancelAndIgnoreRemainingEvents()
        title.cancelAndIgnoreRemainingEvents()
    }
}
```

### Testing one-off events on a SharedFlow or Channel

```kotlin
class PaymentViewModel(private val pay: PayUseCase) : ViewModel() {
    private val _events = Channel<PaymentEvent>(Channel.BUFFERED)
    val events: Flow<PaymentEvent> = _events.receiveAsFlow()

    fun confirm() = viewModelScope.launch {
        when (pay()) {
            PayResult.Ok -> _events.send(PaymentEvent.NavigateToReceipt)
            PayResult.Declined -> _events.send(PaymentEvent.ShowMessage("Card declined"))
        }
    }
}

@Test
fun `declined payment emits one message event`() = runTest {
    val vm = PaymentViewModel(pay = { PayResult.Declined })

    vm.events.test {
        vm.confirm()
        assertThat(awaitItem()).isEqualTo(PaymentEvent.ShowMessage("Card declined"))
        expectNoEvents()                  // exactly one event
    }
}
```

With a buffered `Channel`, the event survives even if it is sent before collection starts. With a `MutableSharedFlow(replay = 0)` it would be lost, so the test must subscribe (start `test {}`) before calling `confirm()`, exactly as the UI must be collecting before the event is emitted.

### Testing debounce in a search flow

```kotlin
class SearchViewModel(
    private val repo: SearchRepository,
) : ViewModel() {
    private val query = MutableStateFlow("")

    val results: StateFlow<List<String>> = query
        .debounce(300)
        .filter { it.length >= 2 }
        .distinctUntilChanged()
        .mapLatest { repo.search(it) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun onQueryChange(text: String) { query.value = text }
}

class SearchViewModelTest {
    @get:Rule val main = MainDispatcherRule(StandardTestDispatcher())

    @Test
    fun `only the settled query is searched`() = runTest {
        val repo = RecordingSearchRepository()
        val vm = SearchViewModel(repo)
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.results.collect() }

        vm.onQueryChange("ka")
        advanceTimeBy(100)
        vm.onQueryChange("kot")
        advanceTimeBy(100)
        vm.onQueryChange("kotlin")

        advanceTimeBy(299)                // strictly before the 300 ms deadline
        assertThat(repo.queries).isEmpty()

        advanceTimeBy(2)                  // passes the deadline
        runCurrent()
        assertThat(repo.queries).containsExactly("kotlin")
        assertThat(vm.results.value).containsExactly("kotlin result")
    }
}
```

Here Main is a `StandardTestDispatcher`, so `runTest` shares its scheduler and `advanceTimeBy` drives the debounce inside `viewModelScope`.

### Testing a timeout and a retry with backoff

```kotlin
suspend fun <T> retryWithBackoff(
    times: Int,
    initialDelayMs: Long,
    factor: Double = 2.0,
    block: suspend () -> T,
): T {
    var delayMs = initialDelayMs
    repeat(times - 1) {
        try { return block() } catch (e: IOException) { /* retryable */ }
        delay(delayMs)
        delayMs = (delayMs * factor).toLong()
    }
    return block()                        // last attempt propagates its exception
}

class RetryTest {
    @Test
    fun `retries with exponential backoff, then succeeds`() = runTest {
        val attemptsAt = mutableListOf<Long>()
        var calls = 0

        val result = retryWithBackoff(times = 4, initialDelayMs = 1_000) {
            attemptsAt += currentTime
            if (++calls < 3) throw IOException("flaky") else "ok"
        }

        assertThat(result).isEqualTo("ok")
        assertThat(attemptsAt).containsExactly(0L, 1_000L, 3_000L).inOrder()  // 1 s then 2 s
    }

    @Test
    fun `gives up after the last attempt`() = runTest {
        val error = runCatching {
            retryWithBackoff(times = 3, initialDelayMs = 500) { throw IOException("down") }
        }.exceptionOrNull()

        assertThat(error).isInstanceOf(IOException::class.java)
        assertThat(currentTime).isEqualTo(1_500)                               // 500 + 1000
    }

    @Test
    fun `slow call times out`() = runTest {
        val api = object : ProfileApi {
            override suspend fun profile(): Profile = awaitCancellation()      // never answers
        }

        val result = runCatching { withTimeout(5_000) { api.profile() } }

        assertThat(result.exceptionOrNull()).isInstanceOf(TimeoutCancellationException::class.java)
        assertThat(currentTime).isEqualTo(5_000)
    }
}
```

Several seconds of backoff and timeouts run in milliseconds, and the test asserts the exact schedule, which a real-time test never could.

### Testing a `callbackFlow` registers and unregisters

```kotlin
class FakeLocationClient : LocationClient {
    var listener: ((Location) -> Unit)? = null
    override fun register(l: (Location) -> Unit) { listener = l }
    override fun unregister(l: (Location) -> Unit) { if (listener === l) listener = null }
}

fun LocationClient.locations(): Flow<Location> = callbackFlow {
    val callback: (Location) -> Unit = { trySend(it) }
    register(callback)
    awaitClose { unregister(callback) }
}

@Test
fun `collecting registers, cancelling unregisters`() = runTest {
    val client = FakeLocationClient()

    client.locations().test {
        assertThat(client.listener).isNotNull()
        client.listener!!(Location(1.0, 2.0))
        assertThat(awaitItem()).isEqualTo(Location(1.0, 2.0))
        cancelAndIgnoreRemainingEvents()
    }

    assertThat(client.listener).isNull()  // awaitClose ran: no leaked listener
}
```

### Recording calls in a fake with a standalone Turbine

```kotlin
class FakeAnalytics : Analytics {
    val events = Turbine<String>()
    override fun track(name: String) { events.add(name) }
}

@Test
fun `opening a screen tracks one view event`() = runTest {
    val analytics = FakeAnalytics()
    val vm = HomeViewModel(analytics)

    vm.onScreenShown()

    assertThat(analytics.events.awaitItem()).isEqualTo("home_viewed")
    analytics.events.ensureAllEventsConsumed()
}
```

`awaitItem()` here also waits for asynchronous tracking (a launch inside the ViewModel), which a plain list would not.

### Testing that cancellation stops work

```kotlin
@Test
fun `polling stops when the scope is cancelled`() = runTest {
    var polls = 0
    val job = launch {
        while (isActive) {
            polls++
            delay(10_000)
        }
    }

    advanceTimeBy(25_000)                 // polls at 0, 10 000 and 20 000
    assertThat(polls).isEqualTo(3)

    job.cancel()
    advanceTimeBy(60_000)
    assertThat(polls).isEqualTo(3)        // nothing after cancellation
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"`advanceTimeBy(300)` should fire my 300 ms debounce."** It runs tasks scheduled strictly before `currentTime + 300`. A task due at exactly 300 waits until you call `runCurrent()` or advance further. The design lets you assert the moment before and the moment of firing separately.

> [!TRAP]
> **"I used `runTest`, so my `Dispatchers.IO` call is virtual too."** Only work on test dispatchers sharing the test scheduler is virtual. Hard-coded `Dispatchers.IO` or `Default` runs on real threads with real delays and races the assertions. Inject dispatchers and pass `StandardTestDispatcher(testScheduler)`.

> [!TRAP]
> **"My test never sees `Loading`, so the ViewModel is broken."** StateFlow conflates. If the fake returns synchronously, `Loading` and the result are set in the same task, and a collector that does not get to run in between never sees `Loading`. Make the fake suspend until the test completes it, or assert only on the final state.

> [!TRAP]
> **"`vm.uiState.value` is still the initial value, the mapping must be wrong."** With `stateIn(WhileSubscribed)` the upstream runs only while someone collects. Subscribe in `backgroundScope` with an `UnconfinedTestDispatcher`, or use Turbine.

> [!TRAP]
> **"My test hangs for a minute and then fails."** A child coroutine of the test scope never completes (collecting a hot flow, an infinite loop with `delay`, `awaitCancellation`). `runTest` waits for children until its real-time timeout. Launch long-lived collectors in `backgroundScope`.

> [!TRAP]
> **"Two `StandardTestDispatcher()` instances are fine."** One created inside `runTest` without arguments shares the scheduler only when `Dispatchers.Main` is a test dispatcher. Otherwise it gets its own clock: launching on it from the test scope throws "Detected use of different schedulers", and a class that uses it in its own scope never runs when you call `advanceUntilIdle()`. Always pass `testScheduler` explicitly.

> [!WARNING]
> Forgetting `Dispatchers.resetMain()` leaves a test dispatcher installed for later tests in the same JVM fork, which then share or reference a finished scheduler and fail in confusing, order-dependent ways. Always set and reset Main through a rule or an extension.

> [!TRAP]
> **"`UnconfinedTestDispatcher` everywhere makes tests simpler."** It does, by running coroutines eagerly, which hides ordering bugs: code that depends on a launch having run before the next line passes in tests and fails on a real dispatcher. Use `StandardTestDispatcher` for the code under test and unconfined only for collectors and the Main replacement where you want immediate behaviour.

> [!TRAP]
> **"Turbine times out after 60 seconds like `runTest`."** Turbine's timeout is 3 seconds of wall-clock time by default. A missing item fails fast with "No value produced", which is usually what you want; raise it with `test(timeout = ...)` only for genuinely slow real work.

> [!TRAP]
> **"A `SharedFlow` event test passes when I collect after triggering the event."** It passes only if the flow replays or the event is buffered. With `MutableSharedFlow(replay = 0)` the event is dropped when nobody is subscribed, which is the same bug the UI would have. Subscribe first, then act.

## Interview questions

### Q1. Why is `runBlocking` a poor way to test coroutine code?

It runs on real time and real ordering. A `delay(5_000)` takes five seconds, so retry, debounce and timeout tests become slow. You cannot pause between "work that is ready now" and "a timer that fires later", so intermediate states are hard to assert. And coroutines launched into other scopes (a `viewModelScope`, an injected app scope) keep running after the test and report exceptions to the global handler rather than failing the test.

`runTest` solves all three: virtual time skips delays, test dispatchers let you control what runs when, and it waits for children, cancels `backgroundScope`, and rethrows uncaught exceptions as test failures.

### Q2. What is virtual time and how does `TestCoroutineScheduler` implement it?

Virtual time is a counter, not a clock. The scheduler keeps a queue of tasks ordered by their virtual due time and insertion order. A `delay(n)` on a test dispatcher enqueues the continuation at `currentTime + n` and returns control. The scheduler moves time only when told: `runCurrent()` runs what is due now, `advanceTimeBy(n)` runs tasks strictly before `currentTime + n` and sets the time, and `advanceUntilIdle()` jumps from task to task until only `backgroundScope` work is left. Inside `runTest`, whenever the body suspends with nothing due, time advances automatically.

So a test can simulate an hour of backoff in microseconds and assert exactly when each attempt happened.

### Q3. What is the difference between `StandardTestDispatcher` and `UnconfinedTestDispatcher`?

`StandardTestDispatcher` queues every new coroutine and every resumption in the scheduler; nothing runs until the test yields or advances. It behaves like a single-threaded event loop, so ordering is realistic. `UnconfinedTestDispatcher` starts new coroutines eagerly in place, like `Dispatchers.Unconfined`, until their first suspension; resumptions after `delay` still go through the scheduler.

Use Standard for the code under test, which is also what `runTest` uses by default, so you can observe ordering. Use Unconfined for things that must be running immediately: collectors of hot flows, so they subscribe before the test acts, and often the `Dispatchers.Main` replacement, so `viewModelScope.launch` runs at once as it would from the main thread with `Main.immediate`. Both must share the test's scheduler.

> [!SENIOR]
> Explain the cost of unconfined: tests pass that would fail with real dispatching, for example code that assumes a launched coroutine has already started. A team default of Standard for the subject and Unconfined only for observers catches those bugs, and it matches the direction Compose testing is taking with its move to `StandardTestDispatcher`.

### Q4. What does `runTest` do when the body finishes?

It keeps running the scheduler, so pending tasks and delays complete in virtual time, and waits for all children of the test scope to complete; if they do not (an infinite collector), it keeps waiting until the real-time timeout, 60 seconds by default, and fails with an error listing the active coroutines. It then cancels `backgroundScope` and runs what other scopes still have queued. Finally it throws the first exception it collected (from the body, from children, or uncaught exceptions from other coroutines during the test), with the rest attached as suppressed.

That is why a test can launch work, return, and still have its failures reported, and why long-lived collectors belong in `backgroundScope`.

### Q5. What is `backgroundScope` for?

It is a scope inside `TestScope` for coroutines that should run for the whole test and then be cancelled without making the test wait or fail: collectors of `StateFlow` and `SharedFlow`, the scope a DataStore or repository needs, an injected application scope. `runTest` cancels it after the body finishes. Exceptions thrown in it still fail the test.

Typical use: `backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.uiState.collect() }` to keep a `WhileSubscribed` flow active, or passing `backgroundScope` as the `CoroutineScope` constructor parameter of a class under test.

### Q6. How do you deal with `Dispatchers.Main` in local tests?

There is no Android main looper on the JVM, so `Dispatchers.Main` fails to initialise. Replace it with `Dispatchers.setMain(testDispatcher)` before the test and `Dispatchers.resetMain()` after, wrapped in a `MainDispatcherRule` (JUnit 4 `TestWatcher`) or a JUnit 5 extension so no test forgets to reset.

When Main is a test dispatcher, `runTest` and test dispatchers created without a scheduler reuse Main's scheduler, so `advanceUntilIdle()` drives `viewModelScope` too. The rule usually defaults to `UnconfinedTestDispatcher`, which makes `viewModelScope.launch` start immediately, matching `Main.immediate` on a device. Switch to `StandardTestDispatcher` in tests that need to observe queuing or timing, such as debounce.

### Q7. Why should dispatchers be injected, and how?

Because work on a hard-coded `Dispatchers.IO` or `Default` escapes the test scheduler: it runs on real threads, its delays are real, and the test races it. Injection lets a test substitute a test dispatcher sharing the virtual clock, which makes the test deterministic and fast.

How: a constructor parameter (`private val io: CoroutineDispatcher = Dispatchers.IO` is acceptable in small apps), Hilt qualifiers such as `@IoDispatcher` provided from a module, or a small `DispatcherProvider` interface. The class that performs blocking work does its own `withContext(io)` so its functions are main-safe, and callers never choose dispatchers. Scopes that outlive a screen are injected the same way, so tests can pass `backgroundScope`.

### Q8. How do you test a ViewModel that exposes a `StateFlow` built with `stateIn(WhileSubscribed(5000))`?

Remember the upstream only runs while there is a subscriber. Without one, `value` stays at the initial value no matter what the repository emits. So subscribe: either `backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.uiState.collect() }` and assert on `vm.uiState.value` after driving the fake, or use Turbine's `test {}` and assert with `awaitItem()`.

Replace Main with a rule because `viewModelScope` uses it. The 5 second stop timeout does not matter in most tests; if you want to test it, advance virtual time past 5,000 ms after cancelling the collector and assert that the fake's subscriber count dropped to zero.

### Q9. Why might a test fail to observe an intermediate state such as Loading?

Because StateFlow is conflated and a collector only sees values that are current when it runs. If the ViewModel sets `Loading` and then, without suspending, sets `Success` (because the fake returned synchronously), both happen in one task, and `Loading` is overwritten before a collector that is queued, or nested inside an unconfined Main, gets to run.

Fixes: make the fake suspend until the test releases it (`CompletableDeferred`, a `MutableSharedFlow`, or `coAnswers { delay(100); ... }` with virtual time), and collect with an unconfined dispatcher or Turbine so the collector runs as soon as a value changes. Or decide that only the final state matters and assert just that. What you should not do is add `delay` in production code to make a test pass.

### Q10. What is Turbine and what does it add over collecting into a list?

Turbine collects a flow into an event queue and gives suspending assertions: `awaitItem()`, `awaitComplete()`, `awaitError()`, `expectNoEvents()`, `skipItems()`, `expectMostRecentItem()`. It starts collecting eagerly, applies a wall-clock timeout (3 seconds by default) so a missing value fails quickly, cancels the collection at the end of the block, and fails if unconsumed events remain.

Compared with a list collected in `backgroundScope`, Turbine expresses sequence ("first Idle, then Loading, then Content, then nothing else") directly, catches extra emissions, handles completion and errors as events, and needs no manual job management. `turbineScope` with `testIn` handles several flows at once, and a standalone `Turbine<T>()` makes recording fakes that can be awaited.

### Q11. How do you test `debounce`?

Run the flow on test dispatchers sharing the scheduler, emit inputs with `advanceTimeBy` between them shorter than the debounce window, then assert that nothing happened just before the window ends (`advanceTimeBy(window - 1)`) and that exactly the last input was processed after it (`advanceTimeBy(2)` and `runCurrent()`). Use a recording fake for the search to check which queries reached it.

The traps are `advanceTimeBy` being strictly before, a `StateFlow` input skipping equal values, and a ViewModel launched on an unconfined Main where you also need to advance time. With Turbine, `awaitItem()` in `runTest` auto-advances time, which is convenient but makes it harder to assert "not yet"; for that, use `expectNoEvents()` after a partial advance.

### Q12. How do you test timeouts and retry with backoff?

As ordinary tests in `runTest`, because `withTimeout`, `delay` and `debounce` all use the dispatcher's delay, which is virtual on a test dispatcher. For a timeout, give a fake that never answers (`awaitCancellation()`) and assert `TimeoutCancellationException` and that `currentTime` equals the timeout. For backoff, record `currentTime` at each attempt and assert the exact schedule, for example attempts at 0, 1,000 and 3,000 ms. For "gives up", assert the last exception and the total virtual time.

What breaks this: delays on real dispatchers, OkHttp's own timeouts (test those with MockWebServer and short real timeouts), and code using `System.currentTimeMillis()` to decide when to retry. Inject a `TimeSource` and pass `testTimeSource`.

### Q13. How do you test one-off events sent through a `SharedFlow` or `Channel`?

Subscribe before triggering. With Turbine, start `events.test {}`, call the ViewModel action inside the block, `awaitItem()` for the event and `expectNoEvents()` to check it was sent once. With a buffered `Channel` exposed via `receiveAsFlow()` the order matters less because the channel buffers until someone receives; with `MutableSharedFlow(replay = 0)` an event emitted before subscription is lost, in the test and in the real UI.

That difference is itself a good interview point: if the test only passes when you subscribe first, the UI has the same requirement, which is why many teams model events as state or use a channel.

### Q14. A test hangs for 60 seconds and then fails with a list of active coroutines. What happened and how do you fix it?

A coroutine launched as a child of the test scope never finished. `runTest` waits for all children after the body returns, and gives up at its real-time timeout. Usual suspects: `launch { flow.collect {} }` on a hot flow (StateFlow never completes), a polling loop with `delay` (in virtual time it keeps scheduling itself forever), `awaitCancellation()` in a fake, or a `Channel` receive that never gets a value.

Fix by launching long-lived collectors in `backgroundScope`, cancelling jobs at the end of the test, or using Turbine (which cancels its collection). If production code launches an endless loop into a scope it creates itself, inject the scope so the test can pass `backgroundScope`.

### Q15. How does exception handling work in `runTest`?

Exceptions thrown by the body or by its child coroutines fail the test, like normal structured concurrency. In addition, `runTest` installs collection of uncaught exceptions: an exception from a coroutine in another scope (for example `viewModelScope` with the test Main dispatcher) that reaches the uncaught exception handler during the test is recorded and rethrown at the end. So a crash in a `launch` inside the ViewModel fails the test instead of being printed and ignored.

To test that an error is handled, assert on the resulting state (`Error` UI state) or use `awaitError()` on a flow. To test that something throws, call it inside `runCatching` or `assertFailsWith` within `runTest`, remembering not to swallow `CancellationException` in production code.

### Q16. What changed between the old `runBlockingTest` API and `runTest`, and what should a codebase on old versions do?

`runBlockingTest` with `TestCoroutineDispatcher` ran coroutines eagerly, advanced time implicitly in ways that were hard to predict, and could not support multiplatform tests. Version 1.6 introduced `runTest`, `TestScope`, `StandardTestDispatcher` (queued by default) and `UnconfinedTestDispatcher` (explicitly eager), plus `backgroundScope` later. Version 1.7 replaced the per-dispatch `dispatchTimeoutMs` with a whole-test `timeout`, 60 seconds by default since 1.8. The old API is no longer in the 1.11 artifact.

Migration: replace `runBlockingTest` with `runTest`, `TestCoroutineDispatcher` with `StandardTestDispatcher` (or `UnconfinedTestDispatcher` where tests relied on eagerness), pass `testScheduler` to every test dispatcher, move infinite collectors to `backgroundScope`, and fix the tests that now fail, because they were relying on eager execution that hid real ordering bugs.

### Q17. How would you test a repository that launches work into an application-lifetime scope?

Make the scope a constructor parameter (an injected `@ApplicationScope CoroutineScope` with a `SupervisorJob`), and in the test pass `backgroundScope`. Then the work the repository launches runs on the virtual clock, its failures are reported, and it is cancelled when the test ends.

For example a sync repository that does `appScope.launch { outbox.flush() }` on `save()` can be tested by calling `save()`, then `runCurrent()`, and asserting the fake API received the request. Use `runCurrent()` or `advanceTimeBy` here, because `advanceUntilIdle()` does not wait for work in `backgroundScope`. Without injection, the launch would go to a real scope, run on real threads, and outlive the test.

### Q18. Your team's coroutine tests are slow and flaky. How do you fix it across a large codebase?

Diagnose first: grep for hard-coded `Dispatchers.IO` and `Default` in classes under test, `Thread.sleep` and `runBlocking` in tests, `GlobalScope`, unreset `setMain`, and collectors launched outside `backgroundScope`. Look at CI timing for tests that take seconds.

Then fix the infrastructure, not test by test: a shared `:core:testing` module with `MainDispatcherRule`, a dispatchers qualifier module and test replacements, fakes that are controllable (suspend until released), and a convention that every test runs in `runTest` with explicit `testScheduler`. Add lint or detekt rules forbidding direct `Dispatchers.IO` in non-DI code and `Thread.sleep` in tests. Migrate the worst modules first by flakiness data.

> [!SENIOR]
> A senior answer connects test design to production design: injecting dispatchers and scopes is not test-only plumbing, it is what makes ownership and cancellation explicit in the app. Mention measuring the result (suite time, flake rate), documenting the testing conventions with one canonical example per pattern (ViewModel, repository, flow operator), and reviewing new code against them.

## Problem solving

### Problem 1: The test that hangs

Two things are wrong with this test, and the hang in the title is not the one you see first. Explain both and fix it.

```kotlin
class ConnectivityViewModel(repo: ConnectivityRepository) : ViewModel() {
    val online: StateFlow<Boolean> = repo.status
        .stateIn(viewModelScope, SharingStarted.Eagerly, true)
}

@Test
fun `goes offline`() = runTest {
    val repo = FakeConnectivityRepository()
    val vm = ConnectivityViewModel(repo)
    val seen = mutableListOf<Boolean>()

    launch { vm.online.collect { seen += it } }

    repo.setOnline(false)
    advanceUntilIdle()

    assertThat(seen).containsExactly(true, false).inOrder()
}
```

#### Solution

The symptom you see first is not the hang. The collector is launched on the test's `StandardTestDispatcher`, so it has not started when `repo.setOnline(false)` runs, and `vm.online` is a `StateFlow`, which conflates: when the collector finally starts it sees only the latest value (`false`). `runTest` rethrows as soon as the body fails, so the assertion on `[true, false]` fails in milliseconds and the test never reaches its timeout.

The hang is the second problem, and it appears the moment the values are right. The collector `launch { vm.online.collect { ... } }` is a child of the test scope, and a `StateFlow` never completes. After the body returns, `runTest` waits for all children, the collector is still active, and after the 60 second real-time timeout the test fails listing it. Both have to be fixed: start the collector eagerly *and* keep it out of the test scope's children.

```kotlin
@get:Rule val main = MainDispatcherRule()

@Test
fun `goes offline`() = runTest {
    val repo = FakeConnectivityRepository()
    val vm = ConnectivityViewModel(repo)
    val seen = mutableListOf<Boolean>()

    // Starts immediately, so it sees the initial value; cancelled at the end.
    backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
        vm.online.collect { seen += it }
    }

    repo.setOnline(false)

    assertThat(seen).containsExactly(true, false).inOrder()
}
```

Or with Turbine:

```kotlin
@Test
fun `goes offline (Turbine)`() = runTest {
    val repo = FakeConnectivityRepository()
    val vm = ConnectivityViewModel(repo)

    vm.online.test {
        assertThat(awaitItem()).isTrue()
        repo.setOnline(false)
        assertThat(awaitItem()).isFalse()
    }
}
```

The `MainDispatcherRule` is needed in both because `stateIn(viewModelScope, ...)` starts on `Dispatchers.Main`.

### Problem 2: Make a polling flow testable and test it

A repository polls an endpoint every 30 seconds while collected, backs off to 2 minutes after an error, and emits the latest value. Write it so it can be tested, then test the schedule deterministically.

#### Solution

The flow uses only `delay` for timing and takes the API as a dependency, so `runTest` virtual time controls everything:

```kotlin
class PricePoller(private val api: PriceApi) {
    fun prices(
        interval: Duration = 30.seconds,
        errorInterval: Duration = 2.minutes,
    ): Flow<Price> = flow {
        while (true) {
            val price = try {
                api.latest()
            } catch (e: IOException) {
                null
            }
            if (price != null) emit(price)            // outside the try: never catch the collector's errors
            delay(if (price != null) interval else errorInterval)
        }
    }
}

class FakePriceApi : PriceApi {
    val calledAt = mutableListOf<Long>()
    var clock: () -> Long = { 0L }
    val responses = ArrayDeque<Result<Price>>()
    override suspend fun latest(): Price {
        calledAt += clock()
        return responses.removeFirst().getOrThrow()
    }
}

class PricePollerTest {
    @Test
    fun `polls every 30 s and backs off to 2 min after an error`() = runTest {
        val api = FakePriceApi().apply {
            clock = { currentTime }
            responses += Result.success(Price(100))
            responses += Result.failure(IOException("down"))
            responses += Result.success(Price(101))
        }

        PricePoller(api).prices().test {
            assertThat(awaitItem()).isEqualTo(Price(100))   // t = 0
            assertThat(awaitItem()).isEqualTo(Price(101))   // error at 30 s, retry at 150 s
            cancelAndIgnoreRemainingEvents()
        }

        assertThat(api.calledAt).containsExactly(0L, 30_000L, 150_000L).inOrder()
    }
}
```

Points to notice: no real time passes; the error does not surface as a flow error because the poller treats it as "try later", and the test proves that with the schedule; `cancelAndIgnoreRemainingEvents()` stops the infinite flow so the test ends. In production the ViewModel would expose this through `stateIn(WhileSubscribed(5_000))`, so polling stops when the screen is not visible, which a separate test can check by cancelling the collector and advancing time.

Complexity is irrelevant here; the trade-off worth mentioning is that a fixed interval loop drifts by the duration of each call. If the product needs a fixed cadence, compute the next delay from a `TimeSource` mark, which is also testable with `testTimeSource`.

### Problem 3: Why does this test pass when the code is wrong?

The ViewModel below is supposed to show `Saving` while saving and must ignore a second tap while saving. The test passes, but users report double charges. Find the bug and write a test that catches it.

```kotlin
class OrderViewModel(private val repo: OrderRepository) : ViewModel() {
    private val _state = MutableStateFlow<OrderState>(OrderState.Idle)
    val state = _state.asStateFlow()

    fun placeOrder() {
        if (_state.value == OrderState.Saving) return
        viewModelScope.launch {
            _state.value = OrderState.Saving
            repo.place()
            _state.value = OrderState.Done
        }
    }
}

@Test
fun `second tap is ignored`() = runTest {
    val repo = mockk<OrderRepository>()
    coEvery { repo.place() } coAnswers { delay(1_000) }
    val vm = OrderViewModel(repo)            // Main replaced with UnconfinedTestDispatcher

    vm.placeOrder()
    vm.placeOrder()

    coVerify(exactly = 1) { repo.place() }
}
```

#### Solution

The guard and the state change are in different places with a dispatch in between: `placeOrder()` checks `_state.value`, but `Saving` is only set once the launched coroutine runs. The guard works only if that coroutine starts before the next tap is handled, which is true for `viewModelScope.launch` called on the main thread (`Main.immediate` runs it in place) and false whenever the launch is dispatched. In the reported case, taps reach `placeOrder()` from a flow of click events collected off the main thread, so both taps read `Idle` and two coroutines each call `place()`. Correctness depended on a dispatcher detail nobody wrote down.

The test passes for the wrong reason. `UnconfinedTestDispatcher` starts the first coroutine eagerly, so `Saving` is already set when the second call checks it. The test never models "a second tap before the first launched coroutine has started".

A test that catches it uses a queued dispatcher and a repository that suspends until released:

```kotlin
@get:Rule val main = MainDispatcherRule(StandardTestDispatcher())

@Test
fun `double tap while saving places one order`() = runTest {
    val release = CompletableDeferred<Unit>()
    var calls = 0
    val repo = object : OrderRepository {
        override suspend fun place() { calls++; release.await() }
    }
    val vm = OrderViewModel(repo)

    vm.placeOrder()
    vm.placeOrder()                    // second tap before the first coroutine ran
    runCurrent()

    assertThat(calls).isEqualTo(1)     // fails with the current code: 2
    release.complete(Unit)
    advanceUntilIdle()
    assertThat(vm.state.value).isEqualTo(OrderState.Done)
}
```

Fix: change the state synchronously, before launching, keep the job, and call `placeOrder()` only from the main thread (collect the clicks there), because a check followed by a set is not safe from several threads:

```kotlin
private var placeJob: Job? = null

fun placeOrder() {
    if (placeJob?.isActive == true) return
    _state.value = OrderState.Saving               // set before any suspension
    placeJob = viewModelScope.launch {
        _state.value = try {
            repo.place()
            OrderState.Done
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {                    // IOException, HttpException
            OrderState.Failed                      // after a timeout the outcome is unknown: check before retrying
        }
    }
}
```

The lessons: an eager dispatcher can make a test pass for the wrong reason; controllable fakes and `StandardTestDispatcher` expose real ordering. For money, the server should also be idempotent (one idempotency key per order, saved before the first send and reused on every retry), because a client-side guard does not cover retries after process death.

## Recap

- `kotlinx-coroutines-test` gives a scheduler with virtual time, test dispatchers that run only when the scheduler says so, and `runTest`, which skips delays, waits for children, cancels `backgroundScope` and rethrows failures.
- `runCurrent` runs what is due now, `advanceTimeBy(n)` runs tasks strictly before `now + n`, `advanceUntilIdle` runs everything except pending `backgroundScope` work. Inside `runTest`, time auto-advances when the body waits.
- `StandardTestDispatcher` queues (realistic ordering, default for code under test); `UnconfinedTestDispatcher` starts eagerly (collectors, Main replacement). All must share `testScheduler`.
- Replace `Dispatchers.Main` with a rule or extension; when Main is a test dispatcher, `runTest` shares its scheduler.
- Inject dispatchers and long-lived scopes; hard-coded `Dispatchers.IO` escapes virtual time and makes tests race.
- StateFlow conflates: use controllable fakes and an eager collector to observe intermediate states; `stateIn(WhileSubscribed)` needs a subscriber; replay-0 SharedFlow needs subscription before the action.
- Turbine: `test {}`, `awaitItem`, `expectNoEvents`, `cancelAndIgnoreRemainingEvents`, `turbineScope` and `testIn` for several flows, standalone `Turbine<T>()` in fakes; its 3 second timeout is wall-clock.
- Timeouts, debounce and backoff are all `delay`: assert exact schedules with `currentTime`.
- A hanging test means a child never completed: move collectors to `backgroundScope` or cancel them.
- The old `runBlockingTest` API is gone from the 1.11 artifact: migrate to `runTest` and fix the tests that relied on eager execution.
