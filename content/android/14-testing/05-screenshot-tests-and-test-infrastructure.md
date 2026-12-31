---
title: Screenshot Tests & Test Infrastructure
summary: "How Paparazzi, Roborazzi and Compose Preview Screenshot Testing render and compare images, how to choose one and keep it deterministic on CI, and the infrastructure around a test suite: data builders, coverage with Kover or JaCoCo, shared test code in a modular app, and what to test at each level for a 20-person team."
level: senior
tags: [android, kotlin, testing, screenshot-testing, paparazzi, roborazzi, kover, jacoco, test-fixtures, modularization]
checked: 2026-12-23
---

## Overview

A screenshot test renders a piece of UI to an image and compares it with a **golden** (reference) image committed to the repository. If the pixels differ beyond a threshold, the test fails and produces a diff image. It catches what assertions do not: a padding change, a wrong colour token, text that truncates at 200% font scale, an RTL layout that mirrors incorrectly, a dark theme with unreadable contrast.

On Android there are three mainstream JVM tools, and choosing between them is a common senior question:

- **Paparazzi** (Cash App): renders with **LayoutLib**, the same engine Android Studio uses for previews, without an emulator or Robolectric.
- **Roborazzi**: captures through **Robolectric** with native graphics, so it can screenshot after real interactions in Compose or Espresso style tests.
- **Compose Preview Screenshot Testing** (Google): turns `@Preview` composables annotated with `@PreviewTest` into screenshot tests, rendered with LayoutLib, now moving into AGP test suites.

The second half of this page is the infrastructure that makes any test suite sustainable as a team grows: test data builders, code coverage with Kover or JaCoCo, sharing fakes and rules across modules with test fixtures or a `core:testing` module, convention plugins, and a clear answer to "what do we test at which level". Interviewers at lead level care about this more than about any single API.

## How it works under the hood

### The record, verify, compare loop

Every screenshot tool has the same three operations:

```mermaid
flowchart LR
  C["Composable or View with fixed inputs"] --> R["Render to bitmap"]
  R --> M{"Mode"}
  M -->|"record"| G["Write golden PNG to the repo"]
  M -->|"verify"| D["Diff against golden"]
  M -->|"compare"| CMP["Write diff images, never fail"]
  D -->|"within threshold"| P["Pass"]
  D -->|"beyond threshold"| F["Fail with diff image in the report"]
```

- **Record** writes new goldens. A developer runs it when a visual change is intended, and the new PNGs go into the pull request where reviewers see the change.
- **Verify** renders and compares. CI runs this on every pull request.
- **Compare** produces diff images without failing, useful for reviewing a large redesign.

The comparison is pixel-based with a tolerance, expressed as a maximum percentage of differing pixels or a per-pixel colour distance, depending on the tool.

### Three rendering engines

| | Paparazzi | Roborazzi | Compose Preview Screenshot Testing |
| --- | --- | --- | --- |
| Engine | LayoutLib, in the test JVM | Robolectric with `@GraphicsMode(NATIVE)` | LayoutLib |
| Test shape | JUnit rule, `paparazzi.snapshot { }` | Any Robolectric test, `captureRoboImage()` on a node, view or composable | `@PreviewTest` on `@Preview` functions in a `screenshotTest` source set |
| Interactions before capture | No (render only) | Yes: click, type, scroll, then capture | No |
| Views and Compose | Both | Both | Compose only |
| Status (December 2026) | 1.3.x stable, 2.0 in alpha (needs Java 21) | Stable, frequent releases | Alpha, experimental |
| Typical use | Design system components, static screens | Screens in specific states after interaction, Now in Android style | Teams already curating previews |

**LayoutLib** is the Android framework compiled for the desktop JVM with a desktop graphics backend. It is fast and needs no Robolectric sandbox, but it renders only: there is no real `Looper`, no input dispatch and limited platform services, so code that needs a working activity, a `ViewModel` from a real owner or interaction does not fit.

**Robolectric native graphics** runs Android's real drawing code (Skia-based, through Robolectric's native runtime) inside the sandbox. Because the whole Robolectric environment is there, you can launch activities, use the Compose test rule, perform clicks and then capture. It is slower per test than LayoutLib and inherits Robolectric's setup cost.

Both are JVM renderers, so their output is close to, but not identical to, a device. Font rasterisation, anti-aliasing and some effects (blur, shadows, hardware layers) can differ. That is fine: screenshot tests detect **changes**, they do not certify that a device looks identical.

### Paparazzi

A JUnit 4 rule creates a LayoutLib environment for a `DeviceConfig` (screen size, density, font scale, night mode, locale) and a theme. `snapshot {}` renders a composable, `snapshot(view)` a View. Goldens live under `src/test/snapshots/images`. Gradle tasks are `recordPaparazziDebug` and `verifyPaparazziDebug`. The 2.0 alphas move to newer LayoutLib versions, adopt the framework's real window and render model (dialogs and popups become real windows), add setup and teardown hooks so it is not tied to JUnit 4, and require consumers to build on Java 21.

### Roborazzi

Roborazzi adds capture functions to Robolectric tests:

- `composeRule.onRoot().captureRoboImage()` or any `SemanticsNodeInteraction`,
- `onView(...).captureRoboImage()` for Views,
- `captureRoboImage { MyComposable() }` for a composable without a rule.

It requires `@GraphicsMode(GraphicsMode.Mode.NATIVE)` and works best with device qualifiers such as `RobolectricDeviceQualifiers.Pixel7`. The Gradle plugin adds `recordRoborazziDebug`, `verifyRoborazziDebug`, `compareRoborazziDebug` and `verifyAndRecordRoborazziDebug`. It can also **generate** screenshot tests for every `@Preview` in chosen packages, so previews become tests with no hand-written test classes. Now in Android, Google's reference app, uses Roborazzi.

### Compose Preview Screenshot Testing

Google's tool takes previews you already have. You put `@Preview` functions annotated with `@PreviewTest` in a `screenshotTest` source set, run an update task to record references, and a validate (or test) task to compare, with an HTML report. Because it uses the same LayoutLib renderer as Android Studio previews, what you see in the IDE is what the test captures.

It is still alpha and experimental. The standalone Gradle plugin (`com.android.compose.screenshot`, last at 0.0.1-alpha16) is marked as no longer maintained; Google now recommends **AGP test suites** with AGP 9.5 or later, where you declare a screenshot test suite in `testOptions` and get tasks such as `updateDebugScreenshotTestDefaultTestSuite` and `testDebugScreenshotTestDefaultTestSuite`, with Configuration Cache support. A module-level `imageDifferenceThreshold` sets the tolerance.

### Determinism: why screenshot tests flake

A screenshot test is only useful if the same code always produces the same pixels. Sources of variation:

| Source | Example | Fix |
| --- | --- | --- |
| Host machine | Golden recorded on an arm64 Mac, verified on x86 Linux CI; font hinting and anti-aliasing differ | Record and verify on the same CI image; let developers trigger recording on CI |
| JDK and renderer version | Upgrading LayoutLib, Robolectric or the JDK shifts pixels | Upgrade in a dedicated PR that re-records everything |
| Time and randomness | "2 minutes ago", random avatars, shuffled lists | Inject a fixed clock and seeded data |
| Animations | Capture mid-transition, blinking cursor | Disable animations, `mainClock.autoAdvance = false` and settle, hide cursors |
| Async images | Coil loads from network or cache, sometimes after capture | Fake image loader or deterministic placeholders in tests |
| Dynamic colour and system state | Material You colours from the wallpaper | Use the static brand scheme in tests |
| Locale and fonts | Default locale of the CI machine, downloadable fonts | Set locale explicitly, bundle fonts |

The single most important rule: **goldens must be produced by the same environment that verifies them**. Teams that let each developer record locally end up with goldens that fail on CI for reasons nobody can see.

### Thresholds

A threshold of zero is the strictest and catches one-pixel regressions, but turns renderer noise into failures. A large threshold hides real changes: a 1% threshold on a full screen can ignore a small button changing colour. Practical approach: keep a small threshold (a fraction of a percent of pixels) and make the environment deterministic, rather than raising the threshold to absorb noise. Screenshot components and small regions rather than whole screens where possible, because the same pixel change is a larger percentage of a small image.

### Storing goldens

Goldens are binary files that change with every visual change. A design system with 200 components times 6 configurations is 1,200 PNGs. Options:

- **Git LFS**: keeps the main history small; requires LFS on CI checkouts (`lfs: true`) and on developer machines.
- **Plain Git** with small, cropped images: acceptable for small suites.
- **External storage** keyed by commit: possible but adds tooling; most teams use LFS.

Review goldens in the pull request like code: the diff image is the review artefact. Tools and CI can post the before, after and diff as a comment.

### Test data builders

Tests need objects. Three common approaches:

- **Inline construction**: `Order("1", OrderStatus.Placed, listOf(...), Instant.parse(...), Customer(...))` everywhere. Every constructor change breaks every test, and the reader cannot tell which values matter.
- **Shared fixtures** (`val SAMPLE_ORDER = ...`): one object reused by many tests. Tests start depending on incidental values, and changing the fixture breaks unrelated tests.
- **Builders with defaults**: `anOrder(status = Cancelled)`. Every field has a sensible default, each test states only what it cares about, and a constructor change is fixed in one place. In Kotlin, a top-level function with default arguments, plus `copy`, is usually enough; a small DSL helps for deep trees.

Builders belong to the module that owns the model, exposed to other modules' tests through test fixtures or a testing module.

### Code coverage: Kover and JaCoCo

Coverage tools instrument bytecode: they insert probes at branches and lines, run the tests, and record which probes fired.

- **JaCoCo** is the JVM standard. AGP integrates it: `enableUnitTestCoverage = true` and `enableAndroidTestCoverage = true` on a build type give tasks such as `createDebugUnitTestCoverageReport` and `createDebugAndroidTestCoverageReport` (device tests write coverage files on the device that AGP pulls).
- **Kover** (JetBrains) is Kotlin-aware: it understands inline functions, default argument stubs and other compiler-generated code better, and has a simpler Gradle DSL for filters, verification rules and multi-module aggregation. Its Android support creates report tasks per build variant (`koverHtmlReportDebug`, `koverXmlReportDebug`, `koverVerifyDebug`). Kover can also use JaCoCo as its engine.

What to exclude: generated code (Hilt factories and components, Room `_Impl`, `ComposableSingletons`), previews, DI modules, `BuildConfig`. Without exclusions the number is meaningless.

Coverage measures what ran, not what was checked. A test with no assertions gives full coverage. Use coverage to find untested areas and to gate **new** code (diff coverage on a pull request), not as a team target to maximise.

### Sharing test code in a modular app

In a modular app every feature needs the same fakes, rules and builders. Options:

| Approach | What it is | Strengths | Weaknesses |
| --- | --- | --- | --- |
| Gradle `testFixtures` | A `testFixtures` source set next to `main`; consumers use `testImplementation(testFixtures(project(":core:data")))` | Fakes live next to the interface they fake; can see `internal` types of the same module with recent Kotlin plugins | Android support arrived late; Kotlin sources needed an experimental flag in AGP 8.x, so check your AGP version |
| `core:testing` module | A normal library module with rules, runners, `@TestInstallIn` modules | Simple, works everywhere, used by Now in Android | One big module tends to depend on everything |
| `core:data-test` style modules | A test module per production module (`:core:data` plus `:core:data-test`) | Fine-grained dependencies, fakes beside their interfaces | More modules to maintain |

```mermaid
flowchart TD
  F1["feature:home tests"] --> T["core:testing: rules, runner, dispatcher rule"]
  F2["feature:checkout tests"] --> T
  F1 --> DT["core:data-test: FakeArticleRepository, builders"]
  F2 --> DT
  DT --> D["core:data: interfaces and models"]
  T --> DT
```

Whichever you pick, apply test configuration through **convention plugins** (`build-logic`), so every module gets the same runner, JUnit setup, Robolectric options, Kover filters and test dependencies, and a new module is tested correctly by default.

### What to test at each level

For an app built by around 20 engineers in several feature teams, a workable split:

| Level | Runs on | What it covers | Rough share |
| --- | --- | --- | --- |
| Unit (JVM) | Every PR, seconds | Use cases, ViewModels with fakes, reducers, mappers, validation, formatting | The large majority of tests |
| Integration | Every PR, Robolectric or JVM | DAOs and migrations, API contract with MockWebServer, repositories, workers, Hilt wiring | A solid layer per data source |
| Screen | Every PR, Robolectric | Stateless screens per state, route wiring, accessibility checks | A handful per screen |
| Screenshot | Every PR, JVM | Design system components across themes and font scales, key screens per state | Components exhaustively, screens selectively |
| Journey (device) | Merge and nightly, managed devices | 10 to 30 critical flows end to end | Small and curated |
| Manual and exploratory | Before release | New features, accessibility with TalkBack, OEM devices | Targeted |

```mermaid
flowchart TD
  J["Journeys on devices: 10 to 30"] --- S["Screen and screenshot tests on the JVM"]
  S --- I["Integration: Room, MockWebServer, WorkManager, Hilt"]
  I --- U["Unit tests: ViewModels, use cases, mappers"]
```

## Code examples

### Paparazzi for design system components

```kotlin
// designsystem/build.gradle.kts
plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.paparazzi)   // app.cash.paparazzi
}
```

```kotlin
class PrimaryButtonScreenshotTest {

    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5,
        theme = "android:Theme.Material.Light.NoActionBar",
        maxPercentDifference = 0.1,          // percent of pixels, kept small on purpose
    )

    @Test
    fun enabled() = paparazzi.snapshot {
        AppTheme { PrimaryButton(text = "Pay now", onClick = {}) }
    }

    @Test
    fun disabledWithLongLabel() = paparazzi.snapshot {
        AppTheme {
            PrimaryButton(
                text = "Continue to payment with a very long label that must wrap",
                onClick = {},
                enabled = false,
            )
        }
    }

    @Test
    fun darkTheme() = paparazzi.snapshot {
        AppTheme(darkTheme = true) { PrimaryButton(text = "Pay now", onClick = {}) }
    }
}
```

```bash
./gradlew :designsystem:recordPaparazziDebug   # writes goldens to src/test/snapshots/images
./gradlew :designsystem:verifyPaparazziDebug   # CI: fails with diffs in build/paparazzi/failures
```

Each test is a pure render of a component with fixed inputs, which is exactly what LayoutLib is good at. Pass the theme as a parameter of `AppTheme` rather than depending on the system night mode, so the test controls it.

### Roborazzi after an interaction

```kotlin
// feature/checkout/build.gradle.kts
plugins {
    alias(libs.plugins.roborazzi)   // io.github.takahirom.roborazzi
}

roborazzi {
    outputDir.set(file("src/test/screenshots"))   // goldens live in the repo, not in build/
}

dependencies {
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.androidx.compose.ui.test.junit4)
}
```

```kotlin
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = RobolectricDeviceQualifiers.Pixel7)
class CheckoutScreenScreenshotTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun invalidCard_showsInlineError() {
        composeRule.setContent {
            AppTheme { CheckoutRoute(viewModel = CheckoutViewModel(FakePaymentRepository())) }
        }

        composeRule.onNodeWithTag("checkout:card").performTextReplacement("4242")
        composeRule.onNodeWithTag("checkout:pay").performClick()

        composeRule.onRoot().captureRoboImage()   // file name derived from test class and method
    }

    @Test
    @Config(qualifiers = "+night")
    fun invalidCard_dark() {
        composeRule.setContent {
            AppTheme(darkTheme = true) { CheckoutRoute(viewModel = CheckoutViewModel(FakePaymentRepository())) }
        }
        composeRule.onNodeWithTag("checkout:card").performTextReplacement("4242")
        composeRule.onNodeWithTag("checkout:pay").performClick()

        composeRule.onNodeWithTag("checkout:form").captureRoboImage()   // crop to the region that matters
    }
}
```

```bash
./gradlew :feature:checkout:recordRoborazziDebug
./gradlew :feature:checkout:verifyRoborazziDebug
./gradlew :feature:checkout:compareRoborazziDebug   # diff images without failing
```

This is the case Paparazzi cannot cover: the error state only appears after typing and pressing Pay. Capturing a node rather than the root keeps the image small, so the threshold means something.

### Generating screenshot tests from previews with Roborazzi

```kotlin
// designsystem/build.gradle.kts
roborazzi {
    generateComposePreviewRobolectricTests {
        enable = true
        packages = listOf("com.example.designsystem")   // previews in these packages become tests
        // Private previews are skipped unless includePrivatePreviews = true. The generated tests also need
        // the roborazzi-compose-preview-scanner-support and ComposablePreviewScanner test dependencies.
    }
}
```

```kotlin
@Preview(name = "Light")
@Preview(name = "Dark", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Preview(name = "Font 200%", fontScale = 2f)
@Composable
fun TagChipPreview(@PreviewParameter(TagChipStates::class) state: TagChipState) {
    AppTheme { TagChip(state) }
}

class TagChipStates : PreviewParameterProvider<TagChipState> {
    override val values = sequenceOf(
        TagChipState(label = "Kotlin", selected = false),
        TagChipState(label = "Kotlin", selected = true),
        TagChipState(label = "A label long enough to truncate", selected = false),
    )
}
```

Previews already enumerate the interesting states; generating tests from them means the gallery developers look at in the IDE is also the regression suite. The cost is that every preview becomes a golden, so keep previews deliberate.

### Compose Preview Screenshot Testing with AGP test suites

```text
# gradle.properties
android.experimental.enableScreenshotTest=true
android.experimental.testSuiteSupport=true
```

```kotlin
// designsystem/build.gradle.kts (AGP 9.5 or later, experimental DSL)
android {
    testOptions {
        screenshotTests.create("screenshotTest") {
            engineVersion = "0.0.1-alpha16"
            targetVariants.add("debug")
            dependencies {
                implementation(libs.androidx.compose.ui.tooling)
                implementation("com.android.tools.screenshot:screenshot-validation-api:0.0.1-alpha16")
            }
        }
    }
}
```

```kotlin
// designsystem/src/screenshotTest/kotlin/com/example/designsystem/PrimaryButtonPreviews.kt
@PreviewTest
@Preview(showBackground = true)
@Preview(showBackground = true, uiMode = Configuration.UI_MODE_NIGHT_YES)
@Composable
fun PrimaryButtonPreviewTest() {
    AppTheme { PrimaryButton(text = "Pay now", onClick = {}) }
}
```

```bash
./gradlew :designsystem:updateDebugScreenshotTestDefaultTestSuite   # record references
./gradlew :designsystem:testDebugScreenshotTestDefaultTestSuite     # verify, HTML report under build/reports/tests
```

The older standalone setup applied the `com.android.compose.screenshot` plugin and used `updateDebugScreenshotTest` and `validateDebugScreenshotTest`; it still appears in many projects but is no longer maintained. Because the whole tool is alpha, pin versions and expect DSL changes.

### A deterministic screenshot wrapper

```kotlin
/** Wrap every screenshot in fixed theme, font scale, layout direction and time. Set the locale in the test's device configuration. */
@Composable
fun ScreenshotHost(
    darkTheme: Boolean = false,
    fontScale: Float = 1f,
    layoutDirection: LayoutDirection = LayoutDirection.Ltr,
    now: Instant = Instant.parse("2026-06-01T09:00:00Z"),
    content: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    CompositionLocalProvider(
        LocalDensity provides Density(density.density, fontScale),
        LocalLayoutDirection provides layoutDirection,
        LocalClock provides Clock.fixed(now, ZoneOffset.UTC),     // app-defined local used by "x minutes ago"
        LocalInspectionMode provides true,                       // components switch to static placeholders
    ) {
        AppTheme(darkTheme = darkTheme, dynamicColor = false) {  // never wallpaper-based colours in tests
            Surface { content() }
        }
    }
}

@Composable
fun Avatar(url: String?, modifier: Modifier = Modifier) {
    if (LocalInspectionMode.current || url == null) {
        // Deterministic in previews and screenshots: no network, no cache timing.
        Image(painterResource(R.drawable.avatar_placeholder), contentDescription = null, modifier = modifier)
    } else {
        AsyncImage(model = url, contentDescription = null, modifier = modifier)
    }
}
```

The content-side sources of variation in the table above become parameters with fixed defaults; fix the locale in the tool's configuration (a Robolectric qualifier or Paparazzi's `DeviceConfig`). Image loaders are the most common cause of "blank on CI, fine locally" screenshots; image libraries such as Coil also offer preview or test hooks that return a fixed image in inspection mode.

### Running screenshot tests in CI

```yaml
# .github/workflows/screenshots.yml
name: screenshots
on:
  pull_request:
  workflow_dispatch:
    inputs:
      record:
        description: "Re-record goldens on CI and push them to the branch"
        type: boolean
        default: false

jobs:
  screenshots:
    runs-on: ubuntu-latest            # the only environment that records or verifies
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v7
        with:
          lfs: true                   # goldens are stored in Git LFS
          ref: ${{ github.head_ref || github.ref }}
      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: "21"
      - uses: gradle/actions/setup-gradle@v6

      - name: Verify
        if: ${{ !inputs.record }}
        run: ./gradlew verifyRoborazziDebug --continue

      - name: Record and commit
        if: ${{ inputs.record }}
        run: |
          ./gradlew recordRoborazziDebug
          git config user.name "ci-bot"
          git config user.email "ci-bot@users.noreply.example.com"
          git add -A -- '*src/test/screenshots/*'
          git commit -m "Update screenshot goldens" || echo "No changes"
          git push

      - name: Upload diffs
        if: failure()
        uses: actions/upload-artifact@v7
        with:
          name: screenshot-diffs
          path: "**/build/outputs/roborazzi/**"
```

The design point is in the comments: recording happens on the same Linux image that verifies, triggered by a developer on their branch, and the bot's commit puts the new goldens into the pull request for review. One GitHub detail: a push made with the default `GITHUB_TOKEN` does not start another workflow run, so push with a GitHub App token (or re-run the checks) to get verify to run on the new goldens.

### Test data builders

```kotlin
// core/model test fixtures: builders with defaults for every field.
fun aCustomer(
    id: String = "customer-1",
    name: String = "Ada Lovelace",
    tier: CustomerTier = CustomerTier.Standard,
) = Customer(id = id, name = name, tier = tier)

fun aLineItem(
    sku: String = "sku-1",
    quantity: Int = 1,
    unitPrice: Money = Money.of(1_000, "GBP"),
) = LineItem(sku = sku, quantity = quantity, unitPrice = unitPrice)

fun anOrder(
    id: String = "order-1",
    status: OrderStatus = OrderStatus.Placed,
    customer: Customer = aCustomer(),
    items: List<LineItem> = listOf(aLineItem()),
    placedAt: Instant = Instant.parse("2026-01-01T10:00:00Z"),
) = Order(id = id, status = status, customer = customer, items = items, placedAt = placedAt)

// A tiny DSL for deep trees, built on the same defaults.
class OrderBuilder {
    var status: OrderStatus = OrderStatus.Placed
    var customer: Customer = aCustomer()
    private val items = mutableListOf<LineItem>()
    fun item(sku: String, quantity: Int = 1, pence: Long = 1_000) {
        items += aLineItem(sku = sku, quantity = quantity, unitPrice = Money.of(pence, "GBP"))
    }
    fun build() = anOrder(status = status, customer = customer, items = items.ifEmpty { listOf(aLineItem()) })
}

fun order(block: OrderBuilder.() -> Unit): Order = OrderBuilder().apply(block).build()

class RefundPolicyTest {
    @Test
    fun `gold customers get a full refund on cancelled orders`() {
        val order = order {
            status = OrderStatus.Cancelled
            customer = aCustomer(tier = CustomerTier.Gold)
            item("sku-1", quantity = 2, pence = 2_500)
        }

        assertThat(RefundPolicy().refundFor(order)).isEqualTo(Money.of(5_000, "GBP"))
    }
}
```

The test states exactly the three facts the rule depends on: cancelled, gold, total of 50 pounds. Everything else is a default that nobody needs to read. When `Order` gains a field, one builder changes.

### Coverage with Kover

```kotlin
// build-logic: applied to every Android module by a convention plugin
plugins {
    id("org.jetbrains.kotlinx.kover")
}

kover {
    reports {
        filters {
            excludes {
                classes(
                    "*_Factory", "*_Factory\$*", "*_MembersInjector",   // Dagger and Hilt
                    "Hilt_*", "*_HiltModules*", "hilt_aggregated_deps.*",
                    "*_Impl", "*_Impl\$*",                               // Room
                    "*ComposableSingletons*",                            // Compose compiler
                    "*.BuildConfig",
                )
                annotatedBy(
                    "androidx.compose.ui.tooling.preview.Preview",
                    "dagger.Module",
                )
            }
        }
        verify {
            rule {
                minBound(60)                 // a floor to catch collapse, not a target
            }
        }
    }
}
```

```kotlin
// Root or :coverage module aggregates every module into one report.
dependencies {
    kover(project(":core:data"))
    kover(project(":feature:checkout"))
    kover(project(":feature:home"))
}
```

```bash
./gradlew koverHtmlReportDebug koverXmlReportDebug   # per variant reports
./gradlew koverVerifyDebug                           # fails the build below the floor
```

The XML report feeds a diff-coverage check in CI, which comments on lines added in the pull request that no test executed. That is a far better signal than a global percentage.

### Coverage with JaCoCo through AGP

```kotlin
android {
    buildTypes {
        debug {
            enableUnitTestCoverage = true        // JVM and Robolectric tests
            enableAndroidTestCoverage = true     // instrumented tests on a device
        }
    }
}
```

```bash
./gradlew :app:createDebugUnitTestCoverageReport
./gradlew :app:createDebugAndroidTestCoverageReport   # needs a connected device or emulator
```

JaCoCo is the choice when the organisation already has JaCoCo-based tooling, or when you need coverage from device tests, which Kover does not support. AGP reports each kind of test separately; one merged number usually takes a `JacocoReport` task of your own. Kover is usually nicer for Kotlin-heavy, multi-module JVM test coverage.

### Shared test code: test fixtures and a testing module

```kotlin
// core/data/build.gradle.kts
android {
    testFixtures {
        enable = true
    }
}

dependencies {
    testFixturesImplementation(libs.kotlinx.coroutines.core)
}
```

```kotlin
// core/data/src/testFixtures/kotlin/com/example/data/FakeArticleRepository.kt
class FakeArticleRepository : ArticleRepository {
    private val articles = MutableStateFlow<List<Article>>(emptyList())
    var refreshResult: Result<Unit> = Result.success(Unit)

    override fun observe(): Flow<List<Article>> = articles
    override suspend fun refresh(): Result<Unit> = refreshResult

    fun emit(vararg items: Article) { articles.value = items.toList() }
}
```

```kotlin
// feature/home/build.gradle.kts
dependencies {
    testImplementation(testFixtures(project(":core:data")))
    testImplementation(project(":core:testing"))   // MainDispatcherRule, HiltTestRunner, TestInstallIn modules
}
```

```kotlin
// build-logic/convention/src/main/kotlin/AndroidTestConventionPlugin.kt
class AndroidTestConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        extensions.configure<LibraryExtension> {
            defaultConfig {
                testInstrumentationRunner = "com.example.testing.HiltTestRunner"
            }
            testOptions {
                unitTests.isIncludeAndroidResources = true
                animationsDisabled = true
            }
        }
        tasks.withType<Test>().configureEach {
            maxParallelForks = (Runtime.getRuntime().availableProcessors() / 2).coerceAtLeast(1)
            maxHeapSize = "2g"
        }
        dependencies {
            add("testImplementation", project(":core:testing"))
            add("androidTestImplementation", project(":core:testing"))
        }
    }
}
```

The fake lives next to the interface it implements, so it changes in the same pull request as the interface. The convention plugin means a new feature module gets the runner, Robolectric resources, parallel forks and the testing module without anyone remembering to add them.

## Pitfalls and interview traps

> [!TRAP]
> **"Screenshot tests replace UI tests."** They check how something looks in a given state; they do not check that a click sends the right event or that state transitions are correct. Use screen tests with assertions for behaviour and screenshot tests for appearance. A screenshot of a loading spinner after pressing Pay does not prove the payment request was sent.

> [!TRAP]
> **Recording goldens on developer laptops.** Different OS, CPU architecture, JDK and fonts produce slightly different pixels, so CI fails on goldens that "look identical". Record and verify in one environment, usually the CI Linux image, and give developers a way to trigger recording there.

> [!TRAP]
> **Raising the threshold to fix flakiness.** A generous threshold on full-screen images hides real regressions, such as a button changing colour. Fix the non-determinism (time, images, animations, fonts, environment) and keep the threshold small; crop to components or regions.

> [!TRAP]
> **"We have 85% coverage, so we are well tested."** Coverage measures executed lines, not verified behaviour. Generated code inflates it, and tests without meaningful assertions cover everything. Treat coverage as a map of untested areas and a gate on new code (diff coverage), not a number to maximise.

> [!TRAP]
> **Global sample fixtures shared by hundreds of tests.** Tests start depending on incidental values (the sample customer's name, the third item's price), and changing the fixture breaks unrelated tests. Builders with defaults keep each test explicit about what matters.

> [!TRAP]
> **Choosing Paparazzi for screens that need interaction or a real ViewModel.** LayoutLib renders; it does not run a lifecycle, dispatch input or idle a looper. For "after typing an invalid card number" use Roborazzi on Robolectric, or render the stateless screen with the error state directly.

> [!WARNING]
> **Upgrading the renderer silently.** A Robolectric, LayoutLib, Compose or JDK upgrade can shift anti-aliasing across hundreds of goldens. Do these upgrades in a dedicated pull request that re-records everything, reviewed for real changes, rather than mixing them into feature work where reviewers rubber-stamp hundreds of image diffs.

> [!WARNING]
> **Unbounded configuration matrices.** Every component times light and dark, four font scales, three locales, two directions and three device sizes is 144 images per component. CI time and review burden explode, and reviewers stop looking. Choose configurations by risk.

## Interview questions

### Q1. What is screenshot testing, and what does it catch that other tests do not?

A screenshot test renders UI with fixed inputs to an image and compares it with a golden image stored in the repository, failing with a diff when pixels differ beyond a threshold. It catches visual regressions that assertion-based tests ignore: spacing, colours, typography, truncation at large font scales, RTL mirroring, dark theme contrast, overlapping elements.

It complements, not replaces, behaviour tests. Screen tests assert that a click sends an event and the right state renders; screenshot tests assert that the rendered state looks right. They are especially valuable for a design system, where one token change can alter hundreds of screens.

### Q2. How do Paparazzi, Roborazzi and Compose Preview Screenshot Testing differ under the hood?

- **Paparazzi** renders with LayoutLib, Android Studio's rendering engine, directly in the test JVM. No emulator, no Robolectric, very fast, but render-only: no input, no real lifecycle. 1.3 is the stable line; 2.0 alphas move to newer LayoutLib, real window handling and Java 21.
- **Roborazzi** runs inside Robolectric with native graphics, so it has the whole simulated Android environment. You can launch an activity, use the Compose test rule, click and type, then capture a node or view. Slower per test, far more flexible. It can also generate tests from previews.
- **Compose Preview Screenshot Testing** turns `@PreviewTest` previews in a `screenshotTest` source set into tests rendered by LayoutLib, so IDE previews and tests match. It is alpha; the standalone plugin is being replaced by AGP test suites in AGP 9.5+.

All three are JVM renderers, so results are close to but not pixel-identical with a device. That is acceptable because the goal is detecting change.

### Q3. How would you choose a screenshot tool for a team?

By what you need to capture and what you already run:

| Need | Choice |
| --- | --- |
| Design system components, static states, fastest feedback | Paparazzi or Compose Preview Screenshot Testing |
| States reached by interaction, real ViewModels, Robolectric already in use | Roborazzi |
| Previews already curated and the team wants the IDE gallery to be the suite | Compose Preview Screenshot Testing, or Roborazzi's preview generation |
| Views-heavy screens | Paparazzi or Roborazzi (both support Views) |
| Minimal dependency risk | Roborazzi or Paparazzi stable lines over alpha tools |

> [!SENIOR]
> I would also weigh maintenance risk: Compose Preview Screenshot Testing is alpha and changed its setup in 2026, Paparazzi's next major is in alpha and needs Java 21, and Roborazzi depends on Robolectric keeping up with new API levels. Many teams pick one tool and wrap it behind their own small helper (a `snapshot(name) { }` function and a standard host composable), so switching tools later changes one file and a re-record, not every test.

### Q4. Describe the record and verify workflow. Who updates goldens?

CI runs **verify** on every pull request. When a change is intended to alter visuals, the author **records** new goldens and commits them in the same pull request. Reviewers look at before, after and diff images as part of the review, just as they review code. When a change is not supposed to alter visuals and verify fails, that is a regression.

Recording must happen in the same environment as verification, so I make recording a CI action: a workflow input or a pull request label triggers a job that records on the CI image and pushes the new goldens to the branch. Developers can still compare locally for fast feedback, but never commit locally recorded goldens.

### Q5. Why do screenshot tests flake, and how do you make them deterministic?

Variation comes from the environment and from the content:

- **Environment**: different OS, CPU, JDK, renderer or font versions between recording and verifying. Fix by recording and verifying on one CI image and upgrading renderers in dedicated pull requests.
- **Time and data**: relative timestamps, random content, unordered collections. Inject a fixed clock and seeded data builders.
- **Animations and cursors**: capture mid-animation. Disable animations, control the Compose clock, hide the cursor.
- **Async content**: images loaded after capture. Use placeholders in inspection mode or a fake image loader.
- **System-derived theming**: dynamic colour from the wallpaper, system locale. Use static schemes and explicit locales.

A shared host composable (fixed theme, font scale, layout direction, clock, inspection mode) applied to every screenshot, plus a locale pinned in the test configuration, removes most of these in one place.

### Q6. How do you choose a diff threshold?

Start strict and make the environment deterministic, rather than loosening the threshold. A small tolerance (a fraction of a percent of pixels) absorbs renderer noise like anti-aliasing at edges; a large one hides real changes, especially on full-screen images where a single button is a small share of pixels.

Two practices make thresholds meaningful: capture components or specific nodes rather than whole screens, and keep one threshold per module (Compose Preview Screenshot Testing's `imageDifferenceThreshold`, Paparazzi's `maxPercentDifference`, Roborazzi's compare options) instead of tuning per test, which turns into silent exceptions.

### Q7. How do you pick the configuration matrix: themes, font scales, locales, devices?

By risk, not by combinatorics.

- **Design system components**: light and dark, font scale 1.0 and 2.0 (where truncation and wrapping bugs live), LTR and RTL. Components are small, so this is cheap.
- **Screens**: the default configuration for every important state, plus one large-font and one dark variant for the most complex screens, and a tablet or foldable width for screens with adaptive layouts.
- **Locales**: one long-text locale (German often expands) and one RTL locale (Arabic or Hebrew), not every shipped language.

Multipreview annotations or a parameterised helper keep the matrix declared in one place. I review the matrix when CI time or review burden grows; if reviewers stop looking at diffs, the suite has stopped working.

### Q8. Can you screenshot test interaction states and animations?

Interaction states: yes, with Roborazzi (or any Robolectric or device-based capture). Drive the UI with the Compose test rule (type, click, scroll), then capture. With LayoutLib-based tools, render the stateless composable directly in the target state instead, which is often cleaner anyway.

Animations: capture keyframes rather than the motion. With the Compose test clock, set `autoAdvance = false`, advance to specific times, and capture at each. Paparazzi can also produce GIFs of an animation. Most teams only screenshot the start and end states and test motion specs with assertions or manually, because frame-by-frame goldens are brittle.

### Q9. Where do goldens live, and how do you keep the repository healthy?

In the repository next to the tests, so a visual change and its goldens arrive in one reviewed commit. For more than a small suite, store them with **Git LFS** to keep clone size and history manageable; CI checkouts need LFS enabled.

Health practices: crop images to what matters, delete goldens of removed tests (tools can report orphans), keep naming deterministic (class, method, configuration), and do renderer upgrades in dedicated pull requests. I also track the number of goldens per module, because a sudden jump usually means someone added an unbounded matrix.

### Q10. What are test data builders and why prefer them to shared fixtures?

A test data builder creates a valid domain object with sensible defaults for every field and lets the test override only what it cares about: `anOrder(status = Cancelled, customer = aCustomer(tier = Gold))`. In Kotlin that is a function with default arguments; a small DSL helps for nested structures.

Compared with shared fixtures (`SAMPLE_ORDER`), builders make each test state its relevant facts explicitly, so the reader can see why the expected value is what it is. Changing a default rarely breaks tests because tests do not rely on defaults for their assertions. When the model gains a field, one builder changes instead of every test. Builders live with the model's module and are shared through test fixtures or a testing module.

### Q11. How do Kover and JaCoCo measure coverage, and how do they differ?

Both instrument bytecode with probes at lines and branches, run the tests, and record which probes executed; reports map probes back to source.

**JaCoCo** is the long-standing JVM tool and is built into AGP: enabling `enableUnitTestCoverage` and `enableAndroidTestCoverage` on a build type gives coverage tasks for JVM tests and for instrumented tests (where coverage data is written on the device and pulled back).

**Kover** is JetBrains' Kotlin-focused tool. It handles Kotlin compiler-generated code (inline functions, default argument stubs) more sensibly, has a concise DSL for filters, verification rules and multi-module aggregation, and creates per-variant tasks for Android. It is usually the easier choice for Kotlin JVM and Robolectric tests; JaCoCo fits when you need device test coverage or existing JaCoCo tooling.

Either way, exclude generated code (Hilt, Room `_Impl`, `ComposableSingletons`, `BuildConfig`, previews), or the number is noise.

### Q12. What coverage target would you set for a team?

I avoid a single global target. Targets get gamed: people write tests that execute code without meaningful assertions, and teams spend effort covering trivial code while risky code stays thin.

What I do instead:

- **Diff coverage** on pull requests: new and changed lines should be executed by tests, with a reasonable bar (for example 70 to 80% of changed lines) and the reviewer's judgement for exceptions.
- **A floor**, not a target, per module (`koverVerify` with a minimum) to catch collapse, such as a module whose tests stopped running.
- **Targeted reviews** of coverage maps for high-risk code: payments, sync, auth, migrations, where I expect near-complete branch coverage.
- **Mutation testing** occasionally on critical modules, which measures whether tests detect changes, a better proxy for assertion quality.

> [!SENIOR]
> The senior framing is that coverage is a conversation starter. "This sync code has no tests for the conflict branch" is actionable; "we are at 62%" is not. I report coverage trends per module in the engineering dashboard, but I gate only on new code.

### Q13. How do you share fakes, rules and builders across modules?

Three patterns, often combined:

- **Gradle test fixtures** on the module that owns an interface: `android { testFixtures { enable = true } }`, fakes in `src/testFixtures`, consumers add `testImplementation(testFixtures(project(":core:data")))`. The fake changes in the same pull request as the interface. Check your AGP version for Kotlin support in Android test fixtures; it was behind an experimental flag in AGP 8.x.
- **A `core:testing` module** with cross-cutting infrastructure: `MainDispatcherRule`, a Hilt test runner, `@TestInstallIn` modules, MockWebServer helpers, screenshot host. Now in Android uses this pattern.
- **Per-module test libraries** (`:core:data-test`) when you want test code as normal modules with fine-grained dependencies.

The rules I hold: fakes are maintained by the team that owns the interface, test-only code never leaks into production dependencies (`testImplementation` and `androidTestImplementation` only), and a convention plugin wires the common testing module into every module.

### Q14. How do convention plugins help test infrastructure?

A convention plugin in `build-logic` applies the same configuration to every module of a kind: the instrumentation runner, `isIncludeAndroidResources`, `animationsDisabled`, JUnit platform settings, `maxParallelForks` and heap size for `Test` tasks, Kover filters, and the dependency on `core:testing`. 

Benefits: a new module is correctly configured by default, a change (for example moving Compose tests to the v2 APIs, or a new Robolectric SDK pin) is made once, and modules cannot drift. It also keeps build files short, so reviewers notice when a module does something unusual.

### Q15. Where do screenshot tests fit in CI, and how do you keep them fast?

They run on every pull request, because visual regressions are cheapest to catch before merge, and JVM screenshot tests are fast enough. Keeping them fast:

- Run only modules affected by the change (Gradle's build cache already skips unchanged modules with cacheable test tasks).
- Prefer component and cropped captures over full screens.
- Bound the configuration matrix.
- Shard the module set across CI jobs when the suite grows.
- Upload diff images as artefacts and post them on the pull request, so failures are reviewed in seconds rather than reproduced locally.

Recording is a separate, manually triggered job on the same image.

### Q16. What would you test at each level for a 20-person Android team?

I would agree a written test strategy with the team leads, something like:

1. **Unit tests** (JVM, every PR): all business logic, ViewModels with fakes and `runTest`, mappers, validators, formatters. This is the majority of tests and the place for edge cases.
2. **Integration tests** (Robolectric or JVM, every PR): DAOs and every migration, the API contract with MockWebServer and real fixtures, repositories with MockWebServer and in-memory Room, workers, Hilt graph wiring.
3. **Screen tests** (Robolectric, every PR): every state of every screen via stateless composables, route wiring for key screens, accessibility checks on.
4. **Screenshot tests** (JVM, every PR): design system components across themes, font scales and RTL; key screens in key states.
5. **Journeys** (managed devices, merge and nightly): 10 to 30 critical flows such as login, purchase, offline start and deep links, against MockWebServer through the real graph.
6. **Release checks** (manual, per release): exploratory testing of new features, TalkBack and large font passes, a small OEM device matrix through a device farm.

Supporting rules: tests live with the code they test; fakes over mocks for owned interfaces; shared infrastructure in `core:testing` and test fixtures, applied by convention plugins; diff coverage gate; flaky tests quarantined within a day with an owner; CI budget for pull requests (for example under 10 to 15 minutes) reviewed monthly.

> [!SENIOR]
> What lifts this answer is the operating model, not the pyramid: who owns which tests (feature teams own theirs, a platform group owns infrastructure and journeys), how the strategy is enforced (lint, convention plugins, review checklists), and how it is measured (flake rate, CI time, escaped defects by layer). I would revisit the split after a quarter using escaped bugs: if most production bugs are contract mismatches, invest in API tests; if they are visual, invest in screenshots.

### Q17. You join a team with a large legacy app and almost no tests. Where do you start?

With the riskiest changes, not with a coverage number.

1. **Safety net for what is about to change**: before refactoring a screen or a module, add characterisation tests that capture current behaviour. Screenshot tests are excellent here: they pin how a screen looks today with little knowledge of its internals, so a refactor that changes pixels is noticed.
2. **Integration tests at the seams**: MockWebServer tests for the most important endpoints and migration tests for the database, because those failures crash or corrupt data for every user.
3. **Infrastructure early**: a `core:testing` module, a dispatcher rule, builders, a convention plugin and a CI job, so writing the next test is cheap.
4. **New code is tested** from day one, enforced with diff coverage and review.
5. **A few journeys** on managed devices for the flows that make money.

Then expand following the change hotspots: the files that change most and break most are where tests pay back fastest.

## Problem solving

### Problem 1: A screenshot matrix helper for a design system

The design system team wants every component rendered in light and dark, at font scales 1.0 and 2.0, in LTR and RTL, with readable golden names, without writing eight tests per component. Design a helper on top of your screenshot tool.

#### Solution

Describe configurations as data, render each through the deterministic host, and name goldens from the configuration. Using Roborazzi's composable capture inside a Robolectric test:

```kotlin
data class ScreenshotConfig(
    val dark: Boolean,
    val fontScale: Float,
    val rtl: Boolean,
) {
    val suffix: String
        get() = buildString {
            append(if (dark) "dark" else "light")
            append("_font").append((fontScale * 100).toInt())
            if (rtl) append("_rtl")
        }
}

val ComponentMatrix: List<ScreenshotConfig> =
    listOf(false, true).flatMap { dark ->
        listOf(1f, 2f).flatMap { scale ->
            listOf(false, true).map { rtl -> ScreenshotConfig(dark, scale, rtl) }
        }
    }

fun captureMatrix(
    name: String,
    configs: List<ScreenshotConfig> = ComponentMatrix,
    content: @Composable () -> Unit,
) {
    configs.forEach { config ->
        captureRoboImage("src/test/screenshots/${name}_${config.suffix}.png") {
            ScreenshotHost(
                darkTheme = config.dark,
                fontScale = config.fontScale,
                layoutDirection = if (config.rtl) LayoutDirection.Rtl else LayoutDirection.Ltr,
                content = content,
            )
        }
    }
}

@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = RobolectricDeviceQualifiers.Pixel7)
class DesignSystemScreenshots {

    @Test
    fun primaryButton() = captureMatrix("primary_button") {
        PrimaryButton(text = "Pay now", onClick = {})
    }

    @Test
    fun tagChipSelected() = captureMatrix("tag_chip_selected") {
        TagChip(TagChipState(label = "Kotlin", selected = true))
    }
}
```

Design notes:

- Eight images per component is affordable because components are small images; screens would use a reduced list (`configs = listOf(default, darkLargeFont)`).
- Names are stable and human-readable, so a reviewer sees `primary_button_dark_font200_rtl.png` change and knows exactly which configuration regressed.
- All variability is in `ScreenshotHost`, so a new dimension (a tablet width, high contrast) is added in one place and the matrix decides where it applies.
- The helper hides the tool. Switching to Paparazzi would change `captureMatrix` to call `paparazzi.snapshot(name)` and add its rule to the test classes; the component test bodies stay the same.

Trade-off: one test method produces many images, so a failure report must list which configurations failed. Some teams prefer one parameterised test per configuration (for example with TestParameterInjector) for clearer reporting at the cost of more test cases.

### Problem 2: Goldens pass on CI and fail on every developer's Mac

After adopting screenshot tests, CI is green but `verify` fails locally on Apple silicon laptops with diffs that look identical. Developers start re-recording locally and committing, and then CI fails. Diagnose and fix the process.

#### Solution

Diagnosis: the renderer produces slightly different pixels on different OS and CPU combinations (font rasterisation and anti-aliasing at glyph edges are the usual culprits), and possibly a different JDK. The goldens were recorded on CI's Linux image. Local re-recording swaps the source of truth to the Mac, so CI fails. Nobody did anything wrong in code; the environment is not controlled.

Fix the process and the environment:

1. **One source of truth**: goldens are recorded only on the CI image. Add a manually triggered "record screenshots" job (workflow input or pull request label) that records on CI and pushes the goldens to the branch. Block locally recorded goldens with a check that the record job produced them, for example by requiring the bot as the author of golden changes, or simply by convention plus review.
2. **Local runs are for comparing, not verifying**: developers run `compare` locally to see visual changes, and rely on CI for pass or fail. Optionally provide a container image matching CI so developers who need exact results can run verify locally in it.
3. **Pin the environment**: JDK version in the toolchain, renderer versions in the version catalog, fonts bundled in the app rather than system fonts.
4. **Reduce noise sensitivity**: crop captures to components, keep a small but non-zero threshold, and make sure dynamic colour, time and images are fixed by the host.
5. **Clean up**: one pull request that re-records everything on CI, so the repository returns to a consistent baseline.

Trade-off: developers lose a fully local pass or fail signal, which slows iteration slightly; in exchange, the suite becomes trustworthy, which is what keeps people from ignoring it.

### Problem 3: Replace brittle fixtures with builders

A test suite uses one shared object:

```kotlin
val SAMPLE_ORDER = Order(
    id = "1", status = OrderStatus.Placed, customer = Customer("c1", "Ada", CustomerTier.Gold),
    items = listOf(LineItem("sku-1", 2, Money.of(2_500, "GBP")), LineItem("sku-2", 1, Money.of(500, "GBP"))),
    placedAt = Instant.parse("2026-01-01T10:00:00Z"),
)
```

Forty tests use `SAMPLE_ORDER` or `SAMPLE_ORDER.copy(...)`. Someone changes the sample customer's tier to `Standard` for a new test, and eleven unrelated tests fail. Refactor and explain.

#### Solution

The failing tests depended on incidental facts of the sample (gold tier, a total of 55 pounds) without stating them. Replace the sample with builders whose defaults are neutral, and make each test state the facts its assertion depends on.

```kotlin
fun aCustomer(tier: CustomerTier = CustomerTier.Standard, id: String = "customer-1") =
    Customer(id = id, name = "Customer $id", tier = tier)

fun aLineItem(sku: String = "sku-1", quantity: Int = 1, pence: Long = 1_000) =
    LineItem(sku = sku, quantity = quantity, unitPrice = Money.of(pence, "GBP"))

fun anOrder(
    status: OrderStatus = OrderStatus.Placed,
    customer: Customer = aCustomer(),
    items: List<LineItem> = listOf(aLineItem()),
    placedAt: Instant = Instant.parse("2026-01-01T10:00:00Z"),
    id: String = "order-1",
) = Order(id = id, status = status, customer = customer, items = items, placedAt = placedAt)

// Before: the reader cannot see why 5500 is expected or why the refund applies.
@Test
fun refundBefore() {
    assertThat(RefundPolicy().refundFor(SAMPLE_ORDER.copy(status = OrderStatus.Cancelled)))
        .isEqualTo(Money.of(5_500, "GBP"))
}

// After: every fact the rule depends on is in the test.
@Test
fun `gold customer gets the full order total back when cancelled`() {
    val order = anOrder(
        status = OrderStatus.Cancelled,
        customer = aCustomer(tier = CustomerTier.Gold),
        items = listOf(aLineItem(quantity = 2, pence = 2_500), aLineItem(sku = "sku-2", pence = 500)),
    )

    assertThat(RefundPolicy().refundFor(order)).isEqualTo(Money.of(5_500, "GBP"))
}
```

Migration approach: introduce builders in the model's test fixtures, convert tests file by file (each conversion makes the hidden assumptions visible, and occasionally reveals a test that asserted the wrong thing), then delete `SAMPLE_ORDER` so it cannot come back. Defaults should be valid but unremarkable (standard tier, one item), so a test that forgets to set something relevant fails clearly rather than passing by coincidence.

## Recap

- Screenshot tests render UI with fixed inputs and diff against committed goldens: record when a change is intended, verify on every pull request, review diffs like code.
- Paparazzi renders with LayoutLib (fast, render-only; 1.3 stable, 2.0 alpha needs Java 21); Roborazzi captures inside Robolectric with native graphics (interactions, preview generation); Compose Preview Screenshot Testing turns `@PreviewTest` previews into tests (alpha, moving to AGP 9.5+ test suites).
- Determinism beats thresholds: record and verify on one CI image, fix time, data, images, animations, dynamic colour, locale and fonts through a shared host, keep thresholds small and crop captures.
- Choose the configuration matrix by risk: components get light, dark, large font and RTL; screens get key states and a few variants; store goldens with Git LFS.
- Test data builders with neutral defaults make tests state the facts they depend on; shared sample fixtures create hidden coupling.
- Kover and JaCoCo instrument bytecode; exclude generated code; gate on diff coverage and a floor, not a global target.
- Share fakes with test fixtures beside their interfaces and cross-cutting infrastructure in `core:testing`; apply test configuration with convention plugins.
- For a 20-person team: most tests at unit and integration level, screen and screenshot tests on the JVM per pull request, 10 to 30 device journeys on merge, and an operating model for ownership, flakiness and CI time.
