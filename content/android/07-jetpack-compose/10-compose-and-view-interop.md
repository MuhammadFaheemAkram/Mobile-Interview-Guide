---
title: Compose & View Interop
summary: How ComposeView and AndroidView bridge the two toolkits (owners, recomposers, measurement, input, saved state), composition strategies, RecyclerView and Fragment interop, nested scroll and insets across the boundary, theming bridges and a screen-by-screen migration plan.
level: senior
tags: [android, kotlin, compose, interop, views, migration, recyclerview, fragments, composeview, androidview]
checked: 2026-12-23
---

## Overview

Almost every large Android app in 2026 is hybrid. Google announced at I/O 2026 that Android UI development is "Compose first" and that the View toolkit, including Fragments and `RecyclerView`, is in maintenance mode with only critical fixes. Yet most mature codebases still have hundreds of XML layouts, custom Views, Fragments, and SDKs (maps, ads, video players, camera previews) that only ship Views. Interop is how those two worlds coexist while a team migrates, often for years.

There are two directions:

- **Compose inside Views:** `ComposeView` (and `AbstractComposeView`) hosts a composition inside a View hierarchy: an Activity with `setContentView`, a Fragment, a `RecyclerView` item, a `CoordinatorLayout`.
- **Views inside Compose:** `AndroidView`, `AndroidViewBinding` and `AndroidFragment` host Views, XML layouts and Fragments inside a composition.

Interviewers ask about interop for senior roles because it is where theory meets an actual codebase. They want to hear that you know what a `ComposeView` needs from its environment (lifecycle and saved state owners), when its composition is disposed, how measurement and touch cross the boundary, what breaks with nested scrolling and insets, how state and theme are shared, what interop costs at runtime, and how you would plan and sequence a migration of a real app without stopping feature work.

## How it works under the hood

### What a ComposeView actually is

`ComposeView` extends `AbstractComposeView`, a `ViewGroup`. When it is attached to a window and has content, it creates an internal `AndroidComposeView`: the real host that owns the `LayoutNode` tree, the semantics tree, the focus owner, the pointer input dispatcher and the snapshot observer for the three phases. `ComponentActivity.setContent { }` does the same thing: it adds a `ComposeView` as the activity's content view.

```mermaid
flowchart TD
  W["Window decor view"] --> R["View hierarchy: LinearLayout, Fragment container"]
  R --> CV["ComposeView"]
  CV --> ACV["AndroidComposeView: Owner"]
  ACV --> LN["LayoutNode tree"]
  ACV --> SEM["Semantics tree and accessibility delegate"]
  ACV --> AVH["Holder for AndroidView children"]
  AVH --> V["Embedded View, for example MapView"]
  W --> WR["Window Recomposer: one per window"]
  WR -.->|"drives compositions of"| CV
```

Three things it needs from the View tree, found by walking up from the `ComposeView`:

| Owner | Looked up with | Used for | Missing means |
| --- | --- | --- | --- |
| `LifecycleOwner` | `findViewTreeLifecycleOwner()` | The window recomposer, `LocalLifecycleOwner`, lifecycle-aware collection | `IllegalStateException` on attach: ViewTreeLifecycleOwner not found |
| `SavedStateRegistryOwner` | `findViewTreeSavedStateRegistryOwner()` | `rememberSaveable` | `IllegalStateException` on attach, even if nothing uses `rememberSaveable` |
| `ViewModelStoreOwner` | `findViewTreeViewModelStoreOwner()` | `viewModel()`, `hiltViewModel()` through `LocalViewModelStoreOwner` | Crash when a ViewModel is requested |

`ComponentActivity` (and so `AppCompatActivity`) sets all three on its decor view. Fragments set them on the Fragment's root view, with the Fragment's **view** lifecycle as the lifecycle owner. The classic crash happens in windows that nobody set owners on: a `ComposeView` added through `WindowManager` (a floating overlay), a plain `PopupWindow` or a `Dialog` that is not a `ComponentDialog`, or a service-hosted view. The fix is to set the owners yourself on the root view of that window.

### One recomposer per window

Compositions do not each get their own recomposer. The first `ComposeView` in a window lazily creates a **window recomposer** and stores it on the root view; every other `ComposeView` in that window shares it. The recomposer runs on the main thread's frame clock and is tied to the window root's lifecycle: it pauses its frame clock while the lifecycle is below `STARTED` and is cancelled when the lifecycle is destroyed.

Consequences:

- Several `ComposeView`s in one screen do not cost several recomposers, but each is a **separate composition** with its own slot table, its own `LayoutNode` root and its own semantics root. State is not shared between them unless you hoist it outside (a ViewModel).
- When the lifecycle stops, only the frame clock pauses: animations and anything else waiting in `withFrameNanos` stop, so a backgrounded activity does not burn frames on them. Recomposition itself still runs if state changes, which is one reason to collect flows with `collectAsStateWithLifecycle()`.

### Composition lifetime: ViewCompositionStrategy

A `ComposeView` creates its composition when attached with content. When it is **disposed** is configurable, because the right moment differs between an Activity, a Fragment and a `RecyclerView` item.

| Strategy | Disposes when | Use for |
| --- | --- | --- |
| `DisposeOnDetachedFromWindowOrReleasedFromPool` (default) | Detached from the window, except inside a pooling container (`RecyclerView`), where it waits until the container detaches or the item is dropped from the pool | Activities, mixed screens not in a Fragment, `RecyclerView` items |
| `DisposeOnDetachedFromWindow` | Detached from the window | Superseded by the default |
| `DisposeOnViewTreeLifecycleDestroyed` | The `ViewTreeLifecycleOwner` of the window it attaches to is destroyed | `ComposeView` in a Fragment's view |
| `DisposeOnLifecycleDestroyed(lifecycle)` | The given lifecycle is destroyed | When you know the right lifecycle explicitly |

Why Fragments need a different strategy: a Fragment's view can be detached from the window while its view lifecycle is still alive, for example when an exit transition moves the view into an overlay. With the default strategy the composition is disposed on detach and recreated on reattach, losing `remember` state and restarting effects. Tying disposal to the Fragment's view lifecycle fixes that.

```mermaid
stateDiagram-v2
  state "Created, no composition" as Created
  state "Attached and composing" as Active
  state "Detached, composition kept" as Kept
  state "Disposed" as Disposed
  [*] --> Created
  Created --> Active: attached to window with content
  Active --> Kept: detached inside RecyclerView pool or Fragment strategy
  Kept --> Active: reattached
  Active --> Disposed: strategy condition met
  Kept --> Disposed: pool drop or lifecycle destroyed
  Disposed --> Active: attached again, new composition
```

### Measurement across the boundary

The two toolkits measure differently. Views use `MeasureSpec` (mode plus size: `EXACTLY`, `AT_MOST`, `UNSPECIFIED`) and may measure children several times. Compose uses `Constraints` (min and max width and height) and forbids measuring a child twice in one pass.

- **ComposeView** converts the incoming `MeasureSpec`s into `Constraints`: `EXACTLY` gives min = max, `AT_MOST` gives 0 to size, `UNSPECIFIED` gives an **infinite** maximum. That last case is the source of a classic crash: a `ComposeView` with a `LazyColumn` inside a `ScrollView` or a `wrap_content` parent that measures with `UNSPECIFIED`, which throws "Vertically scrollable component was measured with an infinity maximum height constraints".
- **AndroidView** converts the Compose `Constraints` back into `MeasureSpec`s for the embedded View and reports its measured size to the `LayoutNode`. When the View calls `requestLayout()`, the holder invalidates the `AndroidView`'s layout node, so Compose remeasures it on the next frame.

Measurement of wrapped Views can be repeated by the View side (a `RelativeLayout` or weighted `LinearLayout` around a `ComposeView` measures it twice), which in turn measures the composition twice. That is allowed across the boundary but costs time.

### Drawing and input across the boundary

`AndroidView` children are real Views parented under an internal holder inside `AndroidComposeView`. Compose places them according to the layout, and draws them in its own draw pass by calling into the View's `draw` with a canvas aligned to the node, so z-ordering with Compose siblings follows Compose's order. Surface-based Views (`SurfaceView`, which `MapView` and some video players use) render in a separate surface; they can show artefacts with Compose transitions such as alpha or clipping. `TextureView` composes correctly at a higher cost; Media3's `PlayerSurface` composable lets you choose between the two.

Touch goes the other way: Compose hit-tests its tree; when the target is an `AndroidView`, it converts the pointer events back into `MotionEvent`s and dispatches them into the View. If the View calls `requestDisallowInterceptTouchEvent(true)` (a map or a horizontal `RecyclerView` claiming the gesture), Compose ancestors stop intercepting. For raw `MotionEvent` access in Compose, `Modifier.pointerInteropFilter` exists for interop cases only.

Accessibility is bridged too: `AndroidComposeView` has an accessibility delegate that exposes Compose semantics nodes as virtual views, and embedded Views appear as real children in the accessibility tree. Focus traversal across the boundary works for keyboard and D-pad, but mixed screens are where focus order bugs appear, so test them with a keyboard and TalkBack.

### Saved state across the boundary

`rememberSaveable` inside a `ComposeView` saves through the `SavedStateRegistry` of the nearest owner in the view tree (the Activity or Fragment), keyed partly by the `ComposeView`'s **view ID**. Two `ComposeView`s without IDs, or with the same ID, in one hierarchy cannot both restore state. Give each `ComposeView` a unique ID (in XML or in `res/values/ids.xml` for programmatic views). Embedded Views inside `AndroidView` have their own View state; any View that relies on ID-based restoration still needs a unique ID.

### Nested scrolling across the boundary

The View nested scrolling protocol (`NestedScrollingParent3` and `NestedScrollingChild3`) and the Compose one (`NestedScrollConnection`) are bridged in both directions:

- **Cooperating View parent, Compose child** (a `ComposeView` with a `LazyColumn` inside a `CoordinatorLayout` under an `AppBarLayout`): attach `Modifier.nestedScroll(rememberNestedScrollInteropConnection())` to the top-level scrollable composable. Without it, the app bar never collapses because the `CoordinatorLayout` never hears about the scroll.
- **Compose parent, View child** (a `RecyclerView` or `NestedScrollView` inside `AndroidView` under a collapsing Compose toolbar): `AndroidView` acts as a `NestedScrollingParent3` for the View and dispatches into the Compose chain. Nested scrolling must be enabled on the root View with `ViewCompat.setNestedScrollingEnabled(view, true)`.

`RecyclerView` and `ViewPager2` do not implement `NestedScrollingParent3`, so a scrollable composable inside a `RecyclerView` item does not hand off scrolling to the list continuously. Avoid nesting same-direction scrollables across the boundary.

```mermaid
sequenceDiagram
  participant LC as LazyColumn in ComposeView
  participant IC as NestedScrollInteropConnection
  participant CL as CoordinatorLayout
  participant AB as AppBarLayout behavior
  LC->>IC: onPreScroll delta
  IC->>CL: dispatchNestedPreScroll
  CL->>AB: onNestedPreScroll, collapse toolbar
  AB-->>CL: consumed pixels
  CL-->>IC: consumed
  IC-->>LC: consumed offset
  LC->>LC: scroll by remaining delta
```

### Window insets across the boundary

Compose's `WindowInsets` APIs read insets dispatched to the `ComposeView`. In a hybrid screen, Views and `ComposeView`s can each consume insets, and the outcome depends on dispatch order. A `ComposeView` consumes the insets it receives by default; when sibling Views also need them, set `consumeWindowInsets = false` on that `ComposeView` (an extension property on `AbstractComposeView` from foundation-layout). With edge-to-edge enforced for apps targeting API 35+, inset handling on hybrid screens is a common source of double padding or content under the status bar; the adaptive layouts page covers insets in Compose itself.

### Theming bridges

The XML theme (`Theme.Material3.DayNight` or the app's own) and the Compose theme are separate objects. During a migration you need both to look the same:

- **Compose as the source of truth** (preferred): tokens live in Kotlin (or a tokens file generated to Kotlin), and the build also generates XML colour and dimension resources from the same source for remaining Views.
- **XML as the source of truth** (early migration): Compose reads colours from resources with `colorResource(R.color.x)` or reads theme attributes from the `Context`'s theme into a `ColorScheme`. The old Accompanist theme adapter libraries that did this automatically are deprecated, so teams write a small mapping function.

Views inside `AndroidView` are created with `LocalContext.current`, which is the Activity (or a wrapper), so they use the XML theme, not the Compose theme. If the Compose theme can differ from the XML theme (an in-app dark mode that the XML theme does not know), wrap the context with a `ContextThemeWrapper` for the right theme or set colours in the `update` block from `MaterialTheme.colorScheme`.

### Fragments in Compose and Compose in Fragments

- **Compose in a Fragment:** return a `ComposeView` from `onCreateView` with `DisposeOnViewTreeLifecycleDestroyed`. `viewModel()` inside resolves the Fragment as the `ViewModelStoreOwner`, so the Fragment's existing ViewModel is shared.
- **Fragment in Compose:** `AndroidFragment<MyFragment>()` (from `androidx.fragment:fragment-compose`) adds a Fragment instance into the composition, removes it when the composable leaves, and from Fragment 1.9 can cap the Fragment's lifecycle with `maxLifecycle` (for example `STARTED` for off-screen pager pages). The older pattern of `AndroidViewBinding` with a `FragmentContainerView` still exists in many codebases and has sharp edges around Fragment manager ownership and restoration.

Both are migration tools. Google's guidance for Compose-only apps is a single Activity with Navigation (Navigation Compose or Navigation 3) and no Fragments.

### The cost of interop

| Cost | Where it comes from | Mitigation |
| --- | --- | --- |
| First Compose screen in a process | Loading and JIT of Compose classes, first composition | Baseline profiles (Compose ships its own rules; generate app profiles covering hybrid journeys) |
| Each `ComposeView` | A new composition, `LayoutNode` root, semantics root, owner lookup | Fewer, larger `ComposeView`s; convert whole screens rather than sprinkling |
| `ComposeView` per `RecyclerView` item | Composition per ViewHolder, setContent on bind | Set content once per holder and drive it with state; or convert the list to `LazyColumn` |
| `AndroidView` | Constraint to MeasureSpec conversion, View measure and layout passes, View draw into Compose canvas | Reuse views in lazy lists with `onReset`; keep heavy View trees out of animated Compose parents |
| `AndroidView` in a lazy list without `onReset` | View recreated whenever the item's composition is reused | Provide `onReset` to enable reuse |
| Double measurement | View parents that measure children twice | Avoid weighted or `RelativeLayout` parents around `ComposeView` |

The general rule: interop boundaries are cheap when few and coarse, and expensive when many and fine-grained. A screen that is "Compose with one `MapView`" is fine; a list where every row is a `ComposeView` containing an `AndroidView` is not.

## Code examples

### ComposeView in a Fragment, sharing the Fragment's ViewModel

```kotlin
@AndroidEntryPoint
class OrderDetailFragment : Fragment() {

    private val viewModel: OrderDetailViewModel by viewModels()

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View = ComposeView(requireContext()).apply {
        // Keep the composition for as long as the Fragment's view lives, not just while attached.
        setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
        setContent {
            AppTheme {
                val state by viewModel.uiState.collectAsStateWithLifecycle()
                OrderDetailScreen(
                    state = state,
                    onCancelClick = viewModel::onCancelClick,
                    onBack = { findNavController().popBackStack() },
                )
            }
        }
    }
}
```

The Compose screen is stateless and has no idea it lives in a Fragment, so it moves unchanged into Navigation Compose later. The Fragment shrinks to a shell that wires the ViewModel and navigation.

### A Compose island inside an XML screen

```xml
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="vertical">

    <com.google.android.material.appbar.MaterialToolbar
        android:id="@+id/toolbar"
        android:layout_width="match_parent"
        android:layout_height="?attr/actionBarSize" />

    <!-- Unique ID: needed for rememberSaveable inside this ComposeView. -->
    <androidx.compose.ui.platform.ComposeView
        android:id="@+id/price_summary_compose"
        android:layout_width="match_parent"
        android:layout_height="wrap_content" />

    <androidx.recyclerview.widget.RecyclerView
        android:id="@+id/items"
        android:layout_width="match_parent"
        android:layout_height="0dp"
        android:layout_weight="1" />
</LinearLayout>
```

```kotlin
binding.priceSummaryCompose.setContent {
    AppTheme {
        val summary by viewModel.priceSummary.collectAsStateWithLifecycle()
        PriceSummaryCard(summary) // a design-system component, written once in Compose
    }
}
```

`wrap_content` height is fine here because the composable inside is not vertically scrollable. A `LazyColumn` in this position would not crash (the `LinearLayout` measures it with `AT_MOST` the remaining height), but a long list would take all of that height and leave none for the `RecyclerView`. Put the same `ComposeView` in a `ScrollView` and the height is unbounded: that is the crash.

### ComposeView items in a RecyclerView, composed once per holder

```kotlin
class ProductAdapter(
    private val onClick: (ProductUi) -> Unit,
) : ListAdapter<ProductUi, ProductAdapter.Holder>(DIFF) {

    class Holder(
        val composeView: ComposeView,
        onClick: (ProductUi) -> Unit,
    ) : RecyclerView.ViewHolder(composeView) {
        // State owned by the holder: binding writes it, the composition reads it.
        private var item by mutableStateOf<ProductUi?>(null)

        init {
            // The default strategy keeps the composition while the holder sits in the pool.
            composeView.setContent {
                AppTheme {
                    item?.let { ProductRow(product = it, onClick = { onClick(it) }) }
                }
            }
        }

        fun bind(product: ProductUi) {
            item = product // a state write: recomposes the row, no new composition
        }
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder =
        Holder(
            ComposeView(parent.context).apply {
                layoutParams = RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
            },
            onClick,
        )

    override fun onBindViewHolder(holder: Holder, position: Int) = holder.bind(getItem(position))

    companion object {
        val DIFF = object : DiffUtil.ItemCallback<ProductUi>() {
            override fun areItemsTheSame(a: ProductUi, b: ProductUi) = a.id == b.id
            override fun areContentsTheSame(a: ProductUi, b: ProductUi) = a == b
        }
    }
}
```

Calling `setContent` inside `onBindViewHolder` also works, but it replaces the root content lambda on every bind. Setting it once and writing state on bind turns each bind into an ordinary recomposition of one row. Since Compose 1.2 with RecyclerView 1.3, the default strategy understands the pool, so you no longer dispose compositions manually in `onViewRecycled`.

### AndroidView with reuse in a lazy list

```kotlin
@Composable
fun AdSlot(adUnitId: String, modifier: Modifier = Modifier) {
    AndroidView(
        factory = { context ->
            // Runs once per View instance. Never create the View with remember outside AndroidView.
            LegacyAdView(context)
        },
        update = { view ->
            // Runs after factory, and again when a captured value (adUnitId) or state read here changes.
            view.load(adUnitId)
        },
        onReset = { view ->
            // Non-null onReset enables reuse when the lazy item's composition is reused.
            view.clear()
        },
        onRelease = { view ->
            // The View is leaving for good: free native resources.
            view.destroy()
        },
        modifier = modifier
            .fillMaxWidth()
            .height(250.dp),
    )
}
```

Without `onReset`, a `LazyColumn` that reuses an item's composition for a different index discards the old View and calls `factory` again, which for heavy Views (ads, maps, players) is visible as scroll jank.

### A View that needs lifecycle forwarding: MapView in Compose

```kotlin
@Composable
fun LegacyMap(
    cameraTarget: LatLng,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val mapView = remember { MapView(context).apply { onCreate(Bundle()) } }

    // Forward the host lifecycle to the View, and clean up when this composable leaves.
    DisposableEffect(lifecycle, mapView) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> mapView.onStart()
                Lifecycle.Event.ON_RESUME -> mapView.onResume()
                Lifecycle.Event.ON_PAUSE -> mapView.onPause()
                Lifecycle.Event.ON_STOP -> mapView.onStop()
                else -> Unit
            }
        }
        lifecycle.addObserver(observer) // replays events up to the current state
        onDispose {
            lifecycle.removeObserver(observer)
            // Leaving while the screen is still resumed: walk the View down before destroying it.
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) mapView.onPause()
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) mapView.onStop()
            mapView.onDestroy()
        }
    }

    AndroidView(
        factory = { mapView },
        update = { view ->
            view.getMapAsync { map -> map.moveCamera(CameraUpdateFactory.newLatLng(cameraTarget)) }
        },
        modifier = modifier,
    )
}
```

This is the one case where holding the View in `remember` is justified, because the effect and the `AndroidView` both need the same instance. In production, prefer the Maps Compose library, which does this wiring for you. The pattern still matters for any SDK View with `onResume`/`onPause` style methods.

### AndroidViewBinding for a legacy XML layout

```kotlin
@Composable
fun LegacyPromoBanner(promo: Promo, onClick: () -> Unit) {
    // ui-viewbinding artifact; view binding must be enabled in the module.
    AndroidViewBinding(LegacyPromoBannerBinding::inflate) {
        // This block is the update lambda: runs after inflation and when a captured value or read state changes.
        title.text = promo.title
        subtitle.text = promo.subtitle
        root.setOnClickListener { onClick() }
    }
}
```

Useful for porting a screen that contains one complex XML section that is not worth rewriting yet. For full screens in a Compose app, rewrite instead.

### A Compose screen hosting a legacy Fragment

```kotlin
@Composable
fun SettingsScreen(onBack: () -> Unit) {
    Scaffold(topBar = { AppTopBar(title = "Settings", onBack = onBack) }) { padding ->
        // androidx.fragment:fragment-compose. The Fragment is added and removed with the composable.
        AndroidFragment<LegacyPreferencesFragment>(
            modifier = Modifier.padding(padding).fillMaxSize(),
            arguments = bundleOf("section" to "notifications"),
        )
    }
}
```

`PreferenceFragmentCompat` screens are a common example: they work, look slightly different, and can be migrated later.

### Nested scroll interop with a CoordinatorLayout

```kotlin
// XML: ComposeView with app:layout_behavior="@string/appbar_scrolling_view_behavior"
// inside a CoordinatorLayout below an AppBarLayout.
binding.feedCompose.setContent {
    AppTheme {
        val interop = rememberNestedScrollInteropConnection()
        val items by viewModel.items.collectAsStateWithLifecycle()
        LazyColumn(
            // Without this the AppBarLayout never collapses: the View parent
            // never hears about scrolls inside the composition.
            modifier = Modifier.nestedScroll(interop),
        ) {
            items(items, key = { it.id }) { FeedItem(it) }
        }
    }
}
```

### Bridging an XML theme into Compose during early migration

```kotlin
@Composable
fun XmlBackedTheme(content: @Composable () -> Unit) {
    val context = LocalContext.current
    val dark = isSystemInDarkTheme()

    // Read colours from the existing XML theme attributes, once per configuration.
    val scheme = remember(context, dark) {
        fun attr(id: Int): Color {
            val ta = context.obtainStyledAttributes(intArrayOf(id))
            try {
                return Color(ta.getColor(0, 0))
            } finally {
                ta.recycle()
            }
        }
        val base = if (dark) darkColorScheme() else lightColorScheme()
        base.copy(
            primary = attr(androidx.appcompat.R.attr.colorPrimary),
            onPrimary = attr(com.google.android.material.R.attr.colorOnPrimary),
            surface = attr(com.google.android.material.R.attr.colorSurface),
            onSurface = attr(com.google.android.material.R.attr.colorOnSurface),
            // ... map the rest of the roles the app's XML theme defines
        )
    }

    MaterialTheme(colorScheme = scheme, content = content)
}
```

This keeps the first Compose screens visually identical to the XML ones. Plan to invert it later: move the tokens to Kotlin and generate XML resources from them, because the XML theme is the side that is going away.

### An AbstractComposeView for consumers that still use XML

```kotlin
class RatingBarView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : AbstractComposeView(context, attrs, defStyleAttr) {

    // View-style properties backed by snapshot state: setting them from Java or
    // Kotlin View code recomposes the content.
    var rating by mutableIntStateOf(0)
    var maxRating by mutableIntStateOf(5)
    var onRatingChanged: ((Int) -> Unit)? = null

    init {
        context.withStyledAttributes(attrs, R.styleable.RatingBarView) {
            rating = getInt(R.styleable.RatingBarView_rating, 0)
            maxRating = getInt(R.styleable.RatingBarView_maxRating, 5)
        }
    }

    @Composable
    override fun Content() {
        AppTheme {
            RatingBar(
                rating = rating,
                maxRating = maxRating,
                onRatingChange = { new ->
                    rating = new
                    onRatingChanged?.invoke(new)
                },
            )
        }
    }
}
```

A design-system team can ship one Compose implementation and expose it to remaining XML screens through this wrapper, instead of maintaining two implementations of the same component.

### Owners for a ComposeView in a custom window

```kotlin
class OverlayController(
    private val context: Context,
    private val owner: LifecycleOwner,           // for example a LifecycleService
    private val savedStateOwner: SavedStateRegistryOwner,
) {
    private val windowManager = context.getSystemService(WindowManager::class.java)
    private var view: ComposeView? = null

    fun show(params: WindowManager.LayoutParams) {
        val composeView = ComposeView(context).apply {
            // No Activity here, so nobody set the ViewTree owners. Set them on the root.
            setViewTreeLifecycleOwner(owner)
            setViewTreeSavedStateRegistryOwner(savedStateOwner)
            setContent { AppTheme { OverlayBubble() } }
        }
        windowManager.addView(composeView, params)
        view = composeView
    }

    fun hide() {
        view?.let { windowManager.removeView(it) }
        view = null
    }
}
```

Without the two setters this crashes on attach with "ViewTreeLifecycleOwner not found". The `SavedStateRegistryOwner` must have performed restore (called `performRestore`) before composition, which a custom owner has to do explicitly.

## Pitfalls and interview traps

> [!TRAP]
> **"The default composition strategy is fine in Fragments."** The default disposes on window detach. A Fragment's view can detach while its lifecycle is still alive, for example when an exit transition moves it into an overlay, so `remember` state resets and effects restart. Use `DisposeOnViewTreeLifecycleDestroyed` for a `ComposeView` in a Fragment's view.

> [!TRAP]
> **"Every ComposeView has its own recomposer, so many of them are expensive for that reason."** They share one window recomposer. The cost of many `ComposeView`s is many compositions, layout roots and semantics roots, plus measurement crossing the boundary each time. That is still a reason to prefer a few large islands over many small ones, but for the right reason.

> [!TRAP]
> **"Create the View in `remember` and pass it to `AndroidView`."** `factory` is meant to construct the View, so the `AndroidView` can manage its lifetime, reuse it with `onReset` and release it with `onRelease`. A remembered View can end up attached twice, leaked after the composable leaves, or reused in the wrong lazy item. Hold it outside only when you deliberately manage its lifecycle (the `MapView` case), and then clean up in `onDispose`.

> [!WARNING]
> A `ComposeView` containing a vertically scrollable composable inside a `ScrollView`, `NestedScrollView` or an `UNSPECIFIED` height measurement receives an infinite max height and crashes with "Vertically scrollable component was measured with an infinity maximum height constraints". Give it a bounded height, or convert the whole scrolling container to Compose.

> [!TRAP]
> **"`rememberSaveable` works in any ComposeView."** It needs a `SavedStateRegistryOwner` in the view tree and a unique view ID on each `ComposeView`. Two `ComposeView`s without IDs in one Fragment cannot both restore, and the bug only appears when someone rotates the screen or restores the app after process death.

> [!TRAP]
> **"`update` runs once, like `factory`."** `update` runs after `factory` and again whenever a value it captures or any snapshot state read inside it changes. Doing expensive work there (reloading an ad, resetting a player) on every state change is a common bug. Read only what the View needs and make the View-side setters idempotent.

> [!WARNING]
> A `ComposeView` with a `LazyColumn` inside a `CoordinatorLayout` scrolls, but the `AppBarLayout` never collapses, because the View parent never receives nested scroll events. Add `Modifier.nestedScroll(rememberNestedScrollInteropConnection())` to the top-level scrollable composable. This is the most reported interop bug in apps migrating feed screens.

> [!TRAP]
> **"Views inside Compose follow the Compose theme."** `AndroidView` creates Views with the `Context` from `LocalContext`, which carries the XML theme. If the app's Compose theme diverges (an in-app dark mode toggle that does not update the XML night mode), embedded Views keep the old colours. Align the XML night mode, or theme the View explicitly.

> [!TRAP]
> **"Wrapping every RecyclerView row in a ComposeView is a migration."** It works and is a valid first step, but each holder carries its own composition and the list still pays View measurement and RecyclerView recycling on top. The migration ends when the list itself is a `LazyColumn`. Keep the hybrid state short.

## Interview questions

### Q1. What are the main interop APIs in each direction?

Compose in Views: `ComposeView` (a View you call `setContent` on), `AbstractComposeView` (subclass it to build a reusable custom View whose `Content()` is a composable) and `ComponentActivity.setContent`, which is just a `ComposeView` as the content view.

Views in Compose: `AndroidView` (factory, update, onReset, onRelease), `AndroidViewBinding` (inflate an XML layout with view binding), and `AndroidFragment` (add a Fragment into the composition, from `fragment-compose`).

Supporting APIs: `ViewCompositionStrategy` (when a `ComposeView` disposes its composition), `rememberNestedScrollInteropConnection` (nested scroll from Compose into a View parent), `consumeWindowInsets` on `AbstractComposeView`, `pointerInteropFilter` (raw `MotionEvent`s), and the `ViewTree*Owner` setters for custom windows.

### Q2. What does a ComposeView need from the View hierarchy, and what happens if it is missing?

Three owners, found by walking up the view tree: a `LifecycleOwner` (for the window recomposer and lifecycle-aware APIs), a `SavedStateRegistryOwner` (for `rememberSaveable`) and a `ViewModelStoreOwner` (for `viewModel()` and Hilt ViewModels). `ComponentActivity` sets them on the decor view and Fragments on their root view, so normal screens just work.

Missing owners crash: "ViewTreeLifecycleOwner not found" on attach, or a failure when a ViewModel is requested. It happens in windows created outside an Activity: `WindowManager` overlays, plain `PopupWindow`s or `Dialog`s that are not `ComponentDialog`s, views hosted by a `Service`. The fix is to set the owners on the root view of that window, using a `LifecycleService` or a custom owner that drives the lifecycle and performs saved state restore.

### Q3. Explain ViewCompositionStrategy and which one you use where.

It decides when a `ComposeView` disposes its composition. The default, `DisposeOnDetachedFromWindowOrReleasedFromPool`, disposes on window detach, except inside a pooling container like `RecyclerView`, where it keeps the composition while the item is in the recycled pool and disposes when the container detaches or the pool drops the item. That suits Activities, mixed screens and list items.

In a Fragment's view use `DisposeOnViewTreeLifecycleDestroyed`, so the composition lives exactly as long as the Fragment's view lifecycle. Fragment views can be detached while still alive (an exit transition that uses an overlay), and the default would dispose and recreate the composition, losing state and restarting effects. `DisposeOnLifecycleDestroyed(lifecycle)` is the explicit version when you have a specific lifecycle.

> [!SENIOR]
> Explain the symptom that leads you here: "Our Compose Fragment flashes back to its initial state in the middle of the exit transition." That is the default strategy disposing on detach and composing again in the overlay. (Fragments in a `ViewPager2` are less exposed: it is built on `RecyclerView`, so the default strategy treats it as a pooling container.) Senior candidates diagnose from symptoms, not just recite the enum.

### Q4. How do measurement and layout work across the boundary?

The toolkits use different contracts. Views use `MeasureSpec` (exactly, at most, unspecified) and may measure children several times; Compose uses `Constraints` and forbids measuring a child twice in one pass.

A `ComposeView` converts its `MeasureSpec`s into `Constraints` (unspecified becomes an infinite maximum) and measures its composition; an `AndroidView` converts Compose constraints into `MeasureSpec`s for its View and reports the View's measured size. When the embedded View calls `requestLayout`, Compose invalidates that node's layout for the next frame.

Practical consequences: a scrollable composable measured with unspecified height crashes, View parents that measure twice make the composition measure twice, and an `AndroidView` whose View requests layout often (a text view whose content changes every second) triggers Compose relayout each time.

### Q5. How do you share state between Compose and View code on one screen?

Hoist it to a common owner, usually the ViewModel, and expose it as `StateFlow`. View code collects with `repeatOnLifecycle(STARTED)`, Compose code with `collectAsStateWithLifecycle()`. Events go back as ViewModel calls. Both sides then render from the same source of truth and nobody holds a reference to the other toolkit's objects.

For local wiring:

- Compose to View: read state in `AndroidView`'s `update` block and call View setters. `update` reruns when that state, or a value it captures, changes.
- View to Compose: a View listener writes a `mutableStateOf` (or calls a callback that does). For a reusable component, `AbstractComposeView` exposes properties backed by `mutableStateOf`, so View code can set them.

What to avoid: passing `MutableState` objects into Views, keeping View references in composables beyond `AndroidView`, and duplicating state on both sides with manual syncing.

### Q6. How do you embed a third-party SDK View that needs lifecycle calls, such as a MapView?

Create or hold the View so both the `AndroidView` and a `DisposableEffect` can reach it, then forward the host lifecycle with a `LifecycleEventObserver` added to `LocalLifecycleOwner.current.lifecycle`: start, resume, pause, stop. In `onDispose`, remove the observer, call pause and stop if the screen is still active, then destroy. Adding the observer replays events up to the current state, so a View added to an already resumed screen still receives start and resume.

Also consider: `SurfaceView`-based rendering does not animate well with Compose alpha or clip transitions; saved state of the View (camera position) needs its own handling, usually hoisted to the ViewModel; and many SDKs now ship Compose wrappers (Maps Compose, Media3 Compose UI) that already do this correctly, which should be the first choice.

### Q7. What changed for Compose inside RecyclerView, and what is the best pattern today?

Early Compose disposed the composition whenever a `ComposeView` item detached, so scrolling recreated compositions constantly and teams disposed manually in `onViewRecycled`. Since Compose 1.2 with RecyclerView 1.3, the default strategy is pool-aware: the composition is kept while the holder sits in the recycled pool and disposed only when the pool drops it or the `RecyclerView` detaches. Manual disposal is no longer needed.

Best pattern: create the `ComposeView` in `onCreateViewHolder`, call `setContent` once per holder with content that reads a `mutableStateOf` field, and in `onBindViewHolder` write the new item into that state. Binding becomes a recomposition of one row. Use stable item models so unchanged rows skip.

> [!SENIOR]
> Add the end state: this is a transition pattern. Once most row types are composables, replace the `RecyclerView` with a `LazyColumn` and delete the adapter. Hybrid lists pay for both toolkits, and RecyclerView is in maintenance mode.

### Q8. When does `AndroidView` reuse its View, and why does `onReset` matter?

In lazy layouts (`LazyColumn`, `LazyRow`, pagers), Compose reuses item compositions for new indices. By default, an `AndroidView` inside a reused composition has its View discarded and `factory` runs again. If you pass a non-null `onReset`, Compose instead keeps the View, calls `onReset` so you can clear it, then runs `update` with the new item's state. `onRelease` is called when the View leaves for good.

For heavy Views (ads, maps, players, web views), recreating them on reuse is visible as jank and can churn native resources. Providing `onReset` turns that into the same recycling model `RecyclerView` had.

### Q9. How does nested scrolling work across the boundary?

Both toolkits have nested scroll protocols and Compose bridges them. For a Compose scrollable inside a View parent that implements `NestedScrollingParent3` (a `CoordinatorLayout` with an `AppBarLayout`), add `Modifier.nestedScroll(rememberNestedScrollInteropConnection())` to the top-level scrollable composable, which forwards pre and post scroll and fling to the View parent. For a View scrollable inside a Compose parent, `AndroidView` acts as a nested scrolling parent for the View and dispatches into Compose's chain; enable nested scrolling on the root View with `ViewCompat.setNestedScrollingEnabled`.

Limitations: `RecyclerView` and `ViewPager2` are not `NestedScrollingParent3`, so a scrollable composable inside a `RecyclerView` item does not hand off scroll continuously, and the interop connection only helps composables that actually scroll. The clean fix for complex nested scroll is to move the whole scrolling container to one toolkit.

### Q10. How do you keep the theme consistent during a migration?

Make one side the source of truth and derive the other.

Early on, XML is usually the truth: a small bridge reads the XML theme attributes or colour resources into a `ColorScheme` and typography so Compose screens match. The Accompanist theme adapters that did this are deprecated, so the bridge is your own code.

As soon as the design-system module exists in Compose, invert it: tokens live in Kotlin (or a tokens file generated to Kotlin), and the build generates XML colour and dimension resources from the same source for the remaining Views. That avoids two hand-maintained themes drifting.

Details that bite: Views inside `AndroidView` use the `Context`'s XML theme; the XML window background must match the Compose surface to avoid a start-up flash; and an in-app dark mode must update both (`AppCompatDelegate.setDefaultNightMode` for Views).

### Q11. What does interop cost at runtime, and how do you keep it cheap?

Costs come from boundaries. The first composition in a process pays class loading and JIT (baseline profiles reduce it). Each `ComposeView` is a separate composition with its own layout and semantics roots, plus `MeasureSpec` to `Constraints` conversion. Each `AndroidView` adds View measure, layout and draw passes inside Compose's, and recreates its View on lazy reuse unless `onReset` is set.

Keeping it cheap:

- Few, coarse boundaries: convert whole screens or large sections, not individual widgets scattered through an XML layout.
- No `ComposeView` with an `AndroidView` inside it inside a `RecyclerView` row; pick one toolkit per list.
- `onReset` for Views in lazy lists.
- Baseline profiles that cover hybrid journeys, measured with Macrobenchmark before and after converting a screen.

> [!SENIOR]
> Quote the measurement plan, not a number: "We converted the order list and measured `FrameTimingMetric` and startup in Macrobenchmark on a low-end device in CI, before and after, with profiles installed." Claims about Compose being slower or faster than Views without that data are not credible in a senior interview.

### Q12. How would you migrate a large View-based app to Compose?

Sequence it so features keep shipping:

1. **Foundation:** Compose dependencies through the BOM, the Compose compiler plugin, a Compose design-system module with tokens matching the XML theme, baseline profiles, screenshot testing, and team training. New components are written in Compose and exposed to XML through `AbstractComposeView` wrappers if needed.
2. **New screens in Compose:** every new feature is Compose from day one, hosted in a Fragment with a `ComposeView` if the app still uses Fragment navigation.
3. **Convert existing screens** by value: high-churn screens first (where teams spend time), then simple ones. Each screen becomes a stateless composable plus its existing ViewModel; the Fragment becomes a shell.
4. **Navigation:** when most destinations are Compose, move to Navigation Compose or Navigation 3 and host remaining legacy screens with `AndroidFragment`.
5. **Remove the shells:** delete Fragments, XML themes for screens, adapters, and finally View-only dependencies.

Throughout: interop at screen boundaries, not inside lists; measure performance per step; track progress (percentage of screens, XML layout count) on a dashboard.

### Q13. Bottom-up or top-down migration? What do you recommend?

Bottom-up means converting leaf components first (buttons, cards, rows) and embedding them in XML screens with `ComposeView`s. Top-down means converting whole screens (or the navigation host) first and embedding remaining legacy pieces with `AndroidView` or `AndroidFragment`.

Bottom-up builds the design system early, but scatters many small `ComposeView`s through XML, which is the expensive interop shape, and delivers little Compose benefit (state handling, previews, testing) at screen level. Top-down delivers full Compose benefits per screen and keeps boundaries coarse, but needs the design system ready.

My default is a mix: build the design-system components in Compose first (bottom-up only for components, used by new screens), then convert by screen (top-down). Leaf components inside XML screens are a short-term bridge, not the plan.

### Q14. How do Fragments fit in a Compose migration?

Initially, Fragments are the host: each converted screen is a Fragment returning a `ComposeView` with `DisposeOnViewTreeLifecycleDestroyed`, which keeps the existing navigation graph, deep links, ViewModel scoping and Hilt injection working. Later, when the navigation host becomes Compose, remaining Fragment screens are embedded with `AndroidFragment`, which adds and removes the Fragment with the composable and can cap its lifecycle with `maxLifecycle`. Finally Fragments disappear: Google's guidance for Compose apps is a single Activity with Navigation Compose or Navigation 3.

Things to watch: two back stacks during the hybrid phase (FragmentManager and the Compose nav back stack) must not both handle back; predictive back works through `OnBackPressedDispatcher` in both, but test it on each screen; and Fragment result APIs need replacing with ViewModel or navigation results.

### Q15. A team reports that state in a Compose section of a screen resets after process death. What do you check?

1. Does each `ComposeView` on the screen have a **unique view ID**? `rememberSaveable` keys saved state partly by the view ID; missing or duplicate IDs mean state is not restored.
2. Is there a `SavedStateRegistryOwner` in the tree (custom windows), and is the state in `rememberSaveable` rather than `remember`?
3. Is the composition being disposed and recreated (wrong `ViewCompositionStrategy` in a Fragment), which loses `remember` state on detach even without process death?
4. Is the state really UI element state? Screen state (filters, selected tab tied to data) belongs in the ViewModel with `SavedStateHandle`, which survives process death independently of view IDs.

I reproduce it by sending the app to the background, running `adb shell am kill <package>` and reopening it from Recents ("Don't keep activities" recreates the activity but does not kill the process), then add a test for the restoration path.

### Q16. How do accessibility and focus work on a hybrid screen?

`AndroidComposeView` installs an accessibility delegate that exposes Compose semantics nodes as virtual views to services like TalkBack, and embedded Views appear as normal children. So both sides are visible to accessibility services, but ordering across the boundary follows the View tree order of the `ComposeView` and its siblings, and inside it the Compose traversal order. Merged semantics and custom actions do not cross the boundary: a `ComposeView` cannot merge with a sibling `TextView`.

Keyboard and D-pad focus moves between Views and Compose, but mixed screens are where focus traps and skipped elements appear, especially around `AndroidView`s that contain focusable children. Test hybrid screens with TalkBack and a hardware keyboard, and prefer converting a whole focusable region to one toolkit.

### Q17. Google says Views are in maintenance mode. How does that change your plans for an app that is 70% Views?

It changes priorities, not the approach. Maintenance mode means critical fixes only: Views still work and will keep working, but new platform features (adaptive components, new Material components, new animation and text APIs) arrive in Compose, and libraries increasingly ship Compose-first. Android 17's large-screen rules (orientation and resizability restrictions ignored on large screens for apps targeting API 37) also push apps toward adaptive layouts, which are far easier in Compose.

So I would raise the migration from "opportunistic" to "planned": a funded design-system team, all new work in Compose, a target for converting the highest-traffic and highest-churn screens in the next two or three quarters, a moratorium on new custom Views, and budget for replacing View-only dependencies. I would not do a big-bang rewrite: screen-by-screen keeps risk low and value continuous.

> [!SENIOR]
> Frame it for leadership: cost of staying (slower feature work on old screens, no access to new components, hiring increasingly Compose-native engineers) versus cost of migrating (engineer-quarters per screen class). Show the plan with milestones and the metrics you will watch (crash rate, frame timing, startup) so the migration does not quietly regress quality.

### Q18. How do you test hybrid screens?

Use the Compose test rule that launches the real Activity, `createAndroidComposeRule<MyActivity>()`, so both Espresso (`onView`) and Compose finders (`onNodeWithText`) work in one test. Compose synchronises with its own idling (recomposition, animations) and registers with Espresso, so mixed assertions wait correctly in most cases. Compose 1.12 added `onRootWithViewInteraction` to simplify testing hybrid UIs such as `RecyclerView`s with Compose items.

Screenshot tests cover visual parity during migration: capture the XML version before converting, then compare with the Compose version, and accept differences deliberately. For pure Compose sections, test the stateless composable in isolation with fake state, which is cheaper and more stable than driving the whole hybrid screen.

## Problem solving

### Problem 1: Convert a feed screen without breaking the collapsing toolbar

A Fragment shows a `CoordinatorLayout` with an `AppBarLayout` (collapsing toolbar with a search field) and a `RecyclerView` feed with five view types. You must migrate the feed to Compose this sprint, but the toolbar stays in XML until the design system ships its Compose version next quarter. Plan the change and list what can go wrong.

#### Solution

Replace the `RecyclerView` with a `ComposeView` hosting a `LazyColumn`, keep the toolbar.

```kotlin
override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
    super.onViewCreated(view, savedInstanceState)
    binding.feedCompose.apply {
        setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
        setContent {
            AppTheme {
                val interop = rememberNestedScrollInteropConnection()
                val feed by viewModel.feed.collectAsStateWithLifecycle()
                FeedList(
                    items = feed,
                    onItemClick = viewModel::onItemClick,
                    modifier = Modifier.nestedScroll(interop), // keeps the AppBarLayout collapsing
                )
            }
        }
    }
}
```

Steps: give the `ComposeView` `app:layout_behavior="@string/appbar_scrolling_view_behavior"` and a unique ID; port each view type to a composable keyed by stable IDs with a `contentType` per type; keep the ViewModel and its paging as they are (`collectAsLazyPagingItems` if it uses Paging).

What can go wrong and how to check it:

- Toolbar does not collapse: missing interop connection, or the connection is on a non-scrolling wrapper rather than the `LazyColumn`.
- Scroll position lost on rotation or back navigation: use `rememberLazyListState()` (saveable) and the Fragment strategy so the composition survives detach.
- Insets: if the toolbar handles the status bar inset in XML, make sure the `ComposeView` does not also pad for it.
- Analytics impressions and visibility tracking previously done in the adapter need a Compose equivalent (`onVisibilityChanged` or layout info observation).
- Screenshot diffs of each item type against the XML version before merging; Macrobenchmark scroll frame timing before and after.

### Problem 2: The flickering ad in a LazyColumn

A product list was migrated to `LazyColumn`. Every 8th item is an ad, rendered with `AndroidView { AdView(it) }` and loaded in `update`. Users see ads flicker and reload while scrolling, and the ad SDK reports far more requests than impressions. Explain and fix.

#### Solution

Two problems. First, without `onReset`, every time the lazy list reuses an item composition for another index, the `AndroidView` discards its `AdView` and calls `factory` again, so a fresh, empty ad view appears (flicker). Second, `update` calls `load` and runs after every `factory` and whenever a value it captures or state it reads changes, so every recreated or updated ad slot issues a new request.

Fix:

```kotlin
@Composable
fun AdRow(slot: AdSlotUi, modifier: Modifier = Modifier) {
    AndroidView(
        factory = { context -> AdView(context) },
        update = { view ->
            // Only load when the slot changes; make the call idempotent on the View side too.
            if (view.tag != slot.id) {
                view.tag = slot.id
                view.load(slot.request)
            }
        },
        onReset = { view ->
            view.tag = null // allow the next slot to load into the reused View
        },
        onRelease = { view -> view.destroy() },
        modifier = modifier.fillMaxWidth().height(slot.heightDp.dp),
    )
}
```

And in the list: `items(feed, key = { it.id }, contentType = { it.type })` so ad slots are only reused for other ad slots, and a fixed height so the layout does not jump when the ad loads. If the SDK supports it, preload ads in the ViewModel and hand the loaded ad object to the row, so scrolling never triggers a network request. Verify with the SDK's request count and a scroll Macrobenchmark.

### Problem 3: A migration plan for a 120-screen app

Your app has 120 screens, 90 of them in XML with Fragments, a single-activity architecture with the Navigation component (XML graphs), a custom XML design system of 35 components, and 14 engineers in 4 feature teams. Leadership asks for a plan to be "mostly Compose" in a year without slowing features. Outline it.

#### Solution

Quarter 1, foundation (design-system team of 2 to 3 engineers plus a designer):

- Compose BOM, compiler plugin, baseline profile module, screenshot testing on CI, lint rules (no new XML layouts in feature modules after a cut-off date, no hard-coded colours).
- Compose design system: tokens generated to Kotlin and XML from one source, the 15 most used components with previews in light, dark, 200% font and RTL. `AbstractComposeView` wrappers for components still needed by XML screens.
- Rule: all new screens in Compose, hosted in Fragments with `ComposeView` so the XML navigation graph keeps working.

Quarters 2 and 3, screen conversion by value:

- Rank screens by churn (commits per quarter) and traffic. Convert the top 30 first; each feature team converts the screens it owns while touching them, with a target per quarter.
- Pattern per screen: stateless composable, existing ViewModel, Fragment shell, screenshot parity test, Macrobenchmark journey if the screen is hot.
- Lists move to `LazyColumn` in one step per screen, never row by row.

Quarter 4, navigation and clean-up:

- Move to Navigation Compose with type-safe routes (or Navigation 3 if adaptive layouts are a priority), keeping remaining legacy screens with `AndroidFragment`.
- Delete Fragment shells, XML themes for converted screens, adapters, and View-only libraries.

Tracking and risk: a dashboard with percentage of screens in Compose, XML layout count, crash rate, ANR rate and frame timing per release; a rollback path per screen behind a remote flag for the riskiest conversions; and a rule that a conversion PR changes UI technology only, never behaviour, so bugs are attributable. Expected trade-off to state openly: some velocity cost in quarter 1 for the foundation, recovered by faster feature work on converted screens from quarter 2.

## Recap

- `ComposeView` hosts a composition in a View tree; it needs `LifecycleOwner`, `SavedStateRegistryOwner` and `ViewModelStoreOwner` from the view tree, which Activities and Fragments provide and custom windows must set.
- All `ComposeView`s in a window share one window recomposer, but each is a separate composition with its own layout and semantics roots; prefer few, coarse Compose islands.
- `ViewCompositionStrategy` decides disposal: the pool-aware default for Activities and `RecyclerView` items, `DisposeOnViewTreeLifecycleDestroyed` for Fragment views.
- Measurement crosses the boundary through `MeasureSpec` and `Constraints`; unspecified height gives infinite constraints, which crashes vertically scrollable composables.
- `AndroidView` constructs Views in `factory`, updates them in `update` when read state changes, and is reused in lazy lists only with a non-null `onReset`; release resources in `onRelease`.
- Nested scroll bridges both ways: `rememberNestedScrollInteropConnection()` for Compose inside a `CoordinatorLayout`, nested scrolling enabled on Views inside `AndroidView`.
- Share state through a ViewModel exposing `StateFlow` collected lifecycle-aware on both sides; give each `ComposeView` a unique ID for saved state.
- Keep one theme source of truth (Compose tokens generating XML resources), and remember that embedded Views use the `Context`'s XML theme.
- `AndroidFragment` embeds legacy Fragments in Compose during migration; the end state is a single Activity with Navigation Compose or Navigation 3.
- Migrate top-down by screen with a Compose design system first, measure each step, and treat hybrid lists and Fragment shells as temporary.
