---
title: Compose UI Tests & Espresso
summary: How Compose UI tests find, act on and wait for semantics nodes, the move to StandardTestDispatcher in the v2 test APIs, testing screens with fake state, and when to use Espresso, UI Automator, interop tests and accessibility checks.
level: advanced
tags: [android, kotlin, testing, compose, espresso, ui-automator, semantics, accessibility]
checked: 2026-12-23
---

## Overview

UI tests answer a question unit tests cannot: when this state reaches the screen and the user does this, does the right thing appear and does the right event leave the screen? On Android today that means three tools:

- **Compose UI testing** (`androidx.compose.ui:ui-test-junit4`): a test rule hosts composables, finds nodes in the **semantics tree**, performs actions and asserts. It runs on a device or under Robolectric.
- **Espresso**: the View-system equivalent, still everywhere in apps with Fragments, XML layouts and `RecyclerView`. The Views toolkit is in maintenance mode, but most large codebases are mixed, so interviewers still ask.
- **UI Automator**: black-box automation through the accessibility layer, across apps and system UI (permission dialogs, notifications, settings). Used for end-to-end flows and by Macrobenchmark.

Interviewers use this topic to see whether you understand **synchronisation** (why a well-written UI test needs no sleeps), the **semantics tree** (why a test cannot find a node that is clearly on screen), what changed with the **v2 test APIs and `StandardTestDispatcher`**, and how you structure UI tests so they survive redesigns. At lead level they ask how many UI tests to write, where they run, and how you keep them from becoming the flaky part of CI.

Robolectric and device infrastructure are covered in Robolectric & Integration Tests; screenshot tests in Screenshot Tests & Test Infrastructure; dispatchers and `runTest` in Testing Coroutines & Flow.

## How it works under the hood

### What the Compose test rule hosts

`createComposeRule()` launches an empty `ComponentActivity` (declared by the `ui-test-manifest` artifact, which you add as `debugImplementation`) and lets you call `setContent {}` once per test. `createAndroidComposeRule<MyActivity>()` launches your own activity instead, so you test whatever it sets as content, and it gives you access to `activity`. `createEmptyComposeRule()` launches nothing, for tests that start activities themselves.

The rule owns three things the test talks to:

1. **The semantics tree** of every Compose root in the activity, which finders query.
2. **A test frame clock** (`mainClock`) that drives recomposition, layout, drawing and animations instead of the real Choreographer.
3. **An idling mechanism** that decides when the UI is "idle" before each assertion and action.

### The semantics tree

Compose builds a parallel tree of `SemanticsNode`s from semantics modifiers. Text, content descriptions, roles, click actions, toggle state, progress, test tags and so on are properties on these nodes. The same tree feeds TalkBack, autofill and tests, so a test that finds things the way a screen reader does is also checking that the screen is accessible.

Two views of the tree matter:

- **Merged tree** (the default for finders): a node with `mergeDescendants = true` absorbs its children's semantics. `Button`, `Card(onClick)`, `ListItem` and anything with `Modifier.clickable` merge, so a button with an icon and a label is **one** node whose text is the label.
- **Unmerged tree** (`useUnmergedTree = true`): every node as declared. Use it when you need a child inside a merged parent, such as a badge count inside a clickable row.

```mermaid
flowchart TD
  subgraph U["Unmerged tree"]
    R1["Row: clickable, mergeDescendants"] --> I1["Icon: contentDescription Star"]
    R1 --> T1["Text: Favourites"]
    R1 --> B1["Text: 3"]
  end
  subgraph M["Merged tree, used by default"]
    R2["Row: Text = Favourites, 3, ContentDescription = Star, OnClick"]
  end
  U -->|"merging"| M
```

`onNodeWithText("Favourites")` matches the merged row because its text list contains "Favourites". `onNodeWithText("3", useUnmergedTree = true)` is how you reach the badge alone. When a finder fails, `onRoot().printToLog("TREE")` (or `printToString()`) shows the tree the test sees; read it before guessing.

### Finders, assertions and actions

| Kind | Common APIs | Notes |
| --- | --- | --- |
| Finders | `onNodeWithText`, `onNodeWithContentDescription`, `onNodeWithTag`, `onNode(matcher)`, `onAllNodes...` | A finder only describes the node; the lookup happens at the next assertion or action, which fails if zero or more than one node matches |
| Matchers | `hasText`, `hasContentDescription`, `hasClickAction`, `isToggleable`, `isSelected`, `hasAnyAncestor`, `and`, `or`, `SemanticsMatcher.expectValue` | Combine to disambiguate instead of adding tags |
| Assertions | `assertExists`, `assertDoesNotExist`, `assertIsDisplayed`, `assertIsEnabled`, `assertIsOn`, `assertTextEquals`, `assertContentDescriptionEquals`, `assertCountEquals` | `assertIsDisplayed` also checks the node is at least partly on screen |
| Actions | `performClick`, `performTextInput`, `performTextReplacement`, `performImeAction`, `performScrollTo`, `performScrollToIndex`, `performScrollToNode`, `performTouchInput { swipeUp() }`, `performSemanticsAction` | Actions go through semantics actions or synthesised input |
| Waiting | `waitForIdle`, `waitUntil`, `waitUntilExactlyOneExists`, `waitUntilAtLeastOneExists`, `waitUntilDoesNotExist`, `runOnIdle` | Use only for work the rule cannot see |

Lazy lists only compose visible items (plus the prefetch window). An item 200 rows down **does not exist** in the semantics tree until you scroll, so `onNodeWithText("Item 200").assertExists()` fails. Scroll the list node with `performScrollToIndex` or `performScrollToNode(hasText("Item 200"))` first.

### Synchronisation: what "idle" means

Before every assertion and action, the rule waits until the UI is idle and then looks the node up. Idle means all of:

- No pending recomposition, no invalidated snapshot state waiting to be applied.
- No pending frame work: when `mainClock.autoAdvance` is true (the default), the rule keeps advancing the test clock frame by frame while animations or `withFrameNanos` callbacks are running.
- No coroutine work queued on the dispatcher the composition uses for effects (`LaunchedEffect`, `rememberCoroutineScope`). A coroutine suspended in a long `delay` does not count as busy: advance the clock yourself.
- Espresso's idling criteria are met (main looper idle, registered `IdlingResource`s idle), because the Compose rule is integrated with Espresso.
- Any `IdlingResource` registered with `composeRule.registerIdlingResource(...)` reports idle.

What it cannot see: work on your own threads or dispatchers that it does not know about. A repository call on `Dispatchers.IO`, an OkHttp request, a `HandlerThread`: the rule may report idle while they run. For those you inject test dispatchers, register an idling resource, or use `waitUntil`.

```mermaid
sequenceDiagram
  participant Test
  participant Rule as ComposeTestRule
  participant Clock as MainTestClock
  participant Comp as Composition
  Test->>Rule: onNodeWithText Save performClick
  Rule->>Rule: waitForIdle
  Rule->>Clock: advance frames while busy
  Clock->>Comp: recompose layout draw
  Rule->>Comp: inject click at the node
  Test->>Rule: onNodeWithText Saved assertIsDisplayed
  Rule->>Rule: waitForIdle then query tree
```

### v1 and v2 test APIs: Unconfined versus Standard dispatcher

This is the most important recent change to Compose testing.

- The original (**v1**) environment runs composition effects on an `UnconfinedTestDispatcher`. A coroutine launched by `LaunchedEffect` or a click handler starts **immediately** and often completes before the next line of the test. Tests passed that hid ordering bugs, and they behaved differently from `runTest` tests elsewhere in the codebase.
- The **v2** APIs (Compose UI test 1.11 and later) use a **`StandardTestDispatcher`**. Launched coroutines are **queued** and run when the test clock advances or the rule waits for idle, exactly like `runTest`. v2 lives in parallel packages with the same function names: `androidx.compose.ui.test.junit4.v2.createComposeRule`, `createAndroidComposeRule`, `createEmptyComposeRule`, and `androidx.compose.ui.test.v2.runComposeUiTest`.
- The v1 entry points are **deprecated** but keep the unconfined behaviour so existing tests do not break. Compose 1.13 adds `ComposeUiTestConfig` (effect context, `runTest` context, timeout, input mode), which replaces the separate `effectContext` parameters.

| | v1 (deprecated) | v2 |
| --- | --- | --- |
| Effect dispatcher | `UnconfinedTestDispatcher` | `StandardTestDispatcher` |
| Coroutine from a click | Runs eagerly | Queued until idle or clock advance |
| Matches `runTest` semantics | No | Yes |
| Typical migration fix | | `waitForIdle()`, `runOnIdle {}`, or `mainClock.advanceTimeBy(...)` before asserting |

`runComposeUiTest { }` runs the test body inside `runTest` with **one shared virtual clock** for composition and the test, so `mainClock.advanceTimeBy(1_000)` moves `delay(1_000)` inside a `LaunchedEffect`. The older pattern of nesting `runTest {}` inside a rule-based test created two schedulers that did not know about each other.

> [!NOTE]
> The migration is mostly a find-and-replace of imports. The tests that then fail are usually the ones that asserted on state immediately after triggering asynchronous work; they were relying on eager execution and need an explicit wait. That is the point of the change: the test now says what it is waiting for.

### The test clock and animations

`mainClock` is a virtual frame clock. With `autoAdvance = true`, waiting for idle advances it until animations finish, so a test that clicks "expand" and asserts the expanded content does not care that the animation takes 300 ms.

Set `mainClock.autoAdvance = false` when you want to observe intermediate states: the midpoint of an animation, a countdown, a snackbar before it times out. Then drive time with `mainClock.advanceTimeBy(ms)` and `advanceTimeByFrame()`. Compose's own infinite animations (`rememberInfiniteTransition`, `infiniteRepeatable`, an indeterminate progress) are a special case: the test environment cancels them while auto-advance is on, so a screen with a spinner still becomes idle. A hand-written endless frame loop (`while (true) { withFrameNanos { } }`) is not recognised and never becomes idle, so turn auto-advance off or let the app disable it in tests.

### Test tags versus semantics

Prefer finders that describe what a user perceives: text, content description, role, state. They double as accessibility checks, and a test that cannot find "Pay" by its label is telling you TalkBack cannot either.

Use `Modifier.testTag("checkout:pay")` when:

- the same text appears several times and matchers like `hasAnyAncestor` would be contrived,
- the text is dynamic or localised and the test should not depend on copy,
- the node has no user-facing semantics (a container, a canvas chart).

Tags are not visible to UI Automator or Macrobenchmark by default. `Modifier.semantics { testTagsAsResourceId = true }` near the root exposes them as resource IDs, so `By.res("checkout:pay")` finds them from another process.

### Espresso under the hood

Espresso tests run on the **instrumentation thread**, not the main thread. `onView(matcher)` returns a `ViewInteraction`; `perform` and `check` post work to the main thread and block until it is done. Before each interaction Espresso waits until:

1. the main thread's message queue has no messages due now,
2. no legacy `AsyncTask` is running on the default executor,
3. every registered `IdlingResource` reports idle.

Then it finds exactly one `View` in the hierarchy matching the Hamcrest matcher (`withId`, `withText`, `isDisplayed`, `isDescendantOfA`...), and either runs a `ViewAction` (which declares constraints, such as "must be displayed at least 90%") or a `ViewAssertion`.

```mermaid
flowchart LR
  T["Test on instrumentation thread"] --> VI["onView matcher"]
  VI --> W["Wait: main queue idle, AsyncTask idle, IdlingResources idle"]
  W --> F["Find exactly one View on main thread"]
  F --> A["ViewAction with constraints, or ViewAssertion"]
  A --> T
```

Supporting pieces:

- `onData` for `AdapterView` (old `ListView`, `Spinner`), which finds by adapter data and scrolls to it.
- `RecyclerViewActions` (`espresso-contrib`) for `RecyclerView`: `scrollTo`, `actionOnItem`, `actionOnItemAtPosition`.
- `espresso-intents`: `intended(...)` verifies outgoing intents, `intending(...).respondWith(...)` stubs results so the test never leaves your app.
- **`IdlingResource`**: an interface with `isIdleNow()` and a callback to notify transitions to idle. `CountingIdlingResource` is the common implementation: increment when work starts, decrement when it ends.

### UI Automator

UI Automator drives the device through the accessibility framework from the test process. It sees any app's UI and system UI, so it handles what Espresso cannot: permission dialogs, notifications, the launcher, share sheets, settings. It finds elements with `By` selectors (resource id, text, description, class) via `UiDevice.findObject`, and waits with `device.wait(Until.hasObject(...), timeout)`. There is no automatic idling, so explicit waits are normal.

Use it for cross-app steps inside an otherwise Espresso or Compose test, for black-box smoke tests, and for Macrobenchmark journeys. Newer UI Automator releases (2.4 line) add a Kotlin-first API built around a `uiAutomator { }` scope with `onElement { }` predicates; the classic `UiDevice` API remains common.

### Interop

In a mixed app the rules cooperate. Use `createAndroidComposeRule<YourActivity>()` and you can call both `composeRule.onNode...` and Espresso's `onView(...)` in the same test. The compose rule registers itself with Espresso, so Espresso waits for Compose to be idle and the compose rule waits for Espresso's idling resources. A `ComposeView` inside a Fragment and an `AndroidView` inside Compose are both reachable: Compose nodes with compose finders, Views with Espresso matchers.

### Accessibility checks in tests

Both toolkits can run Google's Accessibility Test Framework (ATF) checks as part of UI tests:

- **Espresso**: `AccessibilityChecks.enable()` (from `espresso-accessibility`) runs checks on the view hierarchy every time a `ViewAction` is performed and fails the test on errors such as small touch targets, missing labels or low contrast.
- **Compose**: from Compose UI test 1.8, `enableAccessibilityChecks()` on an Android compose test rule (artifact `ui-test-junit4-accessibility`) runs the same ATF checks after actions, and `onRoot().tryPerformAccessibilityChecks()` checks on demand.

They catch a useful class of regressions cheaply, but they do not replace a manual pass with TalkBack and large fonts. Accessibility as a topic (semantics, traversal, scaling) lives in Accessibility & Localization.

## Code examples

### Dependencies

```kotlin
// feature/articles/build.gradle.kts
dependencies {
    val composeBom = platform(libs.androidx.compose.bom)
    androidTestImplementation(composeBom)
    testImplementation(composeBom)

    // Compose tests on device and on Robolectric
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    testImplementation(libs.androidx.compose.ui.test.junit4)
    debugImplementation(libs.androidx.compose.ui.test.manifest)   // provides ComponentActivity

    // Accessibility checks for Compose tests
    androidTestImplementation(libs.androidx.compose.ui.test.junit4.accessibility)

    // Espresso, intents and contrib for View screens
    androidTestImplementation(libs.androidx.test.espresso.core)
    androidTestImplementation(libs.androidx.test.espresso.intents)
    androidTestImplementation(libs.androidx.test.espresso.contrib)
    androidTestImplementation(libs.androidx.test.espresso.accessibility)

    // Cross-app automation
    androidTestImplementation(libs.androidx.test.uiautomator)
}
```

```kotlin
android {
    testOptions {
        animationsDisabled = true            // turns off window and transition animations on the device
        unitTests.isIncludeAndroidResources = true
    }
}
```

### Testing a stateless screen with state and lambdas

Split every screen into a thin "route" that owns the ViewModel and a stateless screen that takes state and callbacks. The stateless screen is where most UI tests go: no ViewModel, no coroutines, no fakes.

```kotlin
data class ArticleListState(
    val isLoading: Boolean = false,
    val articles: List<ArticleUi> = emptyList(),
    val error: String? = null,
)

data class ArticleUi(val id: String, val title: String, val isUnread: Boolean)

@Composable
fun ArticleListRoute(viewModel: ArticleListViewModel, onOpen: (String) -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    ArticleListScreen(state = state, onRetry = viewModel::refresh, onOpen = onOpen)
}

@Composable
fun ArticleListScreen(
    state: ArticleListState,
    onRetry: () -> Unit,
    onOpen: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    when {
        state.isLoading -> CircularProgressIndicator(modifier.semantics { contentDescription = "Loading" })
        state.error != null -> Column(modifier) {
            Text(state.error)
            Button(onClick = onRetry) { Text("Retry") }
        }
        else -> LazyColumn(modifier.testTag("articles:list")) {
            items(state.articles, key = { it.id }) { article ->
                ListItem(
                    headlineContent = { Text(article.title) },
                    trailingContent = {
                        if (article.isUnread) Badge(Modifier.semantics { contentDescription = "Unread" })
                    },
                    modifier = Modifier.clickable { onOpen(article.id) },
                )
            }
        }
    }
}
```

```kotlin
import androidx.compose.ui.test.junit4.v2.createComposeRule

@RunWith(AndroidJUnit4::class)   // device or Robolectric
class ArticleListScreenTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun loading_showsProgressOnly() {
        composeRule.setContent { ArticleListScreen(ArticleListState(isLoading = true), {}, {}) }

        composeRule.onNodeWithContentDescription("Loading").assertIsDisplayed()
        composeRule.onNodeWithTag("articles:list").assertDoesNotExist()
    }

    @Test
    fun error_retryInvokesCallback() {
        var retries = 0
        composeRule.setContent {
            ArticleListScreen(ArticleListState(error = "No connection"), onRetry = { retries++ }, onOpen = {})
        }

        composeRule.onNodeWithText("No connection").assertIsDisplayed()
        composeRule.onNode(hasText("Retry") and hasClickAction()).performClick()

        assertThat(retries).isEqualTo(1)
    }

    @Test
    fun clickingAnArticle_reportsItsId_andUnreadBadgeIsInsideTheRow() {
        val opened = mutableListOf<String>()
        composeRule.setContent {
            ArticleListScreen(
                ArticleListState(articles = listOf(ArticleUi("42", "Compose 1.13", isUnread = true))),
                onRetry = {},
                onOpen = { opened += it },
            )
        }

        // The row merges its children, so the badge description is part of the merged node.
        composeRule.onNode(hasText("Compose 1.13") and hasContentDescription("Unread"))
            .assertIsDisplayed()
            .performClick()

        assertThat(opened).containsExactly("42")
    }
}
```

Every state the UI can be in is one cheap test. Because the screen takes lambdas, the test asserts the **event** leaving the UI (an id), not what the ViewModel does with it.

### Scrolling lazy lists and reading the tree

```kotlin
@Test
fun longList_scrollsToAnOffscreenItem() {
    val items = List(500) { ArticleUi(id = "$it", title = "Article $it", isUnread = false) }
    composeRule.setContent { ArticleListScreen(ArticleListState(articles = items), {}, {}) }

    // Not composed yet: lazy lists only compose what is visible plus prefetch.
    composeRule.onNodeWithText("Article 300").assertDoesNotExist()

    composeRule.onNodeWithTag("articles:list").performScrollToNode(hasText("Article 300"))

    composeRule.onNodeWithText("Article 300").assertIsDisplayed()
}

@Test
fun debugging_printTheTreeTheTestSees() {
    composeRule.setContent { ArticleListScreen(ArticleListState(error = "Oops"), {}, {}) }
    composeRule.onRoot().printToLog("TREE")                          // merged view
    composeRule.onRoot(useUnmergedTree = true).printToLog("TREE_UNMERGED")
}
```

### Custom semantics for state the user perceives but text does not show

```kotlin
// A chart has no text, but its selected point matters to users and to TalkBack.
val SelectedPointKey = SemanticsPropertyKey<Int>("SelectedPoint")
var SemanticsPropertyReceiver.selectedPoint by SelectedPointKey

@Composable
fun PriceChart(points: List<Float>, selected: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier) {
    val currentOnSelect by rememberUpdatedState(onSelect)   // pointerInput restarts only when points change
    Canvas(
        modifier
            .testTag("price:chart")
            .semantics {
                selectedPoint = selected
                stateDescription = "Point ${selected + 1} of ${points.size}, ${points[selected]}"
            }
            .pointerInput(points) {
                detectTapGestures { offset ->
                    val index = (offset.x / size.width * points.size).toInt().coerceIn(points.indices)
                    currentOnSelect(index)
                }
            },
    ) { /* draw the line */ }
}

fun hasSelectedPoint(index: Int) = SemanticsMatcher.expectValue(SelectedPointKey, index)

@Test
fun tappingTheRightEdgeSelectsTheLastPoint() {
    var selected by mutableIntStateOf(0)
    composeRule.setContent {
        PriceChart(
            points = listOf(1f, 2f, 3f, 4f), selected = selected, onSelect = { selected = it },
            modifier = Modifier.size(200.dp),        // a Canvas has no size of its own
        )
    }

    composeRule.onNodeWithTag("price:chart").performTouchInput { click(centerRight - Offset(1f, 0f)) }

    composeRule.onNodeWithTag("price:chart").assert(hasSelectedPoint(3))
}
```

The `stateDescription` is for TalkBack; the custom key is for the test. Prefer built-in properties (`progressBarRangeInfo`, `toggleableState`, `selected`) whenever one fits, and reach for a custom key only when nothing built-in describes the state.

### A screen with its real ViewModel and a fake repository (v2 rule)

```kotlin
class ArticleListViewModel(private val repository: ArticleRepository) : ViewModel() {
    private val _state = MutableStateFlow(ArticleListState(isLoading = true))
    val state: StateFlow<ArticleListState> = _state.asStateFlow()

    init { refresh() }

    fun refresh() {
        viewModelScope.launch {
            _state.update { it.copy(isLoading = true, error = null) }
            repository.load()
                .onSuccess { list -> _state.value = ArticleListState(articles = list.map { it.toUi() }) }
                .onFailure { _state.value = ArticleListState(error = "No connection") }
        }
    }
}

class FakeArticleRepository : ArticleRepository {
    var nextResult: Result<List<Article>> = Result.success(emptyList())
    override suspend fun load(): Result<List<Article>> = nextResult
}

@RunWith(AndroidJUnit4::class)
class ArticleListRouteTest {

    @get:Rule
    val composeRule = createComposeRule()           // v2 import: StandardTestDispatcher for effects

    @Test
    fun failureThenRetry_showsArticles() {
        val repository = FakeArticleRepository().apply { nextResult = Result.failure(IOException()) }
        val viewModel = ArticleListViewModel(repository)

        composeRule.setContent { ArticleListRoute(viewModel, onOpen = {}) }

        // viewModelScope runs on the real main looper, and the rule waits for that looper to be idle.
        composeRule.onNodeWithText("No connection").assertIsDisplayed()

        repository.nextResult = Result.success(listOf(Article("1", "Back online")))
        composeRule.onNodeWithText("Retry").performClick()

        composeRule.onNodeWithText("Back online").assertIsDisplayed()
    }
}
```

What this proves that the stateless test does not: the wiring between ViewModel and screen, `collectAsStateWithLifecycle`, and the retry round trip. Notice what the test does **not** do: it does not replace `Dispatchers.Main`. In a UI test the main looper exists, `viewModelScope` runs on it, and the rule waits for it. Installing a queued `MainDispatcherRule` here would add a second scheduler that the rule does not drive, so the screen "never leaves loading"; and advancing that scheduler from the test thread of a device would run lifecycle code off the main thread and crash. A fake ViewModel is rarely worth it: ViewModels are final classes with constructor dependencies, and faking the repository gives a more honest test.

### Controlling the clock: delays and animations

```kotlin
@Composable
fun UndoBanner(message: String, onTimeout: () -> Unit) {
    LaunchedEffect(message) {
        delay(4_000)
        onTimeout()
    }
    Text(message, Modifier.testTag("undo:banner"))
}

@OptIn(ExperimentalTestApi::class)
@Test
fun undoBanner_disappearsAfterFourSeconds() = runComposeUiTest {   // v2: androidx.compose.ui.test.v2
    var visible by mutableStateOf(true)
    mainClock.autoAdvance = false                 // time moves only when the test says so
    setContent { if (visible) UndoBanner("Deleted", onTimeout = { visible = false }) }

    mainClock.advanceTimeBy(3_900)
    onNodeWithTag("undo:banner").assertIsDisplayed()

    mainClock.advanceTimeBy(100 + 16)            // past the delay, plus one frame to recompose
    onNodeWithTag("undo:banner").assertDoesNotExist()
}

@Test
fun expandAnimation_midpointShowsPartialHeight() {
    composeRule.mainClock.autoAdvance = false
    var expanded by mutableStateOf(false)
    composeRule.setContent {
        val height by animateDpAsState(
            targetValue = if (expanded) 200.dp else 0.dp,
            animationSpec = tween(durationMillis = 300, easing = LinearEasing),
        )
        Box(Modifier.testTag("panel").height(height).fillMaxWidth())
    }

    composeRule.runOnIdle { expanded = true }
    composeRule.mainClock.advanceTimeBy(150)

    // Linear easing from 0 to 200 dp: about 100 dp at the midpoint, give or take a frame.
    val bounds = composeRule.onNodeWithTag("panel").getUnclippedBoundsInRoot()
    assertThat(bounds.height.value).isWithin(30f).of(100f)

    composeRule.mainClock.advanceTimeBy(200)
    composeRule.onNodeWithTag("panel").assertHeightIsEqualTo(200.dp)
}
```

`runComposeUiTest` gives one virtual clock for composition and test, so `advanceTimeBy` moves the `delay` inside `LaunchedEffect` with no real waiting. Auto-advance is switched off **before** `setContent`, so no idle wait moves the clock by extra frames and the arithmetic stays exact. The animation test turns auto-advance off to see a frame in the middle; with auto-advance on, the rule would wait for the animation to finish before any query.

### Waiting for work the rule cannot see

```kotlin
// A screen that loads from a real OkHttp client on the device (end-to-end style).
@Test
fun articlesArriveFromTheLocalServer() {
    composeRule.onNodeWithText("Retry").performClick()

    // OkHttp threads are invisible to the rule: wait on a condition, with a timeout.
    composeRule.waitUntilExactlyOneExists(hasText("Back online"), timeoutMillis = 5_000)
    composeRule.onNodeWithText("Back online").assertIsDisplayed()
}

// Alternatively, make the work visible with an IdlingResource the rule understands
// (androidx.compose.ui.test.IdlingResource, registered with composeRule.registerIdlingResource).
class CountingIdling(private val name: String) : IdlingResource {
    private val count = AtomicInteger(0)
    override val isIdleNow: Boolean get() = count.get() == 0
    fun increment() { count.incrementAndGet() }
    fun decrement() { count.decrementAndGet() }
    override fun getDiagnosticMessageIfBusy(): String? = if (isIdleNow) null else "$name: ${count.get()} in flight"
}
```

`waitUntil` and its variants poll the tree while advancing the clock, until the condition holds or the timeout fails the test. It is the right tool at the edges (real network, real database thread). Inside the app's own code, injecting test dispatchers is better than waiting.

### Robots: keeping tests readable as screens change

```kotlin
class CheckoutRobot(private val rule: ComposeContentTestRule) {

    fun enterCard(number: String) = apply {
        rule.onNodeWithTag("checkout:card").performTextReplacement(number)
    }

    fun pay() = apply {
        rule.onNode(hasTestTag("checkout:pay") and hasClickAction()).performClick()
    }

    fun assertPayEnabled(enabled: Boolean) = apply {
        val node = rule.onNodeWithTag("checkout:pay")
        if (enabled) node.assertIsEnabled() else node.assertIsNotEnabled()
    }

    fun assertError(text: String) = apply {
        rule.onNodeWithText(text).assertIsDisplayed()
    }
}

fun ComposeContentTestRule.checkout(block: CheckoutRobot.() -> Unit) = CheckoutRobot(this).block()

@Test
fun invalidCard_disablesPayAndExplainsWhy() {
    // The real ViewModel holds the typed text; a stateless screen with a no-op onEvent would never change.
    val viewModel = CheckoutViewModel(FakePaymentRepository())
    composeRule.setContent { CheckoutRoute(viewModel) }

    composeRule.checkout {
        enterCard("4242")
        assertPayEnabled(false)
        assertError("Card number is too short")
    }
}
```

The robot owns finders and tags; tests read as user intent. When the design changes, one robot changes, not forty tests.

### Espresso: Views, RecyclerView, intents and idling

```kotlin
@HiltAndroidTest
@RunWith(AndroidJUnit4::class)
class LegacyLoginActivityTest {

    @get:Rule(order = 0)
    val hiltRule = HiltAndroidRule(this)

    @get:Rule(order = 1)
    val intentsRule = IntentsRule()                         // Intents.init() and release()

    @get:Rule(order = 2)
    val activityRule = ActivityScenarioRule(LoginActivity::class.java)

    // A test-only module decorates the login client with this resource:
    // increment before a request, decrement in finally. Production code never sees Espresso.
    @Inject
    lateinit var idling: CountingIdlingResource

    @Before
    fun registerIdling() {
        hiltRule.inject()
        IdlingRegistry.getInstance().register(idling)
    }

    @After
    fun unregisterIdling() {
        IdlingRegistry.getInstance().unregister(idling)
    }

    @Test
    fun validCredentials_openHome() {
        onView(withId(R.id.email)).perform(typeText("ada@example.com"), closeSoftKeyboard())
        onView(withId(R.id.password)).perform(typeText("correct horse"), closeSoftKeyboard())
        onView(withId(R.id.submit)).check(matches(isEnabled())).perform(click())

        // Espresso waits for the idling resource, so no sleep is needed here.
        intended(hasComponent(HomeActivity::class.java.name))
    }

    @Test
    fun helpLink_opensBrowser_withoutLeavingTheTest() {
        intending(hasAction(Intent.ACTION_VIEW))
            .respondWith(Instrumentation.ActivityResult(Activity.RESULT_OK, null))

        onView(withId(R.id.help)).perform(click())

        intended(allOf(hasAction(Intent.ACTION_VIEW), hasData("https://example.com/help")))
    }
}

@Test
fun recyclerView_clickRowByContent() {
    ActivityScenario.launch(InboxActivity::class.java).use {
        onView(withId(R.id.inbox))
            .perform(
                RecyclerViewActions.scrollTo<RecyclerView.ViewHolder>(hasDescendant(withText("Invoice 7"))),
                RecyclerViewActions.actionOnItem<RecyclerView.ViewHolder>(
                    hasDescendant(withText("Invoice 7")), click(),
                ),
            )
        onView(withId(R.id.detail_title)).check(matches(withText("Invoice 7")))
    }
}
```

The idling resource is created and wired by the **test** through the test DI graph, not referenced from a global object in production code. `intending` stubs the browser so the test never leaves the app, which removes a major source of flakiness.

### Interop: Compose inside a View screen

```kotlin
@RunWith(AndroidJUnit4::class)
class SettingsInteropTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<SettingsActivity>()   // Fragment with XML plus a ComposeView

    @Test
    fun composeSwitch_updatesLegacySummaryView() {
        composeRule.onNode(hasText("Dark theme") and isToggleable()).performClick()

        // Espresso waits for Compose to be idle because the rule registered with it.
        onView(withId(R.id.theme_summary)).check(matches(withText(R.string.theme_dark)))
        composeRule.onNode(hasText("Dark theme") and isToggleable()).assertIsOn()
    }
}
```

### UI Automator: the system permission dialog

```kotlin
@RunWith(AndroidJUnit4::class)
class CameraPermissionFlowTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ScannerActivity>()

    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())

    @Test
    fun grantingCamera_showsViewfinder() {
        composeRule.onNodeWithText("Scan a code").performClick()

        // The dialog belongs to the permission controller, another app: Compose and Espresso cannot see it.
        val allow = By.res("com.android.permissioncontroller", "permission_allow_foreground_only_button")
        assertThat(device.wait(Until.hasObject(allow), 5_000)).isTrue()
        device.findObject(allow).click()

        composeRule.waitUntilExactlyOneExists(hasContentDescription("Camera preview"), 5_000)
    }
}
```

Most tests should skip the dialog with `GrantPermissionRule.grant(Manifest.permission.CAMERA)`. Keep one test like this per permission flow, because the dialog's resource IDs and button set vary across API levels and OEMs.

### Accessibility checks

```kotlin
@RunWith(AndroidJUnit4::class)
class LoginAccessibilityTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Before
    fun enableChecks() = composeRule.enableAccessibilityChecks()

    @Test
    fun loginScreen_hasNoAccessibilityErrors() {
        composeRule.setContent { LoginScreen(LoginState(), onEvent = {}) }

        composeRule.onNodeWithText("Sign in").performClick()     // checks run after actions
        composeRule.onRoot().tryPerformAccessibilityChecks()      // and explicitly on demand
    }
}

// Espresso equivalent, once per test class
@Before
fun enableEspressoA11y() {
    AccessibilityChecks.enable().setRunChecksFromRootView(true)
}
```

These fail the test on issues such as a clickable element smaller than the 48 dp minimum, an icon button with no label, or insufficient text contrast.

## Pitfalls and interview traps

> [!TRAP]
> **"The node is on screen, so `onNodeWithText` should find it."** Finders search the merged semantics tree. If the text is inside a clickable row, the row is the node and the text is one of its values; a second identical text elsewhere makes the finder ambiguous; an item in a lazy list that has not been composed is not in the tree at all. Print the tree, use matchers like `hasAnyAncestor`, `useUnmergedTree = true`, or scroll first.

> [!TRAP]
> **Adding `Thread.sleep` to wait for the UI.** Both Compose and Espresso synchronise automatically with what they can see. A sleep is either unnecessary or hiding work they cannot see, and it is the main cause of slow and flaky UI suites. Make the work visible (test dispatchers, idling resources) or wait on a condition with `waitUntil`.

> [!TRAP]
> **"`assertExists` and `assertIsDisplayed` are the same."** `assertExists` only checks that a node is in the semantics tree. `assertIsDisplayed` also checks that it is placed, has a non-zero size and is at least partly within the screen. A node scrolled off screen in a non-lazy `Column` exists but is not displayed.

> [!TRAP]
> **Tests that broke after moving to the v2 rule "because v2 is broken".** v2 uses `StandardTestDispatcher`, so a coroutine launched by a click is queued, not run. Tests that asserted immediately were relying on eager execution. Add `waitForIdle()`, `runOnIdle { }` or a clock advance before the assertion; that makes the test state what it waits for, and it now behaves like `runTest` everywhere else.

> [!TRAP]
> **Putting `EspressoIdlingResource.increment()` calls in production code.** It couples production to test libraries and leaves counters that can get out of balance and hang tests. Inject the hook: a decorator around your API client or executor in the test graph, or test dispatchers that the test controls.

> [!TRAP]
> **Testing through test tags everywhere.** Tags make tests independent of copy, but a suite that only uses tags proves nothing about labels or roles, and it lets inaccessible UI pass. Prefer user-facing semantics; add tags for ambiguity and for non-text nodes.

> [!WARNING]
> **Endless frame loops make the rule never idle.** Compose's own infinite animations (`rememberInfiniteTransition`, an indeterminate progress indicator) are cancelled in tests while `autoAdvance` is on, so they are safe. A custom loop on `withFrameNanos` keeps requesting frames, and the rule times out waiting for idle. Turn auto-advance off for that test, or let the app replace the loop in test builds.

> [!WARNING]
> **Two clocks in one test.** Nesting `runTest {}` inside a rule-based Compose test creates a second scheduler that does not drive composition. `advanceTimeBy` in `runTest` then does not move `LaunchedEffect` delays. Use `runComposeUiTest` (one shared clock) or advance `mainClock`.

## Interview questions

### Q1. How does a Compose UI test work end to end?

The compose test rule launches an activity (an empty `ComponentActivity` for `createComposeRule`, or yours for `createAndroidComposeRule`) and hosts your composable with `setContent`. It replaces the frame clock with a virtual `mainClock` and installs a test dispatcher for composition effects.

A finder (`onNodeWithText`, `onNodeWithTag`) returns a `SemanticsNodeInteraction` that only describes the node. Each assertion or action on it first waits for the UI to be idle, then looks the node up in the semantics tree. Assertions read semantics properties and layout bounds; actions call semantics actions (`SetText`, `ScrollToIndex`) or, like `performClick`, inject synthesised touch input at the node's coordinates. After an action, the next interaction waits for idle again, so recompositions and animations triggered by the action are done before you assert.

It runs as an instrumented test on a device, or as a local test under Robolectric with the same code, which is how many teams run hundreds of screen tests on every pull request.

### Q2. What is the semantics tree, and what is the difference between the merged and unmerged tree?

The semantics tree is a tree of `SemanticsNode`s built from semantics modifiers alongside the UI tree. It holds meaning, not pixels: text, content description, role, state, available actions, test tags. Accessibility services, autofill and tests all read it.

Some nodes set `mergeDescendants = true` (buttons, clickable rows, `Modifier.clickable`, `Modifier.semantics(mergeDescendants = true)`). In the **merged** tree, which tests use by default and TalkBack reads, those nodes absorb their children's properties: a button with an icon and a label is one node with the label's text. The **unmerged** tree keeps every node separate.

Practical consequences: finding a button by its label works naturally; finding a text inside a clickable card gives you the card; reaching an individual child needs `useUnmergedTree = true`. When a finder fails, print both trees with `printToLog` and match what is actually there.

### Q3. How do you find a node when the same text appears several times?

Narrow by structure or state before reaching for a test tag:

```kotlin
composeRule.onNode(hasText("Delete") and hasAnyAncestor(hasTestTag("row:42"))).performClick()
composeRule.onNode(hasText("Save") and hasClickAction() and isEnabled()).performClick()
composeRule.onAllNodesWithText("Delete")[0].performClick()   // last resort: order-dependent
```

`hasAnyAncestor` scopes to a container (often the only place a tag is needed is on the row). Combining with `hasClickAction` separates a button from a heading with the same text. Indexing into `onAllNodes` works but breaks when layout order changes, so I use it only when order is the thing under test.

### Q4. How does Compose test synchronisation work? What does the rule wait for?

Before every interaction the rule waits until the UI is idle:

- no pending recompositions or unapplied snapshot changes,
- no frame work: with `autoAdvance` on, it advances the virtual clock frame by frame while animations or frame callbacks are active,
- no queued coroutines on the composition's effect dispatcher,
- Espresso idle (main looper, registered Espresso idling resources),
- any `IdlingResource` registered on the compose rule is idle.

It cannot see work on threads and dispatchers it does not own: `Dispatchers.IO` in a repository, OkHttp's threads, a `HandlerThread`. That is why a test with a real repository can see "idle" while data is still loading. The fixes, in order of preference: inject test dispatchers so the work is on a scheduler the test controls; register an idling resource for the boundary; or wait for a visible condition with `waitUntil` and a timeout.

### Q5. What changed with the v2 Compose test APIs and `StandardTestDispatcher`?

The original test environment ran composition coroutines on an `UnconfinedTestDispatcher`, so work launched from `LaunchedEffect` or a click handler started immediately and often finished before the next line of the test. The v2 APIs, added in Compose UI test 1.11, use a `StandardTestDispatcher`: launched coroutines are queued and run when the clock advances or the rule waits for idle. That matches `runTest` semantics everywhere else in the codebase.

v2 lives in parallel packages with the same names (`androidx.compose.ui.test.junit4.v2.createComposeRule`, `androidx.compose.ui.test.v2.runComposeUiTest`). The v1 entry points are deprecated but keep the old behaviour. From Compose 1.13, `ComposeUiTestConfig` groups the effect context, `runTest` context, timeout and input mode.

Migration is an import change, and then fixing tests that asserted immediately after triggering async work, by adding `waitForIdle()`, `runOnIdle {}` or a clock advance. Also move tests that nested `runTest` inside a rule to `runComposeUiTest`, which gives a single virtual clock.

> [!SENIOR]
> I frame the migration as removing hidden assumptions. Tests that pass only with eager dispatch are asserting on an execution order production never guarantees. In a large codebase I would migrate module by module with a lint or grep check that bans the v1 imports in new code, and track the count of v1 usages down to zero.

### Q6. How do you test animations, delays and timeouts in Compose?

With the virtual clock. By default `mainClock.autoAdvance` is true and the rule advances frames until animations finish, so most tests can ignore animations entirely: click, then assert the end state.

To observe intermediate states, set `autoAdvance = false` and drive time with `mainClock.advanceTimeBy(ms)` or `advanceTimeByFrame()`. That is how you test the midpoint of an animation, a countdown, or a banner that dismisses after four seconds, all without real waiting. With v2 and `runComposeUiTest`, `delay` inside `LaunchedEffect` uses the same virtual clock, so `advanceTimeBy(4_000 + 16)` triggers it (the extra frame lets the resulting recomposition happen).

Compose's own infinite animations are cancelled in tests while auto-advance is on, so a spinner does not block idling. To see one move, or to test a screen with a custom endless `withFrameNanos` loop, turn auto-advance off.

### Q7. When do you use `waitUntil`, and what is the risk?

`waitUntil(timeoutMillis) { condition }` (and `waitUntilExactlyOneExists`, `waitUntilAtLeastOneExists`, `waitUntilDoesNotExist`) repeatedly waits for idle and checks a condition until it holds or the timeout fails the test. Use it when the UI depends on work the rule cannot see: a real HTTP call to MockWebServer in an end-to-end test, a database write on Room's executor, a system callback.

The risk is that it becomes a polite `sleep`: generous timeouts hide slow code, and conditions that are too broad pass for the wrong reason. I wait on the specific state the user would see ("exactly one node with text Back online"), keep timeouts short (a few seconds), and inside the app's own logic prefer injected test dispatchers so no waiting is needed.

### Q8. Test tags or semantics: how do you choose, and how do tags reach UI Automator?

Start from what a user perceives: text, content description, role, toggle state. Those finders also verify accessibility: if a test cannot find "Pay" by its label, a screen reader user cannot either.

Add `Modifier.testTag` when text is ambiguous, localised or dynamic, or a node has no user-facing semantics (a container, a canvas). Name tags by screen and element (`checkout:pay`, `inbox:row:42`) and keep them in one place per screen, typically the robot.

Tags live in Compose semantics, which UI Automator does not read as IDs by default. `Modifier.semantics { testTagsAsResourceId = true }` on a root makes each tag appear as a resource ID, so `By.res("checkout:pay")` works from Macrobenchmark or UI Automator tests. I enable it on screen roots in all builds or only in benchmark builds, depending on whether the team wants IDs visible to other tools.

### Q9. How do you test a screen that uses a ViewModel? Do you fake the ViewModel?

I split the screen into a route that collects ViewModel state and a stateless composable that takes `state` and callbacks. Most tests target the stateless composable: render each state, perform actions, assert callbacks. No ViewModel or coroutines involved, so they are fast and deterministic.

For the wiring, I write a few tests with the **real ViewModel and a fake repository**: they check `collectAsStateWithLifecycle`, event handling and round trips like retry. I leave `Dispatchers.Main` alone there, because the rule already waits for the main looper that `viewModelScope` runs on; replacing Main with a test dispatcher belongs in the plain JVM tests of the ViewModel.

I rarely fake the ViewModel itself. ViewModels are final classes; making them `open` or extracting interfaces just for tests adds production complexity, and a fake ViewModel tests only that the screen renders a flow, which the stateless tests already cover. With Hilt and a real activity, I swap the repository binding with `@TestInstallIn` instead.

### Q10. How does Espresso synchronise, and why is it reliable when used correctly?

Espresso runs the test on the instrumentation thread and sends every action and assertion to the main thread. Before each one it waits until the main message queue has nothing due, no legacy `AsyncTask` is running, and every registered `IdlingResource` is idle. Then it finds exactly one matching view and runs the action, after checking the action's constraints (for example that the view is displayed enough to be clicked).

So anything that happens through the main looper is synchronised for free: layout, click handlers, posted runnables. What it cannot see is background work: your thread pools, coroutines on `Dispatchers.IO`, OkHttp. That is where tests become flaky, and where you add idling resources or test executors.

### Q11. How do you write and wire an `IdlingResource` properly?

An `IdlingResource` reports `isIdleNow` and notifies a callback when it becomes idle. `CountingIdlingResource` covers most cases: increment when work starts, decrement in a `finally` when it ends.

Wiring options, best first:

1. **Make the work synchronous to the test** by injecting test dispatchers or executors. No idling resource needed.
2. **Wrap the boundary in the test graph**: a decorator around the API client or an `IdlingThreadPoolExecutor` that the test DI graph provides. Production code never references Espresso.
3. **OkHttp**: an idling resource that watches the `Dispatcher`'s running calls (`OkHttp3IdlingResource` is a widely used open source implementation).

Register with `IdlingRegistry.getInstance().register(...)` in `@Before` and unregister in `@After`. The classic failure is unbalanced counts: a code path that increments and throws before decrementing, which hangs every following test until the Espresso timeout.

### Q12. How do you test a `RecyclerView`, and how do you stop a test from leaving the app?

For `RecyclerView`, `espresso-contrib`'s `RecyclerViewActions`: `scrollTo<VH>(hasDescendant(withText("Invoice 7")))`, then `actionOnItem<VH>(matcher, click())`. Match by content, not by position, so tests survive data changes. `onView(withText(...))` alone fails for rows not yet bound, because they are not in the view hierarchy.

To stay inside the app, use `espresso-intents` with `IntentsRule`. `intending(hasAction(ACTION_VIEW)).respondWith(ActivityResult(RESULT_OK, null))` stubs outgoing intents, so the browser or camera never opens; `intended(hasComponent(...))` verifies navigation to your own activities. For activity results (a picker), stub the result data the screen expects.

### Q13. When do you need UI Automator rather than Espresso or Compose tests?

When the test must touch UI outside your app's process: runtime permission dialogs, notifications (`device.openNotification()`), the share sheet, settings, the launcher, or another app. UI Automator works through accessibility from the test process, finds elements with `By` selectors and waits explicitly with `device.wait(Until.hasObject(...), timeout)`.

I keep it for a small number of cross-app flows and smoke tests, and for Macrobenchmark journeys. Everything inside the app stays in Compose or Espresso tests, which are faster and synchronise automatically. Most tests bypass permission dialogs with `GrantPermissionRule`, because system dialog IDs differ across API levels and OEMs.

### Q14. How do you test a screen that mixes Views and Compose?

Use `createAndroidComposeRule<TheActivity>()`. In the same test, call compose finders for Compose nodes and `onView` for Views. The rules cooperate: the compose rule registers with Espresso as an idling resource, so Espresso waits for Compose to settle, and compose waits for Espresso's idling resources.

Typical interop tests check the seams: a Compose switch updating a View summary, a Fragment result reaching a Compose screen, an `AndroidView` (a map or ad view) receiving updates from Compose state. Inside `AndroidView`, Views are found with Espresso matchers, not compose finders, because they are not in the semantics tree.

### Q15. How do you include accessibility checks in UI tests?

Both toolkits integrate Google's Accessibility Test Framework. For Espresso, `AccessibilityChecks.enable()` runs checks on the hierarchy whenever a `ViewAction` is performed. For Compose, `enableAccessibilityChecks()` on an Android compose test rule (from Compose UI test 1.8, artifact `ui-test-junit4-accessibility`) runs them after actions, and `onRoot().tryPerformAccessibilityChecks()` runs them on demand.

They catch touch targets under 48 dp, unlabelled icon buttons, duplicate descriptions and low contrast, cheaply and on every run. I enable them for screen-level tests across the app and suppress known, ticketed issues with result matchers rather than turning checks off. They do not replace testing with TalkBack, Switch Access and 200% font scale, because traversal order and whether a description makes sense need a human.

### Q16. Should Compose UI tests run on Robolectric or on devices?

Both, for different jobs.

| | Robolectric | Device or emulator |
| --- | --- | --- |
| Speed | Fast, no emulator | Slower, needs devices |
| Fidelity | Real Compose runtime, layout and semantics; simulated input and rendering | Real rendering, input, fonts, system UI |
| Good for | State rendering, interactions, navigation events, many screens on every PR | Critical journeys, interop with platform views, permission and IME behaviour |
| Flakiness | Low | Higher (animations, device state) |

The same test code runs in both places with `@RunWith(AndroidJUnit4::class)`. My default is screen tests on Robolectric for every pull request and a curated device suite for journeys on merge or nightly.

### Q17. Your UI tests are flaky. What are the usual causes and fixes?

| Cause | Fix |
| --- | --- |
| Sleeps and fixed delays | Remove; rely on synchronisation, inject dispatchers, `waitUntil` on a specific condition |
| Work invisible to the framework (IO dispatcher, OkHttp, custom threads) | Test dispatchers, idling resources at the boundary |
| Animations and infinite animations | `animationsDisabled = true` on devices, `autoAdvance = false` for custom endless frame loops |
| Shared state between tests (data, logged-in user, singletons) | Orchestrator with `clearPackageData`, per-test Hilt components, in-memory databases |
| Real backend or real time | MockWebServer with a dispatcher, fixed clock via `@BindValue` |
| Ambiguous or brittle finders | Semantics-based matchers, robots, stable tags |
| Leaving the app (browser, camera, dialogs) | `espresso-intents` stubs, `GrantPermissionRule` |
| Device state (keyboard, locale, battery saver) | Managed devices with ATD images, fixed locale in test setup |

Then policy: track flake rate per test, quarantine with an owner and a deadline, and never fix flakiness by adding automatic retries without also filing the root cause.

### Q18. Design the UI testing approach for a 20-person Android team with a Compose-first, partly View-based app.

Principles: most behaviour is tested below the UI; UI tests target the screen contract; few end-to-end tests; everything synchronised, no sleeps.

1. **Screen tests (the bulk)**: stateless composables with state and lambdas, plus a few route tests with real ViewModel and fake repository. On Robolectric, in each feature module, on every pull request. v2 test APIs only, enforced by lint.
2. **Robots per screen** in the feature's test sources, so tags and finders live in one place.
3. **Legacy View screens**: Espresso with idling resources wired through the test DI graph; no new Espresso tests for screens being migrated, instead a Compose test when the screen moves.
4. **Journeys (10 to 30)**: login, purchase, onboarding, offline launch, deep links. Instrumented, on Gradle Managed Devices, against MockWebServer through the real Hilt graph, sharded, with the orchestrator. Run on merge and nightly; a smoke subset on pull requests.
5. **Cross-app flows**: a handful of UI Automator tests for permissions and notifications.
6. **Accessibility checks** enabled for all screen tests; **screenshot tests** for visual regressions (separate topic).
7. **Ownership and health**: each feature team owns its tests, flaky tests are quarantined within a day with an owner, and CI time per pull request is budgeted (for example a 10 minute target) and reviewed monthly.

> [!SENIOR]
> The lead-level point is that UI test strategy is mostly about what you do not test at the UI level. If a rule (pricing, validation, sorting) can be tested in a ViewModel or use case, it is tested there; the UI test only checks that the screen shows the result and sends the event. That keeps the UI suite small enough to be fast and trusted.

## Problem solving

### Problem 1: Test a search screen with debounce on the v2 APIs

The screen shows results 300 ms after the user stops typing. Write a test that proves nothing is searched before 300 ms, the search happens after, and a fast second query cancels the first. The screen keeps the debounce in a `LaunchedEffect`:

```kotlin
@Composable
fun SearchScreen(search: suspend (String) -> List<String>) {
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(query) {
        if (query.isBlank()) { results = emptyList(); return@LaunchedEffect }
        delay(300)
        results = search(query)
    }
    Column {
        TextField(value = query, onValueChange = { query = it }, modifier = Modifier.testTag("search:field"))
        results.forEach { Text(it) }
    }
}
```

#### Solution

```kotlin
@OptIn(ExperimentalTestApi::class)
@Test
fun debounce_searchesOnlyTheLastQueryAfter300ms() = runComposeUiTest {
    val searched = mutableListOf<String>()
    mainClock.autoAdvance = false                 // time moves only when the test says so
    setContent {
        SearchScreen(search = { q -> searched += q; listOf("Result for $q") })
    }

    onNodeWithTag("search:field").performTextInput("ko")
    mainClock.advanceTimeBy(200)                  // "ko" is debouncing
    onNodeWithTag("search:field").performTextReplacement("kotlin")   // new key restarts the effect

    mainClock.advanceTimeBy(250)                  // past the moment "ko" would have fired
    assertThat(searched).isEmpty()

    mainClock.advanceTimeBy(100)                  // past 300 ms after "kotlin", with frame slack
    onNodeWithText("Result for kotlin").assertIsDisplayed()
    assertThat(searched).containsExactly("kotlin")                    // "ko" was cancelled
}
```

Why it works: `LaunchedEffect(query)` restarts when the key changes, cancelling the previous coroutine during its `delay`. The effect only starts on the frame after the text changes, so the checkpoints leave a frame or two of slack instead of asserting at exactly 299 and 300 ms. `runComposeUiTest` puts composition effects and the test on one virtual clock, and with `autoAdvance = false` time moves only when the test says so. The assertions cover both sides of the boundary and the cancellation. In a real app the debounce usually lives in the ViewModel (a `MutableStateFlow` with `debounce`), and the same checkpoints then belong in a ViewModel test with `runTest` and `advanceTimeBy`.

### Problem 2: Fix a flaky Espresso test

```kotlin
@Test
fun refresh_showsNewItems() {
    onView(withId(R.id.swipe_refresh)).perform(swipeDown())
    Thread.sleep(3000)                              // wait for the network
    onView(withText("New item")).check(matches(isDisplayed()))
}
```

It fails a few times a week in CI, and the suite takes far longer than it should.

#### Solution

Problems: real network timing, a fixed sleep that is both too long most of the time and too short on a slow emulator, and the check uses `withText` on a `RecyclerView` row that may not be bound.

Fix the data source, make the work visible, and match robustly:

```kotlin
@HiltAndroidTest
@RunWith(AndroidJUnit4::class)
class FeedRefreshTest {

    @get:Rule(order = 0) val hiltRule = HiltAndroidRule(this)
    @get:Rule(order = 1) val activityRule = ActivityScenarioRule(FeedActivity::class.java)

    @Inject lateinit var feedApi: FakeFeedApi              // bound by a @TestInstallIn module
    @Inject lateinit var idling: NetworkIdlingResource     // decorator the test graph installs on the client

    @Before
    fun setUp() {
        hiltRule.inject()
        IdlingRegistry.getInstance().register(idling)
    }

    @After
    fun tearDown() {
        IdlingRegistry.getInstance().unregister(idling)
    }

    @Test
    fun refresh_showsNewItems() {
        feedApi.nextPage = listOf(FeedItem(id = "n1", title = "New item"))

        onView(withId(R.id.swipe_refresh)).perform(swipeDown())

        onView(withId(R.id.feed)).perform(
            RecyclerViewActions.scrollTo<RecyclerView.ViewHolder>(hasDescendant(withText("New item"))),
        )
        onView(withText("New item")).check(matches(isDisplayed()))
    }
}
```

The fake API removes network variance; the idling resource (incremented and decremented in a `finally` by a client decorator that only the test graph installs) tells Espresso when the refresh is done; scrolling to the row removes the binding race. The test now takes as long as the work, typically well under a second, and fails only when the feature is broken. If the fake returns synchronously on the main thread, the idling resource is not even needed; keep it for tests that use a real client against MockWebServer.

### Problem 3: Assert on items in a long lazy grid without making the test slow

A product grid has 1,000 items. The test must check that item 750 shows a "Sold out" label and that tapping it opens the detail screen. A teammate's test scrolls with `performTouchInput { swipeUp() }` in a loop until the item appears and takes 40 seconds.

#### Solution

Scroll by semantics, not by gestures. Lazy layouts expose a `ScrollToIndex` action that jumps directly to a position, without gestures and without composing the items in between.

```kotlin
@Test
fun soldOutItem_deepInGrid_opensDetail() {
    val products = List(1_000) { i -> ProductUi(id = "$i", name = "Product $i", soldOut = i == 750) }
    var opened: String? = null
    composeRule.setContent { ProductGrid(products, onOpen = { opened = it }) }

    val grid = composeRule.onNodeWithTag("products:grid")
    grid.performScrollToIndex(750)                                  // jumps, no intermediate items

    composeRule.onNode(hasText("Product 750") and hasText("Sold out"))
        .assertIsDisplayed()
        .performClick()

    assertThat(opened).isEqualTo("750")
}
```

If the index is not known but the content is, use `performScrollToNode(hasText("Product 750"))`. Notes for the interview:

- `performScrollToNode` searches from the start of the list, one screenful at a time, until the matcher finds a node. It composes the items on the way, so it is slower than an index jump in a long list, but still far faster than swiping.
- Asserting `hasText("Product 750") and hasText("Sold out")` relies on the item's merged node containing both texts, which is the case when the item is clickable; otherwise scope with `hasAnyAncestor`.
- Swipe loops are also non-deterministic: fling distance depends on device density and velocity, which is why the original test was slow and occasionally overshot.

## Recap

- Compose tests query the semantics tree: merged by default, so clickable containers absorb their children; use `useUnmergedTree` and `printToLog` when a finder fails.
- Before every interaction the rule waits for idle: recomposition, frames (auto-advanced clock), effect coroutines, Espresso and registered idling resources; it cannot see your IO dispatchers or OkHttp.
- The v2 APIs (`...junit4.v2.createComposeRule`, `...test.v2.runComposeUiTest`, from Compose UI test 1.11) use `StandardTestDispatcher`; v1 is deprecated. Migrated tests need explicit `waitForIdle`, `runOnIdle` or clock advances. `ComposeUiTestConfig` arrives in 1.13.
- `mainClock.autoAdvance = false` plus `advanceTimeBy` tests delays and animation midpoints; Compose cancels its own infinite animations while auto-advance is on, but a custom endless frame loop never idles.
- Test stateless screens with state and lambdas for most cases; test the route with a real ViewModel and fake repository for wiring; avoid fake ViewModels.
- Prefer user-facing semantics over tags; tags for ambiguity and non-text nodes; `testTagsAsResourceId` exposes them to UI Automator.
- Espresso synchronises on the main looper and idling resources; wire idling through the test graph, not production singletons; use `RecyclerViewActions` and `espresso-intents`.
- UI Automator for system UI and other apps; `GrantPermissionRule` for everything else.
- Interop tests use `createAndroidComposeRule` with both compose finders and `onView`; the rules synchronise with each other.
- Turn on ATF accessibility checks in Espresso and Compose tests; they complement, not replace, manual TalkBack and font scale checks.
