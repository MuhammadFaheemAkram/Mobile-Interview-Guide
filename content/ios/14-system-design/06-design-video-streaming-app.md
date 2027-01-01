---
title: "Design a Video Streaming App: Catalogue, HLS Playback and Downloads"
summary: Catalogue browsing, HLS playback with AVPlayer and adaptive bitrate, offline downloads with AVAssetDownloadURLSession, FairPlay DRM, picture in picture and AirPlay, resume position sync, quality-of-experience analytics, CDN behaviour seen from the client, and memory and thermal limits.
level: senior
tags: [system-design, video, hls, avfoundation, avplayer, fairplay, downloads, picture-in-picture, airplay]
checked: 2026-12-23
---

## Overview

> "Design the iOS app for a subscription video service like Netflix or Disney+. Users browse a catalogue of films and series, play titles in high quality, download episodes to watch on a plane, continue watching on another device where they left off, use picture in picture and AirPlay. Content is protected with DRM. Walk me through the client."

The prompt sounds like UI work, but the interviewer is mostly testing whether you understand **how streaming video actually works on Apple platforms**: what an HLS playlist is, who chooses the bitrate, what AVFoundation does for you and what it does not, how FairPlay keys reach the decoder, why downloads need their own URL session, and why a phone gets hot and kills your app if you autoplay four 4K previews.

The two halves of the app have very different priorities:

- **Browse** is a content-heavy, image-heavy feed. It is a classic list-performance and caching problem with a personalised API.
- **Play** is a real-time media pipeline with strict quality metrics: how fast video starts, how often it stalls, what quality the user sees, and whether playback fails. Those metrics directly drive retention, so the client must measure them.

The core idea to say early: **the player (AVPlayer) owns adaptive streaming; the app owns policy around it**: which variant caps apply on cellular or when the device is hot, when to fetch DRM keys, what to prefetch, where to resume, and how to measure quality. You do not write an ABR algorithm on iOS; you shape AVPlayer's choices and observe them.

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Video on demand only, or live too? | Live adds low-latency HLS, DVR windows, time-shifting and very different CDN load | VOD first; live as an extension |
| Which devices? iPhone, iPad, Apple TV, Vision Pro? | tvOS shares AVFoundation but has its own focus-based UI; shared packages | iPhone and iPad, design packages so tvOS can reuse playback |
| DRM requirements from studios? | Premium content requires FairPlay; offline needs persistable keys with rental windows | FairPlay for all paid content, download limits per account |
| Profiles per account? | Resume positions and recommendations are per profile | Up to 5 profiles |
| Ads tier? | Server-side or client-side ad insertion changes the player and analytics | Out of scope; I will mention HLS interstitials |
| Maximum quality? | 4K HDR raises bitrate, decode cost, thermal load and device checks | Up to 4K HDR on capable devices and connections |
| Download limits? | Number of downloads, expiry after first play, device limits | 25 downloads per device, 30 days to start, 48 h after first play |

### Functional requirements

1. Home screen with personalised rows ("Continue watching", "Trending", genres), title detail page, search.
2. Play a title: start fast, adapt to network, subtitles and audio tracks, skip intro, next episode.
3. Resume where the user stopped, across devices and profiles.
4. Download episodes or films for offline viewing; manage storage; expiry rules.
5. Picture in picture, AirPlay to Apple TV and AirPlay-capable TVs, lock screen and Control Centre controls.
6. Parental controls per profile.

### Non-functional requirements

| Metric | Target (assumption) |
| --- | --- |
| Video start time (tap Play to first frame), p50 / p95 | under 1.5 s / under 4 s on good networks |
| Video start failures | under 0.5 percent of attempts |
| Rebuffering ratio (stall time / watch time) | under 0.5 percent |
| Average delivered bitrate | as high as the network allows, measured per network type |
| Home screen first content | under 1 s from cache, fresh data shortly after |
| Crash-free sessions | 99.9 percent or better; playback screens are the hottest code |
| Battery and thermal | One hour of 1080p streaming should not push a recent iPhone into `.serious` thermal state |

### Scale estimates

- 30 million daily active users, average 70 minutes of viewing a day.
- Bitrate ladder (assumption): 240p around 0.3 Mbps, 720p around 2.5 to 3 Mbps, 1080p around 5 to 6 Mbps, 4K HDR around 12 to 16 Mbps. One hour at 5 Mbps is about 2.25 GB, so data cost on cellular is a user-visible concern and needs settings.
- A 45-minute episode downloaded at a 3 Mbps 720p variant is about 1 GB; 25 downloads can be about 25 GB, so storage management is a feature, not an afterthought.
- Home screen: 15 to 25 rows of 20 titles each, about 400 artwork images, but only 15 to 20 visible at first. Each poster at display size is 30 to 80 KB in HEIC or WebP. Prefetch aggressively in the visible direction only.
- Playback telemetry: a heartbeat every 30 to 60 s per playing session. At peak, millions of concurrent sessions means the analytics ingest is one of the largest write loads in the backend. Batch and sample.

### Out of scope

The encoding pipeline, packaging into CMAF segments, the CDN itself, recommendation models and the license server internals. I name them as boxes and define what the client needs.

### High-level architecture

```mermaid
flowchart TD
  subgraph APP["iOS app"]
    BR["Browse feature: rows, detail, search"]
    PL["Playback feature: player screen"]
    DL["Downloads feature"]
    subgraph PCORE["PlaybackCore package"]
      PC["PlaybackController on MainActor"]
      POL["StreamingPolicy: caps for network, thermal, settings"]
      KEY["FairPlayKeyLoader: AVContentKeySession"]
      QOE["QoE collector"]
      RES["ResumePositionStore actor"]
    end
    DM["DownloadManager: AVAssetDownloadURLSession"]
    IMG["Image pipeline and cache"]
    NET["API client"]
  end
  BR --> NET
  BR --> IMG
  PL --> PC
  PC --> POL
  PC --> KEY
  PC --> QOE
  PC --> RES
  DL --> DM
  DM --> KEY
  NET --> API["Catalogue and personalisation API"]
  PC --> PBAPI["Playback API: manifest URL, tokens"]
  PC --> CDN["Multi-CDN: playlists and segments"]
  DM --> CDN
  KEY --> LIC["License server: FairPlay KSM"]
  QOE --> AN["Telemetry ingest"]
  RES --> BM["Bookmarks service"]
```

What to say while drawing:

- **The playback API** is a separate call from the catalogue: given a title, profile and device capabilities (HDR, max resolution, codecs), it returns a short-lived, signed manifest URL, the license server URL, CDN choice and the resume position. Entitlement checks happen here, not in the client.
- **The CDN serves the playlists and segments.** The app never streams through your own API servers.
- **`PlaybackCore` is a package with no UI**, shared by the player screen, the download feature, tvOS and PiP. It owns AVFoundation.
- **The license server** (FairPlay Key Security Module) issues content keys after checking entitlement and device limits.

### Module breakdown

| Module | Responsibility |
| --- | --- |
| `CatalogueAPI` | Typed client for home rows, detail, search; caching and pagination |
| `ImagePipeline` | Download, decode at display size, memory and disk cache, prefetch |
| `BrowseUI` | Home rows, detail page, search screens |
| `PlaybackCore` | AVPlayer wrapper, state machine, policy, DRM, QoE, resume |
| `PlayerUI` | Custom controls or `AVPlayerViewController`, subtitles menu, skip intro |
| `Downloads` | Download queue, storage accounting, expiry, offline catalogue |
| `NowPlaying` | `MPNowPlayingInfoCenter` and remote commands |
| `Telemetry` | Batched, sampled event upload |

### Data model

```swift
// Catalogue (from the API, cached)
struct TitleSummary: Codable, Sendable, Identifiable {
    let id: String
    let name: String
    let artwork: ArtworkSet          // sizes and formats, not a single URL
    let kind: Kind                   // film, series, unknown
    enum Kind: String, Codable, Sendable {
        case film, series, unknown
        init(from decoder: any Decoder) throws {   // a new server value must not fail the whole row
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: raw) ?? .unknown
        }
    }
}

// Playback session descriptor (from the playback API, never cached long)
struct PlaybackGrant: Codable, Sendable {
    let titleID: String
    let manifestURL: URL             // signed, expires
    let licenseURL: URL
    let resumeAtSeconds: Double
    let expiresAt: Date
    let skipIntro: ClosedRange<Double>?
    let creditsStartSeconds: Double?
}
```

Local persistence (SwiftData or SQLite): `Download` (titleID, profileID, relative path of the `.movpkg`, state, bytes, variant chosen, license expiry, first-played date), `Bookmark` (titleID, profileID, position, duration, updatedAt, synced flag), and a small cache of the home response for instant launch.

### API contract

```bash
GET  /v1/home?profile=p1&cursor=…           # rows, each row paginated by its own cursor
GET  /v1/titles/{id}                        # detail, seasons, episodes
POST /v1/playback/grant                     # body: titleId, profileId, device capabilities
     → { manifestUrl, licenseUrl, resumeAt, expiresAt, cdn, skipIntro, credits }
POST /v1/license/fairplay                   # body: SPC bytes (base64), asset id, persistable flag
     → CKC bytes (base64), lease and rental durations
PUT  /v1/bookmarks/{titleId}                # body: profileId, position, duration, ageSeconds, deviceSeq
POST /v1/downloads/{titleId}/register       # enforces per-account download limits
POST /v1/telemetry/batch                    # QoE events, sampled
```

Rules:

- **Capabilities in the grant request** (HDR, Dolby Vision, max resolution, HEVC, Atmos) so the server returns a manifest that only contains variants this device can decode. Better than the client filtering at runtime.
- **Short-lived signed manifest URLs**, with the signature valid longer than the longest plausible session, or a refresh path (below).
- Every response carries a `traceId` the QoE events can reference for CDN and license debugging.

### How HLS playback works, one level down

1. The app gives AVPlayer a **multivariant playlist** (often called the master playlist). It lists variants: each `EXT-X-STREAM-INF` has bandwidth, resolution, codecs and the URI of a media playlist. Audio and subtitle renditions are separate groups.
2. AVPlayer chooses a starting variant using its estimate of the network and the device, downloads that **media playlist**, then fetches **segments** (typically 4 to 6 seconds of fMP4/CMAF each).
3. While playing, AVPlayer's **adaptive bitrate logic** combines measured throughput and buffer level to switch variants at segment boundaries. You cannot pick a variant directly for streaming; you **constrain** the choice with `preferredPeakBitRate`, `preferredMaximumResolution` and, since iOS 15, their `ForExpensiveNetworks` variants for cellular and hotspots.
4. For encrypted content, the media playlist contains `EXT-X-KEY` with an `skd://` URI. AVFoundation pauses to ask your `AVContentKeySession` delegate for the key, which you obtain from your license server.
5. Decoding is done by hardware (VideoToolbox) and frames are composited by the render server. That is why video on iOS is cheap on the CPU but still heavy on memory bandwidth, the GPU and the thermal budget, especially at 4K HDR.

```mermaid
sequenceDiagram
  participant U as User
  participant A as App
  participant G as Playback API
  participant P as AVPlayer
  participant C as CDN
  participant K as AVContentKeySession
  participant L as License server
  U->>A: tap Play
  A->>G: grant request with capabilities
  G-->>A: signed manifest URL, license URL, resume position
  A->>K: add asset as key recipient, prefetch key
  A->>P: replaceCurrentItem and seek to resume position
  P->>C: multivariant playlist
  P->>C: media playlist and first segments
  P->>K: needs key for skd URI
  K->>L: SPC request
  L-->>K: CKC response
  K-->>P: key delivered
  P-->>A: timeControlStatus playing
  A->>A: record video start time
```

> [!TIP]
> Two cheap wins on start time: **fetch the grant and prefetch the content key while the user is on the detail page** (they will most likely press Play), and **seek before play** so AVPlayer does not download segments from 0 and then throw them away for the resume position.

### Client data flow and state

The player is a state machine, owned by `PlaybackController` on the main actor:

```mermaid
flowchart LR
  I["idle"] --> L["loading grant and asset"]
  L --> B["buffering"]
  B --> P["playing"]
  P --> B
  P --> PA["paused"]
  PA --> P
  P --> E["ended"]
  L --> F["failed"]
  B --> F
  P --> F
  F --> L
```

- `timeControlStatus` (`.paused`, `.waitingToPlayAtSpecifiedRate`, `.playing`) plus `reasonForWaitingToPlay` tell you buffering versus paused. `AVPlayerItem.status` `.failed` and the `error` tell you failures. `AVPlayerItemFailedToPlayToEndTime` reports mid-playback failures.
- Screen state (controls visible, menus) is view state. Playback state is observed from the controller.
- Browse state comes from the catalogue repository: cached home response shown instantly, refreshed in the background, rows paginated independently.

### Concurrency model

- **`PlaybackController` is `@MainActor`**. AVPlayer is designed to be driven from the main thread for UI-facing state, and its KVO and notifications are delivered on whatever queue you ask for; keep them on main for simplicity.
- **Asset loading uses the async `load(_:)` API** (`try await asset.load(.isPlayable, .duration)`), never the deprecated synchronous properties, which block the calling thread on network I/O.
- **DRM key handling runs on a private serial queue** that you give to `AVContentKeySession.setDelegate(_:queue:)`. The key request objects are `Sendable`, so the task that fetched the license can answer its request directly.
- **`ResumePositionStore` is an actor**: periodic writes from the player, writes from downloads played offline, and uploads to the server are serialised there.
- **Downloads use a background `AVAssetDownloadURLSession`** whose delegate runs on a queue you choose; the system runs the transfer outside your process and relaunches the app to deliver completion events.
- **Image decoding** happens off the main actor and at display size; the decoded bitmap goes to the cell on the main actor.

### Offline downloads

```mermaid
sequenceDiagram
  participant U as User
  participant D as DownloadManager
  participant S as Server
  participant K as Key loader
  participant OS as nsurlsessiond
  U->>D: download episode
  D->>S: register download, check limits
  S-->>D: grant with manifest URL
  D->>K: request persistable key, store it
  D->>OS: makeAssetDownloadTask with variant qualifiers
  OS-->>D: willDownloadTo location
  D->>D: save relative path
  OS-->>D: progress, completion, possibly after relaunch
  D->>D: mark ready, record size
```

Details:

- **`AVAssetDownloadURLSession` with a background configuration.** Downloads continue while the app is suspended or terminated by the system (if the user force-quits the app, they are cancelled). On completion the system relaunches the app in the background and calls `application(_:handleEventsForBackgroundURLSession:completionHandler:)`; recreate the session with the same identifier and call the completion handler when events are drained.
- **Choose the variant** with `AVAssetDownloadConfiguration` (iOS 15+): set `variantQualifiers` on the primary content configuration, for example `peakBitRate <= 3000000`, and select audio and subtitle media selections for the user's languages. Offer "Standard" and "High" quality in settings.
- **The download is a `.movpkg` bundle** in a location the system picks. Store only `location.relativePath` and resolve it against the home directory at play time, because the absolute path of the app container can change between launches and updates.
- **Persistable FairPlay keys**: before or during download, request a persistable key (`respondByRequestingPersistableContentKeyRequestAndReturnError()`), get the CKC from the license server with the offline flag, convert it with `persistableContentKey(fromKeyVendorResponse:options:)` and save that data in your container. At offline play time, answer the key request from the saved data. The key carries the rental window (for example 30 days to start, 48 hours after first play); when playback starts the shorter window, AVFoundation hands you an updated key in `contentKeySession(_:didUpdatePersistableContentKey:forContentKeyIdentifier:)`, which must replace the stored one. The app requests a new key when online.
- **Cellular and storage**: `allowsCellularAccess` from user settings; check free space with `volumeAvailableCapacityForImportantUsage` before starting; show storage used per title.
- **Expiry**: an expired key means AVFoundation refuses to play; check expiry before showing "Play" offline and offer "Renew" when online.
- **Deleting** removes the `.movpkg`, the persisted key, and tells the server to free the download slot.

### Picture in picture, AirPlay and system integration

- **Audio session**: category `.playback`, mode `.moviePlayback`, activated when playback starts. Without `.playback`, PiP and background audio do not work.
- **Background mode**: "Audio, AirPlay, and Picture in Picture" in `UIBackgroundModes`.
- **PiP**: `AVPlayerViewController` handles it with `allowsPictureInPicturePlayback`. With a custom player UI, use `AVPictureInPictureController(contentSource: .init(playerLayer:))` and `canStartPictureInPictureAutomaticallyFromInline` (iOS 14.2+) so going home starts PiP. Implement the restore delegate to rebuild the player screen when the user taps back from PiP; the player must survive the screen being dismissed, which is another reason it lives in `PlaybackCore`, not in a view.
- **AirPlay**: `allowsExternalPlayback` is on by default; `AVRoutePickerView` shows the picker. With AirPlay video, the Apple TV fetches the stream itself, but its key requests come through your app, which relays the SPC and CKC. That SPC describes the Apple TV, so make sure the license server accepts AirPlay requests. Keep the phone app's controls in sync with the remote playback.
- **Now Playing and remote commands**: `MPNowPlayingInfoCenter` (title, artwork, duration, elapsed time, rate) and `MPRemoteCommandCenter` handlers (play, pause, skip forward 10 s, change position) for the lock screen and Control Centre.
- **Interruptions and routes**: observe `AVAudioSession.interruptionNotification` (a phone call pauses playback) and `routeChangeNotification` (unplugging headphones should pause).

### Resume position sync

- During playback, record the position **locally every 10 s** and on pause, seek, background and end.
- **Upload to the server every 30 to 60 s** while playing and on stop, coalesced per title. Offline plays queue updates in the actor and flush when online.
- The server keeps one bookmark per profile and title. **Conflicts**: the most recent viewing wins. Each update says how long ago it was recorded, and the server subtracts that from its receive time, so a queued offline update cannot overwrite newer viewing and device clocks do not matter. The exception is that a "completed" mark from any device is sticky until a new play starts. A per-device sequence number lets the server discard reordered updates from the same device.
- **Completion rule**: past the credits start (from the grant) or past 95 percent of duration, mark as watched, clear the resume point and surface "Next episode".
- On another device, the grant returns the resume position, so the player seeks before starting. "Continue watching" rows read bookmarks through the home API.

### Real-time and push

Video on demand needs little realtime. Push is used for "new episode available" and download expiry reminders; a silent push can tell the app to refresh the home screen. Concurrent stream limits ("too many devices watching") are enforced by the license server and by a playback heartbeat: the client sends a heartbeat every 30 to 60 s, the server can answer "stop", and the app ends playback with a clear message. For live events, the same heartbeat carries server-driven messages.

### CDN considerations from the client

- **Multi-CDN**: the grant names a CDN, chosen by the server from region and recent QoE. The client reports CDN and server address (from the access log) in telemetry so the server can steer away from a bad CDN.
- **Failover**: HLS supports redundant variant streams (the same variant listed with different URIs). AVPlayer fails over to the backup when one stops responding. Ask the packaging team to include a backup CDN in the playlist. The HLS specification also defines Content Steering, letting a server tell the player which pathway to prefer; AVPlayer supports it since iOS 15.
- **Token expiry**: signed URLs or cookies on segments expire. If a token expires mid-session (a long pause, a three-hour film), segment requests fail with 403. Handle it by requesting a fresh grant and replacing the item at the current time, which looks like a short buffering event to the user.
- **Caching**: playlists for VOD are cacheable; segments are immutable and cached at the edge. The client does not need its own segment cache for streaming; AVFoundation buffers ahead in memory (`preferredForwardBufferDuration` lets you change the default, rarely needed).
- **Startup**: warm up through the player: create the `AVPlayerItem` on the detail page and attach it to a paused player, so connections, playlists and first segments are ready when the user presses Play. A `HEAD` from your own `URLSession` helps little, because AVPlayer does not share your session's connections. HTTP/2 multiplexes playlist and segment requests on one connection, and HTTP/3 also removes TCP head-of-line blocking.

### Failure modes and edge cases

| Scenario | Handling |
| --- | --- |
| Grant request fails | Retry with backoff, show error with Retry; never call AVPlayer with a stale URL |
| License server refuses (entitlement, device limit) | Map error codes to clear messages; "Too many devices" offers to stop another session |
| Token expiry mid-session | Fresh grant, replace item at current time |
| Network drops during playback | AVPlayer keeps playing from buffer, then waits; show spinner after a short delay; resume automatically when the network returns |
| Persistent stalls on cellular | Policy lowers the peak bitrate cap after repeated stalls in a session |
| Device too hot (`thermalState` `.serious`) | Cap to 1080p or 720p, disable autoplay previews, reduce frame-rate-heavy UI |
| Download interrupted, app killed | Background session continues if the system killed the app, a user force-quit cancels it; on relaunch, reconcile tasks with `getAllTasks` and the database |
| Offline key expired | Block offline play with "Renew when online"; renew automatically when online |
| AirPlay receiver cannot decode HDR | Server-side manifest for AirPlay route, or AVFoundation picks a compatible variant from the same playlist |
| User switches profile mid-download | Downloads belong to the profile that started them; others see them only if product allows |
| Phone call interruption | Pause, and resume only if the interruption options say so |

### Performance, memory and thermal limits

- **Home screen**: compositional layout or `LazyVStack` of horizontal rows, cell reuse, images decoded at the cell's pixel size, prefetch with `UICollectionViewDataSourcePrefetching` in the scroll direction only, cancel on scroll-away.
- **Autoplay previews** on the home screen: at most **one** active player at a time, muted, started after the cell has been settled on screen for about a second, torn down (`replaceCurrentItem(with: nil)`) when it scrolls away. Every AVPlayer holds buffers and a hardware decoder session; several at once cost hundreds of MB, hit decoder limits and heat the device.
- **Memory**: a single 4K HDR stream buffers tens of MB of compressed media plus decoded frames. Respond to memory warnings by clearing the image memory cache, not the player. Watch for retain cycles between the player, its time observers and the controller (remove observers on stop).
- **Thermal**: observe `ProcessInfo.thermalStateDidChangeNotification`. At `.serious`, cap resolution and bitrate and stop previews; at `.critical`, the system may throttle heavily, so do the minimum. Low Power Mode (`isLowPowerModeEnabled`) also lowers caps.
- **Network awareness**: `NWPathMonitor` exposes `isExpensive` (cellular, hotspot) and `isConstrained` (Low Data Mode). Respect Low Data Mode by capping bitrate and disabling previews and prefetch.
- **App size and launch**: AVFoundation is a system framework, so it costs nothing in binary size; keep launch fast by not touching the audio session or player until needed.

### Security and privacy

- **FairPlay Streaming** protects content keys end to end: the app never sees the decrypted key; it relays an encrypted request (SPC) from the device's secure path to the license server and an encrypted response (CKC) back. The **application certificate** used to create the SPC is public; the private key stays on the KSM.
- **Entitlement checks on the server** at grant time and license time; the client cannot unlock content by editing a flag.
- **Screen capture**: FairPlay-protected video shows as black in screenshots and screen recordings by system design; you do not need your own detection for the video layer. Some services also hide controls when capture is active.
- **Account sharing and concurrent streams**: heartbeat plus license policy.
- **Privacy**: viewing history is personal data. Telemetry uses pseudonymous session IDs, respects the user's tracking choice for any cross-app use, and the privacy manifest declares the data collected.
- **Jailbroken devices**: studios may require limiting HD on compromised devices. Treat it as a policy the license server applies, not a client-only check.

### Quality of experience analytics

| Metric | How the client measures it |
| --- | --- |
| Video start time | From Play tap to first `.playing` state, split into grant time, key time and player time |
| Video start failure | Item status `.failed` or error before first frame, with error domain and code |
| Exit before video start | User leaves while still loading; often the most important start metric |
| Rebuffering ratio and count | Time in `.waitingToPlayAtSpecifiedRate` after first frame, excluding user seeks |
| Delivered bitrate and switches | `AVPlayerItemAccessLog` events: `indicatedBitrate`, `observedBitrate`, `switchBitrate`, `numberOfStalls` |
| Dropped frames | `numberOfDroppedVideoFrames` in the access log |
| Errors | `AVPlayerItemErrorLog` events and failure notifications |
| CDN and server | `serverAddress` and `uri` from access log events |

Send a session start event, periodic heartbeats with deltas, and a session end summary. Sample heartbeats (for example 10 percent of sessions get full detail) but send start, failure and end for every session, because failures are rare and you need them all.

### Testing

- `PlaybackController` state machine tested with a fake player protocol that emits status changes; Swift Testing for policy functions (network, thermal, settings to caps).
- Real HLS test streams (Apple publishes sample streams; host your own with known variants and a test FairPlay setup) in integration tests on devices, including encrypted and offline flows.
- Network Link Conditioner profiles (3G, lossy LTE, 100 percent loss for 10 s) to check stalls, recovery and policy reactions.
- Download tests that kill the app mid-download and verify reconciliation on relaunch.
- Manual matrix: AirPlay to Apple TV and to a third-party TV, PiP from inline and fullscreen, headphones unplugged, phone call interruption, Low Power Mode, thermal (long 4K sessions on older devices).

### Rollout and feature flags

- Player changes behind flags with QoE A/B tests: a new start-up optimisation ships to 5 percent of sessions and is compared on start time, exits before start and rebuffering.
- Bitrate caps, preview autoplay and prefetch distances are remote config, so you can react to CDN incidents (lower caps globally for an hour) without a release.
- New codecs or HDR formats are enabled per device model by the server through the capabilities in the grant.

### Trade-offs to state

| Decision | Chosen | Alternative |
| --- | --- | --- |
| Player UI | Custom controls on `AVPlayerLayer` with `AVPictureInPictureController` for brand and features; `AVPlayerViewController` is a fine choice if the design allows | `AVPlayerViewController` gives PiP, AirPlay, subtitles, accessibility and new OS features for free |
| ABR | AVPlayer's built-in logic shaped by caps | Custom ABR is not possible with AVPlayer for HLS; only with your own player stack, which is a huge cost |
| Variant filtering | Server-side manifest per device capability | Client-side filtering only by caps is coarser |
| Previews | One muted player, delayed start | Animated images or short MP4 clips avoid DRM and decoder cost |
| Telemetry | Sampled heartbeats, full failures | Full detail for all sessions costs a lot at scale |

### What a senior answer adds

- Knows that the app **constrains** AVPlayer's ABR rather than implementing it, and names the exact knobs.
- Splits start-up time into its parts and attacks each: grant prefetch, key prefetch, a warmed-up player item, seek before play.
- Explains FairPlay's SPC and CKC flow, persistable keys and why AirPlay needs license server support.
- Knows the operational side: CDN steering from QoE, token expiry in long sessions, and how a kill switch on previews or caps can save an incident.
- Brings device constraints: decoder sessions, thermal state, Low Data Mode, and the cost of multiple players in a feed.

## Code examples

### Streaming policy as a pure function

```swift
import CoreGraphics
import Foundation

struct StreamingConditions: Sendable, Equatable {
    var isExpensiveNetwork: Bool          // NWPath.isExpensive
    var isConstrainedNetwork: Bool        // NWPath.isConstrained, Low Data Mode
    var thermal: ProcessInfo.ThermalState
    var lowPowerMode: Bool
    var userAllowsHDOnCellular: Bool
    var stallsThisSession: Int
}

struct StreamingCaps: Sendable, Equatable {
    var peakBitRate: Double               // 0 means no cap
    var maxResolution: CGSize             // .zero means no cap
    var allowPreviews: Bool
}

func streamingCaps(for c: StreamingConditions) -> StreamingCaps {
    var caps = StreamingCaps(peakBitRate: 0, maxResolution: .zero, allowPreviews: true)

    func cap(bitRate: Double, height: CGFloat) {
        caps.peakBitRate = caps.peakBitRate == 0 ? bitRate : min(caps.peakBitRate, bitRate)
        let size = CGSize(width: height * 16 / 9, height: height)
        if caps.maxResolution == .zero || size.height < caps.maxResolution.height {
            caps.maxResolution = size
        }
    }

    if c.isConstrainedNetwork { cap(bitRate: 1_200_000, height: 480); caps.allowPreviews = false }
    if c.isExpensiveNetwork && !c.userAllowsHDOnCellular { cap(bitRate: 3_000_000, height: 720) }
    switch c.thermal {
    case .serious: cap(bitRate: 5_000_000, height: 1080); caps.allowPreviews = false
    case .critical: cap(bitRate: 2_500_000, height: 720); caps.allowPreviews = false
    default: break
    }
    if c.lowPowerMode { cap(bitRate: 5_000_000, height: 1080); caps.allowPreviews = false }
    if c.stallsThisSession >= 3 { cap(bitRate: 2_000_000, height: 720) }   // stop oscillating
    return caps
}
```

Keeping the policy pure means every rule has a test, and the numbers can come from remote config.

### A main-actor playback controller

```swift
import AVFoundation
import Combine
import Observation

@MainActor
@Observable
final class PlaybackController {
    enum State: Equatable { case idle, loading, buffering, playing, paused, ended, failed(String) }

    private(set) var state: State = .idle
    let player = AVPlayer()

    @ObservationIgnored private var statusTask: Task<Void, Never>?
    @ObservationIgnored private var timeObserver: Any?
    private let bookmarks: ResumePositionStore
    private let keyLoader: FairPlayKeyLoader
    @ObservationIgnored private var titleID: String?
    @ObservationIgnored private var currentRequest: UUID?
    @ObservationIgnored private var playRequestedAt: ContinuousClock.Instant?
    @ObservationIgnored var onFirstFrame: ((Duration) -> Void)?   // QoE: player part of start time

    init(bookmarks: ResumePositionStore, keyLoader: FairPlayKeyLoader) {
        self.bookmarks = bookmarks
        self.keyLoader = keyLoader
    }

    func play(_ grant: PlaybackGrant, caps: StreamingCaps) async {
        stop()
        let request = UUID()
        currentRequest = request
        state = .loading
        playRequestedAt = .now
        let asset = AVURLAsset(url: grant.manifestURL)
        keyLoader.attach(asset)                      // before loading, so key requests reach us
        do {
            let isPlayable = try await asset.load(.isPlayable)
            guard currentRequest == request else { return }   // stopped or replaced while loading
            guard isPlayable else { state = .failed("not playable"); return }
        } catch {
            if currentRequest == request { state = .failed(error.localizedDescription) }
            return
        }
        titleID = grant.titleID
        let item = AVPlayerItem(asset: asset)
        item.preferredPeakBitRate = caps.peakBitRate
        item.preferredMaximumResolution = caps.maxResolution
        // Seek before playing so segments from 0 are not fetched. The nil picks the version that
        // does not wait: in an async function, plain seek(to:) is the async one.
        item.seek(to: CMTime(seconds: grant.resumeAtSeconds, preferredTimescale: 600),
                  completionHandler: nil)
        player.replaceCurrentItem(with: item)
        observe(titleID: grant.titleID)
        player.play()
    }

    func apply(_ caps: StreamingCaps) {          // called when network or thermal changes
        player.currentItem?.preferredPeakBitRate = caps.peakBitRate
        player.currentItem?.preferredMaximumResolution = caps.maxResolution
    }

    func stop() {
        currentRequest = nil
        statusTask?.cancel()
        statusTask = nil
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        timeObserver = nil
        if let titleID {
            let seconds = player.currentTime().seconds
            Task { await bookmarks.record(titleID: titleID, seconds: seconds, flush: true) }
        }
        titleID = nil
        player.replaceCurrentItem(with: nil)     // releases buffers and the decoder
        state = .idle
    }

    private func observe(titleID: String) {
        statusTask = Task { [weak self, player] in
            // Without the buffer, `.values` gets only the first value of a KVO publisher.
            let changes = player.publisher(for: \.timeControlStatus)
                .buffer(size: 8, prefetch: .byRequest, whenFull: .dropOldest)
            for await status in changes.values {
                self?.handle(status)
            }
        }
        let interval = CMTime(seconds: 10, preferredTimescale: 1)
        timeObserver = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            MainActor.assumeIsolated {
                guard let self else { return }
                Task { await self.bookmarks.record(titleID: titleID, seconds: time.seconds, flush: false) }
            }
        }
    }

    private func handle(_ status: AVPlayer.TimeControlStatus) {
        switch status {
        case .playing:
            if let start = playRequestedAt {
                onFirstFrame?(.now - start)
                playRequestedAt = nil
            }
            state = .playing
        case .waitingToPlayAtSpecifiedRate:
            state = .buffering
        case .paused:
            if state != .loading { state = .paused }
        @unknown default:
            break
        }
    }
}
```

> [!NOTE]
> Measuring start time at the first `.playing` is a good approximation. For more precision, add an `AVPlayerItemVideoOutput` or observe `isReadyForDisplay` on the `AVPlayerLayer`, which flips when the first frame is ready to show. The example leaves out two observers you need: the item's `status` (for `.failed`) and `AVPlayerItem.didPlayToEndTimeNotification` (for `.ended`).

### Resume position store with throttled uploads

```swift
import Foundation

protocol BookmarksAPI: Sendable {
    func put(titleID: String, seconds: Double, deviceSequence: Int) async throws
}

actor ResumePositionStore {                             // one per profile
    private let api: any BookmarksAPI
    private var latest: [String: Double] = [:]          // title -> seconds, also persisted locally
    private var lastUpload: [String: ContinuousClock.Instant] = [:]
    private var sequence: Int                           // persisted: must keep growing after a relaunch
    private let uploadInterval: Duration = .seconds(30)

    init(api: any BookmarksAPI, lastSequence: Int) {
        self.api = api
        sequence = lastSequence
    }

    func record(titleID: String, seconds: Double, flush: Bool) async {
        guard seconds.isFinite, seconds > 0 else { return }
        latest[titleID] = seconds                        // also write to the local store here
        let now = ContinuousClock.now
        if !flush, let last = lastUpload[titleID], now - last < uploadInterval { return }
        lastUpload[titleID] = now
        sequence += 1                                    // save it with the local record
        let seq = sequence
        do {
            try await api.put(titleID: titleID, seconds: seconds, deviceSequence: seq)
        } catch {
            // Keep it locally with its time; a later record or the next launch retries.
            lastUpload[titleID] = nil
        }
    }

    func position(for titleID: String) -> Double? { latest[titleID] }
}
```

The sequence number lets the server discard an older update from this device that arrives after a newer one, which happens when a retry overtakes a slow request.

### Downloading with AVAssetDownloadURLSession

```swift
import AVFoundation

@MainActor
final class DownloadManager: NSObject {
    static let sessionID = "com.example.video.downloads"
    private var session: AVAssetDownloadURLSession!
    var onLocation: ((String, String) -> Void)?          // titleID, relative path
    var onFinished: ((String, (any Error)?) -> Void)?

    init(allowsCellular: Bool) {
        super.init()
        let configuration = URLSessionConfiguration.background(withIdentifier: Self.sessionID)
        configuration.allowsCellularAccess = allowsCellular
        session = AVAssetDownloadURLSession(configuration: configuration,
                                            assetDownloadDelegate: self,
                                            delegateQueue: .main)
    }

    func download(titleID: String, manifestURL: URL, title: String, maxBitRate: Int) {
        let asset = AVURLAsset(url: manifestURL)          // attach to the FairPlay key session too
        let configuration = AVAssetDownloadConfiguration(asset: asset, title: title)
        let qualifier = AVAssetVariantQualifier(
            predicate: NSPredicate(format: "peakBitRate <= %ld", maxBitRate))
        configuration.primaryContentConfiguration.variantQualifiers = [qualifier]
        let task = session.makeAssetDownloadTask(downloadConfiguration: configuration)
        task.taskDescription = titleID                    // survives relaunch with the task
        task.resume()
    }

    /// Resolve a stored relative path; the container's absolute path can change.
    static func localURL(forRelativePath path: String) -> URL {
        URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(path)
    }
}

extension DownloadManager: AVAssetDownloadDelegate {
    nonisolated func urlSession(_ session: URLSession,
                                assetDownloadTask: AVAssetDownloadTask,
                                willDownloadTo location: URL) {
        let titleID = assetDownloadTask.taskDescription ?? ""
        let relativePath = location.relativePath
        MainActor.assumeIsolated { onLocation?(titleID, relativePath) }   // delegate queue is main
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask,
                                didCompleteWithError error: (any Error)?) {
        let titleID = task.taskDescription ?? ""
        MainActor.assumeIsolated { onFinished?(titleID, error) }
    }
}
```

The `willDownloadTo` callback for this task type needs iOS 18; on earlier versions save the location in `urlSession(_:assetDownloadTask:didFinishDownloadingTo:)`, which is deprecated in iOS 27. Progress comes from the task's `progress` object (iOS 15+), which you can observe for the downloads screen. On relaunch, call `session.getAllTasks()` and reconcile running tasks with the database by `taskDescription`.

### FairPlay key loading

```swift
import AVFoundation

protocol LicenseClient: Sendable {
    func fetchCKC(spc: Data, assetID: String) async throws -> Data
}

enum KeyError: Error { case badIdentifier, noRequestData }

/// All AVContentKeySession callbacks arrive on `queue`.
final class FairPlayKeyLoader: NSObject, AVContentKeySessionDelegate, @unchecked Sendable {
    let session = AVContentKeySession(keySystem: .fairPlayStreaming)
    private let queue = DispatchQueue(label: "com.example.fairplay")
    private let certificate: Data                 // public application certificate
    private let license: any LicenseClient

    init(certificate: Data, license: any LicenseClient) {
        self.certificate = certificate
        self.license = license
        super.init()
        session.setDelegate(self, queue: queue)
    }

    func attach(_ asset: AVURLAsset) { session.addContentKeyRecipient(asset) }

    func contentKeySession(_ session: AVContentKeySession,
                           didProvide request: AVContentKeyRequest) {
        guard let uri = request.identifier as? String,      // "skd://asset-123"
              let assetID = URL(string: uri)?.host else {
            request.processContentKeyResponseError(KeyError.badIdentifier); return
        }
        request.makeStreamingContentKeyRequestData(
            forApp: certificate,
            contentIdentifier: Data(assetID.utf8),
            options: [AVContentKeyRequestProtocolVersionsKey: [1]]
        ) { [license] spc, error in
            guard let spc else {
                request.processContentKeyResponseError(error ?? KeyError.noRequestData); return
            }
            Task {
                do {
                    let ckc = try await license.fetchCKC(spc: spc, assetID: assetID)
                    request.processContentKeyResponse(
                        AVContentKeyResponse(fairPlayStreamingKeyResponseData: ckc))
                } catch {
                    request.processContentKeyResponseError(error)
                }
            }
        }
    }
}
```

For downloads, the delegate answers with `respondByRequestingPersistableContentKeyRequestAndReturnError()`, then receives an `AVPersistableContentKeyRequest` in `contentKeySession(_:didProvide:)` for persistable requests, converts the CKC with `persistableContentKey(fromKeyVendorResponse:options:)` and stores the result. Calling `processContentKeyRequest(withIdentifier:initializationData:options:)` from the detail page prefetches the key before the user presses Play; the grant must then include the `skd://` identifier.

### Reacting to thermal state changes

```swift
import Foundation

@MainActor
final class DeviceConditionsMonitor {
    private var token: (any NSObjectProtocol)?
    var onChange: ((ProcessInfo.ThermalState) -> Void)?

    func start() {
        token = NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.onChange?(ProcessInfo.processInfo.thermalState)
            }
        }
    }

    func stop() {
        if let token { NotificationCenter.default.removeObserver(token) }
        token = nil
    }
}
```

The controller feeds the new thermal state into `streamingCaps(for:)` and calls `apply(_:)`; AVPlayer uses the new caps for the segments it has not fetched yet.

## Pitfalls and interview traps

> [!TRAP]
> **"I will implement adaptive bitrate in the app."** With AVPlayer and HLS, the player owns ABR. You influence it with peak bitrate and maximum resolution caps (and their expensive-network variants), and you shape the manifest server-side. Claiming you will pick variants yourself shows you have not shipped video on iOS.

> [!TRAP]
> **Storing the absolute path of a download.** The app container's absolute path can change across launches and updates. Store `location.relativePath` from `willDownloadTo` and rebuild the URL at play time, or the download looks lost.

> [!TRAP]
> **Several autoplaying players in a feed.** Each holds buffers and a hardware decoder session. Four previews can push memory up by hundreds of MB, hit decoder limits and heat the phone. One active player, delayed start, torn down off screen.

> [!TRAP]
> **Seeking after `play()`.** AVPlayer starts fetching from the beginning, then discards it when the seek arrives. Seek first, then play, and start time drops noticeably on slow networks.

> [!WARNING]
> **Wrong audio session category.** Without `.playback`, the silent switch mutes video, PiP does not start, and audio stops in the background. Set it when playback starts, and deactivate it when done so other apps can resume their audio.

> [!WARNING]
> **Signed URLs that expire mid-film.** A three-hour film with a one-hour token fails on the first segment after expiry. Either make tokens outlive sessions or refresh the grant and replace the item at the current time.

Other common misses:

- Using the synchronous `duration` or `tracks` properties of `AVAsset` on the main thread.
- Forgetting `handleEventsForBackgroundURLSession` so completed downloads are never recorded.
- Treating offline keys as permanent; rental windows expire.
- No telemetry for exits before video start, which are often the largest quality loss.
- Not removing periodic time observers: releasing the token without `removeTimeObserver` is undefined behaviour, and a block that captures the controller strongly keeps it alive.

## Interview questions

### Q1. How does HLS adaptive streaming work, and what does the app control?

The app hands AVPlayer a multivariant playlist listing variants with bandwidth, resolution and codecs, plus audio and subtitle renditions. AVPlayer picks a starting variant, loads its media playlist and fetches segments of a few seconds each. During playback it estimates throughput and watches its buffer, and switches variants at segment boundaries. The app does not choose variants directly. It constrains the choice with `preferredPeakBitRate` and `preferredMaximumResolution`, and since iOS 15 their `ForExpensiveNetworks` versions for cellular, and it can ask the server for a manifest that only contains variants this device and plan should use. So the app's job is policy and measurement around the player, not the ABR algorithm.

### Q2. How do you make video start fast?

I split start time into its parts and attack each. The grant call happens while the user is on the detail page, so the manifest URL and resume point are ready. The FairPlay key is prefetched by asking the content key session to process the key request early. I attach the item to a paused player early, so connections and the first segments are ready. I seek to the resume position before calling `play()` so segments from the start are not fetched and discarded. AVPlayer picks the starting variant itself; if I want to control it, the server lists a sensible middle bitrate first and I set `startsOnFirstEligibleVariant` on the item. And I measure each part separately in telemetry, along with exits before video start, because a slow start often shows up as users giving up rather than as a long average.

### Q3. Walk me through FairPlay Streaming.

Segments are encrypted, and the playlist's key tag has an `skd://` URI. When AVFoundation reaches it, it asks the app's `AVContentKeySession` delegate for a key. The app asks the request to create an SPC, the server playback context, using the public application certificate and a content identifier. The app sends the SPC to its license server, where the FairPlay Key Security Module checks entitlement and policy and returns a CKC, the content key context. The app wraps it in an `AVContentKeyResponse` and gives it to the request. The decrypted key never reaches app code; it goes to the device's secure media path. For offline, the app requests a persistable key and stores it, and the CKC carries lease and rental durations.

### Q4. How do offline downloads work, and what can go wrong?

I use an `AVAssetDownloadURLSession` with a background configuration and an `AVAssetDownloadConfiguration` whose variant qualifiers pick the quality, plus media selections for the user's audio and subtitle languages. The system downloads in a separate process, so it continues when my app is suspended or terminated by the system, and relaunches the app to deliver completion; a user force-quit cancels it. I store the relative path from `willDownloadTo` and a persistable FairPlay key. Things that go wrong: storing absolute paths, not handling the background session events on relaunch, running out of space mid-download, keys expiring, the server's download limit being reached, and users deleting downloads from Settings. On launch I reconcile the database with `getAllTasks` and with what exists on disk.

### Q5. How do you sync the resume position across devices?

The player records the position locally every 10 seconds and on pause, seek and exit, and an actor uploads it at most every 30 seconds while playing and immediately on stop, with a per-device sequence number. The server keeps one bookmark per profile and title, ordered by when the viewing happened (server receive time minus the age the client reports, so late offline updates don't win), and discards older sequence numbers from the same device. A completed mark is sticky until the next play. Offline plays queue updates and flush later. The playback grant on any device returns the resume position, so the next device seeks before it starts. Past the credits or 95 percent, the title counts as watched and the app offers the next episode.

### Q6. What do you need for picture in picture and AirPlay?

An audio session with the `.playback` category and the audio, AirPlay and picture in picture background mode. With `AVPlayerViewController`, PiP is a property. With a custom UI on `AVPlayerLayer`, I create an `AVPictureInPictureController` with a player-layer content source and enable automatic start from inline. The player must live outside the view controller, because the screen is dismissed during PiP and must be rebuilt when the user taps restore. For AirPlay, external playback is on by default and `AVRoutePickerView` shows routes; the receiving device fetches the stream itself, while its key requests are relayed by my app, so the license server must accept requests made for that device. I also publish Now Playing info and handle remote commands for the lock screen and Control Centre.

### Q7. Which quality-of-experience metrics would you collect, and how?

Video start time split by phase, video start failures, exits before video start, rebuffering ratio and count excluding user seeks, delivered bitrate and number of switches, dropped frames, errors by domain and code, and CDN and server address. Start, failures and exits come from my state machine and timing; bitrate, stalls, dropped frames and server address come from `AVPlayerItemAccessLog` events; errors from the error log and failure notifications. Every session sends a start and an end summary; heartbeats are sampled. All of it is segmented by app version, OS, device, network type, CDN and country so the server can steer CDNs and we can catch regressions.

### Q8. Why not autoplay previews in every visible cell?

Because each `AVPlayer` with an item holds network buffers, decoded frames and a hardware decoder session. Several at once multiply memory use, can exhaust decoder resources, increase power draw and heat the device, which then throttles and makes scrolling janky. I allow one preview at a time, muted, starting after the cell has been still on screen for about a second, and I tear it down with `replaceCurrentItem(with: nil)` when it leaves. Previews are off in Low Data Mode, Low Power Mode and at serious thermal state, and the whole feature has a remote kill switch. An alternative is short pre-encoded MP4 clips without DRM, which are cheaper to start.

### Q9. How does the app react to heat and poor networks?

A pure policy function turns conditions into caps: expensive network without the user's HD permission caps at 720p, Low Data Mode caps lower and disables previews and prefetch, serious thermal state caps at 1080p, critical at 720p, Low Power Mode caps and disables previews, and three or more stalls in a session caps bitrate to stop oscillation. The controller observes `NWPathMonitor`, thermal state notifications and Low Power Mode changes, recomputes caps and applies them to the current item, and AVPlayer uses them for the next segments it fetches. Because the thresholds come from remote config, I can tune them per device class from QoE data.

### Q10. What happens when the network drops for 20 seconds during playback?

AVPlayer keeps playing from its forward buffer, usually tens of seconds for VOD. If the network returns before the buffer runs out, the user notices nothing, and the ABR may drop a variant for a while. If the buffer empties, `timeControlStatus` becomes waiting, I show a spinner after a short delay to avoid flicker, and AVPlayer resumes on its own when data arrives. If segment requests fail repeatedly, the item can fail; I catch that, request a fresh grant if the error suggests token expiry, and replace the item at the current time, which the user sees as a longer buffering moment. The time spent waiting is counted as rebuffering in telemetry, segmented by network type.

### Q11. How do you handle CDN problems from the client side?

The server picks the CDN in the grant based on region and QoE data, and the client reports the CDN and server address for every session so that steering is data-driven. Within a session, HLS redundant streams list the same variant at two CDNs, and AVPlayer fails over when one stops responding; content steering (iOS 15+) lets a server direct pathway changes. If a whole CDN degrades, remote config can lower bitrate caps or the server can route new grants elsewhere. Expired segment tokens show up as 403s; the client refreshes the grant and replaces the item at the current time rather than showing an error.

### Q12. How would you structure the code so playback works in the app, PiP, downloads and tvOS?

A `PlaybackCore` package with no UI dependencies: the main-actor controller and its state machine, the streaming policy, the FairPlay key loader, the QoE collector and the resume store. The iOS player screen, PiP restore, the downloads feature and a tvOS app all depend on it. The controller outlives screens, so PiP and AirPlay keep working when the player view is dismissed. Platform UI differs: iOS uses touch controls, tvOS uses focus and `AVPlayerViewController`. Policy and DRM are tested once in the package. The catalogue API and image pipeline are separate packages shared with browse features.

### Q13. How do you enforce concurrent stream limits and download limits?

On the server. The first heartbeat after playback starts registers a stream for the account (not the grant, which may be prefetched on a detail page); the license server checks the number of active streams before issuing a CKC; the client sends a heartbeat every 30 to 60 seconds, and the server can reply "stop" when another device starts and the account is over its limit, after which the client ends playback with a clear message. Downloads are registered with the server before they start and released when deleted, and persistable keys carry rental windows the license server enforces. Client checks are only there to give good messages early; a modified client must still be blocked by the license server.

### Q14. What would you change to support live events?

Live uses rolling media playlists that the player reloads, and low-latency HLS with partial segments and blocking playlist reloads to get latency down to a few seconds. The player UI needs a live edge indicator, a DVR window with seeking back, and a "jump to live" action. Load is spiky, so the grant service and license server must handle a surge at the start time, and clients should add jitter to pre-start requests. Telemetry adds latency to live edge. Push notifications announce the start, and the heartbeat can carry server messages. Downloads and resume positions mostly do not apply. AVFoundation supports low-latency HLS natively, so the client work is mainly UI, policy and load behaviour rather than a new player.

## Recap

- AVPlayer owns HLS adaptive bitrate; the app constrains it with peak bitrate and resolution caps and observes it.
- Separate the playback grant (entitlement, signed manifest, license URL, resume point) from the catalogue API.
- Start time: prefetch grant and key on the detail page, warm up a paused player, seek before play, measure each phase and exits before start.
- FairPlay: SPC from the device, CKC from the KSM, keys never in app code; persistable keys with rental windows for downloads.
- Downloads: background `AVAssetDownloadURLSession`, variant qualifiers, relative paths, background session relaunch handling, storage checks.
- PiP and AirPlay need the `.playback` audio session and a player that outlives its screen; publish Now Playing info.
- Resume: local every 10 s, upload every 30 s and on stop, sequence numbers, ordering by viewing time, sticky completion.
- QoE from your state machine plus access and error logs, segmented by device, network and CDN; sample heartbeats, never failures.
- One preview player at a time; caps and previews follow thermal state, Low Power Mode and Low Data Mode, all remotely tunable.
