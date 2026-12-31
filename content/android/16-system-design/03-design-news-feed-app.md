---
title: Design a News Feed App
summary: An infinite, server-ranked feed on Android with feed sessions and cursors, Paging 3 with a RemoteMediator over Room, optimistic likes that survive refresh, a "new posts" pill instead of a jumping list, image and video prefetch with Coil 3 and Media3, impressions, offline cache, background refresh under Doze, and the performance work that keeps scrolling smooth.
level: senior
tags: [android, kotlin, system-design, feed, paging, room, compose, coil, media3, workmanager, performance]
checked: 2026-12-23
---

## Overview

> "Design the home feed of a social app on Android. Users scroll an infinite, personalised feed of posts with text, images, video and link cards, plus ads. They can like, comment and share. The feed should load instantly when the app opens, scroll smoothly on mid-range phones, and still show something on the underground. Focus on the Android client."

The feed is the most common Android design prompt because it touches everything a senior Android engineer owns: pagination contracts, Paging 3 and Room, list performance in Compose, image and video pipelines, memory on low-end devices, offline caching, background work under Doze, analytics and experiments. The ranking itself happens on the server; the client's job is to **present a ranked, changing list as a stable, fast, offline-capable stream**.

The ideas that hold the design together:

1. **The server ranks, the client keeps order stable.** A refresh creates a **feed session** on the server; pages within a session come from a cursor and never reorder what the user has already seen.
2. **Room is the source of truth for what is on screen.** Paging 3 reads Room through a `PagingSource`, and a `RemoteMediator` fills Room from the network. Rotation, process death and offline all come back to the same rows.
3. **User actions are local first.** A like updates Room immediately and goes through an outbox, and server pages merge with pending actions instead of overwriting them.
4. **Bytes and frames are budgets.** Images are requested at slot size, prefetch distance depends on the network, one video player is shared, and Baseline Profiles cover the scroll path.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| Where does ranking happen? | Client-side ranking means shipping models and features to the device | Server ranks; client may reorder only for local signals such as hiding a post |
| How fresh must the feed be? | Live updates versus refresh on open | Fresh on open and on pull; a "new posts" pill while the user scrolls |
| Content types? | Item layouts, server-driven UI, video stack | Text, image (1 to 10), video, link card, carousel of suggestions, ads |
| Video autoplay? | Player lifecycle, data and battery cost | Muted autoplay of the most visible video on unmetered networks; tap to play on metered |
| Offline expectations? | Cache size and eviction | Last feed session readable offline; actions queued |
| Device range? | Memory and decode budgets | minSdk 26, many 3 to 4 GB RAM devices, tablets and foldables |
| Posting from the feed? | Upload pipeline | A composer exists but is out of scope beyond a sentence |
| Ads? | Insertion, impression accuracy, SDK cost | Server-inserted ad slots rendered natively; no third-party ad SDK in this round |

### Functional requirements

1. Infinite scroll of a ranked feed with mixed item types; unknown types from a newer server are skipped.
2. Pull to refresh; a "N new posts" pill when new content is available while the user is scrolled down.
3. Like, unlike and save with instant feedback; comment count and share.
4. Images with placeholders of the right aspect ratio; videos autoplay muted per policy.
5. Opening the app shows the last feed immediately, then refreshes if stale.
6. Offline: the last session is readable, actions queue, a banner shows the age of the content.
7. Impressions recorded for ranking and ads (visible at least 50% for at least 1 second).
8. Tablets show a two-column layout; the post detail opens beside the feed on wide screens.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Time to first content, warm cache | Cached posts on screen in the first frames after launch; vitals cold start well under the 5 s "slow" threshold |
| Time to first content, cold cache | First page within about 1.5 s on a good 4G connection |
| Scrolling | No visible jank on mid-range phones; slow frames tracked with JankStats and Macrobenchmark |
| Memory | No out-of-memory or memory-limiter kills from images or video; bitmap caches bounded in bytes |
| Data | No video prefetch on metered networks; image prefetch distance smaller on metered networks |
| Like | Visual change within one frame; eventually consistent with the server |
| Correctness | No duplicate posts in a session; no lost likes after refresh or process death |

### Back-of-envelope numbers

- A page of 20 posts with author, text, counts and media metadata is about 20 x 2 KB = **40 KB** of JSON, under 10 KB gzipped. Text is never the problem.
- A full-width image is 1080 x 1350 at phone density: about **150 KB** over the wire as WebP or AVIF, and about **5.8 MB** decoded in ARGB_8888. A session of 150 posts with one image each is about 22 MB of downloads and would be about 870 MB decoded, so **only a handful of decoded images can be in memory at once**.
- A 30-second feed video at a modest adaptive bitrate is a few MB. Autoplaying every video a user scrolls past on mobile data would dominate their data usage, so **video prefetch is unmetered only**, and on metered networks only the first segment of the next video is preloaded, if anything.
- Keeping the last session (about 200 posts) in Room is well under 1 MB of text. A disk image cache of about 250 MB holds many sessions of scrolling and makes scrolling back free.
- Impressions: 150 posts per session and several sessions a day is a few hundred small events a day per user, so **batch them** and upload with WorkManager rather than one request per impression.

### Out of scope

The ranking model, the ads auction, the comment thread screen, the composer's upload pipeline (covered by the chat case study's media section), and content moderation beyond client reporting.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["Android app process"]
    UI["FeedScreen: LazyColumn or staggered grid"] --> VM["FeedViewModel: PagingData and StateFlow"]
    VM --> REPO["FeedRepository"]
    REPO --> PAGER["Pager: Room PagingSource and FeedRemoteMediator"]
    PAGER --> DB["Room FeedDatabase"]
    PAGER --> API["FeedApi: Retrofit"]
    VM --> ACT["PostActions: like, save, hide"]
    ACT --> DB
    ACT --> OUT["ActionOutboxWorker: WorkManager"]
    UI --> IMG["Coil 3 ImageLoader"]
    UI --> VID["AutoplayController: one ExoPlayer and DefaultPreloadManager"]
    UI --> IMP["ImpressionTracker"]
    IMP --> AN["Analytics batcher: Room and WorkManager"]
    BG["FeedPrefetchWorker: periodic"] --> REPO
    FCMS["FCM normal priority hint"] --> BG
  end
  API --> FEED["Feed service: ranking, sessions, ad slots"]
  OUT --> ACTIONS["Actions API: likes, saves, hides"]
  AN --> EVENTS["Events ingestion"]
  IMG --> CDN["Image CDN with size parameters"]
  VID --> VCDN["Video CDN: HLS or DASH"]
```

What to say while drawing:

- **The feed service owns ranking and sessions.** `GET /feed` without a cursor creates a session (a ranked snapshot for this user now) and returns its first page and a cursor; following pages come from that snapshot.
- **The Pager has two halves.** Room's `PagingSource` is what the UI reads; the `RemoteMediator` decides when to fetch and writes pages into Room. The network never feeds the list directly.
- **Actions go through Room and an outbox**, exactly like chat messages, so a like tapped on the underground is not lost.
- **Media has its own pipelines.** Coil for images with a byte-bounded memory cache and a large disk cache; one ExoPlayer plus Media3's `DefaultPreloadManager` for video.
- **Analytics is a write-behind queue** in Room, flushed by WorkManager with a network constraint.

### Module breakdown

| Gradle module | Owns | Depends on |
| --- | --- | --- |
| `core:feed-model` | `FeedItem` sealed types, `FeedRepository` and `PostActions` interfaces | Nothing Android |
| `core:feed-data` | `FeedApi`, DTOs and mappers, `FeedRemoteMediator`, repository, action outbox | `core:feed-model`, `core:database`, `core:network` |
| `core:database` | Room database, feed and post tables, migrations | `core:feed-model` |
| `core:media` | Coil `ImageLoader` setup, prefetcher, `AutoplayController` | Coil, Media3 |
| `core:analytics` | Impression queue, batch upload worker | `core:database` |
| `core:designsystem` | Post card, media containers, skeletons, pill | Compose, Material 3 |
| `feature:feed:impl` | `FeedScreen`, `FeedViewModel`, item renderers | The core modules above, `feature:post:api` |
| `feature:post:api` and `impl` | Post detail destination and its key | `core:feed-model` |

## How it works under the hood

### Feed sessions, cursors and the API contract

| Purpose | Call | Notes |
| --- | --- | --- |
| New session | `GET /feed?limit=20` | Returns `sessionId`, `items`, `nextCursor`, `generatedAt` |
| Next page | `GET /feed?session=s&cursor=c&limit=20` | Same ranked snapshot; `nextCursor` is null at the end |
| New posts available? | `GET /feed/head?since=generatedAt` | Returns a count only; cheap, cacheable for a short time |
| Like | `PUT /posts/{id}/like` and `DELETE /posts/{id}/like` with an action ID header | Idempotent by nature: the final state is what matters |
| Hide or report | `POST /posts/{id}/hide` with an action ID | The client removes the post locally at once |
| Impressions | `POST /events/batch` | Up to a few hundred events per call, gzipped |

A page item carries its type, a stable `id`, a `version` that rises with every change (the viewer's own like included), and media metadata with dimensions so the client can reserve space before the image loads:

```json
{ "sessionId": "fs_8812", "nextCursor": "eyJvIjo0MH0", "generatedAt": "2026-12-19T08:00:00Z",
  "items": [
    { "type": "post", "id": "p_19", "version": 4, "author": { "id": "u_7", "name": "Sam", "avatar": "https://img.example.com/u_7/{w}.webp" },
      "text": "...", "media": [ { "kind": "image", "url": "https://img.example.com/p_19/0/{w}.webp", "w": 1080, "h": 1350, "blurhash": "LKO2?U%2Tw=w" } ],
      "counts": { "likes": 1203, "comments": 88 }, "viewer": { "liked": false, "saved": false } },
    { "type": "ad_slot", "id": "ad_3", "creative": { "kind": "native", "headline": "...", "image": "..." } },
    { "type": "live_event_card", "id": "x_1" } ] }
```

Why sessions:

- **Stable order.** Ranking changes as other users interact. Without a snapshot, page 3 fetched five minutes after page 1 would repeat posts or skip them, because the ranking shifted underneath the offset.
- **Cheap de-duplication.** The server guarantees no repeats within a session; the client still de-duplicates by post ID as a second line of defence.
- **Clean experiments.** A session is one ranking variant, so impressions map to one experiment arm.

Sessions expire on the server (for example after an hour). An expired cursor returns a specific error code, and the client starts a new session at the next refresh rather than showing an error at the bottom of the list.

**Unknown types** (`live_event_card` above, added by a newer server) map to an `Unsupported` item that the ViewModel filters out, so an old client never crashes or shows a blank card. The client sends `X-Capabilities` so the server avoids sending types it knows the client cannot render.

### Data model in Room

Separating "what is in the feed, in which order" from "what a post contains" is the key modelling decision.

| Table | Key columns | Notes |
| --- | --- | --- |
| `feed_meta` | `id` (single row), `sessionId`, `nextCursor`, `generatedAt`, `fetchedAt` | The current session and where to continue |
| `feed_item` | `position` (primary), `postId` (unique; the item ID for ads and carousels), `type`, `payloadJson` (non-post items) | Order within the current session; the unique `postId` de-duplicates |
| `post` | `id`, `authorId`, `text`, `mediaJson`, `likeCount`, `commentCount`, `likedByMe`, `savedByMe`, `version`, `updatedAt` | Shared by every list that shows the post (home feed, profile, saved) |
| `author` | `id`, `name`, `avatarTemplate` | Shared across posts |
| `pending_action` | `actionId`, `postId`, `kind`, `inFlight`, `createdAt` | The outbox for likes, saves and hides |
| `impression` | `postId`, `sessionId`, `firstSeenAt`, `uploaded` | Write-behind analytics queue, unique per post and session |

Because a post row is shared, a like updates every list that contains the post, and a count change never touches `feed_item`, so the order cannot shift under the user's thumb.

### Paging 3 with a RemoteMediator

```mermaid
sequenceDiagram
  participant UI as FeedScreen
  participant P as Pager
  participant PS as RoomPagingSource
  participant RM as FeedRemoteMediator
  participant API as FeedApi
  participant DB as Room
  UI->>P: collect PagingData
  P->>RM: initialize
  RM-->>P: SKIP_INITIAL_REFRESH if the session is fresh
  P->>PS: load first page from Room
  PS-->>UI: cached posts on screen
  UI->>P: scroll near the end
  P->>PS: load next local page
  PS-->>P: local rows run out
  P->>RM: load APPEND
  RM->>API: GET feed with session and cursor
  API-->>RM: page and nextCursor
  RM->>DB: insert items and posts, update cursor in one transaction
  DB-->>PS: invalidation
  PS-->>UI: new rows appear below
```

The contract, step by step:

- **`initialize()`** returns `SKIP_INITIAL_REFRESH` when the stored session is younger than a threshold (for example 30 minutes), so opening the app shows the cached feed with no network call and no reshuffle. Otherwise it returns `LAUNCH_INITIAL_REFRESH`, and the cached rows still show while the refresh runs.
- **`REFRESH`** requests a new session, then in **one transaction** clears `feed_item`, writes the new session meta, upserts posts and authors, and inserts the new items. The `PagingSource` invalidates once and the user sees the new feed. Clearing and inserting in one transaction is what prevents the empty-list flash.
- **`APPEND`** reads `nextCursor` from `feed_meta`, fetches the next page of the same session, and inserts items with positions after the current maximum. `INSERT OR IGNORE` on the unique `postId` drops a duplicate silently.
- **`PREPEND`** always returns `endOfPaginationReached = true`: new content at the top arrives through a refresh, never by prepending into a live session.
- **`PagingConfig`**: `pageSize = 20`, `prefetchDistance` about one to two screens of items (for example 10 to 20), `initialLoadSize` two pages, `enablePlaceholders = true`: Room can count its local rows, so a list index matches a row offset, which restoring the position needs.
- **`getRefreshKey`** of Room's `PagingSource` uses the anchor position, so after an invalidation the list reloads around where the user was, not at the top. It does not help after process death: a new `Pager` starts at its `initialKey`, so save the first visible index and pass it.

> [!NOTE]
> Room's generated `PagingSource` is offset-based over the local query, which is fine: the local table is small and ordered by `position`. The cursor lives only in the mediator. Mixing the two (using the server cursor as the Room paging key) is a common source of "list jumps to the top" bugs.

### Refresh semantics and the "new posts" pill

Users hate a feed that moves while they read. The rules:

- **Never replace the session under a user who is scrolled down.** While the app is in the foreground, a lightweight check (`GET /feed/head?since=`) runs on `ON_START` and every few minutes while the feed is visible, through `repeatOnLifecycle(STARTED)`. It updates a `newPostsCount` state, which shows a "12 new posts" pill.
- **Tapping the pill or pulling to refresh** scrolls to the top and calls `refresh()` on the paging items, which runs the mediator's `REFRESH`.
- **Opening the app after a long time** (stale session) refreshes automatically, because the user is at the top anyway.
- **Pull to refresh** uses Material 3's `PullToRefreshBox`, with `isRefreshing` derived from the refresh load state, so the indicator reflects the real request.

### Optimistic actions that survive refresh

A like must change the heart and count instantly, survive process death, and not be undone by the next page or refresh that still carries the old server value.

1. **Tap**: in one transaction, flip `post.likedByMe`, adjust `likeCount` by one, and insert a `pending_action` row with a fresh action ID. If an unsent action for the same post exists (like then unlike quickly), the two cancel out and nothing is sent; if one is already on the wire, queue the opposite action behind it.
2. **Outbox**: a unique `ActionOutboxWorker` (connected network, exponential backoff) sends `PUT` or `DELETE` in order with the action ID and deletes the pending row on success, in a transaction that also writes the server's returned count and version, then re-applies any action still queued. A permanent rejection (the post was deleted) drops the row and takes the server's state.
3. **Merge on fetch**: when the mediator upserts posts from a page, it then **re-applies pending actions** in the same transaction: for each pending like whose post now reads `likedByMe = 0`, set it back to 1 and add one to the count. Without this, a refresh that lands between the tap and the outbox send visibly undoes the like and then redoes it.

The same pattern covers save and hide; a hide also deletes the `feed_item` row so the post disappears at once, and the mediator skips posts with a pending hide.

> [!SENIOR]
> Say why counts are allowed to be approximate: the client adds one locally and accepts the server's number on the next fetch, even if it differs by a few likes from other users. What must be exact is the viewer's own state (`likedByMe`), and that is what the pending merge protects. Distinguishing "exact for me" from "approximate for everyone" keeps the design simple.

### Heterogeneous items and server-driven rendering

- DTOs map to a sealed `FeedItemUi` hierarchy: `Post`, `MediaPost`, `LinkCard`, `Carousel`, `Ad`, `Unsupported`. The mapping happens in the ViewModel's `PagingData.map`, before `cachedIn`, so it runs once per page.
- **`key`** is the post or item ID; **`contentType`** is the item kind, so Compose reuses compositions only between compatible rows.
- **Carousels** are a `LazyRow` inside an item with its own `rememberLazyListState()`; the outer list's saveable state keeps the inner scroll position when the row scrolls away and back.
- **Ads** are server-inserted slots rendered with the design system, so they scroll like posts; their impressions follow the same visibility rule with stricter de-duplication.
- **Link cards** open in Custom Tabs, not a WebView inside the app, which keeps the user's browser cookies, autofill and safe browsing, and avoids WebView startup cost in the feed.

### Images with Coil 3

- **One `ImageLoader` for the app**, provided through `SingletonImageLoader.Factory` on the `Application` (or Hilt), with a memory cache bounded as a percentage of the app's memory (about 20 to 25% is typical for a media-heavy app) and a disk cache of about 250 MB in `cacheDir`.
- **Request at slot size.** The API gives a URL template with a width parameter (`{w}`), and the client asks for the width of the slot in pixels rounded to a few buckets (for example 360, 540, 720, 1080), so the CDN serves the right bytes and Coil decodes once at the right size. The aspect ratio from `w` and `h` reserves the space with `Modifier.aspectRatio`, so nothing jumps when the image arrives.
- **Placeholders**: a blurhash decoded off the main thread or a dominant colour, then a short crossfade only on the first load (a crossfade on every recycled item costs frames).
- **Prefetch** the images of the next few items by enqueuing requests of the **same size** the item will use, so the request finds the decoded bitmap in memory or at least the bytes on disk. Prefetch distance: about 5 items on metered networks, 10 on unmetered, none on a metered network when Data Saver is on (`ConnectivityManager.getRestrictBackgroundStatus()`).
- **Memory**: hardware bitmaps (the default where allowed on API 26+) keep pixel data out of the Java heap; `onTrimMemory` clears the memory cache when the app goes to the background on low-memory devices. On Android 17, a process over its strict memory limit is killed, which shows up in `ApplicationExitInfo` as `REASON_OTHER` with a "MemoryLimiter" description (`REASON_MEMORY_LIMITER` from API 37.2), so bitmap budgets are a stability issue, not only a performance one.

### Video autoplay with Media3

- **One player, not one per item.** An `ExoPlayer` per visible video wastes decoders (devices have a small number of hardware decoder instances) and memory. Keep one player, or a pool of two for smooth handover during fast scrolls, owned by a screen-scoped `AutoplayController`.
- **Pick the most visible video** from `LazyListState.layoutInfo` on each scroll settle: the video item with the largest visible fraction above 60%, with a little hysteresis so it does not flip between two half-visible items. Attach the player's surface (`PlayerSurface` from `media3-ui-compose`, or a `PlayerView` through `AndroidView`) to that item only.
- **Preload** with `DefaultPreloadManager`: add every video item with its index as the ranking key, update the current index and call `invalidate()` as the user scrolls, and let a `TargetPreloadStatusControl` decide how much to load per distance (a few seconds for the next item, the source prepared for items a little further, `PRELOAD_STATUS_NOT_PRELOADED` beyond). On metered networks it asks for less, or for nothing, with that same constant rather than null.
- **Network and battery policy**: muted autoplay on unmetered networks; tap to play on metered networks unless the user opts in; no autoplay in battery saver (`PowerManager.isPowerSaveMode`).
- **Lifecycle**: pause on `ON_STOP`, release the player and preload manager when the screen leaves composition (`DisposableEffect`), never keep a feed player alive in the background. Background playback is a different product (a `MediaSessionService`), not part of the feed.
- **Segments cache**: `SimpleCache` with a size cap, so scrolling back to a video replays from disk.

### Impressions and analytics

- **Definition**: an impression is a post at least 50% visible for at least 1 second, counted once per post per session. `Modifier.onVisibilityChanged(minDurationMs = 1_000, minFractionVisible = 0.5f)` on the item does the geometry and the dwell time; `Modifier.onFirstVisible` was deprecated in Compose 1.12 in its favour. Avoid `LaunchedEffect(Unit)` inside items: it fires when the item is composed, which includes prefetch before the user sees it.
- **De-duplicate** in the ViewModel by `(sessionId, postId)` and again in Room with a unique index, so scrolling back and forth does not inflate counts.
- **Write-behind**: impressions go into the `impression` table (cheap inserts on a background dispatcher), and a unique `OneTimeWorkRequest` with a network constraint uploads batches of a few hundred, gzipped, when the app goes to the background or the queue passes a threshold. Events carry `sessionId` and experiment arm, not personal data beyond the account ID.
- **Consent**: analytics and personalised ads respect the user's choices; the events pipeline drops events when consent is withdrawn and the queue is purged.

### Offline and cache policy

- **Offline level: read cache plus queued writes.** The last session is fully readable from Room, images from Coil's disk cache, and actions queue in the outbox.
- **Staleness**: a banner shows "Updated 3 hours ago" from `feed_meta.fetchedAt` when the refresh fails; no error screen while there is cached content.
- **Bounded**: only the current session is kept in `feed_item` (plus posts referenced by other lists such as saved posts). A daily maintenance worker deletes `post` rows no list references and impressions already uploaded.
- **Explicit saves** ("save for later") are a separate list with downloaded media, not part of the evictable feed cache.
- **Log out** deletes the database, the image disk cache and the work queue for that account.

### Background refresh under Android limits

Background refresh makes the next open feel instant; it must never be required for correctness.

- **Periodic prefetch**: a `PeriodicWorkRequest` (for example every 6 hours, with `NetworkType.UNMETERED` and `requiresBatteryNotLow`) fetches a new session's first page and downloads its thumbnails into Coil's disk cache. It writes the new session **only if the app is not in the foreground**, so it never swaps the list under a reader. Doze and the standby bucket decide when it really runs; for rarely used apps it may run seldom, which is fine.
- **Server hint**: for breaking news or a strong ranking change, the server can send a **normal priority** FCM data message that enqueues the same worker. It is not high priority, because it does not show a notification and FCM would deprioritise high priority messages that never do.
- **Data Saver and metered networks**: no background media download; text-only prefetch at most.
- **Excessive wake locks**: the worker does a bounded amount of work and returns; the system holds a wake lock for the app while its job runs, so a slow worker counts toward the Play vitals metric (more than 2 hours of partial wake locks in 24 hours). Time-box it with `withTimeoutOrNull`; WorkManager cancels the coroutine of a stopped `CoroutineWorker`.

### Concurrency model

| Component | Where it runs | Why |
| --- | --- | --- |
| `FeedScreen`, `FeedViewModel` | Main, `viewModelScope` | UI state; `cachedIn(viewModelScope)` keeps loaded pages across rotation |
| Room `PagingSource` loads | Room's query executor | Off the main thread, invalidated by writes |
| `FeedRemoteMediator` | Paging's fetch scope, one load at a time per type | Paging serialises mediator calls, so no extra lock for the cursor |
| `PostActions` | Repository with `withTransaction` on Room's dispatcher | Atomic optimistic update and pending row |
| `ActionOutboxWorker`, `FeedPrefetchWorker`, analytics upload | WorkManager `CoroutineWorker`s, unique work | Survive process death, constraints, backoff |
| Image decode and blurhash | Coil's decoder dispatcher, `Dispatchers.Default` for blurhash | CPU off the main thread |
| `AutoplayController` | Main thread (ExoPlayer is accessed from its application looper, the main looper here) | ExoPlayer is single-threaded; calling it from other threads is an error |
| "New posts" check | `repeatOnLifecycle(STARTED)` in the screen | Stops polling as soon as the screen is not visible |

The race to name: **a refresh that lands while a like is pending**. Both write the `post` row. The mediator's transaction re-applies pending actions after its upsert, and the action transaction runs atomically, so whichever commits second sees the other's result. One case is left: a page requested before the like was sent can arrive after the outbox has finished and deleted the pending row. Its posts carry an older `version`, so the mediator skips them.

### Process death, configuration changes and large screens

- **Rotation and other configuration changes**: the ViewModel and its `cachedIn` pages survive; `rememberLazyListState` is saveable, so the scroll position survives too. On Android 17, apps targeting API 37 are not recreated by default for keyboard, navigation and colour mode changes.
- **Process death**: the `LazyListState` restores the first visible index and offset from saved state; the ViewModel is new, but Room still holds the session, and the new `Pager` gets the saved first visible index as its `initialKey` (without it, only the first rows load and the restored index is cut to the end of them). `initialize()` sees a fresh session and skips the refresh, so the user returns where they were. If the session is stale, the refresh runs and the screen scrolls to the top when the new session arrives. Without Room, process death means a new session and a list that starts at the top.
- **Large screens**: with a window width class of expanded, the feed becomes a `LazyVerticalStaggeredGrid` with two columns, and opening a post shows the detail beside the feed using a list-detail scene (Navigation 3 scenes or Material 3 adaptive). Apps targeting API 37 cannot lock orientation or resizability on screens of 600 dp or more, so the layout must handle every size and live resizing in desktop windowing.

### Performance

- **Startup**: render the cached session from Room before any network call; initialise the image loader lazily; the analytics SDK and video stack are not touched until needed. A **Baseline Profile** generated with Macrobenchmark covers app start, the first feed frame and a scroll journey; `reportFullyDrawn()` is called when the first page of posts is on screen.
- **Composition cost**: `FeedItemUi` classes are immutable (`@Immutable`, lists as `ImmutableList` or stable wrappers), formatted in the ViewModel (relative times, counts like "1.2K"), so items skip when nothing changed. A like changes one post row, so Paging diffs one item and only that card recomposes.
- **Lazy layout**: stable `key`s and `contentType`s, a `cacheWindow` that prefetches further ahead for tall media items (for example `LazyLayoutCacheWindow(aheadFraction = 1f, behindFraction = 0.3f)`), and pausable composition in prefetch (the default since Compose 1.10) so prefetching does not blow a frame.
- **Layout**: fixed aspect-ratio containers for media so measurement does not depend on image load; no `SubcomposeLayout`-heavy components in items; text with known max lines and an expand action.
- **Measurement**: Macrobenchmark `FrameTimingMetric` on a scroll test in CI with a regression threshold, JankStats in production for slow and frozen frames per screen, and Perfetto traces for investigations.

### Failure modes and edge cases

| Scenario | What happens |
| --- | --- |
| First launch with no network | Empty state with retry; no cached session to show |
| Refresh fails with cached content | Keep the current session, show the age banner, retry with backoff on network regain |
| Append fails at the bottom | Footer with retry from `loadState.append`; the rest of the list stays usable |
| Session expired on the server | Specific error code; the next refresh starts a new session; the append footer offers "Refresh feed" |
| Duplicate post across pages | Unique `postId` in `feed_item` drops it |
| Post deleted or hidden by the author | Server returns a tombstone in the next page or a 410 on detail; the client removes the row |
| Like then unlike before sync | One pending action with the final intent; nothing sent if it matches the server |
| Unknown item type | Mapped to `Unsupported` and filtered out |
| Video decoder unavailable | Player error: show the poster frame with a play button, never a crash |
| Low memory or memory-limiter kill | Bounded caches; `onTrimMemory` trims; after restart the session restores from Room |
| Clock changed by the user | A negative cache age counts as stale, so a changed clock costs at most an extra or a late refresh, never a wrong order |

### Security and privacy

- Links open in Custom Tabs; deep links from posts are validated against an allow-list before navigating inside the app.
- Image and video URLs are signed and short-lived when content is private; the cache stores bytes keyed by a stable ID rather than the signed URL, so expiring signatures do not defeat the cache.
- Impressions carry no free text; consent gates personalised ads and analytics; the advertising ID is used only where allowed and the user can reset it.
- Reporting a post goes through the outbox like any action, so it is not lost offline.

### Testing

- **Mediator**: `RemoteMediator` tests with an in-memory Room database and a fake API: refresh replaces the session atomically, append continues the cursor, duplicates are dropped, pending likes survive a refresh. Paging's testing artifact (`TestPager` for a `PagingSource`, `asSnapshot` for a `Flow<PagingData>`) checks what the UI would see.
- **ViewModel**: `runTest` with Turbine on the new-posts count and action results; fakes for repository and clock.
- **UI**: Compose UI tests for pull to refresh, the pill, the append retry footer and the like button; screenshot tests of each item type at different widths, font scales and in dark theme.
- **Performance**: Macrobenchmark startup and scroll tests on a physical mid-range device in CI, with Baseline Profile generation in the same module.
- **Contract**: recorded API fixtures including unknown types and missing optional fields, decoded with the production `Json` configuration.

### Observability

| Metric | Why |
| --- | --- |
| Time to first content (cached and network) | The promise of an instant feed |
| Refresh and append success rate, latency by network type | Feed availability |
| Slow and frozen frames on the feed screen, per device class | Scroll quality where it matters most |
| Image cache hit rate (memory and disk), bytes downloaded per session | Prefetch tuning and data cost |
| Video start time, rebuffer ratio, autoplay starts per session | Video experience and cost |
| Pending actions age, outbox failures | Lost-like risk |
| Impressions per session, upload lag | Ranking and ads data quality |
| `ApplicationExitInfo` memory reasons | Image and video memory budgets |

### Rollout and experiments

- Ranking experiments run on the server per session; the client logs the experiment arm with impressions.
- New item types ship dark: the client learns to render a type behind a capability flag, the server starts sending it only to clients that declare it.
- Client changes such as a new card layout or a different prefetch distance go behind flags with compiled-in defaults and are evaluated on scroll quality, data usage and engagement, not engagement alone.
- Staged rollout watches crash-free users, ANR rate, slow frames and time to first content per version.

### Trade-offs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Pagination | Server session plus opaque cursor | Offset, timestamps | Stable order under re-ranking, no duplicates or gaps |
| Client store | Room with Paging `RemoteMediator` | In-memory `PagingSource` from the network | Offline, process death and instant start come for free |
| Freshness | "New posts" pill, refresh on demand | Live insertion at the top | Never moves content under the reader |
| Likes | Optimistic with outbox and pending merge | Wait for the server | Instant feedback; the viewer's own state stays exact |
| Images | Coil 3, slot-size requests from a CDN template | Full-size images scaled on the device | Bytes, decode time and memory all scale with pixels |
| Video | One shared player plus `DefaultPreloadManager` | A player per item | Decoder limits, memory, start time |
| Analytics | Batched write-behind with WorkManager | One request per impression | Radio wake-ups and battery |

### What a senior answer adds

- Explains feed sessions and why offsets break under re-ranking, then designs refresh so the list never jumps.
- Uses Room as the source of truth with Paging's `RemoteMediator`, and knows `initialize()`, the atomic refresh transaction, `getRefreshKey` and `initialKey` by name and purpose.
- Protects the viewer's own actions with a pending merge while accepting approximate counts.
- Treats images and video as budgets with numbers (5.8 MB per full-width bitmap, decoder limits, metered networks) and measures scroll quality in CI and in production.

## Code examples

The listings show the pieces an interviewer most often asks for: the Room model, the mediator, the like with its pending merge, the ViewModel, the screen and the image setup. Imports are left out to keep them short; they use Room 2.8 (`androidx.room`), Paging 3, Compose with Material 3, Coil 3 and kotlinx.coroutines. Types such as `FeedApi` and `Clock` stand for your own code.

### Room model and DAOs

```kotlin
@Entity(tableName = "feed_meta")
data class FeedMetaEntity(
    @PrimaryKey val id: Int = 0,           // single row: the current session
    val sessionId: String,
    val nextCursor: String?,
    val generatedAt: Long,                 // server time of the ranking snapshot
    val fetchedAt: Long,
)

@Entity(tableName = "feed_item", indices = [Index(value = ["postId"], unique = true)])
data class FeedItemEntity(
    @PrimaryKey val position: Int,         // order within the session, never re-ranked locally
    val postId: String,                    // the item ID for ads and carousels
    val type: String,
    val payloadJson: String? = null,       // content of items that are not posts
)

@Entity(tableName = "post")
data class PostEntity(
    @PrimaryKey val id: String,
    val authorId: String,
    val authorName: String,
    val text: String,
    val mediaJson: String,                 // URL templates, sizes, blurhash
    val likeCount: Int,
    val commentCount: Int,
    val likedByMe: Boolean,
    val version: Int,
)

@Entity(tableName = "pending_action", indices = [Index("postId")])
data class PendingActionEntity(
    @PrimaryKey val actionId: String,      // idempotency key, created at tap time
    val postId: String,
    val kind: String,                      // "LIKE" or "UNLIKE"
    val inFlight: Boolean = false,         // set before the first send, never reset
    val createdAt: Long,
)

data class FeedRow(
    @Embedded val post: PostEntity?,       // null for ads and carousels
    val position: Int,
    val itemId: String,
    val itemType: String,
    val payloadJson: String?,
)

@Dao
interface FeedDao {
    @Query(
        """SELECT post.*, feed_item.position AS position, feed_item.postId AS itemId,
                  feed_item.type AS itemType, feed_item.payloadJson AS payloadJson
           FROM feed_item LEFT JOIN post ON post.id = feed_item.postId
           ORDER BY feed_item.position"""
    )
    fun pagingSource(): PagingSource<Int, FeedRow>   // invalidates on writes to either table

    @Query("SELECT * FROM feed_meta WHERE id = 0") suspend fun meta(): FeedMetaEntity?
    @Query("SELECT generatedAt FROM feed_meta WHERE id = 0") fun generatedAt(): Flow<Long?>
    @Upsert suspend fun setMeta(meta: FeedMetaEntity)
    @Query("DELETE FROM feed_item") suspend fun clearItems()
    @Query("SELECT COALESCE(MAX(position), -1) FROM feed_item") suspend fun maxPosition(): Int
    @Insert(onConflict = OnConflictStrategy.IGNORE) suspend fun insertItems(items: List<FeedItemEntity>)
    @Upsert suspend fun upsertPosts(posts: List<PostEntity>)

    @Query("SELECT id, version FROM post WHERE id IN (:ids)")
    suspend fun versions(ids: List<String>): Map<@MapColumn("id") String, @MapColumn("version") Int>

    // Re-apply the viewer's newest pending intent on top of server data, in the same transaction.
    // SQLite takes kind from the row that holds MAX(rowid), the last one inserted for the post.
    @Query(
        """UPDATE post SET likedByMe = 1, likeCount = likeCount + 1
           WHERE likedByMe = 0 AND id IN (SELECT postId FROM (
               SELECT postId, kind, MAX(rowid) FROM pending_action
               WHERE kind IN ('LIKE', 'UNLIKE') GROUP BY postId) WHERE kind = 'LIKE')"""
    )
    suspend fun reapplyPendingLikes()

    @Query(
        """UPDATE post SET likedByMe = 0, likeCount = MAX(likeCount - 1, 0)
           WHERE likedByMe = 1 AND id IN (SELECT postId FROM (
               SELECT postId, kind, MAX(rowid) FROM pending_action
               WHERE kind IN ('LIKE', 'UNLIKE') GROUP BY postId) WHERE kind = 'UNLIKE')"""
    )
    suspend fun reapplyPendingUnlikes()
}
```

### The RemoteMediator: sessions, cursor and an atomic refresh

```kotlin
@OptIn(ExperimentalPagingApi::class)
class FeedRemoteMediator @Inject constructor(
    private val db: FeedDatabase,
    private val api: FeedApi,
    private val clock: Clock,
) : RemoteMediator<Int, FeedRow>() {

    private val dao = db.feedDao()

    override suspend fun initialize(): InitializeAction {
        val meta = dao.meta()
        // A negative age means the clock was moved back: treat it as stale.
        val fresh = meta != null &&
            clock.nowMillis() - meta.fetchedAt in 0L until 30.minutes.inWholeMilliseconds
        // Fresh cache: show it with no network call and no reshuffle.
        return if (fresh) InitializeAction.SKIP_INITIAL_REFRESH else InitializeAction.LAUNCH_INITIAL_REFRESH
    }

    override suspend fun load(loadType: LoadType, state: PagingState<Int, FeedRow>): MediatorResult {
        val meta = dao.meta()
        val (sessionId, cursor) = when (loadType) {
            LoadType.REFRESH -> null to null                                   // new session
            LoadType.PREPEND -> return MediatorResult.Success(endOfPaginationReached = true)
            LoadType.APPEND -> {
                if (meta == null) return MediatorResult.Success(endOfPaginationReached = true)
                val next = meta.nextCursor ?: return MediatorResult.Success(endOfPaginationReached = true)
                meta.sessionId to next
            }
        }
        return try {
            val page = api.feed(session = sessionId, cursor = cursor, limit = state.config.pageSize)
            // An append continues the same session, so it must not make the session look fresher.
            val fetchedAt = if (loadType == LoadType.APPEND && meta != null) meta.fetchedAt else clock.nowMillis()
            val posts = page.items.mapNotNull(FeedItemDto::toPostEntity)
            val stored = db.withTransaction {
                // The background worker may have replaced the session while this page was loading.
                if (loadType == LoadType.APPEND && dao.meta()?.sessionId != sessionId) return@withTransaction false
                if (loadType == LoadType.REFRESH) dao.clearItems() // cleared and refilled in one commit
                dao.setMeta(FeedMetaEntity(0, page.sessionId, page.nextCursor, page.generatedAt, fetchedAt))
                val known = dao.versions(posts.map { it.id })
                dao.upsertPosts(posts.filter { it.version >= (known[it.id] ?: 0) }) // skip late, older copies
                dao.reapplyPendingLikes()
                dao.reapplyPendingUnlikes()
                val start = dao.maxPosition() + 1
                dao.insertItems(page.items.mapIndexed { i, dto -> FeedItemEntity(start + i, dto.id, dto.type, dto.payloadJson) })
                true
            }
            MediatorResult.Success(endOfPaginationReached = stored && page.nextCursor == null)
        } catch (e: SessionExpiredException) {
            // The next refresh starts a new session; the footer offers "Refresh feed".
            MediatorResult.Error(e)
        } catch (e: IOException) {
            MediatorResult.Error(e)
        } catch (e: HttpException) {
            MediatorResult.Error(e)
        }
    }
}

class OfflineFirstFeedRepository @Inject constructor(
    private val db: FeedDatabase,
    private val mediator: FeedRemoteMediator,
    private val api: FeedApi,
) : FeedRepository {

    @OptIn(ExperimentalPagingApi::class)
    override fun feed(startAt: Int?): Flow<PagingData<FeedRow>> = Pager(
        config = PagingConfig(pageSize = 20, prefetchDistance = 15, initialLoadSize = 40, enablePlaceholders = true),
        initialKey = startAt, // a row offset for Room's PagingSource; null starts at the top
        remoteMediator = mediator,
        pagingSourceFactory = { db.feedDao().pagingSource() },
    ).flow

    // Polls only while collected; WhileSubscribed in the ViewModel stops it when the screen is not visible.
    @OptIn(ExperimentalCoroutinesApi::class)
    override fun newPostsCount(): Flow<Int> = db.feedDao().generatedAt()
        .distinctUntilChanged()               // an append rewrites the row without a new session
        .transformLatest { since ->
            emit(0)                           // a new session hides the pill at once
            while (since != null) {
                val count = try {
                    api.head(since).count
                } catch (e: IOException) {
                    null                      // keep the last count and try again later
                } catch (e: HttpException) {
                    null
                }
                if (count != null) emit(count)
                delay(3.minutes)
            }
        }
}
```

### Optimistic like with a pending action

```kotlin
class RoomPostActions @Inject constructor(
    private val db: FeedDatabase,
    private val ids: IdGenerator,
    private val clock: Clock,
    private val outbox: ActionOutbox,     // unique work (APPEND_OR_REPLACE) with a network constraint
) : PostActions {

    override suspend fun toggleLike(postId: String) {
        db.withTransaction {
            val posts = db.postDao()
            val pending = db.pendingDao()
            val post = posts.byId(postId) ?: return@withTransaction
            val nowLiked = !post.likedByMe
            posts.setLiked(postId, liked = nowLiked, delta = if (nowLiked) 1 else -1)

            val existing = pending.newestForPost(postId)
            if (existing != null && !existing.inFlight) {
                // Like then unlike before sync: the intents cancel out, send nothing.
                pending.delete(existing.actionId)
            } else {
                // Nothing pending, or a request already on the wire: record the new final intent.
                pending.insert(
                    PendingActionEntity(
                        actionId = ids.uuidV7(),
                        postId = postId,
                        kind = if (nowLiked) "LIKE" else "UNLIKE",
                        createdAt = clock.nowMillis(),
                    )
                )
            }
        }
        outbox.kick()
    }
}
```

> [!NOTE]
> The worker marks a row `inFlight` before sending and deletes it in the same transaction that writes the server's response. After a timeout or process death the row stays `inFlight` and is sent again with the same action ID, because the server may already have applied it. Deleting a row that is already on the wire would leave the server liked and the client unliked; the `inFlight` check turns that case into a second, opposite action instead.

### ViewModel: transform once, cache once

```kotlin
@HiltViewModel
class FeedViewModel @Inject constructor(
    repository: FeedRepository,
    private val actions: PostActions,
    private val impressions: ImpressionRecorder,
    private val savedState: SavedStateHandle,
) : ViewModel() {

    val feed: Flow<PagingData<FeedItemUi>> = repository.feed(startAt = savedState["firstVisible"]) // after process death
        .map { paging ->
            paging
                .map(FeedRow::toUi)                       // formatting happens here, once per page
                .filter { it !is FeedItemUi.Unsupported } // types from a newer server
        }
        .cachedIn(viewModelScope)                         // last: survives rotation, one fetcher

    val newPostsCount: StateFlow<Int> = repository.newPostsCount()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), 0)

    fun onFirstVisible(index: Int) { savedState["firstVisible"] = index }

    fun onLikeClicked(postId: String) {
        viewModelScope.launch { actions.toggleLike(postId) }
    }

    fun onSeen(postId: String) = impressions.record(postId) // de-duplicated per session inside
}
```

### The feed screen

```kotlin
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FeedScreen(viewModel: FeedViewModel = hiltViewModel()) {
    val items = viewModel.feed.collectAsLazyPagingItems()
    val newPosts by viewModel.newPostsCount.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    // derivedStateOf: recompose when the answer flips, not on every scrolled pixel.
    val scrolledDown by remember { derivedStateOf { listState.firstVisibleItemIndex > 0 } }

    LaunchedEffect(listState) {
        snapshotFlow { listState.firstVisibleItemIndex }.collect(viewModel::onFirstVisible)
    }

    PullToRefreshBox(
        isRefreshing = items.loadState.refresh is LoadState.Loading,
        onRefresh = { items.refresh() },
    ) {
        LazyColumn(
            state = listState,
            // Tall media: prefetch a full viewport ahead, keep a little behind.
            cacheWindow = LazyLayoutCacheWindow(aheadFraction = 1f, behindFraction = 0.3f),
        ) {
            items(
                count = items.itemCount,
                key = items.itemKey { it.id },
                contentType = items.itemContentType { it.contentType },
            ) { index ->
                when (val item = items[index]) {
                    null -> PostSkeleton() // a placeholder: the row is in Room but not loaded yet
                    is FeedItemUi.Post -> PostCard(
                        post = item,
                        onLike = viewModel::onLikeClicked,
                        modifier = Modifier.onVisibilityChanged(
                            minDurationMs = 1_000,
                            minFractionVisible = 0.5f,
                        ) { visible -> if (visible) viewModel.onSeen(item.id) },
                    )
                    is FeedItemUi.Carousel -> SuggestionsCarousel(item)
                    is FeedItemUi.Ad -> NativeAdCard(item)
                    is FeedItemUi.Unsupported -> Unit // filtered in the ViewModel; kept for exhaustiveness
                }
            }
            item(key = "append-footer", contentType = "footer") {
                AppendFooter(state = items.loadState.append, onRetry = items::retry, onRefresh = items::refresh)
            }
        }

        if (newPosts > 0 && scrolledDown) {
            NewPostsPill(
                count = newPosts,
                modifier = Modifier.align(Alignment.TopCenter),
                onClick = {
                    scope.launch { listState.scrollToItem(0) }
                    items.refresh()
                },
            )
        }
    }
}
```

### One image loader, sized requests and network-aware prefetch

```kotlin
class FeedApplication : Application(), SingletonImageLoader.Factory {
    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context)
            .memoryCache { MemoryCache.Builder().maxSizePercent(context, 0.25).build() } // bounded in bytes
            .diskCache {
                DiskCache.Builder()
                    .directory(context.cacheDir.resolve("feed_images").toOkioPath())
                    .maxSizeBytes(250L * 1024 * 1024)
                    .build()
            }
            .build() // share the app's OkHttpClient through Coil's OkHttp fetcher in production
}

/** Width buckets keep CDN variants and cache keys few and reusable. */
fun bucketWidth(px: Int): Int = listOf(360, 540, 720, 1080, 1440).firstOrNull { it >= px } ?: 1440

class FeedImagePrefetcher @Inject constructor(@ApplicationContext private val context: Context) {

    private fun prefetchBudget(): Int {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        return when {
            !cm.isActiveNetworkMetered -> 10
            // Data Saver matters only on metered networks; its status stays "enabled" on Wi-Fi.
            cm.restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED -> 0
            else -> 5
        }
    }

    /** Called with the items after the last visible one. Same size as the card will request. */
    fun prefetch(upcoming: List<FeedItemUi.Post>, slotWidthPx: Int) {
        val width = bucketWidth(slotWidthPx)
        upcoming.asSequence()
            .mapNotNull { it.firstImage }
            .take(prefetchBudget())
            .forEach { image ->
                val request = ImageRequest.Builder(context)
                    .data(image.urlForWidth(width))
                    .size(width, (width / image.aspectRatio).roundToInt())
                    .build()
                context.imageLoader.enqueue(request) // the card then hits the cache; requests in flight are not merged by default
            }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Offset pagination with `?page=3`."** A ranked feed changes between requests, so offsets repeat and skip posts. Use a server session and an opaque cursor; de-duplicate by post ID on the client as a second line of defence.

> [!TRAP]
> **Clearing the table and inserting the new page in two transactions.** The `PagingSource` invalidates between them, the user sees an empty list for a frame and the scroll position resets. Clear, write meta and insert in one `withTransaction`.

> [!TRAP]
> **Calling `pager.flow` from the composable or collecting it twice.** Each collection creates a new fetcher, and a `PagingData` cannot be collected twice. Build the `Pager` once, transform before `cachedIn(viewModelScope)`, and collect with `collectAsLazyPagingItems()` once.

> [!TRAP]
> **Updating the like only in the UI list.** Paging has no in-place mutation of loaded items, and the next invalidation reloads the old value. Write the change to Room (and a pending action), and let invalidation redraw that one card.

> [!TRAP]
> **One `ExoPlayer` per video item.** Devices have a handful of hardware decoder instances; extra players fail to start or fall back to slow software decoding, and memory climbs. One shared player, attached to the most visible item, with `DefaultPreloadManager` for the next ones.

> [!WARNING]
> **Decoding images at full size "because the CDN sends 1080 px anyway".** A two-column tablet grid at 540 px per column decodes four times the pixels it shows if requests ignore the slot size; on memory-limited devices that ends in memory-limiter kills on Android 17 rather than visible errors. Request and decode at the bucketed slot size.

> [!WARNING]
> **A background prefetch worker that swaps the session while the user is reading.** The list reloads under their thumb. Background refresh writes a new session only when the app is not in the foreground; in the foreground the pill asks the user.

## Interview questions

### Q1. Why do you need feed sessions instead of offset pagination?

Because the ranking changes while the user scrolls. With offsets, a post that moved up between page 1 and page 2 appears twice, and one that moved down is skipped. A session is a ranked snapshot created on refresh; pages come from it through an opaque cursor, so the order the user sees is stable and the server can guarantee no repeats. It also ties impressions to one ranking variant for experiments. Sessions expire, so the client handles an expired cursor by offering a refresh rather than an error.

### Q2. Walk me through what happens when the user opens the app after two hours.

The process may be gone, so the app starts, Room opens on a background thread and the feed screen collects the pager. The mediator's `initialize()` sees a session older than the freshness threshold and returns `LAUNCH_INITIAL_REFRESH`, but the Room `PagingSource` emits the cached rows first, so posts are on screen immediately. The refresh requests a new session and, in one transaction, clears the feed items, writes the meta, upserts posts, re-applies pending likes and inserts the new items. The source invalidates once and the new feed appears at the top, where the user already is. If the network fails, the cached feed stays with an age banner.

### Q3. How does Paging 3 with a RemoteMediator work here, and why put Room in the middle?

The UI only reads Room through a `PagingSource`; the mediator fetches from the network when Paging asks (`REFRESH`, or `APPEND` when local rows run out) and writes into Room, which invalidates the source. Room in the middle gives instant start from cache, offline reading, survival of process death with the pager's `initialKey` set to the saved position, and a single place where likes and server data merge. The cost is a schema, migrations and a transaction per page, which is small next to what it buys.

> [!SENIOR]
> Name the mediator contract precisely: `PREPEND` returns end-of-pagination because new content comes through refresh, the server cursor lives in a meta table and never becomes the Room paging key, and refresh is one transaction. Those three details are where production feeds usually break.

### Q4. How do you stop the list jumping when new content arrives?

By never inserting into a session the user is reading. While the feed is visible, a cheap head check returns how many new posts exist since the session's `generatedAt`, and the screen shows a "12 new posts" pill when the user is scrolled down. Tapping it, or pulling to refresh, scrolls to the top and runs a refresh. Background prefetch writes a new session only when the app is not in the foreground. Inside a session, stable keys from post IDs and an atomic refresh keep Compose and Paging from resetting the position.

### Q5. How do you make likes instant and never lost?

The tap runs one Room transaction that flips `likedByMe`, adjusts the count and inserts a pending action with an action ID; the card redraws from Room. A unique WorkManager job with a network constraint sends the final intent and deletes the pending row with the server's count. When a page or refresh upserts the post with stale server data, the same transaction re-applies pending actions, so the heart never flickers off. Like then unlike before sync cancels out locally, unless the first request is already in flight, in which case an opposite action is queued.

### Q6. How do you handle mixed item types and types the app does not know yet?

The DTO has a `type` discriminator; the mapper produces a sealed `FeedItemUi` with an `Unsupported` case for unknown types, and the ViewModel filters those out before `cachedIn`. The client sends a capability header so the server only sends types it can render. In the list, each type has a `contentType` so Compose reuses compositions only between compatible rows. New types ship dark behind a capability flag. For many teams adding types, a renderer registry in the app module maps types to composables provided by feature modules.

### Q7. How do you load images efficiently in a feed?

One Coil `ImageLoader` with a memory cache bounded in bytes and a large disk cache. Requests ask the CDN for the slot width rounded to a few buckets, so bytes, decode time and memory match what is shown, and the API's width and height reserve the space with an aspect-ratio modifier. A blurhash or dominant colour is the placeholder. The next few items' images are prefetched at the same size the card will request, ten ahead on unmetered networks, five on metered and none on metered with Data Saver. Hardware bitmaps keep pixels out of the Java heap, and caches are trimmed when the app goes to the background.

### Q8. How would you implement video autoplay?

One `ExoPlayer` (or a pool of two) owned by the screen, attached to the most visible video item: on scroll settle I compute each video item's visible fraction from `layoutInfo` and pick the largest above 60%, with hysteresis. `DefaultPreloadManager` preloads by distance from the current index, a few seconds for the next item and less beyond, and nothing on metered networks unless the user opted in. Playback is muted, pauses on `ON_STOP`, and the player and preload manager are released when the screen leaves composition. Segments are cached with a capped `SimpleCache`. Players per item would exhaust hardware decoders.

### Q9. How do you track impressions accurately?

An impression is a post at least half visible for at least one second, once per post per session. `Modifier.onVisibilityChanged(minDurationMs = 1_000, minFractionVisible = 0.5f)` on the item measures that, unlike `LaunchedEffect` in the item, which fires on composition and therefore during prefetch. The ViewModel de-duplicates by session and post, writes to an impression table with a unique index, and a WorkManager job uploads batches with a network constraint when the app goes to the background. Events carry the session and experiment arm and respect consent.

### Q10. What happens on rotation and on process death?

On rotation the ViewModel survives with its `cachedIn` pages, and `rememberLazyListState` keeps the position, so nothing reloads; on Android 17, targeting API 37, some configuration changes no longer recreate the activity at all. On process death the saved list state restores the index and offset, the new ViewModel builds a new pager over the same Room session with the saved first visible index as its `initialKey` (`getRefreshKey` is only for invalidation), and `initialize()` skips the refresh because the session is fresh. Pending likes are in Room and the outbox work is persisted. Without Room, the user would come back to a new session at the top.

### Q11. What background work would you do for the feed, and what limits apply?

A periodic worker every few hours on an unmetered network with battery not low, fetching a new session's first page and its thumbnails, written only when the app is not in the foreground. A normal priority FCM hint can enqueue it for breaking news; not high priority, because it shows no notification. The action outbox and the impression upload are unique one-time work with network constraints. Doze and the standby bucket decide timing, so none of it is needed for correctness, and the workers are time-boxed because their wake locks count toward the excessive wake lock vital.

### Q12. How do you keep scrolling smooth on mid-range devices, and how do you prove it?

Immutable, pre-formatted item models so cards skip recomposition; stable keys and content types; fixed aspect-ratio media containers; images decoded at slot size off the main thread; a cache window that prefetches further ahead for tall items, with pausable composition spreading the work across frames; one shared video player. A Baseline Profile covers startup and a scroll journey. To prove it: a Macrobenchmark scroll test with `FrameTimingMetric` on a real mid-range device in CI with a regression gate, and JankStats in production for slow and frozen frames per device class.

### Q13. How does the design change for tablets and foldables?

The data layer does not change. With an expanded width class the feed becomes a two-column staggered grid, image requests use the column width bucket, and opening a post shows the detail beside the feed in a list-detail layout. Targeting API 37, the app cannot lock orientation or resizability on large screens, so layouts must handle any size and live resizing in desktop windowing without losing scroll position. Keyboard and mouse input (scrolling, focus, hover on cards) get tested too.

### Q14. What would you measure to know the feed works?

Time to first content from cache and from network; refresh and append success and latency by network type; slow and frozen frames on the feed screen by device class; image cache hit rates and bytes per session; video start time and rebuffering; pending action age and outbox failures; impressions per session and upload lag; and memory-related exit reasons. Engagement is measured alongside, so a change that adds engagement but doubles data usage or jank is visible.

### Q15. What changes when ten teams contribute item types to the feed?

The feed becomes a platform. Item types get a schema owned with the backend, a renderer registry that feature modules contribute to (multibindings in Hilt keyed by type), and a contract that each renderer is a stateless composable taking an immutable model. A shared design system and screenshot tests keep cards consistent. Each renderer has a performance budget enforced by a scroll benchmark that includes it, and new types ship behind capability flags. The feed team owns the list, paging, prefetch and impressions; contributing teams own only their renderers and their data mapping.

> [!SENIOR]
> The staff-level point is governance: a type that hurts scroll performance or data usage can be disabled remotely by the feed team without a release, and ownership of every type is visible in a registry, so an incident has an owner within minutes.

## Problem solving

### Problem 1: Pick the video to autoplay

Given a `LazyListState` and a way to tell which indices are video items, choose the index to autoplay: the video item with the largest visible fraction, at least 60% visible, keeping the current one unless another is clearly more visible. Recompute only when scrolling settles.

#### Solution

```kotlin
@Composable
fun AutoplayEffect(
    listState: LazyListState,
    isVideo: (Int) -> Boolean,
    onPlay: (Int?) -> Unit,
) {
    val currentIsVideo by rememberUpdatedState(isVideo)
    val currentOnPlay by rememberUpdatedState(onPlay)
    LaunchedEffect(listState) {
        var current: Int? = null
        // null while scrolling; the visible keys when it settles or when the content changes.
        snapshotFlow {
            if (listState.isScrollInProgress) null else listState.layoutInfo.visibleItemsInfo.map { it.key }
        }
            .filterNotNull()
            .collect {
                val info = listState.layoutInfo
                val viewportStart = info.viewportStartOffset
                val viewportEnd = info.viewportEndOffset
                val fractions = info.visibleItemsInfo
                    .filter { currentIsVideo(it.index) && it.size > 0 }
                    .associate { item ->
                        val top = maxOf(item.offset, viewportStart)
                        val bottom = minOf(item.offset + item.size, viewportEnd)
                        item.index to (bottom - top).coerceAtLeast(0) / item.size.toFloat()
                    }
                val best = fractions.filter { it.value >= 0.6f }.maxByOrNull { it.value }
                val currentFraction = current?.let { fractions[it] } ?: 0f
                // Hysteresis: switch only if the current one dropped below the bar
                // or the new one is clearly more visible.
                val next = when {
                    best == null -> null
                    currentFraction >= 0.6f && best.value - currentFraction < 0.15f -> current
                    else -> best.key
                }
                if (next != current) {
                    current = next
                    currentOnPlay(next) // controller attaches the shared player and updates the preload index
                }
            }
    }
}
```

Complexity is linear in the number of visible items (a handful) per settle, not per frame. Deciding on settle rather than every frame avoids starting and stopping playback during a fling; the hysteresis prevents flip-flopping between two half-visible videos. The flow also emits when the visible items change without a scroll, so the first video autoplays once the feed has loaded; watching `isScrollInProgress` alone would decide once on the empty list and never again.

### Problem 2: "The feed jumps to the top after I like a post"

A bug report says that liking a post sometimes moves the list back to the top. List the likely causes in this architecture and the fix for each.

#### Solution

| Cause | Why it jumps | Fix |
| --- | --- | --- |
| Using the server cursor as the Room `PagingSource` key, or a custom `PagingSource` with a wrong `getRefreshKey` | After invalidation the source reloads from the first page | Use Room's generated source (offset over `position`) and keep the cursor in `feed_meta` |
| The like triggers a mediator `REFRESH` (for example `items.refresh()` called after the action) | A new session replaces the list | A like writes Room only; it never calls refresh |
| Keys that change, such as `key = { index }` or a key including the like count | Compose sees a different item and loses its place | `itemKey { it.id }` from the post ID |
| `cachedIn` missing or the pager rebuilt on recomposition | A new `PagingData` starts from scratch | Build the pager once in the ViewModel and call `cachedIn(viewModelScope)` |
| A refresh that clears and inserts in two transactions racing with the like's invalidation | The source sees an empty table for one load | Clear, meta and insert in one transaction |
| `LazyListState` created inside the `items` scope or keyed on the data | State recreated on every change | `rememberLazyListState()` at screen level |

To confirm which one, log `items.loadState` transitions and the `PagingSource` load keys in a debug build, and reproduce with a Compose UI test that likes an item at index 40 and asserts `firstVisibleItemIndex` is unchanged after the invalidation settles.

## Recap

- The server ranks and creates feed sessions; pages come from an opaque cursor, so order is stable and duplicates are rare (and dropped by a unique `postId`).
- Room is the source of truth: Paging reads it, the `RemoteMediator` fills it, refresh is one transaction, `PREPEND` ends, and the cursor lives in a meta table.
- `initialize()` skips refresh for a fresh session, so opening the app shows cached posts instantly; a saved index passed as `initialKey` returns the user to the same place after process death.
- New content appears through a "new posts" pill and pull to refresh, never by moving the list under the reader.
- Likes are optimistic in Room with a pending action and an outbox; server pages re-apply pending intents; the viewer's own state is exact, counts are approximate.
- Images are requested at bucketed slot widths with a byte-bounded memory cache, a large disk cache and network-aware prefetch.
- One shared ExoPlayer with `DefaultPreloadManager`, muted autoplay on unmetered networks, released with the screen.
- Impressions use `onVisibilityChanged` (50% for 1 s), de-duplicated per session and uploaded in batches by WorkManager.
- Background refresh is periodic, unmetered and never swaps a visible session; normal priority FCM hints only.
- Prove performance with Baseline Profiles, Macrobenchmark scroll tests in CI and JankStats in production.
