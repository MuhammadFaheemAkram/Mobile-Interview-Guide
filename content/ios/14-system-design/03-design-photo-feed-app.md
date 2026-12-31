---
title: "Design a Photo Feed App: Infinite Feed, Media and Uploads on iOS"
summary: A ranked infinite feed with images and video, cursor pagination, prefetching, an image pipeline that downsamples and de-duplicates, video autoplay in cells, optimistic likes, background resumable uploads, freshness rules and memory limits.
level: senior
tags: [system-design, feed, images, video, avfoundation, prefetching, background-urlsession, optimistic-ui, ios]
checked: 2026-12-23
---

## Overview

> "Design the home feed of a photo-sharing app on iOS. Users scroll an endless, ranked feed of posts with photos, carousels and short videos. They can like posts and see counts. They can also publish a post with several photos or a video. The feed must open fast, scroll smoothly on every iPhone, and uploads must not be lost if the user leaves the app. Focus on the client."

The feed prompt looks simple and is not. It tests three things that sink real apps. **Memory**: a decoded full-screen photo on a modern iPhone is around 7 MB, so careless caching gets the app killed by jetsam after a few minutes of scrolling, with no crash report. **Smoothness**: at 120 Hz a frame is 8.3 ms, so image decoding, layout and cell configuration must happen off the critical path. **Reliability of writes**: likes must feel instant but converge with the server, and a video upload of 100 MB or more must survive the user switching apps.

The idea that holds a good answer together: **the server ranks, the client renders a normalised cache of posts as fast as the hardware allows, and every expensive resource (bytes, decoded pixels, video decoders, radio time) is pooled, bounded and scheduled by visibility.**

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| Who ranks the feed? | Client-side ranking means shipping models and data | Server ranks; client sends impression signals |
| Video in the feed? Autoplay? | Decoder limits, data use, audio session | Short videos (up to 60 s), muted autoplay |
| Is upload in scope? | Background transfers, transcoding, resumability | Yes: up to 10 photos or one video up to 3 minutes |
| Offline expectations? | Cache strategy | Show the last feed instantly; no offline posting beyond a queued upload |
| Minimum iOS version and UI framework? | `UICollectionView` vs SwiftUI lazy stacks, Observation | iOS 17; UIKit feed for control, SwiftUI for surrounding screens |
| Ads or injected units? | Mixed item types, measurement | Server-injected items of several kinds, with unknown kinds tolerated |
| Private accounts? | Signed media URLs, cache rules | Yes; media URLs are signed and expire |

### Functional requirements

1. Ranked, endlessly scrolling feed of posts: single photo, carousel, video, plus server-injected units.
2. Pull to refresh, and a "New posts" pill when fresher content is available.
3. Like and unlike with an instant response; like counts and a comment count.
4. Tap through to a post detail and to a profile, with the same post state everywhere.
5. Create a post: pick photos or a video, edit, caption, publish; see progress; keep going if the app is backgrounded.
6. Open instantly on cold start with the last feed, then refresh.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Cold start to first post visible | Under 1 s from cache on a recent iPhone |
| Scrolling | No hitches at 120 Hz on ProMotion devices; hitch rate tracked per release |
| Image appears after cell becomes visible | p95 under 300 ms on 4G when not prefetched; instant when prefetched |
| Video start time | p95 under 1 s from becoming the most visible cell |
| Memory | Footprint stays flat over a 20-minute scroll; no memory terminations |
| Data use | Prefetching and autoplay reduced on cellular and off in Low Data Mode |
| Upload reliability | Over 99 percent of started uploads complete, including after backgrounding |
| Like correctness | Final state matches the user's last tap, even after rapid taps or failures |

### Back-of-envelope numbers

- A post's JSON (IDs, author, caption, media descriptors, counts) is about 1.5 KB. A page of 20 posts is about 30 KB, 8 KB compressed. **Metadata is cheap; media is the cost.**
- An iPhone with a 393-point-wide screen at 3x scale shows a full-width 4:5 photo at 1179 x 1474 pixels. Decoded at 4 bytes per pixel that is **about 7 MB per image**. Twenty decoded full-width images are 140 MB. **The decoded memory cache must be bounded by bytes, and images must be decoded at display size, never larger.**
- Over the wire the same image is 120 to 250 KB as HEIC or AVIF, and up to twice that as JPEG. A session of 150 posts with carousels is 30 to 50 MB of image data. **A compressed disk cache of a few hundred MB holds several sessions.**
- A 15 s feed video at 1.5 Mbps is about 3 MB. Autoplaying every video on cellular would dominate data use. **Prefetch only the first seconds, and only on Wi-Fi.**
- Hardware video decoders are limited and each `AVPlayer` with an attached item holds buffers. **One or two players for the whole feed, reused.**
- A 3-minute 4K video from the camera is 500 MB or more; after transcoding to 1080p at 6 Mbps it is about 135 MB. **Transcode before upload, and upload in a background session with resumability.**

### Out of scope

The ranking model, comments threads, stories, direct messages, ad auction. I name them as backend boxes and define what the client sends and receives.

## High-level architecture

```mermaid
flowchart TD
  subgraph UI["Presentation"]
    FVC["FeedViewController: UICollectionView, diffable data source"] --> FVM["FeedViewModel on MainActor"]
    CELL["Post cells"] --> IMGV["Image views and player layers"]
  end
  subgraph DATA["Data"]
    FR["FeedRepository actor"] --> PS["PostStore: normalised posts on MainActor"]
    FR --> SNAP["Feed snapshot cache on disk"]
    FR --> API["APIClient"]
    LIKE["LikeCoordinator"] --> PS
    LIKE --> API
    IP["ImagePipeline actor"] --> MEM["Decoded memory cache: NSCache by bytes"]
    IP --> DISK["Compressed disk cache"]
    VID["FeedAutoplay: pooled AVPlayer"]
    UP["UploadManager: background URLSession"] --> OUTBOX["Pending posts store"]
  end
  FVM --> FR
  CELL --> IP
  CELL --> VID
  FVM --> LIKE
  API --> FEED["Feed service: ranking and cursors"]
  API --> POSTS["Post service"]
  IP --> CDN["Image CDN with resizing"]
  VID --> HLS["Video CDN: HLS"]
  UP --> OBJ["Object storage: presigned or resumable uploads"]
  UP --> POSTS
```

What to say while drawing:

- **Feed service** returns a page of item references plus the posts they reference, and an opaque cursor that encodes a ranking session. The client never re-ranks.
- **PostStore** is a normalised, in-memory map from post ID to an observable post state. Feed, detail and profile screens all read the same object, so a like on one screen is visible on all.
- **FeedRepository** owns paging, de-duplication and the disk snapshot of the first pages for an instant cold start.
- **ImagePipeline** is shared by every screen: one download per URL and size, downsampling off the main actor, bounded caches.
- **FeedAutoplay** owns the video players; cells only host a layer.
- **UploadManager** owns a background `URLSession` and a small store of pending posts, so publishing survives suspension and relaunch.

### Module breakdown

| Module | Owns | Notes |
| --- | --- | --- |
| `FeedDomain` | `Post`, `FeedItem`, `MediaDescriptor`, repository protocols | Pure Swift, `Sendable` value types |
| `FeedData` | `FeedRepository`, snapshot cache, DTO mapping | Tolerant decoding of item kinds |
| `PostState` | `PostStore`, `LikeCoordinator` | Main-actor observable objects, the only mutable post state |
| `MediaKit` | `ImagePipeline`, disk cache, downsampling, blurhash | Shared by feed, profile, detail, notifications |
| `FeedVideo` | `FeedAutoplay`, audio session policy, preloading | AVFoundation only here |
| `Publishing` | Picker integration, export and transcoding, `UploadManager` | Has its own background session identifier |
| `FeatureFeed` | View controller, cells, layout, view model | Depends on the modules above, not on other features |

## How it works under the hood

### Data model

```swift
import Foundation

struct MediaDescriptor: Sendable { // one photo or video in a post
    enum Kind: Sendable { case photo, video, unknown }
    let id: String
    let kind: Kind
    let aspectRatio: Double // width / height, so cells size before bytes arrive
    let blurhash: String?   // tiny placeholder
    let imageURLTemplate: String // CDN URL with a {w} width placeholder
    let hlsURL: URL?        // video only
    let durationSeconds: Double?
}
```

- **Post**: `id`, `author` (id, name, avatar template), `media: [MediaDescriptor]`, `caption`, `likeCount`, `commentCount`, `viewerHasLiked`, `createdAt`, `version`.
- **Feed item**: a reference with its own `itemId` (unique per slot), a `kind` (`post`, `suggestedAccounts`, `ad`, `unknown`) and a `postId` when it shows a post. The same post can appear as two items (once organically and once as an ad, for example), so the list identity is the item ID, while the state identity is the post ID.
- **Aspect ratio in the API** is essential: cells get their final height before any bytes arrive, so nothing jumps when images load.
- **Width template**: the client asks the CDN for a specific width bucket (for example 320, 640, 1080, 1440). Buckets keep CDN cache hit rates high; arbitrary widths would fragment the cache. For signed URLs, the signature must cover the path and allow any bucket width.

### API contract

| Purpose | Call | Notes |
| --- | --- | --- |
| Feed page | `GET /feed?cursor=c&limit=20` | Returns `items`, a `posts` dictionary, `nextCursor`, `rankingSessionId` |
| Fresh check | `GET /feed/head?since=rankingSessionId` | Returns count of new items; cheap |
| Post refresh | `GET /posts?ids=a,b,c` | Batch refresh of counts for visible posts |
| Like | `PUT /posts/{id}/like` and `DELETE /posts/{id}/like` | Set state, not toggle: idempotent by design |
| Impressions | `POST /events/impressions` (batched) | Post ID, item ID, dwell time, position; feeds ranking |
| Create upload | `POST /uploads {kind, size, sha256}` | Returns `uploadId` and a presigned or resumable upload URL |
| Publish | `POST /posts` with `Idempotency-Key: clientPostId` | Body has caption and `uploadId`s; returns the post |

A feed page response, trimmed:

```json
{
  "items": [
    { "itemId": "it_9f1", "kind": "post", "postId": "p_501" },
    { "itemId": "it_9f2", "kind": "suggested_accounts", "payload": { "accounts": ["u_8", "u_17"] } },
    { "itemId": "it_9f3", "kind": "reel_shelf", "payload": {} }
  ],
  "posts": {
    "p_501": { "id": "p_501", "likeCount": 1203, "viewerHasLiked": false, "version": 14,
               "media": [{ "id": "m_1", "kind": "photo", "aspectRatio": 0.8, "blurhash": "LKO2?U%2Tw=w",
                           "imageURLTemplate": "https://img.example.com/m_1?w={w}" }] }
  },
  "nextCursor": "eyJyIjoiczk4IiwibyI6MjB9",
  "rankingSessionId": "s98"
}
```

The third item has a kind this app version does not know. It is decoded as `unknown` and **skipped**, not rendered as an error and not allowed to fail the page.

### Ranking delivered by the server, pagination by cursor

- The server ranks once per **ranking session** and serves pages from that session. The cursor encodes the session and position, so the next page is consistent with what the user has seen, even though new posts arrive constantly.
- **Offset pagination would break here**: new posts inserted at the top shift every offset, so the user sees repeats or misses posts.
- The client still **de-duplicates by item ID** and drops organic posts it has already shown in this session, because ranking services occasionally re-serve an item.
- **Pull to refresh**, like tapping the "New posts" pill, starts a new ranking session and replaces the list. The client never replaces content above a user who has scrolled down.
- **Impressions** (post visible at least 50 percent for at least 1 s, plus total dwell) are batched and sent every 30 seconds or on backgrounding. They feed the ranking and are how "seen" posts are not re-served.
- Client-side filtering is limited to immediate user actions the server has not processed yet: hide, block, report. The client removes those items from the snapshot immediately.

### Client data flow and state

```mermaid
flowchart LR
  SCROLL["User nears end of list"] --> VM["FeedViewModel.loadMore"]
  VM --> REPO["FeedRepository actor fetches page"]
  REPO --> STORE["PostStore upserts posts"]
  REPO --> IDS["Returns new item IDs"]
  IDS --> VM2["View model appends to snapshot"]
  VM2 --> DS["Diffable data source applies"]
  STORE --> CELLS["Visible cells observe their post"]
```

- **The diffable data source holds item IDs only.** Changing a like count does not touch the snapshot structure; the cell observes its `PostState` object (Observation, iOS 17) and updates the button and label. If you hold whole post values in the snapshot, use `reconfigureItems` (iOS 15+) for content changes, which reuses the existing cell instead of reloading it.
- **One `PostState` per post ID**, owned by `PostStore` on the main actor. Feed, detail and profile all resolve the same instance. A refresh upserts server values into it without touching pending user intents.
- **The view model** holds screen state: the ordered item IDs, loading flags, the error banner, whether "New posts" is available.
- **Pagination trigger**: when the item five positions from the end will be displayed (`willDisplay` in UIKit, `onAppear` of that row in SwiftUI). Five full-width posts are three to four screens, enough to hide a 300 ms page load. The repository de-duplicates concurrent triggers with a single in-flight task.

> [!TIP]
> UIKit or SwiftUI for the feed? On an iOS 17 floor both work. `UICollectionView` with compositional layout, diffable data sources, prefetching and explicit cell reuse gives the most control over memory and video, which is why many large apps keep their main feed in UIKit and host it in a SwiftUI shell. SwiftUI `LazyVStack` and `List` are fine for simpler feeds; you lose explicit prefetching and reuse control, and you must be careful with view identity and with heavy work in `body`. Say which you would choose and why, rather than presenting one as obviously right.

### Prefetching

Three layers, each bounded:

1. **Next page** of metadata, triggered five items before the end.
2. **Images for the next few cells**, through `UICollectionViewDataSourcePrefetching`. `prefetchItemsAt` starts low-priority image loads for the media the upcoming cells will show; `cancelPrefetchingForItemsAt` cancels them when the user reverses direction. Prefetch loads go into the disk cache and, if close enough, into the memory cache as decoded images.
3. **First seconds of the next video**: create the `AVURLAsset` early and load `isPlayable` asynchronously, which warms up the playlist only. To buffer real media, attach the item to the second, paused player with a small `preferredForwardBufferDuration`, so playback starts almost instantly when the cell arrives.

Policy depends on the network, read from `NWPathMonitor`, and on Low Power Mode, read from `ProcessInfo`:

| Network state | Images ahead | Video preload | Autoplay |
| --- | --- | --- | --- |
| Wi-Fi | 6 to 10 cells | Next video, first few seconds | Yes |
| Cellular | 3 to 5 cells | None | Yes, lower bitrate cap |
| Low Data Mode (`isConstrained`) | Visible only | None | Off, tap to play |
| Low Power Mode | 3 cells | None | Off |

### The image pipeline

```mermaid
flowchart LR
  REQ["Cell requests URL at size"] --> MC{"Decoded in memory cache"}
  MC -->|"hit"| SHOW["Set image"]
  MC -->|"miss"| INF{"Same request in flight"}
  INF -->|"yes"| JOIN["Await the existing task"]
  INF -->|"no"| DC{"Bytes in disk cache"}
  DC -->|"hit"| DEC["Decode and downsample off main actor"]
  DC -->|"miss"| NET["Download with priority"]
  NET --> STORE["Write bytes to disk cache"]
  STORE --> DEC
  DEC --> PUT["Insert into memory cache with byte cost"]
  PUT --> SHOW
  JOIN --> SHOW
```

The stages and the decisions inside them:

1. **Request key** is the media ID and CDN width plus the decode size. It is not the signed URL: signatures change on every refresh, so the cache would always miss. The same photo at avatar size and full width are two entries.
2. **Memory cache lookup is synchronous** on the main thread, so a cell scrolled back into view shows its image in the same frame, with no flicker. `NSCache` is thread-safe, so a small wrapper can be read from anywhere.
3. **De-duplication**: an actor holds a dictionary of in-flight tasks keyed by request. Ten cells asking for the same avatar produce one download and one decode.
4. **Priority**: visible requests run at high priority (`URLSessionTask.priority`), prefetches at low. A production pipeline also reference-counts waiters and cancels the shared download when the last waiter goes away.
5. **Disk cache** stores compressed bytes in `Library/Caches` with an LRU index by last access and a size cap (for example 300 MB). `URLCache` can serve as the disk layer, but its eviction is opaque and it ignores responses above a fraction of its size, so most large apps keep their own.
6. **Decode and downsample with ImageIO**: `CGImageSourceCreateThumbnailAtIndex` with `kCGImageSourceThumbnailMaxPixelSize` set to the longest edge in display pixels (not the CDN bucket, which can be larger), `kCGImageSourceCreateThumbnailFromImageAlways`, `kCGImageSourceCreateThumbnailWithTransform` (respects EXIF orientation) and `kCGImageSourceShouldCacheImmediately` (forces decoding now, on the background thread, instead of lazily at first draw on the main thread). This runs in a `@concurrent` function.
7. **Memory cache** of decoded images with `totalCostLimit` in bytes, cost computed as `bytesPerRow x height`. Size the limit from the device: `os_proc_available_memory()` reports how much the process can still allocate before the jetsam limit, so a fixed number is wrong across an iPhone SE and a Pro Max.
8. **Formats**: ask the CDN for HEIC or AVIF (iOS 16+ decodes AVIF) with a JPEG fallback through the `Accept` header; they are 30 to 50 percent smaller than JPEG at similar quality.
9. **Placeholders**: the blurhash from the API is decoded to a tiny image instantly, and the cell has its final size from the aspect ratio.

> [!WARNING]
> `UIImage(data:)` followed by setting a 1179-pixel-wide image into a 100-point avatar view decodes the full image on the main thread at first render and keeps the full bitmap in memory. Downsampling at decode time, off the main actor, is the single biggest memory and smoothness win in a feed.

You can use Nuke, Kingfisher or SDWebImage, which implement most of this. In the interview, say what the library does for you (de-duplication, progressive decoding, disk cache, prefetching) so the interviewer knows you are not treating it as magic.

### Video autoplay in cells

- **One player, reused.** A `FeedAutoplay` controller on the main actor owns an `AVPlayer` (and optionally a second one preloading the next video). Cells own only an `AVPlayerLayer` and attach the shared player when they become the active cell. Creating an `AVPlayer` per cell exhausts decoders and memory.
- **Choosing the active cell**: on scroll, compute the visible fraction of each video cell; the one with the largest fraction above 60 percent becomes active after a short dwell (about 250 ms), so a fling does not start and stop a dozen videos.
- **Start fast**: show the poster image (the first frame, from the image pipeline) until `AVPlayerLayer.isReadyForDisplay` becomes true; use HLS with a low-bitrate variant (since iOS 13, `AVPlayer` picks the first one itself; set `startsOnFirstEligibleVariant` on the item to start with the first in the list); set `preferredForwardBufferDuration` to a few seconds because feed videos are short and often skipped; cap `preferredPeakBitRate` on cellular.
- **Audio**: muted autoplay with the audio session category `.ambient`, so the user's music keeps playing. When they tap unmute, switch to `.playback` and activate the session.
- **Respect settings**: `UIAccessibility.isVideoAutoplayEnabled`, Low Power Mode and Low Data Mode turn autoplay off.
- **Stop** on scroll away, when the app resigns active, and when a full-screen player takes over; release the item (`replaceCurrentItem(with: nil)`) when nothing is active for a while.
- **Looping** short clips with `AVPlayerLooper` on an `AVQueuePlayer`.

### Likes with optimistic updates

The requirements conflict: the heart must fill instantly, the count must not drift, rapid taps must not produce a storm of requests, and the final state must equal the user's last tap.

1. **State = server state + pending intent.** `PostState` stores `serverLiked`, `serverLikeCount` and `pendingLiked`. The UI shows `pendingLiked ?? serverLiked`, and the count adjusted by one when they differ.
2. **Tap**: set `pendingLiked` to the opposite of what is shown. The UI updates in the same frame.
3. **Coalesce**: debounce per post for about 400 ms. Three quick taps become one request for the final state, or no request if the final state equals the server state. Only the timer is cancelled by a new tap, never a request already sent, and each post has one request in flight at a time, so an older `PUT` cannot race a newer `DELETE`.
4. **Set, do not toggle**: send `PUT` for liked and `DELETE` for unliked. A retried `PUT` is harmless; a retried "toggle" would undo itself.
5. **Reconcile**: the response returns the authoritative `liked` and `count`. Store them as server values and clear `pendingLiked` only if it still equals what was sent (the user may have tapped again meanwhile, and then the newer intent is sent next).
6. **Failure**: clear the pending intent, so the UI falls back to the server truth, and show a light, non-blocking message. For a like, losing one tap on a hard failure is acceptable; for money it would not be.
7. **Refreshes do not clobber intents**: when a feed page or batch refresh brings new server values, they update `serverLiked` and `serverLikeCount` only, and only if their `version` is not older than the one held. A refresh that left the server before the like was stored must not undo it.
8. **Offline**: likes are not queued across launches in this design. If the product wants that, they go into the same kind of outbox used for posts, keyed by post ID with last-intent-wins.

### Upload flow with background URLSession and resumable uploads

```mermaid
sequenceDiagram
  participant U as User
  participant P as Publishing
  participant UM as UploadManager
  participant BG as nsurlsessiond
  participant API as Post service
  participant OBJ as Object storage
  U->>P: pick media, caption, tap Share
  P->>P: export and transcode to files, strip location
  P->>UM: create pending post with clientPostId
  UM->>API: POST uploads for each file
  API-->>UM: uploadId and upload URL
  UM->>BG: upload task from file per media item
  Note over BG: continues while app is suspended
  BG->>OBJ: PUT bytes, resumable
  BG-->>UM: didCompleteWithError, app relaunched if needed
  UM->>API: POST posts with Idempotency-Key clientPostId
  API-->>UM: post created
  UM->>P: replace local pending post with server post
```

Step by step:

1. **Pick** with `PhotosPicker` (no photo library permission prompt) and load each item as a **file** through a `FileRepresentation`, never as `Data` or `UIImage`, so a 48 MP photo or a 4K video is not loaded into memory.
2. **Export**: photos resized to the maximum the product serves (for example 2048 px on the long edge), encoded as HEIC or JPEG, with location metadata removed unless the user opted in. Videos transcoded with `AVAssetExportSession` to 1080p HEVC or H.264. On iOS 26, `BGContinuedProcessingTask` lets a long export that the user started continue in the background with system-visible progress; on earlier versions, `beginBackgroundTask` covers short exports and the export restarts on return otherwise.
3. **Pending post**: a record with `clientPostId` (UUID v7), caption, local file URLs and per-file state goes into a small persistent store. It appears at the top of the user's own profile and feed with local thumbnails and a progress bar.
4. **Request upload slots**: `POST /uploads` per file with size and SHA-256 returns an `uploadId` and a URL. The URL must stay valid for hours, because a background transfer can wait; on a 403 the client asks for a new one.
5. **Upload from file in a background session**. `URLSessionConfiguration.background(withIdentifier:)` hands the transfer to the system daemon, so it continues while the app is suspended and even after it is terminated by the system. Rules: uploads must come from a file, the session needs a delegate (no completion handlers or async methods), `sessionSendsLaunchEvents` relaunches the app in the background when tasks finish, `isDiscretionary` stays false because the user is waiting (transfers started while the app is in the background are discretionary anyway, so create every task, chunks included, while it is in the foreground), and `taskDescription` stores the `uploadId` so tasks can be matched to records after a relaunch.
6. **Resumability**: from iOS 17, `URLSession` supports resumable uploads automatically when the server implements the IETF resumable upload protocol; an interrupted upload continues from the last acknowledged byte, and you can pause with `cancel(byProducingResumeData:)` and continue with `uploadTask(withResumeData:)`. Without server support, use chunked multipart uploads (for example 8 MB parts, each its own background task) so a failure costs one chunk.
7. **Relaunch handling**: when transfers finish while the app is not running, iOS relaunches it and calls `application(_:handleEventsForBackgroundURLSession:completionHandler:)`. The app recreates the session with the same identifier, receives the delegate events, saves the records, sends the publish call if every file is done, and only then calls the stored completion handler on the main thread in `urlSessionDidFinishEvents(forBackgroundURLSession:)` so the system can snapshot the UI and suspend it again.
8. **Publish**: once every file is uploaded, `POST /posts` with `Idempotency-Key: clientPostId`. This call is small and can retry freely. If the app is in the background, it runs inside the relaunch window or on the next foreground.
9. **Limits**: a force-quit by the user cancels background transfers; the pending record detects this on next launch and resumes from resume data or restarts the chunk.

### Caching and freshness

| Layer | Freshness rule |
| --- | --- |
| Feed snapshot (first two pages and their posts, on disk) | Shown instantly on cold start, also offline; refreshed at once, under the "New posts" rule below; deleted after about a week |
| Feed list in memory | Never reordered above the user; new content goes behind a "New posts" pill |
| Post counts | Refreshed in batches for visible posts when older than a few minutes |
| Images on disk | Immutable by URL (new media gets a new URL); evicted by LRU at the size cap |
| Signed media URLs (private accounts) | Expire; on 403 the client refreshes the post to get new URLs and retries once |

**The "New posts" rule**: if the user is at the top and has not interacted for a few seconds, a refresh can replace the list silently. Otherwise the app shows a pill; tapping it scrolls to the top and swaps in the new session. Content never jumps under a finger. The app checks `GET /feed/head` on foreground and every few minutes while the feed is visible, and a push about a new post from a close friend can trigger the same check.

### Memory limits

- **Budget explicitly**: decoded memory cache sized from `os_proc_available_memory()` at launch (for example a quarter of it, capped), not a constant.
- **Decode at display size**, always.
- **Trim on pressure**: on `didReceiveMemoryWarningNotification`, empty the decoded cache and release the preloading video item. On entering the background, trim the decoded cache too: a suspended app with a large footprint is the first to be terminated.
- **Bounded list**: a 2,000-item session can keep its item IDs (tiny) but should not keep 2,000 `PostState` objects with captions and media descriptors alive if the PostStore holds them strongly; evict posts that are far from the visible range and not referenced by any open screen.
- **Video**: one or two players; poster images come from the same bounded image cache.
- **Find leaks** with the Memory Graph debugger and Allocations; track the footprint over a scripted 20-minute scroll in a performance test.

### Concurrency model

| Component | Isolation | Notes |
| --- | --- | --- |
| View controller, cells, view model, `PostStore`, `LikeCoordinator`, `FeedAutoplay` | `@MainActor` | UI and AVFoundation player control |
| `FeedRepository` | Actor | Single in-flight page load, de-duplication set, snapshot writes |
| `ImagePipeline` | Actor | In-flight map and disk cache index; decoding in `@concurrent` functions |
| Memory image cache | Thread-safe wrapper over `NSCache` | Synchronous reads from cells |
| JSON decoding of pages | `@concurrent` function | Keeps page parsing off the main actor |
| `UploadManager` delegate | Delegate queue, hops into an actor | Background session callbacks arrive on the session's queue |
| Cell image loads | `Task` stored on the cell, cancelled in `prepareForReuse` | Prevents an old image landing in a reused cell |

The most common concurrency bug in feeds is the **reused cell race**: cell A starts loading image 1, is reused for post 2, starts image 2, and image 1 arrives last and overwrites it. Cancelling the task in `prepareForReuse` and checking that the cell still represents the same request before assigning fixes it.

### Realtime and push

- No socket for the feed: freshness of minutes is fine and a socket costs battery for no product value.
- Like counts are not live; they refresh in batches. If the product wants live counts on a viral post, a server-sent event stream for the post detail screen only is enough.
- Push notifications (someone liked your post, a close friend posted) deep link to the post. The notification's image is attached by a Notification Service Extension that downloads a small thumbnail, within its memory limit.

### Failure modes and edge cases

| Scenario | Behaviour |
| --- | --- |
| Page request fails | Keep the list; show a retry row at the end; exponential backoff on automatic retries |
| Item kind unknown to this version | Skipped silently; logged as a metric by kind and app version |
| Same organic post served twice in a session | Second occurrence dropped by post ID |
| Image 403 on a private account | Refresh the post for new signed URLs, retry once, then show a placeholder |
| Image decode fails (corrupt bytes) | Delete the disk entry, show placeholder, report the URL |
| Rapid like taps then airplane mode | The request fails, the heart reverts to the last known server state with a light message; the next refresh corrects it if the request did land |
| Upload interrupted at 80 percent | Resume from the last acknowledged byte or chunk |
| App terminated by the system during upload | Background session continues; app relaunched in background on completion |
| User force-quits during upload | Transfers cancelled; resumed or restarted from the pending record on next launch |
| Publish call times out after server created the post | Retry with the same `clientPostId` returns the same post |
| Memory warning | Decoded cache cleared, preloads released, visible images stay in their views, others reload from disk when scrolled back |
| Very fast fling | Prefetches cancelled, no video starts until dwell, cells show blurhash |

### Performance

- **Cold start**: decode the snapshot on a background task, render cells with blurhash placeholders, then images from the disk cache. No network before the first frame.
- **Cell configuration** under a millisecond: precomputed sizes from aspect ratios, cached attributed captions, no synchronous image decode, no Auto Layout ambiguity. Self-sizing cells are fine if constraints are simple; for very complex cells, compute heights once and cache them by post version.
- **Hitches**: measure with the Hitches instrument and with `XCTOSSignpostMetric.scrollingAndDecelerationMetric` in XCTest performance tests; track hitch rate per release in MetricKit (`MXAnimationMetric`).
- **SwiftUI parts**: keep `body` cheap; let each cell observe only its own `PostState`.
- **Network**: HTTP/2 or HTTP/3 to the image CDN for multiplexing; priorities on visible requests; batch impressions.

### Security and privacy

- Location and other EXIF metadata stripped from uploads by default.
- `PhotosPicker` avoids a library permission prompt; if the app needs full access for a custom gallery, handle limited access gracefully.
- Signed, expiring media URLs for private content; never cache signed URLs beyond their expiry.
- Privacy manifest declares required-reason APIs (file timestamps for the disk cache LRU, `UserDefaults`).
- Impression data is pseudonymous and covered by the privacy label; App Tracking Transparency applies only if it is used for cross-app tracking.

### Testing

- **Unit (Swift Testing)**: pager de-duplication and single-flight; tolerant decoding of unknown item kinds; like reducer with sequences of taps, responses and failures (parameterized); pipeline de-duplication with a fake transport that counts requests.
- **Image correctness**: downsampling produces the right pixel size and orientation for a set of fixture images including EXIF-rotated ones.
- **Background uploads**: an integration test with a local server that drops connections mid-upload; manual and automated runs that background the app.
- **Performance tests**: scripted scroll through 200 posts measuring hitches and memory (`XCTMemoryMetric`).
- **UI tests**: feed loads, like toggles, publish shows progress and completes.
- **Snapshot tests**: cells in every media kind, Dynamic Type sizes and dark mode.

### Observability

| Metric | Why |
| --- | --- |
| Time to first post (cold and warm), split cache hit or miss | The first impression |
| Hitch rate while scrolling, by device class | Smoothness |
| Image time-to-display after visible, memory and disk cache hit rates | Pipeline health and prefetch effectiveness |
| Video start time, stall rate, percent of autoplays watched over 3 s | Video experience and data cost |
| Like failure and revert rate | Optimistic UI correctness |
| Upload success rate, time to publish, resume count | Publishing reliability |
| Memory terminations and footprint (MetricKit) | Jetsam |
| Unknown item kinds by app version | Compatibility |

### Rollout and feature flags

- Layout experiments (caption length, carousel indicator style, autoplay threshold) behind server-assigned flags with exposure logged when the cell is shown.
- New item kinds ship server-side only to clients that declare the capability; older clients skip unknown kinds anyway.
- Kill switches for autoplay, video preloading and the new upload pipeline.
- Prefetch distances and cache limits in remote config, so they can be tuned per device class without a release.
- Phased release watching hitch rate, memory terminations and upload success by version.

### Trade-offs

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Feed UI | `UICollectionView` with diffable data source | SwiftUI `LazyVStack` | Prefetching, reuse and video control; SwiftUI for simpler feeds |
| Post state | Normalised observable objects | Values in the snapshot | One update reaches every screen; cells refresh without reloading the list |
| Ranking | Server, cursor with session | Client re-ranking | Consistency, experimentation and no model on device |
| Disk image cache | Custom LRU in Caches | `URLCache` | Predictable eviction and size limits |
| Likes | Optimistic with coalescing and set semantics | Wait for server | Instant feel; low cost of a rare revert |
| Video | One reused player, dwell before play | Player per cell | Decoder and memory limits, battery |
| Upload | Background session, resumable, publish after upload | Single multipart post request | Survives suspension, retries cheaply |

### What a senior answer adds

- Puts numbers on decoded image memory and derives the cache design from them.
- Separates list identity (item IDs) from state identity (post IDs) and explains why it makes likes and refresh simple.
- Explains how the background session behaves on suspension, system termination and force-quit, including the relaunch handshake.
- Treats prefetching and autoplay as policies that depend on network, power and accessibility settings, controlled remotely.
- Names the reuse race, the hitch budget, and the metrics that would catch a regression in a phased release.

## Code examples

### Downsampling with ImageIO, off the main actor

```swift
import UIKit
import ImageIO

enum ImageError: Error { case undecodable }

/// Decodes at most `maxPixelSize` on the longest edge. Runs on the global
/// concurrent pool (Swift 6.2+), never on the caller's actor.
@concurrent
func downsample(_ data: Data, maxPixelSize: Int) async throws -> UIImage {
    // Do not let ImageIO cache the full-size decoded image for the source.
    let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
    guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) else {
        throw ImageError.undecodable
    }
    let thumbnailOptions: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true, // apply EXIF orientation
        kCGImageSourceShouldCacheImmediately: true,       // decode now, on this thread
        kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions as CFDictionary) else {
        throw ImageError.undecodable
    }
    return UIImage(cgImage: cgImage)
}

/// Maps a view's width to a CDN width bucket, so the CDN cache stays effective.
func cdnWidth(for pointSize: CGSize, scale: CGFloat) -> Int {
    let needed = Int((pointSize.width * scale).rounded(.up))
    let buckets = [160, 320, 640, 1080, 1440, 2048]
    return buckets.first { $0 >= needed } ?? buckets[buckets.count - 1]
}

/// Longest edge on screen, for `downsample`: a 1440-wide download is decoded at 1179 x 1474.
func decodePixelSize(for pointSize: CGSize, scale: CGFloat) -> Int {
    Int((max(pointSize.width, pointSize.height) * scale).rounded(.up))
}
```

### Image pipeline: memory cache, de-duplication, disk cache

```swift
import UIKit

struct ImageRequest: Hashable, Sendable {
    let url: URL            // already contains the width bucket, e.g. ?w=1080; may be signed
    let diskKey: String     // media ID and width, e.g. "m_1-1080": stable when the signature changes
    let maxPixelSize: Int   // longest edge in display pixels
    var cacheKey: NSString { "\(diskKey)#\(maxPixelSize)" as NSString }
}

/// NSCache is documented as thread-safe, which justifies @unchecked Sendable.
final class DecodedImageCache: @unchecked Sendable {
    private let cache = NSCache<NSString, UIImage>()

    init(costLimitBytes: Int) { cache.totalCostLimit = costLimitBytes }

    func image(for request: ImageRequest) -> UIImage? { cache.object(forKey: request.cacheKey) }

    func insert(_ image: UIImage, for request: ImageRequest) {
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        cache.setObject(image, forKey: request.cacheKey, cost: cost)
    }

    func removeAll() { cache.removeAllObjects() }
}

protocol CompressedImageStore: Sendable {   // LRU files in Library/Caches
    func data(for key: String) async -> Data?
    func store(_ data: Data, for key: String) async
}

actor ImagePipeline {
    nonisolated let memory: DecodedImageCache
    private let session: URLSession
    private let disk: any CompressedImageStore
    private var inFlight: [ImageRequest: Task<UIImage, any Error>] = [:]

    init(session: URLSession, disk: any CompressedImageStore, memory: DecodedImageCache) {
        self.session = session
        self.disk = disk
        self.memory = memory
    }

    func image(for request: ImageRequest, priority: Float = URLSessionTask.defaultPriority) async throws -> UIImage {
        if let hit = memory.image(for: request) { return hit }
        if let running = inFlight[request] { return try await running.value } // de-duplicate
        let task = Task { [session, disk] in
            // Captures only Sendable values; the decode itself runs on the global pool.
            let data: Data
            if let cached = await disk.data(for: request.diskKey) {
                data = cached
            } else {
                var urlRequest = URLRequest(url: request.url)
                urlRequest.setValue("image/avif,image/heic,image/jpeg", forHTTPHeaderField: "Accept")
                let (bytes, response) = try await session.data(for: urlRequest)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                    throw URLError(.badServerResponse)
                }
                await disk.store(bytes, for: request.diskKey)
                data = bytes
            }
            return try await downsample(data, maxPixelSize: request.maxPixelSize)
        }
        inFlight[request] = task
        defer { inFlight[request] = nil }
        let image = try await task.value
        memory.insert(image, for: request)
        return image
    }
}
```

> [!NOTE]
> Awaiting `task.value` does not forward the caller's cancellation into the shared task, which is what you want for de-duplication: a cell that scrolls away should not cancel a download another cell is waiting for. A production pipeline goes one step further and counts waiters, cancelling the shared task only when the last one leaves, and maps `priority` onto the underlying `URLSessionTask`.

### A cell that cannot show the wrong image

```swift
import UIKit

final class PhotoCell: UICollectionViewCell {
    private let imageView = UIImageView()
    private var loadTask: Task<Void, Never>?
    private var currentRequest: ImageRequest?

    override init(frame: CGRect) {
        super.init(frame: frame)
        imageView.contentMode = .scaleAspectFill
        imageView.clipsToBounds = true
        imageView.frame = contentView.bounds
        imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        contentView.addSubview(imageView)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func configure(request: ImageRequest, placeholder: UIImage?, pipeline: ImagePipeline) {
        loadTask?.cancel() // configure can run again without prepareForReuse (reconfigureItems)
        currentRequest = request
        // Synchronous memory hit: no flicker when scrolling back.
        if let hit = pipeline.memory.image(for: request) {
            imageView.image = hit
            return
        }
        imageView.image = placeholder // decoded blurhash; cell already has its final size
        loadTask = Task { [weak self] in
            guard let image = try? await pipeline.image(for: request, priority: URLSessionTask.highPriority) else { return }
            // The cell may have been reused for another post while we waited.
            guard let self, !Task.isCancelled, self.currentRequest == request else { return }
            self.imageView.image = image
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        loadTask?.cancel()
        loadTask = nil
        currentRequest = nil
        imageView.image = nil
    }
}
```

### Normalised post state and optimistic likes

```swift
import Observation

@MainActor @Observable
final class PostState {
    let id: String
    var serverLiked: Bool
    var serverLikeCount: Int
    var version: Int          // of the server values; grows with every change to the post
    var pendingLiked: Bool?   // the user's latest intent, not yet confirmed

    init(id: String, liked: Bool, likeCount: Int, version: Int) {
        self.id = id
        self.serverLiked = liked
        self.serverLikeCount = likeCount
        self.version = version
    }

    var liked: Bool { pendingLiked ?? serverLiked }

    var likeCount: Int {
        guard let pendingLiked, pendingLiked != serverLiked else { return serverLikeCount }
        return max(0, serverLikeCount + (pendingLiked ? 1 : -1))
    }

    /// Server values only: a pending intent survives, and an older response is ignored.
    func applyServer(liked: Bool, count: Int, version: Int) {
        guard version >= self.version else { return }
        serverLiked = liked
        serverLikeCount = count
        self.version = version
    }
}

@MainActor
final class PostStore {
    private var posts: [String: PostState] = [:]

    /// Feed pages, detail screens and profiles all resolve the same instance.
    func state(for dto: PostDTO) -> PostState {
        if let existing = posts[dto.id] {
            existing.applyServer(liked: dto.viewerHasLiked, count: dto.likeCount, version: dto.version)
            return existing
        }
        let created = PostState(id: dto.id, liked: dto.viewerHasLiked, likeCount: dto.likeCount, version: dto.version)
        posts[dto.id] = created
        return created
    }
}

struct PostDTO: Decodable, Sendable {
    let id: String
    let likeCount: Int
    let viewerHasLiked: Bool
    let version: Int
}

protocol LikesAPI: Sendable {
    /// PUT when liked is true, DELETE when false. Idempotent: set, never toggle.
    func setLiked(_ liked: Bool, postId: String) async throws -> (liked: Bool, count: Int, version: Int)
}

@MainActor
final class LikeCoordinator {
    private let api: any LikesAPI
    private var debounce: [String: Task<Void, Never>] = [:]
    private var sending: Set<String> = []

    init(api: any LikesAPI) { self.api = api }

    func tap(_ post: PostState) {
        post.pendingLiked = !post.liked            // UI updates in this frame
        debounce[post.id]?.cancel()                // stops the timer, never a request already sent
        debounce[post.id] = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400)) // coalesce rapid taps
            guard !Task.isCancelled, let self else { return }
            self.debounce[post.id] = nil
            await self.sync(post)
        }
    }

    /// One request per post at a time, so an older PUT does not race a newer DELETE.
    private func sync(_ post: PostState) async {
        guard sending.insert(post.id).inserted else { return } // the running loop sees the new intent
        defer { sending.remove(post.id) }
        var outcomeUnknown = false
        while let desired = post.pendingLiked {
            if desired != post.serverLiked || outcomeUnknown { // else: tapped back to where we started
                do {
                    let result = try await api.setLiked(desired, postId: post.id)
                    post.applyServer(liked: result.liked, count: result.count, version: result.version)
                    outcomeUnknown = false
                } catch {
                    outcomeUnknown = true // a timed-out request may still have reached the server
                }
            }
            // After a failure this falls back to the server values; a light toast is enough for a like.
            if post.pendingLiked == desired { post.pendingLiked = nil } // keep newer taps
        }
    }
}
```

### Video autoplay with one reused player

```swift
import AVFoundation
import UIKit
import Observation

@MainActor @Observable
final class FeedAutoplay {
    let player = AVPlayer()
    private(set) var activePostId: String?   // the cell with this ID attaches `player` to its layer
    @ObservationIgnored var isLowDataMode = false   // set from NWPathMonitor (path.isConstrained)
    @ObservationIgnored private var candidateId: String?
    @ObservationIgnored private var dwell: Task<Void, Never>?

    init() {
        player.isMuted = true
        // Muted autoplay must not stop the user's music.
        try? AVAudioSession.sharedInstance().setCategory(.ambient)
    }

    /// Called on scroll with the visible fraction of each video cell.
    func visibilityChanged(_ fractions: [String: Double], videoURLs: [String: URL]) {
        let candidate = fractions
            .filter { $0.value >= 0.6 && videoURLs[$0.key] != nil }
            .max { $0.value < $1.value }?.key
        guard candidate != candidateId else { return } // same cell still leads: let its dwell run
        candidateId = candidate
        dwell?.cancel()
        player.pause()
        activePostId = nil
        guard let postId = candidate, let url = videoURLs[postId], autoplayAllowed else { return }
        dwell = Task {
            try? await Task.sleep(for: .milliseconds(250)) // no autoplay during a fling
            guard !Task.isCancelled else { return }
            let item = AVPlayerItem(url: url)              // HLS with a low variant
            item.preferredForwardBufferDuration = 3        // feed clips are short and often skipped
            player.replaceCurrentItem(with: item)
            player.play()
            activePostId = postId
        }
    }

    func stopAll() {   // scroll to detail, app resigns active, memory warning
        dwell?.cancel()
        player.pause()
        player.replaceCurrentItem(with: nil)
        candidateId = nil
        activePostId = nil
    }

    private var autoplayAllowed: Bool {
        UIAccessibility.isVideoAutoplayEnabled && !isLowDataMode
            && !ProcessInfo.processInfo.isLowPowerModeEnabled
    }
}
```

### Background upload manager

```swift
import Foundation
import UIKit

enum UploadEvent: Sendable {
    case progress(uploadId: String, fraction: Double)
    case finished(uploadId: String)
    case failed(uploadId: String, resumeData: Data?)
}

final class UploadManager: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    static let sessionIdentifier = "com.example.photos.uploads"

    private var session: URLSession!                    // set once in init
    private let events: @Sendable (UploadEvent) -> Void // forwards into the Publishing actor
    private let drain: @Sendable () async -> Void       // returns when those events are saved and ready posts published
    @MainActor var systemCompletionHandler: (() -> Void)?

    init(events: @escaping @Sendable (UploadEvent) -> Void, drain: @escaping @Sendable () async -> Void) {
        self.events = events
        self.drain = drain
        super.init()
        let configuration = URLSessionConfiguration.background(withIdentifier: Self.sessionIdentifier)
        configuration.isDiscretionary = false           // the user is waiting
        configuration.sessionSendsLaunchEvents = true   // relaunch us when tasks finish
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    func upload(file: URL, to destination: URL, uploadId: String) {
        var request = URLRequest(url: destination)
        request.httpMethod = "PUT"
        let task = session.uploadTask(with: request, fromFile: file) // must be a file
        task.taskDescription = uploadId                             // survives relaunch
        task.resume()
    }

    func resume(with resumeData: Data, uploadId: String) {       // iOS 17+
        let task = session.uploadTask(withResumeData: resumeData)
        task.taskDescription = uploadId
        task.resume()
    }

    // MARK: URLSessionTaskDelegate

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                    totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard let id = task.taskDescription, totalBytesExpectedToSend > 0 else { return }
        events(.progress(uploadId: id, fraction: Double(totalBytesSent) / Double(totalBytesExpectedToSend)))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let id = task.taskDescription else { return }
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        if error == nil, (200..<300).contains(status) {
            events(.finished(uploadId: id))
        } else {
            events(.failed(uploadId: id, resumeData: (error as? URLError)?.uploadTaskResumeData))
        }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        Task { @MainActor in
            await self.drain() // keep it short: background time is limited
            // Lets the system take a new snapshot and suspend the app again.
            self.systemCompletionHandler?()
            self.systemCompletionHandler = nil
        }
    }
}

// In the app delegate (also needed in SwiftUI apps via UIApplicationDelegateAdaptor):
// func application(_ application: UIApplication,
//                  handleEventsForBackgroundURLSession identifier: String,
//                  completionHandler: @escaping () -> Void) {
//     uploadManager.systemCompletionHandler = completionHandler // same identifier, same session
// }
```

## Pitfalls and interview traps

> [!TRAP]
> **"We cache all images in memory for smooth scrolling."** Decoded images are width x height x 4 bytes; a few dozen full-width photos are hundreds of MB, and the app is terminated by jetsam with no crash report. Cache compressed bytes on disk, decoded images at display size in a byte-bounded `NSCache`, and trim on memory warnings and backgrounding.

> [!TRAP]
> **Offset pagination for a ranked feed.** New posts shift offsets, so users see repeats or miss posts. Use an opaque cursor tied to a ranking session and still de-duplicate by ID on the client.

> [!TRAP]
> **A like endpoint that toggles.** A retried toggle undoes the like, and two quick taps race. Send the desired state (`PUT` or `DELETE`), coalesce taps, and reconcile with the server's returned state.

> [!TRAP]
> **Uploading with a default `URLSession` and `Data`.** The upload stops when the app is suspended, and a 500 MB video loaded as `Data` is a memory spike. Transcode to a file, upload from the file with a background session, and handle the relaunch callback.

> [!WARNING]
> **An `AVPlayer` per cell.** It works in the simulator and fails on devices: decoder contention, memory growth, and audio interruptions. Use one shared player, a dwell before play, and poster frames.

Other misses:

- Setting `UIImage(named:)` or `UIImage(data:)` on the main thread for large images.
- Loading the next page only when the last cell appears, so every page boundary stalls.
- Reloading the whole list when a like count changes instead of observing the post or reconfiguring the item.
- Ignoring Low Data Mode, Low Power Mode and the accessibility autoplay setting.
- Forgetting the reused-cell race, so old images appear in new posts on slow networks.

## Interview questions

### Q1. How do you paginate a ranked feed?

With an opaque cursor that the server ties to a ranking session. The server ranks once per session and serves consistent pages from it, so new posts arriving at the top do not shift what the next page returns. The client sends back the cursor, never an offset, and still de-duplicates by item ID, and organic posts by post ID, because ranking services occasionally re-serve items. The next page is requested about five items before the end so the load is hidden. Pull to refresh, or tapping the "New posts" pill, starts a new session; nothing else replaces content above a user who has scrolled down.

### Q2. How much memory does a feed image take, and what does that mean for your design?

Decoded size is width times height times 4 bytes. A full-width 4:5 photo on a 3x iPhone is about 1179 by 1474 pixels, roughly 7 MB, while the compressed file is 120 to 250 KB. So I keep compressed bytes on disk with an LRU cap, decode only at display size using ImageIO downsampling, and keep decoded images in an `NSCache` bounded by a byte cost derived from `os_proc_available_memory()`. On memory warnings and on backgrounding I trim the decoded cache. Without this, the app is terminated by jetsam after a few minutes of scrolling, and the crash reporter shows nothing.

### Q3. Walk me through your image pipeline.

A cell asks for an image at a target pixel size. The pipeline first checks a decoded memory cache synchronously, so cells scrolled back show instantly. On a miss, an actor checks whether the same request is in flight and joins it, so ten cells asking for one avatar cause one download. Otherwise it reads the disk cache or downloads with a priority (high for visible, low for prefetch), writes the bytes to disk, and decodes and downsamples on a `@concurrent` function with `kCGImageSourceShouldCacheImmediately` so decoding does not happen lazily on the main thread at first draw. The result goes into the memory cache with its byte cost. The CDN serves HEIC or AVIF at bucketed widths for good cache hit rates.

### Q4. How do you stop the wrong image appearing in a reused cell?

The cell stores its load task and the request it represents. `prepareForReuse` cancels the task, clears the request and the image. When a load finishes, the cell checks that the task is not cancelled and that its current request still equals the one it loaded before assigning the image. Without the check, a slow response for the previous post can arrive after the cell was configured for a new post and overwrite the correct image. The shared download itself is not cancelled, because another cell may be waiting for it.

### Q5. How does prefetching work and when do you turn it off?

Three layers: the next page of metadata five items before the end; images for upcoming cells via `UICollectionViewDataSourcePrefetching`, started at low priority and cancelled in `cancelPrefetchingForItemsAt` when the user reverses; and the first seconds of the next video, by preparing its asset or a small forward buffer. Distances depend on the network: generous on Wi-Fi, small on cellular, visible-only in Low Data Mode reported by `NWPath.isConstrained`, and reduced in Low Power Mode. The numbers live in remote config so they can be tuned per device class.

### Q6. How do you implement video autoplay in a scrolling feed?

One shared `AVPlayer` owned by a main-actor controller, with cells only hosting an `AVPlayerLayer`. On scroll I compute each video cell's visible fraction, and the largest above about 60 percent becomes active after a 250 ms dwell, so flings do not start videos. The cell shows a poster until `isReadyForDisplay`. HLS with a low first variant and a few seconds of forward buffer gives fast starts. Playback is muted under the `.ambient` audio category so music continues; unmuting switches to `.playback`. Autoplay is off when the accessibility setting disables it, in Low Power Mode and in Low Data Mode, and the player item is released when nothing is active.

### Q7. How do optimistic likes stay correct?

Each post's state holds the server values and a pending intent; the UI shows the intent if present. A tap flips the intent immediately. A per-post debounce of about 400 ms coalesces rapid taps into one request for the final state, or none if it matches the server. The request sets state with `PUT` or `DELETE`, so retries are harmless. The response becomes the new server state, and the intent is cleared only if it still equals what was sent. Only one request per post is in flight, and a new tap never cancels it, so requests cannot overtake each other. On failure the intent is cleared so the UI falls back to the last server state. Feed refreshes update server values without touching intents and are ignored if their version is older, so a refresh never undoes a tap.

### Q8. Why separate item IDs from post IDs?

Because they identify different things. The list is a sequence of slots, and the same post can legitimately appear in two slots (organic and promoted), or a slot can be an ad or a suggestion with no post. The diffable data source uses item IDs for structure. The state of a post, such as likes, lives once per post ID in a normalised store that every screen reads. Changing a like then updates one observable object, the visible cells reading it re-render, and the snapshot is not touched. It also keeps memory flat when the same post is shown on several screens.

### Q9. How do you make a 3-minute video upload reliable?

Load it from the picker as a file, never as `Data`. Transcode to 1080p HEVC or H.264 with `AVAssetExportSession`; on iOS 26 a user-started export can continue as a `BGContinuedProcessingTask`. Create a pending post with a client post ID, request an upload slot, and upload from the file using a background `URLSession`, which runs in a system daemon while the app is suspended or even terminated by the system. Use resumable uploads (supported by `URLSession` from iOS 17 when the server implements the protocol) or chunked multipart so a drop does not restart from zero. When it finishes, publish the post with the client post ID as idempotency key. A user force-quit cancels transfers, so the pending record resumes them on next launch.

### Q10. What happens when a background upload finishes while the app is not running?

The system relaunches the app in the background and calls `application(_:handleEventsForBackgroundURLSession:completionHandler:)`. The app stores the completion handler and recreates the background session with the same identifier; the session then delivers the delegate callbacks for the finished tasks, which I match to records through `taskDescription`. After the last event, `urlSessionDidFinishEvents(forBackgroundURLSession:)` is called, and once my records are saved I call the stored handler on the main thread so the system can update the snapshot and suspend the app. With a different identifier the events never arrive; forgetting to call the handler means the system is never told that the app is done.

### Q11. How do you keep the feed fresh without disrupting the user?

The first pages are cached on disk and shown instantly on cold start, then refreshed. While the feed is open, the app asks a cheap endpoint how many new items exist on foreground and every few minutes. If the user is at the top and idle, it swaps in the new session; otherwise it shows a "New posts" pill and only scrolls and swaps when tapped. Counts on visible posts refresh in batches when older than a few minutes. Images are immutable by URL, so they never need revalidation; signed URLs for private content are refreshed when they expire.

### Q12. UIKit or SwiftUI for the main feed?

On iOS 17 either works, and I would choose by control needed. `UICollectionView` with compositional layout and diffable data sources gives explicit prefetching, explicit cell reuse, and precise control over when video players attach, which matters for memory and smoothness in a heavy media feed. SwiftUI's `LazyVStack` is simpler and fine for lighter feeds, but has no prefetching API, less control over reuse, and demands care with view identity and work in `body`. A common pattern is a UIKit feed hosted in a SwiftUI app, with SwiftUI cells via `UIHostingConfiguration` where they are cheap enough.

### Q13. How would you detect and fix scroll hitches?

Measure first: the Hitches instrument locally, `XCTOSSignpostMetric.scrollingAndDecelerationMetric` in XCTest performance tests on a fixed data set, and `MXAnimationMetric` hitch ratios from MetricKit in the field, segmented by device class and release. Typical causes are synchronous image decoding, expensive Auto Layout in self-sizing cells, attributed string creation during configuration, and main-actor work triggered by observation. Fixes are downsampling off the main actor, precomputed sizes from aspect ratios, cached captions, and limiting what each cell observes. The hitch rate becomes a release gate in the phased rollout.

### Q14. What would you monitor after shipping a new feed?

Time to first post on cold and warm starts, hitch rate by device class, image time to display and cache hit rates, video start time, stall rate and percent of autoplays watched past 3 seconds, like revert rate, upload success rate and time to publish, memory terminations and footprint from MetricKit, unknown item kinds by version, and engagement metrics from the experiment. All split by app version, device class and network type, with alerts on hitches, memory terminations and upload failures during the phased release, and kill switches for autoplay and preloading.

## Recap

- The server ranks; the client renders by cursor and ranking session, de-duplicates, and never reorders content above the user.
- Items identify slots; posts are normalised observable objects shared by every screen.
- A decoded full-width photo is about 7 MB: downsample at decode time off the main actor and bound the memory cache by bytes.
- Pipeline: synchronous memory hit, in-flight de-duplication, disk cache, priority, `@concurrent` decode, byte-cost `NSCache`.
- Cancel in `prepareForReuse` and check the request before assigning an image.
- Prefetch three layers, with distances set by network, power and remote config.
- One reused `AVPlayer`, dwell before play, muted with `.ambient`, posters until ready.
- Likes: pending intent over server state, coalesced, set-not-toggle, reconciled with the response.
- Uploads: file-based, transcoded, background `URLSession`, resumable or chunked, publish with an idempotency key, relaunch handshake handled.
- Measure time to first post, hitches, image and video timings, upload success and memory terminations.
