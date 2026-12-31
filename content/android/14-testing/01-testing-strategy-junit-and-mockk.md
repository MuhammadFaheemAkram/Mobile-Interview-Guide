---
title: Testing Strategy, JUnit & MockK
summary: The Android test pyramid, local versus instrumented tests, JUnit 4 versus JUnit 5 and 6 on Android, test doubles and why fakes beat mocks, MockK from the inside, assertion libraries, testing ViewModels, naming and structure, and how to kill flaky tests.
level: core
tags: [android, kotlin, testing, junit, mockk, fakes, truth, assertk, viewmodel]
checked: 2026-12-23
---

## Overview

A parcel goes to the customer's old address, although they changed it in the app and saw "Saved". The code has a test for exactly this, and it is green:

```kotlin
val repo = mockk<AddressRepository>(relaxUnitFun = true)
val viewModel = AddressViewModel(current = Address("Mill Street 4"), repo)

viewModel.onStreetChange("Park Road 9")
viewModel.save()

coVerify { repo.save(any()) }
```

`save()` passed the address that the screen was opened with. The mock accepted it, and `any()` accepts everything. The test proves that a function was called. Nobody asked what was stored. With a small fake repository that keeps the address, the test can read it back, and it fails on the first run.

Testing questions in a senior Android interview are about this kind of **judgement**: what you test at which level, why your tests survive refactors, how you keep thousands of tests fast and trustworthy, and how you test the hard parts (ViewModels, coroutines, time, Android framework classes).

This page covers the foundation: the shape of an Android test suite, how local and instrumented tests run, JUnit 4 and JUnit 5/6 on Android, test doubles and the "fakes over mocks" approach used by Now in Android, MockK in depth, assertion libraries, testing a ViewModel, naming and structure, and flaky tests.

Neighbouring topics own the rest: *Testing Coroutines & Flow* (runTest, dispatchers, Turbine), *Robolectric & Integration Tests* (Room, WorkManager, MockWebServer, Hilt), *Compose UI Tests & Espresso*, and *Screenshot Tests & Test Infrastructure* (Paparazzi, Roborazzi, coverage, test fixtures in modular apps).

## How it works under the hood

### The Android test pyramid

The pyramid is a cost model. Lower tests are fast, deterministic and cheap to write and maintain; higher tests are slow, flakier and expensive, but prove more of the real system.

```mermaid
flowchart TD
  E2E["Large: instrumented end-to-end on devices, few"]
  UI["Medium: instrumented UI, Robolectric, integration with real Room or MockWebServer"]
  UNIT["Small: local JVM unit tests, many"]
  E2E --> UI --> UNIT
```

| Level | Where it runs | Speed | What it proves | Typical tools |
| --- | --- | --- | --- | --- |
| Local unit (small) | JVM on the build machine, `src/test` | Milliseconds per test | Logic of a class with its collaborators replaced | JUnit, MockK, fakes, Truth or AssertK, kotlinx-coroutines-test, Turbine |
| Local integration (medium) | JVM, often with Robolectric | Tens to hundreds of ms | Several real classes together, framework behaviour simulated | Robolectric, in-memory Room, MockWebServer, Compose tests on JVM |
| Instrumented (medium or large) | Device or emulator, `src/androidTest` | Seconds per test, plus install | Real framework, real rendering, real IPC | AndroidJUnitRunner, Espresso, Compose test rule, UI Automator |
| End-to-end (large) | Devices, often a device farm | Minutes | User journeys across screens and backend | UI Automator, Maestro, test accounts |

Google's testing guidance describes the same idea in terms of **test scope** (unit, integration, end-to-end) and **where it runs** (local or instrumented). The common shape for an app with good architecture: most tests are local, ViewModel and repository tests are the bulk, a smaller set of UI tests covers each screen's states, and a handful of end-to-end tests cover critical journeys such as sign-in and checkout. Exact ratios are a team decision, not a law.

The modern twist is that **Robolectric and Compose tests on the JVM blur the line**: a lot of UI behaviour that once needed a device can be tested locally. The pyramid still holds as a cost model; what moved is where some tests sit.

### How local tests run

Local tests in `src/test` compile against an `android.jar` whose method bodies are **stubs that throw** `RuntimeException("Method ... not mocked.")`. The Android framework does not exist on the JVM. Gradle runs them on the build machine's JDK through the `test<Variant>UnitTest` task, with JUnit 4 by default (JUnit 5 and 6 need the JUnit Platform, see below).

Consequences:

- Any class that touches `Log`, `Looper`, `TextUtils`, `Uri` or `Context` fails in a local test unless you keep it out of the logic (good architecture), fake it, or run under Robolectric.
- `testOptions.unitTests.isReturnDefaultValues = true` makes the stubs return `0`, `false` or `null` instead of throwing. It hides problems: `TextUtils.isEmpty("abc")` returns `false` but `Uri.parse(...)` returns `null`, so tests pass while asserting nonsense. Prefer clean boundaries.
- `isIncludeAndroidResources = true` gives Robolectric access to merged resources and the manifest.
- Each test **class** runs in a JVM fork that Gradle reuses across classes (`forkEvery` and `maxParallelForks` control this), so static state leaks between test classes unless reset.

### How instrumented tests run

Instrumented tests in `src/androidTest` are compiled into a **separate test APK**. Gradle installs the app APK and the test APK, then `adb shell am instrument` starts the **instrumentation runner** (`AndroidJUnitRunner`) inside the **app's process**. Tests therefore share the app's `Application` instance, static state, databases and files.

```mermaid
sequenceDiagram
  participant G as Gradle
  participant D as Device
  participant R as AndroidJUnitRunner
  participant A as App process
  G->>D: install app APK and test APK
  G->>D: am instrument with runner arguments
  D->>A: start app process with instrumentation
  A->>R: runner loads test classes
  R->>A: run each test in the same process
  R-->>G: results streamed back
```

Two settings matter at scale:

- **Android Test Orchestrator** runs each test in its own instrumentation invocation, so a crash in one test does not abort the run, and with `clearPackageData` each test starts with clean app data. The cost is time per test.
- **Sharding** splits tests across devices (`numShards` and `shardIndex` runner arguments, or Gradle Managed Devices and device farms). The integration tests topic covers this.

### JUnit 4, JUnit 5 and JUnit 6 on Android

**JUnit 4** is what Android supports out of the box, locally and on devices. Its model:

- A **runner** (`@RunWith`) controls how a class runs: `AndroidJUnit4`, `RobolectricTestRunner`, `Parameterized`.
- A **new instance of the test class per test method**, so instance fields are fresh for every test. This is why `private val repo = FakeRepository()` as a field is safe.
- `@Before`, `@After`, `@BeforeClass`, `@AfterClass`, and **rules** (`TestRule`, typically subclasses of `TestWatcher` or `ExternalResource`) that wrap each test: `InstantTaskExecutorRule`, `ActivityScenarioRule`, `createComposeRule()`, `HiltAndroidRule`, a `MainDispatcherRule`.
- `@get:Rule` in Kotlin, because JUnit needs the annotation on the getter of a public property.

**JUnit 5 (Jupiter)** replaced runners and rules with **extensions**, and added `@Nested` classes, `@DisplayName`, first-class `@ParameterizedTest`, `@TestFactory` dynamic tests, tags and a cleaner lifecycle (`@TestInstance(PER_CLASS)` when you want one instance). **JUnit 6** (released in 2025) continues Jupiter with a unified version number and requires Java 17.

Android does not support JUnit 5 or 6 natively. The community plugin from mannodermaus (now published as `de.mannodermaus.android-junit`, historically `android-junit5`) wires them into the Android Gradle tasks. For instrumented tests it requires API 26+ for JUnit 5 and API 35+ for JUnit 6 on the device, and can skip tests on older devices instead of failing.

| Concern | JUnit 4 | JUnit 5 / 6 |
| --- | --- | --- |
| Android support | Built in, local and instrumented | Via plugin; instrumented needs API 26+ (JUnit 6: API 35+) |
| Extension model | Runners (one per class) and rules | Extensions, composable |
| Parameterised tests | `Parameterized` runner, clunky | `@ParameterizedTest` with sources |
| Grouping | Separate classes | `@Nested` inner classes |
| Ecosystem | Robolectric, Compose, Espresso, Hilt rules are JUnit 4 | Run those through the Vintage engine |

The pragmatic 2026 answer: many teams use **JUnit 5 or 6 for pure JVM modules and plain unit tests**, and **JUnit 4 wherever Android test libraries need rules** (Robolectric, Compose, Hilt, Espresso), with the Vintage engine letting both run in one module. Teams that want one model everywhere stay on JUnit 4. Neither choice is wrong; mixing them without a rule for which goes where is.

### Test doubles: a precise vocabulary

| Double | What it is | Example |
| --- | --- | --- |
| Dummy | Passed but never used | An unused `Context` parameter |
| Stub | Returns canned answers, no logic | `every { api.user(any()) } returns dto` |
| Fake | A working, simplified implementation | In-memory `FakeUserRepository` backed by a `MutableStateFlow` |
| Mock | Pre-programmed with expectations, verifies calls | `verify { analytics.track(event) }` |
| Spy | Wraps a real object, records calls, can override some | `spyk(realFormatter)` |

### Fakes over mocks

The Now in Android sample makes a deliberate choice: **no mocking library**. Data layer interfaces get **test implementations** (`TestUserDataRepository`, `TestNewsRepository`) that hold state in memory and expose extra functions for the test to drive them (`sendNewsResources(...)`). Tests assert on **outputs** (UI state), not on which methods were called.

Why this scales better than mocks:

1. **Refactor resistance.** A mock-based test encodes *how* the subject talks to its collaborators. Rename a method, batch two calls into one, or add caching, and dozens of tests fail although behaviour did not change. A fake-based test only fails when behaviour changes.
2. **Realistic behaviour.** A fake repository that stores what you saved and emits it from its flow behaves like the real thing. A stub that returns a fixed list for `observe()` regardless of `save()` lets bugs through.
3. **Reuse.** One fake per interface, written once (often in a `:core:testing` module), serves hundreds of tests. Mock setup is copy-pasted into every test.
4. **Readability.** `repo.setUsers(listOf(alice))` reads better than three lines of `every { ... }`.

Mocks still have a place:

- **Verifying outgoing interactions that are the behaviour**: analytics events sent, a notification posted, a callback invoked exactly once. A fake recording calls (a list of events) works too, but a mock is fine.
- **Third-party types you cannot implement** easily: final classes from SDKs, huge interfaces.
- **Forcing rare failures** in one place: a specific exception on the third call.

A useful rule: **fake what you own, mock or wrap what you do not**, and never mock data classes or value types (construct them).

```mermaid
flowchart LR
  VM["ViewModel under test"] -->|"depends on interface"| RI["UserRepository"]
  RI -.->|"production"| R["OfflineFirstUserRepository"]
  RI -.->|"tests"| F["FakeUserRepository in core testing"]
  VM -->|"outgoing event"| AN["Analytics"]
  AN -.->|"tests"| M["MockK mock or recording fake"]
```

### MockK under the hood

Kotlin classes are **final by default**, which is why Mockito needed `mockito-inline` for years. MockK was designed for Kotlin:

- On the JVM it uses a **Java agent with ByteBuddy inline instrumentation**: it rewrites the bytecode of the real class at load time (retransformation) so its methods check "is this instance a mock, and is there a recorded answer?". That is how it mocks final classes, `object` singletons, top-level and extension functions (`mockkStatic`), and constructors (`mockkConstructor`).
- On Android devices (`mockk-android`), the same features rely on ART's JVMTI support and need **API 28 or later**. On older devices you can only mock open classes and interfaces.
- `every { ... }` runs the block in **recording mode**: calls on mocks inside it do not execute; MockK records the call signature and the **matchers** (`any()`, `eq`, `match {}`, `capture(slot)`). The `returns`, `throws` or `answers` that follows attaches the answer to that signature.
- Mocks are **strict by default**: calling something you did not stub throws `MockKException`. `mockk(relaxed = true)` returns default values (`0`, `false`, empty strings, nested relaxed mocks), and `relaxUnitFun = true` relaxes only functions returning `Unit`.
- Suspend functions need `coEvery`, `coVerify` and `coAnswers`, because a suspend call needs a continuation and the recording block must be a suspend lambda.

The instrumentation has a cost: the first `mockkStatic` or `mockkObject` of a class retransforms it, which is slow, and because the class is changed globally, **static and object mocks leak between tests** unless you `unmockkStatic`, `unmockkObject` or `unmockkAll()` in teardown.

### Assertion libraries

| Library | Style | Strengths | Notes |
| --- | --- | --- | --- |
| JUnit / `kotlin.test` | `assertEquals(expected, actual)` | No dependency | Weak failure messages for collections |
| Truth (Google) | `assertThat(x).isEqualTo(y)` | Fluent, good messages, used across AndroidX | Java-first, needs `.inOrder()` for ordered checks |
| AssertK | `assertThat(x).isEqualTo(y)` | Kotlin-first, multiplatform, `assertFailure {}`, `prop()` | Same naming as Truth, different import |
| Kotest assertions | `x shouldBe y` | Very rich matchers, multiplatform | Can be used without the Kotest runner |

The choice matters much less than consistency. Teams with KMP modules tend to pick AssertK or Kotest; Android-only teams often use Truth because AndroidX test libraries use it.

### What a good unit test looks like

- **One behaviour per test**, named after the behaviour: `` `emits error state when refresh fails` ``.
- **Arrange, act, assert** (or given, when, then) as visible blocks.
- **Real objects wherever cheap**: real use cases, real mappers, real `SavedStateHandle`, fakes at the I/O boundary.
- **No logic in tests**: no loops or conditionals that could hide a bug in the test itself. Use parameterised tests for tables of cases.
- **Deterministic**: no real time, no real network, no `Thread.sleep`, no order dependence, no shared mutable static state.

Backtick names with spaces work in local JVM tests. In **instrumented** tests they fail to dex when `minSdk` is below 30, because spaces in method names need DEX format 040. Use `snake_case` or camelCase in `androidTest`.

### Flaky tests

A flaky test passes and fails on the same code. It is worse than no test, because people learn to rerun and ignore red builds. Common causes on Android:

| Cause | Example | Fix |
| --- | --- | --- |
| Real time | `delay(500)` in code, test waits with `Thread.sleep(600)` | Virtual time with `runTest`, inject a `Clock` |
| Real dispatchers | `withContext(Dispatchers.IO)` in a ViewModel under test | Inject dispatchers, use test dispatchers |
| Shared state | A singleton, a static cache, `mockkObject` without unmock | Reset in `@After`, prefer instances via DI |
| Ordering assumptions | `HashMap` iteration order, parallel coroutines | Assert on sets, control ordering explicitly |
| UI timing | Animation still running, idling not registered | Disable animations, Compose synchronisation, idling resources |
| Environment | Locale, time zone, device density | Pin them in tests (`Locale.setDefault`, fixed `ZoneId`) |
| Test pollution on device | Previous test left data | Orchestrator with `clearPackageData`, in-memory databases |

Process: **detect** (CI records per-test pass rates; a test that fails then passes on retry is flagged), **quarantine** (move it to a non-blocking job with an owner and a deadline, never silently `@Ignore`), **fix the cause**, and **retry only as a temporary measure**: Gradle's `org.gradle.test-retry` plugin for JVM tests, device farm retries for instrumented tests. Retries hide real races in production code too.

## Code examples

### Dependencies with a version catalog

```toml
[versions]
junit4 = "4.13.2"
mockk = "1.14.5"
truth = "1.4.4"
assertk = "0.28.1"
coroutines = "1.11.0"
turbine = "1.2.1"

[libraries]
junit4 = { module = "junit:junit", version.ref = "junit4" }
mockk = { module = "io.mockk:mockk", version.ref = "mockk" }
mockk-android = { module = "io.mockk:mockk-android", version.ref = "mockk" }
truth = { module = "com.google.truth:truth", version.ref = "truth" }
assertk = { module = "com.willowtreeapps.assertk:assertk", version.ref = "assertk" }
kotlinx-coroutines-test = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-test", version.ref = "coroutines" }
turbine = { module = "app.cash.turbine:turbine", version.ref = "turbine" }
```

```kotlin
// feature/profile/build.gradle.kts (excerpt)
dependencies {
    testImplementation(libs.junit4)
    testImplementation(libs.mockk)
    testImplementation(libs.truth)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.turbine)
    testImplementation(project(":core:testing"))     // shared fakes and rules

    androidTestImplementation(libs.mockk.android)
}

android {
    testOptions {
        unitTests.isIncludeAndroidResources = true     // only if Robolectric is used
        // unitTests.isReturnDefaultValues = true      // avoid: hides framework calls
    }
}
```

Version numbers here are examples; pin whatever your catalog resolves and update them together.

### A fake repository in the Now in Android style

```kotlin
// core/data: the interface the ViewModel depends on
interface UserRepository {
    val user: Flow<User?>
    suspend fun updateDisplayName(name: String): Result<Unit>
}

// core/testing: a reusable test double
class FakeUserRepository : UserRepository {
    private val _user = MutableStateFlow<User?>(null)
    override val user: Flow<User?> = _user

    // Test controls, not part of the interface
    var failNextUpdate: Throwable? = null
    val updatedNames = mutableListOf<String>()

    fun setUser(user: User?) { _user.value = user }

    override suspend fun updateDisplayName(name: String): Result<Unit> {
        failNextUpdate?.let { error ->
            failNextUpdate = null
            return Result.failure(error)
        }
        updatedNames += name
        _user.update { it?.copy(displayName = name) }  // behaves like real storage
        return Result.success(Unit)
    }
}
```

The fake keeps the contract (saving updates the stream), exposes controls for failure, and records calls in a plain list when a test needs to check them.

### Testing a ViewModel with fakes

```kotlin
class ProfileViewModel(
    private val users: UserRepository,
    private val savedState: SavedStateHandle,
) : ViewModel() {

    val uiState: StateFlow<ProfileUiState> = users.user
        .map { user ->
            if (user == null) ProfileUiState.SignedOut
            else ProfileUiState.Ready(user.displayName, saving = false, error = null)
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ProfileUiState.Loading)

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error

    fun rename(name: String) {
        if (name.isBlank()) { _error.value = "Name cannot be empty"; return }
        viewModelScope.launch {
            users.updateDisplayName(name.trim())
                .onFailure { _error.value = "Could not save, try again" }
        }
    }
}
```

```kotlin
class ProfileViewModelTest {

    // Replaces Dispatchers.Main for viewModelScope; see Testing Coroutines & Flow.
    @get:Rule val mainDispatcherRule = MainDispatcherRule()

    private val users = FakeUserRepository()
    private val viewModel = ProfileViewModel(users, SavedStateHandle())

    @Test
    fun `shows ready state for signed in user`() = runTest {
        users.setUser(User(id = "1", displayName = "Sam"))

        viewModel.uiState.test {
            assertThat(awaitItem()).isEqualTo(
                ProfileUiState.Ready("Sam", saving = false, error = null)
            )
        }
    }

    @Test
    fun `rename trims and saves the new name`() = runTest {
        users.setUser(User(id = "1", displayName = "Sam"))

        viewModel.rename("  Alex  ")

        assertThat(users.updatedNames).containsExactly("Alex")
    }

    @Test
    fun `blank name shows validation error and saves nothing`() = runTest {
        viewModel.rename("   ")

        assertThat(viewModel.error.value).isEqualTo("Name cannot be empty")
        assertThat(users.updatedNames).isEmpty()
    }

    @Test
    fun `failed save shows retry message`() = runTest {
        users.setUser(User(id = "1", displayName = "Sam"))
        users.failNextUpdate = IOException("offline")

        viewModel.rename("Alex")

        assertThat(viewModel.error.value).isEqualTo("Could not save, try again")
    }
}
```

Note what is real: the ViewModel, `SavedStateHandle` (constructible directly), the mapping logic. Only the I/O boundary is a fake. The tests read as specifications and survive a refactor of how the repository is called.

### MockK essentials

```kotlin
class CheckoutUseCaseTest {

    private val payments = mockk<PaymentGateway>()                 // strict
    private val analytics = mockk<Analytics>(relaxUnitFun = true)  // Unit functions do nothing
    private val clock = mockk<Clock>()

    private val useCase = CheckoutUseCase(payments, analytics, clock)

    @After fun tearDown() = unmockkAll()

    @Test
    fun `successful payment tracks one purchase event with the amount`() = runTest {
        every { clock.instant() } returns Instant.parse("2026-12-01T10:00:00Z")
        coEvery { payments.charge(any(), any()) } returns PaymentResult.Success("tx-1")

        val event = slot<AnalyticsEvent>()
        every { analytics.track(capture(event)) } just Runs

        useCase.checkout(cartId = "c1", amountMinor = 1_999)

        coVerify(exactly = 1) { payments.charge("c1", 1_999) }
        assertThat(event.captured.name).isEqualTo("purchase")
        assertThat(event.captured.params["amount_minor"]).isEqualTo(1_999L)
    }

    @Test
    fun `declined payment is not retried and is reported`() = runTest {
        every { clock.instant() } returns Instant.EPOCH
        coEvery { payments.charge(any(), any()) } returns PaymentResult.Declined("insufficient_funds")

        val result = useCase.checkout("c1", 1_999)

        assertThat(result).isEqualTo(CheckoutResult.Declined)
        coVerify(exactly = 1) { payments.charge(any(), any()) }
        verify { analytics.track(match { it.name == "payment_declined" }) }
        confirmVerified(payments)        // no other calls on payments
    }

    @Test
    fun `transient failure is retried once, then succeeds`() = runTest {
        every { clock.instant() } returns Instant.EPOCH
        // The cart id doubles as the idempotency key. After a timeout the first charge may have
        // gone through, so both attempts must send the same key or the user could pay twice.
        coEvery { payments.charge(any(), any()) } throws IOException("timeout") andThen PaymentResult.Success("tx-2")

        val result = useCase.checkout("c1", 500)

        assertThat(result).isEqualTo(CheckoutResult.Paid("tx-2"))
        coVerify(exactly = 2) { payments.charge("c1", 500) }
    }
}
```

Points to notice: `coEvery` and `coVerify` for suspend functions, `slot` to capture an argument and assert on it with normal assertions, `match {}` for a predicate matcher, `andThen` for consecutive answers, `confirmVerified` to fail on unexpected extra calls, and `unmockkAll()` in teardown.

### Spies, objects, statics and constructors

```kotlin
class AdvancedMockKExamples {

    @Test
    fun `spy keeps real behaviour except what is overridden`() {
        val formatter = spyk(PriceFormatter(Locale.UK))
        every { formatter.currencySymbol() } returns "GBP "

        assertThat(formatter.format(1_999)).isEqualTo("GBP 19.99")  // real format, fake symbol
        verify { formatter.currencySymbol() }
    }

    @Test
    fun `object singleton can be mocked, but prefer injecting it`() {
        mockkObject(FeatureFlags)
        every { FeatureFlags.isEnabled("new_checkout") } returns true
        try {
            assertThat(CheckoutRouter().route()).isEqualTo(Route.NewCheckout)
        } finally {
            unmockkObject(FeatureFlags)   // the class is changed globally until undone
        }
    }

    @Test
    fun `top level and extension functions need mockkStatic on the file class`() {
        mockkStatic("com.example.util.StringExtKt")
        every { "abc".slugify() } returns "fixed"
        try {
            assertThat("abc".slugify()).isEqualTo("fixed")
        } finally {
            unmockkStatic("com.example.util.StringExtKt")
        }
    }

    @Test
    fun `constructor mocking intercepts objects created inside the subject`() {
        mockkConstructor(OkHttpClient.Builder::class)
        // Every Builder constructed while this is active is a mock-backed instance.
        // Needing this is a design smell: inject the client instead.
        unmockkConstructor(OkHttpClient.Builder::class)
    }
}
```

`mockkObject`, `mockkStatic` and `mockkConstructor` exist for legacy code you cannot change yet. In new code each of them is a sign that a dependency should be injected.

### Annotations instead of manual construction

```kotlin
class OrderSyncTest {

    @MockK lateinit var api: OrderApi
    @RelaxedMockK lateinit var logger: Logger
    @InjectMockKs lateinit var sync: OrderSync          // constructor injected with the mocks

    @Before fun setUp() = MockKAnnotations.init(this)

    @Test
    fun `nothing to sync makes no network call`() = runTest {
        sync.sync(pending = emptyList())
        coVerify(exactly = 0) { api.upload(any()) }
    }
}
```

`@InjectMockKs` is convenient but hides how the subject is built. Many teams prefer explicit construction, which also fails to compile when a constructor parameter is added.

### Parameterised tests in JUnit 4 and JUnit 5

```kotlin
// JUnit 4: one class per parameter table
@RunWith(Parameterized::class)
class EmailValidatorJUnit4Test(
    private val input: String,
    private val expected: Boolean,
) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0} -> {1}")
        fun cases() = listOf(
            arrayOf<Any>("sam@example.com", true),   // <Any> is required: the types are mixed
            arrayOf<Any>("sam@", false),
            arrayOf<Any>("", false),
            arrayOf<Any>("a@b.co", true),
        )
    }

    @Test fun validates() = assertEquals(expected, EmailValidator.isValid(input))
}
```

```kotlin
// JUnit 5/6 (Jupiter): the table sits next to the test
class EmailValidatorTest {

    @ParameterizedTest(name = "{0} -> {1}")
    @CsvSource(
        "sam@example.com, true",
        "sam@,            false",
        "a@b.co,          true",
    )
    fun validates(input: String, expected: Boolean) {
        assertEquals(expected, EmailValidator.isValid(input))
    }

    @Nested
    inner class `blank input` {
        @Test fun `empty string is invalid`() = assertFalse(EmailValidator.isValid(""))
        @Test fun `whitespace is invalid`() = assertFalse(EmailValidator.isValid("   "))
    }
}
```

### Assertion styles side by side

```kotlin
// Truth
import com.google.common.truth.Truth.assertThat

assertThat(items.map { it.id }).containsExactly("a", "b", "c").inOrder()
assertThat(state).isInstanceOf(UiState.Error::class.java)
val error = assertThrows(IllegalArgumentException::class.java) { Price.of(-1) }
assertThat(error).hasMessageThat().contains("negative")
```

```kotlin
// AssertK
import assertk.assertFailure
import assertk.assertThat
import assertk.assertions.*

assertThat(items.map { it.id }).containsExactly("a", "b", "c")   // ordered by default
assertThat(user).prop(User::displayName).isEqualTo("Sam")
assertFailure { Price.of(-1) }
    .isInstanceOf(IllegalArgumentException::class)
    .messageContains("negative")
```

Note the trap: Truth's `containsExactly` ignores order unless you add `.inOrder()`; AssertK's `containsExactly` checks order and `containsExactlyInAnyOrder` does not.

### A custom JUnit 4 rule

```kotlin
/** Pins locale and time zone so formatting tests behave the same on every machine. */
class LocaleAndZoneRule(
    private val locale: Locale = Locale.UK,
    private val zone: TimeZone = TimeZone.getTimeZone("UTC"),
) : TestWatcher() {
    private lateinit var oldLocale: Locale
    private lateinit var oldZone: TimeZone

    override fun starting(description: Description) {
        oldLocale = Locale.getDefault(); oldZone = TimeZone.getDefault()
        Locale.setDefault(locale); TimeZone.setDefault(zone)
    }

    override fun finished(description: Description) {
        Locale.setDefault(oldLocale); TimeZone.setDefault(oldZone)
    }
}

class ReceiptFormatterTest {
    @get:Rule val localeRule = LocaleAndZoneRule()

    @Test fun `formats totals with two decimals`() {
        assertThat(ReceiptFormatter.total(1_999)).isEqualTo("£19.99")
    }
}
```

A CI machine in a different locale is a classic source of "passes on my laptop" failures.

### Controlling time with an injected clock

```kotlin
class SessionManager(private val clock: Clock, private val ttl: Duration) {
    private var startedAt: Instant? = null
    fun start() { startedAt = clock.instant() }
    fun isExpired(): Boolean =
        startedAt?.let { Duration.between(it, clock.instant()) > ttl } ?: true
}

class MutableClock(private var now: Instant, private val zone: ZoneId = ZoneOffset.UTC) : Clock() {
    fun advanceBy(d: Duration) { now = now.plus(d) }
    override fun instant(): Instant = now
    override fun getZone(): ZoneId = zone
    override fun withZone(zone: ZoneId): Clock = MutableClock(now, zone)
}

class SessionManagerTest {
    private val clock = MutableClock(Instant.parse("2026-12-01T00:00:00Z"))
    private val sessions = SessionManager(clock, ttl = Duration.ofMinutes(30))

    @Test fun `session expires after ttl`() {
        sessions.start()
        clock.advanceBy(Duration.ofMinutes(29))
        assertThat(sessions.isExpired()).isFalse()
        clock.advanceBy(Duration.ofMinutes(2))
        assertThat(sessions.isExpired()).isTrue()
    }
}
```

Wall-clock time (`System.currentTimeMillis()`, `Instant.now()`) inside logic is untestable without sleeping. Inject `java.time.Clock` or `kotlin.time.TimeSource`. On a device, measure an age like this session's with a source built on `SystemClock.elapsedRealtime()`: the user can change the wall clock, and `TimeSource.Monotonic` stops in deep sleep. Coroutine delays are handled by virtual time in `runTest`.

## Pitfalls and interview traps

> [!TRAP]
> **"High coverage means good tests."** Coverage measures which lines ran, not whether anything was asserted. A test that calls every function and asserts nothing gives 100% coverage. Use coverage to find untested areas, and judge tests by whether they fail when behaviour breaks (mutation testing makes this concrete).

> [!TRAP]
> **"Mock everything so the unit is isolated."** Mocking every collaborator, including mappers and use cases, couples tests to implementation details and lets integration bugs through. Isolate at the I/O boundary with fakes; use real objects for pure logic.

> [!TRAP]
> **"`verify` is the assertion."** Verifying that `repository.save()` was called does not prove the screen shows the saved state. Prefer asserting on outputs (state, return values, what a fake stored). Verify interactions only when the interaction itself is the behaviour, such as an analytics event.

> [!TRAP]
> **"`isReturnDefaultValues = true` fixed my 'Method not mocked' error."** It silenced it. `Uri.parse` now returns `null` and `TextUtils.isEmpty` returns `false` for everything, so tests can pass while exercising nonsense. Move framework calls behind your own interface, or use Robolectric where you genuinely need framework behaviour.

> [!TRAP]
> **"`mockkObject(Singleton)` in one test is local to that test."** MockK changes the class itself. Without `unmockkObject` or `unmockkAll()` the mock leaks into every later test in the same JVM fork, producing order-dependent failures.

> [!TRAP]
> **"`every { repo.load() } returns x` works for my suspend function."** Suspend functions must be stubbed with `coEvery` and verified with `coVerify`. The `every` block is not a suspending lambda, so a suspend call inside it does not compile; `coEvery` records inside a suspending block and `coAnswers` lets the answer itself suspend.

> [!WARNING]
> A relaxed mock returns default values for everything, including functions whose result your code depends on. A missing stub then shows up as a wrong result deep in the logic instead of a clear `MockKException`. Prefer strict mocks, and use `relaxUnitFun = true` when you only want to ignore fire-and-forget calls.

> [!TRAP]
> **"Backtick test names work everywhere in Kotlin."** They work in local JVM tests. In instrumented tests with `minSdk` below 30, method names with spaces fail at dexing. Use plain identifiers in `androidTest`.

> [!TRAP]
> **"A flaky test is fine if CI retries it."** Retries hide flakiness that is sometimes a real race in production code, and they slow the pipeline. Track flake rates, quarantine with an owner, and fix the cause: time, dispatchers, shared state or UI synchronisation.

> [!WARNING]
> Instrumented tests share one process and its files with each other unless you use Orchestrator with `clearPackageData`. A test that leaves a logged-in user or a database row behind makes later tests pass or fail depending on order.

## Interview questions

### Q1. What is the difference between local tests and instrumented tests on Android?

Local tests live in `src/test` and run on the JVM of the build machine. The Android framework is not there: `android.jar` contains stubs that throw "Method not mocked". They are fast (milliseconds), run on every build and suit anything that does not need the framework: ViewModels, use cases, repositories with fakes, mappers.

Instrumented tests live in `src/androidTest`, are packaged into a test APK and run on a device or emulator by `AndroidJUnitRunner`, inside the app's process with the real framework. They are slower (install, device, seconds per test) and flakier, and they are needed for real rendering, real IPC, system UI, permissions and anything device-specific.

Robolectric sits between them: a JVM test with a simulated framework. The strategy is to keep logic out of framework classes so most tests can be local, and use instrumented tests for what only a device can prove.

### Q2. Describe the test pyramid for an Android app and how you would apply it.

The pyramid is a cost model: many fast, cheap, deterministic tests at the bottom; fewer slow, expensive, realistic tests at the top. On Android the bottom is local unit tests of ViewModels, use cases, repositories and mappers; the middle is integration tests (Room in memory, MockWebServer, Robolectric, Compose tests of a screen with a fake ViewModel); the top is a small set of end-to-end tests on devices for critical journeys.

How I apply it: every ViewModel has state tests for each meaningful state transition; repositories are tested against in-memory Room and MockWebServer; every screen has a few UI or screenshot tests covering its states; and five to fifteen end-to-end tests cover sign-in, purchase and other journeys where a bug costs money. The pyramid becomes a diamond or an ice cream cone when architecture puts logic in activities, which forces tests up the pyramid.

> [!SENIOR]
> A senior answer ties the pyramid to feedback time and ownership: the local suite runs pre-merge in a few minutes, instrumented tests are sharded and maybe run on merge, end-to-end tests run nightly against staging. And it says what not to test: generated code, trivial getters, third-party libraries' own behaviour.

### Q3. What is the difference between a stub, a fake, a mock and a spy?

A **stub** returns canned answers and has no behaviour: "when asked for user 1, return Alice". A **fake** is a working, simplified implementation: an in-memory repository that stores what you save and emits it. A **mock** is programmed with expectations and verifies interactions: "assert `track(purchase)` was called once". A **spy** wraps a real object, records calls and lets you override selected methods. A **dummy** is passed only to satisfy a signature.

In MockK terms, `every { } returns` makes a stub, `verify { }` uses it as a mock, `spyk` makes a spy. A fake is just a class you write.

### Q4. Why do many teams prefer fakes over mocks?

Because fakes test **behaviour** and mocks often test **implementation**. A mock-based test says "the ViewModel calls `getUser`, then `observeSettings`, then `track`". Refactor to a combined call and the test fails though nothing changed for the user. A fake-based test says "given this user, the screen shows this state", and it survives refactors.

Fakes also behave realistically (save then observe returns what was saved), are written once and shared across hundreds of tests, and make tests shorter. Now in Android uses no mocking library at all; its test repositories live in a shared testing module and expose functions to drive them.

The trade-off is the effort to write and maintain the fake, and the risk that it drifts from the real implementation. Mitigate with **contract tests**: one abstract test suite that runs against both the fake and the real implementation (in-memory Room or MockWebServer), so they cannot disagree.

### Q5. When is a mock the right tool?

When the outgoing interaction is the behaviour under test and there is no observable state to assert on: an analytics event, a crash report, a notification, a callback that must fire exactly once, a call that must *not* happen (no network call when the cache is fresh). Also for types you do not own and cannot easily implement, such as a final SDK class (although wrapping it behind your own interface is usually better), and for forcing specific failures (throw on the third call).

Even then, a recording fake (a list of events) is often more readable than `verify`, and does not need a mocking library in a KMP module.

### Q6. How does MockK mock final classes and objects?

On the JVM MockK attaches a Java agent and uses ByteBuddy's inline instrumentation. When you mock a class, it retransforms that class's bytecode so each method first checks whether the receiver is a mock with a recorded answer, and otherwise runs the original code. That works for final classes, `object` singletons, top-level and extension functions (by retransforming the generated file class with `mockkStatic`), and constructors (`mockkConstructor`).

On Android devices `mockk-android` gets the same abilities through ART's JVMTI support on API 28 and above; on older devices only interfaces and open classes can be mocked.

The trade-offs: retransformation is slow the first time, static and object mocks change the class globally so they must be undone in teardown, and needing them usually means a dependency should be injected.

### Q7. What does `every { ... }` actually do?

It runs the lambda in **recording mode**. Calls made on mocks inside it do not execute real code; MockK records the method signature and the argument matchers (`any()`, literal values treated as `eq`, `match {}`, `capture(slot)`). The infix call after it (`returns`, `returnsMany`, `throws`, `answers`, `just Runs`, `andThen`) attaches an answer to that signature. At runtime, a call on the mock is matched against recorded signatures, most recently defined first, and the answer is produced.

Because recording runs your lambda, any side effects in it (calling a real object, creating data) happen during setup, which surprises people. For suspend functions `coEvery` runs a suspending recording block, and `coAnswers` lets the answer itself suspend, for example to simulate a slow call with `delay`.

### Q8. What is the difference between a strict mock, a relaxed mock and `relaxUnitFun`?

A strict mock (the default) throws `MockKException` for any call without a stub. That is noisy but it makes missing setup obvious. A relaxed mock (`mockk(relaxed = true)`) returns defaults for everything: 0, false, empty strings, empty collections and nested relaxed mocks. `relaxUnitFun = true` relaxes only functions that return `Unit`, so fire-and-forget calls such as logging or analytics are ignored while functions with results still need stubs.

I default to strict mocks with `relaxUnitFun` for collaborators that are only notified. Fully relaxed mocks are a trap: a forgotten stub returns `0` or an empty list and the test fails far away, or worse, passes for the wrong reason.

### Q9. How do you capture and assert on arguments in MockK?

Use a `slot<T>()` for a single value or a `mutableListOf<T>()` for all values, and `capture(...)` as the matcher in `every` or `verify`. After the act step, read `slot.captured` (or the list) and assert with your normal assertion library.

```kotlin
val sent = slot<Notification>()
every { notifier.post(capture(sent)) } just Runs
useCase.remindAbout(order)
assertThat(sent.captured.title).isEqualTo("Your order ships today")
```

The alternative is `verify { notifier.post(match { it.title == "..." }) }`, which is shorter but gives a worse failure message: it reports that no matching call was found rather than showing the actual value. For complex arguments, capture and assert.

### Q10. How do you test a ViewModel?

As a plain local JVM test. Construct it directly with fakes for its repositories and a real `SavedStateHandle` (it is constructible with a map). Replace `Dispatchers.Main` with a test dispatcher through a rule, because `viewModelScope` uses `Dispatchers.Main.immediate`. Drive it through its public API (functions for user actions), and assert on its exposed `StateFlow`: the latest `value`, or the sequence of states with Turbine.

Things that make it easy: no Android types in the ViewModel beyond `SavedStateHandle`, injected dispatchers or a scope for any non-main work, one UI state object rather than many separate flows, and fakes with controls for loading, success and failure. A process-death test uses `ViewModelScenario` from `lifecycle-viewmodel-testing` to recreate it from saved state. The coroutine details (`runTest`, `MainDispatcherRule`, why `stateIn(WhileSubscribed)` needs a subscriber) are in *Testing Coroutines & Flow*.

### Q11. JUnit 4 or JUnit 5 on Android in 2026?

JUnit 4 is supported natively by the Android Gradle plugin for both local and instrumented tests, and the Android test ecosystem (Robolectric, Compose rule, Espresso, Hilt, ActivityScenario) is built on JUnit 4 rules and runners. JUnit 5 and JUnit 6 (Jupiter) bring a better model: composable extensions, `@Nested`, parameterised tests and display names. Android supports them only through the community `android-junit` Gradle plugin; instrumented use needs API 26+ for JUnit 5 and API 35+ for JUnit 6, which requires Java 17.

My choice: Jupiter for pure Kotlin and JVM modules (domain, data logic), JUnit 4 for anything with Android test rules, with the Vintage engine so a module can run both. If the team prefers one model, JUnit 4 everywhere is a perfectly good choice. What matters is a written convention.

### Q12. How do you structure and name tests?

One behaviour per test, named after that behaviour in plain language: `` `refresh failure keeps cached items and shows error` ``. Arrange, act, assert as visible blocks separated by blank lines. Subject construction in one place (a field or a small factory function with defaults), test data through builders or factory functions with sensible defaults so each test only states what matters to it.

Organisation follows production: `ProfileViewModelTest` beside `ProfileViewModel`, shared fakes and rules in a testing module. In JUnit 5 `@Nested` groups tests by scenario. Backtick names are fine in local tests; instrumented tests need plain identifiers when `minSdk` is below 30.

### Q13. What makes a test flaky on Android, and how do you deal with flakiness at team scale?

Typical causes: real time (sleeps, real `delay`), real dispatchers escaping the test scheduler, shared static state and singletons (including MockK object mocks not undone), test order dependence, unordered collections asserted in order, locale and time zone differences, and on devices animations, missing idling and data left by previous tests.

At team scale: CI records per-test results and flags tests that fail then pass on retry; flaky tests go to quarantine (a non-blocking job) with an owner and a deadline rather than `@Ignore`; the fix is the cause, not a longer sleep. Retries (Gradle test-retry for JVM, device farm retries for instrumented) are a temporary measure with a dashboard, because they also hide real races.

> [!SENIOR]
> Lift it to a policy: a flake budget (for example, the main branch must stay above a pass rate target), weekly review of the top flaky tests, deterministic test infrastructure (injected clocks and dispatchers, disabled animations, Orchestrator with cleared data), and treating a flaky test in a critical area as a possible production race until proven otherwise.

### Q14. How do you test code that depends on the current time?

Inject time. For wall-clock logic ("posted 5 minutes ago", daily limits) depend on `java.time.Clock` or `kotlin.time.Clock` and `TimeSource`, and pass a fixed or mutable clock in tests. For elapsed time such as a session timeout, inject a source built on `SystemClock.elapsedRealtime()`, which a changed device clock does not affect. For coroutine delays and timeouts (`delay`, `withTimeout`, `debounce`), use `runTest`, whose virtual time skips delays and lets you advance time deterministically.

Never call `System.currentTimeMillis()` or `Instant.now()` directly inside logic you want to test, and never sleep in tests. Also pin the time zone, because date boundaries ("today") depend on it.

### Q15. How do you keep test doubles from drifting away from the real implementation?

Contract tests. Write an abstract test class that defines the expected behaviour of the interface (save then observe returns the saved value, delete removes it, errors map to a defined type), with an abstract factory method. Subclass it twice: once with the fake, once with the real implementation backed by in-memory Room, a temporary DataStore file or MockWebServer. If the fake drifts, its contract test fails.

Also keep fakes in one shared module owned like production code, reviewed with the interface, and keep them simple: a fake that reimplements complex logic is a second production implementation to maintain.

### Q16. Your team's unit suite takes 20 minutes. How do you make it faster?

First measure: Gradle build scans show which modules and test classes are slowest. Common culprits: Robolectric tests that do not need the framework (each Robolectric class pays startup cost), heavy MockK static and constructor mocking (retransformation), real delays and timeouts instead of virtual time, and one giant `:app` module so every change reruns everything.

Fixes: move logic out of framework-dependent classes so tests drop Robolectric; replace static mocks with injection; use `runTest` virtual time; modularise so Gradle only runs tests of changed modules and their dependents, with build cache and configuration cache enabled; run test tasks in parallel (`maxParallelForks` sized to CPU cores) and let CI shard modules across machines. Then put a budget on it so it does not creep back.

### Q17. What would you not unit test?

Code with no logic of its own: generated code (Room DAOs' implementation, Hilt components, serialization adapters), data classes and trivial getters, third-party libraries' own behaviour (that Retrofit parses JSON), and pure wiring (a DI module). Those are covered better by a few integration tests that exercise them for real.

Also UI layout details that change weekly are better covered by screenshot tests than by assertions on padding. The goal is confidence per minute of maintenance, not coverage per file.

### Q18. You inherit a module with 600 mock-heavy tests that break on every refactor. What is your plan?

Do not rewrite them all at once. First, stop the bleeding: agree a convention for new tests (fakes for repositories and data sources, real objects for pure logic, mocks only for outgoing interactions), and create the shared fakes in a testing module with contract tests.

Then migrate opportunistically: when a refactor breaks a group of mock tests, rewrite that group against fakes instead of fixing the mock setup. Track the count of `mockk`, `every` and `verify` usages per module as a simple metric. Delete tests that only restate the implementation (verify that A calls B) and add behaviour tests that cover the same risk.

> [!SENIOR]
> Explain the cost argument to the team and to management: mock-heavy tests have a high maintenance cost and low bug-finding value, so the migration pays for itself in refactor speed. Pair on the first few migrations, add a lint or review checklist item, and measure the outcome (fewer test changes per production change).

## Problem solving

### Problem 1: Rewrite a brittle mock-based test

This test breaks whenever the repository changes how it loads data. Rewrite it so it tests behaviour.

```kotlin
@Test
fun loadsArticles() = runTest {
    val api = mockk<ArticleApi>()
    val dao = mockk<ArticleDao>(relaxed = true)
    coEvery { api.fetch() } returns listOf(ArticleDto("1", "Title"))
    every { dao.observeAll() } returns flowOf(listOf(ArticleEntity("1", "Title")))

    val repo = OfflineFirstArticleRepository(api, dao)
    repo.refresh()

    coVerify { api.fetch() }
    coVerify { dao.upsert(listOf(ArticleEntity("1", "Title"))) }
    verify { dao.observeAll() }
}
```

#### Solution

The test verifies the sequence of calls, not the outcome. The stubbed `observeAll()` returns a fixed list that has nothing to do with what was upserted, so the test never proves that a refreshed article comes back out of the repository. Harmless refactors (batching the write, wrapping it in a transaction, reading the DAO lazily) break it, and the relaxed DAO hides any other call, such as one that wipes the table.

A behaviour test uses a fake API and a working store (a fake DAO or in-memory Room) and asserts on what the repository exposes:

```kotlin
class FakeArticleApi : ArticleApi {
    var articles = listOf<ArticleDto>()
    var failWith: Throwable? = null
    override suspend fun fetch(): List<ArticleDto> {
        failWith?.let { throw it }
        return articles
    }
}

class FakeArticleDao : ArticleDao {
    private val rows = MutableStateFlow<Map<String, ArticleEntity>>(emptyMap())
    override fun observeAll(): Flow<List<ArticleEntity>> = rows.map { it.values.sortedBy(ArticleEntity::id) }
    override suspend fun upsert(items: List<ArticleEntity>) {
        rows.update { current -> current + items.associateBy(ArticleEntity::id) }
    }
}

class OfflineFirstArticleRepositoryTest {
    private val api = FakeArticleApi()
    private val dao = FakeArticleDao()
    private val repo = OfflineFirstArticleRepository(api, dao)

    @Test
    fun `refresh stores fetched articles and exposes them`() = runTest {
        api.articles = listOf(ArticleDto("1", "Title"))

        repo.refresh()

        assertThat(repo.articles.first()).containsExactly(Article("1", "Title"))
    }

    @Test
    fun `failed refresh keeps previously stored articles`() = runTest {
        api.articles = listOf(ArticleDto("1", "Old"))
        repo.refresh()
        api.failWith = IOException("offline")

        val result = runCatching { repo.refresh() }

        assertThat(result.isFailure).isTrue()
        assertThat(repo.articles.first()).containsExactly(Article("1", "Old"))
    }
}
```

Now the tests describe what users rely on (fetched data appears; a failure does not wipe the cache) and survive changes such as batching writes or adding a transaction. For even more confidence, run the same tests with in-memory Room instead of `FakeArticleDao` (see the integration tests topic).

### Problem 2: Find the flakiness

This test passes locally and fails about one run in ten on CI. Find all the causes.

```kotlin
class SearchViewModelTest {
    private val repo = mockk<SearchRepository>()

    @Test
    fun showsResults() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        mockkObject(Analytics)
        every { Analytics.log(any()) } just Runs
        coEvery { repo.search("cat") } returns listOf(Result("1"), Result("2"))

        val vm = SearchViewModel(repo)     // query flow: debounce(300), search, flowOn(Dispatchers.IO)
        vm.onQuery("cat")
        Thread.sleep(500)                  // wait for debounce(300) and IO

        assertEquals(setOf("1", "2"), vm.state.value.results.map { it.id }.toSet())
        assertEquals("Found 2 results at ${SimpleDateFormat("HH:mm").format(Date())}", vm.state.value.label)
    }
}
```

#### Solution

Six problems:

1. **`Thread.sleep(500)` races real time.** Because of `flowOn(Dispatchers.IO)`, the debounce and the search run on real IO threads with real delays, so the test passes only if 300 ms of debounce plus the search finish within 500 ms of wall-clock time. On a loaded CI machine they sometimes do not.
2. **`Dispatchers.IO` hard-coded in the ViewModel** is why virtual time cannot help: work on a real dispatcher escapes the test scheduler. Inject the dispatcher and pass a test dispatcher that shares the test's scheduler.
3. **`Dispatchers.setMain` without `resetMain`**: the test dispatcher leaks into later tests.
4. **`mockkObject(Analytics)` without `unmockkObject`**: the global mock leaks into later test classes in the same fork, so other tests depend on order.
5. **The label assertion uses the current time**: if the minute changes between the ViewModel computing the label and the assertion (more likely on a slow CI machine), it fails. Inject a clock. The locale and time zone of the CI machine also affect the format.
6. Not flakiness but fragility: a global `Analytics` object should be an injected interface.

Fixed:

```kotlin
class SearchViewModelTest {
    @get:Rule val mainDispatcherRule = MainDispatcherRule()          // sets and resets Main

    private val repo = FakeSearchRepository().apply {
        results["cat"] = listOf(Result("1"), Result("2"))
    }
    private val analytics = RecordingAnalytics()
    private val clock = Clock.fixed(Instant.parse("2026-12-01T09:15:00Z"), ZoneOffset.UTC)

    @Test
    fun `query shows results after debounce`() = runTest {
        val vm = SearchViewModel(
            repo = repo,
            analytics = analytics,
            clock = clock,
            ioDispatcher = StandardTestDispatcher(testScheduler),   // same scheduler as the test
        )

        vm.onQuery("cat")
        advanceUntilIdle()                                           // virtual time: debounce and IO run

        assertThat(vm.state.value.results.map { it.id }).containsExactly("1", "2")
        assertThat(vm.state.value.label).isEqualTo("Found 2 results at 09:15")
        assertThat(analytics.events).contains("search")
    }
}
```

It now runs in milliseconds and gives the same result on every machine.

### Problem 3: Plan the tests for a feature

You are adding "apply a promo code" to checkout: the user types a code, the app validates format locally, calls the server, shows the discounted total or an error, and records analytics. Which tests do you write at which level?

#### Solution

| Level | Test | Why here |
| --- | --- | --- |
| Local unit | `PromoCodeValidator`: format rules, table-driven (parameterised) | Pure logic, many cases, milliseconds |
| Local unit | `ApplyPromoUseCase`: maps server responses (valid, expired, not eligible, network error) to domain results | Business rules, fake API |
| Local unit | `CheckoutViewModel`: states (idle, applying, applied with new total, error per reason), double-tap does not send two requests, code is trimmed | Main logic of the screen, fakes plus test dispatcher |
| Local unit | Analytics: "promo_applied" with the code type, never the raw code | Outgoing interaction is the behaviour, recording fake or mock |
| Integration | Repository against MockWebServer: request body, error JSON parsing, timeouts | Real serialisation and HTTP behaviour |
| UI (JVM Compose or instrumented) | Screen with a fake ViewModel state: error text shown, button disabled while applying, accessibility labels | Rendering and interaction, no network |
| Screenshot | Applied and error states in light, dark and large font | Visual regressions |
| End-to-end | None new, unless promo codes are revenue-critical; then one journey on staging with a test code | Expensive, keep the few that matter |

Notes that lift the answer: money is in minor units (integers), so totals are asserted exactly; the server is the source of truth for eligibility, so client tests do not duplicate server rules beyond format; and the double-tap and process-death cases (the code survives in `SavedStateHandle`) are where real bugs hide, so they get explicit tests.

## Recap

- The pyramid is a cost model: most tests local and fast, fewer integration and UI tests, a handful of end-to-end journeys. Good architecture is what lets tests sit low.
- Local tests run on the JVM against a stub `android.jar`; instrumented tests run in the app process on a device. Avoid `isReturnDefaultValues`; isolate framework calls instead.
- JUnit 4 is native on Android and powers the Android test rules; JUnit 5 and 6 need the `android-junit` plugin (instrumented: API 26+ and API 35+). Pick a convention per module type.
- Fakes over mocks: fakes test behaviour and survive refactors; keep them in a shared testing module and guard them with contract tests.
- Use mocks for outgoing interactions that are the behaviour, for types you do not own, and for forcing rare failures.
- MockK instruments bytecode to mock finals, objects, statics and constructors; it is strict by default; use `coEvery` and `coVerify` for suspend functions; undo static and object mocks in teardown.
- Assert on outputs with a consistent library (Truth, AssertK or Kotest); know that Truth's `containsExactly` ignores order without `.inOrder()`.
- ViewModels are tested on the JVM with fakes, a real `SavedStateHandle`, a test Main dispatcher and assertions on exposed state.
- Flakiness comes from time, dispatchers, shared state, ordering and environment; detect, quarantine with an owner, fix the cause, and use retries only as a stopgap.
