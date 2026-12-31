---
title: "Design a Video Streaming App in React Native"
summary: How to design a Netflix-style React Native app where native players do the media work and JavaScript owns policy, covering the JS and native split, choosing expo-video or react-native-video, HLS and DASH with FairPlay and Widevine, fast start, autoplay previews in lists, offline downloads through a native module, resume sync, picture in picture, casting, QoE analytics, OTA limits and rollout.
level: senior
tags: [system-design, video, streaming, hls, drm, offline, expo-video, react-native-video, performance, react-native]
checked: 2026-12-23
---

## Overview

> "Design a subscription video app like Netflix or Disney+ in React Native, for iOS and Android phones and tablets. Users browse a personalised catalogue, watch films and series in high quality, download episodes for a flight, continue on another device where they stopped, use picture in picture and cast to a TV. Content is DRM protected. Walk me through the client."

This prompt tests one question above all others in a React Native round: **do you know what must not run in JavaScript?** A video frame is decoded by hardware, composited by the system and synchronised with audio by the native player many times a second. None of that can or should touch the JS thread. A candidate who describes "a video component that receives frames" or "progress updates in Redux every frame" has failed the round in the first five minutes.

The app has two halves with very different priorities:

- **Browse** is an image-heavy, personalised feed: rails of posters, a hero banner, search and detail pages. It is a list performance, caching and server-state problem, solved with the same tools as any feed (FlashList, an image cache, TanStack Query).
- **Play** is a real-time media pipeline run by **AVPlayer on iOS and Media3 ExoPlayer on Android**. Its quality metrics (time to first frame, rebuffering, average bitrate, playback failures) drive retention, so the app must shape the player's choices and measure them.

The core idea to say early: **the native player owns streaming, decoding, DRM key exchange and rendering; JavaScript owns policy and orchestration**: which title and resume position, which caps apply on cellular or when the battery is low, when to prefetch, how downloads are scheduled, and how quality is reported. The bridge between them carries commands and coarse events, never frames or per-frame data.

> [!NOTE]
> **Coming from Flutter or iOS:** this is the same split as Flutter's `video_player` plugin, where a platform texture or view shows native player output and Dart only sends commands. On iOS you would write `AVPlayer` code directly; in React Native the same `AVPlayer` runs underneath, wrapped by a library such as `expo-video`, and your TypeScript talks to it through a Fabric view and a native module.

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Expo (CNG) or bare React Native? | Decides the player library, how native config is applied, and how much custom native code is comfortable | Expo with development builds and config plugins, custom native modules where needed |
| Which DRM systems and security levels? | FairPlay on iOS, Widevine on Android; studios may require hardware-backed Widevine L1 for HD | FairPlay and Widevine, HD only on L1 devices |
| Offline downloads? | Requires persistent licences and a native download manager on both platforms | Yes, up to 25 downloads per account, 30-day licence, 48 hours after first play |
| Live content? | Changes latency targets, DVR windows and the seek bar | Video on demand first; live events later as a follow-up |
| Previews in the browse feed? | Autoplay previews multiply decoder, memory and data cost | Muted hero preview plus focused-row previews on Wi-Fi only |
| Profiles and concurrent stream limits? | Session heartbeats and licence policy | Up to 5 profiles, 2 to 4 concurrent streams by plan |
| TV and casting? | Chromecast and AirPlay, and whether a TV app shares code | Cast and AirPlay from phone; TV apps are a separate project |
| Markets and networks? | Low-bandwidth markets need data saver and lower start bitrates | Global, including slow cellular markets |

### Functional requirements

1. Browse a personalised home with rails, search, title detail pages, and a "continue watching" row.
2. Play on-demand titles with adaptive streaming, subtitles, alternate audio, skip intro and next episode.
3. Resume where the user stopped, on any device.
4. Download episodes and films for offline viewing, with expiry rules.
5. Picture in picture, background audio for some content (for example music concerts), lock screen controls.
6. Cast to Chromecast and AirPlay.
7. Parental controls and profile switching.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Time to first frame after pressing Play | p50 under 1.5 s, p90 under 3 s on 4G |
| Rebuffering ratio | under 0.5 percent of watch time |
| Playback failures | under 0.3 percent of attempts |
| Browse scrolling | 60 fps on a mid-range Android phone (UI thread and JS thread both under 16 ms) |
| Cold start to interactive home | p50 under 2 s on a three-year-old Android phone |
| Memory | no more than one decoding player per screen in steady state |
| Crash-free sessions | 99.9 percent, with native and JS crashes symbolicated |
| Offline | downloads survive app kill and resume; playback works in airplane mode |

### Scale estimates

- 20 million monthly active users, 2 million peak concurrent streams.
- A 45-minute episode at an average of 3 Mbps is about 1 GB. The CDN carries the bytes; the client's job is to start fast and pick sensible caps.
- Heartbeats: one every 30 to 60 seconds per active stream means 30,000 to 60,000 requests per second at peak. That is why heartbeats are small and why the client does not send a progress write every second.
- QoE events: around 20 events per playback session plus periodic samples. Batched, compressed and sampled for low-value events.
- Catalogue: tens of thousands of titles, so posters are served at multiple sizes and the client asks for the size it displays.

### Out of scope

Encoding and packaging pipelines, the recommendation system, the CDN topology, and TV apps (except as a code-sharing follow-up).

### High-level architecture

```mermaid
flowchart TD
  subgraph JS["JavaScript: Hermes, JS thread"]
    UI["Screens and navigation"]
    QC["Server cache: TanStack Query"]
    PS["Playback store: small, coarse state"]
    POL["Streaming policy"]
    DLJ["Downloads index and scheduler"]
    QOE["QoE reporter"]
  end
  subgraph NATIVE["Native: main thread and player threads"]
    VV["Video view: Fabric component"]
    PL["Player engine: AVPlayer or ExoPlayer"]
    DRM["DRM: FairPlay or Widevine"]
    DM["Download manager module"]
    SYS["PiP, now playing, cast, audio session"]
  end
  subgraph BACKEND["Backend"]
    API["Catalogue and home API"]
    PB["Playback API: grants and heartbeats"]
    LIC["Licence server"]
    CDN["CDN: manifests and segments"]
    TEL["Telemetry ingest"]
  end
  UI --> QC --> API
  UI --> PS
  PS --> POL
  POL -->|"commands"| PL
  PL -->|"coarse events"| PS
  VV --- PL
  PL --> CDN
  PL --> DRM --> LIC
  DLJ --> DM --> CDN
  DM --> DRM
  PS --> QOE --> TEL
  PS --> PB
  SYS --- PL
```

Read it in two directions. **Downwards**, JavaScript sends a small set of commands: load this source with these DRM options and this start position, play, pause, seek, set caps, select a subtitle track. **Upwards**, the player sends coarse events: status changed, playing changed, time update at a chosen interval (for example once a second), buffering started and ended, error, track list changed. Those events feed a small store that drives the UI and the QoE reporter.

### The JS versus native split

| Responsibility | Where it runs | Why |
| --- | --- | --- |
| Segment download, adaptive bitrate, decode, render, A/V sync | Native player threads and hardware decoder | Real-time work; the JS thread is single, and a garbage collection pause must never cause a stall |
| DRM key exchange | Native (`AVContentKeySession`, `MediaDrm`) via the library | Keys never enter JS memory; licence requests are signed natively |
| Licence request authentication headers | JS provides a short-lived token; native attaches it | Token comes from the playback API call JS already made |
| Policy: caps, start position, prefetch, which player is active | JS | Product logic that changes often and benefits from OTA updates |
| Controls overlay, scrubbing, skip intro, next episode | JS UI, with gestures and animation on the UI thread (Reanimated, Gesture Handler) | Rich UI that must feel native; the scrub thumb follows the finger without crossing to JS |
| Downloads: transfer, persistence, licence storage | Native download manager, wrapped in a module | Must run while the app is suspended or killed by the system; OS APIs are native only |
| Downloads index, UI, quotas, expiry display | JS, backed by SQLite | Product logic, joins with catalogue data |
| PiP, lock screen, audio session, casting | Native, configured by config plugins and controlled from JS | Platform integrations with entitlements and manifest entries |

> [!SENIOR]
> Say the rule out loud: **anything with a deadline shorter than a frame, or that must keep working while JS is paused, belongs in native code**. React Native is excellent at the orchestration layer of a media app, and a team that respects the boundary gets one codebase for 90 percent of the product while keeping native playback quality.

### Choosing the player library

| Option | What it is (December 2026) | Strengths | Weaknesses | Pick when |
| --- | --- | --- | --- | --- |
| `expo-video` | Expo's player (`useVideoPlayer` hook plus `VideoView`), version 58 for SDK 58 | Player object separate from the view; DRM (FairPlay, Widevine, PlayReady, ClearKey); PiP; background playback with now-playing metadata; preloading by creating a player without a view; maintained in step with Expo SDKs | No download manager; built-in caching is a best-effort cache, not offline downloads (and cannot cache DRM content or HLS on iOS) | Expo apps, which is most new apps |
| `react-native-video` 6.x | The long-standing community player, latest stable 6.20 | Mature, many props (`drm`, `bufferConfig`, `maxBitRate`, track selection), large user base | Component-centric API; offline downloads are a separate commercial SDK from the maintainers | Bare apps or apps already on it |
| `react-native-video` 7 | Rewrite on Nitro Modules with `useVideoPlayer` and `VideoView`, at release candidate on the `next` tag in December 2026 | Player and view split, New Architecture native, plugin system | Not yet stable; breaking changes possible | Evaluate now, adopt when stable |
| Own Fabric component | A custom native component wrapping AVPlayer and Media3 | Full control of ABR, analytics hooks, DRM flows | You own two players forever | Very large teams with dedicated player engineers |

The decision for this design: **`expo-video` for streaming playback**, behind a thin `PlayerAdapter` interface in our own package so that the rest of the app never imports the library directly, and **a custom native module for downloads**, because no free library covers offline DRM downloads on both platforms. If we were bare and already on `react-native-video` 6, I would stay there and plan the move to 7 after it is stable.

> [!WARNING]
> Library versions and capabilities in the media space change quickly. In the interview, name the library, name the capability you depend on (DRM type, PiP, caps, track selection), and say you would confirm it against the current docs before committing. That sounds more senior than a confident claim that turns out to be one release old.

### Module breakdown

| Package or feature | Contents | Notes |
| --- | --- | --- |
| `app` | Navigation container, providers, composition root | Thin |
| `features/browse` | Home rails, search, title detail | FlashList, image cache, TanStack Query |
| `features/player` | Player screen, controls overlay, gestures, skip intro, next episode | Depends only on `player-core` |
| `player-core` | `PlayerAdapter` interface, `expo-video` implementation, streaming policy, playback store, QoE reporter | No UI; unit-tested with a fake adapter |
| `features/downloads` | Downloads screen, quota logic, expiry display | Uses `downloads-native` |
| `downloads-native` | Turbo Native Module (Swift and Kotlin) and its TypeScript spec | Owned by the player team |
| `platform/*` | API client, auth, flags, analytics, storage, design system | Shared |

### Data model

```typescript
// Catalogue entities, cached by TanStack Query and never edited locally.
type TitleId = string & { readonly __brand: 'TitleId' };
type EpisodeId = string & { readonly __brand: 'EpisodeId' };

interface Title {
  id: TitleId;
  kind: 'film' | 'series';
  name: string;
  artwork: { posterUrlTemplate: string; heroUrlTemplate: string }; // "{w}" placeholder for width
  maturityRating: string;
  seasons?: { number: number; episodeIds: EpisodeId[] }[];
}

// Returned by the playback API for one play attempt.
interface PlaybackGrant {
  sessionId: string;
  manifestUrl: string; // signed, short-lived CDN URL
  contentType: 'hls' | 'dash';
  drm?: { type: 'fairplay' | 'widevine'; licenceUrl: string; certificateUrl?: string; token: string };
  resumeAtSeconds: number;
  heartbeatIntervalSeconds: number;
  caps: { maxHeight: number; maxBitrateKbps?: number }; // plan and device entitlements
  markers: { introStart?: number; introEnd?: number; creditsStart?: number };
}

// Local, persisted in SQLite, one row per (profile, title or episode).
interface ResumePoint {
  profileId: string;
  contentId: string;
  positionSeconds: number;
  durationSeconds: number;
  updatedAt: number; // epoch ms on this device
  deviceId: string;
  synced: boolean;
}

// Local index of downloads; the native module is the source of truth for bytes on disk.
interface DownloadRecord {
  contentId: string;
  profileId: string;
  state: 'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'expired';
  bytesDownloaded: number;
  bytesExpected: number;
  licenceExpiresAt?: number;
  playbackWindowEndsAt?: number; // set at first offline play
  nativeTaskId?: string;
  errorCode?: string;
}
```

### API contract

```bash
# Home: rails, each paginated on its own, personalised per profile
GET /v1/profiles/{profileId}/home?cursor=...
-> { rails: [{ id, kind: "continue" | "top10" | "genre", items: [TitleCard], nextCursor }], etag }

GET /v1/titles/{titleId}?profileId=...
-> Title with seasons and per-episode availability

# Playback grant: one per play attempt, short-lived
POST /v1/playback/grants
{ contentId, profileId, deviceCapabilities: { drm: "widevine", securityLevel: "L1", hdr: true, maxHeight: 2160, codecs: ["hevc","avc"] }, network: "wifi" | "cellular" }
-> 200 PlaybackGrant
-> 403 { code: "geo_blocked" | "maturity_blocked" }
-> 409 { code: "concurrent_limit", activeDevices: [...] }

# Licence: called by the native player through the URL in the grant
POST /v1/licences/{fairplay|widevine}
Authorization: Bearer <grant token>
<opaque SPC or Widevine challenge bytes>
-> <opaque CKC or licence bytes>

# Heartbeat: keeps the session alive, enforces concurrency, carries the position
POST /v1/playback/sessions/{sessionId}/heartbeat
{ positionSeconds, state: "playing" | "paused" | "buffering" }
-> 200 { continue: true } | 409 { code: "session_revoked" }

# Resume points, batched and idempotent on (profileId, contentId, updatedAt)
PUT /v1/profiles/{profileId}/progress
{ items: [{ contentId, positionSeconds, durationSeconds, updatedAt, deviceId }] }
GET /v1/profiles/{profileId}/progress?since=...

# Downloads: ask for an offline licence and register the download for quota
POST /v1/downloads
{ contentId, profileId, deviceId }
-> 201 { downloadId, manifestUrl, drm: { licenceUrl, token }, licenceExpiresAt, playbackWindowHours }
DELETE /v1/downloads/{downloadId}
```

Contract rules worth saying:

- **The grant carries caps** computed by the server from the plan, the device's DRM security level and the region. The client can lower caps (cellular, data saver, low battery) but never raise them.
- **Signed manifest URLs are short-lived** and bound to the session, so a leaked URL is useless within minutes.
- **The home response has an ETag** and is cached, so a cold start renders the last home instantly and refreshes behind it.

### How adaptive streaming works, one level down

1. The player receives a **multivariant playlist** (HLS) or an **MPD** (DASH) listing variants: bitrate, resolution, codecs and the URL of each variant's media playlist. Audio and subtitles are separate renditions.
2. It picks a starting variant from its throughput estimate, downloads the media playlist and the first **segments** (typically 2 to 6 seconds of fMP4 or CMAF each), and starts when enough is buffered.
3. During playback its **adaptive bitrate (ABR)** logic switches variants at segment boundaries based on throughput and buffer level. You do not write ABR in React Native; you **constrain** it (peak bitrate, maximum resolution) where the library exposes those controls, and you report what it chose.
4. Encrypted content triggers a **licence request**: on iOS, AVFoundation asks a content key session for the key of an `skd://` URI and the app returns the licence server's response; on Android, Media3 calls a `MediaDrmCallback` that posts the Widevine challenge. Libraries implement this for you from the DRM options you pass: licence URL, headers (your token) and, for FairPlay, the certificate URL.
5. Hardware decoders produce frames that the system composites directly into the player's surface. JavaScript never sees them, which is why video playback in React Native costs about the same CPU as in a native app.

```mermaid
sequenceDiagram
  participant U as User
  participant JS as JS player screen
  participant API as Playback API
  participant P as Native player
  participant CDN as CDN
  participant LIC as Licence server
  U->>JS: tap Play on detail page
  JS->>API: POST grant with device capabilities
  API-->>JS: manifest URL, DRM options, resume 1312 s, caps
  JS->>P: replace source with DRM options and start position
  P->>CDN: multivariant playlist
  P->>CDN: media playlist and first segments at resume position
  P->>LIC: licence challenge with grant token header
  LIC-->>P: licence
  P-->>JS: statusChange readyToPlay
  P-->>JS: playingChange true
  JS->>JS: record time to first frame and send QoE start event
```

> [!TIP]
> Two cheap wins: **request the grant while the user is on the detail page** (most users who open a detail page press Play), and **give the player the start position with the source** rather than playing from zero and seeking, so it never downloads segments it will throw away.

### State layers

A media app has more kinds of state than most, and putting them in the wrong layer is the most common source of jank.

| State | Layer | Notes |
| --- | --- | --- |
| Home rails, titles, search results | TanStack Query cache, persisted for instant cold start | `staleTime` of a few minutes; `focusManager` wired to `AppState` so returning to the app refreshes |
| Playback grant | Fetched imperatively by the player feature; not cached across sessions | Expires; one per attempt |
| Playback status (idle, loading, playing, paused, buffering, ended, error) | A small Zustand store or a reducer inside the player feature, fed by native events | Changes a few times per minute; fine for React re-renders |
| Current time for the UI label | Native event at 1 Hz into a ref plus a narrowly subscribed text component | Never in a global store that the whole screen reads |
| Scrub thumb position while dragging | Reanimated shared value on the UI thread | Crosses to JS only on release, as one seek command |
| Controls visibility, menus | Local component state | Ephemeral |
| Resume points, downloads index, settings | SQLite (`expo-sqlite` or `op-sqlite`) and MMKV | Survive restarts; downloads index reconciled with native state |
| Navigation state | React Navigation | Player is a full-screen modal route with orientation handling |

> [!TRAP]
> **Putting the playback position in a global store that the player screen reads with a broad selector.** At 4 Hz or more, every subscriber re-renders: controls, episode list, recommendations. On a mid-range Android phone that pushes the JS thread over budget and makes the controls feel sticky. Subscribe narrowly, update the time label in a leaf component, and keep the animated progress bar on the UI thread.

### Threading model

- **JS thread** runs React, the stores, the policy and the QoE reporter. Its budget per frame is the same 16 ms as the UI thread; playback does not depend on it, but the controls do.
- **UI (main) thread** runs Fabric mounting, gestures and Reanimated worklets. Scrubbing and the progress bar animate here.
- **Player threads** inside AVPlayer and ExoPlayer download segments, run ABR and feed the decoder. The library's native code dispatches events to JS on its own schedule.
- **Download manager** runs in the OS: `AVAssetDownloadURLSession` on iOS continues while the app is suspended and relaunches the app for completion events; Media3's `DownloadService` on Android is a foreground service with a notification.
- **Event rate is a design decision.** Ask the player for time updates at 1 Hz for labels and resume tracking. Do not ask for 60 Hz updates "for a smooth progress bar": the native view already renders smooth video, and the bar can interpolate between updates on the UI thread.

> [!NOTE]
> **Coming from Flutter or iOS:** think of the JS thread as Flutter's UI isolate or Swift's main actor, but slower and with a garbage collector. The equivalent of "do not do heavy work in `build`" or "do not block the main actor" is "do not stream high-frequency native data through React state".

### Fast start

Time to first frame is the metric product leadership watches. The levers, in order of impact:

1. **Prefetch the grant** on the detail page (or on long-press of a card), and hold it until it expires.
2. **Preload the player.** With `expo-video`, a player created with `useVideoPlayer` buffers its source even before a `VideoView` is attached, so the detail page can create the player with the grant's source and pass it to the player screen, which only attaches the view. Release it if the user leaves the page without playing.
3. **Start at the resume position** by passing it with the source.
4. **Start at a conservative bitrate** on cellular. The player ramps up within a few segments; a high first variant on a slow network is the classic cause of a 6-second start.
5. **Keep the manifest small.** Fewer variants and short media playlists download faster; this is a packaging decision you can ask the backend for.
6. **Show the poster frame instantly** and fade to video on the first `playing` event, so perceived start is immediate.
7. **Avoid JS work on the critical path.** Lazy-load the player feature's heavy modules (subtitle parsing, analytics adapters) after first frame.

### Browse feed with autoplay previews

Autoplay previews are expensive: every active decoder costs memory, battery and bandwidth, and Android devices have a hard limit on concurrent hardware decoders. The design:

- **One preview player at a time**, owned by the browse screen, not by each cell. The cell that is "most visible and settled" gets the player; others show posters.
- Use the list's **viewability callbacks** (`onViewableItemsChanged` with an `itemVisiblePercentThreshold` of around 80 and a minimum view time of 500 to 800 ms) so fast flinging does not start and stop players.
- **Muted, low bitrate, short preview assets** (a 30-second clip packaged at 480p is enough), on Wi-Fi only by default, and never in data saver or low power mode.
- FlashList v2 recycles cell views; keep the player outside the recycled cell or attach it through a single `VideoView` overlay positioned over the active cell, so recycling never tears down a player mid-preview.
- Stop the preview on blur, on scroll start, and when the app goes to the background.

### Offline downloads

Downloads are the hardest part of the client, and the part React Native libraries cover least. `expo-video`'s cache is a best-effort least-recently-used cache that the system may clear and that does not cache DRM or iOS HLS content, so it is not a download feature. The maintainers of `react-native-video` sell an offline SDK separately. For this design we write a **Turbo Native Module**, `DownloadsNative`, with a typed TypeScript spec and two implementations:

- **iOS:** `AVAssetDownloadURLSession` with a background configuration downloads HLS renditions (one video variant plus selected audio and subtitles). FairPlay **persistable keys** are requested through `AVContentKeySession` and stored as files the app passes back when playing offline.
- **Android:** Media3's `DownloadManager` with a `DownloadService` downloads DASH or HLS; the Widevine **offline licence** is obtained with `OfflineLicenseHelper` and its key set ID stored alongside the download.

JavaScript owns the **index** (what the user asked for, quotas, expiry display) in SQLite, and native owns the **bytes and licences**. Because either side can change while the other is not running, the module exposes a `listTasks()` method and the JS index **reconciles on every launch and foreground**.

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> downloading: slot free and network allowed
  downloading --> paused: user pause or network lost
  paused --> downloading: resume
  downloading --> completed: all segments and licence stored
  downloading --> failed: storage full or licence denied
  failed --> queued: retry
  completed --> expired: licence or window ended
  expired --> queued: renew licence online
  completed --> [*]: deleted
```

Rules that matter:

- **Licence before bytes.** Ask the server for the download (quota check) and the offline licence first; downloading 1 GB and then being refused a licence is a terrible experience.
- **Wi-Fi only by default**, with a per-download override; limit concurrent transfers to two.
- **Storage checks** before starting and on `failed` with an "insufficient space" code, with a clear message.
- **Expiry is enforced by the licence**, not by the UI. The UI shows the expiry from the index, but the DRM module refuses playback after it regardless of what JS believes.
- **Renew on connectivity**: when online, renew licences that expire within 48 hours if the business rules allow.
- **Profile-scoped**: deleting a profile or logging out deletes its downloads and licences.

> [!SENIOR]
> A senior answer names the reconciliation problem explicitly: the OS can finish, fail or purge a download while JavaScript is not running, and the user can delete files through system storage settings. Treat native as the source of truth for state on disk and JS as the source of truth for intent, and reconcile both ways at launch.

### Resume position sync

- Record the position **locally every 10 seconds** while playing and on pause, seek end, background and exit. Local writes are cheap (SQLite or MMKV) and protect against crashes.
- **Upload in batches**: on pause, exit, background, and every few minutes during playback, as one `PUT` with all unsynced points. The heartbeat also carries the position, so the server rarely lags more than a minute.
- **Conflict rule: latest `updatedAt` wins**, with the device ID as a tie-breaker. Clocks drift, so the server treats a timestamp from the future as its own receipt time, otherwise a phone with a wrong clock would win forever; for resume points this simple rule is good enough because the cost of being wrong is a few seconds.
- **Completion threshold**: past 95 percent or into the credits marker, mark the episode watched and move "continue watching" to the next episode.
- **Offline plays** write locally and sync when back online; the server merges with the same rule.

### Picture in picture, background audio, lock screen and casting

- **PiP** with `expo-video`: enable `supportsPictureInPicture` in the config plugin, then `allowsPictureInPicture` on `VideoView`, and `startsPictureInPictureAutomatically` for entering PiP when the user leaves the app (Android 12 and later, iOS). In PiP the React tree is still mounted; keep the player screen alive and do not pause on blur when PiP is active.
- **Background audio** needs `supportsBackgroundPlayback` in the config plugin and `staysActiveInBackground` on the player; `showNowPlayingNotification` with metadata (title, artwork) gives lock screen and notification controls.
- **Chromecast** through `react-native-google-cast` (4.x stable): the phone becomes a remote; the receiver app on the TV fetches its own grant and licence. Hand over the content ID and position, not the manifest URL.
- **AirPlay**: show the system route picker through a small native view if the library does not expose one; AirPlay of DRM content is handled by AVPlayer.
- All of these are **native configuration** (entitlements, `Info.plist` background modes, Android manifest service declarations) applied by config plugins at prebuild. That makes them binary changes, never OTA changes.

### DRM and content protection

- **FairPlay on iOS, Widevine on Android.** Studios commonly require Widevine L1 (hardware-backed) for HD and above; L3 devices get SD. The grant's caps encode this, using the security level the client reports and the server can verify through licence responses.
- **The licence request carries a short-lived token** from the grant, attached as a header in the DRM options. The licence server checks the session, entitlement and concurrency.
- **Keys never enter JavaScript.** The library passes licence bytes between the native DRM system and the server. If a library ever asks you to fetch the licence in JS and hand back bytes (some support a custom `getLicense` callback), keep it for special cases, because it moves secrets through the JS heap and adds latency.
- **Screen recording**: DRM-protected video is blanked by the OS in screenshots and recordings on both platforms when hardware DRM is used. You do not need `FLAG_SECURE` for the video itself, though you may add it for the whole player screen.
- **Output protection** (HDCP for external displays) is enforced by the licence policy, not by app code.

### Concurrent stream limits

The playback API counts active sessions by heartbeat. A new grant over the plan's limit returns `409 concurrent_limit` with the list of active devices, and the client offers "stop playback on another device". A heartbeat that returns `session_revoked` stops playback with a clear message. Heartbeats pause with playback, and a session without a heartbeat for two intervals expires, so a crashed app does not hold a slot forever.

### Failure modes and edge cases

| Failure | Detection | Client behaviour |
| --- | --- | --- |
| Network drops for 20 seconds | Player status goes to buffering; NetInfo reports offline | Keep the buffer playing; show a buffering spinner only after 1 s; resume automatically; never tear down the player |
| Signed manifest URL expires mid-session | Segment or playlist 403 | Request a new grant for the same session and replace the source at the current position |
| Licence request fails | Player error with DRM code | Retry once with a fresh grant; then show a specific error with a support code |
| Grant API down | 5xx or timeout | Retry with jitter; for downloaded titles, play offline |
| Device reports L3 only | Capabilities in grant request | Server caps at SD; UI shows "HD not available on this device" |
| App killed during download | Reconciliation on next launch | Native resumes the transfer; JS index updates from `listTasks()`. If the user force-quit the app on iOS, its tasks are gone and the item goes back to the queue |
| Storage full | Native error code | Pause queue, show storage message, offer to delete watched downloads |
| Clock changed by the user | Licence policy uses secure time | Offline playback refused if the licence cannot validate time; ask the user to go online |
| Two devices write different resume points | Server merge | Latest timestamp wins, future timestamps clamped to server time |
| Phone overheating or low power mode | Battery and thermal signals from a small native module | Lower caps, stop previews, prefer the stored download if one exists |
| Hermes or JS exception in the controls | Error boundary around the player screen | Native playback continues; error boundary shows minimal controls and reports the error |
| CDN edge serving errors | Repeated segment failures in QoE | Grant API can return an alternative CDN host; the client reports the failing host |

> [!TRAP]
> **Tearing down and recreating the player on every error.** Most mid-playback errors are transient (a few failed segments) and the native player retries them itself. Recreating the player loses the buffer and the DRM session and turns a 2-second hiccup into a 6-second restart. Recreate only on fatal errors, and then at the current position.

### Performance, memory and battery

- **One decoding player per screen** in steady state, plus at most one preloaded player. Release players on blur (navigation focus events) except when PiP is active.
- **Images dominate browse memory.** Use `expo-image` (or an equivalent cached image component) with server-side resizing to display size, `recyclingKey` for recycled cells, and memory-plus-disk caching. A 300 by 450 poster decoded at 1200 by 1800 costs 16 times the memory.
- **Lists**: FlashList v2 for rails and grids; horizontal rails nested in a vertical list need stable keys and fixed-size cells.
- **JS bundle**: keep the browse path small and lazy-load the player, downloads and settings features; Hermes bytecode and inline requires shorten startup. Covered in the startup and bundle size topic.
- **Battery**: video decode is cheap; screen brightness, radio use and previews are not. Previews on Wi-Fi only and short segments on cellular reduce radio wake-ups.
- **Thermal**: lower caps when the device reports a serious thermal state (iOS `ProcessInfo.thermalState`, Android `PowerManager` thermal status), exposed through a tiny native module.

### Security and privacy

- Tokens in secure storage (`expo-secure-store` or `react-native-keychain`); grants and licence tokens only in memory.
- No secrets in the JS bundle: Hermes bytecode is not encryption and is easy to inspect.
- No certificate pinning by default, and never for video segments (they are public bytes protected by DRM). If a studio's contract demands it for the account and playback APIs, pin your own keys, with a backup pin, an expiry and a remote kill switch.
- Profiles for children enforce maturity ratings server-side; the client only hides what the server already filters.
- QoE events carry a session ID and device class, not personal data; follow the regional consent rules for analytics.

### Quality of experience analytics

The events to collect, with the native event that produces each:

| Metric | Computed from |
| --- | --- |
| Time to first frame | Play tap timestamp to first `playing` event |
| Startup failure rate | Attempts that end in error before first frame |
| Rebuffering ratio | Total buffering time after start divided by watch time |
| Average and peak bitrate | Video track or bitrate change events, sampled every 30 s |
| Resolution distribution | Same as bitrate |
| Playback failure rate | Fatal errors after start |
| Exit before video start | User leaves during loading, a strong signal of slow start |

Batch events, compress them, flush on background, and sample high-volume samples (for example 10 percent of sessions) while keeping errors and start events at 100 percent. Tag every event with app version, OTA update ID, player library version, device model, OS, network type and CDN host, so that a regression can be traced to a release.

### Testing

- **Unit tests** (Jest) for the streaming policy, the resume merge rule, the downloads reconciliation and the QoE calculations, all pure functions.
- **Component tests** (React Native Testing Library) for the player screen with a **fake `PlayerAdapter`** that emits scripted events: loading, buffering, error, ended. This is where the adapter interface pays off.
- **Native module tests**: XCTest and JUnit tests for the download module's state mapping.
- **End-to-end** with Maestro or Detox on real devices for the critical journeys: browse, play, resume, download, airplane mode playback. DRM only works on physical devices (and FairPlay never in the iOS Simulator), so a small real-device farm is required.
- **Network conditioning**: run playback tests under throttled profiles (3G, lossy Wi-Fi) and assert on QoE metrics rather than exact timings.
- **Soak tests**: two hours of continuous playback to catch memory growth in JS (listeners not removed) and native.

### OTA updates and rollout

- **What OTA can change**: JS policy (caps, prefetch rules), UI, copy, analytics, bug fixes in JS. With EAS Update or a self-hosted server compatible with the Expo Updates protocol, the update is bound to a **runtime version** (or fingerprint) so it only reaches binaries with matching native code. App Center's hosted CodePush was retired on 31 March 2025; teams that relied on it moved to EAS Update, a self-hosted CodePush server, or another provider. Covered in the OTA topic.
- **What OTA cannot change**: anything in the player library, the download module, config plugins, entitlements, background modes. A fix in `expo-video` or our Swift download code needs a store release.
- **Feature flags** for the risky parts: previews, new ABR caps, a new download scheduler. Flags are evaluated at session start, never mid-playback.
- **Staged rollouts**: store phased release for binaries, percentage rollout for OTA updates, both watched on QoE dashboards segmented by app version and update ID. Roll back an OTA update by republishing the previous one; roll back a binary change with a flag.

### Trade-offs to state

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Player library | `expo-video` behind an adapter | `react-native-video` 6 or a custom Fabric player | Fits Expo, has DRM, PiP and preloading; adapter keeps the exit open |
| Downloads | Own Turbo Native Module | Commercial SDK | Free libraries do not cover offline DRM; a commercial SDK is a valid buy decision for a smaller team |
| Position updates | 1 Hz events, UI-thread interpolation | High-frequency events into React | Keeps the JS thread free for controls |
| Previews | One shared preview player, Wi-Fi only | Player per visible cell | Decoder limits, memory, data costs |
| Resume conflicts | Latest timestamp wins | Vector clocks or server-only | Cheap, good enough for seconds of drift |
| Offline playback rules | Enforced by DRM licence | Enforced in JS | JS can be modified; the licence cannot |

### What a senior answer adds

- A clear boundary: **native plays, JS decides**, with the event rate and the state layer for each piece of data.
- **Library choice as a risk decision** with an adapter and an exit, not a fan preference.
- The **reconciliation problem** for downloads and the rule that native is the source of truth for disk state.
- **QoE as a product requirement**: which metrics, how they are computed from native events, and how they are segmented by release and OTA update.
- What **OTA can and cannot fix** in a media app, and the store-release plan for native player changes.
- Device realities: decoder limits, L1 versus L3, thermal and low power states, real-device testing for DRM.

## Code examples

### Streaming policy as a pure function

```typescript
// player-core/src/policy.ts
// Pure function: easy to unit test and safe to change in an OTA update.
export interface PolicyInput {
  network: 'wifi' | 'cellular' | 'none';
  dataSaver: boolean;
  lowPowerMode: boolean;
  thermal: 'nominal' | 'fair' | 'serious' | 'critical';
  serverCaps: { maxHeight: number; maxBitrateKbps?: number };
}

export interface StreamingPolicy {
  maxHeight: number;
  maxBitrateKbps?: number;
  allowPreviews: boolean;
  preferredForwardBufferSeconds: number;
}

const CELLULAR_DEFAULT_KBPS = 3_000;
const DATA_SAVER_KBPS = 800;

export function computePolicy(input: PolicyInput): StreamingPolicy {
  // Start from what the server allows; the client may only lower it.
  let maxHeight = input.serverCaps.maxHeight;
  let maxBitrateKbps = input.serverCaps.maxBitrateKbps;

  const lower = (kbps: number) => {
    maxBitrateKbps = maxBitrateKbps === undefined ? kbps : Math.min(maxBitrateKbps, kbps);
  };

  if (input.network === 'cellular') lower(CELLULAR_DEFAULT_KBPS);
  if (input.dataSaver) {
    lower(DATA_SAVER_KBPS);
    maxHeight = Math.min(maxHeight, 480);
  }
  if (input.thermal === 'serious' || input.thermal === 'critical' || input.lowPowerMode) {
    maxHeight = Math.min(maxHeight, 720);
  }

  return {
    maxHeight,
    maxBitrateKbps,
    allowPreviews: input.network === 'wifi' && !input.dataSaver && !input.lowPowerMode,
    // A longer buffer on Wi-Fi smooths throughput dips; a shorter one on cellular saves data
    // when users abandon early.
    preferredForwardBufferSeconds: input.network === 'wifi' ? 30 : 15,
  };
}
```

### A player adapter and its `expo-video` implementation

```tsx
// player-core/src/PlayerAdapter.ts
// The rest of the app depends on this interface, never on the library directly.
export type PlaybackStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface PlayerEvents {
  onStatus(status: PlaybackStatus, errorMessage?: string): void;
  onPlaying(isPlaying: boolean): void;
  onTime(positionSeconds: number, bufferedSeconds: number): void;
  onEnded(): void;
}

// player-core/src/usePlaybackSession.tsx
import { useEventListener } from 'expo';
import { useVideoPlayer, VideoView, type VideoSource } from 'expo-video';
import type { PlaybackGrant } from './types';

function toVideoSource(grant: PlaybackGrant, title: string): VideoSource {
  return {
    uri: grant.manifestUrl,
    contentType: grant.contentType,
    metadata: { title }, // used for the now-playing notification and lock screen
    drm: grant.drm
      ? {
          type: grant.drm.type,
          licenseServer: grant.drm.licenceUrl,
          certificateUrl: grant.drm.certificateUrl, // FairPlay only
          headers: { Authorization: `Bearer ${grant.drm.token}` },
        }
      : undefined,
  };
}

export function usePlaybackSession(grant: PlaybackGrant, title: string, events: PlayerEvents) {
  // The setup function runs once per player. When the source changes later (a fresh grant), the hook
  // loads it into the SAME player without running setup again, so the caller must seek and play itself.
  const player = useVideoPlayer(toVideoSource(grant, title), (p) => {
    p.currentTime = grant.resumeAtSeconds; // start at the resume point, not at zero
    p.timeUpdateEventInterval = 1; // seconds: coarse events only
    p.staysActiveInBackground = false;
    p.showNowPlayingNotification = true;
    p.play();
  });

  // useEventListener always calls the latest callback, so new `events` do not resubscribe.
  useEventListener(player, 'statusChange', ({ status, error }) => {
    const mapped: PlaybackStatus =
      status === 'readyToPlay' ? 'ready' : status === 'error' ? 'error' : status === 'loading' ? 'loading' : 'idle';
    events.onStatus(mapped, error?.message);
  });

  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    events.onPlaying(isPlaying);
  });

  useEventListener(player, 'timeUpdate', ({ currentTime, bufferedPosition }) => {
    events.onTime(currentTime, bufferedPosition);
  });

  useEventListener(player, 'playToEnd', () => events.onEnded());

  return player;
}

// The view only attaches to an existing player, so a preloaded player can be handed over.
export function PlayerSurface({ player }: { player: ReturnType<typeof useVideoPlayer> }) {
  return (
    <VideoView
      player={player}
      style={{ flex: 1 }}
      contentFit="contain"
      nativeControls={false} // we draw our own controls in React
      allowsPictureInPicture
      startsPictureInPictureAutomatically
    />
  );
}
```

> [!NOTE]
> Players created with `useVideoPlayer` are released automatically when the component unmounts. If you create one with `createVideoPlayer` outside React (for preloading in a service), you must call `release()` yourself, or the decoder and buffers stay alive.

### A narrowly subscribed time label

```tsx
// features/player/TimeLabel.tsx
import { memo, useSyncExternalStore } from 'react';
import { Text } from 'react-native';

// A tiny external store so only this leaf re-renders on every time update.
type Listener = () => void;
let position = 0;
const listeners = new Set<Listener>();

export const positionStore = {
  set(seconds: number) {
    const rounded = Math.floor(seconds);
    if (rounded === position) return; // avoid notifying when the label would not change
    position = rounded;
    listeners.forEach((l) => l());
  },
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => position,
};

function format(seconds: number) {
  const total = Math.floor(seconds); // the player's duration has a fraction
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const ss = (total % 60).toString().padStart(2, '0');
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export const TimeLabel = memo(function TimeLabel({ duration }: { duration: number }) {
  const current = useSyncExternalStore(positionStore.subscribe, positionStore.get);
  return (
    <Text accessibilityRole="text" accessibilityLabel={`${format(current)} of ${format(duration)}`}>
      {format(current)} / {format(duration)}
    </Text>
  );
});
```

### Resume position recorder with throttled uploads

```typescript
// player-core/src/resumeRecorder.ts
import { AppState, type NativeEventSubscription } from 'react-native';

export interface ResumeRepository {
  saveLocal(point: { contentId: string; positionSeconds: number; durationSeconds: number; updatedAt: number }): Promise<void>;
  uploadUnsynced(): Promise<void>; // batches all unsynced points in one PUT, idempotent on updatedAt
}

export class ResumeRecorder {
  private lastLocalSave = 0;
  private lastUpload = 0;
  // null until the first time event: a flush during loading must not save position 0 over the real one.
  private latest: { positionSeconds: number; durationSeconds: number } | null = null;
  private appStateSub: NativeEventSubscription;

  constructor(
    private readonly contentId: string,
    private readonly repo: ResumeRepository,
    private readonly now: () => number = Date.now,
  ) {
    // Flush when the app goes to the background: the OS may kill it without warning later.
    this.appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'background') void this.flush();
    });
  }

  onTime(positionSeconds: number, durationSeconds: number) {
    this.latest = { positionSeconds, durationSeconds };
    const t = this.now();
    if (t - this.lastLocalSave >= 10_000) {
      this.lastLocalSave = t;
      void this.saveLocal();
    }
    if (t - this.lastUpload >= 180_000) {
      this.lastUpload = t;
      void this.repo.uploadUnsynced().catch(() => {
        // Ignore: unsynced rows stay in SQLite and go with the next batch.
      });
    }
  }

  // Call on pause, seek end, episode end and screen exit.
  async flush() {
    await this.saveLocal();
    await this.repo.uploadUnsynced().catch(() => undefined);
  }

  dispose() {
    this.appStateSub.remove();
  }

  private async saveLocal() {
    if (!this.latest) return;
    try {
      await this.repo.saveLocal({ contentId: this.contentId, ...this.latest, updatedAt: this.now() });
    } catch (error) {
      console.warn('Resume point not saved', error); // the next save, at most 10 s later, tries again
    }
  }
}
```

### One preview player for a whole feed

```tsx
// features/browse/usePreviewTarget.ts
import { useCallback, useState } from 'react';
import type { ViewToken } from '@shopify/flash-list'; // for FlatList: ListViewToken from 'react-native'

// Constant on purpose: lists do not support changing the viewability config on the fly.
const viewabilityConfig = {
  itemVisiblePercentThreshold: 80,
  minimumViewTime: 600, // ignore items that only flash past during a fling
};

// Returns the one item that should own the preview player, or null.
export function usePreviewTarget(enabled: boolean) {
  const [visibleId, setVisibleId] = useState<string | null>(null);

  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<{ id: string; hasPreview: boolean }>[] }) => {
      const first = viewableItems.find((v) => v.isViewable && v.item.hasPreview);
      setVisibleId(first ? first.item.id : null);
    },
    [],
  );

  // Derived, so losing Wi-Fi stops the preview at once: no viewability event fires for that.
  const activeId = enabled ? visibleId : null;
  return { activeId, viewabilityConfig, onViewableItemsChanged, stop: () => setVisibleId(null) };
}
```

The browse screen creates one muted preview player and replaces its source when `activeId` changes; only the cell whose ID matches renders a `VideoView` attached to it, and it stops the preview on `onScrollBeginDrag`, on blur and when `allowPreviews` from the policy is false.

### The downloads native module spec

```typescript
// downloads-native/src/NativeDownloads.ts
// Codegen generates the C++, Objective-C++ and Kotlin interfaces from this spec.
import type { TurboModule, CodegenTypes } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export type NativeDownloadTask = {
  taskId: string;
  contentId: string;
  state: string; // 'queued' | 'downloading' | 'paused' | 'completed' | 'failed'
  bytesDownloaded: number;
  bytesExpected: number;
  errorCode?: string;
};

export type DownloadProgressEvent = {
  taskId: string;
  bytesDownloaded: number;
  bytesExpected: number;
};

export type StartDownloadOptions = {
  contentId: string;
  manifestUrl: string;
  licenceUrl: string;
  licenceToken: string;
  maxHeight: CodegenTypes.Int32;
  audioLanguages: string[];
  subtitleLanguages: string[];
  allowCellular: boolean;
};

export interface Spec extends TurboModule {
  start(options: StartDownloadOptions): Promise<string>; // resolves with the native task ID
  pause(taskId: string): Promise<void>;
  resume(taskId: string): Promise<void>;
  remove(taskId: string): Promise<void>; // deletes bytes and the offline licence
  listTasks(): Promise<NativeDownloadTask[]>; // source of truth for reconciliation
  localPlaybackSource(taskId: string): Promise<string>; // file URL to hand to the player
  freeBytes(): Promise<number>;

  readonly onProgress: CodegenTypes.EventEmitter<DownloadProgressEvent>;
  readonly onStateChange: CodegenTypes.EventEmitter<NativeDownloadTask>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeDownloads');
```

```typescript
// features/downloads/reconcile.ts
import NativeDownloads, { type NativeDownloadTask } from 'downloads-native';
import type { DownloadRecord } from './types';

// Native owns what is on disk; JS owns what the user asked for. Reconcile both ways.
export async function reconcile(
  loadIndex: () => Promise<DownloadRecord[]>,
  save: (records: DownloadRecord[]) => Promise<void>, // updates rows that still exist, inserts none
) {
  const tasks = await NativeDownloads.listTasks();
  // Read the index AFTER the tasks: a row is saved before its transfer starts, so every task in
  // the list already has its row, and a download started a moment ago is not taken for an orphan.
  const index = await loadIndex();
  const byTask = new Map<string, NativeDownloadTask>(tasks.map((t) => [t.taskId, t]));

  const next = index.map((record): DownloadRecord => {
    // No task ID yet: either still queued, or the app died between start() and saving the ID.
    const task = record.nativeTaskId
      ? byTask.get(record.nativeTaskId)
      : [...byTask.values()].find((t) => t.contentId === record.contentId);
    if (!task) {
      // Bytes vanished: the user cleared storage or the OS purged them.
      if (record.state === 'completed') return { ...record, state: 'failed', errorCode: 'missing_on_disk' };
      // The transfer vanished, for example after a force quit on iOS: queue it again.
      if (record.state === 'downloading' || record.state === 'paused') {
        return { ...record, state: 'queued', nativeTaskId: undefined };
      }
      return record;
    }
    byTask.delete(task.taskId);
    return {
      ...record,
      nativeTaskId: task.taskId,
      // Native does not know about expiry, so its 'completed' must not hide an expired licence.
      state: record.state === 'expired' && task.state === 'completed' ? 'expired' : (task.state as DownloadRecord['state']),
      bytesDownloaded: task.bytesDownloaded,
      bytesExpected: task.bytesExpected,
      errorCode: task.errorCode,
    };
  });

  await save(next);
  // Native tasks with no index row are orphans, for example a removal that was cut short.
  await Promise.allSettled([...byTask.keys()].map((taskId) => NativeDownloads.remove(taskId)));
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"React Native is too slow for video."** Playback is native in every serious React Native video app. The real risks are elsewhere: high-frequency events into React, too many players, unoptimised images in browse, and no plan for native downloads.

> [!TRAP]
> **Treating the library's cache as offline downloads.** A cache can be evicted by the OS, usually cannot store DRM content, and has no licence or expiry model. Downloads need persistent licences and an OS-level download manager.

> [!TRAP]
> **Fetching DRM licences in JavaScript by default.** It moves key material through the JS heap and adds a JS round trip on the start path. Let the native DRM integration talk to the licence server and pass only a token.

> [!TRAP]
> **One player per visible cell for previews.** Android devices have a limited number of hardware decoders; exceeding it causes black frames or crashes, and memory spikes even where it works.

> [!TRAP]
> **Pausing playback on navigation blur without checking PiP.** Entering PiP blurs the screen on some navigators; pausing there makes PiP useless.

> [!WARNING]
> **Shipping a native player fix as an OTA update.** It cannot work: the native code is in the binary. Worse, an OTA update that calls a new native method crashes on old binaries unless the runtime version or fingerprint gates it.

> [!WARNING]
> **Expiry enforced only in the UI.** Anyone can change the device clock or patch the bundle. The DRM licence must carry the policy.

Other common misses:

- No reconciliation of downloads after the app was killed.
- Event listeners added in effects without cleanup, leaking memory over a long playback session.
- No real-device testing for DRM; the Simulator cannot play FairPlay content.
- Forgetting to scope downloads and resume points per profile.
- Missing the config plugin entries for background audio and PiP, so the feature works in development and fails review or fails on device.

## Interview questions

### Q1. What runs in JavaScript and what runs natively in a React Native video app?

Everything with a real-time deadline runs natively: downloading segments, adaptive bitrate decisions, DRM key exchange, hardware decoding, rendering into the video surface and audio sync. That is AVPlayer on iOS and Media3 ExoPlayer on Android, wrapped by a library such as `expo-video`. JavaScript runs the product around it: which title, which start position, caps for cellular or data saver, prefetching, controls, skip intro, next episode, downloads index and QoE reporting. The interface between them is a small command set going down and coarse events coming up, such as status, playing changed and a time update once a second. The principle I state is that anything that must keep working while the JS thread is busy or paused belongs in native code, so a garbage collection pause or a slow render can make the controls lag but can never stall the video.

### Q2. How would you choose between `expo-video` and `react-native-video`?

I start from the project. In an Expo project with config plugins, `expo-video` is the natural choice: it separates the player object from the view, supports FairPlay and Widevine, picture in picture, background playback with now-playing metadata, and preloading by creating a player before a view is attached, and it ships in step with Expo SDKs. In a bare project already using `react-native-video` 6, which is mature and exposes many controls such as `maxBitRate` and buffer configuration, I would stay and watch version 7, which is a Nitro-based rewrite with the same player and view split and was at release candidate in December 2026. Either way I hide it behind a `PlayerAdapter` interface in our own package, so the choice can change without touching screens, and I check the specific capabilities I need against current docs, because this area moves quickly. Neither covers offline DRM downloads for free, so that is a native module or a commercial SDK regardless.

### Q3. How do you make video start fast?

I measure time to first frame from the tap to the first playing event, then attack the critical path. Request the playback grant on the detail page, because most users who open it press Play. Preload the player there too: with `expo-video` a player created without a view still buffers, so the player screen only attaches a view. Pass the resume position with the source so the player does not download from zero and seek. Start conservatively on cellular, because a high first variant on a slow network is the usual cause of a slow start. Show the poster frame instantly and fade to video on the first playing event. And keep JavaScript off the critical path by lazy-loading subtitle parsing and analytics adapters after first frame. Then I track p50 and p90 by device class and network type, plus "exit before video start", which tells me how many users the slow starts cost.

### Q4. What is wrong with this player screen?

```tsx
function PlayerScreen({ grant }: { grant: PlaybackGrant }) {
  const [position, setPosition] = useState(0);
  const player = useVideoPlayer(grant.manifestUrl, (p) => {
    p.timeUpdateEventInterval = 0.05;
    p.play();
  });
  useEventListener(player, 'timeUpdate', ({ currentTime }) => setPosition(currentTime));
  return (
    <View style={{ flex: 1 }}>
      <VideoView player={player} style={{ flex: 1 }} />
      <Controls position={position} />
      <EpisodeList seriesId={grant.sessionId} />
    </View>
  );
}
```

Three problems. First, it asks for time updates every 50 ms and puts them in state at the top of the screen, so the whole screen, including the episode list, re-renders 20 times a second on the JS thread; on a mid-range phone the controls will feel sticky. Use a 1-second interval, push the value into a narrowly subscribed leaf such as the time label, and animate the progress bar on the UI thread. Second, it passes only the manifest URL, so there are no DRM options and no start position: protected content will fail and resumed content will start at zero. Third, `seriesId={grant.sessionId}` is a bug in disguise, but the structural point is that the episode list should not live under a component that re-renders on time updates at all. I would also wrap the screen in an error boundary so a JS error in the controls does not take the video down with it.

### Q5. How do offline downloads work in your design, and why not use the player's cache?

The cache is a best-effort least-recently-used store that the OS can clear, and in `expo-video` it cannot cache DRM content or HLS on iOS, so it is a start-time optimisation, not downloads. Real downloads need an OS download manager that runs while the app is suspended and a persistent DRM licence. I write a Turbo Native Module with a TypeScript spec: on iOS it uses a background `AVAssetDownloadURLSession` and FairPlay persistable keys; on Android, Media3's `DownloadManager`, a `DownloadService` and a Widevine offline licence. The flow asks the server for the download first, which checks quota and returns an offline licence, then downloads one video variant plus selected audio and subtitles, Wi-Fi only by default. JavaScript keeps an index in SQLite for the UI and quotas, native owns bytes and licences, and the two reconcile on every launch because the OS can finish or purge a download while JS is not running. Expiry is enforced by the licence, not by UI code. For a smaller team, buying the maintainers' commercial offline SDK is a perfectly good answer.

### Q6. How do you reconcile the downloads index with native state?

I treat native as the source of truth for what is on disk and JS as the source of truth for what the user asked for. On launch and on foreground, JS calls `listTasks()`. For each index row with a native task ID, it copies the native state and byte counts. A completed row whose task no longer exists means the bytes were purged or deleted by the user through system settings, so it becomes "failed, missing on disk" with a re-download action. A download that was running but has no task any more goes back to the queue. A task whose ID was never saved, because the app died right after starting it, is matched by content ID. A native task with no index row at all is an orphan and is removed. Live updates come from typed events on the module between reconciliations. I unit-test the reconcile function with tables of index rows and native tasks, because it is pure logic.

### Q7. How do you sync the resume position across devices?

Write locally every 10 seconds and on pause, seek, background and exit, because local writes are cheap and crashes happen. Upload unsynced points in one batched request on pause, exit and background and every few minutes during playback; the heartbeat also carries the position. The conflict rule is latest timestamp wins with the device ID as a tie-breaker, which is good enough because being wrong costs seconds. Past 95 percent or the credits marker the episode counts as watched and "continue watching" moves to the next episode. Offline plays write locally and sync later with the same rule. The whole thing is scoped per profile, which people forget.

### Q8. Why not autoplay previews in every visible cell?

Hardware decoders are limited, especially on Android, so several concurrent players cause black frames, errors or crashes on some devices, and each player holds buffers in memory. Previews also burn mobile data and battery. So the browse screen owns one preview player. The cell that is at least 80 percent visible for around 600 ms gets it, which ignores items that flash past during a fling; it plays a short, muted, low-bitrate preview asset; and it stops on scroll start, blur, background, data saver and low power mode, and plays on Wi-Fi only by default. With FlashList's view recycling I keep the player owned by the screen rather than by a recycled cell, so recycling never tears it down mid-preview.

### Q9. How does DRM work in a React Native app, and what does JavaScript see?

JavaScript sees configuration, not keys. The playback API returns a grant with the manifest URL, the licence server URL, a short-lived token and, for FairPlay, the certificate URL. JS passes them to the player as DRM options, with the token in a header. When the native player reaches encrypted content, the platform DRM system produces a challenge, the library posts it to the licence server with that header, and the response goes straight back to the DRM system and the decoder. With hardware-backed DRM the decoded frames are protected all the way to the display, which is also why screenshots of the video are black. I avoid libraries' JS licence callbacks except for unusual licence servers, because they move licence bytes through the JS heap and add latency. HD entitlement depends on the device's security level, such as Widevine L1 versus L3, so the client reports capabilities and the server sets the caps.

### Q10. What happens when the network drops for 20 seconds during playback?

Nothing dramatic if the design is right. The native player keeps playing from its buffer, usually 15 to 30 seconds, while its downloader retries. If the buffer runs out, status changes to buffering and the UI shows a spinner after a short delay so blips do not flash it. NetInfo tells the UI we are offline, so we can show a gentle message rather than an error. When the network returns, the player resumes on its own. The mistakes to avoid are tearing down the player on the first error, which loses the buffer and DRM session, and treating a heartbeat failure as fatal. If the signed manifest URL expired during the outage, segment requests fail with 403, and the client requests a fresh grant for the same session and replaces the source at the current position. QoE records the rebuffer with its duration.

### Q11. Which QoE metrics would you collect, and how do you compute them in React Native?

Time to first frame, startup failure rate, exit before video start, rebuffering ratio, average bitrate and resolution, and fatal playback errors after start. All come from native player events that the library exposes to JS: the tap timestamp and first playing event for start time, status changes to buffering and back for rebuffering, track or bitrate changes sampled periodically for quality, and error events with codes. A QoE reporter in `player-core` listens to the adapter's events, so it is independent of the library. Events are batched, compressed and flushed on background, with high-volume samples sampled but starts and errors kept at 100 percent. Each event carries app version, OTA update ID, player library version, device model, OS, network type and CDN host, so a regression can be traced to a binary, an OTA update or a CDN.

### Q12. What can you fix with an OTA update in this app, and what needs a store release?

OTA can change JavaScript and assets: policy such as caps and prefetch rules, UI, controls, copy, analytics, and JS bug fixes. Anything native needs a store release: the player library, our download module, DRM integration, config plugin changes such as background modes or PiP, and entitlements. Updates are gated by runtime version or fingerprint so they only reach binaries with matching native code; otherwise a JS update that calls a new native method crashes old binaries. Since App Center's CodePush was retired on 31 March 2025, the usual options are EAS Update, a self-hosted server compatible with the Expo Updates protocol, or a self-hosted CodePush server. Risky native changes go out with a store phased release behind a flag, so we can turn the feature off without a new binary.

### Q13. How do you handle picture in picture, background audio and casting?

All three are native capabilities configured at build time. For PiP with `expo-video`, the config plugin enables `supportsPictureInPicture`, the view sets `allowsPictureInPicture` and optionally `startsPictureInPictureAutomatically`, and the screen must not pause on blur while PiP is active, because the React tree stays mounted. Background audio needs `supportsBackgroundPlayback`, `staysActiveInBackground` and `showNowPlayingNotification` with metadata for lock screen controls. For Chromecast I use `react-native-google-cast`: the phone hands the content ID and position to the receiver, which fetches its own grant and licence, so no signed URL leaves the phone. AirPlay is handled by AVPlayer with the system route picker. Because these are entitlements and manifest entries, they are binary changes and need a store release, which I plan into the roadmap.

### Q14. How would you enforce concurrent stream limits?

On the server, by sessions with heartbeats. Each grant creates a session, the client sends a small heartbeat every 30 to 60 seconds with the position and state, and a session with no heartbeat for two intervals expires, so a crashed app does not hold a slot. A grant over the plan limit returns 409 with the active devices, and the client offers to stop one. A heartbeat answered with `session_revoked` stops playback with a clear message. The licence server can also refuse licences for sessions that are not active. The client's job is to send heartbeats reliably while playing, pause them when paused, and handle the two error codes well; the enforcement itself must be server-side, because anything in the client can be patched.

### Q15. How would you structure the code so the player works in the app, in PiP, with downloads and on a future TV app?

Around a `player-core` package with no UI: the `PlayerAdapter` interface and its implementation, the streaming policy, the playback store, the resume recorder and the QoE reporter. Sources are an abstraction too: a streaming source comes from a grant, an offline source from the download module's local file URL and stored licence, and the player screen does not care which. The player screen and controls are a feature package that depends only on `player-core`. PiP and background audio are adapter and config concerns. For a TV app, React Native for TV (the community `react-native-tvos` fork) can reuse `player-core` and the data layer while replacing the UI with focus-based navigation. The boundary that makes this work is that nothing outside `player-core` imports the video library.

### Q16. The team wants to move from `react-native-video` 6 to 7 or to `expo-video`. How do you run the migration?

First, is there a reason beyond novelty: New Architecture support, a capability we need, or maintenance risk. If yes, the adapter makes it a contained change. I implement the new adapter, run both behind a remote flag per session, and compare QoE between cohorts: start time, rebuffering, failures, crashes by device model. Because it is a native dependency, both implementations must ship in one binary for the comparison, which costs some app size for a release or two. DRM and downloads get extra real-device testing, especially FairPlay on older iOS versions and Widevine L3 devices. Once the new adapter matches or beats the old one on QoE for two releases, I remove the old library. Without an adapter, this migration touches every screen, which is the argument for having one from day one.

### Q17. How do you keep the browse experience smooth on a mid-range Android phone?

Measure first with the performance monitor and the Frames track in the DevTools Performance panel, separating JS frame time from UI frame time. Then the standard levers: FlashList v2 for rails and grids with stable keys, fixed-size cells and memoised item components; posters requested at display size from the image service and cached on memory and disk with `expo-image`; no heavy work in render functions; the home response cached and rendered instantly on cold start; previews limited to one player on Wi-Fi. I keep the browse feature's bundle path small and lazy-load the player, downloads and settings features. And I watch memory with a long scrolling soak test, because image memory leaks are what eventually kill the app on low-memory devices.

### Q18. What would you change to support live events?

Live changes latency targets and the seek model. The manifest is a sliding window, possibly low-latency HLS or low-latency DASH with short parts, and the player must support it; I would confirm the library exposes live offsets and seekable ranges (`expo-video` reports a live timestamp and offset from live in its time updates). The UI needs a "live" badge, a "jump to live" action and a seek bar limited to the DVR window. Concurrency spikes at event start, so the grant API and licence server need capacity and the client needs jittered retries to avoid a thundering herd. QoE adds latency behind live. Previews and downloads are disabled for live. And a fallback to a standard-latency stream on poor networks keeps playback going.

## Problem solving

### Problem 1: Compute the rebuffering ratio from player events

Given an ordered list of player events `{ type: 'play' | 'buffering' | 'playing' | 'pause' | 'end', t: number }` (milliseconds), compute the rebuffering ratio: buffering time **after** the first `playing` event divided by watch time (time in `playing`). Ignore buffering during pause.

#### Solution

```typescript
type PlayerEvent = { type: 'play' | 'buffering' | 'playing' | 'pause' | 'end'; t: number };

export function rebufferRatio(events: PlayerEvent[]): number {
  let started = false;
  let state: 'idle' | 'playing' | 'buffering' | 'paused' = 'idle';
  let since = 0;
  let watchMs = 0;
  let rebufferMs = 0;

  const close = (t: number) => {
    if (state === 'playing') watchMs += t - since;
    if (state === 'buffering' && started) rebufferMs += t - since;
  };

  for (const e of events) {
    close(e.t);
    since = e.t;
    switch (e.type) {
      case 'playing':
        started = true;
        state = 'playing';
        break;
      case 'buffering':
        if (state !== 'paused') state = 'buffering'; // only counted once started is true, never while paused
        break;
      case 'pause':
      case 'end':
        state = 'paused';
        break;
      case 'play':
        state = started ? 'buffering' : 'idle'; // initial start-up is start time, not rebuffering
        break;
    }
  }
  return watchMs === 0 ? 0 : rebufferMs / watchMs;
}
```

Start-up buffering belongs to "time to first frame", not to rebuffering, which is why `started` gates the count. In an interview, say that you would compute this on the client per session and also send raw events for the server to recompute, so a bug in the client formula can be fixed retrospectively.

### Problem 2: A download queue with a concurrency limit and Wi-Fi rule

Design the JS scheduler that decides which queued downloads to start. At most two run at once, only on Wi-Fi unless the record allows cellular, and the oldest request goes first.

#### Solution

```typescript
interface QueueItem {
  contentId: string;
  requestedAt: number;
  allowCellular: boolean;
  state: 'queued' | 'downloading' | 'paused' | 'completed' | 'failed';
}

export function nextToStart(
  items: QueueItem[],
  network: 'wifi' | 'cellular' | 'none',
  maxConcurrent = 2,
): QueueItem[] {
  if (network === 'none') return [];
  const running = items.filter((i) => i.state === 'downloading').length;
  const free = Math.max(0, maxConcurrent - running);
  return items
    .filter((i) => i.state === 'queued')
    .filter((i) => network === 'wifi' || i.allowCellular)
    .toSorted((a, b) => a.requestedAt - b.requestedAt)
    .slice(0, free);
}
```

Call it after every state change event from the native module and on every NetInfo change. When the network switches from Wi-Fi to cellular, also **pause** running downloads that do not allow cellular; the native side should enforce this too (iOS `allowsCellularAccess`, Android requirements on the download request), so the rule holds while JS is suspended.

### Problem 3: Choose the active player under memory pressure

The app has a hero preview, a row preview and the main player. Write the rule that decides which players exist when the user opens the player screen, and what happens on a memory warning.

#### Solution

The rule is a priority list: **main player first, then the hero preview, then row previews**, with a budget of one decoding player plus one preloaded player.

1. Opening the player screen releases all previews; the preloaded player from the detail page becomes the main player.
2. While the main player is active, no previews exist, even if the browse screen stays mounted underneath.
3. Returning to browse releases the main player unless PiP is active, then allows one preview after the screen settles.
4. On a memory warning (the `AppState` `memoryWarning` event on iOS; Android never sends it, so forward `onTrimMemory` from a small native module), release every non-visible player and the preloaded player immediately, clear the image memory cache, and keep only the visible one.

Put the rule in one `PlayerRegistry` module that owns all player instances, rather than letting each screen create players freely, so the budget is enforceable and testable.

## Recap

- Native plays, JS decides: decode, ABR, DRM and rendering in AVPlayer and ExoPlayer; policy, UI and orchestration in TypeScript.
- Commands go down, coarse events come up (time at 1 Hz); scrubbing and progress animate on the UI thread.
- `expo-video` for Expo apps, `react-native-video` 6 for existing bare apps, version 7 when stable, all behind a `PlayerAdapter`.
- Fast start: prefetch the grant, preload the player, start at the resume position, conservative first variant, poster first.
- One preview player per feed, viewability with a minimum view time, Wi-Fi only, released on blur.
- Downloads are a native module with persistent licences; JS index and native state reconcile on launch; expiry lives in the licence.
- Resume points: local every 10 s, batched uploads, latest timestamp wins, per profile.
- PiP, background audio, casting and DRM are native configuration: store releases, not OTA.
- QoE metrics tagged with app version, OTA update ID and library version decide rollouts.
- Real devices for DRM tests, soak tests for leaks, flags and staged rollouts for risky changes.
