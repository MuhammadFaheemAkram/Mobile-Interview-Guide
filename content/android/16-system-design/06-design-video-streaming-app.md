---
title: Design a Video Streaming App
summary: A subscription video app on Android phones, tablets and TV built on Media3, with ExoPlayer's adaptive streaming pipeline and the policy an app layers on it, fast startup and preloading, a MediaSessionService for background playback under Android 17 audio rules, picture in picture, Widevine DRM, offline downloads with persistent licences, resume sync, quality-of-experience metrics, and thermal, memory and battery limits.
level: senior
tags: [android, kotlin, system-design, media3, exoplayer, dash, widevine, drm, downloads, picture-in-picture]
checked: 2026-12-23
---

## Overview

> "Design the Android app for a subscription video service like Netflix or Disney+. Users browse a catalogue, play films and series in high quality, download episodes for a flight, continue on another device where they stopped, use picture in picture, and keep listening when they leave the app. Content is protected with DRM. The same code should run on phones, tablets and Android TV. Walk me through the client."

The interviewer is testing whether you know **how streaming video works on Android**, not whether you can draw a carousel: what a DASH manifest is, which parts of ExoPlayer choose the bitrate and when to buffer, what Widevine security levels mean for HD, why the player belongs in a `MediaSessionService`, why downloads run as a `dataSync` foreground service with a daily time cap, and why a phone that autoplays four previews gets hot and starts dropping frames.

The two halves of the app have different priorities:

- **Browse** is an image-heavy, personalised feed: a list-performance and caching problem.
- **Play** is a real-time pipeline with strict quality metrics: time to first frame, rebuffering, delivered quality and failures. These drive retention, so the client must measure them.

The core idea to say early: **Media3 ExoPlayer owns adaptive streaming, buffering, decoding and DRM sessions; the app owns policy around it**: which quality caps apply on a metered network or a hot device, when to prefetch and preload, who owns the player instance and its lifecycle, how licences and downloads are managed, where playback resumes, and how quality is measured. You do not write an ABR algorithm; you configure and constrain ExoPlayer's, and observe it.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Video on demand only, or live too? | Live adds low-latency streaming, live edge handling and DVR windows | VOD first; live as an extension |
| Devices? | Android TV has a D-pad focus UI; Chromebooks and foldables are resizable | Phones and tablets first; player and data layers shared with a TV app |
| Streaming format? | DASH and HLS are both supported by ExoPlayer; packaging affects DRM | CMAF segments, DASH manifests for Android, `cbcs` encryption shared with other platforms |
| DRM? | Widevine level decides maximum quality; offline needs persistent licences | Widevine for all paid content; L1 required above 540p (studio rule assumption) |
| Background playback? | Needs a media session service and the Android 17 audio rules | Audio continues when leaving the app for premium users; video track disabled |
| Download limits? | Licence policy and server-side registration | 25 downloads per account across devices, 30 days to start, 48 h after first play |
| Maximum quality? | Bitrate, HDR, codec and HDCP checks | 4K HDR on capable devices and displays |
| Ads? | Ad insertion changes the player and analytics | Out of scope; Media3 supports ad playback and interstitials if needed |

### Functional requirements

1. Home with personalised rows, title details, search; muted autoplay preview of the focused title.
2. Play with fast start, adaptive quality, audio tracks and subtitles, skip intro, next episode.
3. Resume across devices and profiles.
4. Download episodes and films, manage storage, honour expiry rules.
5. Picture in picture, Cast to a TV, background audio, media controls on the lock screen, Bluetooth and Android Auto style controllers.
6. Per-profile parental controls.

### Non-functional requirements

| Metric | Target (assumption) |
| --- | --- |
| Video start time, tap to first frame, p50 / p95 | Under 1.5 s / under 4 s on good networks |
| Video start failures | Under 0.5 percent of attempts |
| Rebuffering ratio (stall time over watch time) | Under 0.5 percent |
| Delivered bitrate | As high as network, device and policy allow, measured by network type |
| Home first content | Under 1 s from cache |
| Stability | Crash and ANR rates well under Play's bad-behaviour thresholds; playback screens are the hottest code |
| Thermal | An hour of 1080p streaming does not push a mid-range phone to a severe thermal status |

### Back-of-envelope numbers

- Bitrate ladder (assumption): 240p about 0.3 Mbps, 720p 2.5 to 3 Mbps, 1080p 5 to 6 Mbps, 4K HDR 12 to 16 Mbps. **One hour at 5 Mbps is about 2.25 GB**, so cellular data use is a user-facing setting, not a detail.
- A 45-minute episode downloaded at 720p and 3 Mbps is about 1 GB; 25 downloads can reach 20 GB, so storage management is a feature.
- Segment duration 2 to 6 s: startup needs only the manifest, an initialisation segment, a licence and one or two media segments. **Startup is round trips**, not bandwidth.
- Home: 20 rows of 20 titles is 400 posters, but 15 to 20 are visible at first; each at display size is tens of KB in WebP or AVIF.
- Telemetry: a heartbeat every 30 to 60 s per playing session; millions of concurrent sessions make analytics ingest the second-largest backend after the CDN, so the client batches and samples.

### Out of scope

Encoding and packaging, the CDN itself, recommendations, and licence server internals. Boxes whose client contracts I define.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["App process"]
    UI["Compose UI: home, details, player"] --> VM["ViewModels"]
    VM --> CAT["CatalogueRepository: Room cache"]
    VM --> MC["MediaController"]
    MC --> PS["PlaybackService: MediaSessionService"]
    PS --> EXO["ExoPlayer"]
    EXO --> DS["DataSource chain: OkHttp and caches"]
    EXO --> DRM["DrmSessionManager: Widevine"]
    PS --> QOE["QoE: PlaybackStatsListener"]
    PS --> RES["ResumeStore: Room"]
    POL["PlaybackPolicy: network, thermal, settings"] --> PS
    DL["DownloadService and DownloadManager"] --> DCACHE["Download cache"]
    DL --> LIC["OfflineLicenseStore"]
    WM["WorkManager: resume upload, telemetry, licence renewal"]
  end
  subgraph BACKEND["Backend"]
    CATAPI["Catalogue and home API"]
    PLAYAPI["Playback API: sessions, entitlements, limits"]
    LICSRV["Widevine licence proxy"]
    CDN["CDN: manifests and segments"]
    TEL["Telemetry ingest"]
  end
  CAT --> CATAPI
  PS --> PLAYAPI
  DRM --> LICSRV
  DS --> CDN
  DL --> CDN
  LIC --> LICSRV
  WM --> TEL
  WM --> PLAYAPI
```

What to say while drawing:

- **One player, owned by a `MediaSessionService`.** The UI never owns the main ExoPlayer; it connects through a `MediaController`. That one decision makes background audio, the media notification, lock screen and Bluetooth controls, Android Auto and TV remotes, and PiP work from one place.
- **The playback API** checks entitlement and concurrent stream limits, then returns a manifest URL (signed, short-lived), a licence URL and a licence token. The client never builds CDN URLs.
- **The licence proxy** authenticates the token and forwards to the Widevine licence service, applying policy (HD allowed, persistent allowed, durations).
- **Downloads are a separate pipeline**: their own service, cache directory and persistent licences, registered with the server so account-wide limits hold.

### Module breakdown

| Gradle module | Owns |
| --- | --- |
| `:core:playback` | Player factory, `PlaybackPolicy`, data source chain, DRM configuration, QoE listener |
| `:core:session` | `PlaybackService`, session callbacks, controller helpers |
| `:core:downloads` | `DownloadService`, `DownloadManager` setup, offline licences, storage budget |
| `:core:catalogue` | Retrofit services, Room cache, image loading configuration |
| `:feature:home`, `:feature:details`, `:feature:player` | Phone and tablet Compose UI |
| `:tv:home`, `:tv:player` | TV UI reusing every `:core` module |

The playback and download modules have no UI dependencies, which is what lets the TV app, a Wear or Auto surface, or a future KMP effort reuse them.

## How it works under the hood

### Data model

| Model | Fields | Notes |
| --- | --- | --- |
| `Title`, `Episode` | IDs, metadata, artwork URLs, runtime, maturity rating, availability window | Cached in Room for the home screen and offline browsing of downloads |
| `PlaybackSession` | `sessionId`, `manifestUrl`, `licenseUrl`, `licenseToken`, `heartbeatSeconds`, `expiresAt`, resume hint | From `POST /playback/sessions`; tokens are short-lived |
| `ResumePosition` | `profileId`, `titleId`, `positionMs`, `durationMs`, `updatedAt`, `deviceId` | Room, uploaded throttled |
| `DownloadRecord` | Media3 `Download` (id, state, bytes, stream keys) plus app `keySetId`, licence expiry, `firstPlayedAt` | Media3 keeps its own index; the app stores licence data next to it |

### API contract

| Purpose | Call | Notes |
| --- | --- | --- |
| Home | `GET /home?profile=` | Rows with titles and artwork URLs; ETag for cheap revalidation |
| Start playback | `POST /playback/sessions {titleId, profileId, capabilities}` | Capabilities: Widevine level, HDCP, codecs, max resolution, HDR; returns URLs, token, resume position |
| Heartbeat | `POST /playback/sessions/{id}/heartbeat` | Keeps concurrent stream accounting honest; also carries QoE summary |
| Licence | `POST {licenseUrl}` with `Authorization` header, Widevine request body | Called by ExoPlayer's DRM callback |
| Register download | `POST /downloads {titleId, deviceId}` | Enforces account limits before any bytes move; idempotent per title and device, so a retry after a timeout or crash does not use a second slot |
| Resume | `PUT /profiles/{id}/positions/{titleId}` | Idempotent upsert; an older `updatedAt` never overwrites a newer one |

### Adaptive streaming, one level down

A DASH manifest (MPD) lists **adaptation sets** (video, each audio language, subtitles) and in each a ladder of **representations** (bitrate and resolution variants), each split into segments of a few seconds. Switching quality means fetching the next segment from another representation.

```mermaid
flowchart LR
  MS["DashMediaSource: manifest and segment URLs"] --> LC["LoadControl: how much to buffer"]
  BW["BandwidthMeter: throughput estimate"] --> TS["AdaptiveTrackSelection"]
  TSP["TrackSelectionParameters: app caps"] --> TS
  TS --> MS
  MS --> DSC["DataSource: OkHttp, cache"]
  MS --> R["Renderers: MediaCodec video and audio"]
  DRMM["DrmSessionManager"] --> R
  R --> SURF["SurfaceView"]
```

- **`BandwidthMeter`** estimates throughput from completed transfers; before the first segment it uses an initial estimate, which you can set per network type (`DefaultBandwidthMeter.Builder.setInitialBitrateEstimate`). That initial guess decides the starting quality.
- **`AdaptiveTrackSelection`** picks the representation for the next segment from the estimate and the buffer level, switching up only with enough buffer and down quickly when it runs low.
- **`LoadControl`** decides how much to buffer: a minimum and maximum buffer, how much is needed before playback starts, and how much after a rebuffer. Less before start means faster start and more risk of an early stall.
- **`TrackSelectionParameters`** is the app's lever: maximum video size and bitrate, preferred audio and text languages, disabling the video track entirely. ABR then works inside those limits.
- **Renderers** use `MediaCodec`; hardware decoders are limited in number and capabilities, so the track selector also filters out representations the device cannot decode.

### Startup: making the first frame fast

Startup is a chain of round trips: playback session, manifest, licence, initialisation segment, first media segment. The techniques, in order of impact:

1. **Start the playback session early**: on the details screen, fetch the session in the background so tapping Play already has the manifest URL and token.
2. **Overlap licence and media**: ExoPlayer requests the licence when it sees the encrypted format and loads media in parallel; key rotation per period with multi-session avoids extra waits later.
3. **Start low, then climb**: a conservative initial bitrate estimate and a short `bufferForPlaybackMs` give a fast first frame; ABR upgrades within seconds.
4. **Resume position at prepare time**: `setMediaItem(item, startPositionMs)` so the player loads the right segment first instead of loading from zero and seeking.
5. **Warm connections**: one shared `OkHttpClient` connection pool (HTTP/2, connection reuse) for API and CDN where hosts allow, without the API's auth interceptor on CDN requests; a manifest request on the details screen also warms DNS and TLS.
6. **Preload what is likely next**: Media3's `DefaultPreloadManager` prepares sources for nearby items (previews in a row, the next episode) to a chosen stage, such as "source prepared" or "first N seconds loaded", and hands the prepared `MediaSource` to the player. Media3 1.11 adds a `PlayerPool` and `rememberPooledPlayer` for feeds of short videos.

### Who owns the player: MediaSessionService and MediaController

| Approach | Pros | Cons |
| --- | --- | --- |
| ExoPlayer in the player screen's ViewModel | Simple, synchronous | No background audio, no notification, PiP and controllers wired by hand, dies with the screen |
| **ExoPlayer in a `MediaSessionService`**, UI uses `MediaController` | Background playback, media notification, lock screen, Bluetooth, Auto and TV remotes, system output switcher; survives the activity | Controller connection is asynchronous; some ExoPlayer-only APIs need a custom session command |

Media3 handles the foreground service for you: when playback starts, `MediaSessionService` posts the media notification and runs as a `mediaPlayback` foreground service; after a pause it stays in the foreground for ten more minutes by default, so a quick resume works, and then leaves it so the system can stop it. Since Media3 1.10, `MediaSessionService` extends `LifecycleService`, so service-scoped coroutines use its `lifecycleScope`. Since 1.11, controllers that are not trusted get read-only access by default; the app decides otherwise in `onConnect` or the new `onConnectAsync`.

### Background playback and Android 17 audio rules

- **Leaving the app while playing**: the service keeps playing audio; the app disables the video track (`setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true)` on the track selection parameters) so the device stops decoding and downloading video, and re-enables it when a surface returns.
- **Android 17**: for all apps, audio playback, focus requests and volume changes from the background need a visible activity (PiP counts) or a running foreground service that is not `shortService`; apps targeting API 37 additionally need that service to have **while-in-use** capability, which it gets when playback started from the visible app or a user interaction such as a media button on a headset. Failures are silent (no sound, failed focus), so never start playback from a push message or boot, and test with the audio hardening `adb` switch.
- **Resumption**: when a user presses play on Bluetooth after the app was killed, the system can restart the session; Media3's `onPlaybackResumption` callback restores the last item and position from Room (it needs Media3's `MediaButtonReceiver` in the manifest). That press is a user interaction, so it satisfies the while-in-use rule.
- **Audio focus and noise**: `setAudioAttributes(attrs, handleAudioFocus = true)` lets ExoPlayer request and respond to focus; `setHandleAudioBecomingNoisy(true)` pauses when headphones disconnect.
- **Wake lock**: `setWakeMode(C.WAKE_MODE_NETWORK)` keeps the CPU and Wi-Fi awake while streaming with the screen off; Play's excessive wake lock metric exempts audio playback, but the lock must be released when paused, which ExoPlayer does.
- **Swipe from recents**: `onTaskRemoved` calls `pauseAllPlayersAndStopSelf()` if nothing is playing, so a paused session does not linger.

### Picture in picture, rotation and large screens

- **Auto-enter PiP** on Android 12+ with `PictureInPictureParams.Builder().setAutoEnterEnabled(true)`, the video's aspect ratio and a source rect hint for a smooth animation; set it whenever the video size or playing state changes, and disable auto-enter when paused. Before 12, call `enterPictureInPictureMode` from `onUserLeaveHint`.
- **In PiP** hide controls and overlays; the media session supplies play and pause actions. The activity is still visible, so Android 17's audio rule is satisfied.
- **Rotation and resizing**: the player activity handles configuration changes itself (`configChanges` for size, orientation, layout) so the `SurfaceView` is not recreated; the player is in the service anyway, so a recreation only reattaches the surface.
- **Large screens on Android 17**: apps targeting API 37 cannot lock orientation or resizability on displays with smallest width of 600 dp or more, so the player must lay out in portrait, landscape and split screen on tablets and foldables. Phones may still request landscape for full-screen playback.

### Surfaces and rendering

- **`SurfaceView`, not `TextureView`.** `SurfaceView` composes on a separate hardware layer, uses less power, and is **required for secure (L1) decoder output**; that output is shown black in screenshots and screen recordings automatically (on L3, set `FLAG_SECURE` yourself).
- In Compose, `PlayerSurface(player, surfaceType = SURFACE_TYPE_SURFACE_VIEW)` from `media3-ui-compose` hosts it; Media3 1.10 and 1.11 add Material 3 `Player` composables with control slots, `ProgressSlider`, `MiniController` and state holders, so custom controls no longer require the View-based `PlayerView`.
- **TV**: tunnelled playback (audio and video synchronised by the hardware) where the device supports it, and D-pad focus, which the 1.11 `Player` composable supports.

### Widevine DRM

```mermaid
sequenceDiagram
  participant App
  participant Exo as ExoPlayer
  participant MD as MediaDrm
  participant Proxy as LicenceProxy
  participant WV as WidevineService
  App->>Exo: MediaItem with licence URL and token header
  Exo->>Exo: Parses manifest, sees protected format
  Exo->>MD: Opens session, gets key request
  Exo->>Proxy: POST key request with token
  Proxy->>Proxy: Checks token, entitlement, device level
  Proxy->>WV: Forwards with content policy
  WV-->>Proxy: Licence
  Proxy-->>Exo: Licence
  Exo->>MD: Provides key response
  MD-->>Exo: Keys loaded in the secure environment
  Exo->>App: Playback starts
```

- **Security levels**: **L1** processes keys and decrypts and decodes inside a trusted execution environment; **L3** does it in software. Studios typically allow HD and above only on L1, so the client reports its level (`MediaDrm.getPropertyString("securityLevel")`) and connected HDCP level (`getConnectedHdcpLevel()`, API 28) in the session request, and the server returns a capped manifest or licence policy for L3 devices.
- **Provisioning**: a device must obtain a Widevine certificate before the first licence; ExoPlayer handles it, but it adds a round trip on first play and can fail on some devices, which is a distinct error to measure.
- **Key rotation and multi-session**: long content can use different keys per period; `setMultiSession(true)` lets ExoPlayer hold several sessions so a key change does not stall.
- **Tokens**: licence tokens are short-lived and bound to the playback session; ExoPlayer sends them through `setLicenseRequestHeaders`. Those headers are fixed when the item is built, so if a token can expire mid-film while more licence requests are due, use a custom `MediaDrmCallback` that reads the latest token from the heartbeat.
- **Limits**: devices support a limited number of concurrent DRM sessions and secure decoders, which is one reason previews must not each create a secure player.

### Offline downloads

- **Engine**: Media3's `DownloadManager` inside a `DownloadService` subclass, which runs as a **`dataSync` foreground service** while downloading, with a progress notification. `DownloadHelper` prepares an adaptive item and lets the app pick tracks: one video representation (for example 720p, or the user's "Standard" or "High" setting), the profile's audio languages and subtitles.
- **Android limits**: on Android 15+ `dataSync` foreground services get 6 hours per 24 hours, after which the system calls `onTimeout` and the service must stop; large libraries on slow networks can hit that. Below API 31 a `Scheduler` (`WorkManagerScheduler` or `PlatformScheduler`) stops the service while requirements are not met and restarts it later. On API 31+ Media3 does not use it, because a foreground service may not be started from the background: the service stays in the foreground while it waits for Wi-Fi, which uses up the 6 hours, and after a timeout the downloads continue when the app is next opened. User-initiated data transfer jobs (Android 14+) are the platform's purpose-built alternative for large user-started downloads.
- **Requirements**: `DownloadManager.setRequirements` with unmetered network by default (user can allow cellular) and "storage not low"; `setMaxParallelDownloads(2)` to avoid fighting a streaming session.
- **Storage**: a dedicated `SimpleCache` in app-specific storage with `NoOpCacheEvictor` so downloads are never evicted; a separate cache directory for streaming (a `SimpleCache` directory can only be used by one instance). Before downloading, check free space with `StorageManager.getAllocatableBytes` and show the estimated size.
- **Licences**: protected downloads need a **persistent licence**. Download it with `OfflineLicenseHelper` when the download is queued, store the returned key set ID in the `DownloadRequest` (`setKeySetId`) and in the app's record, and play with the same key set ID in the `DrmConfiguration`. Licence durations implement the business rules (for example 30 days to start, 48 hours after first play); `getLicenseDurationRemainingSec` drives the UI, a worker renews licences when online, and deleting a download releases the licence (a network call, so queue it when offline).
- **Account limits**: the app registers each download with the server before starting; the server rejects over-limit requests and can revoke on another device's sign-out.
- **Playback** of a download uses a read-only `CacheDataSource` over the download cache and `DownloadRequest.toMediaItem()`, so the stream keys match what was downloaded; if the player requests the network, it is adapting to a track that was not downloaded.

### Resume position sync

- While playing, the service writes the position to Room every 10 s and on pause, stop and end; Room is the local truth for "continue watching" and for resumption after process death.
- Upload is throttled: at most every 30 to 60 s while playing (piggybacked on the heartbeat) and on stop through a unique WorkManager job per title (`REPLACE`), so the latest value wins and survives the app being killed.
- Merge rule across devices: the most recently **updated** position wins, not the furthest, so rewinding to rewatch a scene is respected. `updatedAt` is the time of watching, corrected by the server's clock offset, and the server caps it at its own time, so a phone set to next year cannot win forever; near the end (say the last 5 percent or the credits marker) the title counts as finished and "continue watching" moves to the next episode.

### Home screen and previews

- A `LazyColumn` of `LazyRow`s with stable keys and `contentType`, row data from Room (cached home response, ETag revalidated), artwork through Coil 3 sized to the cell so it decodes at display size.
- **Autoplay previews**: at most **one** playing preview, muted, started after the focused or centred item has been still for about a second, only on unmetered networks or when the user allowed it, using a small non-DRM rendition through a pooled, non-secure player. Previews are released on scroll and never use the session player.
- On TV, focus drives previews; the same policy applies.

### Playback policy

| Input | Source | Effect |
| --- | --- | --- |
| Metered network, Data Saver | `NetworkCapabilities.NET_CAPABILITY_NOT_METERED`, `getRestrictBackgroundStatus()` | Cap at the user's cellular quality (for example 480p or 720p), no previews |
| User setting | DataStore | Data saver, standard or best |
| Thermal status | `PowerManager` thermal listener (API 29), `getThermalHeadroom` (API 30) | Moderate: cap at 1080p; severe: cap at 720p and disable previews |
| Battery saver | `PowerManager.isPowerSaveMode` | Lower cap, no previews |
| Device | Widevine level, HDCP, decoders (`MediaCodecInfo`), HDR display | Codec and resolution choice, reported to the server |
| Backgrounded without PiP | Lifecycle | Video track disabled |

The policy is a pure function from these inputs to `TrackSelectionParameters`, so it is unit-tested without a device and applied whenever an input changes.

### Concurrency model

| Component | Thread | Notes |
| --- | --- | --- |
| ExoPlayer and `MediaSession` | Application looper (main) | Every player call and `Player.Listener` callback on that thread |
| ExoPlayer internals | Its own playback thread, loaders on background threads | Never block the main thread with player work |
| `MediaController` | Main; connection completes asynchronously | `buildAsync()` returns a `ListenableFuture`; `await()` from `kotlinx-coroutines-guava` |
| Downloads | `DownloadManager` threads and an executor for segment downloads | Progress observed through listeners on the main thread |
| Policy inputs | Flows combined in the service's `lifecycleScope` | Applied on main |
| Resume and telemetry upload | WorkManager | Survives process death |

### Failure modes and edge cases

| Scenario | Behaviour |
| --- | --- |
| Network drops for 20 s mid-film | Buffer covers part of it while ExoPlayer retries loads with backoff; if the buffer runs out after more than three failures the player stops with an I/O error, so show "reconnecting" and call `prepare()` when the network is back; no new session needed |
| Manifest URL or token expired after a long pause | Fetch a new playback session, rebuild the media item at the current position |
| Licence request fails | Distinguish network, entitlement, device level and provisioning errors; retry only transient ones |
| L3 device asks for HD | Server caps quality; UI shows "HD not supported on this device" rather than failing |
| CDN node slow or failing | ExoPlayer can fall back to redundant locations listed in the manifest; the playback API can return another CDN on retry |
| Decoder or secure decoder unavailable | Fall back to a lower resolution or another codec; report device model |
| Download interrupted by `dataSync` timeout or quota | Stop cleanly, resume when allowed; progress is per segment. If the signed URL has expired by then, a `ResolvingDataSource` adds a fresh signature, and the cache key leaves the signature out |
| Offline licence expired on a plane | Clear message with the expiry rule; renewal needs a connection |
| Storage full during download | Pause with "storage not low" requirement; tell the user |
| Process killed while backgrounded and paused | Session restored by `onPlaybackResumption` on the next media button press |

### Performance, memory and thermal limits

- **One secure player at a time.** Secure decoders and DRM sessions are scarce, and each player holds codec buffers. Release players that are not needed; previews use a pooled non-secure player.
- **Memory**: ExoPlayer keeps buffered media as `byte[]` chunks on the Java heap, often tens of MB per player, while decoder and graphics buffers live outside it and do not show in a heap dump. Both count toward Android 17's per-device app memory limits, so keep `LoadControl`'s maximum buffer reasonable on low-RAM devices.
- **Thermal**: decoding 4K HDR plus a bright screen heats phones; the policy caps quality on thermal signals before the system throttles and frames drop.
- **Frames**: watch dropped frames from `DecoderCounters` and the QoE listener; drops at a given resolution on a device model mean the cap is wrong for that model.
- **Startup of the app**: lazy initialisation of the player stack and DRM; a Baseline Profile that covers the details-to-play path.

### Security and privacy

- Widevine L1 for HD, server-enforced caps for L3, HDCP checks for external displays.
- Short-lived signed manifest URLs and licence tokens bound to the playback session; the client stores no long-lived media credentials.
- Play Integrity verdicts on licence or session requests to make scripted abuse and emulator farms harder.
- Concurrent stream limits enforced by the server through session heartbeats.
- Session controllers: authorise trusted controllers in `onConnect` or `onConnectAsync` (Media3 1.11 gives untrusted ones read-only access by default).
- Downloads stay in app-specific storage; protected segments are useless without the device-bound licence.

### Quality-of-experience analytics

| Metric | Definition | Why |
| --- | --- | --- |
| Video start time | Play tap to first rendered frame | The metric most tied to abandonment |
| Video start failure | Attempts that never rendered a frame, by error type | Licence, provisioning, network, codec |
| Exit before video start | User left during startup | Startup too slow |
| Rebuffer ratio and count | Stall time over watch time | Network and ABR health |
| Delivered bitrate and resolution | Time-weighted mean | Quality users actually got |
| Dropped frames | From decoder counters | Device and cap tuning |
| Playback failures after start | Fatal errors mid-play | Stability |

`PlaybackStatsListener` computes most of these per playback; the service attaches it to the player, adds context (network type, device, Widevine level, policy cap, CDN) and batches summaries into WorkManager uploads. Heartbeats carry a compact summary in real time for incident dashboards.

### Testing

- **Policy**: pure unit tests from inputs to `TrackSelectionParameters`.
- **Player behaviour**: Media3 test utilities (`TestExoPlayerBuilder`, fake media sources and clocks, `TestPlayerRunHelper`) to assert states, transitions and resume logic without real media.
- **Integration**: real test streams (clear and Widevine-protected) on a device lab across vendors and Android versions; emulators only offer L3, so L1 paths need real devices.
- **Network**: emulator network throttling and an OkHttp interceptor that injects latency, errors and expired tokens.
- **Background and PiP**: instrumented tests for leaving the app while playing, PiP entry, media button resumption, the Android 17 audio hardening switch, and `adb shell am kill` while paused.
- **Downloads**: interrupt by toggling Wi-Fi, filling storage, forcing a `dataSync` timeout, and expiring licences with a test licence policy.

### Rollout and feature flags

Remote config for initial bitrate estimates, buffer durations, quality caps per device model, preview enablement, preload depth and codec preferences (AV1 or HEVC by device). Server-side manifests can change ladders without a release. Staged Play rollouts watch start time, start failures and rebuffer ratio by version; a kill switch reverts to conservative buffering if a release regresses startup.

### Trade-offs to state

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Player ownership | `MediaSessionService` with `MediaController` | Player in a ViewModel | Background, notification, controllers and PiP for free; async connection is the cost |
| Format | DASH with CMAF, `cbcs` | HLS on Android too | Both work in ExoPlayer; one CMAF package serves all platforms |
| Start quality | Low initial estimate, short start buffer | High quality first frame | Start time drives abandonment; ABR climbs in seconds |
| Previews | One pooled, muted, non-DRM preview | Autoplay every visible card | Decoders, DRM sessions, heat and data |
| Downloads | Media3 `DownloadService` | Custom downloader | Segment-level resume, track selection, DRM integration; plan for `dataSync` limits |
| Resume conflicts | Most recently updated wins | Furthest position wins | Respects rewatching |

### What a senior answer adds

- Explains ExoPlayer's pipeline (bandwidth meter, track selection, load control, renderers) and which levers the app holds.
- Treats startup as a chain of round trips and removes them: early session, overlapped licence, resume at prepare, preloading.
- Puts the player in a `MediaSessionService` and knows Android 17's background audio rules, while-in-use capability and playback resumption.
- Knows Widevine levels, provisioning, HDCP and multi-session, and that L1 needs `SurfaceView`.
- Plans downloads around `dataSync` time caps, job quotas, persistent licences and account limits.
- Defines QoE metrics precisely and attaches context so regressions can be traced to a device, network or CDN.

## Code examples

### Building the player: buffering, bandwidth and data sources

```kotlin
@OptIn(UnstableApi::class)
class PlayerFactory @Inject constructor(
    @ApplicationContext private val context: Context,
    private val okHttp: OkHttpClient,              // shares the app's connection pool, no API auth interceptor
    private val streamingCache: SimpleCache,        // small LRU cache, separate from downloads
    private val config: PlaybackConfig,             // remote config values
) {
    fun create(): ExoPlayer {
        val http = OkHttpDataSource.Factory(okHttp)
        val dataSource = CacheDataSource.Factory()
            .setCache(streamingCache)               // helps seek-back and replays of recent segments
            .setUpstreamDataSourceFactory(http)

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                /* minBufferMs = */ config.minBufferMs,                  // for example 15_000
                /* maxBufferMs = */ config.maxBufferMs,                  // lower on low-RAM devices
                /* bufferForPlaybackMs = */ config.startBufferMs,        // short: fast first frame
                /* bufferForPlaybackAfterRebufferMs = */ config.rebufferMs, // longer: avoid a second stall
            )
            .build()

        val bandwidthMeter = DefaultBandwidthMeter.Builder(context)
            .apply { config.initialBitrates.forEach { (type, bps) -> setInitialBitrateEstimate(type, bps) } } // per C.NetworkType
            .build()

        return ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSource))
            .setLoadControl(loadControl)
            .setBandwidthMeter(bandwidthMeter)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .build(),
                /* handleAudioFocus = */ true,
            )
            .setHandleAudioBecomingNoisy(true)      // pause when headphones disconnect
            .setWakeMode(C.WAKE_MODE_NETWORK)       // CPU and Wi-Fi stay awake while playing, released on pause
            .build()
    }
}
```

The buffer values and the initial estimates are remote config, because the right numbers differ by market and device class and are found by experiment, not chosen once.

### Playback policy as a pure function

```kotlin
enum class QualitySetting { DataSaver, Standard, Best }
enum class Thermal { Normal, Moderate, Severe }

data class PolicyInputs(
    val metered: Boolean,
    val setting: QualitySetting,
    val cellularSetting: QualitySetting,
    val thermal: Thermal,
    val powerSave: Boolean,
    val widevineL1: Boolean,
    val inBackgroundWithoutPip: Boolean,
)

data class QualityCap(val maxHeight: Int, val maxBitrate: Int, val videoDisabled: Boolean)

fun qualityCap(i: PolicyInputs): QualityCap {
    val userHeight = when (if (i.metered) i.cellularSetting else i.setting) {
        QualitySetting.DataSaver -> 480
        QualitySetting.Standard -> 1080
        QualitySetting.Best -> 2160
    }
    val thermalHeight = when (i.thermal) {
        Thermal.Normal -> Int.MAX_VALUE
        Thermal.Moderate -> 1080
        Thermal.Severe -> 720
    }
    val drmHeight = if (i.widevineL1) Int.MAX_VALUE else 540      // studio rule for L3 (assumption)
    val powerHeight = if (i.powerSave) 720 else Int.MAX_VALUE
    val height = minOf(userHeight, thermalHeight, drmHeight, powerHeight)
    val bitrate = when {
        height <= 480 -> 1_200_000
        height <= 720 -> 3_000_000
        height <= 1080 -> 6_000_000
        else -> Int.MAX_VALUE
    }
    return QualityCap(height, bitrate, videoDisabled = i.inBackgroundWithoutPip)
}

@OptIn(UnstableApi::class)
fun Player.applyCap(cap: QualityCap) {
    trackSelectionParameters = trackSelectionParameters.buildUpon()
        .setMaxVideoSize(Int.MAX_VALUE, cap.maxHeight)
        .setMaxVideoBitrate(cap.maxBitrate)
        .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, cap.videoDisabled)  // audio only in background
        .build()
}
```

ABR still chooses within the cap. The function is trivially testable, and the service recomputes it whenever a flow of inputs changes (`combine` of network, settings, thermal and lifecycle flows).

### The playback service

```kotlin
@OptIn(UnstableApi::class)
@AndroidEntryPoint
class PlaybackService : MediaSessionService() {
    @Inject lateinit var playerFactory: PlayerFactory
    @Inject lateinit var resumeStore: ResumeStore
    @Inject lateinit var policyInputs: PolicyInputsSource
    @Inject lateinit var qoe: QoeReporter

    private var session: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val player = playerFactory.create()
        player.addAnalyticsListener(qoe.listener())               // PlaybackStatsListener inside
        session = MediaSession.Builder(this, player)
            .setSessionActivity(playerActivityPendingIntent(this))
            .setCallback(SessionCallback(resumeStore))
            .build()

        // MediaSessionService is a LifecycleService since Media3 1.10.
        lifecycleScope.launch {
            policyInputs.flow.map(::qualityCap).distinctUntilChanged().collect(player::applyCap)
        }
        lifecycleScope.launch {
            while (isActive) {                                     // local resume point every 10 s
                delay(10_000)
                if (player.isPlaying) resumeStore.save(player.currentMediaItem, player.currentPosition)
            }
        }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Plain stopSelf() is not enough: a paused session stays in the foreground for ten minutes.
        if (session?.player?.isPlaying != true) pauseAllPlayersAndStopSelf()
    }

    override fun onDestroy() {
        session?.run {
            // Read here, written in the application scope: lifecycleScope ends now, and never block main.
            resumeStore.saveInAppScope(player.currentMediaItem, player.currentPosition)
            player.release()
            release()
        }
        session = null
        super.onDestroy()
    }
}

@OptIn(UnstableApi::class)
private class SessionCallback(private val resume: ResumeStore) : MediaSession.Callback {
    // Bluetooth play after the process died: restore the last item where it stopped.
    override fun onPlaybackResumption(
        mediaSession: MediaSession,
        controller: MediaSession.ControllerInfo,
        isForPlayback: Boolean,                                    // false: the system only wants metadata
    ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> =
        resume.lastAsFuture()   // MediaItemsWithStartPosition(listOf(item), 0, positionMs)
}
```

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />

<service
    android:name=".playback.PlaybackService"
    android:exported="true"
    android:foregroundServiceType="mediaPlayback">
    <intent-filter>
        <action android:name="androidx.media3.session.MediaSessionService" />
    </intent-filter>
</service>

<!-- Lets a headset or the system restart playback after the process is gone. -->
<receiver android:name="androidx.media3.session.MediaButtonReceiver" android:exported="true">
    <intent-filter>
        <action android:name="android.intent.action.MEDIA_BUTTON" />
    </intent-filter>
</receiver>
```

The service is exported because system UI, Bluetooth, Android Auto and TV controllers connect to the session; the session callback decides which controllers are trusted.

### Compose player screen with a MediaController and PiP

```kotlin
@Composable
fun rememberMediaController(): Player? {
    val context = LocalContext.current
    var controller by remember { mutableStateOf<MediaController?>(null) }
    DisposableEffect(Unit) {
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        val future = MediaController.Builder(context, token).buildAsync()
        // get() throws if the connection failed, or if releaseFuture cancelled it before it finished.
        future.addListener(
            { controller = runCatching { future.get() }.getOrNull() },
            ContextCompat.getMainExecutor(context),
        )
        onDispose { MediaController.releaseFuture(future) }      // disconnects, does not stop playback
    }
    return controller
}

@OptIn(UnstableApi::class)
@Composable
fun PlayerScreen(viewModel: PlayerViewModel, inPip: Boolean) {
    val player = rememberMediaController() ?: return LoadingFrame()
    val request by viewModel.request.collectAsStateWithLifecycle()   // media item plus start position

    LaunchedEffect(player, request) {
        val r = request ?: return@LaunchedEffect
        if (player.currentMediaItem?.mediaId != r.item.mediaId) {
            player.setMediaItem(r.item, r.startPositionMs)           // resume point at prepare time
            player.prepare()
            player.play()
        }
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        PlayerSurface(
            player = player,
            surfaceType = SURFACE_TYPE_SURFACE_VIEW,                 // required for secure output
            modifier = Modifier.align(Alignment.Center).aspectRatio(16f / 9f),
        )
        if (!inPip) PlayerControls(player)                           // hidden in picture in picture
    }
}

/** Keeps auto-enter PiP in step with playback (Android 12+). */
fun Activity.updatePipParams(isPlaying: Boolean, videoBounds: Rect?) {
    if (Build.VERSION.SDK_INT < 31) return
    setPictureInPictureParams(
        PictureInPictureParams.Builder()
            .setAspectRatio(Rational(16, 9))
            .setAutoEnterEnabled(isPlaying)                          // no PiP for a paused video
            .apply { videoBounds?.let(::setSourceRectHint) }        // smooth enter animation
            .build()
    )
}
```

`inPip` comes from the activity's `OnPictureInPictureModeChangedProvider` listener. The controller connection is asynchronous, so the screen shows a frame until it is ready; the service keeps playing if the activity is destroyed.

### Streaming with Widevine

```kotlin
fun streamingItem(s: PlaybackSession, title: Title): MediaItem =
    MediaItem.Builder()
        .setMediaId(title.id)
        .setUri(s.manifestUrl)                                       // signed, short-lived
        .setMimeType(MimeTypes.APPLICATION_MPD)
        .setDrmConfiguration(
            MediaItem.DrmConfiguration.Builder(C.WIDEVINE_UUID)
                .setLicenseUri(s.licenseUrl)
                .setLicenseRequestHeaders(mapOf("Authorization" to "Bearer ${s.licenseToken}"))
                .setMultiSession(true)                               // key rotation without stalls
                .build()
        )
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setTitle(title.name)
                .setArtworkUri(Uri.parse(title.artworkUrl))          // notification and lock screen
                .build()
        )
        .build()

/** Reported to the playback API so the server can cap the manifest and licence policy. */
@OptIn(UnstableApi::class)
fun drmCapabilities(): Map<String, String> = try {
    val drm = MediaDrm(C.WIDEVINE_UUID)
    try {
        buildMap {
            put("widevineLevel", drm.getPropertyString("securityLevel"))   // "L1" or "L3"
            if (Build.VERSION.SDK_INT >= 28) put("hdcp", drm.connectedHdcpLevel.toString())
        }
    } finally {
        @Suppress("DEPRECATION") drm.release()                             // close() and use {} need API 28
    }
} catch (e: UnsupportedSchemeException) {
    mapOf("widevineLevel" to "none")
}
```

### Downloads with a persistent licence

```kotlin
@OptIn(UnstableApi::class)
@AndroidEntryPoint
class VideoDownloadService : DownloadService(
    FOREGROUND_NOTIFICATION_ID,
    DEFAULT_FOREGROUND_NOTIFICATION_UPDATE_INTERVAL,
    CHANNEL_ID,
    R.string.downloads_channel_name,
    /* channelDescriptionResourceId = */ 0,
) {
    @Inject lateinit var manager: DownloadManager            // singleton: own SimpleCache, NoOpCacheEvictor
    @Inject lateinit var notifications: DownloadNotificationHelper

    override fun getDownloadManager(): DownloadManager = manager

    // Below API 31 only: restarts the service when requirements (unmetered, storage) are met again.
    override fun getScheduler(): Scheduler = WorkManagerScheduler(this, "download-scheduler")

    override fun getForegroundNotification(downloads: MutableList<Download>, notMetRequirements: Int) =
        notifications.buildProgressNotification(
            this, R.drawable.ic_download, null, null, downloads, notMetRequirements,
        )

    private companion object {
        const val FOREGROUND_NOTIFICATION_ID = 21
        const val CHANNEL_ID = "downloads"
    }
}

@OptIn(UnstableApi::class)
class DownloadStarter @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: PlaybackApi,
    private val licenses: OfflineLicenseStore,
    private val dataSourceFactory: DataSource.Factory,
) {
    suspend fun download(title: Title, maxHeight: Int, audioLanguages: List<String>) {
        val grant = api.registerDownload(title.id)              // account limits checked first
        val item = streamingItem(grant.session, title)
        val helper = DownloadHelper.Factory()
            .setRenderersFactory(DefaultRenderersFactory(context))
            .setDataSourceFactory(dataSourceFactory)
            .create(item)
        try {
            helper.prepareAwait()                               // suspendCancellableCoroutine over prepare()
            // Media3's download defaults pick ONE representation; a plain TrackSelectionParameters.Builder()
            // would select, and download, every rung of the ladder below the cap.
            val params = DownloadHelper.DEFAULT_TRACK_SELECTOR_PARAMETERS.buildUpon()
                .setMaxVideoSize(Int.MAX_VALUE, maxHeight)      // for example 720p
                .setPreferredAudioLanguages(*audioLanguages.toTypedArray())
                .build()
            for (period in 0 until helper.periodCount) {
                helper.clearTrackSelections(period)
                helper.addTrackSelection(period, params)
            }
            helper.addAudioLanguagesToSelection(*audioLanguages.toTypedArray())   // params alone picks one
            // Persistent licence for the protected format, bound to this device.
            // protectedFormat(): app helper returning the selected video Format with its drmInitData.
            val keySetId = licenses.downloadPersistent(grant.session, helper.protectedFormat())
            val request = helper.getDownloadRequest(title.id, /* data = */ null).copyWithKeySetId(keySetId)
            DownloadService.sendAddDownload(context, VideoDownloadService::class.java, request, false)
        } finally {
            helper.release()
        }
    }
}
```

`OfflineLicenseStore.downloadPersistent` wraps `OfflineLicenseHelper.newWidevineInstance(...)`, with the session's licence token as a header, and `downloadLicense(format)`, which blocks and so runs on `Dispatchers.IO`; the same store exposes `getLicenseDurationRemainingSec` for the UI, renews licences from a worker when online, and calls `releaseLicense` when a download is deleted (queued until there is a connection). Playing a download uses `DownloadRequest.toMediaItem()`, a read-only `CacheDataSource` over the download cache, and a `DrmConfiguration` with `setKeySetId(keySetId)`.

### Quality-of-experience reporting

```kotlin
@OptIn(UnstableApi::class)
class QoeReporter @Inject constructor(
    private val context: PlaybackContextProvider,   // network type, device, Widevine level, cap, CDN
    private val uploader: TelemetryQueue,           // Room-backed, flushed by WorkManager
) {
    fun listener(): AnalyticsListener =
        PlaybackStatsListener(/* keepHistory = */ false) { eventTime, stats ->
            uploader.enqueue(
                QoeSummary(
                    mediaId = eventTime.mediaId(),
                    joinTimeMs = stats.meanJoinTimeMs,                   // player part of start time; add the session call
                    playTimeMs = stats.totalPlayTimeMs,
                    rebufferCount = stats.totalRebufferCount,
                    rebufferTimeMs = stats.totalRebufferTimeMs,
                    meanVideoBitrate = stats.meanVideoFormatBitrate,
                    droppedFrames = stats.totalDroppedFrames,
                    fatalErrors = stats.fatalErrorCount,
                    context = context.snapshot(),
                )
            )
        }

    private fun AnalyticsListener.EventTime.mediaId(): String? =
        if (timeline.isEmpty) null
        else timeline.getWindow(windowIndex, Timeline.Window()).mediaItem.mediaId
}
```

The listener reports when a playback ends or the item changes. Real-time incident dashboards use the heartbeat summary instead, and the batch upload is sampled for heavy users.

### Reacting to heat

```kotlin
@RequiresApi(29)
fun PowerManager.thermalFlow(): Flow<Thermal> = callbackFlow {
    fun map(status: Int) = when {
        status >= PowerManager.THERMAL_STATUS_SEVERE -> Thermal.Severe
        status >= PowerManager.THERMAL_STATUS_MODERATE -> Thermal.Moderate
        else -> Thermal.Normal
    }
    val listener = PowerManager.OnThermalStatusChangedListener { trySend(map(it)) }
    trySend(map(currentThermalStatus))
    addThermalStatusListener({ it.run() }, listener)   // direct executor: trySend is thread-safe and quick
    awaitClose { removeThermalStatusListener(listener) }
}.distinctUntilChanged()
```

This flow is one input of the policy. Acting at "moderate" lets the app lower quality smoothly before the system throttles the CPU and GPU and starts dropping frames.

## Pitfalls and interview traps

> [!TRAP]
> **"I would write my own bitrate algorithm."** ExoPlayer's track selection already balances throughput and buffer, and the interviewer wants to hear which levers you set: initial bitrate estimate, buffer durations, `TrackSelectionParameters` caps, and the policy inputs behind them. Custom ABR is a research project, not a client design.

> [!TRAP]
> **Owning the player in the screen's ViewModel.** It dies with the screen, background audio and the media notification must be rebuilt by hand, and Bluetooth, Auto and TV controllers cannot find it. Put the player in a `MediaSessionService` and connect with a `MediaController`.

> [!TRAP]
> **Starting playback from a push or after boot on Android 17.** Background audio needs a visible activity or a foreground service with while-in-use capability (for apps targeting 37). A playback started without a user interaction plays silence and the audio focus request fails, with no exception.

> [!TRAP]
> **`TextureView` for DRM content.** Secure L1 output requires a `SurfaceView`; with a `TextureView` HD content fails or falls back to lower quality. `SurfaceView` also uses less power.

> [!WARNING]
> **Ignoring the `dataSync` time cap for downloads.** On Android 15+ a `dataSync` foreground service gets 6 hours per 24 hours; a large queue on a slow network reaches it, the system calls `onTimeout` and the service must stop within seconds or the app crashes (Media3's `DownloadService` stops itself). Design downloads to stop and resume cleanly, and consider user-initiated data transfer jobs.

> [!WARNING]
> **Autoplaying previews with the main, secure player or one player per card.** Secure decoders and DRM sessions are limited per device, codec memory is outside the heap but counts toward memory limits, and heat follows. One pooled, muted, non-DRM preview at a time.

## Interview questions

### Q1. How does adaptive streaming work in ExoPlayer, and what does the app control?

The manifest lists representations of the same content at different bitrates, each split into short segments. For each next segment, `AdaptiveTrackSelection` picks a representation using the `BandwidthMeter`'s throughput estimate and the current buffer level, upgrading only with enough buffer and dropping quickly when the buffer runs low. `LoadControl` decides how much to buffer before starting, after a rebuffer, and at most. The app controls the initial bitrate estimate, the buffer durations, and `TrackSelectionParameters` caps such as maximum size and bitrate, languages and disabled tracks; ABR works inside those limits.

### Q2. How do you make video start fast?

Treat startup as a chain of round trips and remove them. Create the playback session on the details screen so Play already has the manifest URL and licence token. Let ExoPlayer request the licence while it loads media. Start from a conservative initial bitrate estimate with a short `bufferForPlaybackMs`, so the first frame comes from a small segment and ABR climbs afterwards. Pass the resume position to `setMediaItem` so the right segment loads first. Reuse one HTTP/2 client so connections are warm, and preload the likely next item, such as the next episode, with Media3's preload manager. Then measure start time by network type and device.

> [!SENIOR]
> Name the trade-off: a shorter start buffer means faster start but a higher risk of an early stall, so `bufferForPlaybackAfterRebufferMs` is set longer to avoid a second stall, and both are remote config tuned by experiment.

### Q3. Why put the player in a MediaSessionService?

Because playback is not a screen. The service owns one ExoPlayer and a `MediaSession`, so leaving the app keeps audio playing, the media notification and lock screen controls appear, Bluetooth headsets, Android Auto, TV remotes and the system output switcher can control it, and PiP and rotation never interrupt playback. Media3 promotes the service to a `mediaPlayback` foreground service while playing and demotes it about ten minutes after a pause. The cost is an asynchronous `MediaController` connection in the UI and custom session commands for ExoPlayer-specific features.

### Q4. What changes with Android 17 for background playback?

For all apps on Android 17, audio from the background, audio focus requests and volume changes require a visible activity, PiP included, or a running foreground service that is not `shortService`. Apps targeting API 37 also need that service to have while-in-use capability, which comes from starting playback in the visible app or from a user interaction like a headset media button. Failures are silent. So playback must never start from a push or boot, playback resumption is handled through `onPlaybackResumption` when the user presses play, and the team tests with the audio hardening switch to turn silent failures into exceptions.

### Q5. Walk me through Widevine DRM on Android.

The media item carries a Widevine `DrmConfiguration` with the licence URL and a short-lived token header. When ExoPlayer sees a protected format, its DRM session manager opens a `MediaDrm` session, gets a key request, and posts it to our licence proxy, which checks the token, entitlement and device level and forwards to the Widevine service. The licence returns, keys load into the secure environment, and decryption and decoding happen there on L1 devices. The first play on a device may need provisioning. Studios usually limit HD to L1, so the client reports its security level and HDCP level and the server caps L3 devices; output goes to a `SurfaceView`.

### Q6. How do offline downloads work?

Media3's `DownloadManager` runs inside a `DownloadService` subclass, which is a `dataSync` foreground service with a progress notification. `DownloadHelper` prepares the adaptive item so the app selects one video representation, the right audio languages and subtitles; segments go into a dedicated `SimpleCache` with no eviction. Before any bytes move, the server registers the download against account limits, and the app fetches a persistent licence with `OfflineLicenseHelper`, storing the key set ID with the request. Playback uses a read-only `CacheDataSource` and the same key set ID. Requirements such as unmetered network and storage not low are enforced by the manager; a scheduler restarts it when they are met only below API 31, while on newer versions the service waits in the foreground.

### Q7. What can go wrong with downloads on modern Android?

The `dataSync` foreground service has 6 hours per 24 hours on Android 15+, then `onTimeout` and a required stop. Since Android 12 the service cannot be restarted from the background, so waiting for Wi-Fi uses up those hours and stopped downloads continue when the app is next opened. Licences expire, sometimes 48 hours after first play, and need a connection to renew. Storage fills, users clear data, and another device can revoke a download when the account limit is hit. The design stops and resumes cleanly at segment granularity, shows licence expiry in the UI, renews in a worker, checks allocatable space first, and treats user-initiated data transfer jobs as the platform alternative for big user-started transfers.

### Q8. How do you choose the quality cap?

A pure policy function takes network metering and Data Saver, the user's quality settings for Wi-Fi and cellular, thermal status, battery saver, Widevine level and whether the app is in the background without PiP, and produces a maximum height, a maximum bitrate and whether video is disabled. The service recomputes it whenever an input flow changes and applies it through `TrackSelectionParameters`, so ABR keeps adapting within it. Being a pure function, it is unit-tested exhaustively, and its thresholds come from remote config per device class.

### Q9. How do you sync resume positions across devices?

The service writes the position to Room every 10 seconds and on pause, stop and end, so a killed process still resumes within a few seconds of the right place. Uploads are throttled, piggybacked on the heartbeat while playing and sent on stop by a unique WorkManager job per title that replaces older ones. The server keeps the most recently updated position, not the furthest, so rewatching a scene is respected, and near the credits the title counts as finished and "continue watching" points to the next episode. The playback session response includes the server's resume hint, and the client uses the newer of local and server values. Times are corrected to the server's clock and capped by the server, so a wrong phone clock cannot win.

### Q10. How do you implement picture in picture properly?

On Android 12+, set `PictureInPictureParams` with auto-enter enabled while playing, the video's aspect ratio and a source rect hint, updating them when the size or play state changes and disabling auto-enter when paused; before 12, enter from `onUserLeaveHint`. In PiP the UI hides controls and overlays, and the media session supplies the play and pause actions. The activity handles size and orientation changes itself so the surface survives, and because the player lives in the service, nothing restarts. A visible PiP window also satisfies Android 17's background audio rule.

### Q11. Why not autoplay previews in every visible card?

Each player needs a decoder, and devices have a small number of hardware decoders and even fewer secure ones; DRM sessions are limited too. Several decoding streams heat the phone, drain the battery and use data the user did not ask to spend. So the app plays at most one muted preview, after the item has been still for about a second, only on unmetered networks or with permission, from a small non-DRM rendition through a pooled player, and releases it on scroll. Media3's preload manager and player pool make that pattern cheap.

### Q12. What happens when the network drops for 20 seconds during playback?

The buffer covers the first part; how much depends on the maximum buffer and how long the player has been running. ExoPlayer retries failed loads with backoff while the buffer plays out. If the buffer empties and a load has already failed more than three times (the default), the player does not wait: it stops with an I/O `PlaybackException`. The app then shows "reconnecting" and calls `prepare()` when connectivity returns, or raises the retry count with a `LoadErrorHandlingPolicy`. Playback continues from the same position without a new session, usually at a lower representation until the bandwidth estimate recovers. If the gap outlives the manifest URL's or licence token's validity, the app fetches a new playback session and rebuilds the item at the current position. QoE records the rebuffer and its duration.

### Q13. What would you measure, and how?

Video start time, start failures by error type, exits before start, rebuffer ratio and count, time-weighted delivered bitrate and resolution, dropped frames and fatal errors after start. `PlaybackStatsListener` on the service's ExoPlayer produces per-playback summaries; the app adds context such as network type, device model, Widevine level, the active quality cap and CDN, batches them through WorkManager and samples heavy users. Heartbeats carry a compact live summary for incident dashboards. Every release is compared on these metrics during a staged rollout.

### Q14. How would you structure the code so phone, tablet, TV and downloads share playback?

The player factory, policy, DRM configuration, QoE and the `PlaybackService` live in UI-free modules; downloads in their own module with the download service and licence store. Phone, tablet and TV UIs are separate feature modules that connect to the same session through `MediaController`, and Media3's Compose player components handle D-pad focus on TV. Remote config differs by device class (buffer sizes, caps, codec preferences), not code paths. That also makes Cast and Android Auto style controllers work without UI changes, because they talk to the same session.

### Q15. What would you change to support live events?

The manifest becomes dynamic and refreshes; the player tracks the live edge and its target offset, and Media3's live configuration adjusts playback speed slightly to hold that offset. Startup aims for the live edge rather than a resume position, DVR windows bound seeking, and buffers are smaller to stay close to live. The backend scales with sudden concurrency spikes, so the client adds jitter to session creation and heartbeats, and QoE adds live latency as a metric. Low-latency modes trade stability for delay, so they become a per-event flag.

## Problem solving

### Problem 1: Choose an initial bitrate for a fast first frame

Before any segment downloads, ExoPlayer has no throughput sample. Given the network type and the device's recent history, write a function that returns the initial bitrate estimate to configure, preferring a slightly low guess.

#### Solution

```kotlin
enum class NetType { Wifi, Ethernet, Cellular5G, Cellular4G, Cellular3G, Unknown }

data class ThroughputSample(val net: NetType, val bitsPerSecond: Long, val atMillis: Long)

fun initialBitrateEstimate(
    net: NetType,
    history: List<ThroughputSample>,           // from previous sessions, stored in DataStore
    nowMillis: Long,
    defaults: Map<NetType, Long>,              // remote config, for example Wifi to 4_000_000
): Long {
    val recent = history
        .filter { it.net == net && nowMillis - it.atMillis < 24 * 3_600_000L }
        .map { it.bitsPerSecond }
        .sorted()
    val fallback = defaults[net] ?: defaults.getValue(NetType.Unknown)
    if (recent.size < 3) return fallback
    val p25 = recent[(recent.size - 1) / 4]    // a low percentile: being wrong low costs less
    return minOf(p25, fallback * 2)            // do not trust history far above the default
}
```

A low guess starts on a small representation, so the first frame needs fewer bytes; ABR climbs within a few segments. A high guess starts on a large segment that may stall before the first frame, the worst outcome for abandonment. Using the 25th percentile of the last day's samples on the same network type adapts to the user's real connection while staying conservative, and the cap protects against a stale fast sample (yesterday's office Wi-Fi). O(n log n) in the history size, which is small. Computed for each network type, the results go into `DefaultBandwidthMeter.Builder.setInitialBitrateEstimate(networkType, bitrate)` when the player is built.

### Problem 2: Free storage for a new download

The user wants to download an episode of `needed` bytes. Existing downloads have a size, whether they were watched to the end, last-played time and licence expiry. Write a function that picks which downloads to suggest deleting, never touching unwatched ones unless nothing else frees enough.

#### Solution

```kotlin
data class StoredDownload(
    val id: String,
    val bytes: Long,
    val finished: Boolean,
    val lastPlayedAt: Long?,                  // null if never played
    val licenceExpiresAt: Long?,
)

fun suggestDeletions(downloads: List<StoredDownload>, needed: Long, free: Long, now: Long): List<StoredDownload>? {
    if (free >= needed) return emptyList()
    val expired = downloads.filter { it.licenceExpiresAt != null && it.licenceExpiresAt <= now }.toSet()
    val finished = downloads.filter { it.finished && it !in expired }.sortedBy { it.lastPlayedAt ?: 0 }
    val unwatched = downloads.filter { !it.finished && it !in expired }
        .sortedWith(compareBy<StoredDownload> { it.lastPlayedAt == null }.thenBy { it.lastPlayedAt ?: 0 })
    var freed = free
    val picked = mutableListOf<StoredDownload>()
    for (d in expired + finished + unwatched) {              // unusable, then watched, then the rest
        if (freed >= needed) break
        picked += d
        freed += d.bytes
    }
    return if (freed >= needed) picked else null              // null: even deleting all is not enough
}
```

Expired licences go first because those files cannot play anyway; then finished titles, least recently played first; unwatched ones only as a last resort, preferring ones that were started over ones never opened. The greedy order is O(n log n) and matches what users expect better than "biggest first". The function only suggests: the UI shows the list and the user confirms, and deletion also releases each offline licence and frees the account's download slot on the server.

## Recap

- ExoPlayer owns ABR, buffering, decoding and DRM sessions; the app owns policy, lifecycle, licences, downloads, resume and measurement.
- Levers: initial bitrate estimate, `LoadControl` buffer durations, `TrackSelectionParameters` caps from a pure, tested policy function.
- Startup is round trips: early session, overlapped licence, resume at prepare, warm connections, preload the likely next item.
- One player in a `MediaSessionService`, UI through `MediaController`; Android 17 needs a visible activity or a while-in-use FGS for background audio.
- PiP with auto-enter and source rect hints; `SurfaceView` for secure output; large screens on API 37 cannot lock orientation.
- Widevine: L1 for HD, provisioning, HDCP, multi-session, short-lived tokens through a licence proxy.
- Downloads: `DownloadService` as `dataSync` FGS with its 6-hour daily cap, `DownloadHelper` track choice, persistent licences, server-side limits, read-only cache playback.
- One pooled, muted, non-DRM preview at a time; thermal and battery feed the cap.
- Measure start time, start failures, rebuffering, delivered bitrate and dropped frames with context, via `PlaybackStatsListener` and heartbeats.
