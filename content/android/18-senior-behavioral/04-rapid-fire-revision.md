---
title: Rapid-Fire Revision
summary: Over 200 short Android questions with one-to-three sentence answers across Kotlin, Java, ART and memory, Android fundamentals, coroutines and Flow, Views, Compose, Jetpack, networking, DI, architecture, build, performance, testing, delivery, security, system design and live coding, plus the numbers to know and the red-flag answers to avoid.
level: core
tags: [android, kotlin, revision, flashcards, coroutines, compose, rapid-fire]
checked: 2026-12-23
---

## Overview

This page is for the evening before an interview, or the 30 minutes before a call. Every question has a short answer: the kind you give in a screening round, or the first sentence of a longer deep-dive answer. Turn on Practice mode, read each question, answer out loud, then reveal.

It does not replace the full topics. When an answer here feels thin or unfamiliar, go back to its section. Each question starts with its area (`Kotlin:`, `Coroutines:`, `Compose:` and so on), and the areas follow the order of the track, so a weak area points straight to the section to revisit.

## How it works under the hood

### How to use this page

1. Turn on Practice mode so answers are hidden.
2. Go area by area. Answer each question out loud in one or two sentences.
3. Reveal and compare. If you missed the key term or the mechanism, note the question number.
4. Do a second pass of only the noted questions.
5. Read the numbers table and the red-flag list last, just before you stop.

| Area prefix | Section to revisit |
| --- | --- |
| Kotlin | 01 Kotlin Language |
| Java | 02 Java for Android Engineers |
| Runtime, Memory | 03 Runtime, ART & Memory |
| Fundamentals | 04 Android Fundamentals |
| Coroutines, Flow | 05 Concurrency & Coroutines |
| Views | 06 The View System |
| Compose | 07 Jetpack Compose |
| Jetpack | 08 Jetpack Libraries |
| Networking | 09 Networking & Data |
| DI | 10 Dependency Injection |
| Architecture | 11 Architecture & Design Patterns |
| Build | 12 Build, Gradle & Modularization |
| Performance | 13 Performance |
| Testing | 14 Testing |
| Delivery, Security | 15 Release, CI/CD & Security |
| System design | 16 Mobile System Design |
| Problem solving | 17 Problem Solving & Live Coding |
| Leadership | 18 Senior, Leadership & Behavioral |

### The rapid-fire answer formula

A good short answer has three beats: **what it is, how it works one level down, one trade-off**. "`viewModelScope` is a `SupervisorJob` plus `Dispatchers.Main.immediate`, cancelled when the ViewModel is cleared; it survives rotation but not process death, so anything that must finish goes to WorkManager." That is one breath, and it invites the follow-up you want.

```mermaid
flowchart LR
  A["What it is: one clause"] --> B["Mechanism: one level down"]
  B --> C["Trade-off or gotcha"]
  C --> D["Pause and let them dig"]
```

> [!TIP]
> In a real interview the rapid-fire answer is your opening line, not the whole answer. Say it, then pause. If the interviewer wants more, they ask, and you continue with an example and the trade-off.

## Code examples

### Numbers and versions to know

| Item | Value |
| --- | --- |
| Current toolchain | Kotlin 2.5.0 (2 December 2026), AGP 9.x on Gradle 9.1+ and JDK 17, Compose 1.13 and Material 3 1.5 (18 November 2026), kotlinx.coroutines 1.11 |
| Android 17 | API 37, stable June 2026 |
| Android 16 | API 36 (2025); Google Play requires new apps and updates to target API 36 since 31 August 2026 |
| Kotlin milestones | K2 default in 2.0, the only compiler in 2.4; context parameters and explicit backing fields stable in 2.4; unused return value checker on by default in 2.5 |
| Frame budget | 16.67 ms at 60 Hz, 11.11 ms at 90 Hz, 8.33 ms at 120 Hz |
| ANR thresholds | 5 s input dispatch; broadcast 10 s for a foreground-priority intent (`FLAG_RECEIVER_FOREGROUND`) and 60 s for a background one, at most doubled on Android 14+ when the process is starved of CPU; 20 s foreground and 200 s background service |
| Slow start (vitals) | Cold 5 s, warm 2 s, hot 1.5 s to first frame |
| Play vitals bad behaviour | User-perceived crash rate 1.09%, user-perceived ANR rate 0.47%, 8% for either on any single phone model |
| Excessive wake locks | 2 or more cumulative hours of non-exempt partial wake locks, held in the background or during a foreground service, in 24 hours; bad above 5% of sessions over 28 days; affects Play visibility since 1 March 2026 |
| Binder | 1 MB transaction buffer per process; keep saved state under about 50 KB |
| FCM payload | 4096 bytes |
| Foreground services | `startForeground` within seconds of start; `shortService` about 3 minutes; `dataSync` and `mediaProcessing` 6 hours per 24 hours (Android 15+) |
| WorkManager | Periodic minimum 15 minutes, `Data` capped at 10 KB, about 10 minutes per run, 30 s default backoff |
| Dispatchers | `Default`: one thread per core, at least 2; `IO`: 64 or the core count, whichever is larger, on the same scheduler |
| DEX | 65,536 method references per DEX file; native multidex from API 21 |
| JVM caches | `Integer.valueOf` caches -128 to 127; `HashMap` load factor 0.75, treeifies a bucket at 8 entries when the table has 64 or more |
| OkHttp defaults | 64 concurrent async calls, 5 per host; 5 idle connections kept for 5 minutes |
| Window size classes | Compact under 600 dp, medium 600 to 840, expanded 840 to 1200, large 1200 to 1600, extra-large 1600 and above |
| Touch target | At least 48 by 48 dp |
| `WhileSubscribed` | 5,000 ms is the convention: longer than a configuration change |
| LeakCanary | 2.14 stable (3.0 in alpha); waits 5 s, dumps at 5 retained objects (1 in the background) |
| 16 KB pages | Play requires 16 KB page size support for new apps and updates targeting Android 15+ since 1 November 2025 |

### Five snippets to be able to write from memory

A ViewModel exposing one `StateFlow` built with `stateIn`:

```kotlin
sealed interface SearchUiState {
    data object Idle : SearchUiState
    data object Loading : SearchUiState
    data class Results(val items: List<String>) : SearchUiState
    data object Error : SearchUiState
}

interface SearchRepository { suspend fun search(query: String): List<String> }

class SearchViewModel(private val repository: SearchRepository) : ViewModel() {
    private val query = MutableStateFlow("")

    @OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
    val uiState: StateFlow<SearchUiState> = query
        .debounce(300)
        .distinctUntilChanged()
        .flatMapLatest { q ->
            if (q.isBlank()) flowOf(SearchUiState.Idle)
            else flow {
                emit(SearchUiState.Loading)
                emit(SearchUiState.Results(repository.search(q)))
            }.catch { emit(SearchUiState.Error) } // Inside flatMapLatest, so one failure does not end the stream.
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SearchUiState.Idle)

    fun onQueryChange(value: String) { query.value = value }
}
```

Bridging a one-shot callback with `suspendCancellableCoroutine`:

```kotlin
data class GeoPoint(val lat: Double, val lng: Double)
fun interface Cancellable { fun cancel() }

// A callback-based client we do not own.
interface LocationClient {
    fun requestOnce(onResult: (GeoPoint?) -> Unit, onError: (Exception) -> Unit): Cancellable
}

suspend fun LocationClient.currentLocation(): GeoPoint? =
    suspendCancellableCoroutine { continuation ->
        val handle = requestOnce(
            onResult = { continuation.resume(it) },             // Resume exactly once on every path.
            onError = { continuation.resumeWithException(it) },
        )
        continuation.invokeOnCancellation { handle.cancel() }  // Stop the SDK when the caller cancels.
    }
```

Turning a listener into a `Flow` with `callbackFlow`:

```kotlin
fun ConnectivityManager.isOnline(): Flow<Boolean> = callbackFlow {
    val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { trySend(true) }
        override fun onLost(network: Network) { trySend(false) }
    }
    trySend(activeNetwork != null) // Offline at the start fires no callback, so send the state first.
    registerDefaultNetworkCallback(callback)
    awaitClose { unregisterNetworkCallback(callback) } // Mandatory: unregister when the collector cancels.
}.conflate().distinctUntilChanged()
```

Collecting lifecycle-aware in a Fragment and in Compose:

```kotlin
class FeedFragment : Fragment(R.layout.fragment_feed) {
    private val viewModel: FeedViewModel by viewModels()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        viewLifecycleOwner.lifecycleScope.launch {
            // Starts collecting at STARTED, cancels at STOPPED, restarts on the next start.
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.uiState.collect(::render)
            }
        }
    }

    private fun render(state: FeedUiState) { /* bind views */ }
}

@Composable
fun FeedRoute(viewModel: FeedViewModel = viewModel()) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    FeedScreen(state)
}
```

A ViewModel test with `runTest`, a main dispatcher rule and Turbine:

```kotlin
class MainDispatcherRule(
    private val dispatcher: TestDispatcher = StandardTestDispatcher(),
) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(dispatcher)
    override fun finished(description: Description) = Dispatchers.resetMain()
}

class FakeSearchRepository(private val items: List<String>) : SearchRepository {
    override suspend fun search(query: String) = items.filter { it.startsWith(query) }
}

class SearchViewModelTest {
    @get:Rule val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun showsResultsAfterDebounce() = runTest {
        val viewModel = SearchViewModel(FakeSearchRepository(listOf("kotlin", "java")))
        viewModel.uiState.test {
            assertEquals(SearchUiState.Idle, awaitItem())
            viewModel.onQueryChange("kot")
            // Virtual time skips the debounce; StateFlow may conflate Loading away.
            var item = awaitItem()
            while (item == SearchUiState.Loading) item = awaitItem()
            assertEquals(SearchUiState.Results(listOf("kotlin")), item)
            cancelAndIgnoreRemainingEvents()
        }
    }
}
```

## Pitfalls and interview traps

### Red-flag answers

These answers cost candidates their level. Know them, and know what to say instead.

| Red-flag answer | Say instead |
| --- | --- |
| "`suspend` runs the function on a background thread." | `suspend` does not switch threads; `withContext` does, and the class that blocks owns it. |
| "I use `GlobalScope` for fire-and-forget work." | Use an injected application scope for in-process work and WorkManager for work that must survive process death. |
| "The ViewModel keeps the state if the app is killed." | It survives configuration changes only; `SavedStateHandle` and storage survive process death. |
| "I wrap it in `runCatching` to be safe." | In suspend code it swallows `CancellationException`; catch specific exceptions or rethrow cancellation. |
| "`launch(SupervisorJob())` makes the child independent." | It detaches the coroutine from its scope and supervises nothing; use `supervisorScope` or a supervised scope. |
| "I collect with `launchWhenStarted` or `collectAsState`." | `repeatOnLifecycle(STARTED)` in Views and `collectAsStateWithLifecycle` in Compose. |
| "I use a replay-0 `SharedFlow` for navigation events." | Values with no subscriber are dropped; model events as state or use a buffered `Channel` with `receiveAsFlow`. |
| "I set `android:configChanges` to stop rotation bugs." | That hides state bugs; process death still kills the screen. Fix state ownership instead. |
| "I mark the class `@Stable` so Compose skips it." | It is an unchecked promise; break it and the UI goes stale. Fix the data shape upstream. |
| "I keep the Activity in a singleton for convenience." | That leaks the Activity; pass the application context or a narrow interface. |
| "EncryptedSharedPreferences protects our tokens." | `security-crypto` is deprecated; use Tink with a Keystore-protected keyset. |
| "R8 obfuscation protects our API key." | Anything in the APK can be extracted; secrets belong on the server. |
| "Root detection protects the app." | It is a weak client-side signal; use Play Integrity verdicts checked on your server. |
| "We roll back the release." | Installed versions cannot be rolled back: halt the staged rollout, turn off flags, ship a higher version code. |
| "We use kapt for Hilt and Room." | KSP is stable for both; kapt is in maintenance and AGP 9 moves it to `legacy-kapt`. |
| "New screens use Fragments and RecyclerView." | Android is Compose-first since Google I/O 2026; Views are in maintenance mode, kept for existing code. |
| "Java is dead, I only know Kotlin." | Kotlin compiles to the JVM model: interop, legacy code, the memory model and collections still come up. |

> [!TRAP]
> **Outdated answers.** `onBackPressed` is not called for apps targeting API 36 on Android 16, `AsyncTask` is deprecated, `launchWhenStarted` is deprecated, Navigation Compose (Nav2) is in maintenance while Navigation 3 is stable, Room 3.0 lives in `androidx.room3`, and AGP 9 no longer needs the `kotlin-android` plugin. Interviewers notice old answers.

> [!SENIOR]
> Even in rapid fire, say the trade-off. "`StateFlow` conflates and skips equal values, so I keep state immutable and update it with `update {}`" sounds senior. "`StateFlow` is like `LiveData`" does not.

## Interview questions

Questions are grouped by area in track order; the area is the first word of each question.

### Q1. Kotlin: Is a `val` immutable?

No. `val` is a read-only reference: the object it points to can still mutate, and a `val` with a custom getter can return a different value on every read. Immutability comes from `val` plus immutable types.

### Q2. Kotlin: `lateinit` or `lazy`?

`lateinit var` is for a non-null reference that something else sets later (injection, `onCreate`); it cannot hold primitives and throws `UninitializedPropertyAccessException` if read too early. `lazy` is a `val` that computes itself on first access, synchronised by default.

### Q3. Kotlin: When does a smart cast fail?

When the compiler cannot prove the value is stable between the check and the use: `var` properties, `open` or custom-getter properties, delegated properties and properties from another module. Copy the value into a local `val` first.

### Q4. Kotlin: What are `Any`, `Unit` and `Nothing`?

`Any` is the root of non-null types and maps to `Object`. `Unit` is a single-value type compiled to `void` where possible. `Nothing` has no values; it is the type of `throw` and `return`, which is why `?: return` and `?: throw` type-check.

### Q5. Kotlin: What is the difference between `==` and `===`?

`==` is null-safe `equals`; `===` is reference identity. Boxed integers are cached only from -128 to 127, so `===` on boxed numbers works by accident for small values and fails for larger ones.

### Q6. Kotlin: When does an `Int` get boxed on the JVM?

As `Int?`, as a generic type argument (`List<Int>`, `Array<Int>`) and when used as `Any`. A non-null `Int` and an `IntArray` stay primitive.

### Q7. Kotlin: What does a data class generate, and what is the `copy` trap?

`equals`, `hashCode`, `toString`, `componentN` and `copy`, from primary-constructor properties only. `copy` is shallow, so nested mutable objects are shared, and it stays public when the constructor is private, bypassing a validating factory (`init` checks still run), unless you add `@ConsistentCopyVisibility`.

### Q8. Kotlin: Enum, sealed class or sealed interface?

An enum for a fixed set of same-shaped constants; a sealed interface for alternatives that carry different data (UI state, results), with exhaustive `when`; a sealed class only when the subtypes share state. Sealed subtypes must be in the same module and package.

### Q9. Kotlin: When does a `value class` box?

It is erased to its underlying value, but it boxes when used as a generic type argument, as `Any` or an interface, and when it is nullable over a primitive. That is why Compose uses sentinel values instead of nullable value classes.

### Q10. Kotlin: What is the initialisation order of a class?

Superclass first, then primary-constructor properties, then property initialisers and `init` blocks in source order, then the secondary constructor body. Calling an `open` member from a constructor can see uninitialised subclass state.

### Q11. Kotlin: `inline`, `noinline` or `crossinline`?

`inline` copies the function and its lambdas into the caller: no lambda objects, non-local `return` and `reified` types. `noinline` keeps one lambda as an object so you can store or pass it; `crossinline` inlines it but forbids non-local returns because it runs in another context.

### Q12. Kotlin: Why does `reified` need `inline`?

Type arguments are erased on the JVM. Inlining copies the body to each call site, where the concrete type is known, so `T::class` and `is T` work. Keep reified functions thin and delegate to a non-inline function that takes a `KClass`, `KType` or serializer.

### Q13. Kotlin: What does this print?

```kotlin
fun main() {
    listOf(1, 2, 3).forEach {
        if (it == 2) return
        print(it)
    }
    print("done")
}
```

`1`. `forEach` is inline, so the bare `return` is non-local and returns from `main`. Use `return@forEach` to skip one element.

### Q14. Kotlin: How are extension functions dispatched?

Statically, by the declared type of the receiver: they compile to static methods with the receiver as the first parameter. A member with the same signature always wins, and extensions cannot add state or see private members.

### Q15. Kotlin: `let`, `run`, `with`, `apply` or `also`?

Two axes: the object is `this` (`run`, `with`, `apply`) or `it` (`let`, `also`), and the call returns the lambda result (`let`, `run`, `with`) or the object (`apply`, `also`). `apply` to configure, `also` for side effects, `let` for nullable transforms.

### Q16. Kotlin: What do `out` and `in` mean?

Declaration-site variance. `out T` makes a producer covariant (a `List<String>` is a `List<Any>`), `in T` makes a consumer contravariant (`Comparable<in T>`). Java's PECS maps to them: `? extends` is `out`, `? super` is `in`.

### Q17. Kotlin: How does class delegation with `by` work, and what is the trap?

The compiler generates forwarding overrides for every interface member you do not override. There are no virtual self-calls: the delegate never sees your overrides, so overriding one method does not change how the delegate's other methods behave.

### Q18. Kotlin: Is `by lazy` thread-safe?

Yes by default: `SYNCHRONIZED` uses double-checked locking. `PUBLICATION` may run the initialiser more than once, `NONE` is for single-thread use such as UI code. A failed initialiser is not cached, so the next access retries.

### Q19. Kotlin: Sequences or collection operators?

Collection operators are eager and allocate a list per step; sequences are lazy, element by element, and short-circuit. Use sequences for long chains over large data or with `first` and `take`; on small lists the eager inline operators are usually faster.

### Q20. Kotlin: Why is `runCatching` dangerous in suspend code?

It catches every `Throwable`, including `CancellationException`, so a cancelled coroutine carries on as if it had failed normally. Catch specific exceptions, or rethrow `CancellationException` from a cancellation-safe helper.

### Q21. Kotlin: What is K2, and what arrived in Kotlin 2.4 and 2.5?

K2 is the new compiler frontend (FIR), the default since 2.0 and the only compiler since 2.4: faster builds, better smart casts, one plugin API. 2.4 made context parameters and explicit backing fields stable; 2.5 (2 December 2026) turned the unused return value checker on by default, made Kotlin/Wasm stable and Swift export Beta.

### Q22. Kotlin: What are context parameters?

Parameters declared as `context(logger: Logger)` before a function, passed implicitly from the caller's context; they model ambient capabilities and replace context receivers. Stable in Kotlin 2.4, except explicit context arguments and callable references.

### Q23. Kotlin: What do you share with Kotlin Multiplatform?

Domain logic, networking (Ktor), persistence (SQLDelight, Room KMP) and often ViewModels, with `expect`/`actual` or interfaces for platform capabilities. Keep platform-shaped UI and integrations native unless you choose Compose Multiplatform; the costs are Kotlin/Native build time, macOS CI and cross-team ownership.

### Q24. Kotlin: Why must a shared KMP API declare its exceptions?

An undeclared Kotlin exception that reaches Swift crashes the app. Annotate with `@Throws` (including `CancellationException` on suspend functions) or return sealed results from the shared API.

### Q25. Java: Why is a non-static inner class a leak risk?

It holds a hidden `this$0` reference to its outer instance, so a long-lived anonymous `Runnable` or `Handler` keeps the Activity alive. Kotlin nested classes are static unless marked `inner`.

### Q26. Java: What is a platform type?

`T!`, the type Kotlin gives unannotated Java values: you may treat it as nullable or not, and a wrong guess fails with an NPE at use. Declare Kotlin types at the boundary and annotate Java with JSpecify `@NullMarked`.

### Q27. Java: Which annotations shape a Kotlin API for Java callers?

`@JvmStatic` and `@JvmField` for statics, `@JvmOverloads` for default arguments, `@JvmName` and `@file:JvmName` for names and erasure clashes, `@Throws` for checked exceptions, and `@JvmSuppressWildcards` for Dagger and Hilt multibindings.

### Q28. Java: What is the `@JvmOverloads` trap on custom Views?

With `defStyleAttr = 0` the generated two-argument constructor drops the parent's default style, so a custom `Button` loses its button style. Write the constructors explicitly and pass the right default style attribute.

### Q29. Java: How does `HashMap` work?

A power-of-two array of buckets indexed by a spread hash; chains become red-black trees at 8 entries once the table has 64 or more buckets, and the table doubles when size exceeds capacity times the 0.75 load factor. Lookups are O(1) on average.

### Q30. Java: What is the `equals` and `hashCode` contract?

Equal objects must have equal hash codes, so override both together from the same immutable fields. Mutating a field used in `hashCode` after insertion strands the entry in the wrong bucket.

### Q31. Java: Does `volatile` make `count++` safe?

No. `volatile` gives visibility and ordering, not atomic read-modify-write. Use `AtomicInteger`, a lock, or `Mutex` and `StateFlow.update` in coroutine code.

### Q32. Java: What is happens-before?

The Java Memory Model's guarantee that one action's effects are visible to another: monitor unlock to lock, volatile write to read, `Thread.start`, `join` and `java.util.concurrent` hand-offs. Without such an edge, another thread may see stale or reordered values, and ARM reorders more than x86.

### Q33. Java: How does `ThreadPoolExecutor` grow?

Core threads first, then the queue, then extra threads up to the maximum, then rejection. With an unbounded queue the maximum is never reached.

### Q34. Java: What is desugaring?

D8 and R8 rewrite newer Java language features (lambdas, default methods, records, `switch` patterns) so they run on every API level. Core library desugaring (`isCoreLibraryDesugaringEnabled`) also backports APIs such as most of `java.time` and `java.util.stream`.

### Q35. Java: Why are there no virtual threads on Android?

ART does not have the runtime support that virtual threads need. Coroutines play that role on Android.

### Q36. Runtime: How does ART run your code?

Since Android 7 it mixes an interpreter, a JIT and profile-guided AOT: hot methods recorded in profiles are compiled with the `speed-profile` filter during idle maintenance. Since Android 12 ART updates as a Mainline module.

### Q37. Runtime: What do Baseline Profiles do?

They ship a list of hot classes and methods inside the APK so ART can compile them ahead of time from the first launch, before cloud profiles exist. You generate them with Macrobenchmark's `BaselineProfileRule` and the Baseline Profile Gradle plugin, and verify the gain with compilation modes.

### Q38. Runtime: D8 or R8?

D8 converts bytecode to DEX and desugars; it is used for debug builds. R8 does the same plus shrinking, optimisation and obfuscation for release; full mode is the default.

### Q39. Runtime: What is Zygote for?

A process that preloads the runtime and framework once; every app process is forked from it, sharing that memory copy-on-write. It makes process start faster and framework memory cheap.

### Q40. Runtime: Which garbage collector does ART use now?

A concurrent, compacting tracing collector: Concurrent Mark-Compact using `userfaultfd`, generational on Android 16 QPR2 and Android 17. Pauses are short; jank comes from allocation rate and threads waiting on the GC, not from long pauses.

### Q41. Memory: Where does Bitmap memory live?

On the native heap since API 26, so it does not count against the Java heap limit but does count against process memory. A bitmap costs width times height times bytes per pixel: a 1080 by 1920 `ARGB_8888` bitmap is about 7.9 MiB, whatever the file size.

### Q42. Memory: What changes with Android 17 memory limits?

The system enforces a per-process memory limit based on device RAM and kills a process above it with no stack trace. Detect it with `ApplicationExitInfo` (`REASON_OTHER` with a `MemoryLimiter:AnonSwap` description, `REASON_MEMORY_LIMITER` from API 37.2) and capture data with `ProfilingManager` anomaly triggers.

### Q43. Memory: What is a memory leak on Android?

An object whose lifecycle has ended but which is still reachable from a GC root, always a lifetime mismatch: a long-lived holder (static, singleton, running coroutine, `MessageQueue`) referencing an Activity, Fragment view or View. Cycles alone are not leaks on a tracing GC.

### Q44. Memory: How does LeakCanary work?

It watches destroyed objects with weak references, waits 5 seconds, runs a GC, and dumps the heap once 5 objects are retained (1 when the app is in the background). Shark then computes the shortest strong path from a GC root to each leaking object.

### Q45. Memory: How do you read a leak trace?

From the GC root down. The bug is in the references marked with `~~~` between the last node marked `Leaking: NO` and the first marked `Leaking: YES`.

### Q46. Memory: Why does a Fragment's binding leak?

On the back stack the Fragment instance stays alive while its view is destroyed, so a binding field keeps the whole old view tree. Null the binding in `onDestroyView` and scope view work to `viewLifecycleOwner`.

### Q47. Fundamentals: What happens on a cold start?

The launcher's intent goes to `system_server`, Zygote forks the process, then in series on its main thread: `ActivityThread.main`, `bindApplication`, `attachBaseContext`, every `ContentProvider.onCreate`, `Application.onCreate`, the activity callbacks and the first frame.

### Q48. Fundamentals: What is process death, and what survives it?

The system kills a backgrounded process with no callbacks, wiping all memory. The task, the saved-state `Bundle`, intents, files, databases and scheduled work survive; when the user returns, the top activity is recreated in a new process.

### Q49. Fundamentals: How does Android choose which process to kill?

Process importance (foreground, visible, service, cached) maps to an OOM score, and `lmkd`, driven by memory pressure, kills cached processes first. Android 14 and later also freeze cached apps shortly after they go to the background.

### Q50. Fundamentals: What is Binder, and what is its classic limit?

The kernel IPC behind every system call into `system_server`: one-copy transactions with kernel-verified caller identity. Each process has a 1 MB transaction buffer shared by in-flight calls, so a large `Bundle` or intent throws `TransactionTooLargeException`.

### Q51. Fundamentals: Which Activity callback is the last reliable one?

`onStop`. `onDestroy` may never run if the process is killed. On API 28 and later `onSaveInstanceState` runs after `onStop`.

### Q52. Fundamentals: What does multi-resume change?

Since Android 10 every visible top activity in multi-window is resumed, so "paused" no longer means "not interactive". Use `onStart` and `onStop` for visibility and `onTopResumedActivityChanged` for exclusive resources such as the camera.

### Q53. Fundamentals: `singleTop`, `singleTask` or `singleInstance`?

`singleTop` reuses the activity only if it is on top of the current task (`onNewIntent`). `singleTask` finds its task by affinity, clears activities above it and reuses it. `singleInstance` puts it alone in its own task. Prefer per-launch intent flags over manifest launch modes.

### Q54. Fundamentals: What changed for back handling on Android 16?

For apps targeting API 36, predictive back is on by default: `onBackPressed` is not called and `KEYCODE_BACK` is not dispatched. Register an `OnBackPressedCallback` or use `BackHandler`, with `isEnabled` tied to state.

### Q55. Fundamentals: Can an app opt out of edge-to-edge?

Not any more. Edge-to-edge is enforced for apps targeting API 35, and the opt-out is gone for API 36. Call `enableEdgeToEdge()` and pad interactive content with window insets.

### Q56. Fundamentals: Why do Fragments have two lifecycles?

The Fragment instance and its view live for different times: on the back stack the instance stays `CREATED` while its view is destroyed. Scope anything touching views to `viewLifecycleOwner`.

### Q57. Fundamentals: `commit`, `commitNow` or `commitAllowingStateLoss`?

`commit` is asynchronous and throws if called after state is saved; `commitNow` runs synchronously but cannot be added to the back stack; `commitAllowingStateLoss` accepts that the change may be lost on recreation. Always use `setReorderingAllowed(true)`.

### Q58. Fundamentals: Why can a Fragment not take constructor arguments?

The system recreates Fragments by class name after configuration changes and process death. Pass data through `arguments`, or set a `FragmentFactory` before `super.onCreate`.

### Q59. Fundamentals: What does Android 17 change about configuration changes?

For apps targeting API 37, keyboard, keyboard-hidden, navigation, touchscreen and colour-mode changes no longer restart the activity by default; it gets `onConfigurationChanged`. Opt back in with `android:recreateOnConfigChanges`; dark theme still recreates.

### Q60. Fundamentals: What does Android 17 do to orientation locks on large screens?

On displays with a smallest width of 600 dp or more, apps targeting API 37 cannot restrict orientation, resizability or aspect ratio; the system ignores those settings, with games exempt. Layouts must adapt to any window size.

### Q61. Fundamentals: How do you test process death?

Put the app in the background, run `adb shell am kill <package>`, then return from recents. "Don't keep activities" only destroys activities while the process and its singletons survive, so it does not test the same thing.

### Q62. Fundamentals: What should a `PendingIntent` look like?

Explicit and `FLAG_IMMUTABLE` by default (a mutability flag is required since API 31); mutable only for inline reply or bubbles, with an explicit inner intent. Its identity is the operation, request code and `filterEquals` fields, not the extras.

### Q63. Fundamentals: Deep link or App Link?

A custom scheme or unverified web link can be claimed by any app. An App Link uses `autoVerify` and an `assetlinks.json` on your HTTPS domain with every app signing fingerprint that Play Console lists; on Android 12+ unverified web links open in the browser.

### Q64. Fundamentals: What does package visibility restrict?

Since Android 11 it filters which apps you can query or resolve, not which you can launch. Launch the intent and catch `ActivityNotFoundException`; declare `<queries>` only when you genuinely need to query.

### Q65. Fundamentals: What are the foreground service rules today?

Every FGS needs a type and its matching permission (Android 14), cannot start from the background without an exemption (Android 12), and must call `startForeground` promptly. `dataSync` and `mediaProcessing` are limited to 6 hours in 24 on Android 15+, with `onTimeout` to stop.

### Q66. Fundamentals: Foreground service or WorkManager?

WorkManager for deferrable work that must eventually run; an FGS only for ongoing work the user is aware of, such as navigation, a call or a workout; user-initiated data transfer jobs for large user-started transfers; `MediaSessionService` for playback.

### Q67. Fundamentals: What changed for runtime-registered receivers?

Apps targeting API 34+ must pass `RECEIVER_EXPORTED` or `RECEIVER_NOT_EXPORTED` when registering for non-system broadcasts. Prefer not exported.

### Q68. Fundamentals: What is the `shouldShowRequestPermissionRationale` trap?

It returns `false` both before the first request and after permanent denial, so it cannot tell them apart alone. On Android 11+ two denials mean no more dialogs; send the user to Settings.

### Q69. Fundamentals: What privacy changes does Android 17 bring?

Local network access needs `ACCESS_LOCAL_NETWORK`, SMS one-time codes are hidden from apps for three hours (use SMS Retriever or SMS User Consent), and a contact picker gives temporary access to selected contacts without the contacts permission.

### Q70. Fundamentals: TTID or TTFD?

Time to initial display is the first frame and is measured automatically. Time to fully drawn is when useful content is visible and needs `reportFullyDrawn()` or `ReportDrawnWhen` in Compose; optimise both, in release builds.

### Q71. Fundamentals: Why do content providers slow startup?

Every provider's `onCreate` runs on the main thread before `Application.onCreate`, and many libraries used empty providers for initialisation. App Startup merges them into one provider with explicit dependencies and lets you remove or defer initialisers.

### Q72. Fundamentals: Notification message or data message in FCM?

A notification message is displayed by the system when the app is in the background, without your code running. A data-only message goes to `onMessageReceived` in the foreground and the background (not after a force stop), so you control display. The payload limit is 4096 bytes, and high-priority messages that repeatedly show no notification are deprioritised.

### Q73. Fundamentals: What is a notification trampoline, and why is it blocked?

A receiver or service started from a notification tap that then starts an activity. Apps targeting API 31+ cannot do it; the notification's content intent must open the activity directly, with a proper back stack.

### Q74. Coroutines: What is a suspend function under the hood?

Continuation-passing style: the compiler adds a hidden `Continuation` parameter and returns either the result or `COROUTINE_SUSPENDED`. The body becomes a state machine with a `label` and spilled locals, so suspending is just returning and resuming is calling `resumeWith`.

### Q75. Coroutines: Does `suspend` switch threads?

No. A suspend function runs on the caller's thread until something dispatches it elsewhere. A blocking call inside it still blocks that thread; make it main-safe with `withContext(Dispatchers.IO)` in the class that blocks.

### Q76. Coroutines: `launch`, `async` or `runBlocking`?

`launch` for side effects (returns a `Job`), `async` for parallel results inside a scope (returns a `Deferred`), `runBlocking` only in `main` functions and legacy bridges, never on the Android main thread. `async { }.await()` straight away should be `withContext`.

### Q77. Coroutines: `coroutineScope` or `supervisorScope`?

`coroutineScope` is all or nothing: one child's failure cancels the siblings and rethrows to the caller. `supervisorScope` lets children fail independently, so you must handle each child's failure yourself.

### Q78. Coroutines: Why is `GlobalScope` discouraged?

It has no owner: nothing cancels its coroutines, failures have no parent, and tests cannot control it. Use an injected application or session scope with a `SupervisorJob`, or WorkManager for durable work.

### Q79. Coroutines: What happens if you pass a `Job` to `launch`?

The new `Job` becomes the parent, so the coroutine is detached from the scope: cancelling the scope no longer cancels it. kotlinx.coroutines 1.11 flags passing a `Job` (including `SupervisorJob()` and `NonCancellable`) to builders.

### Q80. Coroutines: `Dispatchers.Default` or `Dispatchers.IO`?

`Default` for CPU work, sized to the core count (at least 2); `IO` for blocking I/O, limited to 64 or the core count. Both are limits on one shared scheduler, so `withContext(IO)` from `Default` usually stays on the same thread.

### Q81. Coroutines: `Dispatchers.Main` or `Main.immediate`?

`Main` always posts to the main `Handler`; `Main.immediate` runs inline when already on the main thread, which saves an extra trip through the message queue. `viewModelScope` and `lifecycleScope` use `Main.immediate`.

### Q82. Coroutines: What does `limitedParallelism(1)` give you?

A view of a dispatcher that runs at most one task at a time, with happens-before between tasks: serial execution, not one fixed thread. It serialises segments between suspension points, not whole suspend functions.

### Q83. Coroutines: How does cancellation work?

`cancel()` moves the `Job` to cancelling and cancels its children; kotlinx suspension points then throw `CancellationException`. It is cooperative, so CPU loops need `ensureActive()`, `isActive` or `yield()`.

### Q84. Coroutines: Why must you never swallow `CancellationException`?

It is how a coroutine completes when cancelled. Catching it keeps a cancelled coroutine running and breaks structured concurrency, so broad `catch (e: Exception)` blocks must rethrow it.

### Q85. Coroutines: How do you run suspending cleanup after cancellation?

In `finally`, inside `withContext(NonCancellable) { }`, bounded by a timeout. Never pass `NonCancellable` to `launch` or `async`.

### Q86. Coroutines: What is the `withTimeout` trap inside `launch`?

`withTimeout` throws `TimeoutCancellationException`, a `CancellationException`, so an uncaught timeout silently ends the coroutine as cancelled. Use `withTimeoutOrNull` and handle `null` explicitly.

### Q87. Coroutines: When is a `CoroutineExceptionHandler` used?

Only by a `launch` coroutine that is a root of failure: launched directly in a scope or in a `supervisorScope`. It is ignored by nested coroutines and by `async`, and it cannot recover the coroutine, only report.

### Q88. Coroutines: How do `launch` and `async` propagate exceptions?

`launch` sends the failure up the Job tree to the parent and, at a root, to the handler or a crash. `async` stores it for `await()`, but inside a regular parent it still fails the parent immediately.

### Q89. Coroutines: Does `try/catch` around `launch` catch its exception?

No. `launch` returns at once; the exception happens later, inside the coroutine. Put `try/catch` inside the coroutine, or around `coroutineScope`, which rethrows to the caller.

### Q90. Coroutines: Can an exception in `viewModelScope` crash the app?

Yes. `viewModelScope` has a `SupervisorJob`, so siblings survive, but no exception handler, so an uncaught exception reaches the thread's uncaught exception handler and crashes the app. Model expected errors as state.

### Q91. Coroutines: What does this print?

```kotlin
fun main() = runBlocking {
    launch { println("A") }
    println("B")
    val deferred = async { println("C"); 1 }
    println("D")
    deferred.await()
    println("E")
}
```

`B D A C E`. In `runBlocking`, `launch` and `async` only schedule; the body runs on until `await()` suspends, then the queued coroutines run in order, then the body resumes.

### Q92. Coroutines: Can a race happen on the main thread?

Yes. A data race needs several threads, but a logical race across suspension points happens even on `Dispatchers.Main`: state read before an `await` may be stale after it. Re-read state after suspending or update atomically.

### Q93. Coroutines: Is `Mutex` reentrant?

No. Nested `withLock` on the same `Mutex` deadlocks. A `Mutex` suspends instead of blocking, is fair and is not tied to a thread; keep the locked section to bookkeeping, not I/O.

### Q94. Coroutines: Why not `synchronized` around suspending code?

A suspension point inside `synchronized` is a compile error, and a `ReentrantLock` held across suspension compiles but is a bug: the coroutine may resume on another thread that does not own the lock. Use `Mutex`, confinement or `StateFlow.update`.

### Q95. Coroutines: How do you wrap a one-shot callback API?

`suspendCancellableCoroutine`: resume exactly once on every path, cancel the underlying request in `invokeOnCancellation`, and add a timeout if the SDK may never answer.

### Q96. Coroutines: When do you use a coroutine, WorkManager or a foreground service?

A scoped coroutine for work tied to a screen; an application scope for in-process work that must outlive the screen; WorkManager for work that must survive process death; a foreground service for ongoing work the user can see.

### Q97. Flow: What is the difference between a cold and a hot flow?

A cold `Flow` runs its producer once per collector, from scratch. A hot flow (`StateFlow`, `SharedFlow`) exists independently of collectors and broadcasts to all of them; share a cold upstream with `stateIn` or `shareIn`.

### Q98. Flow: What does `flowOn` do?

It changes the context of the upstream operators only; when the dispatcher differs, they run in a second coroutine connected to the collector by a buffered channel. Never use `withContext` around `emit`; the `flow {}` builder enforces context preservation.

### Q99. Flow: `flatMapConcat`, `flatMapMerge` or `flatMapLatest`?

`flatMapConcat` keeps order, one inner flow at a time; `flatMapMerge` runs inner flows concurrently (default limit 16); `flatMapLatest` cancels the previous inner flow when a new value arrives, the right choice for search.

### Q100. Flow: `combine`, `zip` or `merge`?

`combine` emits the latest of each source whenever any changes, after each has emitted once; `zip` pairs values by position; `merge` interleaves several flows of the same type.

### Q101. Flow: `buffer`, `conflate` or `collectLatest`?

`buffer` queues values so producer and collector run concurrently; `conflate` keeps only the latest while the collector finishes its current value; `collectLatest` cancels the collector's current work when a new value arrives.

### Q102. Flow: What does `catch` catch?

Only exceptions from upstream operators, never from the collector below it and never the collector's own cancellation. Place it before `stateIn`, or an upstream failure in `viewModelScope` crashes the app.

### Q103. Flow: What are the rules of `StateFlow`?

It always has a value, is conflated, and skips values equal to the current one by `equals`. State must be immutable: mutating an object in place and setting it again emits nothing.

### Q104. Flow: Why `update {}` instead of `value = value.copy(...)`?

`update {}` is a compare-and-set retry loop, so concurrent updates are not lost; the read-then-write version loses writes under concurrency. Keep the `update` lambda pure, because it may run more than once.

### Q105. Flow: Why `SharingStarted.WhileSubscribed(5_000)`?

It keeps the upstream alive for 5 seconds after the last collector leaves: long enough to survive a configuration change, short enough to stop work when the app goes to the background.

### Q106. Flow: How should a ViewModel send one-off events?

Prefer modelling them as state the UI acknowledges (for example a message that the UI clears). For navigation, a buffered `Channel` exposed with `receiveAsFlow` is acceptable; a replay-0 `SharedFlow` drops events when nobody collects.

### Q107. Flow: What is mandatory in `callbackFlow`?

`awaitClose { unregister() }` at the end, so the listener is removed when the collector cancels; without it the builder fails. Send with `trySend`, close with `close(error)` on failure, and choose `conflate()` or `buffer()` explicitly.

### Q108. Flow: `repeatOnLifecycle` or `launchWhenStarted`?

`repeatOnLifecycle(STARTED)` cancels collection at `STOPPED` and restarts it at the next start, which stops upstream work in the background. `launchWhenStarted` only paused the coroutine, keeping upstreams alive, and is deprecated.

### Q109. Flow: `collectAsStateWithLifecycle` or `collectAsState`?

`collectAsStateWithLifecycle` stops collecting below `STARTED`, so it is the Android default. `collectAsState` keeps collecting while the app is in the background.

### Q110. Flow: Channels or flows?

Flows for data streams and public APIs; channels for communication between coroutines inside an implementation (work queues, actors). Each channel element is delivered to exactly one receiver.

### Q111. Flow: `consumeAsFlow` or `receiveAsFlow`?

`consumeAsFlow` can be collected once and cancels the channel when collection ends. `receiveAsFlow` can be collected repeatedly, which fits lifecycle-driven collection.

### Q112. Flow: How do RxJava types map to coroutines?

`Observable` and `Flowable` to `Flow`, `Single` to `suspend fun (): T`, `Maybe` to `suspend fun (): T?`, `Completable` to `suspend fun ()`, `BehaviorSubject` to `MutableStateFlow`, `PublishSubject` to `MutableSharedFlow`. `subscribeOn` maps to `flowOn`; `observeOn` is the collector's context.

### Q113. Views: How does a View get on screen?

`ViewRootImpl` schedules a traversal through Choreographer on VSYNC: measure (with `MeasureSpec` modes `EXACTLY`, `AT_MOST`, `UNSPECIFIED`), layout and draw on the main thread. Draw records display lists that RenderThread replays on the GPU, and SurfaceFlinger composites the layers.

### Q114. Views: `requestLayout` or `invalidate`?

`invalidate()` re-records one view's drawing; `requestLayout()` flags the view and its ancestors for a new measure and layout. Property changes such as `translationX` and `alpha` touch only the `RenderNode` and need neither.

### Q115. Views: What is double taxation?

Containers that measure children twice (`RelativeLayout`, weighted `LinearLayout`) multiply the cost when nested. Flatten the hierarchy with `ConstraintLayout`, or move the screen to Compose.

### Q116. Views: How does RecyclerView find a ViewHolder?

From scrap (during layout, no rebind), then the view cache (2 by default, still bound), then the recycled pool (5 per view type by default, needs rebind), then `onCreateViewHolder`. Every bind must set every property, or recycled rows show stale data.

### Q117. Views: `areItemsTheSame` or `areContentsTheSame`?

`areItemsTheSame` compares identity, usually an ID; `areContentsTheSame` compares what is displayed. `ListAdapter` runs DiffUtil (Myers' algorithm) on a background thread and needs immutable lists.

### Q118. Views: What is wrong with `notifyDataSetChanged()`?

It rebinds every visible row and disables item animations. Use `ListAdapter` with DiffUtil, precise notifications, or payloads for small partial updates.

### Q119. Views: Who receives the rest of a touch gesture?

The view that consumes `ACTION_DOWN`. Parents can steal it later through `onInterceptTouchEvent`, which sends `ACTION_CANCEL` to the child; a child can block that for one gesture with `requestDisallowInterceptTouchEvent(true)`.

### Q120. Views: Tween animation or property animator?

Tween animations change only how a view is drawn, so its hit area does not move. Property animators (`ValueAnimator`, `ObjectAnimator`, `ViewPropertyAnimator`, springs) change real properties; animate `translation`, `scale` and `alpha` to avoid layout every frame.

### Q121. Compose: What does the Compose compiler do to a `@Composable` function?

It adds a `Composer` parameter and a `$changed` bitmask, wraps the body in keyed groups and generates skipping and restart logic. The plugin ships with Kotlin (`org.jetbrains.kotlin.plugin.compose`) since 2.0.

### Q122. Compose: What is the slot table?

The runtime's storage of groups and remembered values in execution order. `remember` is positional memoization, so a value lives as long as its call site's position in the composition; `key()` gives items identity in loops.

### Q123. Compose: What are the three phases?

Composition (what to show), layout (measure and place) and drawing. Each phase tracks its own state reads, so a read only invalidates the phase it happens in.

### Q124. Compose: What triggers recomposition?

A write to snapshot state that a recompose scope read, new parameter values, a changed `CompositionLocal`, or explicit invalidation. Only invalidated scopes re-run, on the next frame.

### Q125. Compose: What does strong skipping change?

Default since Kotlin 2.0.20, it makes every restartable composable skippable, compares unstable parameters by instance (`===`) and stable ones by `equals`, and memoizes lambdas keyed on their captures. The common bug is now creating a new list or object in the parent on every recomposition.

### Q126. Compose: What do `@Stable` and `@Immutable` promise?

That `equals` is trustworthy over time and that changes are observable by Compose (`@Stable`) or never happen (`@Immutable`). The compiler does not check them; breaking the promise gives stale UI.

### Q127. Compose: `remember`, `retain`, `rememberSaveable` or ViewModel?

`remember` survives recomposition; `retain` (Compose 1.10) also survives configuration changes as the same instance but not process death; `rememberSaveable` survives process death as a copy through the `Bundle`; the ViewModel holds screen state and business logic.

### Q128. Compose: When do you use `derivedStateOf`?

When the output changes less often than its inputs, such as "show the button when the first visible index is above 0". Wrap it in `remember`; for a plain calculation on every change, it only adds cost.

### Q129. Compose: What is state hoisting?

Moving state up to the lowest common ancestor that reads and writes it, and passing value plus event lambdas down. The child becomes stateless, reusable, previewable and testable.

### Q130. Compose: How do `LaunchedEffect` keys work?

The effect starts when it enters the composition and restarts when any key changes. Every value it uses is either a key or read through `rememberUpdatedState`, so long-running effects see current callbacks without restarting.

### Q131. Compose: `LaunchedEffect` or `rememberCoroutineScope`?

`LaunchedEffect` for work driven by composition or keys; `rememberCoroutineScope` for work started by an event handler such as a click. Never launch a coroutine directly from the composable body.

### Q132. Compose: What is `DisposableEffect` for?

Pairing registration with cleanup: register when it enters the composition, unregister in `onDispose` when it leaves or a key changes. For visibility-bound work use `LifecycleStartEffect` or `LifecycleResumeEffect`, because leaving the screen in the background does not dispose it.

### Q133. Compose: Why does modifier order matter?

A modifier chain is a sequence of wrappers read from outside to inside: `padding` then `background` puts the padding outside the colour, the reverse puts it inside. `size` narrows the incoming constraints and never widens them; `requiredSize` and `wrapContentSize` are the escape hatches.

### Q134. Compose: How do you avoid recomposing every frame during a scroll or animation?

Defer the read to a later phase with lambda modifiers (`offset {}`, `graphicsLayer {}`, `drawBehind {}`) or pass a `() -> T` provider, so only layout or drawing re-runs.

### Q135. Compose: Why give lazy list items keys and content types?

Keys move state, saved state and animations with the data instead of the position; content types let the lazy layout reuse compositions of the same kind. Keys must be unique, stable and storable in a `Bundle`.

### Q136. Compose: What is pausable composition?

Lazy prefetch can split an item's composition across several frames and pause between them, on by default since Compose 1.10. It smooths heavy items but does not make them cheap; since 1.13 the cache window is passed directly to lazy layouts.

### Q137. Compose: Navigation Compose or Navigation 3?

Navigation 3 (stable since November 2025) lets you own the back stack as a list of keys rendered by `NavDisplay`, with scenes for adaptive layouts. Navigation Compose with type-safe `@Serializable` routes is in maintenance mode but still runs many apps; choose Nav3 for new work.

### Q138. Compose: `compositionLocalOf` or `staticCompositionLocalOf`?

`compositionLocalOf` tracks readers and recomposes only them when the value changes; `staticCompositionLocalOf` recomposes the whole provided subtree. Use static only for values that rarely change, such as the whole theme.

### Q139. Compose: Which `ViewCompositionStrategy` does a `ComposeView` in a Fragment need?

`DisposeOnViewTreeLifecycleDestroyed`, so the composition follows the Fragment's view lifecycle rather than window detachment. The default pool-aware strategy suits Activities and RecyclerView items.

### Q140. Compose: How do you build for large screens?

Use window size classes from the current window (compact under 600 dp, medium to 840, expanded and larger above), Material 3 adaptive scaffolds for list-detail, and never assume device or orientation; derive layout mode, do not store it.

### Q141. Compose: How do you measure Compose performance honestly?

In release builds with R8 and Baseline Profiles, on a physical device: Macrobenchmark for frame timing, Perfetto with composition tracing to find the composable, Layout Inspector counts and compiler reports to explain recompositions. Debug builds are misleading.

### Q142. Jetpack: How does a ViewModel survive a configuration change?

The owner's `ViewModelStore` is retained in memory across recreation (the Activity's non-configuration instance), and the provider returns the existing instance by key. It is cleared when the owner finishes for good, and it does not survive process death.

### Q143. Jetpack: What belongs in `SavedStateHandle`?

Small essentials that must survive process death: IDs, query text, filters, the current step. It is backed by the saved-state `Bundle`, so large data is reloaded from storage, not saved.

### Q144. Jetpack: What must a ViewModel never hold?

Activities, Fragments, Views, a `Context` other than the application, `Lifecycle`, navigation controllers or configuration-dependent resources. The ViewModel outlives them across recreation, so holding one leaks it or leaves it stale.

### Q145. Jetpack: What are `CreationExtras`?

The data an owner supplies to a ViewModel factory: application, `SavedStateRegistryOwner`, default arguments and keys. They made factories stateless and power `createSavedStateHandle()` and Hilt.

### Q146. Jetpack: What are lifecycle states and events?

Five ordered states (`INITIALIZED`, `CREATED`, `STARTED`, `RESUMED`, `DESTROYED`) and transition events between them. There is no paused or stopped state, so ask "is it at least `STARTED`?".

### Q147. Jetpack: What does `ProcessLifecycleOwner` tell you?

Whether the app as a whole is in the foreground, with a 700 ms delay on the way down so rotation does not look like backgrounding. It never sends `ON_DESTROY`.

### Q148. Jetpack: `LiveData` or `StateFlow`?

Both hold the latest value for observers. `LiveData` is Android-only, lifecycle-aware and main-thread oriented; `StateFlow` is plain Kotlin, works with all Flow operators and KMP, and needs lifecycle-aware collection. New code uses `StateFlow`.

### Q149. Jetpack: How does a Room `Flow` query know when to re-run?

The invalidation tracker installs triggers that record changed tables; after a write, every query that reads those tables re-runs. Granularity is per table, so add `distinctUntilChanged()` and batch writes in transactions.

### Q150. Jetpack: What changed in Room 3.0?

Stable since 1 July 2026 in the `androidx.room3` package: KSP only, coroutine-only APIs, `SQLiteDriver` only and multiplatform first. Room 2.x (`androidx.room`) is in maintenance but still in most codebases.

### Q151. Jetpack: `@Upsert` or `OnConflictStrategy.REPLACE`?

`@Upsert` inserts or updates the row in place. `REPLACE` deletes and reinserts, which fires `ON DELETE` cascades and can wipe child rows.

### Q152. Jetpack: What is wrong with `SharedPreferences`, and what replaces it?

It hides main-thread disk I/O (the first read, and `apply` waiting at `onStop`), has no type safety and loses updates in concurrent read-modify-write. DataStore exposes a `Flow`, writes atomically through one actor, and needs exactly one instance per file per process.

### Q153. Jetpack: What does WorkManager guarantee?

That enqueued work runs at least once when its constraints are met, even after process death or reboot, because requests are stored in its own database and scheduled through JobScheduler. Make workers idempotent, because "at least once" is not "exactly once".

### Q154. Jetpack: What are the main WorkManager limits?

Periodic work has a 15-minute minimum interval; `Data` is capped at 10 KB, so pass IDs; a run gets about 10 minutes before it is stopped; standby buckets ration how often work runs. Use unique work to avoid duplicates.

### Q155. Jetpack: What does `cachedIn(viewModelScope)` do for Paging?

It shares and caches the `PagingData` stream in the ViewModel so it survives rotation and can be collected again. Call it once, after your transformations; `PagingData` itself can be collected only once.

### Q156. Jetpack: What does a `RemoteMediator` do?

It loads network pages into Room when the UI pages reach the edge of the cached data, writing items and remote keys in one transaction. The UI always pages from Room, the single source of truth.

### Q157. Networking: How does Retrofit work?

`Retrofit.create` returns a dynamic proxy for your annotated interface; each method is parsed once into a request factory, converters turn bodies into objects, call adapters shape the return type, and OkHttp executes the call. Suspend functions enqueue on OkHttp's threads, so they are main-safe.

### Q158. Networking: Application or network interceptor?

An application interceptor runs once per call, sees the original request and also runs for cache hits. A network interceptor runs for every network attempt, including redirects and retries, sees the real wire request and never runs for cache hits.

### Q159. Networking: How do you refresh an expired token safely?

An interceptor adds the token; an `Authenticator` handles 401s under a lock, checks whether another request already refreshed the token, refreshes synchronously on a separate client, and retries once. It signs the user out only when the server rejects the refresh token, never on a timeout, 5xx or offline. One refresh, however many requests fail together.

### Q160. Networking: Which OkHttp timeout gives a real deadline?

`callTimeout` (or `withTimeout` around the suspend call). `connectTimeout` limits only the TCP connect, and `readTimeout` and `writeTimeout` limit each single read or write, so a slow trickle never trips them.

### Q161. Networking: Why kotlinx.serialization over Gson?

Unless every constructor parameter has a default, Gson creates objects without calling the Kotlin constructor, so default values vanish and non-null properties can hold `null`. kotlinx.serialization generates serializers at compile time: no reflection, honours defaults and nullability, and works in KMP.

### Q162. Networking: How do you model network errors?

Separate DTOs, entities and domain models; map transport failures by category (connectivity, server, client, auth, contract) to typed domain errors in the repository, never letting Retrofit or OkHttp types cross it. Never treat `CancellationException` as a failure.

### Q163. Networking: When is it safe to retry a request?

When it is idempotent, or carries an idempotency key generated once per user intent and persisted before the first attempt, and the failure is transient. Use capped exponential backoff with jitter, respect `Retry-After`, and have exactly one retry layer.

### Q164. Networking: HTTP cache or Room?

The HTTP cache follows server headers and suits public, URL-shaped data; Room is the app's cache and source of truth for anything queried or shown offline. `no-cache` means revalidate before use, `no-store` means never store; ETags give cheap revalidation in both.

### Q165. Networking: What does offline-first mean?

The database is the single source of truth: the UI only observes Room, the network only writes into it, and writes made offline go to a transactional outbox that WorkManager syncs with network constraints and idempotency keys.

### Q166. Networking: How do you resolve sync conflicts?

It is a product decision: last write wins (with server ordering, not device clocks), optimistic concurrency with version numbers, field-level three-way merges from a stored base, asking the user, or CRDTs for collaborative data. Deletes travel as tombstones.

### Q167. Networking: Coil or Glide?

Coil 3 is coroutine-based, Compose-first and multiplatform; Glide is mature, with bitmap pooling and lifecycle binding through `RequestManager`, common in View-based apps. Both cache decoded images in memory and encoded bytes on disk and decode at the target size.

### Q168. Networking: What does Android 17 change for background audio?

Apps targeting API 37 need a visible activity or a foreground service with while-in-use capability (not `shortService`) to play audio; otherwise it is silenced. Media3's `MediaSessionService` handles it for playback apps.

### Q169. DI: Dependency injection or service locator?

DI pushes dependencies in through constructors, so they are visible and replaceable; a service locator lets classes pull them from a registry, hiding them. Pull only at framework edges (Activities, Workers), push everywhere else.

### Q170. DI: What is a captive dependency?

A long-lived object holding a shorter-lived one, such as a singleton holding an Activity-scoped object. A scope is a lifetime; dependencies must live at least as long as their consumers, or you leak Activities or another user's data.

### Q171. DI: `@Provides` or `@Binds`?

`@Binds` maps an interface to an implementation with an `@Inject` constructor and generates no factory, so prefer it. `@Provides` is for code you must run, such as building a Retrofit instance, and belongs in an `object` module.

### Q172. DI: Why can a Hilt ViewModel not inject an Activity-scoped binding?

`ViewModelComponent` is a child of `ActivityRetainedComponent`, not of `ActivityComponent`, because a ViewModel outlives each Activity instance. Injecting the Activity would leak it on rotation.

### Q173. DI: Hilt, Koin or Metro?

Hilt validates the graph at compile time and is the default for Android-only apps. Koin resolves at runtime with almost no build cost and is common in KMP, so verify modules in tests. Metro (stable since April 2026) is a compile-time, compiler-plugin framework with KMP support and Dagger interop.

### Q174. DI: KSP or kapt?

KSP: it reads Kotlin symbols directly instead of generating Java stubs, so it is faster, and Dagger, Hilt and Room support it. kapt is in maintenance and AGP 9 moves it to a separate `legacy-kapt` plugin.

### Q175. Architecture: What does the dependency inversion principle mean in an Android codebase?

The consuming module (domain or feature) owns the interface, and the data module implements it, so high-level policy does not depend on details. Gradle module boundaries enforce the direction.

### Q176. Architecture: Interface with registrations or sealed type?

Open interfaces make adding new types cheap; a sealed type with exhaustive `when` makes adding new operations cheap and compiler-checked. Choose by which axis you expect to change.

### Q177. Architecture: Singleton `object` or a scoped DI binding?

A scoped DI binding. An `object` cannot take constructor parameters, is shared across unit tests and hides the dependency; a `@Singleton` binding has the same lifetime with a replaceable, testable constructor.

### Q178. Architecture: Name Android examples of the classic patterns.

Builder: `NotificationCompat.Builder`, `OkHttpClient.Builder`. Adapter: RecyclerView adapters, Retrofit call adapters. Decorator and chain of responsibility: OkHttp interceptors. Proxy: Retrofit's dynamic proxy. Observer: `Flow` and `LiveData`. State: sealed UI state. Memento: saved instance state.

### Q179. Architecture: MVP or MVVM?

In MVP the presenter holds a reference to a view interface and calls it; in MVVM the ViewModel exposes observable state and never references the view, so it survives configuration changes and is easy to test. MVVM with `StateFlow` is the Android default.

### Q180. Architecture: What is MVI?

Unidirectional data flow with explicit intents: user actions become intents, a pure reducer turns the current state plus an intent into a new immutable state, and side effects run outside the reducer. It costs ceremony but makes state transitions testable and traceable.

### Q181. Architecture: One UI state object or several flows?

One immutable `UiState` per screen built with `combine` or `stateIn` avoids inconsistent combinations and makes rendering a pure function. Split only when parts update at very different rates and a single object causes real cost.

### Q182. Architecture: What are Google's recommended app architecture layers?

A UI layer (UI elements and state holders such as ViewModels), an optional domain layer (use cases) and a data layer (repositories and data sources), with UDF and the data layer as the source of truth. Add use cases when logic is reused or complex, not as ceremony.

### Q183. Architecture: What is the Clean Architecture dependency rule?

Source code dependencies point inwards: UI and data depend on the domain, the domain depends on nothing Android or framework-specific. It keeps business rules testable and replaceable.

### Q184. Build: What are Gradle's build phases?

Initialization (find the projects in `settings.gradle.kts`), configuration (run build scripts and build the task graph) and execution (run the needed tasks). Slow configuration hurts every build, which is what the configuration cache fixes.

### Q185. Build: `implementation` or `api`?

`implementation` keeps a dependency off consumers' compile classpath, so changing it does not recompile them; `api` exposes it, because it appears in your public signatures. Default to `implementation`.

### Q186. Build: Build cache or configuration cache?

The build cache reuses task outputs for identical inputs, locally or remotely. The configuration cache skips the configuration phase by reusing a serialised task graph when build scripts and inputs have not changed.

### Q187. Build: What changed in AGP 9?

Built-in Kotlin (no `org.jetbrains.kotlin.android` plugin), the new DSL by default with the legacy variant API removed, Gradle 9.1+ and JDK 17 required, `targetSdk` defaulting to `compileSdk`, optimised resource shrinking and strict R8 keep rules on by default, and `resValues` off by default.

### Q188. Build: Why convention plugins and version catalogs?

A version catalog (`libs.versions.toml`) keeps dependency versions in one place; convention plugins in an included `build-logic` build share configuration across modules as code. Together they replace copy-pasted build scripts and `subprojects {}` blocks.

### Q189. Build: Build type, product flavour or variant?

A build type describes how you build (debug, release); a product flavour describes what you ship (free, paid, a brand), grouped in dimensions. A variant is one combination of a build type and one flavour per dimension, so variants multiply quickly.

### Q190. Build: How do you modularise a large app?

By feature, with shared `core` modules, `api` and `impl` splits so features depend on contracts, and the app module wiring them together. It buys build speed, ownership and encapsulation; measure with build scans and migrate a monolith feature by feature.

### Q191. Build: When do you need R8 keep rules?

For anything reached by reflection or by name: JSON models read reflectively, JNI, classes named in XML or strings, and `Signature` attributes used to read generic types. Libraries ship consumer keep rules; retrace stack traces with the `mapping.txt` from that exact build.

### Q192. Performance: How do you measure startup?

Macrobenchmark `StartupTimingMetric` on a release build on a physical device, comparing `CompilationMode.None`, `Partial` (with Baseline Profiles) and `Full`, plus Perfetto trace sections and field data from Android vitals. Never measure debug builds.

### Q193. Performance: What causes jank, and how do you find it?

A frame missing its deadline (16.67 ms at 60 Hz, 8.33 ms at 120 Hz): main-thread I/O, heavy layout or composition, allocation and GC, or lock contention. Find it with JankStats or `FrameTimingMetric`, then a Perfetto trace of the slow frame.

### Q194. Performance: What are the ANR thresholds?

Input dispatch not handled in 5 seconds; a broadcast receiver not finishing in 10 seconds for a foreground-priority intent or 60 for a background one (at most doubled on Android 14+ when the process is starved of CPU); a service not completing a lifecycle call in 20 seconds in the foreground (200 in the background). Lock contention and Binder calls on the main thread are common hidden causes.

### Q195. Performance: What are Play's Android vitals bad-behaviour thresholds?

A user-perceived crash rate of 1.09% and a user-perceived ANR rate of 0.47% overall, and 8% for either on any single phone model. Above them an app can lose visibility on Play and get a warning on its listing.

### Q196. Performance: What is the excessive wake lock metric?

A user session is excessive when non-exempt partial wake locks, held in the background or during a foreground service, add up to 2 hours or more in 24 hours; the bad-behaviour threshold is 5% of sessions over 28 days, affecting Play visibility since 1 March 2026. Audio, location and user-initiated data transfer jobs are exempt; WorkManager jobs count.

### Q197. Performance: Which `onTrimMemory` levels still matter?

`TRIM_MEMORY_UI_HIDDEN` when the UI leaves the screen, to release UI caches, and `TRIM_MEMORY_BACKGROUND` when cached. The other levels are no longer delivered since Android 14.

### Q198. Performance: How do you stop performance regressions?

A CI gate: Macrobenchmarks on dedicated devices for startup and key journeys, compared against a baseline with a tolerance, Baseline Profile regeneration in the release pipeline, and field monitoring of vitals by version so a regression is caught in staged rollout.

### Q199. Testing: What does the Android test pyramid look like?

Many fast local JVM tests for ViewModels, use cases and repositories with fakes; fewer integration tests (Robolectric, in-memory Room, MockWebServer); a thin layer of instrumented and end-to-end UI tests on devices. Screenshot tests sit beside them for UI regressions.

### Q200. Testing: Fakes or mocks?

Prefer fakes: small working implementations that test behaviour and survive refactors. Use MockK (`coEvery`, `coVerify`, slots) for interactions you must verify or code you cannot fake, and avoid relaxed mocks that hide missing setup.

### Q201. Testing: What does `runTest` give you?

A `TestScope` with a `StandardTestDispatcher` on virtual time, so `delay` is skipped, plus `advanceUntilIdle` and `advanceTimeBy` for control and `backgroundScope` for collectors that never end. Inject dispatchers so production code runs on the same test scheduler.

### Q202. Testing: `StandardTestDispatcher` or `UnconfinedTestDispatcher`?

`StandardTestDispatcher` queues coroutines until the scheduler runs them, so ordering is explicit and realistic; `UnconfinedTestDispatcher` starts them eagerly, convenient for collecting hot flows but able to hide ordering bugs. Compose tests are moving to `StandardTestDispatcher` too.

### Q203. Testing: How do you test a `StateFlow`?

With Turbine: `flow.test { awaitItem(); cancelAndIgnoreRemainingEvents() }`, remembering that `StateFlow` conflates, so intermediate values can be skipped. Set the main dispatcher with a rule (`Dispatchers.setMain`) for `viewModelScope`.

### Q204. Testing: Robolectric or instrumented tests?

Robolectric runs Android framework code on the JVM with shadows: fast, good for Activities, resources and Room in CI. Instrumented tests on devices or Gradle Managed Devices are needed for real rendering, system integration and performance.

### Q205. Testing: How does a Compose UI test find and act on UI?

Through the semantics tree: finders such as `onNodeWithText` or `onNodeWithTag`, actions such as `performClick`, assertions such as `assertIsDisplayed`. The test rule waits for Compose to be idle; prefer semantics a user would see over test tags.

### Q206. Testing: Which screenshot testing tool?

Paparazzi renders on the JVM with layoutlib, no emulator; Roborazzi uses Robolectric's native graphics and can capture interactions; Compose Preview Screenshot Testing turns previews into tests through the AGP plugin. Pin fonts, locale and dynamic colour to keep them stable.

### Q207. Testing: How do you handle a flaky test?

Quarantine it so it stops blocking merges, then fix the cause: real time instead of virtual time, shared state between tests, missing idling or synchronisation, animations or network. Never fix flakiness with sleeps or blind retries.

### Q208. Delivery: Upload key or app signing key?

With Play App Signing, you sign uploads with the upload key and Google signs what users install with the app signing key it holds. A lost upload key can be reset; the app signing key can be rotated, with APK signature scheme v3 lineage.

### Q209. Delivery: Why an Android App Bundle?

Play generates optimised split APKs per ABI, screen density and language from it, so users download only what their device needs. It also enables Play Feature Delivery and Play Asset Delivery; new apps must publish bundles.

### Q210. Delivery: What are the current target SDK requirements on Play?

New apps and updates must target API 36 since 31 August 2026, and apps targeting Android 15+ must support 16 KB page sizes since 1 November 2025, which matters for native libraries.

### Q211. Delivery: How do you roll out a release safely?

Internal and closed testing tracks first, then a staged production rollout (for example 1%, 5%, 20%, 50%, 100%) watching crash-free users and the ANR rate per step. Halt the rollout on a regression and keep risky features behind remote flags.

### Q212. Delivery: Can you roll back an Android release?

Not for users who already updated. You can halt a staged rollout, turn features off remotely, and ship a fix with a higher version code; a kill switch and a minimum supported version check cover the worst cases.

### Q213. Delivery: Flexible or immediate in-app update?

A flexible update downloads in the background while the user keeps working, and you call `completeUpdate()` to install. An immediate update is a full-screen blocking flow, for critical fixes only.

### Q214. Delivery: What stages does an Android CI pipeline have?

Static checks (lint, detekt, ktlint), unit tests, assemble, instrumented and screenshot tests (often on Gradle Managed Devices or a device farm), then signing and upload to a Play track with Gradle Play Publisher or Fastlane. Secrets come from the CI secret store, never the repository.

### Q215. Security: Where do you keep cryptographic keys?

In the Android Keystore: on devices with a TEE or StrongBox the keys are hardware-backed and cannot be extracted, and they can require user authentication, and can be attested to your server. Android 17 adds hardware-backed ML-DSA keys on supported devices.

### Q216. Security: What replaces `EncryptedSharedPreferences`?

`security-crypto` is deprecated. Use Tink (for example with DataStore) with a keyset protected by a Keystore key, and exclude encrypted files from backup, because the key does not leave the device.

### Q217. Security: How do you secure network traffic?

HTTPS only (cleartext is blocked by default since target API 28), a network security config for trust and debug overrides, and Certificate Transparency, on by default for apps targeting Android 17. No certificate pinning by default; if a rule demands it, pin keys you control plus a backup, with an expiry.

### Q218. Security: How do you know the request comes from your genuine app?

Play Integrity API: the app requests a token bound to the action (a `requestHash`, or a server nonce in classic requests), and your server verifies it with Google and decides. Root detection on the device is a weak signal and is easily bypassed.

### Q219. Security: What is intent redirection?

An exported component that launches an intent taken from an incoming intent's extras, letting another app reach your private components or files. Do not forward nested intents; use `PendingIntent` or `IntentSanitizer` and keep components unexported.

### Q220. Security: How do you sign users in without passwords?

Credential Manager with passkeys, which unifies passkeys, passwords and federated sign-in in one API. For a local confirmation, `BiometricPrompt` with a `CryptoObject` bound to a Keystore key that requires authentication.

### Q221. Security: What are the accessibility basics interviewers expect?

Touch targets of at least 48 by 48 dp, meaningful `contentDescription` (null for decorative images), merged semantics and correct roles in Compose, text in `sp` that works at 200% font scale, and sufficient colour contrast, checked with Accessibility Scanner and test checks.

### Q222. System design: What is the shape of a mobile system design answer?

Clarify requirements and numbers, sketch the high-level architecture, then go deep on the client: data model and API contract, local storage and sync, concurrency, background work within Android limits, failure modes, performance, security, testing, observability and rollout, with trade-offs stated at each step.

### Q223. System design: How do you keep a chat app up to date?

A WebSocket while the app is in the foreground, FCM data messages when it is not, a Room store ordered by server sequence numbers, and optimistic sends with client-generated IDs reconciled on acknowledgement. Resync from the last sequence number on reconnect.

### Q224. System design: How do you build an infinite feed?

Cursor-based pages from the server, Paging 3 with a `RemoteMediator` writing into Room, stable keys and content types in a `LazyColumn`, image prefetching at the exact cell size, and the cached first page shown instantly on the next launch.

### Q225. System design: How does a driver app send location in the background?

A foreground service of type `location`, started while the app is visible, with batched, interval-tuned fused location updates sent over a socket or batched HTTP. Stop updates when the trip ends, because battery and the wake lock metric are part of the design.

### Q226. System design: How do you design offline-first notes?

Room as the source of truth, an outbox of operations with idempotency keys synced by unique WorkManager work with a network constraint, delta sync with a change token, tombstones for deletes, and an explicit conflict policy per field.

### Q227. System design: What matters in a video streaming app?

Media3 ExoPlayer with adaptive streaming (HLS or DASH), one player or a small pool with preloading instead of a player per item, downloads through Media3's download service, Widevine DRM, and `MediaSessionService` for background playback.

### Q228. System design: What matters in a payments app?

Idempotency keys on every payment request, saved before the first send and reused on retry (an unknown outcome is pending, not failed), server-side state as the truth, Keystore keys bound to biometric authentication for approvals, Play Integrity checks on the server, no sensitive data in logs or screenshots (`FLAG_SECURE`), and an audit trail.

### Q229. System design: How do you design an image loading library?

A request pipeline: memory cache of decoded bitmaps keyed by data, size and transformations, then disk cache of encoded bytes, then network; decode at the target size off the main thread; deduplicate in-flight requests; cancel with the target's lifecycle; a simple builder-style API.

### Q230. System design: How do many teams ship one super app?

Feature modules behind `api` contracts, a shared design system and core modules, navigation through contracts rather than direct dependencies, dynamic feature delivery for rarely used parts, a release train with feature flags, and ownership plus build infrastructure per team.

### Q231. Problem solving: How do you build an LRU cache in Kotlin quickly?

Subclass `LinkedHashMap` in access order and evict the eldest entry: O(1) `get` and `put`. Interviewers may then ask for the hand-written version with a `HashMap` plus a doubly linked list.

```kotlin
class LruCache<K, V>(private val capacity: Int) :
    LinkedHashMap<K, V>(capacity, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?): Boolean =
        size > capacity
}
```

### Q232. Problem solving: Longest substring without repeating characters?

A sliding window with a map from character to its last index: move the left edge past the previous occurrence when a character repeats, and track the best width. O(n) time, O(alphabet) space.

### Q233. Problem solving: Shortest path in an unweighted grid?

Breadth-first search from the start with an `ArrayDeque` and a visited set, recording distance per cell. O(rows times columns); depth-first search does not give the shortest path.

### Q234. Problem solving: Top K most frequent elements?

Count with `groupingBy { it }.eachCount()`, then keep a min-heap (`PriorityQueue`) of size k: O(n log k). Bucket sort by frequency gives O(n).

### Q235. Problem solving: What does this print?

```kotlin
data class Cart(val items: MutableList<String>)

fun main() {
    val a = Cart(mutableListOf("tea"))
    val b = a.copy()
    b.items += "milk"
    println(a.items)
    println(a == b)
}
```

`[tea, milk]` then `true`. `copy` is shallow, so both carts share one list, and `+=` on a `val` `MutableList` mutates it in place.

### Q236. Problem solving: What does this print?

```kotlin
open class Base {
    init { println("Base sees ${describe()}") }
    open fun describe() = "base"
}

class Child : Base() {
    private val name = "child"
    override fun describe() = "name=$name"
}

fun main() { Child() }
```

`Base sees name=null`. The superclass initialiser calls the override before `Child`'s properties are initialised, which is why constructors must not call open members.

### Q237. Problem solving: What does an interviewer look for in a search screen exercise?

`debounce` plus `flatMapLatest` so stale requests are cancelled, one immutable `UiState` covering idle, loading, results, empty and error, `collectAsStateWithLifecycle`, retry, and a test with `runTest` on virtual time.

### Q238. Problem solving: How do you build a countdown that survives rotation and process death?

Store the end time (from `SystemClock.elapsedRealtime()`) in `SavedStateHandle`, not the remaining seconds, and derive the remaining time in a ticker flow in the ViewModel exposed through `stateIn`. Rotation keeps the ViewModel; process death restores the end time.

### Q239. Leadership: How do you migrate a large app from Views to Compose?

Build the Compose design system first, write new screens in Compose, migrate existing screens top-down by value and risk with `ComposeView` islands, then move navigation; measure startup, jank and APK size at each step and ship Baseline Profiles.

### Q240. Leadership: How do you migrate from RxJava to coroutines?

Freeze new Rx code, bridge with kotlinx-coroutines-rx3, convert the data layer first, then ViewModels, then cross-cutting code, and track a burndown. Watch the semantic differences: initial values and equality in `StateFlow`, `flatMap` concurrency and cancellation.

### Q241. Leadership: How do you cut build times for a large team?

Measure with build scans first, then enable the configuration and remote build caches, move from kapt to KSP, turn `api` into `implementation`, modularise hot modules and keep build logic in convention plugins. Report the gain in minutes saved per engineer per week.

### Q242. Leadership: How do you handle a bad release in production?

Halt the staged rollout, turn off the feature flag, tell stakeholders with facts and the next update time, ship a fix with a higher version code, then run a blameless postmortem with owned actions such as a new test, alert or rollout gate.

## Recap

- Lead each answer with one clear sentence, then the mechanism, then a trade-off, then pause.
- Kotlin: `val` is not immutable, `copy` is shallow, extensions are static, `inline` enables non-local returns and `reified`; K2 is the only compiler since 2.4.
- Configuration changes keep ViewModels; process death keeps only saved state and storage. Test it with `adb shell am kill`.
- `suspend` does not switch threads; never swallow `CancellationException`; never pass a `Job` to `launch`; `viewModelScope` still crashes on uncaught exceptions.
- One immutable `StateFlow` per screen with `stateIn(WhileSubscribed(5_000))`, `update {}` for changes, lifecycle-aware collection in the UI.
- Compose: read state in the latest phase, give lazy items keys, trust strong skipping, measure in release builds with Baseline Profiles.
- Android 17 (API 37), mostly once you target it: no restart for several config changes, no orientation locks on large screens, memory limits, `ACCESS_LOCAL_NETWORK`, Certificate Transparency by default.
- You cannot roll back an Android release: staged rollouts, flags, kill switches and vitals thresholds (1.09% crashes, 0.47% ANRs).
- Secrets stay on the server; Keystore and Play Integrity, not root checks or obfuscation.
- Know the numbers: 16.67 and 8.33 ms frames, 5 s input ANR, 1 MB Binder buffer, 4096-byte FCM payload, 15-minute periodic work, target API 36 on Play.
