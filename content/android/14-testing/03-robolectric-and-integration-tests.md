---
title: Robolectric & Integration Tests
summary: How Robolectric runs the real Android framework on the JVM, when to choose it over device tests, and how to write integration tests for Room, networking, WorkManager and Hilt, then run device tests at scale with Gradle Managed Devices and sharding.
level: advanced
tags: [android, kotlin, testing, robolectric, room, mockwebserver, workmanager, hilt, gradle-managed-devices]
checked: 2026-12-23
---

## Overview

Plain JVM unit tests cannot touch `Context`, resources, `Looper`, SQLite or the notification manager: the `android.jar` you compile against is a stub whose methods throw. That leaves two ways to test code that needs the framework:

- **Instrumented tests** in `src/androidTest`, packaged as a second APK and run on an emulator or device by `AndroidJUnitRunner`. Real framework, real ART, slow and needs a device.
- **Robolectric** tests in `src/test`, which run the real Android framework code on the JVM, with "shadows" replacing the parts that would call into native code or system services. Fast enough for every pull request, no device needed, but not a real device.

Integration tests sit between unit tests and end-to-end UI tests. They wire several real pieces together across a seam: a DAO against a real SQLite database, a Retrofit API against a real HTTP server on localhost, a worker against a test WorkManager, a feature against the real Hilt graph with one or two bindings swapped.

Interviewers ask about this because it separates people who have only written ViewModel tests from people who have built a test suite that catches real regressions. Expect questions such as "how does Robolectric actually work", "when would you not trust a Robolectric result", "how do you test a Room migration", "why MockWebServer instead of mocking the Retrofit interface", "how do you replace a Hilt module in a test", and "how do you run 2,000 instrumented tests in CI without waiting an hour".

This page owns Robolectric, the integration seams and device-test infrastructure. Test strategy, MockK and fakes are in Testing Strategy, JUnit & MockK; `runTest` and Turbine are in Testing Coroutines & Flow; Compose and Espresso APIs are in Compose UI Tests & Espresso.

## How it works under the hood

### Three places a test can run

| | Local JVM test | Robolectric test | Instrumented test |
| --- | --- | --- | --- |
| Source set | `src/test` | `src/test` | `src/androidTest` |
| Runs on | Host JVM | Host JVM, framework loaded in a sandbox | Emulator or device, ART |
| Android APIs | Stub `android.jar` (throws, or returns defaults with `unitTests.isReturnDefaultValues`) | Real AOSP Java code plus shadows | Real everything |
| Typical speed | Milliseconds per test | First test in a sandbox takes seconds, then tens of milliseconds | Hundreds of milliseconds to seconds per test, plus install |
| Fidelity | Your code only | High for framework Java code, lower for native, graphics, OEM behaviour | Highest |
| Good for | ViewModels, use cases, mappers, pure Kotlin | Resources, `Context`, intents, Room, WorkManager, Compose UI logic, screenshots | Real rendering, WebView, camera, permissions UI, performance, OEM quirks |

The same test code can often run in both places. `@RunWith(AndroidJUnit4::class)` from `androidx.test.ext:junit` delegates to Robolectric when the test is in `src/test` and to `AndroidJUnit4ClassRunner` when it is in `src/androidTest`. AndroidX Test APIs (`ApplicationProvider`, `ActivityScenario`, Espresso, the Compose test rule) work in both. That is why many teams keep a `sharedTest` folder, or simply write Robolectric-friendly tests and promote a few to the device.

### How Robolectric runs the framework

Robolectric does not reimplement Android. It downloads `android-all` jars, which are the real framework classes built from AOSP for each API level, and loads them in a custom class loader (the **sandbox**). While loading, it rewrites the bytecode:

1. Every method of a framework class is instrumented so a call first asks "is there a shadow for this?".
2. If a shadow class annotated `@Implements(SomeFrameworkClass::class)` has an `@Implementation` method with that signature, the shadow runs.
3. Otherwise the real AOSP code runs.
4. `native` methods are replaced: either by a shadow, by Robolectric's native runtime (for SQLite, graphics and resources in recent versions), or by a no-op default.

```mermaid
flowchart TD
  T["Your test in src/test"] --> R["RobolectricTestRunner"]
  R --> S["Sandbox for SDK level N"]
  S --> L["Instrumenting class loader"]
  L --> A["android-all jar: real AOSP Java code"]
  L --> SH["Shadows: ShadowLooper, ShadowNotificationManager"]
  L --> N["Native runtime: SQLite, graphics, resources"]
  A -->|"method call"| D{"Shadow method exists?"}
  D -->|"yes"| SH
  D -->|"no"| A
```

Consequences worth knowing:

- **A sandbox per SDK level and configuration.** Creating one (download, instrument, load) is the slow part. Robolectric caches sandboxes per JVM, so a test class that changes `@Config(sdk = ...)` for one method forces another sandbox. Keep the SDK uniform across most tests.
- **System services are shadows.** `NotificationManager`, `AlarmManager`, `ConnectivityManager`, `PackageManager` and friends record what you did, and the shadow exposes it: `shadowOf(notificationManager).allNotifications`, `shadowOf(application).nextStartedActivity`, `shadowOf(alarmManager).scheduledAlarms`. No other app exists, so starting an activity records an intent instead of launching anything.
- **Your app is "installed" from your merged manifest and resources** when `testOptions.unitTests.isIncludeAndroidResources = true`. Without it, `R` values exist but resource lookups fail.
- **Static state persists inside a sandbox.** Robolectric resets framework state between tests, but your own singletons (a `lateinit` object, a Koin global, a static cache) live as long as the class loader. Reset them yourself.

### The main looper in tests

Since Robolectric 4.4 the default is **paused looper mode**, which behaves like a real device: posting to the main `Handler` queues the message, and nothing runs until the looper is idled.

- The test method itself runs on the thread that Robolectric treats as the main thread.
- `shadowOf(Looper.getMainLooper()).idle()` runs everything due now. `idleFor(duration)` advances the main looper's clock and runs what becomes due.
- AndroidX Test APIs idle the main looper for you: `ActivityScenario.launch`, `onActivity`, Espresso actions and the Compose test rule all drain it.
- Background loopers (a `HandlerThread`) run on their own real threads in paused mode.
- `Dispatchers.Main` on Robolectric is backed by the main looper. A coroutine launched on it from a test is queued like any other message. Most ViewModel tests replace it with `Dispatchers.setMain(StandardTestDispatcher())` (see Testing Coroutines & Flow), which removes the looper from the picture.

```mermaid
sequenceDiagram
  participant Test
  participant Main as MainLooper
  participant Code as CodeUnderTest
  Test->>Code: start debounce of 300 ms
  Code->>Main: postDelayed save
  Test->>Test: assert not saved yet
  Test->>Main: idleFor 300 ms
  Main->>Code: run save
  Test->>Test: assert saved
```

The older legacy looper mode ran posted work immediately, which hid ordering bugs. If you inherit tests annotated `@LooperMode(LEGACY)`, migrating them is usually worth it.

### Configuration

| Setting | Where | Notes |
| --- | --- | --- |
| SDK levels | `@Config(sdk = [34, 36])` or `robolectric.properties` | Defaults to the app's `targetSdk` if supported. Running a test at several levels multiplies cost |
| Qualifiers | `@Config(qualifiers = "w360dp-h640dp-xhdpi-night-ar")`, `RuntimeEnvironment.setQualifiers("+land")` | A `+` prefix adds to the current set |
| Application | `@Config(application = HiltTestApplication::class)` | Otherwise your manifest's `Application` is created for each test |
| Graphics | `@GraphicsMode(GraphicsMode.Mode.NATIVE)` | Real rendering through Robolectric's native graphics; needed for screenshots |
| SQLite | `@SQLiteMode(SQLiteMode.Mode.NATIVE)` | Native SQLite is the default in current versions; legacy mode is not supported on Linux arm64 or Apple silicon |
| Global defaults | `src/test/resources/robolectric.properties` | For example `sdk=35` and `application=...` |

Version notes (December 2026): Robolectric 4.16 added API 36 and needs JDK 21 to run tests at SDK 36; 4.17 added API 37; 4.18 raised the minimum SDK to 24 and added Linux arm64 native runtime support. A Robolectric release lags each new API level by a few weeks, so a `targetSdk` bump can force you to pin `@Config(sdk = ...)` temporarily.

### What Robolectric gets wrong, by design

Robolectric is very good at framework **Java** behaviour and at anything AndroidX does on top of it. Trust it less for:

- **Rendering and input pipelines**: layout and measure are real, but without native graphics drawing is a no-op, and touch dispatch is synthetic.
- **Native code and vendor behaviour**: your NDK libraries, OEM battery managers, real Play services, WebView, camera, media codecs.
- **Process and system behaviour**: real process death, Doze, background start restrictions, the permission dialog, other apps answering intents.
- **Timing**: the main looper clock is fake, background threads are real. Code that mixes the two can pass in Robolectric and race on a device, or the reverse.

The rule of thumb: use Robolectric to test **your logic around** the framework, and a small number of device tests to confirm the framework **actually behaves** that way on the devices you ship to.

### What "integration test" means on Android

An integration test exercises real collaborators across one seam and replaces only what is outside your process or non-deterministic.

| Seam | Real pieces | Replaced | Tool |
| --- | --- | --- | --- |
| Persistence | Room DAO, SQL, type converters, migrations | Disk file (in-memory DB) | `Room.inMemoryDatabaseBuilder`, `MigrationTestHelper` |
| Network | Retrofit, OkHttp, interceptors, authenticator, converters | The backend | MockWebServer (`mockwebserver3`) |
| Repository | API + DAO + mapping + sync rules | Backend | MockWebServer plus in-memory Room |
| Background work | Worker, factory, constraints, unique-work policy | The OS scheduler | `work-testing`: `TestListenableWorkerBuilder`, `TestDriver` |
| Dependency graph | Hilt components, scopes, multibindings | One or two bindings | `@HiltAndroidTest`, `@TestInstallIn`, `@BindValue` |
| Screen | Activity or composable, ViewModel, real repository | Backend or repository | Robolectric or device, Compose test rule |

### Room under test

`Room.inMemoryDatabaseBuilder` creates a database that lives in memory and disappears when closed, so each test starts empty and nothing leaks between tests. The SQL, the generated DAO code, the invalidation tracker behind `Flow` queries and your type converters are all real.

- On Robolectric, SQLite is Robolectric's native SQLite build, not the device's. Behaviour matches for ordinary SQL; a feature tied to a specific SQLite version (a JSON function, a window function) can differ from older devices.
- Room 2.7 and later can use a `SQLiteDriver` (for example the bundled driver from `androidx.sqlite:sqlite-bundled`), which makes the SQLite version identical in tests and production. Room 3.0 (package `androidx.room3`, stable since July 2026) is driver-based, KSP-only and coroutine-only, so its tests look the same but with suspend DAOs everywhere.
- `allowMainThreadQueries()` exists for tests that call blocking DAO methods. With suspend DAOs you do not need it: Room runs the query on its own executor, and `runTest` waits for it.
- Migrations need the exported schema JSON files. The Room Gradle plugin (`room { schemaDirectory(...) }`) exports them and wires them into the instrumented tests' assets, which `MigrationTestHelper` reads to create a database at an old version.

### MockWebServer

MockWebServer is a real HTTP server bound to a random localhost port inside the test process. You point Retrofit's base URL at `server.url("/")`, then either **enqueue** responses (served in order) or install a **dispatcher** (a function from request to response, which is what you want when calls run concurrently). Every request is recorded, so you can assert on method, path, query, headers and body with `takeRequest()`.

Why it beats mocking the Retrofit interface: the real converter parses real JSON, interceptors and the authenticator run, OkHttp's timeouts and retries are real, and you can produce failure modes a mock cannot (a slow header, a truncated body, a disconnect, a 401 that triggers your authenticator). The cost is a little more setup and a few milliseconds per test.

OkHttp 5 ships it as `mockwebserver3` (package `mockwebserver3`, immutable `MockResponse` built with `MockResponse.Builder()`, `RecordedRequest.url` instead of `path`). The old `okhttp3.mockwebserver` artifact still exists for compatibility; new tests should use `mockwebserver3`.

### WorkManager under test

`androidx.work:work-testing` gives you two tools:

- **`TestListenableWorkerBuilder`** builds one worker instance with input data, a run attempt count and your `WorkerFactory`. You call `doWork()` directly (it is `suspend` for `CoroutineWorker`). This tests the worker's logic: retry on 5xx, fail on 4xx, output data.
- **`WorkManagerTestInitHelper`** replaces the real `WorkManager` with one whose executor you choose (usually `SynchronousExecutor`) and whose scheduler is driven by a **`TestDriver`**. `setAllConstraintsMet(id)`, `setInitialDelayMet(id)` and `setPeriodDelayMet(id)` pretend the OS scheduler decided the work may run. This tests the schedule: unique names, policies, chains, constraints.

### Hilt under test

Hilt's processor generates test components for classes annotated `@HiltAndroidTest`. Test classes that add no bindings of their own share one generated set; a class with its own test modules or `@BindValue` fields gets a separate set. `HiltAndroidRule` creates the singleton component before each test and lets you inject the test class.

- `HiltTestApplication` replaces your `@HiltAndroidApp` application in tests (via a custom instrumentation runner on devices, or `@Config(application = ...)` on Robolectric). You can define your own base with `@CustomTestApplication`.
- **`@TestInstallIn(components = [...], replaces = [ProdModule::class])`** on a module in a shared test source set replaces a production module for **every** test in that compilation. It keeps one generated component that all tests share, which is good for build time.
- **`@UninstallModules(ProdModule::class)`** on a single test class removes the module for that class only, and you add nested `@Module @InstallIn` classes to provide replacements. Each such class gets its own generated component, which costs build time at scale.
- **`@BindValue`** on a field in the test class binds that field's value into the graph for that test. Handy for a fake clock or a fake feature flag you want to change from the test, but such a class also gets its own generated component.

```mermaid
flowchart LR
  P["Production modules"] --> G["Generated test components"]
  TI["TestInstallIn modules, shared"] -->|"replaces globally"| G
  UM["UninstallModules on one class"] -->|"per-class component"| G
  BV["BindValue fields"] -->|"per-test binding"| G
  G --> TC["Test class injected by HiltAndroidRule"]
```

### Device tests at scale

Instrumented tests are expensive because each run needs a booted, clean emulator, an install of two APKs and the instrumentation process. Three tools make them manageable:

- **Gradle Managed Devices (GMD)**: you declare emulator profiles in the Gradle DSL (`testOptions.managedDevices`), and Gradle downloads the system image, creates and boots the emulator, runs the tests and tears it down. The same command works on a laptop and on CI. **Automated Test Device (ATD)** images (`aosp-atd`, `google-atd`) strip apps and services that tests do not need, so they boot faster and use less CPU; they exist for a limited set of API levels.
- **Sharding**: split the test suite across N devices. GMD does it with `android.experimental.androidTest.numManagedDeviceShards`; `AndroidJUnitRunner` supports it directly with `-e numShards N -e shardIndex i`, which is what Firebase Test Lab and Flank use.
- **Android Test Orchestrator**: runs each test in its own instrumentation process (optionally clearing app data with `clearPackageData`), so one crashing test or leaked static state does not take down or poison the rest. It costs a process start per test.

```mermaid
flowchart LR
  CI["CI job"] --> GR["Gradle: ciGroupDebugAndroidTest"]
  GR --> IMG["Download and cache system images"]
  IMG --> E1["Emulator shard 1"]
  IMG --> E2["Emulator shard 2"]
  IMG --> E3["Emulator shard 3"]
  E1 --> RES["Merged JUnit XML and reports"]
  E2 --> RES
  E3 --> RES
```

## Code examples

### Gradle setup for Robolectric and integration tests

```kotlin
// feature/articles/build.gradle.kts (AGP 9: Kotlin is built in, no kotlin-android plugin)
plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.ksp)
    alias(libs.plugins.hilt)
    alias(libs.plugins.room)
}

android {
    namespace = "com.example.articles"
    compileSdk = 37

    defaultConfig {
        minSdk = 26
        testInstrumentationRunner = "com.example.testing.HiltTestRunner"
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true   // load merged resources and manifest in Robolectric
            all { test ->
                test.maxHeapSize = "2g"         // sandboxes are memory hungry
            }
        }
    }
}

room {
    schemaDirectory("$projectDir/schemas")    // exported JSON used by MigrationTestHelper
}

dependencies {
    testImplementation(libs.junit)
    testImplementation(libs.truth)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.androidx.test.ext.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver3)
    testImplementation(libs.androidx.work.testing)
    testImplementation(libs.hilt.android.testing)
    kspTest(libs.hilt.compiler)

    androidTestImplementation(libs.androidx.room.testing)
    androidTestImplementation(libs.hilt.android.testing)
    kspAndroidTest(libs.hilt.compiler)
    androidTestUtil(libs.androidx.test.orchestrator)
}
```

```text
# src/test/resources/robolectric.properties
sdk=35
```

Pinning the SDK globally keeps one sandbox for the whole module. Bump it deliberately when you raise `targetSdk` and a Robolectric release supports the new level.

### Using shadows: notifications, intents and the main looper

```kotlin
@RunWith(AndroidJUnit4::class)
class DownloadNotifierTest {

    private val app: Application = ApplicationProvider.getApplicationContext()
    private val notificationManager = app.getSystemService(NotificationManager::class.java)

    @Before
    fun grantPermission() {
        // POST_NOTIFICATIONS is a runtime permission on API 33+. The shadow application
        // lets the test decide what the "user" granted.
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    @Test
    fun `finished download posts a notification that opens the file`() {
        val notifier = DownloadNotifier(app)

        notifier.showFinished(fileName = "report.pdf", fileId = 42L)

        val posted = shadowOf(notificationManager).allNotifications.single()
        assertThat(posted.extras.getString(Notification.EXTRA_TITLE)).isEqualTo("report.pdf")
        assertThat(posted.channelId).isEqualTo(DownloadNotifier.CHANNEL_ID)

        // The PendingIntent is real; the shadow tells us what it wraps.
        val intent = shadowOf(posted.contentIntent).savedIntent
        assertThat(intent.component?.className).isEqualTo(FileViewerActivity::class.java.name)
        assertThat(intent.getLongExtra(FileViewerActivity.EXTRA_FILE_ID, -1)).isEqualTo(42L)
    }

    @Test
    fun `without permission nothing is posted and the result says so`() {
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)

        val shown = DownloadNotifier(app).showFinished(fileName = "report.pdf", fileId = 42L)

        assertThat(shown).isFalse()
        assertThat(shadowOf(notificationManager).allNotifications).isEmpty()
    }

    @Test
    fun `delayed cleanup runs only after its delay on the main looper`() {
        val notifier = DownloadNotifier(app)
        notifier.showFinished(fileName = "report.pdf", fileId = 42L)

        notifier.scheduleAutoDismiss(fileId = 42L, after = Duration.ofSeconds(5))
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(4))
        assertThat(shadowOf(notificationManager).allNotifications).hasSize(1)

        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        assertThat(shadowOf(notificationManager).allNotifications).isEmpty()
    }
}
```

The first test checks the contract that matters (title, channel, where the tap goes) without a device. The third shows paused looper control: nothing posted with `postDelayed` runs until the test advances the main looper's clock.

### Resources and qualifiers

```kotlin
@RunWith(AndroidJUnit4::class)
class PriceFormatterTest {

    private val context: Context get() = ApplicationProvider.getApplicationContext()

    @Test
    @Config(qualifiers = "en-rGB")
    fun `uses plurals from resources`() {
        val formatter = ItemCountFormatter(context.resources)
        assertThat(formatter.format(1)).isEqualTo("1 item")
        assertThat(formatter.format(3)).isEqualTo("3 items")
    }

    @Test
    @Config(qualifiers = "ar")
    fun `arabic uses the few form and RTL layout direction`() {
        val formatter = ItemCountFormatter(context.resources)
        assertThat(formatter.format(3)).isEqualTo(context.getString(R.string.test_expected_three_items_ar))
        assertThat(context.resources.configuration.layoutDirection).isEqualTo(View.LAYOUT_DIRECTION_RTL)
    }

    @Test
    fun `night qualifier switches the colour resource`() {
        RuntimeEnvironment.setQualifiers("+night")
        val color = ContextCompat.getColor(context, R.color.surface)
        assertThat(color).isEqualTo(0xFF121212.toInt())
    }
}
```

Plural rules, RTL and night resources are classic bugs that pure unit tests cannot see. The expected Arabic string lives in a test-only resource rather than being hardcoded, because the reader of the test cannot verify Arabic plural forms by eye.

### Room DAO tests with an in-memory database

```kotlin
@Entity(tableName = "article")
data class ArticleEntity(
    @PrimaryKey val id: String,
    val title: String,
    @ColumnInfo(name = "published_at") val publishedAt: Long,
    @ColumnInfo(name = "is_read", defaultValue = "0") val isRead: Boolean = false,
)

/** The columns the server owns. is_read is local, so a refresh must not overwrite it. */
data class ArticleContent(
    val id: String,
    val title: String,
    @ColumnInfo(name = "published_at") val publishedAt: Long,
)

@Dao
interface ArticleDao {
    @Upsert(entity = ArticleEntity::class)
    suspend fun upsertAll(items: List<ArticleContent>)

    @Query("SELECT * FROM article ORDER BY published_at DESC")
    fun observeAll(): Flow<List<ArticleEntity>>

    @Query("UPDATE article SET is_read = 1 WHERE id = :id")
    suspend fun markRead(id: String): Int

    @Query("DELETE FROM article WHERE published_at < :cutoff AND is_read = 1")
    suspend fun pruneReadOlderThan(cutoff: Long): Int
}

@RunWith(AndroidJUnit4::class)   // Robolectric in src/test, device in src/androidTest
class ArticleDaoTest {

    private lateinit var db: AppDatabase
    private lateinit var dao: ArticleDao

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            ApplicationProvider.getApplicationContext(),
            AppDatabase::class.java,
        ).build()
        dao = db.articleDao()
    }

    @After
    fun tearDown() = db.close()

    @Test
    fun `observeAll is ordered newest first and reflects upserts`() = runTest {
        dao.upsertAll(listOf(article("a", publishedAt = 1), article("b", publishedAt = 2)))
        assertThat(dao.observeAll().first().map { it.id }).containsExactly("b", "a").inOrder()

        dao.upsertAll(listOf(article("a", publishedAt = 3, title = "Updated")))

        // The invalidation tracker re-runs the query after the write.
        val latest = dao.observeAll().first { it.first().id == "a" }
        assertThat(latest.first().title).isEqualTo("Updated")
    }

    @Test
    fun `prune deletes only old read articles`() = runTest {
        dao.upsertAll(
            listOf(
                article("old-read", publishedAt = 10),
                article("old-unread", publishedAt = 10),
                article("new-read", publishedAt = 100),
            ),
        )
        dao.markRead("old-read")
        dao.markRead("new-read")

        val deleted = dao.pruneReadOlderThan(cutoff = 50)

        assertThat(deleted).isEqualTo(1)
        assertThat(dao.observeAll().first().map { it.id }).containsExactly("new-read", "old-unread")
    }

    private fun article(id: String, publishedAt: Long, title: String = "T-$id") =
        ArticleContent(id = id, title = title, publishedAt = publishedAt)
}
```

These tests catch real SQL mistakes (a wrong `WHERE`, a missing `ORDER BY`, a converter that loses precision) that a mocked DAO never would. Because the DAO is suspend, `runTest` simply waits while Room runs the query on its own executor.

### Testing a Room migration

```kotlin
val MIGRATION_3_4 = object : Migration(3, 4) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE article ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0")
    }
}

@RunWith(AndroidJUnit4::class)
class ArticleMigrationTest {

    @get:Rule
    val helper = MigrationTestHelper(
        InstrumentationRegistry.getInstrumentation(),
        AppDatabase::class.java,
    )

    @Test
    fun migrate3To4_keepsRowsAndDefaultsIsReadToFalse() {
        // Create the database exactly as version 3 looked, from schemas/3.json.
        helper.createDatabase(TEST_DB, 3).use { db ->
            db.execSQL(
                "INSERT INTO article (id, title, published_at) VALUES ('1', 'Hello', 1000)",
            )
        }

        // Runs the migration, then compares the result with schemas/4.json.
        val migrated = helper.runMigrationsAndValidate(TEST_DB, 4, true, MIGRATION_3_4)

        migrated.query("SELECT title, is_read FROM article WHERE id = '1'").use { cursor ->
            assertThat(cursor.moveToFirst()).isTrue()
            assertThat(cursor.getString(0)).isEqualTo("Hello")
            assertThat(cursor.getInt(1)).isEqualTo(0)
        }
    }

    @Test
    fun allMigrationsFromOldestShippedVersion() {
        helper.createDatabase(TEST_DB, 1).close()
        // Open with the real builder and every migration, the way the app does.
        Room.databaseBuilder(
            ApplicationProvider.getApplicationContext(),
            AppDatabase::class.java,
            TEST_DB,
        ).addMigrations(*ALL_MIGRATIONS).build().apply {
            openHelper.writableDatabase.close()
        }
    }

    private companion object { const val TEST_DB = "migration-test" }
}
```

`runMigrationsAndValidate` fails if the migrated schema does not match what Room expects for version 4, which catches the most common migration bug: the entity changed but the SQL did not. The second test proves there is a path from the oldest version still in the wild to the current one.

### Network integration tests with MockWebServer

```kotlin
@Serializable
data class ArticleDto(val id: String, val title: String, val publishedAt: Long)

@Serializable
data class ArticlePage(val items: List<ArticleDto>, val next: String? = null)

interface ArticleApi {
    @GET("v1/articles")
    suspend fun page(@Query("cursor") cursor: String? = null): ArticlePage
}

class ArticleApiTest {

    private val server = MockWebServer()
    private lateinit var api: ArticleApi

    @Before
    fun setUp() {
        server.start()
        val json = Json { ignoreUnknownKeys = true }
        val client = OkHttpClient.Builder()
            .addInterceptor(AuthHeaderInterceptor { "token-123" })
            .readTimeout(1, TimeUnit.SECONDS)            // keep timeout tests fast
            .build()
        api = Retrofit.Builder()
            .baseUrl(server.url("/"))
            .client(client)
            .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
            .build()
            .create(ArticleApi::class.java)
    }

    @After
    fun tearDown() = server.close()

    @Test
    fun `parses a page and sends cursor and auth header`() = runTest {
        server.enqueue(
            MockResponse.Builder()
                .code(200)
                .addHeader("Content-Type", "application/json")
                .body(fixture("articles_page1.json"))
                .build(),
        )

        val page = api.page(cursor = "abc")

        assertThat(page.items).hasSize(20)
        assertThat(page.next).isEqualTo("def")
        val request = server.takeRequest()
        assertThat(request.method).isEqualTo("GET")
        assertThat(request.url.encodedPath).isEqualTo("/v1/articles")
        assertThat(request.url.queryParameter("cursor")).isEqualTo("abc")
        assertThat(request.headers["Authorization"]).isEqualTo("Bearer token-123")
    }

    @Test
    fun `unknown fields are ignored but a missing required field fails`() = runTest {
        server.enqueue(MockResponse.Builder().body("""{"items":[],"extra":1}""").build())
        assertThat(api.page().items).isEmpty()

        // publishedAt is missing
        server.enqueue(MockResponse.Builder().body("""{"items":[{"id":"1","title":"x"}]}""").build())
        val error = runCatching { api.page() }.exceptionOrNull()

        assertThat(error).isInstanceOf(SerializationException::class.java)
    }

    @Test
    fun `slow server surfaces as a timeout`() = runTest {
        server.enqueue(
            MockResponse.Builder()
                .headersDelay(2, TimeUnit.SECONDS)   // longer than the 1 s read timeout
                .body("""{"items":[]}""")
                .build(),
        )

        val error = runCatching { api.page() }.exceptionOrNull()

        assertThat(error).isInstanceOf(SocketTimeoutException::class.java)
    }

    private fun fixture(name: String): String =
        requireNotNull(javaClass.classLoader?.getResource(name)) { "Missing fixture $name" }.readText()
}
```

Notes:

- The JSON fixture lives in `src/test/resources` and is a copy of a real response. Real payloads catch nullability and naming mismatches that hand-written JSON hides.
- `runTest` uses virtual time, but OkHttp's timeout is real time on OkHttp's own threads. That is fine here because the delay is real and short. Never set a 30 second timeout in a test.
- For concurrent calls (a token refresh racing several requests), use `server.dispatcher = object : Dispatcher() { ... }` so responses do not depend on the order requests arrive.

### Repository integration: MockWebServer plus in-memory Room

```kotlin
class OfflineFirstArticleRepository(
    private val api: ArticleApi,
    private val dao: ArticleDao,
    private val clock: () -> Long,
) {
    fun observe(): Flow<List<Article>> = dao.observeAll().map { rows -> rows.map { it.toDomain() } }

    /** Network failures are reported but never wipe the cache. */
    suspend fun refresh(): Result<Unit> = try {
        val page = api.page()
        dao.upsertAll(page.items.map { it.toContent() })
        dao.pruneReadOlderThan(cutoff = clock() - THIRTY_DAYS_MS)
        Result.success(Unit)
    } catch (e: CancellationException) {
        throw e                       // cancellation is not a failure to report
    } catch (e: Exception) {
        Result.failure(e)
    }

    private companion object { const val THIRTY_DAYS_MS = 30L * 24 * 60 * 60 * 1000 }
}

@RunWith(AndroidJUnit4::class)
class OfflineFirstArticleRepositoryTest {

    private val server = MockWebServer()
    private lateinit var db: AppDatabase
    private lateinit var repository: OfflineFirstArticleRepository

    @Before
    fun setUp() {
        server.start()
        db = Room.inMemoryDatabaseBuilder(
            ApplicationProvider.getApplicationContext(), AppDatabase::class.java,
        ).build()
        repository = OfflineFirstArticleRepository(
            api = testApi(server.url("/")),
            dao = db.articleDao(),
            clock = { 1_000_000_000L },
        )
    }

    @After
    fun tearDown() {
        db.close()
        server.close()
    }

    @Test
    fun `refresh writes to the database and observers see it`() = runTest {
        server.enqueue(MockResponse.Builder().body(PAGE_WITH_TWO).build())

        assertThat(repository.refresh().isSuccess).isTrue()

        assertThat(repository.observe().first().map { it.id }).containsExactly("2", "1").inOrder()
    }

    @Test
    fun `server error keeps cached data and reports failure`() = runTest {
        server.enqueue(MockResponse.Builder().body(PAGE_WITH_TWO).build())
        repository.refresh()
        server.enqueue(MockResponse.Builder().code(503).build())

        val result = repository.refresh()

        assertThat(result.exceptionOrNull()).isInstanceOf(HttpException::class.java)
        assertThat(repository.observe().first()).hasSize(2)
    }

    private companion object {
        const val PAGE_WITH_TWO =
            """{"items":[{"id":"1","title":"A","publishedAt":1},{"id":"2","title":"B","publishedAt":2}]}"""
    }
}
```

This is the test that protects the offline-first promise. It uses no mocks at all: the only fake is the backend.

### WorkManager: worker logic and the schedule

```kotlin
class SyncWorker(
    context: Context,
    params: WorkerParameters,
    private val repository: ArticleSyncer,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result = when (repository.sync()) {
        SyncOutcome.Ok -> Result.success()
        SyncOutcome.Transient -> if (runAttemptCount < MAX_RETRIES) Result.retry() else Result.failure()
        SyncOutcome.Permanent -> Result.failure()
    }

    companion object { const val MAX_RETRIES = 3 }   // runAttemptCount is 0 on the first run
}

@RunWith(AndroidJUnit4::class)
class SyncWorkerTest {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val syncer = FakeArticleSyncer()

    private val factory = object : WorkerFactory() {
        override fun createWorker(
            appContext: Context,
            workerClassName: String,
            workerParameters: WorkerParameters,
        ): ListenableWorker = SyncWorker(appContext, workerParameters, syncer)
    }

    @Test
    fun `transient failure retries until the retry limit`() = runTest {
        syncer.next = SyncOutcome.Transient

        val early = TestListenableWorkerBuilder<SyncWorker>(context, runAttemptCount = 0)
            .setWorkerFactory(factory).build()
        val last = TestListenableWorkerBuilder<SyncWorker>(context, runAttemptCount = 3)
            .setWorkerFactory(factory).build()

        assertThat(early.doWork()).isEqualTo(ListenableWorker.Result.retry())
        assertThat(last.doWork()).isEqualTo(ListenableWorker.Result.failure())
    }
}

/** A synchronous Worker keeps the TestDriver example deterministic. */
class PruneCacheWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        CacheDirCleaner(applicationContext).prune()
        return Result.success()
    }
}

@RunWith(AndroidJUnit4::class)
class PruneScheduleTest {

    private val context: Context = ApplicationProvider.getApplicationContext()

    @Before
    fun setUp() {
        val config = Configuration.Builder()
            .setMinimumLoggingLevel(Log.DEBUG)
            .setExecutor(SynchronousExecutor())   // work runs on the calling thread
            .build()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, config)
    }

    @Test
    fun `prune waits for idle and charging, then runs once`() {
        val workManager = WorkManager.getInstance(context)
        val request = OneTimeWorkRequestBuilder<PruneCacheWorker>()
            .setConstraints(
                Constraints.Builder()
                    .setRequiresDeviceIdle(true)
                    .setRequiresCharging(true)
                    .build(),
            )
            .build()

        workManager.enqueueUniqueWork("prune", ExistingWorkPolicy.KEEP, request).result.get()
        assertThat(workManager.getWorkInfoById(request.id).get()!!.state)
            .isEqualTo(WorkInfo.State.ENQUEUED)

        WorkManagerTestInitHelper.getTestDriver(context)!!.setAllConstraintsMet(request.id)

        assertThat(workManager.getWorkInfoById(request.id).get()!!.state)
            .isEqualTo(WorkInfo.State.SUCCEEDED)
    }
}
```

The worker test asserts the retry policy, the schedule test asserts that constraints gate the work. A `CoroutineWorker` can also be driven by the test driver, but its body runs on a coroutine dispatcher, so the state check may need to wait for completion; testing its logic with `TestListenableWorkerBuilder` avoids that.

### Hilt: replacing bindings in instrumented and Robolectric tests

```kotlin
// core/testing/src/main/kotlin/com/example/testing/HiltTestRunner.kt
class HiltTestRunner : AndroidJUnitRunner() {
    override fun newApplication(cl: ClassLoader?, className: String?, context: Context?): Application =
        super.newApplication(cl, HiltTestApplication::class.java.name, context)
}

// Production binding
@Module
@InstallIn(SingletonComponent::class)
abstract class ArticleDataModule {
    @Binds
    abstract fun repository(impl: OfflineFirstArticleRepositoryImpl): ArticleRepository
}

// Shared test module: every test in this compilation gets the fake.
@Module
@TestInstallIn(components = [SingletonComponent::class], replaces = [ArticleDataModule::class])
abstract class FakeArticleDataModule {
    @Binds
    abstract fun repository(fake: FakeArticleRepository): ArticleRepository
}

@Singleton
class FakeArticleRepository @Inject constructor() : ArticleRepository {
    private val articles = MutableStateFlow<List<Article>>(emptyList())
    override fun observe(): Flow<List<Article>> = articles
    override suspend fun refresh(): Result<Unit> = Result.success(Unit)
    fun emit(items: List<Article>) { articles.value = items }
}

@HiltAndroidTest
@RunWith(AndroidJUnit4::class)
@Config(application = HiltTestApplication::class)   // ignored on device, used by Robolectric
class ArticleListScreenTest {

    @get:Rule(order = 0)
    val hiltRule = HiltAndroidRule(this)

    @get:Rule(order = 1)
    val composeRule = createAndroidComposeRule<MainActivity>()

    // Per-test binding: anything injecting Clock in this test gets this instance.
    @BindValue
    @JvmField
    val clock: Clock = Clock.fixed(Instant.parse("2026-12-01T10:00:00Z"), ZoneOffset.UTC)

    @Inject
    lateinit var repository: FakeArticleRepository

    @Before
    fun inject() = hiltRule.inject()

    @Test
    fun showsArticlesFromRepository() {
        repository.emit(listOf(Article(id = "1", title = "Kotlin 2.5 is out", publishedAt = 0)))

        composeRule.onNodeWithText("Kotlin 2.5 is out").assertIsDisplayed()
    }
}
```

Rule order matters: `HiltAndroidRule` must run before any rule that creates components, which is why it has `order = 0`. Also note when the activity starts: the compose rule launches `MainActivity` before `@Before` runs, so the fake must be able to emit data after launch (a `StateFlow` does). If a test needs the data in place before `onCreate`, launch the activity yourself after seeding, with `ActivityScenario.launch` and a compose rule that does not launch anything (`createEmptyComposeRule`).

### Gradle Managed Devices, groups and sharding

```kotlin
// app/build.gradle.kts
android {
    defaultConfig {
        testInstrumentationRunner = "com.example.testing.HiltTestRunner"
        testInstrumentationRunnerArguments["clearPackageData"] = "true"
    }

    testOptions {
        execution = "ANDROIDX_TEST_ORCHESTRATOR"   // one instrumentation process per test

        managedDevices {
            localDevices {
                create("pixel2Api30Atd") {
                    device = "Pixel 2"
                    apiLevel = 30
                    systemImageSource = "aosp-atd"   // ATD: faster boot, fewer services
                }
                create("pixelTabletApi35") {
                    device = "Pixel Tablet"
                    apiLevel = 35
                    systemImageSource = "google"     // needs Play services on this one
                }
            }
            groups {
                create("ci") {
                    targetDevices.add(localDevices["pixel2Api30Atd"])
                    targetDevices.add(localDevices["pixelTabletApi35"])
                }
            }
        }
    }
}
```

```bash
# One device, debug variant
./gradlew :app:pixel2Api30AtdDebugAndroidTest

# The whole group, each device split into 2 shards, software GPU for CI runners
./gradlew :app:ciGroupDebugAndroidTest \
  -Pandroid.experimental.androidTest.numManagedDeviceShards=2 \
  -Pandroid.testoptions.manageddevices.emulator.gpu=swiftshader_indirect

# Plain AndroidJUnitRunner sharding against a connected device (indexes 0 to 3, so this is the second shard)
adb shell am instrument -w -e numShards 4 -e shardIndex 1 \
  com.example.app.test/com.example.testing.HiltTestRunner
```

With two devices and two shards each, Gradle boots four emulators. Check that your CI machine has the CPU and memory for that; on a small runner, more shards make the suite slower, not faster.

## Pitfalls and interview traps

> [!TRAP]
> **"Robolectric mocks the Android framework."** It does not. It runs the real AOSP Java code for the chosen API level and replaces only the parts that call native code or system services. That is why a `TextView` measures text, `Intent` resolution follows your manifest and Room runs real SQL. The right mental model is "a simulated device in the JVM", with known gaps.

> [!TRAP]
> **"If it passes in Robolectric, it works on a device."** It works on Robolectric's simulation of that API level. Native libraries, WebView, OEM behaviour, real rendering, Doze and process death are not covered. Keep a thin layer of device tests for the flows where those matter, and treat a Robolectric-only result as evidence about your logic, not about the platform.

> [!TRAP]
> **Mocking the Retrofit interface and calling it a network test.** That tests your mock. The bugs live in the JSON contract, the converter, interceptors, the authenticator and error mapping, all of which a mock skips. MockWebServer exercises the real stack for a few milliseconds more.

> [!TRAP]
> **Using `@UninstallModules` everywhere because it is convenient.** Every test class with `@UninstallModules`, nested test modules or `@BindValue` fields gets its own generated component tree, and build time grows with the number of such classes. Prefer `@TestInstallIn` modules in a shared test source set, with fakes the test injects and controls.

> [!TRAP]
> **Testing migrations by opening a fresh database.** A fresh database is created from the current entities, so it never runs a migration. Only `MigrationTestHelper.createDatabase(name, oldVersion)` plus `runMigrationsAndValidate` (or opening a database created at the old version) exercises the migration path real users take.

> [!TRAP]
> **Calling `Thread.sleep` to wait for the main looper.** In paused looper mode the main looper does not move with wall time; it moves when the test idles it. Sleeping only slows the test. Use `shadowOf(Looper.getMainLooper()).idle()` or `idleFor(...)`, or the idling built into AndroidX Test APIs.

> [!WARNING]
> **Static state leaking between Robolectric tests.** The sandbox class loader lives for many tests, so your singletons, `object` caches and global service locators keep state from the previous test. Symptoms are tests that pass alone and fail in a full run, or depend on order. Reset globals in `@After`, or better, inject them.

> [!WARNING]
> **Mixing SDK levels per method.** A single `@Config(sdk = [28])` on one method in a module that otherwise runs at 35 creates a second sandbox and can add many seconds to the run. Put cross-SDK checks in a dedicated class and keep the rest on one level.

> [!WARNING]
> **Real network or real time in integration tests.** A test that hits a staging server, or waits 30 seconds for a timeout, will be flaky and slow. Everything outside the process goes behind MockWebServer, and every timeout in tests is configured short.

## Interview questions

### Q1. What is Robolectric and how does it work under the hood?

Robolectric is a test runner that lets tests which use the Android framework run on the JVM, without an emulator. It is not a mocking library: it loads real `android-all` jars, which are the AOSP framework classes for a given API level, into a sandbox class loader.

While loading, it instruments the bytecode so each framework method first checks for a **shadow**: a class annotated `@Implements(Target::class)` whose `@Implementation` methods replace the real ones. Shadows cover the parts that would call native code or system services, such as `NotificationManager`, `AlarmManager`, the `Looper` and the package manager. Everything else is the real Java framework code. Recent versions also ship a native runtime for SQLite, graphics and resources, so those can run real native implementations.

The practical result is a simulated device inside the test JVM: your merged manifest and resources are loaded, `Context` works, intents resolve, Room runs real SQL. The trade-off is fidelity at the edges: rendering without native graphics, input, native libraries, OEM behaviour and real process lifecycle are simulated or absent.

### Q2. When do you choose a JVM unit test, a Robolectric test or an instrumented test?

Choose by what the code depends on, and default to the cheapest place that can catch the bug.

| Code under test | Best place |
| --- | --- |
| ViewModel, use case, reducer, mapper, pure Kotlin | Plain JVM test with fakes |
| Code that needs `Context`, resources, intents, notifications | Robolectric |
| DAO and SQL, migrations | Robolectric for speed, plus a device run on CI for real SQLite |
| Compose screen behaviour with fakes | Robolectric (Compose test rule works there) |
| Real rendering, WebView, camera, media, NDK | Instrumented |
| Critical end-to-end flows (login, checkout) | Instrumented, a small number |

> [!SENIOR]
> A senior answer gives a cost model: a Robolectric test costs tens of milliseconds after the sandbox is warm, a device test costs seconds plus emulator time, and device tests are the main source of flakiness. So the bulk of "Android-aware" tests run on Robolectric on every pull request, and a curated device suite runs on merge or nightly on Gradle Managed Devices or a device farm.

### Q3. What is a shadow, and should you write your own?

A shadow is a class that stands in for a framework class inside Robolectric. `@Implements(AudioManager::class)` declares what it shadows, and `@Implementation` methods replace matching framework methods. Shadows also add test-only APIs: `shadowOf(notificationManager).allNotifications` or `shadowOf(application).nextStartedActivity` let you inspect what your code asked the system to do.

You can write custom shadows and register them with `@Config(shadows = [MyShadow::class])`. I avoid it in app code. A custom shadow couples the test to the internals of a framework class and has to track Robolectric and AOSP changes. If I need to control a system dependency, I put it behind my own interface (a `NotificationPoster`, a `Clock`, a `ConnectivityObserver`) and inject a fake. Custom shadows make sense in libraries that wrap a framework service and need to test that wrapper.

### Q4. What is paused looper mode, and how does it affect your tests?

In paused looper mode (the default since Robolectric 4.4), the main `Looper` behaves like a real one: `Handler.post` and `postDelayed` queue messages, and they run only when the looper is idled. The main looper's clock is simulated, so `idleFor(Duration.ofSeconds(5))` executes everything due in the next five seconds instantly.

Effects in practice:

- Work your code posts to the main thread does not happen until you call `shadowOf(Looper.getMainLooper()).idle()`, or use an API that idles for you (`ActivityScenario`, Espresso, the Compose rule).
- Delays and timeouts based on the main looper can be tested without waiting.
- Background threads are real, so code that hops between a background executor and the main thread needs the background work to finish and then the main looper to be idled.
- `Dispatchers.Main` is backed by the main looper, so coroutines launched there are queued. ViewModel tests usually swap it for a test dispatcher instead.

The old legacy mode ran posted runnables immediately, which hid ordering bugs and made tests pass that would fail on a device.

### Q5. How do you control SDK level, configuration and resources in Robolectric?

With `@Config` on the class or method, and `robolectric.properties` for module defaults.

- `@Config(sdk = [33, 35])` runs the test once per level. Each level is a separate sandbox, so use this sparingly, for code with version branches.
- `@Config(qualifiers = "w600dp-h900dp-land-night-fr")` selects resources like a device configuration would; `RuntimeEnvironment.setQualifiers("+ar")` changes them mid-test (the `+` adds to the current set).
- `@Config(application = HiltTestApplication::class)` replaces the application.
- `testOptions.unitTests.isIncludeAndroidResources = true` in Gradle makes AGP pass merged resources, assets and the manifest to Robolectric. Without it, resource lookups fail.

A version detail that bites teams: Robolectric needs a release that supports your `targetSdk` (4.17 added API 37), and running at API 36 or later needs JDK 21. When you bump `targetSdk` before Robolectric catches up, pin `sdk` in `robolectric.properties`.

### Q6. How do you test a Room DAO?

With an in-memory database, real SQL and real generated code:

```kotlin
db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
dao = db.articleDao()
// ... after each test
db.close()
```

Each test starts empty, so there is no shared state. I test the queries that carry logic: ordering, filters, joins, upserts, deletes with conditions, and that a `Flow` query re-emits after a write (the invalidation tracker). I don't test trivial `@Insert` on its own.

These tests run under Robolectric in `src/test` for fast feedback. I also run the same tests on a device in CI, because Robolectric's SQLite build may differ from the SQLite version on older devices. Using the bundled SQLite driver (Room 2.7+, and standard in Room 3) removes that gap, because the app ships the same SQLite everywhere.

For suspend DAOs I use `runTest`; Room runs the query on its own executor and the test waits. For blocking DAOs I add `allowMainThreadQueries()` in the test builder only.

### Q7. How do you test Room migrations, and what do you need for it?

Three things: exported schemas, `MigrationTestHelper`, and a test per migration plus one that runs the full chain.

1. Export schemas with the Room Gradle plugin (`room { schemaDirectory("$projectDir/schemas") }`) and commit the JSON files. Each version's file describes its tables exactly.
2. `helper.createDatabase(name, 3)` creates a database as version 3 looked, from `3.json`. Insert rows with raw SQL, because entity classes describe the new schema, not the old one.
3. `helper.runMigrationsAndValidate(name, 4, true, MIGRATION_3_4)` runs the migration and validates the result against `4.json`. It fails on a missing column, a wrong type, a missing index or a default mismatch.
4. Query the migrated database and assert that data survived and new columns have the right defaults.
5. A chain test creates the oldest version still installed by users and opens it with the real builder and all migrations.

> [!SENIOR]
> I also make it policy that a pull request that changes an entity without a new schema file fails CI, and that destructive migration fallbacks are only allowed for caches that can be rebuilt from the server. A failed migration in production is a crash on launch for every upgrading user, so this test is worth more than most UI tests.

### Q8. Why use MockWebServer instead of mocking the Retrofit interface?

Because the network layer's bugs are in the parts a mock skips. With MockWebServer, Retrofit, the converter, OkHttp, interceptors, the authenticator, timeouts and error mapping all run for real against a local HTTP server.

That lets me test:

- **The JSON contract**: real fixtures from the backend catch nullability, naming and enum mismatches.
- **Requests**: `takeRequest()` gives method, path, query, headers and body, so I can assert the auth header, idempotency key or pagination cursor.
- **Failure modes**: 4xx and 5xx mapping, malformed JSON, slow headers that trigger timeouts, disconnects, a 401 that runs the authenticator once and retries.

The cost is a few milliseconds and a little setup. Mocking the interface is still right one layer up: a repository or ViewModel test uses a fake API, because there the network details are noise.

### Q9. How would you test token refresh with concurrent requests?

Install a `Dispatcher` on the server instead of enqueueing, because concurrent calls arrive in an unpredictable order:

```kotlin
val refreshCalls = AtomicInteger()
server.dispatcher = object : Dispatcher() {
    override fun dispatch(request: RecordedRequest): MockResponse = when {
        request.url.encodedPath == "/auth/refresh" -> {
            refreshCalls.incrementAndGet()
            MockResponse.Builder().body("""{"accessToken":"new","refreshToken":"r2"}""").build()
        }
        request.headers["Authorization"] == "Bearer new" ->
            MockResponse.Builder().body("""{"id":"1","name":"Ada"}""").build()
        else -> MockResponse.Builder().code(401).build()
    }
}

val results = coroutineScope { List(10) { async(Dispatchers.IO) { api.user("1") } }.awaitAll() }

assertThat(results).hasSize(10)
assertThat(refreshCalls.get()).isEqualTo(1)
```

The assertion that matters is exactly one refresh: without a mutex or a "token changed since I started" check in the authenticator, ten 401s cause ten refreshes and, with rotating refresh tokens, most of them fail and log the user out. The calls run on `Dispatchers.IO` so they really are concurrent; the Retrofit and OkHttp side is real time anyway.

### Q10. How do you test a WorkManager worker and its scheduling?

Two different tests for two different questions.

**Is the worker's logic right?** Build it with `TestListenableWorkerBuilder`, pass a `WorkerFactory` that injects fakes, set input data and `runAttemptCount`, and call `doWork()` directly. Assert `Result.success`, `retry` or `failure` and the output data. This is a fast unit-style test.

**Is it scheduled correctly?** Initialise a test WorkManager with `WorkManagerTestInitHelper.initializeTestWorkManager(context, config)` and a `SynchronousExecutor`. Enqueue through your real scheduling code, check the state is `ENQUEUED`, then use the `TestDriver` (`setAllConstraintsMet`, `setInitialDelayMet`, `setPeriodDelayMet`) to simulate the OS deciding the work may run, and assert the new state. This catches wrong unique-work policies, duplicate periodic work and missing constraints.

What neither tests is how the OS really schedules your work under Doze or standby buckets; that needs `adb` experiments on a device (for example forcing idle mode) and production monitoring.

### Q11. How does Hilt testing work?

You annotate a test class with `@HiltAndroidTest` and add `HiltAndroidRule`. At build time Hilt generates test components, shared by all test classes that add no bindings of their own. At run time the rule creates the singleton component before each test, and `hiltRule.inject()` injects `@Inject` fields in the test class.

The application has to be `HiltTestApplication` (or one generated with `@CustomTestApplication`) instead of your `@HiltAndroidApp` class. On a device you do that with a custom `AndroidJUnitRunner` whose `newApplication` returns `HiltTestApplication`; on Robolectric with `@Config(application = HiltTestApplication::class)` or `robolectric.properties`.

Each test gets a fresh singleton component, so `@Singleton` objects do not leak between tests. To swap bindings you use `@TestInstallIn`, `@UninstallModules` plus test modules, or `@BindValue`. With KSP, the test processors are added with `kspTest` and `kspAndroidTest`.

### Q12. `@TestInstallIn`, `@UninstallModules` or `@BindValue`: when do you use each?

| Tool | Scope | Build cost | Use for |
| --- | --- | --- | --- |
| `@TestInstallIn(replaces = [ProdModule::class])` | Every test in the compilation | Low: shared generated components | Global fakes: fake network, in-memory DB, fake analytics |
| `@UninstallModules` plus nested `@InstallIn` modules | One test class | Higher: a component tree per class | A test that needs a different graph shape |
| `@BindValue` field | One test class, value set per test | Higher: also a component tree per class | Values the test controls: a fixed clock, a fake flag provider, a recording analytics sink |

My default is `@TestInstallIn` with singleton fakes that the test injects and configures. `@BindValue` is a convenience for the occasional per-test value, and `@UninstallModules` is the exception, because in a large app hundreds of classes with custom components noticeably slow builds.

> [!SENIOR]
> In a modular app I put the `@TestInstallIn` modules in a shared `core:testing` module that feature modules depend on with `testImplementation` and `androidTestImplementation`. That gives every team the same fakes and the same test runner, and prevents each feature inventing its own fake network.

### Q13. What is an integration test on Android, and which ones give the most value?

An integration test exercises several real components together across one seam, replacing only what is outside the process or non-deterministic. On Android the high-value ones are:

1. **Repository with MockWebServer and in-memory Room**: tests caching, sync rules, mapping and error handling together. This protects offline-first behaviour.
2. **Network client with MockWebServer**: JSON contract, interceptors, authenticator, error mapping.
3. **Room DAOs and migrations**: real SQL and real schema evolution.
4. **Workers with work-testing**: retry policy and scheduling.
5. **A screen with its real ViewModel and a fake repository**, on Robolectric with the Compose rule: wiring, state rendering, navigation events.

They catch the bugs unit tests miss (contracts and wiring) at a fraction of the cost of end-to-end tests.

### Q14. What are Gradle Managed Devices and ATD images, and why use them in CI?

Gradle Managed Devices let you declare emulators in the build script (`testOptions.managedDevices.localDevices`), with a device profile, API level and system image source. Gradle downloads the image, creates and boots the emulator, runs the instrumented tests, collects results and shuts it down. The task is `<device>DebugAndroidTest`, or `<group>GroupDebugAndroidTest` for a group.

Benefits: the same command on every laptop and CI agent, no hand-maintained AVDs, reproducible API levels, and built-in sharding. Automated Test Device images (`aosp-atd`, `google-atd`) remove apps and services that tests do not need, so they boot faster and use less CPU, but they are only available for some API levels.

The limits: you still need a machine with virtualisation (KVM on Linux) and enough cores, and emulators are not real devices. For OEM coverage you add a device farm such as Firebase Test Lab for a small nightly suite.

### Q15. How do you shard instrumented tests, and what does the orchestrator add?

Sharding splits the suite across devices that run in parallel. `AndroidJUnitRunner` supports it natively: `-e numShards 4 -e shardIndex 2` runs every test whose hash maps to shard 2. GMD exposes it as `android.experimental.androidTest.numManagedDeviceShards`, and device farms or Flank call the runner with those arguments. Hash-based shards are uneven, so tools that balance by recorded test duration give better wall time.

**Android Test Orchestrator** (`testOptions.execution = "ANDROIDX_TEST_ORCHESTRATOR"`) runs each test in a separate instrumentation process. A crash in one test no longer aborts the rest, and with `clearPackageData=true` each test starts with empty app data, which removes order dependence. The cost is a process start per test, typically a few hundred milliseconds, which sharding pays back.

### Q16. Your Robolectric suite takes 12 minutes. How do you speed it up?

Measure first with the Gradle build scan or test report: is the time in sandbox creation, in a few slow classes, or spread evenly?

Common fixes, in order of payoff:

- **One SDK level** in `robolectric.properties`, and no per-method `@Config(sdk = ...)` outside a dedicated class. Each extra configuration is another sandbox.
- **Parallel forks**: `maxParallelForks` on `Test` tasks, sized to cores, while watching memory, since each fork holds its own sandboxes. Combine with Gradle's parallel project execution in a modular build.
- **Move pure logic out**: tests that do not need Android should not use the Robolectric runner at all.
- **Avoid launching activities** when a composable or a class can be tested directly. `createComposeRule()` with a single composable is far cheaper than launching `MainActivity` and its whole graph.
- **Build cache and test selection**: with Gradle's build cache, unchanged modules do not rerun tests; on pull requests run only modules affected by the change.
- **Heap and GC**: a fork that is close to its heap limit spends its time in GC; raise `maxHeapSize`.

### Q17. A test passes on Robolectric and fails on a device, or the other way round. How do you reason about it?

The difference is almost always one of four things:

1. **Timing**: Robolectric's main looper is simulated while background threads are real; on a device both are real. A race that the paused looper hides shows up on the device, or a test that assumes immediate execution passes only in legacy mode.
2. **Fidelity gap**: native code, WebView, rendering, input dispatch, or a system service whose shadow is simpler than the real thing.
3. **Environment**: animations on the device, a different SQLite version, a real permission dialog, real locale and fonts, leftover app data.
4. **State**: static state carried across tests in the Robolectric sandbox, or data left on the device between tests without the orchestrator.

My process: reproduce with the smallest test, add logging of thread names and timestamps, check whether the code depends on something Robolectric simulates, and fix the root cause rather than adding `idle()` or sleeps until it passes. If the behaviour is platform-specific, the right fix may be to keep that test device-only and document why.

> [!SENIOR]
> I treat a Robolectric and device disagreement as a signal about the design, not the test. Code that only works when the main looper runs things in a particular order usually has a hidden dependency on threading, and making that explicit with injected dispatchers or executors fixes both the flakiness and a real production race.

### Q18. Design the integration test layer for an offline-first feature module.

Goal: prove that the feature shows cached data, refreshes it, survives failures and schema changes, without a device in the pull request loop.

- **DAO tests** (Robolectric, in-memory Room): queries with logic and `Flow` re-emission.
- **Migration tests** (device in CI, optionally Robolectric too): every migration plus the full chain.
- **API tests** (JVM, MockWebServer): contract fixtures, request shape, error mapping, auth.
- **Repository tests** (Robolectric, MockWebServer and in-memory Room together): cache then network, failure keeps cache, pagination cursor stored, prune rules, conflict rules for local edits.
- **Worker tests** (Robolectric, work-testing): retry policy with `TestListenableWorkerBuilder`, unique periodic sync with the `TestDriver`.
- **Screen test** (Robolectric, Compose rule, real ViewModel, fake repository): loading, content, empty, error with retry.
- **Shared infrastructure** in `core:testing`: `MainDispatcherRule`, MockWebServer helper that loads fixtures, an in-memory database factory, Hilt `@TestInstallIn` modules.

The one device test I keep for this feature is a smoke test on a managed device that starts the app offline with a pre-populated database and checks the screen renders, because it covers process start, real SQLite and real rendering together.

## Problem solving

### Problem 1: Make this flaky Robolectric test reliable

This test passes alone and fails about one run in ten in CI:

```kotlin
@RunWith(AndroidJUnit4::class)
class SearchViewModelRobolectricTest {
    @Test
    fun `typing triggers a search after debounce`() {
        ServiceLocator.api = FakeSearchApi(results = listOf("kotlin"))
        val vm = SearchViewModel()                     // reads ServiceLocator.api, debounces on Dispatchers.Default
        vm.onQueryChanged("kot")
        Thread.sleep(400)                              // debounce is 300 ms
        assertThat(vm.state.value.results).containsExactly("kotlin")
    }
}
```

#### Solution

Three problems:

1. **Global state**: `ServiceLocator.api` lives in the sandbox across tests. Another test that sets it to a different fake, or leaves it set, changes this test's behaviour depending on order.
2. **Racing real time**: the debounce runs on a real background thread, so the test only passes if that thread gets there within the 100 ms margin, which a loaded CI machine does not guarantee. Moving the debounce to `Dispatchers.Main` without changing the test would make it fail every time: on Robolectric that is the paused main looper, whose clock does not move with `Thread.sleep`.
3. **No control over the dispatcher**: the test cannot advance the debounce deterministically.

Fixed version: inject the dependency, debounce in `viewModelScope`, replace `Main` with a test dispatcher, use virtual time. This no longer needs Robolectric at all, so it moves to a plain JVM test.

```kotlin
class SearchViewModelTest {

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule(StandardTestDispatcher())

    @Test
    fun `typing triggers a search after debounce`() = runTest {
        val vm = SearchViewModel(api = FakeSearchApi(results = listOf("kotlin")))

        vm.onQueryChanged("kot")
        advanceTimeBy(299)
        runCurrent()
        assertThat(vm.state.value.results).isEmpty()      // still debouncing

        advanceTimeBy(1)
        runCurrent()
        assertThat(vm.state.value.results).containsExactly("kotlin")
    }
}
```

The test runs in milliseconds, cannot be affected by other tests, and asserts both sides of the debounce boundary. The general lesson: a Robolectric test that needs `Thread.sleep` is almost always testing the wrong layer or missing an injected dispatcher.

### Problem 2: Point the real Hilt graph at MockWebServer

You want instrumented end-to-end tests of the article screen that use the real repository, real Room and real Retrofit, but a local server instead of the backend. The production module provides the base URL from `BuildConfig`. Design the test wiring.

#### Solution

Separate the base URL into its own binding, replace only that binding in tests, and keep one server for the whole test process, because Hilt creates a new singleton component for every test.

```kotlin
// Production
@Qualifier annotation class BaseUrl

@Module
@InstallIn(SingletonComponent::class)
object BaseUrlModule {
    @Provides @BaseUrl
    fun baseUrl(): HttpUrl = BuildConfig.API_URL.toHttpUrl()
}

// core/testing: one server for the test process, started lazily off the main thread.
object TestServer {
    val server: MockWebServer by lazy {
        MockWebServer().apply {
            dispatcher = FixtureDispatcher()          // maps paths to JSON files in test resources
            start()
        }
    }
}

@Module
@TestInstallIn(components = [SingletonComponent::class], replaces = [BaseUrlModule::class])
object TestBaseUrlModule {
    @Provides @BaseUrl
    fun baseUrl(): HttpUrl = runBlocking(Dispatchers.IO) { TestServer.server.url("/") }
}

class FixtureDispatcher : Dispatcher() {
    private val overrides = ConcurrentHashMap<String, MockResponse>()

    fun override(path: String, response: MockResponse) { overrides[path] = response }
    fun reset() = overrides.clear()

    override fun dispatch(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        overrides[path]?.let { return it }
        val file = "fixtures${path.replace('/', '_')}.json"
        val body = javaClass.classLoader?.getResource(file)?.readText()
            ?: return MockResponse.Builder().code(404).build()
        return MockResponse.Builder().addHeader("Content-Type", "application/json").body(body).build()
    }
}
```

Design choices:

- **Replace the smallest binding.** Only the URL changes; OkHttp, interceptors, Retrofit, Room and the repository are production code, so the test covers the real wiring.
- **A dispatcher, not a queue**, because the app makes several requests at start in an order the test does not control. Tests override single paths for error cases (`override("/v1/articles", MockResponse.Builder().code(503).build())`) and call `reset()` in `@After`.
- **Starting the server off the main thread**: binding a socket on the main thread triggers `NetworkOnMainThreadException` under StrictMode on a device. Calling `url()` forces the lazy start, which is why it runs on `Dispatchers.IO`.
- **Cleartext**: the server is `http://localhost`, so the debug or test network security config must allow cleartext to localhost; production config stays strict.
- **Room**: if tests need isolation, also `@TestInstallIn`-replace the database module with an in-memory database, so each test gets a fresh one with Hilt's per-test singleton component.

Trade-off: these tests are slower than Robolectric ones and need a device, so keep them to the critical flows (a dozen, not hundreds), and keep exhaustive edge cases in the Robolectric repository tests.

### Problem 3: Cut an instrumented suite from 55 minutes to under 15

A team has 1,400 instrumented tests on one emulator in CI, taking 55 minutes, with about 3% of runs failing on unrelated tests. What do you change?

#### Solution

Work on three axes: fewer tests on the device, more parallelism, more isolation.

1. **Move tests down the pyramid.** Audit what the device tests check. Typically most are screen-state tests with fakes that run fine under Robolectric with the Compose rule, and logic tests that never needed a device. Moving them is the biggest win: if 1,000 of 1,400 move, the device suite is 400 tests.
2. **Shard on managed devices.** Define a GMD group with ATD images where the API level allows, and shard: with 400 tests and four shards, each shard runs about 100. Balance shards by recorded duration if the tool supports it, because a single slow class can dominate a hash-based shard.
3. **Isolate with the orchestrator and `clearPackageData`** so a crash or leftover state in one test stops failing others. This addresses much of the 3% "unrelated failure" rate.
4. **Disable animations** on the managed devices (`testOptions.animationsDisabled = true`) and remove `Thread.sleep` in favour of idling resources and Compose waits.
5. **Split by trigger.** Pull requests run Robolectric plus a smoke subset on devices (tagged with a custom annotation and filtered with `-e annotation`); the full device suite runs on merge to main and nightly, with results tracked per test so flaky ones are quarantined with an owner and a deadline.
6. **Cache system images and the AVD** between CI runs so emulator setup is not repaid each time.

A realistic outcome is a pull request loop of a few minutes of Robolectric plus a short device smoke run, and a full device run on main under 15 minutes. State the trade-off explicitly: the full device suite no longer blocks every pull request, so a device-only regression can land and be caught on main within the hour; the team accepts that in exchange for a fast loop, with a clear owner for fixing main.

## Recap

- Robolectric runs real AOSP framework code on the JVM in a sandbox, replacing native and system-service parts with shadows; it is a simulated device, not a mock.
- Paused looper mode is the default: main-thread work runs only when the looper is idled, and its clock is simulated, so never `Thread.sleep` in Robolectric tests.
- Keep one SDK level per module in `robolectric.properties`; each extra `@Config` combination costs a new sandbox. Robolectric 4.17 supports API 37, 4.18 needs minSdk 24, and SDK 36+ needs JDK 21.
- Integration tests replace only what is outside the process: in-memory Room, MockWebServer for the backend, a test WorkManager, swapped Hilt bindings.
- Room tests use `Room.inMemoryDatabaseBuilder`; migrations use exported schemas plus `MigrationTestHelper.createDatabase` and `runMigrationsAndValidate`, and a full chain test from the oldest shipped version.
- MockWebServer (`mockwebserver3` in OkHttp 5) exercises the real converter, interceptors, authenticator and timeouts; use a dispatcher for concurrent calls.
- WorkManager: `TestListenableWorkerBuilder` for worker logic, `WorkManagerTestInitHelper` with `SynchronousExecutor` and `TestDriver` for scheduling.
- Hilt: `@HiltAndroidTest`, `HiltAndroidRule(order = 0)`, `HiltTestApplication` via a custom runner; prefer `@TestInstallIn`, because `@UninstallModules`, nested modules and `@BindValue` each cost a generated component per class.
- Gradle Managed Devices, ATD images, sharding and the Test Orchestrator make a small, curated device suite fast and isolated in CI.
