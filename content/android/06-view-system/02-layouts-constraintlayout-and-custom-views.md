---
title: Layouts, ConstraintLayout & Custom Views
summary: The classic layout containers and their costs, ConstraintLayout's solver and tools, include, merge and ViewStub, writing custom and compound views properly, and the history from findViewById to ViewBinding.
level: core
tags: [android, kotlin, views, layouts, constraintlayout, custom-views, viewbinding, databinding]
checked: 2026-12-23
---

## Overview

Before Compose, every Android screen was an XML layout inflated into a tree of `ViewGroup`s. That is still true for most production code in 2026: Android is Compose first since Google I/O 2026 and the Views toolkit, including ConstraintLayout (2.2.2, July 2026), is in maintenance mode with only critical fixes, but large apps carry years of XML screens, custom views and design-system components that someone has to maintain and migrate.

Interviewers use this topic to check practical depth:

- Do you know what each container costs and when to use it, or do you nest `LinearLayout`s by habit?
- Can you explain ConstraintLayout beyond "it is flat": chains, barriers, guidelines, `0dp`, ratios, and why it can still be slow?
- Can you write a custom view that measures correctly, reads attributes, draws without allocating, saves its state and is accessible?
- Do you know why ViewBinding replaced Kotlin synthetics and when DataBinding is worth its cost?

The previous topic covers the measure, layout and draw passes themselves. This one is about choosing and building the views that go through those passes.

## How it works under the hood

### Inflation: from XML to objects

`LayoutInflater.inflate()` does not parse text XML at runtime. AAPT2 compiles layouts into a binary XML format at build time, and the inflater walks it with an `XmlPullParser`. For each tag it:

1. Asks its `Factory2` chain whether someone wants to create the view. AppCompat installs a factory that swaps framework widgets for their AppCompat versions (`TextView` becomes `AppCompatTextView`), and Material Components does the same for `Button` and friends through its theme.
2. Otherwise constructs the class by name, caching the constructor, and calls the two-argument constructor `(Context, AttributeSet)` reflectively.
3. Calls `generateLayoutParams(attrs)` on the parent so the parent's own attributes (`layout_weight`, `layout_constraintStart_toEndOf`) are read into its `LayoutParams` type.
4. Recurses into children, then adds the view to its parent.

So inflation cost grows with the number of views and with constructor work. A row with 25 views and heavy custom constructors is measurably slower to inflate than a flat row with 8. `AsyncLayoutInflater` can inflate on a background thread, with limits (no `Handler` creation in constructors, parents must support `generateLayoutParams` off the main thread, and the result is delivered back on the main thread).

### The classic containers

| Container | Model | Measure cost | Use it for |
| --- | --- | --- | --- |
| `FrameLayout` | Children stacked, positioned by `layout_gravity` | One pass (a second for `match_parent` children when the frame is `wrap_content`) | A single child, overlays, fragment containers |
| `LinearLayout` | One row or column | One pass, two with weights or `wrap_content` in the weight axis | Simple rows and columns of a few items |
| `RelativeLayout` | Children positioned relative to siblings and parent | Always two passes | Legacy code only |
| `ConstraintLayout` | Constraints solved per child | Usually one measure per child, more in some modes | Complex flat screens and list rows |
| `GridLayout`, `TableLayout` | Grids | Multiple passes with weights or stretching | Rarely; prefer ConstraintLayout or RecyclerView |
| `CoordinatorLayout` | Children coordinate through `Behavior`s | Depends on behaviours | App bars that collapse, FAB and snackbar interplay |

#### LinearLayout weights

`layout_weight` distributes leftover space in the orientation axis. The rule that matters for performance: give weighted children `0dp` in the weight axis. If the `LinearLayout` itself is `EXACTLY` sized in that axis, it then skips those children in the first pass and measures them once, with their share of the remaining space. With `wrap_content` widths, each weighted child is measured once for its content and again with its share. Other useful attributes:

- `android:baselineAligned="false"` on horizontal layouts that do not need text baselines aligned saves work (baseline alignment is on by default).
- `weightSum` fixes the total, so weights act like percentages even when some children are `GONE`.
- `measureWithLargestChild` makes all weighted children the size of the largest; it is rarely needed and costs an extra pass.

#### FrameLayout

`FrameLayout` stacks children and positions them with `layout_gravity`. It is the cheapest container and the right choice for "one child plus an overlay". The `DecorView`, `ScrollView` and the content root are all `FrameLayout`s, which is why the `<merge>` tag pays off when a layout's root would be another redundant `FrameLayout`.

#### RelativeLayout

`RelativeLayout` sorts children by dependency graph twice (horizontal then vertical) and measures each child in each pass. It throws `IllegalStateException` on circular dependencies and has well-known quirks with `wrap_content` parents. It is never the right choice in new code, but you still see it in old screens and should recognise it as a double taxation risk when nested or used in list rows.

### ConstraintLayout

ConstraintLayout positions each child with **constraints**: anchors from the child's sides, baseline or centre to the parent, siblings, guidelines or barriers. Internally it builds a model of widgets and solves it with a linear equation solver in `constraintlayout-core` (based on the Cassowary approach, with many direct-resolution shortcuts added in 2.0). It lets you build complex screens with one flat `ViewGroup`.

#### Dimensions

| Value | Meaning |
| --- | --- |
| Fixed (`48dp`) | Exactly that size |
| `wrap_content` | Content size, constraints only position it (it can overflow them) |
| `wrap_content` with `app:layout_constrainedWidth="true"` | Content size, but clamped to the constraints |
| `0dp` (`MATCH_CONSTRAINT`) | Fill the space between the constraints |
| `match_parent` | Not supported for children; use `0dp` with constraints to both parent sides |

With `0dp` you can add `layout_constraintWidth_percent`, `layout_constraintWidth_min/max` and `layout_constraintDimensionRatio="16:9"` (ratio of width to height, or `H,16:9` to say which side is computed). Ratio images are a cheap fix for list rows whose height jumps when images load.

#### Bias, centring and circular positioning

Constraining both sides of a `wrap_content` view centres it; `layout_constraintHorizontal_bias="0.3"` moves it to 30% of the free space. `layout_constraintCircle` with an angle and radius positions a view around another, which is useful for badges.

#### Chains

When views are constrained to each other in both directions along an axis, they form a **chain**. The head (left-most or top-most) defines the style:

| Chain style | Behaviour |
| --- | --- |
| `spread` (default) | Free space distributed evenly, including the ends |
| `spread_inside` | First and last pinned to the ends, free space between |
| `packed` | Grouped together, position set by the head's bias |
| Weighted | Spread or spread inside with `0dp` members, which share space by `layout_constraintHorizontal_weight` |

Chains replace most uses of weighted `LinearLayout`s without nesting.

#### Guidelines, barriers and helpers

- **Guideline**: an invisible line at a fixed offset (`layout_constraintGuide_begin`, `_end`) or percentage (`_percent`). It is a `View` that is `GONE` and never drawn.
- **Barrier**: an invisible line placed at the most extreme edge of a set of referenced views (`app:barrierDirection="end"`, `app:constraint_referenced_ids="label1,label2"`). Use it when a column of labels of unknown width (translations) must push the values column. A guideline cannot do this because its position is fixed.
- **Group**: sets visibility (and elevation) on several views at once. It does not change layout or nesting.
- **Flow**: a virtual layout that arranges referenced views in a row or column and wraps them, like a flexbox, without nesting.
- **Layer**: applies rotation, scale and translation to a set of views together.
- **Placeholder**: a slot whose content can be swapped to another view by id, mostly for animations.

#### When ConstraintLayout is slow

Flat does not automatically mean fast. Costs to know:

- Each layout builds and solves a constraint system. For a row with three views, a `LinearLayout` or `FrameLayout` is cheaper.
- `wrap_content` children inside chains, `constrainedWidth`, ratios that depend on `wrap_content` and some barrier setups can force a child to be measured more than once.
- Nesting ConstraintLayouts inside each other, or inside weighted LinearLayouts, brings back the multi-pass problem.
- `layout_optimizationLevel` controls which shortcuts the solver uses; the default (`standard`) is right for nearly all layouts.

The senior rule: use ConstraintLayout to replace nested hierarchies, use simple containers for simple layouts, and measure rows that appear in lists.

### include, merge and ViewStub

```mermaid
flowchart LR
  I["include tag"] -->|"inflates another layout file in place"| R1["Reuse a block"]
  M["merge tag as root"] -->|"children added directly to the parent"| R2["Remove a redundant ViewGroup"]
  S["ViewStub"] -->|"zero-size placeholder until inflate"| R3["Defer rarely shown UI"]
```

- **`<include layout="@layout/toolbar"/>`** inflates another layout file at that point. You can override the included root's `android:id` and `layout_*` attributes (overriding any `layout_*` requires setting both `layout_width` and `layout_height` on the include tag).
- **`<merge>`** as the root of a layout means "no root view": its children are added directly to whatever parent the layout is inflated into. It removes a redundant level when the included layout would otherwise have a `FrameLayout` or `LinearLayout` root identical to its parent. A `merge` layout must be inflated with a non-null parent and `attachToRoot = true`.
- **`ViewStub`** is a lightweight, invisible, zero-size view that inflates a layout only when you call `inflate()` or set it to `VISIBLE`. After that it removes itself from the tree and is replaced by the inflated view (with `android:inflatedId` as its id). It is ideal for error states, rarely used panels and onboarding overlays. A `ViewStub` can only be inflated once; calling `inflate()` twice throws because it no longer has a parent.

### Writing a custom View

A custom view is the right tool when a design cannot be built efficiently from existing views (charts, gauges, custom progress, a signature pad) or when a design-system component needs a single, encapsulated API. The contract has several parts.

#### Constructors and styles

The inflater calls the two-argument constructor. The three-argument constructor carries a default style attribute (`defStyleAttr`, a theme attribute such as `R.attr.buttonStyle`), and the four-argument one a default style resource (`defStyleRes`). The order in which a value is resolved is:

1. Value set directly in the XML tag.
2. Value from the `style="@style/..."` attribute on the tag.
3. Value from the style the theme points to through `defStyleAttr`.
4. Value from `defStyleRes` (only used if `defStyleAttr` is 0 or not set in the theme).
5. Value from the theme itself.

```mermaid
flowchart TD
  A["XML attribute on the tag"] --> B["style attribute on the tag"]
  B --> C["Theme style via defStyleAttr"]
  C --> D["defStyleRes fallback"]
  D --> E["Theme attributes"]
```

The famous Kotlin trap is `@JvmOverloads constructor(context, attrs = null, defStyleAttr = 0)` on a subclass of a widget like `Button` or `TextView`. The generated two-argument constructor passes `0` instead of the widget's default style attribute, so the button loses its theme style (background, text appearance, padding). For subclasses of styled widgets, write the constructors explicitly or pass the widget's attribute (for example `com.google.android.material.R.attr.materialButtonStyle`) as the default.

#### Custom attributes

Declare them in `res/values/attrs.xml` with `<declare-styleable>`, read them with `context.obtainStyledAttributes(attrs, R.styleable.X, defStyleAttr, defStyleRes)`, and always recycle the `TypedArray`. In Kotlin, `context.withStyledAttributes(...) { }` from core-ktx, or `use { }` on API 31+ where `TypedArray` is `AutoCloseable`, recycles it for you.

#### Measuring and drawing

Override `onMeasure`, compute the desired size including padding, apply the spec with `resolveSize` or `resolveSizeAndState`, and call `setMeasuredDimension`. Allocate paints, paths and shaders once, compute size-dependent geometry in `onSizeChanged`, and keep `onDraw` free of allocations. Respect padding: users of your view will set it.

#### Saving state

Views save state into a `SparseArray<Parcelable>` keyed by **view id**. Activity and Fragment state saving calls `dispatchSaveInstanceState` down the tree; each view with an id and `isSaveEnabled` puts its `onSaveInstanceState()` result into the array under its id, and on restore receives it back. So a custom view that holds user-visible state (a selected segment, a slider value) should:

1. Return a `BaseSavedState` subclass from `onSaveInstanceState()` that wraps `super.onSaveInstanceState()` and adds its own fields.
2. Unwrap it in `onRestoreInstanceState()`.
3. Require an id: views without an id are skipped.

Compound views have a subtle bug: if the same compound view appears twice on a screen, both copies contain children with the same ids (`R.id.title`), so their children overwrite each other's state in the shared array and both restore the last one saved. The fix is to override `dispatchSaveInstanceState` and `dispatchRestoreInstanceState` to call `dispatchFreezeSelfOnly` and `dispatchThawSelfOnly`, and to save the children's states inside the parent's own saved state.

#### Accessibility

A custom view that draws its own content is invisible to TalkBack unless you describe it. At minimum set `contentDescription` or `stateDescription` and use `ViewCompat.setAccessibilityDelegate` to expose role and actions. For views with several interactive regions drawn on one canvas (a chart with tappable bars), extend `ExploreByTouchHelper` to expose each region as a virtual view.

### Compound views

A compound view groups existing views behind one class and one API, for example a `LabelledSwitch` with a title, subtitle and switch. Typical structure: extend the container you want (often `ConstraintLayout` or `LinearLayout`), inflate a layout whose root is `<merge>` into `this`, read custom attributes, and expose typed properties. The `<merge>` root avoids an extra level: without it, the compound view would contain a second container with the same role.

### From findViewById to ViewBinding

| Approach | How it works | Status in 2026 |
| --- | --- | --- |
| `findViewById` | Walks the tree by id at runtime, returns `View` or a generic `T` | Still works; verbose, no null safety for ids from other layouts |
| Butter Knife | Annotation processor generated binding code | Deprecated by its author in favour of ViewBinding |
| Kotlin synthetics (`kotlin-android-extensions`) | Compiler plugin made ids look like properties, cached lookups per Activity or Fragment | Deprecated in Kotlin 1.4.20 and removed in Kotlin 1.8 |
| ViewBinding | Gradle generates a binding class per layout with a typed, null-safe field per view with an id | The standard for View code |
| DataBinding | ViewBinding plus expressions in XML, binding adapters, observable data, two-way binding | Supported, still uses annotation processing (kapt in Kotlin modules), heavier |

**Why synthetics were removed.** They exposed every id in every layout as a global-looking property with no compile-time link to the layout actually inflated, so code could reference a view from another layout and crash with a `NullPointerException` at runtime. The cache behaved surprisingly in custom views and RecyclerView view holders, and the plugin only worked with Kotlin.

**Why ViewBinding.** It generates a class per layout (`ActivityMainBinding`), with a field for each view with an id, typed exactly. A view that exists only in some configurations (`layout-land` has it, `layout` does not) becomes a nullable field, so the compiler forces you to handle it. There is no reflection and no annotation processor; the cost is a small generated class per layout.

**DataBinding** adds a layout expression language: `android:text="@{viewModel.title}"`, `@BindingAdapter`s and two-way `@={}`. It moves logic into XML where it is hard to test and debug, and it slows builds because it needs an annotation processor. With AGP 9's built-in Kotlin, modules still on kapt must switch to the `com.android.legacy-kapt` plugin. Most teams now use ViewBinding with observing state in Kotlin (`repeatOnLifecycle` and `collect`), and keep DataBinding only where it already exists.

## Code examples

### A flat list row with ConstraintLayout

```xml
<?xml version="1.0" encoding="utf-8"?>
<androidx.constraintlayout.widget.ConstraintLayout
    xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:app="http://schemas.android.com/apk/res-auto"
    android:layout_width="match_parent"
    android:layout_height="wrap_content"
    android:padding="16dp">

    <!-- Fixed-size avatar: never changes size when the image loads. -->
    <ImageView
        android:id="@+id/avatar"
        android:layout_width="48dp"
        android:layout_height="48dp"
        android:importantForAccessibility="no"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toTopOf="parent" />

    <!-- 0dp: fill between the avatar and the timestamp. -->
    <TextView
        android:id="@+id/title"
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_marginStart="12dp"
        android:layout_marginEnd="8dp"
        android:ellipsize="end"
        android:maxLines="1"
        android:textAppearance="?attr/textAppearanceTitleMedium"
        app:layout_constraintEnd_toStartOf="@id/time"
        app:layout_constraintStart_toEndOf="@id/avatar"
        app:layout_constraintTop_toTopOf="@id/avatar" />

    <TextView
        android:id="@+id/time"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:textAppearance="?attr/textAppearanceLabelSmall"
        app:layout_constraintBaseline_toBaselineOf="@id/title"
        app:layout_constraintEnd_toEndOf="parent" />

    <TextView
        android:id="@+id/preview"
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_marginTop="4dp"
        android:maxLines="2"
        android:ellipsize="end"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toStartOf="@id/title"
        app:layout_constraintTop_toBottomOf="@id/title" />

    <!-- Hero image with a fixed ratio: height is known before the image arrives. -->
    <ImageView
        android:id="@+id/hero"
        android:layout_width="0dp"
        android:layout_height="0dp"
        android:layout_marginTop="12dp"
        android:scaleType="centerCrop"
        app:layout_constraintDimensionRatio="16:9"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toBottomOf="@id/preview" />

</androidx.constraintlayout.widget.ConstraintLayout>
```

The equivalent with nested layouts would be a vertical `LinearLayout` containing a horizontal `LinearLayout` (avatar plus a vertical `LinearLayout` of title row and preview, where the title row is another horizontal `LinearLayout` with a weighted title), four levels deep. Here every child has one parent.

### A label column that adapts to translations with a Barrier

```xml
<androidx.constraintlayout.widget.ConstraintLayout
    xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:app="http://schemas.android.com/apk/res-auto"
    android:layout_width="match_parent"
    android:layout_height="wrap_content">

    <TextView
        android:id="@+id/labelName"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:text="@string/label_name"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toTopOf="parent" />

    <TextView
        android:id="@+id/labelEmail"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:layout_marginTop="12dp"
        android:text="@string/label_email_address"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toBottomOf="@id/labelName" />

    <!-- Sits at the end of whichever label is widest in the current language. -->
    <androidx.constraintlayout.widget.Barrier
        android:id="@+id/labelsEnd"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        app:barrierDirection="end"
        app:constraint_referenced_ids="labelName,labelEmail" />

    <TextView
        android:id="@+id/valueName"
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_marginStart="16dp"
        app:layout_constraintBaseline_toBaselineOf="@id/labelName"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toEndOf="@id/labelsEnd" />

    <TextView
        android:id="@+id/valueEmail"
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_marginStart="16dp"
        app:layout_constraintBaseline_toBaselineOf="@id/labelEmail"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toEndOf="@id/labelsEnd" />

</androidx.constraintlayout.widget.ConstraintLayout>
```

In English "Name" and "Email address" have one width; in another language or at a larger font scale they can be much wider. A guideline at a fixed 30% would truncate them; the barrier moves with the content.

### A weighted chain instead of nested LinearLayouts

```xml
<androidx.constraintlayout.widget.ConstraintLayout
    xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:app="http://schemas.android.com/apk/res-auto"
    android:layout_width="match_parent"
    android:layout_height="wrap_content">

    <Button
        android:id="@+id/cancel"
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:text="@string/cancel"
        app:layout_constraintEnd_toStartOf="@id/confirm"
        app:layout_constraintHorizontal_chainStyle="spread"
        app:layout_constraintHorizontal_weight="1"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toTopOf="parent" />

    <Button
        android:id="@+id/confirm"
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_marginStart="8dp"
        android:text="@string/confirm"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintHorizontal_weight="2"
        app:layout_constraintStart_toEndOf="@id/cancel"
        app:layout_constraintTop_toTopOf="parent" />

</androidx.constraintlayout.widget.ConstraintLayout>
```

The two buttons constrain to each other in both directions, which forms a chain. With `0dp` widths and weights 1 and 2, the confirm button takes two thirds of the space, as a weighted `LinearLayout` would, without a nested container.

### Deferring a rare panel with ViewStub

```xml
<ViewStub
    android:id="@+id/errorStub"
    android:layout_width="match_parent"
    android:layout_height="wrap_content"
    android:inflatedId="@+id/errorPanel"
    android:layout="@layout/panel_error" />
```

```kotlin
import android.view.View
import android.view.ViewStub
import android.widget.TextView

class ErrorPanelController(private val stub: ViewStub) {

    // Inflated on first use only; afterwards the stub is gone from the tree.
    private val panel: View by lazy(LazyThreadSafetyMode.NONE) { stub.inflate() }

    fun show(message: String) {
        panel.findViewById<TextView>(R.id.errorMessage).text = message
        panel.visibility = View.VISIBLE
    }

    fun hide() {
        // Do not touch the panel if it was never needed: no inflation cost.
        if (stubWasInflated()) panel.visibility = View.GONE
    }

    private fun stubWasInflated(): Boolean = stub.parent == null
}
```

The `lazy` delegate guarantees `inflate()` runs at most once, which avoids the `IllegalStateException` from inflating a stub twice. With ViewBinding, a `ViewStub` appears as a field of type `ViewStub`, and you bind the inflated layout with `PanelErrorBinding.bind(view)` in `setOnInflateListener`.

### A custom view with attributes, padding, state and accessibility

```xml
<!-- res/values/attrs.xml -->
<resources>
    <declare-styleable name="RatingBarView">
        <attr name="maxRating" format="integer" />
        <attr name="rating" format="integer" />
        <attr name="starColor" format="color" />
        <attr name="starSpacing" format="dimension" />
    </declare-styleable>
</resources>
```

```kotlin
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.os.Parcel
import android.os.Parcelable
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import androidx.core.content.withStyledAttributes
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

class RatingBarView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0, // safe here: View itself has no default style to lose
) : View(context, attrs, defStyleAttr) {

    var maxRating = 5
        set(value) {
            require(value > 0)
            field = value
            rating = rating.coerceAtMost(value)
            updateStateDescription()
            rebuildStarPath() // star size can change even if the view's size does not
            requestLayout() // desired width depends on the number of stars
            invalidate()
        }

    var rating = 0
        set(value) {
            val clamped = value.coerceIn(0, maxRating)
            if (field == clamped) return
            field = clamped
            invalidate() // size unchanged, only drawing changes
            updateStateDescription()
            onRatingChanged?.invoke(clamped)
        }

    var onRatingChanged: ((Int) -> Unit)? = null

    private var starSpacing = 0f
    private val starSizePx = 24f * resources.displayMetrics.density
    private val filledPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val emptyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2f * resources.displayMetrics.density
    }
    private val starPath = Path() // rebuilt when the star size changes, reused in onDraw

    init {
        context.withStyledAttributes(attrs, R.styleable.RatingBarView, defStyleAttr, 0) {
            maxRating = getInt(R.styleable.RatingBarView_maxRating, 5)
            rating = getInt(R.styleable.RatingBarView_rating, 0)
            val colour = getColor(R.styleable.RatingBarView_starColor, 0xFFFFB300.toInt())
            filledPaint.color = colour
            emptyPaint.color = colour
            starSpacing = getDimension(R.styleable.RatingBarView_starSpacing, 4f * resources.displayMetrics.density)
        }
        isClickable = true
        isFocusable = true
        updateStateDescription()
        installAccessibilityActions()
    }

    private fun updateStateDescription() {
        stateDescription = "$rating of $maxRating stars"
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val desiredW = (maxRating * starSizePx + (maxRating - 1) * starSpacing).toInt() +
            paddingLeft + paddingRight
        val desiredH = starSizePx.toInt() + paddingTop + paddingBottom
        setMeasuredDimension(
            resolveSize(desiredW, widthMeasureSpec),
            resolveSize(desiredH, heightMeasureSpec),
        )
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) = rebuildStarPath()

    private fun rebuildStarPath() {
        // Build a star centred at the origin, not in onDraw.
        val r = min(starSize(), (height - paddingTop - paddingBottom).toFloat()) / 2f
        starPath.reset()
        for (i in 0 until 10) {
            val radius = if (i % 2 == 0) r else r * 0.45f
            val angle = Math.toRadians((i * 36 - 90).toDouble())
            val x = (radius * cos(angle)).toFloat()
            val y = (radius * sin(angle)).toFloat()
            if (i == 0) starPath.moveTo(x, y) else starPath.lineTo(x, y)
        }
        starPath.close()
    }

    override fun onDraw(canvas: Canvas) {
        val step = starSize() + starSpacing
        val cy = paddingTop + (height - paddingTop - paddingBottom) / 2f
        for (i in 0 until maxRating) {
            val cx = paddingLeft + i * step + starSize() / 2f
            canvas.save()
            canvas.translate(cx, cy)
            canvas.drawPath(starPath, if (i < rating) filledPaint else emptyPaint)
            canvas.restore()
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!isEnabled) return false
        if (event.actionMasked == MotionEvent.ACTION_UP) {
            val step = starSize() + starSpacing
            val index = ((event.x - paddingLeft) / step).toInt()
            rating = (index + 1).coerceIn(1, maxRating)
            performClick()
        }
        return true
    }

    override fun performClick(): Boolean = super.performClick()

    private fun starSize(): Float {
        val available = width - paddingLeft - paddingRight - (maxRating - 1) * starSpacing
        return min(starSizePx, available / maxRating)
    }

    private fun installAccessibilityActions() {
        ViewCompat.setAccessibilityDelegate(this, object : AccessibilityDelegateCompat() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = "android.widget.RatingBar"
                info.addAction(AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_SCROLL_FORWARD)
                info.addAction(AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_SCROLL_BACKWARD)
            }

            override fun performAccessibilityAction(host: View, action: Int, args: android.os.Bundle?): Boolean =
                when (action) {
                    AccessibilityNodeInfoCompat.ACTION_SCROLL_FORWARD -> { rating += 1; true }
                    AccessibilityNodeInfoCompat.ACTION_SCROLL_BACKWARD -> { rating -= 1; true }
                    else -> super.performAccessibilityAction(host, action, args)
                }
        })
    }

    // State saving: requires the view to have an id in the layout.
    override fun onSaveInstanceState(): Parcelable =
        SavedState(super.onSaveInstanceState()).also { it.rating = rating }

    override fun onRestoreInstanceState(state: Parcelable?) {
        if (state !is SavedState) return super.onRestoreInstanceState(state)
        super.onRestoreInstanceState(state.superState)
        rating = state.rating
    }

    private class SavedState : BaseSavedState {
        var rating = 0

        constructor(superState: Parcelable?) : super(superState)
        private constructor(source: Parcel) : super(source) { rating = source.readInt() }

        override fun writeToParcel(out: Parcel, flags: Int) {
            super.writeToParcel(out, flags)
            out.writeInt(rating)
        }

        companion object {
            @JvmField
            val CREATOR = object : Parcelable.Creator<SavedState> {
                override fun createFromParcel(source: Parcel) = SavedState(source)
                override fun newArray(size: Int) = arrayOfNulls<SavedState>(size)
            }
        }
    }
}
```

Points an interviewer looks for: setters choose `invalidate()` or `requestLayout()` deliberately, attributes are read with a recycled `TypedArray`, padding is respected, the path is built only when the star size can change, `onDraw` allocates nothing, the click is routed through `performClick()` (lint's `ClickableViewAccessibility` check), TalkBack gets a role, a state description and adjust actions, and state survives rotation and process death because it goes through `BaseSavedState`. `stateDescription` needs API 30; on older devices use `ViewCompat.setStateDescription`. `MotionEvent` handling is covered in the touch events topic.

### A compound view with merge and safe state for duplicate instances

```xml
<!-- res/layout/view_labelled_switch.xml -->
<merge xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools"
    tools:parentTag="androidx.constraintlayout.widget.ConstraintLayout">

    <TextView
        android:id="@+id/title"
        android:layout_width="0dp"
        android:layout_height="wrap_content" />

    <com.google.android.material.materialswitch.MaterialSwitch
        android:id="@+id/toggle"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content" />
</merge>
```

```kotlin
import android.content.Context
import android.os.Parcelable
import android.util.AttributeSet
import android.util.SparseArray
import android.view.LayoutInflater
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.constraintlayout.widget.ConstraintSet
import androidx.core.content.withStyledAttributes
import androidx.core.os.bundleOf
import android.os.Bundle
import com.example.databinding.ViewLabelledSwitchBinding

class LabelledSwitch @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : ConstraintLayout(context, attrs) {

    // merge root: children are added straight into this ConstraintLayout.
    private val binding = ViewLabelledSwitchBinding.inflate(LayoutInflater.from(context), this)

    var title: CharSequence
        get() = binding.title.text
        set(value) { binding.title.text = value }

    var isChecked: Boolean
        get() = binding.toggle.isChecked
        set(value) { binding.toggle.isChecked = value }

    init {
        context.withStyledAttributes(attrs, R.styleable.LabelledSwitch) {
            title = getText(R.styleable.LabelledSwitch_title) ?: ""
        }
        ConstraintSet().apply {
            clone(this@LabelledSwitch)
            connect(R.id.title, ConstraintSet.START, ConstraintSet.PARENT_ID, ConstraintSet.START)
            connect(R.id.title, ConstraintSet.END, R.id.toggle, ConstraintSet.START)
            centerVertically(R.id.title, ConstraintSet.PARENT_ID)
            connect(R.id.toggle, ConstraintSet.END, ConstraintSet.PARENT_ID, ConstraintSet.END)
            centerVertically(R.id.toggle, ConstraintSet.PARENT_ID)
        }.applyTo(this)
        binding.title.setOnClickListener { binding.toggle.toggle() }
    }

    // Two LabelledSwitch instances share child ids (R.id.toggle). Without this,
    // both would write their switch state under the same key and restore the same value.
    override fun dispatchSaveInstanceState(container: SparseArray<Parcelable>) {
        dispatchFreezeSelfOnly(container)
    }

    override fun dispatchRestoreInstanceState(container: SparseArray<Parcelable>) {
        dispatchThawSelfOnly(container)
    }

    override fun onSaveInstanceState(): Parcelable =
        bundleOf(KEY_SUPER to super.onSaveInstanceState(), KEY_CHECKED to isChecked)

    override fun onRestoreInstanceState(state: Parcelable?) {
        if (state is Bundle) {
            super.onRestoreInstanceState(state.getParcelableCompat(KEY_SUPER))
            isChecked = state.getBoolean(KEY_CHECKED)
        } else {
            super.onRestoreInstanceState(state)
        }
    }

    @Suppress("DEPRECATION")
    private fun Bundle.getParcelableCompat(key: String): Parcelable? = getParcelable(key)

    private companion object {
        const val KEY_SUPER = "super"
        const val KEY_CHECKED = "checked"
    }
}
```

`tools:parentTag` lets the layout editor preview a `merge` file as if it were inside a `ConstraintLayout`. The binding's `inflate(inflater, parent)` overload for `merge` layouts attaches the children to the parent. Each compound view instance needs its own id in the screen layout for its state to be saved.

### ViewBinding in a Fragment without leaking views

```kotlin
import android.os.Bundle
import android.view.View
import androidx.fragment.app.Fragment
import androidx.fragment.app.viewModels
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch
import com.example.databinding.FragmentProfileBinding

class ProfileFragment : Fragment(R.layout.fragment_profile) {

    private var _binding: FragmentProfileBinding? = null
    // Valid only between onViewCreated and onDestroyView.
    private val binding get() = checkNotNull(_binding)

    private val viewModel: ProfileViewModel by viewModels()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        _binding = FragmentProfileBinding.bind(view)
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.state.collect { state ->
                    binding.name.text = state.name
                    binding.bio.text = state.bio
                }
            }
        }
    }

    override fun onDestroyView() {
        super.onDestroyView()
        // The fragment outlives its view on the back stack; drop the reference to the old tree.
        _binding = null
    }
}
```

A fragment on the back stack keeps its instance but destroys its view. Holding the binding after `onDestroyView` retains the whole old view tree (and through it the Activity context) until the fragment is destroyed, which LeakCanary reports as a leak. Fragment lifecycles are covered in the Android Fundamentals section.

## Pitfalls and interview traps

> [!TRAP]
> **"ConstraintLayout is always faster than nested layouts."** It removes nesting, which removes multiplied measure passes, but it solves a constraint system on every layout. For a two or three view row, `LinearLayout` or `FrameLayout` is cheaper. ConstraintLayout pays off when it replaces several levels, and `wrap_content` chains or ratios can still measure children twice.

> [!TRAP]
> **"`match_parent` works inside ConstraintLayout."** It is not supported for children. Use `0dp` (match constraints) with constraints to both sides. `match_parent` may appear to work in some cases but ignores constraints and margins in ways that break on other screen sizes.

> [!TRAP]
> **"`@JvmOverloads` with `defStyleAttr = 0` is the standard custom view constructor."** It is fine when extending `View` or a plain `ViewGroup`, but on a subclass of a styled widget (`Button`, `TextView`, `MaterialCardView`) it discards the theme's default style. Pass the widget's default style attribute or write the constructors explicitly.

> [!WARNING]
> Forgetting to recycle a `TypedArray` leaks pooled resources and lint flags it with `Recycle`. Use `withStyledAttributes {}` or `use {}` so it is recycled even when reading throws.

> [!TRAP]
> **"Custom views save their own state automatically."** Only views with an id and `isSaveEnabled` participate, and only the state they explicitly return from `onSaveInstanceState`. A custom view without an id, or one that only stores fields, loses its state on rotation and process death.

> [!WARNING]
> Two instances of the same compound view on one screen share child ids, so they overwrite each other's saved state and both restore the last one saved. Override `dispatchSaveInstanceState` and `dispatchRestoreInstanceState` with `dispatchFreezeSelfOnly` and `dispatchThawSelfOnly`, and save children's state through the parent.

> [!TRAP]
> **"`ViewStub` can be shown and hidden like any view."** It can be inflated once. After `inflate()` it removes itself from the parent, and calling `inflate()` again throws. Keep the inflated view, or check whether the stub still has a parent.

> [!WARNING]
> Holding a Fragment's binding after `onDestroyView` keeps the old view tree alive while the fragment sits on the back stack. Null it out in `onDestroyView`, or use a delegate that clears it with the view lifecycle.

> [!TRAP]
> **"`<merge>` can be used anywhere."** A `merge` layout has no root view, so it must be inflated into a parent with `attachToRoot = true`, and it cannot be the root of an Activity layout that needs its own attributes. Inflating it with a null parent throws `InflateException`.

## Interview questions

### Q1. How does layout inflation work, and why can it be slow?

`LayoutInflater` walks AAPT2's compiled binary XML. For each tag it first asks the `Factory2` chain (AppCompat and Material swap framework widgets for compat versions there), otherwise creates the class by name with a cached reflective call to the `(Context, AttributeSet)` constructor. It then asks the parent to generate `LayoutParams` from the same attributes, recurses into children and adds the view. Cost grows with view count, with work in constructors (theme resolution, drawable loading, custom view setup) and with deep nesting. It is slow on the main thread mostly in list rows created during scroll and on first screen load. Fixes are fewer, flatter views, `ViewStub` for rare UI, avoiding heavy constructors, and for specific cases `AsyncLayoutInflater` or pre-inflating rows into a `RecycledViewPool`.

### Q2. When would you use FrameLayout, LinearLayout and ConstraintLayout?

`FrameLayout` for one child or stacked overlays: it is the cheapest container and the standard fragment host. `LinearLayout` for a short row or column of a few items, ideally without weights, or with weights and `0dp` when proportional sizing is needed and the layout is not nested. `ConstraintLayout` when a screen or row would otherwise need several nested containers, when items need to align to each other across groups (baselines, barriers), or when proportions and ratios matter. I avoid `RelativeLayout` in new code because it always measures twice. The decision is about nesting depth and measure passes, not about which container is "modern".

### Q3. What does `layout_weight` do, and why set the dimension to `0dp`?

`layout_weight` distributes the leftover space along the `LinearLayout`'s orientation in proportion to each child's weight. With `0dp` in the weight axis, the child's size comes only from its share of the space. When the `LinearLayout` is exactly sized in that axis, it can then skip weighted children in the first measure pass and measure them once with their final size. With `wrap_content`, the child is measured for its content first and again with its share added, which doubles the work and also makes the result depend on content, so equal weights no longer mean equal widths. `weightSum` fixes the total if some children may be `GONE`.

### Q4. Explain `0dp`, `wrap_content` and `constrainedWidth` in ConstraintLayout.

`0dp` means match constraints: the view fills the space between its two constraints in that axis, minus margins. It can be refined with percent, min, max and dimension ratio. `wrap_content` sizes the view to its content, and constraints only position it, so long content can overflow its constraints, for example a long title pushing past a timestamp. `app:layout_constrainedWidth="true"` keeps `wrap_content` behaviour while the content is short but clamps the view to its constraints when it grows, which is the right setting for a label that should wrap or ellipsize only when needed. `match_parent` is not supported for children.

### Q5. What are chains, and what styles do they support?

A chain is a group of views linked to each other in both directions along one axis, with the ends constrained to the parent or other views. The first view (the head) sets the style. `spread` distributes free space evenly around all views, `spread_inside` pins the outer views to the ends and spreads the rest, and `packed` groups them together with the head's bias controlling position. With `0dp` members and `layout_constraintHorizontal_weight`, a spread chain behaves like a weighted `LinearLayout`. Chains are how you get button bars, centred groups and equal columns in a flat ConstraintLayout.

### Q6. What is the difference between a Guideline and a Barrier?

A Guideline is an invisible line at a fixed position: a dp offset from the start or end, or a percentage of the parent. It never moves with content. A Barrier is an invisible line placed at the extreme edge of a set of referenced views, in a given direction, so it moves when those views change size. Use a guideline for layout structure ("content starts at 16% of the width"), and a barrier when a column must clear the widest of several views of unknown width, such as translated labels or optional badges. Both are views that are not drawn; neither adds a nesting level.

### Q7. What are `include`, `merge` and `ViewStub`, and when do you use each?

`<include>` inserts another layout file, for reuse of blocks such as a toolbar or an empty state, and can override the root's id and layout attributes. `<merge>` is a root tag that adds its children directly into the parent it is inflated into, removing a redundant level, typically in included layouts and compound views whose root would duplicate the parent container. `ViewStub` is a zero-size invisible placeholder that inflates its layout only on `inflate()` or when made visible, then replaces itself in the tree. Use it for UI that most sessions never show: error panels, onboarding overlays, rare dialogs inside a screen. A stub inflates once.

### Q8. How do you write a custom View properly?

I start by asking whether composition of existing views is enough; a custom view is justified for custom drawing, special interaction, or a design-system component with a stable API. Then: constructors that preserve default styles, custom attributes declared with `declare-styleable` and read once with a recycled `TypedArray`, `onMeasure` that handles all three spec modes and includes padding, size-dependent objects built in `onSizeChanged`, `onDraw` without allocations, setters that call `invalidate()` or `requestLayout()` depending on what changed, touch handling that calls `performClick()`, state saved through `BaseSavedState`, and accessibility through a delegate or `ExploreByTouchHelper`. I also add a layout preview with `tools:` attributes and a screenshot test.

> [!SENIOR]
> At lead level, mention that a custom view is a public API for the team: give it typed Kotlin properties rather than raw attribute access, document which setters trigger layout, keep it stateless where possible (state hoisted to the screen), and plan its Compose equivalent. In 2026, a new design-system component is usually built in Compose first and exposed to View screens through `ComposeView`, not the other way round.

### Q9. What is the attribute resolution order for a custom view?

From highest to lowest priority: the attribute set directly on the XML tag; the attribute in the `style` set on the tag; the attribute in the style that the theme references through `defStyleAttr`; the attribute in `defStyleRes`, which is used only when `defStyleAttr` is 0 or the theme does not define it; and finally the value set directly in the theme. `obtainStyledAttributes(attrs, styleable, defStyleAttr, defStyleRes)` performs exactly this lookup. This is why design systems define a theme attribute per component (for example `chipStyle`) and pass it as `defStyleAttr`: an app can restyle every instance through the theme while individual screens can still override per tag.

### Q10. Why is `@JvmOverloads` dangerous in custom view constructors?

`@JvmOverloads` generates the two-argument constructor by calling the three-argument one with the default value you wrote, usually `defStyleAttr = 0`. For a direct subclass of `View` or a neutral `ViewGroup` that is harmless. For a subclass of a widget with a default style, such as `AppCompatButton` whose two-argument constructor passes `R.attr.buttonStyle`, passing `0` skips the theme's button style. The result is a "button" with no background, wrong padding and wrong text appearance. Fix it by passing the right attribute as the default (`defStyleAttr: Int = androidx.appcompat.R.attr.buttonStyle`, or the Material equivalent) or by writing the constructors explicitly.

### Q11. How does a view save and restore its state, and what can go wrong?

When an Activity saves state, the window calls `dispatchSaveInstanceState` down the tree with a `SparseArray<Parcelable>`. Each view that has an id and `isSaveEnabled` stores the result of its `onSaveInstanceState()` under its id. On restore, the same array is dispatched and each view receives its own entry. Things that go wrong: views without ids lose state; custom views that do not override `onSaveInstanceState` lose their fields; two views with the same id in one hierarchy (typically two instances of a compound view) overwrite each other; and saved state that is too big contributes to `TransactionTooLargeException`, since the whole bundle crosses Binder. The fix for duplicates is `dispatchFreezeSelfOnly` and saving children through the parent.

### Q12. What is a compound view and how would you build one?

A compound view wraps several existing views behind one class with a typed API, such as a settings row with a title, summary and switch. I extend the container that matches the layout (often `ConstraintLayout`), inflate a layout whose root is `<merge>` into `this` so there is no redundant container, read custom attributes for the initial configuration, and expose properties and listeners instead of the inner views. I make the whole row the touch target, handle state saving so duplicate instances do not collide, and set accessibility so TalkBack reads it as one element with a role (for example by making the row checkable and announcing the switch state). Unlike a custom view, it reuses existing measurement and drawing, so it is quicker to build but costs more views per instance.

### Q13. Why were Kotlin synthetics removed, and why is ViewBinding preferred?

Kotlin synthetics (the `kotlin-android-extensions` plugin) let you write `title.text = ...` by importing every id of a layout as a property. They were deprecated in Kotlin 1.4.20 and removed in Kotlin 1.8. The problems were that nothing tied an import to the layout actually inflated, so referencing a view from another layout compiled and crashed at runtime, nullability was invisible, the caching mechanism behaved surprisingly outside Activities and Fragments, and it only worked with Kotlin. ViewBinding generates a class per layout with a typed field per view with an id. It is null-safe (views missing in some configurations are nullable), type-safe, uses no reflection and no annotation processor, and works from Java too. The small cost is a generated class per layout and the binding lifecycle in fragments.

### Q14. When would you still choose DataBinding?

Rarely in new code. DataBinding adds an expression language in XML, binding adapters, observable fields and two-way binding. Its benefits are less boilerplate for forms and automatic updates from observable data. Its costs are logic hidden in XML that is hard to test and debug, slower builds because it relies on annotation processing (kapt in Kotlin modules, with no KSP processor; AGP 9 with built-in Kotlin needs the `com.android.legacy-kapt` plugin for kapt), and cryptic generated-code errors. With ViewBinding plus a `StateFlow` collected in `repeatOnLifecycle`, the same screens are clear Kotlin. I keep DataBinding where a large existing codebase depends on it and migrate screens to Compose rather than to another XML binding technology.

### Q15. Your list row layout has five levels of nesting. How do you refactor it, and how do you prove it helped?

First I capture a baseline: Macrobenchmark scroll with `FrameTimingMetric`, or a Perfetto trace looking at `RV onBindViewHolder`, `RV onCreateViewHolder` and inflation slices, plus Layout Inspector to see the hierarchy and spot weighted LinearLayouts and RelativeLayouts. Then I rebuild the row as one `ConstraintLayout`: chains for weighted rows, barriers for label columns, baseline constraints instead of wrapper rows, ratio constraints for images so their height is known before loading, and `ViewStub` for rarely shown badges. I also remove backgrounds that cause overdraw. Then I run the same benchmark. Success means fewer frames over the deadline at the 90th and 99th percentile and shorter bind and create sections, not only a flatter tree in the inspector.

> [!SENIOR]
> The lead-level addition is to ask whether to refactor the row at all. If the screen is scheduled for Compose migration this quarter, flattening the XML may be wasted work; writing the row in Compose inside the existing `RecyclerView` (through `ComposeView` items) or migrating the list to `LazyColumn` may deliver the performance and the migration together.

### Q16. How do you make a custom-drawn view accessible?

A view that draws its own content exposes nothing to TalkBack by default. For a single-purpose control, I set a role and state with an `AccessibilityDelegateCompat` (class name such as `android.widget.SeekBar`, `stateDescription`, range info) and add custom actions (increment, decrement) so it can be operated without precise touches. For a view with several interactive regions on one canvas, such as a chart, I extend `ExploreByTouchHelper`, map touch coordinates to virtual view ids, and provide a description and bounds for each region. I also make sure the view is focusable, has a minimum 48dp touch target, responds to keyboard and D-pad events, and respects font scale. I verify with TalkBack and the Accessibility Scanner.

### Q17. What is `CoordinatorLayout` and how do Behaviors work?

`CoordinatorLayout` is a `ViewGroup` that stacks children much like a `FrameLayout` and lets direct children react to each other through `CoordinatorLayout.Behavior`s. A Behavior can declare dependencies on sibling views (`layoutDependsOn`, `onDependentViewChanged`), take part in nested scrolling (`onStartNestedScroll`, `onNestedPreScroll`) and customise layout and touch. Material components ship Behaviors: `AppBarLayout.ScrollingViewBehavior` positions scrolling content below a collapsing app bar, `FloatingActionButton` moves out of the way of a `Snackbar`, and `BottomSheetBehavior` turns a child into a bottom sheet. It is powerful but adds complexity to touch and layout; in Compose the same results come from `Scaffold`, nested scroll connections and `TopAppBarScrollBehavior`.

## Problem solving

### Problem 1: Flatten a nested profile header

You inherit this header used at the top of a profile screen and in a list of contacts:

```xml
<LinearLayout android:orientation="vertical" ...>
    <RelativeLayout ...>
        <ImageView android:id="@+id/avatar" android:layout_alignParentStart="true" ... />
        <LinearLayout android:orientation="vertical"
            android:layout_toEndOf="@id/avatar" ...>
            <LinearLayout android:orientation="horizontal" ...>
                <TextView android:id="@+id/name"
                    android:layout_width="0dp" android:layout_weight="1" ... />
                <ImageView android:id="@+id/verified" ... />
            </LinearLayout>
            <TextView android:id="@+id/handle" ... />
        </LinearLayout>
    </RelativeLayout>
    <TextView android:id="@+id/bio" ... />
</LinearLayout>
```

Rewrite it flat and explain the measure-cost change.

#### Solution

```xml
<androidx.constraintlayout.widget.ConstraintLayout
    xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:app="http://schemas.android.com/apk/res-auto"
    android:layout_width="match_parent"
    android:layout_height="wrap_content"
    android:padding="16dp">

    <ImageView
        android:id="@+id/avatar"
        android:layout_width="56dp"
        android:layout_height="56dp"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toTopOf="parent" />

    <!-- Packed chain: name and badge sit together; the name shrinks before the badge. -->
    <TextView
        android:id="@+id/name"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:layout_marginStart="12dp"
        android:ellipsize="end"
        android:maxLines="1"
        app:layout_constrainedWidth="true"
        app:layout_constraintEnd_toStartOf="@id/verified"
        app:layout_constraintHorizontal_bias="0"
        app:layout_constraintHorizontal_chainStyle="packed"
        app:layout_constraintStart_toEndOf="@id/avatar"
        app:layout_constraintTop_toTopOf="@id/avatar" />

    <ImageView
        android:id="@+id/verified"
        android:layout_width="16dp"
        android:layout_height="16dp"
        android:layout_marginStart="4dp"
        app:layout_constraintBottom_toBottomOf="@id/name"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toEndOf="@id/name"
        app:layout_constraintTop_toTopOf="@id/name" />

    <TextView
        android:id="@+id/handle"
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toStartOf="@id/name"
        app:layout_constraintTop_toBottomOf="@id/name" />

    <!-- Bio goes below whichever is lower: the avatar or the handle. -->
    <androidx.constraintlayout.widget.Barrier
        android:id="@+id/headerBottom"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        app:barrierDirection="bottom"
        app:constraint_referenced_ids="avatar,handle" />

    <TextView
        android:id="@+id/bio"
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_marginTop="12dp"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toBottomOf="@id/headerBottom" />

</androidx.constraintlayout.widget.ConstraintLayout>
```

Before: the `RelativeLayout` measured its children twice, the inner vertical `LinearLayout` measured the horizontal row, and the weighted `name` was measured again within that row, so `name` could be measured four or more times per traversal across four containers. After: one container, six views, and each view is typically measured once or twice (the packed chain with `constrainedWidth` may measure `name` twice to clamp it). The barrier handles the case where a long handle pushes below the avatar, which the old layout handled by nesting. The badge stays next to the name instead of being pushed to the far end, which the weighted version could not do without more nesting. Verify with Layout Inspector and a scroll benchmark in the contacts list.

### Problem 2: Build a "progress ring" view that respects any size

Design a `ProgressRingView` with attributes for stroke width, track colour and progress colour, a `progress` property from 0 to 1, a sensible default size, and smooth updates when progress changes 60 times a second during a download. Explain your choices.

#### Solution

```kotlin
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import androidx.core.content.withStyledAttributes
import kotlin.math.min

class ProgressRingView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = R.attr.progressRingStyle, // theme-level default style
) : View(context, attrs, defStyleAttr) {

    private val density = resources.displayMetrics.density
    private val defaultSizePx = (40 * density).toInt()

    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val progressPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val arcBounds = RectF() // computed in onSizeChanged, reused in onDraw

    var progress: Float = 0f
        set(value) {
            val clamped = value.coerceIn(0f, 1f)
            if (field == clamped) return
            field = clamped
            invalidate() // size never depends on progress
            updateStateDescription()
        }

    init {
        context.withStyledAttributes(attrs, R.styleable.ProgressRingView, defStyleAttr, 0) {
            val stroke = getDimension(R.styleable.ProgressRingView_ringStrokeWidth, 4 * density)
            trackPaint.strokeWidth = stroke
            progressPaint.strokeWidth = stroke
            trackPaint.color = getColor(R.styleable.ProgressRingView_ringTrackColor, 0x33000000)
            progressPaint.color = getColor(R.styleable.ProgressRingView_ringProgressColor, 0xFF3D5AFE.toInt())
            progress = getFloat(R.styleable.ProgressRingView_ringProgress, 0f)
        }
        updateStateDescription() // the setter skips the initial 0
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    private fun updateStateDescription() {
        stateDescription = "${(progress * 100).toInt()} percent"
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val desiredW = defaultSizePx + paddingLeft + paddingRight
        val desiredH = defaultSizePx + paddingTop + paddingBottom
        val w = resolveSize(desiredW, widthMeasureSpec)
        val h = resolveSize(desiredH, heightMeasureSpec)
        setMeasuredDimension(w, h)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        val contentW = w - paddingLeft - paddingRight
        val contentH = h - paddingTop - paddingBottom
        val diameter = min(contentW, contentH).toFloat()
        val inset = progressPaint.strokeWidth / 2f // keep the stroke inside the bounds
        val left = paddingLeft + (contentW - diameter) / 2f + inset
        val top = paddingTop + (contentH - diameter) / 2f + inset
        arcBounds.set(left, top, left + diameter - 2 * inset, top + diameter - 2 * inset)
    }

    override fun onDraw(canvas: Canvas) {
        canvas.drawArc(arcBounds, 0f, 360f, false, trackPaint)
        canvas.drawArc(arcBounds, -90f, 360f * progress, false, progressPaint)
    }
}
```

Choices and trade-offs:

- **Measure**: a 40dp default with `resolveSize` works in fixed, `wrap_content` and `match_parent` parents, and padding is included. The ring is centred in non-square bounds, so a `0dp` width in a chain does not stretch it into an ellipse.
- **Updates**: `progress` only calls `invalidate()`, which re-records one small display list. At 60 updates a second that is cheap, and several updates within one frame still produce one draw.
- **No allocation in `onDraw`**: paints and bounds are fields; bounds are recomputed only on size change.
- **Theming**: `defStyleAttr = R.attr.progressRingStyle` lets a theme set defaults for all rings; `@JvmOverloads` is safe because the default is a real attribute, not 0.
- **Accessibility**: a state description in percent (API 30; use `ViewCompat.setStateDescription` below that).
- **Alternative**: Material's `CircularProgressIndicator` already does this; build a custom view only if the design needs something it cannot do. If the screen is being written in Compose, a `Canvas` composable with `drawArc` replaces this whole class.

### Problem 3: The settings screen that forgets its toggles

A settings screen contains three `LabelledSwitch` compound views (title plus a `SwitchMaterial` with id `@+id/toggle`). After rotation, all three switches show the value of the last one. Explain the bug and two fixes.

#### Solution

During state saving, each view with an id writes its state into one `SparseArray` keyed by id. The three inner switches all have id `R.id.toggle`, so they write to the same key in turn; the last write wins. On restore, all three read the same entry and show the last switch's value.

Fix 1, inside the compound view (preferred, because the component then works wherever it is used): override `dispatchSaveInstanceState` to call `dispatchFreezeSelfOnly(container)` and `dispatchRestoreInstanceState` to call `dispatchThawSelfOnly(container)`, so children no longer save themselves into the shared array, and save the switch state in the compound view's own `onSaveInstanceState` (see the compound view example above). Each compound view instance needs a unique id in the screen layout.

Fix 2, at the screen level: do not rely on view state for settings at all. Settings are app data; the source of truth should be DataStore exposed through a `ViewModel` as a `StateFlow`, and the screen re-renders the toggles from that state after rotation or process death. Set `android:saveEnabled="false"` on the inner switches so a stale restore cannot race the real value.

The senior answer uses both: fix the component so it is safe in any screen, and keep real data out of view state, which only suits transient UI such as scroll position or an unsaved text field.

## Recap

- Inflation reflectively creates every view after AppCompat or Material factories get a chance; view count, depth and constructor work drive its cost.
- `FrameLayout` is cheapest, `LinearLayout` is fine for short unnested rows (weights with `0dp`), `RelativeLayout` always measures twice, and `ConstraintLayout` replaces nesting with constraints.
- In ConstraintLayout use `0dp` instead of `match_parent`, `constrainedWidth` for wrapping text, chains instead of weighted rows, barriers for content-sized columns and ratios for images.
- `include` reuses, `merge` removes a redundant root, `ViewStub` defers rare UI and inflates once.
- Custom views: preserve default styles in constructors, read attributes with a recycled `TypedArray`, handle all spec modes with padding, build geometry in `onSizeChanged`, allocate nothing in `onDraw`, choose `invalidate` or `requestLayout` per setter.
- View state saving is keyed by id; give stateful views ids, implement `BaseSavedState`, and stop compound view children from colliding with `dispatchFreezeSelfOnly`.
- Make custom-drawn views accessible with a delegate, state descriptions, actions or `ExploreByTouchHelper`.
- ViewBinding is the standard; synthetics were removed in Kotlin 1.8; DataBinding still depends on kapt and is best kept only where it already exists.
- ConstraintLayout and the Views toolkit are in maintenance mode; new components are typically written in Compose and bridged into View screens.
