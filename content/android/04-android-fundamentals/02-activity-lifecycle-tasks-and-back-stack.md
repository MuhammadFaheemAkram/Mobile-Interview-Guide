---
title: Activity Lifecycle, Tasks & Back Stack
summary: Every activity callback and what belongs in it, multi-window and PiP, saved state timing, tasks, launch modes and intent flags, predictive back and mandatory edge-to-edge.
level: core
tags: [android, kotlin, activity, lifecycle, tasks, back-stack, launch-modes, predictive-back, edge-to-edge]
checked: 2026-12-23
---

## Overview

Someone taps a notification for parcel 71, later one for parcel 88, and both times the right parcel opens. In the evening the phone switches to dark mode, and the screen jumps back to parcel 71.

```kotlin
// ParcelActivity, android:launchMode="singleTop"
override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    viewModel.open(intent.getStringExtra("parcelId"))
    setContent { ParcelScreen(viewModel) }
}

override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    viewModel.open(intent.getStringExtra("parcelId"))
}
```

The second tap reused the activity, so only `onNewIntent` ran. Dark mode destroyed the activity and created it again, and `onCreate` read the activity's stored intent, which was still the first one. The missing call is `setIntent(intent)`. It repairs this case, but not process death: there the system starts the activity from the first intent again, so the parcel ID belongs in saved state too.

An `Activity` is the component the system uses to put a window on screen and to route navigation into your app. The system, not your code, decides when it is created, paused, stopped and destroyed. Many classic Android bugs come from a wrong assumption about that.

Interviewers check three things:

- **What each callback guarantees**, which ones may never be called and where the process can be killed.
- **Tasks and the back stack** as a system feature that spans apps, so you can reason about launch modes, intent flags and deep links.
- Whether you are current: **predictive back** (callbacks registered ahead of time instead of `onBackPressed`), **multi-resume** in multi-window, and mandatory **edge-to-edge** for apps that target recent API levels.

Even in a single-activity, Compose-first app, the activity lifecycle is the root of the others you use: `ViewModel`, `lifecycleScope`, `repeatOnLifecycle`, Compose `LocalLifecycleOwner` and fragments all derive from it.

## How it works under the hood

### Who drives the lifecycle

The activity lifecycle is driven from `system_server`. The **ActivityTaskManagerService** (ATMS) keeps the model of tasks, activity records and which window is visible or focused. When something changes (the user taps an icon, another activity starts, the screen turns off, a window loses focus), ATMS sends a lifecycle transaction to your process over Binder. In your process, `ActivityThread` receives it as a `ClientTransaction` with a target state, posts it to the main thread, and the `TransactionExecutor` calls the callbacks needed to reach that state in order. If the target is `RESUMED` and the activity is `CREATED`, you get `onStart` then `onResume`, never a skipped step.

That has two consequences worth saying in an interview:

- **Callbacks run on the main thread, one after another.** A slow `onPause` delays the next activity's `onResume`, because the system waits for the current activity to pause before resuming the next one.
- **The system holds the truth.** If your process dies, ATMS still has the activity records and the saved state Bundles, which is how it can recreate your stack later.

### The callbacks and the states

AndroidX `Lifecycle` models the activity as five states. Callbacks are the edges between them.

```mermaid
stateDiagram-v2
  [*] --> Initialized
  Initialized --> Created: onCreate
  Created --> Started: onStart
  Started --> Resumed: onResume
  Resumed --> Started: onPause
  Started --> Created: onStop
  Created --> Started: onRestart then onStart
  Created --> Destroyed: onDestroy
  Destroyed --> [*]
```

Note the naming trap: after `onPause` the `Lifecycle` state is `STARTED`, and after `onStop` it is `CREATED`. A collector bound to `Lifecycle.State.STARTED` therefore stops when `onStop` runs, not when `onPause` runs.

| Callback | Lifecycle state after it | Visible | Typical work |
| --- | --- | --- | --- |
| `onCreate(savedInstanceState)` | CREATED | No | `setContent` or `setContentView`, get the `ViewModel`, read intent extras, restore saved state, register `ActivityResult` launchers, call `enableEdgeToEdge()` |
| `onStart` | STARTED | Yes | Start things the user can see: UI-bound collectors (via `repeatOnLifecycle`), location updates for the visible map, sensor listeners |
| `onResume` | RESUMED | Yes, interactive | Things that need focus or exclusive access: camera preview, resuming a paused game, re-checking a permission the user may have changed |
| `onPause` | STARTED | Usually still visible | Release exclusive resources (camera), pause work that must stop while not interactive. Keep it very short |
| `onStop` | CREATED | No | Release what is only needed while visible, persist drafts, stop UI collectors |
| `onRestart` | (then onStart) | No | Rarely needed: signals that a stopped activity is starting again |
| `onDestroy` | DESTROYED | No | Final cleanup of things you created in `onCreate`. Check `isFinishing` or `isChangingConfigurations` to know why |

### Which callbacks you can rely on

Since Android 3.0, a process hosting an activity is not considered killable until `onStop` has returned. So `onPause` and `onStop` are reliably called before the system can kill the process for memory. `onDestroy` is **not** reliable: if the system kills your process while the activity is stopped, no further callback runs. Anything that must be saved goes in `onStop` at the latest, and ideally earlier (save drafts as the user types, or in the `ViewModel` and a repository).

### Order of callbacks between two activities

When activity A starts activity B in the same task:

```mermaid
sequenceDiagram
  participant A as ActivityA
  participant S as SystemServer
  participant B as ActivityB
  A->>S: startActivity for B
  S->>A: pause
  A->>A: onPause
  S->>B: launch
  B->>B: onCreate, onStart, onResume
  S->>A: stop when B covers it
  A->>A: onStop
  A->>A: onSaveInstanceState
```

Then when the user goes back from B:

1. B `onPause`
2. A `onRestart`, `onStart`, `onResume`
3. B `onStop`, `onDestroy`

The important detail is that **A's `onPause` completes before B is created**, and **A's `onStop` runs only after B is resumed**. This is why heavy work in `onPause` makes every screen transition slower, and why you should not try to hand data from A's `onStop` to B's `onCreate`.

If B is translucent or a dialog-themed activity, A gets `onPause` but not `onStop`, because A is still partly visible. An in-window `Dialog`, `AlertDialog` or bottom sheet does not change A's lifecycle at all.

### `onSaveInstanceState` and `onRestoreInstanceState`

The system calls `onSaveInstanceState(outState)` when an activity might be destroyed and later recreated without the user asking for it: a configuration change, or being stopped while the process could be killed.

- Since **API 28**, it is called **after `onStop`**. Before API 28 it was called before `onStop`, with no guaranteed order relative to `onPause`.
- It is **not** called when the user finishes the activity (back press on a non-root activity, `finish()`), because nothing will be restored.
- `onRestoreInstanceState(savedInstanceState)` is called after `onStart`, only when there is a Bundle. The same Bundle is also passed to `onCreate`, where it is `null` on a fresh start.
- Default implementations save the view hierarchy state (text in `EditText` with an ID, scroll positions) and the fragment state. AndroidX layers its own `SavedStateRegistry` on top, which `SavedStateHandle` and Compose `rememberSaveable` use.

Bundle size limits, process death and how this interacts with `ViewModel` belong to the configuration changes topic. The short version: the Bundle is held by the system process, so keep it small (Android recommends under 50 KB) and never put large lists or bitmaps in it.

### Multi-window, multi-resume and picture-in-picture

Before Android 10, only the focused activity was resumed; others visible in split screen were paused. Since **Android 10 (API 29), all top visible activities are resumed** (multi-resume). Only one of them is the **top resumed** activity, the one with input focus, and it gets `onTopResumedActivityChanged(isTopResumedActivity: Boolean)`.

Practical rules that follow:

- Do not stop video or animations in `onPause`; a paused activity may still be fully visible in multi-window. Use `onStop`.
- Exclusive resources such as the camera may be taken by another resumed app. Release or reacquire them on `onTopResumedActivityChanged` and handle the camera's disconnect callbacks.
- Entering or leaving multi-window and resizing are configuration changes (size, `screenLayout`), handled like rotation.

**Picture-in-picture**: the activity in the PiP window is paused but visible. Media playback must keep going in `onPause` and stop in `onStop`. You get `onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)`; on Android 12+ `setAutoEnterEnabled(true)` in `PictureInPictureParams` lets the system enter PiP smoothly when the user goes home.

### Tasks and the back stack

A **task** is a collection of activities the user sees as one "app" in the Recents screen. Each task has its own back stack. A task can contain activities from several apps: when your app opens the camera app with an implicit intent, the camera activity is pushed onto your task by default.

```mermaid
flowchart LR
  subgraph T1["Task 1: your app"]
    direction TB
    A1["MainActivity root"] --> A2["DetailActivity"] --> A3["Camera from another app"]
  end
  subgraph T2["Task 2: browser"]
    direction TB
    B1["BrowserActivity root"]
  end
  R["Recents screen"] --> T1
  R --> T2
```

Key facts:

- Starting an activity pushes it on the current task's stack. Back pops it.
- Pressing Home moves the whole task to the background; it keeps its stack.
- **Root launcher activities on Android 12+**: when the user presses back on the root activity of a task launched from the launcher (an activity with `ACTION_MAIN` and `CATEGORY_LAUNCHER`), the system **moves the task to the background instead of finishing the activity**, like Home. On Android 11 and lower it was finished. This turns many cold starts into warm starts, and it means "back on the root screen" no longer reliably triggers `onDestroy`.
- If the user leaves a task for a long time, the system may clear it back to its root activity, unless the root sets `alwaysRetainTaskState`.

### Launch modes

The `android:launchMode` attribute on an activity declares how new instances relate to tasks. Intent flags set by the caller can override or combine with it.

| Mode | New instance each time? | Which task | On reuse |
| --- | --- | --- | --- |
| `standard` (default) | Yes | The caller's task | Not reused |
| `singleTop` | Only if not already on top of the current task | The caller's task | `onNewIntent` if on top |
| `singleTask` | One instance in the system | Root of a new task, or the existing task with the same affinity | `onNewIntent`, activities above it are destroyed |
| `singleInstance` | One instance in the system | Its own task, alone | `onNewIntent`. Anything it starts opens in another task |
| `singleInstancePerTask` (API 31) | One per task, always the root | Root of a task. Several tasks allowed with `FLAG_ACTIVITY_MULTIPLE_TASK` or `FLAG_ACTIVITY_NEW_DOCUMENT` | `onNewIntent`, activities above it are destroyed |

The subtle points:

- `singleTop` only checks the **top** of the **current** task. With A-B-C-D and an intent for B, you get A-B-C-D-B.
- `singleTask` uses **affinity**, not just "a new task". By default every activity in your app has the same affinity (the package name), so a `singleTask` activity started from inside your own app often lands in **your existing task**, and everything above it is destroyed. Engineers who expect "a separate task" are surprised.
- With `singleTask`, the back stack below the reused instance stays. If task A-B-C is in the background and another app starts B (`singleTask`), the user sees B, C is destroyed, and back goes to A.
- `singleInstance` makes navigation confusing: the activity is alone in its task, so anything it starts goes elsewhere. It is mainly for things like a launcher home screen or an in-call screen.

### Intent flags

| Flag | Effect | Typical use |
| --- | --- | --- |
| `FLAG_ACTIVITY_NEW_TASK` | Start in a new task, or bring the existing task with the same affinity to front | Required when starting from a non-activity `Context` (service, application, receiver). Notification and widget launches |
| `FLAG_ACTIVITY_SINGLE_TOP` | Like `singleTop` for this launch | Avoid duplicates when re-launching the current screen |
| `FLAG_ACTIVITY_CLEAR_TOP` | If the target already exists in the task, destroy everything above it and deliver the intent | "Go back to home" from deep inside a flow |
| `FLAG_ACTIVITY_CLEAR_TASK` | With `NEW_TASK`: clear the whole existing task before starting | Logout, onboarding finished |
| `FLAG_ACTIVITY_MULTIPLE_TASK` | With `NEW_TASK` or `NEW_DOCUMENT`: allow a new task even if one exists | Document-style apps, multi-instance windows |
| `FLAG_ACTIVITY_NO_HISTORY` | Activity is finished when the user leaves it | Interstitial screens |
| `FLAG_ACTIVITY_REORDER_TO_FRONT` | Move an existing instance to the top instead of creating one | Rare; easy to misuse |

`CLEAR_TOP` has a classic surprise: if the target activity uses the `standard` launch mode and you do not also set `SINGLE_TOP`, the existing instance is **destroyed and recreated**, not reused. Add `FLAG_ACTIVITY_SINGLE_TOP` if you want `onNewIntent` instead.

### Task affinity and task hijacking

`taskAffinity` names the task an activity prefers. It matters in two cases: with `FLAG_ACTIVITY_NEW_TASK` (the system looks for an existing task with that affinity) and with `allowTaskReparenting` (an activity can move to its preferred task when that task comes to the front).

Affinity was the basis of the **StrandHogg** task hijacking attacks: a malicious app declares an activity whose affinity matches your package name, so it can appear inside your task when the user opens your app, for example as a fake login screen. The platform fixes shipped in 2019 and 2020, and Android's security guidance ties full protection to Android 11 (API 30) and above, because the second variant cannot be mitigated by app configuration alone. For older supported versions, a common hardening step is `android:taskAffinity=""` on the launcher and sensitive activities, so no other app can share the affinity.

### Back navigation: from `onBackPressed` to predictive back

The old model was synchronous: the system delivered `KEYCODE_BACK`, `Activity.onBackPressed()` ran, and your app decided on the spot. That prevents a **preview** animation, because the system cannot know in advance whether your app will handle back or let it go home.

Predictive back moves the decision earlier: the app **registers** in advance whether it wants to handle back. If nothing is registered, the system knows back will leave the activity or task and can animate a preview (back-to-home, cross-task, cross-activity) while the user is still dragging.

| Android version | What changed |
| --- | --- |
| Android 13 (API 33) | `OnBackInvokedDispatcher` added, `Activity.onBackPressed` deprecated, opt in with `android:enableOnBackInvokedCallback="true"` |
| Android 14 (API 34) | In-app progress callbacks for custom animations, cross-activity animations behind a developer option |
| Android 15 (API 35) | System animations (back-to-home, cross-task, cross-activity) shown for apps that opted in |
| Android 16 (API 36) | For apps targeting 36 on Android 16+, system animations are on by default, `onBackPressed` is **not called** and `KEYCODE_BACK` is **not dispatched**. Temporary opt-out: `android:enableOnBackInvokedCallback="false"` |

In AndroidX you use `OnBackPressedDispatcher`, which sits on top of the platform dispatcher and works on all API levels:

```mermaid
flowchart TD
  G["Back gesture or button"] --> P["Platform OnBackInvokedDispatcher"]
  P --> D["AndroidX OnBackPressedDispatcher"]
  D --> C{"Any enabled callback?"}
  C -->|"yes"| L["Most recently added enabled callback handles it"]
  C -->|"no"| F["System default: finish activity or move task to back, with preview animation"]
```

Rules of the dispatcher:

- Callbacks are ordered: the **most recently added enabled** callback wins.
- A callback added with a `LifecycleOwner` is only active while that owner is at least `STARTED`, and is removed when it is destroyed.
- The `isEnabled` flag **must reflect the current state** at all times. Enabling a callback and then deciding inside it to "do nothing" breaks predictive back, because the system already committed to letting your app handle it.
- Fragments (`FragmentManager`), Navigation, Compose `BackHandler` and `PredictiveBackHandler` all register callbacks with this same dispatcher.

### Edge-to-edge is mandatory

For apps targeting **API 35**, running on Android 15+, the system draws your window edge-to-edge by default: the app draws behind the status bar and navigation bar, and the system bars are transparent (gesture navigation) or translucent. `R.attr#windowOptOutEdgeToEdgeEnforcement` was the escape hatch; for apps targeting **API 36** it is deprecated and disabled on Android 16 devices. Since Google Play requires new apps and updates to target API 36 from 31 August 2026, every maintained app now has to handle insets properly.

Call `enableEdgeToEdge()` (AndroidX Activity) in `onCreate` so older versions behave the same way and system bar icon colours follow your theme, then apply insets: `WindowInsetsCompat` in Views, `Modifier.windowInsetsPadding`, `safeDrawingPadding` and Material 3 scaffolds in Compose. The details of insets live in the View animations and Compose adaptive topics.

## Code examples

### A lifecycle-aware component instead of overriding callbacks

Overriding six callbacks in every activity spreads resource handling across the class. A `DefaultLifecycleObserver` keeps acquire and release together.

```kotlin
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

/**
 * Starts location updates while the screen is visible and stops them when it is not.
 * Visible, not resumed: in multi-window a paused activity can still show the map.
 */
class VisibleLocationUpdates(
    private val client: LocationClient,          // your wrapper over FusedLocationProviderClient
    private val onLocation: (Location) -> Unit,
) : DefaultLifecycleObserver {

    private var subscription: LocationClient.Subscription? = null

    override fun onStart(owner: LifecycleOwner) {
        subscription = client.subscribe(intervalMillis = 5_000, onLocation)
    }

    override fun onStop(owner: LifecycleOwner) {
        subscription?.cancel()
        subscription = null
    }
}

class MapActivity : ComponentActivity() {
    private val viewModel: MapViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        lifecycle.addObserver(VisibleLocationUpdates(LocationClient(this), viewModel::onLocation))

        setContent { MapScreen(viewModel) }
    }
}
```

Adding the observer in `onCreate` is safe: if you add it later, the `Lifecycle` replays the events needed to bring the observer to the current state, so it still gets `onStart` if the activity is already started.

### Collecting flows only while visible

```kotlin
class OrdersActivity : AppCompatActivity() {
    private val viewModel: OrdersViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val binding = ActivityOrdersBinding.inflate(layoutInflater)
        setContentView(binding.root)

        lifecycleScope.launch {
            // Starts collecting at STARTED, cancels on onStop, restarts on the next onStart.
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.uiState.collect { state -> binding.render(state) }
            }
        }
    }
}
```

`repeatOnLifecycle(STARTED)` cancels the inner block when `onStop` runs, so the upstream `StateFlow` built with `WhileSubscribed(5_000)` can stop its work after the timeout while the app is in the background. In Compose, `collectAsStateWithLifecycle()` does the same.

### Saving and restoring small UI state

```kotlin
class QuizActivity : AppCompatActivity() {

    private var currentQuestion = 0
    private var revealedHint = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_quiz)
        // Non-null only when the activity is being recreated (rotation, process death).
        savedInstanceState?.let {
            currentQuestion = it.getInt(KEY_QUESTION)
            revealedHint = it.getBoolean(KEY_HINT)
        }
        render()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState) // keeps view and fragment state
        outState.putInt(KEY_QUESTION, currentQuestion)
        outState.putBoolean(KEY_HINT, revealedHint)
    }

    private fun render() { /* bind currentQuestion and revealedHint to views */ }

    private companion object {
        const val KEY_QUESTION = "question"
        const val KEY_HINT = "hint"
    }
}
```

In a modern app, this state would live in a `ViewModel` backed by `SavedStateHandle`, which writes into the same saved state Bundle. The callback-based version is still what interviewers expect you to be able to write.

### Handling `onNewIntent` correctly

```kotlin
class ChatActivity : ComponentActivity() {
    private val viewModel: ChatViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Only on a fresh start: after recreation the ViewModel or saved state already knows.
        if (savedInstanceState == null) handleIntent(intent)
        setContent { ChatScreen(viewModel) }
    }

    // Called instead of onCreate when singleTop/singleTask/SINGLE_TOP reuses this instance.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent) // otherwise getIntent() keeps returning the ORIGINAL launch intent
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent) {
        intent.getStringExtra(EXTRA_CONVERSATION_ID)?.let(viewModel::openConversation)
    }

    companion object {
        const val EXTRA_CONVERSATION_ID = "conversation_id"
    }
}
```

`ComponentActivity` also offers `addOnNewIntentListener { intent -> ... }`, which lets a lifecycle-aware component or a Compose effect react to new intents without overriding the method.

### Logout: clearing the task

```kotlin
fun Context.restartAtLogin() {
    val intent = Intent(this, LoginActivity::class.java).apply {
        // NEW_TASK + CLEAR_TASK: finish every activity in the task, start Login as the new root.
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
    }
    startActivity(intent)
}
```

Compare with `finishAffinity()`, which finishes the current activity and all below it in the task that share its affinity, and `ActivityCompat.finishAfterTransition`. For a single-activity app, logout is usually a navigation-graph reset, not an activity operation.

### A back confirmation that works with predictive back

```kotlin
class EditorActivity : AppCompatActivity() {
    private val viewModel: EditorViewModel by viewModels()

    // Enabled only while there are unsaved changes, so the system can preview "leave" otherwise.
    private val unsavedChangesCallback = object : OnBackPressedCallback(enabled = false) {
        override fun handleOnBackPressed() {
            showDiscardDialog()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_editor)

        // Bound to this lifecycle: active only while STARTED, removed on destroy.
        onBackPressedDispatcher.addCallback(this, unsavedChangesCallback)

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.hasUnsavedChanges.collect { dirty ->
                    unsavedChangesCallback.isEnabled = dirty
                }
            }
        }
    }

    private fun showDiscardDialog() {
        MaterialAlertDialogBuilder(this)
            .setMessage(R.string.discard_changes)
            .setPositiveButton(R.string.discard) { _, _ ->
                unsavedChangesCallback.isEnabled = false
                onBackPressedDispatcher.onBackPressed() // now falls through to the default
            }
            .setNegativeButton(R.string.keep_editing, null)
            .show()
    }
}
```

### Custom predictive back animation in Compose

```kotlin
@Composable
fun FilterSheet(visible: Boolean, onDismiss: () -> Unit, content: @Composable () -> Unit) {
    var progress by remember { mutableFloatStateOf(0f) }

    // Registers a callback only while the sheet is visible.
    PredictiveBackHandler(enabled = visible) { backEvents: Flow<BackEventCompat> ->
        try {
            backEvents.collect { event -> progress = event.progress } // 0f..1f while dragging
            onDismiss()      // gesture committed
            progress = 0f
        } catch (e: CancellationException) {
            progress = 0f    // gesture cancelled: back to rest (animate this in real code)
            throw e
        }
    }

    if (visible) {
        Box(
            Modifier.graphicsLayer {
                val scale = 1f - 0.1f * progress
                scaleX = scale
                scaleY = scale
                alpha = 1f - 0.5f * progress
            }
        ) { content() }
    }
}
```

For a plain "intercept back" without animation, `BackHandler(enabled) { ... }` is enough. In Views, `OnBackPressedCallback` has the matching `handleOnBackStarted`, `handleOnBackProgressed` and `handleOnBackCancelled` overrides that receive `BackEventCompat`.

### Reacting to top-resumed changes in multi-window

```kotlin
class ScannerActivity : ComponentActivity() {

    // API 29+ only: on older versions open the camera in onResume and pause it in onPause.
    override fun onTopResumedActivityChanged(isTopResumedActivity: Boolean) {
        super.onTopResumedActivityChanged(isTopResumedActivity)
        // Another visible app may now own the camera. Reopen when focus comes back.
        if (isTopResumedActivity) cameraController.reopenIfNeeded() else cameraController.pause()
    }

    override fun onStop() {
        super.onStop()
        cameraController.release() // not visible at all: give the camera back
    }
}
```

### Inspecting tasks from the command line

```bash
# Tasks, their activities and launch info (look for "Task id", "affinity", "mode=")
adb shell dumpsys activity activities | grep -E "Task id|affinity|ActivityRecord|mode="

# Recents as the system sees them
adb shell dumpsys activity recents

# Start an activity with flags to reproduce a deep link bug (0x10000000 = NEW_TASK)
adb shell am start -n com.example.app/.ChatActivity -f 0x10000000 --es conversation_id 42
```

## Pitfalls and interview traps

> [!TRAP]
> **"`onPause` means the activity is no longer visible."** No. It means the activity lost focus or is about to. With a dialog-themed activity on top, in multi-window, or in PiP, a paused activity is still visible. Stop visible work in `onStop`.

> [!TRAP]
> **"An `AlertDialog` triggers `onPause`."** A dialog is a window inside your activity; the activity stays resumed. Only another *activity* on top (even a translucent one) or a system window that takes focus, such as the permission dialog activity, pauses yours.

> [!TRAP]
> **"I save my data in `onDestroy`."** `onDestroy` is not called when the process is killed in the background, which is the normal way stopped apps die. Persist in `onStop` at the latest, or continuously.

> [!TRAP]
> **"`onSaveInstanceState` is called when the user presses back."** Not when the activity finishes. It is called when the activity may come back: configuration changes and being stopped. Since API 28, after `onStop`.

> [!TRAP]
> **"`singleTask` always creates a new task."** It looks for a task with the same affinity. With the default affinity it usually reuses your app's existing task and destroys everything above the existing instance. Check with `dumpsys activity activities` before assuming.

> [!TRAP]
> **"`CLEAR_TOP` reuses the existing instance."** Only if the target is not `standard` or you also pass `FLAG_ACTIVITY_SINGLE_TOP`. Otherwise the existing instance is destroyed and a new one created, which also loses its in-memory state.

> [!WARNING]
> Forgetting `setIntent(intent)` in `onNewIntent` means any later `intent` read (after a configuration change, in another method) sees the original launch intent. Deep links then open the first conversation instead of the latest.

> [!WARNING]
> An `OnBackPressedCallback` that is always enabled and decides at runtime whether to "really" handle back disables the system preview and, on Android 16 with target 36, is the only path back takes. Keep `isEnabled` in sync with state, and never rely on `onBackPressed` or `KEYCODE_BACK` any more.

> [!WARNING]
> Starting an activity from a `Service`, `BroadcastReceiver` or the `Application` context without `FLAG_ACTIVITY_NEW_TASK` throws `AndroidRuntimeException`. Separately, background activity launch restrictions (Android 10+) block most such starts unless you are visible or hold an exemption; use a notification with a `PendingIntent` instead (a full-screen one only for calls and alarms, since Android 14 restricts it).

## Interview questions

### Q1. Walk me through the activity lifecycle and what you would put in each callback.

`onCreate` runs once per instance: I set the content, obtain the `ViewModel`, read the intent on a fresh start, restore saved state, register activity result launchers and call `enableEdgeToEdge()`. `onStart` means visible: that is where UI-bound collection starts, usually indirectly through `repeatOnLifecycle(STARTED)` or `collectAsStateWithLifecycle`. `onResume` means interactive and focused: I acquire exclusive resources like the camera preview. `onPause` is the mirror of `onResume` and must be very short, because the next activity is not resumed until it returns. `onStop` is the mirror of `onStart`: release what is only needed while visible and persist anything the user would be upset to lose. `onDestroy` cleans up what `onCreate` created, but it is not guaranteed if the process is killed.

The senior framing is symmetry: acquire in a callback, release in its mirror, and prefer lifecycle-aware components so acquire and release live in one class instead of six overrides.

### Q2. Activity A starts activity B. What is the exact order of callbacks, and then when the user presses back?

On start: A `onPause`, then B `onCreate`, `onStart`, `onResume`, then A `onStop` and, on API 28+, A `onSaveInstanceState`. On back: B `onPause`, A `onRestart`, `onStart`, `onResume`, then B `onStop` and `onDestroy`.

Two consequences matter. First, A's `onPause` gates B's appearance, so slow work there makes every transition slow. Second, A's `onStop` runs only after B is visible, so you cannot use it to prepare data for B. If B is translucent, A never gets `onStop`, only `onPause`.

### Q3. What is the difference between `onPause` and `onStop`, and which would you use to pause video?

`onPause` means the activity is no longer the focused, interactive one; it may still be visible. `onStop` means it is no longer visible at all. Since Android 10's multi-resume, several activities can be resumed at once in multi-window, and a paused activity is often fully visible (PiP, a dialog-themed activity on top, or the unfocused half of a split screen before Android 10). So I pause video in `onStop`, and in PiP I explicitly must keep playing during `onPause`. I use `onPause` only for things that require focus or exclusivity, and even then multi-resume means I should watch `onTopResumedActivityChanged` for exclusive hardware.

### Q4. When exactly is `onSaveInstanceState` called, and when is it not?

It is called when the activity may be destroyed and later recreated by the system without the user asking: configuration changes, and being stopped (because the process may be killed while stopped). Since API 28 it runs after `onStop`; before API 28 it ran before `onStop`. It is not called when the activity is finishing, for example the user presses back on it or the code calls `finish()`, because there is nothing to restore. On restore, the Bundle goes to `onCreate` and to `onRestoreInstanceState`, which runs after `onStart`.

The timing change is why code must not depend on the order of `onStop` and `onSaveInstanceState`. AndroidX `FragmentManager` sidesteps it by treating itself as state-saved as soon as the host is stopped, so the portable rule is simply "no fragment transactions after `onStop`" (the fragments topic covers the exception this causes).

> [!SENIOR]
> Mention that the Bundle is stored by `system_server`, survives process death but not a reboot or the user swiping the task away, and goes over Binder, so it has to be small. That frames why `SavedStateHandle` stores IDs and query text, not data.

### Q5. Is `onDestroy` guaranteed to be called? Where should you persist important data?

No. When the system needs memory it kills cached and background processes; a stopped activity's process can be killed without any further callback. `onDestroy` is reliable only for normal finishing and configuration changes. Since Android 3.0 the process is not killable until `onStop` returns, so `onStop` is the last reliable point. In practice I avoid depending on callbacks at all for user data: drafts are written to Room or DataStore as the user edits, debounced, from the `ViewModel` or repository, and `onStop` is a backstop, not the main mechanism.

### Q6. What changed with multi-window in Android 10, and how does it affect your code?

Before Android 10 only the focused activity was resumed; other visible ones were paused. Android 10 introduced multi-resume: every top visible activity in every window is resumed, and exactly one is the top resumed activity with focus, signalled by `onTopResumedActivityChanged`. That breaks two old assumptions: "resumed means I own the camera and the microphone" and "paused means hidden". The fixes are: release exclusive resources based on top-resumed status and handle the camera's disconnect callbacks, move visibility-related work to `onStart` and `onStop`, and treat window resizing as a configuration change that must not lose state. On large screens with Android 16 and 17 targets, apps cannot lock orientation or resizability, so this is no longer an edge case.

### Q7. What is a task, and how does it relate to the back stack and Recents?

A task is a group of activities the user experiences as one unit; it appears as one entry in Recents and has its own back stack. Activities from several apps can live in one task: when I start the system camera with an implicit intent, the camera activity is pushed onto my task. Starting an activity pushes; back pops; Home sends the whole task to the background with its stack intact. Tasks are owned by the system (ActivityTaskManagerService), so they survive my process dying: when the user returns, the system recreates the top activity from its saved record and Bundle, and the activities below are recreated lazily as the user goes back.

### Q8. Compare the launch modes.

`standard` creates a new instance in the caller's task every time. `singleTop` reuses the instance only if it is already at the top of the current task, delivering `onNewIntent`; otherwise it creates one. `singleTask` allows one instance: if it exists, the system brings its task forward, destroys activities above it and delivers `onNewIntent`; if not, it creates it in the existing task with the same affinity, or as the root of a new task when there is none. `singleInstance` is like `singleTask` but the activity is alone in its task, so anything it starts goes to another task. `singleInstancePerTask`, added in API 31, makes the activity the root of its task with one instance per task, but allows several such tasks when started with `FLAG_ACTIVITY_MULTIPLE_TASK` or `FLAG_ACTIVITY_NEW_DOCUMENT`, which suits multi-window document apps.

In a modern single-activity app I usually set `singleTop` on the main activity so a deep link or notification delivers `onNewIntent` to the existing instance instead of stacking a second copy, and I let the navigation library handle the in-app back stack.

### Q9. A teammate set `singleTask` on `DetailActivity` to stop duplicates. What can go wrong?

Three things. First, because all activities share the package's affinity by default, `DetailActivity` lands in the existing app task, and if an instance exists anywhere in that stack, every activity above it is destroyed: the user taps into a sub-screen from detail, then a notification opens detail again, and the sub-screen silently disappears. Second, only one instance exists, so opening detail for item 2 from detail for item 1 replaces item 1 rather than stacking, and back no longer returns to item 1. Third, `onNewIntent` must be handled correctly, including `setIntent`, or the screen keeps showing the old item.

The right fix for duplicates is usually `singleTop` or `FLAG_ACTIVITY_SINGLE_TOP` for the specific launch, or building the correct stack for the notification with `TaskStackBuilder`. `singleTask` is a tool for entry points such as a main or home activity.

### Q10. What is `onNewIntent`, and what are the pitfalls?

It is called instead of creating a new instance when an existing activity is reused: `singleTop` on top, `singleTask`, `singleInstance`, or `FLAG_ACTIVITY_SINGLE_TOP` and `CLEAR_TOP` combinations. The activity is paused before and resumed after the call. Pitfalls: `getIntent()` keeps returning the original intent unless you call `setIntent(intent)`; the previous state of the screen is replaced and the user cannot go back to it, since no new back stack entry exists; and logic placed only in `onCreate` silently never runs for the second link. I route both `onCreate` (when `savedInstanceState == null`) and `onNewIntent` through one handler, and in Compose I use `addOnNewIntentListener` or the navigation library's deep link handling.

### Q11. Explain `FLAG_ACTIVITY_NEW_TASK`, `CLEAR_TOP`, `SINGLE_TOP` and `CLEAR_TASK`. How do you implement logout?

`NEW_TASK` starts the activity in a new task or brings the existing task with the same affinity to the front; it is mandatory from a non-activity context. `SINGLE_TOP` reuses the instance if it is on top. `CLEAR_TOP` finds an existing instance in the task and destroys everything above it; without `SINGLE_TOP` and with a `standard` target, it also recreates the target. `CLEAR_TASK`, combined with `NEW_TASK`, empties the existing task before starting the new activity.

For logout in a multi-activity app: `Intent(context, LoginActivity::class.java)` with `NEW_TASK or CLEAR_TASK`. Back from login then exits the app instead of returning to a signed-in screen. In a single-activity app, I clear the navigation back stack to the login destination and also clear user-scoped state: in-memory caches, DI scopes, WorkManager jobs tagged with the user.

### Q12. What is `taskAffinity`, and why is it a security topic?

Affinity is the name of the task an activity prefers to live in. By default it is the package name for every activity in the app. It is used when starting with `NEW_TASK` (join the task with the same affinity if it exists) and with `allowTaskReparenting`. It became a security topic because of task hijacking, known as StrandHogg: a malicious app declares an activity with your package name as its affinity, so its activity can show up inside your task, for example as a fake sign-in page that looks like part of your app. The platform patches landed in 2019 and 2020, and Android's guidance is that Android 11 (API 30) and later carry the full fix. On older supported versions, I set `taskAffinity=""` on sensitive activities and avoid `allowTaskReparenting`.

### Q13. Why does `startActivity` from a `Service` require `FLAG_ACTIVITY_NEW_TASK`?

Because a non-activity context has no task. An activity context knows its own task, so the new activity is pushed onto it. A service, receiver or application context has nowhere to push, so the system requires you to say "put it in a task of its own or the one matching the affinity", which is `NEW_TASK`. Without it you get `AndroidRuntimeException`. In practice, since Android 10 a background service cannot start an activity at all in most cases (background activity launch restrictions), so the answer for "show something from the background" is a notification whose `PendingIntent` starts the activity when the user taps it.

### Q14. What is predictive back, and what changed in Android 16 for apps targeting API 36?

Predictive back lets the user see where back will take them while dragging the gesture: the home screen, the previous app or the previous activity, and the gesture can be cancelled. To make a preview possible, the system must know before the gesture completes whether your app will consume back, so apps register callbacks ahead of time (`OnBackInvokedDispatcher`, wrapped by AndroidX `OnBackPressedDispatcher`) instead of deciding in `onBackPressed`.

For apps targeting API 36 on Android 16 devices, the system animations are enabled by default, `onBackPressed` is no longer called and `KeyEvent.KEYCODE_BACK` is no longer dispatched. Code that overrides `onBackPressed` or intercepts the key silently stops working. The temporary escape hatch is `android:enableOnBackInvokedCallback="false"` on the application or activity, but the real fix is migration: `OnBackPressedCallback` or Compose `BackHandler` with `isEnabled` tied to state, and `PredictiveBackHandler` or the progress callbacks for custom animations.

> [!SENIOR]
> In a large app, the migration is mostly an audit: search for `onBackPressed`, `KEYCODE_BACK` and always-enabled callbacks, then convert each into a state-driven `isEnabled`. Add a lint rule or detekt check to stop new overrides, and test with gesture navigation on a real Android 16 device, because the three-button navigation path hides many issues.

### Q15. How does `OnBackPressedDispatcher` decide which callback handles back?

It keeps callbacks in the order they were added and dispatches to the most recently added **enabled** one (before Activity 1.12, a lifecycle-bound callback was re-added at each `onStart`, which could change the order). A callback added with a `LifecycleOwner` is active only while the owner is at least `STARTED` and is removed when the owner is destroyed, so a fragment's callback naturally stops when the fragment goes off screen. If no callback is enabled, the dispatcher reports that to the platform and the system performs the default action with its animation: finish the activity, or move a root launcher task to the background. `FragmentManager`, Navigation Compose and `BackHandler` all register on the same dispatcher, so the innermost visible thing that registered last wins. The bug pattern to look for is a callback added in `onCreate` of an activity after a fragment's callback, accidentally shadowing it.

### Q16. Edge-to-edge is now mandatory. What breaks, and how do you handle it?

For apps targeting API 35 on Android 15+, the window is drawn edge-to-edge by default, and for apps targeting API 36 the opt-out attribute `windowOptOutEdgeToEdgeEnforcement` is disabled on Android 16. Content now draws under the status bar, the navigation bar and display cutouts. What breaks: toolbars under the status bar, bottom buttons under the gesture bar, lists whose last item cannot scroll clear of the navigation bar, and text fields hidden by the keyboard if IME insets are ignored.

The fix is to call `enableEdgeToEdge()` in `onCreate`, then consume insets where content needs them: in Views with `ViewCompat.setOnApplyWindowInsetsListener` and `WindowInsetsCompat.Type.systemBars()`, `displayCutout()` and `ime()`; in Compose with `Scaffold` content padding, `Modifier.safeDrawingPadding()` or `windowInsetsPadding`, and `imePadding()`. Backgrounds should still extend behind the bars; only interactive content is padded. Lists should use content padding, not outer padding, so items scroll behind the bar but the last one can scroll clear.

### Q17. On Android 12+, what happens when the user presses back on your main activity?

If it is the root of a task launched from the launcher (it has the `MAIN` and `LAUNCHER` intent filter), the system moves the task to the background instead of finishing the activity, the same as pressing Home. On Android 11 and lower, the activity was finished. The effects: the next launch is often a warm start instead of a cold one, `onDestroy` is not called on back, and code that relied on "back on home screen finishes the app, so clean up in `onDestroy`" no longer runs. If you override `onBackPressed` to call `finish()`, you opt out of this improvement; the guidance is to let back fall through to the system or call the default.

### Q18. You have a single-activity app. When would you still add another activity?

When a screen needs a different task or window behaviour, not for navigation. Examples: a separate entry point that should live in its own task in Recents (a document editor with `singleInstancePerTask` or `NEW_DOCUMENT`), a PiP or full-screen video player with its own configuration and lifecycle, a screen exposed to other apps through an intent filter (share target, `ACTION_VIEW` handler) where I want a small, fast entry point with minimal dependencies, a lock screen or call screen with special window flags, and process isolation when a feature runs in another process. Everything else stays as destinations in Navigation Compose or Navigation 3, because that keeps a single back stack I own, shared element transitions and scoped `ViewModel`s.

### Q19. Users report that tapping a chat notification twice opens the chat twice, and back shows the same chat again. How do you diagnose and fix it?

I reproduce it and inspect the stack with `adb shell dumpsys activity activities`, which shows each task, its affinity and the activity records. Typically the notification's `PendingIntent` starts `ChatActivity` with `NEW_TASK` and the activity is `standard`, so every tap adds an instance. The fix depends on the desired stack. If chat should open over the main screen with a correct back path, I build the intent with `TaskStackBuilder` (parent `MainActivity`, then `ChatActivity`) and use a distinct request code per conversation, with `FLAG_IMMUTABLE`. If the app is single-activity, the notification targets `MainActivity` with `singleTop`, and `onNewIntent` passes the deep link to the navigation controller, which navigates with `launchSingleTop` for the chat route. Then I add an instrumented test that launches the `PendingIntent` twice and asserts one chat instance.

### Q20. How do you design lifecycle handling for a large app so that each feature team does not reinvent it?

I make lifecycle a platform concern. Feature code never overrides activity callbacks; it exposes `ViewModel`s with `StateFlow` and lifecycle-aware components where hardware is involved. Collection in UI goes through one approved path (`collectAsStateWithLifecycle` or `repeatOnLifecycle(STARTED)`). Back handling goes through the navigation library and `BackHandler`, with a lint check against `onBackPressed`. Insets go through the design system's scaffold so edge-to-edge is solved once. For process death, every screen's saved state goes through `SavedStateHandle` or `rememberSaveable`, and CI runs a subset of UI tests with "Don't keep activities" and a process-kill step. The outcome is that lifecycle bugs become a code review checklist item and a test, not tribal knowledge.

> [!SENIOR]
> The lead-level point is that most lifecycle bugs are configuration bugs nobody reproduces locally: multi-window, PiP, rotation on large screens, back gestures, process death. Putting those cases into CI and into the definition of done is what actually reduces crash and ANR rates.

## Problem solving

### Problem 1: The leaking camera

A barcode scanner screen opens the camera in `onCreate` and closes it in `onDestroy`. QA reports: in split screen the other app's camera fails, and after returning from the background the preview is black. Fix the design.

#### Solution

Opening in `onCreate` and closing in `onDestroy` tries to hold the camera for the whole life of the activity, so it competes with the other app in split screen. While the app is in the background, the system takes the camera away; when the user returns, `onCreate` does not run again, so nothing reopens it and the preview is black. Tie the camera to visibility and focus instead, and keep acquire and release in one lifecycle-aware component:

```kotlin
class CameraLifecycle(
    private val controller: CameraController,
) : DefaultLifecycleObserver {

    override fun onStart(owner: LifecycleOwner) {
        controller.open() // visible: we want a preview
    }

    override fun onStop(owner: LifecycleOwner) {
        controller.release() // not visible: give the camera to others
    }
}

class ScannerActivity : ComponentActivity() {
    private val controller by lazy { CameraController(this) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lifecycle.addObserver(CameraLifecycle(controller))
        setContent { ScannerScreen(controller) }
    }

    override fun onTopResumedActivityChanged(isTopResumedActivity: Boolean) {
        super.onTopResumedActivityChanged(isTopResumedActivity)
        // In multi-window another resumed app may take the camera; reacquire when we regain focus.
        if (isTopResumedActivity) controller.reopenIfLost()
    }
}
```

With CameraX, `ProcessCameraProvider.bindToLifecycle(lifecycleOwner, ...)` does the open and close for you, which is the production answer; the point of the exercise is knowing which lifecycle edges to use and why. Trade-off: opening in `onStart` costs a little latency each time the screen becomes visible, which is acceptable compared with blocking other apps.

### Problem 2: Notification deep link with a correct back stack

A news app has `MainActivity` (feed) and `ArticleActivity`. A notification must open an article. Requirements: back from the article goes to the feed, tapping the notification for the same article twice must not create two copies, and tapping notifications for two different articles must open the right one.

#### Solution

```kotlin
fun articlePendingIntent(context: Context, articleId: String): PendingIntent {
    val articleIntent = Intent(context, ArticleActivity::class.java)
        .putExtra(ArticleActivity.EXTRA_ID, articleId)
        // Make each article's intent distinct so PendingIntents are not merged.
        .setData(Uri.parse("app://article/$articleId"))

    return TaskStackBuilder.create(context)
        .addNextIntentWithParentStack(articleIntent) // uses parentActivityName = MainActivity
        .getPendingIntent(
            articleId.hashCode(),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )!!
}
```

```xml
<activity
    android:name=".ArticleActivity"
    android:parentActivityName=".MainActivity"
    android:launchMode="singleTop" />
```

`TaskStackBuilder` creates a fresh task with `MainActivity` then `ArticleActivity`, so back goes to the feed. Distinct `data` URIs and request codes keep two articles' intents separate; without them, `PendingIntent` equality (which ignores extras) would make both notifications share one `PendingIntent`, and `FLAG_UPDATE_CURRENT` would make the first one open the second article. Starting with a new task also replaces the existing app task, which some products dislike because the user loses where they were. The alternative is a single-activity design: the notification targets `MainActivity` with `singleTop`, and `onNewIntent` forwards the URI to navigation, which navigates to the article with `launchSingleTop` on top of whatever the user had. That keeps the user's place but means "back" goes to their previous screen, not necessarily the feed. Pick one deliberately and test both taps and recreation.

### Problem 3: Migrating a custom back handler

Legacy code:

```kotlin
override fun onBackPressed() {
    if (drawerLayout.isOpen) {
        drawerLayout.close()
    } else if (searchView.hasFocus()) {
        searchView.clearFocus()
    } else {
        super.onBackPressed()
    }
}
```

On Android 16 with target 36, back now closes the activity even when the drawer is open. Migrate it.

#### Solution

`onBackPressed` is no longer called for apps targeting 36 on Android 16 devices. Each condition becomes a callback whose enabled state follows the UI state, so the system knows in advance who handles back:

```kotlin
override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(R.layout.activity_main)

    val searchCallback = onBackPressedDispatcher.addCallback(this, enabled = false) {
        searchView.clearFocus()
    }
    searchView.setOnQueryTextFocusChangeListener { _, hasFocus ->
        searchCallback.isEnabled = hasFocus
    }

    // Added last, so it takes priority when both are enabled (drawer on top of search).
    val drawerCallback = onBackPressedDispatcher.addCallback(this, enabled = drawerLayout.isOpen) {
        drawerLayout.close()
    }
    drawerLayout.addDrawerListener(object : DrawerLayout.SimpleDrawerListener() {
        override fun onDrawerOpened(drawerView: View) { drawerCallback.isEnabled = true }
        override fun onDrawerClosed(drawerView: View) { drawerCallback.isEnabled = false }
    })
    // After recreation an open drawer is restored later, without a listener call.
    drawerLayout.doOnLayout { drawerCallback.isEnabled = drawerLayout.isOpen }
}
```

When neither is enabled, the system handles back with the predictive animation. Note that the priority order is now the registration order, so the callback for the UI element visually on top must be added last. In Compose, the same is two `BackHandler(enabled = drawerState.isOpen)` and `BackHandler(enabled = searchFocused)` calls, where the last composed enabled handler wins, so the drawer's handler comes last.

## Recap

- Callbacks are pairs: `onCreate`/`onDestroy`, `onStart`/`onStop`, `onResume`/`onPause`. Acquire in one, release in its mirror, ideally in a `DefaultLifecycleObserver`.
- After `onPause` the `Lifecycle` state is STARTED, after `onStop` it is CREATED. `onStop` is the last reliable callback; `onDestroy` may never run.
- `onSaveInstanceState` runs after `onStop` on API 28+, not on finish. Keep the Bundle small.
- Android 10 multi-resume: paused can be visible, resumed is not exclusive. Use `onStart`/`onStop` for visibility and `onTopResumedActivityChanged` for exclusive hardware.
- Tasks are system-owned stacks that can span apps. Android 12+ moves a root launcher task to the background on back instead of finishing it.
- Launch modes: `standard`, `singleTop` (top of current task), `singleTask` (by affinity, clears above), `singleInstance` (alone), `singleInstancePerTask` (API 31, root, one per task). Prefer flags per launch over global modes.
- `CLEAR_TOP` without `SINGLE_TOP` recreates a `standard` target. `NEW_TASK | CLEAR_TASK` is the logout pattern. Call `setIntent` in `onNewIntent`.
- Predictive back: register `OnBackPressedCallback` or `BackHandler` with `isEnabled` tied to state. Targeting API 36 on Android 16, `onBackPressed` and `KEYCODE_BACK` are gone.
- Edge-to-edge is mandatory for API 35+ targets and cannot be opted out of with API 36. Call `enableEdgeToEdge()` and pad interactive content with insets.
