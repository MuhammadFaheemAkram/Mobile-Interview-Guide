---
title: "Design a Social Feed App in React Native"
summary: A senior walk-through of a ranked, media-heavy home feed in React Native, covering the cursor API with feed sessions, a server cache plus normalised entity layer, FlashList v2 with heterogeneous recycled cells, an image pipeline sized per device, bounded video autoplay, optimistic likes, impression tracking, instant cold starts and an OTA-aware rollout.
level: senior
tags: [system-design, feed, flashlist, tanstack-query, expo-image, expo-video, optimistic-updates, performance, ota, react-native]
checked: 2026-12-23
---

## Overview

> "Design the home feed of a social app in React Native, like Instagram or X. Users scroll an endless ranked feed of posts with photos, carousels and short videos that autoplay muted. They can like, comment, share and follow from the feed, pull to refresh, and create a post with photos. The app should start fast and work on poor networks. Focus on the client."

A feed looks simpler than chat because it is mostly read-only. It is not. It is the prompt where **rendering performance, memory and data usage** decide the level, and in React Native that means the JS thread, list recycling, image sizes and video decoders. It is also the prompt that tests whether you can keep **one piece of data consistent across many screens**: a post liked in the feed must show as liked on the author's profile, in search results and in the post detail screen.

The ideas that hold the design together:

| Idea | Mechanism |
| --- | --- |
| The feed is a server-ranked, paged stream | Cursor pagination scoped to a **feed session**, de-duplicated on the client |
| Fetching and freshness are one concern, entities another | TanStack Query owns pages and refetching; a small normalised entity layer owns posts and users so every screen agrees |
| Scrolling is never blocked by JavaScript | FlashList v2 recycling, typed cells, known heights, cheap renders, animations on the UI thread |
| Pixels and decoders are budgeted | Image sizes bucketed per device, placeholders inline, prefetch ahead, at most two or three live video players |
| The user's actions feel instant | Optimistic likes and follows expressed as **desired state**, coalesced and idempotent |
| The first screen is never empty | A persisted first page rendered at cold start, then revalidated |

> [!NOTE]
> **Coming from Flutter or iOS:** FlashList's recycling is what `UICollectionView` cell reuse and Flutter's `ListView.builder` element reuse give you, but in React Native recycling means the **same React component instance receives a different item's props**. Any `useState` inside a cell survives into the next item unless you reset it, which is the most common feed bug in React Native interviews.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| Ranked or chronological? | Ranked feeds need server sessions and cannot be refetched page by page | Ranked, with a "Following" chronological tab out of scope |
| Which media? | Video changes memory, battery and data usage | Photos, carousels up to 10, videos up to 60 s, autoplay muted |
| Ads and recommendations in the feed? | Heterogeneous item types, native ad SDKs | Yes: suggested accounts and sponsored posts |
| REST or GraphQL? | Normalised cache choice | REST with a normalised response; I will say what changes with GraphQL |
| Offline expectations? | Persistence depth | Show the last feed and allow queued likes; no full offline browsing |
| Expo or bare, OTA allowed? | Release and native module strategy | Expo SDK 58 with prebuild, EAS Update for JS changes |
| Devices? | Budgets | A 3 GB Android at 60 Hz as the reference low-end phone; 120 Hz iPhones must stay smooth too |
| Existing app? | Migration | Greenfield for this answer |

### Functional requirements

1. Endless ranked home feed with posts (photo, carousel, video, text), suggested accounts and sponsored posts.
2. Like, unlike, follow, save, share from the feed, with instant feedback.
3. Comment count on each post and a comments screen.
4. Pull to refresh, and a "new posts" pill when fresh content is ready.
5. Videos autoplay muted when mostly visible; tap to unmute.
6. Create a post with up to 10 photos and a caption; it appears at the top of the user's feed immediately.
7. Show the last feed when offline, with a banner.
8. Impressions and dwell time reported for ranking and ads.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Cold start to first post visible | Under 1 s from a persisted page, under 2.5 s with no cache on the reference Android |
| Scrolling | No dropped frames at 60 Hz on the reference Android in steady scroll; no blank cells at normal fling speed |
| Image load | Above-the-fold images under 300 ms p75 on 4G; never a layout shift when they arrive |
| Video start | First frame under 500 ms p75 for the active video |
| Memory | Steady below about 300 MB on the reference Android after 10 minutes of scrolling |
| Data usage | Image sizes matched to the screen; video preload limited; a data saver mode |
| Consistency | A like shows the same state on every screen within one frame |
| Analytics | Impressions de-duplicated per session, delivered at least once |

### Back-of-envelope numbers

- **Page:** 20 items. With normalised users and media metadata, about 40 to 60 KB of JSON. Parsing and normalising that on the JS thread is a few milliseconds even on a slow phone, so the JSON is not the bottleneck; **rendering cells is**.
- **Session:** an engaged user scrolls 200 posts. At one 1080 px wide image of about 150 KB each, that is around **30 MB of image downloads**. Serving 1080 px to a phone whose slot is 390 pt at 2x (780 px, rounded up to a bucket) instead of a 1440 px original roughly halves the bytes. Bucketed sizes also raise CDN cache hit rates.
- **Decoded images:** a 1080 x 1350 image decoded is about 5.8 MB in memory (4 bytes per pixel). Thirty decoded images is around 175 MB. **The memory cache must be bounded and images must be decoded at display size**, which expo-image does.
- **Video:** a 15 s clip at 1.5 Mbps is about 3 MB. Preloading five ahead wastes 15 MB if the user stops. **Preload only the next one, and only its first seconds.** Each live player holds a hardware decoder; low-end Android phones have few. **At most two or three players exist at once.**
- **Impressions:** 200 posts at a few events each is several hundred events per session. **Batch them** (for example every 30 s or 50 events, and on backgrounding).

### Out of scope

Stories, direct messages, the ranking algorithm itself, the comments screen internals, live streaming, the post editor's filters.

## High-level architecture

```mermaid
flowchart TD
  subgraph JSR["JavaScript on Hermes"]
    FS["FeedScreen: FlashList v2"] --> CELLS["Typed cells: Photo, Carousel, Video, Suggested, Ad"]
    FS --> HF["useFeed: infinite query"]
    CELLS --> ENT["Entity store: posts and users, optimistic overrides"]
    HF --> QC["TanStack Query cache, first page persisted"]
    QC --> ING["Ingest: normalise pages into the entity store"]
    ING --> ENT
    CELLS --> ACT["Actions: like, follow, save with coalescing"]
    ACT --> ENT
    ACT --> API["Typed API client"]
    HF --> API
    FS --> VIS["Viewability: playback store and impression tracker"]
    VIS --> AQ["Analytics queue in MMKV, batched flush"]
    COMP["Composer"] --> OUT["Post outbox"]
  end
  subgraph NAT["Native"]
    IMG["expo-image: decode, memory and disk cache"]
    VID["expo-video: player pool and decoders"]
    UP["Background upload module"]
    GES["Gesture Handler and Reanimated on the UI thread"]
  end
  CELLS --> IMG
  CELLS --> VID
  CELLS --> GES
  OUT --> UP
  API --> FEED["Feed service: ranking and sessions"]
  API --> ACTS["Actions service: likes, follows"]
  AQ --> EVT["Events ingestion"]
  IMG --> CDN["Image CDN with width buckets"]
  VID --> VCDN["Video CDN: HLS or progressive MP4"]
  UP --> MEDIA["Media upload service"]
```

What to say while drawing:

- **The feed service ranks and holds a session.** The first request creates a feed session; later pages continue it, so the order does not shift under the user while they scroll.
- **TanStack Query owns fetching, paging, retries and freshness** for the feed and for every other list (profile grids, search). It does not own the "truth" of a post's like state.
- **The entity store is a normalised index of posts and users** filled from every query's responses, plus a layer of optimistic overrides. Cells read entities by ID, so a like updates every screen showing that post.
- **Cells are typed and dumb.** Each item type has its own component; they read an entity by ID and render. Expensive things (image decode, video, gestures) are native.
- **Viewability drives two things:** which video plays and which impressions are logged.

### Package breakdown

| Package | Owns |
| --- | --- |
| `@feed/domain` | Item and entity types, schemas, merge rules, pure helpers |
| `@feed/data` | Feed API, `useFeed`, ingest, entity store, actions with coalescing |
| `@feed/ui` | FeedScreen, cells, playback controller, impression tracker |
| `@core/media` | Image URL builder with buckets, prefetch helpers, video policy (data saver) |
| `@core/analytics` | Event queue, batching, flush on background |
| `@features/compose` | Composer, post outbox, upload module bridge |
| `@core/design-system` | Typography, avatars, buttons, skeletons |

## How it works under the hood

### API contract

```text
GET /v1/feed/home?limit=20                          -> first page, creates a session
GET /v1/feed/home?cursor={opaque}&limit=20          -> next page in the same session
  200: {
    sessionId: "fs_9a1",
    items: [ { type: "post", id: "p_1" }, { type: "suggested_users", id: "s_1", userIds: [...] },
             { type: "ad", id: "ad_7", adPayload: {...} } ],
    posts: { "p_1": { id, authorId, caption, media: [...], likeCount, likedByMe, commentCount, createdAt, version } },
    users: { "u_4": { id, handle, avatar: { url, blurhash }, isFollowing, version } },
    nextCursor: "opaque" | null
  }

GET /v1/feed/home/new?sessionId=fs_9a1              -> { count, preview avatars } for the "new posts" pill

PUT    /v1/posts/{id}/like          Idempotency-Key: {uuid}   -> { likeCount, likedByMe, version }
DELETE /v1/posts/{id}/like          Idempotency-Key: {uuid}   -> { likeCount, likedByMe, version }
PUT    /v1/users/{id}/follow  /  DELETE ...

POST /v1/events/batch    { events: [ { id, type: "impression", itemId, sessionId, position, visibleMs, ts } ] }
POST /v1/posts           Idempotency-Key: {localId}  { caption, mediaIds }
```

Contract decisions to say aloud:

- **Opaque cursors scoped to a session.** Offset pagination on a ranked feed duplicates and skips posts as ranking changes. The cursor encodes the session and position; the server remembers what it already served.
- **Normalised response.** Authors repeat across posts, so `posts` and `users` are maps and `items` hold references. Smaller payloads, and the client stores each entity once.
- **Media metadata includes dimensions and a placeholder hash.** The client knows each post's height before any image loads, and can show a BlurHash or ThumbHash immediately.
- **Likes are desired state (PUT and DELETE), not a toggle.** Replays and reordering are safe: two PUTs mean liked, not unliked.
- **Every entity carries a `version`.** The client keeps the newer of two copies, so an old page arriving late cannot overwrite a fresh like count.
- **Unknown item types are skipped.** The server will add new item types; an old binary on an old bundle must render the rest of the feed.

### Data model on the client

```mermaid
flowchart LR
  Q["Query cache: feed pages with item references"] --> I["Ingest on every add and update"]
  I --> E["Entity store: posts and users by ID with version"]
  O["Optimistic overrides by post ID"] --> S["Selectors: entity merged with override"]
  E --> S
  S --> C["Cells and other screens"]
```

- **Feed pages** (in the query cache): `items` (references), `nextCursor`, `sessionId`.
- **Entities** (in the entity store): `posts[id]`, `users[id]`, each with `version`.
- **Overrides**: `postOverrides[id] = { likedByMe, likeCount, pendingSince }` and `userOverrides[id] = { isFollowing }`. Overrides win until the mutation settles; then the server's response (with a newer version) is ingested and the override removed.

### Choosing the state layers

There are three credible designs for "a like shows everywhere". Name them, then pick one.

| Option | How it works | Strengths | Weaknesses |
| --- | --- | --- | --- |
| Update every query | `queryClient.setQueriesData` over every query that might contain the post | No extra layer | You must know every query shape; easy to miss one; cost grows with screens |
| **Server cache plus normalised entity store** | Queries fetch and page; an ingest step writes entities into a store; cells read by ID | One place per entity; cheap updates; works across REST endpoints | One more layer to explain; ingest must respect versions |
| GraphQL normalised cache | Apollo or Relay normalise by `__typename` and `id`; mutations return the changed fields | Automatic consistency; fragments per cell; Relay is built for feeds | Needs a GraphQL backend; cache configuration and pagination policies are their own expertise |

I choose **TanStack Query plus a small Zustand entity store**, because the backend is REST and the team knows TanStack Query. If the backend were GraphQL, I would choose Relay or Apollo and let the normalised cache do this job; that is how the largest feed apps built in React work.

> [!NOTE]
> **Coming from Flutter or iOS:** the entity store is the same idea as a Riverpod family provider keyed by post ID, or an identity map of `@Observable` post models that every screen shares. Cells subscribe to one entity, so a like re-renders one or two cells, not the list.

> [!TRAP]
> **Copying each post into component state** ("`const [liked, setLiked] = useState(post.likedByMe)`"). The like now lives in one cell, the profile shows the old value, and with FlashList recycling the next post rendered by that cell inherits the wrong `liked`. Read entities from a store; keep no copies.

### The feed list: FlashList v2 with heterogeneous recycled cells

- **One FlashList, one data array of item references.** `keyExtractor` returns the item ID. `getItemType` returns `post-photo`, `post-carousel`, `post-video`, `post-text`, `suggested`, `ad`, so a recycled cell only ever receives an item of the same shape and its subtree is reused rather than rebuilt.
- **Known heights.** Each post's height is computed from media aspect ratio (clamped, for example, between 4:5 and 1.91:1), plus header and footer. FlashList v2 measures items itself and no longer needs `estimatedItemSize`, but known sizes still prevent layout shifts when images load and keep scroll position stable.
- **Cells are cheap to render.** No inline functions that change identity each render in large trees, no derived data computed in render without memoisation (or let React Compiler 1.0 handle it), no `Animated` loops in idle cells, minimal nesting of views.
- **No per-item state that leaks across recycling.** Carousel page index, "caption expanded" and similar UI state use FlashList's `useRecyclingState`, which resets when its dependencies (the item ID) change, or live in a store keyed by ID.
- **Carousels** are a horizontal pager inside the cell. With 10 photos, render only the visible page and its neighbours.
- **`drawDistance`** controls how far ahead cells render. Larger values reduce blank areas during flings but cost memory and JS time; tune on the reference phone.
- **Images in recycled cells** use expo-image's `recyclingKey` (the media ID), so a recycled view clears the previous image instead of briefly showing it.

> [!TRAP]
> **`key` on the cell's root set to the item ID** "to fix stale state". It works by forcing React to unmount and remount the subtree for every new item, which throws away the benefit of recycling and makes scrolling heavier. Reset state with `useRecyclingState` or keep it in a store.

### Images: sized, bucketed, placeholdered, prefetched

1. **Size.** The slot width in pixels is `slotWidthDp * PixelRatio.get()`. Round **up** to a bucket (320, 480, 720, 1080, 1440) so many devices share CDN cache entries, and request `?w=1080&fmt=webp` or AVIF where supported.
2. **Placeholder.** The payload includes a BlurHash or ThumbHash string; expo-image renders it instantly with `placeholder`, then cross-fades with `transition`.
3. **Decode at display size.** expo-image (SDWebImage on iOS, Glide on Android) downsamples to the view size, so a 1440 px source in a 390 pt slot does not hold a full-size bitmap.
4. **Cache policy.** `cachePolicy="memory-disk"` for feed images; avatars too. The OS-level caches are bounded; the disk cache survives restarts, so a cold start with a persisted page shows real images, not only placeholders.
5. **Prefetch.** When a page arrives, prefetch the first image of each of its first few posts; as the user scrolls, prefetch images for the next 3 to 5 posts beyond the draw distance. Cancel nothing explicitly; keep the window small instead.
6. **Data saver.** On cellular with data saver on, drop one bucket and disable video preload.

### Video autoplay with bounded decoders

```mermaid
sequenceDiagram
  participant List as FlashList
  participant Vis as Viewability
  participant Store as Playback store
  participant Cell as Video cell
  participant Player as expo-video player
  List->>Vis: viewable items changed
  Vis->>Store: set activeId to the most visible video above 60 percent
  Store-->>Cell: isActive true for one cell, isNear for neighbours
  Cell->>Player: create player only when near, play when active
  Cell->>Player: pause when inactive, release when no longer near
  Note over Store,Player: At most the active video and one neighbour hold decoders
```

Rules:

- **One active video.** A small playback store holds `activeId` and the IDs of near items. Each cell subscribes with a selector that returns a boolean, so only the cells whose answer changes re-render.
- **Players exist only for near items.** Far cells show the poster image. That bounds hardware decoders and memory on low-end phones.
- **Pause on everything that hides the feed:** navigation blur (`useIsFocused`), `AppState` leaving active, a modal over the feed.
- **Accessibility and preferences:** when the OS reduce-motion setting is on, or autoplay is disabled in settings, show posters with a play button.
- **Format:** short clips as progressive MP4 are simpler and start fast; longer videos use HLS with an initial low bitrate. Covered in depth in the video streaming case study.

### Pagination, refresh and the "new posts" pill

- **Next page** when the end is within about one screen (`onEndReachedThreshold` around 1). By default a second `fetchNextPage` cancels whatever fetch is in flight, a refresh included, so guard with `hasNextPage && !isFetching`.
- **De-duplicate across pages by item ID.** A ranked server can occasionally repeat an item at a page boundary; the client filters on flatten.
- **Refresh resets the session.** A full refetch of an infinite query in TanStack Query refetches every loaded page in sequence with its old cursors, which is wrong for a ranked feed (old cursors belong to an old session). Pull to refresh trims the cache to one page with a `null` cursor and fetches that again. For the same reason the automatic refetches on focus, reconnect and mount are switched off for this query.
- **Never insert above the user's position.** While the user is scrolled down, poll `/feed/home/new` occasionally (or receive a push hint) and show a "new posts" pill. Tapping it scrolls to the top and refreshes. FlashList v2's `maintainVisibleContentPosition` keeps the viewport stable if anything above does change size.

### Optimistic actions: likes, follows, saves

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> pending: tap writes override and starts debounce
  pending --> pending: another tap flips desired state and restarts debounce
  pending --> sending: debounce fires with the final desired state
  sending --> idle: success ingests server entity and clears override
  sending --> pending: tap while sending queues the new desired state
  sending --> pending: timeout, offline or 5xx keeps the override and retries
  sending --> idle: a definite rejection restores server state and shows a message
```

- **Override first, network later.** The tap sets `postOverrides[id]` to the desired `likedByMe` and adjusted count. Every screen updates in the same frame.
- **Coalesce taps.** Rapid like, unlike, like is one network call with the final desired state after about 400 ms. A tap during an in-flight request queues one more call with the newest desired state.
- **Idempotent desired-state calls** (PUT or DELETE) with an idempotency key per call. Duplicates and replays cannot flip the result.
- **Settle.** On success, ingest the server's post (newer `version`) and remove the override. On a definite rejection (4xx), remove the override (falling back to the last server state) and show a short message. On a timeout, a 5xx or no network the server may already have it, so keep the override and send the same desired state again with backoff, from a small persisted queue if it must survive a restart.
- **The double-tap heart animation** runs on the UI thread with Gesture Handler and Reanimated; the gesture calls back into JS only to record the like.

> [!TIP]
> TanStack Query v5 can serialise mutations that share a `scope` id, so like mutations for the same post run one after another. Combined with desired-state requests, that gives correct results even without a custom queue. Coalescing still saves requests.

### Cold start: never an empty feed

- **Persist the first page.** The query cache for the home feed is persisted (TanStack Query persistence to MMKV) with a `buster` version and a maximum age of about a day. Only the first page and its entities are kept, so the persisted blob stays around 60 KB.
- **Render it immediately** with real images from the disk cache, then fetch a fresh first page. If the user has not scrolled when it arrives, swap it in (with a short fade); if they have, show the "new posts" pill instead of moving content.
- **Start the request early.** The first page request starts when the JS bundle loads, before the navigator mounts the screen: call `queryClient.prefetchInfiniteQuery` in the app entry. A further step on large apps is to start the request in native code at process start and hand the response to JavaScript, so the network overlaps with Hermes and React start-up.
- **Defer everything else.** Analytics SDKs, the composer, the notifications badge and non-visible tabs load after the first frame.

### Impressions and dwell time

- A second viewability pair with a stricter threshold (for example 50 percent visible for at least 1 s) records an impression per item per feed session; a set of reported IDs de-duplicates.
- Dwell time is measured from "became viewable" to "stopped being viewable" and reported with the impression.
- Events go to a queue persisted in MMKV (append-only array per batch) and flush every 30 s, at 50 events, and when `AppState` goes to background. Each event has a UUID so the server de-duplicates retries.
- The tracker does almost nothing on the JS thread during scroll: it updates a map and returns. Serialisation and network happen on flush.

### Creating a post

1. The composer picks photos; a native module resizes and compresses them on a background queue.
2. The post goes into a small outbox (SQLite or MMKV) with a `localId`, and an optimistic "pending post" item appears at the top of the user's own feed and profile, with a progress bar.
3. Each image goes through a native background upload to a presigned URL, so the upload survives suspension.
4. When all media IDs are known, the outbox calls `POST /posts` with `localId` as the idempotency key. The server's post replaces the pending item through ingest.
5. On permanent failure, the pending item shows "Couldn't post. Retry or discard."

### Where each piece runs

| Work | Where | Why |
| --- | --- | --- |
| Cell rendering, item logic, actions | JS thread, mounted by Fabric | Product UI, OTA-able |
| Normalising a 50 KB page | JS thread, a few ms | Cheap; runs outside scroll-critical callbacks |
| Image download, decode, downsample, cache | Native (expo-image) | Pixels |
| Video decode and playback | Native (expo-video) | Hardware decoders |
| Double-tap heart, carousel swipes | UI thread (Gesture Handler, Reanimated) | Must not wait for JS |
| Viewability calculation | FlashList on the JS thread, throttled | Keep callbacks tiny |
| Photo compression for posting | Native module on a background queue | Pixels |
| Uploads | Native background transfer | Survives suspension |

### Server-driven items and experiments

- Item types come from the server, each with a version (`suggested_users@2`). The client maps known types to cells and skips unknown ones, logging a counter so you know when old clients are missing content.
- Layout tweaks and copy changes ship over the air; new item types that need only JavaScript can too, behind a flag evaluated per runtime version.
- A full server-driven UI (layouts described in JSON) is possible but costs typing, testing and performance; for a feed, typed cells with server-chosen types and parameters are the usual balance.

### Ads and native SDKs

Sponsored posts often come from an ad SDK that renders native views and measures viewability itself. Wrap the SDK's native ad view as a Fabric native component (or use a maintained library), give it a fixed height from the ad payload, and keep it in its own item type so it is never recycled into a post cell. Note that the ad SDK is native code that needs New Architecture support and a binary release for each SDK update.

### Offline and poor networks

- Offline: the persisted page renders with a banner; images from the disk cache show; actions queue as desired state and flush on reconnect; pagination shows "You're offline" at the end instead of an endless spinner.
- Slow networks: lower image bucket on slow connection types, no video preload, request timeouts with retry for the next page, skeleton cells with the right height.
- Captive portals: NetInfo says connected but requests fail; the retry button and timeouts handle it.

### Failure modes and edge cases

| Failure | What happens | Mitigation |
| --- | --- | --- |
| Late page overwrites a fresh like | Stale count after a mutation | Entity `version`; ingest keeps the newer; overrides win while pending |
| Recycled cell shows previous item's state | Wrong carousel page or expanded caption | `useRecyclingState` keyed by item ID, or store keyed by ID |
| Recycled cell flashes the previous image | Visual glitch | `recyclingKey` on expo-image |
| Too many video players | Decoder errors, memory kills on Android | Players only for near items, one active |
| Feed refetch with old cursors | Duplicates, skipped posts | Refresh trims to a new session; de-dupe by ID |
| Unknown item type from a newer server | Crash or blank row | Schema fallback to `unknown`, filtered before render |
| Fast fling shows blank areas | Looks broken | Tune `drawDistance`, keep cells cheap, known heights |
| Memory climbs over a long session | Android low-memory kill | Bounded image memory cache, decode at display size, cap pages kept in memory, release players |
| Impressions lost on kill | Ranking and ads under-count | Persist the queue, flush on background, at-least-once with event IDs |
| Like fails offline | User thinks it worked | Keep override with a pending marker, flush on reconnect, show a message on permanent failure |
| OTA rollback after a persisted cache shape change | Old JS reads new shape | `buster` in persistence options; schema validation on restore |
| Image CDN outage | Blank posts | Placeholder hashes still render; retry with backoff; alert on image error rate |

### Performance

- **Budgets:** cold start, first image, video start, frames dropped during a scripted scroll, memory after 10 minutes, all on the reference Android.
- **Rendering:** typed cells, entity selectors returning primitives or stable objects, React Compiler 1.0 or explicit memoisation, no list-wide re-render on a like.
- **Lists:** FlashList v2, known heights, tuned draw distance, `useRecyclingState`, `recyclingKey`.
- **Media:** bucketed sizes, placeholders, prefetch window, bounded players.
- **JS thread:** viewability and analytics callbacks are tiny; normalisation runs when pages arrive, not during scroll frames; transitions for non-urgent updates.
- **Tools:** React Native DevTools Performance panel with the frames track (0.89), the React Profiler for re-renders, Android Studio and Xcode memory tools, Perfetto for system traces.

### Security and privacy

- Private accounts: media URLs are signed and short-lived; the client never caches private media in a shared location.
- Deep links to posts validate IDs and permissions server-side; the client handles "not available".
- Blocked and muted users are filtered server-side; the client also removes them immediately after a block action by ingesting a tombstone.
- Tokens in secure storage; analytics events contain IDs, not content.
- Content safety: sensitive media flagged by the server render blurred with a tap-to-reveal, implemented in the cell, not in the image pipeline.

### Testing

| Layer | What | How |
| --- | --- | --- |
| Domain | Version merge, override merge, de-duplication, height calculation | Jest, table-driven |
| Data | Ingest on query add and update, refresh trimming, like coalescing and rollback | Jest with a QueryClient and MSW or a fake API |
| Cells | Each item type renders; unknown type is skipped; recycling resets state | React Native Testing Library, rerendering the same cell with a different item |
| Playback | Active selection from viewability input, pause on blur | Jest on the store logic |
| Performance | Scripted scroll of 200 posts with frame and memory capture | Maestro flow on a real low-end Android in CI, compared with a baseline |
| End to end | Cold start shows cached feed offline; like survives a restart | Maestro |
| Visual | Cells in light and dark, large text | Screenshot tests of components |

### Observability

- Feed TTI (cold and warm), split by cached versus network first paint.
- Slow and frozen frames on the feed screen; blank area time during scroll if the list library exposes it, or a proxy based on image placeholders shown.
- Image load time p75 and error rate by bucket and CDN region; video start time and stall rate.
- Like and follow failure rate; overrides older than one minute.
- Impression delivery lag and duplicates rejected by the server.
- Memory warnings and low-memory terminations on Android; crash-free sessions by binary and update ID.

### Rollout

- New cell designs and item types behind flags, rolled out with OTA updates to a percentage, watching scroll performance and engagement for that update ID.
- Native changes (ad SDK upgrades, a new upload module) in phased store releases, dark until adoption allows.
- Experiments assigned server-side and carried in the feed response, so the client does not need a second round trip to know which variant to render.
- Kill switches: video autoplay, prefetch depth, a specific item type, the "new posts" poll.

### Trade-offs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Consistency across screens | TanStack Query plus entity store | Updating every query, Redux for everything | One entity per ID without moving fetching out of the server cache |
| Pagination | Session-scoped opaque cursor | Offset, time-based | Ranked feeds change between requests |
| Refresh | New session, trimmed cache | Full infinite refetch | Old cursors belong to an old session |
| List | FlashList v2 | FlatList, ScrollView | Recycling and anchoring for long heterogeneous lists |
| Video | Players only near, one active | A player per cell | Decoders and memory on low-end Android |
| Likes | Desired-state PUT and DELETE, coalesced | Toggle endpoint | Replays and reordering are safe |
| Cold start | Persisted first page plus early fetch | Spinner until network | Perceived speed |
| Offline depth | Last page plus queued actions | Full offline database | Cost versus value for a read-mostly product |

### What a senior answer adds

- The recycling-state trap and how to avoid it without throwing away recycling.
- Memory and decoder budgets with numbers, not just "use FlashList".
- Version-aware ingestion so late responses never undo a user's action.
- Refresh semantics of infinite queries against a ranked, session-based API.
- OTA-aware persistence (`buster`, schema validation) and per-update dashboards for scroll performance.
- What would change with GraphQL (Relay or Apollo normalised cache, fragments per cell).

## Code examples

### Types and runtime validation with a fallback for unknown items

```typescript
// @feed/domain/schema.ts
import { z } from 'zod';

const media = z.object({
  id: z.string(),
  kind: z.enum(['image', 'video']),
  url: z.url(),
  posterUrl: z.url().optional(),
  width: z.number().positive(),
  height: z.number().positive(),
  blurhash: z.string().optional(),
  durationMs: z.number().optional(),
});

export const postSchema = z.object({
  id: z.string(),
  authorId: z.string(),
  caption: z.string().default(''),
  media: z.array(media),
  likeCount: z.number(),
  likedByMe: z.boolean(),
  commentCount: z.number(),
  createdAt: z.string(),
  version: z.number(),
});

export const userSchema = z.object({
  id: z.string(),
  handle: z.string(),
  avatar: z.object({ url: z.url(), blurhash: z.string().optional() }),
  isFollowing: z.boolean(),
  version: z.number(),
});

const knownItem = z.discriminatedUnion('type', [
  z.object({ type: z.literal('post'), id: z.string() }),
  z.object({ type: z.literal('suggested_users'), id: z.string(), userIds: z.array(z.string()) }),
  z.object({ type: z.literal('ad'), id: z.string(), height: z.number(), adPayload: z.record(z.string(), z.unknown()) }),
]);

// A newer server may send item types this bundle does not know: keep them as 'unknown'.
const feedItem = z.union([knownItem, z.object({ type: z.string(), id: z.string() }).transform((i) => ({ ...i, type: 'unknown' as const }))]);

// One malformed post must not fail the whole page: drop it, and its cell renders nothing.
const validEntries = <T extends z.ZodType>(schema: T) =>
  z.record(z.string(), z.unknown()).transform((raw) => {
    const valid: Record<string, z.output<T>> = {};
    for (const [id, value] of Object.entries(raw)) {
      const parsed = schema.safeParse(value);
      if (parsed.success) valid[id] = parsed.data;
    }
    return valid;
  });

export const feedPageSchema = z.object({
  sessionId: z.string(),
  items: z.array(feedItem),
  posts: validEntries(postSchema),
  users: validEntries(userSchema),
  nextCursor: z.string().nullable(),
});

export type Post = z.infer<typeof postSchema>;
export type User = z.infer<typeof userSchema>;
export type FeedPage = z.infer<typeof feedPageSchema>;
export type FeedItem = FeedPage['items'][number];
```

### The entity store with versions and optimistic overrides

```typescript
// @feed/data/entities.ts
import { create } from 'zustand';
import type { Post, User } from '@feed/domain';

type PostOverride = { likedByMe: boolean; likeCount: number; pendingSince: number };

type EntityState = {
  posts: Record<string, Post>;
  users: Record<string, User>;
  postOverrides: Record<string, PostOverride>;
  ingest(posts: Record<string, Post>, users: Record<string, User>): void;
  setPostOverride(id: string, override: PostOverride | null): void;
};

// Keep the newer copy: a slow page must never undo a fresh mutation response.
function mergeByVersion<T extends { version: number }>(current: Record<string, T>, incoming: Record<string, T>) {
  let changed = false;
  const next = { ...current };
  for (const [id, entity] of Object.entries(incoming)) {
    const existing = current[id];
    if (!existing || entity.version > existing.version) {
      next[id] = entity;
      changed = true;
    }
  }
  return changed ? next : current; // same reference when nothing changed: no re-render
}

export const useEntities = create<EntityState>()((set) => ({
  posts: {},
  users: {},
  postOverrides: {},
  ingest: (posts, users) =>
    set((s) => ({ posts: mergeByVersion(s.posts, posts), users: mergeByVersion(s.users, users) })),
  setPostOverride: (id, override) =>
    set((s) => {
      const next = { ...s.postOverrides };
      if (override) next[id] = override;
      else delete next[id];
      return { postOverrides: next };
    }),
}));

/** What a cell renders: the entity with any pending override applied. */
export function usePostView(id: string) {
  // Two narrow selectors, each returning a stored reference, so unrelated changes do not re-render.
  const post = useEntities((s) => s.posts[id]);
  const override = useEntities((s) => s.postOverrides[id]);
  if (!post) return undefined;
  return override ? { ...post, likedByMe: override.likedByMe, likeCount: override.likeCount } : post;
}
```

> [!NOTE]
> `usePostView` returns a new object when an override exists. That is fine because the cell that calls it re-renders anyway when either input changes. What you must avoid is a Zustand selector that *creates* a new object, because the store compares selector results by reference and would see a change on every store update.

### Ingesting every query's pages into the entity store

```typescript
// @feed/data/ingest.ts
import type { QueryClient } from '@tanstack/react-query';
import type { InfiniteData } from '@tanstack/react-query';
import type { FeedPage } from '@feed/domain';
import { useEntities } from './entities';

/**
 * Subscribe once at startup. Covers fetched pages and pages restored from persistence,
 * so the entity store is filled even when no network request ran.
 */
export function startIngest(queryClient: QueryClient) {
  return queryClient.getQueryCache().subscribe((event) => {
    // Only events that bring data; 'updated' also fires when a fetch starts, pauses or fails.
    const bringsData =
      event.type === 'added' ||
      (event.type === 'updated' && (event.action.type === 'success' || event.action.type === 'setState'));
    if (!bringsData) return;
    const key = event.query.queryKey;
    if (key[0] !== 'feed' && key[0] !== 'profile-posts') return;
    const data = event.query.state.data as InfiniteData<FeedPage> | undefined;
    if (!data) return;
    const { ingest } = useEntities.getState();
    for (const page of data.pages) ingest(page.posts, page.users); // versions make this idempotent
  });
}
```

### The feed query with session-aware refresh

```typescript
// @feed/data/useFeed.ts
import { useMemo, useState } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { feedPageSchema, type FeedPage } from '@feed/domain';
import { api } from '@core/api';

export const feedKey = ['feed', 'home'] as const;

export async function fetchFeedPage(cursor: string | null, signal: AbortSignal): Promise<FeedPage> {
  const path = cursor ? `/v1/feed/home?limit=20&cursor=${encodeURIComponent(cursor)}` : '/v1/feed/home?limit=20';
  return api.request(path, feedPageSchema, { signal });
}

export const feedQueryOptions = {
  queryKey: feedKey,
  queryFn: ({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) => fetchFeedPage(pageParam, signal),
  initialPageParam: null as string | null,
  getNextPageParam: (last: FeedPage) => last.nextCursor ?? undefined,
  staleTime: 60_000,
  // An automatic refetch would re-request every loaded page with cursors of the old session.
  refetchOnMount: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
};

export function useFeed() {
  const queryClient = useQueryClient();
  const query = useInfiniteQuery(feedQueryOptions);
  const [isRefreshing, setIsRefreshing] = useState(false); // the spinner is only for the user's own pull

  // Flatten and de-duplicate: a ranked server can repeat an item at a page boundary.
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: FeedPage['items'] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (item.type === 'unknown' || seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
      }
    }
    return out;
  }, [query.data]);

  /**
   * Pull to refresh. A plain refetch() would re-request every loaded page with cursors from
   * the old ranking session. Drop the pages and fetch a fresh first page instead.
   */
  const refresh = async () => {
    setIsRefreshing(true);
    try {
      await queryClient.cancelQueries({ queryKey: feedKey });
      queryClient.setQueryData<InfiniteData<FeedPage, string | null>>(feedKey, (data) =>
        data ? { pages: data.pages.slice(0, 1), pageParams: [null] } : data,
      );
      await queryClient.refetchQueries({ queryKey: feedKey, exact: true });
    } finally {
      setIsRefreshing(false);
    }
  };

  return {
    items,
    loadMore: () => {
      // cancelRefetch: false covers a second call before the next render.
      if (query.hasNextPage && !query.isFetching) void query.fetchNextPage({ cancelRefetch: false });
    },
    refresh,
    isRefreshing,
    isLoading: query.isPending,
    isError: query.isError && !query.data, // a failed refresh keeps showing the old posts
  };
}
```

> [!TIP]
> After trimming to one page, `refetchQueries` refetches just that page with a `null` cursor, which starts a new session. Persist only this first page by trimming in the persister's dehydrate step or by saving a separate snapshot, so the persisted blob stays small.

### Starting the first request before the screen mounts

```typescript
// app/entry.ts (imported by the root layout before navigation renders)
import { queryClient } from './providers';
import { feedQueryOptions } from '@feed/data';

// The network round trip overlaps with mounting the navigator and the first screen.
// If a persisted page exists, the screen renders it at once and this result replaces it.
// To raise the pill for a user who already scrolled, fetch into a separate key and swap on tap.
void queryClient.prefetchInfiniteQuery(feedQueryOptions);
```

### Coalesced, idempotent like actions

```typescript
// @feed/data/likes.ts
import { useEntities } from './entities';
import { api, ApiError } from '@core/api';
import { postSchema } from '@feed/domain';
import { uuidv4 } from '@core/ids';
import { showToast } from '@core/design-system';

type Lane = { desired: boolean; sending: boolean; failures: number; timer?: ReturnType<typeof setTimeout> };
const lanes = new Map<string, Lane>(); // mirror this in storage if a like must survive a process kill
const DEBOUNCE_MS = 400;

export function toggleLike(postId: string) {
  const { posts, postOverrides, setPostOverride } = useEntities.getState();
  const server = posts[postId];
  if (!server) return;
  const current = postOverrides[postId] ?? { likedByMe: server.likedByMe, likeCount: server.likeCount };
  const desired = !current.likedByMe;

  // 1. Optimistic: every screen showing this post updates in this frame.
  setPostOverride(postId, {
    likedByMe: desired,
    likeCount: Math.max(0, current.likeCount + (desired ? 1 : -1)),
    pendingSince: Date.now(),
  });

  // 2. Coalesce: rapid taps end in one request with the final desired state.
  const lane = lanes.get(postId) ?? { desired, sending: false, failures: 0 };
  lane.desired = desired;
  lanes.set(postId, lane);
  if (!lane.sending) schedule(postId, lane, DEBOUNCE_MS); // a running request picks up the change when it ends
}

function schedule(postId: string, lane: Lane, delay: number) {
  clearTimeout(lane.timer);
  lane.timer = setTimeout(() => void flush(postId, lane), delay);
}

function settle(postId: string) {
  lanes.delete(postId);
  useEntities.getState().setPostOverride(postId, null);
}

async function flush(postId: string, lane: Lane) {
  if (lane.sending) return; // one request per post at a time
  lane.sending = true;
  const sent = lane.desired;
  try {
    // Desired state, not a toggle: replays and reordering cannot flip the result.
    const updated = await api.request(
      `/v1/posts/${postId}/like`,
      postSchema.pick({ likeCount: true, likedByMe: true, version: true }),
      { method: sent ? 'PUT' : 'DELETE', idempotencyKey: uuidv4() },
    );
    lane.failures = 0;
    const { posts, ingest } = useEntities.getState();
    const existing = posts[postId];
    if (existing) ingest({ [postId]: { ...existing, ...updated } }, {});
    // Only clear the override if the user has not changed their mind meanwhile.
    if (lane.desired === sent) settle(postId);
    else schedule(postId, lane, 0);
  } catch (error) {
    if (lane.desired !== sent) {
      schedule(postId, lane, 0);
    } else if (error instanceof ApiError && !error.retryable) {
      settle(postId); // a definite no: back to the last server state
      showToast("Couldn't update like. Try again.");
    } else {
      // Timeout, offline or 5xx: the server may have it. Keep the heart and send the same state again.
      const cap = Math.min(60_000, 1_000 * 2 ** lane.failures++);
      schedule(postId, lane, cap / 2 + Math.random() * (cap / 2));
    }
  } finally {
    lane.sending = false;
  }
}
```

### The feed screen: typed cells, viewability, prefetch

```tsx
// @feed/ui/FeedScreen.tsx
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl } from 'react-native';
import { FlashList, type ListRenderItemInfo, type ViewToken } from '@shopify/flash-list';
import { useFeed } from '@feed/data';
import type { FeedItem } from '@feed/domain';
import { usePlayback, pickActiveVideo } from './playback';
import { impressions } from './impressions';
import { makePrefetcher, urlsForItem } from './prefetch';
import { PostCell } from './PostCell';
import { SuggestedUsersCell } from './SuggestedUsersCell';
import { AdCell } from './AdCell';
import { useEntities } from '@feed/data/entities';

function itemType(item: FeedItem): string {
  if (item.type !== 'post') return item.type;
  const post = useEntities.getState().posts[item.id];
  if (!post || post.media.length === 0) return 'post-text';
  if (post.media.length > 1) return 'post-carousel';
  return post.media[0].kind === 'video' ? 'post-video' : 'post-photo';
}

export function FeedScreen() {
  const { items, loadMore, refresh, isRefreshing } = useFeed();
  const setVisible = usePlayback((s) => s.setVisible);

  // The viewability callbacks below are created once, so they read the latest items through a ref.
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const [prefetchAhead] = useState(() =>
    makePrefetcher((index) => urlsForItem(itemsRef.current[index]), () => itemsRef.current.length),
  );

  const renderItem = useCallback(({ item }: ListRenderItemInfo<FeedItem>) => {
    switch (item.type) {
      case 'post':
        return <PostCell postId={item.id} />;
      case 'suggested_users':
        return <SuggestedUsersCell userIds={item.userIds} />;
      case 'ad':
        return <AdCell id={item.id} height={item.height} payload={item.adPayload} />;
      default:
        return null;
    }
  }, []);

  // Two viewability configs: a loose one for playback, a strict one for impressions.
  const [viewabilityPairs] = useState(() => [
    {
      viewabilityConfig: { itemVisiblePercentThreshold: 60 },
      onViewableItemsChanged: ({ viewableItems }: { viewableItems: ViewToken<FeedItem>[] }) => {
        const visible = viewableItems.map((v) => ({ id: v.item.id, index: v.index ?? 0 }));
        // Between two posts nothing passes 60 percent: pause, but keep the players that exist.
        if (visible.length === 0) return usePlayback.setState({ activeId: null });
        const lastIndex = visible[visible.length - 1].index;
        const next = itemsRef.current[lastIndex + 1]; // the neighbour gets its player early
        setVisible(pickActiveVideo(visible), [...visible.map((v) => v.id), ...(next ? [next.id] : [])]);
        prefetchAhead(lastIndex); // images for the next few posts beyond the draw distance
      },
    },
    {
      viewabilityConfig: { itemVisiblePercentThreshold: 50, minimumViewTime: 1_000 },
      onViewableItemsChanged: ({ changed }: { changed: ViewToken<FeedItem>[] }) => {
        for (const token of changed) impressions.onVisibilityChange(token.item.id, token.isViewable);
      },
    },
  ]);

  return (
    <FlashList
      data={items}
      renderItem={renderItem}
      keyExtractor={(item) => item.id}
      getItemType={itemType}
      onEndReached={loadMore}
      onEndReachedThreshold={1}
      drawDistance={800}
      viewabilityConfigCallbackPairs={viewabilityPairs}
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={() => {
            prefetchAhead.reset();
            impressions.resetSession();
            void refresh();
          }}
        />
      }
    />
  );
}
```

### A post cell that is safe to recycle

```tsx
// @feed/ui/PostCell.tsx
import { memo, useMemo } from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { useRecyclingState } from '@shopify/flash-list';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import Animated, { useSharedValue, useAnimatedStyle, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { usePostView, useEntities } from '@feed/data/entities';
import { toggleLike } from '@feed/data/likes';
import { imageUrl } from '@core/media';
import { HeartIcon } from '@core/design-system';
import { VideoMedia } from './VideoMedia';

export const PostCell = memo(function PostCell({ postId }: { postId: string }) {
  const post = usePostView(postId);
  const { width } = useWindowDimensions();
  // Resets whenever postId changes, so a recycled cell never shows the previous post's state.
  const [captionExpanded, setCaptionExpanded] = useRecyclingState(false, [postId]);
  const heart = useSharedValue(0);
  const heartStyle = useAnimatedStyle(() => ({ opacity: heart.value, transform: [{ scale: 0.6 + heart.value * 0.4 }] }));

  // The gesture and the heart animation run on the UI thread; only the like call hops to JS.
  const doubleTap = useMemo(() => {
    const likeIfNeeded = () => {
      // Read the latest state at call time, including a pending optimistic override.
      const s = useEntities.getState();
      const liked = s.postOverrides[postId]?.likedByMe ?? s.posts[postId]?.likedByMe;
      if (!liked) toggleLike(postId);
    };
    return Gesture.Tap()
      .numberOfTaps(2)
      .onEnd(() => {
        heart.value = withSequence(withSpring(1), withTiming(0, { duration: 400 }));
        scheduleOnRN(likeIfNeeded);
      });
  }, [postId, heart]);

  // Every hook is above this line: an early return must never skip a hook.
  if (!post) return null;
  const media = post.media[0];
  const aspect = media ? Math.min(Math.max(media.width / media.height, 0.8), 1.91) : 1;

  return (
    <View>
      {media && (
        <GestureDetector gesture={doubleTap}>
          <View style={{ width, height: width / aspect }}>
            {media.kind === 'video' ? (
              <VideoMedia postId={postId} media={media} />
            ) : (
              <Image
                style={StyleSheet.absoluteFill}
                source={{ uri: imageUrl(media.url, width) }}
                placeholder={media.blurhash ? { blurhash: media.blurhash } : undefined}
                contentFit="cover"
                transition={150}
                cachePolicy="memory-disk"
                recyclingKey={media.id} // clears the old bitmap when the cell is reused
                accessibilityLabel={post.caption || 'Photo'}
              />
            )}
            <Animated.View pointerEvents="none" style={[styles.heart, heartStyle]}>
              <HeartIcon size={96} color="white" />
            </Animated.View>
          </View>
        </GestureDetector>
      )}
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={post.likedByMe ? 'Unlike' : 'Like'}
          onPress={() => toggleLike(postId)}
        >
          <Text>{post.likedByMe ? 'Liked' : 'Like'} {post.likeCount}</Text>
        </Pressable>
        <Text>{post.commentCount} comments</Text>
      </View>
      <Pressable onPress={() => setCaptionExpanded(true)}>
        <Text numberOfLines={captionExpanded ? undefined : 2}>{post.caption}</Text>
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  heart: { position: 'absolute', alignSelf: 'center', top: '35%' },
  actions: { flexDirection: 'row', gap: 16, padding: 12 },
});
```

> [!TIP]
> In Reanimated 4 the threading helpers live in `react-native-worklets`; `scheduleOnRN` replaces the older `runOnJS` for calling back into the React Native (JS) runtime from a worklet. Check the exact names against the versions in your project before an interview, because these helpers were renamed recently.

### Bounded video playback

```tsx
// @feed/ui/playback.ts
import { create } from 'zustand';
import { useEntities } from '@feed/data/entities';

type Playback = {
  activeId: string | null;
  nearIds: Set<string>;
  setVisible(activeId: string | null, nearIds: string[]): void;
};

export const usePlayback = create<Playback>()((set) => ({
  activeId: null,
  nearIds: new Set(),
  setVisible: (activeId, nearIds) => set({ activeId, nearIds: new Set(nearIds) }),
}));

/** The first sufficiently visible video wins; everything else shows a poster. */
export function pickActiveVideo(visible: { id: string }[]): string | null {
  const posts = useEntities.getState().posts;
  return visible.find((v) => posts[v.id]?.media[0]?.kind === 'video')?.id ?? null;
}
```

```tsx
// @feed/ui/VideoMedia.tsx
import { useEffect, useState } from 'react';
import { AppState, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useIsFocused } from '@react-navigation/native';
import type { Post } from '@feed/domain';
import { usePlayback } from './playback';

type Media = Post['media'][number];

export function VideoMedia({ postId, media }: { postId: string; media: Media }) {
  // Boolean selectors: only cells whose answer changes re-render.
  const isNear = usePlayback((s) => s.nearIds.has(postId));
  const isActive = usePlayback((s) => s.activeId === postId);
  const focused = useIsFocused();

  if (!isNear) {
    // Far away: no player, no decoder, just the poster.
    return <Image style={StyleSheet.absoluteFill} source={{ uri: media.posterUrl }} recyclingKey={media.id} contentFit="cover" />;
  }
  // key: a recycled cell with another video starts from a clean player and poster.
  return <LivePlayer key={media.id} uri={media.url} posterUri={media.posterUrl} playing={isActive && focused} />;
}

function LivePlayer({ uri, posterUri, playing }: { uri: string; posterUri?: string; playing: boolean }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = true;
    p.muted = true; // autoplay is always muted; a tap unmutes
  });

  const [firstFrame, setFirstFrame] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState !== 'background');

  // State, not a direct pause(): the video must also start again when the app comes back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setAppActive(state === 'active'));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (playing && appActive) player.play();
    else player.pause();
  }, [playing, appActive, player]);

  // useVideoPlayer releases the native player when this component unmounts (no longer near).
  return (
    <>
      <VideoView
        style={StyleSheet.absoluteFill}
        player={player}
        contentFit="cover"
        nativeControls={false}
        onFirstFrameRender={() => setFirstFrame(true)}
      />
      {!firstFrame && <Image style={StyleSheet.absoluteFill} source={{ uri: posterUri }} contentFit="cover" />}
    </>
  );
}
```

### Image URLs with width buckets and prefetching

```typescript
// @core/media/imageUrl.ts
import { PixelRatio } from 'react-native';

const BUCKETS = [320, 480, 720, 1080, 1440];

/** Round the slot's pixel width up to a bucket so devices share CDN cache entries. */
export function imageUrl(baseUrl: string, slotWidthDp: number, dataSaver = false): string {
  const px = PixelRatio.getPixelSizeForLayoutSize(slotWidthDp);
  let index = BUCKETS.findIndex((b) => b >= px);
  if (index === -1) index = BUCKETS.length - 1;
  if (dataSaver && index > 0) index -= 1;
  const separator = baseUrl.includes('?') ? '&' : '?'; // signed URLs already carry a query
  return `${baseUrl}${separator}w=${BUCKETS[index]}&fmt=webp`;
}

// @feed/ui/prefetch.ts
import { Dimensions } from 'react-native';
import { Image } from 'expo-image';
import { useEntities } from '@feed/data/entities';
import type { FeedItem } from '@feed/domain';
import { imageUrl } from '@core/media';

/** The first image (or video poster) of a post, at the size the cell will request. */
export function urlsForItem(item: FeedItem | undefined): string[] {
  if (!item || item.type !== 'post') return [];
  const media = useEntities.getState().posts[item.id]?.media[0];
  if (!media) return [];
  const width = Dimensions.get('window').width;
  const source = media.kind === 'video' ? media.posterUrl : media.url;
  return source ? [imageUrl(source, width)] : [];
}

export function makePrefetcher(getUrlsAt: (index: number) => string[], getCount: () => number) {
  let lastPrefetched = -1;
  const prefetch = (lastVisibleIndex: number, ahead = 5) => {
    const from = Math.max(lastVisibleIndex + 1, lastPrefetched + 1);
    const to = Math.min(lastVisibleIndex + ahead, getCount() - 1); // never past the loaded pages
    const urls: string[] = [];
    for (let i = from; i <= to; i++) urls.push(...getUrlsAt(i));
    if (urls.length) void Image.prefetch(urls); // small window: never hundreds of requests
    lastPrefetched = Math.max(lastPrefetched, to);
  };
  prefetch.reset = () => {
    lastPrefetched = -1;
  };
  return prefetch;
}
```

### Impression tracker with batching and persistence

```typescript
// @feed/ui/impressions.ts
import { AppState } from 'react-native';
import { createMMKV } from 'react-native-mmkv';
import { uuidv4 } from '@core/ids';
import { api } from '@core/api';

// sessionId and position from the contract are left out here to keep the sample short.
type ImpressionEvent = { id: string; type: 'impression'; itemId: string; visibleMs: number; ts: number };

const storage = createMMKV({ id: 'impressions' });
const visibleSince = new Map<string, number>();
const reported = new Set<string>(); // per feed session
let queue: ImpressionEvent[] = JSON.parse(storage.getString('queue') ?? '[]');
let flushing = false;

function persist() {
  storage.set('queue', JSON.stringify(queue));
}

export const impressions = {
  /** Called from the viewability callback: must be tiny, it runs during scroll. */
  onVisibilityChange(itemId: string, isViewable: boolean) {
    if (isViewable) {
      visibleSince.set(itemId, Date.now());
      return;
    }
    const since = visibleSince.get(itemId);
    visibleSince.delete(itemId);
    if (since === undefined || reported.has(itemId)) return;
    reported.add(itemId);
    queue.push({ id: uuidv4(), type: 'impression', itemId, visibleMs: Date.now() - since, ts: since });
    if (queue.length >= 50) void impressions.flush();
  },

  /** The app leaves the foreground: close open items, or the time in the background counts as dwell time. */
  onBackground() {
    for (const itemId of [...visibleSince.keys()]) impressions.onVisibilityChange(itemId, false);
    persist(); // the process may be killed before the request ends
    void impressions.flush();
  },

  resetSession() {
    reported.clear();
  },

  async flush() {
    if (flushing || queue.length === 0) return;
    flushing = true;
    const batch = queue.slice(0, 200);
    try {
      persist(); // at-least-once: the batch stays stored until the server accepts it
      await api.rawPost('/v1/events/batch', { events: batch }); // server de-duplicates by event id
      queue = queue.slice(batch.length);
      persist();
    } catch {
      // keep the events; the next flush retries
    } finally {
      flushing = false;
    }
  },
};

setInterval(() => void impressions.flush(), 30_000);
AppState.addEventListener('change', (state) => {
  if (state === 'background') impressions.onBackground();
});
```

## Pitfalls and interview traps

> [!TRAP]
> **Local state in recycled cells.** `useState(false)` for "expanded" in a FlashList cell keeps its value when the cell is reused for a different post. Use `useRecyclingState(initial, [item.id])` or a store keyed by ID. Forcing a remount with `key={item.id}` hides the bug by throwing away recycling.

> [!TRAP]
> **`refetch()` on an infinite query for pull to refresh.** TanStack Query refetches each loaded page in order with its stored page params. Against a ranked, session-based API that mixes old cursors with a new ranking. Trim to one page and fetch a new session.

> [!TRAP]
> **A toggle endpoint for likes.** `POST /toggle-like` replayed after a timeout unlikes the post. Send the desired state with PUT and DELETE, idempotently.

> [!TRAP]
> **One video player per cell.** Twenty cells mean twenty players, decoders and buffers. Low-end Android phones run out of hardware decoders and the app gets killed. Create players only for near items and play one.

> [!TRAP]
> **Requesting original images.** A 4000 px original in a 390 pt slot wastes bandwidth and, without downsampling, memory. Request bucketed widths from an image CDN and use a library that decodes at display size.

> [!TRAP]
> **Copying entities into each screen's query data and updating them separately.** A like in the feed does not show on the profile until a refetch. Keep one entity per ID and let cells read it.

> [!WARNING]
> Persisting the whole infinite query (twenty pages of posts) makes every cold start parse hundreds of kilobytes on the JS thread before the first frame. Persist the first page only.

> [!SENIOR]
> Talk about the two different "fast" metrics: time to first post (dominated by start-up and cache) and scroll smoothness (dominated by cell cost and media). They are owned by different code and often different people, so they get separate budgets and dashboards.

## Interview questions

### Q1. How do you paginate a ranked feed, and why not offsets?

With opaque cursors scoped to a feed session. The first request creates a session on the server that remembers what it served and in which order; each response returns the next cursor. Offsets break on ranked feeds because ranking changes between requests: new posts arrive, scores update, so page two by offset repeats some posts and skips others. Even with cursors I de-duplicate by item ID on the client, because a boundary can still repeat. Pull to refresh starts a new session rather than refetching old cursors.

### Q2. How do you make a like on one screen show on every other screen?

I keep each post once, in a normalised entity store keyed by ID, and every cell on every screen reads the post by ID. TanStack Query still does the fetching, paging and freshness for each list, and an ingest step subscribes to the query cache and writes the posts and users from every response into the entity store, keeping the higher version. A like writes an optimistic override for that ID, which every screen sees in the same frame. With a GraphQL backend I would let Relay or Apollo's normalised cache do this instead of writing my own layer.

### Q3. Walk me through what happens when the user taps like three times quickly.

Each tap flips the desired state in an override for that post, so the heart and count change instantly on every screen. The taps also reset a 400 ms debounce, so after the third tap one request goes out with the final desired state: liked. It is a PUT, not a toggle, with an idempotency key, so a retry cannot unlike. If a tap arrives while a request is in flight, one more request is queued with the newest desired state. When the response arrives with a newer version, I ingest it and clear the override only if the user has not changed their mind since. If the server rejects it, I clear the override, which falls back to the last server state, and show a short message. On a timeout or without network I keep the heart and send the same desired state again.

### Q4. What goes wrong with local state inside FlashList cells, and how do you fix it?

FlashList recycles cells: when a cell scrolls off, the same component instance is given the props of a new item. `useState` inside it keeps its value, so a caption expanded on post A shows expanded on post D, or a carousel opens on page three. The fix is `useRecyclingState(initial, [postId])`, which resets when the ID changes, or keeping UI state in a store keyed by ID. Images need the same care: expo-image's `recyclingKey` clears the previous bitmap when the cell is reused. Adding `key={item.id}` also "fixes" it but forces a remount per item and throws away the performance benefit.

### Q5. How do you keep scrolling smooth on a low-end Android phone?

The list is FlashList v2 with item types per cell shape, so recycled cells reuse their subtree. Heights are known from media aspect ratios, so nothing shifts when images arrive. Cells are cheap: they read one entity by ID with narrow selectors, avoid heavy computation in render, and nothing animates when idle. Images are bucketed to the slot size, decoded at display size by expo-image and prefetched a few posts ahead. Video players exist only for nearby items and only one plays. Gestures and the like animation run on the UI thread. The viewability and analytics callbacks are tiny. Then I verify with a scripted scroll on the reference phone, watching the frames track and memory.

### Q6. How do you handle video autoplay without killing memory and battery?

A playback store tracks the most visible video above a 60 percent threshold and the set of visible items. Cells far from the viewport render a poster image and no player; cells near it create an expo-video player; only the active one plays, muted. When a cell leaves the near set, its player component unmounts and the native player is released. Everything pauses on navigation blur and when the app leaves the foreground. Preloading is limited to the next video's first seconds, disabled on cellular with data saver, and autoplay is off when the OS asks for reduced motion. That bounds decoders to two or three, which matters most on low-end Android.

### Q7. How would you make the app show the feed instantly on cold start?

Persist the first page of the home feed query and its entities to MMKV through TanStack Query's persister, with a `buster` version and a maximum age. On launch it is restored before the screen renders, so the first frame shows real posts, and images come from expo-image's disk cache. At the same time I start the network request from the app entry with `prefetchInfiniteQuery`, before the navigator mounts. When fresh data arrives, I swap it in if the user has not scrolled, otherwise I show a "new posts" pill. Everything not needed for the first screen, analytics SDKs and other tabs, is deferred until after the first frame. On a very large app I would start the request in native code at process start.

### Q8. Why not use `refetch()` for pull to refresh?

Because an infinite query refetch in TanStack Query re-requests every loaded page in sequence with the page params it stored. For a ranked feed those cursors belong to the old session, so the user would get a mix of old pages and new ranking, with duplicates and gaps. For a feed, refresh means "start a new session": cancel in-flight requests, trim the cached data to nothing or one page with a null param, and fetch the first page again. For a chronological list with stable cursors, a normal refetch is fine.

### Q9. How do you size and load images?

The slot width in dp times the pixel ratio gives the pixel width, which I round up to a bucket such as 720 or 1080 and request from an image CDN in WebP or AVIF. Buckets keep the CDN hit rate high. The API gives each image its dimensions and a BlurHash or ThumbHash, so the cell has the right height and an instant placeholder. expo-image decodes at display size, caches in memory and on disk, cross-fades the placeholder and uses `recyclingKey` for recycled cells. I prefetch a few posts ahead as the user scrolls. On slow or metered connections I drop one bucket.

### Q10. What runs on the JS thread in this design, and what doesn't?

On the JS thread: rendering cells, entity selectors, the like logic, pagination, normalising pages and the viewability bookkeeping. Each of these is small per frame. Off the JS thread: image download, decode and caching in expo-image; video decoding and playback in expo-video; gestures and the double-tap animation on the UI thread through Gesture Handler and Reanimated; photo compression and uploads in native modules. Layout is computed by Fabric in C++. The rule is that nothing pixel- or codec-heavy touches JavaScript, and nothing JavaScript does during scroll is more than a few milliseconds.

### Q11. How do you track impressions accurately?

With a dedicated viewability config: for example at least 50 percent visible for at least one second, separate from the playback config. When an item stops being viewable, the tracker computes dwell time and, if this item has not been reported in this feed session, appends an event with a UUID to a queue persisted in MMKV. The callback only touches a map and an array, so it does not cost scroll frames. The queue flushes every 30 seconds, at 50 events, and when the app goes to the background. Delivery is at least once and the server de-duplicates by event ID. The session reset clears the reported set on pull to refresh.

### Q12. What is wrong with this cell?

```tsx
function PostCell({ post }: { post: Post }) {
  const [liked, setLiked] = useState(post.likedByMe);
  const [page, setPage] = useState(0);
  return (
    <View key={post.id}>
      <Carousel media={post.media} page={page} onPageChange={setPage} />
      <Pressable onPress={() => { setLiked(!liked); api.toggleLike(post.id); }}>
        <Text>{liked ? 'Liked' : 'Like'}</Text>
      </Pressable>
    </View>
  );
}
```

Several things. `liked` is copied into local state, so other screens never see the like and a recycled cell carries the old value to a new post. `page` has the same recycling problem. The `key` on the inner `View` does not reset the component's own state, it only remounts that subtree, so it fixes nothing here. The toggle endpoint is not idempotent, the call is not awaited or error-handled, and there is no rollback or coalescing. The fix: receive `postId`, read the post through `usePostView(postId)`, call `toggleLike(postId)` which writes an override and sends a desired-state request, and keep the carousel page in `useRecyclingState(0, [postId])`.

### Q13. How would the design change if the backend were GraphQL?

The entity store would disappear in favour of the client's normalised cache. With Relay, each cell declares a fragment of the post it needs, the feed query composes those fragments, the cache normalises by ID, and a like mutation returns the updated fields so every fragment showing that post updates. Pagination uses connections with cursors, and refresh starts a new connection. Apollo offers the same with type policies and field merge functions for pagination. The rest of the design, FlashList, media, video, impressions, persistence and rollout, is unchanged. The cost is GraphQL expertise and careful cache configuration; Relay in particular expects a compiler step and conventions.

### Q14. How do you handle ads or other native views inside the feed?

Sponsored items are their own item type, so they never share a recycled cell with posts. If the ad comes from a native SDK, I use a maintained library or wrap the SDK's view as a Fabric native component, give it a fixed height from the payload, and let the SDK do its own viewability measurement as advertisers require. I check that the SDK and its React Native wrapper support the New Architecture, because everything is New Architecture only since 0.82, and I plan SDK upgrades as binary releases. I also make sure the ad cell pauses work when off screen, like video.

### Q15. A new item type ships from the server. What happens on a two-year-old app?

Nothing breaks if the client was designed for it. The response schema decodes unknown item types into an `unknown` variant that is filtered out before rendering, so the old app shows the rest of the feed. The server can also look at the app version and runtime version headers and avoid sending item types an old client cannot render, which is better for the user. I log a counter for unknown types by client version so the product team knows how many users miss the new content, which informs the minimum-version policy.

### Q16. How do you roll out a redesigned post cell safely?

Behind a flag with the old cell as default, evaluated per runtime version. Because it is JavaScript only, it ships in an OTA update to around 5 percent, and I compare that cohort's scroll metrics (slow frames, memory), image load times, crash-free sessions and engagement with the control. Experiments are assigned server-side and returned with the feed so no extra round trip is needed. If metrics regress I turn the flag off immediately and, if needed, roll back the update. Only when it is stable do I widen the rollout and later delete the old cell.

### Q17. What would you measure for the feed?

Time to first post on cold and warm start, split by cache hit or network. Slow and frozen frames on the feed screen and memory after long sessions, especially Android low-memory kills. Image load p75 and error rate by bucket, video start time and stalls. Like and follow failure rates and overrides that stay pending too long. Impression delivery lag and duplicates. Crash-free sessions by binary and update ID. Each release is compared with the previous one on the same reference devices, because feed performance regresses quietly.

### Q18. You inherit a feed built with FlatList, Redux holding every post, and `useState` in cells. What is your migration plan?

I would not rewrite it in one go. First, measure the problems on a reference device so the migration has numbers. Then introduce TanStack Query for fetching new screens while Redux keeps serving old ones, and add an ingest step that writes into the existing Redux entities, so consistency is maintained during the transition. Next, swap FlatList for FlashList v2 behind a flag, fixing recycling bugs by moving cell state into `useRecyclingState` or the store, and compare scroll metrics. Then move like and follow actions to desired-state requests with coalescing. Finally, retire the Redux slices screen by screen. Each step ships independently over the air where possible and can be switched off.

## Problem solving

### Problem 1: Compute stable cell heights

Write a function that returns the height of a post cell given the post, the screen width and fixed header and footer heights, clamping extreme aspect ratios the way most feeds do (no taller than 4:5, no wider than 1.91:1), and explain why the list needs it.

#### Solution

```typescript
// @feed/domain/layout.ts
import type { Post } from './schema';

const HEADER = 56;
const ACTIONS = 48;
const CAPTION_LINE = 20;
const MIN_ASPECT = 4 / 5; // tallest allowed: width / height
const MAX_ASPECT = 1.91; // widest allowed

export function mediaAspect(post: Post): number | null {
  const first = post.media[0];
  if (!first) return null;
  const raw = first.width / first.height;
  return Math.min(Math.max(raw, MIN_ASPECT), MAX_ASPECT);
}

export function postHeight(post: Post, screenWidth: number, captionLines = 2): number {
  const aspect = mediaAspect(post);
  const mediaHeight = aspect ? screenWidth / aspect : 0;
  const captionHeight = post.caption ? Math.min(captionLines, 2) * CAPTION_LINE : 0;
  return Math.round(HEADER + mediaHeight + ACTIONS + captionHeight);
}
```

Why it matters: FlashList v2 measures items itself, but if the media area only gets its size after the image loads, every image arrival changes the row height, content above the viewport moves, and the scroll position jumps. Sizing the media box from server-provided dimensions makes the row's height correct on the first layout. Clamping keeps extreme panoramas or very tall images from dominating the feed and matches how they are cropped with `contentFit="cover"`.

### Problem 2: The memory leak after ten minutes

QA reports that the app is killed on a 3 GB Android after about ten minutes of scrolling. Memory grows steadily. List the likely causes in this kind of feed and how you would confirm each.

#### Solution

| Suspect | How to confirm | Fix |
| --- | --- | --- |
| Video players never released | Count native players or decoders in a heap dump; memory jumps at each video | Create players only for near items; unmount releases them |
| Images decoded at full size | Android Studio memory profiler shows large bitmaps | Bucketed URLs, expo-image downsampling, bounded memory cache |
| All pages kept in the query cache and the entity store | JS heap snapshot in React Native DevTools shows thousands of posts | Cap pages kept (drop pages far above the viewport with `maxPages` and a previous-page param, or trim on idle) and prune entities not referenced |
| Listeners added per cell and never removed | Heap snapshot shows growing closures; effect cleanups missing | Return cleanups from effects; subscribe at screen level, not per cell |
| Impression `reported` set or analytics queue unbounded | Inspect sizes after a long session | Reset per session; cap queue length |
| Images prefetched far ahead | Network log shows hundreds of prefetches | Limit prefetch to a small window |

Confirm with a scripted ten-minute scroll on the device, capture native memory (Android Studio) and a JS heap snapshot at minute one and minute ten, and compare object counts. Then add a memory metric to the performance CI job so it does not regress.

### Problem 3: Design the "new posts" pill

Requirements: while the user is reading, new ranked posts become available. Show a pill with up to three author avatars; tapping it scrolls to the top and shows the new posts. Never move content under the user's finger.

#### Solution

- **Detecting:** while the feed is focused and the app is active, poll `GET /feed/home/new?sessionId=...` every two to five minutes (or on a push hint), using a TanStack Query with `refetchInterval` and `enabled: focused`. The response gives a count and up to three author avatar URLs.
- **Showing:** if the count is above zero and the user is scrolled more than one screen down, show an animated pill at the top (entering and exiting with Reanimated layout animations). If the user is already at the top, refresh directly and let `maintainVisibleContentPosition` keep things stable.
- **Tapping:** call `listRef.current?.scrollToOffset({ offset: 0, animated: true })`, then run the session-resetting `refresh()`. Reset the impression session.
- **Never inserting above the viewport:** new posts only enter through the refresh, never by prepending to the current session's pages.
- **Edge cases:** pause polling in the background and on other tabs; hide the pill after refresh; do not show it while a refresh is already in flight; cap polling on metered networks.

## Recap

- Session-scoped opaque cursors for a ranked feed; de-duplicate by ID; refresh starts a new session instead of refetching old cursors.
- TanStack Query fetches and pages; an ingest step fills a normalised, version-aware entity store that every screen reads by ID; GraphQL clients do this natively.
- Likes and follows are optimistic overrides plus coalesced, idempotent desired-state requests.
- FlashList v2 with item types, known heights, cheap cells, `useRecyclingState` for cell state and `recyclingKey` for images.
- Images: bucketed widths from a CDN, inline placeholders, decode at display size, prefetch a small window.
- Video: players only for near items, one active, muted, paused on blur and background, bounded preload.
- Cold start renders a persisted first page while the first request starts from the app entry.
- Impressions use a strict viewability config, a tiny callback and a persisted, batched queue.
- Unknown server item types are skipped; persisted caches carry a `buster` so OTA rollbacks stay safe.
- Measure time to first post, scroll frames, memory, media timings and action failures by update ID.
