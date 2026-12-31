---
title: Design a Chat Messaging App
summary: A WhatsApp-style Android client with Room as the source of truth, an outbox drained by WorkManager, server sequence numbers and gap detection, OkHttp WebSocket in the foreground and FCM data messages in the background, MessagingStyle notifications with direct reply, media through user-initiated jobs, end-to-end encryption with Keystore, and multi-device sync.
level: senior
tags: [android, kotlin, system-design, chat, websocket, fcm, room, workmanager, paging, notifications, encryption]
checked: 2026-12-23
---

## Overview

> "Design an Android messaging app. Users chat one to one and in groups, send text, photos and videos, see when messages are sent, delivered and read, and get notifications when the app is closed. Messages must feel instant and work on bad networks. Assume end-to-end encryption will be required. Focus on the Android client."

Chat is the prompt that tests whether you can build **local-first** software on a platform that kills your process whenever it likes and rations background work. The user expects four things, and each maps to a mechanism. A message appears the moment they tap Send (an optimistic insert into Room). It survives the process being killed (an outbox row written in the same transaction, drained by WorkManager). It arrives exactly once and in the same order for everyone (client IDs, idempotent sends, server sequence numbers). And it reaches a phone in Doze with the sender's name and the decrypted text (an FCM high priority data message handled in `onMessageReceived`, with keys usable while the screen is locked).

The idea that holds the design together: **Room is the single source of truth for the UI, and every network path (WebSocket, HTTP catch-up, FCM) is a writer into Room through one sync engine.** Composables never wait on the network to show something the user did, and no screen keeps its own copy of messages.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| End-to-end encryption now or later? | Changes push content, search, backup, multi-device and moderation | Design for it now; the server sees ciphertext and metadata |
| Largest group? | Fan-out of receipts, typing and keys | Up to 1,000 members; broadcast channels out of scope |
| Multi-device? | Per-device keys, delivery and read state | Phone plus up to 4 linked devices (tablet, desktop, web) |
| Edits, deletes, reactions, replies? | Event types beyond "new message" | All four, modelled as events on a message |
| Google Play services available? | FCM is the only practical wake-up path on most devices | Yes; a markets-without-Play variant is a follow-up |
| minSdk and form factors? | Notification APIs, photo picker, user-initiated jobs, large screens | minSdk 26, phones and tablets, target API 36 |
| Voice and video calls? | Separate media stack, Telecom integration, `phoneCall` foreground service | Out of scope; mentioned as a boundary |
| History on a new device? | Encrypted backup or device-to-device transfer | Out of scope for this round |

### Functional requirements

1. Conversation list sorted by last activity with previews, unread counts and mute state.
2. Send and receive text in 1:1 and group conversations.
3. Photos and videos with thumbnails, upload and download progress, download on demand.
4. Message states visible to the sender: sending, sent, delivered, read, failed with retry.
5. Typing indicators and presence (online, last seen) for 1:1 chats.
6. Notifications with sender name and decrypted text, grouped per conversation, with direct reply and mark as read.
7. Works offline: browse history, compose, queue sends.
8. Same conversations and read state on every linked device.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Send, user perspective | Bubble visible within one frame or two of the tap, independent of network |
| Delivery | p95 under 500 ms sender to recipient when both are in the foreground and online |
| Exactly once | No duplicates after retries, reconnects or delivery on two channels |
| Order | Identical order for every participant in a conversation |
| Durability | A message the app accepted is never lost, including on process death and reboot |
| Background notification | Decrypted notification on a locked phone that has been unlocked once since boot |
| Battery | No socket and no wake locks in the background; FCM for wake-ups |
| Quality | Crash and ANR rates well under the Play vitals thresholds (1.09% and 0.47%) |
| Storage | Text kept for years; media cache capped, evictable and visible in a storage screen |

### Back-of-envelope numbers

- An active user sends 40 and receives 150 messages a day (assumption). A text envelope (IDs, sequence, timestamps, ciphertext of a short message) is about 400 bytes. A year is about 190 x 365 x 0.4 KB, roughly **28 MB**. Text is cheap; keep it all in Room.
- A photo is 150 to 400 KB after compression, a 30 s video 3 to 8 MB. Twenty received photos a day is about 2 GB a year before any video, so **media has an auto-download policy by network type and an eviction policy**.
- **FCM carries 4 KB of data.** A short encrypted message fits inline; anything larger carries only the event ID and the client fetches it.
- **If more than 100 messages are pending for the app on one device, FCM drops them all** and the app gets `onDeletedMessages()`. A user offline for a weekend in busy groups will hit this, so the client must treat that callback as "run a full catch-up".
- Per-message receipts in a 1,000-member group would be 1,000 events per message. **Receipts are watermarks**: "read up to sequence N" per member.
- `onMessageReceived` has a short execution window. **Decrypt, store and notify for one message fits; a catch-up of hundreds does not**, so that goes to expedited work.

### Out of scope

Server storage design, spam and abuse models, calls, stories, payments, history transfer between devices beyond a sentence.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["Android app process"]
    UI["Compose screens: list and chat"] --> VM["HiltViewModels exposing StateFlow and PagingData"]
    VM --> REPO["ConversationRepository"]
    REPO --> DB["Room ChatDatabase"]
    REPO --> OUT["OutboxWorker: WorkManager"]
    SYNC["SyncEngine: single writer"] --> DB
    RT["RealtimeConnection: OkHttp WebSocket"] --> SYNC
    FCMS["ChatMessagingService: FCM"] --> SYNC
    FCMS --> NOTIF["ChatNotifier: MessagingStyle"]
    OUT --> API["Retrofit API"]
    MEDIA["MediaTransfer: user-initiated jobs and workers"] --> DB
    CRYPTO["CryptoSession"] --> KS["Keystore-wrapped keys"]
    OUT --> CRYPTO
    SYNC --> CRYPTO
  end
  API --> GW["HTTP API: send, sync, media URLs, prekeys"]
  RT --> WS["Realtime gateway"]
  GW --> MSG["Message service: assigns sequence numbers"]
  MSG --> FAN["Fan-out per device"]
  FAN --> WS
  FAN --> PUSH["Push service"] --> FCM["Firebase Cloud Messaging"]
  FCM --> FCMS
  MEDIA --> CDN["Object storage and CDN"]
```

What to say while drawing:

- **The message service** is the only place that orders a conversation: it stamps each accepted message with a per-conversation sequence number and appends an event to every recipient device's event log.
- **Fan-out per device** delivers each event on the socket if that device is connected, otherwise as an FCM data message. With end-to-end encryption the sender encrypts per recipient device (or once with a group sender key), so the server forwards opaque payloads.
- **SyncEngine** is the single writer of server events into Room. Socket frames, HTTP catch-up pages and FCM messages all go through it, so there is one code path for de-duplication and ordering.
- **OutboxWorker** is the single sender. Composables and ViewModels never call the send API.
- **Everything runs in one process.** The FCM service runs in the app's own process, so it shares the Room instance, the sync engine and its `Mutex`. Moving it to a separate `android:process` would need Room's `enableMultiInstanceInvalidation()` and would break in-memory locks, so do not.

### Module breakdown

| Gradle module | Owns | Depends on |
| --- | --- | --- |
| `core:chat-model` | `Message`, `Conversation`, `MessageState`, repository interfaces | Nothing Android |
| `core:chat-database` | Room entities, DAOs, migrations, FTS table | `core:chat-model` |
| `core:chat-sync` | `SyncEngine`, `OutboxWorker`, `RealtimeConnection`, event decoding | `core:chat-model`, `core:chat-database`, `core:network`, `core:chat-crypto` |
| `core:chat-crypto` | Sessions, ratchets, sender keys, key storage | `core:chat-model` |
| `core:media-transfer` | Upload and download jobs, thumbnails, transcoding | `core:network` |
| `core:chat-notifications` | `ChatMessagingService`, `ChatNotifier`, reply and mark-read receivers, conversation shortcuts | `core:chat-sync`, `core:chat-database` |
| `feature:conversations:impl`, `feature:chat:impl` | Screens and ViewModels | `core:chat-model`, `core:designsystem`, `feature:*:api` |

## How it works under the hood

### Data model and IDs

Every message has two identities:

- **`localId`**: a UUID v7 generated on the sender's device when the user taps Send. It is the idempotency key, the primary key in Room, and travels with the message so the sender's other devices and the recipients can de-duplicate.
- **`seq`**: a `Long` assigned by the server, strictly increasing per conversation. It defines the order everyone sees and is the pagination key.

| Table | Key columns | Notes |
| --- | --- | --- |
| `conversation` | `id`, `kind`, `title`, `lastSeq`, `readSeq`, `unreadCount`, `muted`, `updatedAt` | `readSeq` is my own read watermark |
| `message` | `localId` (primary), `conversationId`, `seq` (nullable until acked), `senderId`, `kind`, `body`, `mediaId`, `state`, `createdAt`, `serverTime`, `editedAt`, `deletedAt` | Unique index on `(conversationId, seq)`; SQLite allows many NULLs in a unique index, so pending rows do not collide |
| `outbox` | `localId`, `conversationId`, `kind`, `attempts`, `waitsForMediaId`, `createdAt` | Written in the same transaction as the message row; an edit, reaction or delete gets its own row and ID |
| `receipt` | `conversationId`, `memberId`, `deliveredSeq`, `readSeq` | Watermarks per member, not per message |
| `media` | `id`, `remoteUrl`, `localPath`, `thumbnail`, `size`, `state`, `lastAccessAt` | Drives eviction |
| `sync_state` | `cursor` | Last device event applied, updated in the same transaction as the events |
| `history_range` | `conversationId`, `fromSeq`, `toSeq` | Contiguous ranges held locally; anything outside is a hole to fetch |
| `session` | `peerDeviceId`, `state` (encrypted blob) | Ratchet state, advanced in the same transaction that stores the decrypted message |

### API contract

| Purpose | Call | Notes |
| --- | --- | --- |
| Send | `POST /conversations/{id}/messages` with `localId` as `Idempotency-Key` | Returns `{seq, serverTime}`; a repeat returns the same result |
| Catch up | `GET /sync?cursor=c&limit=500` | Device events after the cursor, plus `nextCursor` and `hasMore` |
| History | `GET /conversations/{id}/messages?beforeSeq=s&limit=50` | Keyset pagination by sequence |
| Receipts | `POST /conversations/{id}/receipts {deliveredSeq, readSeq}` | Watermarks; the server keeps the maximum, so it is idempotent |
| Media | `POST /media` returns an upload URL and `mediaId` | Upload goes to object storage, not through the API |
| Prekeys | `GET /users/{id}/devices/prekeys` | One-time prekey bundles for session setup |
| Push token | `PUT /devices/{deviceId}/push-token` | Token, app version, API level, locale |
| Realtime | `wss://rt.example.com/v1` | Frames below |

Socket frames are small JSON or protobuf objects:

```json
{ "type": "event", "cursor": 918273, "event": { "kind": "message", "conversationId": "c_42", "seq": 1881, "localId": "0193f1c2-...", "senderDevice": "d_7", "ciphertext": "base64...", "serverTime": "2026-12-19T10:02:11.120Z" } }
```

The FCM data message for the same event carries the same fields as flat string key-value pairs (FCM data values are strings), with the ciphertext only if the whole payload stays under 4 KB:

```json
{ "message": { "token": "<device token>", "android": { "priority": "high", "ttl": "86400s" }, "data": { "t": "msg", "c": "c_42", "s": "1881", "cur": "918273", "e": "base64-ciphertext-if-it-fits" } } }
```

Other event kinds: `receipt`, `edit`, `delete`, `reaction`, `membership`, `typing` (ephemeral, no cursor), `presence` (ephemeral). Every durable event carries the device **cursor**; ephemeral events do not, because nobody replays them.

### The send pipeline and message states

```mermaid
sequenceDiagram
  participant U as User
  participant VM as ChatViewModel
  participant DB as Room
  participant W as OutboxWorker
  participant C as CryptoSession
  participant API as MessageService
  U->>VM: tap Send
  VM->>DB: insert message SENDING and outbox row in one transaction
  DB-->>VM: PagingData invalidates, bubble appears
  VM->>W: enqueue unique work
  W->>C: encrypt for each recipient device
  W->>API: POST with Idempotency-Key localId
  API-->>W: seq and serverTime
  W->>DB: set seq, state SENT, delete outbox row
  API-->>DB: later receipt events through SyncEngine
```

| State | Meaning | How the client knows | UI |
| --- | --- | --- | --- |
| `SENDING` | In Room and the outbox, not acknowledged | Local write | Clock icon |
| `SENT` | Server accepted and assigned `seq` | Send response, or the echoed event | One tick |
| `DELIVERED` | A device of the recipient acknowledged (1:1), or a count for groups | `deliveredSeq` watermark is at least `seq` | Two ticks |
| `READ` | Recipient read it | `readSeq` watermark is at least `seq` | Two coloured ticks |
| `FAILED` | Rejected permanently (blocked, too large, not a member) or retry window exceeded | Error code from the server, or outbox age | Error badge, tap to retry (same `localId`) or delete |

Rules that make this robust:

1. **The message row and the outbox row are written in one Room transaction.** If the process dies after the tap, the outbox still has the message, and WorkManager (which persists its own queue) runs the worker on the next opportunity, even after a reboot. If it dies between the commit and the enqueue, the kick at app start or the periodic worker finds the row.
2. **The outbox is FIFO per conversation and parallel across conversations.** A slow photo in one chat must not block text in another, but two texts in the same chat must not overtake each other.
3. **Retries reuse `localId` as the idempotency key**, with exponential backoff. Transient errors (timeouts, 5xx, no connectivity) retry; permanent ones mark the message `FAILED` and move on.
4. **`DELIVERED` and `READ` are derived, not stored per message.** A message is read if `receipt.readSeq >= message.seq`. One watermark update flips every older message at once.
5. **The worker is kicked by events, not timers** (local insert, app start, socket connect, direct reply), as unique work with a `CONNECTED` constraint, so WorkManager itself waits for connectivity. It is **expedited** with `RUN_AS_NON_EXPEDITED_WORK_REQUEST` as the fallback, so a message sent just before the user leaves the app still goes promptly. Appended work waits behind a request that is backing off, so app start and socket connect replace a request that is only waiting; interrupting a send is safe because the retry carries the same `localId`.

### Ordering with server sequence numbers

The server assigns the next `seq` for a conversation atomically when it accepts a message, and clients sort confirmed messages by it. Pending messages sort after all confirmed ones by local `createdAt`, so the sender's bubble stays at the bottom until the acknowledgement gives it its true place, the same place everyone else sees. A device clock orders only my own pending bubbles, never what others see; `serverTime` is for display. Edits, deletes and reactions reference the target by `localId` and carry their own cursor, so they apply idempotently and in log order.

> [!SENIOR]
> When asked "why not order by timestamp?", say: phone clocks are wrong by seconds to minutes, two devices can produce the same millisecond, and a message that waited in an outbox for an hour would land an hour in the past where nobody scrolls. A server sequence number gives a total order per conversation, makes gap detection trivial (`seq` 1881 after 1879 means 1880 is missing) and doubles as the pagination key.

### Receiving: WebSocket, FCM and catch-up

| Channel | When it works | Latency | Role in this design |
| --- | --- | --- | --- |
| OkHttp WebSocket | Process in the foreground | Tens to hundreds of ms | Primary while the user is in the app |
| FCM high priority data message | App in background, device in Doze, process not running | Usually seconds, best effort | Primary in the background; the app decrypts and notifies |
| FCM normal priority data message | Same, but delivered at Doze maintenance windows | Minutes or more | Receipts and read-elsewhere updates, with one shared `collapse_key` |
| HTTP catch-up (`GET /sync`) | Any time the process runs | One round trip per page | On app start, on every reconnect, on gap detection, on `onDeletedMessages()` |
| Polling | Any time the process runs | The interval | Fallback when the socket keeps failing behind a proxy |

The socket follows the process lifecycle, not individual screens. `ProcessLifecycleOwner` emits `ON_START` when the first activity becomes visible: connect the socket, then run HTTP catch-up from the stored cursor. On `ON_STOP` (dispatched after a short delay so rotations do not bounce it), close the socket after a few seconds of grace. Holding it longer buys nothing: the process may be frozen or killed, and a dead socket on resume produces a burst of errors.

There is no Android equivalent of "keep a socket in the background for chat". Background services are stopped shortly after the app leaves the foreground, and no foreground service type exists for "waiting for messages" (`remoteMessaging` is for handing texts from one of the user's devices to another). FCM's single shared connection, maintained by Play services for every app on the device, is the mechanism.

### Gap detection and the sync engine

Each durable event has a **cursor** that increases by one per event for this device. The `SyncEngine` applies an event only if its cursor is exactly `current + 1`:

- `cursor <= current`: a duplicate (the same event on the socket and FCM, or a replayed page). Drop it.
- `cursor == current + 1`: apply it and advance the cursor in the same transaction.
- `cursor > current + 1`: a gap. Run a single-flight HTTP catch-up from the stored cursor, which naturally includes the event that revealed the gap.

All writers (socket, FCM, catch-up) call the same singleton engine, which holds a `Mutex`. Because the FCM service runs in the app process, one `Mutex` covers every path. The cursor is saved in the same Room transaction as the events, so a crash can neither skip nor double-apply events, and the upserts are idempotent as a second line of defence.

### Delivered and read receipts as watermarks

- When the sync engine stores incoming messages, it records that the conversation needs a `deliveredSeq` update; a debounced sender (for example every 2 seconds, and on `ON_STOP`) posts it.
- When a message is visible in the chat screen and the screen is at least `RESUMED`, the ViewModel raises `readSeq` to the highest visible `seq`. It only increases (max wins locally and on the server).
- For groups the server aggregates: the sender sees "delivered to 812 of 1,000, read by 640", with per-member detail on demand in a message info screen.
- Reading on the tablet sends a normal priority FCM message to my other devices, so the phone cancels that conversation's notification and updates its badge. FCM keeps at most four different collapse keys per device, so all these updates share one key, not one per conversation. A collapsed update is not lost: the next cursor reveals a gap and the phone catches up.
- If the user turns off read receipts, the client still sends `readSeq` for its own devices; the server does not forward it to others.

### Local store, paging and the chat screen

**Why Room.** Compile-time checked queries, `Flow` and `PagingSource` that invalidate when the tables change, transactions across the message, outbox, cursor and session tables, tested migrations, and FTS4 for search through an `@Fts4` entity backed by the `message` table. SQLDelight would also work; Room's Paging integration and the team's familiarity tip it.

**The chat screen uses Paging 3 over Room with a reverse layout.** The DAO returns a `PagingSource<Int, MessageEntity>` ordered newest first (pending rows, then `seq` descending). `LazyColumn(reverseLayout = true)` draws index 0 at the bottom, so new messages appear at the bottom and older pages load as the user scrolls up, without the flipped-list tricks that break TalkBack order. Room's `PagingSource` invalidates on every write to `message`, Paging diffs the new page, and the list keeps the anchor item in place.

**Older history from the server** is a `RemoteMediator` that handles `APPEND` (older, in reverse layout): when the local pages run out and `history_range` says the range below the oldest local `seq` is not held, it calls `GET /messages?beforeSeq=` and writes the page plus the new range in one transaction. (Once chats are end-to-end encrypted, the server holds no history this device can read again, so this path serves only unencrypted history.) `REFRESH` and `PREPEND` return immediately, because new messages arrive through the sync engine, not through Paging.

**Jumping to a search result or a quoted reply** loads a non-paged window around that `seq`, possibly creating a second `history_range`; the hole between ranges is fetched when the user scrolls into it.

> [!NOTE]
> `LazyColumn` keys come from `localId`, not `seq`, because a pending message has no `seq` and must keep its identity (and its composition state) when the acknowledgement arrives. With `itemKey { it.localId }`, the bubble updates in place from clock to tick instead of being removed and re-added.

### Client data flow and state

- `ChatViewModel` exposes `messages: Flow<PagingData<MessageUi>>` built from `Pager(...).flow.map { it.map(::toUi) }.cachedIn(viewModelScope)`, and a `uiState: StateFlow<ChatUiState>` with the title, presence, typing, the composer draft and whether a send is allowed.
- The composer draft lives in `SavedStateHandle` (survives process death for the current screen) and is written to a `draft` column on the conversation when the screen stops, so drafts also survive leaving the chat.
- Sending, editing, reacting and deleting are events: the ViewModel calls the repository, which writes to Room and the outbox. The UI updates because Room changed.
- The conversation list observes `conversation` ordered by `updatedAt`, with unread counts computed from `lastSeq - readSeq` minus my own messages.
- An `ActiveConversationTracker` singleton holds the conversation currently on screen (set in `ON_RESUME`, cleared in `ON_PAUSE`), so the notifier does not notify for the chat the user is looking at.

### Concurrency model

| Component | Where it runs | Why |
| --- | --- | --- |
| Composables, `ChatViewModel` | `Dispatchers.Main`, `viewModelScope` | UI state; cancelled with the screen |
| `SyncEngine` | Singleton guarded by a `Mutex`; called from the socket loop, FCM and catch-up | One writer for the cursor; single-flight catch-up |
| `OutboxWorker` | WorkManager `CoroutineWorker`; sequential per conversation, a `Semaphore(4)` across conversations | Order within a chat, throughput across chats, survives process death |
| `RealtimeConnection` | One `Job` in the injected application scope | Lives as long as the process is in the foreground, not as long as one screen |
| `CryptoSession` | Called inside Room write transactions | Ratchet state must advance once per message, atomically with storing the plaintext |
| Room | One writer connection, several readers in WAL mode | Reads never block the UI; writes are serialised by SQLite |
| Batch decrypt, thumbnails, transcode | `Dispatchers.Default` | CPU work off the main thread |

Two traps to call out. **`Mutex` is not reentrant**, so code holding the lock calls a private `catchUpLocked()`, never the public `catchUp()`, or it suspends forever on itself. And **the ratchet must advance in the same Room transaction that stores the plaintext**; otherwise a crash between the two leaves a message that can never be decrypted again.

### Background work under Android limits

This is where an Android answer earns its marks. Walk through what runs when the app is not on screen:

1. **Incoming message, app in background or killed.** The server sends an FCM **high priority data message**. FCM wakes the device from Doze, starts the process if needed (unless the user force-stopped the app), and calls `onMessageReceived` on a background thread. The handler parses the payload, hands the event to the sync engine (decrypt and store in one transaction), and posts a `MessagingStyle` notification before it returns. This fits in the short window for one message.
2. **Payload too large or out of order.** If the ciphertext was not inline, or the cursor reveals a gap that a catch-up cannot fill within a few seconds, the handler posts a fallback notification ("New message from Sam" from the conversation table) and enqueues an **expedited** `CatchUpWorker`. When the worker finishes it updates the notification with the real text.
3. **`onDeletedMessages()`**: more than 100 messages were pending, or they expired. Enqueue the same expedited catch-up.
4. **Outgoing messages.** The outbox worker is unique work with a network constraint, expedited when the user just sent something. Expedited jobs largely ignore Doze; a request that fell back to regular work, or is retrying, waits for a maintenance window if the device dozes.
5. **Receipts and read-elsewhere updates** arrive as normal priority FCM messages. They do not need to wake the device; Doze delivers them at the next maintenance window.
6. **Large media uploads.** On API 34 and above, a **user-initiated data transfer job** (`JobInfo.Builder.setUserInitiated(true)` with `RUN_USER_INITIATED_JOBS`) shows a progress notification and is not subject to the `dataSync` foreground service budget. Below 34, a long-running worker calls `setForeground` with a `dataSync` foreground service. Both use chunked, resumable uploads.
7. **Periodic safety net.** A `PeriodicWorkRequest` (for example every 6 hours) runs catch-up and retries stuck outbox rows; it shortens the next cold start, nothing more.

> [!WARNING]
> High priority must lead to a visible notification. FCM tracks this per app instance and deprioritises high priority messages that do not produce one. So messages in **muted** conversations go as normal priority (or not at all, with the app syncing on start), and receipts never go as high priority. `RemoteMessage.getOriginalPriority()` versus `getPriority()` tells you in the client whether a message was deprioritised; log the difference.

What the app cannot do, and how the design copes:

- **Force-stopped apps receive no FCM messages** until the user opens them. Some OEM battery managers behave similarly after a swipe from recents. The app syncs on start, and support documentation tells affected users how to exempt the app.
- **Before the first unlock after a reboot**, credential-encrypted storage (where Room and the keys live by default) is unavailable. A non direct-boot-aware app is not started then, and FCM holds the messages until the user unlocks. That is acceptable for chat; showing "You may have new messages" before unlock would need direct boot support and a device-encrypted store, which is rarely worth it.

### Notifications: MessagingStyle, conversations and direct reply

Android has a first-class model for messaging notifications. Use all of it:

- **Channels**: `messages` (high importance), `groups` (default importance), `media-transfers` (low importance for progress), each with a user-visible name. Muting a conversation is in-app state, not a channel, because channels cannot be created per conversation without cluttering settings; Android's conversation settings let the user mark a conversation as priority, which needs the shortcut below.
- **`NotificationCompat.MessagingStyle`** with a `Person` for me and for each sender, the last few unread messages, `setGroupConversation(true)` for groups and the group title. Re-post the full style each time a message arrives so the history grows in one notification per conversation.
- **Conversation shortcuts**: publish a long-lived dynamic shortcut per active conversation (`ShortcutManagerCompat.pushDynamicShortcut`) and set `setShortcutId` and `setLocusId` on the notification. That puts the notification in the system's conversation section, allows the user to make it a priority conversation, and enables **bubbles**.
- **Direct reply**: an action with a `RemoteInput`. Its `PendingIntent` must be **mutable** (`FLAG_MUTABLE`) so the system can add the typed text, and because it is mutable it must be **explicit** (a component set), or it is rejected on recent API levels. The receiver writes the reply to Room and the outbox, kicks expedited work, and re-posts the notification with the reply appended; if you do not update the notification, it keeps showing a spinner.
- **Mark as read** action: raises the read watermark locally and enqueues the receipt send.
- **Cancel when read elsewhere**: the normal priority read-update message cancels the notification by conversation ID.
- **Permission**: `POST_NOTIFICATIONS` on API 33+, asked after the first conversation, not on first launch; when denied, the app still syncs and shows in-app badges. Calls (out of scope) would add `CallStyle`, the `phoneCall` service type and Telecom; full-screen intents are restricted from Android 14 to calling and alarm apps.

### Media messages

```mermaid
flowchart LR
  PICK["Photo picker selection"] --> PREP["Transcode with Media3 Transformer, strip EXIF"]
  PREP --> THUMB["Thumbnail and blurhash"]
  THUMB --> ENC["Encrypt file with random key"]
  ENC --> UP["Upload job to presigned URL"]
  UP --> MSG["Outbox sends message: mediaId, key, digest, thumbnail"]
  MSG --> RECV["Recipient shows thumbnail"]
  RECV --> DL["Download on tap or by network policy"]
  DL --> DEC["Verify digest and decrypt to file"]
```

1. **Pick** with the photo picker (`PickVisualMedia`): no storage permission, back-ported through Play services. Read the content URI as a stream; never decode a 50 MP photo into a `Bitmap` to resize it.
2. **Prepare** off the main thread: resize photos to a maximum edge (for example 2048 px) and re-encode, which drops EXIF location; transcode videos with **Media3 Transformer**. A thumbnail of a few KB and a blurhash go inside the message.
3. **Encrypt** the file with a fresh AES-GCM key and compute a digest; key and digest travel inside the encrypted message, so storage only sees ciphertext.
4. **Upload** with a user-initiated data transfer job (API 34+) or a long-running worker, in resumable chunks to a presigned URL.
5. **Send** only after the upload: the outbox row carries `waitsForMediaId`, the worker skips that conversation until the upload job kicks it, and the bubble shows progress from the `media` table. A permanently failed upload marks the message `FAILED` and removes the row, so the chat is not blocked. Holding later text behind a long upload is a product choice; many apps let the text go first.
6. **Download** on tap or by policy (photos on any network, videos on unmetered only, nothing large under Data Saver), verify the digest, decrypt to app-specific storage.

### End-to-end encryption on Android

- **Protocol**: identity keys, signed and one-time prekeys, an X3DH-style session setup (PQXDH in Signal's current protocol), the Double Ratchet per message, and sender keys for groups. Use an audited library such as libsignal rather than writing protocol code.
- **Where keys live**: the protocol needs raw key material in memory, so the identity key, session state and database secret are stored encrypted, wrapped by an **AES key in the Android Keystore** (hardware-backed where available, StrongBox when present). The Keystore key never leaves secure hardware; the app asks it to unwrap.
- **Locked phone**: the FCM handler runs while the screen is locked. A Keystore key created with `setUnlockedDeviceRequired(true)` or `setUserAuthenticationRequired(true)` cannot be used then, and every notification would fall back to "New message". The wrapping key used for background decryption has neither flag; app-lock features protect the UI separately with `BiometricPrompt`.
- **Database at rest**: credential-encrypted storage already protects files after the first unlock. If the threat model includes rooted devices, SQLCipher through Room's open-helper factory encrypts the whole database, at a performance cost worth measuring.
- **Backups**: exclude the database, key blobs and media from Auto Backup and device-to-device transfer with `dataExtractionRules`. Keystore keys never migrate, so a restored encrypted database would be undecryptable on the new phone and crash the app on start.
- **System consequences**: search runs locally over decrypted text (FTS4), link previews are generated on the sender's device, notification text is produced on the device, and losing the phone loses history unless you design an encrypted backup with a user-held key.

### Typing, presence and multi-device

- **Typing** is ephemeral: socket only, never stored or pushed, throttled to one "typing" frame every 3 seconds, "stopped" after 5 seconds idle, expired by receivers after about 6 seconds. Above a group size threshold it is off.
- **Presence** is subscribed only for conversations on screen, sent as changes, coarse for "last seen", and behind a kill switch: it is the most expensive feature per byte of value.
- **Multi-device**: every device has its own event log and cursor; each durable event goes to every device of every participant. My messages from the tablet arrive on the phone as normal events with me as sender; the sending device matches the echo by `localId`. A new device registers keys and receives events from then on; history needs an encrypted backup or a device-to-device transfer.

### Failure modes and edge cases

| Scenario | What happens |
| --- | --- |
| Send times out but the server stored it | Retry with the same `localId`; the server returns the original `seq`; no duplicate |
| Process killed after tap, before send | The outbox row is persisted and so is the WorkManager request; the worker runs on the next opportunity, even after reboot |
| Socket drops silently (NAT timeout) | OkHttp `pingInterval` fails the socket when a pong is missing; reconnect with jittered backoff, then HTTP catch-up |
| Same event on socket and FCM | Same cursor; the second copy is dropped by the sync engine |
| Event with a cursor gap | Single-flight HTTP catch-up from the stored cursor |
| More than 100 pending FCM messages | `onDeletedMessages()` enqueues expedited catch-up |
| High priority message deprioritised | Delivered at the next maintenance window; logged from `getOriginalPriority()`; server reviews which pushes lack a notification |
| Decryption fails (missing session) | Store a placeholder "Waiting for this message", request a session reset and a re-send from the sender's device |
| Room migration fails on update | Never `fallbackToDestructiveMigration` for chat; migrations are tested with `MigrationTestHelper` against every shipped schema |
| Membership changed while a message was in the outbox | Server rejects with a membership code; the worker re-encrypts for the new member list and resends with the same `localId` |
| Notification permission denied | No notifications; unread badges and sync on start still work; a gentle in-app prompt explains what is missing |

### Performance

- **Startup**: the conversation list renders from Room before the socket connects; no network before the first frame; Baseline Profiles cover cold start and opening a chat.
- **Chat screen**: pages of about 50, stable keys from `localId`, `contentType` per bubble kind, immutable `MessageUi` models so bubbles skip, images requested at bubble size.
- **Large catch-up**: decode on `Dispatchers.Default`, one transaction per page so Paging invalidates once per page rather than once per row.

### Security and privacy

Beyond the encryption section: the reply and mark-read receivers are not exported and their `PendingIntent`s are explicit; logs never contain message text or keys; `FLAG_SECURE` is a user setting; the network security config forbids cleartext, and targeting API 37 adds Certificate Transparency checks by default; Play Integrity on registration slows automated account creation.

### Testing

- **Sync engine and outbox**: `runTest` with fake APIs that duplicate, reorder, drop, time out after committing and reject; assert the final Room state, one message per `localId` and per-conversation order. `TestListenableWorkerBuilder` runs the worker directly.
- **Crypto and migrations**: protocol test vectors and two in-memory devices; `MigrationTestHelper` from every exported schema.
- **Notifications**: instrumented tests that feed a `RemoteMessage` to the service and assert active notifications; manual runs with the phone locked and forced into Doze (`adb shell dumpsys deviceidle force-idle`).
- **UI**: Compose UI tests for send, retry and reply; screenshot tests of bubbles in every state, at 200% font scale, dark theme and right-to-left.

### Observability

| Metric | Why |
| --- | --- |
| Send latency (tap to `SENT`) and outbox age p95 | The core promise |
| Delivery latency (server accept to recipient ack) | Measured with server timestamps |
| Socket connect success, reconnects per session hour | Realtime health |
| Gap rate and catch-up pages per start | Detects fan-out problems |
| FCM: received to notification shown, deprioritised count, `onDeletedMessages` count | Background experience |
| Decryption failures per 10,000 messages | Crypto and session health |
| ANR rate and `ApplicationExitInfo` reasons | Work on the main thread, memory kills |
| Database and media cache size distribution | Storage growth |

All segmented by app version, API level, manufacturer and network type, because OEM battery managers show up as a manufacturer-shaped spike in delivery latency.

### Rollout and feature flags

Flags with compiled-in defaults for reactions, edits, presence, typing and the media pipeline. New event kinds go only to clients that declare the capability, older clients get a fallback text event. The encryption rollout is a migration (new 1:1 chats, then groups) that ends with a minimum version enforced through in-app updates. Staged rollout halts on send latency, decryption failures, crash or ANR regressions.

### Trade-offs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Local store | Room | SQLDelight, Realm | Paging and Flow integration, transactions, FTS4, tested migrations |
| Order | Server `seq` per conversation | Timestamps, vector clocks | Total order, gap detection and pagination in one number |
| Receipts | Watermarks | Per-message receipts | One update per reading session instead of messages times members |
| Foreground delivery | OkHttp WebSocket | Long polling, SSE | Bidirectional (typing, receipts) with low overhead; polling kept as fallback |
| Background delivery | FCM high priority data message | A foreground service holding a socket | No valid FGS type, battery cost, Play policy; FCM shares one connection for all apps |
| Notification content | Built on the device from data messages | FCM notification messages | Decryption, `MessagingStyle` history, grouping and suppression need app code |
| Media upload | User-initiated job, then send message | Inline upload in the send call | Survives leaving the app, resumable, no 6-hour `dataSync` budget |

### What a senior answer adds

- Ties every promise ("instant", "never lost", "exactly once", "same order") to a mechanism and says what breaks without it.
- Knows FCM's real behaviour (4 KB, 100 pending, deprioritisation, force stop, OEM variance) and makes push an accelerator, not a dependency.
- Treats notifications as a product surface and calls out the Keystore flags and backup rules that silently break background decryption.

## Code examples

The code shows what interviewers most often ask you to sketch: the schema, the send transaction and outbox, event application with gap detection, the socket, and the FCM handler with its notification. Imports are left out to keep the listings short; they use Room 2.8 (`androidx.room`), WorkManager, Hilt, kotlinx.coroutines, OkHttp 5 and `androidx.core` notification APIs. Types such as `ChatDatabase`, `CryptoSession` and `MessagesApi` stand for your own code.

### Room entities and DAOs

```kotlin
enum class MessageState { SENDING, SENT, FAILED } // DELIVERED and READ are derived from watermarks

@Entity(
    tableName = "message",
    indices = [
        Index(value = ["conversationId", "seq"], unique = true), // NULL seq rows do not collide
        Index(value = ["conversationId", "createdAt"]),
    ],
)
data class MessageEntity(
    @PrimaryKey val localId: String,   // UUID v7 created at tap time
    val conversationId: String,
    val seq: Long?,                    // null until the server acknowledges
    val senderId: String,
    val kind: String,                  // "text", "image", "video"
    val body: String?,
    val mediaId: String?,
    val state: MessageState,
    val createdAt: Long,               // device time, only to order my pending rows
    val serverTime: Long?,
)

@Entity(tableName = "outbox", indices = [Index("conversationId")])
data class OutboxEntity(
    @PrimaryKey val localId: String,
    val conversationId: String,
    val waitsForMediaId: String?,      // non-null until the upload finishes
    val attempts: Int = 0,
    val createdAt: Long,
)

@Entity(tableName = "sync_state")
data class SyncStateEntity(@PrimaryKey val id: Int = 0, val cursor: Long)

@Dao
interface MessageDao {
    // Newest first for LazyColumn(reverseLayout = true): pending rows, then seq descending.
    @Query(
        """SELECT * FROM message WHERE conversationId = :conversationId
           ORDER BY (seq IS NULL) DESC, seq DESC, createdAt DESC"""
    )
    fun pagingSource(conversationId: String): PagingSource<Int, MessageEntity>

    @Query("SELECT * FROM message WHERE localId = :localId")
    suspend fun byLocalId(localId: String): MessageEntity?

    @Insert(onConflict = OnConflictStrategy.IGNORE) // a replayed event is a no-op
    suspend fun insertIgnore(message: MessageEntity): Long

    @Query("UPDATE message SET seq = :seq, serverTime = :serverTime, state = 'SENT' WHERE localId = :localId")
    suspend fun markSent(localId: String, seq: Long, serverTime: Long)

    @Query("UPDATE message SET state = 'FAILED' WHERE localId = :localId")
    suspend fun markFailed(localId: String)
}

@Dao
interface OutboxDao {
    @Insert suspend fun insert(row: OutboxEntity)

    @Query("SELECT DISTINCT conversationId FROM outbox")
    suspend fun conversationsWithPending(): List<String>

    // Insertion order: createdAt would reorder the queue if the clock moved back.
    @Query("SELECT * FROM outbox WHERE conversationId = :id ORDER BY rowid LIMIT 1")
    suspend fun head(id: String): OutboxEntity?

    @Query("DELETE FROM outbox WHERE localId = :localId")
    suspend fun delete(localId: String)
}
```

### Send: one transaction, then a unique expedited worker

```kotlin
class SendMessage @Inject constructor(
    private val db: ChatDatabase,
    private val ids: IdGenerator,
    private val clock: Clock,
    private val workManager: WorkManager,
) {
    suspend operator fun invoke(conversationId: String, me: String, text: String) {
        val localId = ids.uuidV7()
        val now = clock.nowMillis()
        db.withTransaction {
            db.messages().insertIgnore(
                MessageEntity(localId, conversationId, seq = null, senderId = me, kind = "text",
                    body = text, mediaId = null, state = MessageState.SENDING,
                    createdAt = now, serverTime = null)
            )
            db.outbox().insert(OutboxEntity(localId, conversationId, waitsForMediaId = null, createdAt = now))
            db.conversations().touch(conversationId, updatedAt = now, preview = text)
        }
        // Outside the transaction: scheduling is not part of the atomic write.
        val request = OneTimeWorkRequestBuilder<OutboxWorker>()
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.SECONDS) // later sends wait behind it
            .build()
        workManager.enqueueUniqueWork("outbox", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }
}

@HiltWorker
class OutboxWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val db: ChatDatabase,
    private val api: MessagesApi,
    private val crypto: CryptoSession,
) : CoroutineWorker(context, params) {

    private val parallelChats = Semaphore(4)

    // Expedited work on API 30 and below runs as a foreground service and needs this.
    override suspend fun getForegroundInfo(): ForegroundInfo = sendingForegroundInfo(applicationContext)

    override suspend fun doWork(): Result = coroutineScope {
        val outcomes = db.outbox().conversationsWithPending().map { conversationId ->
            async { parallelChats.withPermit { drain(conversationId) } }
        }.awaitAll()
        if (Drain.RETRY in outcomes) Result.retry() else Result.success()
    }

    /** FIFO within one conversation: stop at the first row that cannot go yet. */
    private suspend fun drain(conversationId: String): Drain {
        while (true) {
            val head = db.outbox().head(conversationId) ?: return Drain.DONE
            if (head.waitsForMediaId != null) return Drain.WAITING // upload job kicks us later
            val message = db.messages().byLocalId(head.localId)
            if (message == null) { // deleted before any attempt; a later delete queues its own row
                db.outbox().delete(head.localId)
                continue
            }
            // Per recipient device. Saves the advanced ratchet before it returns. A retry encrypts
            // again, so the server must de-duplicate on localId, not on a hash of the body.
            val envelope = crypto.encryptForConversation(message)
            when (val result = api.send(conversationId, envelope, idempotencyKey = head.localId)) {
                is SendResult.Accepted -> db.withTransaction {
                    db.messages().markSent(head.localId, result.seq, result.serverTime)
                    db.outbox().delete(head.localId)
                }
                is SendResult.Rejected -> db.withTransaction {
                    db.messages().markFailed(head.localId) // permanent: user can retry or delete
                    db.outbox().delete(head.localId)
                }
                // IOException, 5xx, or a stale member list (the retry encrypts for the new one).
                SendResult.Transient -> return Drain.RETRY
            }
        }
    }

    private enum class Drain { DONE, WAITING, RETRY }
}
```

> [!NOTE]
> `withTransaction` makes the message, outbox and conversation writes atomic, and every Room `PagingSource` and `Flow` over those tables invalidates once at commit. Scheduling the worker happens after the commit, so the worker can never start before the row it must send exists.

### Sync engine: one writer, duplicates dropped, gaps filled

```kotlin
data class DeviceEvent(val cursor: Long, val kind: String, val conversationId: String, val payload: ByteArray)

@Singleton
class SyncEngine @Inject constructor(
    private val db: ChatDatabase,
    private val api: SyncApi,
    private val crypto: CryptoSession,
    private val applier: EventApplier, // upserts messages, receipts, edits idempotently
) {
    private val mutex = Mutex()

    /** Called by the socket loop and by the FCM service. Returns true if the event is now stored. */
    suspend fun onEvent(event: DeviceEvent): Boolean = mutex.withLock {
        val current = db.syncState().cursor()
        when {
            event.cursor <= current -> true                     // duplicate: already applied
            event.cursor == current + 1 -> { applyEvents(listOf(event)); true }
            else -> { catchUpLocked(); db.syncState().cursor() >= event.cursor } // gap
        }
    }

    suspend fun catchUp() = mutex.withLock { catchUpLocked() }

    // Assumes the mutex is held. Mutex is not reentrant, so onEvent must never call catchUp().
    private suspend fun catchUpLocked() {
        var cursor = db.syncState().cursor()
        do {
            val page = api.sync(cursor = cursor, limit = 500)
            if (page.events.isNotEmpty()) applyEvents(page.events)
            cursor = page.nextCursor
        } while (page.hasMore)
    }

    private suspend fun applyEvents(events: List<DeviceEvent>) {
        db.withTransaction {
            for (event in events) {
                // Decrypt inside the transaction: the ratchet advance and the stored
                // plaintext commit together or not at all. A missing session returns a
                // placeholder instead of throwing, or one bad event would block the cursor for ever.
                val plain = crypto.decrypt(event)
                applier.apply(event, plain)
            }
            db.syncState().setCursor(events.last().cursor)
        }
    }
}
```

### Realtime connection over OkHttp with backoff and catch-up

```kotlin
private sealed interface Signal {
    data object Open : Signal
    data class Text(val text: String) : Signal
}

@Singleton
class OkHttpRealtimeConnection @Inject constructor(
    baseClient: OkHttpClient,
    private val tokens: TokenStore,
    private val sync: SyncEngine,
    private val decoder: FrameDecoder,
    @ApplicationScope private val scope: CoroutineScope,
) : RealtimeConnection {

    // Same pool and dispatcher as the REST client; pings detect dead connections.
    private val client = baseClient.newBuilder().pingInterval(20, TimeUnit.SECONDS).build()
    private var job: Job? = null

    override fun connect() {
        if (job?.isActive == true) return
        job = scope.launch {
            var attempt = 0
            while (currentCoroutineContext().isActive) {
                val wasOpen = runSession()
                attempt = if (wasOpen) 0 else attempt + 1
                delay(fullJitterBackoffMillis(attempt))
            }
        }
    }

    override fun disconnect() {
        job?.cancel()
        job = null
    }

    private suspend fun runSession(): Boolean {
        var opened = false
        try {
            frames().collect { signal ->
                when (signal) {
                    Signal.Open -> { sync.catchUp(); opened = true } // fill what we missed
                    is Signal.Text -> decoder.decode(signal.text)?.let { sync.onEvent(it) }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Network failure or server close: fall through to backoff and reconnect.
        }
        return opened
    }

    private fun frames(): Flow<Signal> = callbackFlow {
        val request = Request.Builder()
            .url("wss://rt.example.com/v1")
            .header("Authorization", "Bearer ${tokens.accessToken()}")
            .build()
        val socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: okhttp3.Response) { trySend(Signal.Open) }
            override fun onMessage(webSocket: WebSocket, text: String) { trySend(Signal.Text(text)) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                close()
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: okhttp3.Response?) { close(t) }
        })
        awaitClose { socket.cancel() }
    }.buffer(Channel.UNLIMITED) // never drop a frame while catch-up is running

    private fun fullJitterBackoffMillis(attempt: Int): Long {
        val cap = 30_000L
        val exp = (1_000L shl attempt.coerceAtMost(5)).coerceAtMost(cap)
        return Random.nextLong(0, exp + 1) // full jitter spreads reconnect storms
    }
}
```

### FCM service and a MessagingStyle notification with direct reply

```kotlin
@AndroidEntryPoint
class ChatMessagingService : FirebaseMessagingService() {
    @Inject lateinit var sync: SyncEngine
    @Inject lateinit var notifier: ChatNotifier
    @Inject lateinit var work: ChatWorkScheduler

    override fun onNewToken(token: String) = work.enqueueTokenUpload(token)

    // Called on a background thread owned by the FCM SDK, with a short time budget.
    override fun onMessageReceived(message: RemoteMessage) {
        if (message.priority != message.originalPriority) work.logDeprioritised()
        val event = PushEvent.parse(message.data) ?: return
        val stored = runBlocking {
            try {
                withTimeoutOrNull(5.seconds) { event.inlineEvent?.let { sync.onEvent(it) } } ?: false
            } catch (e: Exception) {
                false // filling a gap failed (offline, 5xx): the worker below retries it
            }
        }
        if (stored) {
            runBlocking { notifier.showConversation(event.conversationId) }
        } else {
            // "New message", replaced after catch-up. Not for receipts and read updates.
            if (event.isMessage) notifier.showFallback(event.conversationId)
            work.enqueueExpeditedCatchUp()
        }
    }

    override fun onDeletedMessages() = work.enqueueExpeditedCatchUp()
}

class ChatNotifier @Inject constructor(
    @ApplicationContext private val context: Context,
    private val snapshots: NotificationSnapshotDao,
    private val active: ActiveConversationTracker,
) {
    suspend fun showConversation(conversationId: String) {
        if (active.current == conversationId) return // the user is looking at it
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        val snap = snapshots.forConversation(conversationId, limit = 6) ?: return
        if (snap.unread.isEmpty()) { // read here or on another device
            manager.cancel(conversationId, ID_CONVERSATION)
            return
        }
        if (snap.muted) return

        val me = Person.Builder().setKey(snap.selfId).setName(context.getString(R.string.you)).build()
        val style = NotificationCompat.MessagingStyle(me)
            .setGroupConversation(snap.isGroup)
            .setConversationTitle(if (snap.isGroup) snap.title else null)
        snap.unread.forEach { m ->
            val sender = Person.Builder().setKey(m.senderId).setName(m.senderName).build()
            style.addMessage(m.text, m.serverTime, sender)
        }

        // Mutable so the system can attach the typed text; explicit because it is mutable.
        val replyIntent = PendingIntent.getBroadcast(
            context,
            0,
            Intent(context, ReplyReceiver::class.java)
                .setAction("reply/$conversationId") // extras alone would not make it a separate PendingIntent
                .putExtra(EXTRA_CONVERSATION_ID, conversationId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
        )
        val reply = NotificationCompat.Action.Builder(R.drawable.ic_reply, context.getString(R.string.reply), replyIntent)
            .addRemoteInput(RemoteInput.Builder(KEY_REPLY_TEXT).setLabel(context.getString(R.string.message)).build())
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .build()

        val notification = NotificationCompat.Builder(context, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_message)
            .setStyle(style)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setShortcutId(conversationId)            // links to the long-lived conversation shortcut
            .setLocusId(LocusIdCompat(conversationId))
            .setContentIntent(openConversationIntent(context, conversationId))
            .addAction(reply)
            .addAction(markReadAction(context, conversationId))
            .setAutoCancel(true)
            .build()
        // areNotificationsEnabled() covers a denied POST_NOTIFICATIONS on API 33+;
        // lint still wants an explicit check or suppression here.
        manager.notify(conversationId, ID_CONVERSATION, notification)
    }

    // showFallback, cancel, openConversationIntent and markReadAction omitted for brevity.
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"A foreground service keeps the WebSocket open so messages arrive instantly in the background."** There is no foreground service type for waiting on messages, the user sees a permanent notification, battery suffers and Play policy rejects it. Background delivery is an FCM high priority data message; the socket is a foreground optimisation, and HTTP catch-up runs on every start.

> [!TRAP]
> **Sending notification messages from the server for chat.** When the app is in the background, FCM displays notification messages itself and `onMessageReceived` is not called, so the client cannot decrypt, group with `MessagingStyle`, suppress muted chats or de-duplicate. Chat uses data messages and builds notifications on the device.

> [!TRAP]
> **Generating a new ID on retry.** If the idempotency key is created per HTTP attempt, a timeout after the server committed produces a duplicate. The `localId` is created at tap time, stored in the outbox row and reused on every attempt, including after process death.

> [!WARNING]
> **Keystore keys that require an unlocked device or user authentication, used from `onMessageReceived`.** Decryption fails whenever the screen is locked, which is exactly when notifications matter, and every notification degrades to "New message". Test with the phone locked and in Doze.

> [!WARNING]
> **A direct-reply `PendingIntent` that is immutable, or mutable and implicit.** Immutable: the reply text never arrives. Mutable and implicit: rejected on recent API levels for security. Use `FLAG_MUTABLE` with an explicit component, and re-post the notification after handling the reply.

## Interview questions

### Q1. Why generate message IDs on the device instead of waiting for the server?

Because the message must exist before the server knows about it. The bubble appears immediately, the message must survive process death in the outbox, and every retry must be recognisable as the same message. A UUID v7 created at tap time is the Room primary key, the idempotency key on every send attempt and the identifier other devices use to de-duplicate echoes. It is also the `LazyColumn` key, so the bubble keeps its identity when the acknowledgement arrives. The server still assigns its own sequence number for ordering.

### Q2. How do you guarantee that everyone sees messages in the same order?

The server is the only authority. When it accepts a message it assigns the next sequence number for that conversation atomically, and every client sorts confirmed messages by it. My unconfirmed messages sort after all confirmed ones by local creation time, which is why they stay at the bottom while sending. When the acknowledgement arrives, the message takes its true place, the same place everyone else sees. Device clocks never decide the shared order.

### Q3. Walk me through sending a message on the underground with no signal.

The tap writes the message row with state `SENDING` and an outbox row in one Room transaction; the Paging source invalidates and the bubble appears with a clock. The repository enqueues unique expedited work with a `CONNECTED` constraint, so WorkManager holds it until there is a network. If the user locks the phone, the request still waits for the network; an expedited job largely ignores Doze, while one that fell back to regular work waits for a maintenance window. When it runs, the worker encrypts, sends with `localId` as the idempotency key, writes `seq` and `SENT`, and deletes the outbox row. If the process was killed in the tunnel, both the row and the work request were persisted, so it still goes.

### Q4. When do you use the WebSocket, FCM and polling?

The WebSocket is for the foreground: lowest latency, bidirectional for typing and receipts, connected on `ProcessLifecycleOwner` start and closed a few seconds after stop. FCM high priority data messages are for messages that should notify the user while the app is in the background, normal priority ones for receipts and read-elsewhere updates. HTTP catch-up runs on start, after every reconnect and on gaps, because neither the socket nor FCM guarantees completeness. Polling is only a fallback when the socket keeps failing, for example behind a hostile proxy.

### Q5. How does the client know it missed something, and how does it recover?

Every durable event for a device has a cursor that increases by one. The sync engine applies an event only if its cursor is exactly one more than the stored one; lower or equal is a duplicate and is dropped; higher is a gap and triggers a single-flight HTTP catch-up from the stored cursor. The events and the new cursor commit in one Room transaction, so a crash can neither skip nor double-apply. FCM's `onDeletedMessages()` and a push without inline ciphertext trigger the same catch-up as expedited work.

### Q6. What happens in the FCM handler, and what must not happen there?

It runs on a background thread with a short budget. It parses the data payload, passes an inline event to the sync engine (decrypt and store in one transaction), and posts a `MessagingStyle` notification from Room. It gives a small gap a few seconds to fill, but it does not run a catch-up of hundreds of events, download media or hold wake locks; those go to an expedited worker, and the notification is updated when it finishes. It also checks whether the user is looking at that conversation, whether it is muted, and whether the message was deprioritised, which it logs.

> [!SENIOR]
> Add the server-side contract that keeps this healthy: high priority only for messages that will produce a visible notification, normal priority for everything else, no pushes for muted chats, one shared `collapse_key` for read updates (FCM keeps only four keys per device), a TTL that matches how long a notification is still useful, and dropping tokens FCM reports as unregistered.

### Q7. How do you build notifications that feel native on Android?

One `MessagingStyle` notification per conversation with a `Person` per sender and the recent unread history, re-posted as messages arrive. A long-lived conversation shortcut referenced by `setShortcutId` and a `LocusId` puts it in the conversation section, allows priority conversations and enables bubbles. Direct reply is a `RemoteInput` on a mutable, explicit `PendingIntent`; the receiver writes to the outbox, kicks expedited work and re-posts the notification. Mark as read raises the watermark, and reading on another device cancels the notification through a normal priority message.

### Q8. What local store would you use and how do you paginate history?

Room, with Paging 3. The DAO returns a `PagingSource` ordered newest first, and `LazyColumn(reverseLayout = true)` shows it with new messages at the bottom and older pages loading upward, keyed by `localId`. A `RemoteMediator` handles only the older direction: when local pages run out and the `history_range` table says that range is not held, it fetches `beforeSeq` and writes the page and the range in one transaction. New messages never come through Paging; they come through the sync engine and invalidate the source. Jumping to a search result uses a separate window query.

### Q9. Where do encryption keys live, and what breaks if you get it wrong?

Identity keys and session state are stored encrypted, wrapped by a hardware-backed AES key in the Android Keystore. Three things break when this is wrong. A wrapping key that requires an unlocked device or authentication cannot be used by the FCM handler on a locked phone, so notifications degrade to "New message". Backups that include the encrypted database restore data the new phone cannot decrypt, because Keystore keys never migrate. And a ratchet advanced outside the transaction that stores the plaintext loses the message on a crash.

### Q10. How do you send a 500 MB video reliably?

Pick it through the photo picker, transcode it off the main thread with Media3 Transformer to a sensible bitrate, generate a thumbnail and blurhash, and encrypt the file to disk with a random key. On API 34 and above, upload with a user-initiated data transfer job, which shows progress, survives the user leaving the app and is not limited by the `dataSync` budget; below 34, a long-running worker with a `dataSync` foreground service. Upload in resumable chunks to a presigned URL. The message is an outbox row waiting on the media ID, sent with the key and digest once the upload completes.

### Q11. How do delivered and read receipts work without flooding the network?

As watermarks: each member has a delivered and a read sequence per conversation, and a message is read for that member when the watermark is at least its sequence. The client raises its read watermark to the highest visible message while the screen is resumed, debounced, and the server keeps the maximum. One number covers every older message. For large groups the server sends the sender aggregated counts, with per-member detail on demand.

### Q12. What does force stop, Doze or an aggressive OEM do to your design?

Doze delays normal priority messages and deferred work to maintenance windows; high priority messages still arrive and wake the app briefly. A force-stopped app receives no FCM messages until the user opens it, and some OEM battery managers behave similarly or kill background processes. The design copes because push is an accelerator: the outbox is persisted, catch-up on start is complete, and metrics segmented by manufacturer show where delivery is degraded so support can guide users.

### Q13. How does multi-device sync work?

Each device has its own event log and cursor on the server, and every durable event is appended to the logs of all devices of all participants, my own other devices included. With encryption, the sender encrypts to each device. My messages from the tablet arrive on the phone as normal events with me as sender, and read watermarks arrive as receipt events, so reading on one device clears the notification and badge on the other. A new device registers keys and receives events from then on.

### Q14. What would you measure to know the chat works in production?

Send latency from tap to `SENT` and outbox age at p95; delivery latency from server accept to recipient acknowledgement; socket connect success and reconnects per session hour; gap rate and catch-up pages per start; FCM received-to-notification latency, deprioritised messages and `onDeletedMessages` count; decryption failures per 10,000 messages; ANR rate and exit reasons; and database and media sizes. All segmented by app version, API level, manufacturer and network type, with alerts during staged rollouts.

## Problem solving

### Problem 1: Mark messages as read from what is actually on screen

The chat screen uses `LazyColumn(reverseLayout = true)` over `LazyPagingItems<MessageUi>`. Raise the read watermark to the newest visible confirmed message, only while the screen is resumed, at most once per second, never lowering it.

#### Solution

With `reverseLayout = true`, index 0 is the newest message at the bottom, so the newest visible message is at `firstVisibleItemIndex`. Pending messages have no `seq`, so scan the visible items for the highest `seq`.

```kotlin
@Composable
fun ReadTracker(
    listState: LazyListState,
    items: LazyPagingItems<MessageUi>,
    onVisibleUpTo: (Long) -> Unit,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(listState, items, lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            // Items are read inside snapshotFlow, so a newly loaded page also triggers it.
            snapshotFlow {
                val loaded = items.itemSnapshotList
                listState.layoutInfo.visibleItemsInfo.mapNotNull { loaded.getOrNull(it.index)?.seq }.maxOrNull()
            }
                .filterNotNull()
                .distinctUntilChanged()
                .collect(onVisibleUpTo)
        }
    }
}

// In ChatViewModel: limit the rate and keep it monotonic.
private val visibleSeq = MutableStateFlow(0L)

fun onVisibleUpTo(seq: Long) = visibleSeq.update { maxOf(it, seq) }

init {
    viewModelScope.launch {
        visibleSeq.filter { it > 0 }.collect { seq ->
            repository.markReadUpTo(conversationId, seq)
            delay(1_000)                           // at most one write per second; StateFlow keeps the latest
        }
    }
}
```

`itemSnapshotList` reads loaded items without triggering a page load. The first value is written at once, so opening a chat and leaving straight away still marks it read (with `sample` that write would be lost). `repeatOnLifecycle(RESUMED)` stops counting while another activity, such as a permission dialog, is on top; a dialog of your own does not pause the activity. The repository runs `UPDATE conversation SET readSeq = MAX(readSeq, :seq)`, cancels the notification and enqueues the receipt, so the value is monotonic locally and on the server. Cost: a cheap flow per scroll frame and at most one write per second.

### Problem 2: A burst of 40 messages across 6 conversations in 10 seconds

A user comes out of a tunnel and FCM delivers 40 high priority messages at once. Design the notification behaviour so the user gets a sensible result and no update is lost.

#### Solution

- **One notification per conversation** with `MessagingStyle` history, plus a group summary when several conversations are active. Forty posts become six notifications and a summary.
- **Coalesce posts.** The system rate-limits how often one app can post or update notifications and drops the excess, so 40 posts in a few seconds can lose the last and most important one. The notifier marks conversations dirty and posts on a short debounce (for example 300 ms) from one coroutine in the application scope, always rebuilding from Room (the FCM handler waits for that post before it returns, or the process could be frozen first), so the final state is correct even when intermediate posts are skipped.
- **Alert once**: re-posts within the burst use `setOnlyAlertOnce(true)`, so the phone buzzes once per conversation, not 40 times.
- **Room, not payloads, is the content**: inline and catch-up messages render the same way, and anything read on another device in the meantime is not shown.
- **Handlers stay cheap**: each `onMessageReceived` goes through the sync engine's `Mutex`; after the first gap triggers one catch-up, the rest find their events already applied and return immediately.

Trade-off: the debounce delays the first notification by a fraction of a second, in exchange for one buzz per conversation and never-stale text.

## Recap

- Room is the single source of truth; socket, catch-up and FCM all write through one `SyncEngine`; the outbox worker is the only sender.
- `localId` (UUID v7) for identity, idempotency and list keys; server `seq` per conversation for order, gaps and pagination.
- Message row and outbox row in one transaction; unique expedited work with a network constraint; FIFO per conversation, parallel across conversations.
- Cursor per device detects duplicates and gaps; catch-up is single-flight under a non-reentrant `Mutex` and commits with the cursor.
- WebSocket while the process is in the foreground; FCM high priority data messages for visible notifications, normal priority for receipts; push is never the only path.
- FCM limits to quote: 4 KB data, everything dropped beyond 100 pending with `onDeletedMessages()`, deprioritisation without visible notifications, nothing for force-stopped apps.
- Notifications: `MessagingStyle`, conversation shortcuts, bubbles, direct reply on a mutable explicit `PendingIntent`, cancel when read elsewhere.
- Media through the photo picker, Transformer, encryption and user-initiated data transfer jobs; message sent after upload.
- Keystore-wrapped keys usable while locked, backups excluding encrypted data, ratchet advanced inside the storing transaction.
- Measure send and delivery latency, gap rate, FCM outcomes, decryption failures and ANRs by version and manufacturer.
