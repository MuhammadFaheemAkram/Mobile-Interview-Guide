---
title: Scrolling and Slivers
summary: Scrollable, Viewport and ScrollPosition, why ListView.builder is lazy, sliver constraints and geometry, nested scrolling, pagination and restoring scroll position.
level: advanced
tags: [flutter, scrolling, slivers, listview, performance]
checked: 2026-12-23
---

## Overview

Almost every production screen scrolls, and most Flutter performance complaints come from scrolling: janky feeds, lists that build ten thousand items, headers that do not collapse correctly, tabs that lose their scroll position. Interviewers ask about slivers because they reveal whether you understand that a scroll view is a viewport laying out a small window of an arbitrarily long list, and that box layout and sliver layout are two different protocols.

A senior candidate should be able to explain what `ListView.builder` actually creates, why `shrinkWrap` is a smell, how `SliverAppBar` collapses, and how to design a paginated feed that stays smooth and keeps its position across tabs.

## How it works under the hood

### The three layers of a scroll view

```mermaid
flowchart TD
  A["ListView / CustomScrollView"] --> B["Scrollable: gestures, ScrollPosition, physics"]
  B --> C["Viewport: RenderViewport"]
  C --> D["Slivers: RenderSliverList, RenderSliverGrid, ..."]
  D --> E["Box children: your item widgets"]
```

- **Scrollable** listens for drags through a gesture recognizer, owns a **ScrollPosition** (the current `pixels`, `minScrollExtent`, `maxScrollExtent`, `viewportDimension`), and applies **ScrollPhysics** to turn user input and flings into position changes. It sends **ScrollNotification**s up the tree.
- **Viewport** is a render object with a fixed size on the main axis. It converts the scroll offset into **SliverConstraints** for each sliver in turn and paints only what is visible plus a cache area.
- **Slivers** are render objects that implement the sliver protocol instead of the box protocol. List slivers lay out box children on demand.

Every high-level scroll widget is sugar over this. `ListView` is a `BoxScrollView` whose `buildSlivers` returns one list sliver. `CustomScrollView` lets you pass the slivers yourself.

### ScrollController and ScrollPosition

A **ScrollController** is a handle that creates and tracks `ScrollPosition`s for the scrollables it is attached to. `controller.offset` and `position` need exactly one attached position: with the same controller on two lists, reading `offset` fails an assertion, while `jumpTo` and `animateTo` move both lists. The controller is a `ChangeNotifier`, so you must `dispose` it in `State.dispose`. With `keepScrollOffset: true` (the default), the position writes its `pixels` into the nearest `PageStorage` when a scroll ends and reads it back when recreated, but only if there is a `PageStorageKey` to store it under.

### ScrollPhysics

Physics decide how the position responds to drag deltas, overscroll and flings, and which **Simulation** runs after the finger lifts.

| Physics | Behaviour | Default on |
| --- | --- | --- |
| `BouncingScrollPhysics` | Allows overscroll with resistance, springs back | iOS, macOS |
| `ClampingScrollPhysics` | Stops at the edges; the overscroll indicator shows a stretch or glow | Android, others |
| `AlwaysScrollableScrollPhysics` | Scrollable even when content is shorter than the viewport | Needed for `RefreshIndicator` on short lists |
| `NeverScrollableScrollPhysics` | Ignores user scrolling | Inner lists driven by an outer scroll |
| `PageScrollPhysics` | Snaps to page boundaries | `PageView` |

Physics compose through a `parent`, so `const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics())` bounces even on a short list. Platform defaults come from `ScrollConfiguration` and its `ScrollBehavior`, which also decides which pointer devices can drag (desktop mouse drag is off by default).

### SingleChildScrollView lays out everything

`SingleChildScrollView` gives its child an unbounded main axis, lays it out completely, and then paints a clipped window of it. All widgets, elements and render objects for the full content exist all the time. That is fine for a form or a settings page, and wrong for anything that grows with data.

### What ListView variants actually build

| Constructor | Delegate | Children created | Use for |
| --- | --- | --- | --- |
| `ListView(children: [...])` | `SliverChildListDelegate` | All widget instances up front; elements built lazily | Short, fixed lists |
| `ListView.builder` | `SliverChildBuilderDelegate` | Only visible and cached indices | Long or unbounded lists |
| `ListView.separated` | Builder delegate with `2n - 1` items | Items and separators lazily | Lists with dividers |
| `ListView.custom` | Any `SliverChildDelegate` | Depends on delegate | Your own delegate, for example a custom extent estimate |

With a builder, `RenderSliverList` asks the child manager to create children starting from the first visible index, lays them out one by one until the viewport plus the cache extent (250 pixels on each side by default, set with `scrollCacheExtent`, which replaced the deprecated `cacheExtent`) is filled, and garbage-collects children that scroll out of that area.

### Why itemExtent and prototypeItem matter

Without a fixed extent, `RenderSliverList` only knows the size of a child after laying it out. Jumping to offset 50,000 means estimating, laying out from a known child forward and correcting with `scrollOffsetCorrection`. The scrollbar thumb size is also an estimate that jumps as items of different heights load.

- `itemExtent: 72` switches to `SliverFixedExtentList`. The visible index range is computed directly from the scroll offset, children get tight main-axis constraints, and jumps are constant time.
- `prototypeItem: const RideTile.placeholder()` switches to `SliverPrototypeExtentList`, which measures the prototype once and uses that extent for every item. Useful when the height depends on theme and text scale.
- `itemExtentBuilder` (a callback from index to extent) switches to a varied-extent list for known but different sizes.

### The sliver protocol

A sliver receives **SliverConstraints** and returns **SliverGeometry**.

| SliverConstraints field | Meaning |
| --- | --- |
| `scrollOffset` | How far the start of this sliver has scrolled past the leading edge |
| `remainingPaintExtent` | Visible space left in the viewport for this sliver |
| `remainingCacheExtent`, `cacheOrigin` | Space left including the cache area |
| `crossAxisExtent` | Width for a vertical list |
| `overlap` | How much a previous pinned sliver covers this one |
| `precedingScrollExtent` | Total scroll extent of slivers before this one |
| `userScrollDirection`, `axisDirection`, `growthDirection` | Direction information |

| SliverGeometry field | Meaning |
| --- | --- |
| `scrollExtent` | Total length of the sliver's content |
| `paintExtent` | How much it paints in the visible area now |
| `layoutExtent` | How much it pushes the next sliver; less than paint for pinned overlays |
| `maxPaintExtent` | Largest paint extent it could ever have |
| `hitTestExtent` | Area that receives hits |
| `cacheExtent` | How much of the cache area it consumed |
| `scrollOffsetCorrection` | Asks the viewport to adjust the offset and relayout |

The viewport lays slivers out in order, subtracting each one's `layoutExtent` from the remaining space. Once its content has scrolled past, a pinned header keeps painting its minimum extent while its `layoutExtent` shrinks, so the next sliver receives the difference as `overlap` and scrolls underneath it. That split between paint and layout extent is the whole trick behind pinned headers.

### The sliver catalogue

| Sliver | Purpose |
| --- | --- |
| `SliverList`, `SliverList.builder`, `SliverList.separated` | Lazy list |
| `SliverFixedExtentList` | List with constant item extent |
| `SliverGrid` | Lazy grid with a `SliverGridDelegate` |
| `SliverAppBar` | Collapsing, pinned, floating or snapping app bar |
| `SliverPersistentHeader` | Custom header with min and max extent |
| `PinnedHeaderSliver` | Simple header that stays pinned at its child's size (3.24+) |
| `SliverToBoxAdapter` | Wraps one box widget; not lazy |
| `SliverFillRemaining` | Fills the remaining viewport, for empty states and footers |
| `SliverMainAxisGroup` | Groups slivers so a pinned header only stays pinned within its group (sticky section headers) |
| `SliverPadding`, `SliverSafeArea`, `SliverVisibility`, `SliverOpacity` | Sliver versions of box utilities |

### Grid delegates

`SliverGridDelegateWithFixedCrossAxisCount` fixes the number of columns; `SliverGridDelegateWithMaxCrossAxisExtent` fixes the maximum tile width and computes the column count from the available width, which is usually the better responsive choice. Both size tiles by `childAspectRatio` or by an explicit `mainAxisExtent`. Tiles in a standard grid all share one size; staggered or masonry layouts need a custom `SliverGridLayout` or a package.

### Keep-alive

Children that leave the cache area are disposed, including their `State`. To keep state (a playing video, a form being typed), the item's `State` mixes in **AutomaticKeepAliveClientMixin**, returns `true` from `wantKeepAlive`, and calls `super.build(context)`. The builder delegates wrap each child in an `AutomaticKeepAlive` (because `addAutomaticKeepAlives` defaults to `true`), which listens for the keep-alive request and keeps the element alive off-screen. Kept-alive children still cost memory, so use it sparingly.

### Nested scrolling

A collapsing header above a `TabBarView` of independent lists needs two scroll positions to cooperate: the outer one moves the header until it collapses, then the inner list scrolls. `NestedScrollView` coordinates an outer and inner position through a shared coordinator. Each inner list must use `SliverOverlapInjector` with the handle from the outer `SliverOverlapAbsorber`, or its first items hide under the pinned header.

### Scroll notifications

Scrollables dispatch `ScrollStartNotification`, `ScrollUpdateNotification`, `OverscrollNotification`, `ScrollEndNotification` and `UserScrollNotification` (direction changes). A `NotificationListener<ScrollNotification>` above the scroll view receives them with `ScrollMetrics` (`pixels`, `extentBefore`, `extentAfter`, `maxScrollExtent`). Return `true` to stop the notification bubbling further. `notification.depth` tells you how many scrollables it passed through, which matters with nested scroll views.

## Code examples

### A profile screen with slivers

```dart
class DriverProfilePage extends StatelessWidget {
  const DriverProfilePage({super.key, required this.trips});

  final List<Trip> trips;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Scaffold(
      body: CustomScrollView(
        slivers: [
          SliverAppBar(
            pinned: true, // collapsed bar stays visible
            expandedHeight: 220,
            flexibleSpace: const FlexibleSpaceBar(title: Text('Ayesha K.')),
          ),
          SliverToBoxAdapter(child: _StatsCard(trips: trips)),
          // Sticky section header that only sticks within its group.
          SliverMainAxisGroup(
            slivers: [
              PinnedHeaderSliver(
                child: ColoredBox(
                  color: colors.surfaceContainerHighest,
                  child: const Padding(
                    padding: EdgeInsets.all(12),
                    child: Text('Recent trips'),
                  ),
                ),
              ),
              SliverList.builder(
                itemCount: trips.length,
                itemBuilder: (context, i) => TripTile(trip: trips[i]),
              ),
            ],
          ),
          // Fills leftover space when the list is short, so the footer
          // sits at the bottom instead of right under the last item.
          const SliverFillRemaining(
            hasScrollBody: false,
            child: Align(
              alignment: Alignment.bottomCenter,
              child: Padding(
                padding: EdgeInsets.all(16),
                child: Text('End of history'),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
```

### A custom collapsing header

```dart
class SearchHeaderDelegate extends SliverPersistentHeaderDelegate {
  const SearchHeaderDelegate();

  @override
  double get minExtent => 64;

  @override
  double get maxExtent => 160;

  @override
  Widget build(BuildContext context, double shrinkOffset, bool overlapsContent) {
    // 0.0 when fully expanded, 1.0 when fully collapsed.
    final t = (shrinkOffset / (maxExtent - minExtent)).clamp(0.0, 1.0);
    final colors = Theme.of(context).colorScheme;
    return ColoredBox(
      color: Color.lerp(colors.primaryContainer, colors.surface, t)!,
      child: Align(
        alignment: Alignment.lerp(Alignment.center, Alignment.centerLeft, t)!,
        child: const Padding(
          padding: EdgeInsets.symmetric(horizontal: 16),
          child: SearchBar(hintText: 'Where to?'),
        ),
      ),
    );
  }

  // Asked when a new delegate arrives; this one has no fields to compare.
  // (build itself runs whenever shrinkOffset changes.)
  @override
  bool shouldRebuild(SearchHeaderDelegate oldDelegate) => false;
}

// Usage inside CustomScrollView.slivers:
// const SliverPersistentHeader(pinned: true, delegate: SearchHeaderDelegate()),
```

### Infinite scroll with a threshold

```dart
class FeedController extends ChangeNotifier {
  FeedController(this._repo);

  final FeedRepository _repo;
  final items = <Post>[];
  String? _cursor;
  bool _loading = false;
  bool hasMore = true;
  Object? error;
  bool _disposed = false;

  Future<void> loadMore() async {
    if (_loading || !hasMore) return; // de-duplicate concurrent triggers
    _loading = true;
    error = null;
    notifyListeners();
    try {
      final page = await _repo.fetch(cursor: _cursor, limit: 20);
      if (_disposed) return;
      items.addAll(page.items);
      _cursor = page.nextCursor;
      hasMore = page.nextCursor != null;
    } catch (e) {
      error = e; // shown as a retry row, not a full-screen error
    } finally {
      _loading = false;
      if (!_disposed) notifyListeners(); // throws on a disposed notifier
    }
  }

  bool get isLoading => _loading;

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

// The owner creates the controller, calls loadMore() once for the first page
// (which must fill the screen, or nothing can scroll) and disposes it.
class FeedList extends StatelessWidget {
  const FeedList({super.key, required this.controller});

  final FeedController controller;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        return NotificationListener<ScrollNotification>(
          onNotification: (n) {
            // Prefetch when less than one screen of content is left. After an
            // error, wait for the Retry button instead of hammering the server.
            if (n.depth == 0 &&
                controller.error == null &&
                n.metrics.extentAfter < n.metrics.viewportDimension) {
              controller.loadMore();
            }
            return false; // let other listeners see it
          },
          child: ListView.builder(
            key: const PageStorageKey('feed'), // restores offset across tabs
            itemCount: controller.items.length + 1,
            itemBuilder: (context, i) {
              if (i < controller.items.length) {
                return PostCard(
                  key: ValueKey(controller.items[i].id),
                  post: controller.items[i],
                );
              }
              // Footer row: spinner, retry, or end marker.
              if (controller.error != null) {
                return TextButton(
                  onPressed: controller.loadMore,
                  child: const Text('Retry'),
                );
              }
              return controller.hasMore
                  ? const Padding(
                      padding: EdgeInsets.all(16),
                      child: Center(child: CircularProgressIndicator()),
                    )
                  : const SizedBox.shrink();
            },
          ),
        );
      },
    );
  }
}
```

### Keeping a list item alive

```dart
class VideoTile extends StatefulWidget {
  const VideoTile({super.key, required this.url});
  final Uri url;

  @override
  State<VideoTile> createState() => _VideoTileState();
}

class _VideoTileState extends State<VideoTile>
    with AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => true; // keep the player when scrolled off-screen

  @override
  Widget build(BuildContext context) {
    super.build(context); // required: registers the keep-alive request
    return AspectRatio(aspectRatio: 16 / 9, child: Player(url: widget.url));
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Just add `shrinkWrap: true`" to fix a list inside a column. It makes the viewport size itself to its content, and inside a column's unbounded height that means building and laying out every child: a 500-item list builds all 500 items on the first frame. Use `Expanded` or a single `CustomScrollView` with slivers instead.

> [!TRAP]
> "ListView with a children list is lazy too." Its elements and render objects are created lazily, but every widget instance in the list is constructed up front by your code, including any data mapping. For long or unbounded data, always use a builder.

> [!TRAP]
> Two tabs with lists and no `PageStorageKey`, or the same key on both. Both positions read and write the same storage slot, or none, so switching tabs resets or swaps their offsets. Give each list a distinct `PageStorageKey`.

> [!WARNING]
> Loading the next page from `itemBuilder` when `index == items.length - 1` fires again on every rebuild of that item and during fast flings. Guard with an in-flight flag and trigger on a distance threshold, not on a single index.

> [!WARNING]
> Missing keys on reorderable or insert-at-top lists make Flutter reuse the wrong `State` for the wrong item. Give items a `ValueKey` of their stable id, and pass `findChildIndexCallback` to `ListView.builder` (`findItemIndexCallback` for `ListView.separated`) when items move. The key alone stops state going to the wrong item; the callback lets the state follow its item to the new index.

> [!TRAP]
> Calling `setState` inside a scroll listener to update a header's opacity rebuilds the whole page on every frame of scrolling. Drive the header from the `ScrollController` with an `AnimatedBuilder` or `ListenableBuilder` scoped to the header, or use a sliver whose build receives `shrinkOffset`.

## Interview questions

### Q1. What are Scrollable, Viewport and ScrollPosition, and how do they relate?

`Scrollable` is the widget that turns gestures into a scroll offset: it owns a `ScrollPosition`, applies `ScrollPhysics`, and dispatches scroll notifications. `ScrollPosition` holds `pixels`, the min and max extents and the viewport dimension, and runs ballistic simulations after a fling. The `Viewport` is the render object that receives that offset and lays out slivers so only the visible part is built and painted. A `ScrollController` is just an external handle to the position. `ListView` and `GridView` assemble these three for you.

### Q2. Why is SingleChildScrollView not suitable for long lists?

It lays its child out with an unbounded main axis, so the entire content is built, laid out and kept in memory, and only clipping limits what you see. Cost grows linearly with content size, both for the first frame and for every relayout. A builder list only builds the visible window plus a small cache. `SingleChildScrollView` is right for bounded content like forms; for data-driven content use a builder or slivers.

### Q3. What do itemExtent and prototypeItem change, and why does it matter?

They switch the list to a fixed-extent sliver. The sliver can compute the first and last visible index directly from the scroll offset, give children tight main-axis constraints, and know the exact total scroll extent. That makes `jumpTo` far into the list constant time, makes the scrollbar accurate, and avoids laying out children only to measure them. `prototypeItem` gets the same benefit when the extent depends on theme or text scale, by measuring one prototype instead of hard-coding a number.

### Q4. Explain BouncingScrollPhysics vs ClampingScrollPhysics, and when you would override the default.

Bouncing lets the user overscroll with increasing resistance and springs back, matching iOS. Clamping stops at the edges and lets an overscroll indicator show the stretch effect, matching Android. Defaults come from the platform via `ScrollBehavior`. I override them when a product wants a consistent feel across platforms, when a short list must still be pullable for `RefreshIndicator` (wrap with `AlwaysScrollableScrollPhysics`), or when an inner list must not scroll itself (`NeverScrollableScrollPhysics`) because an outer scroll view drives it.

### Q5. What is the difference between box layout and sliver layout?

Box layout passes `BoxConstraints` and returns a `Size`. Sliver layout passes `SliverConstraints`, which describe the scroll offset, the remaining visible extent and the cache window, and returns `SliverGeometry`, which reports the sliver's total scroll extent, how much it paints now, how much space it consumes for the next sliver, and optional offset corrections. Slivers can only live inside a viewport, and box widgets can only go into a sliver through an adapter like `SliverToBoxAdapter` or a list sliver. Mixing them wrongly causes errors like "A RenderViewport expected a child of type RenderSliver".

### Q6. How does SliverAppBar collapse? What do pinned, floating and snap do?

`SliverAppBar` is built on a persistent header sliver with a max extent (`expandedHeight`) and a min extent (toolbar height). As the scroll offset grows it shrinks its paint extent from max to min, and the `FlexibleSpaceBar` reads the current extent to scale its title and fade its background. `pinned` keeps it at min extent once collapsed. `floating` makes it reappear as soon as the user scrolls up, anywhere in the list. `snap`, which needs `floating`, animates it fully open or closed instead of following the finger.

### Q7. How do you build sticky section headers, like a contacts list grouped by letter?

Use one `SliverMainAxisGroup` per section, containing a pinned header (`PinnedHeaderSliver` or `SliverPersistentHeader(pinned: true)`) and a `SliverList` for that section. The group bounds the pinned header, so it stays at the top while its section scrolls and is pushed away when the next group arrives. Before `SliverMainAxisGroup`, this needed a package or a custom render sliver. The groups themselves are not lazy: a `CustomScrollView` builds every group and its header, and only the rows inside each `SliverList` are lazy. That is fine for 26 letters; for thousands of sections, flatten headers and rows into one lazy list or use a package.

### Q8. How does keep-alive work in a lazy list, and what does it cost?

The builder delegate wraps each child in `AutomaticKeepAlive`. A descendant `State` with `AutomaticKeepAliveClientMixin` sends a keep-alive notification when `wantKeepAlive` is true and `super.build` is called. The list sliver then keeps that child's element and render object alive in a separate keep-alive bucket after it scrolls out of the cache area, instead of disposing it. The cost is memory and continued work: kept-alive items keep their tickers, streams and images. Use it for expensive state such as video or partially typed input, not as a general fix for rebuild cost.

### Q9. How would you implement infinite scroll pagination properly?

Keep pagination state outside the widget: items, cursor, loading flag, error and `hasMore`. Trigger loads from a `ScrollNotification` or controller when `extentAfter` drops below a threshold, roughly one viewport, so the next page is fetched before the user reaches the end. Guard against concurrent loads with an in-flight flag. Render a footer row for the spinner, a retry button on error, and nothing when done. Use cursor-based pagination from the backend so inserts do not shift pages. Give items stable keys, use `itemExtent` if rows are fixed height, and dispose controllers. For a feed that can also receive real-time inserts at the top, keep a separate "new items" buffer and a banner rather than shifting the list under the user's finger.

### Q10. How do you restore a list's scroll position when switching tabs or returning to a page?

For tabs that rebuild their lists, give each list a unique `PageStorageKey`. The scroll position writes its offset into the nearest `PageStorage` bucket and reads it back when the list is recreated, as long as `keepScrollOffset` is true. For bottom navigation with go_router, `StatefulShellRoute.indexedStack` keeps each branch's navigator and widgets alive, so scroll position survives without storage. For restoration across process death, use the restoration framework: `restorationId` on the scroll view and a `restorationScopeId` on the app.

### Q11. What problem does NestedScrollView solve, and what is the overlap injector for?

It coordinates an outer scroll (a collapsing header with tabs) and inner scrolls (one list per tab) so dragging first collapses the header and then scrolls the active list, and flinging transfers momentum between them. A pinned header in the outer part overlaps the top of the inner lists. `SliverOverlapAbsorber` in the header records that overlap, and `SliverOverlapInjector` at the top of each inner `CustomScrollView` adds matching padding so the first items are not hidden. Forgetting the injector is the classic bug where the first row sits under the tab bar.

### Q12. How do you listen to scroll changes efficiently, for example to fade a header?

Prefer the sliver's own data: a `SliverPersistentHeaderDelegate.build` receives `shrinkOffset` every frame for exactly that header. If you need the offset elsewhere, listen to the `ScrollController` with a `ListenableBuilder` that wraps only the widget that changes, not the whole page. `NotificationListener` is right for events like "user stopped scrolling" or "near the end" and gives you `ScrollMetrics`. Avoid `setState` at page level in a scroll listener, because it rebuilds the list's parent every frame.

> [!SENIOR]
> For a feed that must stay at 60 or 120 fps on mid-range Android, the checklist goes beyond `ListView.builder`: fixed or prototype extents, `const` and cheap item builds, images decoded at display size (`cacheWidth`/`ResizeImage`), no `Opacity` or `saveLayer` per item, `RepaintBoundary` only where profiling shows benefit (builder delegates already add one per item by default), and a DevTools timeline captured in profile mode on a real low-end device. Then turn it into a performance test in CI so regressions are caught by the build, not by users.

### Q13. How would you design the home feed for an app with ten section types, some horizontal carousels, and server-driven ordering?

One vertical `CustomScrollView` whose slivers are built from a server-provided list of section descriptors. Each section type maps to a small builder that returns slivers: a header plus a `SliverList` for vertical sections, a `SliverToBoxAdapter` containing a fixed-height horizontal `ListView.builder` for carousels. Horizontal lists need a fixed height because the sliver gives them an unbounded one, and a horizontal viewport asserts on that. `SliverToBoxAdapter` is not lazy, so ten carousels stay alive and keep their offsets; if there are many sections, put them in a lazy `SliverList` and give each carousel a `PageStorageKey` so its horizontal offset survives being disposed and rebuilt. Sections are keyed by id so reordering from the server does not reuse the wrong state. Unknown section types render nothing and are logged, so an older app version tolerates new server content.

## Problem solving

### Problem 1: Find the performance bugs

```dart
ListView(
  shrinkWrap: true,
  children: orders.map((o) => IntrinsicHeight(child: OrderCard(order: o))).toList(),
)
```

The list has 2,000 orders and sits inside a `Column`. List every problem and the fix.

#### Solution

- `ListView(children:)` constructs 2,000 widgets up front. Use `ListView.builder`.
- `shrinkWrap: true` makes the viewport lay out all children to measure itself, removing laziness. The column then overflows and the list itself does not scroll. Put the list in `Expanded` or restructure the page as a `CustomScrollView`.
- `IntrinsicHeight` on each card adds a speculative layout pass per item. Remove it, or give cards a known height and use `itemExtent` or `prototypeItem`.
- No keys: if orders are inserted or reordered, state goes to the wrong card. Add `ValueKey(order.id)`.

Fixed version, assuming every card has the same height (otherwise drop `prototypeItem`):

```dart
Expanded(
  child: ListView.builder(
    itemCount: orders.length,
    prototypeItem: OrderCard(order: Order.placeholder()),
    itemBuilder: (context, i) => OrderCard(
      key: ValueKey(orders[i].id),
      order: orders[i],
    ),
  ),
)
```

## Recap

- A scroll view is Scrollable (gestures, position, physics) plus Viewport (sliver layout) plus slivers (lazy children).
- `SingleChildScrollView` lays out everything; builders lay out the visible window plus the cache extent.
- `itemExtent` and `prototypeItem` make jumps constant time and scrollbars accurate.
- Slivers speak `SliverConstraints` and `SliverGeometry`, not `BoxConstraints` and `Size`.
- `SliverMainAxisGroup` plus a pinned header gives sticky section headers.
- Keep-alive needs `AutomaticKeepAliveClientMixin`, `wantKeepAlive` and `super.build`, and costs memory.
- `NestedScrollView` needs `SliverOverlapAbsorber` and `SliverOverlapInjector` for pinned headers.
- Paginate on an `extentAfter` threshold with an in-flight guard and a footer row for loading, error and end.
- Use distinct `PageStorageKey`s to restore offsets; `StatefulShellRoute.indexedStack` keeps tab state alive.
- `shrinkWrap: true` on a long list is a performance bug, not a fix.
