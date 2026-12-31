---
title: Lazy Lists & Scrolling Performance
summary: How LazyColumn, lazy grids and staggered grids compose only what is visible, why keys and contentType matter, composition reuse, prefetch, the cache window and pausable composition, nested scrolling, sticky headers, Paging integration and how to measure scroll jank.
level: advanced
tags: [android, kotlin, compose, lazycolumn, lazy-grid, performance, prefetch, nested-scroll, paging, jank]
checked: 2026-12-23
---

## Overview

Lazy layouts are Compose's answer to `RecyclerView`: `LazyColumn`, `LazyRow`, `LazyVerticalGrid`, `LazyHorizontalGrid`, `LazyVerticalStaggeredGrid` and `LazyHorizontalStaggeredGrid`. They compose, measure and place only the items that are visible (plus a small window ahead), so a list of ten thousand rows costs roughly what a screenful costs.

They are also where most Compose performance problems become visible. A slow item is invisible on a static screen and obvious when it has to be produced in a few milliseconds during a fling. That is why interviewers ask about lists: it tests whether you understand composition, layout and state well enough to keep a frame under budget.

What a strong answer covers:

- **The mechanism**: lazy layouts are built on `SubcomposeLayout`; items are composed during measure, kept in a small reuse pool, and prepared in advance by prefetch.
- **Identity**: keys keep item state and scroll position correct when data changes; `contentType` makes composition reuse effective.
- **Modern prefetch**: the cache window (configured on the composable since Compose 1.13), and pausable composition (on by default for lazy prefetch since Compose 1.10), which splits expensive item composition across frames.
- **Scroll mechanics**: nested scrolling, sticky headers, scroll state observation without recomposing every frame.
- **Measurement**: how you prove a list is smooth, in release builds, with Macrobenchmark and production metrics.

## How it works under the hood

### Built on SubcomposeLayout

A `LazyColumn` is a `LazyLayout`, which is a `SubcomposeLayout` with an item provider. Your DSL block (`items(...)`, `item { }`, `stickyHeader { }`) does **not** emit UI. It registers **intervals**: "items 0 to 99 come from this lambda with these keys and content types". The DSL block itself re-runs when its inputs change, but it only rebuilds that description.

During the measure phase, the lazy layout:

1. Starts from the first visible item index and scroll offset held in `LazyListState`.
2. For each index it needs, calls `subcompose(key) { itemContent(index) }`, then measures the result with the cross-axis constraints.
3. Keeps going until the viewport is filled (plus content padding and beyond-bounds items needed for focus or accessibility).
4. Places the measured items, then tells the prefetcher which direction the user is scrolling.

```mermaid
flowchart TD
  DSL["LazyListScope DSL: intervals of keys, contentTypes, item lambdas"] --> IP["Item provider"]
  ST["LazyListState: first visible index and offset"] --> M["Measure pass"]
  IP --> M
  M -->|"for each needed index"| SC["subcompose by key: compose item content"]
  SC --> ME["measure item"]
  ME --> PL["place visible items"]
  PL --> PF["prefetch: compose and measure upcoming items in idle time"]
  PF --> POOL["reuse pool per contentType"]
  POOL --> SC
```

Because composition happens during measure, an item's composition cost is paid **inside the frame** that first shows it, unless prefetch already did the work. That single fact explains most list jank.

### Why `Column(Modifier.verticalScroll())` is different

A scrolling `Column` composes and measures **all** children up front. Scrolling only moves the placement offset, which is cheap. That is fine for a form or a details page of a few screens. For long or unbounded content it means composing everything at screen start and holding it all in memory. Lazy layouts trade that for per-item work during scroll.

| | `Column` + `verticalScroll` | `LazyColumn` |
| --- | --- | --- |
| Composes | Everything, once | Visible items plus a prefetch window |
| Scroll cost | Re-place only | Compose and measure items entering the window |
| Memory | Proportional to content | Proportional to viewport |
| Intrinsics | Supported | Not supported (throws) |
| Good for | Short, mostly static content | Long, data-driven content |

### Item identity: keys

By default an item's identity is its **index**. Insert an item at the top and every item's index shifts: each slot now shows different data, state stored with `remember` inside an item moves to the wrong row, and the list cannot tell that the user's anchor item merely moved.

With `key = { it.id }`:

- State in items (`remember`, `rememberSaveable`) follows the data, not the position.
- Scroll position is anchored to the key of the first visible item, so inserting items above does not make the content jump.
- `Modifier.animateItem()` can animate moves, insertions and removals because it can match old and new positions.
- Lazy layouts wrap each item in a `SaveableStateHolder` keyed by the item key, so `rememberSaveable` state in an item that scrolled away and was disposed is restored when it comes back.

Rules: keys must be **unique** (a duplicate throws an `IllegalArgumentException`), **stable** across data reloads (a server ID, not a hash of mutable content), and on Android **storable in a `Bundle`** (primitives, strings, enums, `Parcelable`), because each item's saved state is stored under its key.

### Composition reuse and `contentType`

When an item scrolls out of the window, its composition is not necessarily thrown away. It is **deactivated** and placed in a reuse pool. When a new item needs composing, the lazy layout can take a deactivated composition and recompose it with new data, which is cheaper than building the slot table and layout nodes from scratch. `remember` state does not carry over, because reuse resets remembered values for the new key; what is saved is node allocation and structure.

Reuse is efficient only when the old and new items have similar structure. **`contentType`** tells the lazy layout which items are structurally compatible, and reuse happens only within the same type. A feed that mixes text posts, image posts, ads and carousels without content types may reuse a carousel's composition for a text row, which costs almost as much as composing fresh.

`Modifier.Node` instances are reusable as well: nodes get `onReset` when their composition is reused, which is why custom nodes must reset per-item state there.

### Prefetch and the cache window

Prefetch composes and measures items **before** they become visible, in the idle time between frames, so that when the user scrolls them into view the expensive work is already done.

Compose 1.9 introduced the **cache window**, which has since become the model for all lazy prefetching:

- The **ahead window**: distance in the scroll direction in which items are composed and measured in advance.
- The **behind window**: distance behind the viewport in which items that scrolled out are kept alive rather than disposed, so a reverse scroll shows them instantly.

In Compose 1.13 (November 2026) the API settled: a `LazyLayoutCacheWindow` is passed directly to `LazyColumn`, `LazyRow`, the grids and the staggered grids through a `cacheWindow` parameter, and the older `LazyListPrefetchStrategy` APIs are deprecated. The default window is dynamic: it sizes the ahead window from the average visible item size, clamped between 10% and 50% of the viewport, with no behind window. You can set it as fractions of the viewport (`LazyLayoutCacheWindow(aheadFraction = 0.5f, behindFraction = 0.2f)`) or as fixed `Dp` distances.

When to tune it:

- **Tall items** (media cards, chat bubbles with images): one item can exceed 50% of the viewport, so the default window may trigger too late. Increase the ahead window.
- **Users scroll back and forth** (galleries, comparison lists): a behind window keeps recent items alive at the cost of memory.
- **Low-memory devices**: a large window holds more compositions and images. Measure before increasing it globally.

### Pausable composition

Prefetch has a problem: it runs between frames, but composing one expensive item can take longer than the idle time available. Before pausable composition, prefetch either composed the whole item (and risked delaying the next frame) or skipped it (and the item was composed inside a frame when it appeared).

**Pausable composition** lets the runtime compose an item in pieces. The prefetcher composes until it approaches the frame deadline, pauses, lets the next frame run, and resumes. Only when the composition is complete is it applied. It has been **on by default for lazy layout prefetch since Compose 1.10**, and the temporary flag that controlled it was removed in 1.13. You do not write code for it. What you should know:

- It makes expensive items less harmful but does not make them free. A row that takes 20 ms to compose still takes 20 ms of CPU; it is just spread out.
- It relies on prefetch: items that become visible before prefetch finished (a very fast fling, a jump with `scrollToItem`) are still composed in the frame.

```mermaid
sequenceDiagram
  participant F as FrameN
  participant I as IdleTime
  participant P as Prefetcher
  participant G as FrameN1
  F->>I: frame done early
  I->>P: compose item 42, part one
  P-->>I: near deadline, pause
  I->>G: next frame renders on time
  G->>P: idle again, resume item 42
  P-->>P: composition complete, measure item 42
  Note over P: item 42 ready before it scrolls into view
```

### Scroll state and how reading it costs you

`LazyListState` exposes `firstVisibleItemIndex`, `firstVisibleItemScrollOffset`, `layoutInfo`, `isScrollInProgress`, `canScrollForward` and `canScrollBackward`. These are snapshot state. Reading `firstVisibleItemScrollOffset` in a composable subscribes that composable to **every scroll pixel**. Three rules:

- For a **boolean or bucketed** decision ("show the scroll-to-top button"), wrap the read in `remember { derivedStateOf { ... } }` so the composable recomposes only when the result changes.
- For **per-frame visuals** (parallax, collapsing headers), read inside `graphicsLayer {}`, `offset {}` or `drawBehind {}`.
- For **side effects** (analytics, load more), use `snapshotFlow { ... }` inside a `LaunchedEffect`. It already emits only when the block's result changes, so make the block return the small value you care about.

`scrollToItem` and `animateScrollToItem` are suspend functions. `requestScrollToItem(index, offset)` (Compose 1.7+) is a non-suspending request applied on the next measure, which is useful when you must keep a position as data changes in the same frame, for example when prepending older chat messages.

### Grids and staggered grids

`LazyVerticalGrid(columns = GridCells.Fixed(3))` gives three equal columns; `GridCells.Adaptive(minSize = 128.dp)` fits as many columns of at least 128 dp as possible, which adapts automatically to tablets and foldables; `GridCells.FixedSize(120.dp)` fixes the cell size. `span = { GridItemSpan(maxLineSpan) }` makes a header take the full row.

`LazyVerticalStaggeredGrid` (Pinterest-style) places each item in the lane that is currently shortest, so items keep their own heights. `StaggeredGridItemSpan.FullLine` spans all lanes. Because lane assignment depends on measured heights, items whose height changes after load (images without a known aspect ratio) cause visible reshuffling; give images a size or aspect ratio up front.

### Sticky headers

`stickyHeader { }` in a `LazyColumn`, `LazyRow` or lazy grid adds an item that pins to the top while items of its section scroll under it, and is pushed out by the next header. Typical uses: contact lists by letter, date-grouped transactions. Headers are ordinary lazy items with a key and content type, so give them keys distinct from row keys (for example prefix them: `"header-2026-12"`).

### Nested scrolling

Compose has a **nested scroll** system: when a scrollable child receives a drag, it first offers the delta to its ancestors (`onPreScroll`), consumes what it can, then offers the rest (`onPostScroll`). Flings follow the same pre and post pattern. `Modifier.nestedScroll(connection)` lets any ancestor participate. That is how a Material 3 `TopAppBar` collapses: the app bar's `scrollBehavior.nestedScrollConnection` consumes scroll before the list does.

```mermaid
sequenceDiagram
  participant U as Finger
  participant L as LazyColumn
  participant C as NestedScrollConnection
  participant B as TopAppBar
  U->>L: drag up by 30px
  L->>C: onPreScroll 30px available
  C->>B: collapse by 20px, consume 20px
  C-->>L: consumed 20px
  L->>L: scroll list by remaining 10px
  L->>C: onPostScroll consumed 10px, available 0px
```

Two classic problems:

- **Same-direction nesting without a bounded size**: a `LazyColumn` inside `Column(Modifier.verticalScroll())` throws, because the inner list gets infinite height. Different-direction nesting (a `LazyRow` carousel inside a `LazyColumn`) is fine and common.
- **Interop with Views**: a `ComposeView` inside a `CoordinatorLayout` needs `rememberNestedScrollInteropConnection()` so Compose scroll drives the View-based app bar; a scrolling View inside Compose needs `ViewCompat.setNestedScrollingEnabled(view, true)`.

### Paging integration

Paging 3 plugs in with `collectAsLazyPagingItems()`. You use `items(count = lazyPagingItems.itemCount, key = lazyPagingItems.itemKey { it.id }, contentType = lazyPagingItems.itemContentType { it.type })` and read `lazyPagingItems[index]`. Reading an index is what tells Paging which part of the list is being viewed and triggers loading near the edges. A `null` item is a placeholder when placeholders are enabled.

Two production rules from the Paging documentation: give placeholders a realistic size, because zero-height placeholders make the list compose (and request) far more items than fit; and with a `RemoteMediator`, tiny or missing placeholders can make the mediator fetch page after page trying to fill the screen. The Paging topic covers `PagingSource`, `RemoteMediator` and `cachedIn`.

### Lazy layouts versus RecyclerView

| Concept | RecyclerView | Compose lazy layout |
| --- | --- | --- |
| Unit of reuse | `ViewHolder` | Deactivated composition in a reuse pool |
| Type separation | `getItemViewType`, `RecycledViewPool` | `contentType` |
| Change detection | `DiffUtil`, `notifyItem*` | Recomposition from new data; keys for identity |
| Item animations | `ItemAnimator` | `Modifier.animateItem()` |
| Prefetch | `GapWorker`, `setInitialPrefetchItemCount` | Cache window, pausable composition |
| Decorations | `ItemDecoration` | Modifiers, `Arrangement.spacedBy`, items |
| Nested lists | Shared view pool, nested prefetch | Nested prefetch, keys, saveable state in items |

RecyclerView is still a valid, mature component and is now in maintenance mode along with the rest of the View toolkit. Large apps run both during migration, which the interop topic covers.

## Code examples

### A heterogeneous feed with keys, content types and a tuned cache window

```kotlin
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.layout.LazyLayoutCacheWindow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Immutable
sealed interface FeedItem {
    val id: String
    data class TextPost(override val id: String, val author: String, val body: String) : FeedItem
    data class ImagePost(override val id: String, val author: String, val imageUrl: String, val aspect: Float) : FeedItem
    data class Carousel(override val id: String, val title: String, val cards: List<Card>) : FeedItem
    data class Ad(override val id: String, val creativeUrl: String) : FeedItem
}

@Immutable
data class Card(val id: String, val title: String, val imageUrl: String)

// Content types as a small enum: stable and cheap to compare.
private enum class FeedType { Text, Image, Carousel, Ad }

private fun FeedItem.type(): FeedType = when (this) {
    is FeedItem.TextPost -> FeedType.Text
    is FeedItem.ImagePost -> FeedType.Image
    is FeedItem.Carousel -> FeedType.Carousel
    is FeedItem.Ad -> FeedType.Ad
}

@Composable
fun Feed(items: List<FeedItem>, modifier: Modifier = Modifier) {
    val listState = rememberLazyListState()
    LazyColumn(
        modifier = modifier,
        state = listState,
        contentPadding = PaddingValues(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        // Image posts are tall, so prefetch further ahead than the default
        // and keep a little behind for users who scroll back.
        cacheWindow = LazyLayoutCacheWindow(aheadFraction = 0.75f, behindFraction = 0.25f),
    ) {
        items(
            items = items,
            key = { it.id },                 // identity follows data
            contentType = { it.type() },     // reuse only between compatible rows
        ) { item ->
            when (item) {
                is FeedItem.TextPost -> TextPostRow(item)
                is FeedItem.ImagePost -> ImagePostRow(item)
                is FeedItem.Carousel -> CarouselRow(item)
                is FeedItem.Ad -> AdRow(item)
            }
        }
    }
}
```

On Compose versions before 1.13 the cache window was passed through `rememberLazyListState(cacheWindow = ...)` as an experimental API; check the version your project uses. `TextPostRow` and the other rows stand for your own composables.

### Nested carousel that remembers its scroll position

```kotlin
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Composable
fun CarouselRow(carousel: FeedItem.Carousel, modifier: Modifier = Modifier) {
    // rememberLazyListState uses rememberSaveable. Because the outer LazyColumn
    // keys this item by carousel.id and wraps it in a SaveableStateHolder,
    // the horizontal position survives the row being scrolled away and disposed.
    val rowState = rememberLazyListState()
    Column(modifier) {
        Text(
            carousel.title,
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(horizontal = 16.dp),
        )
        LazyRow(
            state = rowState,
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(carousel.cards, key = { it.id }) { card -> CarouselCard(card) }
        }
    }
}
```

Different-direction nesting is fine. The outer list prefetches the carousel row, and the inner `LazyRow` can prefetch its first visible cards as part of that (nested prefetch).

### Observing scroll without recomposing every frame

```kotlin
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

@Composable
fun ArticleList(
    articles: List<Article>,
    onImpression: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()

    // Recomposes ArticleList only when the boolean flips, not on every scroll pixel.
    val showScrollToTop by remember {
        derivedStateOf { listState.firstVisibleItemIndex > 2 }
    }

    // Side effect driven by scroll, outside composition.
    val currentOnImpression by rememberUpdatedState(onImpression)
    LaunchedEffect(listState) {
        var previous = emptySet<String>()
        snapshotFlowOfFullyVisibleKeys(listState).collect { keys ->
            // Report only rows that just became visible, not the whole set again.
            (keys - previous).forEach { currentOnImpression(it) }
            previous = keys
        }
    }

    Box(modifier) {
        LazyColumn(state = listState) {
            items(articles, key = { it.id }) { ArticleRow(it) }
        }
        AnimatedVisibility(
            visible = showScrollToTop,
            modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp),
        ) {
            FloatingActionButton(onClick = { scope.launch { listState.animateScrollToItem(0) } }) {
                Text("Top")
            }
        }
    }
}

// Emits the set of keys that are fully visible. snapshotFlow skips equal results,
// so this emits only when the set changes.
private fun snapshotFlowOfFullyVisibleKeys(state: LazyListState) =
    snapshotFlow {
        val info = state.layoutInfo
        info.visibleItemsInfo
            .filter { it.offset >= info.viewportStartOffset && it.offset + it.size <= info.viewportEndOffset }
            .map { it.key as String }
            .toSet()
    }.filter { it.isNotEmpty() }
```

For impressions with a dwell time, `Modifier.onVisibilityChanged(minDurationMs = 1000, minFractionVisible = 0.5f)` on the item is simpler. The `snapshotFlow` approach is useful when you need list-level logic, such as batching impressions.

### Grid with full-width headers and an adaptive column count

```kotlin
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

data class PhotoSection(val month: String, val photos: List<Photo>)
data class Photo(val id: String, val url: String)

@Composable
fun PhotoGrid(sections: List<PhotoSection>, modifier: Modifier = Modifier) {
    LazyVerticalGrid(
        // As many columns of at least 110 dp as fit: 3 on a phone, more on a tablet.
        columns = GridCells.Adaptive(minSize = 110.dp),
        modifier = modifier,
        contentPadding = PaddingValues(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        sections.forEach { section ->
            item(
                key = "header-${section.month}",
                contentType = "header",
                span = { GridItemSpan(maxLineSpan) }, // full row
            ) {
                MonthHeader(section.month)
            }
            items(section.photos, key = { it.id }, contentType = { "photo" }) { photo ->
                // A fixed aspect ratio means the cell size is known before the image loads.
                PhotoCell(photo)
            }
        }
    }
}
```

### Item animations

```kotlin
import androidx.compose.animation.core.spring
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@Composable
fun TodoList(todos: List<Todo>, onToggle: (String) -> Unit) {
    LazyColumn {
        items(todos, key = { it.id }) { todo ->
            TodoRow(
                todo = todo,
                onToggle = { onToggle(todo.id) },
                // Animates insertion (fade in), removal (fade out) and reordering (placement).
                // Requires keys: without them a move looks like a content change.
                modifier = Modifier.animateItem(
                    placementSpec = spring(stiffness = 400f),
                ),
            )
        }
    }
}
```

`animateItem()` replaced the older `animateItemPlacement()` in Compose 1.7 and adds fade in and fade out.

### Nested scroll: a custom collapsing header connection

```kotlin
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp

@Composable
fun CollapsingSearchBarScreen(content: LazyListScope.() -> Unit) {
    val barHeight = 64.dp
    val barHeightPx = with(LocalDensity.current) { barHeight.toPx() }
    // How much of the bar is currently hidden: 0 (shown) to -barHeightPx (hidden).
    val barOffset = remember { mutableFloatStateOf(0f) }

    val connection = remember(barHeightPx) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                // Hide or show the bar before the list scrolls, consume what we used.
                val old = barOffset.floatValue
                val new = (old + available.y).coerceIn(-barHeightPx, 0f)
                barOffset.floatValue = new
                return Offset(0f, new - old)
            }
        }
    }

    Box(Modifier.fillMaxSize().nestedScroll(connection)) {
        LazyColumn(contentPadding = PaddingValues(top = barHeight), content = content)
        SearchBarPlaceholder(
            Modifier
                .fillMaxWidth()
                .height(barHeight)
                // Read the offset in the layer block: no recomposition while scrolling.
                .graphicsLayer { translationY = barOffset.floatValue },
        )
    }
}
```

This is the "quick return" pattern: scrolling down hides the bar, any upward scroll reveals it. Material 3's `TopAppBarDefaults.enterAlwaysScrollBehavior()` implements the same idea; write your own only when the design differs.

### Paging in a lazy list

```kotlin
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.Composable
import androidx.paging.LoadState
import androidx.paging.compose.collectAsLazyPagingItems
import androidx.paging.compose.itemContentType
import androidx.paging.compose.itemKey

@Composable
fun MessageHistory(viewModel: HistoryViewModel) {
    // viewModel.messages is a Flow<PagingData<Message>> with cachedIn(viewModelScope).
    val messages = viewModel.messages.collectAsLazyPagingItems()

    LazyColumn {
        items(
            count = messages.itemCount,
            key = messages.itemKey { it.id },
            contentType = messages.itemContentType { if (it.hasAttachment) "attachment" else "text" },
        ) { index ->
            val message = messages[index] // this read drives page loading
            if (message != null) MessageRow(message) else MessagePlaceholder() // realistic height
        }

        when (val append = messages.loadState.append) {
            is LoadState.Loading -> item(key = "append-loading", contentType = "footer") { LoadingRow() }
            is LoadState.Error -> item(key = "append-error", contentType = "footer") {
                ErrorRow(append.error, onRetry = messages::retry)
            }
            is LoadState.NotLoading -> Unit
        }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Keys are only needed for animations."** Without keys, identity is the index. Insert one item at the top and every row's `remember` state shifts to the wrong data, the scroll position jumps because the anchor item is lost, and `rememberSaveable` restores state onto the wrong rows. Use stable, unique keys from the data for any list that can change.

> [!WARNING]
> Duplicate keys crash the app with an `IllegalArgumentException`. Lists merged from two sources (cache and network, two pages that overlap) are the usual cause. Deduplicate in the data layer, not in the UI.

> [!TRAP]
> **"`contentType` is optional polish."** For heterogeneous lists it decides whether composition reuse helps or hurts. Without it, the lazy layout may reuse a carousel's composition for a text row, which costs nearly as much as composing from scratch.

> [!TRAP]
> **"Reading `listState.firstVisibleItemIndex` to show a button is harmless."** The composable that reads it recomposes whenever it changes, and `firstVisibleItemScrollOffset` changes every frame. Wrap boolean decisions in `derivedStateOf`, put visuals in `graphicsLayer {}`, and side effects in `snapshotFlow`.

> [!WARNING]
> Zero-height items before data arrives (an image with no size, an empty placeholder) make the lazy layout think the whole list fits in the viewport, so it composes and loads everything at once. Give items a fixed size or aspect ratio before content loads. With Paging and a `RemoteMediator`, this can also cause page after page of network requests.

> [!TRAP]
> **"Put several rows in one `item {}` to save overhead."** Everything inside one item is composed and measured together, cannot be prefetched separately, and counts as one index for `scrollToItem`. Only small, always-together elements (a divider after a row) belong in the same item.

> [!WARNING]
> Nesting a `LazyColumn` inside `Column(Modifier.verticalScroll())` throws because the inner list gets infinite height. Giving it a fixed height compiles and runs, but creates two vertical scroll areas, which is rarely what design wants. Flatten into one `LazyColumn` with typed items.

> [!TRAP]
> **"Lists are slow in Compose."** Debug builds run Compose with no R8 optimisation, no baseline profile and with debug checks, and are much slower than release. Judge scroll performance only on a minified release build with baseline profiles installed, on a mid-range device.

> [!TRAP]
> **"`onAppear`-style logic in `LaunchedEffect(Unit)` inside an item fires once per item."** It fires every time the item's composition is created, including after it is disposed and re-composed on a scroll back, and potentially during prefetch before the item is visible. Use `onVisibilityChanged` for impressions.

## Interview questions

### Q1. How does `LazyColumn` work under the hood?

`LazyColumn` is a `LazyLayout`, which is built on `SubcomposeLayout`. The DSL block does not emit UI; it registers intervals that describe each item's key, content type and content lambda. During measure, the layout starts from the first visible index and offset in `LazyListState`, subcomposes each needed item by key, measures it, and continues until the viewport is filled. It then places visible items and signals the prefetcher which way the user is scrolling. Items that leave the window are deactivated into a reuse pool keyed by content type. Because items are composed during measure, any item not prepared by prefetch is composed inside the frame that first shows it, which is why item composition cost is the main driver of scroll jank.

### Q2. When would you use a scrolling `Column` instead of a `LazyColumn`?

When the content is short and bounded, such as a settings page, a form or a detail screen a few viewports tall. A scrolling `Column` composes and measures everything once, then scrolling only changes placement, which is very cheap and has no per-item composition during scroll. It also supports intrinsics and arbitrary layouts. A `LazyColumn` is for long or unbounded data, where composing everything would waste startup time and memory. The mistake to avoid is a lazy list for ten static fields (more complexity, more work per scroll) or a scrolling column over a server-driven list of hundreds of items (slow first frame, high memory).

### Q3. Why do keys matter in lazy lists, and what makes a good key?

Without keys, item identity is the index. When data is inserted, removed or reordered, the same index now holds different data, so `remember` state attached to an index shows on the wrong item, `animateItem()` cannot detect moves, and the scroll position anchors to an index rather than the item the user was reading, so content jumps. With keys, state, saved state, animations and the scroll anchor all follow the data. A good key is unique within the list, stable across reloads (a database or server ID, not a content hash that changes when an item is edited), and storable in a `Bundle` on Android because each item's saveable state is stored under its key. Duplicate keys crash, so deduplicate merged sources in the repository.

### Q4. What is `contentType` and how does composition reuse work?

When an item leaves the lazy layout's window, its composition can be kept in a pool instead of being disposed. When a new item needs composing, the layout can reuse a pooled composition and recompose it with the new item's data, which skips creating slot table groups and layout nodes. Remembered values do not carry over, because the item key differs. Reuse is cheap only between structurally similar items. `contentType` groups items so reuse happens only within a type. In a feed with text posts, image posts and carousels, content types let a text post reuse a text post's composition, rather than tearing down a carousel to build a text row. I use a small enum or sealed type for content types, never something unique per item, which would disable reuse.

### Q5. What is prefetching in lazy layouts, and what is the cache window?

Prefetching composes and measures items before they enter the viewport, during idle time between frames, so the frame that reveals an item only has to place it. The cache window describes how far ahead to prefetch in the scroll direction and how far behind to keep items alive instead of disposing them. Since Compose 1.13 it is passed to the lazy composable as a `LazyLayoutCacheWindow`, either as fractions of the viewport or as fixed distances, and the old `LazyListPrefetchStrategy` APIs are deprecated. The default ahead window is dynamic, between 10% and 50% of the viewport based on visible item sizes, with no behind window. I increase the ahead window for tall media items and add a behind window for screens where users scroll back and forth, watching memory on low-end devices.

### Q6. What is pausable composition and why does it matter for scrolling?

Pausable composition lets the runtime compose part of a composition, pause, and resume later before applying the result. Lazy layout prefetch uses it, on by default since Compose 1.10: the prefetcher composes an upcoming item in the idle time after a frame, pauses when it nears the next frame's deadline, and continues after that frame. Before this, an expensive item had to be composed in one go, which could push the next frame late, or composed inside the frame that showed it. The important nuance is that pausable composition spreads cost, it does not remove it. A very fast fling or a `scrollToItem` jump can still reveal items that prefetch has not finished, so heavy items remain a problem to fix at the source.

```mermaid
stateDiagram-v2
  [*] --> Pending
  Pending --> Composing: idle time available
  Composing --> Paused: frame deadline near
  Paused --> Composing: next idle time
  Composing --> Measured: composition complete and applied
  Measured --> Visible: scrolled into viewport
  Pending --> InFrame: became visible before prefetch
  InFrame --> Visible
```

### Q7. Why is reading `LazyListState` in a composable a performance risk, and what do you do instead?

`LazyListState` properties are snapshot state. Reading `firstVisibleItemScrollOffset` in composition subscribes that scope to every pixel of scroll, and `firstVisibleItemIndex` to every row change. If that scope is the whole screen, the screen recomposes continuously while scrolling. For a derived decision, wrap it: `val showTop by remember { derivedStateOf { state.firstVisibleItemIndex > 2 } }`, which recomposes only when the boolean flips. For visual effects, read in `graphicsLayer {}` or `offset {}`, which only touch draw or placement. For side effects such as analytics or loading more, use `snapshotFlow { ... }` in a `LaunchedEffect`; it emits only when its result changes. The same applies to `layoutInfo`, which changes on every scroll.

### Q8. How do lazy grids and staggered grids differ, and how do spans work?

A lazy grid lays items out in rows (for a vertical grid) of equal-height lines; each row's height is the tallest cell. `GridCells.Fixed(n)` gives n columns, `GridCells.Adaptive(minSize)` fits as many as possible above a minimum, which handles phones, tablets and foldables without size class code, and `GridCells.FixedSize` fixes the cell width. `span = { GridItemSpan(maxLineSpan) }` makes headers span the full line. A staggered grid places each item in the currently shortest lane, so items keep their own heights, which suits image walls. `StaggeredGridItemSpan.FullLine` spans all lanes. The staggered trade-off is that lane assignment depends on measured heights, so items whose height changes after loading make the layout reshuffle; give images a known aspect ratio.

### Q9. How do you implement sticky headers and grouped lists?

In a `LazyColumn`, `LazyRow` or lazy grid, `stickyHeader { }` adds an item that pins to the leading edge while its section scrolls, and is pushed away by the next header. I build the list from grouped data: for each group, a `stickyHeader` with a key such as `"header-$groupId"` and a header content type, then `items` for the group's rows with their own keys and content type. Grouping should happen in the ViewModel or a `remember(items)` block, not inside the DSL on every recomposition, because the DSL re-runs whenever its inputs change. For accessibility, headers should be marked with `Modifier.semantics { heading() }` so TalkBack users can jump between sections.

### Q10. Explain nested scrolling in Compose. How would you build a collapsing toolbar?

Scrollable components dispatch scroll deltas through a nested scroll chain. Before consuming a drag, the child offers it to ancestors through `onPreScroll`; after consuming, it offers the remainder through `onPostScroll`; flings follow the same pattern with `onPreFling` and `onPostFling`. Any ancestor can join with `Modifier.nestedScroll(connection)`. For a collapsing toolbar, the connection's `onPreScroll` consumes upward scroll to collapse the bar until it is fully collapsed, then lets the list scroll; `onPostScroll` expands the bar with leftover downward scroll once the list reaches the top. Material 3 packages this as `TopAppBarScrollBehavior` with `exitUntilCollapsed`, `enterAlways` and `pinned`. I store the offset in a float state and read it in `graphicsLayer` or a layout modifier, so collapsing never recomposes the screen.

### Q11. Why does nesting a `LazyColumn` inside a vertically scrolling `Column` crash, and what is the fix?

A vertically scrolling `Column` measures its content with an infinite max height. A `LazyColumn` needs a bounded height to know its viewport and how many items to compose, so it throws an `IllegalStateException`. Giving it a fixed height avoids the crash but creates two nested vertical scroll areas, which is awkward UX. The right fix is one `LazyColumn` whose DSL contains everything: the header content as `item {}` blocks and the list as `items(...)`, each with keys and content types. Different-direction nesting, such as a `LazyRow` carousel inside a `LazyColumn`, is fine and is the normal way to build feeds.

### Q12. How do you integrate Paging 3 with a lazy list correctly?

Collect with `collectAsLazyPagingItems()` from a flow that the ViewModel has `cachedIn(viewModelScope)`, so configuration changes do not restart paging. In the list, use `items(count = items.itemCount, key = items.itemKey { it.id }, contentType = items.itemContentType { ... })` and read `items[index]` inside the item; that read is what tells Paging where the user is and triggers loads near the edges. Handle `null` as a placeholder with a realistic size. Render `loadState.refresh` for full-screen loading and errors and `loadState.append` as a footer item with retry. Do not loop over `items[index]` to compute something, because every such read counts as a view and can trigger loads; `peek(index)` or `itemSnapshotList` looks at loaded items without that. And keep placeholders realistically sized, especially with a `RemoteMediator`, so the list does not request page after page to fill a screen of zero-height rows.

### Q13. How are item animations done, and what do they depend on?

`Modifier.animateItem()` on the root of an item's content animates insertions (fade in), removals (fade out) and position changes (placement), each with a configurable spec or `null` to disable. It replaced `animateItemPlacement()` in Compose 1.7. It depends on keys: the layout matches old and new positions of the same key to animate a move; with index identity, a move looks like two items changing content. Animations are driven in placement and layer properties, so they do not recompose items. Large batch updates can produce noisy animations; for a full refresh I usually disable placement animation or scroll to the top first.

### Q14. How is scroll position preserved across configuration changes, process death and data updates?

`rememberLazyListState()` is saveable: it stores the first visible index and scroll offset, so it survives rotation and process death. Two conditions matter. First, the first non-empty layout after restoration must already contain enough items. The state waits through a completely empty list, but if the first items it sees are only a loading row, a header or a short first page, the position is clamped to those and lost. So emit no items until the data is there; holding data in the ViewModel (and `cachedIn` for Paging) avoids the problem on rotation. Second, keys must be stable, so the list can re-anchor to the same item even if indices changed. For data updates, the list keeps the first visible item's key in place when items are inserted above it, which is why a feed with keys does not jump when new items arrive at the top. When you want the opposite (jump to new content), call `scrollToItem(0)` explicitly, or `requestScrollToItem` when the change happens in the same frame as the data update.

### Q15. How would you track item impressions in a lazy list?

For per-item impressions with a visibility threshold and dwell time, I use `Modifier.onVisibilityChanged(minDurationMs = 1000, minFractionVisible = 0.5f)` on the item; it is built on `onLayoutRectChanged`, which is cheaper than `onGloballyPositioned`. `Modifier.onFirstVisible` was deprecated in Compose 1.12 in favour of it. For list-level logic, such as batching or deduplicating, I use `snapshotFlow` over `layoutInfo.visibleItemsInfo` in a `LaunchedEffect`, report only keys that were not visible before, and deduplicate by key in the ViewModel so scrolling back does not double count. I avoid `LaunchedEffect(Unit)` inside items, because it fires on every composition of the item, including re-composition after disposal and possibly during prefetch.

### Q16. How do you measure scroll performance, and what numbers do you look at?

Locally, I judge smoothness in a release build with R8 and a baseline profile, because debug Compose is not representative. Layout Inspector needs a debuggable build, so I use it only for recomposition counts, to see which items recompose during scroll. A Perfetto trace with composition tracing shows where frame time goes: composition, measure, draw, or RenderThread. For a repeatable number, a Macrobenchmark test flings the list with UI Automator and records `FrameTimingMetric`, which reports frame duration and frame overrun percentiles (P50, P90, P95, P99); I compare runs on the same device with `CompilationMode.Partial` using the baseline profile. In production, JankStats or Android vitals' slow and frozen frame data tell me whether real users see jank. I add a Macrobenchmark scroll test to CI so a regression in an item composable fails a build rather than a release.

> [!SENIOR]
> The senior addition is to treat scroll performance as a budget with ownership. Each feed item type has an owner team, a benchmark that scrolls a list of only that type, and a recorded baseline. When a team adds a heavy item (video preview, nested carousel), the benchmark shows the cost before it ships, and the conversation is about the trade-off, not about blame after the fact.

### Q17. What are the most common causes of slow list items, and how do you fix them?

The usual list: heavy work in composition (date formatting, markdown parsing, sorting) that should be precomputed in the ViewModel into a UI model; unstable item parameters, mostly solved by strong skipping but still worth checking for lambdas that capture changing values; deep or wide item trees where a flatter custom `Layout` would do; images without a known size, which cause relayout and zero-height item problems; `SubcomposeLayout` or `BoxWithConstraints` inside every item; reading scroll state inside items; per-item `remember` of expensive objects that should be shared; and missing content types, which make reuse ineffective. The fix pattern is always the same: measure, find the dominant cost in a trace, move work out of the frame (to the ViewModel, to `remember` with the right keys, or to a cheaper phase), and measure again.

### Q18. Design a home feed with mixed item types, horizontal carousels and video previews that auto-play.

The ViewModel exposes a list of immutable UI models (a sealed interface with one subtype per item kind), already formatted for display, with stable IDs. The `LazyColumn` uses those IDs as keys and a small enum as content types. Carousels are `LazyRow`s inside items, each with its own `rememberLazyListState()`, which the outer list's saveable state holder preserves when the row scrolls away. Images have known aspect ratios from the API. For video, only one player should play at a time: items report visibility with `onVisibilityChanged(minFractionVisible = 0.6f)`, the screen keeps a single shared player and attaches it to the most visible video item, so no item ever creates its own player, and the shared one is released with the screen. I tune the cache window ahead for tall media and keep the behind window small to bound memory. Paging drives the data if the feed is long, and a Macrobenchmark scroll test guards frame overrun percentiles.

> [!SENIOR]
> Mention what you would not do: one `ExoPlayer` per item (memory and decoder limits on low-end devices), video previews that start loading during prefetch before the item is visible, or carousels that remember position in a plain `remember` and reset every time the user scrolls back.

### Q19. Your team is migrating a large `RecyclerView` screen to Compose. How do you approach it?

I migrate incrementally. Step one is often to render item views with Compose inside the existing `RecyclerView` (a `ComposeView` in each `ViewHolder`, relying on the default `DisposeOnDetachedFromWindowOrReleasedFromPool` strategy, which keeps compositions alive while views are recycled), which modernises item UI without touching scrolling, decorations, `ItemTouchHelper` or analytics. Step two replaces the `RecyclerView` with a `LazyColumn` when the remaining View-specific features have Compose equivalents: `animateItem()` for item animations, keys instead of `DiffUtil` identity, content types instead of view types, `Modifier` spacing instead of `ItemDecoration`, and nested scroll interop with any remaining `CoordinatorLayout`. I benchmark both versions with the same Macrobenchmark scroll test so the decision is based on frame metrics, and I keep the old implementation behind a feature flag for one release to roll back if production jank metrics regress.

## Problem solving

### Problem 1: Load more without recomposing on every scroll

A screen needs to call `viewModel.loadMore()` when the user is within five items of the end of a list. A teammate wrote:

```kotlin
@Composable
fun Catalogue(items: List<Product>, onLoadMore: () -> Unit) {
    val state = rememberLazyListState()
    val lastVisible = state.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
    if (lastVisible >= items.size - 5) onLoadMore()
    LazyColumn(state = state) {
        items(items, key = { it.id }) { ProductRow(it) }
    }
}
```

What is wrong, and how do you fix it?

#### Solution

Three problems. It reads `layoutInfo` in composition, so `Catalogue` recomposes on every scroll frame. It calls `onLoadMore()` from composition, which is a side effect that can run many times per frame and during recompositions that are discarded. And it fires repeatedly while the condition stays true.

```kotlin
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.filterNotNull

@Composable
fun Catalogue(
    items: List<Product>,
    onLoadMore: () -> Unit,
    threshold: Int = 5,
) {
    val state = rememberLazyListState()
    val currentOnLoadMore by rememberUpdatedState(onLoadMore)

    // The list size while the user is near its end, otherwise null.
    // Recalculated on scroll, but only notifies when that value changes.
    val nearEndOfSize = remember(state, threshold) {
        derivedStateOf {
            val info = state.layoutInfo
            val lastVisible = info.visibleItemsInfo.lastOrNull()?.index
            info.totalItemsCount.takeIf { lastVisible != null && lastVisible >= it - threshold }
        }
    }

    LaunchedEffect(nearEndOfSize) {
        snapshotFlow { nearEndOfSize.value }
            .filterNotNull() // on reaching the end, and again if a page still leaves us there
            .collect { currentOnLoadMore() }
    }

    LazyColumn(state = state) {
        items(items, key = { it.id }) { ProductRow(it) }
    }
}
```

`totalItemsCount` comes from `layoutInfo`, so the condition uses the list's own view of its size. When new items arrive, `totalItemsCount` grows, the value becomes `null`, and the next approach to the end fires again. If a page is so short that the user is still near the end, the value changes to the new size and fires at once; a plain boolean would stay `true` and never ask again. The ViewModel must still guard against concurrent loads (an `isLoading` flag or a `Mutex`), because UI signals can repeat. `rememberUpdatedState` keeps the effect from restarting when the caller passes a new lambda. If the data is paged anyway, Paging 3 does all of this through index access, which is the better answer for a real catalogue.

### Problem 2: A chat list that keeps its place

Build the message list for a chat screen: newest messages at the bottom, the list stays pinned to the bottom when a new message arrives if the user is already at the bottom, does not jump when older history is prepended at the top, and shows a "new messages" button when the user has scrolled up and a message arrives.

#### Solution

```kotlin
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

/** [messages] is ordered newest first. */
@Composable
fun ChatMessages(messages: List<ChatMessage>, modifier: Modifier = Modifier) {
    val state = rememberLazyListState()
    val scope = rememberCoroutineScope()

    var unseen by rememberSaveable { mutableStateOf(false) }
    // Saved, so a rotation does not look like a new message.
    var lastNewestId by rememberSaveable { mutableStateOf<String?>(null) }
    // Whether the user was reading the newest messages, decided when a scroll ends.
    // Inserting an item is not a scroll, so this still holds the position the user
    // chose before the new message arrived.
    var followNewest by remember { mutableStateOf(true) }

    LaunchedEffect(state) {
        snapshotFlow { state.isScrollInProgress }
            .filter { inProgress -> !inProgress }
            .collect {
                // With reverseLayout, index 0 is the newest message at the bottom.
                followNewest = state.firstVisibleItemIndex == 0 &&
                    state.firstVisibleItemScrollOffset < 50
                if (followNewest) unseen = false
            }
    }

    val newestId = messages.firstOrNull()?.id
    LaunchedEffect(newestId) {
        if (newestId == null || newestId == lastNewestId) return@LaunchedEffect
        lastNewestId = newestId
        if (followNewest) state.animateScrollToItem(0) else unseen = true
    }

    Box(modifier) {
        LazyColumn(
            state = state,
            // Bottom-anchored: the list starts at the bottom and grows upwards.
            reverseLayout = true,
        ) {
            items(messages, key = { it.id }, contentType = { it.kind }) { message ->
                MessageBubble(message)
            }
        }
        if (unseen) {
            SmallFloatingActionButton(
                onClick = { scope.launch { state.animateScrollToItem(0) } },
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp),
            ) { Text("New messages") }
        }
    }
}
```

Why it works:

- **Reverse layout** anchors the list at the bottom, so the natural "start" of the list is the newest message, and a chat that opens shows the latest messages with no scroll call.
- **Keys** make prepending older history (which appends to the end of a newest-first list, at the visual top) and inserting a new message (index 0) safe: the list anchors to the key of the first visible item, so the user's reading position does not move when either happens.
- **Deciding "follow the newest" when a scroll ends**, in a `snapshotFlow` outside composition, means the screen never recomposes per scroll pixel, and the decision reflects where the user chose to be. Checking the position at the moment a message arrives is fragile: key anchoring has just shifted the first visible index from 0 to 1, so the check would wrongly say the user scrolled up.
- The **effect keyed by the newest ID** decides between auto-scrolling and showing the button. An effect also runs when the screen is recreated, so the last handled ID is saved and compared; otherwise a rotation would show the button with no new message.

Paging the history with Paging 3 fits the same structure. Trade-off to mention: a threshold of 50 px for "at bottom" is a product decision; some apps use "the newest message is at least partly visible" from `layoutInfo` instead.

### Problem 3: Carousels that forget their position

A home screen has a vertical list of sections, each a horizontal carousel. Users report that when they scroll down and back up, carousels jump back to the first card. The code:

```kotlin
LazyColumn {
    items(sections) { section ->
        val rowState = remember { LazyListState() }
        LazyRow(state = rowState) {
            items(section.cards) { CardTile(it) }
        }
    }
}
```

#### Solution

Two causes. The section items have no keys, so their identity is the index; and the row state is held in a plain `remember`, which is lost when the item scrolls far enough away to be disposed. Lazy layouts already save `rememberSaveable` state of disposed items in a `SaveableStateHolder` keyed by item key, so the fix is to use both a key and saveable state:

```kotlin
LazyColumn {
    items(sections, key = { it.id }, contentType = { "carousel" }) { section ->
        // Saveable: restored by the outer list's SaveableStateHolder under section.id.
        val rowState = rememberLazyListState()
        LazyRow(state = rowState) {
            items(section.cards, key = { it.id }) { CardTile(it) }
        }
    }
}
```

Now each carousel's first visible card and offset are saved under the section's ID when it is disposed and restored when it comes back, and they also survive configuration changes and process death. If the product needs positions to persist across app restarts or be shared with other screens, hoist them: keep a `Map<SectionId, Int>` of first visible card in the ViewModel (or `SavedStateHandle` for process death), initialise each `LazyListState` from it and report changes back with `snapshotFlow`. Cost: saved state per section is a few integers, so even hundreds of sections are cheap.

## Recap

- Lazy layouts are `SubcomposeLayout`s: the DSL describes intervals, items are composed during measure, and unprepared items are composed inside the frame that shows them.
- Use a scrolling `Column` for short bounded content and lazy layouts for long or unbounded data.
- Keys give items identity: state, saved state, animations and scroll anchoring follow data; keys must be unique, stable and `Bundle`-storable.
- `contentType` makes composition reuse effective in heterogeneous lists.
- Prefetch prepares items between frames; since Compose 1.13 the `LazyLayoutCacheWindow` is passed to the composable, and the default ahead window is dynamic (10% to 50% of the viewport).
- Pausable composition (default for lazy prefetch since 1.10) spreads item composition across frames but does not make heavy items cheap.
- Read scroll state through `derivedStateOf`, `graphicsLayer {}` or `snapshotFlow`, never raw in a large composable.
- Nested scroll uses pre and post scroll and fling callbacks; same-direction nesting needs a bounded size, and one `LazyColumn` with typed items is usually the right answer.
- Paging: `itemKey`, `itemContentType`, index reads drive loading, and placeholders need realistic sizes.
- Measure in release builds with baseline profiles: Layout Inspector, Perfetto, Macrobenchmark `FrameTimingMetric`, and production frame metrics.
