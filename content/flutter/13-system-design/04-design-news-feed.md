---
title: "Design an Infinite News Feed"
summary: Feed API and cursor pagination, normalised caching and cold start, prefetching, the image and video pipeline with memory budgets, sliver performance in Flutter, optimistic likes, new-posts handling, offline reading, impression tracking and layout experiments.
level: senior
tags: [system-design, feed, pagination, images, video, performance, slivers, analytics, experiments]
checked: 2026-12-23
---

## Overview

> "Design the home feed of a social app like Instagram or X. Users scroll an infinite, ranked list of posts with text, photos, carousels and videos. They can like and comment. The feed should load fast, scroll smoothly, work on poor networks and let the product team run experiments on the layout. Focus on the client."

A feed looks simple and is a performance and data-consistency problem in disguise. A user scrolls a few hundred items per session, each with media that is far larger than its metadata. Decoded images, not downloads, are what run devices out of memory. Videos compete for hardware decoders. A like on one screen must show on every other screen that shows the same post. Analytics must count what users actually saw, because the ranking model is trained on it. And everything has to hold 60 or 120 frames per second on a mid-range Android phone.

A strong answer makes three points early: **ranking is the server's job**; the client's job is **fast first paint, smooth scrolling and accurate signals**; and **media is the budget that drives most decisions**.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption |
| --- | --- | --- |
| Ranked or chronological? | Ranked feeds need opaque cursors and session-consistent pages | Ranked, server side |
| Content types? | Video changes memory, decoder and data budgets | Text, single image, carousel up to 10 images, short video, ads, server-inserted modules (suggested accounts) |
| How do new posts appear? | Auto-insert vs indicator affects scroll anchoring | Indicator pill unless the user is at the top and idle |
| Offline reading? | Persisted pages and images | Last session's top pages readable offline |
| Who controls layout? | Server-driven modules and experiments | Server sends module types; client renders a known catalogue |
| Low-end devices and data cost? | Image sizes, autoplay rules | Global audience, Data Saver mode supported |

### Functional requirements

1. Infinite scroll of ranked posts with cursor pagination.
2. Pull to refresh; "new posts" indicator.
3. Photos, carousels and autoplaying muted videos.
4. Like, unlike, comment, share with immediate feedback.
5. Cached feed visible instantly on cold start and readable offline.
6. Accurate impression and engagement analytics.
7. Layout experiments controlled remotely.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Time to first post on cold start | under 1 s from cache, under 2.5 s from network on 4G |
| Scroll smoothness | 99 percent of frames within budget on reference mid-range devices |
| Image appearance | Placeholder instantly, image within 300 ms p50 on 4G for prefetched items |
| Video start | under 1 s to first frame for autoplay |
| Memory | No OOM crashes in hour-long sessions on 3 GB RAM devices |
| Data use | Visible Data Saver mode; no video preloading on cellular in Data Saver |

### Back-of-envelope numbers

Assumptions:

- A session lasts 10 to 20 minutes and scrolls 100 to 300 items.
- Page size 10 to 20 items; post metadata 1 to 2 KB of JSON each, so a page is 10 to 40 KB before compression and about a quarter of that gzipped.
- A feed image at phone width: a 360 dp wide screen at 3x density is 1,080 physical pixels; a 4:5 photo at that width is 1,080 x 1,350. As WebP that is roughly 100 to 200 KB to download.
- **Decoded, the same image is 1,080 x 1,350 x 4 bytes, about 5.8 MB in memory.** Flutter's default image cache is limited to 100 MB, which is only about 17 such images. This is the single most important number in the design.
- Short video: adaptive streaming at roughly 1 to 3 Mbps; the first two seconds are 250 to 750 KB.
- Data per session: 300 items x (2 KB + 150 KB) is about 45 MB of images alone, more with video. Data Saver matters in many markets.
- Impressions: 300 items per session x a few events each means batching is mandatory.

### Out of scope

Ranking models, the fan-out architecture behind the feed (push vs pull timelines), content moderation, the composer and upload flow.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["Flutter app"]
    FS["Feed screen: CustomScrollView with slivers"]
    FC["Feed controller: AsyncNotifier or Bloc"]
    ES["Entity store: posts by id"]
    FR["Feed repository"]
    DB["Local cache: drift"]
    IMG["Image pipeline: URL sizing, disk cache, decode at display size"]
    VID["Video coordinator and player pool"]
    VIS["Visibility tracker"]
    AN["Analytics batcher"]
    OB["Interaction outbox: likes and comments"]
    EXP["Experiment and layout config"]
  end
  FS --> FC --> FR
  FR --> ES
  FR --> DB
  FR --> API["Feed API"]
  FS --> IMG --> CDN["Image and video CDN"]
  FS --> VID --> CDN
  FS --> VIS --> AN --> ING["Analytics ingest"]
  VIS --> VID
  FS --> OB --> PAPI["Post and interaction APIs"]
  OB --> ES
  EXP --> FS
  EXP --> CFG["Experiment service"]
  API --> RANK["Feed and ranking service"]
```

What to say while drawing:

- The **feed repository** returns an ordered list of post IDs per feed; post data lives once in a **normalised entity store**, so the same post on the feed, a profile and a detail screen is one object.
- The **image pipeline** decides which URL to request (size bucket, format) and at what size to decode.
- The **visibility tracker** is shared by two consumers: the video coordinator (which item plays) and analytics (what counts as an impression).
- **Likes and comments** go through an outbox with idempotent requests and update the entity store optimistically.
- **Layout and experiment config** is fetched before the first feed render and cached, so the layout does not flip after the user starts scrolling.

## How it works under the hood

### The feed API

Request: `GET /v1/feed?cursor=<opaque>&limit=20` with the `X-App-Version` and `X-Capabilities` headers (for example `module_reels_v2,module_suggested_users`). Response, trimmed:

```json
{
  "feedRequestId": "fr_01JF8Z6Q",
  "items": [
    {
      "type": "post",
      "id": "p_1",
      "authorId": "u_42",
      "media": [{"url": "https://cdn.example.com/i/abc?w={w}", "w": 1080, "h": 1350}],
      "likeCount": 120,
      "viewerHasLiked": false
    },
    {"type": "ad", "id": "ad_9", "adUnitId": "feed_native_1"},
    {"type": "suggested_users", "id": "m_3", "userIds": ["u_7", "u_8"]}
  ],
  "nextCursor": "eyJyIjoiMTIzIn0",
  "refreshAfterSeconds": 600
}
```

Design decisions:

- **Opaque cursor** that encodes the ranking session and position. The server ranks a candidate set once per session and pages through it, so the next page is consistent with the first, and items do not repeat. A cursor from an expired session gets its own error code, and the client asks for a fresh first page instead of retrying it.
- **Polymorphic items** with a `type`. The client renders known types and **skips unknown types** silently, so the server can add modules without breaking old clients. Capability headers let the server only send module types the client declared.
- **Media variants are described, not hard-coded**: each media item has dimensions, a blurhash or dominant colour, a thumbnail URL, and a URL template or a set of widths the CDN can serve. The client never needs to download an image to know its aspect ratio.
- **`feedRequestId`** goes into every impression and engagement event so the ranking team can attribute them to the exact ranked response.
- **Seen state**: the client reports impressions; the server excludes recently seen items from the next refresh. Without this, users can see the same top posts every time they pull to refresh.
- **Page size**: 10 to 20 on cellular, larger on Wi-Fi is not worth the complexity; prefetching does more for perceived speed.

### Normalised entity store and caching

Two kinds of data with different lifetimes:

| Data | Shape | Lifetime |
| --- | --- | --- |
| Feed order | List of item IDs per feed plus the cursor | Session; first pages persisted for cold start |
| Entities | Posts, users, ads keyed by ID | Shared across feeds, profile and detail screens; updated by any source |

Why normalise: if the feed holds its own copies of posts, a like on the detail screen does not show on the feed until a refetch, and a user's new avatar appears in some places and not others. With an entity store, every screen observes `post(id)`, and any update (optimistic like, server reconciliation, realtime count update) is visible everywhere at once. This is the same idea as Apollo's normalised cache or a Redux entity adapter.

**Cold start**:

1. Read the persisted first one or two pages (IDs and entities) from drift and render immediately, with thumbnails from the disk image cache. Target under 1 s to first post.
2. In parallel, request a fresh first page.
3. When it arrives, do **not** replace what the user is looking at. If they have not scrolled, swap with a cross-fade; if they have, show the "new posts" pill.
4. Persist the fresh first pages for next time. Evict persisted pages older than a day or two.

> [!SENIOR]
> Interviewers often push here: "Why not just refetch the post on the detail screen?" The senior answer is that consistency across screens is a data-model decision, not a networking one. A normalised store makes optimistic updates, realtime count changes and reconciliation one code path, and it keeps memory flat because a post shown in three places is stored once.

### Prefetching

- **Next page**: request when the user is within about 5 items or 1.5 screen heights of the end. Only one page request in flight; de-duplicate by item ID on append.
- **Images**: when item N becomes visible, prefetch images for items N+1 to N+5 at display size with `precacheImage`, which fills the decoded image cache. On slow networks or in Data Saver, prefetch only thumbnails.
- **Video**: preload the first segment of the next video only on unmetered networks, and only one ahead.
- **Cancel on fast flings**: when scroll velocity is high, skip prefetching items that will fly by; prefetch around where the scroll will settle.
- **Network-aware**: lower prefetch distance and image quality on slow connections; the server can also send smaller variants when the client reports a slow network class.

### The image pipeline

```mermaid
flowchart LR
  M["Media metadata: size, blurhash"] --> P["Placeholder: colour or blurhash"]
  M --> U["Choose width bucket and format"]
  U --> DC["Disk cache lookup"]
  DC --> N["CDN fetch if miss"]
  N --> DC
  DC --> D["Decode at display size"]
  D --> MC["Decoded image cache"]
  MC --> R["Render with fade-in"]
```

1. **Reserve space** with `AspectRatio` from the metadata, so nothing jumps when the image arrives.
2. **Placeholder**: dominant colour or a blurhash rendered instantly.
3. **Width buckets**: compute `logical width x devicePixelRatio`, round up to a bucket (for example 320, 480, 720, 1080, 1440) and request that width. Buckets keep the CDN cache hit rate high; arbitrary widths would create a cache entry per device model.
4. **Format**: WebP widely, AVIF where supported and decoded efficiently; put the format in the URL, or set an `Accept` header yourself, because Flutter's `NetworkImage` sends none for the CDN to negotiate from.
5. **Progressive loading**: for large images show the thumbnail (already cached from the previous screen or tiny) and then the full image; Flutter does not draw a progressive JPEG in stages.
6. **Decode at display size** with `cacheWidth` or `ResizeImage`. Decoding a 4,000 px image to show it at 1,080 px takes about 14 times the memory.
7. **Memory budget**: tune `PaintingBinding.instance.imageCache.maximumSizeBytes` per device class. The framework already clears this cache on memory pressure; use `didHaveMemoryPressure` to release what it does not know about, such as idle video players. A carousel with 10 images should decode only the visible page and its neighbours.
8. **Disk cache** with a cap and eviction of the least recently used, shared with offline reading. `NetworkImage` has no disk cache; `cached_network_image` adds one through `flutter_cache_manager`, which caps by number of files (200 by default) and age, so a byte cap needs a custom store.

> [!WARNING]
> Flutter decodes images off the UI thread, but large textures and animated GIFs or WebPs still cost raster time and memory. Treat animated images like videos: play only when visible and in focus.

### Video autoplay

- **Visibility rule**: the video that is at least about 50 to 70 percent visible and the most visible on screen plays, muted. Others pause. Only one video plays at a time.
- **Player pool**: each native player holds decoder resources and buffers. Keep a pool of two or three around the visible item. A `video_player` controller is tied to its source, so there the pool is a cap: dispose the controller that leaves the window and create one for the next item. Reusing the native player itself needs a plugin that can swap the source. Creating a controller per item is the usual cause of crashes on long sessions.
- **Poster frame** shown until the first video frame renders.
- **Adaptive streaming** (HLS, which both platforms play; AVPlayer on iOS does not play DASH) so the bitrate follows bandwidth; start with a lower rendition for faster first frame.
- **Preload** the next video's first segment on unmetered networks only.
- **Fast scroll**: do not start playback until the scroll settles (for example 150 to 300 ms without movement), so flinging past ten videos does not open ten streams.
- **Lifecycle**: pause on app background, on route push, and when the screen is covered.
- **Settings**: autoplay on Wi-Fi only, or never, in Data Saver.

### List performance in Flutter

- **`CustomScrollView` with slivers**: a `SliverList.builder` for posts, plus `SliverAppBar`, `SliverToBoxAdapter` for stories or modules. Slivers build lazily; only the visible items and the cache extent are built.
- **Stable keys**: `ValueKey(post.id)` on items; with inserts at the top, supply `findChildIndexCallback` so elements (and their state, such as a carousel page) follow their item instead of being rebuilt by index.
- **Known sizes**: variable-height posts cannot use `itemExtent`, but knowing every image's aspect ratio from metadata means layout never changes after load. Where all items have computable heights, `itemExtentBuilder` lets the list skip measuring.
- **Keep-alive sparingly**: `AutomaticKeepAliveClientMixin` keeps off-screen items alive (useful for a carousel's current page or a partially typed comment), but every kept-alive item costs memory. Store small UI state (carousel index) in a map keyed by post ID instead, so items can be rebuilt cheaply.
- **Cache extent**: the default is fine for most feeds; increasing it builds more items ahead, which helps images appear in time but costs build and memory. Prefer explicit image prefetching.
- **Cheap items**: avoid `Opacity` and `ClipRRect` on big subtrees, `IntrinsicHeight`, and expensive shadows; use `const` constructors; split widgets so a like count change rebuilds only the like button (select from the entity store with a fine-grained provider or `BlocSelector`).
- **Repaint isolation**: `SliverList` wraps items in repaint boundaries by default; add `RepaintBoundary` around animated parts such as a like animation or video progress bar.
- **Measure**: profile mode, DevTools performance view, frame build and raster times on a real low-end device. Impeller removes runtime shader compilation jank (Android below API 29 still uses Skia), but raster cost of layered effects still matters.

### Likes and comments with optimistic updates

- **Set semantics, not toggle**: `PUT /posts/{id}/like` and `DELETE /posts/{id}/like` are idempotent. A `POST /toggle-like` endpoint turns retries and double taps into wrong state.
- **Optimistic update** in the entity store: flip `viewerHasLiked`, adjust the count by one, animate.
- **Coalesce rapid taps**: keep the user's latest intent per post; if a request is in flight, send the final intent after it completes, not every intermediate tap.
- **Reconcile**: the server responds with the authoritative count and state; apply it only if the user's intent has not changed since. A page fetched while a like is pending must not undo it: re-apply pending intents over incoming posts.
- **Failure**: on permanent failure revert and show a small message; on network failure keep the optimistic state and queue the intent in the outbox to send later.
- **Counts from other users** change constantly; do not stream them per post. Refresh counts when a post is re-fetched, and on the detail screen.
- **Comments** follow the chat pattern: client ID, pending state shown inline, outbox, server ack replaces pending.

### New posts: indicator vs auto-insert

The rule is: **never move content under the user's finger**.

- User at the top and idle: insert new items with an animation.
- User scrolled down: show a "New posts" pill. Tapping it scrolls to the top and inserts, or refreshes.
- On resume after a long absence (more than `refreshAfterSeconds`): fetch a fresh first page and treat it like a cold start.
- To insert above the viewport without moving it, use a `CustomScrollView` with a **center key**: slivers before the center grow upwards, so prepending to them does not change the scroll offset of what is on screen.

### Offline reading

- Persist the first pages and their entities in drift; keep their images in the disk cache with a higher retention priority than random scrolled-past images.
- When offline: show cached items with an offline banner, disable infinite loading with a clear end state ("You're offline, showing saved posts"), and queue likes and comments.
- Videos are not available offline unless explicitly downloaded; show the poster with a message.
- Evict offline data by age and total size.

### Impression analytics

The ranking model learns from impressions, so wrong impressions produce a worse feed.

- **Definition** (assumption, align with the data team): an item counts as viewed when at least 50 percent of it has been visible for at least 1 s; for video, 50 percent for 2 s, similar to common ad viewability standards. Also log dwell time per item.
- **De-duplicate** per item per feed session.
- **Batch**: buffer events in memory, flush every 30 s or 50 events, and on app background; persist the buffer to disk so a crash does not lose it. Give each event an ID, so a batch that is sent twice is counted once.
- **Context** in every event: `feedRequestId`, item position, item type, experiment variants.
- **Sampling** for high-volume low-value events (scroll depth), never for impressions used by ranking.
- **Privacy**: respect consent and tracking settings; no personal data beyond what policy allows.

### A/B tests on layout

- The experiment service assigns variants by user ID, so reinstalling does not change them.
- The client fetches the assignment at startup, caches it and **activates it before rendering the feed**; mid-session flips are forbidden. Only the first launch waits for the fetch, with a short timeout and a default; later launches render with the cached assignment and keep a newer one for the next launch.
- Layout variants are implemented as a registry of item renderers or a layout config (for example `compact`, `standard`, `edge_to_edge`), so a variant is a mapping, not a fork of the screen.
- **Exposure** is logged when the variant actually renders, not when it is fetched.
- **Guardrail metrics**: crash-free rate, slow frames, time to first post and memory, in addition to engagement. A layout that increases engagement but doubles jank on low-end devices should not ship.

### Observability

| Metric | Notes |
| --- | --- |
| Time to first post, cold and warm, cache vs network | The top-line performance metric |
| Feed API latency and error rate, by version and network type | Backend and network health |
| Slow and frozen frame percentage while scrolling | Device class breakdown |
| Image load time p50 and p95, disk and memory cache hit rates | Pipeline health, CDN bucket effectiveness |
| Video time to first frame, rebuffering ratio, playback failures | Player and CDN health |
| Memory warnings and OOM terminations | Image and player budgets |
| Like failure and revert rate | Optimistic update correctness |
| Impression event loss (events sent vs received) | Analytics pipeline health |

### Testing and rollout

- Unit tests for pagination de-duplication, entity store updates and like intent coalescing.
- Widget tests with fake repositories for loading, empty, error, offline and end-of-feed states.
- Golden tests for each item renderer and layout variant, at several text scales.
- Performance tests: an integration test that scrolls a long fake feed in profile mode and records frame timings, run on a low-end device farm, with a regression threshold in CI.
- Rollout: new renderers behind flags, layout changes as experiments, image format changes per device class with fast rollback via config.

## Code examples

### Polymorphic feed items with a safe fallback

```dart
sealed class FeedItem {
  const FeedItem(this.id);
  final String id;

  /// Null means "skip this item". A field of the wrong type still throws, so the
  /// page parser catches per item: one bad item must not lose the page.
  static FeedItem? fromJson(Map<String, Object?> json) {
    final id = json['id'] as String?;
    if (id == null) return null;
    return switch (json['type']) {
      'post' => PostItem.fromJson(id, json),
      'ad' => AdItem(id, json['adUnitId'] as String? ?? ''),
      'suggested_users' => SuggestedUsersItem(
          id,
          (json['userIds'] as List<Object?>? ?? const []).whereType<String>().toList(),
        ),
      _ => null, // a module type this version does not know
    };
  }
}

final class MediaInfo {
  const MediaInfo({
    required this.urlTemplate,
    required this.width,
    required this.height,
    required this.placeholderColor,
    this.isVideo = false,
  });

  final String urlTemplate; // e.g. https://cdn.example.com/i/abc?w={w}
  final int width;
  final int height;
  final int placeholderColor; // ARGB
  final bool isVideo;

  double get aspectRatio => width / height;
}

final class PostItem extends FeedItem {
  const PostItem(super.id, {required this.authorId, required this.media});
  final String authorId;
  final List<MediaInfo> media;

  factory PostItem.fromJson(String id, Map<String, Object?> json) => PostItem(
        id,
        authorId: json['authorId'] as String? ?? '',
        media: [
          for (final m in (json['media'] as List<Object?>? ?? const []))
            if (m case {'url': final String url, 'w': final int w, 'h': final int h}
                when w > 0 && h > 0) // AspectRatio needs a positive ratio
              MediaInfo(
                urlTemplate: url,
                width: w,
                height: h,
                placeholderColor: 0xFFE0E0E0, // or the dominant colour from the API
                isVideo: m['type'] == 'video',
              ),
        ],
      );
}

final class AdItem extends FeedItem {
  const AdItem(super.id, this.adUnitId);
  final String adUnitId;
}

final class SuggestedUsersItem extends FeedItem {
  const SuggestedUsersItem(super.id, this.userIds);
  final List<String> userIds;
}
```

### Feed pagination with Riverpod 3

```dart
import 'package:flutter_riverpod/flutter_riverpod.dart';

final class FeedPage {
  const FeedPage(this.items, this.nextCursor);
  final List<FeedItem> items;
  final String? nextCursor;
}

abstract interface class FeedRepository {
  Future<FeedPage> fetch({String? cursor});
  /// Persisted for instant cold start. A broken cache is null, not an error.
  Future<FeedPage?> cachedFirstPage();

  /// Best effort: logs a failed write and does not throw.
  Future<void> persistFirstPage(FeedPage page);
}

final feedRepositoryProvider = Provider<FeedRepository>(
  (ref) => throw UnimplementedError('overridden at startup'),
);

final class FeedState {
  const FeedState({
    required this.items,
    required this.nextCursor,
    this.isLoadingMore = false,
    this.loadMoreFailed = false,
    this.fromCache = false,
  });

  final List<FeedItem> items;
  final String? nextCursor;
  final bool isLoadingMore;
  final bool loadMoreFailed; // only the footer's retry button loads again
  final bool fromCache;

  bool get hasMore => nextCursor != null;

  FeedState copyWith({
    List<FeedItem>? items,
    String? nextCursor,
    bool? isLoadingMore,
    bool? loadMoreFailed,
    bool? fromCache,
  }) =>
      FeedState(
        items: items ?? this.items,
        nextCursor: nextCursor ?? this.nextCursor,
        isLoadingMore: isLoadingMore ?? this.isLoadingMore,
        loadMoreFailed: loadMoreFailed ?? this.loadMoreFailed,
        fromCache: fromCache ?? this.fromCache,
      );
}

final feedProvider = AsyncNotifierProvider<FeedNotifier, FeedState>(FeedNotifier.new);

class FeedNotifier extends AsyncNotifier<FeedState> {
  FeedRepository get _repo => ref.read(feedRepositoryProvider);

  @override
  Future<FeedState> build() async {
    final cached = await _repo.cachedFirstPage();
    if (cached != null) {
      // Show cache immediately, then refresh in the background.
      Future.microtask(_refreshBehindCache);
      return FeedState(items: cached.items, nextCursor: cached.nextCursor, fromCache: true);
    }
    final page = await _repo.fetch();
    await _repo.persistFirstPage(page);
    return FeedState(items: page.items, nextCursor: page.nextCursor);
  }

  Future<void> loadMore() async {
    final current = state.value;
    if (current == null || current.isLoadingMore || !current.hasMore) return;
    final loading = current.copyWith(isLoadingMore: true, loadMoreFailed: false);
    state = AsyncData(loading);
    // False once a refresh has replaced the list: its pages belong to another
    // ranking session, so this answer must not be added to it.
    bool isCurrent() => ref.mounted && identical(state.value, loading);
    try {
      final page = await _repo.fetch(cursor: current.nextCursor);
      if (!isCurrent()) return;
      final seen = {for (final item in current.items) item.id};
      final fresh = page.items.where((item) => !seen.contains(item.id));
      state = AsyncData(FeedState(
        items: [...current.items, ...fresh],
        nextCursor: page.nextCursor,
      ));
    } catch (_) {
      // Keep what we have; the list footer shows a retry button.
      if (!isCurrent()) return;
      state = AsyncData(current.copyWith(isLoadingMore: false, loadMoreFailed: true));
    }
  }

  Future<void> _refreshBehindCache() async {
    try {
      final page = await _repo.fetch();
      await _repo.persistFirstPage(page);
      if (!ref.mounted) return;
      final current = state.value;
      // Only swap if the user is still looking at cached content.
      if (current != null && current.fromCache) {
        state = AsyncData(FeedState(items: page.items, nextCursor: page.nextCursor));
      }
    } catch (_) {
      // Offline: keep showing the cache with an offline banner.
    }
  }
}
```

> [!NOTE]
> Swapping cached content is only safe if the user has not scrolled. A production version tracks the scroll position (or a `userHasInteracted` flag) and shows the new-posts pill instead of swapping.

### Image sized for the device and decoded at display size

```dart
import 'package:material_ui/material_ui.dart';

const _widthBuckets = [320, 480, 720, 1080, 1440];

int bucketFor(double physicalWidth) => _widthBuckets.firstWhere(
      (b) => b >= physicalWidth,
      orElse: () => _widthBuckets.last,
    );

class FeedImage extends StatelessWidget {
  const FeedImage({super.key, required this.media});

  final MediaInfo media;

  @override
  Widget build(BuildContext context) {
    final logicalWidth = MediaQuery.sizeOf(context).width;
    final dpr = MediaQuery.devicePixelRatioOf(context);
    final bucket = bucketFor(logicalWidth * dpr);
    final url = media.urlTemplate.replaceAll('{w}', '$bucket');

    return AspectRatio(
      aspectRatio: media.aspectRatio, // space reserved before any byte arrives
      child: ColoredBox(
        color: Color(media.placeholderColor),
        // Memory cache only. For a disk cache, use cached_network_image's
        // provider here and in prefetchImages.
        child: Image.network(
          url,
          fit: BoxFit.cover,
          // Decode to the bucket width, not the source size: a 4000 px
          // source decoded at full size costs about 14x more memory.
          cacheWidth: bucket,
          gaplessPlayback: true,
          frameBuilder: (context, child, frame, wasSynchronouslyLoaded) {
            if (wasSynchronouslyLoaded) return child;
            return AnimatedOpacity(
              opacity: frame == null ? 0 : 1,
              duration: const Duration(milliseconds: 150),
              child: child,
            );
          },
          errorBuilder: (context, error, stackTrace) =>
              const Center(child: Icon(Icons.broken_image_outlined)),
        ),
      ),
    );
  }
}

/// Prefetch the next items at the same decode size so they hit the cache.
Future<void> prefetchImages(BuildContext context, List<MediaInfo> upcoming) async {
  final dpr = MediaQuery.devicePixelRatioOf(context);
  final bucket = bucketFor(MediaQuery.sizeOf(context).width * dpr);
  for (final media in upcoming.where((m) => !m.isVideo)) {
    final provider = ResizeImage(
      NetworkImage(media.urlTemplate.replaceAll('{w}', '$bucket')),
      width: bucket,
    );
    if (!context.mounted) return;
    // Without onError, every miss while offline is reported to FlutterError.
    await precacheImage(provider, context, onError: (_, _) {});
  }
}
```

> [!TIP]
> `Image.network` with `cacheWidth` wraps its provider in `ResizeImage` internally, so the prefetch above and the widget share the same cache key only if both use the same URL and width. Keep the bucket computation in one function, as here.

### Optimistic like with intent coalescing

```dart
/// The server definitely refused (4xx except 401, 408 and 429).
class LikeRejected implements Exception {}

abstract interface class LikeApi {
  /// Idempotent set semantics: PUT or DELETE /posts/{id}/like.
  /// Throws [LikeRejected] for a refusal, anything else for an unknown outcome.
  Future<({bool liked, int count})> setLiked(String postId, bool liked);
}

abstract interface class PostStore {
  ({bool liked, int count}) read(String postId);
  void write(String postId, {required bool liked, required int count});
}

class LikeController {
  LikeController(this._api, this._store);

  final LikeApi _api;
  final PostStore _store;
  // Latest user intent per post. The real app keeps it in the outbox table, so
  // it survives a restart.
  final _desired = <String, bool>{};
  final _inFlight = <String, Future<void>>{};
  final _beforeEdit = <String, ({bool liked, int count})>{};

  void toggle(String postId) {
    final current = _store.read(postId);
    _beforeEdit.putIfAbsent(postId, () => current); // for revert
    final liked = !current.liked;
    _desired[postId] = liked;
    // Optimistic: every screen observing this post updates immediately.
    _store.write(postId, liked: liked, count: current.count + (liked ? 1 : -1));
    _start(postId);
  }

  /// Call when the network is back and on app resume.
  void retryPending() => _desired.keys.toList().forEach(_start);

  void _start(String postId) {
    // Braces matter: returning the removed future would make it wait for itself.
    _inFlight[postId] ??= _sync(postId).whenComplete(() {
      _inFlight.remove(postId);
    });
  }

  Future<void> _sync(String postId) async {
    while (true) {
      final want = _desired[postId];
      if (want == null) return;
      try {
        final server = await _api.setLiked(postId, want);
        if (_desired[postId] == want) {
          // Intent unchanged during the request: accept server truth.
          _store.write(postId, liked: server.liked, count: server.count);
          _desired.remove(postId);
          _beforeEdit.remove(postId);
          return;
        }
        // User tapped again meanwhile: loop and send the newest intent. If that
        // one is refused, this answer is the state to go back to.
        _beforeEdit[postId] = server;
      } on LikeRejected {
        if (_desired[postId] == want) {
          final original = _beforeEdit.remove(postId);
          if (original != null) {
            _store.write(postId, liked: original.liked, count: original.count);
          }
          _desired.remove(postId);
          return; // the UI shows a small message
        }
      } catch (_) {
        // Offline, timeout or 5xx: the server may even have applied it. Keep the
        // optimistic state and the intent; retryPending sends it again.
        return;
      }
    }
  }
}
```

### Impression tracking with visibility thresholds

```dart
import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:visibility_detector/visibility_detector.dart';

class ImpressionTracker {
  ImpressionTracker(this._log, {this.threshold = 0.5, this.minDwell = const Duration(seconds: 1)});

  final void Function(String itemId, int position) _log;
  final double threshold;
  final Duration minDwell;
  final _timers = <String, Timer>{};
  final _logged = <String>{}; // de-duplicate per feed session

  void onVisibility(String itemId, int position, double visibleFraction) {
    if (_logged.contains(itemId)) return;
    if (visibleFraction >= threshold) {
      _timers[itemId] ??= Timer(minDwell, () {
        _timers.remove(itemId);
        _logged.add(itemId);
        _log(itemId, position);
      });
    } else {
      _timers.remove(itemId)?.cancel(); // scrolled away before the dwell time
    }
  }

  void resetForNewSession() {
    for (final t in _timers.values) {
      t.cancel();
    }
    _timers.clear();
    _logged.clear();
  }
}

class TrackedItem extends StatelessWidget {
  const TrackedItem({
    super.key,
    required this.itemId,
    required this.position,
    required this.tracker,
    required this.child,
  });

  final String itemId;
  final int position;
  final ImpressionTracker tracker;
  final Widget child;

  @override
  Widget build(BuildContext context) => VisibilityDetector(
        key: ValueKey('impression-$itemId'),
        onVisibilityChanged: (info) =>
            tracker.onVisibility(itemId, position, info.visibleFraction),
        child: child,
      );
}
```

### Prepending new posts without moving the viewport

```dart
import 'package:material_ui/material_ui.dart';

class FeedScrollView extends StatelessWidget {
  const FeedScrollView({
    super.key,
    required this.newerItems, // inserted above, newest first
    required this.items, // the list the user was already reading
    required this.itemBuilder,
  });

  final List<FeedItem> newerItems;
  final List<FeedItem> items;
  final Widget Function(BuildContext, FeedItem) itemBuilder;

  static const _centerKey = ValueKey('feed-center');

  @override
  Widget build(BuildContext context) {
    return CustomScrollView(
      // Slivers before `center` lay out upwards from the anchor, so adding
      // items to `newerItems` grows the list above without changing the
      // scroll offset of what is on screen.
      center: _centerKey,
      slivers: [
        SliverList.builder(
          itemCount: newerItems.length,
          // Index 0 is closest to the center: the oldest of the new items.
          itemBuilder: (context, i) =>
              itemBuilder(context, newerItems[newerItems.length - 1 - i]),
        ),
        SliverList.builder(
          key: _centerKey,
          itemCount: items.length,
          itemBuilder: (context, i) => itemBuilder(context, items[i]),
        ),
      ],
    );
  }
}
```

### Choosing the single playing video

```dart
class VideoCoordinator {
  VideoCoordinator({this.minFraction = 0.6});

  final double minFraction;
  final _fractions = <String, double>{};
  String? _playing;
  void Function(String? itemId)? onPlayingChanged;

  void report(String itemId, double fraction) {
    if (fraction <= 0) {
      _fractions.remove(itemId);
    } else {
      _fractions[itemId] = fraction;
    }
    _recompute();
  }

  void _recompute() {
    String? best;
    var bestFraction = minFraction;
    for (final entry in _fractions.entries) {
      if (entry.value >= bestFraction) {
        best = entry.key;
        bestFraction = entry.value;
      }
    }
    if (best != _playing) {
      _playing = best;
      // The pool pauses the old one, and starts the new one once the scroll settles.
      onPlayingChanged?.call(best);
    }
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Images are small, the CDN handles it."** Download size is not the problem; decoded size is. A 1,080 x 1,350 image is about 5.8 MB in memory, and a full-resolution source decoded at full size can be 50 MB or more. Decode at display size, keep a bounded decoded cache, and request bucketed widths.

> [!TRAP]
> **A toggle endpoint for likes.** `POST /toggle` is not idempotent, so a retry or a double tap flips the state again. Use set semantics (`PUT` or `DELETE`) and send the user's final intent.

> [!TRAP]
> **Auto-inserting new posts at the top while the user reads.** Content jumps, users tap the wrong post, and impressions are logged for items they never saw. Show an indicator, or prepend using a center-anchored scroll view so the viewport stays still.

> [!TRAP]
> **One video controller per item.** Each native player holds decoders and buffers. After a few dozen videos the app runs out of memory or decoders. Use a small pool and one playing video.

> [!WARNING]
> **Counting an impression on build.** Lazy lists build items in the cache extent before they are visible, and fast flings build items for a few milliseconds. Impressions need a visibility fraction and a dwell time, otherwise the ranking model trains on noise.

Other common misses:

- No aspect ratio in the API, so the list jumps as images load and scroll position is lost.
- Duplicating post objects per screen, so likes and edits disagree across screens.
- Fetching experiment config after the first render, so the layout flips mid-scroll.
- Offset pagination on a ranked feed.
- Infinite retries of the next page without a visible error and retry button.

## Interview questions

### Q1. How does the feed API paginate, and why not offsets?

With opaque cursors. The server ranks a candidate set for the session and the cursor encodes the session and position, so every next page is consistent with the first and items do not repeat or disappear when new content arrives. Offsets break as soon as anything is inserted above. Cursors also let the backend change ranking and storage without a client release. I still de-duplicate by ID on the client and include a feed request ID in analytics for attribution.

### Q2. How do you make the feed appear instantly on cold start?

Persist the first one or two pages, entities and their thumbnails, and render them from the local database before any network call, while fetching a fresh first page in parallel. If the user has not scrolled when the fresh page arrives, swap with a quiet transition; if they have, show a new-posts indicator. Experiment and layout config is also cached so the first render uses the right variant. The goal is under a second to the first post on a mid-range device.

### Q3. Why a normalised entity store for posts?

Because the same post appears in many places: the feed, a profile, a detail screen, search. If each screen holds its own copy, a like or an edit shows in one place and not the others until a refetch. With entities stored once by ID and screens holding ordered ID lists, any update, whether optimistic, reconciled or pushed from the server, appears everywhere at once, and fine-grained selection means only the widgets showing that field rebuild.

### Q4. Walk me through your image loading pipeline.

The API returns dimensions and a placeholder colour or blurhash, so I reserve space with the right aspect ratio and paint the placeholder instantly. I compute the physical width needed, round up to a width bucket and request that size and an efficient format from the CDN, so cache hit rates stay high. The bytes go through a size-capped disk cache, then are decoded at display size with `cacheWidth` or `ResizeImage` into a bounded memory cache, and fade in. I prefetch the next few items at the same size, lower quality on slow networks or in Data Saver. On memory pressure the framework clears the decoded cache, and I release my own caches and idle players.

### Q5. What is the memory budget problem with images and how do you handle it?

Memory is consumed by decoded pixels, four bytes each, not by compressed files. A full-width phone image is around 6 MB decoded, so Flutter's default 100 MB image cache holds well under twenty of them, and decoding originals at full size can exhaust memory in a few posts. I decode at display size, keep carousels decoding only the visible page and neighbours, tune the image cache per device class, and monitor OOM terminations by device class.

### Q6. How do you implement autoplay for videos in the feed?

A visibility tracker reports each video item's visible fraction to a coordinator, which picks the most visible item above about 60 percent and plays it muted, pausing everything else. Playback starts only after the scroll settles, so flings do not open streams. At most two or three players exist at a time, moving with the scroll position, never one per item. Videos stream adaptively, show a poster until the first frame, preload only the next video's first segment on unmetered networks, and pause on background and route changes. Data Saver disables autoplay on cellular.

### Q7. How do you keep a long feed scrolling at 60 or 120 frames per second?

Lazy slivers with stable keys and `findChildIndexCallback`, known heights from metadata so layout never shifts, cheap item widgets without heavy clipping, opacity layers or intrinsic sizing, fine-grained rebuilds so a like changes only the button, repaint boundaries around animations, images decoded at display size, heavy parsing in isolates, and keep-alive only where needed. Then I verify in profile mode on a low-end device with DevTools frame timings, and guard it with an automated scroll benchmark in CI.

### Q8. How do you implement likes so they feel instant and stay correct?

Optimistically: flip the state and count in the entity store immediately. The request uses idempotent set semantics. Rapid taps are coalesced to the user's latest intent; if a request is in flight, the final intent is sent after it. When the response arrives, I apply the server's state and count only if the intent has not changed. On a permanent error I revert to the last confirmed state and show a message; when offline or after a timeout I keep the optimistic state and queue the intent in an outbox.

### Q9. New posts arrive while I am reading. What does the app do?

It never moves content under the user. If they are at the top and idle, new items are inserted with an animation. Otherwise a "New posts" pill appears, and tapping it scrolls up and shows them. If I need to insert above the viewport without a pill, a `CustomScrollView` with a center key lets slivers before the center grow upward, so the visible content keeps its position. After a long time in the background, resume behaves like a cold start with a fresh first page.

### Q10. How do you count impressions accurately?

An impression is logged when an item is at least half visible for at least a second, two seconds for video, de-duplicated per item per feed session. I compute visibility with a visibility detector rather than on build, because lazy lists build items before they are visible. Events carry the feed request ID, position, item type and experiment variants, are batched in memory, persisted so crashes do not lose them, and flushed periodically and on background. Event loss is monitored by comparing sent and received counts.

### Q11. How would you run an A/B test on the feed layout?

Variants are assigned on the server by user ID, fetched and cached at startup, and activated before the feed renders, never mid-session. Each variant is a configuration of a renderer registry rather than a forked screen, so the code paths stay small and testable with goldens. Exposure is logged when the variant renders. Besides the engagement metrics the product cares about, I define guardrails: time to first post, slow frames, memory and crash-free rate by device class, so a variant that harms low-end devices is caught.

### Q12. How does offline reading work?

The first pages and their entities are persisted, and their images get higher retention in the disk cache. Offline, the feed shows saved items with a banner and a clear end state instead of an infinite spinner, likes and comments queue in the outbox, and videos show their poster with a message. Offline data is evicted by age and size. On reconnect, a fresh first page arrives through the same path as a cold start.

### Q13. What would you put on the feed's performance dashboard?

Time to first post split by cache and network, feed API latency and errors by app version and network type, slow and frozen frame rates while scrolling by device class, image load time and cache hit rates, video time to first frame and rebuffer ratio, memory warnings and OOM terminations, like revert rate, and impression event loss. Each new release and each experiment variant is compared against the previous baseline.

## Recap

- Ranking is server side; the client owns first paint, smooth scrolling and accurate signals.
- Opaque cursors, polymorphic items with unknown types skipped, media metadata with dimensions and placeholders.
- Normalised entity store plus ordered ID lists, so updates show everywhere.
- Cold start from persisted pages; never swap content under the user.
- Images: width buckets for CDN hits, decode at display size, bounded decoded cache, prefetch the next few at the same size.
- A full-width decoded image is about 6 MB; memory, not bandwidth, is the constraint.
- Video: one playing, a small player pool, start after scroll settles, adaptive streaming, Data Saver aware.
- Slivers, stable keys, known heights, fine-grained rebuilds, selective keep-alive, profile on low-end devices.
- Likes with idempotent set semantics, optimistic updates, intent coalescing and reconciliation.
- Impressions at 50 percent for 1 s, batched and persisted; experiments activated before render with guardrail metrics.
