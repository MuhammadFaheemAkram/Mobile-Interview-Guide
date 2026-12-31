---
title: View Animations, Transitions & Window Insets
summary: Legacy view animations versus property animators, ValueAnimator, ObjectAnimator, ViewPropertyAnimator, interpolators and springs, MotionLayout, the transitions framework, window insets and edge-to-edge with IME handling, and how themes, styles and dark theme resolve in Views.
level: advanced
tags: [android, kotlin, views, animation, valueanimator, motionlayout, transitions, window-insets, edge-to-edge, ime, themes, dark-theme]
checked: 2026-12-23
---

## Overview

This topic covers three things that every View-based screen touches and that interviews still probe in 2026:

1. **Animation.** Android has two animation systems for Views. The old `android.view.animation` package (tween animations) only changes how a view is **drawn**. The property animation system (`Animator`, `ValueAnimator`, `ObjectAnimator`, `ViewPropertyAnimator`), added in API 11, changes real **properties** over time. On top of those sit springs (`androidx.dynamicanimation`), the transitions framework, `MotionLayout` and predictive back animations.
2. **Window insets and edge-to-edge.** Since apps targeting Android 15 (API 35) draw edge-to-edge by default, and since Android 16 (API 36) removed the opt-out for apps that target it, every screen must handle status bar, navigation bar, display cutout and keyboard insets itself. Google Play requires new apps and updates to target API 36, so this is no longer optional work.
3. **Themes, styles and dark theme.** How a View resolves an attribute such as `colorPrimary`, why `?attr/` beats `@color/`, and what happens when the user switches to dark theme.

Interviewers use this topic to separate engineers who know the APIs from those who know what runs on which thread, what changes on screen versus in layout, and why a keyboard covers a text field on one device but not another.

Views are in maintenance mode since Google I/O 2026 and Compose has its own animation and insets APIs (the Compose section covers them), but View screens with these exact problems still ship in most large apps.

## How it works under the hood

### Two animation systems

| | View animation (`android.view.animation`) | Property animation (`android.animation`) |
| --- | --- | --- |
| Since | API 1 | API 11 |
| What changes | A `Transformation` matrix and alpha applied while drawing | Real properties such as `translationX`, `alpha`, or any setter |
| Hit area after a move | Stays where the view was laid out | Moves with the view (for transform properties) |
| What it can animate | Translate, scale, rotate, alpha only, on Views only | Any property of any object, any type with a `TypeEvaluator` |
| Typical use today | Legacy code, window and activity XML animations | Everything new |

The old system works inside `View.draw()`: the parent asks the running `Animation` for a `Transformation` at the current frame time and applies it to the canvas before drawing the child. The view's `left`, `top`, `translationX` and the rest never change. After a `TranslateAnimation` moves a button 200 px to the right, the button still receives touches at its old position, and when the animation ends it jumps back unless `fillAfter` is set, which still only affects drawing.

That single fact is the most common interview question on this topic.

### How a ValueAnimator runs

```mermaid
sequenceDiagram
  participant C as Choreographer
  participant AH as AnimationHandler
  participant VA as ValueAnimator
  participant V as View
  C->>AH: doFrame, CALLBACK_ANIMATION
  AH->>VA: doAnimationFrame frameTime
  VA->>VA: fraction from elapsed and duration
  VA->>VA: interpolator maps fraction
  VA->>VA: evaluator computes value
  VA->>V: update listener sets translationX
  V->>V: invalidate, RenderNode property changes
  C->>C: CALLBACK_TRAVERSAL then draw
```

- `ValueAnimator` is a timing engine. On `start()` it registers with a per-thread `AnimationHandler`, which posts a frame callback to `Choreographer`. Every VSYNC, the handler calls `doAnimationFrame` on each running animator **in the animation phase**, before layout and draw of the same frame. That is why property changes made in an update listener appear in the same frame.
- Each frame: elapsed time divided by duration gives the **linear fraction**, the `TimeInterpolator` maps it to an **interpolated fraction** (easing), and the `TypeEvaluator` turns that into a value of the right type (`FloatEvaluator`, `IntEvaluator`, `ArgbEvaluator` for colours, or your own).
- `ObjectAnimator` extends `ValueAnimator` and writes the value to a target. With a `Property` object such as `View.TRANSLATION_X` it calls the setter directly. With a string name it finds `setFoo` by reflection, which is slower and breaks under R8 if the method is renamed or removed. The default Android rules keep setters on `View` subclasses, not on other target classes.
- Because animators run on the thread that started them, which must have a `Looper`, they all run on the main thread in practice. A busy main thread means a stuttering animation.

Defaults worth knowing: a `ValueAnimator` lasts 300 ms and uses `AccelerateDecelerateInterpolator` unless you set otherwise. All animator durations are multiplied by the "Animator duration scale" developer setting; when it is 0, animators jump to their end value. `ValueAnimator.areAnimatorsEnabled()` (API 26+) tells you whether that happened, which matters for code that waits for `onAnimationEnd` to continue a flow.

### ViewPropertyAnimator and RenderNode properties

`view.animate().translationY(0f).alpha(1f)` returns a `ViewPropertyAnimator`. It batches all property changes into a single `ValueAnimator` and, instead of calling setters that invalidate the view, writes directly to the view's **RenderNode** properties (`translationX/Y/Z`, `scaleX/Y`, `rotation`, `alpha`). Changing a RenderNode property does not re-record the view's display list: RenderThread re-composites the existing one with a new transform. That makes transform and alpha animations cheap even for complex views.

Layout properties are different. Animating `width`, `height`, margins or `layoutParams` calls `requestLayout()` every frame: measure, layout and display list re-recording for the view and often its parents. A height animation on a list row can cost more than everything else on screen.

| Animated thing | Cost per frame |
| --- | --- |
| `translation*`, `scale*`, `rotation*`, `alpha`, `elevation` | RenderNode property only, no re-record |
| Custom drawing state (`invalidate()` in `onDraw` driven state) | Re-record this view's display list |
| Size, margins, padding, `layoutParams` | Full measure and layout of the subtree, plus re-record |

> [!TIP]
> Animating `alpha` on a view with overlapping children forces an offscreen buffer so the children fade as one. If the content does not overlap (a single `ImageView`, a plain background), override `hasOverlappingRendering()` to return `false`. For a complex subtree, `animate().withLayer()` puts the view in a hardware layer for the duration, so each frame is one textured quad.

### Animations that run on RenderThread

A few animations do not need the main thread at all once started: `ViewAnimationUtils.createCircularReveal`, ripples (`RippleDrawable`), and `AnimatedVectorDrawable` on recent API levels run as RenderThread animators. They keep running smoothly even if the main thread stalls for a frame. Everything driven by `ValueAnimator` or `ViewPropertyAnimator` is computed on the main thread (the RenderNode property is what makes the draw cheap, not where the timing runs).

### Interpolators and physics

| Interpolator | Curve | Typical use |
| --- | --- | --- |
| `LinearInterpolator` | Constant speed | Progress spinners, colour cycles |
| `AccelerateDecelerateInterpolator` | Ease in and out (default) | Generic |
| `FastOutSlowInInterpolator` (androidx) | Material standard easing | Elements moving on screen |
| `LinearOutSlowInInterpolator` | Decelerate | Elements entering |
| `FastOutLinearInInterpolator` | Accelerate | Elements leaving |
| `PathInterpolator(x1, y1, x2, y2)` | Any cubic Bezier | Matching design specs exactly |
| `OvershootInterpolator`, `AnticipateInterpolator` | Past the target, or back before going | Playful emphasis |

Duration-based animations have a weakness: **interruption**. If the user reverses a gesture halfway, you must cancel and start a new animator from the current value, and the velocity jumps to zero, which looks wrong. `SpringAnimation` (androidx.dynamicanimation) models a spring with stiffness and damping ratio instead of a duration. Calling `animateToFinalPosition(newTarget)` while it runs retargets it and keeps the current velocity, so interrupted motion stays continuous. `FlingAnimation` decays an initial velocity with friction, which is how you continue a drag released with a `VelocityTracker` velocity.

### The transitions framework

Transitions animate between **two layout states** without you writing animators per view.

```mermaid
flowchart LR
  A["beginDelayedTransition on scene root"] --> B["Capture start values for each view"]
  B --> C["You change visibility, size, parent"]
  C --> D["Next layout pass, OnPreDrawListener"]
  D --> E["Capture end values"]
  E --> F["Each Transition creates Animators from the differences"]
  F --> G["Animators run, views move from old to new state"]
```

- `TransitionManager.beginDelayedTransition(root, transition)` records the current values that each `Transition` cares about (bounds for `ChangeBounds`, visibility and alpha for `Fade`, matrix for `ChangeTransform`, and so on), waits for the next layout, records end values in an `OnPreDrawListener` before the frame is drawn, and asks each transition to create animators for the views that changed.
- `AutoTransition` (the default) is fade out, change bounds, then fade in.
- `Scene` objects let you swap a whole layout and animate between them. In practice `beginDelayedTransition` with ordinary view changes is used far more.
- Use **androidx.transition** rather than `android.transition`: it backports fixes and works the same across API levels.
- **Shared element transitions** between activities (`ActivityOptionsCompat.makeSceneTransitionAnimation`) and fragments (`sharedElementEnterTransition`, `addSharedElement`) match views by `transitionName`. When the destination loads images asynchronously, call `postponeEnterTransition()` and `startPostponedEnterTransition()` once the image is ready, or the transition animates to an empty view.
- Material Components adds `MaterialContainerTransform`, `MaterialSharedAxis`, `MaterialFadeThrough` and `MaterialFade`, which implement the Material motion patterns on top of this framework.

### MotionLayout

`MotionLayout` (ConstraintLayout 2.0+) is a `ConstraintLayout` subclass that animates between two or more `ConstraintSet`s described in a **MotionScene** XML file:

- A `Transition` links a start and end `ConstraintSet`, with triggers such as `OnSwipe` (drive progress from a drag, including nested scrolling from a `RecyclerView`) or `OnClick`.
- A `KeyFrameSet` adds intermediate points: `KeyPosition` (path shape), `KeyAttribute` (alpha, rotation, elevation at a given progress), `KeyCycle` (oscillations), `KeyTrigger` (fire a method at a progress point).
- Progress is a float from 0 to 1 that you can set directly, which makes it scrubbable and easy to tie to scroll position.

It replaced many `CoordinatorLayout` plus custom `Behavior` setups for collapsing headers. It is also View-only and part of the toolkit that is now in maintenance mode; new screens use Compose animation APIs, and the Compose equivalent of a scroll-driven header is a `nestedScroll` connection driving layout.

### Predictive back in Views

Predictive back lets the user peek at the destination while dragging the back gesture. For apps targeting Android 16 on Android 16 devices, the system back-to-home, cross-task and cross-activity animations are on by default, `onBackPressed()` is no longer called and `KEYCODE_BACK` is no longer dispatched. In-app animations use `OnBackPressedCallback` (androidx.activity 1.8+), whose `handleOnBackStarted`, `handleOnBackProgressed(BackEventCompat)`, `handleOnBackCancelled` and `handleOnBackPressed` let you drive an animation from the gesture's `progress` and `swipeEdge`. Fragment transactions with `Animator`-based or androidx transitions participate automatically. The Activity topic covers the navigation side.

### Window insets: what they are

Insets are the parts of the window covered or claimed by system UI. The window manager computes them and `ViewRootImpl` dispatches them down the View tree as a `WindowInsets` object before layout.

| `WindowInsetsCompat.Type` | Meaning |
| --- | --- |
| `statusBars()` | Top status bar |
| `navigationBars()` | Bottom or side navigation bar (gesture handle or three buttons) |
| `captionBar()` | Title bar of a freeform or desktop window |
| `systemBars()` | Status, navigation and caption bars together |
| `displayCutout()` | Areas covered by camera cutouts (rounded corners are separate, see `RoundedCorner` on API 31+) |
| `ime()` | The soft keyboard, when shown |
| `systemGestures()` | Edges where system back and home gestures take priority |
| `mandatorySystemGestures()` | Edges that apps cannot exclude (for example the home gesture area) |
| `tappableElement()` | Parts of system bars that actually receive taps (zero for a gesture handle) |

Each type can be read as visible insets (`getInsets`) or as the size it would have when shown (`getInsetsIgnoringVisibility`, useful for immersive mode where bars are temporarily hidden).

### Insets dispatch and consumption

```mermaid
flowchart TD
  A["WindowManager computes insets"] --> B["ViewRootImpl dispatchApplyWindowInsets"]
  B --> C["DecorView"]
  C --> D["Content root ViewGroup"]
  D --> E["Toolbar with listener applies top padding"]
  D --> F["RecyclerView with listener applies bottom padding"]
  D --> G["FAB with listener applies bottom margin"]
```

- Each View gets `dispatchApplyWindowInsets(insets)`. If an `OnApplyWindowInsetsListener` is set, the listener runs instead of `onApplyWindowInsets`; otherwise the default `onApplyWindowInsets` applies padding only if `fitsSystemWindows` is true.
- A `ViewGroup` passes the insets returned by its own handling on to its children.
- **Consumption.** Returning `WindowInsetsCompat.CONSUMED` (or insets with some types consumed) tells the system that descendants do not need them. On API 30 and above, consumption stops dispatch only into that view's own subtree: siblings still receive the insets. On API 29 and below, the old behaviour applies: once a child consumed insets, later siblings received nothing. `ViewGroupCompat.installCompatInsetsDispatch(root)` in androidx.core backports the API 30 sibling behaviour, which avoids "works on Android 11, broken on Android 10" bugs.
- `ViewCompat.requestApplyInsets(view)` asks for a new dispatch, needed when a view is attached after the last dispatch (for example a fragment's view or a dialog content).

### Edge-to-edge rules by target SDK

| Target SDK | Behaviour |
| --- | --- |
| 34 and below | App opts in with `WindowCompat.setDecorFitsSystemWindows(window, false)` or `enableEdgeToEdge()` |
| 35 (Android 15) | Edge-to-edge enforced on Android 15+ devices: content draws behind the system bars, `setStatusBarColor` has no effect, `setNavigationBarColor` affects only three-button navigation (which is 80% opaque by default), the display cutout mode is treated as always for non-floating windows. Opt-out via `windowOptOutEdgeToEdgeEnforcement` |
| 36 (Android 16) | The opt-out attribute is deprecated and disabled, so apps cannot opt out on Android 16 devices |

`ComponentActivity.enableEdgeToEdge()` (androidx.activity 1.8+) is the recommended call on all API levels: it makes the bars transparent, sets light or dark bar icons for the current theme, and handles three-button navigation with a translucent scrim (`isNavigationBarContrastEnforced`). Call it in `onCreate` before `setContentView`.

### The keyboard (IME) and insets

Historically `android:windowSoftInputMode` decided what happened when the keyboard opened: `adjustResize` shrank the window, `adjustPan` shifted it so the focused field was visible. With edge-to-edge, the window does not shrink: the keyboard becomes `ime()` insets and you decide how to react. `SOFT_INPUT_ADJUST_RESIZE` is deprecated since API 30 in favour of handling insets, but you should still declare `adjustResize` because on older API levels it is what makes the system deliver IME insets at all.

`WindowInsetsAnimationCompat.Callback` lets views move **in sync** with the keyboard: `onPrepare` (before the animation, with start state), `onStart` (with end bounds), `onProgress` (every frame, with interpolated insets) and `onEnd`. On API 30+ this follows the real keyboard animation frame by frame; on older versions androidx emulates it.

`WindowInsetsControllerCompat` shows and hides the keyboard (`show(ime())`, `hide(ime())`) and system bars, sets icon appearance (`isAppearanceLightStatusBars`) and the immersive behaviour (`BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`). It is the replacement for `InputMethodManager.showSoftInput` and for the deprecated `systemUiVisibility` flags.

> [!NOTE]
> Android 17 changes keyboard behaviour on configuration changes for all apps: when a change such as rotation is not handled by the app, the previous keyboard visibility is not restored after the activity is recreated. If a screen must show the keyboard after rotation, request it in `onCreate` (or use `stateAlwaysVisible`), or handle the configuration change.

### Gesture navigation and exclusion

With gesture navigation, a swipe in from the left or right edge is system back. A carousel or drawing canvas near the edge can ask for exclusion with `ViewCompat.setSystemGestureExclusionRects(view, rects)`. The system caps exclusion at 200 dp of vertical length per edge, and `mandatorySystemGestures()` areas (the home gesture at the bottom) cannot be excluded. Use exclusion for small, clearly gesture-driven controls such as a seek bar thumb, never for a whole screen.

### Themes and styles

A **style** is a set of attribute values for one view (`style="@style/Widget.App.Button"`). A **theme** is a set of attribute values attached to a `Context` (through `ContextThemeWrapper`) and inherited by every view inflated with that context. Themes define **semantic attributes** (`colorPrimary`, `colorSurface`, `textAppearanceBodyLarge`) that styles and layouts reference with `?attr/`.

When a View reads an attribute in its constructor through `context.obtainStyledAttributes(attrs, R.styleable.X, defStyleAttr, defStyleRes)`, the value comes from the first place that defines it:

```mermaid
flowchart TD
  A["1. Attribute set directly in the layout XML"] --> B["2. The style attribute on that view"]
  B --> C["3. Default style named by the theme attribute defStyleAttr, for example materialButtonStyle"]
  C --> D["4. defStyleRes fallback style, only if defStyleAttr is 0 or not set in the theme"]
  D --> E["5. The theme itself"]
```

Practical consequences:

- To change every button in the app, set `materialButtonStyle` in the theme rather than adding `style=` to each layout.
- `android:theme` on a view in XML wraps the context with a **theme overlay** for that view and its children, for example `ThemeOverlay.Material3.Dark` on a toolbar. `style` affects only that view; `android:theme` cascades.
- `@color/brand_blue` is a fixed value. `?attr/colorPrimary` resolves through the current theme, so it changes with dark theme, dynamic colour and overlays. Hard-coded colours are the root of most dark theme bugs.
- Dynamic colour (Material You, API 31+) with `DynamicColors.applyToActivitiesIfAvailable(application)` overlays the theme's colour attributes with wallpaper-derived values, which only works if views reference attributes.

### Dark theme

- A `DayNight` theme (`Theme.Material3.DayNight.NoActionBar`) picks resources from `values-night` and `drawable-night` qualifiers when the configuration's `uiMode` has `UI_MODE_NIGHT_YES`.
- `AppCompatDelegate.setDefaultNightMode(MODE_NIGHT_FOLLOW_SYSTEM | MODE_NIGHT_YES | MODE_NIGHT_NO)` forces a mode for the app and recreates started activities.
- When the user toggles dark theme in system settings, the `uiMode` configuration changes and activities are recreated unless they declare `android:configChanges="uiMode"` and update themselves. Android 17 stops recreating activities by default for some configuration changes (keyboard, navigation, touchscreen and colour mode, which means wide colour gamut and HDR), but night mode is `uiMode`, so a dark theme switch still recreates by default.
- **Force dark** (`android:forceDarkAllowed`, API 29+) lets the renderer invert a light theme automatically. It is a fallback; a proper `DayNight` theme gives better results and is what Material themes expect.

## Code examples

### Why legacy animation breaks clicks, and the fix

```kotlin
// Legacy: the button is drawn 200 px to the right, but taps still hit the old spot.
val legacy = TranslateAnimation(0f, 200f, 0f, 0f).apply {
    duration = 300
    fillAfter = true // drawing stays moved, layout and hit area do not
}
button.startAnimation(legacy)

// Property animation: translationX really changes, so the hit area moves too.
button.animate()
    .translationX(200f)
    .setDuration(300)
    .setInterpolator(FastOutSlowInInterpolator())
    .start()
```

### ValueAnimator for a custom property, with lifecycle safety

```kotlin
class ProgressRingView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 8f * resources.displayMetrics.density
        strokeCap = Paint.Cap.ROUND
        // Read the colour from the theme so it follows dark theme and dynamic colour.
        color = MaterialColors.getColor(this@ProgressRingView, androidx.appcompat.R.attr.colorPrimary)
    }
    private val oval = RectF()
    private var sweep = 0f
    private var animator: ValueAnimator? = null

    fun setProgress(target: Float) {
        val targetSweep = 360f * target.coerceIn(0f, 1f)
        animator?.cancel() // start from where we are, not from zero
        animator = ValueAnimator.ofFloat(sweep, targetSweep).apply {
            duration = 400
            interpolator = FastOutSlowInInterpolator()
            addUpdateListener {
                sweep = it.animatedValue as Float
                invalidate() // re-record this view only, no layout
            }
            start()
        }
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        val inset = paint.strokeWidth / 2
        oval.set(inset, inset, w - inset, h - inset)
    }

    override fun onDraw(canvas: Canvas) {
        canvas.drawArc(oval, -90f, sweep, false, paint)
    }

    override fun onDetachedFromWindow() {
        // An animator holds this view through its listener; a repeating one would leak it.
        animator?.cancel()
        animator = null
        super.onDetachedFromWindow()
    }
}
```

### Choreographing with AnimatorSet and the KTX listeners

```kotlin
fun revealCard(card: View, badge: View) {
    val slideUp = ObjectAnimator.ofFloat(card, View.TRANSLATION_Y, 120f, 0f)
    val fadeIn = ObjectAnimator.ofFloat(card, View.ALPHA, 0f, 1f)
    val pop = ObjectAnimator.ofPropertyValuesHolder(
        badge,
        PropertyValuesHolder.ofFloat(View.SCALE_X, 0f, 1f),
        PropertyValuesHolder.ofFloat(View.SCALE_Y, 0f, 1f),
    ).apply { interpolator = OvershootInterpolator() }

    AnimatorSet().apply {
        play(slideUp).with(fadeIn) // together
        play(pop).after(slideUp)    // then the badge
        duration = 250
        doOnStart {
            // pop starts later, so hide the badge now or it shows at full size first.
            badge.scaleX = 0f
            badge.scaleY = 0f
            card.isVisible = true
        }
        doOnEnd { card.isClickable = true } // accept input only once settled
        start()
    }
}
```

`View.TRANSLATION_Y` and `View.ALPHA` are `Property` objects, so there is no reflection and nothing for R8 to break. `doOnStart` and `doOnEnd` come from core-ktx.

### An interruptible spring

```kotlin
class BottomPanelController(private val panel: View) {
    private val spring = SpringAnimation(panel, DynamicAnimation.TRANSLATION_Y).apply {
        spring = SpringForce().apply {
            stiffness = SpringForce.STIFFNESS_MEDIUM
            dampingRatio = SpringForce.DAMPING_RATIO_NO_BOUNCY
        }
    }

    fun expand() = spring.animateToFinalPosition(0f)

    fun collapse() = spring.animateToFinalPosition(panel.height * 0.8f)

    // Continue a drag release with its real velocity, so motion stays continuous.
    fun settle(velocityY: Float) {
        spring.setStartVelocity(velocityY)
        if (velocityY < 0) expand() else collapse()
    }
}
```

`animateToFinalPosition` retargets a running spring without resetting its velocity, so tapping "collapse" in the middle of "expand" reverses smoothly. With `ValueAnimator` you would cancel, read the current value and start a new animation, and the velocity would jump to zero.

### A layout change with the transitions framework

```kotlin
fun toggleDetails(root: ViewGroup, details: View, chevron: View) {
    val transition = TransitionSet().apply {
        addTransition(ChangeBounds())
        addTransition(Fade())
        addTransition(ChangeTransform()) // animates the chevron's rotation change
        duration = 220
        interpolator = FastOutSlowInInterpolator()
        ordering = TransitionSet.ORDERING_TOGETHER
    }
    // Capture start values now, change the layout, end values are captured on next layout.
    TransitionManager.beginDelayedTransition(root, transition)
    details.isVisible = !details.isVisible
    chevron.rotation = if (details.isVisible) 180f else 0f
}
```

The scene root should be the **smallest** common ancestor of the changing views. Using the window's root forces the transition to capture values for every view on screen.

### Edge-to-edge setup with a padding helper

```kotlin
class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge() // transparent bars, correct icon colours on all API levels
        super.onCreate(savedInstanceState)
        val binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        // Make sibling dispatch behave like API 30+ on older devices too.
        ViewGroupCompat.installCompatInsetsDispatch(binding.root)

        binding.toolbar.applyInsetsPadding(top = true)
        binding.list.applyInsetsPadding(bottom = true) // with clipToPadding=false in XML
        binding.fab.applyInsetsMargin(bottom = true, end = true)
    }
}

/** Adds system bar and cutout insets to the padding this view had in XML. */
fun View.applyInsetsPadding(
    top: Boolean = false,
    bottom: Boolean = false,
    start: Boolean = false,
    end: Boolean = false,
) {
    val initial = Insets.of(paddingLeft, paddingTop, paddingRight, paddingBottom)
    ViewCompat.setOnApplyWindowInsetsListener(this) { v, windowInsets ->
        val bars = windowInsets.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
        )
        v.updatePadding(
            left = initial.left + if (start) bars.left else 0,
            top = initial.top + if (top) bars.top else 0,
            right = initial.right + if (end) bars.right else 0,
            bottom = initial.bottom + if (bottom) bars.bottom else 0,
        )
        windowInsets // do not consume: siblings and children may need them
    }
    requestApplyInsetsWhenAttached()
}

fun View.applyInsetsMargin(bottom: Boolean = false, end: Boolean = false) {
    val lp = layoutParams as ViewGroup.MarginLayoutParams
    val initialBottom = lp.bottomMargin
    val initialEnd = lp.marginEnd
    ViewCompat.setOnApplyWindowInsetsListener(this) { v, windowInsets ->
        val bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars())
        v.updateLayoutParams<ViewGroup.MarginLayoutParams> {
            if (bottom) bottomMargin = initialBottom + bars.bottom
            // Simplified: assumes LTR, use layoutDirection for a full solution.
            if (end) marginEnd = initialEnd + bars.right
        }
        windowInsets
    }
    requestApplyInsetsWhenAttached()
}

private fun View.requestApplyInsetsWhenAttached() {
    if (isAttachedToWindow) {
        ViewCompat.requestApplyInsets(this)
    } else {
        doOnAttach { ViewCompat.requestApplyInsets(it) }
    }
}
```

The key idea is to capture the **initial** padding or margin once and add insets to it on every dispatch. Adding insets to the current padding makes the padding grow each time insets are re-dispatched (keyboard opens, rotation, multi-window resize).

### Theme overlay and attribute-driven colours

```xml
<!-- res/values/themes.xml -->
<style name="Theme.App" parent="Theme.Material3.DayNight.NoActionBar">
    <item name="colorPrimary">@color/brand_primary</item>
    <item name="colorSurface">@color/surface</item>
    <!-- Change every MaterialButton in one place. -->
    <item name="materialButtonStyle">@style/Widget.App.Button</item>
</style>

<style name="Widget.App.Button" parent="Widget.Material3.Button">
    <item name="android:minHeight">48dp</item>
    <item name="cornerRadius">12dp</item>
</style>

<!-- res/layout/fragment_profile.xml (excerpt) -->
<com.google.android.material.appbar.MaterialToolbar
    android:id="@+id/toolbar"
    android:layout_width="match_parent"
    android:layout_height="wrap_content"
    android:background="?attr/colorSurfaceContainer"
    android:theme="@style/ThemeOverlay.Material3.Toolbar.Surface" />
```

```kotlin
// Reading a theme attribute in code: resolves through the view's context and overlays.
val surface = MaterialColors.getColor(view, com.google.android.material.R.attr.colorSurface)

// Wrapping a context to inflate a dialog with a different theme overlay.
val themed = ContextThemeWrapper(requireContext(), R.style.ThemeOverlay_App_Dialog)
val dialogView = LayoutInflater.from(themed).inflate(R.layout.dialog_confirm, null)
```

## Pitfalls and interview traps

> [!TRAP]
> **"After a TranslateAnimation the button is at its new position."** Only its drawing is. Layout and hit testing stay at the original position, and `fillAfter` does not change that. Use `ViewPropertyAnimator` or `ObjectAnimator` on `translationX`.

> [!TRAP]
> **Animating height every frame for an expand effect.** Each frame triggers `requestLayout()`, measuring and laying out the parent chain. In a list this drops frames. Prefer animating `translation` and `alpha`, a `clipBounds` change, or a `ChangeBounds` transition that runs once per layout change.

> [!WARNING]
> **Infinite or repeating animators that are never cancelled.** A `ValueAnimator` with `repeatCount = INFINITE` stays registered with `AnimationHandler`, and its update listener holds the view and its `Activity`. Cancel in `onDetachedFromWindow`, `onDestroyView` or a lifecycle observer. LeakCanary reports these as leaks through the animation handler.

> [!TRAP]
> **Assuming onAnimationEnd always runs after the duration.** With the animator duration scale set to 0 (common on test devices and by users who disable animations), animators end immediately. Code that waits for the end to continue a flow still works, but code that assumes elapsed time (for example a timer) does not. Check `ValueAnimator.areAnimatorsEnabled()` when it matters, and disable animations on CI emulators for stable UI tests.

> [!TRAP]
> **ObjectAnimator with a property name string under R8.** `ObjectAnimator.ofFloat(target, "progress", 1f)` finds `setProgress` by reflection. The default Android rules keep setters on `View` subclasses, but on any other class (a drawable, a state holder) R8 can rename or remove it, and in release builds the animation then does nothing except log a warning. Use a `Property` object or keep rules.

> [!TRAP]
> **"Edge-to-edge is just making the status bar transparent."** It is drawing behind every system bar, cutout and the keyboard, and then applying the right inset to each element: top for toolbars, bottom for lists (with `clipToPadding = false`), margins for floating buttons, and IME insets for input bars. Since target API 35 it is the default and since target API 36 there is no opt-out.

> [!TRAP]
> **Adding insets to the current padding in the listener.** Insets are dispatched many times (keyboard, rotation, multi-window). Without storing the initial padding, padding grows with every dispatch.

> [!TRAP]
> **Consuming insets too early.** Returning `CONSUMED` from a container on API 29 and below means later siblings get nothing, so a bottom bar that works on Android 11 overlaps the navigation bar on Android 10. Return the insets unchanged unless you are sure, or install the compat dispatch.

> [!WARNING]
> **Hard-coded colours in layouts.** `@color/white` backgrounds and `#000` text break dark theme, dynamic colour and theme overlays. Reference `?attr/colorSurface`, `?attr/colorOnSurface` and friends, and run screenshot tests in both modes.

> [!TRAP]
> **"Android 17 no longer recreates activities on dark theme changes."** The Android 17 change covers keyboard, navigation, touchscreen and colour mode (wide gamut and HDR). Night mode is part of `uiMode`, which still recreates unless the activity declares and handles it.

## Interview questions

### Q1. What is the difference between view animations and property animations?

View (tween) animations from `android.view.animation` change only how a view is drawn. During `draw()`, the parent applies a `Transformation` (matrix and alpha) from the running `Animation`. The view's properties and layout never change, so after a translate animation the view's touch area is still at its original position, and it snaps back at the end unless `fillAfter` keeps the drawing transformed.

Property animations (`Animator` and subclasses, API 11+) change real property values over time by calling setters or writing RenderNode properties. A view animated with `translationX` really is somewhere else, for drawing and for hit testing. They also animate anything, not just views: a custom view's sweep angle, a colour, a `Drawable` level.

Today property animation is the default. Tween animations survive mainly in window and activity transition XML (`overridePendingTransition` style animations).

### Q2. How does ValueAnimator compute values each frame?

On `start()`, it registers with the thread's `AnimationHandler`, which posts a `Choreographer` frame callback. On each VSYNC, in the animation phase of the frame, the handler calls every running animator with the frame time. The animator computes the elapsed fraction (elapsed divided by duration, scaled by the global duration scale), passes it through its `TimeInterpolator` to get the eased fraction, then uses a `TypeEvaluator` to compute the value between start and end. Update listeners get the value, set properties and invalidate. Layout and draw for that frame run after, so the change shows in the same frame.

Because it runs on the main thread inside `Choreographer`, a long message on the main thread delays the animation frame, which is why animations stutter during heavy work.

### Q3. ObjectAnimator, ViewPropertyAnimator, AnimatorSet: when do you use each?

| Tool | Use it for |
| --- | --- |
| `ViewPropertyAnimator` (`view.animate()`) | Simple transform and alpha animations on one view. Batches properties into one animator and writes RenderNode properties directly. Fire and forget |
| `ObjectAnimator` | Any single property on any object, including custom views, with a `Property` object. Reusable, can be put in an `AnimatorSet`, can reverse |
| `ValueAnimator` | When there is no single property to set: you compute several things from one value in an update listener |
| `AnimatorSet` | Choreography: play together, in sequence, with delays, start one after another ends |
| `SpringAnimation` | Interruptible, gesture-driven motion where velocity must be preserved |

### Q4. Why are translation and alpha animations cheap but height animations expensive?

Every View has a `RenderNode` that holds its recorded drawing commands (the display list) and a set of properties: translation, scale, rotation, alpha, elevation, clip. Changing those properties does not re-record the display list. RenderThread simply draws the existing commands with a new transform. So animating `translationY` costs almost nothing on the main thread beyond the animator itself.

Height, width, margins and padding are layout properties. Changing them calls `requestLayout()`, which makes the next frame re-measure and re-lay out the view, its parents (up to a boundary with fixed size) and often siblings, and then re-record display lists. In a complex screen that can take more than the frame budget.

The design answer: animate transforms where you can. For expand and collapse, use a `ChangeBounds` transition (which does one layout and animates bounds), `clipBounds`, or translate content inside a fixed container.

### Q5. What are interpolators and type evaluators?

An interpolator maps linear time progress (0 to 1) to animation progress, defining the easing curve: accelerate, decelerate, overshoot. `PathInterpolator` implements any cubic Bezier, which is how you match a designer's spec exactly. Material standard easing is available as `FastOutSlowInInterpolator`.

An evaluator maps animation progress to a value of a type. `FloatEvaluator` and `IntEvaluator` interpolate linearly. `ArgbEvaluator` interpolates colour channels (for correct-looking colour transitions you can interpolate in a perceptual space, but `ArgbEvaluator` is what the platform ships). You write a `TypeEvaluator<T>` for custom types such as a `PointF` path or a `Rect`.

The split matters: easing (when) and interpolation of values (what) are separate, so any easing works with any type.

### Q6. How do you make an animation interruptible without visual jumps?

The problem with duration-based animations is that reversing them halfway either jumps (restarting from the start value) or resets velocity to zero (starting a new animation from the current value), which looks like a hard stop.

Two good options:

- **Springs.** `SpringAnimation.animateToFinalPosition(newTarget)` changes the target of a running spring and keeps its current velocity. Physics guarantees continuous motion, and you can seed the start velocity from a `VelocityTracker` after a drag.
- **Reverse from the current fraction.** For a two-state `ValueAnimator`, `reverse()` plays back from where it is. That keeps position continuous but not velocity.

In production I use springs for anything a user can drag or toggle quickly (bottom sheets, swipe actions, expand and collapse) and tweens for one-shot, non-interactive motion.

### Q7. How does TransitionManager.beginDelayedTransition work?

It is a two-snapshot diff. When called, every `Transition` in the set captures the start values it cares about for views in the scene root (bounds, visibility, alpha, matrix). You then change the layout however you like. The framework registers an `OnPreDrawListener`, so after the next layout and before drawing, transitions capture the end values. Each transition compares start and end per view and creates `Animator`s for views that changed. Views are temporarily set back to their start state so the first frame shows the old layout, then animate to the new one.

Trade-offs: very little code for complex layout changes, but it captures values for everything under the scene root, so use the smallest root; it cannot animate things that are not layout-visible properties unless you write a custom `Transition`; and changes made after the next layout are not part of it.

### Q8. What is MotionLayout and when would you choose it?

`MotionLayout` is a `ConstraintLayout` that animates between `ConstraintSet`s defined in a MotionScene. A `Transition` declares start and end sets, a trigger (`OnSwipe`, `OnClick`) and keyframes for intermediate states. Its progress (0 to 1) can be driven by a gesture, by nested scrolling from a `RecyclerView`, or set from code, which makes it good for scroll-driven headers, swipeable cards with several elements moving on different paths, and onboarding sequences.

I would choose it in an existing View screen when several views must move together in coordination with a gesture and the layout is already a `ConstraintLayout`. I would not start new work with it in 2026: the View toolkit is in maintenance mode, the XML is hard to review and test, and the Compose equivalent (animation APIs plus custom layout or `nestedScroll`) is the path forward.

### Q9. What are window insets and how are they dispatched?

Window insets describe the parts of the window covered or claimed by system UI: status bar, navigation bar, caption bar, display cutout, keyboard, and system gesture areas. The window manager computes them, and `ViewRootImpl` dispatches a `WindowInsets` object down the tree before layout.

Each view receives `dispatchApplyWindowInsets`. If it has an `OnApplyWindowInsetsListener` (set through `ViewCompat` in practice), the listener runs; otherwise `onApplyWindowInsets` applies padding only when `fitsSystemWindows` is true. A `ViewGroup` passes the result to its children. A view can consume insets so its descendants do not see them. On API 30+ consumption does not affect siblings; on API 29 and below it does, which is why androidx offers `ViewGroupCompat.installCompatInsetsDispatch`.

I use `WindowInsetsCompat` everywhere because it unifies behaviour back to API 21 and exposes typed accessors such as `getInsets(Type.systemBars())`.

### Q10. What does edge-to-edge mean for apps targeting API 35 and 36, and how do you implement it?

For apps targeting API 35 on Android 15+ devices, the system draws the app behind the status and navigation bars by default, ignores `setStatusBarColor` (and `setNavigationBarColor` with gesture navigation; the three-button bar still uses it, at 80% opacity), and treats display cutout mode as always for normal windows. API 35 still allowed an opt-out attribute; for apps targeting API 36 it is deprecated and disabled. Since Play requires target API 36, every app must support edge-to-edge.

Implementation:

1. Call `enableEdgeToEdge()` in `onCreate` before `setContentView`, so behaviour is consistent on older devices and bar icon colours are right.
2. Apply insets per element, not to the root: top inset to the app bar, bottom inset as padding to scrolling lists with `clipToPadding = false` so content scrolls behind the navigation bar but the last item is reachable, margins to floating buttons, and horizontal insets for landscape cutouts and three-button navigation on the side.
3. Handle IME insets for input bars.
4. Test with gesture and three-button navigation, in landscape, with a cutout emulator, in multi-window, and on Android 10 for sibling dispatch.

> [!SENIOR]
> For a large app I make it a platform concern: one set of small helpers (padding and margin from insets, storing initial values), base screen layouts that already apply them, a lint rule or review checklist against `fitsSystemWindows` on random containers, and screenshot tests that render with fake insets. Edge-to-edge migrations fail through inconsistency, not difficulty.

### Q11. How do you keep an input field above the keyboard in an edge-to-edge app?

Declare `android:windowSoftInputMode="adjustResize"` (on older API levels it makes the system deliver IME insets), then react to `WindowInsetsCompat.Type.ime()` insets. The simple version sets bottom padding or translation of the input bar to `max(ime.bottom, navigationBars.bottom)` in an insets listener.

For a polished result, use `WindowInsetsAnimationCompat.Callback` so the bar moves frame by frame with the keyboard animation instead of jumping at the end:

```kotlin
ViewCompat.setWindowInsetsAnimationCallback(
    inputBar,
    object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
        override fun onProgress(
            insets: WindowInsetsCompat,
            running: List<WindowInsetsAnimationCompat>,
        ): WindowInsetsCompat {
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars())
            inputBar.translationY = -(ime.bottom - nav.bottom).coerceAtLeast(0).toFloat()
            return insets
        }
    },
)
```

Also make the list above it scroll to the latest message when the keyboard opens, and show the keyboard with `WindowInsetsControllerCompat.show(ime())`.

### Q12. What is the difference between a style and a theme, and in what order are attributes resolved?

A style is a bundle of attribute values for one view. A theme is a bundle of attribute values attached to a `Context` and inherited by all views inflated with it. Themes mainly define semantic attributes (`colorPrimary`, `textAppearanceTitleLarge`, `materialButtonStyle`) that styles and layouts reference with `?attr/`.

When a view reads its attributes, the first source that defines a value wins: the attribute set directly in XML, then the view's `style`, then the default style that the theme names through the view's `defStyleAttr` (for example `materialButtonStyle`), then the `defStyleRes` fallback, then the theme itself. `android:theme` on a view applies a theme overlay to that view and its children by wrapping the context.

> [!SENIOR]
> In a design system this order is the tool: put component defaults in theme-level default styles, use overlays for sections (a dark toolbar, a branded card), and forbid hard-coded colours in layouts. Then a rebrand or dark theme fix is a theme change, not a hunt through hundreds of layouts.

### Q13. How does dark theme work in a View-based app, and what goes wrong?

With a `DayNight` theme, the framework selects `-night` resources when the configuration's `uiMode` night bit is set. The system toggle changes `uiMode`, which by default recreates activities so they inflate with new resources. `AppCompatDelegate.setDefaultNightMode` overrides the system for the app and recreates started activities.

What goes wrong:

- Hard-coded colours and drawables in layouts that do not have night variants.
- Colours computed once and cached in a singleton (for example a `Paint` colour in an object) that survive recreation with the old value.
- Images with baked-in white backgrounds.
- Custom views that read colours with `resources.getColor(R.color.x)` instead of resolving theme attributes.
- WebViews and maps that need their own dark mode configuration.
- Activities that handle `uiMode` themselves (`configChanges="uiMode"`) but forget to re-apply colours.

Fixes are attribute-based colours, `values-night` overrides for the few raw colours, screenshot tests in both modes, and treating `forceDarkAllowed` as a fallback only.

### Q14. How do you animate the content of a list item without hurting scroll performance?

Animate only RenderNode properties (`alpha`, `translation`, `scale`) on the item views, cancel running animators when the view holder is recycled (`onViewRecycled`, or `ViewPropertyAnimator.cancel()`), and never animate layout properties of rows while the list scrolls. For item add, remove and move, use `RecyclerView.ItemAnimator` (the default `DefaultItemAnimator` already animates with `ViewPropertyAnimator`) with `ListAdapter` and `DiffUtil`, so changes animate instead of the whole list rebinding. Disable change animations (`supportsChangeAnimations = false`) when frequent payload updates would otherwise cross-fade rows.

A forgotten animator on a recycled view is a classic bug: a row that was fading in is reused for another item and appears half transparent.

### Q15. How does predictive back affect animations in a View app?

For apps targeting Android 16 on Android 16 devices, predictive back system animations are on by default: back to home, cross-task and cross-activity animations play as the user drags, and `onBackPressed()` is no longer called. Custom in-app back handling must use `OnBackPressedCallback` (or the platform `OnBackInvokedCallback`), and to animate with the gesture you implement `handleOnBackStarted`, `handleOnBackProgressed(BackEventCompat)` (with `progress` and `swipeEdge`), `handleOnBackCancelled` and `handleOnBackPressed`. A typical in-app animation scales and shifts the current panel with progress, springs back on cancel and completes on commit.

Fragment transitions built with Animators or androidx transitions can be driven by the gesture automatically. Old `Animation`-based fragment transitions cannot seek, which is one more reason to migrate them.

### Q16. How do you handle gesture navigation conflicts with an edge-swipe UI such as a drawer or carousel?

First, avoid the conflict by design: do not place primary gestures on the outer 20 to 30 dp of the screen edges. When a control truly needs edge gestures (a seek bar thumb near the edge, a drawing canvas), register small exclusion rects with `ViewCompat.setSystemGestureExclusionRects` and update them in `onLayout` as the control moves. The system caps exclusion at 200 dp of vertical length per edge and never excludes `mandatorySystemGestures` (the home gesture). Also read `systemGestures()` insets to keep content such as a horizontally scrollable list's first item away from the back gesture area.

`DrawerLayout` already handles this: with gesture navigation, users open the drawer with a tap on the menu button or a swipe starting slightly inside the edge.

### Q17. You inherit a View app with flickering status bar colours, content under the navigation bar in some screens and a keyboard that covers inputs. How do you plan the fix?

I would treat it as one migration, not a set of bugs.

1. **Inventory**: list activities and their `windowSoftInputMode`, uses of `fitsSystemWindows`, `setStatusBarColor`, `systemUiVisibility` flags and per-screen theme bar colours. Those are the symptoms of the pre-edge-to-edge model.
2. **One entry point**: call `enableEdgeToEdge()` in a base activity, remove per-screen bar colour code (once you target API 35 it has no effect on Android 15+, except behind three-button navigation), set light or dark icons through the theme or `WindowInsetsControllerCompat`.
3. **Shared helpers** for padding and margin from insets that store initial values, and `installCompatInsetsDispatch` at roots for API 29 and below.
4. **Keyboard**: `adjustResize` everywhere, IME-aware input bars with `WindowInsetsAnimationCompat`, scroll focused fields into view.
5. **Verification**: screenshot tests per key screen with gesture and three-button navigation, landscape with cutout, dark theme and large font; manual checks on an old API level.
6. **Rollout** screen by screen behind the base class, since targeting API 36 makes edge-to-edge mandatory anyway.

> [!SENIOR]
> The senior signal is to name the cause (screens written for the old "system bars are opaque and the window resizes" model) and fix it with a platform-level convention plus tests, so new screens are correct by default.

## Problem solving

### Problem 1: A chat input bar that moves with the keyboard

Build a chat screen in Views (edge-to-edge) with a `RecyclerView` of messages and an input bar at the bottom. Requirements: the input bar sits above the navigation bar when the keyboard is closed, moves up in sync with the keyboard animation when it opens, the list's last message stays visible, and nothing jumps at the end of the animation.

#### Solution

Apply navigation bar insets as stable padding, and use a `WindowInsetsAnimationCompat.Callback` to translate the input bar and list during the keyboard animation. At the end, the final insets are applied through the normal listener, so state is consistent after rotation too.

```kotlin
class ChatFragment : Fragment(R.layout.fragment_chat) {

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        val binding = FragmentChatBinding.bind(view)
        // Its LinearLayoutManager uses stackFromEnd = true, so when the list shrinks
        // the last visible message stays anchored to the bottom.
        val list = binding.messages
        val inputBar = binding.inputBar
        val initialInputPadding = inputBar.paddingBottom

        // 1. Resting state: pad the input bar by the larger of IME and nav bar.
        ViewCompat.setOnApplyWindowInsetsListener(binding.root) { _, insets ->
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars())
            inputBar.updatePadding(bottom = initialInputPadding + maxOf(ime.bottom, nav.bottom))
            insets
        }

        // 2. During the IME animation, move views with translation (cheap, no layout).
        ViewCompat.setWindowInsetsAnimationCallback(
            binding.root,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
                // Measure the top: the bar's bottom edge never moves, its padding grows.
                private var startTop = 0
                private var endTop = 0

                override fun onPrepare(animation: WindowInsetsAnimationCompat) {
                    startTop = inputBar.topOnScreen() // includes a translation in progress
                }

                override fun onStart(
                    animation: WindowInsetsAnimationCompat,
                    bounds: WindowInsetsAnimationCompat.BoundsCompat,
                ): WindowInsetsAnimationCompat.BoundsCompat {
                    // Layout has already been updated with end insets by now.
                    inputBar.translationY = 0f // in case we interrupted an animation
                    endTop = inputBar.topOnScreen()
                    val offset = (startTop - endTop).toFloat()
                    inputBar.translationY = offset
                    list.translationY = offset
                    return bounds
                }

                override fun onProgress(
                    insets: WindowInsetsCompat,
                    running: List<WindowInsetsAnimationCompat>,
                ): WindowInsetsCompat {
                    val imeAnim = running.firstOrNull {
                        it.typeMask and WindowInsetsCompat.Type.ime() != 0
                    } ?: return insets
                    val offset = (startTop - endTop) * (1f - imeAnim.interpolatedFraction)
                    inputBar.translationY = offset
                    list.translationY = offset
                    return insets
                }

                override fun onEnd(animation: WindowInsetsAnimationCompat) {
                    inputBar.translationY = 0f
                    list.translationY = 0f
                }
            },
        )

        binding.messageField.setOnFocusChangeListener { field, hasFocus ->
            if (hasFocus) {
                WindowCompat.getInsetsController(requireActivity().window, field)
                    .show(WindowInsetsCompat.Type.ime())
            }
        }
    }

    private fun View.topOnScreen(): Int {
        val location = IntArray(2)
        getLocationOnScreen(location)
        return location[1]
    }
}
```

How it works: when the keyboard starts to open, the insets listener immediately applies the final padding, so layout jumps to the end state. In `onStart` the callback measures how far the top of the input bar jumped and translates the views back to where they started; `onProgress` then removes the translation as the keyboard animation's interpolated fraction advances. Only `translationY` changes per frame, which is a RenderNode property, so the animation is smooth. The same code handles closing. `DISPATCH_MODE_STOP` stops the callback from being dispatched to children that might also react.

Trade-offs: on API 29 and below androidx emulates the animation, so it is less exact. The approach also assumes the input bar and list share a parent that resizes, which matches the usual layout.

### Problem 2: Expand and collapse a card smoothly, including rapid toggles

A settings screen has cards that expand to show details when tapped. Users tap rapidly, and the current implementation (animating `layoutParams.height` with a `ValueAnimator`) stutters and sometimes ends in the wrong state. Redesign it.

#### Solution

Two changes: let the layout change happen once and animate bounds with a transition, and make the state the source of truth so rapid toggles always end correctly.

```kotlin
class ExpandableCard @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : MaterialCardView(context, attrs) {

    private lateinit var details: View
    private lateinit var chevron: View
    private var expanded = false

    private val chevronSpring by lazy {
        SpringAnimation(chevron, DynamicAnimation.ROTATION).apply {
            spring = SpringForce().apply {
                stiffness = SpringForce.STIFFNESS_MEDIUM
                dampingRatio = SpringForce.DAMPING_RATIO_LOW_BOUNCY
            }
        }
    }

    override fun onFinishInflate() {
        super.onFinishInflate()
        details = findViewById(R.id.details)
        chevron = findViewById(R.id.chevron)
        setOnClickListener { setExpanded(!expanded, animate = true) }
    }

    fun setExpanded(value: Boolean, animate: Boolean) {
        if (value == expanded) return
        expanded = value

        val root = parent as? ViewGroup // the list or container that must re-lay out
        if (animate && root != null && ValueAnimator.areAnimatorsEnabled()) {
            // Ends any running transition on this root first, then captures from current state.
            TransitionManager.endTransitions(root)
            TransitionManager.beginDelayedTransition(
                root,
                AutoTransition().apply {
                    duration = 200
                    interpolator = FastOutSlowInInterpolator()
                },
            )
            chevronSpring.animateToFinalPosition(if (value) 180f else 0f)
        } else {
            chevronSpring.cancel() // or a running spring would overwrite this
            chevron.rotation = if (value) 180f else 0f
        }
        details.isVisible = value // the only layout change, done once
        ViewCompat.setStateDescription(this, if (value) "Expanded" else "Collapsed")
    }
}
```

Why it is better:

- **One layout change per toggle.** The `AutoTransition` captures bounds before and after and animates them; it does not trigger `requestLayout()` every frame like a height animator does.
- **Rapid toggles end correctly.** `expanded` is the single source of truth and is set before the animation starts. `endTransitions` jumps a running transition to its end so the new one starts from a consistent layout.
- **The chevron uses a spring**, so reversing mid-rotation keeps velocity and never jumps.
- **Accessibility**: the state description tells TalkBack users whether the card is expanded.
- **Animations disabled**: when the duration scale is 0, the state changes instantly with no transition bookkeeping.

In a `RecyclerView`, store the expanded state in the item model (not the view), let `DiffUtil` dispatch a payload change, and let the `ItemAnimator` handle the bounds change instead of a manual transition, because transitions on recycled views can animate the wrong item.

### Problem 3: Insets for a screen with a toolbar, a list, a FAB and a bottom sheet

Make this layout correct edge-to-edge in portrait and landscape (with three-button navigation on the side), with a display cutout, without the bottom sheet's content going under the navigation bar: `CoordinatorLayout` containing `AppBarLayout` with a `MaterialToolbar`, a `RecyclerView`, a `FloatingActionButton` anchored bottom-end, and a `BottomSheet` with a list inside.

#### Solution

Decide, per element, which edges and which inset types it owns:

| Element | Insets | How |
| --- | --- | --- |
| `AppBarLayout` | Top of system bars and cutout, left and right too | Padding, so its background draws behind the status bar |
| `RecyclerView` | Bottom of system bars, left and right | Padding with `clipToPadding = false` |
| FAB | Bottom and end | Margin, so it floats above the nav bar |
| Bottom sheet content | Bottom of system bars | Padding on the sheet's inner list, not on the sheet |

```kotlin
class ProductListActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val b = ActivityProductListBinding.inflate(layoutInflater)
        setContentView(b.root)
        ViewGroupCompat.installCompatInsetsDispatch(b.root)

        val types = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()

        b.appBar.onInsets(types) { v, i, p ->
            v.updatePadding(left = p.left + i.left, top = p.top + i.top, right = p.right + i.right)
        }
        b.list.onInsets(types) { v, i, p ->
            v.updatePadding(left = p.left + i.left, right = p.right + i.right, bottom = p.bottom + i.bottom)
        }
        b.sheetList.onInsets(WindowInsetsCompat.Type.systemBars()) { v, i, p ->
            v.updatePadding(bottom = p.bottom + i.bottom)
        }

        val fabLp = b.fab.layoutParams as ViewGroup.MarginLayoutParams
        val fabBottom = fabLp.bottomMargin
        val fabEnd = fabLp.marginEnd
        ViewCompat.setOnApplyWindowInsetsListener(b.fab) { v, insets ->
            val i = insets.getInsets(types)
            val endInset = if (v.layoutDirection == View.LAYOUT_DIRECTION_RTL) i.left else i.right
            v.updateLayoutParams<ViewGroup.MarginLayoutParams> {
                bottomMargin = fabBottom + i.bottom
                marginEnd = fabEnd + endInset
            }
            insets
        }
    }
}

/** Runs [apply] with the insets of [types] and the view's initial padding. Never consumes. */
private inline fun View.onInsets(
    types: Int,
    crossinline apply: (View, Insets, Insets) -> Unit,
) {
    val initial = Insets.of(paddingLeft, paddingTop, paddingRight, paddingBottom)
    ViewCompat.setOnApplyWindowInsetsListener(this) { v, insets ->
        apply(v, insets.getInsets(types), initial)
        insets
    }
}
```

Points to explain:

- No view consumes insets, so every element that needs them receives them, on every API level (with the compat dispatch for 29 and below).
- Initial padding and margins are captured once, so repeated dispatches do not accumulate.
- Landscape with side navigation: left and right insets go to the app bar and list, and the FAB uses the end inset with RTL handled.
- `clipToPadding = false` on lists lets content scroll behind the transparent navigation bar while the last item can still scroll fully into view.
- Remove any `fitsSystemWindows` from the `CoordinatorLayout` and `AppBarLayout` in XML, or insets are applied twice. Material's `AppBarLayout` applies top insets itself when `fitsSystemWindows` is true; choose one mechanism per element and document it.

Verification: screenshot or manual tests in portrait and landscape, gesture and three-button navigation, a cutout emulator profile, multi-window, and dark theme to check the status bar icon colour.

## Recap

- Tween animations (`android.view.animation`) change only drawing; property animators change real properties, so hit areas move. Use property animation for all new code.
- `ValueAnimator` runs on the main thread from `Choreographer` frame callbacks: fraction, interpolator, evaluator, update listener, then layout and draw in the same frame.
- Animate RenderNode properties (`translation`, `scale`, `rotation`, `alpha`) for cheap frames; animating size or margins triggers layout every frame.
- Springs (`SpringAnimation.animateToFinalPosition`) keep velocity when retargeted, which makes interrupted motion continuous. Cancel animators on detach to avoid leaks.
- Transitions diff two layout snapshots (`beginDelayedTransition`); use the smallest scene root and androidx.transition. MotionLayout drives `ConstraintSet` changes from gestures but is View-only and in maintenance.
- Edge-to-edge is enforced for target API 35 and has no opt-out for target API 36: call `enableEdgeToEdge()`, apply insets per element, store initial padding, avoid early consumption.
- IME is just another inset type: declare `adjustResize`, read `Type.ime()`, and sync with `WindowInsetsAnimationCompat` for smooth movement.
- Attribute resolution order: XML attribute, `style`, theme default style (`defStyleAttr`), `defStyleRes`, theme. `android:theme` cascades as an overlay; `style` does not.
- Use `?attr/` colours, not raw `@color/`, so dark theme, dynamic colour and overlays work. Dark theme is a `uiMode` change and still recreates activities by default on Android 17.
