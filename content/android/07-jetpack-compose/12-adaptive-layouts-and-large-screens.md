---
title: Adaptive Layouts, Large Screens & Edge-to-Edge
summary: Window size classes, Material 3 adaptive scaffolds, foldable postures, the Android 17 rule that large-screen apps can no longer lock orientation or resizability, multi-window and desktop windowing, edge-to-edge and insets in Compose, and keyboard and mouse input.
level: senior
tags: [android, kotlin, compose, adaptive, large-screens, foldables, window-size-class, insets, edge-to-edge]
checked: 2026-12-23
---

## Overview

For years "tablet support" was optional on Android, and many teams shipped a portrait-only phone layout stretched or letterboxed on everything else. That is over. Apps now run on foldables, tablets, Chromebooks, in split screen, in freeform resizable windows (desktop windowing) and on connected displays. And from Android 17 (API 37), for apps that target it, the platform **ignores** orientation, resizability and aspect-ratio restrictions on large screens (smallest width of 600 dp or more): the app fills the window it is given, whether it was designed for that or not.

Edge-to-edge has gone the same way: enforced on Android 15 and later for apps targeting API 35, and since Android 16 (API 36) the opt-out no longer works for apps that target it. Since Google Play requires API 36 for new apps and updates from 31 August 2026, every app in active development draws behind the system bars and must handle insets correctly.

Interviewers ask about this topic for three reasons:

- It tests **layout thinking**: designing for a window of any size rather than "phone" and "tablet" as two device types.
- It tests **state discipline**: resizing and folding cause configuration changes or recompositions at awkward moments, and badly placed state is lost or duplicated.
- It is a **current platform change** that a senior engineer is expected to plan for: what breaks when a portrait-locked app targets API 37, and how to roll out a fix.

Navigation 3's scene system is covered in depth in the Navigation in Compose topic, configuration changes in the Android Fundamentals section, and View-based insets in the View System section. This page focuses on Compose and on the layout and window mechanics.

## How it works under the hood

### Think in windows, not devices

The single most important idea is that your app gets a **window**, and the window can be any size. The same Pixel Tablet can show your app full screen in landscape, in a 1:2 split, in a freeform window on a connected monitor, or in a picture-in-picture tile. A foldable changes from a narrow outer screen to a near-square inner screen while the app is running. So the right questions are "how wide is my window now?" and "is there a fold in it?", never "is this a tablet?".

Consequences that interviewers like to hear:

- **Never branch on device type or physical screen size.** `Display.getRealSize()`, hardware checks and a cached `isTablet` boolean describe the device, not the window, and a `sw600dp` qualifier looks at the smaller dimension, not the current width. Use window metrics (`WindowMetricsCalculator`, or in Compose `currentWindowAdaptiveInfo` and `LocalWindowInfo`).
- **Never branch on orientation for layout.** A landscape phone is shorter than wide, but so is a wide freeform window on a monitor, and a portrait tablet in split screen is narrower than a phone. Width and height classes capture what matters.
- **The window changes at runtime.** Resizes, folds, rotation and moving to another display all change it, and your layout must react without losing state.

### Window size classes

Window size classes are opinionated breakpoints that group window sizes into a few buckets so layout decisions are consistent across the app and across apps.

| Width class | Window width | Typical window | Usual layout |
| --- | --- | --- | --- |
| Compact | under 600 dp | Phone in portrait | Single pane, bottom navigation bar |
| Medium | 600 to under 840 dp | Unfolded foldable in portrait, small tablet in portrait, split screen | Single pane or list-detail, navigation rail |
| Expanded | 840 to under 1200 dp | Tablet in landscape, unfolded foldable in landscape | Two panes, navigation rail or drawer |
| Large | 1200 to under 1600 dp | Large tablet, desktop window | Two or three panes |
| Extra-large | 1600 dp and above | Connected monitor, desktop window | Three or more panes |

Height classes are compact (under 480 dp), medium (480 to under 900 dp) and expanded (900 dp and above). Height matters for things like a phone in landscape (compact height: hide the top app bar on scroll, avoid tall bottom sheets) and for tabletop posture.

The **Large** and **Extra-large** width classes were added in Jetpack WindowManager 1.5 (`WindowSizeClass.BREAKPOINTS_V2`) and Material 3 adaptive 1.2, aimed at desktop windows and connected displays. The APIs you meet in code:

| API | Library | Notes |
| --- | --- | --- |
| `currentWindowAdaptiveInfoV2()` | `androidx.compose.material3.adaptive` | Current Compose entry point; returns `WindowAdaptiveInfo` with `windowSizeClass` and `windowPosture`. The original `currentWindowAdaptiveInfo()` was deprecated in adaptive 1.3 |
| `WindowSizeClass.isWidthAtLeastBreakpoint(...)` | `androidx.window.core.layout` | Preferred check: "at least medium" instead of comparing enum values |
| `WindowSizeClass.BREAKPOINTS_V2.computeWindowSizeClass(metrics)` | `androidx.window` | For Views or non-Compose code |
| `calculateWindowSizeClass(activity)` | `material3-window-size-class` | Older API; you still see it in many codebases |

> [!TIP]
> Prefer "at least" checks (`isWidthAtLeastBreakpoint(WIDTH_DP_EXPANDED_LOWER_BOUND)`) over `when` on exact classes. When new classes such as Large and Extra-large were added, code with "at least expanded" checks kept working; exhaustive `when` statements over the old three classes had to be revisited.

### Canonical layouts and Material 3 adaptive

Material Design defines three **canonical layouts** that cover most apps:

- **List-detail**: a list and the selected item's details (email, messages, settings). One pane in compact width, two side by side in expanded.
- **Supporting pane**: main content plus secondary context (a document and its comments, a video and related videos).
- **Feed**: a grid of cards whose column count grows with width.

The `androidx.compose.material3.adaptive` libraries implement them:

| Artifact | Provides |
| --- | --- |
| `adaptive` | `WindowAdaptiveInfo`, `Posture`, window size helpers |
| `adaptive-layout` | `ListDetailPaneScaffold`, `SupportingPaneScaffold` (both built on a three-pane scaffold), `AnimatedPane`, `PaneScaffoldDirective`, adapt strategies |
| `adaptive-navigation` | Navigators (`rememberListDetailPaneScaffoldNavigator`), `NavigableListDetailPaneScaffold` with predictive back |
| `adaptive-navigation3` (stable in 1.3, August 2026) | `ListDetailSceneStrategy` and `SupportingPaneSceneStrategy` for Navigation 3 |
| `material3-adaptive-navigation-suite` (in the `androidx.compose.material3` group) | `NavigationSuiteScaffold`: bottom bar or rail chosen from the window; a drawer if you ask for it |

The scaffolds work from two inputs:

- A **directive** (`PaneScaffoldDirective`): how many panes can be shown side by side (`maxHorizontalPartitions`), vertical partitions, spacing, and areas to avoid such as a hinge. It is calculated from `WindowAdaptiveInfo`.
- A **value** (`ThreePaneScaffoldValue`): which panes are currently expanded or hidden, derived by the navigator from the directive and the navigation history. By default a medium-width window gets one pane; `calculatePaneScaffoldDirectiveWithTwoPanesOnMediumWidth` allows two.

When there is not room for every pane, **adapt strategies** decide what happens to the pane that does not fit: `Hide` (the default, except for the supporting pane of `SupportingPaneScaffold`), `Reflow` (move the pane below another one in tall windows; the supporting pane's default), or `Levitate` (show it floating or docked over the others, like a dialog or sheet). Reflow and Levitate arrived in adaptive 1.2.

```mermaid
flowchart TD
  W["Window metrics and folding features"] --> A["WindowAdaptiveInfo: size class and posture"]
  A --> D["PaneScaffoldDirective: max panes, hinge areas"]
  H["Navigator history: list, then detail for item 42"] --> V["ThreePaneScaffoldValue: which panes are expanded"]
  D --> V
  V --> S["ListDetailPaneScaffold lays out panes"]
  D --> S
```

The important property: **the navigation history is the same whatever the window size**. On a phone, history "list, then detail 42" shows only the detail pane and back goes to the list. On a tablet, the same history shows both panes. Resize from tablet to phone and the navigator derives a new value from the same history, so the user stays on item 42. That is why selection must live in the navigator (or back stack), not in a `remember` inside a pane.

### Foldables and postures

Jetpack WindowManager reports **display features** for the window. A fold or hinge is a `FoldingFeature` with:

| Property | Values | Meaning |
| --- | --- | --- |
| `state` | `FLAT`, `HALF_OPENED` | Fully open, or partly folded like a laptop or a book |
| `orientation` | `HORIZONTAL`, `VERTICAL` | Direction of the fold line |
| `isSeparating` | true or false | Whether the fold splits the window into two logical areas (true for a physical hinge gap or when half opened) |
| `occlusionType` | `NONE`, `FULL` | Whether the fold hides content (a hinge gap between two screens) |
| `bounds` | `Rect` | Position of the fold in window coordinates |

Two postures matter for UX:

- **Tabletop**: half opened with a horizontal fold. Put content (video, camera viewfinder) in the top half and controls in the bottom half.
- **Book**: half opened with a vertical fold. Treat it like two pages; avoid placing a button or a text line across the fold.

In Compose, `currentWindowAdaptiveInfoV2().windowPosture` exposes `isTabletop` and `hingeList`, and the adaptive scaffolds already include hinge bounds in the directive so panes avoid the fold. In View code you collect `WindowInfoTracker.getOrCreate(context).windowLayoutInfo(activity)`, a `Flow<WindowLayoutInfo>`, with `repeatOnLifecycle`.

> [!NOTE]
> A display feature only appears if it intersects the app's window. In split screen on a foldable, the fold may fall outside your window entirely, which is exactly why you read it from the window and not from the device.

### Android 17: large screens ignore orientation and resizability restrictions

For apps that target API 37, on displays whose smallest width is 600 dp or more, the system ignores:

- `android:screenOrientation` and `setRequestedOrientation()` with portrait or landscape values (`portrait`, `landscape`, `sensorPortrait`, `userLandscape` and so on),
- `android:resizeableActivity="false"`,
- `android:minAspectRatio` and `android:maxAspectRatio`.

The app fills the whole window in full-screen and multi-window modes, with no letterboxing (pillarboxing). The exceptions are games (declared through `android:appCategory`), screens smaller than sw600dp, and users who explicitly choose the app's default behaviour in the device's aspect ratio settings. Android 16 introduced this behaviour with a temporary developer opt-out; Android 17 removes the opt-out for apps targeting API 37. Google has said Play will require targeting API 37 by August 2027, so the change reaches every maintained app.

What typically breaks when a portrait-locked phone app is opened full screen on a landscape tablet:

| Symptom | Cause | Fix |
| --- | --- | --- |
| Stretched forms and buttons 1,200 dp wide | Layout assumed phone width | Cap content width (`widthIn(max = 600.dp)`), use panes and grids |
| Buttons off screen in landscape | Fixed heights, no scrolling, assumed tall window | Make containers scrollable, use height classes |
| Camera preview stretched or rotated | Preview sized from display, not window; orientation assumptions | CameraX `PreviewView`, size from window metrics |
| State lost when rotating | The app never rotated before, so state was never saved | ViewModel, `rememberSaveable`, `SavedStateHandle` |
| Animations or dialogs positioned off screen | Hard-coded offsets from screen size | Measure from the layout, not the display |

To test before targeting 37, enable the `UNIVERSAL_RESIZABLE_BY_DEFAULT` compat flag through the app compatibility framework, and use Pixel Tablet, Pixel Fold and resizable emulators.

> [!WARNING]
> On Android 17, activities are also no longer recreated by default for `keyboard`, `keyboardHidden`, `navigation`, `touchscreen` and `colorMode` changes in apps targeting API 37; they receive `onConfigurationChanged()` instead (opt back in with `android:recreateOnConfigChanges`). Attaching a keyboard to a tablet therefore no longer restarts the activity. Code that relied on recreation to pick up "keyboard present" must now observe configuration in Compose (`LocalConfiguration`) or react in `onConfigurationChanged`.

### Multi-window and desktop windowing

| Mode | What happens | What to handle |
| --- | --- | --- |
| Split screen | Two apps side by side; window can be very narrow or short | Compact width or compact height layouts, state across resize |
| Multi-resume (Android 10+) | The top activity of every visible window is `RESUMED` (picture-in-picture is paused); `onTopResumedActivityChanged` tells you which has focus | Do not release the camera or pause playback just because you lost top focus |
| Picture-in-picture | Tiny window, limited interaction | Hide controls, use `PictureInPictureParams`, auto-enter on supported versions |
| Desktop windowing | Freeform, resizable windows with a caption bar on tablets and connected displays | Arbitrary sizes, caption bar insets, keyboard and mouse, multiple instances |
| Connected displays | App moves between a phone or tablet screen and an external monitor | Density and size change, configuration change, possibly a different input method |

In desktop windowing, apps can open several windows of the same activity if they declare support for multiple instances and launch with `FLAG_ACTIVITY_NEW_TASK` and `FLAG_ACTIVITY_MULTIPLE_TASK` (an editor opening two documents side by side). The window caption bar is reported as `WindowInsets.captionBar`; if you draw custom content into the caption area, you must keep system controls clear.

For View-based apps, **activity embedding** (Jetpack WindowManager) can show two activities side by side from an XML rule file, a way to get a list-detail layout on large screens without rewriting navigation. Compose apps use the adaptive scaffolds instead.

### Edge-to-edge and insets

Edge-to-edge means the app draws behind the status bar and the navigation bar, and the system bars are transparent or translucent. For apps targeting API 35 it is enforced on Android 15 and later, and for apps targeting API 36 the `windowOptOutEdgeToEdgeEnforcement` opt-out is ignored on Android 16 and later. You call `enableEdgeToEdge()` in `onCreate` (it also sets suitable bar contrast for both themes on older versions) and handle insets yourself.

**Insets** are the parts of the window that system UI overlaps or that are unsafe for content:

| `WindowInsets` | Covers | Use for |
| --- | --- | --- |
| `statusBars`, `navigationBars`, `captionBar` | The system bars | Usually via `systemBars` |
| `systemBars` | All of the above | Padding for app bars |
| `ime` | The on-screen keyboard (animated as it opens) | Input fields and chat composers |
| `displayCutout` | Camera cutouts and notches | Landscape content near the cutout |
| `systemGestures`, `mandatorySystemGestures` | Edge areas reserved for gesture navigation | Keep drag handles and sliders out of them |
| `safeDrawing` | Bars, IME and cutout combined | Content that must be visible and not covered |
| `safeContent` | `safeDrawing` plus gesture areas | Interactive content near edges |

In Compose, insets propagate down the tree and can be **consumed**:

- In a Material 3 `Scaffold`, the top and bottom bars pad for their own insets, and the space to keep clear is passed to content as `innerPadding`. You apply that padding (for a list, as `contentPadding` so items scroll behind bars), but it is plain `PaddingValues`: the content below does not know those insets are handled.
- `Modifier.windowInsetsPadding(insets)`, `safeDrawingPadding()`, `systemBarsPadding()`, `imePadding()` pad by insets **not yet consumed** by an ancestor, then mark them consumed for descendants.
- `Modifier.consumeWindowInsets(paddingValues)` tells descendants that an ancestor already handled some space (for example `innerPadding` from `Scaffold`), so a nested `imePadding()` does not add the navigation bar height twice.
- `WindowInsetsRulers` with `Modifier.fitInside(...)` and `fitOutside(...)` position content against the absolute edges of system UI during placement, ignoring the consumption chain. They help when an ancestor consumes insets wrongly, but their values are not available during measurement.

For the IME, the activity needs `android:windowSoftInputMode="adjustResize"` so the window reports IME insets instead of panning; with edge-to-edge, Compose then animates `WindowInsets.ime` in sync with the keyboard.

```mermaid
flowchart TD
  R["Window: systemBars, ime, cutout"] --> S["Scaffold: bars pad for their own insets"]
  S -->|"innerPadding, nothing consumed"| C["Screen content: padding plus consumeWindowInsets"]
  C --> L["LazyColumn with contentPadding = innerPadding"]
  C --> I["Composer with imePadding"]
  I -->|"IME minus the consumed nav bar"| K["Sits exactly above the keyboard"]
```

### Keyboard, mouse, trackpad and stylus

On tablets, Chromebooks and desktop windows, many users have a keyboard and a pointer. Large-screen quality guidelines expect:

- **Keyboard navigation**: every interactive element reachable with Tab and arrow keys, a visible focus indication, Enter to activate, Escape to dismiss. Compose components are focusable by default; custom ones need `Modifier.focusable()` or `clickable`.
- **Shortcuts**: Ctrl+F for search, Ctrl+N for new item, Ctrl+Enter to send. Handle them with `Modifier.onPreviewKeyEvent` or `onKeyEvent` at screen level, and list them in the system shortcut helper by overriding `Activity.onProvideKeyboardShortcuts`.
- **Mouse and trackpad**: hover states (`hoverable`, `collectIsHoveredAsState`), the right pointer icon (`Modifier.pointerHoverIcon`), right-click for a context menu, scroll wheel on lists (handled by default), and text selection with the mouse.
- **Stylus**: handwriting into text fields (enabled by default for Compose text fields on supported devices), palm rejection, low-latency drawing for ink apps.
- **Drag and drop**: between panes and between apps in multi-window, using Compose `dragAndDropSource` and `dragAndDropTarget` modifiers.

Declare `<uses-feature android:name="android.hardware.touchscreen" android:required="false" />` so the app is not filtered out on devices without a touchscreen.

### Where state must live when the window changes

Resizing a window may or may not recreate the activity, depending on what changed and which `configChanges` you handle, and Android 17 changes the defaults for some types. Robust adaptive apps do not care, because they put state where it survives both:

| State | Where it lives | Survives resize and recreation? |
| --- | --- | --- |
| Selected item, current pane | Navigator or navigation back stack (saveable) | Yes, and maps to a different layout per size |
| Screen data | ViewModel scoped to the destination | Yes |
| Scroll position of the list pane | `rememberSaveable` state such as `rememberLazyListState()` inside the pane | Yes: `AnimatedPane` saves a hidden pane's saveable state, but plain `remember` state is lost |
| Text being typed | `TextFieldState` saved with `rememberTextFieldState` or held in the ViewModel | Yes |
| Layout choice (one pane or two) | Derived from `WindowAdaptiveInfo` every time | Should never be stored |

The last row is the classic mistake: storing "isTwoPane" in a ViewModel or in saved state. It is a pure function of the current window, so it must be derived, not remembered.

## Code examples

### Edge-to-edge setup in the activity and manifest

```kotlin
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Transparent system bars, correct icon contrast for light and dark,
        // and content laid out behind the bars on every API level.
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            AppTheme {
                AppShell()
            }
        }
    }
}
```

```xml
<!-- adjustResize makes the window report IME insets instead of panning. -->
<activity
    android:name=".MainActivity"
    android:exported="true"
    android:windowSoftInputMode="adjustResize">
    <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
    </intent-filter>
</activity>

<!-- Do not filter out keyboard-and-mouse devices such as Chromebooks. -->
<uses-feature
    android:name="android.hardware.touchscreen"
    android:required="false" />
```

Note what is **not** in the manifest: no `screenOrientation`, no `resizeableActivity="false"`, no aspect ratio limits. On large screens with API 37 they would be ignored anyway, and on phones a locked orientation is rarely worth the accessibility cost.

### Top-level navigation that adapts to the window

```kotlin
enum class TopLevel(val icon: ImageVector, @StringRes val label: Int) {
    Inbox(Icons.Default.Inbox, R.string.inbox),
    Search(Icons.Default.Search, R.string.search),
    Settings(Icons.Default.Settings, R.string.settings),
}

@Composable
fun AppShell() {
    var current by rememberSaveable { mutableStateOf(TopLevel.Inbox) }
    // Keeps each tab's saveable state (such as the open mail) while another tab shows.
    val tabStates = rememberSaveableStateHolder()
    val adaptiveInfo = currentWindowAdaptiveInfoV2()

    // Bottom bar in compact width, compact height or tabletop posture,
    // navigation rail otherwise. This policy never picks a drawer.
    val layoutType = NavigationSuiteScaffoldDefaults.calculateFromAdaptiveInfo(adaptiveInfo)

    NavigationSuiteScaffold(
        layoutType = layoutType,
        navigationSuiteItems = {
            TopLevel.entries.forEach { dest ->
                item(
                    selected = dest == current,
                    onClick = { current = dest },
                    icon = { Icon(dest.icon, contentDescription = null) },
                    label = { Text(stringResource(dest.label)) },
                )
            }
        },
    ) {
        tabStates.SaveableStateProvider(current) {
            when (current) {
                TopLevel.Inbox -> InboxListDetail()
                TopLevel.Search -> SearchScreen()
                TopLevel.Settings -> SettingsScreen()
            }
        }
    }
}
```

`NavigationSuiteScaffold` handles the insets for the bar or rail it shows, so the content lambda receives the remaining space. The layout type is derived on every recomposition from the window; nothing about it is stored.

### List-detail with the adaptive navigator

```kotlin
@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
fun InboxListDetail(viewModel: InboxViewModel = hiltViewModel()) {
    val mails by viewModel.mails.collectAsStateWithLifecycle()
    // Selection lives in the navigator, saved across configuration changes and
    // process death (the content key must be saveable: Long, String, Parcelable).
    val navigator = rememberListDetailPaneScaffoldNavigator<Long>()
    val scope = rememberCoroutineScope()

    // Handles system back and predictive back between detail and list
    // when only one pane is visible.
    NavigableListDetailPaneScaffold(
        navigator = navigator,
        listPane = {
            AnimatedPane {
                MailList(
                    mails = mails,
                    selectedId = navigator.currentDestination?.contentKey,
                    onOpen = { id ->
                        scope.launch {
                            navigator.navigateTo(ListDetailPaneScaffoldRole.Detail, id)
                        }
                    },
                )
            }
        },
        detailPane = {
            AnimatedPane {
                val id = navigator.currentDestination?.contentKey
                if (id == null) {
                    SelectAMailPlaceholder()
                } else {
                    // key() gives each mail its own state (scroll, reply draft).
                    key(id) { MailDetail(mailId = id) }
                }
            }
        },
    )
}
```

On a phone the user sees the list, taps a mail, sees only the detail, and back returns to the list. On a tablet both panes show and the list highlights the selection. Unfold a foldable while reading a mail and, if the inner window reaches expanded width, the list appears beside the same mail, because the navigator's history did not change, only the directive.

### The same layout with Navigation 3 scenes

When the app uses Navigation 3, the back stack you own is the source of truth and a scene strategy decides how many entries to show together:

```kotlin
@Serializable data object ConversationList : NavKey
@Serializable data class ConversationDetail(val id: String) : NavKey

@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
fun ChatNavigation() {
    val backStack = rememberNavBackStack(ConversationList)
    val listDetail = rememberListDetailSceneStrategy<NavKey>()

    NavDisplay(
        backStack = backStack,
        onBack = { backStack.removeLastOrNull() },
        sceneStrategies = listOf(listDetail),
        entryProvider = entryProvider {
            entry<ConversationList>(
                metadata = ListDetailSceneStrategy.listPane(
                    detailPlaceholder = { Text("Choose a conversation") },
                ),
            ) {
                ConversationListScreen(
                    onOpen = { id ->
                        // Replace the open conversation instead of stacking details.
                        backStack.removeIf { it is ConversationDetail }
                        backStack.add(ConversationDetail(id))
                    },
                )
            }
            entry<ConversationDetail>(metadata = ListDetailSceneStrategy.detailPane()) { key ->
                ConversationScreen(conversationId = key.id)
            }
        },
    )
}
```

The back stack `[ConversationList, ConversationDetail("42")]` renders as one pane in compact width and as two panes in expanded width. The Navigation in Compose topic covers entries, decorators and custom scenes.

### A feed that grows columns with width

```kotlin
@Composable
fun PhotoFeed(photos: List<PhotoUi>, contentPadding: PaddingValues) {
    LazyVerticalGrid(
        // As many columns as fit, each at least 180 dp wide.
        columns = GridCells.Adaptive(minSize = 180.dp),
        contentPadding = contentPadding,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(photos, key = { it.id }, contentType = { "photo" }) { PhotoCard(it) }
    }
}

// For forms and reading content: never stretch to 1,600 dp.
@Composable
fun SettingsScreen() {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier
                .widthIn(max = 600.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .safeDrawingPadding(),
        ) {
            SettingsContent()
        }
    }
}
```

### Tabletop posture on a foldable

```kotlin
@Composable
fun VideoPlayerScreen(player: @Composable () -> Unit, controls: @Composable () -> Unit) {
    val posture = currentWindowAdaptiveInfoV2().windowPosture

    if (posture.isTabletop) {
        // Video in the top half, controls in the bottom half, nothing across the fold.
        // For pixel-exact splitting, use posture.hingeList bounds instead of weights.
        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxWidth()) { player() }
            Box(Modifier.weight(1f).fillMaxWidth()) { controls() }
        }
    } else {
        Box(Modifier.fillMaxSize()) {
            player()
            Box(Modifier.align(Alignment.BottomCenter)) { controls() }
        }
    }
}
```

The View-system equivalent collects folding features from WindowManager:

```kotlin
class PlayerActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                WindowInfoTracker.getOrCreate(this@PlayerActivity)
                    .windowLayoutInfo(this@PlayerActivity)
                    .collect { info ->
                        val fold = info.displayFeatures
                            .filterIsInstance<FoldingFeature>()
                            .firstOrNull()
                        val tabletop = fold?.state == FoldingFeature.State.HALF_OPENED &&
                            fold.orientation == FoldingFeature.Orientation.HORIZONTAL
                        applyTabletopLayout(tabletop, fold?.bounds)
                    }
            }
        }
    }
}
```

### Insets in a chat screen

```kotlin
@Composable
fun ChatScreen(messages: List<MessageUi>, onSend: (String) -> Unit) {
    Scaffold(
        topBar = { TopAppBar(title = { Text("Chat") }) },
    ) { innerPadding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(innerPadding)
                // Tell descendants the system bars in innerPadding are handled,
                // so imePadding adds only the part of the keyboard above the nav bar.
                .consumeWindowInsets(innerPadding)
                .imePadding(),
        ) {
            LazyColumn(
                modifier = Modifier.weight(1f),
                reverseLayout = true,
            ) {
                items(messages, key = { it.id }) { MessageBubble(it) }
            }
            Composer(onSend = onSend)
        }
    }
}
```

Without `consumeWindowInsets`, the composer would sit the navigation bar's height above the keyboard: `innerPadding` already includes the navigation bar at the bottom, and `imePadding` would add the full IME inset, which also covers the navigation bar area.

### Keyboard shortcuts and mouse input

```kotlin
@Composable
fun Composer(onSend: (String) -> Unit) {
    val text = rememberTextFieldState()
    TextField(
        state = text,
        modifier = Modifier
            .fillMaxWidth()
            .onPreviewKeyEvent { event ->
                // Ctrl+Enter sends; plain Enter keeps inserting new lines.
                if (event.type == KeyEventType.KeyDown &&
                    event.isCtrlPressed && event.key == Key.Enter
                ) {
                    onSend(text.text.toString())
                    text.clearText()
                    true
                } else {
                    false
                }
            },
    )
}

@Composable
fun MessageBubble(message: MessageUi, onContextMenu: (Offset) -> Unit = {}) {
    val interaction = remember { MutableInteractionSource() }
    val hovered by interaction.collectIsHoveredAsState()
    Surface(
        tonalElevation = if (hovered) 4.dp else 0.dp,
        modifier = Modifier
            .hoverable(interaction)
            .pointerHoverIcon(PointerIcon.Hand)
            .pointerInput(onContextMenu) { // restart if the callback changes
                awaitEachGesture {
                    val event = awaitPointerEvent()
                    // Right-click (secondary button) opens a context menu.
                    if (event.type == PointerEventType.Press && event.buttons.isSecondaryPressed) {
                        onContextMenu(event.changes.first().position)
                        event.changes.forEach { it.consume() }
                    }
                }
            },
    ) {
        Text(message.text, Modifier.padding(12.dp))
    }
}
```

### Testing layouts at several window sizes

Keep the decision logic testable by passing the size class in rather than reading it deep in the tree:

```kotlin
@Composable
fun HomeLayout(sizeClass: WindowSizeClass, list: @Composable () -> Unit, detail: @Composable () -> Unit) {
    if (sizeClass.isWidthAtLeastBreakpoint(WindowSizeClass.WIDTH_DP_EXPANDED_LOWER_BOUND)) {
        Row { Box(Modifier.weight(0.4f)) { list() }; Box(Modifier.weight(0.6f)) { detail() } }
    } else {
        list()
    }
}

class HomeLayoutTest {
    @get:Rule val rule = createComposeRule()

    @Test
    fun expandedWidth_showsListAndDetail() {
        val expanded = WindowSizeClass.BREAKPOINTS_V2.computeWindowSizeClass(
            widthDp = 1280f, heightDp = 800f,
        )
        rule.setContent {
            HomeLayout(
                sizeClass = expanded,
                list = { Text("list", Modifier.testTag("list")) },
                detail = { Text("detail", Modifier.testTag("detail")) },
            )
        }
        rule.onNodeWithTag("list").assertIsDisplayed()
        rule.onNodeWithTag("detail").assertIsDisplayed()
    }

    @Test
    fun compactWidth_showsListOnly() {
        val compact = WindowSizeClass.BREAKPOINTS_V2.computeWindowSizeClass(
            widthDp = 400f, heightDp = 800f,
        )
        rule.setContent {
            HomeLayout(compact, { Text("list", Modifier.testTag("list")) }, { Text("detail", Modifier.testTag("detail")) })
        }
        rule.onNodeWithTag("detail").assertDoesNotExist()
    }
}
```

For whole screens, `DeviceConfigurationOverride` (for example `DeviceConfigurationOverride.ForcedSize(DpSize(...))`) simulates a different size, font scale or layout direction inside a test, and `@PreviewScreenSizes` with screenshot tests (covered in the Testing section) catches visual regressions at phone, foldable, tablet and desktop sizes.

## Pitfalls and interview traps

> [!TRAP]
> **"We check `isTablet` from a resource qualifier and show the tablet layout."** That treats the device as a fixed type. The current window of a tablet in split screen can be as narrow as a phone's, and a phone app in a desktop window can be 1,600 dp wide; a smallest-width qualifier does not tell you the current width, and a cached boolean never updates. Use window size classes computed from the current window.

> [!TRAP]
> **"Our app is portrait only, so we do not need to handle rotation."** For apps targeting API 37 on screens of sw600dp and larger, `screenOrientation` and `setRequestedOrientation()` portrait and landscape values are ignored, as are `resizeableActivity="false"` and aspect-ratio limits. Games and user opt-in in the aspect ratio settings are the only exceptions. Every non-game app must work in any orientation and window size on large screens.

> [!WARNING]
> **Storing "is two-pane" or the current layout mode in a ViewModel or saved state.** After a resize the stored value is wrong. Layout mode is a pure function of the current window and must be derived on every recomposition from `WindowAdaptiveInfo`.

> [!TRAP]
> **"Selection is local UI state, so `remember` in the list pane is fine."** When the window shrinks to one pane, the list pane may leave composition or the detail pane may replace it, and `remember` state is lost. Selection is navigation state: keep it in the navigator or back stack, which is saveable and maps to the right layout at every size.

> [!TRAP]
> **"Edge-to-edge is optional, we set the opt-out attribute."** `windowOptOutEdgeToEdgeEnforcement` stops working for apps targeting API 36, and Play requires API 36. Every screen must handle insets, including dialogs, bottom sheets and screens embedded from Views.

> [!WARNING]
> **Double inset padding.** Applying `Scaffold`'s `innerPadding` and then `systemBarsPadding()` or `imePadding()` without `consumeWindowInsets(innerPadding)` adds the bars twice, leaving a gap the height of the navigation bar. Each inset should be handled exactly once in a branch of the tree.

> [!TRAP]
> **"`imePadding()` does nothing on our app."** Usually the activity uses `adjustPan` or the default soft input mode, so the window pans instead of reporting IME insets. Set `windowSoftInputMode="adjustResize"` with edge-to-edge.

> [!TRAP]
> **"Folding features tell me the device is a foldable."** They tell you there is a fold in **your window**. In split screen the fold may not intersect your window, and a FLAT fold with `occlusionType` `NONE` is effectively a normal screen. Base layout on the window size class first and use the fold only for posture-specific UX.

> [!WARNING]
> **Treating `onPause` as "lost focus" in multi-window.** With multi-resume (Android 10 and later), the visible activities stay resumed; losing top focus calls `onTopResumedActivityChanged(false)`, not `onPause`. Pause video in `onStop`, not on focus changes, and for exclusive resources such as the camera do not assume you are the only resumed activity: use `onTopResumedActivityChanged` and the camera's disconnect callbacks.

## Interview questions

### Q1. Why should layout decisions not depend on device type or orientation?

Because the app gets a window, and the window's size is independent of the device. A tablet in split screen has a compact-width window; a phone app in a freeform window on a monitor can be extra-large; an unfolded foldable is almost square, so "landscape" tells you nothing. Device checks like a cached `isTablet` flag or physical display size describe the hardware, not the space you are drawing into, and orientation is just "width greater than height". Window size classes computed from the current window metrics are what the layout actually depends on, and they update on resize, fold and display changes. In code reviews I treat `isTablet` or `orientation == LANDSCAPE` branching in layout code as a bug to fix.

### Q2. What are window size classes and how do you use them in Compose?

They are standard breakpoints that bucket window width into compact (under 600 dp), medium (600 to 840), expanded (840 to 1200), large (1200 to 1600) and extra-large (1600 and above), and height into compact (under 480), medium (480 to 900) and expanded (900 and above). They give the whole team one vocabulary, so the navigation, the panes and the grid all switch at the same widths. In Compose I read `currentWindowAdaptiveInfoV2().windowSizeClass` once near the top of the screen and pass decisions down, and I use "at least" checks such as `isWidthAtLeastBreakpoint(WIDTH_DP_EXPANDED_LOWER_BOUND)` so new classes like large and extra-large, added in WindowManager 1.5, do not break exhaustive `when` statements. I never store the result: it is recomputed on every window change.

### Q3. What changes for large screens in Android 17, and what breaks?

For apps targeting API 37, on displays with a smallest width of 600 dp or more, the system ignores `screenOrientation` and `setRequestedOrientation()` portrait and landscape values, `resizeableActivity="false"`, and `minAspectRatio` and `maxAspectRatio`. The app fills the window with no letterboxing, in full screen and multi-window. Games, declared through `android:appCategory`, are exempt, and users can choose the app's own behaviour in the aspect ratio settings. Android 16 had a temporary developer opt-out, which Android 17 removes. What breaks is anything that assumed a tall, narrow, fixed window: stretched layouts, buttons pushed off screen without scrolling, camera previews sized from the display, and state that was never saved because the app never rotated. I would test early with the `UNIVERSAL_RESIZABLE_BY_DEFAULT` compat flag on tablet and foldable emulators, before raising `targetSdk`.

> [!SENIOR]
> A lead treats this as a planned migration, not a surprise: audit screens by traffic, fix the cheap global issues first (content width caps, scrollable containers, state saving, camera preview), schedule list-detail for the top journeys, add tablet and foldable devices to the screenshot test matrix, and only then raise `targetSdk` to 37, ahead of the Play deadline.

### Q4. How does `ListDetailPaneScaffold` decide what to show?

It combines two inputs. The **directive**, calculated from the window adaptive info, says how many panes fit side by side and which areas to avoid, such as a hinge. The **navigator's history** says what the user navigated to, for example "list, then detail for item 42". From those it derives a scaffold value: which panes are expanded and which are hidden. With one partition, only the most recent destination's pane is shown, so the user sees the detail and back goes to the list. With two partitions, list and detail show together. Because the history is independent of the window, a resize simply produces a new value from the same history, so the user stays on item 42 in both layouts. `NavigableListDetailPaneScaffold` adds system and predictive back handling on top. The design lesson is that selection is navigation state, not pane-local state.

### Q5. What are adapt strategies in Material 3 adaptive?

They decide what happens to a pane that does not fit in the current directive. `Hide`, the default for list-detail, hides it, which is how the list disappears when a detail opens on a phone. `Reflow`, added in adaptive 1.2, moves the pane below another pane instead of beside it, which suits tall windows such as a portrait tablet, and is the default for a supporting pane. `Levitate` shows the pane floating or docked on top of the others, like a dialog or a side sheet, with options for alignment, dragging, resizing and scrim. You configure them per pane through the navigator's `adaptStrategies`. The choice is a product decision: a supporting pane of comments might levitate on a medium window but sit beside the document on an expanded one.

### Q6. How do you support foldables?

First, treat them like any other window: window size classes handle the outer screen (compact) and the inner screen (medium or expanded), and state must survive the configuration change when the user unfolds. Second, use posture for extra UX. Jetpack WindowManager reports a `FoldingFeature` when a fold intersects the window, with its `state` (flat or half opened), `orientation`, `isSeparating`, `occlusionType` and `bounds`. Half opened with a horizontal fold is tabletop: video or camera preview on top, controls below. Half opened with a vertical fold is book posture: two pages, nothing important across the fold. In Compose, `windowPosture.isTabletop` and `hingeList` give the same information, and the adaptive scaffolds already keep panes off the hinge. I never infer "this device is a foldable" from the presence of a feature, because split screen may exclude the fold from my window.

### Q7. What is multi-resume, and how does it change lifecycle handling?

Since Android 10, the top activity of every visible window is in the `RESUMED` state (picture-in-picture is the exception), not only the focused one. The focused one is the "top resumed" activity, reported through `onTopResumedActivityChanged(isTopResumed)`. So `onPause` now means "no longer visible or interactive" in most cases, not "another app has focus". For a video app, I keep playing while visible and pause in `onStop`, which is the recommended behaviour anyway. For exclusive resources like the camera, another app may take it when it becomes top resumed; I listen for the camera's disconnect callbacks and `onTopResumedActivityChanged` to release and reacquire gracefully. In Compose, lifecycle effects such as `LifecycleStartEffect` and `LifecycleResumeEffect` map onto these states.

### Q8. What does desktop windowing mean for an Android app?

On tablets and connected displays, apps can run in freeform, resizable windows with a caption bar, next to other apps, often with a keyboard and mouse. For the app that means: any window size at any time, including resizes during use, so layouts must be fluid and state must survive; caption bar insets (`WindowInsets.captionBar`) if you draw into the top area; full keyboard and mouse support, including shortcuts, hover and right-click; and potentially multiple windows of the same app if you declare support for multiple instances, which means two copies of a screen must not fight over shared singletons or assume a single active screen. Being resizable and handling configuration changes cheaply is the foundation; the Android 17 resizability rule makes it mandatory on large screens anyway.

### Q9. What does edge-to-edge require from an app today?

For apps targeting API 35, Android 15 and later draw the app behind the status and navigation bars, and for API 36 the opt-out attribute is ignored, so every app on a current target is edge-to-edge. I call `enableEdgeToEdge()` in `onCreate` so the bars are transparent with correct icon contrast on all versions, then handle insets in the UI: app bars pad for the status bar, scrolling content uses insets as `contentPadding` so it scrolls behind the navigation bar but its last item is reachable, input fields avoid the keyboard, and interactive content stays out of gesture areas and display cutouts. Material 3 components such as `Scaffold`, `TopAppBar` and `NavigationBar` handle their own insets by default. The common gaps are dialogs, bottom sheets, full-screen media and legacy View screens.

### Q10. How does inset consumption work in Compose, and how do you avoid double padding?

Insets flow down the composition. Modifiers like `windowInsetsPadding`, `safeDrawingPadding` and `imePadding` pad by the insets that ancestors have not already consumed, and then mark them consumed for their descendants. `Scaffold` applies insets to its bars and passes the rest as `innerPadding`, but `innerPadding` is plain `PaddingValues`, so descendants do not automatically know those insets were handled. If you then use `imePadding()` below it, you get the navigation bar twice. The fix is `Modifier.consumeWindowInsets(innerPadding)` after applying it. My rule is that each inset is handled once per branch, as close as possible to the element that needs it, and lists take insets as `contentPadding` rather than outer padding.

### Q11. How do you keep an input field above the keyboard?

Three pieces. The activity uses `windowSoftInputMode="adjustResize"` so the window reports IME insets rather than panning the whole window. The app is edge-to-edge, so Compose receives `WindowInsets.ime` and animates it frame by frame with the keyboard animation. And the layout applies `imePadding()` (or `windowInsetsPadding(WindowInsets.ime)`) at the right level, typically on the column containing the list and the composer, after consuming the `Scaffold` padding. For a chat screen I also use `reverseLayout = true` on the list so new messages stay anchored at the bottom as it shrinks. For finer control, `WindowInsets.imeAnimationTarget` and `imeAnimationSource` give the start and end of the animation, which helps when synchronising a custom animation.

### Q12. When would you use `WindowInsetsRulers` instead of inset padding modifiers?

`WindowInsetsRulers` with `Modifier.fitInside` and `fitOutside` position content against the absolute edges of system UI (`SafeDrawing`, `Ime`, `NavigationBars`, `StatusBars`, `DisplayCutout`) during the placement phase. Because they bypass the consumption chain, they give correct positions even when an ancestor consumed insets wrongly, which is useful in large codebases with shared containers or when embedding Compose in Views. They also combine nicely, for example the innermost of navigation bars and IME. The limitation is that ruler values are not available during measurement, and the composable needs bounded constraints, so they do not fit inside scrolling containers. My default remains the padding modifiers with clean consumption; rulers are a targeted tool.

### Q13. What does good keyboard and mouse support look like?

Full keyboard navigation: every action reachable with Tab and arrows, a visible focus indicator, Enter activates, Escape closes dialogs and panes. Common shortcuts such as Ctrl+F, Ctrl+N and Ctrl+Enter to send, handled with `onPreviewKeyEvent` at screen level and listed in the system shortcut helper via `onProvideKeyboardShortcuts`. Mouse and trackpad: hover states, appropriate pointer icons, right-click context menus, scroll wheel and trackpad scrolling, text selection with the mouse, and drag and drop between panes and apps. In the manifest, the touchscreen feature marked as not required so Chromebooks without touch can install the app. I test it by using the app on a tablet with a keyboard and no touch for a day, which finds more issues than a checklist.

### Q14. Where should state live so it survives resizing and folding?

Navigation state, including the selected item, lives in the navigator or the navigation back stack, which is saveable and independent of layout. Screen data lives in ViewModels scoped to destinations, which survive configuration changes. UI element state such as scroll position and text being typed lives in saveable state holders (`rememberLazyListState`, `rememberTextFieldState`) inside the pane; the scaffold's `AnimatedPane` saves that state while the pane is hidden, whereas a hand-written `if (wide)` branch needs its own `SaveableStateHolder`. Layout mode is never stored: it is derived from the current window. Since Compose 1.10, `retain {}` can keep non-serialisable objects such as a media player across configuration changes, without serialisation and not across process death, which suits large-screen resizes where an activity is recreated.

### Q15. How do you choose between a bottom bar, a navigation rail and a drawer?

Material guidance: bottom navigation bar in compact width, navigation rail in medium and expanded, and a permanent or modal drawer where there is plenty of width or many destinations. `NavigationSuiteScaffold` implements the first two: `NavigationSuiteScaffoldDefaults.calculateFromAdaptiveInfo` returns a bottom bar for compact width, compact height or tabletop posture and a rail otherwise (the newer `navigationSuiteType` returns the Material 3 Expressive versions). You can override the type, for example a drawer in very wide windows, or a rail in compact height (a landscape phone) where a bottom bar wastes vertical space. The destinations and selection stay the same; only the container changes, so the switch is instant and stateless when the window changes.

### Q16. How do you test adaptive layouts?

At several levels. Unit-level Compose tests for layout decisions, by passing a computed `WindowSizeClass` into the composable that decides (built with `BREAKPOINTS_V2.computeWindowSizeClass`), so the test does not depend on the emulator size. Screen tests with `DeviceConfigurationOverride` to force size, font scale and layout direction. Screenshot tests at phone, foldable, tablet and desktop sizes using `@PreviewScreenSizes` or explicit device specs, so visual regressions show up in CI. Instrumented or manual checks on resizable, Pixel Fold and Pixel Tablet emulators for rotation, fold and unfold transitions with state, split screen and keyboard. And before raising `targetSdk` to 37, a pass with the `UNIVERSAL_RESIZABLE_BY_DEFAULT` compat flag enabled.

### Q17. What is activity embedding, and when would you use it instead of Compose scaffolds?

Activity embedding, part of Jetpack WindowManager, lets an app show two activities side by side in one task window on large screens, configured with split rules (for example "when width is at least 840 dp, open DetailActivity beside ListActivity"). It is aimed at existing View-based apps with activity-per-screen navigation: you get a list-detail layout without rewriting screens. WindowManager 1.5 also added opt-in automatic saving and restoring of the split state across process recreation. For a Compose app with single-activity navigation, the adaptive scaffolds or Navigation 3 scenes are the right tool, because they keep everything in one composition with shared state and animations. In a migration I have used activity embedding as a quick large-screen improvement for legacy flows while new screens are built with adaptive scaffolds.

### Q18. You lead a team with a phone-only app. How do you plan large-screen and adaptive support?

I would start from data and risk: large-screen and foldable share of active users, the Android 17 deadline for targeting API 37, and the top journeys by traffic. Then plan in layers, roughly matching the tiers in Google's adaptive app quality guidelines:

1. **Ready**: the app works in any window. Remove orientation locks, cap content width, make screens scrollable, save state across configuration changes, fix camera previews, basic keyboard support, edge-to-edge insets. This is required for API 37 anyway.
2. **Optimised**: window size classes drive navigation (rail versus bar) and the top two or three journeys get list-detail or supporting-pane layouts. Keyboard shortcuts, mouse hover and right-click on key screens.
3. **Differentiated**: posture-specific UX (tabletop video), drag and drop, multi-instance windows, stylus, where they clearly add value.

Process matters as much as code: add foldable and tablet sizes to the screenshot test matrix, make window size class handling part of the screen template and code review checklist, and give designers the breakpoints so every new screen is specified for compact and expanded from day one.

> [!SENIOR]
> The senior signal is sequencing and cost control: the "ready" layer is mostly global, mechanical fixes that remove crash and usability risk for every screen at once, so it ships first and unblocks the `targetSdk` bump. Layout work is then prioritised by traffic, not by what is fun to build.

## Problem solving

### Problem 1: A mail app that keeps the selection on resize

On a tablet the inbox shows the list and the open mail side by side. When the user drags the app into a narrow split-screen window, the app shows the list again and the open mail is gone. When the window is widened again, the detail pane shows "Select a mail". The current code:

```kotlin
@Composable
fun Inbox(viewModel: InboxViewModel) {
    var selectedId by remember { mutableStateOf<Long?>(null) }
    val wide = LocalConfiguration.current.screenWidthDp >= 840
    if (wide) {
        Row {
            MailList(Modifier.weight(0.4f), onOpen = { selectedId = it })
            if (selectedId != null) MailDetail(selectedId!!, Modifier.weight(0.6f))
            else SelectAMailPlaceholder(Modifier.weight(0.6f))
        }
    } else {
        if (selectedId != null) MailDetail(selectedId!!) else MailList(onOpen = { selectedId = it })
    }
}
```

Explain the bugs and redesign it.

#### Solution

Three problems:

1. **Selection is in `remember`**. Entering split screen can recreate the activity, depending on which configuration values change and what the activity handles; `remember` does not survive recreation, so the selection is lost. `rememberSaveable` would keep the id, but the selection would still live outside navigation, and each `MailDetail` and `MailList` sits in a different branch, so their own state is lost when `wide` flips.
2. **Back is not handled** in the narrow layout: there is no way back from detail to list other than closing the screen, and predictive back does not work.
3. **The width check reads the configuration**, which works, but duplicates breakpoint logic that the rest of the app should share, and it hand-rolls panes that will not handle hinges, animations or new size classes.

Redesign: selection becomes navigation state in the adaptive navigator, the layout is derived from the window, and the scaffold handles back.

```kotlin
@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
fun Inbox(viewModel: InboxViewModel = hiltViewModel()) {
    val mails by viewModel.mails.collectAsStateWithLifecycle()
    val navigator = rememberListDetailPaneScaffoldNavigator<Long>() // saveable history
    val scope = rememberCoroutineScope()

    NavigableListDetailPaneScaffold(
        navigator = navigator,
        listPane = {
            AnimatedPane {
                MailList(
                    mails = mails,
                    selectedId = navigator.currentDestination?.contentKey,
                    onOpen = { id ->
                        scope.launch { navigator.navigateTo(ListDetailPaneScaffoldRole.Detail, id) }
                    },
                )
            }
        },
        detailPane = {
            AnimatedPane {
                navigator.currentDestination?.contentKey?.let { id ->
                    key(id) { MailDetail(mailId = id) } // detail ViewModel keyed by id
                } ?: SelectAMailPlaceholder()
            }
        },
    )
}
```

Now the history "list, detail 42" is saved across recreation and process death. In the narrow window only the detail pane for mail 42 shows and back returns to the list. Widening the window shows both panes with mail 42 selected. The detail screen's data lives in a ViewModel keyed by the mail id, so it is not reloaded on resize. The list's scroll position is kept by `rememberLazyListState()` inside `MailList`, which is saveable. Complexity is unchanged; the cost is a dependency on the adaptive libraries, which are stable releases although several APIs still need the `ExperimentalMaterial3AdaptiveApi` opt-in.

### Problem 2: Preparing a portrait-locked app for API 37

A shopping app declares `android:screenOrientation="portrait"` on every activity and has never been tested on tablets. It must target API 37 next quarter. With the `UNIVERSAL_RESIZABLE_BY_DEFAULT` compat flag on a tablet emulator, you see: the product grid shows one huge column, the checkout button is below the fold in landscape and the screen does not scroll, the barcode scanner preview is stretched, and the cart empties after rotation. Plan and implement the fixes.

#### Solution

Group the issues by root cause, fix the global ones first, and verify each with the compat flag before raising `targetSdk`.

| Issue | Root cause | Fix |
| --- | --- | --- |
| Cart empties on rotation | Cart held in an activity field, never saved | Cart in a repository (in memory plus persisted), exposed via ViewModel |
| Checkout button unreachable | Fixed-height column, no scroll | Scrollable content, button in a bottom bar slot, height class aware |
| One huge column | `LazyColumn` of full-width cards | `LazyVerticalGrid(GridCells.Adaptive(180.dp))` |
| Stretched scanner | Preview sized from display metrics with a fixed aspect ratio | CameraX `PreviewView` (or the CameraX Compose viewfinder), sized by its container |

```kotlin
// Product grid: columns follow the window.
@Composable
fun ProductGrid(products: List<ProductUi>, contentPadding: PaddingValues) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = 180.dp),
        contentPadding = contentPadding,
    ) {
        items(products, key = { it.id }) { ProductCard(it) }
    }
}

// Checkout: content scrolls, the action is always visible, width is capped.
@Composable
fun CheckoutScreen(state: CheckoutUi, onPay: () -> Unit) {
    Scaffold(
        bottomBar = {
            Box(Modifier.fillMaxWidth().navigationBarsPadding(), contentAlignment = Alignment.Center) {
                Button(onClick = onPay, modifier = Modifier.widthIn(max = 480.dp).fillMaxWidth().padding(16.dp)) {
                    Text("Pay ${state.total}")
                }
            }
        },
    ) { innerPadding ->
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier
                    .widthIn(max = 600.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(innerPadding),
            ) {
                CheckoutSummary(state)
            }
        }
    }
}
```

The cart fix is architectural: a `CartRepository` singleton (scoped in DI) is the single source of truth, persisted to Room or DataStore so it also survives process death, and the screen's ViewModel exposes it as `StateFlow`. Then remove the `screenOrientation` attributes (they will be ignored on large screens from API 37, and on phones portrait lock is rarely worth it), add tablet and foldable sizes to screenshot tests, and only then raise `targetSdk`. Effort is front-loaded on global fixes that help every screen, which is the right trade-off before a platform deadline.

### Problem 3: The chat composer and the keyboard

On a chat screen, users report two bugs. First, when the keyboard is open there is an empty gap, exactly the height of the navigation bar, between the composer and the keyboard. Second, when the chat is opened from a notification (it is hosted in a separate `ChatActivity` for that entry point), the keyboard covers the composer completely. The code:

```kotlin
// Shared by both entry points.
@Composable
fun ChatContent() {
    Scaffold(topBar = { ChatTopBar() }) { padding ->
        Column(Modifier.padding(padding).imePadding()) {
            MessagesList(Modifier.weight(1f))
            Composer()
        }
    }
}
```

#### Solution

**The gap.** `Scaffold`'s default `contentWindowInsets` include the system bars, so `padding` already contains the navigation bar height at the bottom. But `padding` is plain `PaddingValues`: applying it does not mark any inset as consumed. `imePadding()` then pads by the full IME inset, which is measured from the bottom of the window and therefore already includes the area behind the navigation bar. The navigation bar height is counted twice, which is exactly the gap. Fix: consume what `padding` handled.

**The hidden composer.** The second activity is declared without `android:windowSoftInputMode="adjustResize"` (it inherited `adjustPan` from an old theme or the default mode). The window does not report IME insets, so `imePadding()` is zero and the system pans instead, which in an edge-to-edge window can leave the focused composer under the keyboard. Fix the manifest and make sure that activity calls `enableEdgeToEdge()` too.

```kotlin
@Composable
fun ChatContent() {
    Scaffold(topBar = { ChatTopBar() }) { innerPadding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(innerPadding)                // top bar plus system bars, once
                .consumeWindowInsets(innerPadding)    // descendants know bars are handled
                .imePadding(),                        // only the extra space the keyboard needs
        ) {
            MessagesList(Modifier.weight(1f))
            Composer()
        }
    }
}
```

```xml
<activity
    android:name=".chat.ChatActivity"
    android:exported="false"
    android:windowSoftInputMode="adjustResize" />
```

Test every entry point, both navigation modes (gesture and 3-button), the keyboard open and closed, and a hardware keyboard (no IME inset at all), because that last combination is common on tablets and desktop windows. A lint check or a shared base activity that applies edge-to-edge and the soft input mode prevents the second bug from coming back with the next activity someone adds.

## Recap

- Design for the window, never the device or orientation: use window size classes from the current window and recompute them on every change.
- Width classes: compact under 600 dp, medium 600 to 840, expanded 840 to 1200, large 1200 to 1600, extra-large 1600 and above; prefer "at least" checks.
- From Android 17 (target API 37), on sw600dp and larger, orientation, resizability and aspect-ratio restrictions are ignored; only games and user opt-in are exempt.
- Material 3 adaptive scaffolds derive panes from a directive (window) and a navigator history (navigation), so selection survives resizes; adapt strategies are hide, reflow and levitate.
- Foldables: use size classes first and `FoldingFeature` or `windowPosture` for tabletop and book postures; a fold may not intersect your window.
- Multi-resume, desktop windowing, connected displays and multi-instance all require fluid layouts, careful lifecycle handling and full keyboard and mouse support.
- Edge-to-edge is enforced from API 35 and the opt-out is gone at API 36: `enableEdgeToEdge()`, handle each inset once, `consumeWindowInsets` after `Scaffold` padding, `adjustResize` plus `imePadding` for the keyboard.
- Layout mode is derived, never stored; navigation state, ViewModels and saveable holders carry everything else across window changes.
