---
title: Configuration Changes & Process Death
summary: What a configuration change is, recreation versus onConfigurationChanged, the Android 17 and large-screen rules, saved state limits, ViewModel versus SavedStateHandle versus storage, and how to test and restore after process death.
level: advanced
tags: [android, kotlin, configuration-changes, process-death, savedstatehandle, viewmodel, rememberSaveable, android-17]
checked: 2026-12-23
---

## Overview

"I filled in the whole page, my bank called, and when I came back everything was empty." The new driver was on step 3 of the sign-up. After the call the app still opened on step 3, with nine blank fields and no crash in the reports. The tester could not repeat it: they rotated the phone on that step many times, and every field kept its text.

```kotlin
class SignUpViewModel : ViewModel() {
    val form = MutableStateFlow(SignUpForm())
}
```

Rotation destroys the activity and keeps this object. During the call, the system needed memory and killed the whole process. It had saved which screen was open, but nobody had asked it to save the form.

So two events can destroy your activity without the user asking for it:

- A **configuration change**: the size, orientation, locale, font scale, dark theme, density or keyboard changes. By default the system destroys and recreates the activity so it can load resources for the new configuration. Your process stays alive.
- **Process death**: the system kills your process in the background to reclaim memory. When the user returns, it starts a new process and recreates the activity they were on. Nothing in memory survived.

Both are easy to miss on a developer's phone with plenty of RAM, and both are common in production: window sizes change constantly on tablets, foldables and Chromebooks, and low-memory devices kill background processes within minutes.

A strong answer covers four things: **what triggers recreation and how to opt out** (including the Android 17 changes), **where each kind of state must live**, **the limits** of the saved state Bundle, and **how to test** process death, because "Don't keep activities" alone does not test it.

## How it works under the hood

### What a configuration is

`android.content.res.Configuration` describes everything that can select a different resource: screen size and smallest width (`sw600dp`), orientation, density, locale and layout direction, font scale and font weight adjustment, UI mode (night, car, desk, TV), keyboard and touchscreen type, navigation type, colour mode (wide colour gamut, HDR), mobile country code, and grammatical gender (API 34). Resource qualifiers such as `values-night`, `layout-sw600dp` and `values-fr` are chosen from it.

When any field changes, the system compares the new configuration with the one the activity was started with and computes a bit mask of what changed.

### What the system does on a change

```mermaid
flowchart TD
  C["Configuration changes"] --> M{"Is every changed bit declared in android:configChanges, or exempt by default on API 37?"}
  M -->|"yes"| H["Activity stays: Resources updated, onConfigurationChanged called"]
  M -->|"no"| R["Recreate activity"]
  R --> S["onPause, onStop, onSaveInstanceState"]
  S --> K["onRetainNonConfigurationInstance keeps ViewModelStore"]
  K --> D["onDestroy with isChangingConfigurations true"]
  D --> N["New instance: onCreate with saved Bundle, same ViewModelStore"]
```

During recreation the process, the `Application`, singletons, the `ViewModelStore` and every running coroutine in `viewModelScope` survive. The activity object, its views, its fragments' views and anything held only by them are thrown away. The new activity receives the Bundle from `onSaveInstanceState` and the same `ViewModel` instances.

### How `ViewModel` survives

`ComponentActivity` overrides `onRetainNonConfigurationInstance()` and returns an object that holds its `ViewModelStore`. The framework keeps that object in the `ActivityClientRecord` across the destroy and create of a configuration change and hands it to the new instance, which picks the store back up. In `onDestroy`, the activity checks `isChangingConfigurations`: if true, it keeps the store; if false (the activity is finishing), it calls `ViewModelStore.clear()`, which calls `onCleared()` on every `ViewModel` and cancels their `viewModelScope`.

The key consequence: **the non-configuration instance lives only in your process's memory.** It does not survive process death. A `ViewModel` is a configuration change tool, not a persistence tool.

### Handling a change yourself: `android:configChanges`

Declaring changes in the manifest tells the system "do not recreate me for these, I will handle them":

```xml
<activity
    android:name=".PlayerActivity"
    android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden" />
```

The activity then stays alive, its `Resources` are updated to the new configuration, and `onConfigurationChanged(newConfig)` is called. Views that were already inflated **are not** re-inflated: a layout from `layout-land` will not appear, and a string already set on a `TextView` stays in the old locale unless you set it again.

| Approach | Pros | Cons |
| --- | --- | --- |
| Default recreation | Correct resources automatically, forces state hygiene, same code path as process death | Cost of re-inflation, visible flicker for heavy screens, interrupted playback or animations |
| `configChanges` + `onConfigurationChanged` | No teardown, smooth video, camera and games | You must update everything that depends on configuration, easy to miss a case, hides state bugs that process death will expose later |
| Compose app handling size changes | Compose reads `LocalConfiguration` and window size, so recomposition adapts the UI without recreation | Still need `rememberSaveable` for process death; libraries using Views inside `AndroidView` must also react |

The official guidance is that recreation is the default for good reason and you should not opt out to "fix" lost state, because the same state will be lost on process death. Opting out is legitimate when recreation harms the experience (video, camera, games, large documents) and when the UI is fully reactive, which is the common case for Compose apps handling size and orientation changes.

### Android 17: fewer restarts by default

For apps targeting **Android 17 (API 37)**, the system no longer restarts activities for several changes that rarely need new resources. Activities stay alive and receive `onConfigurationChanged` instead:

| Change | Config constant | Typical trigger |
| --- | --- | --- |
| Keyboard type | `CONFIG_KEYBOARD` | Attaching a hardware keyboard |
| Keyboard visibility | `CONFIG_KEYBOARD_HIDDEN` | Sliding or detaching a keyboard |
| Navigation type | `CONFIG_NAVIGATION` | D-pad, trackball |
| Touchscreen type | `CONFIG_TOUCHSCREEN` | Moving between touch and non-touch displays |
| Colour mode | `CONFIG_COLOR_MODE` | Wide colour gamut or HDR capability of the display |
| UI mode, desk only | `CONFIG_UI_MODE` | Only when entering or leaving `UI_MODE_TYPE_DESK` |

Apps that genuinely depend on a restart (for example `layout-keyboard` resources) opt back in per activity with `android:recreateOnConfigChanges`:

```xml
<activity
    android:name=".EditorActivity"
    android:recreateOnConfigChanges="keyboard|keyboardHidden" />
```

Two points interviewers like. First, **colour mode is not dark theme**: switching between light and dark is a `uiMode` night change, which still recreates by default. Second, separately and for **all apps** on Android 17 regardless of target, when an unhandled configuration change (such as rotation) recreates the activity, the previous soft keyboard visibility is no longer restored. If the keyboard must be visible after recreation, request it explicitly (focus plus `WindowInsetsControllerCompat.show(ime())`, or `stateAlwaysVisible`).

### Large screens: you cannot lock orientation or size

For apps targeting **API 36**, on displays whose smallest width is at least 600 dp, the system ignores `screenOrientation`, `resizeableActivity="false"`, `minAspectRatio`, `maxAspectRatio` and `setRequestedOrientation()`. Apps fill the window in any orientation, in full screen and multi-window, without letterboxing. Android 16 offered a temporary opt-out property (`android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY`); for apps targeting **API 37** that opt-out is gone. Games (by `android:appCategory`) are exempt, and users can choose the app's default behaviour in the aspect ratio settings.

The practical effect: on tablets and foldables, rotation, folding, unfolding and window resizing are now unavoidable configuration changes. An app that relied on "portrait only" to avoid state bugs will meet them all at once.

### Saved instance state: the Bundle and its limits

When an activity may be recreated, `onSaveInstanceState` writes a `Bundle`. AndroidX routes it through the `SavedStateRegistry`, where `SavedStateHandle`, `rememberSaveable`, fragments and the view hierarchy each register a provider under a key.

The Bundle is sent to `system_server` over Binder and kept there as part of the activity record. That has hard consequences:

- The **Binder transaction buffer is 1 MB per process**, shared by all transactions in flight (activity starts, saved state, system calls). If a saved state Bundle is too large, the transaction fails with `TransactionTooLargeException`, which since Android 7.0 (API 24) is thrown as a runtime crash instead of only logged.
- The system holds the Bundle for as long as the user can navigate back to that activity, including after your process is gone. Android recommends keeping saved state **under 50 KB**.
- Only Bundle-compatible types: primitives, `String`, `Parcelable`, `Serializable` and arrays and lists of them. Parcelable class loading after process death must find the class, so it has to be a real class in your app, not an anonymous object.
- It survives configuration changes and process death, **not** a reboot, not the user swiping the task away from Recents, not a force stop, and not `finish()`.

### Process death in detail

Android ranks processes by importance (foreground, visible, service, cached). When memory is low, the low memory killer (`lmkd`) kills the least important first, which means **cached apps with no visible activity**. Process importance and the killer are covered in the process model topic; here the point is what the user sees.

```mermaid
sequenceDiagram
  participant U as User
  participant S as SystemServer
  participant P1 as OldProcess
  participant P2 as NewProcess
  U->>P1: uses checkout screen
  P1->>S: onStop then saved state Bundle
  U->>S: switches to camera app
  S->>P1: lmkd kills cached process
  Note over S: task, activity records and Bundles kept
  U->>S: returns via Recents
  S->>P2: start process, Application onCreate
  S->>P2: recreate top activity with saved Bundle
  P2->>P2: new ViewModels, SavedStateHandle restored
  Note over P2: activities below are recreated only when user goes back
```

What survives and what does not:

| Storage | Configuration change | Process death | User finishes, swipes from Recents, or force stops |
| --- | --- | --- | --- |
| Local variables, activity fields, views | Lost | Lost | Lost |
| `remember` in Compose | Lost (activity recreated) | Lost | Lost |
| `retain` in Compose (1.10) | Kept | Lost | Lost |
| `ViewModel` fields, `viewModelScope` jobs | Kept | Lost | Lost (`onCleared` on finish) |
| Singletons, DI graph, in-memory caches | Kept | Lost | Kept until the process is killed (at once on force stop) |
| Saved state: `onSaveInstanceState`, `SavedStateHandle`, `rememberSaveable`, fragment arguments, navigation back stack | Kept | Kept | Lost |
| Intent extras of the launching intent | Kept | Kept | Lost |
| Room, DataStore, files | Kept | Kept | Kept |

Here are all three events, one after the other, on one screen:

```play
rotate-and-process-death
```

### Where state belongs

```mermaid
flowchart TD
  Q1{"Would the user be upset to lose it after a day?"} -->|"yes"| DB["Persistent storage: Room, DataStore, server"]
  Q1 -->|"no"| Q2{"Is it small and does it describe what the user was doing?"}
  Q2 -->|"yes"| SS["Saved state: SavedStateHandle or rememberSaveable, IDs not data"]
  Q2 -->|"no"| Q3{"Is it expensive to recreate or not serialisable?"}
  Q3 -->|"yes"| VM["ViewModel or retain, reload from source after process death"]
  Q3 -->|"no"| RM["remember or plain fields"]
```

The pattern that falls out is: **persist data, save identifiers and user input, keep everything else in memory and rebuild it**. A search screen saves the query and selected filters (small, user-created), keeps the results in the `ViewModel` (large, re-fetchable), and the repository caches them in Room if offline matters.

### `SavedStateHandle` and `rememberSaveable`

`SavedStateHandle` is a key-value map, injected into a `ViewModel` through `CreationExtras`, whose contents are written into the owner's saved state Bundle. It is pre-populated with the activity's intent extras or the fragment's arguments or the navigation destination's arguments, which is why `savedStateHandle.toRoute<Route>()` works in Navigation.

- `get` / `set` and `getStateFlow(key, initial)` for reactive reads.
- `saveable` delegates and `setSavedStateProvider` for custom objects.
- `androidx.lifecycle.serialization.saved` stores `@Serializable` classes with kotlinx.serialization, without hand-written Bundle code.

In Compose, `rememberSaveable` writes into the same registry through `LocalSaveableStateRegistry`, keyed by the composable's position. `rememberSerializable` is the kotlinx.serialization variant. Both are for UI element state (an expanded flag, a text field's text, a selected tab); screen state belongs in the `ViewModel`.

`retain { }` (Compose 1.10) sits between `remember` and `rememberSaveable`: it keeps a value across configuration changes without serialising it, but not across process death. It suits things that are expensive or impossible to serialise and tied to UI, such as a media player instance. Like a `ViewModel`, it must never capture an `Activity` context or views.

## Code examples

### A ViewModel that survives both events

```kotlin
@Serializable
data class SearchFilters(val category: String? = null, val maxPrice: Int? = null)

class SearchViewModel(
    private val repository: ProductRepository,
    private val savedState: SavedStateHandle,
) : ViewModel() {

    // Small, user-created state: saved, so it survives process death.
    val query: StateFlow<String> = savedState.getStateFlow(KEY_QUERY, "")
    private var savedFilters: SearchFilters by savedState.saved(key = KEY_FILTERS) { SearchFilters() }
    private val filters = MutableStateFlow(savedFilters) // reactive mirror of the saved value

    // Large, re-fetchable state: kept in memory only, rebuilt from the saved inputs.
    // search() returns a result type for failures: an exception here would crash the app.
    @OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
    val results: StateFlow<SearchResultsUi> = combine(query.debounce(300), filters, ::Pair)
        .mapLatest { (q, f) -> if (q.isBlank()) SearchResultsUi.Idle else repository.search(q, f).toUi() }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SearchResultsUi.Idle)

    fun onQueryChange(value: String) {
        savedState[KEY_QUERY] = value
    }

    fun onFiltersChange(value: SearchFilters) {
        savedFilters = value   // written into the saved state Bundle
        filters.value = value  // triggers a new search
    }

    private companion object {
        const val KEY_QUERY = "query"
        const val KEY_FILTERS = "filters"
    }
}
```

On rotation, the same `ViewModel` keeps `results`, so nothing is re-fetched. After process death, a new `ViewModel` reads the saved query and filters and fetches again, so the user sees the same screen a moment later.

### Compose: picking the right remember

```kotlin
@Composable
fun ProductDetailRoute(viewModel: ProductDetailViewModel = hiltViewModel()) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()

    // UI element state that must survive rotation AND process death.
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }

    // Survives rotation without serialisation, but not process death.
    val context = LocalContext.current.applicationContext // never capture the Activity
    val player = retain { ExoPlayer.Builder(context).build() }
    RetainedEffect(player) { onRetire { player.release() } } // released when the screen is gone for good

    // Recreated with the activity: cheap and derived.
    val priceFormatter = remember(state.currency) { NumberFormat.getCurrencyInstance().apply {
        currency = Currency.getInstance(state.currency)
    } }

    ProductDetailScreen(state, selectedTab, onTabSelected = { selectedTab = it }, player, priceFormatter)
}
```

`rememberSaveable` with a custom type needs a `Saver` (or `rememberSerializable` for a `@Serializable` type). A list of products does not belong there; it belongs in the `ViewModel` and the repository.

### Saving state from a lifecycle-aware component

```kotlin
/** Keeps a scroll anchor for a custom View-based reader across recreation, without the Activity's help. */
class ReaderPositionSaver(
    private val owner: SavedStateRegistryOwner,
    private val reader: ReaderView,
) : DefaultLifecycleObserver {

    override fun onCreate(owner: LifecycleOwner) {
        val registry = this.owner.savedStateRegistry
        registry.registerSavedStateProvider(KEY) {
            bundleOf("chapter" to reader.chapterId, "offset" to reader.scrollOffset)
        }
        registry.consumeRestoredStateForKey(KEY)?.let { saved ->
            reader.restorePosition(saved.getString("chapter"), saved.getInt("offset"))
        }
    }

    private companion object { const val KEY = "reader_position" }
}
```

This is the mechanism `SavedStateHandle` and `rememberSaveable` are built on. Registering in `onCreate` matters: restored state can only be consumed after the registry has been restored, which happens during the owner's `onCreate`.

### Handling a configuration change yourself

```kotlin
class PlayerActivity : ComponentActivity() {
    // Manifest: android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout"

    private lateinit var playerView: PlayerView

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_player)
        playerView = findViewById(R.id.player)
        applyLayoutFor(resources.configuration)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig) // resources are already updated
        // Nothing is re-inflated: adjust whatever depends on configuration by hand.
        applyLayoutFor(newConfig)
    }

    private fun applyLayoutFor(config: Configuration) {
        val landscape = config.orientation == Configuration.ORIENTATION_LANDSCAPE
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (landscape) {
            controller.hide(WindowInsetsCompat.Type.systemBars())
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
        playerView.resizeMode = if (landscape) RESIZE_MODE_ZOOM else RESIZE_MODE_FIT
    }
}
```

Playback continues across rotation because the activity, its views and the player are untouched. The player must still save its position (in a `ViewModel` with `SavedStateHandle`) for process death and for configuration changes that are not declared, such as a locale or dark theme change.

### Reacting to configuration in Compose

```kotlin
@Composable
fun AdaptiveInbox(state: InboxUiState) {
    // Window size class recomposes on resize without activity recreation if you handle size changes.
    val windowSizeClass = currentWindowAdaptiveInfo().windowSizeClass
    val showTwoPanes = windowSizeClass.isWidthAtLeastBreakpoint(WindowSizeClass.WIDTH_DP_EXPANDED_LOWER_BOUND)

    // Reading LocalConfiguration subscribes to changes; Locale.getDefault() does not.
    val locale = ConfigurationCompat.getLocales(LocalConfiguration.current)[0] ?: Locale.getDefault()

    if (showTwoPanes) InboxListDetail(state, locale) else InboxList(state, locale)
}
```

### Detecting process death in production

```kotlin
class ExitReasonReporter(
    private val context: Context,
    private val analytics: Analytics,
) {
    fun reportPreviousExits() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        val am = context.getSystemService(ActivityManager::class.java)
        am.getHistoricalProcessExitReasons(context.packageName, /* pid = */ 0, /* maxNum = */ 5)
            .forEach { info ->
                analytics.log(
                    "process_exit",
                    mapOf(
                        "reason" to info.reason,           // e.g. REASON_LOW_MEMORY, REASON_ANR, REASON_CRASH
                        "importance" to info.importance,   // was it cached, visible, foreground?
                        "pss_kb" to info.pss,
                        "description" to (info.description ?: ""),
                        "timestamp" to info.timestamp,
                    ),
                )
            }
    }
}
```

`ApplicationExitInfo` (API 30) tells you why the previous process ended. On Android 17, a kill by the new app memory limits (based on device RAM) shows up as `REASON_OTHER` with "MemoryLimiter:AnonSwap" in the description, and from API 37.2 as `REASON_MEMORY_LIMITER`. Deduplicate by timestamp, because the API returns history, not only the latest exit.

### Testing recreation and process death

```kotlin
@Test
fun query_survives_recreation() {
    ActivityScenario.launch(SearchActivity::class.java).use { scenario ->
        onView(withId(R.id.query)).perform(typeText("boots"))
        scenario.recreate() // configuration-change style: ViewModel survives
        onView(withId(R.id.query)).check(matches(withText("boots")))
    }
}

@Test
fun viewModel_restores_from_saved_state() = runTest { // needs a rule that calls Dispatchers.setMain
    // Process death is "new ViewModel, old SavedStateHandle".
    val handle = SavedStateHandle(mapOf("query" to "boots"))
    val viewModel = SearchViewModel(FakeProductRepository(), handle)
    assertEquals("boots", viewModel.query.value)
}
```

```bash
# Real process death: put the app in the background first (press Home), then:
adb shell am kill com.example.shop
# Reopen from Recents: savedInstanceState is non-null, ViewModels and singletons are new.

# Do NOT use force-stop for this: it also discards the task and saved state.
adb shell am force-stop com.example.shop

# Developer options alternatives:
#  "Don't keep activities": destroys activities when they stop, process stays alive (statics survive!)
#  "Background process limit: No background processes": kills the process when it goes to background
```

## Pitfalls and interview traps

> [!TRAP]
> **"`ViewModel` survives process death."** It survives configuration changes only. After process death you get a brand-new `ViewModel`; only what was in its `SavedStateHandle` comes back. `onCleared` is not called on process death either.

> [!TRAP]
> **"I tested with Don't keep activities, so process death is covered."** That option destroys activities as they stop but keeps the process alive, so singletons, DI graphs, in-memory caches and static fields survive. The most common process death crash (a `lateinit` singleton or session that is now empty) never reproduces. Use `adb shell am kill` with the app in the background.

> [!TRAP]
> **"Add `android:configChanges` to fix lost state on rotation."** It hides the bug. The same state is lost on process death, on a locale or theme change you did not declare, and on large screens where you can no longer lock orientation. Fix where the state lives.

> [!TRAP]
> **"Android 17 stopped recreating activities on dark mode changes."** No. The exempted change is colour mode (wide gamut and HDR), plus keyboard, keyboard hidden, navigation, touchscreen and the desk UI mode. Night mode still recreates by default.

> [!WARNING]
> Putting a list of items, a bitmap or a large `Parcelable` into `SavedStateHandle`, `rememberSaveable` or navigation arguments eventually crashes with `TransactionTooLargeException`, often far from the code that caused it (on `onStop` of a different screen) because the 1 MB buffer is shared by the whole process. Save IDs and reload.

> [!WARNING]
> After process death, the system restores the **top** activity and screen directly. Code that assumes the user came through the splash or login screen (which initialised a session, loaded config, or populated a cache) crashes or shows empty data. Every screen must be able to start cold from its saved arguments.

> [!TRAP]
> **"`retain` is a lighter `ViewModel` that also survives process death."** It survives configuration changes without serialisation and does not survive process death. It also must not capture an `Activity` context, or it leaks the old activity across the change.

## Interview questions

### Q1. What is a configuration change? Give examples.

A configuration change is a change to the `Configuration` that resources are selected from: screen size and smallest width, orientation, density, locale and layout direction, font scale and font weight, UI mode (night, car, desk), keyboard and touchscreen availability, navigation type, colour mode, mobile country code and, on API 34+, grammatical gender. Common real triggers are rotation, resizing in multi-window or desktop windowing, folding or unfolding a foldable, toggling dark theme, changing the system language or per-app language, changing font size, and attaching a hardware keyboard. On large screens with targets of API 36 and 37, apps can no longer lock orientation, so these happen constantly.

### Q2. What exactly happens to an activity on a configuration change by default?

The system decides the change is not handled, so it destroys and recreates the activity. The old instance goes through `onPause`, `onStop`, `onSaveInstanceState` and `onDestroy` with `isChangingConfigurations()` returning true. Before destruction, `onRetainNonConfigurationInstance` hands the `ViewModelStore` to the framework. A new instance is created with the new configuration and resources, gets the saved Bundle in `onCreate` and the same `ViewModelStore`, so `by viewModels()` returns the existing `ViewModel`s. Fragments are recreated by class name and restored. The process, the `Application`, singletons and coroutines in `viewModelScope` are untouched. The UI is rebuilt from scratch, which is why it must be derivable from `ViewModel` state plus saved state.

### Q3. How does a `ViewModel` survive a configuration change? Why does it not survive process death?

`ComponentActivity` returns its `ViewModelStore` from `onRetainNonConfigurationInstance`. The framework holds that object in memory across the destroy and recreate and passes it to the new activity, which reuses the store. In `onDestroy`, the store is cleared only if the activity is finishing rather than changing configuration. Fragments and navigation entries have their own stores, kept by the `FragmentManager`'s non-config state or a `NavBackStackEntry`'s store. All of this lives in the process's heap. When the process is killed, the heap is gone, so the new process gets new `ViewModel`s. That is the reason `SavedStateHandle` exists: it bridges the `ViewModel` to the saved state Bundle, which the system holds outside the process.

### Q4. When would you use `android:configChanges`, and what are the risks?

I use it when recreation itself harms the user and the UI is able to adapt live: video players, camera previews, games, maps with heavy native state, and Compose apps that handle size and orientation through window size classes. With it declared, the activity keeps running, resources are updated, and `onConfigurationChanged` is called, but nothing is re-inflated, so alternative layouts and already-bound strings do not change unless I update them. The risks: missing a dependent value (wrong layout, stale strings, wrong insets), using it to hide state bugs that process death will expose, and declaring a partial set: rotation changes `orientation` and `screenSize`, resizing and folding also change `smallestScreenSize` and `screenLayout`, and if one is missing the activity is recreated anyway. I treat it as a deliberate, documented decision per activity, and I still test process death for that screen.

### Q5. What changed in Android 17 for configuration changes?

For apps targeting API 37, activities are no longer recreated by default for keyboard, keyboard hidden, navigation, touchscreen and colour mode changes, and for UI mode changes only when entering or leaving desk mode. The activity stays and gets `onConfigurationChanged`. The reasoning is that these changes rarely need new resources, and recreation was costing users their place, for example when connecting a keyboard to a tablet. Activities that rely on resources qualified by these values opt back in with `android:recreateOnConfigChanges`, for example `keyboard|keyboardHidden` for a `layout-keyboard` variant.

Two related points. Dark theme is a `uiMode` night change and still recreates by default. And for all apps on Android 17, whatever the target, an unhandled change such as rotation no longer restores the previous soft keyboard visibility, so a screen that wants the keyboard up after rotation must request it.

### Q6. Your app is portrait-only. What happens on a tablet with Android 16 and 17 targets?

For apps targeting API 36, on displays with a smallest width of at least 600 dp, the system ignores `screenOrientation`, `resizeableActivity="false"`, aspect ratio limits and `setRequestedOrientation()`. The app fills the window in either orientation, in full screen and in multi-window. Android 16 had a temporary opt-out property; targeting API 37 removes it. Only games, users who explicitly choose the app default in the aspect ratio settings, and smaller screens are exempt. So the app now meets rotation, resizing and folding on every large device. The fix is not to fight it: layouts adapt with window size classes, state survives recreation, and I test on a tablet and foldable emulator plus resizable desktop windows. Phones under sw600dp still respect the lock.

> [!SENIOR]
> Frame it as a product change with a deadline: Play requires new apps and updates to target API 36 since 31 August 2026, so "portrait-only on tablets" now survives only through the temporary opt-out, which ends when you target API 37. A lead would audit screens for orientation assumptions, prioritise by tablet traffic, and add large-screen checks to CI.

### Q7. What is process death, when does it happen, and what does the user see?

Process death is the system killing your app's process while it is in the background, usually because the low memory killer needs memory and your process is cached. It also happens after a crash in a background component or when the user revokes a permission from settings. The user does not see it: the task stays in Recents, and when they return, the system starts a new process, runs `Application.onCreate`, and recreates the top activity with its saved Bundle. Activities further down are recreated only when the user goes back to them. Everything in memory is gone: `ViewModel`s, singletons, caches, static fields, running coroutines. What comes back is saved state (Bundles, `SavedStateHandle`, `rememberSaveable`, fragment arguments, the navigation back stack), the launching intents, and persistent storage. It is different from the user swiping the app away, finishing it or force stopping it, which discard saved state too.

### Q8. Compare `ViewModel`, saved instance state and persistent storage.

| | ViewModel | Saved state (`SavedStateHandle`, `rememberSaveable`) | Persistent storage (Room, DataStore) |
| --- | --- | --- | --- |
| Survives configuration change | Yes | Yes | Yes |
| Survives process death | No | Yes | Yes |
| Survives finish or swipe away | No | No | Yes |
| Size | Limited by memory | Small, under about 50 KB | Large |
| Speed | Memory | Serialised over Binder | Disk I/O, must be off the main thread |
| Holds | Screen state, loaded data, in-flight work | User input and identifiers: query, selected ID, scroll anchor, step in a flow | User data, drafts, caches |

I use all three together: the `ViewModel` holds the screen's state and loads it from repositories backed by persistent storage, and saves only the small inputs needed to rebuild that state into `SavedStateHandle`.

### Q9. What are the limits of the saved state Bundle, and what happens if you exceed them?

The Bundle is sent to `system_server` through Binder and stored with the activity record for as long as the user can navigate back. Binder's transaction buffer is 1 MB per process, shared by every transaction in flight, and since API 24 exceeding it throws `TransactionTooLargeException` as a crash. Android recommends keeping saved state under 50 KB. Because the buffer is shared, the crash often appears in an unrelated place, typically in `onStop` of whichever activity was saving when the total got too big, with a stack trace that names only framework classes (`PendingTransactionActions$StopInfo.run`). I diagnose with a library such as TooLargeTool or by logging Bundle sizes per key in debug builds, and fix it by saving identifiers instead of objects: an article ID, not the article; a list of selected IDs, not a list of models.

### Q10. How does `SavedStateHandle` work, and what can you store in it?

It is a key-value map handed to a `ViewModel` by its factory through `CreationExtras`, backed by the owner's `SavedStateRegistry`. When the owner saves state, the handle writes its map into the Bundle under its own key; after process death, the new `ViewModel` receives a handle pre-filled with the saved values. It is also pre-populated with arguments: intent extras for an activity, fragment arguments, or the navigation destination's arguments, which is why `toRoute<T>()` reads typed routes from it. Values must be Bundle-compatible: primitives, strings, `Parcelable`, `Serializable` and their arrays and lists. Beyond that, `getStateFlow` exposes a key as a `StateFlow`, `saveable` and `setSavedStateProvider` adapt custom objects, and the `androidx.lifecycle.serialization.saved` delegate stores `@Serializable` classes. I keep it to small, user-owned state.

### Q11. In Compose, when do you use `remember`, `rememberSaveable`, `retain` and a `ViewModel`?

`remember` keeps a value across recompositions of the same composable; it is lost when the activity is recreated. `rememberSaveable` writes into the saved state registry, so it survives recreation and process death; it is for small UI element state such as a selected tab, an expanded flag or text field content that is not in a `ViewModel`, and it needs a `Saver` or `rememberSerializable` for custom types. `retain` (Compose 1.10) keeps a value across configuration changes without serialising it, but not across process death: good for a media player or a large in-memory object tied to the UI, never for anything holding an `Activity` context. A `ViewModel` holds screen-level state and business logic, survives configuration changes, scopes coroutines, and uses `SavedStateHandle` for process death. The question I ask is: whose state is it (UI element or screen) and what must it survive.

### Q12. How do you test process death properly?

There are three levels. Unit tests: process death for a `ViewModel` is "new instance, old `SavedStateHandle`", so I construct the `ViewModel` with a pre-filled handle and assert it rebuilds its state. Instrumented tests: `ActivityScenario.recreate()` covers configuration changes only (the `ViewModel` survives), so for real process death I script `adb shell am kill <package>` with the app in the background and relaunch from Recents, or use the "Background process limit: No background processes" developer option. Manual and exploratory: navigate deep, background the app, kill it, return, and also go back through every previous screen, because each is recreated lazily. Two common mistakes: relying on "Don't keep activities", which keeps the process and its singletons, and using `am force-stop`, which discards the task and saved state, so it tests a fresh start instead.

> [!SENIOR]
> Put it in CI. A small Macrobenchmark or UI Automator suite that backgrounds the app, kills it with `am kill`, and resumes on the five highest-traffic screens catches most regressions. Pair it with production data from `ApplicationExitInfo` to know how often users actually hit process death on each device tier.

### Q13. After process death, how do you restore navigation and screen state correctly?

The navigation library saves its back stack in saved state: Navigation Compose and fragments' Navigation restore the stack and each entry's arguments and `SavedStateHandle`; in Navigation 3, where I own the back stack, I keep it in a `rememberNavBackStack` or a `ViewModel` with `SavedStateHandle` using serialisable keys. Each destination must then be able to rebuild itself from its arguments alone: the detail screen gets an ID and loads the item from the repository, it does not expect an object passed in memory from the previous screen. App-wide prerequisites (session, feature flags, configuration) must be restorable on demand: the `Application` or a startup initialiser restores the session from encrypted storage, and screens observe its state instead of assuming it is already loaded. Finally, deep links and saved state must agree: if the user's session expired while dead, the restored screen redirects to login and then back.

### Q14. A crash appears only in production: a `NullPointerException` on `UserSession.current` in a deep screen. What is going on?

Almost certainly process death. `UserSession.current` is a singleton populated by the splash or login screen. When the process dies while the user is on a deep screen and they return, the system recreates that deep screen directly; the splash never runs, so the singleton is empty. It never reproduces in development because developers rarely background the app long enough on high-memory devices, and "Don't keep activities" keeps the singleton alive. I confirm it by backgrounding and running `am kill`, and by checking `ApplicationExitInfo` and crash timestamps relative to app resume. The fix is to make the session restorable: persist the session reference in encrypted storage, expose it as a `StateFlow` from a repository that loads lazily, and have screens handle "not yet loaded" and "signed out" states. Removing `lateinit` global state is the long-term fix.

### Q15. What survives when the user swipes the app away from Recents, versus process death, versus a configuration change?

A configuration change keeps the process, so everything in memory survives except the activity and its views; `ViewModel`s and saved state come back. Process death keeps only what is outside the process: the task, the saved state Bundles, launching intents, and persistent storage. Swiping the task away from Recents removes the task and its saved state; whether the process is killed immediately depends on the device and on running services, but the next launch is a fresh start with no saved state, and `ViewModel`s are cleared. Force stop kills the process and discards tasks and saved state, and additionally puts the app in the stopped state, so alarms are cancelled and it receives no broadcasts until the user opens it again. Only persistent storage survives the last two.

### Q16. Long-running work and configuration changes: where should a 30-second upload live?

Not in the activity, which is destroyed on rotation, and not only in the `ViewModel`, which dies with the process when the user leaves and memory runs low. Work that must finish even if the user leaves belongs in WorkManager (with an expedited request or a foreground service type if it must start immediately), where it survives process death and is retried by the system. The `ViewModel` observes the work's progress by ID and exposes it as UI state; the work ID itself goes into `SavedStateHandle` so the screen can reattach after process death. Work that only matters while the user is looking (loading a screen) belongs in `viewModelScope`, which survives rotation and is correctly cancelled when the user leaves.

### Q17. How do you measure process death and state loss in production?

`ActivityManager.getHistoricalProcessExitReasons` (`ApplicationExitInfo`, API 30) reports why previous processes ended: low memory, crash, ANR, user request, permission change, and others, with the process importance at the time and memory figures. I log it at startup, deduplicated by timestamp, segmented by device RAM and OS version. On Android 17, kills from the new app memory limits show a "MemoryLimiter:AnonSwap" description (`REASON_MEMORY_LIMITER` from API 37.2), which tells me the app's own memory use, not system pressure, caused the kill. On the state side, I add a debug-build check that logs saved state size per key, and an analytics event when a screen is restored with a non-null saved state, so I know how often restoration paths actually run and can prioritise testing them.

### Q18. Design a state restoration policy for a large app with many teams.

I would define three tiers and make them the default path in our base classes and templates. Tier one, persistent: user data and drafts go to Room or DataStore through repositories, saved as the user types with a debounce. Tier two, saved state: every screen's `ViewModel` stores only identifiers and user input in `SavedStateHandle`, with a size budget (for example a few kilobytes per screen) enforced by a debug check. Tier three, memory: everything else, rebuilt from tiers one and two. Navigation uses serialisable routes so the back stack restores. App-wide dependencies are lazily restorable, with no `lateinit` globals populated by a particular screen. For enforcement: a lint rule against large `Parcelable`s in saved state, unit tests that construct each `ViewModel` from a saved handle, and a CI job that kills the process on the top screens. For visibility: `ApplicationExitInfo` and restoration analytics on a dashboard.

> [!SENIOR]
> The lead-level insight is that process death is a default path on low-end devices, not an edge case, and that it shares a code path with deep links and notifications: a screen that can start cold from its arguments handles all three. Making that a review checklist item removes a whole class of production-only crashes.

### Q19. A five-step signup form loses data in production when users switch to their email app to copy a code. How do you investigate and fix it?

Switching to the email app puts our process in the background; on low-memory devices it is killed. On return, step 4 is recreated, but the form data from steps 1 to 3 lived in a shared `ViewModel` and is gone, so either the screen crashes or the user sees empty fields. I reproduce with `am kill`, then check `ApplicationExitInfo` to confirm low memory kills during signup. The fix: the flow's `ViewModel` is scoped to the signup navigation graph and keeps the user-entered fields (name, email, choices) in its `SavedStateHandle`, which is small text. Sensitive values such as passwords are not saved in plain Bundles; I either ask again or keep them in encrypted storage with a short expiry. The current step is part of the restored back stack. As a product improvement, Android's SMS Retriever or the user consent API avoids the app switch for codes sent by SMS, which also matters because Android 17 delays third-party access to SMS one-time codes.

## Problem solving

### Problem 1: A search screen that survives everything

Build the state handling for a search screen: a query field, a category chip, results from the network, and the list's scroll position. Requirements: rotation must not refetch or lose scroll; after process death the user sees the same query, category and approximately the same scroll position; results do not need to be identical.

#### Solution

```kotlin
class SearchViewModel(
    private val repository: SearchRepository,
    private val handle: SavedStateHandle,
) : ViewModel() {

    val query = handle.getStateFlow("query", "")
    val category = handle.getStateFlow<String?>("category", null)

    @OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
    val results: StateFlow<ResultsUi> = combine(query.debounce(300), category, ::Pair)
        .distinctUntilChanged()
        .mapLatest { (q, c) ->
            if (q.isBlank()) ResultsUi.Idle
            else try {
                ResultsUi.Loaded(repository.search(q, c))
            } catch (e: CancellationException) {
                throw e // a newer query replaced this one: not an error
            } catch (e: Exception) {
                ResultsUi.Error
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ResultsUi.Idle)

    fun onQuery(value: String) { handle["query"] = value }
    fun onCategory(value: String?) { handle["category"] = value }
}

@Composable
fun SearchScreen(viewModel: SearchViewModel = hiltViewModel()) {
    val query by viewModel.query.collectAsStateWithLifecycle()
    val results by viewModel.results.collectAsStateWithLifecycle()

    // rememberLazyListState is saveable: first visible index and offset survive both events.
    val listState = rememberLazyListState()

    Column {
        SearchField(query, viewModel::onQuery)
        CategoryChips(onSelect = viewModel::onCategory)
        when (val r = results) {
            is ResultsUi.Loaded -> LazyColumn(state = listState) {
                items(r.items, key = { it.id }) { ProductRow(it) }
            }
            ResultsUi.Error -> ErrorState()
            ResultsUi.Idle -> Unit
        }
    }
}
```

On rotation the `ViewModel` and its `results` survive (the `WhileSubscribed(5_000)` window covers the gap), and `rememberLazyListState` restores the scroll. After process death, `query` and `category` come back from the handle, the search runs again, and the list state restores the saved index once items arrive. Saved state is two strings plus two integers. The trade-off: if results changed on the server, the restored index may point at a different item; keying by stable IDs keeps rows consistent, and for strict "same item" restoration you would save the first visible item's ID and scroll to it when it appears.

### Problem 2: Keep video playing through rotation

A video screen restarts playback from the beginning on every rotation and after returning from the background. Propose two designs and compare them.

#### Solution

**Design A: keep the player alive across configuration changes.** In Compose, `retain { ExoPlayer.Builder(appContext).build() }` or a `ViewModel` owning the player (with application context) keeps the same instance through recreation; the `PlayerView` or `PlayerSurface` is re-attached to the new UI. No `configChanges` needed, and other configuration changes (locale, theme) also keep playback. The player must be released in `onCleared` or by the retain lifecycle when the screen is really gone.

**Design B: declare `configChanges`.** `orientation|screenSize|smallestScreenSize|screenLayout` keeps the activity alive on rotation and resizing, and `onConfigurationChanged` switches to full screen. Smoothest transition, since the surface is never torn down. But theme or locale changes still recreate, and every configuration-dependent value has to be updated by hand.

Both need the same process death handling:

```kotlin
class PlayerViewModel(app: Application, private val handle: SavedStateHandle) : AndroidViewModel(app) {
    private val videoId: String = checkNotNull(handle["videoId"])
    val player: ExoPlayer = ExoPlayer.Builder(app).build().apply {
        setMediaItem(MediaItem.fromUri(videoUri(videoId)))
        seekTo(handle.get<Long>("positionMs") ?: 0L) // restored after process death
        prepare()
    }

    // Call from an ON_STOP observer, passing activity.isChangingConfigurations.
    fun onStop(changingConfigurations: Boolean) {
        handle["positionMs"] = player.currentPosition // small, saved with the activity's state
        if (!changingConfigurations) player.pause()   // keep playing through rotation
    }

    override fun onCleared() = player.release()
}
```

I would pick A for a Compose app (state in the right place, works for every configuration change) and B only for a dedicated full-screen player activity where the seamless surface matters most. Either way, the position is saved on `onStop` so a process kill resumes at the right spot.

### Problem 3: The checkout that crashes after a phone call

Users report crashes on the payment screen after taking a phone call. Stack traces show `UninitializedPropertyAccessException: lateinit property cart has not been initialized` in `PaymentViewModel`. The code:

```kotlin
object CheckoutState { lateinit var cart: Cart }

class CartFragment : Fragment() {
    private fun goToPayment(cart: Cart) {
        CheckoutState.cart = cart
        findNavController().navigate(R.id.payment)
    }
}

class PaymentViewModel : ViewModel() {
    val total = CheckoutState.cart.total
}
```

Explain and fix.

#### Solution

During the call the app is in the background and the process is killed. On return, the payment destination is restored directly from the saved back stack; `CheckoutState` is a fresh object with an uninitialised `cart`. Developers never see it because their process survives calls. Pass an identifier through navigation, persist the cart, and load it:

```kotlin
@Serializable
data class PaymentRoute(val cartId: String)

class CartFragment : Fragment() {
    private fun goToPayment(cartId: String) {
        findNavController().navigate(PaymentRoute(cartId)) // type-safe route, saved with the back stack
    }
}

@HiltViewModel
class PaymentViewModel @Inject constructor(
    cartRepository: CartRepository,          // backed by Room: the cart survives process death
    handle: SavedStateHandle,
) : ViewModel() {
    private val route = handle.toRoute<PaymentRoute>()

    val uiState: StateFlow<PaymentUi> = cartRepository.observeCart(route.cartId)
        .map { cart -> if (cart == null) PaymentUi.CartGone else PaymentUi.Ready(cart.total) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), PaymentUi.Loading)
}
```

The screen now starts cold from its route, handles "loading" and "cart no longer exists" states, and needs no global. Add a regression test (with Robolectric, because `toRoute` reads a `Bundle`) that constructs `PaymentViewModel` from a `SavedStateHandle` containing only the route, and a CI step that kills the process on the payment screen.

## Recap

- A configuration change recreates the activity by default; the process, singletons and `ViewModel`s survive. Process death kills everything in memory; only saved state and storage survive.
- `ViewModel` survives configuration changes via `onRetainNonConfigurationInstance` and the `ViewModelStore`, never process death. `SavedStateHandle` bridges it to the saved Bundle.
- `android:configChanges` keeps the activity and calls `onConfigurationChanged`, but nothing is re-inflated. Use it deliberately, not to hide state bugs.
- Android 17 (target 37): no restart by default for keyboard, keyboard hidden, navigation, touchscreen, colour mode and desk UI mode; opt back in with `android:recreateOnConfigChanges`. Dark theme still recreates. IME visibility is no longer restored after unhandled changes for all apps.
- On sw600dp and larger, API 36+ targets cannot lock orientation, resizability or aspect ratio, and the API 37 target removes the temporary opt-out.
- The saved Bundle crosses Binder (1 MB per process shared buffer, `TransactionTooLargeException`); keep it under 50 KB. Save IDs and user input, not data.
- Persist user data, save identifiers, keep the rest in memory: Room/DataStore, `SavedStateHandle`/`rememberSaveable`, `ViewModel`/`retain`.
- Test process death with `adb shell am kill` on a backgrounded app; "Don't keep activities" keeps the process and `force-stop` discards saved state.
- Every screen must start cold from its arguments: no globals populated by a previous screen. Measure kills with `ApplicationExitInfo`.
