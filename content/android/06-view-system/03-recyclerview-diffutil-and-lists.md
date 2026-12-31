---
title: RecyclerView, DiffUtil & Lists
summary: How RecyclerView recycles views through scrap, cache and pool, how LayoutManagers, prefetch and item animations work, how DiffUtil computes updates, and how to make lists fast and correct at scale.
level: advanced
tags: [android, kotlin, views, recyclerview, diffutil, listadapter, performance, lists]
checked: 2026-12-23
---

## Overview

`RecyclerView` is the View system's answer to long and dynamic lists. It creates only as many item views as fit on screen plus a few extra, and **recycles** them as the user scrolls, rebinding new data into existing views instead of inflating new ones. Around that core it splits responsibilities into replaceable parts: an `Adapter` that creates and binds views, a `LayoutManager` that positions them, an `ItemAnimator` for changes, `ItemDecoration`s for dividers and spacing, and a `Recycler` that manages reuse.

RecyclerView 1.4.0 (January 2025) is the current stable release, and the library is in maintenance mode with critical fixes only: Android is Compose first, and new lists are usually `LazyColumn`. RecyclerView still powers the feeds, chats and catalogues of most large apps, and it is one of the most asked View topics because it tests several things at once:

- Do you understand the recycling mechanism (scrap, cache, pool) well enough to explain bugs like "the wrong image appears in a row"?
- Do you know how DiffUtil works, what it costs, and how `ListAdapter` uses it on a background thread?
- Can you make a complex feed with nested carousels scroll smoothly on a 120 Hz device?
- Can you explain the trade-offs of `notifyDataSetChanged`, stable IDs and payloads?

Paging 3 integration lives in the Jetpack Libraries section and Compose's lazy lists in the Jetpack Compose section. Touch and nested scrolling mechanics are in the touch events topic.

## How it works under the hood

### The moving parts

```mermaid
flowchart TD
  RV["RecyclerView"] --> LM["LayoutManager: positions children, decides what is visible"]
  RV --> AD["Adapter: creates and binds ViewHolders"]
  RV --> RC["Recycler: scrap, cache, pool"]
  RV --> IA["ItemAnimator: add, remove, move, change"]
  RV --> ID["ItemDecorations: offsets and drawing"]
  LM -->|"getViewForPosition"| RC
  RC -->|"createViewHolder, bindViewHolder"| AD
  RC --> POOL["RecycledViewPool: per view type"]
```

- **ViewHolder** wraps one item view and caches references to its children so binding does not call `findViewById` repeatedly. It also carries bookkeeping: its current position, item view type, item id, flags (bound, invalid, removed, update needed) and whether it is recyclable.
- **Adapter** answers `getItemCount`, `getItemViewType`, `onCreateViewHolder` (inflate) and `onBindViewHolder` (put data in), and publishes change notifications.
- **LayoutManager** owns the layout algorithm and scrolling: `LinearLayoutManager`, `GridLayoutManager`, `StaggeredGridLayoutManager`, or a custom one. It asks the Recycler for views by adapter position and adds them as children.
- **Recycler** decides where a view for a given position comes from.

### Where a ViewHolder comes from

When a LayoutManager needs the view for position P, `Recycler.getViewForPosition(P)` calls `tryGetViewHolderForPositionByDeadline`, which looks in this order:

| Step | Source | Needs rebinding? | What it is for |
| --- | --- | --- | --- |
| 0 | Changed scrap (pre-layout only) | No | Old version of a changed item, for the change animation |
| 1 | Attached scrap, hidden views, then the view cache, by position | No, if position and data are unchanged | Views temporarily detached during a layout pass, and views that just scrolled off |
| 2 | Attached scrap and cache by stable id (if `hasStableIds`) | Only if marked as needing update | Matching items after a data set change |
| 3 | `ViewCacheExtension` (custom, rarely used) | Depends | App-controlled cache |
| 4 | `RecycledViewPool` by view type | Yes | General reuse across positions |
| 5 | `adapter.createViewHolder()` | Yes | Nothing reusable available |

The three levels that matter in practice:

- **Scrap** (`mAttachedScrap`, `mChangedScrap`): during a layout pass, the LayoutManager detaches all current children into scrap and re-adds the ones it still needs. These views are still valid for their positions and are reused without binding. Scrap exists only during layout.
- **View cache** (`mCachedViews`): holds the last few ViewHolders that scrolled off screen, still bound to their positions. Its default size is 2, plus whatever prefetch adds. If the user scrolls back a little, the views return without `onBindViewHolder`. `setItemViewCacheSize(n)` changes it.
- **RecycledViewPool**: ViewHolders evicted from the cache go here, grouped by view type, reset (their data is considered stale). Default capacity is 5 per view type (`setMaxRecycledViews(type, max)` changes it). Anything taken from the pool must be rebound. When the pool for a type is full, the ViewHolder is dropped and garbage collected.

```mermaid
stateDiagram-v2
  state "Attached and visible" as Attached
  state "Attached scrap during layout" as Scrap
  state "View cache, still bound" as Cache
  state "RecycledViewPool, needs rebind" as Pool
  [*] --> Attached: created and bound
  Attached --> Scrap: layout pass detaches
  Scrap --> Attached: reused at same position
  Attached --> Cache: scrolled off screen
  Cache --> Attached: scrolled back, no bind
  Cache --> Pool: evicted from cache
  Pool --> Attached: rebound for a new position
  Pool --> [*]: pool full, dropped
```

This explains the classic bug: a row shows the previous item's image for a moment, or permanently. A ViewHolder from the pool still has the old item's views. If `onBindViewHolder` does not reset every field (sets an image only when a URL is present, toggles visibility only in one branch) or an image request for the old item completes after rebinding, stale content appears. Every bind must set every visible property, and async loads must be cancelled or checked against the current item on rebind (image loaders such as Coil and Glide do this when you load into the view).

### The layout process and predictive animations

`RecyclerView.onLayout` runs `dispatchLayout()`, which has three steps:

1. **`dispatchLayoutStep1` (pre-layout)**: process pending adapter updates, record the position and bounds of current children for animations, and, if the ItemAnimator supports predictive animations, run a **pre-layout** where the LayoutManager lays out as if the change had not happened, but also lays out views that are about to appear (so they can animate in from their old place).
2. **`dispatchLayoutStep2` (real layout)**: the LayoutManager lays out the final state with `onLayoutChildren`.
3. **`dispatchLayoutStep3` (post-layout)**: compare pre and post information and tell the ItemAnimator to animate appearances, disappearances, moves and changes.

Notifications such as `notifyItemInserted(3)` are recorded as `UpdateOp`s in the `AdapterHelper` and applied during this process, which is what lets RecyclerView animate an insertion: it knows exactly what changed. `notifyDataSetChanged()` gives no such information. RecyclerView must assume everything changed: all ViewHolders are marked invalid, no predictive animation is possible, and every visible item is rebound. With stable IDs it can at least match old and new ViewHolders by id and avoid recreating views.

### Change animations and payloads

When an item changes, `DefaultItemAnimator` by default **cross-fades** two ViewHolders: the old one (from changed scrap) fades out and a new one bound with the new data fades in. That means a change costs an extra ViewHolder, an extra bind and an animation, and it causes the familiar "flash" when a like counter updates.

Payloads avoid this. `notifyItemChanged(position, payload)` (or a payload returned from `DiffUtil.ItemCallback.getChangePayload`) is delivered to `onBindViewHolder(holder, position, payloads)`. If the payload list is not empty, `DefaultItemAnimator.canReuseUpdatedViewHolder` returns true, so the same ViewHolder is reused, there is no cross-fade, and you can update just the changed field. If you want no change animation at all, `(itemAnimator as SimpleItemAnimator).supportsChangeAnimations = false`.

### Prefetching with GapWorker

On Android 5.0 and higher, RecyclerView uses idle time between frames to prepare views before they are needed. While the main thread hands a frame to RenderThread, there is often time left before the next VSYNC. `GapWorker` estimates where the list is going from the scroll velocity, asks the LayoutManager which positions will appear next (`collectAdjacentPrefetchPositions`), and creates and binds those ViewHolders within a deadline based on how long creates and binds of that view type took previously. Prefetched holders go into the view cache, so the frame that scrolls them in only has to attach them.

Nested lists add **nested prefetch**: when a vertical list prefetches a row that contains a horizontal `RecyclerView`, the inner list can prefetch its first items too. `LinearLayoutManager.setInitialPrefetchItemCount(n)` on the inner LayoutManager says how many to prepare (the default is 2); set it to the number of items visible when the carousel first appears.

RecyclerView 1.4.0 traces bind and create with the item view type in Perfetto, and labels prefetches that turned out to be needed for the next frame, which makes "is prefetch working?" answerable from a trace.

### Positions: layout, binding and absolute

Because adapter updates are applied asynchronously (at the next layout), a ViewHolder's position can be ambiguous. The API distinguishes:

| Property | Meaning |
| --- | --- |
| `layoutPosition` | Position in the last layout pass: what the user sees |
| `bindingAdapterPosition` | Position in the adapter that bound it, after pending updates; `NO_POSITION` if the item was removed |
| `absoluteAdapterPosition` | Position in the RecyclerView's top-level adapter (differs with `ConcatAdapter`) |

`adapterPosition` was deprecated in RecyclerView 1.2.0 because it was ambiguous with `ConcatAdapter`. In click listeners, read `bindingAdapterPosition` at click time (never capture the `position` parameter of `onBindViewHolder` in a lambda) and ignore `NO_POSITION`, which happens when the item was removed but its view is still animating out.

### Stable IDs

`setHasStableIds(true)` plus `getItemId(position)` tells RecyclerView that each item has an id that does not change. Benefits: after `notifyDataSetChanged()`, ViewHolders can be matched by id (no recreation, cache and scrap reuse), and `ItemAnimator` can track items. Costs and rules: ids must be truly unique and stable for the same item (not the position, not `hashCode()` of a mutable object), and `setHasStableIds` must be called before an observer is registered (before setting the adapter). With `ListAdapter` and DiffUtil, stable IDs are usually unnecessary because DiffUtil produces precise notifications; they still help when you must call `notifyDataSetChanged()`.

### DiffUtil and the Myers algorithm

`DiffUtil` computes the minimal list of updates (inserts, removes, moves, changes) to turn an old list into a new one, then dispatches them as `notifyItem*` calls. It uses **Eugene Myers' difference algorithm**, the same family of algorithm behind many text diff tools.

- Myers finds the shortest edit script (fewest insertions and deletions) by exploring diagonals in the edit graph. Its time is O(N + D²), where N is the sum of the list sizes and D the length of the edit script, and space is O(N).
- DiffUtil's implementation is linear space. Myers does not detect moves; with `detectMoves = true` (the default in `calculateDiff(callback)`), DiffUtil runs an extra pass that matches removed and added items, costing O(MN) where M is the number of additions and N the number of removals. For lists with many changes, disabling move detection can be much faster.
- Lists are limited to 2^26 items.

You provide a callback:

| Method | Question | Typical implementation |
| --- | --- | --- |
| `areItemsTheSame(old, new)` | Is this the same entity? | Compare ids |
| `areContentsTheSame(old, new)` | Is what is displayed identical? | `old == new` for data classes |
| `getChangePayload(old, new)` | What exactly changed? | Return a description of changed fields, or null |

Correctness depends on these methods: if `areItemsTheSame` compares whole objects instead of ids, every edit becomes a remove plus an insert and animations look wrong; if `areContentsTheSame` compares references of new objects, every item looks changed and everything rebinds.

`DiffUtil.calculateDiff` is synchronous. For lists of hundreds or thousands of items, or expensive equality, run it off the main thread. That is what `AsyncListDiffer` and `ListAdapter` do.

### ListAdapter and AsyncListDiffer

`ListAdapter<T, VH>` wraps an `AsyncListDiffer`. When you call `submitList(newList)`:

1. If `newList` is the **same instance** as the current list, nothing happens (it returns early). This is the most common ListAdapter bug.
2. If the current list is `null` (the first submit) or the new list is `null`, it dispatches a simple insert or remove at once, without diffing. An empty list is still diffed.
3. Otherwise it increments a generation counter, computes the diff on a background executor (by default a small shared thread pool), and posts the result to the main thread.
4. On the main thread, if no newer `submitList` happened in the meantime (generation still matches), it swaps the current list and dispatches the updates. Results of stale diffs are dropped.
5. It calls the optional `commitCallback` once the list is committed.

```mermaid
sequenceDiagram
  participant VM as ViewModel
  participant LA as ListAdapter
  participant BG as Diff executor
  participant Main as Main thread
  VM->>LA: submitList new list, generation 7
  LA->>BG: calculateDiff old versus new
  VM->>LA: submitList newer list, generation 8
  LA->>BG: calculateDiff old versus newer
  BG-->>Main: result for generation 7
  Main->>Main: generation 8 pending, discard result 7
  BG-->>Main: result for generation 8
  Main->>LA: swap list, dispatchUpdatesTo adapter
  LA->>VM: commitCallback
```

The diff runs against the **currently displayed** list. Because the lists are read on a background thread, they must be immutable snapshots: mutating a list after submitting it, or submitting the same mutable list again, either does nothing or produces inconsistent diffs and the dreaded `IndexOutOfBoundsException: Inconsistency detected`.

### ItemDecoration

An `ItemDecoration` adds space and drawing without changing item layouts:

- `getItemOffsets(outRect, view, parent, state)`: insets the item's bounds (spacing, grid gutters). RecyclerView caches these offsets and recomputes them when an item is rebound or its position shifts, or when you call `invalidateItemDecorations()`.
- `onDraw(canvas, parent, state)`: draws below the items (dividers, section backgrounds).
- `onDrawOver(canvas, parent, state)`: draws above the items (sticky headers, scroll shadows).

Decorations are the right tool for dividers and spacing because they keep item layouts reusable across screens and avoid extra views per row. `MaterialDividerItemDecoration` covers the common divider case.

### ConcatAdapter

`ConcatAdapter` (RecyclerView 1.2.0) combines several adapters sequentially into one, for example a header adapter, the content `ListAdapter` and a loading footer. Each sub-adapter keeps its own data and notifications. Config options:

- `isolateViewTypes` (default true): view types of each adapter are remapped so that two adapters using type `0` do not share pooled ViewHolders. Set false only when adapters genuinely share view types and ViewHolder classes.
- `StableIdMode`: `NO_STABLE_IDS`, `ISOLATED_STABLE_IDS` (ids are remapped per adapter) or `SHARED_STABLE_IDS` (ids must be unique across adapters).

Paging 3's `withLoadStateHeaderAndFooter` returns a `ConcatAdapter`.

### Nested RecyclerViews and shared pools

A vertical feed of horizontal carousels creates one inner `RecyclerView` per carousel row, each with its own pool by default. As carousels scroll in and out, their item views cannot be reused across carousels, so the feed keeps inflating new carousel items. Fixes:

- Share one `RecycledViewPool` between all inner RecyclerViews (`innerRv.setRecycledViewPool(sharedPool)`), ideally owned by the outer adapter, with view types that are unique across the app's carousels.
- Call `(innerRv.layoutManager as LinearLayoutManager).recycleChildrenOnDetach = true` so that when a carousel row is recycled, its children are returned to the shared pool instead of staying attached to the detached inner list.
- Set `setInitialPrefetchItemCount` on inner LayoutManagers for nested prefetch.
- Save and restore each carousel's scroll position (keyed by item id), since a recycled inner list otherwise keeps or loses its offset at random. With `recycleChildrenOnDetach`, save it in the outer adapter's `onViewDetachedFromWindow`: by the time `onViewRecycled` runs, the inner list has no children and the saved state is empty.

### Performance knobs

| Knob | What it does | When it helps |
| --- | --- | --- |
| `setHasFixedSize(true)` | Item change notifications do not request layout of the RecyclerView itself | The RecyclerView's size does not depend on its content (almost always for full-screen lists) |
| `setItemViewCacheSize(n)` | Larger view cache of still-bound holders | Users scroll back and forth over short distances |
| `recycledViewPool.setMaxRecycledViews(type, n)` | More pooled holders per type | Many identical items visible at once, grids, shared pools |
| Payloads | Partial rebind, no cross-fade | Frequent small updates (likes, progress, timestamps) |
| `setInitialPrefetchItemCount(n)` | Nested prefetch count | Horizontal carousels in vertical feeds |
| Flat row layouts, fixed image sizes | Cheaper create and bind, no relayout on image load | Every list |
| `PrecomputedTextCompat` | Text measurement off the main thread | Long text in rows |
| Pre-populating the pool | Inflate holders before first scroll | Heavy first screen of a feed |

Do not put a `RecyclerView` with `wrap_content` height inside a `NestedScrollView` to "scroll everything together". The inner list is then measured with an unspecified height, lays out **all** items and recycles nothing. Use one RecyclerView with multiple view types, or `ConcatAdapter`, instead.

## Code examples

### A ListAdapter with DiffUtil, payloads and safe clicks

```kotlin
import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import coil3.load
import coil3.request.error
import coil3.request.placeholder
import com.example.databinding.ItemPostBinding

data class PostUi(
    val id: String,
    val author: String,
    val text: String,
    val avatarUrl: String?,
    val likeCount: Int,
    val likedByMe: Boolean,
)

/** Describes which fields changed so bind can update only those. */
private sealed interface PostChange {
    data object Likes : PostChange
}

private object PostDiff : DiffUtil.ItemCallback<PostUi>() {
    override fun areItemsTheSame(oldItem: PostUi, newItem: PostUi) = oldItem.id == newItem.id

    override fun areContentsTheSame(oldItem: PostUi, newItem: PostUi) = oldItem == newItem

    override fun getChangePayload(oldItem: PostUi, newItem: PostUi): Any? {
        // Only the like state changed: return a payload so the row is updated in place.
        val onlyLikes = oldItem.copy(likeCount = newItem.likeCount, likedByMe = newItem.likedByMe) == newItem
        return if (onlyLikes) PostChange.Likes else null
    }
}

class PostAdapter(
    private val onLike: (postId: String) -> Unit,
) : ListAdapter<PostUi, PostAdapter.PostHolder>(PostDiff) {

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PostHolder {
        val binding = ItemPostBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        return PostHolder(binding).also { holder ->
            // Set listeners once per holder, read the position at click time.
            binding.likeButton.setOnClickListener {
                val position = holder.bindingAdapterPosition
                if (position != RecyclerView.NO_POSITION) onLike(getItem(position).id)
            }
        }
    }

    override fun onBindViewHolder(holder: PostHolder, position: Int) {
        holder.bindAll(getItem(position))
    }

    override fun onBindViewHolder(holder: PostHolder, position: Int, payloads: MutableList<Any>) {
        if (payloads.isEmpty()) {
            onBindViewHolder(holder, position) // full bind
        } else {
            // Payloads may be merged: several changes can arrive in one list.
            if (payloads.any { it == PostChange.Likes }) holder.bindLikes(getItem(position))
        }
    }

    class PostHolder(private val binding: ItemPostBinding) : RecyclerView.ViewHolder(binding.root) {

        fun bindAll(post: PostUi) {
            binding.author.text = post.author
            binding.body.text = post.text
            // Always set the image, including the null case, so a recycled row
            // never shows the previous post's avatar. Coil cancels the old request.
            binding.avatar.load(post.avatarUrl) {
                placeholder(R.drawable.avatar_placeholder)
                error(R.drawable.avatar_placeholder)
            }
            bindLikes(post)
        }

        fun bindLikes(post: PostUi) {
            binding.likeCount.text = post.likeCount.toString()
            binding.likeButton.isSelected = post.likedByMe
        }
    }
}
```

The click listener is created once per ViewHolder rather than on every bind, which avoids allocating lambdas during scroll, and it reads `bindingAdapterPosition` at click time so it never acts on a stale position. `getChangePayload` makes a like update a partial bind with no cross-fade.

### Wiring it to a ViewModel with immutable snapshots

```kotlin
import android.os.Bundle
import android.view.View
import androidx.fragment.app.Fragment
import androidx.fragment.app.viewModels
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import androidx.recyclerview.widget.LinearLayoutManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import com.example.databinding.FragmentFeedBinding

class FeedViewModel(private val repository: FeedRepository) : ViewModel() {

    private val _posts = MutableStateFlow<List<PostUi>>(emptyList())
    val posts: StateFlow<List<PostUi>> = _posts.asStateFlow()

    fun toggleLike(postId: String) {
        // Produce a NEW list with a NEW item: never mutate the list ListAdapter holds.
        _posts.update { current ->
            current.map { post ->
                if (post.id != postId) post
                else post.copy(
                    likedByMe = !post.likedByMe,
                    likeCount = post.likeCount + if (post.likedByMe) -1 else 1,
                )
            }
        }
        // The repository queues and retries the change, and rolls the like back if the
        // server rejects it, so this call does not throw for a network error.
        viewModelScope.launch { repository.toggleLike(postId) }
    }
}

class FeedFragment : Fragment(R.layout.fragment_feed) {

    private val viewModel: FeedViewModel by viewModels { FeedViewModelFactory }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        val binding = FragmentFeedBinding.bind(view)
        val adapter = PostAdapter(onLike = viewModel::toggleLike)

        binding.list.apply {
            layoutManager = LinearLayoutManager(requireContext())
            setHasFixedSize(true) // full-screen list: its size never depends on items
            this.adapter = adapter
        }

        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.posts.collect { posts -> adapter.submitList(posts) }
            }
        }
    }
}
```

`StateFlow` conflates and only emits when the list is not equal to the previous one, and each emission is a fresh immutable list, which is exactly what `AsyncListDiffer` needs. Setting `binding.list.adapter = null` in `onDestroyView` is not required here because the adapter is a local created with the view and dies with it. If the adapter were a fragment property, it would keep the destroyed `RecyclerView` alive (the RecyclerView is registered as its observer), so there you must clear it.

### Multiple view types with a sealed model

```kotlin
import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import com.example.databinding.ItemHeaderBinding
import com.example.databinding.ItemMessageBinding

sealed interface ChatRow {
    val key: String

    data class DayHeader(val day: String) : ChatRow {
        override val key get() = "header-$day"
    }

    data class Message(val id: Long, val text: String, val mine: Boolean) : ChatRow {
        override val key get() = "msg-$id"
    }
}

class ChatAdapter : ListAdapter<ChatRow, RecyclerView.ViewHolder>(Diff) {

    override fun getItemViewType(position: Int): Int = when (getItem(position)) {
        is ChatRow.DayHeader -> R.layout.item_header // layout ids are unique ints, handy as types
        is ChatRow.Message -> R.layout.item_message
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        val inflater = LayoutInflater.from(parent.context)
        return when (viewType) {
            R.layout.item_header -> HeaderHolder(ItemHeaderBinding.inflate(inflater, parent, false))
            R.layout.item_message -> MessageHolder(ItemMessageBinding.inflate(inflater, parent, false))
            else -> error("Unknown view type $viewType")
        }
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        when (val row = getItem(position)) {
            is ChatRow.DayHeader -> (holder as HeaderHolder).bind(row)
            is ChatRow.Message -> (holder as MessageHolder).bind(row)
        }
    }

    class HeaderHolder(private val b: ItemHeaderBinding) : RecyclerView.ViewHolder(b.root) {
        fun bind(row: ChatRow.DayHeader) { b.day.text = row.day }
    }

    class MessageHolder(private val b: ItemMessageBinding) : RecyclerView.ViewHolder(b.root) {
        fun bind(row: ChatRow.Message) {
            b.text.text = row.text
            // Set both branches every time: the holder may have shown the other kind before.
            b.bubble.isActivated = row.mine
            b.status.visibility = if (row.mine) android.view.View.VISIBLE else android.view.View.GONE
        }
    }

    private object Diff : DiffUtil.ItemCallback<ChatRow>() {
        override fun areItemsTheSame(oldItem: ChatRow, newItem: ChatRow) = oldItem.key == newItem.key
        override fun areContentsTheSame(oldItem: ChatRow, newItem: ChatRow) = oldItem == newItem
    }
}
```

Using the layout resource id as the view type keeps types unique across adapters, which matters when pools are shared or when `ConcatAdapter` is configured with `isolateViewTypes = false`.

### Spacing with an ItemDecoration for a grid

```kotlin
import android.graphics.Rect
import android.view.View
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView

/** Equal gutters between columns and rows, with no outer edge spacing. */
class GridSpacingDecoration(private val spacingPx: Int) : RecyclerView.ItemDecoration() {

    override fun getItemOffsets(outRect: Rect, view: View, parent: RecyclerView, state: RecyclerView.State) {
        val position = parent.getChildAdapterPosition(view)
        if (position == RecyclerView.NO_POSITION) return
        val layoutManager = parent.layoutManager as GridLayoutManager
        val spanCount = layoutManager.spanCount
        val lp = view.layoutParams as GridLayoutManager.LayoutParams
        val column = lp.spanIndex

        // Split the gutter so every column ends up the same width.
        outRect.left = column * spacingPx / spanCount
        // lp.spanSize covers items that span several columns.
        outRect.right = spacingPx - (column + lp.spanSize) * spacingPx / spanCount
        outRect.top = if (layoutManager.spanSizeLookup.getSpanGroupIndex(position, spanCount) > 0) spacingPx else 0
    }
}
```

Adding margins in each item layout instead would double the gutter between items and leave uneven edges; the decoration computes offsets per column so all cells get equal width.

### A feed with nested carousels and a shared pool

```kotlin
import android.os.Parcelable
import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import com.example.databinding.ItemCarouselBinding

data class CarouselUi(val id: String, val title: String, val cards: List<CardUi>)

class FeedAdapter : ListAdapter<CarouselUi, FeedAdapter.CarouselHolder>(Diff) {

    // One pool for every carousel's cards: a card view leaving one carousel
    // can be reused by the next carousel that scrolls in.
    private val sharedCardPool = RecyclerView.RecycledViewPool().apply {
        setMaxRecycledViews(R.layout.item_card, 20)
    }

    // Each carousel's horizontal scroll position, keyed by carousel id.
    private val scrollStates = mutableMapOf<String, Parcelable?>()

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): CarouselHolder {
        val binding = ItemCarouselBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        val layoutManager = LinearLayoutManager(parent.context, LinearLayoutManager.HORIZONTAL, false).apply {
            initialPrefetchItemCount = 3 // cards visible when a carousel first appears
            recycleChildrenOnDetach = true // give cards back to the shared pool on recycle
        }
        binding.cards.layoutManager = layoutManager
        binding.cards.setRecycledViewPool(sharedCardPool)
        binding.cards.setHasFixedSize(true)
        return CarouselHolder(binding, CardAdapter())
    }

    override fun onBindViewHolder(holder: CarouselHolder, position: Int) {
        val carousel = getItem(position)
        val isNewCarousel = holder.boundId != carousel.id
        holder.bind(carousel, isNewCarousel)
        if (!isNewCarousel) return // same carousel, new cards: keep the current scroll
        // Restore this carousel's own scroll position, not the previous occupant's.
        val saved = scrollStates[carousel.id]
        if (saved != null) holder.layoutManager.onRestoreInstanceState(saved)
        else holder.layoutManager.scrollToPosition(0)
    }

    // Called just before the row is detached. recycleChildrenOnDetach then removes the
    // cards, so this is the last moment the scroll position can be read.
    override fun onViewDetachedFromWindow(holder: CarouselHolder) {
        holder.boundId?.let { scrollStates[it] = holder.layoutManager.onSaveInstanceState() }
    }

    // A row that returns from the view cache is attached again without a bind.
    override fun onViewAttachedToWindow(holder: CarouselHolder) {
        val saved = holder.boundId?.let { scrollStates[it] } ?: return
        holder.layoutManager.onRestoreInstanceState(saved)
    }

    override fun onViewRecycled(holder: CarouselHolder) = holder.clear()

    class CarouselHolder(
        private val binding: ItemCarouselBinding,
        private val cardAdapter: CardAdapter,
    ) : RecyclerView.ViewHolder(binding.root) {
        val layoutManager get() = binding.cards.layoutManager as LinearLayoutManager
        var boundId: String? = null
            private set

        fun bind(carousel: CarouselUi, isNewCarousel: Boolean) {
            boundId = carousel.id
            binding.title.text = carousel.title
            cardAdapter.submitList(carousel.cards)
            // Nested prefetch skips a list with pending notifications, such as the insert
            // submitList has just sent. Swapping the adapter in clears them.
            if (isNewCarousel) binding.cards.swapAdapter(cardAdapter, false)
        }

        fun clear() {
            boundId = null
            // With no current list, the next submitList applies at once instead of
            // showing the old carousel's cards until a background diff finishes.
            cardAdapter.submitList(null)
        }
    }

    private object Diff : DiffUtil.ItemCallback<CarouselUi>() {
        override fun areItemsTheSame(oldItem: CarouselUi, newItem: CarouselUi) = oldItem.id == newItem.id
        override fun areContentsTheSame(oldItem: CarouselUi, newItem: CarouselUi) = oldItem == newItem
        // Any payload makes RecyclerView rebind the same holder, which keeps its scroll position.
        override fun getChangePayload(oldItem: CarouselUi, newItem: CarouselUi): Any = Unit
    }
}
```

`CardAdapter` is an ordinary `ListAdapter` whose view type is `R.layout.item_card`. Saving the scroll state on detach and restoring it on bind or attach fixes the bug where scrolling one carousel and then scrolling down makes another carousel appear already scrolled. In a production feed the scroll state map would be saved with the screen's state so it survives configuration changes.

### Combining a header, content and a footer with ConcatAdapter

```kotlin
import androidx.recyclerview.widget.ConcatAdapter

val header = ProfileHeaderAdapter()          // single-item adapter
val posts = PostAdapter(onLike = viewModel::toggleLike)
val footer = LoadingFooterAdapter()          // shows a spinner when loading more

val config = ConcatAdapter.Config.Builder()
    .setIsolateViewTypes(true)               // default: types of each adapter never collide
    .setStableIdMode(ConcatAdapter.Config.StableIdMode.NO_STABLE_IDS)
    .build()

binding.list.adapter = ConcatAdapter(config, header, posts, footer)

// Later: each adapter keeps its own data and notifications.
footer.isLoading = true                       // inside, notifyItemInserted(0) or notifyItemRemoved(0)
```

Inside a ViewHolder of `posts`, `bindingAdapterPosition` is the position within `posts`, while `absoluteAdapterPosition` includes the header item. Use the binding position to index the sub-adapter's own list.

## Pitfalls and interview traps

> [!TRAP]
> **"`submitList` with the same list after modifying it will update the UI."** `AsyncListDiffer` returns early when the submitted list is the same instance as the current one, and even a copy is wrong if the items themselves were mutated in place, because the old list then already contains the new values and DiffUtil sees no change. Always submit a new list of new (immutable) items.

> [!TRAP]
> **"`notifyDataSetChanged()` is fine because it is simple."** It invalidates every ViewHolder, rebinds all visible items, disables predictive animations, and can force view recreation without stable ids. Lint flags it (`NotifyDataSetChanged`). Use `ListAdapter`, or specific `notifyItem*` calls, or at least stable ids.

> [!TRAP]
> **"Capture `position` from `onBindViewHolder` in the click lambda."** The bound position goes stale as soon as items are inserted or removed above, so clicks act on the wrong item. Set listeners in `onCreateViewHolder` and read `bindingAdapterPosition` when clicked, checking for `NO_POSITION`.

> [!WARNING]
> A bind that sets a property in only one branch (show a badge if premium, but never hide it) leaves stale state from the previous item on a recycled view. Every bind must set every property that any item can change, including visibility, enabled, selection, colours and images (with a placeholder for null).

> [!TRAP]
> **"Put a RecyclerView inside a NestedScrollView so the whole page scrolls."** With an unspecified height the RecyclerView lays out every item and recycles nothing. A 2,000-item list creates 2,000 ViewHolders. Use one RecyclerView with multiple view types or a `ConcatAdapter`.

> [!WARNING]
> `IndexOutOfBoundsException: Inconsistency detected. Invalid view holder adapter position` means the adapter's data changed without a matching notification before the next layout: a list mutated on a background thread, a notify call with the wrong range, or a mutable list shared with `ListAdapter`. Keep adapter data immutable and owned by the main thread, and let DiffUtil produce the notifications.

> [!TRAP]
> **"`areContentsTheSame` can compare ids."** That reports every item as unchanged, so updates never show. `areItemsTheSame` compares identity (ids), `areContentsTheSame` compares everything that is displayed. Mixing them up is the most common DiffUtil bug.

> [!TRAP]
> **"Stable ids can be the position or `hashCode()`."** An id must stay the same for the same item across data changes and be unique. Positions change on insert, and `hashCode()` of a data class changes when its content changes, which turns every edit into a remove and add.

## Interview questions

### Q1. What problem does RecyclerView solve compared with ListView?

Both reuse views, but `ListView` combined layout, recycling, animations and dividers in one class, and the ViewHolder pattern was optional, so many apps called `findViewById` on every bind. RecyclerView enforces the ViewHolder pattern and splits responsibilities into replaceable parts: Adapter for data and binding, LayoutManager for positioning (linear, grid, staggered, custom), ItemAnimator for change animations, ItemDecoration for dividers and spacing, and a Recycler with scrap, cache and pool. Fine-grained notifications (`notifyItemInserted`, `notifyItemMoved`) let it animate changes, and GapWorker prefetches views between frames. The cost is more setup code than `ListView` for trivial lists.

### Q2. Explain the ViewHolder pattern.

A ViewHolder wraps an item's root view and keeps references to the child views it binds, so binding is a set of field writes instead of tree walks with `findViewById`. In RecyclerView it is also the unit of recycling: it carries its position, view type, item id and state flags, and the Recycler moves ViewHolders between scrap, cache and pool. Good practice is to make ViewHolders dumb (bind data, forward clicks), to set listeners once at creation, and to keep business logic out of them. With ViewBinding, the binding object effectively is the holder's cache of views.

### Q3. Describe RecyclerView's recycling levels.

There are three main levels. Scrap holds views detached during a layout pass; they are reused at the same position with no rebinding, and scrap only exists while laying out. The view cache holds the last few ViewHolders that scrolled off (2 by default, plus prefetched ones), still bound to their positions, so scrolling back a little reattaches them without `onBindViewHolder`. The RecycledViewPool holds ViewHolders grouped by view type (5 per type by default); they must be rebound, and when the pool is full extra holders are discarded. The lookup order is scrap, cache by position, scrap and cache by stable id, an optional `ViewCacheExtension`, the pool, and finally `onCreateViewHolder`.

### Q4. Why does a recycled row sometimes show the wrong image or state?

Because a ViewHolder from the pool still holds the views of the item it last displayed. If `onBindViewHolder` does not overwrite every property (for example it sets an image only when a URL exists, or makes a badge visible but never hides it), the old values remain. Asynchronous work adds a second cause: an image request started for the previous item completes after the holder is rebound and paints the old image. The fixes are to set every property in every bind, including placeholders for null, and to use an image loader that cancels requests tied to the view, or to tag the holder with the current item id and ignore late results.

### Q5. What does `notifyDataSetChanged()` actually do, and why avoid it?

It tells RecyclerView that the data set changed in an unspecified way. RecyclerView marks every ViewHolder invalid, cannot run predictive item animations, rebinds every visible item and, without stable ids, cannot match old holders to new items, so it may also recreate views. For a single like update that is a full rebind of the screen and a visible flicker. Precise notifications (`notifyItemChanged(pos, payload)`, `notifyItemRangeInserted`) or `ListAdapter` with DiffUtil give RecyclerView the exact operations, so it rebinds only what changed and animates correctly. I accept `notifyDataSetChanged()` only for genuinely complete replacements, ideally with stable ids.

### Q6. How does DiffUtil work, and what is its complexity?

DiffUtil uses Eugene Myers' difference algorithm to find the shortest edit script of insertions and deletions between the old and new lists, in O(N + D²) time and O(N) space, where N is the total size and D the number of edits. Because Myers does not find moves, DiffUtil optionally runs a second pass matching removed items to added ones, which costs O(MN) in the number of additions and removals; you can turn it off with `detectMoves = false`. The result dispatches `notifyItemRangeInserted`, `Removed`, `Moved` and `Changed` calls through a `ListUpdateCallback`. It relies on your callback: `areItemsTheSame` for identity, `areContentsTheSame` for displayed equality, and optionally `getChangePayload` for partial updates. It runs synchronously, so for large lists it belongs on a background thread.

### Q7. How do ListAdapter and AsyncListDiffer work, and what are their rules?

`ListAdapter` delegates to an `AsyncListDiffer`. `submitList(newList)` returns immediately if the new list is the same instance as the current one, applies the first list and a `null` list at once without diffing, and otherwise computes the diff on a background executor against the currently shown list. Each submission increments a generation counter; when a result arrives on the main thread, it is applied only if no newer submission happened, so rapid updates do not apply out of order. On commit it swaps the list, dispatches updates and calls the optional commit callback. The rules follow from that: submit immutable snapshots, never mutate a submitted list or its items, use the commit callback for actions that depend on the new list (such as scrolling to a newly inserted item), and remember that `currentList` changes only after the diff completes.

### Q8. What are payloads and when would you use them?

A payload is extra information passed with a change notification, either through `notifyItemChanged(position, payload)` or from `DiffUtil.ItemCallback.getChangePayload`. It arrives in `onBindViewHolder(holder, position, payloads)`. When the list is non-empty, the default ItemAnimator reuses the same ViewHolder instead of cross-fading an old and a new one, and you can update only the fields that changed. I use payloads for frequent small updates: like counts, download progress, read receipts, relative timestamps. Payloads can be merged when several changes happen before a layout, so the bind code must handle a list containing several payloads, and must fall back to a full bind when the list is empty.

### Q9. What are stable IDs and what do they give you?

With `setHasStableIds(true)` and `getItemId(position)` returning a unique, unchanging id per item, RecyclerView can match ViewHolders to items by id rather than by position. After `notifyDataSetChanged()`, it can then reuse the matching holders from scrap and cache instead of treating them all as unknown, which reduces recreation and allows some animation. The ids must be unique and stable for the logical item: a database id is good; a position or a data class `hashCode()` is wrong. It must be enabled before the adapter is attached. With `ListAdapter`, precise DiffUtil notifications make stable ids mostly unnecessary.

### Q10. What is the difference between `layoutPosition`, `bindingAdapterPosition` and `absoluteAdapterPosition`?

`layoutPosition` is where the item was in the last layout pass, which is what the user currently sees. `bindingAdapterPosition` is the item's position in the adapter that bound it, taking pending updates into account; it returns `NO_POSITION` if the item has been removed. `absoluteAdapterPosition` is the position in the RecyclerView's top-level adapter, which differs from the binding position when the adapter is part of a `ConcatAdapter`. For click handling inside an adapter, use `bindingAdapterPosition` at click time and ignore `NO_POSITION`. The old `adapterPosition` was deprecated in 1.2.0 because it was ambiguous once ConcatAdapter existed.

### Q11. How does prefetching work?

On Android 5.0 and later, after the main thread hands a frame to RenderThread, there is often idle time before the next VSYNC. RecyclerView's `GapWorker` uses that window: from the scroll direction and velocity, the LayoutManager reports which positions will enter next, and GapWorker creates and binds those ViewHolders if it estimates, from previous timings for that view type, that the work fits before the frame deadline. Prefetched holders go into the view cache, so the frame that scrolls them in only attaches them. For nested horizontal lists, the outer prefetch can ask the inner LayoutManager to prefetch its first items, controlled by `setInitialPrefetchItemCount`. Custom LayoutManagers must implement `collectAdjacentPrefetchPositions` to benefit.

### Q12. What does `setHasFixedSize(true)` do?

It tells RecyclerView that its own size does not depend on the adapter's contents. Then, when items are inserted, removed or changed, RecyclerView can update its children without calling `requestLayout()` on itself, which would otherwise re-measure the RecyclerView and propagate layout up through its parents. It is right for almost every full-screen or fixed-height list, and wrong for a `wrap_content` list whose height should grow with its items. It does not affect `notifyDataSetChanged()`, which always relayouts, and it does not mean items have a fixed size.

### Q13. How do you build a fast feed of horizontal carousels inside a vertical list?

I give all inner RecyclerViews one shared `RecycledViewPool` with view types unique across carousels and a capacity sized to what is visible, set `recycleChildrenOnDetach = true` on inner LinearLayoutManagers so recycled carousel rows return their cards to the shared pool, set `initialPrefetchItemCount` to the number of cards visible on first appearance for nested prefetch, and `setHasFixedSize(true)` on inner lists. I save and restore each carousel's scroll state keyed by carousel id so recycled rows do not inherit another carousel's scroll offset (saved on detach, because `recycleChildrenOnDetach` empties the inner list before `onViewRecycled`). Rows and cards have fixed or ratio-based image sizes, flat layouts and payload updates. Then I verify with a Macrobenchmark scroll test and Perfetto's `RV onCreateViewHolder` counts: after warm-up, card creation during scroll should be close to zero.

> [!SENIOR]
> Also mention the touch side: horizontal carousels inside a vertical list need correct nested scrolling and touch slop handling so diagonal swipes do not fight, and snapping (`PagerSnapHelper` or `LinearSnapHelper`) changes the scroll feel. At team level, I would put these settings into a reusable "carousel row" component so every feature team gets them for free.

### Q14. What is ConcatAdapter and how does it handle view types and ids?

`ConcatAdapter` presents several adapters as one, in order, for example a header, the main list and a loading footer. Each sub-adapter keeps its own data and notifications, which ConcatAdapter translates to absolute positions. With `isolateViewTypes = true` (the default), view types from different adapters are remapped so they never share pooled holders, which is safe but prevents sharing; set it to false only if adapters really use the same holder classes for the same types. Stable ids are configured with `StableIdMode`: none, isolated (ids remapped per adapter) or shared (ids must be globally unique). Inside a sub-adapter use `bindingAdapterPosition`; `absoluteAdapterPosition` refers to the combined list.

### Q15. Your chat screen shows "Inconsistency detected" crashes in production. How do you debug it?

That exception means RecyclerView's view of the data and the adapter's data diverged: the adapter's item count or contents changed without a matching notification before the next layout. Common causes are mutating the adapter's list on a background thread, mutating a list that was passed to `submitList`, calling notify methods with wrong ranges, or calling `notifyItemInserted` after already adding the item via another path. I would check whether data is ever modified off the main thread, whether any list passed to `ListAdapter` is a `MutableList` reused elsewhere, and look at the stack trace for the layout step where it fails. The fix is structural: the ViewModel emits immutable `List`s through a `StateFlow`, the adapter is a `ListAdapter`, and no code holds a reference to the adapter's list.

> [!SENIOR]
> For chats specifically, I would also check pagination: inserting older messages at the top while new ones arrive at the bottom, from two different sources, is a classic race. Merging both into one ordered list in the data layer (often Room as the single source of truth) and submitting that one list removes the race entirely.

### Q16. How do you keep a chat list pinned to the bottom when new messages arrive, but not when the user scrolled up?

Use `LinearLayoutManager` with `stackFromEnd = true` (or `reverseLayout = true` with the newest message at position 0). Before submitting a new list, check whether the user is at the bottom: `findLastCompletelyVisibleItemPosition() == itemCount - 1` (with `reverseLayout`, the bottom is position 0 instead). Pass a commit callback to `submitList(list) { ... }` and, only if they were at the bottom, scroll to the newest message inside it, because the new item exists in the adapter only after the diff is committed. If the user had scrolled up, show a "new messages" pill instead of moving them. The commit callback is the key detail: scrolling right after `submitList` returns races with the background diff.

### Q17. How would you profile and fix a janky RecyclerView?

I reproduce on a low-end and a 120 Hz device with a Macrobenchmark scroll test using `FrameTimingMetric`, then capture a Perfetto trace. RecyclerView emits trace sections such as `RV onCreateViewHolder`, `RV onBindViewHolder` (with the view type; before 1.4.0 they were `RV CreateView` and `RV OnBindView`), `RV Prefetch` and `RV OnLayout`. Too many create sections during steady scroll means pool or cache problems (no shared pool for nested lists, too many view types, pool too small). Long bind sections mean heavy bind work: text formatting, date parsing, image decoding, layout inflation inside bind, or `requestLayout` from binding images without fixed sizes. Long `RV OnLayout` in steady scroll suggests `notifyDataSetChanged` or layout invalidation storms. Fixes follow the cause: precompute display strings in the ViewModel, flatten rows, fix image sizes, payloads, shared pools, larger caches, and `PrecomputedTextCompat`.

### Q18. RecyclerView is in maintenance mode. How do you decide whether to migrate a list to LazyColumn?

I look at value and risk. Value: new features planned on that screen, ongoing bugs in complex RecyclerView code (nested lists, custom animations), and the team's velocity in Compose. Risk: list size and performance requirements, dependencies on RecyclerView-specific libraries (ItemTouchHelper flows, custom LayoutManagers, selection library), and test coverage. A gradual path exists: Compose items inside RecyclerView through `ComposeView` ViewHolders (with the right `ViewCompositionStrategy`), then replacing the whole list with `LazyColumn` with keys and content types, which also gets Compose's prefetch and pausable composition. I benchmark before and after with the same Macrobenchmark scenario. For a stable, high-traffic list with no planned changes, I may leave it alone; maintenance mode means no new features, not that it stops working.

## Problem solving

### Problem 1: Implement a minimal diff-and-dispatch without ListAdapter

You maintain an older adapter that extends `RecyclerView.Adapter` with a `MutableList` field and calls `notifyDataSetChanged()` on every update. Without switching to `ListAdapter`, make updates precise and keep the diff off the main thread. Handle rapid successive updates correctly.

#### Solution

```kotlin
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

abstract class DiffingAdapter<T : Any, VH : RecyclerView.ViewHolder>(
    private val scope: CoroutineScope, // e.g. viewLifecycleOwner.lifecycleScope (Main dispatcher)
    private val sameItem: (T, T) -> Boolean,
    private val sameContent: (T, T) -> Boolean,
) : RecyclerView.Adapter<VH>() {

    protected var items: List<T> = emptyList()
        private set

    private var diffJob: Job? = null

    override fun getItemCount() = items.size

    fun update(newItems: List<T>) {
        // Cancel an in-flight diff: its result would be stale once applied.
        diffJob?.cancel()
        val oldItems = items          // snapshot of what is currently displayed
        val snapshot = newItems.toList() // defensive copy: caller may mutate theirs
        diffJob = scope.launch {
            val result = withContext(Dispatchers.Default) {
                DiffUtil.calculateDiff(object : DiffUtil.Callback() {
                    override fun getOldListSize() = oldItems.size
                    override fun getNewListSize() = snapshot.size
                    override fun areItemsTheSame(o: Int, n: Int) = sameItem(oldItems[o], snapshot[n])
                    override fun areContentsTheSame(o: Int, n: Int) = sameContent(oldItems[o], snapshot[n])
                }, /* detectMoves = */ true)
            }
            // Back on Main: swap data and dispatch in the same frame, before any layout.
            items = snapshot
            result.dispatchUpdatesTo(this@DiffingAdapter)
        }
    }
}
```

Why it works:

- The diff compares the currently displayed list with the new snapshot, both immutable from the adapter's point of view.
- Cancelling the previous job is the coroutine equivalent of `AsyncListDiffer`'s generation counter: a slow diff for update N cannot be applied after update N+1. Because `items` is only reassigned on the main thread right before dispatch, the "old" list of a newer diff is always the list on screen. Note that `withContext` checks for cancellation when it returns, so a cancelled diff never reaches the swap.
- `items = snapshot` and `dispatchUpdatesTo` happen together on the main thread, so RecyclerView never sees a count that disagrees with its notifications.

Complexity: O(N + D²) time per update for Myers plus O(MN) for move detection, off the main thread; O(N) memory for the snapshot. The trade-off versus `ListAdapter` is maintaining this code yourself; the benefit is a minimal change to a legacy adapter. In practice, migrating to `ListAdapter` is usually the better long-term step.

### Problem 2: The like button flashes and the list jumps

On a social feed, tapping "like" makes the row flash, and sometimes the list scrolls by a few pixels. The adapter is a `ListAdapter`; the ViewModel does this:

```kotlin
fun like(id: String) {
    val list = _posts.value as MutableList<PostUi>
    val index = list.indexOfFirst { it.id == id }
    list[index] = list[index].copy(likedByMe = true, likeCount = list[index].likeCount + 1)
    _posts.value = list
}
```

Find all the problems and fix them.

#### Solution

Problems:

1. **The same list instance is emitted.** `StateFlow` compares with `equals`, and the list instance is identical to the previous value, so `StateFlow` does not even emit. Where it does emit (for example a `LiveData` or a fresh collector), `submitList` sees the same instance and returns early. The UI updates only when something else triggers a rebind, which looks random.
2. **The list held by `ListAdapter` is mutated in place.** If it does update, DiffUtil compares the adapter's "old" list, which is the same mutated object, with the new one, so it finds no change, or it races with a diff in progress and causes inconsistency crashes.
3. **The flash** comes from the change animation: without a payload, `DefaultItemAnimator` cross-fades an old and a new ViewHolder.
4. **The jump** typically comes from the row's height changing during the cross-fade (two holders, one re-measured, an image without fixed size reloaded in the new holder) and from the full rebind reloading the avatar.

Fix:

```kotlin
// ViewModel: immutable state, new list, new item.
private val _posts = MutableStateFlow<List<PostUi>>(emptyList())

fun like(id: String) {
    _posts.update { current ->
        current.map { if (it.id == id) it.copy(likedByMe = true, likeCount = it.likeCount + 1) else it }
    }
}
```

```kotlin
// DiffUtil callback: describe like-only changes with a payload.
override fun getChangePayload(oldItem: PostUi, newItem: PostUi): Any? =
    if (oldItem.copy(likeCount = newItem.likeCount, likedByMe = newItem.likedByMe) == newItem) PostChange.Likes
    else null
```

With the payload, the same ViewHolder is reused, only the like count and button state are rebound, there is no cross-fade, the avatar is not reloaded, and the row height does not change. If the design needs a like animation, animate the button itself (for example an `AnimatedVectorDrawable` or a scale on the icon) in the payload bind path. The general rule: state in the ViewModel is immutable, every update produces new objects, and frequent small updates use payloads.

### Problem 3: A sectioned list with sticky headers

Design a contacts list grouped by first letter, with the current letter header sticking to the top while scrolling. Avoid adding a header view inside each row.

#### Solution

Model headers as their own rows so DiffUtil, accessibility and fast scrolling handle them, and draw the sticky copy with an `ItemDecoration` in `onDrawOver`.

```kotlin
import android.graphics.Canvas
import android.view.View
import androidx.recyclerview.widget.RecyclerView

sealed interface ContactRow {
    data class Header(val letter: Char) : ContactRow
    data class Person(val id: Long, val name: String) : ContactRow
}

fun buildRows(contacts: List<Pair<Long, String>>): List<ContactRow> =
    contacts.sortedBy { it.second.lowercase() }
        .groupBy { it.second.firstOrNull()?.uppercaseChar() ?: '#' } // contacts can have no name
        .flatMap { (letter, people) ->
            listOf(ContactRow.Header(letter)) + people.map { ContactRow.Person(it.first, it.second) }
        }

/**
 * Draws the header of the section at the top of the screen over the list.
 * The pinned header is pushed up by the next section's header as it arrives.
 */
class StickyHeaderDecoration(
    private val rowAt: (Int) -> ContactRow?,
    private val headerView: View, // a measured, laid out header view, reused for drawing
    private val bindHeader: (View, Char) -> Unit,
) : RecyclerView.ItemDecoration() {

    override fun onDrawOver(c: Canvas, parent: RecyclerView, state: RecyclerView.State) {
        val topChild = parent.getChildAt(0) ?: return
        val topPosition = parent.getChildAdapterPosition(topChild)
        if (topPosition == RecyclerView.NO_POSITION) return

        val letter = sectionLetterFor(topPosition) ?: return
        bindHeader(headerView, letter)
        ensureLaidOut(parent)

        // If the next section's header is about to reach the top, push the sticky one up.
        var offset = 0f
        for (i in 1 until parent.childCount) {
            val child = parent.getChildAt(i)
            val pos = parent.getChildAdapterPosition(child)
            if (pos != RecyclerView.NO_POSITION && rowAt(pos) is ContactRow.Header) {
                if (child.top < headerView.height) offset = (child.top - headerView.height).toFloat()
                break
            }
        }

        c.save()
        c.translate(0f, offset)
        headerView.draw(c)
        c.restore()
    }

    private fun sectionLetterFor(position: Int): Char? {
        var p = position
        while (p >= 0) {
            val row = rowAt(p)
            if (row is ContactRow.Header) return row.letter
            p--
        }
        return null
    }

    private fun ensureLaidOut(parent: RecyclerView) {
        val widthSpec = View.MeasureSpec.makeMeasureSpec(parent.width, View.MeasureSpec.EXACTLY)
        val heightSpec = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
        headerView.measure(widthSpec, heightSpec)
        headerView.layout(0, 0, headerView.measuredWidth, headerView.measuredHeight)
    }
}
```

Design notes:

- Headers are real rows (`ContactRow.Header`) with their own view type, so they scroll, diff and announce correctly with TalkBack. The decoration only paints the pinned copy, so it adds no views.
- `sectionLetterFor` walks back at most one section; for very large sections, precompute a position-to-section array when building rows (O(1) lookup, O(N) memory).
- The decoration draws a view that is not attached to the window, so it cannot receive touches; if tapping the sticky header must do something, handle the touch with an `OnItemTouchListener` that checks the header's bounds.
- Complexity per frame is O(visible children) to find the next header, which is a handful of views.
- In Compose, `LazyColumn`'s `stickyHeader {}` provides this out of the box, which is a good argument when deciding where to migrate first.

## Recap

- RecyclerView splits lists into Adapter, LayoutManager, ItemAnimator, ItemDecoration and Recycler; it is in maintenance mode (1.4.0 is the current stable) but still runs most production feeds.
- ViewHolders come from scrap (during layout, no bind), the view cache (2 by default, still bound), the pool (5 per type by default, needs rebind) or creation.
- Every bind must set every property and handle async loads, or recycled rows show stale data.
- `notifyDataSetChanged()` rebinds everything and kills animations; use DiffUtil, precise notifications, or stable ids when a full refresh is unavoidable.
- DiffUtil uses Myers' algorithm, O(N + D²) time and O(N) space, plus O(MN) for move detection; `areItemsTheSame` is identity, `areContentsTheSame` is displayed equality.
- `ListAdapter` diffs on a background thread, ignores the same list instance, drops stale results by generation, and needs immutable snapshots; use the commit callback for scroll-after-update.
- Payloads give partial binds without cross-fade; use them for frequent small updates.
- Use `bindingAdapterPosition` at click time, `setHasFixedSize(true)` for fixed-size lists, and shared pools, `recycleChildrenOnDetach` and initial prefetch counts for nested carousels.
- Never put a RecyclerView inside a NestedScrollView; combine sections with view types or `ConcatAdapter`.
- Profile with Macrobenchmark and Perfetto's RV sections before tuning, and weigh migration to `LazyColumn` by value and risk.
