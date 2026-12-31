---
title: "Design a Chat App: 1:1 and Group Messaging on iOS"
summary: Real-time delivery with WebSocket, APNs and polling, message states, a local store with sequence-based pagination, an offline outbox, media messages, end-to-end encryption, a Notification Service Extension that decrypts push, typing and presence, and multi-device sync.
level: senior
tags: [system-design, chat, realtime, websocket, apns, notification-service-extension, encryption, offline, ios]
checked: 2026-12-23
---

## Overview

> "Design an iOS messaging app. Users chat one to one and in groups, send text, photos and videos, see when messages are sent, delivered and read, and get notifications when the app is closed. Messages must feel instant and work on bad networks. Assume end-to-end encryption will be required. Focus on the iOS client."

Chat is the prompt that tests whether you can build **local-first** software on a platform that suspends you. The user expects four things that each map to a mechanism. A message appears the moment they tap Send (optimistic insert into a local store). It survives the app being killed (an outbox in the same transaction). It arrives exactly once and in the same order for everyone (client IDs, idempotent sends, server sequence numbers). And it reaches a locked phone with the sender's name and the decrypted text (APNs plus a Notification Service Extension that can read keys while the device is locked).

The idea that holds the design together: **the local database is the single source of truth for the UI, and every network path (socket, HTTP sync, push) is a writer into that database.** Views never wait on the network to show something the user did, and no screen keeps its own copy of messages.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| End-to-end encryption now or later? | Changes push content, search, backup, multi-device and moderation | Design for it now; server sees ciphertext and metadata only |
| Largest group? | Fan-out of receipts, typing and key distribution | Up to 1,000 members; broadcast channels out of scope |
| Multi-device? | Per-device keys, per-device delivery, read-state sync | iPhone plus up to 4 linked devices (iPad, Mac) |
| Edits, deletes, reactions, replies? | Event types beyond "new message" | All four, modelled as events on a message |
| Minimum iOS version? | Observation, SwiftData, newer scroll APIs | iOS 17 |
| Voice and video calls? | Separate media stack, PushKit and CallKit | Out of scope; mentioned as a boundary |
| History on a new device? | Encrypted backup or device-to-device transfer | Out of scope for this round; mention the options |

### Functional requirements

1. Conversation list sorted by last activity with previews, unread counts and mute state.
2. Send and receive text in 1:1 and group conversations.
3. Photos and videos with thumbnails, upload and download progress, download on demand.
4. Message states visible to the sender: sending, sent, delivered, read, failed with retry.
5. Typing indicators and presence (online, last seen) for 1:1 chats.
6. Push notifications with sender name, decrypted preview, grouping by conversation and inline reply.
7. Works offline: browse history, compose, queue sends.
8. Same conversations and read state on every linked device.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Send, user perspective | Bubble visible under 50 ms after tap, independent of network |
| Delivery | p95 under 500 ms sender to recipient when both are foregrounded and online |
| Exactly once, as the user sees it | Delivery is at least once; no visible duplicates after retries, reconnects or delivery on two channels |
| Order | Identical order for every participant in a conversation |
| Durability | A message the app accepted is never lost, including on process death |
| Locked-phone push | Decrypted preview on a locked phone that has been unlocked once since boot |
| Battery | No socket in the background; APNs for wake-ups |
| Storage | Text kept for years; media cache capped, evictable, visible in a storage screen |

### Back-of-envelope numbers

- An active user sends 40 and receives 150 messages a day. A text envelope (IDs, sequence, timestamps, ciphertext of a short message) is about 400 bytes. A year of text is about 190 x 365 x 0.4 KB, roughly **28 MB**. Text is cheap; keep it.
- A photo is 150 to 400 KB after compression, a 30 s video 3 to 8 MB. Twenty received photos a day is about 1 to 3 GB a year before any video, so **media has an auto-download policy and an eviction policy**.
- A message read by everyone in a 1,000-member group would produce 1,000 receipts per message if receipts were per message. **Receipts are watermarks**: "read up to sequence N" per member, sent once per batch of reading.
- Decrypting a message is microseconds; establishing a new session costs a network round trip for prekeys. **Session setup is the latency to hide**, not decryption.
- The Notification Service Extension has about 30 seconds and a small memory limit (tens of MB). **It must open the store read-mostly and must not load whole conversations.**

### Out of scope

Server storage design, spam and abuse models, calls, stories, payments in chat, and history transfer between devices beyond a sentence.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["iOS app process"]
    UI["SwiftUI conversation list and chat screens"] --> VM["MainActor view models"]
    VM --> REPO["ConversationRepository"]
    REPO --> STORE["ChatStore: SQLite via GRDB in App Group"]
    REPO --> OUT["OutboxWorker actor"]
    SYNC["SyncEngine actor"] --> STORE
    RT["RealtimeConnection actor"] --> SYNC
    OUT --> API["APIClient"]
    MEDIA["MediaTransfer: background URLSession"] --> STORE
    CRYPTO["CryptoSession actor"] --> KEYS["Keychain access group"]
    OUT --> CRYPTO
    SYNC --> CRYPTO
  end
  subgraph NSE["Notification Service Extension process"]
    NS["NotificationService"] --> CRYPTO2["Crypto core, read-only session access"]
    NS --> STORE2["Shared store, short transactions"]
  end
  API --> GW["HTTP API: send, sync, media URLs, prekeys"]
  RT --> WS["Realtime gateway"]
  GW --> MSG["Message service: assigns sequence numbers"]
  MSG --> FAN["Fan-out per device"]
  FAN --> WS
  FAN --> PUSH["Push service"] --> APNS["APNs"]
  APNS --> NS
  MEDIA --> CDN["Object storage and CDN"]
```

What to say while drawing:

- **Message service** is the only place that assigns a conversation's order: it stamps each accepted message with a per-conversation sequence number and appends an event to every recipient device's event log.
- **Fan-out per device** delivers each event on the socket if that device is connected, otherwise by APNs. If a connected device does not acknowledge within a few seconds, the event is pushed as well, because a dead socket can look open to the server for a minute. With end-to-end encryption, the sender encrypts once per recipient device (or once with a group sender key), so the server forwards opaque payloads.
- **SyncEngine** is the single writer of server events into the store. Socket frames, HTTP catch-up pages and push-triggered fetches all go through it, so there is one code path for de-duplication and ordering.
- **OutboxWorker** is the single sender. The UI never calls the API to send.
- **The store lives in the App Group container** so the Notification Service Extension can look up conversation names and write the decrypted message, letting the app open straight to it.

### Module breakdown

| Module (Swift package) | Owns | Depends on |
| --- | --- | --- |
| `ChatDomain` | `Message`, `Conversation`, repository protocols, message state enum | Nothing |
| `ChatStore` | Schema, migrations, queries, observation, cross-process access rules | `ChatDomain`, GRDB |
| `ChatSync` | `SyncEngine`, `OutboxWorker`, `RealtimeConnection`, event decoding | `ChatDomain`, `Networking`, `ChatCrypto` |
| `ChatCrypto` | Sessions, ratchets, sender keys, key storage in Keychain | CryptoKit, `ChatDomain` |
| `MediaTransfer` | Upload and download with background `URLSession`, thumbnails, transcoding | `Networking` |
| `FeatureConversations`, `FeatureChat` | Screens and view models | `ChatDomain`, `DesignSystem` |
| `NotificationServiceExtension` target | Decrypt and enrich push | `ChatCrypto`, `ChatStore` (read-mostly) |

## How it works under the hood

### Data model and IDs

Every message has two identities:

- **`localId`**: a UUID v7 generated on the sender's device when the user taps Send. It is the idempotency key for the send, the unique key in the local store, and travels with the message so the sender's other devices and the recipients can de-duplicate.
- **`seq`**: an integer assigned by the server, strictly increasing per conversation. It defines the order everyone sees and is the pagination key.

| Table | Key columns | Notes |
| --- | --- | --- |
| `conversation` | `id`, `kind` (direct or group), `title`, `lastSeq`, `readSeq`, `muted`, `updatedAt` | `readSeq` is my own read watermark; the unread count is derived |
| `message` | `localId` (unique), `conversationId`, `seq` (nullable until acked), `senderId`, `kind`, `body`, `mediaId`, `state`, `createdAt`, `serverTime`, `editedAt`, `deletedAt` | Unique index on `(conversationId, seq)` |
| `outbox` | `localId`, `conversationId`, `payload`, `attempts`, `nextAttemptAt`, `createdAt` | Written in the same transaction as the message row |
| `receipt` | `conversationId`, `memberId`, `deliveredSeq`, `readSeq` | Watermarks per member, not per message |
| `media` | `id`, `remoteURL`, `localPath`, `thumbnail`, `size`, `state`, `lastAccessAt` | Drives eviction |
| `sync_state` | `cursor` | Last device event applied; updated in the same transaction as the events |
| `history_range` | `conversationId`, `fromSeq`, `toSeq` | Contiguous ranges stored locally; anything outside is a hole to fetch |

### API contract

| Purpose | Call | Notes |
| --- | --- | --- |
| Send | `POST /conversations/{id}/messages` with `localId` as `Idempotency-Key` | Returns `{seq, serverTime}`; a repeat returns the same result, even if the retried ciphertext differs because it was encrypted again |
| Catch up | `GET /sync?cursor=c&limit=500` | Returns device events after the cursor and `nextCursor`, `hasMore` |
| History | `GET /conversations/{id}/messages?beforeSeq=s&limit=50` | Keyset pagination by sequence |
| Receipts | `POST /conversations/{id}/receipts {deliveredSeq, readSeq}` | Watermarks, idempotent by nature (max wins) |
| Media | `POST /media` returns an upload URL and `mediaId` | Upload goes to object storage, not the API |
| Prekeys | `GET /users/{id}/devices/prekeys` | One-time prekey bundles for session setup |
| Realtime | `wss://rt.example.com/v1` | Frames below |

Socket frames are small JSON or protobuf objects:

```json
{ "type": "event", "cursor": 918273, "event": { "kind": "message", "conversationId": "c_42", "seq": 1881, "localId": "0193f1c2-...", "senderDevice": "d_7", "ciphertext": "base64...", "serverTime": "2026-12-19T10:02:11.120Z" } }
```

Other event kinds: `receipt`, `edit`, `delete`, `reaction`, `membership`, `typing` (ephemeral, no cursor), `presence` (ephemeral). Every durable event carries the device **cursor**; ephemeral events do not, because nobody needs to replay them.

### The send pipeline and message states

```mermaid
sequenceDiagram
  participant U as User
  participant VM as ChatViewModel
  participant S as ChatStore
  participant O as OutboxWorker
  participant C as CryptoSession
  participant API as Message service
  U->>VM: tap Send
  VM->>S: insert message state sending and outbox row in one transaction
  S-->>VM: observation emits new rows, bubble appears
  VM->>O: kick
  O->>C: encrypt for each recipient device
  O->>API: POST with Idempotency-Key localId
  API-->>O: seq and serverTime
  O->>S: set seq, state sent, delete outbox row
  API-->>S: later events via SyncEngine with delivered and read watermarks
```

| State | Meaning | How the client knows | UI |
| --- | --- | --- | --- |
| `sending` | In the local store and outbox, not acknowledged | Local write | Clock icon |
| `sent` | Server accepted and assigned `seq` | Send response, or the echoed event on another device | One tick |
| `delivered` | A device of the recipient stored it (1:1), or a count for groups | `deliveredSeq` watermark is at least `seq` | Two ticks |
| `read` | Recipient read it | `readSeq` watermark is at least `seq` | Two coloured ticks |
| `failed` | Rejected permanently (blocked, too large, not a member) or retry window exceeded | Error code from server | Red badge, tap to retry or delete |

Rules that make this robust:

1. **The message row and the outbox row are written in one transaction.** If the app dies after the tap, the outbox still has the message on relaunch.
2. **The outbox is FIFO per conversation and parallel across conversations.** A slow photo in one chat must not block text in another, but two texts in the same chat must not overtake each other.
3. **Retries reuse `localId` as the idempotency key**, with exponential backoff and jitter. Transient errors (timeouts, 5xx, no connectivity) retry; permanent ones mark the message `failed` and let the next one go.
4. **`delivered` and `read` are derived, not stored per message.** A message is read if `receipt.readSeq >= message.seq`. One watermark update flips every older message at once.
5. **The worker is kicked by events, not timers**: after a local insert, when `NWPathMonitor` reports a satisfied path (this also clears any backoff, which was only waiting for a network), when the scene becomes active, when the socket connects, when a background upload finishes, and from a `BGAppRefreshTask`. The one timer is the backoff wait itself. When the user leaves the app mid-send, `beginBackgroundTask` buys a few seconds to finish.

### Ordering with server sequence numbers

- The server is the only authority on order. When it accepts a message, it assigns the next `seq` for that conversation in one atomic step.
- The client sorts confirmed messages by `seq`. Pending messages (no `seq` yet) sort **after** all confirmed messages, by local `createdAt`. This is why the sender's bubble stays at the bottom while it is sending.
- When the acknowledgement arrives, the message gets its `seq` and takes its true place. It only visibly moves if someone else's message was accepted first in the same instant, which is correct: everyone else sees that order too.
- Device clocks are never used for order. `serverTime` is for display ("10:02"), and even that is the server's clock.
- Edits, deletes and reactions reference the target message by `seq` or `localId` and carry their own event cursor, so they apply idempotently and in log order.

> [!SENIOR]
> Interviewers often ask "why not order by timestamp?" Say: clocks on phones are wrong by seconds to minutes, two devices can produce the same millisecond, and a message that waited in an outbox for an hour would land an hour in the past and be missed by readers. A server sequence number gives a total order per conversation for free, makes gap detection trivial (`seq` 1881 after 1879 means 1880 is missing) and doubles as the pagination key.

### Receiving: WebSocket, APNs or polling

| Channel | When it works | Latency | Cost | Role in this design |
| --- | --- | --- | --- | --- |
| WebSocket (`URLSessionWebSocketTask`) | App in the foreground, or briefly after backgrounding | Tens to hundreds of ms | One connection, heartbeats every 20 to 30 s | Primary while foregrounded |
| APNs alert push | App suspended or terminated, phone locked | Usually seconds, best effort | Free to the app; for an offline phone APNs keeps only the latest notification | Primary in the background; NSE decrypts |
| APNs background push | App suspended, not force-quit | Not guaranteed, throttled | Wakes the app for about 30 s | Hint only, for receipts or prefetch |
| HTTP catch-up (`GET /sync`) | Any time the app runs | One round trip per page | Cheap and batchable | On launch, on foreground, after every reconnect, on gap detection |
| Polling | Any time the app runs | The interval | Radio wake-ups when nothing changed | Fallback when the socket keeps failing |

The connection follows the scene:

- `scenePhase` becomes `.active`: start the socket, and once the gateway confirms the subscription call `catchUp()` over HTTP. In that order, an event that arrives between the two is never missed. Never trust the socket alone to fill what was missed while suspended.
- `scenePhase` becomes `.background`: close the socket after a short grace period. The system will suspend the app anyway, and a dead socket left behind produces a burst of errors on resume.
- APNs covers the gap. When the user taps a notification, the app opens, the socket connects and the sync fills everything.

**Gap detection uses the device cursor.** Each durable event has a cursor that increases by one per event for this device. The `SyncEngine` applies an event only if its cursor is exactly `current + 1`. A duplicate (`<= current`) is dropped. A jump (`> current + 1`) triggers a single-flight HTTP catch-up from the stored cursor, which includes the event that revealed the gap. If it joined a catch-up that was already running, that one may have asked the server too early, so the engine checks the cursor again afterwards. The cursor is saved in the same transaction as the events it covers, so a crash can never skip events.

### Delivered and read receipts as watermarks

- When the `SyncEngine` stores incoming messages, it sends `deliveredSeq` for that conversation (debounced, for example every 2 seconds or on backgrounding). While the app is suspended the extension can send it, but only up to the highest `seq` with no hole before it.
- When a message becomes visible on screen and the app is active, the view model raises `readSeq` to the highest visible `seq`. It is sent debounced, and only increases (max wins on the server and in the local store).
- For groups, the server aggregates: the sender receives "delivered to 812 of 1,000, read by 640", plus per-member detail on demand in a message info screen. Pushing 1,000 receipt events per message to every member's device would dominate traffic.
- Read state syncs across my own devices through the same events: reading on the iPad lowers the unread badge on the iPhone.
- Privacy setting: if the user disables read receipts, the client still sends `readSeq` for its own devices (multi-device sync) but the server does not forward it to others.

### Local store and pagination

**Why SQLite via GRDB here.** I need full-text search (FTS5) over decrypted text, predictable query performance over hundreds of thousands of rows, value-type records that are `Sendable`, observation of queries for the UI, and safe concurrent access from the app and the extension. Core Data would also work (faulting, batch inserts, persistent history tracking for the extension), and SwiftData is fine for small histories, but full-text search and fine control over transactions tip it to SQLite.

**Cross-process access.** The database file lives in the App Group container in WAL mode, so the extension can read while the app writes. Two rules: keep transactions short, and **release file locks before the app is suspended**. iOS terminates a suspended app that holds a lock on a SQLite file in a shared container (the crash code is `0xdead10cc`). GRDB supports exactly this: set `observesSuspensionNotifications` in the configuration, post `Database.suspendNotification` before suspension and `Database.resumeNotification` on return. With raw SQLite you must make sure no transaction is open when `scenePhase` goes to `.background`.

**History pagination** is keyset by sequence:

1. The chat screen observes the newest window, for example the last 50 rows by `seq` plus pending rows.
2. Scrolling near the top asks the repository for older messages: first the local store (`seq < oldestLoaded ORDER BY seq DESC LIMIT 50`), and only if the local range has a hole there, the server (`beforeSeq`).
3. **`history_range`** records which contiguous ranges are stored locally. Jumping to a search result or a quoted reply loads a window around that `seq`, which creates a second range; the hole between ranges is fetched when the user scrolls into it. Without this table, the app either refetches everything or shows a silent gap.
4. Prepending older messages must **keep the scroll position**. In UIKit, a `UICollectionView` with a diffable data source: record the first visible item and its offset before applying the snapshot, restore after. In SwiftUI on iOS 17+, a `ScrollView` with a `LazyVStack` marked `scrollTargetLayout()`, `defaultScrollAnchor(.bottom)` and `scrollPosition(id:)` keeps the anchor item in place; test it with rows of very different heights.

> [!NOTE]
> The classic UIKit trick of flipping the collection view upside down (`transform = CGAffineTransform(scaleX: 1, y: -1)`) makes "newest at the bottom, prepend at the top" trivial, but it breaks VoiceOver order, context menus and some animations. Mention it as a known shortcut with costs, and prefer explicit anchoring.

### Client data flow and state

- `ConversationRepository.messages(in:)` returns an `AsyncStream<[MessageRow]>` backed by a database observation of the current window. The `@MainActor @Observable` `ChatViewModel` iterates it inside the view's `.task(id:)`, keyed by the window size, so a larger window restarts the observation and leaving the screen ends it.
- The view model holds screen state only: the window size, whether older messages are loading, the composer draft, the reply target. It does not hold a second copy of messages.
- Sending, editing, reacting and deleting are intents: the view model calls the repository, which writes to the store and outbox. The UI updates because the store changed.
- The conversation list observes a query over `conversation` ordered by `updatedAt`, with unread counts computed from `lastSeq - readSeq` (minus my own messages).
- Drafts are persisted per conversation so they survive process death.

### Concurrency model

| Component | Isolation | Why |
| --- | --- | --- |
| Views and view models | `@MainActor` | UI state; with Swift 6.2 default isolation this is the module default |
| `SyncEngine` | Actor | Owns the cursor and the single-flight catch-up task; serialises event application |
| `OutboxWorker` | Actor | Owns the "pass running" flag and per-conversation queues; sends run concurrently across conversations through a task group |
| `RealtimeConnection` | Actor | Owns the socket and reconnect state; receive loop and heartbeat run as child tasks |
| `CryptoSession` | Actor | Ratchet state must advance one message at a time per session |
| `ChatStore` | GRDB `DatabasePool`: serial writer, concurrent readers | SQLite enforces one writer; in WAL mode readers do not wait for it |
| Decoding large sync pages, encrypting media files, generating thumbnails | `@concurrent` functions | CPU work off the main actor and off the engine actor |

Two traps to call out. First, **actor reentrancy**: the `SyncEngine` awaits the store while applying events, and a new socket frame can enter in that gap; it must check the cursor again after every `await`, and catch-up must be single-flight (one stored `Task`). Second, **ratchet state across processes**: the app and the Notification Service Extension can both try to decrypt the next message in the same session. Actors serialise within a process only. The answer is a cross-process rule: session state lives in the shared database and every decrypt happens in one short write transaction that reads the state, decrypts, and writes the advanced state, so SQLite's writer lock is the cross-process mutex. `CryptoSession` opens that transaction, so decryption runs on the database's writer queue, not on the main thread.

### Offline behaviour and caching

- **Read offline**: everything in the store, including decrypted text and downloaded media.
- **Write offline**: messages, edits, reactions and deletes go to the outbox; the bubble shows a clock. After a long time (for example 24 hours) unsent messages switch to `failed` with "tap to retry" so users are not surprised by a day-old message going out.
- **Media cache**: thumbnails always kept; full-size media evicted by least recent access once the cache exceeds a user-visible limit (for example 2 GB), never for media the user saved or starred. Files live in `Library/Caches` for evictable media, `Application Support` for anything that must survive purges.
- **Auto-download policy**: photos on any network, videos only on Wi-Fi by default; nothing large when `NWPath.isConstrained` (Low Data Mode) is true.
- **Log out**: delete the database, media, Keychain items and App Group files, and unregister the push token on the server.

### Media messages

```mermaid
flowchart LR
  PICK["PhotosPicker selection"] --> PREP["Transcode and strip metadata"]
  PREP --> THUMB["Thumbnail and blurhash"]
  THUMB --> ENC["Encrypt file with random key"]
  ENC --> UP["Background URLSession upload to presigned URL"]
  UP --> MSG["Send message: mediaId, key, digest, thumbnail"]
  MSG --> RECV["Recipient shows thumbnail"]
  RECV --> DL["Download on tap or by policy"]
  DL --> DEC["Verify digest and decrypt to disk"]
```

1. **Pick** with `PhotosPicker` (no full library permission needed) and load a file representation, not a `UIImage`, to avoid decoding a 48 MP photo into memory.
2. **Prepare** off the main actor: resize photos to a maximum edge (for example 2048 px) and re-encode to HEIC or JPEG, which drops the EXIF location as long as you do not copy the metadata across; transcode videos to H.264 or HEVC with `AVAssetExportSession`, setting `metadataItemFilter = .forSharing()` so the location goes too.
3. **Thumbnail** (a few KB) and a blurhash go inside the message itself, so the recipient sees a placeholder instantly.
4. **Encrypt the file** with a fresh random key (AES-GCM through CryptoKit) and compute a digest. CryptoKit's `seal` works on a whole buffer in memory, so encrypt video in chunks of about 1 MB, each authenticated with its index. The key and digest travel inside the end-to-end encrypted message; the storage server only ever sees ciphertext.
5. **Upload** from the encrypted file on disk using a **background `URLSession`**, so it continues if the user leaves the app. Large videos use chunked or resumable uploads (iOS 17 `URLSession` supports resumable uploads when the server implements the protocol).
6. **Send the message** only after the upload completes. The outbox entry for a media message has a dependency on its upload and joins the FIFO queue when the upload is done, so a long video does not hold back later texts in the same chat; the bubble shows upload progress meanwhile.
7. **Download** on tap or by policy with a background `URLSession` download task, verify the digest, decrypt to a file, and only then mark it available.

### Push notifications and the Notification Service Extension

With end-to-end encryption, the push service cannot put readable text in the payload. The payload is:

```json
{ "aps": { "alert": { "title": "New message", "body": "" }, "mutable-content": 1, "thread-id": "c_42", "category": "MESSAGE", "sound": "default" }, "c": "c_42", "s": 1881, "m": "0193f1c2-...", "d": "d_7", "e": "base64-ciphertext-if-under-limit" }
```

The `alert` is a fallback that the user sees only if the extension fails. `mutable-content: 1` makes iOS hand the notification to the **Notification Service Extension** before display. It has about 30 seconds:

1. Read the conversation ID, sequence, `localId` (`m`), sender device (`d`) and ciphertext from the payload. If the ciphertext did not fit in 4 KB, fetch the single message over HTTP.
2. Load the session state and keys from the shared Keychain access group and the App Group database. Keys are stored with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` so they are readable on a locked phone after the first unlock, and never migrate to another device through backups.
3. Decrypt in one short write transaction that also advances the ratchet and inserts the message into the store, so the app shows it instantly on open and does not try to decrypt it again. The extension **never moves the device cursor**: pushes can be lost, so the next catch-up still replays this event and `localId` removes the duplicate. If an earlier message was not pushed, the ratchet keeps the skipped key for it.
4. Rewrite the content: sender name as title, text as body, `threadIdentifier` per conversation for grouping. Make it a **communication notification** by building an `INSendMessageIntent` with the sender's `INPerson` and calling `content.updating(from:)`, which shows the sender's avatar and lets Focus modes allow specific people.
5. If time runs out, `serviceExtensionTimeWillExpire()` delivers the best attempt, which is the generic "New message" text.

Other push details:

- **Badge count** comes from the server (it knows unread counts per device) or is computed by the extension from the shared store.
- **Foreground**: `userNotificationCenter(_:willPresent:)` returns no presentation options when the user is already looking at that conversation, a banner otherwise.
- **Inline reply**: a `UNTextInputNotificationAction` in a category. The reply arrives in `didReceive response`, possibly with the app launched in the background; it goes into the outbox like any message, with `beginBackgroundTask` to give the worker time to send.
- **Deleted before display**: if a "delete for everyone" arrives before the message was shown, the extension needs to suppress the notification entirely. That requires the notification filtering entitlement (`com.apple.developer.usernotifications.filtering`), which Apple grants on request; without it, the extension can only show replacement text.
- **Muted conversations**: the server should not send alert pushes for them; the extension is not the place to filter, because it cannot reliably suppress without the entitlement.

> [!WARNING]
> Never use PushKit VoIP pushes to deliver messages. Since iOS 13, a VoIP push must result in reporting an incoming call to CallKit immediately; apps that do not are terminated, and repeated violations stop VoIP delivery to the app. (From iOS 26.4 a push can be marked as not requiring a report through `mustReport` in its metadata; it is still a call API.) VoIP push is for calls only.

### End-to-end encryption, the overview a mobile lead should give

- **Identity**: each device has a long-term identity key pair (Curve25519) plus a signed prekey and a stock of one-time prekeys uploaded to the server.
- **Session setup** without the recipient being online: the sender fetches a prekey bundle and runs an X3DH-style key agreement (Signal's current version, PQXDH, adds a post-quantum key encapsulation) to derive a shared secret.
- **Double Ratchet**: every message uses a new key derived from a chain, and a Diffie-Hellman ratchet step on each reply. This gives forward secrecy (a stolen key does not decrypt old messages) and post-compromise security (the session heals after a compromise).
- **Groups**: with **sender keys**, each member distributes its own chain key to every other member over pairwise sessions once, then encrypts each group message once. When someone leaves, every remaining member must create and distribute a new sender key; someone who joins only receives the current ones. For very large groups, **MLS** (RFC 9420) uses a tree to make membership changes logarithmic.
- **Multi-device**: each device is a separate cryptographic identity. The sender encrypts to every device of every recipient and to its own other devices. The account's device list is signed so the server cannot silently add a device; users can compare safety numbers.
- **On iOS**: CryptoKit gives `Curve25519.KeyAgreement`, `HKDF`, `AES.GCM` and `ChaChaPoly`. The Secure Enclave holds P-256 keys (plus the post-quantum ML-KEM and ML-DSA from iOS 26) but not Curve25519, so Curve25519 identity keys live in the Keychain (`ThisDeviceOnly`), optionally wrapped by a Secure Enclave key. Most teams use an audited protocol library rather than writing the ratchet themselves.
- **What changes in the design**: push carries ciphertext; the server cannot search, so search is local over FTS5; media is encrypted with per-file keys; moderation relies on user reports that include the reported messages; backups need a user-held key; a new device starts empty unless history is transferred.

> [!SENIOR]
> The senior part of the E2EE discussion is not the cryptography, it is the **system consequences**: the extension needs keys on a locked phone, ratchet state is shared by two processes, every feature that used to be server-side (search, link previews, spam detection, notification text) moves to the client or disappears, and losing the device means losing history unless you design encrypted backup. Name those, then say you would use an audited library and have security review the integration.

### Typing indicators and presence

- **Typing** is ephemeral: sent over the socket only, never stored, never pushed. The client sends `typing: true` at most once every 3 seconds while the user types and `typing: false` after 5 seconds of inactivity or on send. Receivers expire the indicator after about 6 seconds without a refresh, so a lost "stopped" frame cannot leave it stuck.
- **Groups**: show "Several people are typing"; above a size threshold (for example 50 members) disable typing entirely, because the fan-out multiplies every keystroke burst by the member count.
- **Presence**: subscribe only for the conversations on screen; the server sends changes, not heartbeats. "Last seen" is coarse (rounded to minutes) and respects privacy settings. Presence is the most expensive feature per byte of value; make it a kill switch.

### Multi-device sync

- Every device has its own **event log** and cursor on the server. Each durable event (new message, receipt, edit, membership change) is appended to the log of every device of every participant.
- My own messages sent from the iPad arrive on the iPhone as ordinary message events whose sender is me, so the iPhone inserts them directly as `sent`. On the iPad, the echoed event carries a `localId` it already stores, so it only fills in `seq` if the send response has not done so yet.
- Read state, mute, archive and drafts (optionally) sync as events too.
- A new device: registers its keys, appears in the signed device list, and receives events from the moment it was added. History is out of scope here, but the options are an encrypted cloud backup with a user-held key, or a direct device-to-device transfer over the local network.

### Failure modes and edge cases

| Scenario | What happens |
| --- | --- |
| Send times out but the server stored it | Retry with the same `localId`; the server returns the original `seq`; no duplicate |
| App killed after tap, before send | Outbox row survives; worker sends on next launch or background refresh |
| Socket drops silently (NAT timeout) | Heartbeat detects no frames for 45 to 60 s, cancels the socket, reconnects with jittered backoff, then HTTP catch-up |
| Event arrives on socket and push | Same `localId`; the second copy is dropped |
| Event with a cursor gap | Single-flight HTTP catch-up from the stored cursor |
| Decryption fails (missing session) | Store a placeholder "Waiting for this message", request a session reset and re-send from the sender's device |
| NSE runs out of time | Generic notification shown; the app decrypts on open |
| NSE and app decrypt the same message | Both run in a write transaction; the second sees the stored plaintext and skips |
| Recipient blocked the sender | Permanent error code; message marked `failed` with neutral text that does not reveal the block |
| Clock on device is wrong | Irrelevant to order; display uses server time |
| Storage full | Writes fail; surface a storage warning, evict media cache, keep text |
| Membership changed while a message was in the outbox | Server rejects with a membership code; client re-encrypts for the new member list and resends with the same `localId` |
| User force-quits the app | No background pushes or background transfers until next launch; alert pushes still arrive |

### Performance

- **Launch**: open the database, render the conversation list from the store, then connect. No network before the first frame.
- **Chat screen**: fetch a window of 50 rows, not the whole conversation; cells with stable identity (`localId`); text layout cached by message; images downsampled to bubble size; link previews generated on the sender's device and sent inside the message (with E2EE the server cannot fetch them).
- **Large sync pages**: decode on a `@concurrent` function, decrypt and write in one transaction per page, then let observation update the UI once.
- **Memory**: the NSE handles one notification with a single session load. The app's image cache is cost-bounded.

### Security and privacy

- Keys in the Keychain with `AfterFirstUnlockThisDeviceOnly`, shared with the extension through an access group.
- Database file protection `completeUntilFirstUserAuthentication` (the extension needs it on a locked phone after first unlock); optionally SQLCipher if the threat model includes a jailbroken device, accepting its performance cost.
- Screenshots and app switcher: hide content when the scene becomes inactive if the product requires it.
- Logging never includes message text or keys; `Logger` treats dynamic strings as private by default (numbers are public) and you keep it that way.
- Privacy manifest declares the required-reason APIs used (for example `UserDefaults` and file timestamps).

### Testing

- **Sync engine**: Swift Testing parameterized tests that feed event sequences with duplicates, gaps and reordering, and assert the store's final state.
- **Outbox**: a fake API that fails, times out after committing, and rejects; assert one message per `localId` and per-conversation order.
- **Crypto**: test vectors from the protocol library; round trips between two in-memory devices; session reset.
- **Cross-process**: an integration test that runs the extension's decrypt function and the app's sync against the same database file concurrently.
- **UI**: XCTest UI tests for send, receive and retry; snapshot tests for bubbles in every state, Dynamic Type sizes and right-to-left layouts.
- **Push**: Simulator push with `.apns` files or `xcrun simctl push` for handling and routing; test the extension on a real, locked device.

### Observability

| Metric | Why |
| --- | --- |
| Send latency (tap to `sent`) and outbox age p95 | The core promise |
| Delivery latency (server accept to recipient device ack) | Measured with server timestamps |
| Socket connect success, reconnects per session hour, time connected | Realtime health |
| Catch-up pages per foreground and gap rate | Detects server fan-out problems |
| NSE outcome: decrypted, fallback, timed out | Locked-phone experience |
| Decryption failures per 10,000 messages | Crypto and session health |
| `0xdead10cc` and memory terminations from MetricKit | Cross-process and extension problems |
| Database size and media cache size distribution | Storage growth |

### Rollout and feature flags

- Flags for reactions, edits, presence, typing and the new media pipeline, each with compiled-in defaults.
- Protocol changes are negotiated by capability header: the server sends new event kinds only to clients that declare them; old clients receive a fallback text event ("This message needs a newer version").
- The encryption rollout is the hardest: start with new 1:1 conversations, then groups, keeping the server able to deliver to clients that have not upgraded until a minimum version is enforced.
- Phased release with dashboards on send latency, decryption failures and crash-free rate by version.

### Trade-offs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Local store | SQLite via GRDB | SwiftData | FTS5 search, control over transactions across processes, scale |
| Order | Server `seq` per conversation | Timestamps, vector clocks | Total order, gap detection and pagination in one number |
| Receipts | Watermarks | Per-message receipts | O(1) per reading session instead of O(messages x members) |
| Foreground delivery | WebSocket | HTTP long polling | Lower latency and overhead; polling kept as fallback |
| Background delivery | Alert push with NSE | Silent push | Silent pushes are throttled and dropped after force-quit |
| Group encryption | Sender keys | Pairwise per message | One encryption per message; MLS if groups grow much larger |
| Media | Upload first, then send message | Inline upload in the message call | Retries and background transfer without resending text |

### What a senior answer adds

- Ties every promise ("instant", "never lost", "exactly once", "same order") to a mechanism and says what breaks without it.
- Treats the Notification Service Extension as a first-class component with its own memory limit, data-sharing rules and failure path.
- Calls out cross-process locking (`0xdead10cc`) and ratchet state shared by two processes.
- Explains how receipts, typing and presence scale with group size and puts kill switches on the expensive ones.
- Describes the E2EE rollout as a migration with capability negotiation, not a switch.

## Code examples

The code shows the pieces interviewers most often ask you to sketch: the schema, the outbox, event application with gap detection, the socket, the extension and the typing throttle. Storage sits behind a protocol so the examples do not depend on one database library.

### Schema (SQLite, used through GRDB migrations)

```sql
CREATE TABLE conversation (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,              -- 'direct' or 'group'
  title         TEXT,
  last_seq      INTEGER NOT NULL DEFAULT 0, -- highest seq known for the conversation
  read_seq      INTEGER NOT NULL DEFAULT 0, -- my own read watermark
  muted         INTEGER NOT NULL DEFAULT 0,
  updated_at    REAL NOT NULL
);

CREATE TABLE message (
  id              INTEGER PRIMARY KEY,       -- stable rowid for the full-text index
  local_id        TEXT NOT NULL UNIQUE,      -- UUID v7 from the sending device
  conversation_id TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  seq             INTEGER,                   -- NULL until the server accepts it
  sender_id       TEXT NOT NULL,
  kind            TEXT NOT NULL,             -- 'text', 'image', 'video', 'system'
  body            TEXT,
  media_id        TEXT,
  state           TEXT NOT NULL,             -- 'sending', 'sent', 'failed', 'received'
  created_at      REAL NOT NULL,             -- local, for ordering pending rows only
  server_time     REAL,
  edited_at       REAL,
  deleted_at      REAL
);
CREATE UNIQUE INDEX message_conversation_seq ON message(conversation_id, seq);
CREATE INDEX message_pending ON message(conversation_id, created_at) WHERE seq IS NULL;

CREATE TABLE outbox (
  local_id        TEXT PRIMARY KEY REFERENCES message(local_id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  payload         BLOB NOT NULL,             -- plaintext envelope; encrypted at send time
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at REAL NOT NULL,
  created_at      REAL NOT NULL
);

CREATE TABLE receipt (
  conversation_id TEXT NOT NULL,
  member_id       TEXT NOT NULL,
  delivered_seq   INTEGER NOT NULL DEFAULT 0,
  read_seq        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, member_id)
);

CREATE TABLE sync_state (id INTEGER PRIMARY KEY CHECK (id = 1), cursor INTEGER NOT NULL);

-- Full-text search over decrypted text, kept in sync by triggers (not shown).
CREATE VIRTUAL TABLE message_fts USING fts5(body, content='message', content_rowid='id');

-- Left out: media, history_range and the crypto session tables.
```

### Domain types and the store protocol

```swift
import Foundation

struct OutboxEntry: Sendable, Identifiable {
    let id: UUID              // the message localId, also the idempotency key
    let conversationId: String
    let payload: Data
    let attempts: Int
    let createdAt: Date
}

struct SendAck: Decodable, Sendable {
    let seq: Int64
    let serverTime: Date
}

struct DeviceEvent: Decodable, Sendable {
    let cursor: Int64         // per-device, increases by exactly one per durable event
    let kind: String          // "message", "receipt", "edit", "delete", ...
    let conversationId: String
    let seq: Int64?
    let localId: UUID?
    let senderDevice: String? // selects the crypto session
    let serverTime: Date?
    let ciphertext: Data?
}

struct SyncPage: Decodable, Sendable {
    let events: [DeviceEvent]
    let nextCursor: Int64
    let hasMore: Bool
}

enum SendFailure: Error, Sendable {
    case transient                // timeout, 5xx, offline, stale member list: retry, same key
    case permanent(code: String)  // blocked, removed from the group, too large
}

protocol ChatStore: Sendable {
    /// Inserts the message row (state sending) and the outbox row in one transaction.
    func enqueueOutgoing(localId: UUID, conversationId: String, payload: Data, at: Date) async throws
    /// Entries of each conversation whose OLDEST entry is due. A new message must
    /// not overtake an older one that is waiting for its retry.
    func dueOutbox(now: Date) async throws -> [OutboxEntry]
    /// When the next conversation's oldest entry becomes due; nil if the outbox is empty.
    func nextOutboxAttempt() async throws -> Date?
    func clearBackoff() async throws                               // makes every entry due now
    func markSent(localId: UUID, ack: SendAck) async throws        // deletes the outbox row
    func markFailed(localId: UUID, code: String) async throws
    func scheduleRetry(localId: UUID, at: Date) async throws       // also adds one to attempts
    func cursor() async throws -> Int64
    /// Applies events and stores max(cursor, newCursor) in the same transaction.
    func apply(_ events: [DeviceEvent], newCursor: Int64) async throws
}

protocol MessagesAPI: Sendable {
    func send(conversationId: String, payload: Data, idempotencyKey: UUID) async throws(SendFailure) -> SendAck
    func sync(after cursor: Int64, limit: Int) async throws -> SyncPage
}
```

### Outbox worker: FIFO per conversation, parallel across conversations

```swift
import Foundation

actor OutboxWorker {
    private let store: any ChatStore
    private let api: any MessagesAPI
    private let encrypt: @Sendable (_ payload: Data, _ conversationId: String) async throws -> Data
    private var pass: Task<Void, Never>?
    private var needsAnotherPass = false
    private var wakeUp: Task<Void, Never>?

    init(store: any ChatStore, api: any MessagesAPI,
         encrypt: @escaping @Sendable (Data, String) async throws -> Data) {
        self.store = store
        self.api = api
        self.encrypt = encrypt
    }

    /// Called after a local insert, on foreground, when the socket connects
    /// or an upload finishes, and from a BGAppRefreshTask.
    func kick() {
        if pass != nil { needsAnotherPass = true; return }
        pass = Task { await self.runPasses() }
    }

    /// NWPathMonitor reported a usable path: do not sit out the rest of a backoff.
    func networkReturned() async {
        try? await store.clearBackoff()
        kick()
    }

    private func runPasses() async {
        repeat {
            needsAnotherPass = false
            await drainOnce()
            await scheduleWakeUp()
        } while needsAnotherPass
        pass = nil
    }

    private func drainOnce() async {
        guard let due = try? await store.dueOutbox(now: .now), !due.isEmpty else { return }
        let queues = Dictionary(grouping: due, by: \.conversationId)
        await withTaskGroup(of: Void.self) { group in
            for queue in queues.values {
                // Conversations send in parallel; each queue stays in order.
                group.addTask { await self.sendInOrder(queue.sorted { $0.createdAt < $1.createdAt }) }
            }
        }
    }

    private func sendInOrder(_ queue: [OutboxEntry]) async {
        for entry in queue {
            guard await send(entry) else { return } // stop this conversation to keep order
        }
    }

    private func send(_ entry: OutboxEntry) async -> Bool {
        do {
            let sealed = try await encrypt(entry.payload, entry.conversationId)
            let ack = try await api.send(conversationId: entry.conversationId,
                                         payload: sealed,
                                         idempotencyKey: entry.id) // same key on every attempt
            try await store.markSent(localId: entry.id, ack: ack)
            return true
        } catch let failure as SendFailure {
            switch failure {
            case .permanent(let code):
                try? await store.markFailed(localId: entry.id, code: code)
                return true // a rejected message does not block the ones after it
            case .transient:
                await retryLater(entry)
                return false
            }
        } catch {
            await retryLater(entry) // encryption or store error: treat as transient
            return false
        }
    }

    private func retryLater(_ entry: OutboxEntry) async {
        // Full jitter: random delay up to an exponential cap of 60 s.
        let cap = min(60.0, pow(2.0, Double(entry.attempts + 1)))
        let delay = Double.random(in: 0.5...max(0.5, cap))
        try? await store.scheduleRetry(localId: entry.id, at: .now.addingTimeInterval(delay))
    }

    /// One timer for the earliest retry of any conversation, read from the store
    /// so that two conversations backing off cannot replace each other's timer.
    private func scheduleWakeUp() async {
        wakeUp?.cancel()
        guard let next = try? await store.nextOutboxAttempt() else { return }
        wakeUp = Task {
            try? await Task.sleep(for: .seconds(max(1, next.timeIntervalSinceNow)))
            guard !Task.isCancelled else { return }
            self.kick()
        }
    }
}
```

> [!NOTE]
> `api.send` uses typed throws (`throws(SendFailure)`, Swift 6.0+), so its signature says that it fails only with a transient or a permanent error. The `do` block also encrypts and writes to the store, which can throw anything, so the caught error is still `any Error`: the worker matches `SendFailure` first and the last `catch` handles the rest.

### Sync engine: one writer, duplicates dropped, gaps filled

```swift
actor SyncEngine {
    private let store: any ChatStore
    private let api: any MessagesAPI
    private var cursor: Int64?
    private var catchUpTask: Task<Void, any Error>?

    init(store: any ChatStore, api: any MessagesAPI) {
        self.store = store
        self.api = api
    }

    /// Every socket frame with a durable event comes through here.
    func receive(_ event: DeviceEvent) async throws {
        // Two rounds: a catch-up we join may have asked the server before this
        // event existed, so look at the cursor again after it.
        for _ in 0..<2 {
            let current = try await currentCursor()
            if event.cursor <= current { return }        // duplicate, or the catch-up brought it
            if event.cursor == current + 1 {
                try await store.apply([event], newCursor: event.cursor)
                // Reentrancy: a catch-up may have moved further while we awaited.
                cursor = max(cursor ?? 0, event.cursor)
                return
            }
            try await catchUp()                          // gap: we missed something
        }
    }

    /// On launch, on foreground, after every reconnect and on a gap.
    func catchUp() async throws {
        if let catchUpTask { return try await catchUpTask.value } // single flight
        let task = Task {
            // Cleared inside the task, so a caller that joined it and needs
            // another round never finds the finished one.
            defer { self.catchUpTask = nil }
            try await self.pageUntilDone()
        }
        catchUpTask = task
        try await task.value
    }

    private func pageUntilDone() async throws {
        var hasMore = true
        while hasMore {
            try Task.checkCancellation()
            let from = try await currentCursor()
            let page = try await api.sync(after: from, limit: 500)
            // Events and the new cursor are written in one transaction,
            // so a crash can never skip or double-apply a page.
            try await store.apply(page.events, newCursor: page.nextCursor) // store keeps the max
            cursor = max(cursor ?? 0, page.nextCursor)
            hasMore = page.hasMore
        }
    }

    private func currentCursor() async throws -> Int64 {
        if let cursor { return cursor }
        let stored = try await store.cursor()
        cursor = stored
        return stored
    }
}
```

> [!TIP]
> `store.apply` must be idempotent on its own, not only guarded by the cursor: insert with `ON CONFLICT(local_id) DO UPDATE` and treat watermarks as `max(existing, incoming)`. Then even a bug that replays a page produces the right state.

### Realtime connection with heartbeat, reconnect and catch-up

```swift
import Foundation

actor RealtimeConnection {
    private let session: URLSession
    private let makeRequest: @Sendable () async throws -> URLRequest // fresh token every time
    private let onFrame: @Sendable (Data) async -> Void
    private let onConnected: @Sendable () async -> Void              // runs SyncEngine.catchUp()
    private var socket: URLSessionWebSocketTask?
    private var loop: Task<Void, Never>?
    private var backoff: Task<Void, Never>?
    private var lastFrameAt = ContinuousClock.now
    private var attempt = 0

    init(session: URLSession,
         makeRequest: @escaping @Sendable () async throws -> URLRequest,
         onFrame: @escaping @Sendable (Data) async -> Void,
         onConnected: @escaping @Sendable () async -> Void) {
        self.session = session
        self.makeRequest = makeRequest
        self.onFrame = onFrame
        self.onConnected = onConnected
    }

    func start() {   // scenePhase became .active
        guard loop == nil else { return }
        loop = Task { await self.run() }
    }

    func stop() {    // scenePhase became .background, after a short grace period
        loop?.cancel()
        loop = nil
        backoff?.cancel()
        socket?.cancel(with: .goingAway, reason: nil) // unblocks receive()
        socket = nil
    }

    /// NWPathMonitor reported a new path: end the backoff wait, drop the old socket.
    func reconnectNow() {
        attempt = 0
        backoff?.cancel()
        socket?.cancel(with: .goingAway, reason: nil)
    }

    private func run() async {
        while !Task.isCancelled {
            do {
                let request = try await makeRequest()
                try Task.checkCancellation() // stop() may have run meanwhile
                let ws = session.webSocketTask(with: request)
                socket = ws
                ws.resume()
                lastFrameAt = .now
                let onFrame = self.onFrame
                let onConnected = self.onConnected
                try await withThrowingTaskGroup(of: Void.self) { group in
                    group.addTask {
                        // resume() only starts connecting. The gateway's first frame
                        // ("hello") says we are subscribed, so the HTTP catch-up that
                        // follows cannot leave a hole before the live events.
                        _ = try await ws.receive()
                        await self.connected()
                        await onConnected()
                        while true {
                            let message = try await ws.receive()
                            await self.touch()
                            switch message {
                            case .string(let text): await onFrame(Data(text.utf8))
                            case .data(let data): await onFrame(data)
                            @unknown default: break
                            }
                        }
                    }
                    group.addTask {
                        while true {
                            try await Task.sleep(for: .seconds(20))
                            if await self.silentFor() > .seconds(45) {
                                throw URLError(.timedOut) // NAT dropped us; TCP did not say
                            }
                            try await ws.send(.string(#"{"type":"ping"}"#)) // server answers pong
                        }
                    }
                    defer { ws.cancel(with: .goingAway, reason: nil) } // stop the other child
                    _ = try await group.next()
                }
            } catch {
                // Fall through to backoff.
            }
            guard !Task.isCancelled else { return } // a newer loop may own `socket` now
            socket = nil
            attempt += 1
            let cap = min(30.0, pow(2.0, Double(attempt)))
            let delay = Double.random(in: 0...cap) // full jitter
            let wait = Task<Void, Never> { try? await Task.sleep(for: .seconds(delay)) }
            backoff = wait // so reconnectNow() and stop() can end it early
            await wait.value
        }
    }

    /// The backoff resets only here, so a server that refuses us is not hammered.
    private func connected() { touch(); attempt = 0 }
    private func touch() { lastFrameAt = .now }
    private func silentFor() -> Duration { ContinuousClock.now - lastFrameAt }
}
```

> [!WARNING]
> `URLSessionWebSocketTask.receive()` does not return when the Swift task is cancelled. If you only cancel the task group, the receive child waits forever and the group never finishes. Cancelling the socket itself (the `defer` above and `stop()`) is what makes `receive()` throw.

### Notification Service Extension that decrypts the message

```swift
import UserNotifications
import os

/// The content handler must be called exactly once, whether decryption
/// finishes first or the system's deadline does.
final class DeliverOnce: @unchecked Sendable {
    private let delivered = OSAllocatedUnfairLock(initialState: false)
    private let handler: (UNNotificationContent) -> Void

    init(_ handler: @escaping (UNNotificationContent) -> Void) { self.handler = handler }

    func deliver(_ content: UNNotificationContent) {
        let isFirst = delivered.withLock { done in
            let first = !done
            done = true
            return first
        }
        if isFirst { handler(content) }
    }
}

struct DecryptedPreview: Sendable {
    let conversationId: String
    let senderName: String
    let text: String
}

protocol PushDecryptor: Sendable {
    /// Reads keys from the shared Keychain group and session state from the
    /// App Group database, decrypts, stores the message, advances the ratchet,
    /// all in one short write transaction.
    func decrypt(conversationId: String, seq: Int64, localId: UUID,
                 senderDevice: String, ciphertext: Data?) async throws -> DecryptedPreview
}

final class NotificationService: UNNotificationServiceExtension {
    private var deliverOnce: DeliverOnce?
    private var original: UNNotificationContent?
    // Lives in the shared ChatCrypto package: opens the App Group store and
    // the Keychain access group, and decrypts in one short write transaction.
    private let decryptor: any PushDecryptor = AppGroupDecryptor()

    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let once = DeliverOnce(contentHandler)
        deliverOnce = once
        original = request.content

        // Copy plain values out of the payload before crossing into a task.
        let info = request.content.userInfo
        guard let conversationId = info["c"] as? String,
              let seq = (info["s"] as? NSNumber)?.int64Value,
              let localId = (info["m"] as? String).flatMap(UUID.init(uuidString:)),
              let senderDevice = info["d"] as? String,
              let copy = request.content.mutableCopy() as? UNMutableNotificationContent else {
            once.deliver(request.content) // nothing we can do: show the fallback
            return
        }
        let ciphertext = (info["e"] as? String).flatMap { Data(base64Encoded: $0) }
        let decryptor = self.decryptor
        // Edit a copy, not a new object: the payload's badge, category (inline
        // reply) and userInfo (routing on tap) must survive. Only the task uses it.
        nonisolated(unsafe) let content = copy

        Task {
            do {
                let preview = try await decryptor.decrypt(conversationId: conversationId, seq: seq,
                                                          localId: localId, senderDevice: senderDevice,
                                                          ciphertext: ciphertext)
                content.title = preview.senderName
                content.body = preview.text
            } catch {
                // Keep the payload's generic "New message".
            }
            // A real app also wraps this in an INSendMessageIntent and calls
            // content.updating(from:) to make it a communication notification.
            once.deliver(content)
        }
    }

    override func serviceExtensionTimeWillExpire() {
        if let original { deliverOnce?.deliver(original) } // the generic "New message"
    }
}
```

### Throttled typing indicator

```swift
@MainActor
final class TypingSignal {
    private let send: (Bool) -> Void          // writes an ephemeral socket frame
    private let clock = ContinuousClock()
    private var lastStart: ContinuousClock.Instant?
    private var idleTimer: Task<Void, Never>?

    init(send: @escaping (Bool) -> Void) { self.send = send }

    /// Call on every text change in the composer.
    func userTyped() {
        let now = clock.now
        if lastStart.map({ now - $0 > .seconds(3) }) ?? true {
            send(true)                        // at most one "typing" every 3 s
            lastStart = now
        }
        idleTimer?.cancel()
        idleTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled else { return }
            self?.stopped()                   // 5 s of silence means stopped
        }
    }

    /// Call on send, on leaving the screen, and from the idle timer.
    func stopped() {
        idleTimer?.cancel()
        guard lastStart != nil else { return }
        send(false)
        lastStart = nil
    }
}
```

### Chat screen state observing the store

```swift
import Foundation
import Observation

struct MessageRow: Identifiable, Sendable, Equatable {
    let id: UUID          // localId
    let seq: Int64?
    let text: String
    let isMine: Bool
    let status: Status
    enum Status: Sendable { case sending, sent, delivered, read, failed, received }
}

protocol ConversationRepository: Sendable {
    /// The newest `limit` rows, oldest first, again after every change.
    func messages(in conversationId: String, limit: Int) -> AsyncStream<[MessageRow]>
    func send(text: String, to conversationId: String) async throws
    /// Makes sure older rows are in the store; false at the start of the conversation.
    func loadOlder(in conversationId: String, beforeSeq: Int64) async throws -> Bool
    func markRead(upTo seq: Int64, in conversationId: String) async
}

@MainActor @Observable
final class ChatViewModel {
    private(set) var rows: [MessageRow] = []
    private(set) var isLoadingOlder = false
    var draft = ""
    private(set) var window = 50
    private let conversationId: String
    private let repository: any ConversationRepository

    init(conversationId: String, repository: any ConversationRepository) {
        self.conversationId = conversationId
        self.repository = repository
    }

    /// The view calls this from .task(id: model.window), so a bigger window restarts
    /// the observation and leaving the screen ends it.
    /// The view uses ScrollView, LazyVStack and .defaultScrollAnchor(.bottom) (iOS 17).
    func observe() async {
        for await rows in repository.messages(in: conversationId, limit: window) {
            self.rows = rows
        }
    }

    func send() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        do {
            try await repository.send(text: text, to: conversationId) // bubble appears via observation
        } catch {
            if draft.isEmpty { draft = text } // the local write failed (disk full): keep the text
        }
    }

    func reachedTop() async {
        guard !isLoadingOlder, let oldest = rows.first?.seq else { return }
        isLoadingOlder = true
        defer { isLoadingOlder = false }
        if (try? await repository.loadOlder(in: conversationId, beforeSeq: oldest)) == true {
            window += 50
        }
    }

    func visible(_ row: MessageRow) async {
        if let seq = row.seq, !row.isMine { await repository.markRead(upTo: seq, in: conversationId) }
    }
}

```

## Pitfalls and interview traps

> [!TRAP]
> **"I keep the WebSocket open in the background so messages arrive instantly."** A suspended app runs no code and its socket dies. Messaging apps do not get a background mode for chat. Background delivery is APNs alert pushes processed by a Notification Service Extension; the socket is a foreground optimisation and HTTP catch-up runs on every foreground.

> [!TRAP]
> **Ordering by `createdAt` from the device.** Clocks drift, messages wait in outboxes, and two devices can produce the same timestamp. Order is the server's per-conversation sequence number; local time only orders your own pending messages at the bottom.

> [!TRAP]
> **Generating a new ID on retry.** If the idempotency key is created per HTTP attempt, a timeout after the server committed produces a duplicate message. The `localId` is created at tap time, stored with the outbox row and reused forever.

> [!TRAP]
> **Per-message read receipts in groups.** That is messages times members events. Use watermarks per member: one number per reading session covers every older message.

> [!WARNING]
> **Keys stored with `kSecAttrAccessibleWhenUnlocked`.** The Notification Service Extension runs while the phone is locked, cannot read the key, and every notification shows "New message". Use `AfterFirstUnlockThisDeviceOnly` for keys the extension needs, and test on a locked device.

> [!WARNING]
> **Holding a SQLite lock when the app suspends.** A database in the App Group container that is mid-transaction when the app is suspended gets the app terminated with `0xdead10cc`. Keep transactions short and make sure the database layer releases locks on backgrounding.

Other misses:

- Calling the API from the view model to send, so a killed app loses the message.
- No gap detection: a missed socket frame silently loses a message until the next full reload.
- Using silent pushes to deliver messages and wondering why some never arrive.
- Decoding full-size photos for bubbles, or keeping every image of a long chat in memory.
- Forgetting that the user can disable notifications; the app must still catch up on foreground.

## Interview questions

### Q1. Why generate message IDs on the device instead of waiting for the server?

Because the message must exist before the server knows about it. The user sees the bubble immediately, the message must survive process death in the outbox, and every retry must be recognisable as the same message. A UUID v7 created at tap time is the unique key in the local store, the idempotency key on every send attempt, and the identifier other devices use to de-duplicate echoes. The server still assigns its own sequence number for ordering; the two IDs serve different purposes.

### Q2. How do you guarantee that everyone sees messages in the same order?

The server is the only authority. When it accepts a message, it assigns the next sequence number for that conversation atomically, and every client sorts confirmed messages by that number. My own unconfirmed messages sort after all confirmed ones by local creation time, which is why they stay at the bottom while sending. When the acknowledgement arrives, the message takes its true place, which is the same place every other participant sees. Device clocks are never used for ordering, only server time for display.

### Q3. Walk me through sending a message in a lift with no signal.

The tap writes the message row with state `sending` and an outbox row in one transaction, and the bubble appears through observation with a clock icon. The outbox worker tries to send, gets a connectivity error, and schedules a retry with jittered backoff. When the lift opens, `NWPathMonitor` reports a satisfied path, which clears the backoff and kicks the worker, which encrypts and sends with the same `localId` as the idempotency key. The server assigns a sequence number, the worker stores it, marks the message `sent` and deletes the outbox row. If the app had been killed in the lift, the outbox row would still be there on the next launch or background refresh.

### Q4. When do you use the WebSocket, APNs and polling?

The WebSocket is for the foreground: lowest latency and overhead while the user is in the app, opened when the scene becomes active and closed shortly after it goes to the background. APNs alert pushes are for everything else, because a suspended app cannot keep a socket; a Notification Service Extension decrypts and enriches them. HTTP catch-up runs on every foreground and after every reconnect, because neither the socket nor push guarantees completeness. Polling is only a fallback when the socket repeatedly fails, for example behind a hostile proxy. Silent pushes are hints at most, because they are throttled and not delivered after a force-quit.

### Q5. How does the client know it missed something, and how does it recover?

Every durable event for a device has a cursor that increases by one. The sync engine applies an event only if its cursor is exactly one more than the stored cursor. Lower or equal is a duplicate and is dropped. Higher means a gap, so it runs a single-flight HTTP catch-up from the stored cursor, which returns the missing events and the one that revealed the gap, and then checks the cursor once more. Events and the new cursor are written in the same transaction, so a crash can neither skip nor double-apply a page, and the store's own upserts are idempotent as a second line of defence.

### Q6. How do delivered and read receipts work without flooding the network?

As watermarks. Each member has a delivered sequence and a read sequence per conversation. A message is delivered or read for that member when the watermark is at least its sequence. The client raises its read watermark to the highest visible message, debounced, and the server takes the maximum, so the update is idempotent. One number covers every older message, which turns per-message receipts into one update per reading session. For large groups the server aggregates counts for the sender instead of forwarding every member's watermark.

### Q7. What local store would you use and how do you paginate history?

SQLite through GRDB in the App Group container, in WAL mode. I need FTS5 search over decrypted text, predictable performance at hundreds of thousands of rows, `Sendable` value records, query observation and safe access from the extension. History is keyset-paginated by sequence: the screen observes a window of the newest 50 rows plus pending ones; scrolling up reads older rows from the store and only goes to the server when a `history_range` table says there is a hole. Jumping to a search result creates a second range, and the hole is filled when the user scrolls into it. Prepending keeps the scroll anchor with `scrollPosition(id:)` in SwiftUI or by restoring the first visible item's offset in a collection view.

### Q8. How does a push with an end-to-end encrypted message become a readable notification?

The server sends an alert push with `mutable-content: 1`, a fallback title, the conversation ID, the sequence and the ciphertext if it fits in 4 KB. The payload also names the `localId` and the sending device. iOS runs the Notification Service Extension, which has about 30 seconds. It reads keys from the shared Keychain access group, stored as `AfterFirstUnlockThisDeviceOnly` so they are readable on a locked phone, and session state from the App Group database. In one short write transaction it decrypts, advances the ratchet and stores the message. It then sets the sender as title and the text as body, groups by thread identifier and turns it into a communication notification with an `INSendMessageIntent`. If time runs out, `serviceExtensionTimeWillExpire` delivers the generic fallback.

### Q9. What goes wrong when the app and the extension share a database?

Three things. Concurrency: both processes may write, so the database must be in WAL mode with short transactions and the code must handle busy errors. Suspension: if the app is suspended while holding a lock on a file in the shared container, iOS terminates it with `0xdead10cc`, so the database layer must release locks when the app goes to the background. And shared protocol state: the ratchet can be advanced by either process, and actors only serialise within one process, so every decrypt happens inside a write transaction that reads, decrypts and writes the session state, using SQLite's writer lock as the cross-process mutex.

### Q10. Explain end-to-end encryption at the level a mobile lead needs.

Each device has an identity key and uploads signed and one-time prekeys. A sender fetches a recipient's prekey bundle and runs an X3DH-style agreement (PQXDH in Signal's current protocol) to create a session without the recipient being online. The Double Ratchet then derives a new key per message, giving forward secrecy and recovery after compromise. Groups use sender keys, so a message is encrypted once and members receive the sender's chain key over pairwise sessions; MLS is the option for very large groups. Every device is its own identity, so the sender encrypts to all devices of all participants. The system consequences matter more than the maths: encrypted push, local-only search, encrypted media with per-file keys, encrypted backups with a user-held key, and an audited library rather than hand-rolled crypto.

### Q11. How do you send a 200 MB video reliably?

Prepare it off the main actor: transcode to a sensible bitrate, which often cuts it by half or more, and generate a thumbnail and blurhash. Encrypt the file to disk with a random key, in chunks so it never sits in memory whole. Upload it from the file with a background `URLSession` to a presigned URL, so the transfer continues when the user leaves the app and survives suspension; use chunked or resumable uploads so a drop does not restart from zero. The message itself is an outbox entry that depends on the upload and carries the media ID, the key and the digest; it is sent only after the upload finishes, and the bubble shows progress meanwhile. The recipient sees the thumbnail instantly and downloads on tap or by network policy, verifying the digest before decrypting.

### Q12. How do you implement typing indicators and presence without wasting battery?

Typing is ephemeral and socket-only: never stored, never pushed. The client sends "typing" at most once every 3 seconds while the user types and "stopped" after 5 seconds of inactivity or on send, and receivers expire the indicator after about 6 seconds so a lost stop frame cannot leave it on. In groups I show a summary and disable typing above a size threshold. Presence is subscribed only for conversations on screen, sent as changes, rounded to minutes for last seen, and behind a kill switch, because it is the most expensive feature per unit of value.

### Q13. How does multi-device sync work?

Each device has its own event log and cursor on the server, and every durable event is appended to the logs of all devices of all participants, including my own other devices. With encryption, the sender encrypts to each device. My messages from the iPad arrive on the iPhone as normal events with me as sender, and read watermarks arrive as receipt events, so reading on one device clears the badge on the other. A new device registers keys, is added to the signed device list and receives events from then on; history needs an encrypted backup or a device-to-device transfer.

### Q14. What would you measure to know the chat works in production?

Send latency from tap to `sent` and outbox age at p95, delivery latency from server accept to recipient acknowledgement, socket connect success and reconnects per session hour, gap rate and catch-up pages per foreground, the extension's outcomes (decrypted, fallback, timed out), decryption failures per 10,000 messages, `0xdead10cc` and memory terminations from MetricKit, and database and media cache sizes. All segmented by app version, OS version and network type, with alerts on send latency and decryption failures during a phased release.

## Recap

- The local database is the single source of truth; socket, sync and push are writers into it, and the outbox is the only sender.
- `localId` (UUID v7) for identity and idempotency; server `seq` per conversation for order, gaps and pagination.
- Message row and outbox row in one transaction; FIFO per conversation, parallel across conversations; retries reuse the key.
- Receipts are watermarks; groups get aggregated counts.
- WebSocket in the foreground, alert push plus Notification Service Extension in the background, HTTP catch-up on every foreground and reconnect.
- Device cursor detects duplicates and gaps; catch-up is single-flight and transactional.
- The extension needs keys readable after first unlock, a shared App Group database, short transactions and a fallback on timeout.
- E2EE moves search, previews and backups to the client; use an audited protocol library.
- Typing and presence are ephemeral, throttled and kill-switchable.
- Measure send latency, delivery latency, gap rate, extension outcomes and decryption failures by app version.
