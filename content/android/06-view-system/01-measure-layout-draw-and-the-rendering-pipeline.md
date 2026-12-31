---
title: Measure, Layout, Draw & the Rendering Pipeline
summary: How a View tree becomes pixels, from MeasureSpec and the three traversal passes to Choreographer, RenderThread, display lists and SurfaceFlinger, and how to reason about frame budgets.
level: advanced
tags: [android, kotlin, views, rendering, measurespec, choreographer, renderthread, performance]
checked: 2026-12-23
---

## Overview

Every classic Android screen is a tree of `View` objects rooted in a `ViewRootImpl`. To get from that tree to pixels, the framework runs three passes on the main thread (measure, layout, draw), records drawing commands into display lists, hands them to a separate RenderThread that talks to the GPU, and finally gives a buffer to SurfaceFlinger, which composites every window on screen at the next VSYNC.

Views have been in maintenance mode since Google I/O 2026 (Android UI is Compose first), but this topic still comes up in senior interviews for three reasons:

- Most large apps still contain a lot of View code, and a senior engineer is expected to debug its jank.
- The pipeline below the toolkit (Choreographer, RenderThread, display lists, SurfaceFlinger) is shared with Compose. Compose replaces measure, layout and draw on the main thread, but it still renders through `RenderNode`s, the same RenderThread and the same compositor.
- Questions such as "what is the difference between `requestLayout` and `invalidate`" or "explain MeasureSpec" are quick ways to see whether a candidate understands the framework or only uses it.

A strong answer can trace one frame end to end: a property changes, something is marked dirty, a traversal is scheduled, VSYNC arrives, the main thread measures, lays out and records, RenderThread draws, SurfaceFlinger composites, and the frame either meets its deadline or janks.

## How it works under the hood

### The view tree and ViewRootImpl

An Activity's window contains a `DecorView` (a `FrameLayout` subclass) that holds the system bar backgrounds and your content view. The `DecorView` is not the real root of the traversal. Its parent is a `ViewRootImpl`, which is not a `View` at all: it implements `ViewParent` and is the bridge between the view tree and the window system.

`ViewRootImpl` is responsible for:

- Receiving input events from the `InputDispatcher` and dispatching them into the tree.
- Talking to `WindowManagerService` (relayout, insets, window size).
- Owning the `Surface` the window draws into, and the `ThreadedRenderer` that drives RenderThread.
- Running `performTraversals()`, the method that executes measure, layout and draw for the whole window.

```mermaid
flowchart TD
  WMS["WindowManagerService"] <--> VRI["ViewRootImpl"]
  VRI --> D["DecorView"]
  D --> C["content FrameLayout"]
  C --> L["Your root layout"]
  L --> V1["TextView"]
  L --> V2["RecyclerView"]
  VRI --> TR["ThreadedRenderer"]
  TR --> RT["RenderThread"]
  RT --> SF["SurfaceFlinger"]
```

Every `View` has exactly one parent (a `ViewGroup` or the `ViewRootImpl`), and every request to redraw or relayout walks up the parent chain until it reaches `ViewRootImpl`, which schedules the actual work.

### Scheduling a traversal

Nothing is measured or drawn at the moment you call `setText` or `invalidate`. Those calls only set flags and walk up the tree. When the request reaches `ViewRootImpl`, it calls `scheduleTraversals()`, which:

1. Posts a **sync barrier** on the main `MessageQueue`, so normal (synchronous) messages queued after it are held back.
2. Registers a `CALLBACK_TRAVERSAL` with `Choreographer` for the next frame.

`Choreographer` asks the display system for the next VSYNC. When VSYNC arrives, it is delivered as an **asynchronous** message that passes the barrier, and `Choreographer.doFrame` runs its callback queues in order: input, animation, insets animation, traversal, commit. The traversal callback removes the barrier and calls `performTraversals()`.

Two consequences matter in interviews:

- Calling `invalidate()` ten times in one frame produces one draw, because the flag is already set and the traversal is already scheduled.
- Rendering work is prioritised over app messages posted after the frame was requested. The Looper, barrier and Choreographer mechanics are covered in depth in the Concurrency section (threads, Looper and Handler); here we follow the frame.

```mermaid
sequenceDiagram
  participant App as App code
  participant V as View
  participant VRI as ViewRootImpl
  participant Ch as Choreographer
  participant RT as RenderThread
  participant SF as SurfaceFlinger
  App->>V: setText
  V->>VRI: requestLayout and invalidate bubble up
  VRI->>Ch: scheduleTraversals, post barrier
  Ch->>Ch: wait for VSYNC
  Ch->>VRI: doFrame runs traversal callback
  VRI->>VRI: performMeasure, performLayout
  VRI->>RT: performDraw records display lists, syncFrameState
  RT->>SF: queueBuffer with GPU commands issued
  SF->>SF: composite all layers at next VSYNC
```

### MeasureSpec: how a parent talks to a child

A parent tells each child how much space it may use with a `MeasureSpec`: a single `Int` that packs a **mode** in the top two bits and a **size** in the lower 30 bits. This avoids allocating an object for every measure call.

| Mode | Constant value | Meaning for the child |
| --- | --- | --- |
| `EXACTLY` | `1 shl 30` | You will be exactly this size |
| `AT_MOST` | `2 shl 30` | Be as big as you want, up to this size |
| `UNSPECIFIED` | `0` | No constraint, tell me what you want (scrolling containers measuring content) |

The child's own `LayoutParams` (`match_parent`, `wrap_content` or a fixed dp size) combine with the parent's spec. `ViewGroup.getChildMeasureSpec()` implements the standard rules:

| Parent spec | Child is a fixed size | Child is `match_parent` | Child is `wrap_content` |
| --- | --- | --- | --- |
| `EXACTLY` size S | `EXACTLY` child size | `EXACTLY` S | `AT_MOST` S |
| `AT_MOST` size S | `EXACTLY` child size | `AT_MOST` S | `AT_MOST` S |
| `UNSPECIFIED` | `EXACTLY` child size | `UNSPECIFIED` | `UNSPECIFIED` |

(Padding of the parent and margins of the child are subtracted from S first.)

The table explains a classic surprise: a `match_parent` child inside a `wrap_content` parent receives `AT_MOST`, not `EXACTLY`. The parent does not yet know its own size, so "fill me" cannot be a precise number.

### The measure pass

`ViewRootImpl.performMeasure()` calls `measure(widthSpec, heightSpec)` on the `DecorView`. `View.measure()` is `final`. It:

1. Decides whether measuring is needed: if a layout was forced (`requestLayout` set `PFLAG_FORCE_LAYOUT`) or the specs changed in a way that could change the size.
2. Checks a per-view **measure cache** keyed by the spec pair. If the cache has a result for that pair, it reuses it. `requestLayout` clears the cache, and on older versions a forced layout ignores it completely.
3. Otherwise calls `onMeasure(widthSpec, heightSpec)`, which you override.
4. Verifies that `onMeasure` called `setMeasuredDimension()`, and throws `IllegalStateException` if it did not.

A `ViewGroup`'s `onMeasure` measures its children (usually with `measureChildWithMargins`), then computes its own size from theirs and calls `setMeasuredDimension`. The result is the **measured** size (`measuredWidth`), which is a request. The **actual** size (`width`) is only known after layout.

`resolveSizeAndState(desired, spec, childState)` is the helper that applies the spec to a desired size: return the spec size for `EXACTLY`, `min(desired, specSize)` for `AT_MOST` (and set `MEASURED_STATE_TOO_SMALL` if desired was larger), and `desired` for `UNSPECIFIED`.

### Double taxation

Some containers have to measure a child more than once to resolve their own size:

- `RelativeLayout` always runs two measure passes over its children, one sorted by horizontal dependencies and one by vertical dependencies.
- `LinearLayout` measures weighted children a second time to distribute leftover space, and measures again when it is `wrap_content` in the weight axis.
- `GridLayout` with weights and `TableLayout` with stretch or shrink columns behave similarly.

On its own, two passes is cheap. The problem is **nesting**: if a container that measures twice is inside another container that measures twice, the inner children are measured four times, then eight, and so on. A deep tree of weighted `LinearLayout`s inside a `RelativeLayout` inside a `RecyclerView` row is the textbook case. That is "double taxation", and it is the main reason flat hierarchies with `ConstraintLayout` (covered in the next topic) became the default for complex screens.

### The layout pass

`performLayout()` calls `layout(l, t, r, b)` on the root. `View.layout()`:

1. Calls `setFrame()` to store the new position relative to the parent. If the size changed, it calls `onSizeChanged(w, h, oldw, oldh)` and invalidates.
2. Calls `onLayout(changed, l, t, r, b)`. For a `View` this does nothing. For a `ViewGroup` it positions each child by calling `child.layout(...)` with coordinates computed from the measured sizes, gravity and margins.
3. Notifies `OnLayoutChangeListener`s.

After layout, `left`, `top`, `width` and `height` are valid. That is why reading `width` in `onCreate` returns 0 and why `doOnLayout {}` or `doOnPreDraw {}` is the correct way to wait for the first size.

If any view calls `requestLayout()` **during** the layout pass, `ViewRootImpl` collects the request and, after the current pass, runs a second layout for those views. Logcat then shows a warning of the form `requestLayout() improperly called by ... during layout: running second layout pass`. It works, but each occurrence costs a full extra pass on that frame and hints at a feedback loop.

### The draw pass and display lists

With hardware acceleration (on by default for apps targeting API 14 or higher), drawing is **recording**, not rasterising. Each `View` owns a `RenderNode`. When a view is dirty, `updateDisplayListIfDirty()` gives it a `RecordingCanvas`, and the view's `draw(canvas)` runs these steps in order:

1. Draw the background.
2. If needed, save layers for fading edges.
3. `onDraw(canvas)`: the view's own content.
4. `dispatchDraw(canvas)`: for a `ViewGroup`, draw each child. For a hardware-accelerated child this does not replay its commands. It inserts a reference to the child's `RenderNode`.
5. Draw fading edges and restore layers.
6. `onDrawForeground(canvas)`: scroll bars and the foreground drawable.
7. Draw the default focus highlight if needed.

The `Canvas` calls (`drawRect`, `drawText`, `drawBitmap`) only append operations to the display list. Nothing touches the GPU on the main thread.

```mermaid
flowchart LR
  P["Parent RenderNode"] -->|"drawRenderNode"| A["Child A RenderNode"]
  P -->|"drawRenderNode"| B["Child B RenderNode"]
  A --> A1["Ops: drawRect, drawText"]
  B --> B1["Ops: drawBitmap"]
  B --> BP["Properties: alpha, translationX, rotation"]
```

This structure gives the two biggest performance properties of the hardware pipeline:

- **Invalidating one view re-records only that view.** Its parent's display list still contains the same `drawRenderNode(child)` call, so the parent is not re-recorded.
- **Some property changes re-record nothing.** `alpha`, `translationX/Y/Z`, `scaleX/Y`, `rotation`, `elevation` and clip properties live on the `RenderNode`, not in its command list. Animating them with `ViewPropertyAnimator` or `ObjectAnimator` on those properties only updates the node, which is why they are the cheapest things to animate.

In a window without hardware acceleration, the whole dirty region is rasterised on the main thread through a software `Canvas`, and an invalidated view forces every view that intersects the dirty rectangle to redraw.

### RenderThread and the GPU

Since Android 5.0, each process with hardware-accelerated windows has a **RenderThread**. At the end of `performDraw()`, the main thread calls `ThreadedRenderer.draw()`, which:

1. Hands RenderThread the root `RenderNode` and blocks in **syncFrameState** while RenderThread copies property and display-list changes into its own copy of the tree and uploads new bitmaps as textures.
2. Unblocks the main thread, which can start working on the next message.

RenderThread then:

1. Dequeues a buffer from the window's buffer queue (on Android 12 and later through `BLASTBufferQueue`, where the app side owns the queue and submits buffers as SurfaceFlinger transactions).
2. Replays the display lists with Skia, over OpenGL ES or Vulkan depending on the device, issuing GPU commands.
3. Queues the buffer back with a fence, so SurfaceFlinger knows when the GPU has finished.

Because the main thread only records and syncs, RenderThread can also run certain animations on its own. `RenderNodeAnimator` drives the ripple effect and circular reveal entirely on RenderThread, which is why a ripple keeps animating while the main thread is briefly blocked.

### SurfaceFlinger, HWC and VSYNC

`SurfaceFlinger` is the system compositor. Each window, plus the status bar, navigation bar, wallpaper and any `SurfaceView`, is a separate **layer** with its own buffer queue. On each VSYNC, SurfaceFlinger latches the newest ready buffer of every layer and asks the **Hardware Composer (HWC)** how to combine them. HWC can often scan out several layers directly through display overlays; layers it cannot handle are composited by SurfaceFlinger with the GPU ("client composition").

VSYNC is the heartbeat of the system. The display emits it at the refresh rate, and software VSYNC signals are derived from it for apps (`Choreographer`) and for SurfaceFlinger, with configurable phase offsets so the app starts early enough for its frame to be ready when SurfaceFlinger composites.

### The frame budget

| Refresh rate | VSYNC period | What it means |
| --- | --- | --- |
| 60 Hz | 16.67 ms | The traditional budget |
| 90 Hz | 11.11 ms | Common on mid-range phones |
| 120 Hz | 8.33 ms | Most flagships |
| 144 Hz | 6.94 ms | Some gaming phones |

The budget is not "the main thread has 16 ms". Input handling, animation callbacks, measure, layout, recording, syncFrameState and RenderThread's GPU submission all have to fit before the deadline, and part of the main thread work overlaps with RenderThread of the previous frame. With buffering (usually triple buffering), the pipeline tolerates an occasional slow stage, but if the frame is not ready when SurfaceFlinger needs it, the display shows the previous frame again. The user sees a stutter: that is **jank**.

Many devices change refresh rate dynamically. On Android 15 and higher, RecyclerView 1.4.0 calls `View.setFrameContentVelocity()` while flinging, so the system can pick a high refresh rate during fast scroll and drop it when idle. `View.setRequestedFrameRate()` (API 35) lets a view vote for a rate. Do not hard-code 16 ms in jank logic; derive the budget from `Display.refreshRate` or use `FrameMetrics` (`DEADLINE`, API 31) and JankStats, which take the actual refresh rate into account.

### `requestLayout()` versus `invalidate()`

| Call | What it marks | What runs on the next frame | Typical cause |
| --- | --- | --- | --- |
| `invalidate()` | The view's display list as dirty | Draw only: re-record this view | Colour, text colour, progress drawn in `onDraw` |
| `requestLayout()` | `PFLAG_FORCE_LAYOUT` on the view and every ancestor | Measure and layout of the affected path, then draw of whatever changed | Text length, image size, visibility `GONE`, padding, `LayoutParams` |
| `forceLayout()` | Only this view's flag | Nothing by itself; it is measured next time its parent measures it | Rarely needed directly |
| Property setters (`translationX`, `alpha`) | The `RenderNode` property | No measure, no layout, no re-record | Animations |

`requestLayout()` travels up to the root because a child's size change can change its parent's size, and so on. Every ancestor is flagged and re-measured, but views whose specs did not change and are not flagged can skip `onMeasure` altogether. A frequent hidden cost is `TextView.setText()` on a `wrap_content` text view: it calls `requestLayout()` because the width may change. With a fixed width and a single line, `TextView` can avoid the relayout and only invalidate.

### Overdraw

Overdraw is drawing the same pixel more than once in a frame: a window background, then a root layout background, then a card background, then a list item background. Each layer costs GPU fill rate, which matters on low-end devices and high-resolution screens. **Debug GPU overdraw** in Developer options tints pixels by how many times they were drawn: no tint for once, blue for twice, green for three times, pink for four, red for five or more.

Typical fixes:

- Remove backgrounds that are always fully covered (set the window background in the theme and drop the identical root background, or set `android:windowBackground` to `@null` only if the content is opaque everywhere).
- Clip custom drawing with `canvas.clipRect` or `quickReject` when you draw overlapping cards.
- Avoid stacking semi-transparent layers, which also forbid some HWC optimisations.

Overdraw is a GPU cost. It rarely matters on a modern flagship, and fixing it is worthwhile only when profiling shows GPU-bound frames.

### Hardware layers and `setLayerType`

`View.setLayerType(LAYER_TYPE_HARDWARE, null)` renders the view into an off-screen texture once, then composites that texture each frame. While only layer properties change (alpha, translation, rotation, scale), the view does not have to be redrawn, which helps for complex views during an animation. The cost is GPU memory for the texture and a full redraw of the texture whenever the view's content changes. The recommended pattern is temporary: `ViewPropertyAnimator.withLayer()` enables the layer for the animation and removes it afterwards.

`LAYER_TYPE_SOFTWARE` renders through a software bitmap. It exists for the few `Canvas` and `Paint` features that were historically unsupported by the hardware pipeline on old API levels. Setting it to "fix" a rendering glitch is a red flag in review.

### Where Compose fits

Compose does not use `onMeasure`, `onLayout` and `onDraw` for its content. Its UI lives inside a single `AndroidComposeView` that runs Compose's own phases (composition, layout, drawing) during the same Choreographer frame. Each `LayoutNode` that needs its own layer is backed by a `RenderNode`, and the result is still synced to RenderThread and composited by SurfaceFlinger. So the frame budget, RenderThread, display lists and overdraw apply equally to Compose; only the main-thread phases differ. The Jetpack Compose section covers Compose's phases.

## Code examples

### A custom view that measures itself correctly

```kotlin
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.util.AttributeSet
import android.view.View
import kotlin.math.min

/**
 * A circular badge that prefers 48dp but respects whatever the parent allows.
 */
class BadgeView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    private val desiredSizePx = (48 * resources.displayMetrics.density).toInt()

    // Allocated once: onDraw runs on every frame the view is dirty.
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF3D5AFE.toInt() }

    var count: Int = 0
        set(value) {
            if (field == value) return
            field = value
            // Size does not depend on count, so a redraw is enough.
            invalidate()
        }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val desiredW = desiredSizePx + paddingLeft + paddingRight
        val desiredH = desiredSizePx + paddingTop + paddingBottom
        // Applies EXACTLY, AT_MOST and UNSPECIFIED rules and records TOO_SMALL state.
        val w = resolveSizeAndState(desiredW, widthMeasureSpec, 0)
        val h = resolveSizeAndState(desiredH, heightMeasureSpec, 0)
        setMeasuredDimension(w, h) // mandatory, or measure() throws
    }

    override fun onDraw(canvas: Canvas) {
        val contentW = width - paddingLeft - paddingRight
        val contentH = height - paddingTop - paddingBottom
        val radius = min(contentW, contentH) / 2f
        canvas.drawCircle(
            paddingLeft + contentW / 2f,
            paddingTop + contentH / 2f,
            radius,
            paint,
        )
    }
}
```

The setter calls `invalidate()`, not `requestLayout()`, because the size never depends on `count`. If it did (say the badge grew for three-digit counts), it would call `requestLayout()` as well, and `onMeasure` would read `count`.

### Decoding a MeasureSpec while debugging

```kotlin
import android.view.View.MeasureSpec

fun describeSpec(spec: Int): String {
    val mode = when (MeasureSpec.getMode(spec)) {
        MeasureSpec.EXACTLY -> "EXACTLY"
        MeasureSpec.AT_MOST -> "AT_MOST"
        else -> "UNSPECIFIED"
    }
    return "$mode ${MeasureSpec.getSize(spec)}px"
}

// Inside a custom ViewGroup's onMeasure while investigating a sizing bug:
// Log.d(TAG, "w=${describeSpec(widthMeasureSpec)} h=${describeSpec(heightMeasureSpec)}")
```

Logging the specs a view receives is the fastest way to answer "why is my view 0 pixels high?". The usual finding is an `UNSPECIFIED` height inside a scrolling parent combined with a view that returns 0 for `UNSPECIFIED`.

### Waiting for size without leaking a listener

```kotlin
import android.view.View
import androidx.core.view.doOnLayout
import androidx.core.view.doOnPreDraw

fun View.centreTooltipWhenSized(tooltip: View) {
    // Runs immediately if already laid out and not pending layout,
    // otherwise once after the next layout. Removes its own listener.
    doOnLayout { anchor ->
        // measuredWidth, not width: a later sibling is measured but not laid out yet.
        tooltip.translationX = anchor.x + anchor.width / 2f - tooltip.measuredWidth / 2f
    }
}

fun View.startEnterTransitionWhenReady(start: () -> Unit) {
    // doOnPreDraw fires after layout, right before the first draw, so
    // a shared element transition can start with correct bounds.
    doOnPreDraw { start() }
}
```

`doOnLayout` and `doOnPreDraw` from `androidx.core:core-ktx` wrap `OnLayoutChangeListener` and `ViewTreeObserver.OnPreDrawListener` and remove themselves after one call. Hand-written `ViewTreeObserver` listeners are a common leak when the removal is forgotten.

### Measuring frame time with FrameMetrics and JankStats

```kotlin
import android.app.Activity
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.view.FrameMetrics
import android.view.Window
import androidx.metrics.performance.JankStats

class FrameMonitor(private val activity: Activity) {

    private val thread = HandlerThread("frame-metrics").apply { start() }
    private val handler = Handler(thread.looper)

    // Platform API: per-frame breakdown, delivered on a background handler.
    private val listener = Window.OnFrameMetricsAvailableListener { _, metrics, dropped ->
        val totalMs = metrics.getMetric(FrameMetrics.TOTAL_DURATION) / 1_000_000.0
        val layoutMs = metrics.getMetric(FrameMetrics.LAYOUT_MEASURE_DURATION) / 1_000_000.0
        val drawMs = metrics.getMetric(FrameMetrics.DRAW_DURATION) / 1_000_000.0
        if (totalMs > 32) {
            Log.w("Frames", "slow frame total=$totalMs measure+layout=$layoutMs draw=$drawMs dropped=$dropped")
        }
    }

    private var jankStats: JankStats? = null

    fun start() {
        activity.window.addOnFrameMetricsAvailableListener(listener, handler)
        // Jetpack JankStats: by default a frame is jank when it takes more than twice the
        // expected duration for the current refresh rate (jankHeuristicMultiplier = 2).
        jankStats = JankStats.createAndTrack(activity.window) { frame ->
            if (frame.isJank) {
                Log.w("Jank", "jank ${frame.frameDurationUiNanos / 1_000_000} ms states=${frame.states}")
            }
        }
    }

    fun stop() {
        activity.window.removeOnFrameMetricsAvailableListener(listener)
        jankStats?.isTrackingEnabled = false
        thread.quitSafely()
    }
}
```

`FrameMetrics` splits a frame into input handling, animation, measure and layout, draw (recording), sync and GPU command issue, which tells you which stage to optimise. The 32 ms threshold above is only an example. JankStats is the production-friendly option and lets you attach UI state (such as "scrolling feed") to frames. Deeper tracing with Perfetto belongs to the Performance section.

### Animating properties that skip re-recording

```kotlin
import android.view.View

fun View.slideOutAndFade(onEnd: () -> Unit) {
    animate()
        .translationX(width.toFloat())
        .alpha(0f)
        .setDuration(200)
        // Hardware layer only for the duration of the animation, then removed.
        .withLayer()
        .withEndAction(onEnd)
        .start()
}

// Anti-pattern for comparison: changing layout params every frame
// forces measure + layout of the whole parent chain on every frame.
// ValueAnimator.ofInt(0, 300).apply {
//     addUpdateListener { view.updateLayoutParams { width = it.animatedValue as Int } }
// }.start()
```

`translationX` and `alpha` are `RenderNode` properties, so each frame of this animation updates node properties without measure, layout or re-recording. Animating `LayoutParams.width` instead triggers `requestLayout()` sixty to one hundred and twenty times per second.

### A custom ViewGroup with explicit measure and layout

```kotlin
import android.content.Context
import android.util.AttributeSet
import android.view.View
import android.view.ViewGroup
import kotlin.math.max

/**
 * Lays children out left to right and wraps to a new row when the line is full.
 * Each child is measured exactly once per pass: no double taxation.
 */
class FlowRowLayout @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : ViewGroup(context, attrs) {

    var spacingPx: Int = 0
        set(value) { field = value; requestLayout() }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val maxWidth = MeasureSpec.getSize(widthMeasureSpec) - paddingLeft - paddingRight
        val widthMode = MeasureSpec.getMode(widthMeasureSpec)
        var lineWidth = 0
        var lineHeight = 0
        var usedHeight = 0
        var widestLine = 0

        for (i in 0 until childCount) {
            val child = getChildAt(i)
            if (child.visibility == View.GONE) continue
            // Children may be any width up to the available width.
            measureChild(child, widthMeasureSpec, heightMeasureSpec)
            val cw = child.measuredWidth
            val ch = child.measuredHeight
            val wraps = widthMode != MeasureSpec.UNSPECIFIED &&
                lineWidth > 0 && lineWidth + spacingPx + cw > maxWidth
            if (wraps) {
                widestLine = max(widestLine, lineWidth)
                usedHeight += lineHeight + spacingPx
                lineWidth = cw
                lineHeight = ch
            } else {
                lineWidth += if (lineWidth == 0) cw else spacingPx + cw
                lineHeight = max(lineHeight, ch)
            }
        }
        widestLine = max(widestLine, lineWidth)
        usedHeight += lineHeight

        setMeasuredDimension(
            resolveSize(widestLine + paddingLeft + paddingRight, widthMeasureSpec),
            resolveSize(usedHeight + paddingTop + paddingBottom, heightMeasureSpec),
        )
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val maxRight = r - l - paddingRight
        var x = paddingLeft
        var y = paddingTop
        var lineHeight = 0
        for (i in 0 until childCount) {
            val child = getChildAt(i)
            if (child.visibility == View.GONE) continue
            val cw = child.measuredWidth
            val ch = child.measuredHeight
            if (x > paddingLeft && x + cw > maxRight) {
                x = paddingLeft
                y += lineHeight + spacingPx
                lineHeight = 0
            }
            // layout() uses coordinates relative to this ViewGroup.
            child.layout(x, y, x + cw, y + ch)
            x += cw + spacingPx
            lineHeight = max(lineHeight, ch)
        }
    }
}
```

The measure and layout logic must agree on line breaks, which is why production versions compute the lines once in `onMeasure`, store them, and reuse them in `onLayout`. This class ignores margins for brevity; a full version overrides `generateLayoutParams` to return `MarginLayoutParams` and uses `measureChildWithMargins`. Custom views and ViewGroups are covered in depth in the next topic.

## Pitfalls and interview traps

> [!TRAP]
> **"`invalidate()` redraws the whole screen."** With hardware acceleration it re-records only that view's display list. The parent still references the same child `RenderNode`, so it is not re-recorded. RenderThread then replays the tree, which is cheap compared with recording.

> [!TRAP]
> **"`requestLayout()` only affects the view you call it on."** It flags the view and every ancestor up to `ViewRootImpl`, because a size change can propagate upwards. Calling it in a hot path, such as on every scroll event or every animation frame, means a measure and layout of the whole parent chain per frame.

> [!TRAP]
> **"`match_parent` always gives the child an exact size."** Inside a `wrap_content` parent the child receives `AT_MOST`, and inside a scrolling container's scroll axis it receives `UNSPECIFIED`. Custom views that only handle `EXACTLY` break in exactly those places.

> [!TRAP]
> **"`measuredWidth` and `width` are the same."** `measuredWidth` is what the view asked for during measure. `width` is `right - left` after the parent laid it out. A parent may lay a child out at a different size than it measured, for example when a `LinearLayout` stretches children or a custom layout ignores the measurement.

> [!WARNING]
> Allocating in `onDraw` (new `Paint`, `Path`, `RectF`, string formatting) creates garbage every time the view is redrawn. For a view that redraws every frame (a custom animation, a chart being dragged) that is 60 to 120 rounds of allocation per second, which feeds the garbage collector and causes stutter. Lint flags `DrawAllocation`; keep it enabled as an error.

> [!WARNING]
> Calling `requestLayout()` from inside `onLayout`, directly or by changing a child's text or `LayoutParams` there, causes a second layout pass in every frame where it happens and the "improperly called during layout" warning. In the worst case two views toggle each other forever and the screen re-lays out continuously.

> [!TRAP]
> **"Setting `LAYER_TYPE_HARDWARE` makes any view faster."** A hardware layer helps only while the content is static and only layer properties change. If the content changes every frame, the view is drawn into the texture and then the texture is drawn: more work and extra GPU memory. Use it temporarily with `withLayer()`.

> [!TRAP]
> **"RenderThread means rendering never blocks the main thread."** The main thread still blocks in `syncFrameState` while RenderThread copies the frame, and large bitmap uploads happen during that sync. Uploading a huge new bitmap can make that step take several milliseconds on the main thread.

## Interview questions

### Q1. Walk me through how a View gets on screen, from `setContentView` to pixels.

`setContentView` inflates the layout into the window's `DecorView`. When the Activity resumes, `WindowManager.addView` creates a `ViewRootImpl` for the `DecorView`, which calls `requestLayout()` and registers the window with `WindowManagerService`, so `scheduleTraversals()` posts a sync barrier and asks `Choreographer` for the next VSYNC.

On VSYNC, Choreographer runs the traversal callback and `ViewRootImpl.performTraversals()` runs three passes on the main thread: measure (`onMeasure` top down with `MeasureSpec`s), layout (`onLayout` positions children) and draw. With hardware acceleration, draw records each dirty view's commands into its `RenderNode` display list. The main thread then syncs the tree to RenderThread, which replays the display lists with Skia on the GPU into a buffer and queues it. On the next VSYNC SurfaceFlinger latches the buffer and composites it with the other layers, using the Hardware Composer where it can, and the display scans it out.

> [!SENIOR]
> A senior answer names where each part runs (main thread, RenderThread, SurfaceFlinger process), points out that only the first part is app code, and connects it to diagnosis: in a Perfetto trace you find `Choreographer#doFrame` on the main thread, `DrawFrame` on RenderThread and the layer's buffer in SurfaceFlinger, and you check which one missed the deadline.

### Q2. What is a MeasureSpec, and what are its modes?

A `MeasureSpec` is a 32-bit `Int` a parent passes to a child's `measure()` to describe the space available. The top two bits hold the mode and the low 30 bits the size, so no object is allocated per measure call. `EXACTLY` means the child must be that size (a fixed dimension or `match_parent` in an exactly sized parent). `AT_MOST` means "up to this size" (typically `wrap_content`). `UNSPECIFIED` means no limit, used by scrolling containers measuring along the scroll axis and by parents asking "how big would you like to be?". The child combines the spec with its desired size, usually through `resolveSizeAndState`, and must call `setMeasuredDimension`.

### Q3. How does `getChildMeasureSpec` combine the parent's spec with the child's LayoutParams?

It subtracts padding and margins, then applies a fixed table. A child with a fixed size always gets `EXACTLY` that size, whatever the parent's mode. A `match_parent` child gets the parent's mode with the remaining size, so `EXACTLY` stays `EXACTLY`, `AT_MOST` stays `AT_MOST`, and `UNSPECIFIED` stays `UNSPECIFIED`. A `wrap_content` child gets `AT_MOST` the remaining size, unless the parent is `UNSPECIFIED`, in which case it gets `UNSPECIFIED`. The surprising cases are `match_parent` inside `wrap_content` (only `AT_MOST`) and anything inside a `ScrollView`'s height (`UNSPECIFIED`). Custom views have to handle all three modes because of this table.

### Q4. What is the difference between `requestLayout()` and `invalidate()`?

`invalidate()` says "my appearance changed, my size did not". It marks the view's display list dirty and schedules a traversal, and on the next frame only that view is re-recorded. `requestLayout()` says "my size or position may have changed". It sets the force-layout flag on the view and every ancestor and schedules a traversal, so the next frame re-measures and re-lays out that path, then redraws whatever changed. If you change something that affects both (for example the text of a `wrap_content` label), you need layout and draw; built-in setters like `TextView.setText` already call the right ones. In a custom view, the rule is: call `invalidate()` from setters that only affect `onDraw`, and `requestLayout()` (plus `invalidate()` if the drawing also changes) from setters that affect `onMeasure`.

### Q5. Why are there separate measure and layout passes?

Because size and position are decided by different parties. In measure, each view states what size it wants within the parent's constraints; a parent cannot position children until it knows their sizes and, through them, its own size. In layout, parents, which now know their final size, place each child. Splitting the passes lets a parent measure a child several times with different specs (for example to find the widest child, or to distribute weight) before committing to positions once. The cost of that flexibility is double taxation when parents measure children repeatedly in nested hierarchies.

### Q6. What is double taxation, and how do you avoid it?

Double taxation is when a container must measure its children more than once to settle its own size, and nesting multiplies the cost. `RelativeLayout` always measures twice, a weighted `LinearLayout` measures weighted children again, and `GridLayout` or `TableLayout` with stretching may too. Nest two such containers and the inner children are measured four times; three levels, eight times. You avoid it by flattening the hierarchy (one `ConstraintLayout` instead of nested `LinearLayout`s and `RelativeLayout`s), giving weighted children `0dp` in the weight axis so the first measurement is skipped where possible, avoiding `wrap_content` in the weight axis, and using fixed sizes for list rows. You verify with Layout Inspector, systrace or Perfetto sections for `measure`, and by counting `onMeasure` calls in a debug build.

### Q7. What does Choreographer do in the rendering pipeline?

Choreographer aligns app work with the display's VSYNC. `ViewRootImpl` registers a traversal callback with it when something becomes dirty. When the VSYNC signal arrives, Choreographer's `doFrame` runs callback queues in a fixed order: input, animation (property animators, `postFrameCallback`, Compose's frame clock), insets animation, traversal (measure, layout, draw) and commit. Because all of these run in one frame on the main thread, an animator that updates a property and the traversal that draws it happen in the same frame. Choreographer also reports late frames: the "Skipped N frames" log line comes from it when `doFrame` starts more than a threshold of frames late.

### Q8. What is RenderThread and why was it introduced?

RenderThread is a per-process thread, added in Android 5.0, that owns the GPU context and executes display lists. Before it, the main thread both recorded and executed GPU drawing, so every frame's GPU submission competed with app code. Now the main thread records `RenderNode` display lists and syncs them to RenderThread in `syncFrameState`, then returns to its message queue. RenderThread replays the lists through Skia over OpenGL ES or Vulkan, manages textures and queues the buffer to SurfaceFlinger. It also runs `RenderNodeAnimator`s, which is why ripples and circular reveals stay smooth when the main thread briefly hitches. The main thread still blocks during sync, so huge bitmap uploads or enormous display lists still cost main-thread time.

### Q9. What is a display list, and why does it make hardware rendering efficient?

A display list is the recorded sequence of drawing operations for one view, stored in its `RenderNode`, together with node properties such as alpha, translation, rotation, scale, elevation and clipping. It is efficient for three reasons. First, recording is cheap and replay happens on RenderThread. Second, invalidating one view re-records only that view; parents contain a reference to the child node, not a copy of its commands. Third, changing node properties does not require re-recording at all, so property animations cost almost nothing on the main thread. That is the mechanism behind "animate `translationX` and `alpha`, not layout params".

### Q10. What happens when a frame misses its deadline?

SurfaceFlinger composites at each VSYNC using the newest buffer that is ready for each layer. If the app's buffer for this frame is not queued (or the GPU fence has not signalled) by then, SurfaceFlinger uses the previous buffer, so the same image stays on screen for two refresh periods. That repeated frame is what users perceive as stutter. Buffering hides isolated slow stages: with triple buffering, the app can be one frame ahead, so a single slow frame might not show. Sustained slowness, or one very long frame, cannot be hidden. Frame time tools (JankStats, `FrameMetrics`, Perfetto's FrameTimeline, Macrobenchmark's `FrameTimingMetric`) report missed deadlines relative to the actual refresh rate.

### Q11. What is SurfaceFlinger, and what does the Hardware Composer do?

SurfaceFlinger is the system process that composites all visible layers into the final image. Each window, the system bars, wallpaper and every `SurfaceView` has its own layer and buffer queue. On VSYNC, SurfaceFlinger latches the latest ready buffers and asks the Hardware Composer HAL how to combine them. HWC uses display hardware overlays to scan out layers directly without the GPU where possible, which saves power and bandwidth. Layers it cannot handle are composited by SurfaceFlinger with the GPU. For app developers this explains why `SurfaceView` is efficient for video and camera (it is its own layer that HWC can overlay), and why stacks of transparent full-screen windows are costly.

### Q12. What is overdraw and how do you find and fix it?

Overdraw is the GPU drawing the same pixel several times in one frame, typically because of stacked opaque backgrounds. You find it with Developer options, Debug GPU overdraw, which tints pixels blue, green, pink and red for two, three, four and five or more draws. Common fixes are removing backgrounds that are always covered (keep the window background from the theme and drop identical layout backgrounds), not giving list rows and their parents the same background colour, clipping custom drawing with `clipRect` or `quickReject`, and flattening nested cards. Overdraw is fill-rate cost on the GPU, so it matters mainly on low-end devices and high resolutions; I fix it when profiling shows GPU-bound frames, not as a ritual.

### Q13. When should you use `setLayerType(LAYER_TYPE_HARDWARE)`?

When a complex view is animated using only layer properties (alpha, translation, scale, rotation) and its content does not change during the animation. The view is rendered into an off-screen texture once, and each frame only composites that texture, so the view's display list is not replayed. The best practice is temporary use: `view.animate().alpha(0f).withLayer()`, which adds the layer for the animation and removes it after. Keeping a hardware layer permanently costs GPU memory, and if the content changes, the view is redrawn into the layer and then the layer is drawn, which is more work than without it. `LAYER_TYPE_SOFTWARE` is a fallback for rare unsupported drawing operations and usually signals a problem.

### Q14. Your list scrolls smoothly on a 60 Hz phone but janks on a 120 Hz phone. Why, and how do you approach it?

At 120 Hz the budget halves to about 8.3 ms. A row bind that takes 10 ms fits poorly at 60 Hz with buffering but misses almost every deadline at 120 Hz. I would capture a Perfetto trace or use Macrobenchmark with `FrameTimingMetric` on the 120 Hz device and look at `Choreographer#doFrame` and RecyclerView's `RV onBindViewHolder`, `RV onCreateViewHolder` and `RV Prefetch` sections. Typical findings are inflation of complex rows during scroll, nested weighted layouts in each row, text layout of long strings, image decoding on the main thread and allocation in `onDraw`. Fixes are flattening row layouts, precomputing text with `PrecomputedTextCompat`, moving decode to an image loader, enlarging prefetch, and making sure work is not hard-coded against a 16 ms assumption.

> [!SENIOR]
> Mention adaptive refresh rate: RecyclerView 1.4.0 reports fling velocity with `setFrameContentVelocity`, so the system can raise the rate during fast scroll and lower it when idle. That means the same code path faces different budgets within one session, which is why frame metrics should always be measured against the current refresh rate, never against a constant.

### Q15. Why does reading `view.width` in `onCreate` return 0, and what is the right fix?

Because no traversal has happened yet. `onCreate` runs before the window is attached and before the first VSYNC-driven traversal, so measure and layout have not run and `width` is 0. The right fix is to run the code after layout: `view.doOnLayout { }` (runs immediately if already laid out, otherwise once after the next layout) or `doOnPreDraw { }` when you need to act just before the first frame, such as postponed shared element transitions. `view.post { }` usually works because the posted runnable runs after the first traversal, but it relies on ordering rather than stating intent. Adding a `ViewTreeObserver.OnGlobalLayoutListener` works too, but you must remove it or it runs after every layout and can leak.

### Q16. Why should you avoid allocating objects in `onDraw`?

`onDraw` runs whenever the view is re-recorded, which can be on every frame when its content animates or follows a finger. (Plain list scrolling only moves the rows' `RenderNode`s, it does not call their `onDraw` again.) Allocating `Paint`, `Path`, `RectF`, `LinearGradient` or formatted strings there creates short-lived garbage at frame rate. ART's garbage collector is concurrent and efficient, but allocation still costs time on the main thread, and sustained churn triggers collections that compete for CPU at the worst moment. The fix is to allocate in the constructor or `onSizeChanged` (for size-dependent objects like shaders and paths) and reuse them. Lint's `DrawAllocation` check finds the obvious cases. The same principle applies to `onMeasure` and `onLayout`, which can run many times per frame in nested hierarchies.

### Q17. How do property animations avoid measure and layout?

Properties like `translationX`, `alpha`, `scaleX` and `rotation` are stored on the view's `RenderNode` rather than affecting its bounds or its display list content. Setting them calls an internal invalidation that only updates the node's properties and marks the frame dirty, so there is no `requestLayout()`, no measure, no layout and no re-recording of the view. The new values are synced to RenderThread, which applies the transform when replaying. That is why moving a view with `translationX` is cheap while moving it with margins or `LayoutParams` triggers a full layout of the parent chain every frame. The trade-off is that translation does not affect siblings: layout still thinks the view is in its original place, which matters for touch targets of neighbours and for accessibility bounds.

### Q18. How does Compose relate to this pipeline?

Compose replaces the View system's main-thread phases, not the rest of the pipeline. A Compose hierarchy lives inside one `AndroidComposeView`. On each frame driven by Choreographer, Compose runs composition, then its own single-pass layout with constraints, then drawing into `RenderNode`-backed layers. From there the path is identical: sync to RenderThread, GPU replay, buffer to SurfaceFlinger, composition at VSYNC. So the frame budget, overdraw, RenderThread costs and tools like Perfetto apply to both. Compose avoids double taxation by forbidding measuring a child twice in one pass (intrinsics are the controlled exception) and avoids many invalidations by reading state in the layout or draw phase. In an interop screen, both systems share the same frame.

> [!SENIOR]
> The point to make in a lead-level interview is that "Views versus Compose performance" is mostly a question about main-thread work per frame. Both end in the same renderer and compositor, so GPU-side problems (overdraw, huge bitmaps, too many layers) follow a screen through a migration unchanged.

## Problem solving

### Problem 1: The text view that keeps relayouting

A stock ticker screen has a `wrap_content` `TextView` inside a `LinearLayout` row inside a `RecyclerView`. A coroutine updates the price text every 100 ms. Profiling shows `measure` and `layout` running on every update for the whole list. Explain why and fix it.

#### Solution

`TextView.setText()` on a `wrap_content` view calls `requestLayout()`, because the new text may change its width. That flags the text view, the row, the `RecyclerView` and every ancestor up to `ViewRootImpl`, so every update re-measures the row and re-runs `RecyclerView` layout. Requests made in the same frame are merged, but ten visible tickers that update at different moments can force a layout pass in almost every frame, and if the row uses weights its children are measured twice each time.

Fixes, in order of impact:

```xml
<!-- Give the price a stable width so its size cannot change. -->
<TextView
    android:id="@+id/price"
    android:layout_width="96dp"
    android:layout_height="wrap_content"
    android:maxLines="1"
    android:gravity="end"
    android:fontFeatureSettings="tnum" />
```

```kotlin
// Only touch the view when the visible text actually changes.
fun TextView.setTextIfChanged(value: CharSequence) {
    if (text.toString() != value.toString()) text = value
}

// In the adapter, use a payload so only the price is rebound, not the whole row.
override fun onBindViewHolder(holder: TickerHolder, position: Int, payloads: MutableList<Any>) {
    if (payloads.contains(PRICE_CHANGED)) {
        holder.price.setTextIfChanged(getItem(position).formattedPrice)
    } else {
        super.onBindViewHolder(holder, position, payloads)
    }
}
```

With a fixed width and a single line, `TextView` can recognise that its layout size will not change and avoid `requestLayout()`, invalidating only itself. Tabular figures (`tnum`) keep digits the same width so the text does not jump. The payload avoids rebinding images and other fields. The result is one rebound text view per update. With `setHasFixedSize(true)`, RecyclerView also handles the change notification itself instead of requesting a layout from its ancestors. The trade-off is a fixed width that must fit the longest expected price, which is acceptable for numeric columns and should be checked with the largest font scale.

### Problem 2: Diagnose a slow frame from FrameMetrics

A teammate shares these averages for slow frames on a feed screen on a 60 Hz device: input 0.3 ms, animation 0.5 ms, measure and layout 11 ms, draw 2 ms, sync 1 ms, command issue 3 ms. What do you look at first and what changes would you propose?

#### Solution

Measure and layout dominate at 11 ms of a 16.7 ms budget, so the problem is on the main thread in the measure and layout pass, not GPU-bound. Draw (recording) and sync are small, so overdraw and bitmap upload are not the main issue.

Steps:

1. **Find out what is being laid out.** Record a Perfetto trace and look for repeated `measure` slices under `Choreographer#doFrame`, and RecyclerView's `RV OnLayout` and `RV onBindViewHolder` sections. Check whether layout runs on every frame of the scroll (a sign of `requestLayout()` storms) or only when new rows appear.
2. **Look for double taxation in rows.** Open the row in Layout Inspector. Nested weighted `LinearLayout`s or `RelativeLayout`s inside a list row are the usual cause. Flatten into one `ConstraintLayout` or a simple custom layout.
3. **Look for layout triggered during scroll.** Views that change text, visibility or `LayoutParams` in scroll listeners, `wrap_content` image views whose size changes when an image loads (give them fixed or ratio-based dimensions), and `notifyDataSetChanged()` calls that rebind and relayout everything.
4. **Check `setHasFixedSize(true)`.** If the `RecyclerView`'s own size does not depend on its contents, setting it stops item change notifications from requesting a layout of the RecyclerView's parents.

A change set that commonly works: flatten rows, fix image dimensions with `layout_constraintDimensionRatio`, replace `notifyDataSetChanged()` with `ListAdapter` diffs, and set fixed size. Then re-measure with the same tool to confirm the measure and layout time dropped, since a single number like 11 ms is only an average and can hide a few very slow frames.

### Problem 3: Count the measure calls

A screen has a `RelativeLayout` root containing a horizontal `LinearLayout` with two weighted children (`layout_width="0dp"`, weights 1 and 1, in an exactly sized `LinearLayout`), and each child is a vertical `LinearLayout` with `wrap_content` height containing a `TextView`. Roughly how many times is each `TextView` measured in one traversal, and how would you reduce it?

#### Solution

Work from the outside in:

- `RelativeLayout` measures each direct child twice (horizontal and vertical dependency passes), so the horizontal `LinearLayout` is measured 2 times.
- On each of those measurements, the horizontal `LinearLayout` measures its weighted children. Because they have `0dp` and the `LinearLayout` is `EXACTLY` sized, it can skip them in the first pass and measure them once in the weight pass. So each vertical `LinearLayout` is measured about 1 time per parent measurement, 2 in total.
- Each vertical `LinearLayout` with no weights measures its `TextView` once per measurement.

So each `TextView` is measured about 2 times. If the weighted children had `wrap_content` widths, or the horizontal `LinearLayout` were `wrap_content`, the weighted children would be measured twice per pass, giving about 4. Add another `RelativeLayout` level and it doubles again.

The fix is to flatten: a single `ConstraintLayout` with the two `TextView`s in a horizontal chain with equal weights, or with a `Guideline` at 50%. Each `TextView` is then measured by one parent. `ConstraintLayout` can still measure a child more than once in some configurations (for example `wrap_content` with `constrainedWidth`), but with direct constraints and fixed or `0dp` dimensions it typically measures each child once. The exact counts vary between framework versions, so the senior move is to state the rule (nesting multiplies passes) and confirm with a counter in a debug build rather than quote a number.

## Recap

- A window's view tree hangs off `ViewRootImpl`, which schedules traversals through Choreographer and runs measure, layout and draw on the main thread.
- `MeasureSpec` packs mode (`EXACTLY`, `AT_MOST`, `UNSPECIFIED`) and size into an `Int`; `getChildMeasureSpec` combines it with `LayoutParams`, and custom views must handle all three modes and call `setMeasuredDimension`.
- Containers that measure twice (`RelativeLayout`, weighted `LinearLayout`) multiply cost when nested: double taxation. Flatten hierarchies.
- `invalidate()` re-records one display list; `requestLayout()` flags the whole ancestor chain for measure and layout. Property setters like `translationX` and `alpha` touch only the `RenderNode`.
- With hardware acceleration, draw records `RenderNode` display lists; RenderThread replays them on the GPU after a blocking `syncFrameState`.
- SurfaceFlinger composites every layer at VSYNC with the Hardware Composer; a buffer that is not ready repeats the previous frame, which is jank.
- Budgets: 16.67 ms at 60 Hz, 11.11 ms at 90 Hz, 8.33 ms at 120 Hz, shared with input, animation, layout and recording. Measure against the real deadline with JankStats or `FrameMetrics`.
- Use hardware layers temporarily (`withLayer()`), avoid allocations in `onDraw`, and fix overdraw only when GPU time is the bottleneck.
- Compose replaces the main-thread phases but shares RenderNodes, RenderThread and SurfaceFlinger, so the bottom half of this pipeline applies to both toolkits.
