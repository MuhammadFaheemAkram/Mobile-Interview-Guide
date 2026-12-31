---
title: "Design a Photo Gallery with Background Backup"
summary: A Google Photos style app covering media permissions including limited access, indexing and change tracking, thumbnails and grid performance for tens of thousands of items, content hashing and deduplication, resumable background uploads on iOS and Android, progress, retries, quotas and privacy.
level: senior
tags: [system-design, media, photos, uploads, background-work, permissions, isolates, performance]
checked: 2026-12-23
---

## Overview

> "Design a photo gallery and backup app, a lightweight Google Photos. It shows all photos and videos on the device in a fast, scrollable grid, merged with photos already in the cloud. It backs up new photos automatically in the background, never uploads the same photo twice, shows backup progress, and respects storage quotas and privacy. Focus on the mobile client."

This prompt is about **large local data sets and long-running background work**. A heavy user has tens of thousands of photos; the first backup can take days; uploads must survive app kills, network changes and OS background limits; and the gallery must scroll at full frame rate through 30,000 thumbnails. It also tests platform knowledge that interviewers love to probe: photo permissions with limited access on both platforms, where originals actually live (iCloud), what each OS allows in the background, and how to avoid running out of memory with images.

The core idea: **a local media index in a database drives the UI and the backup queue; the operating systems provide thumbnails and background transfers; content hashes give every photo a stable identity across devices and reinstalls.**

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption |
| --- | --- | --- |
| Library size? | Indexing strategy, grid layout, initial backup duration | Median 5,000 items, heavy users 30,000 to 100,000 |
| Videos included? | Size, background transfer, cellular policy | Yes; videos back up on Wi-Fi by default |
| Original quality or compressed? | Storage quotas, client or server re-encoding | User choice: original, or storage saver (server re-encodes) |
| Automatic backup or manual? | Needs broad library access and background work | Automatic, with manual "back up now" |
| Cloud browsing of photos not on this device? | Merged timeline, pagination from server | Yes |
| End-to-end encryption? | Server cannot make thumbnails or deduplicate across users | No by default; discuss as a variant |

### Functional requirements

1. Request and handle photo permissions, including limited access.
2. Show a date-grouped grid of local and cloud items, with fast scrolling and a date scrubber.
3. Full-screen viewer with zoom, video playback, details.
4. Automatic backup of new and existing items, with Wi-Fi only and charging-only options.
5. Never upload duplicates; detect items already in the cloud.
6. Backup status globally and per item; pause, resume, retry.
7. Storage quota awareness; "free up space" by removing backed-up originals from the device.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Grid first paint | Under 500 ms after launch from the local index |
| Scrolling | Full frame rate with 30,000 items, thumbnails appear within 100 ms when scrolling normally |
| New photo backup | Backed up within minutes on Wi-Fi when the app is in use, within hours otherwise |
| Reliability | No photo is lost or uploaded twice; uploads resume from the last committed byte |
| Battery | Bulk backup prefers charging; no measurable drain when idle |
| Privacy | Least privilege, location metadata handled explicitly, nothing logged that identifies photos |

### Back-of-envelope numbers

Assumptions:

- A heavy library: 30,000 photos at about 3 MB average (HEIC 1.5 to 2.5 MB, JPEG 3 to 5 MB) plus 1,500 videos at about 100 MB per minute of 1080p. Photos alone are **about 90 GB**.
- At 20 Mbps upstream, 90 GB takes about 10 hours of continuous uploading; at 5 Mbps, about 40 hours. **Initial backup spans days of opportunistic background time**, so it must be resumable and prioritised.
- Grid: 4 columns on a 360 dp wide phone gives 90 dp cells, about 270 physical pixels at 3x. A 256 to 360 px thumbnail is 15 to 30 KB as JPEG and **about 0.3 to 0.5 MB decoded**.
- Visible cells: 4 columns x 8 rows = 32, so about 16 MB of decoded thumbnails on screen. A fast fling passes 50 to 100 cells per second, so thumbnails must come from a fast source, not from decoding originals.
- Index rows: about 500 bytes per item, so 30,000 items is about 15 MB of database. Easy.
- Hashing 90 GB with SHA-256 is real CPU work: hundreds of MB per second in native code with hardware acceleration, slower in pure Dart. Hash lazily, just before upload, and in bulk while charging.

### Out of scope

Face and object recognition, editing, sharing and shared albums (mentioned briefly), server storage design.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["Flutter app"]
    UI["Grid, viewer, backup settings"]
    ST["State holders"]
    IDX["Media index: drift"]
    SRC["Local media source: PhotoKit and MediaStore"]
    CHG["Change tracker"]
    TH["Thumbnail provider and caches"]
    BQ["Backup queue and scheduler"]
    HS["Hasher: isolate or native"]
    EXP["Original exporter"]
    TX["Transfer engine: background URLSession and WorkManager"]
  end
  UI --> ST --> IDX
  SRC --> CHG --> IDX
  UI --> TH --> SRC
  TH --> CDN["Thumbnail CDN for cloud items"]
  IDX --> BQ --> EXP --> HS --> TX
  BQ --> DD["Dedup check API"]
  TX --> UP["Resumable upload API and blob storage"]
  UP --> PROC["Server processing: thumbnails, transcoding"]
  IDX --> META["Cloud metadata API: library sync by cursor"]
  BQ --> QUOTA["Quota service"]
```

What to say while drawing:

- **The media index** joins three things per item: the local asset (if any), the cloud item (if any), and the backup state. The grid and the backup queue both read it.
- **The change tracker** keeps the index in sync with the device library incrementally, using each OS's change history.
- **Thumbnails** come from the OS for local items and from the CDN for cloud-only items.
- **The transfer engine** is native and file-based so the OS can continue uploads when the app is suspended.
- **The content hash** links local assets to cloud items, which is how deduplication and the merged timeline work.

## How it works under the hood

### Permissions and access to the library

**iOS (PhotoKit)**:

- A backup app needs read access to the library: `NSPhotoLibraryUsageDescription` in Info.plist and an authorization request for read and write access. Possible results include not determined, denied, restricted, authorized and, since iOS 14, **limited**, where the user selected specific photos.
- With **limited access**, the app sees only the selected assets. Automatic backup of "everything" is impossible; the app should say so plainly, back up the selected items, and offer a button that presents the system's limited-library picker so the user can change the selection. Do not repeatedly nag for full access.
- For one-off picking (attach a photo to a post), the system photo picker runs out of process and needs **no library permission at all**. Use it whenever you do not need the whole library.
- **Add-only** access exists for apps that only save photos.

**Android**:

- Android 13 (API 33) and later: `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO` replace the old storage permission for media. Android 14 (API 34) adds **partial access** with `READ_MEDIA_VISUAL_USER_SELECTED`, the counterpart of iOS limited access: the user can grant only selected photos, and the app must handle that state and let the user change the selection.
- Android 12 and lower: `READ_EXTERNAL_STORAGE`.
- **Location metadata**: since Android 10, EXIF location is redacted unless the app holds `ACCESS_MEDIA_LOCATION`. A gallery that shows a map of photos needs it; a backup app that wants to preserve originals byte for byte needs it too, and must open the file through `MediaStore.setRequireOriginal`, or the uploaded copy loses its location.
- The **Android photo picker** requires no permission, is available on recent versions and backported to older ones through Google Play services, and Google Play's policy expects apps that only need occasional access to use it. Broad media permissions are for apps whose core function needs the library, such as galleries and backup apps, and require a declaration in Play Console.

**Flutter**: `photo_manager` wraps PhotoKit and MediaStore, reports a permission state that includes limited access, pages through assets, and fetches thumbnails (through PhotoKit on iOS and Glide on Android); `image_picker` covers picker-only flows. Anything performance critical (bulk export, hashing, transfers) is better done in native code behind a typed interface.

**UX**: show a short explanation screen before the system dialog, handle denial with a path to Settings, and treat limited access as a normal, supported mode.

### Indexing and change tracking

- **Initial scan**: page through the library (for example 500 assets per page) sorted by creation date and insert into the index. Save the change token or generation **before** the scan starts, so changes made during it are replayed afterwards. Each row holds: local ID, creation and modification dates, media type, pixel size, duration, file size if cheap to get, favourite flag, and backup state. Show the grid as soon as the first page is in; continue in the background.
- **Incremental changes, iOS**: register a library change observer while the app runs. Across launches, iOS 16+ provides **persistent change tokens**: store the token, and on next launch fetch the inserted, updated and deleted asset identifiers since that token instead of rescanning. An expired token means a full rescan.
- **Incremental changes, Android**: MediaStore keeps **generation numbers** (`GENERATION_ADDED`, `GENERATION_MODIFIED`, Android 11+). Store the last seen generation and query for rows with higher generations. Deleted rows never show up in that query, so also compare the set of IDs with the index; the MediaStore version string changes when the database is rebuilt, which signals that a full rescan is needed. A `ContentObserver` covers changes while the app runs.
- **Local IDs are not identities**: iOS local identifiers are per device; Android MediaStore IDs can change after a media rescan. The index keys local assets by local ID, but the **content hash** is what links an asset to its cloud copy.
- **Cloud side**: the cloud library syncs by cursor (`GET /library/changes?cursor=`), returning items added, updated and trashed on other devices, with their content hashes. The index joins local and cloud rows by hash.

### Thumbnails

- **Local items: use the OS thumbnail pipeline.** PhotoKit's caching image manager produces thumbnails at a target size and supports pre-caching assets that are about to appear; Android's `ContentResolver.loadThumbnail` (API 29+) returns thumbnails from MediaStore's cache. These are fast because the OS already maintains them, which matters during a 100-cells-per-second fling.
- **Cloud-only items**: thumbnails from the CDN at bucketed sizes (for example 256 and 512), cached on disk with an LRU cap.
- **Two-step quality**: during a fast fling, request small thumbnails (around 128 px) and upgrade visible cells to the cell size when the scroll settles.
- **Cancellation**: a cell that scrolls out before its thumbnail arrives cancels or ignores the result, so the decode and channel work are not wasted and late results never land in the wrong cell.
- **Memory**: decode at cell size; keep the decoded image cache bounded (a few hundred thumbnails is 100 MB or more at 0.5 MB each, so the budget is lower than you think); keep encoded thumbnail bytes in a small in-memory LRU (20 KB each, so 500 of them are 10 MB) so re-decoding is cheap.
- **Generating our own thumbnails**: needed for upload previews, for formats the OS does not thumbnail, or for the server-less variant (E2EE). Run it off the UI isolate with `Isolate.run`. Pure Dart decoders are fine for JPEG and PNG but slow and incomplete for HEIC and video, so those go through native APIs (ImageIO and AVFoundation on iOS, `ImageDecoder` and `MediaMetadataRetriever` on Android).

### Grid performance

- **Fixed-size cells**: a `SliverGrid` with a fixed cross-axis count lays out in constant time per item and lets the scroll position of any index be computed directly. That makes a **date scrubber** cheap: the offset of a month section is computable from item counts, without building anything.
- **Sections**: group by month (or day when zoomed in) with sticky headers; with thousands of days, per-day slivers become heavy, so either group by month or implement one custom sliver that knows section offsets.
- **Windowed data**: the grid asks the index for windows of items (for example 300 at a time) around the visible range; the index query is indexed by creation date, so it is fast.
- **Cheap cells**: a thumbnail, and small overlays (video duration, favourite, backup state). Selection state lives in a `Set` of IDs in the state holder; selecting one cell rebuilds that cell only.
- **Pinch to change columns** keeps the item under the focal point in place by recomputing the offset for that index.
- **Viewer**: a `PageView` that loads the full-resolution image for the current page and neighbours only, decoding at screen size and switching to tiled or full resolution only when zoomed.

### The backup pipeline

```mermaid
flowchart LR
  Q["Queued"] --> E["Export original to temp file"]
  E --> H["Hash"]
  H --> D["Dedup check"]
  D --> S["Already in cloud: backed up"]
  D --> U["Upload chunks"]
  U --> F["Finalize and verify hash"]
  F --> B["Backed up"]
  E --> X["Failed with reason"]
  U --> X
  X --> Q
```

**Export the original**:

- On iOS, the original may **not be on the device**: with iCloud Photos "Optimize Storage", only a reduced version is local and the original is in iCloud. Exporting the resource requires network access permission in the request and may download hundreds of MB. Handle progress, failures and cellular policy for this step too.
- Live Photos consist of two resources (a still image and a paired video); edited photos have an original and a current rendition. Decide which to back up (usually the current rendition plus the original for edits, and both Live Photo resources) and record them as one logical item.
- On Android, the original is the file behind the content URI; stream it rather than copying when possible.

**Hash**:

- SHA-256 over the exported bytes, streamed in chunks so memory stays flat, in a background isolate or natively. The hash is computed **just before upload**, not for the whole library on first launch, except in a bulk "match existing cloud library" phase that runs while charging.

**Deduplicate**:

- Batch ask the server which hashes it already has for this user (for example 100 per request). Items already present become "backed up" without uploading a byte. This handles reinstalling the app, a new phone with the same photos, and a second copy of the same file.
- This is **exact** deduplication. Near-duplicates (bursts, re-encoded copies, screenshots of the same thing) need perceptual hashing, which is a separate server-side feature for suggestions, not for backup identity.

**Upload**:

- Create an upload session with hash, size and type; the session is keyed by hash, so creating it twice returns the same session (idempotent).
- Upload in chunks (for example 8 MB) with offsets. On resume, ask the server for the committed offset and continue. Protocols such as tus or the cloud providers' resumable uploads work this way.
- Finalize: the server verifies the hash, creates the media item, generates its own thumbnails and transcodes video, and returns the cloud item, which the index joins to the local asset.

**Ordering and concurrency**:

- Newest first: users care most that today's photos are safe.
- Photos before videos; videos on Wi-Fi only by default.
- 2 to 3 concurrent uploads on Wi-Fi, 1 on cellular when allowed.
- Pause on low power mode or battery saver, on serious thermal state, and when the user is on a metered network against their settings.

### Background execution on iOS and Android

**iOS**:

- **Background `URLSession`** upload tasks from files are the backbone: the system performs the transfer even if the app is suspended or terminated by the system, and relaunches the app in the background to deliver completion events. If the user force-quits the app, its background transfers are cancelled, and the queue resumes at the next launch. Only file-based uploads are supported in background sessions, which is one more reason the pipeline exports to temp files and uploads in chunk files or whole files.
- **`BGProcessingTask`** for bulk work (exporting, hashing, creating sessions), typically run when the device is idle, often at night, and can require external power and network.
- **`BGAppRefreshTask`** for short checks: index new photos via persistent change tokens and enqueue them.
- **`BGContinuedProcessingTask`** (iOS 26) suits a user-initiated "Back up now", continuing after the user leaves the app with system-visible progress.
- **Background Resource Upload extension** (PhotoKit, iOS 26.1+, with a new async protocol in iOS 27): Apple's own answer for photo backup. The system calls a native extension, which creates upload jobs for library assets, and performs the uploads itself. It needs full library access.
- Background time is granted at the system's discretion, based on usage, battery and conditions. A photo backup app that users open rarely gets little time, which is why many such apps also back up while in the foreground and ask users to open them occasionally.

**Android**:

- **WorkManager** with constraints (network type, battery not low, optionally charging) for automatic backup, as a unique work chain so jobs do not duplicate.
- **Content URI triggers**: WorkManager can start work when the MediaStore image or video URIs change, so a new photo triggers indexing and backup without polling.
- **Long transfers**: long-running work with a foreground notification, or, for user-initiated transfers on Android 14+, **user-initiated data transfer jobs**. Be aware that Android 15 limits how long data sync foreground services may run per day, so do not design around an always-on foreground service.
- Doze and app standby buckets delay work for rarely used apps; respect them rather than fight them.

**Flutter specifics**:

- Uploads that must survive the app being suspended are performed by **native transfer mechanisms**, either through a plugin that wraps background URLSession and WorkManager (for example `background_downloader`, which supports uploads) or through your own plugin with Pigeon or FFIgen and JNIgen bindings.
- **Who owns the queue state?** Native code completes transfers while Dart is not running. Either the native layer writes completion results into the same SQLite database (shared file, careful schema ownership), or it keeps its own small task store and Dart reconciles it into the index on next launch or background wake. The second is simpler and avoids two writers on one schema.
- Background Dart work (indexing, enqueueing) runs in a headless engine via a background task plugin; keep it lean and independent of the UI.

> [!SENIOR]
> The senior point is that you design for the time the OS actually gives you, not the time you want. Measure granted background time and capture-to-backup latency per platform, make every step checkpointed so a few seconds of execution still moves the queue, and use the foreground well: a user who opens the app for 30 seconds should see visible backup progress.

### Progress UI

- **Global status** in one line: "Backing up 1,240 of 31,500, about 12 GB left", "Paused: waiting for Wi-Fi", "Paused: low battery", "Backup complete", "Storage full".
- **Counts from SQL**: aggregate counts by backup state with a single indexed query, observed reactively, rather than summing in Dart over 30,000 objects.
- **Per item**: a small badge in the grid (cloud done, uploading, waiting, failed) and a progress ring in the viewer for the current item.
- **Byte progress** from transfer callbacks, throttled to a few updates per second to avoid rebuild storms.
- **Android**: the foreground or job notification shows progress; on iOS, `BGContinuedProcessingTask` shows system progress for user-initiated runs.
- **Explain waits honestly**: users forgive "waiting for Wi-Fi"; they do not forgive a stuck 99 percent.

### Retries and failure handling

| Failure | Classification | Action |
| --- | --- | --- |
| Network loss, timeout, 408, 429, 5xx | Transient | Retry with exponential backoff and jitter; resume from committed offset |
| 401 | Auth | Refresh the token once; ask the user to sign in only if the refresh token is rejected, otherwise treat it as transient |
| Upload session expired (404 or 410) | Session | Create a new session for the same hash and start again |
| Quota exceeded | Account | Pause all uploads, notify, offer storage saver or plan options |
| File too large or unsupported | Permanent | Skip with a visible reason |
| Asset deleted locally before upload | Permanent | Remove from queue |
| iCloud original download failed | Transient, may need network | Retry later; respect cellular setting |
| Hash mismatch on finalize | Data corruption | Restart the upload from zero once, then mark failed and report |

Plus a **circuit breaker**: after many consecutive transient failures across items, stop trying for a while instead of draining the battery against a dead network or a failing backend.

### Storage quotas

- **Server quota**: the client fetches remaining quota and the server rejects uploads that exceed it. Before starting a large batch, estimate the bytes needed and warn early ("You have 2 GB left; backing up everything needs 14 GB").
- **Storage saver mode**: the server re-encodes to a smaller size after upload, or the client uploads a re-encoded version; the server option keeps clients simpler and allows changing the policy without a release, at the cost of uploading full size first.
- **Free up device space**: delete local originals that are verified as backed up (cloud hash matches, the cloud item is not in the trash, the local file has not changed since). Both platforms show a system confirmation dialog by default (PhotoKit change requests on iOS, a MediaStore delete request on Android 11+); only Android 12+ lets the user waive it, with the special `MANAGE_MEDIA` access. On iOS, warn the user: with iCloud Photos on, deleting removes the photo from iCloud and all their devices, and space is freed only when Recently Deleted is emptied.
- **App's own storage**: temp export files are deleted after upload; the launch clean-up removes only files that no queue row still needs; the thumbnail disk cache has a cap; the index is small.

### Privacy and security

- **Least privilege**: the picker for one-off flows, full access only for the backup feature, limited access supported.
- **Location**: preserve it in backups (the user's own data) but strip location by default when creating share links, and make it visible in the share flow.
- **No identifying logs**: do not log file names, hashes tied to users, or EXIF data to analytics.
- **Transport and storage**: TLS, signed and expiring CDN URLs for thumbnails and originals, encryption at rest on the server.
- **E2EE variant**: if originals are encrypted on the device with per-file keys, the server can no longer generate thumbnails or transcode, so the client uploads encrypted thumbnails too; deduplication only works per user and needs care, because deterministic encryption of identical files (convergent encryption) reveals that two users hold the same file.
- **Sensitive content** such as faces is out of scope here, but face grouping is regulated as biometric processing in some jurisdictions, which is a reason it is opt-in and region-dependent.

### Observability

| Metric | Why |
| --- | --- |
| Percentage of library backed up, by user cohort and platform | The product's core promise |
| Time from capture to backed up, p50 and p95 | Detects background scheduling problems |
| Upload throughput and bytes retried | Network and resume efficiency |
| Failure reasons by type and app version | Prioritise fixes |
| Dedup hit rate | Validates hashing and saves bandwidth |
| iCloud export failures and durations | A common silent blocker on iOS |
| Background task runs and granted time per day | Shows whether the OS is giving us time |
| Permission state distribution: full, limited, denied | Product and UX decisions |
| Grid slow frames, thumbnail latency, OOM terminations | Gallery performance |

### Testing

- A **fake media source** that synthesises a 50,000-item library with realistic date distribution, used for grid performance tests and index logic.
- State machine tests for the backup queue, including every failure classification and resume.
- Fault injection for the upload protocol: drop connections mid-chunk, return wrong offsets, expire sessions.
- Patrol tests for permission flows: full, limited, denied, and changing the limited selection.
- Device tests for background behaviour on real devices: lock the phone, kill the app, switch networks, and confirm uploads resume.
- Large-library performance tests in profile mode with frame timings recorded in CI.

## Code examples

### Permission handling including limited access

```dart
import 'package:photo_manager/photo_manager.dart';

enum LibraryAccess { full, limited, denied }

class LibraryPermission {
  Future<LibraryAccess> request() async {
    final state = await PhotoManager.requestPermissionExtend(
      requestOption: const PermissionRequestOption(
        // Also asks for ACCESS_MEDIA_LOCATION, so backups keep the EXIF location.
        androidPermission: AndroidPermission(type: RequestType.common, mediaLocation: true),
      ),
    );
    if (state.isAuth) return LibraryAccess.full;
    if (state == PermissionState.limited) return LibraryAccess.limited;
    return LibraryAccess.denied;
  }

  /// Lets the user change which photos the app can see, on both platforms
  /// where the OS supports a selected-photos mode.
  Future<void> changeSelection() => PhotoManager.presentLimited();

  /// For denied access the only path is the system settings screen.
  Future<void> openSettings() => PhotoManager.openSetting();
}
```

### Paged initial indexing

```dart
import 'package:photo_manager/photo_manager.dart';

final class IndexedAsset {
  const IndexedAsset({
    required this.localId,
    required this.createdAt,
    required this.isVideo,
    required this.width,
    required this.height,
    required this.durationSeconds,
  });

  final String localId;
  final DateTime createdAt;
  final bool isVideo;
  final int width;
  final int height;
  final int durationSeconds;
}

abstract interface class MediaIndexWriter {
  Future<void> upsertLocal(List<IndexedAsset> assets); // one transaction per page
}

/// Streams the library into the index page by page, so the grid can render
/// the first page while the rest is still being scanned. A delete during the
/// scan shifts the pages, so compare IDs with the library once at the end.
Future<void> initialScan(MediaIndexWriter index, {int pageSize = 500}) async {
  final paths = await PhotoManager.getAssetPathList(
    type: RequestType.common, // images and videos
    onlyAll: true, // the "Recents" or "All" album only
    filterOption: FilterOptionGroup(
      orders: const [OrderOption(type: OrderOptionType.createDate, asc: false)], // newest first
    ),
  );
  if (paths.isEmpty) return;
  final all = paths.first;
  // Read the count every time: photos taken during the scan push others back.
  for (var page = 0; page * pageSize < await all.assetCountAsync; page++) {
    final assets = await all.getAssetListPaged(page: page, size: pageSize);
    await index.upsertLocal([
      for (final a in assets)
        IndexedAsset(
          localId: a.id,
          createdAt: a.createDateTime,
          isVideo: a.type == AssetType.video,
          width: a.width,
          height: a.height,
          durationSeconds: a.duration,
        ),
    ]);
  }
}
```

### Grid cell with an OS thumbnail and stale-result protection

```dart
import 'dart:async';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:photo_manager/photo_manager.dart';

/// Small LRU of encoded thumbnail bytes: cheap to keep, cheap to re-decode.
class ThumbnailBytesCache {
  ThumbnailBytesCache(this.capacity);
  final int capacity;
  final _map = <String, Uint8List>{};

  Uint8List? get(String key) {
    final value = _map.remove(key);
    if (value != null) _map[key] = value; // move to most recent
    return value;
  }

  void put(String key, Uint8List value) {
    _map.remove(key);
    _map[key] = value;
    if (_map.length > capacity) _map.remove(_map.keys.first);
  }
}

class GalleryCell extends StatefulWidget {
  const GalleryCell({super.key, required this.asset, required this.cache, required this.sizePx});

  final AssetEntity asset;
  final ThumbnailBytesCache cache;
  final int sizePx; // cell size in physical pixels

  @override
  State<GalleryCell> createState() => _GalleryCellState();
}

class _GalleryCellState extends State<GalleryCell> {
  Uint8List? _bytes;
  PMCancelToken? _request; // the load in progress, if any

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(GalleryCell oldWidget) {
    super.didUpdateWidget(oldWidget);
    final assetChanged = oldWidget.asset.id != widget.asset.id;
    if (assetChanged) _bytes = null;
    if (assetChanged || oldWidget.sizePx != widget.sizePx) _load();
  }

  @override
  void dispose() {
    _cancel();
    super.dispose();
  }

  void _cancel() {
    final request = _request;
    _request = null;
    // Best effort: photo_manager 3.12 cancels thumbnails on iOS and macOS only.
    if (request != null) unawaited(request.cancelRequest().catchError((_) {}));
  }

  Future<void> _load() async {
    _cancel(); // an older load must not win
    final cache = widget.cache;
    final key = '${widget.asset.id}@${widget.sizePx}';
    final cached = cache.get(key);
    if (cached != null) {
      setState(() => _bytes = cached);
      return;
    }
    final request = _request = PMCancelToken();
    final Uint8List? data;
    try {
      // PhotoKit on iOS, Glide on Android: far cheaper than sending the
      // original to Dart and decoding it there.
      data = await widget.asset.thumbnailDataWithSize(
        ThumbnailSize.square(widget.sizePx),
        quality: 80,
        cancelToken: request,
      );
    } catch (_) {
      return; // cancelled, deleted or unreadable: keep the placeholder
    }
    if (data == null) return;
    cache.put(key, data); // useful even if this cell has moved on
    // The cell may be showing another asset or size by now, or be disposed.
    if (!mounted || !identical(_request, request)) return;
    _request = null;
    setState(() => _bytes = data);
  }

  @override
  Widget build(BuildContext context) {
    final bytes = _bytes;
    final placeholder = Theme.of(context).colorScheme.surfaceContainerHighest;
    if (bytes == null) return ColoredBox(color: placeholder);
    // The bytes are already thumbnail-sized, so no cacheWidth is needed.
    return Image.memory(bytes, fit: BoxFit.cover, gaplessPlayback: true);
  }
}

class GalleryGrid extends StatelessWidget {
  const GalleryGrid({super.key, required this.assets, required this.cache});

  final List<AssetEntity> assets; // a window from the index
  final ThumbnailBytesCache cache;

  @override
  Widget build(BuildContext context) {
    const columns = 4;
    final cellLogical = MediaQuery.sizeOf(context).width / columns;
    final sizePx = (cellLogical * MediaQuery.devicePixelRatioOf(context)).round();
    return CustomScrollView(
      slivers: [
        SliverGrid.builder(
          // Fixed cells: constant-time layout and computable offsets for a scrubber.
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: columns,
            mainAxisSpacing: 2,
            crossAxisSpacing: 2,
          ),
          itemCount: assets.length,
          itemBuilder: (context, i) => GalleryCell(
            key: ValueKey(assets[i].id),
            asset: assets[i],
            cache: cache,
            sizePx: sizePx,
          ),
        ),
      ],
    );
  }
}
```

### Upload preview generated in a background isolate

```dart
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:image/image.dart' as img;

/// JPEG or PNG only: HEIC and video frames go through native decoders.
Future<Uint8List?> makePreview(String path, {int maxEdge = 512}) {
  return Isolate.run(() {
    final bytes = File(path).readAsBytesSync();
    final decoded = img.decodeImage(bytes);
    if (decoded == null) return null;
    if (decoded.width <= maxEdge && decoded.height <= maxEdge) {
      return bytes; // already small enough: never scale up
    }
    final resized = decoded.width >= decoded.height
        ? img.copyResize(decoded, width: maxEdge)
        : img.copyResize(decoded, height: maxEdge);
    return img.encodeJpg(resized, quality: 80);
  });
}
```

### Backup item state machine

```dart
sealed class BackupState {
  const BackupState();
}

final class NotQueued extends BackupState {
  const NotQueued();
}

final class Queued extends BackupState {
  const Queued(this.priority);
  final int priority; // newer photos get higher priority
}

final class Exporting extends BackupState {
  const Exporting();
}

final class Hashed extends BackupState {
  const Hashed(this.sha256, this.tempPath, this.size);
  final String sha256;
  // Relative: the absolute path of the iOS app container can change on update.
  final String tempPath;
  final int size;
}

final class Uploading extends BackupState {
  const Uploading(this.sha256, this.tempPath, this.sessionUrl, this.committedBytes, this.size);
  final String sha256;
  final String tempPath; // needed to resume after the app was killed
  final Uri sessionUrl;
  final int committedBytes;
  final int size;

  double get progress => size == 0 ? 0 : committedBytes / size;
}

final class BackedUp extends BackupState {
  const BackedUp(this.sha256, this.cloudId);
  final String sha256;
  final String cloudId;
}

final class Failed extends BackupState {
  const Failed(this.reason, {required this.retryable, this.attempts = 0});
  final String reason;
  final bool retryable;
  final int attempts;
}

String badgeFor(BackupState state) => switch (state) {
      NotQueued() => '',
      Queued() || Exporting() || Hashed() => 'Waiting',
      Uploading(:final progress) => '${(progress * 100).round()}%',
      BackedUp() => 'Backed up',
      Failed(retryable: true) => 'Will retry',
      Failed(:final reason) => 'Failed: $reason',
    };
```

### Batched deduplication check

```dart
abstract interface class DedupApi {
  /// Returns the subset of [hashes] that already exist for this user,
  /// mapped to their cloud item ids.
  Future<Map<String, String>> existing(List<String> hashes);
}

abstract interface class BackupStore {
  Future<List<({String localId, String sha256})>> hashedNotChecked({int limit});
  Future<void> markBackedUp(String localId, String sha256, String cloudId);

  /// Creates one upload per hash; a second local copy joins it.
  Future<void> markNeedsUpload(String localId, String sha256);
}

Future<int> runDedupPass(DedupApi api, BackupStore store) async {
  var skipped = 0;
  while (true) {
    final batch = await store.hashedNotChecked(limit: 100);
    if (batch.isEmpty) return skipped;
    final found = await api.existing([for (final b in batch) b.sha256]);
    for (final item in batch) {
      final cloudId = found[item.sha256];
      if (cloudId != null) {
        await store.markBackedUp(item.localId, item.sha256, cloudId); // zero bytes uploaded
        skipped++;
      } else {
        await store.markNeedsUpload(item.localId, item.sha256);
      }
    }
  }
}
```

### Resumable chunked upload (foreground path)

```dart
import 'dart:io';
import 'dart:math';

import 'package:http/http.dart' as http;

class UploadException implements Exception {
  UploadException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;

  /// The session expired: create a new one instead of retrying this URL.
  bool get sessionGone => statusCode == 404 || statusCode == 410;

  @override
  String toString() => 'UploadException: $message (status $statusCode)';
}

/// Offset-based resumable upload in the style of the tus protocol. The
/// background path uses the OS transfer service instead; this foreground
/// path shows the protocol.
class ResumableUploader {
  ResumableUploader(
    this._client, {
    this.chunkSize = 8 * 1024 * 1024,
    this.chunkTimeout = const Duration(minutes: 3), // slow cellular needs over a minute
  });

  final http.Client _client;
  final int chunkSize;
  final Duration chunkTimeout;

  Future<int> _committedOffset(Uri session) async {
    final response = await _client.head(session).timeout(const Duration(seconds: 30));
    if (response.statusCode != 200 && response.statusCode != 204) {
      throw UploadException('Offset query failed', statusCode: response.statusCode);
    }
    final offset = int.tryParse(response.headers['upload-offset'] ?? '');
    if (offset == null) throw UploadException('Missing Upload-Offset');
    return offset;
  }

  Future<void> upload(
    Uri session,
    File file, {
    required void Function(int sent, int total) onProgress,
  }) async {
    final total = await file.length();
    var offset = await _committedOffset(session); // resume where the server is
    if (offset > total) throw UploadException('The server has more bytes than the file');
    final raf = await file.open();
    try {
      while (offset < total) {
        final length = min(chunkSize, total - offset);
        await raf.setPosition(offset);
        final chunk = await raf.read(length);
        final response = await _client.patch(
          session,
          headers: {
            'Upload-Offset': '$offset',
            'Content-Type': 'application/offset+octet-stream',
          },
          body: chunk,
        ).timeout(chunkTimeout);
        if (response.statusCode != 204) {
          // On any error (a lost response too) the caller retries later. The
          // next attempt asks the server for its offset again, so at most one
          // chunk is sent twice.
          throw UploadException('Chunk failed', statusCode: response.statusCode);
        }
        final next = int.tryParse(response.headers['upload-offset'] ?? '');
        if (next == null || next <= offset || next > total) {
          throw UploadException('Bad Upload-Offset: $next'); // never loop without progress
        }
        offset = next;
        onProgress(offset, total);
      }
    } finally {
      await raf.close();
    }
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"We read the photo file and upload it."** On iOS with iCloud Photos optimised storage, the original is often not on the device. Exporting it may download hundreds of MB from iCloud, can fail, and must respect the user's cellular settings. Live Photos and edited photos also have more than one resource.

> [!TRAP]
> **Using local asset IDs as the backup identity.** iOS local identifiers are per device and Android MediaStore IDs can change after a rescan. After a reinstall or on a new phone, everything would upload again. Use a content hash for identity and deduplication.

> [!TRAP]
> **Uploading from a Dart `Future` and expecting it to finish in the background.** When iOS suspends the app, Dart stops. Large uploads must be handed to background URLSession on iOS and WorkManager or user-initiated transfer jobs on Android, as file-based transfers the OS owns.

> [!TRAP]
> **Ignoring limited access.** Many users grant only selected photos on iOS 14+ and Android 14+. An app that treats this as denied, or that nags for full access, gets bad reviews. Back up what is accessible, explain the limitation, and offer the system picker to change the selection.

> [!WARNING]
> **Decoding originals for the grid.** A 12 MP photo decoded at full size is about 48 MB. A grid that decodes originals, even in an isolate, cannot keep up with a fling and will run out of memory. Use OS thumbnails and decode at cell size.

Other common misses:

- Hashing the whole library on first launch on battery.
- Offering "free up space" without verifying the cloud copy's hash first.
- No circuit breaker, so a dead backend drains batteries with retries.
- Progress computed by iterating over every item in Dart on each update.
- Forgetting `ACCESS_MEDIA_LOCATION`, so backed-up photos silently lose their location on Android.

## Interview questions

### Q1. How do you handle photo permissions on iOS and Android today?

Ask only for what the feature needs. For one-off picking, use the system pickers, which need no permission on either platform. For a backup app, request library read access: on iOS through PhotoKit with a usage description, on Android 13+ with `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO`, plus `ACCESS_MEDIA_LOCATION` if location metadata matters. Treat limited access (iOS 14+) and partial access (Android 14+, `READ_MEDIA_VISUAL_USER_SELECTED`) as supported modes: back up what is accessible, explain why everything is not, and offer the system selection picker. Explain before the system dialog and offer a Settings path after denial. On Play, broad media access needs a policy declaration.

### Q2. How do you keep the local index in sync with the photo library without rescanning?

On iOS, a change observer while running and, across launches, persistent change tokens (iOS 16+) that return inserted, updated and deleted identifiers since a stored token. On Android, MediaStore generation numbers (Android 11+): store the last generation and query for higher ones, and compare IDs to find deletions, which that query cannot show; a changed MediaStore version means the media database was rebuilt and a full rescan is needed; a `ContentObserver` covers changes while running, and WorkManager content URI triggers can start work when new media appears. The initial scan is paged so the grid shows the first page immediately.

### Q3. How do you make a grid of 30,000 photos scroll smoothly?

Fixed-size cells in a `SliverGrid` so layout is constant time and any offset is computable, which also makes the date scrubber cheap. Data comes from the index in windows. Thumbnails come from the OS thumbnail pipeline at cell size, smaller during fast flings and upgraded when the scroll settles, with stale results ignored when cells are recycled. Decoded images are bounded, encoded thumbnail bytes are kept in a small LRU, and cells are cheap with selection state stored outside them. I verify in profile mode with a synthetic 50,000-item library on a low-end device.

### Q4. Where do thumbnails come from, and when would you generate them yourself?

For local items, from the OS: PhotoKit's caching image manager on iOS and `loadThumbnail` on Android, because the OS maintains them and they are fast enough for flinging. For cloud items, from the CDN at bucketed sizes. I generate them myself only for upload previews, formats the OS does not handle, or an end-to-end encrypted variant where the server cannot. That work runs in a background isolate for JPEG and PNG, and through native decoders for HEIC and video frames, which pure Dart handles poorly.

### Q5. How do you avoid uploading the same photo twice?

Identity is the SHA-256 of the original bytes, not the local ID. Before uploading, the client sends hashes in batches to a dedup endpoint, and items the user already has in the cloud are marked backed up without transferring anything. Upload sessions are keyed by hash, so creating a session twice is idempotent, and the server verifies the hash on finalise. That covers retries, reinstalls, new phones and second copies of the same file. Near-duplicates like burst shots need perceptual hashing, which is a server-side suggestion feature, not backup identity.

### Q6. How does a 4 GB video upload survive the app being killed?

It is file-based and resumable. The original is exported to a temp file, hashed, and uploaded through a session that tracks the committed offset. The transfer is owned by the OS: a background URLSession on iOS, which continues while the app is suspended or terminated by the system and relaunches the app to report completion, and WorkManager long-running work or a user-initiated data transfer job on Android. A user force-quit does cancel iOS background transfers. If that or anything else interrupts it, the next attempt asks the server for its offset and continues. Videos wait for Wi-Fi unless the user opts in.

### Q7. What can and cannot run in the background for backup?

iOS: background URLSession transfers continue without the app, unless the user force-quits it; `BGProcessingTask` gives longer time for exporting and hashing, typically when idle and possibly on power; `BGAppRefreshTask` gives short slots to index and enqueue; `BGContinuedProcessingTask` on iOS 26 lets a user-started backup continue with visible progress; and from iOS 26.1 PhotoKit's Background Resource Upload extension lets the system upload library assets for a backup app with full access. All are scheduled at the system's discretion, so rarely used apps get little time. Android: WorkManager with constraints and content URI triggers, long-running work with a notification or user-initiated data transfer jobs for big transfers, with Doze and standby buckets delaying work, and limits on data sync foreground services on Android 15. In Flutter, the transfer itself is native; Dart orchestrates in the foreground or a headless engine.

### Q8. Why might exporting an iOS original fail, and how do you design for it?

With iCloud Photos optimised storage, the full-resolution original lives in iCloud and the device has a smaller copy. Exporting requires allowing network access in the resource request and may download a large file, which can fail offline, be slow, or conflict with the user's cellular settings. So export is its own pipeline step with progress, retry classification, cellular policy and a time budget. Live Photos and edits add multiple resources per item, which I record as one logical backup item.

### Q9. How do you prioritise what to back up first?

Newest first, because recent photos are the ones users fear losing and are least likely to be backed up elsewhere. Photos before videos, and videos on Wi-Fi by default. Within a window, smaller items first so progress moves and more items become safe sooner. User actions override everything: "back up this album now" jumps the queue. Bulk backlog work such as hashing old photos runs while charging.

### Q10. How do you show backup progress without hurting performance?

Global counts and remaining bytes come from a single indexed SQL aggregate observed reactively, not from iterating 30,000 objects in Dart. Per-item states are badges driven by the index row. Byte progress from transfers is throttled to a few updates per second. The status line always explains waits, such as waiting for Wi-Fi, low battery or storage full. On Android the job or service notification shows progress; on iOS the continued processing task shows system progress for user-initiated runs.

### Q11. How do retries work, and what stops a retry storm?

Failures are classified. Transient ones (network, timeouts, 5xx, iCloud download issues) retry with exponential backoff and jitter and resume from the committed offset. A 401 refreshes the token once; only a rejected refresh token pauses backup and asks the user to sign in. Quota errors pause everything and notify. Permanent ones (unsupported file, deleted asset) are skipped with a reason. A circuit breaker stops all attempts for a while after many consecutive transient failures across items, so a dead network or backend does not drain the battery.

### Q12. How do you implement "free up space" safely?

Only for items whose cloud copy is confirmed by matching hash after finalise, never for items that are merely queued. Just before deleting, the app checks again that the cloud copy still exists and the local file has not changed. It then asks the OS to delete them through the platform's media deletion request, which shows a system confirmation dialog on both platforms by default; that dialog is a safeguard, not something to work around. On iOS I also warn that with iCloud Photos on, the photo disappears from iCloud and the user's other devices too. Thumbnails and metadata stay, so the grid still shows the items as cloud items. I would also show the space to be freed before the user confirms.

### Q13. What changes if the product requires end-to-end encryption?

The server can no longer read photos, so it cannot generate thumbnails, transcode video, run search or recognition, or deduplicate across users. The client encrypts each file with a random key, generates and encrypts thumbnails and previews itself, and uploads them alongside the original; keys are wrapped with the user's key and backed up through a recovery mechanism. Deduplication becomes per user, using a keyed hash so the server cannot correlate files across users; convergent encryption would allow cross-user dedup but leaks which users hold the same file. CPU and battery cost on the device go up noticeably.

## Recap

- The local media index drives the grid and the backup queue; content hashes give stable identity across devices and reinstalls.
- Permissions: pickers need none; backup needs library access; limited and partial access are normal modes; `ACCESS_MEDIA_LOCATION` on Android for location.
- Incremental indexing with persistent change tokens on iOS and MediaStore generations on Android.
- Thumbnails from the OS for local items and the CDN for cloud items, decoded at cell size; own generation in isolates only where needed.
- Fixed-size `SliverGrid` cells, windowed data, cancellation of stale thumbnail results, cheap cells.
- Pipeline: export original (beware iCloud), hash, batch dedup, resumable chunked upload, server verification.
- Transfers are native and file-based: background URLSession on iOS, WorkManager or user-initiated jobs on Android.
- Newest first, photos before videos, Wi-Fi for video, pause on low power and heat, circuit breaker on repeated failures.
- Progress from SQL aggregates, throttled byte updates, honest status messages.
- Quotas checked early, storage saver on the server, free up space only for hash-verified backups via system dialogs.
