---
title: Touch Events & Gestures
summary: How a touch travels from the input driver to your View, the dispatch, intercept and consume rules, ACTION_CANCEL, disallow-intercept, nested scrolling, gesture detectors, velocity, touch slop and multi-touch pointers.
level: advanced
tags: [android, kotlin, views, touch, motionevent, gestures, nested-scrolling, velocitytracker, multitouch]
checked: 2026-12-23
---

## Overview

Every finger on an Android screen becomes a stream of `MotionEvent` objects. The View system decides which View receives that stream with three methods: `dispatchTouchEvent`, `onInterceptTouchEvent` (on `ViewGroup` only) and `onTouchEvent`. The rules are few but strict: **whoever consumes `ACTION_DOWN` owns the gesture**, a parent can **steal** the gesture later by intercepting, and the child that lost it gets **`ACTION_CANCEL`**.

Interviewers ask this topic because it is where "it works on my phone" UI code breaks: a horizontal carousel inside a vertical list that jitters, a button inside a swipeable card that fires on every swipe, a custom view that forgets `ACTION_CANCEL` and stays pressed, a map inside a `ScrollView` that cannot be panned. Fixing those needs the mechanism, not more listeners.

A senior answer covers:

- The full path: kernel input driver, `InputReader` and `InputDispatcher` in `system_server`, the window's `InputChannel`, `ViewRootImpl`, `Activity`, `DecorView`, then the View tree.
- The dispatch algorithm in `ViewGroup.dispatchTouchEvent`: hit testing in z-order, touch targets per pointer, and when `onInterceptTouchEvent` is (and is not) called.
- The cooperation tools: `requestDisallowInterceptTouchEvent`, the nested scrolling protocol, touch slop and velocity thresholds.
- Multi-touch: pointer index versus pointer ID, `ACTION_POINTER_DOWN`, historical samples.

Views are in maintenance mode since Google I/O 2026, and Compose has its own pointer input system (the Compose section covers it), but most large apps still mix both, and touch conflicts at the interop boundary are a common production bug.

## How it works under the hood

### From the glass to the window

```mermaid
flowchart LR
  A["Touch controller and kernel driver"] --> B["InputReader in system_server"]
  B --> C["InputDispatcher picks the target window"]
  C --> D["InputChannel socket pair"]
  D --> E["ViewRootImpl input stages"]
  E --> F["DecorView"]
  F --> G["Activity.dispatchTouchEvent"]
  G --> H["PhoneWindow and DecorView superDispatch"]
  H --> I["ViewGroup tree"]
```

1. The touch controller reports raw contacts to the kernel, which exposes them as evdev events.
2. `InputReader` (a thread in `system_server`) turns raw events into `MotionEvent`s, applying calibration and display transforms.
3. `InputDispatcher` finds the **touchable window** under the first pointer (respecting z-order, `FLAG_NOT_TOUCHABLE`, `FLAG_NOT_TOUCH_MODAL` and obscured-window rules) and sends the event over that window's `InputChannel`, a Unix socket pair shared with the app.
4. In the app, `ViewRootImpl` receives the event on the main thread through a `WindowInputEventReceiver`. Move events are **batched** (down and up events are not held back): the receiver collects samples and hands them to `Choreographer`, which delivers them as part of the next frame's `CALLBACK_INPUT` work. That is why a move event usually carries several historical samples.
5. `ViewRootImpl` pushes the event through a chain of **input stages** (pre-IME, IME, post-IME, synthetic). Touch events skip the IME stages and reach `ViewPostImeInputStage`, which calls `mView.dispatchPointerEvent()` on the `DecorView`.
6. `DecorView.dispatchTouchEvent` calls the window callback, which is your `Activity`. `Activity.dispatchTouchEvent` calls `getWindow().superDispatchTouchEvent(ev)`, which goes back to `DecorView` and into the normal `ViewGroup` dispatch. If nothing consumes the event, `Activity.onTouchEvent` gets it last.

The `InputDispatcher` also enforces the **input ANR**: if the window that received an input event (the touched window for a touch, the focused window for a key) does not finish handling it within 5 seconds, the system raises an ANR. Every touch handler runs on the main thread, so slow `onTouchEvent` code is both jank and ANR risk.

> [!NOTE]
> Because `Activity.dispatchTouchEvent` is the first app-level hook that sees every touch for that window, it is the right place for global behaviour such as "hide the keyboard when the user taps outside an `EditText`" or idle-timeout tracking. Call `super` or nothing below it receives the event.

### The MotionEvent

| Property | What it means |
| --- | --- |
| `actionMasked` | `ACTION_DOWN`, `ACTION_MOVE`, `ACTION_UP`, `ACTION_CANCEL`, `ACTION_POINTER_DOWN`, `ACTION_POINTER_UP`, `ACTION_OUTSIDE`, hover and scroll actions |
| `actionIndex` | For `POINTER_DOWN` and `POINTER_UP`, the index of the pointer that changed |
| `pointerCount`, `getPointerId(i)` | Pointers currently down and their stable IDs |
| `getX(i)`, `getY(i)` | Position relative to the View receiving the event (after transforms) |
| `rawX`, `rawY` | Position on screen (for pointer 0, or `getRawX(i)` on API 29+) |
| `historySize`, `getHistoricalX(i, h)` | Batched samples between this event and the previous one |
| `eventTime`, `downTime` | Timestamps in the `uptimeMillis` clock |
| `getToolType(i)` | Finger, stylus, mouse, eraser |
| `flags` | For example `FLAG_WINDOW_IS_OBSCURED` and, on API 33+, `FLAG_CANCELED` for an accidental touch such as a palm |

Two details catch people out:

- `event.action` packs the pointer index into the high bits for `POINTER_DOWN` and `POINTER_UP`. Always switch on `actionMasked`, never on `action`.
- `MotionEvent` objects are **pooled and recycled** by the framework. Do not keep a reference to an event after the callback returns. If you need one later, use `MotionEvent.obtain(event)` and call `recycle()` when done.

### The three methods

| Method | Who has it | Return value means |
| --- | --- | --- |
| `dispatchTouchEvent(ev)` | Every `View` and `ViewGroup` (and `Activity`) | "This event was handled somewhere in my subtree" |
| `onInterceptTouchEvent(ev)` | `ViewGroup` only | "I want to take this gesture away from my children" |
| `onTouchEvent(ev)` | Every `View` (and `Activity`) | "I consumed this event" |

For a plain `View`, `dispatchTouchEvent` is simple:

1. If an `OnTouchListener` is set and the view is enabled, call it. If it returns `true`, stop.
2. Otherwise call `onTouchEvent`. Its return value is the result.

`View.onTouchEvent` is where clicks and long clicks come from. A view that is `clickable` or `longClickable` returns `true` for every event in the gesture (even when disabled, a clickable view consumes events but does not react). It shows the pressed state, starts a long-press timer, and calls `performClick()` on `ACTION_UP` if the finger stayed within the view's bounds (plus touch slop as a margin) and no long press was handled. Moving around inside the view does not cancel the click. That is why an `OnTouchListener` that returns `true` silently breaks `OnClickListener`: `onTouchEvent` never runs.

### `ViewGroup.dispatchTouchEvent`, step by step

This is the algorithm interviewers want you to describe.

```mermaid
flowchart TD
  A["Event arrives at ViewGroup"] --> B{"ACTION_DOWN?"}
  B -->|"yes"| C["Cancel and clear old touch targets, reset disallow flag"]
  B -->|"no"| D{"Has touch target?"}
  C --> E{"Disallow intercept flag set?"}
  D -->|"yes"| E
  D -->|"no"| J["Intercepted = true, handle in own onTouchEvent"]
  E -->|"no"| F["Call onInterceptTouchEvent"]
  E -->|"yes"| G["Intercepted = false"]
  F --> H{"Returned true?"}
  H -->|"yes"| I["Send ACTION_CANCEL to targets, clear them, use own onTouchEvent"]
  H -->|"no"| K["On DOWN: hit test children in z-order, first that consumes becomes target"]
  G --> K
  K --> L["Later events go to the target with transformed coordinates"]
```

In words:

1. **On `ACTION_DOWN`** the group resets everything from the previous gesture: it cancels and clears its touch targets and clears `FLAG_DISALLOW_INTERCEPT`. A child cannot carry a disallow request over from an earlier gesture.
2. **Intercept check.** If this is a `DOWN`, or the group already has a touch target, it calls `onInterceptTouchEvent` unless a child has set the disallow flag. If it is a later event and there is **no** touch target, the group does not ask itself: it already owns the gesture, so `intercepted` is simply `true`.
3. **Finding a target (only on `DOWN` and `POINTER_DOWN`).** If not intercepted, the group walks its children from the **top of the z-order down** (reverse drawing order, taking `elevation` and `translationZ` into account). For each child that is visible (or animating) and contains the touch point after applying the child's matrix (scroll, translation, scale, rotation), it calls `dispatchTransformedTouchEvent`. The first child that returns `true` becomes a **touch target**. A `TouchTarget` records the child and the bitmask of pointer IDs it owns.
4. **Routing.** Later `MOVE`, `UP` and pointer events go straight to the existing target with coordinates offset into the child's space. The group does not hit test again for that pointer. A finger that slides off a button still reports to the button, which is how the button knows to cancel its pressed state.
5. **Interception mid-gesture.** If `onInterceptTouchEvent` returns `true` on a `MOVE`, the group sends `ACTION_CANCEL` to every current target, removes them, and from the **next** event on it delivers the stream to its own `onTouchEvent`. It never asks `onInterceptTouchEvent` again for that gesture.
6. **No taker.** If no child consumes `DOWN`, the group calls its own `onTouchEvent` (via `super.dispatchTouchEvent`). If that also returns `false`, the event bubbles back to the parent, and that parent will not send this gesture to the group again.

The rule that follows from step 6: **if you do not return `true` for `ACTION_DOWN`, you will not see the `MOVE` and `UP` events of that gesture.** Many "my onTouchEvent only gets one event" bugs are exactly this.

### Who owns the gesture: a timeline

```mermaid
sequenceDiagram
  participant P as ScrollView
  participant C as Button
  Note over P,C: Finger down on the button
  P->>P: onInterceptTouchEvent DOWN returns false
  P->>C: dispatch DOWN
  C-->>P: true, button is the target and shows pressed
  Note over P,C: Finger moves 3 dp, below touch slop
  P->>P: onInterceptTouchEvent MOVE returns false
  P->>C: dispatch MOVE
  Note over P,C: Finger moves past touch slop vertically
  P->>P: onInterceptTouchEvent MOVE returns true
  P->>C: dispatch CANCEL
  C-->>C: clear pressed, cancel long press
  Note over P,C: Later moves go to ScrollView.onTouchEvent and it scrolls
```

This is the canonical pattern: a scrolling container lets the child see `DOWN` so taps work, watches `MOVE`s in `onInterceptTouchEvent`, and steals the gesture once movement exceeds **touch slop** in its scroll direction.

### `ACTION_CANCEL`

`ACTION_CANCEL` means "this gesture is over for you, and it did not end with a release". You receive it when:

- A parent intercepts the gesture after you consumed `DOWN`.
- Your view is removed from its parent during a gesture. (Setting it to `GONE` does not send a cancel by itself.)
- The system takes the gesture over, for example for a back swipe or the notification shade.
- The system flags a touch as accidental (palm rejection). If only one of several pointers is rejected, API 33+ sends `ACTION_POINTER_UP` with `FLAG_CANCELED` instead, so check that flag before treating a pointer up as a real release.

Treat `CANCEL` like `UP` for cleanup (reset pressed state, stop trackers, release resources) but **never** as a completed action. A swipe-to-delete that deletes on `CANCEL` is a bug.

### `requestDisallowInterceptTouchEvent`

A child that has started a gesture can call `parent.requestDisallowInterceptTouchEvent(true)`. The call walks up the whole ancestor chain and sets `FLAG_DISALLOW_INTERCEPT` on each `ViewGroup`, so none of them calls `onInterceptTouchEvent` for the rest of the gesture. The flag is cleared on the next `ACTION_DOWN` (and on `UP` and `CANCEL`), so the child must request it again on every gesture.

Typical uses:

- A horizontal slider or chart inside a vertical list: once the child sees mostly horizontal movement, it disallows interception so the list stops trying to scroll.
- A map or drawing canvas inside a `ScrollView`: disallow on `DOWN` so the container never steals.

The important limit: it only helps if the child **received** `DOWN`. If a parent intercepts on `DOWN` itself (for example an open `DrawerLayout` when the touch lands on the dimmed content), the child never gets a chance.

### Touch slop, timeouts and velocity

`ViewConfiguration` holds the device-tuned thresholds. Always read the **scaled** values from `ViewConfiguration.get(context)`; never hard-code pixels.

| Value | API | Default on AOSP | Used for |
| --- | --- | --- | --- |
| Touch slop | `scaledTouchSlop` | 8 dp | Distance before a touch counts as a drag or scroll |
| Paging touch slop | `scaledPagingTouchSlop` | 2x touch slop | Pagers, so small wobble does not flip pages |
| Double tap slop | `scaledDoubleTapSlop` | 100 dp | Max distance between two taps of a double tap |
| Min and max fling velocity | `scaledMinimumFlingVelocity`, `scaledMaximumFlingVelocity` | 50 dp/s and 8000 dp/s | Whether a release is a fling, and clamping it |
| Tap timeout | `ViewConfiguration.getTapTimeout()` | 100 ms | Delay before showing pressed state inside scrolling containers |
| Double tap timeout | `getDoubleTapTimeout()` | 300 ms | Window for the second tap |
| Long press timeout | `getLongPressTimeout()` | 400 ms, user-configurable in accessibility settings | When a long press fires |

Two subtleties:

- **Pressed-state delay.** Inside a scrolling container (`shouldDelayChildPressedState()` returns `true`), `View.onTouchEvent` waits for the tap timeout before showing the pressed state, so starting a scroll does not flash every row.
- **Per-device fling thresholds.** Since API 34, `ViewConfiguration` also exposes fling thresholds per input device and axis (`getScaledMinimumFlingVelocity(inputDeviceId, axis, source)`), because a rotary encoder or touchpad needs different values from a finger.

`VelocityTracker` turns a stream of positions into a velocity. You `addMovement` each event (it also consumes the historical samples), call `computeCurrentVelocity(1000, maxVelocity)` on `UP`, then read `getXVelocity(pointerId)` and `getYVelocity(pointerId)` in pixels per second. Obtain with `VelocityTracker.obtain()` and release with `recycle()`.

> [!TIP]
> `addMovement` reads the event's view-relative coordinates. When the view itself moves during the drag, shift a copy of the event into screen space first (`offsetLocation(event.rawX - event.x, event.rawY - event.y)`). If the view translates with the finger and you track view-relative coordinates, the velocity reads close to zero.

### Multi-touch: index versus ID

With several fingers down, one `MotionEvent` carries all pointers. Each pointer has:

- An **index** (0 to `pointerCount - 1`) that is only valid for this event. Indices shift when a pointer goes up.
- An **ID** that stays the same for the life of that finger's contact.

Store IDs between events and convert to an index each time with `findPointerIndex(id)`, which returns `-1` if the pointer is gone.

```mermaid
sequenceDiagram
  participant F as Fingers
  participant V as View
  F->>V: ACTION_DOWN pointer id 0 at index 0
  F->>V: ACTION_POINTER_DOWN id 1, actionIndex 1
  F->>V: ACTION_MOVE with both pointers
  F->>V: ACTION_POINTER_UP id 0, actionIndex 0
  Note over V: id 1 now sits at index 0
  F->>V: ACTION_UP id 1
```

The `ViewGroup` dispatch is also pointer-aware. On `POINTER_DOWN` it hit tests again: a second finger on a different child can create a second touch target (split touch, on by default since API 11 through `android:splitMotionEvents`). Each child then receives an event that contains only its own pointers, with `POINTER_DOWN` rewritten to `DOWN` when it is that child's first pointer.

### Nested scrolling

Intercept-based stealing is all or nothing: one view owns the gesture. Collapsing toolbars need something finer: the list scrolls, but the app bar should consume the first part of the scroll. The **nested scrolling** protocol (`NestedScrollingChild3` and `NestedScrollingParent3` in androidx.core) lets a scrolling child share each scroll delta with its ancestors.

```mermaid
sequenceDiagram
  participant C as RecyclerView
  participant P as CoordinatorLayout
  C->>P: startNestedScroll axes VERTICAL, TYPE_TOUCH
  P-->>C: true, parent accepts
  C->>P: dispatchNestedPreScroll dy 40
  P-->>C: consumed 30, app bar collapses
  C->>C: scrolls own content by 10
  C->>P: dispatchNestedScroll unconsumed 0
  C->>P: stopNestedScroll on finger up
  C->>P: startNestedScroll TYPE_NON_TOUCH for the fling
```

- **Pre-scroll**: the parent gets the first chance to consume part of the delta (collapse the toolbar before the list moves).
- **Scroll**: the child consumes what it can, then reports the leftover so the parent can use it (expand the toolbar when the list hits the top).
- **Fling**: `dispatchNestedPreFling` and `dispatchNestedFling`, and since version 2 of the protocol, the fling itself runs as a `TYPE_NON_TOUCH` nested scroll so the parent participates frame by frame.
- **Version 3** added the `consumed` array to `onNestedScroll` so a parent can report how much of the unconsumed delta it used, allowing chains of nested scrolling parents.

`RecyclerView`, `NestedScrollView`, `CoordinatorLayout`, `AppBarLayout`, `SwipeRefreshLayout` and `MotionLayout` implement it. Plain `ScrollView` and `ListView` only have the original platform version of the protocol (API 21), switched off by default, so rely on the androidx classes.

### Gesture helpers

| Class | What it recognises | Notes |
| --- | --- | --- |
| `GestureDetector` (`GestureDetectorCompat` historically) | Down, single tap up, single tap confirmed, double tap, long press, scroll, fling | Uses `ViewConfiguration` thresholds and a `Handler` for timeouts |
| `ScaleGestureDetector` | Pinch: focus point and scale factor | Needs two pointers, has quick-scale (double tap and drag) on by default |
| `ViewDragHelper` | Dragging child views inside a custom `ViewGroup` | Powers `DrawerLayout` and `BottomSheetBehavior`, handles edge drags and settling |
| `OverScroller` | Scroll and fling physics, overscroll | You call `computeScrollOffset()` in `computeScroll()` |
| `EdgeEffect` | The stretch overscroll effect (API 31+) | `onPull`, `onRelease`, `onAbsorb` |
| `TouchDelegate` | Larger hit area for a small child | One delegate per parent, set on the parent |

`GestureDetector.onDown` must return `true` if you want the rest of the gesture, for the same reason `onTouchEvent` must return `true` on `DOWN`.

### Beyond fingers: hover, mouse, stylus and touchpad

- Hover and mouse wheel events arrive through `dispatchGenericMotionEvent` and `onGenericMotionEvent` (`ACTION_HOVER_MOVE`, `ACTION_SCROLL` with `AXIS_VSCROLL`), not `onTouchEvent`.
- Stylus: check `getToolType` and read pressure, tilt and orientation axes. `View.requestUnbufferedDispatch(event)` (API 21+) asks for events without the per-frame batching, which matters for low-latency inking.
- Pointer capture (`requestPointerCapture`) delivers relative mouse movement to one view, used by games and remote desktop apps. On Android 17, a touchpad used during pointer capture is translated into relative pointer and scroll events like a captured mouse by default; apps that need absolute finger positions request `View.POINTER_CAPTURE_MODE_ABSOLUTE`.

### How Compose fits

Compose does not use this dispatch tree inside a composition. An `AndroidComposeView` is one `View` that receives `MotionEvent`s through the normal View dispatch, converts them into Compose `PointerEvent`s and runs its own hit testing over `LayoutNode`s with three passes (Initial, Main, Final). At the boundary:

- An `AndroidView` inside Compose receives `MotionEvent`s through a `pointerInteropFilter`.
- A `ComposeView` inside a View scrolling container takes part in intercept and disallow-intercept like any other view, and `rememberNestedScrollInteropConnection()` bridges Compose nested scroll with View nested scrolling.

The Compose section (animations and gestures topic) covers `pointerInput`, `detectDragGestures` and Compose nested scroll in depth.

## Code examples

### A custom view that handles the full gesture correctly

```kotlin
class DraggableDotView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.MAGENTA }
    private val radius = 24f * resources.displayMetrics.density
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop

    private var dotX = 0f
    private var dotY = 0f
    private var downX = 0f
    private var downY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var activePointerId = MotionEvent.INVALID_POINTER_ID
    private var dragging = false

    init {
        isClickable = true // so accessibility services offer the click action
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        dotX = w / 2f
        dotY = h / 2f
    }

    override fun onDraw(canvas: Canvas) {
        canvas.drawCircle(dotX, dotY, radius, paint)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // Only claim the gesture if the finger is on the dot.
                if (!hitsDot(event.x, event.y)) return false
                activePointerId = event.getPointerId(0)
                downX = event.x
                downY = event.y
                dragging = false
                return true // must be true, or no MOVE or UP will follow
            }
            MotionEvent.ACTION_MOVE -> {
                val index = event.findPointerIndex(activePointerId)
                if (index == -1) return false
                val x = event.getX(index)
                val y = event.getY(index)
                if (!dragging && hypot(x - downX, y - downY) > touchSlop) {
                    dragging = true
                    lastX = x
                    lastY = y
                    // From now on, no ancestor may steal this gesture.
                    parent?.requestDisallowInterceptTouchEvent(true)
                }
                if (dragging) {
                    // Move by the delta, so the dot never jumps to the finger.
                    dotX += x - lastX
                    dotY += y - lastY
                    lastX = x
                    lastY = y
                    invalidate()
                }
            }
            MotionEvent.ACTION_POINTER_UP -> {
                // If our tracked finger lifted, hand over to another pointer.
                val upIndex = event.actionIndex
                if (event.getPointerId(upIndex) == activePointerId) {
                    val newIndex = if (upIndex == 0) 1 else 0
                    activePointerId = event.getPointerId(newIndex)
                    downX = event.getX(newIndex)
                    downY = event.getY(newIndex)
                    lastX = downX // rebase, or the dot jumps to the other finger
                    lastY = downY
                }
            }
            MotionEvent.ACTION_UP -> {
                if (!dragging) performClick() // a tap, not a drag
                reset()
            }
            MotionEvent.ACTION_CANCEL -> reset() // cleanup only, no action
        }
        return true
    }

    // Accessibility services call performClick, so the click logic lives here.
    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    private fun hitsDot(x: Float, y: Float) = hypot(x - dotX, y - dotY) <= radius * 1.5f

    private fun reset() {
        dragging = false
        activePointerId = MotionEvent.INVALID_POINTER_ID
    }
}
```

The points an interviewer looks for: `actionMasked`, returning `true` on `DOWN`, a slop check before dragging, pointer IDs rather than indices, handling `POINTER_UP` for the tracked pointer, treating `CANCEL` as cleanup, and being clickable and calling `performClick()` so the lint check `ClickableViewAccessibility` passes and TalkBack users can activate the view.

### Intercepting like a scroll container

```kotlin
/**
 * A vertical container that lets children receive taps,
 * but steals the gesture once the finger moves vertically past touch slop.
 */
class VerticalDragLayout @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : FrameLayout(context, attrs) {

    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private var initialX = 0f
    private var initialY = 0f
    private var lastY = 0f
    private var isBeingDragged = false

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                initialX = ev.x
                initialY = ev.y
                lastY = ev.y
                isBeingDragged = false
                // Never intercept DOWN: children must get a chance to handle taps.
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = abs(ev.x - initialX)
                val dy = abs(ev.y - initialY)
                if (dy > touchSlop && dy > dx) {
                    isBeingDragged = true
                    lastY = ev.y
                    parent?.requestDisallowInterceptTouchEvent(true)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> isBeingDragged = false
        }
        // Returning true here makes the current child receive ACTION_CANCEL.
        return isBeingDragged
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> return true // no child took it; we own it
            MotionEvent.ACTION_MOVE -> {
                val dy = ev.y - lastY
                lastY = ev.y
                getChildAt(0)?.let { it.translationY += dy }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                getChildAt(0)?.animate()?.translationY(0f)?.start()
                isBeingDragged = false
            }
        }
        return true
    }
}
```

### Velocity and fling

```kotlin
class FlingTracker(context: Context) {
    private val config = ViewConfiguration.get(context)
    private val minFling = config.scaledMinimumFlingVelocity
    private val maxFling = config.scaledMaximumFlingVelocity.toFloat()
    private var tracker: VelocityTracker? = null

    fun onEvent(event: MotionEvent, onFling: (vx: Float, vy: Float) -> Unit) {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                tracker?.recycle()
                tracker = VelocityTracker.obtain()
                tracker?.addMovement(event)
            }
            MotionEvent.ACTION_MOVE -> tracker?.addMovement(event)
            MotionEvent.ACTION_UP -> {
                val t = tracker ?: return
                t.addMovement(event)
                t.computeCurrentVelocity(1000, maxFling) // pixels per second, clamped
                val id = event.getPointerId(event.actionIndex)
                val vx = t.getXVelocity(id)
                val vy = t.getYVelocity(id)
                if (abs(vx) > minFling || abs(vy) > minFling) onFling(vx, vy)
                release()
            }
            MotionEvent.ACTION_CANCEL -> release()
        }
    }

    private fun release() {
        tracker?.recycle()
        tracker = null
    }
}
```

### GestureDetector and ScaleGestureDetector together

```kotlin
class ZoomableImageView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : AppCompatImageView(context, attrs) {

    private val matrixValues = Matrix()
    private var scale = 1f

    private val scaleDetector = ScaleGestureDetector(
        context,
        object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
            override fun onScale(detector: ScaleGestureDetector): Boolean {
                val newScale = (scale * detector.scaleFactor).coerceIn(1f, 5f)
                val factor = newScale / scale
                scale = newScale
                matrixValues.postScale(factor, factor, detector.focusX, detector.focusY)
                if (newScale == 1f) matrixValues.reset() // also drop any leftover pan
                imageMatrix = matrixValues
                return true
            }
        },
    )

    private val gestureDetector = GestureDetector(
        context,
        object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(e: MotionEvent): Boolean {
                // While zoomed, panning belongs to us. Ask on DOWN: a parent pager sees
                // each MOVE first and could steal the gesture before onScroll runs.
                if (scale > 1f) parent?.requestDisallowInterceptTouchEvent(true)
                return true // claim the gesture
            }

            override fun onScroll(
                e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float,
            ): Boolean {
                if (scale > 1f) {
                    matrixValues.postTranslate(-distanceX, -distanceY)
                    imageMatrix = matrixValues
                    // Covers a pinch that started at 1x in this same gesture.
                    parent?.requestDisallowInterceptTouchEvent(true)
                }
                return true
            }

            override fun onDoubleTap(e: MotionEvent): Boolean {
                val target = if (scale > 1f) 1f else 2.5f
                val factor = target / scale
                scale = target
                matrixValues.postScale(factor, factor, e.x, e.y)
                if (target == 1f) matrixValues.reset() // also drop any leftover pan
                imageMatrix = matrixValues
                return true
            }
        },
    )

    init {
        scaleType = ScaleType.MATRIX
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        // Both detectors must see every event.
        val scaled = scaleDetector.onTouchEvent(event)
        val gestured = gestureDetector.onTouchEvent(event)
        return scaled || gestured || super.onTouchEvent(event)
    }
}
```

Note that `onScroll`'s first parameter is nullable in recent SDKs: the detector passes `null` when it never saw the original down event (an incomplete event stream).

### Expanding a small touch target with TouchDelegate

```kotlin
fun View.expandTouchArea(extraDp: Int) {
    val parentView = parent as? View ?: return
    // Wait for layout so getHitRect returns real bounds.
    parentView.post {
        val rect = Rect()
        getHitRect(rect)
        val extra = (extraDp * resources.displayMetrics.density).toInt()
        rect.inset(-extra, -extra)
        parentView.touchDelegate = TouchDelegate(rect, this)
    }
}

// Usage: a 24 dp close icon gets a 48 dp hit area, the accessibility minimum.
closeIcon.expandTouchArea(12)
```

A parent holds only **one** `TouchDelegate`. For several small children, write a composite delegate that checks each rect, or simply increase padding, which is usually the better fix.

### Hide the keyboard on an outside tap

```kotlin
class FormActivity : AppCompatActivity() {
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            val focused = currentFocus
            if (focused is EditText) {
                val r = Rect()
                focused.getGlobalVisibleRect(r)
                // Both are relative to the window, so this also works in split screen.
                if (!r.contains(ev.x.toInt(), ev.y.toInt())) {
                    focused.clearFocus()
                    WindowCompat.getInsetsController(window, focused)
                        .hide(WindowInsetsCompat.Type.ime())
                }
            }
        }
        return super.dispatchTouchEvent(ev) // always let the tree see the event
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"I return false from onTouchEvent on DOWN because I only care about MOVE."** Then you never get `MOVE`. The parent only routes a gesture to a child that consumed `ACTION_DOWN`. Return `true` on `DOWN` if you want the stream, and decide later whether to act.

> [!TRAP]
> **"onInterceptTouchEvent is called for every event."** It is called on `DOWN`, and after that only while a child owns the gesture and nobody has disallowed interception. Once the group intercepts, or if no child took `DOWN`, the group's own `onTouchEvent` receives the stream and `onInterceptTouchEvent` is not called again until the next `DOWN`.

> [!TRAP]
> **"requestDisallowInterceptTouchEvent(true) once in init is enough."** The flag is reset on every `ACTION_DOWN`. Call it during each gesture, and it only works if the child received `DOWN` in the first place.

> [!TRAP]
> **Switching on `event.action` for multi-touch.** `ACTION_POINTER_DOWN` and `ACTION_POINTER_UP` carry the pointer index in the high bits, so `when (event.action)` misses them for any index above zero. Use `actionMasked` and `actionIndex`.

> [!TRAP]
> **Storing a pointer index between events.** Indices are per event and shift when a pointer lifts. Store the pointer ID and call `findPointerIndex` each time, checking for `-1`.

> [!TRAP]
> **An OnTouchListener that returns true "to be safe".** It stops `onTouchEvent`, so clicks, long clicks, pressed states and ripples stop working. Return `true` only for events you really consumed, or do the work in `onTouchEvent` of a custom view.

> [!TRAP]
> **Treating ACTION_CANCEL as ACTION_UP.** Cleanup is shared; the action is not. A cancelled swipe must snap back, not commit.

> [!WARNING]
> **Holding on to a MotionEvent.** The framework recycles events. Keeping a reference (for example to compare later in a coroutine) reads garbage values or crashes. Copy with `MotionEvent.obtain(event)` and recycle the copy.

> [!WARNING]
> **Slow work in a touch handler.** Touch callbacks run on the main thread inside the frame's input phase. Database calls or JSON parsing on `ACTION_UP` cause dropped frames and, past 5 seconds of unhandled input, an ANR. Move the work to a coroutine on a background dispatcher and keep the handler to state changes.

> [!TRAP]
> **Hard-coding slop in pixels.** `if (dy > 10)` means different physical distances on every device and ignores device tuning. Use `ViewConfiguration.get(context).scaledTouchSlop`.

> [!TRAP]
> **Same-direction nested scrolling with ViewPager2.** A horizontal `RecyclerView` inside a horizontal `ViewPager2` page fights the pager, because `ViewPager2` intercepts horizontal movement. The standard fix is a wrapper layout that, on `DOWN` and on movement in the child's axis, asks the parent not to intercept while the child can still scroll in that direction (`canScrollHorizontally`).

## Interview questions

### Q1. Describe the touch event dispatch order in the View system.

The event enters the app at `ViewRootImpl`, goes to the `DecorView`, then to `Activity.dispatchTouchEvent`, which hands it to the window and back down into the `ViewGroup` tree. In each `ViewGroup`, `dispatchTouchEvent` first asks `onInterceptTouchEvent` whether the group wants the gesture. If not, it hit tests children from the top of the z-order down and dispatches to the first one whose `dispatchTouchEvent` returns `true`. In a leaf `View`, `dispatchTouchEvent` calls the `OnTouchListener` first and then `onTouchEvent`.

If nobody consumes the event, it bubbles back up: each group's own `onTouchEvent` gets a chance, and finally `Activity.onTouchEvent`.

So the "down" path is dispatch and intercept from parent to child, and the "up" path is `onTouchEvent` from child to parent. Once someone consumes `ACTION_DOWN`, later events in that gesture go directly to that target without new hit testing.

### Q2. What does returning true or false from each method mean?

| Method | `true` | `false` |
| --- | --- | --- |
| `dispatchTouchEvent` | Handled in this subtree | Not handled, parent may try its own `onTouchEvent` |
| `onInterceptTouchEvent` | Take the gesture from children (they get `CANCEL`) | Let it go to children |
| `onTouchEvent` | Consumed, keep sending me this gesture (when it is `DOWN`) | Not consumed, on `DOWN` this means "I do not want this gesture" |
| `OnTouchListener.onTouch` | Consumed, `onTouchEvent` is skipped | Fall through to `onTouchEvent` |

The return on `DOWN` matters most: it decides who owns the gesture. Returns on later events matter less for routing, since the target is already fixed, but they still propagate as the result of `dispatchTouchEvent`.

### Q3. When does a View receive ACTION_CANCEL, and how should it react?

It receives `CANCEL` when it owned a gesture that ended without a normal release: a parent intercepted mid-gesture, the view was removed from its parent, the system took the gesture over (a back swipe, the notification shade), or the system classified the touch as accidental (palm rejection). When only one of several pointers is rejected, API 33+ sends `ACTION_POINTER_UP` with `FLAG_CANCELED` instead.

The right reaction is cleanup without side effects: clear pressed and dragging state, stop and recycle the `VelocityTracker`, animate back to the rest position and cancel timers such as a long-press runnable. Never commit the action. Built-in views follow this rule: `View.onTouchEvent` removes the pressed state and long-press callback on `CANCEL` and does not call `performClick`.

### Q4. How does a ScrollView let a button inside it be clicked and still scroll?

It does not intercept `DOWN` (unless it is still flinging, when the touch just stops the fling), so the button receives it, becomes the touch target and shows pressed (after the tap timeout, because `ScrollView` delays children's pressed state). On each `MOVE`, `ScrollView.onInterceptTouchEvent` checks vertical distance from the down point. While it stays under touch slop, it returns `false`, and a tap that ends there is a click. Once movement exceeds slop, it returns `true`: the button gets `ACTION_CANCEL` (so no click, pressed state cleared) and the scroll view's `onTouchEvent` handles the rest and scrolls.

This "observe then steal" pattern is what every scrolling container uses, and it is why taps inside lists still work.

### Q5. What is requestDisallowInterceptTouchEvent and what are its limits?

It is how a child that already owns a gesture tells every ancestor: do not call `onInterceptTouchEvent` for the rest of this gesture. The call propagates up the whole parent chain and sets `FLAG_DISALLOW_INTERCEPT`.

Limits:

- It only helps a child that received `DOWN`. A parent that intercepts on `DOWN` cannot be stopped this way.
- It is reset on every `ACTION_DOWN`, `UP` and `CANCEL`, so you call it per gesture, usually once you have decided the movement is yours (past slop, in your axis).
- It is coarse: it disables interception for all ancestors, including ones that would have handled a different direction. For shared scrolling, nested scrolling is the better tool.

```kotlin
override fun onTouchEvent(e: MotionEvent): Boolean {
    if (e.actionMasked == MotionEvent.ACTION_MOVE && isHorizontalDrag(e)) {
        parent.requestDisallowInterceptTouchEvent(true)
    }
    return super.onTouchEvent(e)
}
```

### Q6. What is touch slop and why does it exist?

Touch slop is the distance a pointer can move before the system treats the touch as a drag or scroll rather than a tap. Fingers are not still: a tap usually wobbles a few pixels. Without a threshold, every tap inside a list would start a scroll and no button would ever click.

It is read from `ViewConfiguration.get(context).scaledTouchSlop` (8 dp on AOSP, tuned per device), and pagers use the larger paging slop. Containers compare slop against movement in their own axis, which is also how axis locking works: a vertical list ignores horizontal movement and a horizontal pager ignores vertical movement, so each only steals the gesture in its own direction.

### Q7. Pointer index versus pointer ID: what is the difference?

Each pointer in a `MotionEvent` has an index and an ID. The index is a position in this event's pointer array, valid only for this event, and it shifts when another pointer goes up. The ID is assigned when the finger touches down and stays stable until it lifts.

So: store IDs, look up indices. `event.findPointerIndex(id)` returns the current index or `-1`. For `ACTION_POINTER_DOWN` and `ACTION_POINTER_UP`, `event.actionIndex` tells you which pointer changed, and `event.getPointerId(event.actionIndex)` gives its ID.

A classic bug is a drag that "jumps" when the first finger lifts while a second is down: the code kept reading index 0, which now belongs to the other finger.

### Q8. Why should you switch on actionMasked rather than action?

`getAction()` packs two things into one int: the action in the low byte and, for pointer actions, the pointer index in the next byte. `ACTION_POINTER_DOWN` for the pointer at index 1 is `0x0105`, not `0x0005`. `when (event.action)` therefore only matches pointer events for index 0. `actionMasked` strips the index; `actionIndex` extracts it.

### Q9. How do OnTouchListener, onTouchEvent and OnClickListener interact?

`View.dispatchTouchEvent` calls the `OnTouchListener` first. If it returns `true`, `onTouchEvent` never runs. Touch clicks, long clicks, pressed state and ripples all come from `onTouchEvent`, so a touch listener that returns `true` breaks them.

`OnClickListener` fires from `onTouchEvent` on `ACTION_UP`, through `performClick()`, only if the view consumed the gesture, it was not cancelled, and the finger stayed within the view (with some slop). Setting a click listener makes the view clickable, which makes `onTouchEvent` return `true` for the whole gesture.

> [!SENIOR]
> Mention accessibility: TalkBack activates views by calling `performClick()`, not by synthesising touches. If a custom view triggers its action directly in `onTouchEvent`, TalkBack users cannot use it. Put the action in `performClick()` (and call it from `onTouchEvent`). That is what the `ClickableViewAccessibility` lint warning is about.

### Q10. How does split touch work in a ViewGroup?

With `splitMotionEvents` enabled (the default since API 11), a `ViewGroup` hit tests again on every `ACTION_POINTER_DOWN`. If the new pointer lands on a different child, that child becomes a second touch target. The group then splits each incoming event: each target receives an event that contains only its own pointers, and when a target receives its first pointer the action is rewritten to `ACTION_DOWN`.

This is why two people can press two different buttons at the same time, or why one finger can hold a slider while another taps a button. If you disable splitting on a group, all pointers go to the first target, which is sometimes what you want for a canvas that handles its own multi-touch.

### Q11. Walk through nested scrolling. Why not just use intercept?

Intercept is binary: one view owns the whole gesture. A collapsing toolbar needs the parent and child to **share** each scroll delta: the app bar should consume the first 200 px of an upward scroll, then the list should scroll.

The nested scrolling protocol does that. The scrolling child (for example `RecyclerView`) calls `startNestedScroll` with its axes. For each move it calls `dispatchNestedPreScroll` so ancestors can consume part of the delta first, scrolls by what is left, then calls `dispatchNestedScroll` with what it could not consume, so a parent can use the remainder. Flings run as `TYPE_NON_TOUCH` nested scrolls so the parent participates in every animation frame. Version 3 added a `consumed` array to `onNestedScroll` so chains of parents can each take a share.

`CoordinatorLayout` turns these callbacks into `Behavior` calls, which is how `AppBarLayout` collapses and `BottomSheetBehavior` drags.

> [!SENIOR]
> The trade-off: nested scrolling only works if every view in the chain implements it. A plain `ScrollView` in the middle breaks the chain. When debugging "toolbar does not collapse", the first question is which view in the path is not a nested scrolling child or parent. In Compose interop, `rememberNestedScrollInteropConnection()` is the bridge.

### Q12. How do you fix a horizontal RecyclerView inside a vertical RecyclerView that is hard to scroll?

First understand the conflict. The outer vertical list intercepts as soon as vertical movement exceeds slop. A slightly diagonal horizontal swipe often exceeds vertical slop before horizontal slop, so the outer list steals it and the carousel feels stuck.

Options, from simplest:

1. In the inner list, on `DOWN` call `requestDisallowInterceptTouchEvent(true)`, then on `MOVE` decide the dominant axis. If it is vertical, release with `requestDisallowInterceptTouchEvent(false)` so the outer list can intercept on the next move.
2. Put that logic in a small wrapper layout (the same approach as the official `NestedScrollableHost` sample for `ViewPager2`), so it works for any child.
3. Tune the outer container to require a more vertical angle, for example by overriding `onInterceptTouchEvent` to intercept only when `dy > dx * 1.5f`.

Also share a `RecycledViewPool` between inner lists and set `initialPrefetchItemCount` on the inner `LinearLayoutManager`, but those are performance fixes (the RecyclerView topic covers them), not touch fixes.

### Q13. How does VelocityTracker work and what mistakes do people make with it?

`VelocityTracker` keeps a short window of recent positions with timestamps (including the historical samples inside each `MOVE`) and fits a curve to estimate velocity. You add every event, call `computeCurrentVelocity(units, maxVelocity)` on release, then read velocity per pointer ID.

Common mistakes:

- Not feeding the `DOWN` event, or only feeding some moves, which skews the estimate.
- Tracking view-relative coordinates while the view itself moves with the finger, giving near-zero velocity. Use raw coordinates or offset the event.
- Forgetting the units: `1000` means pixels per second.
- Not clamping to `scaledMaximumFlingVelocity` and not checking `scaledMinimumFlingVelocity` before treating a release as a fling.
- Leaking it: obtain on `DOWN`, recycle on `UP` and `CANCEL`.

### Q14. What does GestureDetector give you, and when would you write raw onTouchEvent code instead?

`GestureDetector` recognises taps, single tap confirmed (after the double-tap window), double taps, long presses, scrolls and flings using the system thresholds and timeouts. It saves you from reimplementing timeouts with a `Handler` and slop checks, and it behaves consistently with the platform.

Write raw code when you need control it does not offer: precise multi-pointer tracking, custom thresholds (for example a swipe that commits at 40% of width or above a velocity), cancellation behaviour across parent interception, or when combining with `ViewDragHelper`. A common pattern is both: raw `onTouchEvent` for drag state, and a detector fed the same events for taps and double taps. Remember `onDown` must return `true`, or the detector never sees the rest of the gesture.

### Q15. A user reports that a button in a list sometimes does not respond. How would you debug it?

I would reproduce with "Show taps" and "Pointer location" in developer options, which show whether touches arrive and how far fingers move. Then check, in order:

1. **Hit area**: is the visible button smaller than 48 dp? Is it partly covered by a transparent sibling with higher z (an overlay, a loading view with `clickable`)? Layout Inspector shows bounds and z-order.
2. **Ownership**: does a parent intercept too eagerly (custom swipe layout intercepting on small movement, or on `DOWN`)? Log `onInterceptTouchEvent` in suspect containers.
3. **Consumption**: is there an `OnTouchListener` returning `true` somewhere, or a custom view returning `false` on `DOWN` so the event goes elsewhere?
4. **State**: is the click debounced or disabled while something loads, or blocked by `FLAG_WINDOW_IS_OBSCURED` filtering (`filterTouchesWhenObscured`) while an overlay is shown?
5. **Main thread**: does a frame stall delay handling so the user taps again? Check with Perfetto.

> [!SENIOR]
> Add a lightweight event log in debug builds by overriding `dispatchTouchEvent` in the base `Activity` and logging whether `DOWN` was consumed and which view a small hit test finds under the finger. That turns "sometimes" reports into evidence, and it is cheap to keep behind a debug flag.

### Q16. What is filterTouchesWhenObscured and why does it matter?

It is a security feature against tapjacking. When another app's window draws over yours (a toast-like overlay or a malicious `SYSTEM_ALERT_WINDOW` window), events reaching your window carry `FLAG_WINDOW_IS_OBSCURED` (or `FLAG_WINDOW_IS_PARTIALLY_OBSCURED`). A view with `filterTouchesWhenObscured = true` drops the touches flagged as obscured, so a user cannot be tricked into tapping "Allow" or "Pay" through an overlay. The attribute checks only `FLAG_WINDOW_IS_OBSCURED`; to reject partially obscured windows too, override `onFilterTouchEventForSecurity`.

Set it on sensitive actions: payment confirmations, permission-like dialogs, security settings. Since API 31 the platform also blocks most untrusted overlays from passing touches through, but the flag is still the explicit defence for critical buttons.

### Q17. How do touch events cross the boundary between Views and Compose?

A `ComposeView` is a normal View to its parents: it receives `MotionEvent`s through standard dispatch and can be intercepted or call `requestDisallowInterceptTouchEvent` like any other view. Inside, `AndroidComposeView` converts the events into Compose `PointerEvent`s and runs Compose hit testing and its Initial, Main and Final passes.

Going the other way, an `AndroidView` hosted in Compose receives `MotionEvent`s through an interop pointer input filter. Scrolling across the boundary needs nested scroll interop: `rememberNestedScrollInteropConnection()` lets a Compose list inside a `CoordinatorLayout` drive the `AppBarLayout`, and `NestedScrollView` and `RecyclerView` hosted in Compose can feed Compose nested scroll.

The practical advice in a mixed app: give the gesture to one system. A Compose `LazyRow` inside a View `RecyclerView` row has the same intercept issues as a View carousel, and the fix is the same disallow-intercept pattern, applied in a small View wrapper around the `ComposeView`.

### Q18. You are building a swipe-to-reveal row that also has a tappable button and lives in a vertical list. How do you design the touch handling?

Three gestures compete: the list's vertical scroll, the row's horizontal swipe, and the button's tap. I would make the row container the arbiter:

1. **Do not intercept `DOWN`**, so the button can become the target and taps keep working.
2. In `onInterceptTouchEvent`, on `MOVE`, once horizontal distance exceeds touch slop and dominates vertical (for example `dx > dy * 1.2`), intercept: the button gets `CANCEL`, and the row calls `requestDisallowInterceptTouchEvent(true)` so the list stops considering a vertical steal.
3. If vertical dominates first, do nothing: the list will intercept, and the row gets `CANCEL`.
4. In `onTouchEvent`, translate the content with the finger, feed a `VelocityTracker`, and on `UP` settle open or closed based on position past a threshold or fling velocity past `scaledMinimumFlingVelocity`. On `CANCEL`, settle closed.
5. Settle with `ViewDragHelper` or a spring animation so it feels physical, and expose the action through accessibility (`ViewCompat.addAccessibilityAction`) because swipe gestures are not discoverable with TalkBack.

With `RecyclerView` I would first consider `ItemTouchHelper`, which already implements swipe with the list's own touch pipeline, and only write a custom container when the design needs partial reveal with buttons.

> [!SENIOR]
> The senior points: one arbiter per conflict, decisions based on dominant axis plus slop, `CANCEL` as a first-class path, and an accessibility action for anything gesture-only.

## Problem solving

### Problem 1: Make a horizontal carousel work inside a vertical list

A product page uses a vertical `RecyclerView`. Some rows contain a horizontal `RecyclerView` carousel. Users complain that swiping the carousel often scrolls the page instead, and that vertical scrolling sometimes gets "stuck" when the finger starts on a carousel. Write a reusable wrapper that fixes both.

#### Solution

The wrapper sits between the outer list and the carousel. On `DOWN` it claims the gesture for the child by disallowing interception. On the first significant move it decides the axis: if horizontal dominates and the child can still scroll that way, keep disallowing; otherwise release so the outer list can steal on the next move.

```kotlin
class NestedCarouselHost @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : FrameLayout(context, attrs) {

    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private var initialX = 0f
    private var initialY = 0f
    private var decided = false

    private val child: View? get() = if (childCount > 0) getChildAt(0) else null

    override fun onInterceptTouchEvent(e: MotionEvent): Boolean {
        handle(e)
        return false // never take the gesture from the carousel ourselves
    }

    private fun handle(e: MotionEvent) {
        val target = child ?: return
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                initialX = e.x
                initialY = e.y
                decided = false
                // Hold the parent off until we know the direction.
                parent.requestDisallowInterceptTouchEvent(true)
            }
            MotionEvent.ACTION_MOVE -> {
                if (decided) return
                val dx = e.x - initialX
                val dy = e.y - initialY
                val absDx = abs(dx)
                val absDy = abs(dy)
                if (absDx < touchSlop && absDy < touchSlop) return // not yet a gesture

                decided = true
                val horizontal = absDx > absDy
                // Finger moving left means content scrolls right (positive direction).
                val direction = if (dx < 0) 1 else -1
                val childCanScroll = target.canScrollHorizontally(direction)
                // Keep the gesture only if it is ours and the carousel can still move.
                parent.requestDisallowInterceptTouchEvent(horizontal && childCanScroll)
            }
        }
    }
}
```

```xml
<com.example.ui.NestedCarouselHost
    android:layout_width="match_parent"
    android:layout_height="wrap_content">

    <androidx.recyclerview.widget.RecyclerView
        android:id="@+id/carousel"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:orientation="horizontal" />
</com.example.ui.NestedCarouselHost>
```

Why it works:

- Holding the parent off on `DOWN` stops the outer list from stealing a diagonal swipe before the direction is known.
- Releasing as soon as vertical dominates lets the outer list intercept on the very next `MOVE`, so vertical scrolling starting on a carousel is not stuck.
- Checking `canScrollHorizontally` means a swipe past the end of the carousel goes back to the parent, which matters when the parent is a horizontal pager.

Cost: O(1) work per event, no allocation. Trade-off: the decision is made once per gesture; a user who changes direction mid-gesture keeps the first decision, which matches platform behaviour.

### Problem 2: Swipe-to-dismiss card with velocity and correct cancellation

Implement a `FrameLayout` that lets the user drag its child horizontally and dismiss it when dragged past 40% of the width or flung fast enough. Taps on the child must still work, and the parent list must not scroll while a horizontal drag is in progress. A cancelled gesture must snap back.

#### Solution

```kotlin
class SwipeDismissLayout @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : FrameLayout(context, attrs) {

    var onDismissed: (() -> Unit)? = null

    private val config = ViewConfiguration.get(context)
    private val touchSlop = config.scaledTouchSlop
    private val minFling = config.scaledMinimumFlingVelocity
    private val maxFling = config.scaledMaximumFlingVelocity.toFloat()

    private var downRawX = 0f
    private var downRawY = 0f
    private var dragging = false
    private var tracker: VelocityTracker? = null

    private val content: View get() = getChildAt(0)

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downRawX = ev.rawX
                downRawY = ev.rawY
                dragging = false
                tracker?.recycle()
                tracker = VelocityTracker.obtain().also { it.addMovement(ev) }
            }
            MotionEvent.ACTION_MOVE -> {
                tracker?.addMovement(ev)
                val dx = abs(ev.rawX - downRawX)
                val dy = abs(ev.rawY - downRawY)
                if (dx > touchSlop && dx > dy) {
                    dragging = true
                    parent?.requestDisallowInterceptTouchEvent(true)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> recycleTracker()
        }
        return dragging // child gets CANCEL when this flips to true
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        // Only the content moves, not this layout, so ev.x is a stable reference here.
        tracker?.addMovement(ev)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> return true // no child took it: empty area
            MotionEvent.ACTION_MOVE -> {
                val moved = abs(ev.rawX - downRawX)
                if (!dragging && moved > touchSlop && moved > abs(ev.rawY - downRawY)) {
                    dragging = true
                    parent?.requestDisallowInterceptTouchEvent(true)
                }
                if (dragging) {
                    val dx = ev.rawX - downRawX
                    content.translationX = dx
                    content.alpha = 1f - (abs(dx) / width).coerceIn(0f, 1f)
                }
            }
            MotionEvent.ACTION_UP -> {
                val t = tracker
                if (dragging && t != null) {
                    t.computeCurrentVelocity(1000, maxFling)
                    val vx = t.xVelocity
                    val dx = content.translationX
                    val pastDistance = abs(dx) > width * 0.4f
                    val flung = abs(vx) > minFling * 4 && sign(vx) == sign(dx)
                    if (pastDistance || flung) dismiss(sign(dx)) else settleBack()
                }
                endGesture()
            }
            MotionEvent.ACTION_CANCEL -> {
                settleBack() // never dismiss on cancel
                endGesture()
            }
        }
        return true
    }

    private fun dismiss(direction: Float) {
        content.animate()
            .translationX(direction * width)
            .alpha(0f)
            .setDuration(180)
            // In a recycled row, reset translationX and alpha when binding the next item.
            .withEndAction { onDismissed?.invoke() }
            .start()
    }

    private fun settleBack() {
        content.animate().translationX(0f).alpha(1f).setDuration(150).start()
    }

    private fun endGesture() {
        dragging = false
        recycleTracker()
    }

    private fun recycleTracker() {
        tracker?.recycle()
        tracker = null
    }
}
```

Points to explain:

- The layout does not intercept `DOWN`, so a tap on the content still clicks. It intercepts only when horizontal movement passes slop and dominates; at that moment the child receives `CANCEL`, which removes its pressed state.
- Velocity and distance are measured against the layout and the screen, which stay still, not against the moving content. The sample follows one finger; for multi-touch, track a pointer ID as in the first example.
- The fling threshold (`minFling * 4`) and the direction check stop a slow drag, or a flick back toward the centre, from counting as a fling. The multiplier is a product decision, tune it with designers.
- `CANCEL` snaps back. If the list removes the row during the gesture, the row gets `CANCEL` and stays consistent.
- Add `ViewCompat.addAccessibilityAction(this, "Dismiss") { _, _ -> onDismissed?.invoke(); true }` so TalkBack users can dismiss without the gesture.

Complexity: O(1) per event. `VelocityTracker` is allocated once per gesture from a pool.

### Problem 3: Two-finger pan and pinch on a custom canvas without jumps

A drawing app's canvas supports one-finger drawing and two-finger pan and zoom. Users report that when they lift one of two fingers, the canvas jumps. Explain the bug and write the event handling that fixes it.

#### Solution

The jump happens because the code computes the pan from "last position of index 0" and "current position of index 0". When the first finger lifts, index 0 now refers to the other finger, which is somewhere else on screen, so the delta is large. The fix is to track by pointer ID and to **rebase** the last focal point whenever the set of pointers changes.

```kotlin
class PanZoomCanvasView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    private val transform = Matrix()
    private var lastFocusX = 0f
    private var lastFocusY = 0f
    private var lastSpan = 0f

    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN,
            MotionEvent.ACTION_POINTER_DOWN,
            MotionEvent.ACTION_POINTER_UP -> {
                // Pointer set changed: rebase, excluding a pointer that is going up.
                val skip = if (e.actionMasked == MotionEvent.ACTION_POINTER_UP) e.actionIndex else -1
                val (fx, fy, span) = focusAndSpan(e, skip)
                lastFocusX = fx
                lastFocusY = fy
                lastSpan = span
                if (e.actionMasked == MotionEvent.ACTION_POINTER_DOWN) {
                    parent?.requestDisallowInterceptTouchEvent(true)
                }
            }
            MotionEvent.ACTION_MOVE -> {
                val (fx, fy, span) = focusAndSpan(e, skip = -1)
                if (e.pointerCount >= 2) {
                    // Pan by the movement of the focal point, zoom around it.
                    transform.postTranslate(fx - lastFocusX, fy - lastFocusY)
                    if (lastSpan > 0f && span > 0f) {
                        val factor = span / lastSpan
                        transform.postScale(factor, factor, fx, fy)
                    }
                    invalidate()
                } else {
                    // One finger: drawing, handled elsewhere.
                }
                lastFocusX = fx
                lastFocusY = fy
                lastSpan = span
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> lastSpan = 0f
        }
        return true
    }

    /** Average position and average distance from it, over the active pointers. */
    private fun focusAndSpan(e: MotionEvent, skip: Int): Triple<Float, Float, Float> {
        var sumX = 0f
        var sumY = 0f
        var count = 0
        for (i in 0 until e.pointerCount) {
            if (i == skip) continue
            sumX += e.getX(i)
            sumY += e.getY(i)
            count++
        }
        if (count == 0) return Triple(0f, 0f, 0f)
        val fx = sumX / count
        val fy = sumY / count
        var dev = 0f
        for (i in 0 until e.pointerCount) {
            if (i == skip) continue
            dev += hypot(e.getX(i) - fx, e.getY(i) - fy)
        }
        return Triple(fx, fy, if (count > 1) dev / count * 2 else 0f)
    }

    override fun onDraw(canvas: Canvas) {
        canvas.withMatrix(transform) {
            // draw strokes in canvas coordinates
        }
    }
}
```

Why it works: the focal point is the average of the active pointers, so it is independent of which index is which. Each time a pointer goes down or up, the code recomputes the focal point and span for the **new** set of pointers (excluding the one lifting on `POINTER_UP`) before the next `MOVE`, so the first delta after the change is near zero. This is the same technique `GestureDetector` and `ScaleGestureDetector` use internally.

Complexity: O(p) per event where p is the pointer count (at most 10 on typical hardware). No allocation except the small `Triple` and its boxed floats, which you can replace with fields in a hot path.

## Recap

- A touch travels from `InputDispatcher` over the window's `InputChannel` to `ViewRootImpl`, `DecorView`, `Activity.dispatchTouchEvent`, then the `ViewGroup` tree. Input is batched per frame by `Choreographer`.
- **Whoever consumes `ACTION_DOWN` owns the gesture.** Later events go to that touch target without new hit testing. Return `true` on `DOWN` if you want the rest.
- `ViewGroup` calls `onInterceptTouchEvent` on `DOWN`, then only while a child owns the gesture and interception is allowed. Intercepting mid-gesture sends `ACTION_CANCEL` to the child.
- `ACTION_CANCEL` means cleanup without action. Never commit a swipe or click on cancel.
- `requestDisallowInterceptTouchEvent(true)` stops every ancestor from stealing for one gesture; it resets on each `DOWN` and only helps a child that received `DOWN`.
- Use `ViewConfiguration` scaled values: touch slop for drag detection, min and max fling velocity, timeouts. Never hard-code pixels.
- Multi-touch: switch on `actionMasked`, store pointer IDs, look up indices with `findPointerIndex`, rebase on `POINTER_DOWN` and `POINTER_UP`.
- Nested scrolling shares each delta between child and ancestors (pre-scroll, scroll, fling as `TYPE_NON_TOUCH`); intercept is all or nothing.
- `OnTouchListener` returning `true` disables `onTouchEvent`, clicks and ripples; put actions in `performClick()` for accessibility.
- At the Compose boundary, a `ComposeView` behaves like any View for dispatch, and nested scroll interop bridges the two systems.
