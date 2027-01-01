---
title: "Design a Chat App: 1:1 and Group Messaging in React Native"
summary: A senior walk-through of a React Native messaging client with SQLite as the single source of truth, an outbox, sequence-numbered sync, a WebSocket in the foreground and native push handlers in the background, a FlashList v2 chat screen, native crypto behind a narrow module, and an OTA-safe release plan.
level: senior
tags: [system-design, chat, realtime, websocket, sqlite, offline, push, flashlist, native-modules, ota, react-native]
checked: 2026-12-23
---

## Overview

> "Design a messaging app in React Native. Users chat one to one and in groups, send text, photos and videos, see sent, delivered and read states, and get notifications when the app is closed. It must feel instant and work on bad networks. Assume end-to-end encryption will be required. Focus on the client."

Chat is the prompt that tests whether you can build **local-first** software, and in React Native it also tests whether you know **where the JavaScript runtime stops**. The user expects four things, and each maps to a mechanism:

| Expectation | Mechanism |
| --- | --- |
| The message appears the moment I tap Send | Optimistic insert into a local database that the screen observes |
| It is not lost if the app is killed | An outbox row written in the same transaction as the message |
| It arrives once, in the same order for everyone | Client-generated IDs as idempotency keys, server sequence numbers per conversation |
| It reaches a locked phone with the sender's name and the decrypted text | APNs and FCM handled by **native** code (a Notification Service Extension and a messaging service), because no React Native runtime runs there |

The idea that holds the design together: **SQLite is the single source of truth for the UI, and every network path (socket, HTTP sync, push) is a writer into that database.** Screens never wait on the network to show something the user did, and no hook or store keeps its own copy of the messages.

The React Native specific idea that holds it together: **JavaScript owns the product logic; native code owns the crypto core, the push handlers and background transfers.** The boundary between them is a small typed module, so most of the app still ships over the air.

> [!NOTE]
> **Coming from Flutter or iOS:** the architecture is the one you would build in Swift with GRDB or in Flutter with Drift: a local database observed by the UI, an outbox, a sync engine. What changes is that the sync engine and outbox are TypeScript on the JS thread, so you watch the JS thread budget, and that the extension and the crypto core are native modules you share with the JS side.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| End-to-end encryption now or later? | Changes push content, search, backups, multi-device, moderation, and forces native crypto | Design for it now; the server sees ciphertext and metadata |
| Largest group? | Fan-out of receipts, typing and keys | Up to 1,000 members; broadcast channels out of scope |
| Multi-device? | Per-device keys and delivery, read-state sync | Phone plus up to 4 linked devices |
| Edits, deletes, reactions, replies? | Event types beyond "new message" | All four, modelled as events on a message |
| Expo or bare? | How we add an iOS extension and an Android service | Expo SDK 58 with prebuild; native targets through config plugins |
| Minimum versions and devices? | Performance budget and APIs | iOS 17, Android 8, a 3 GB Android as the reference low-end phone |
| Is OTA allowed? | Hotfix and rollback story | Yes, for JavaScript-only changes, through EAS Update |
| Voice and video calls? | Separate media stack, CallKit and ConnectionService | Out of scope; named as a boundary |

### Functional requirements

1. Conversation list sorted by last activity with previews, unread counts and mute state.
2. Send and receive text in 1:1 and group conversations.
3. Photos and videos with thumbnails, upload and download progress, download on demand.
4. Message states for the sender: sending, sent, delivered, read, failed with retry.
5. Typing indicators and presence (online, last seen) in 1:1 chats.
6. Push notifications with sender name, decrypted preview, grouping per conversation, and a reply action.
7. Works offline: browse history, compose, queue sends.
8. The same conversations and read state on every linked device.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Send, user perspective | Bubble visible within about 100 ms of the tap, independent of network |
| Delivery | p95 under 500 ms sender to recipient when both are foregrounded |
| Exactly once | No duplicates after retries, reconnects, or delivery over two channels |
| Order | Identical order for every participant |
| Durability | A message the app accepted is never lost, including on process death |
| Scrolling | No dropped frames while scrolling a conversation of 10,000 messages on the reference Android phone |
| Locked-phone push | Decrypted preview on a locked phone that has been unlocked once since boot |
| Battery | No socket in the background; push for wake-ups |
| Storage | Text kept for years; media cache capped, evictable, visible in a storage screen |

### Back-of-envelope numbers

- An active user sends 40 and receives 150 messages a day. A text envelope is about 400 bytes, so a year is roughly 190 x 365 x 0.4 KB, about **28 MB**. Keep text forever in SQLite; the JS side only ever holds a window of it.
- A conversation screen shows about 15 bubbles and keeps perhaps 50 in memory. **The list reads a page of 50 from the database, not the whole conversation.** Loading 10,000 rows into JavaScript would cost megabytes of objects and hundreds of milliseconds of mapping on the JS thread.
- After a day offline, catch-up can return 2,000 events. Parsing that as one 800 KB JSON response on a slow phone can block the JS thread for well over 50 ms. **Catch-up is paged (200 events per page) and applied in one transaction per page.**
- A 1,000-member group with per-message read receipts would produce 1,000 events per message. **Receipts are watermarks**: "read up to sequence N", sent once per batch of reading.
- Decrypting a message is microseconds in native code. In pure JavaScript, the same primitives are much slower and allocate heavily. **Crypto runs in native code**; the per-message cost is then the JSI call, not the cipher.
- The iOS Notification Service Extension has about 30 seconds and a small memory limit (tens of MB). **It cannot host a React Native runtime**; it is Swift that opens the database read-mostly.

### Out of scope

Calls, stories, payments, server-side search over ciphertext, history transfer to a new device (I will mention the options), bots.

## High-level architecture

```mermaid
flowchart TD
  subgraph JSR["App process: JavaScript on Hermes"]
    UI["Screens: conversation list and chat"] --> HOOKS["Hooks: useConversations, useMessages"]
    HOOKS --> REPO["ChatRepository"]
    REPO --> DB["ChatDatabase: SQLite via JSI"]
    REPO --> OUT["OutboxWorker"]
    SYNC["SyncEngine: single writer"] --> DB
    RT["RealtimeConnection"] --> SYNC
    OUT --> API["Typed API client"]
    SYNC --> API
    UIS["Zustand: drafts, typing, connection"] --> UI
  end
  subgraph NAT["App process: native"]
    CRYPTO["SecureCrypto module: Swift, Kotlin, shared core"]
    XFER["MediaTransfer module: background sessions"]
    KEYS["Keychain group and Android Keystore"]
  end
  subgraph EXT["Outside the JS runtime"]
    NSE["iOS Notification Service Extension: Swift"]
    FMS["Android FirebaseMessagingService: Kotlin"]
  end
  OUT --> CRYPTO
  SYNC --> CRYPTO
  CRYPTO --> KEYS
  REPO --> XFER
  NSE --> KEYS
  NSE --> DB
  FMS --> KEYS
  FMS --> DB
  API --> GW["HTTP API: send, sync, media URLs, prekeys"]
  RT --> WS["Realtime gateway"]
  GW --> MSG["Message service: assigns sequence numbers"]
  MSG --> FAN["Fan-out per device"]
  FAN --> WS
  FAN --> PUSH["Push service: APNs and FCM"]
  PUSH --> NSE
  PUSH --> FMS
  XFER --> CDN["Object storage and CDN"]
```

What to say while drawing:

- **The message service is the only authority on order.** It assigns a per-conversation sequence number to each accepted message and appends an event to every recipient device's event log.
- **SyncEngine is the single writer of server events into SQLite.** Socket frames, HTTP catch-up pages and push-written rows all go through one code path for de-duplication and ordering.
- **OutboxWorker is the single sender.** Screens never call the send API.
- **The native band is short and named.** Crypto, background transfer, secure key storage, and two push handlers that run without JavaScript.
- **The database file lives where the push handlers can reach it**: the App Group container on iOS and app-private storage on Android (the messaging service runs in the app's process).

### Package breakdown

| Package (workspace) | Owns | Depends on |
| --- | --- | --- |
| `@chat/domain` | Types, repository interfaces, message state machine, pure functions | Nothing |
| `@chat/db` | Schema, migrations, queries, live query helper | `@chat/domain`, expo-sqlite |
| `@chat/sync` | SyncEngine, OutboxWorker, RealtimeConnection, event decoding | `@chat/domain`, `@chat/db`, `@core/api`, `@native/secure-crypto` |
| `@native/secure-crypto` | Turbo or Expo module: sessions, encrypt, decrypt, key storage | Native crypto library |
| `@native/media-transfer` | Background upload and download, thumbnails, transcoding | Native platform APIs |
| `@features/conversations`, `@features/chat` | Screens, hooks, components | `@chat/domain`, `@core/design-system` |
| iOS extension target, Android service | Decrypt and display push, write row | Native crypto core, SQLite |

> [!SENIOR]
> Point out who can change what. Everything above the native band is TypeScript that the whole team can change and ship over the air. The crypto module and the two push handlers need Swift and Kotlin skills and a new binary for every change. That is why the native boundary is narrow (bytes in, bytes out) and why message formats, sync rules and UI stay in JavaScript.

## How it works under the hood

### Data model and IDs

Each message has two identifiers with different jobs:

| Field | Set by | Purpose |
| --- | --- | --- |
| `localId` (UUID v7) | The sending device at tap time | Primary key, idempotency key on every attempt, de-duplication of echoes |
| `seq` (integer per conversation) | The server on acceptance | Order, gap detection, pagination |
| `serverTs` | Server | Display only, never ordering |

UUID v7 is time-ordered, so local IDs sort roughly by creation time and index well. Generate it with a small library or native `randomUUID` plus a timestamp prefix; `crypto.randomUUID` is not guaranteed in every React Native runtime, so use a polyfill backed by a secure random source.

Tables:

- `conversations(id, kind, title, last_seq, last_message_preview, last_activity_at, unread_count, muted_until, read_watermark)`
- `messages(local_id PK, conversation_id, seq NULLABLE, sender_id, kind, body, media_id, state, created_at, server_ts, edited_at, deleted)` with a unique index on `(conversation_id, seq)` and an index on `(conversation_id, seq, created_at)`.
- `outbox(id, conversation_id, local_id, op, payload, ciphertext, attempts, next_attempt_at, failed)`.
- `media(id, kind, remote_url, local_path, width, height, bytes, thumb_base64, transfer_state)`.
- `sync_state(device_cursor)`: the last event the device applied from its event log.

### API contract

```text
POST /v1/conversations/{id}/messages     Idempotency-Key: {localId}
  body: { localId, kind, ciphertext, mediaId?, replyTo? }
  201:  { localId, seq, serverTs }        replay returns the same 201 body

GET  /v1/sync?cursor={deviceCursor}&limit=200
  200:  { events: [Event], nextCursor, hasMore }

GET  /v1/conversations/{id}/messages?beforeSeq={seq}&limit=50
  200:  { messages: [Message], hasMore }

POST /v1/conversations/{id}/read          { upToSeq }
POST /v1/media/uploads                    { bytes, mime, sha256 } -> { mediaId, uploadUrl }

WebSocket /v1/realtime
  client -> server: hello { protocol }, typing { conversationId }, ping
  server -> client: event { cursor, event }, typing { conversationId, userId }, pong
```

An `Event` is a tagged union: `message.created`, `message.edited`, `message.deleted`, `reaction.changed`, `receipt.delivered`, `receipt.read`, `conversation.updated`, `member.added`, `member.removed`. Every event carries the device cursor so the client knows where it is in its own log.

```typescript
// @chat/domain/events.ts
export type WireMessage = {
  localId: string; conversationId: string; seq: number; senderId: string;
  kind: string; ciphertext: string; serverTs: number;
};
export type WireConversation = { id: string; kind: string; title: string | null; lastActivityAt: number };

// A selection; deletes for everyone, reactions and members follow the same shape.
export type ServerEvent =
  | { type: 'message.created'; cursor: number; message: WireMessage }
  | { type: 'message.edited'; cursor: number; conversationId: string; localId: string; ciphertext: string; editedAt: number }
  | { type: 'message.deleted'; cursor: number; conversationId: string; localId: string }
  | { type: 'receipt.read'; cursor: number; conversationId: string; userId: string; upToSeq: number }
  | { type: 'conversation.updated'; cursor: number; conversation: WireConversation }
  // Old binaries must survive new event types: decode unknown types into this.
  | { type: 'unknown'; cursor: number };
```

> [!TIP]
> The `unknown` case is a compatibility feature. A two-year-old binary on an old bundle will receive event types that did not exist when it was built. It must advance its cursor past them instead of crashing or stalling.

### Where each piece runs

| Work | Runs on | Why |
| --- | --- | --- |
| Rendering bubbles, conversation list | JS thread, mounted by Fabric on the UI thread | Product UI |
| Message state machine, sync rules, outbox scheduling | JS thread | Changes often; can ship OTA |
| SQLite queries and transactions | Native SQLite through a JSI binding, results returned async | Query work stays in C |
| Encrypt and decrypt | Native crypto module (Swift and Kotlin over a shared core) | Speed, memory, key access, and the extensions need the same code |
| Decoding socket frames | JS thread, small frames only | Large batches arrive through paged HTTP |
| Thumbnail generation, video transcoding | Native module on a background queue | Pixel and codec work |
| Uploads and downloads | Native background transfer | Must finish if the app is suspended |
| Push on a locked phone | iOS extension, Android messaging service | No JS runtime there |
| Keyboard tracking, gestures | UI thread | Must not wait for JS |

### Choosing the local store

| Option | Fit for chat | Notes |
| --- | --- | --- |
| **expo-sqlite** | Good default | Async API, transactions, change listeners, works with Drizzle, maintained with the SDK, database can live in a shared container |
| **op-sqlite** | Good when raw throughput matters | JSI binding, very fast, SQLCipher and extensions available |
| WatermelonDB | Viable | Lazy observable models and a sync protocol on SQLite; its sync model may not fit a sequence-based event log |
| MMKV | No | Key-value; fine for cursors and drafts, not for queries over messages |
| Realm | No for new apps | Atlas Device Sync was deprecated by MongoDB; avoid new dependencies on it |
| Redux or Zustand persisted | No | The whole history in JS memory, serialised on every change |

I choose **SQLite through expo-sqlite** (or op-sqlite if profiling shows the binding is the bottleneck). The choice that matters is SQLite with queries and indexes, observed by the UI, not the binding.

> [!NOTE]
> **Coming from Flutter or iOS:** this is the same decision as Drift or Isar in Flutter and GRDB or SwiftData on iOS. The difference is that the query runs in native code and only the result rows cross into JavaScript as objects, so selecting only the columns you render and paging aggressively matters more than in Dart or Swift.

### The send pipeline and message states

```mermaid
stateDiagram-v2
  [*] --> sending: tap Send writes message and outbox row
  sending --> sent: server returns seq
  sending --> failed: permanent error or a day of failed retries
  failed --> sending: user taps retry
  sent --> delivered: delivered watermark passes seq
  delivered --> read: read watermark passes seq
  sent --> read: read watermark passes seq
```

```mermaid
sequenceDiagram
  participant UI as Chat screen
  participant Repo as ChatRepository
  participant DB as SQLite
  participant Out as OutboxWorker
  participant Cry as SecureCrypto
  participant Api as API
  UI->>Repo: send text
  Repo->>DB: insert message sending and outbox row in one transaction
  DB-->>UI: change listener reruns the page query
  Repo->>Out: kick
  Out->>DB: read next outbox row for this conversation
  Out->>Cry: encrypt payload
  Cry-->>Out: ciphertext
  Out->>Api: POST message with Idempotency-Key localId
  Api-->>Out: 201 with seq
  Out->>DB: set seq and state sent, delete outbox row
  DB-->>UI: bubble shows sent tick
```

Rules that make it correct:

1. **One transaction for the message and the outbox row.** If the app dies between two writes, you either lose the message or send a message that is not on screen.
2. **FIFO per conversation, parallel across conversations.** Messages in one chat must arrive in the order typed; a stuck chat must not block others.
3. **Every retry reuses `localId` as the idempotency key.** The server returns the original result for a replay, so a timeout followed by a retry never creates a duplicate.
4. **Classify errors.** Network errors and 5xx keep retrying with capped, jittered exponential backoff (for about a day, not for a handful of attempts: the phone may just be offline); 4xx (other than 408 and 429) are permanent and mark the message `failed` with a retry button. The request body is frozen with its key at the first send, because encrypting again would give a different body under the same key.
5. **Kick the worker on events, not only timers:** after insert, on reconnect (NetInfo), on `AppState` becoming active, and after the socket opens. A reconnect also cuts short a backoff that started offline.

### Ordering with server sequence numbers

- Confirmed messages sort by `seq`. My unconfirmed messages sort after all confirmed ones by `created_at`, which is why they stay at the bottom while sending, then settle into their true place.
- A unique index on `(conversation_id, seq)` makes double application impossible at the storage layer.
- **Gaps:** if the device receives `seq = 105` while its highest is 103, something was missed. Gap detection uses the device cursor (the per-device event log), which is simpler and covers all event types: if a socket event's cursor is not `deviceCursor + 1`, run catch-up.

### Receiving: WebSocket, push and catch-up

| Situation | Channel | Behaviour |
| --- | --- | --- |
| App active | WebSocket | Events applied as they arrive; typing and presence |
| App in background or killed | Push | Native handler decrypts and shows a notification, and stores the message text |
| Every foreground and every reconnect | HTTP catch-up | Fetch from the device cursor until `hasMore` is false |
| Socket blocked by a network | HTTP long polling fallback | Same events, worse latency |

> [!WARNING]
> Do not keep the WebSocket open in the background. iOS suspends the app within seconds and the socket dies silently; Android may let it live and drain the battery. Disconnect when `AppState` leaves `active` and rely on push.

**Catch-up is single-flight.** A reconnect, a foreground and a gap can all trigger it at once. One promise is shared, and events arriving on the socket during catch-up are buffered and applied after it, so the cursor only moves forward.

### Delivered and read receipts as watermarks

Each member has a `delivered_up_to` and `read_up_to` per conversation. When the user scrolls to the bottom of a chat, the client sends one `read { upToSeq }` (debounced by about a second). The sender's UI computes a message's state by comparing its `seq` with the other member's watermarks in 1:1, or with an aggregate in groups ("read by 12"), which the server maintains. One small event per reading session instead of one per message.

### State layers

| Data | Layer | Why |
| --- | --- | --- |
| Messages, conversations, media metadata | SQLite | Written locally, must survive offline, large |
| The rendered page of a conversation | A live query hook returning the latest page | Derived from SQLite, never edited directly |
| Drafts per conversation | Zustand persisted to MMKV | Small, survives restarts, typed into often |
| Typing users, connection state | Zustand, not persisted | Ephemeral |
| Contacts, profile, settings from the server | TanStack Query | Server data the client only displays |
| Auth tokens, device keys | Keychain and Keystore through native modules | Secrets |

> [!TRAP]
> **"Messages in Redux, persisted with redux-persist."** That serialises the whole store to storage on every change, keeps every message in JS memory, and cannot query or page. It works in a demo and falls over at 50,000 messages. Use a database and observe a query.

### The live query: how the screen observes SQLite

expo-sqlite can notify a listener when a table changes (open the database with `enableChangeListener: true` and use `addDatabaseChangeListener`). The hook reruns the page query when `messages` changes. Two details make it correct and efficient:

- **Coalesce notifications.** Applying 200 events fires many row notifications, and they fire before the transaction commits. Rerun once, a short moment after the last one, not once per row.
- **Keep object identity for unchanged rows.** Map rows into message objects and reuse the previous object when the row's version (state, seq, edited_at) is unchanged, so memoised bubbles do not re-render. The React Compiler or `memo` relies on that identity.

Drizzle's `useLiveQuery` for expo-sqlite gives you the same idea with a typed query builder, but without the first detail: it reruns per notification, and can miss the commit.

### The chat screen: list, keyboard and gestures

- **FlashList v2** with data in chronological order and `maintainVisibleContentPosition={{ startRenderingFromBottom: true }}`. v2 keeps the visible content anchored when older messages are prepended, and `onStartReached` loads the previous page as you scroll up. The older approach, an inverted FlatList with data in reverse order, still works but has known quirks with accessibility order and some Android devices.
- **`getItemType`** returns `text`, `image`, `video`, `system`, `date-separator`, so recycled cells only receive rows of the same shape.
- **Bubbles are memoised** and receive primitive props or stable objects; the long-press menu is a separate component rendered on demand.
- **Media rows have a known aspect ratio** from the message metadata, so the row height is right before the image loads.
- **Keyboard:** `react-native-keyboard-controller` tracks the keyboard frame by frame on the UI thread (it is also the recommended replacement for the deprecated `InputAccessoryView`), so the composer and the list move with the keyboard without a JS round trip.
- **Swipe to reply** is a Gesture Handler gesture with a Reanimated shared value, running on the UI thread.
- **New message arrives while scrolled up:** do not jump. Show a "new messages" pill; `autoscrollToBottomThreshold` in v2 controls whether the list follows when the user is already near the bottom.

### Concurrency on the JS thread

JavaScript is single-threaded, but this pipeline has lots of interleaving async work: the socket, catch-up, the outbox and user actions. The rules:

1. **One writer for server events.** SyncEngine owns a promise chain (a serial queue); every batch is appended to it. Two batches never interleave their transactions.
2. **One worker per conversation lane in the outbox.** A `Map<conversationId, Promise>` gives FIFO per conversation and parallelism across conversations.
3. **Batch work, yield between batches.** Apply events in transactions of up to 200 and `await` between them so input and rendering get a turn.
4. **Non-urgent UI updates use transitions.** Recomputing the conversation list order after a large catch-up can be wrapped in `startTransition` so typing stays responsive.
5. **All local writes go through one queue.** `withExclusiveTransactionAsync` keeps other async queries out of your transaction, but it uses its own connection, so a second writer at the same moment fails with "database is locked". A small `writeTransaction` helper runs them one after another.

Covered in depth in the Async Patterns, Cancellation and Races topic.

### Offline behaviour and lifecycle

- **Reading** works fully offline from SQLite; media that was never downloaded shows a placeholder with a download button.
- **Writing** goes to the outbox; the bubble shows a clock icon. NetInfo is a hint, not truth: the worker retries on its own schedule too, because "connected" Wi-Fi can still be captive.
- **Process death** loses nothing: the outbox is in SQLite. On the next launch the worker resumes.
- **Background:** the socket closes. `expo-background-task` may get an opportunistic run to drain the outbox and run catch-up, but nothing depends on it.
- **Foreground:** connect the socket, run catch-up, kick the outbox, refresh the token if needed, in that order but in parallel where independent.

### Media messages

1. The user picks a photo. A native module generates a thumbnail (around 30 px wide, stored inline as base64 or a ThumbHash) and a compressed full image on a background queue. Video is transcoded to a target bitrate.
2. The message row and a `media` row are inserted with `transfer_state = pending`, and the bubble shows the local file with a progress ring. The outbox row for the message **depends on** the media upload.
3. The media transfer module asks the API for an upload URL and hands the file to a **native background upload** (an iOS background `URLSession`, Android `WorkManager`). Progress events come back to JS through the module's event emitter when the app is alive.
4. On completion (possibly in the background), native code writes `transfer_state = uploaded` and the `mediaId`. On next run the outbox sends the message with the `mediaId`. With E2EE the file is encrypted with a random key before upload, and the key travels inside the encrypted message.
5. Downloads follow an auto-download policy (Wi-Fi only for video by default) and an LRU cache with a size cap; the storage screen lists the biggest conversations.

> [!TRAP]
> **Uploading media with `fetch` from JavaScript.** It reads the file into JS memory, blocks on large bodies, and dies when iOS suspends the app. Use a native background transfer and keep only the file path in JavaScript.

### Push notifications: the parts that are not JavaScript

On iOS, an alert push with `mutable-content: 1` launches the **Notification Service Extension**, a separate process with a small memory budget and about 30 seconds. It cannot start a React Native runtime, so it is Swift:

1. Read the ciphertext and sender from the payload.
2. Load the session key from a Keychain access group shared with the app, readable after first unlock.
3. Decrypt with the same crypto core the app uses.
4. Look up the conversation title in the shared SQLite database (read-only, short transaction).
5. Set the title, body and thread identifier for grouping, and store the message row. With a ratchet protocol this is not optional: decrypting uses up the message key, so the app cannot decrypt the same message again and needs the stored text.
6. On failure or timeout, show "New message" rather than nothing.

With Expo, add the extension target through a config plugin (for example the community `@bacons/apple-targets`, also known as expo-apple-targets) so prebuild keeps generating it, and put the database in the App Group container that the plugin configures.

On Android, use **data messages** (not notification messages) so your code runs, sent with high priority or Doze delays them. Two options:

| Option | How | Trade-off |
| --- | --- | --- |
| Native `FirebaseMessagingService` in Kotlin | Decrypt with the native core, build a `MessagingStyle` notification | Predictable and fast; native code to maintain |
| Headless JS (for example `setBackgroundMessageHandler` in React Native Firebase) | Android starts a JS runtime without UI and runs your handler | Shares JS logic, but starts Hermes and your bundle for every push, which is slower and heavier, and must finish quickly |

For E2EE, where the crypto is native anyway, I choose the native service, and I keep the formatting rules simple so the two native handlers do not drift from the JS app.

> [!TRAP]
> **Relying on silent (`content-available`) push to wake JavaScript on iOS.** Silent pushes are throttled, are not delivered to an app the user force-quit, and only give a short window. For user-visible messages use alert pushes with a Notification Service Extension.

### End-to-end encryption, the overview a mobile lead should give

- Use an audited protocol (Signal-style double ratchet for 1:1, sender keys for groups) through an existing library, wrapped in a narrow native module. Never invent crypto, and never implement it in JavaScript for production chat.
- Check the library's **licence**. libsignal, for example, is AGPL, which is a business decision, not only a technical one.
- Keys live in the Keychain (with an access group for the extension) and the Android Keystore-protected storage. The JS side never sees private keys; it calls `encrypt(conversationId, plaintext)` and `decrypt(...)`.
- Consequences to state: the server cannot search, so search is local (SQLite FTS5); previews are decrypted on device; backups must be encrypted client-side; adding a device means distributing keys to it; moderation works on reports that include decrypted content.

### Typing indicators and presence

Ephemeral and lossy by design. Send `typing` at most once every 3 seconds while the composer changes; the receiver shows the indicator for 5 seconds after the last event. Never store typing in SQLite. Presence is a server-computed "last seen" plus an `online` flag pushed over the socket for 1:1 chats only. Both sit behind a flag so the server team can switch them off if fan-out costs spike.

### Multi-device sync

Each device has its own event log and cursor on the server. A message sent from my tablet arrives on my phone as `message.created` with my own sender ID; the `localId` is already known on the tablet, unknown on the phone, so it is inserted as `sent`. Read state syncs as my own `receipt.read` events, which update the conversation's `read_watermark` and clear unread counts everywhere.

### OTA and release considerations specific to this design

- **What can ship OTA:** UI, sync rules, retry policy, new event types handled in JS, new message kinds rendered from existing data.
- **What needs a binary:** crypto changes, a new native transfer feature, changes to the extension or the Android service, new permissions.
- **The trap:** an update that changes how the JS side writes messages (a new column, a new state value) while the native extension still writes the old way. Keep the extension's writes minimal (insert a message row with known columns) and make the JS side tolerant of rows the extension wrote.
- **Migrations:** the schema is migrated by JavaScript at start. Additive only within a runtime version; anything that changes meaning goes with a new runtime version so an OTA rollback cannot run old JS on a new schema.
- **Runtime version from fingerprint** so a change to the native crypto module can never be shipped to a binary that lacks it.

### Failure modes and edge cases

| Failure | What happens | Mitigation |
| --- | --- | --- |
| Timeout after the server accepted the message | Client retries | Idempotency key returns the original `seq`; no duplicate |
| Socket and push deliver the same message | Two inserts attempted | `INSERT ... ON CONFLICT(local_id) DO UPDATE` with the server fields; unique `(conversation_id, seq)` |
| Socket reconnects while catch-up runs | Events interleave | Single-flight catch-up, buffer socket events, cursor only moves forward |
| App killed mid-send | Outbox row remains | Worker resumes on next launch or background task |
| Clock skew on the device | Wrong order if clocks were used | Order by `seq`; clocks only for unconfirmed local messages |
| Decryption fails (missing session) | Message unreadable | Show "waiting for this message", request a session reset, retry; alert on rate |
| Extension times out | Generic notification | "New message" fallback, the app fetches on open |
| Huge catch-up after weeks offline | JS thread stalls | Paged catch-up, transactions per page, yield between pages; above a threshold, reset and re-fetch recent history |
| Old binary receives a new event type | Possible crash or stuck cursor | `unknown` event type advances the cursor |
| OTA rollback after a migration | Old JS on new schema | Additive migrations, version check before writes |
| Low storage | Writes fail | Catch errors, evict media cache, show a banner |
| Group member removed while offline | Can still decrypt or send | Membership events rotate sender keys; the server rejects sends from non-members |

### Performance

- Cold start to conversation list under 1.5 s on the reference Android: render from SQLite immediately, connect and catch up after the first frame.
- Page size 50 with only rendered columns selected; previews are denormalised into `conversations` so the list is one query.
- FlashList v2, item types, memoised bubbles, stable identities from the live query.
- Images through expo-image with thumbnails inline and `recyclingKey` per message.
- Socket frames are small; large data comes through paged HTTP.
- Profile with the React Native DevTools Performance panel (frames track in 0.89) and the Hermes sampling profiler; check JS thread time per applied page of events.

### Security and privacy

- E2EE through an audited library in native code; keys in the Keychain and Keystore.
- Database encryption at rest (SQLCipher through op-sqlite, or OS file protection) for devices without full-disk guarantees; consider it mandatory for enterprise customers.
- Tokens in secure storage, single-flight refresh, logout wipes the database, keys and the media cache.
- Screen security for sensitive chats (block screenshots on Android with `FLAG_SECURE`, blur the app switcher snapshot on iOS) through a small module or library.
- Deep links into a conversation validate that the user is a member before opening.
- No message content in analytics or crash reports; scrub breadcrumbs.

### Testing

| Layer | What | How |
| --- | --- | --- |
| Domain | Message state machine, ordering, watermark maths | Jest, table-driven tests |
| Sync | Duplicates, gaps, out-of-order socket events, single-flight catch-up | Jest with an in-memory SQLite or a fake store, fake timers |
| Outbox | FIFO per conversation, retries, idempotency, permanent errors | Jest with a fake API that fails on cue |
| Database | Migrations from every shipped schema version, including rollback scenarios | Jest against real SQLite in Node, or on-device test runner |
| Screens | Bubble states, retry button, new messages pill | React Native Testing Library |
| Native | Encrypt and decrypt round trips, extension decryption | XCTest and JUnit |
| End to end | Send in airplane mode, restore network, receive on a second device | Maestro or Detox on real devices in CI |
| Chaos | Kill the app during send, drop the socket during catch-up | Scripted Maestro flows plus network conditioning |

### Observability

- Send latency (tap to `sent`), delivery latency (server to recipient device), p50 and p95 per platform and per update ID.
- Outbox depth and age; messages stuck in `sending` for more than 5 minutes.
- Gap rate and catch-up size; decryption failure rate; extension outcomes (decrypted, fallback, timeout).
- JS thread long tasks during catch-up; slow frames in the chat screen.
- Crash-free sessions split by binary and update ID, with source maps uploaded for each update.

### Rollout and feature flags

- Flags for typing, presence, reactions, and each new message kind, evaluated per runtime version.
- The sync engine version is negotiated in `hello`, so the server can keep old clients on the old event format.
- JavaScript changes go out through a 10 percent OTA rollout with alerting on send latency and crash rate; native changes go through phased store releases with the feature dark until adoption is high.
- A kill switch for media auto-download and for the realtime connection (fall back to polling) in case of server incidents.

### Trade-offs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Source of truth | SQLite observed by the UI | Server cache only, Redux persisted | Offline writes, size, querying |
| Ordering | Server `seq` per conversation | Device timestamps, vector clocks | Simple, correct, one authority |
| Realtime | WebSocket foreground, push background, HTTP catch-up | Socket always on, polling only | Latency when active, battery when not |
| Crypto | Native library behind a module | JavaScript crypto | Speed, memory, shared with extensions |
| Android push | Native service | Headless JS | Startup cost and predictability for every push |
| Chat list | FlashList v2 with bottom anchoring | Inverted FlatList | Recycling, anchoring, accessibility order |
| Native surface | Three modules plus two handlers | More native for speed | Team skills, OTA-ability |

### What a senior answer adds

- The JS and native boundary drawn explicitly, with the reason each native piece cannot be JavaScript.
- OTA safety: runtime versions, tolerant migrations, extension writes that old and new JS both accept.
- The JS thread budget during catch-up, with paging and yielding.
- Team cost: who maintains the native crypto module and how it is upgraded with React Native every two months.
- Observability by update ID and a rollback playbook.

## Code examples

### Schema and migrations

```sql
-- Migration 1: base schema. Later migrations only add columns or tables.
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                 -- 'direct' | 'group'
  title TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  last_preview TEXT,
  last_activity_at INTEGER NOT NULL,
  unread_count INTEGER NOT NULL DEFAULT 0,
  read_watermark INTEGER NOT NULL DEFAULT 0,
  muted_until INTEGER
);

CREATE TABLE IF NOT EXISTS messages (
  local_id TEXT PRIMARY KEY,          -- UUID v7, also the idempotency key
  conversation_id TEXT NOT NULL,
  seq INTEGER,                        -- NULL until the server accepts it
  sender_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- unknown kinds render as a fallback bubble
  body TEXT,
  media_id TEXT,
  state TEXT NOT NULL,                -- 'sending' | 'sent' | 'failed' (delivered and read are derived)
  created_at INTEGER NOT NULL,
  server_ts INTEGER,
  edited_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0  -- bumped on every change, used for object identity
);
CREATE UNIQUE INDEX IF NOT EXISTS messages_conv_seq ON messages(conversation_id, seq) WHERE seq IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_conv_order ON messages(conversation_id, seq, created_at);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  op TEXT NOT NULL,                   -- 'send' | 'edit' | 'delete' | 'react'
  payload TEXT NOT NULL,
  ciphertext TEXT,                    -- frozen at the first send, repeated on every retry
  depends_on_media TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  failed INTEGER NOT NULL DEFAULT 0   -- 1: parked until the user taps retry
);
CREATE INDEX IF NOT EXISTS outbox_lane ON outbox(conversation_id, id);

CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL                 -- schema_version, migrated_by_runtime
);
```

### Opening the database and running migrations safely

```typescript
// @chat/db/open.ts
import * as SQLite from 'expo-sqlite';
import * as Updates from 'expo-updates';
import { migrations } from './migrations'; // array of SQL strings, index + 1 = version

let lastWrite: Promise<unknown> = Promise.resolve();

/** Every write goes through here, one after another: two at once fail with "database is locked". */
export function writeTransaction(
  db: SQLite.SQLiteDatabase,
  task: (txn: SQLite.SQLiteDatabase) => Promise<void>,
): Promise<void> {
  const run = lastWrite.then(() => db.withExclusiveTransactionAsync(task));
  lastWrite = run.catch(() => undefined); // a failed write must not block the next one
  return run;
}

export async function openChatDatabase(directory?: string) {
  // directory lets the file live in a shared container the push handlers can read.
  const db = await SQLite.openDatabaseAsync('chat.db', { enableChangeListener: true }, directory);
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  await db.execAsync('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);');

  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM schema_meta WHERE key = 'schema_version'",
  );
  const current = row ? Number(row.value) : 0;

  if (current > migrations.length) {
    // Older JavaScript (for example after an OTA rollback) meets a newer schema.
    // Migrations are additive, so reading is safe; flag it so we can alert on it.
    return { db, schemaAhead: true as const };
  }

  await db.withExclusiveTransactionAsync(async (txn) => {
    for (let v = current; v < migrations.length; v++) {
      await txn.execAsync(migrations[v]);
    }
    await txn.runAsync(
      "INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('schema_version', ?), ('migrated_by_runtime', ?)",
      String(migrations.length),
      Updates.runtimeVersion ?? 'dev',
    );
  });
  return { db, schemaAhead: false as const };
}
```

### Domain types and the repository

```typescript
// @chat/domain/types.ts
export type MessageState = 'sending' | 'sent' | 'failed';
export type MessageKind = 'text' | 'image' | 'video' | 'system' | 'unknown';

export interface Message {
  localId: string;
  conversationId: string;
  seq: number | null;
  senderId: string;
  kind: MessageKind;
  body: string | null;
  mediaId: string | null;
  state: MessageState;
  createdAt: number;
  serverTs: number | null;
  editedAt: number | null;
  deleted: boolean;
  version: number;
}

// Delivered and read are derived, never stored on the message.
export type DisplayState = MessageState | 'delivered' | 'read';

export function displayState(m: Message, peerDeliveredUpTo: number, peerReadUpTo: number): DisplayState {
  if (m.state !== 'sent' || m.seq === null) return m.state;
  if (m.seq <= peerReadUpTo) return 'read';
  if (m.seq <= peerDeliveredUpTo) return 'delivered';
  return 'sent';
}

export interface ChatRepository {
  sendText(conversationId: string, text: string): Promise<string>; // returns localId
  retry(localId: string): Promise<void>;
  markRead(conversationId: string, upToSeq: number): void;
}
```

```typescript
// @chat/sync/repository.ts
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ChatRepository } from '@chat/domain';
import { writeTransaction } from '@chat/db';
import { uuidv7 } from '@core/ids';
import type { OutboxWorker } from './outbox';

export function createChatRepository(
  db: SQLiteDatabase,
  outbox: OutboxWorker,
  me: string,
  sendRead: (conversationId: string, upToSeq: number) => void,
): ChatRepository {
  return {
    async sendText(conversationId, text) {
      const localId = uuidv7();
      const now = Date.now();
      // Message row and outbox row commit together, or not at all.
      await writeTransaction(db, async (txn) => {
        await txn.runAsync(
          `INSERT INTO messages(local_id, conversation_id, sender_id, kind, body, state, created_at)
           VALUES (?, ?, ?, 'text', ?, 'sending', ?)`,
          localId, conversationId, me, text, now,
        );
        await txn.runAsync(
          `INSERT INTO outbox(conversation_id, local_id, op, payload, created_at) VALUES (?, ?, 'send', ?, ?)`,
          conversationId, localId, JSON.stringify({ kind: 'text', text }), now,
        );
        await txn.runAsync(
          `UPDATE conversations SET last_preview = ?, last_activity_at = ? WHERE id = ?`,
          text.slice(0, 120), now, conversationId,
        );
      });
      outbox.kick(conversationId);
      return localId;
    },

    async retry(localId) {
      await writeTransaction(db, async (txn) => {
        await txn.runAsync(
          `UPDATE messages SET state = 'sending', version = version + 1 WHERE local_id = ? AND state = 'failed'`,
          localId,
        );
        // The parked row goes again: same localId, same body.
        await txn.runAsync(
          `UPDATE outbox SET failed = 0, attempts = 0, next_attempt_at = 0, created_at = ? WHERE local_id = ?`,
          Date.now(), localId,
        );
      });
      const row = await db.getFirstAsync<{ conversation_id: string }>(
        `SELECT conversation_id FROM messages WHERE local_id = ?`, localId,
      );
      if (row) outbox.kick(row.conversation_id);
    },

    markRead(conversationId, upToSeq) {
      sendRead(conversationId, upToSeq); // debounced by the caller, a watermark not a per-message event
    },
  };
}
```

### Outbox worker: FIFO per conversation, parallel across conversations

```typescript
// @chat/sync/outbox.ts
import type { SQLiteDatabase } from 'expo-sqlite';
import { ApiError } from '@core/api';
import { writeTransaction } from '@chat/db';
import SecureCrypto from '@native/secure-crypto';

type OutboxRow = {
  id: number; conversation_id: string; local_id: string; op: string;
  payload: string; ciphertext: string | null; depends_on_media: string | null;
  attempts: number; next_attempt_at: number; created_at: number;
};

const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000; // not a small attempt count: the phone may just be offline

// Shows op 'send'. Edits, deletes and reactions use the same lanes with their own endpoint and their own key.
export class OutboxWorker {
  // One promise chain per conversation: FIFO inside a lane, lanes run in parallel.
  private lanes = new Map<string, Promise<void>>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private db: SQLiteDatabase,
    private api: { sendMessage(cid: string, body: object, idempotencyKey: string): Promise<{ seq: number; serverTs: number }> },
  ) {}

  /** Called after insert, on reconnect, on foreground. Safe to call often. */
  kick(conversationId?: string) {
    if (conversationId) return this.schedule(conversationId);
    this.kickAll().catch((e) => console.warn('outbox kick failed', e));
  }

  private async kickAll() {
    // Reconnected or back in the foreground: do not sit out a backoff that started offline.
    await writeTransaction(this.db, async (txn) => {
      await txn.runAsync('UPDATE outbox SET next_attempt_at = 0 WHERE failed = 0');
    });
    const rows = await this.db.getAllAsync<{ conversation_id: string }>(
      'SELECT DISTINCT conversation_id FROM outbox WHERE failed = 0',
    );
    rows.forEach((r) => this.schedule(r.conversation_id));
  }

  private schedule(conversationId: string) {
    const previous = this.lanes.get(conversationId) ?? Promise.resolve();
    const next = previous
      .then(() => this.drain(conversationId))
      .catch((e) => console.warn('outbox lane failed', e)); // the next kick tries again
    this.lanes.set(conversationId, next);
  }

  private async drain(conversationId: string): Promise<void> {
    while (true) {
      const row = await this.db.getFirstAsync<OutboxRow>(
        'SELECT * FROM outbox WHERE conversation_id = ? AND failed = 0 ORDER BY id LIMIT 1',
        conversationId,
      );
      if (!row) return;
      if (row.depends_on_media) return; // media module clears this when the upload finishes
      const wait = row.next_attempt_at - Date.now();
      if (wait > 0) return this.retryLater(conversationId, wait); // head of line waits; order preserved

      try {
        const payload = JSON.parse(row.payload);
        // Encryption is native: bytes in, bytes out, keys never in JS.
        let ciphertext = row.ciphertext;
        if (!ciphertext) {
          const fresh = await SecureCrypto!.encrypt(conversationId, toBase64(JSON.stringify(payload)));
          // Saved before the first send: a ratchet never gives the same ciphertext twice,
          // and a retry must repeat the same request under the same key.
          await writeTransaction(this.db, async (txn) => {
            await txn.runAsync('UPDATE outbox SET ciphertext = ? WHERE id = ?', fresh, row.id);
          });
          ciphertext = fresh;
        }
        const result = await this.api.sendMessage(
          conversationId,
          { localId: row.local_id, kind: payload.kind, ciphertext },
          row.local_id, // the same key on every attempt
        );
        await writeTransaction(this.db, async (txn) => {
          await txn.runAsync(
            `UPDATE messages SET seq = ?, server_ts = ?, state = 'sent', version = version + 1
             WHERE local_id = ?`,
            result.seq, result.serverTs, row.local_id,
          );
          await txn.runAsync('DELETE FROM outbox WHERE id = ?', row.id);
        });
      } catch (error) {
        const permanent =
          error instanceof ApiError && !error.retryable && error.status !== 408;
        if (permanent || Date.now() - row.created_at > GIVE_UP_AFTER_MS) {
          await writeTransaction(this.db, async (txn) => {
            await txn.runAsync(
              `UPDATE messages SET state = 'failed', version = version + 1 WHERE local_id = ?`,
              row.local_id,
            );
            // Parked, not deleted: Retry sends the same request with the same key.
            await txn.runAsync('UPDATE outbox SET failed = 1 WHERE id = ?', row.id);
          });
          continue; // the next message in this lane may still be sendable
        }
        const delay = backoff(row.attempts);
        await writeTransaction(this.db, async (txn) => {
          await txn.runAsync(
            'UPDATE outbox SET attempts = attempts + 1, next_attempt_at = ? WHERE id = ?',
            Date.now() + delay, row.id,
          );
        });
        return this.retryLater(conversationId, delay);
      }
    }
  }

  private retryLater(conversationId: string, delay: number) {
    clearTimeout(this.timers.get(conversationId));
    this.timers.set(conversationId, setTimeout(() => this.schedule(conversationId), delay));
  }
}

function backoff(attempt: number): number {
  const base = Math.min(60_000, 1_000 * 2 ** attempt);
  return base / 2 + Math.random() * (base / 2); // jitter avoids thundering herds after an outage
}

function toBase64(text: string): string {
  // Hermes provides btoa; encode UTF-8 first so non-ASCII text survives.
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}
```

> [!WARNING]
> Marking a message as permanently failed and then continuing the lane means a later message can be sent while an earlier one failed. (A message that is only waiting for its next retry is never overtaken.) That is the behaviour of most chat apps (the failed bubble stays with a retry button). If your product needs strict ordering even across failures, stop the lane instead and say so in the interview.

### Sync engine: one writer, duplicates dropped, gaps filled

```typescript
// @chat/sync/syncEngine.ts
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ServerEvent } from '@chat/domain';
import { writeTransaction } from '@chat/db';
import SecureCrypto from '@native/secure-crypto';

type SyncApi = {
  sync(cursor: number, limit: number): Promise<{ events: ServerEvent[]; nextCursor: number; hasMore: boolean }>;
};

export class SyncEngine {
  private chain: Promise<unknown> = Promise.resolve(); // serial queue: one writer
  private catchUpInFlight: Promise<void> | null = null;
  private buffered: ServerEvent[] = [];
  private cursor = 0;

  constructor(private db: SQLiteDatabase, private api: SyncApi) {}

  /** Await this before opening the socket. */
  async start() {
    const row = await this.db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_state WHERE key = 'device_cursor'",
    );
    this.cursor = row ? Number(row.value) : 0;
  }

  /** Socket events arrive here one at a time. */
  onSocketEvent(event: ServerEvent) {
    this.buffered.push(event);
    if (!this.catchUpInFlight) void this.drainBuffer(true); // otherwise applied when catch-up ends
  }

  /** Single-flight: reconnect, foreground and gaps share one run. Never rejects. */
  catchUp(): Promise<void> {
    this.catchUpInFlight ??= this.runCatchUp();
    return this.catchUpInFlight;
  }

  private async runCatchUp() {
    try {
      let hasMore = true;
      while (hasMore) {
        const page = await this.api.sync(this.cursor, 200);
        await this.serial(() => this.apply(page.events));
        hasMore = page.hasMore && page.events.length > 0;
        // Yield so input and rendering get a turn between pages on slow phones.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    } catch (e) {
      // The cursor did not move past the failure: the next event, reconnect or foreground tries again.
      console.warn('catch-up failed', e);
    } finally {
      this.catchUpInFlight = null;
      void this.drainBuffer(false);
    }
  }

  private async drainBuffer(catchUpOnGap: boolean) {
    try {
      const gap = await this.serial(() => this.applyBuffered());
      if (gap && catchUpOnGap) void this.catchUp(); // something was missed
    } catch (e) {
      console.warn('sync apply failed', e); // reported to crash reporting with the update ID
    }
  }

  /** Applies only the events that follow the cursor directly. Returns true if a gap is left. */
  private async applyBuffered(): Promise<boolean> {
    const ready: ServerEvent[] = [];
    for (const e of [...this.buffered].sort((a, b) => a.cursor - b.cursor)) {
      if (e.cursor === this.cursor + ready.length + 1) ready.push(e);
    }
    await this.apply(ready);
    this.buffered = this.buffered.filter((e) => e.cursor > this.cursor); // drops duplicates too
    return this.buffered.length > 0 && !this.buffered.some((e) => e.cursor === this.cursor + 1);
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task);
    this.chain = run.catch(() => undefined); // a failed batch must not block the next one
    return run;
  }

  private async apply(events: ServerEvent[]) {
    const fresh = events.filter((e) => e.cursor > this.cursor).sort((a, b) => a.cursor - b.cursor);
    if (!fresh.length) return;

    // Decrypt before the transaction: native calls outside the write lock keep it short.
    const plaintexts = new Map<number, string | null>(); // event cursor -> text, null if it cannot be read
    for (const e of fresh) {
      const source = e.type === 'message.created' ? e.message : e.type === 'message.edited' ? e : null;
      if (!source) continue;
      const text = await SecureCrypto!.decrypt(source.conversationId, source.ciphertext).catch(() => null);
      plaintexts.set(e.cursor, text);
    }

    const last = fresh[fresh.length - 1].cursor;
    await writeTransaction(this.db, async (txn) => {
      for (const e of fresh) {
        switch (e.type) {
          case 'message.created': {
            const m = e.message;
            // Upsert: my own echo updates my sending row; a push-written row gets completed.
            await txn.runAsync(
              `INSERT INTO messages(local_id, conversation_id, seq, sender_id, kind, body, state, created_at, server_ts)
               VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, ?)
               ON CONFLICT(local_id) DO UPDATE SET
                 seq = excluded.seq, server_ts = excluded.server_ts, state = 'sent',
                 body = COALESCE(messages.body, excluded.body), version = messages.version + 1`,
              m.localId, m.conversationId, m.seq, m.senderId, m.kind,
              plaintexts.get(e.cursor) ?? null, m.serverTs, m.serverTs,
            );
            await txn.runAsync(
              `UPDATE conversations SET last_seq = MAX(last_seq, ?), last_activity_at = ? WHERE id = ?`,
              m.seq, m.serverTs, m.conversationId,
            );
            // My own echo proves that the server has it: nothing left to send.
            await txn.runAsync(`DELETE FROM outbox WHERE local_id = ? AND op = 'send'`, m.localId);
            break;
          }
          case 'message.edited':
            await txn.runAsync(
              `UPDATE messages SET body = COALESCE(?, body), edited_at = ?, version = version + 1
               WHERE local_id = ? AND deleted = 0`,
              plaintexts.get(e.cursor) ?? null, e.editedAt, e.localId,
            );
            break;
          case 'conversation.updated':
            await txn.runAsync(
              `INSERT INTO conversations(id, kind, title, last_activity_at) VALUES (?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET title = excluded.title`,
              e.conversation.id, e.conversation.kind, e.conversation.title, e.conversation.lastActivityAt,
            );
            break;
          case 'message.deleted':
            await txn.runAsync(
              `UPDATE messages SET deleted = 1, body = NULL, version = version + 1 WHERE local_id = ?`,
              e.localId,
            );
            break;
          case 'receipt.read':
            await txn.runAsync(
              `INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)`,
              `read:${e.conversationId}:${e.userId}`, String(e.upToSeq),
            );
            break;
          case 'unknown':
          default:
            break; // newer event type than this bundle understands: skip, still advance
        }
      }
      await txn.runAsync(
        "INSERT OR REPLACE INTO sync_state(key, value) VALUES ('device_cursor', ?)",
        String(last),
      );
    });
    this.cursor = last; // only after the commit succeeded
  }
}
```

### Realtime connection with heartbeat, reconnect and lifecycle

```typescript
// @chat/sync/realtime.ts
import { AppState, type AppStateStatus } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useChatUi } from '@features/chat/uiStore';
import type { SyncEngine } from './syncEngine';
import type { OutboxWorker } from './outbox';

export class RealtimeConnection {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPong = 0;
  private connecting = false;
  // iOS reports 'inactive' for a glance at Control Center: only 'background' closes the socket.
  private active = AppState.currentState !== 'background';
  private subscriptions: (() => void)[] = [];

  constructor(
    private url: string,
    private getToken: () => Promise<string | null>,
    private sync: SyncEngine,
    private outbox: OutboxWorker,
  ) {
    const appState = AppState.addEventListener('change', this.onAppState);
    const stopNetInfo = NetInfo.addEventListener((s) => {
      if (s.isConnected) void this.connect();
    });
    this.subscriptions = [() => appState.remove(), stopNetInfo];
  }

  /** On logout. */
  dispose() {
    this.subscriptions.forEach((unsubscribe) => unsubscribe());
    this.active = false;
    this.close();
  }

  private onAppState = (status: AppStateStatus) => {
    const active = status !== 'background';
    if (active === this.active) return;
    this.active = active;
    if (active) {
      void this.connect();
      void this.sync.catchUp(); // always catch up on foreground
      this.outbox.kick();
    } else {
      this.close(); // no sockets in the background: push takes over
    }
  };

  async connect() {
    // Checked before the await: two triggers at once must not open two sockets.
    if (this.ws || this.connecting || !this.active) return;
    this.connecting = true;
    const token = await this.getToken().catch(() => null);
    this.connecting = false;
    if (!this.active) return; // went to the background meanwhile
    if (!token) return this.scheduleReconnect();
    // React Native's WebSocket accepts headers as a third argument.
    const ws = new WebSocket(this.url, undefined, { headers: { Authorization: `Bearer ${token}` } });
    this.ws = ws;
    useChatUi.getState().setConnection('connecting');

    // Runs once per socket. The check matters: a late close event must not tear down its successor.
    const lost = () => {
      if (this.ws !== ws) return;
      this.cleanup();
      useChatUi.getState().setConnection('offline');
      if (this.active) this.scheduleReconnect();
    };

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.lastPong = Date.now();
      useChatUi.getState().setConnection('online');
      ws.send(JSON.stringify({ type: 'hello', protocol: 3 }));
      void this.sync.catchUp();
      this.outbox.kick();
      this.heartbeat = setInterval(() => {
        if (Date.now() - this.lastPong > 45_000) {
          lost(); // half-open socket: its close event can take a minute, so do not wait for it
          return ws.close();
        }
        ws.send(JSON.stringify({ type: 'ping' }));
      }, 20_000);
    };

    ws.onmessage = (msg) => {
      if (this.ws !== ws) return;
      this.attempt = 0; // reset on a real frame, not on open: a server may accept and drop at once
      let frame;
      try {
        frame = JSON.parse(String(msg.data));
      } catch {
        return; // one bad frame is skipped; the cursor gap brings its event back through catch-up
      }
      if (frame.type === 'pong') this.lastPong = Date.now();
      else if (frame.type === 'event') this.sync.onSocketEvent(frame.event);
      else if (frame.type === 'typing') useChatUi.getState().showTyping(frame.conversationId, frame.userId);
    };

    ws.onclose = lost;
    ws.onerror = () => ws.close();
  }

  sendTyping(conversationId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'typing', conversationId }));
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const base = Math.min(30_000, 500 * 2 ** this.attempt++);
    const delay = base / 2 + Math.random() * (base / 2);
    this.reconnectTimer = setTimeout(() => void this.connect(), delay);
  }

  private close() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const ws = this.ws;
    this.cleanup(); // first, so that the close event below is ignored
    ws?.close();
    useChatUi.getState().setConnection('offline');
  }

  private cleanup() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.ws = null;
  }
}
```

### A live query hook that keeps object identity

```typescript
// @chat/db/useMessages.ts
import { useEffect, useRef, useState } from 'react';
import { addDatabaseChangeListener, type SQLiteDatabase } from 'expo-sqlite';
import type { Message } from '@chat/domain';
import { rowToMessage, type MessageRow } from './mapping';

export const PAGE = 50;

export function useMessages(db: SQLiteDatabase, conversationId: string, pages: number) {
  const [messages, setMessages] = useState<Message[]>([]);
  const cache = useRef(new Map<string, Message>()); // localId -> last object

  useEffect(() => {
    let cancelled = false;
    let latest = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const run = async () => {
      const id = ++latest;
      // Newest N rows (unconfirmed sends are newest), then reversed to chronological order.
      const rows = await db.getAllAsync<MessageRow>(
        `SELECT local_id, conversation_id, seq, sender_id, kind, body, media_id, state,
                created_at, server_ts, edited_at, deleted, version
         FROM messages WHERE conversation_id = ?
         ORDER BY (seq IS NULL) DESC, seq DESC, created_at DESC
         LIMIT ?`,
        conversationId, PAGE * pages,
      );
      if (cancelled || id !== latest) return; // an older, slower read must not win
      const next = rows.reverse().map((row) => {
        const previous = cache.current.get(row.local_id);
        // Same version means same content: reuse the object so memoised bubbles skip rendering.
        if (previous && previous.version === row.version && previous.seq === row.seq) return previous;
        const fresh = rowToMessage(row);
        cache.current.set(row.local_id, fresh);
        return fresh;
      });
      setMessages(next);
    };

    const load = () => run().catch((e) => console.error('Loading messages failed', e));
    // Events fire once per row and before the commit, so wait until they stop, then read once.
    // 200 inserts during catch-up cause one query, not 200.
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(load, 50);
    };

    void load();
    const sub = addDatabaseChangeListener((event) => {
      if (event.tableName === 'messages') schedule();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      sub.remove();
    };
  }, [db, conversationId, pages]);

  return messages;
}
```

> [!NOTE]
> The listener reports the table and row ID, not the conversation, so this hook reruns for changes in any conversation. That is fine with a cheap indexed query and coalescing. If profiling shows otherwise, keep a small in-memory event bus in the sync engine that publishes conversation IDs after each commit.

### The chat screen with FlashList v2 and the keyboard

```tsx
// @features/chat/ChatScreen.tsx
import { memo, useCallback, useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { FlashList, type ListRenderItemInfo } from '@shopify/flash-list';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import type { Message } from '@chat/domain';
import { useMessages, PAGE } from '@chat/db';
import { useChatUi } from './uiStore';
import { useDependencies } from '@app/dependencies';
import { useThrottledTyping } from './useThrottledTyping';

const MessageBubble = memo(function MessageBubble({ message, mine }: { message: Message; mine: boolean }) {
  return (
    <View style={[styles.bubble, mine ? styles.mine : styles.theirs]}>
      <Text>{message.deleted ? 'Message deleted' : message.body}</Text>
      {mine && <Text style={styles.meta}>{message.state === 'sending' ? 'Sending' : message.state}</Text>}
    </View>
  );
});

export function ChatScreen({ conversationId, me }: { conversationId: string; me: string }) {
  const { db, chat, realtime } = useDependencies();
  const [pages, setPages] = useState(1);
  const messages = useMessages(db, conversationId, pages);
  const draft = useChatUi((s) => s.drafts[conversationId] ?? '');
  const setDraft = useChatUi((s) => s.setDraft);
  const onTyping = useThrottledTyping(() => realtime.sendTyping(conversationId));

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<Message>) => <MessageBubble message={item} mine={item.senderId === me} />,
    [me],
  );

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft(conversationId, '');
    // Optimistic: the live query shows it. If the local write fails (disk full), give the text back.
    chat.sendText(conversationId, text).catch(() => setDraft(conversationId, text));
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.flex}>
      <FlashList
        data={messages}
        renderItem={renderItem}
        keyExtractor={(m) => m.localId}
        getItemType={(m) => (m.deleted ? 'deleted' : m.kind)}
        // Anchor to the bottom and keep position when older pages are prepended.
        maintainVisibleContentPosition={{ startRenderingFromBottom: true, autoscrollToBottomThreshold: 0.2 }}
        onStartReached={() => {
          // A short page means all local rows are shown; older ones come from GET /messages?beforeSeq.
          if (messages.length >= pages * PAGE) setPages((p) => p + 1);
        }}
        onStartReachedThreshold={0.5}
      />
      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={(t) => {
            setDraft(conversationId, t);
            onTyping();
          }}
          multiline
          placeholder="Message"
        />
        <Pressable accessibilityRole="button" accessibilityLabel="Send" onPress={send}>
          <Text>Send</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bubble: { maxWidth: '80%', padding: 10, borderRadius: 16, marginVertical: 2, marginHorizontal: 8 },
  mine: { alignSelf: 'flex-end', backgroundColor: '#DCF8C6' },
  theirs: { alignSelf: 'flex-start', backgroundColor: '#FFFFFF' },
  meta: { fontSize: 11, opacity: 0.6, marginTop: 2 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', padding: 8, gap: 8 },
  input: { flex: 1, maxHeight: 120 },
});
```

### Throttled typing indicator

```typescript
// @features/chat/useThrottledTyping.ts
import { useCallback, useRef } from 'react';

/** Calls send at most once every intervalMs while the user keeps typing. */
export function useThrottledTyping(send: () => void, intervalMs = 3_000) {
  // The timestamp lives in a ref: changing it must not re-render the composer.
  const last = useRef(0);

  return useCallback(() => {
    const now = Date.now();
    if (now - last.current >= intervalMs) {
      last.current = now;
      send();
    }
  }, [send, intervalMs]);
}
```

### The ephemeral UI store

```typescript
// @features/chat/uiStore.ts
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { createMMKV } from 'react-native-mmkv';

const mmkv = createMMKV({ id: 'chat-ui' });

type ChatUi = {
  drafts: Record<string, string>;
  typing: Record<string, { userId: string; until: number }[]>; // the header hides an entry with a timer at `until`
  connection: 'online' | 'connecting' | 'offline';
  setDraft(conversationId: string, text: string): void;
  showTyping(conversationId: string, userId: string): void;
  setConnection(state: ChatUi['connection']): void;
};

export const useChatUi = create<ChatUi>()(
  persist(
    (set) => ({
      drafts: {},
      typing: {},
      connection: 'offline',
      setDraft: (cid, text) => set((s) => ({ drafts: { ...s.drafts, [cid]: text } })),
      showTyping: (cid, userId) =>
        set((s) => {
          const until = Date.now() + 5_000;
          const others = (s.typing[cid] ?? []).filter((t) => t.userId !== userId && t.until > Date.now());
          return { typing: { ...s.typing, [cid]: [...others, { userId, until }] } };
        }),
      setConnection: (connection) => set({ connection }),
    }),
    {
      name: 'chat-ui',
      storage: createJSONStorage(() => ({
        getItem: (k) => mmkv.getString(k) ?? null,
        setItem: (k, v) => mmkv.set(k, v),
        removeItem: (k) => mmkv.remove(k),
      })),
      partialize: (s) => ({ drafts: s.drafts }), // only drafts survive restarts
    },
  ),
);
```

### iOS Notification Service Extension (native, no JavaScript)

```swift
// ios-targets/NotificationService/NotificationService.swift
import UserNotifications
import SQLite3

final class NotificationService: UNNotificationServiceExtension {
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttempt: UNMutableNotificationContent?

  override func didReceive(_ request: UNNotificationRequest,
                           withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    self.contentHandler = contentHandler
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      return contentHandler(request.content)
    }
    bestAttempt = content
    content.title = "New message"            // fallback if anything below fails
    content.body = ""

    let info = request.content.userInfo
    guard let conversationId = info["cid"] as? String,
          let ciphertext = info["ct"] as? String else {
      return contentHandler(content)
    }

    // Same crypto core as the app's SecureCrypto module, keys from the shared Keychain group
    // with an accessibility class readable after first unlock. With a ratchet this decrypt uses up
    // the message key, so the core also stores the text for the app (left out here).
    if let plaintext = try? ChatCryptoCore.shared.decrypt(conversationId: conversationId, base64: ciphertext) {
      content.body = plaintext.preview
      content.title = ConversationLookup.title(for: conversationId) ?? plaintext.senderName
      content.threadIdentifier = conversationId   // groups notifications per conversation
    }
    contentHandler(content)
  }

  override func serviceExtensionTimeWillExpire() {
    // Called just before the system kills the extension: deliver whatever we have.
    if let handler = contentHandler, let content = bestAttempt { handler(content) }
  }
}

enum ConversationLookup {
  /// Read-only, short query against the app's database in the App Group container.
  static func title(for conversationId: String) -> String? {
    guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.com.acme.chat")
    else { return nil }
    var db: OpaquePointer?
    let path = dir.appendingPathComponent("chat.db").path
    defer { sqlite3_close(db) } // also needed when opening failed
    guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else { return nil }
    var stmt: OpaquePointer?
    defer { sqlite3_finalize(stmt) }
    guard sqlite3_prepare_v2(db, "SELECT title FROM conversations WHERE id = ?", -1, &stmt, nil) == SQLITE_OK
    else { return nil }
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    sqlite3_bind_text(stmt, 1, conversationId, -1, transient)
    guard sqlite3_step(stmt) == SQLITE_ROW, let cString = sqlite3_column_text(stmt, 0) else { return nil }
    return String(cString: cString)
  }
}
```

### Android messaging service (native, no headless JS)

```kotlin
// android/app/src/main/java/com/acme/chat/push/ChatMessagingService.kt
package com.acme.chat.push

import android.app.NotificationManager
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.acme.chat.R
import com.acme.chat.crypto.ChatCryptoCore

class ChatMessagingService : FirebaseMessagingService() {

  override fun onMessageReceived(message: RemoteMessage) {
    // Data messages reach this method in the foreground, the background and after a process kill,
    // but not after the user force-stopped the app in Settings.
    val conversationId = message.data["cid"] ?: return
    val ciphertext = message.data["ct"] ?: return

    val decrypted = runCatching { ChatCryptoCore.decrypt(applicationContext, conversationId, ciphertext) }.getOrNull()
    val sender = Person.Builder().setName(decrypted?.senderName ?: "New message").build()

    val manager = getSystemService(NotificationManager::class.java)
    val id = conversationId.hashCode()     // one notification per conversation, updated in place
    // Start from the visible notification, or the new message would replace the unread ones before it.
    val shown = manager.activeNotifications.firstOrNull { it.id == id }?.notification
    val style = (shown?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }
      ?: NotificationCompat.MessagingStyle(Person.Builder().setName("Me").build()))
      .addMessage(decrypted?.preview ?: "", System.currentTimeMillis(), sender)

    val notification = NotificationCompat.Builder(this, CHANNEL_MESSAGES)
      .setSmallIcon(R.drawable.ic_notification)
      .setStyle(style)
      .setAutoCancel(true)
      .build()

    manager.notify(id, notification) // shows nothing without the POST_NOTIFICATIONS permission (Android 13)
  }

  override fun onNewToken(token: String) {
    // Persist and let the JS side register it with the server on next launch.
    PushTokenStore.save(applicationContext, token)
  }

  companion object { const val CHANNEL_MESSAGES = "messages" }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"I will keep the messages in TanStack Query and invalidate on new messages."** TanStack Query is excellent for server data you display, but chat is written locally first, must survive process death with unsent messages, and grows to tens of thousands of rows. The source of truth is a database; TanStack Query can still hold contacts and settings.

> [!TRAP]
> **Ordering by device time.** Clocks differ and can be changed by the user. Order by the server's per-conversation sequence number; device time only orders your own unconfirmed messages.

> [!TRAP]
> **Applying socket events directly to React state.** Two sources of truth (socket state and database) disagree after a reconnect. Every path writes to the database; the UI reads the database.

> [!TRAP]
> **Running the crypto in JavaScript "so it can ship OTA".** It is slower, allocates heavily on the JS thread, and the iOS extension cannot run it anyway, so you would need a second native implementation. Put the crypto core in native code once and share it.

> [!TRAP]
> **Keeping the socket alive in the background with a background task.** iOS suspends you; Android vendors kill you; either way you drain battery. Disconnect and use push.

> [!TRAP]
> **Inverted FlatList with `index` as key.** Prepending older messages shifts indexes, so recycled rows show the wrong message briefly and lose local state. Use `localId` as the key.

> [!WARNING]
> An OTA update that renames a column the native extension writes to will break notifications for every user on that binary. Treat the extension's SQL as a public contract.

> [!SENIOR]
> Mention that the iOS extension, the Android service and the JS app are three implementations of "how to show a message". Keep the native two as small as possible (decrypt, title, body, group) and version the push payload so the server can send a format each binary understands.

## Interview questions

### Q1. Why generate message IDs on the device?

Because the message has to exist before the server knows about it. The bubble appears at tap time, the message must survive process death in the outbox, and every retry must be recognisable as the same message. A UUID v7 created on tap is the primary key in SQLite, the idempotency key on every attempt, and the identifier other devices use to recognise echoes. The server still assigns a per-conversation sequence number for order. The two IDs do different jobs, and conflating them is how duplicates and reordering bugs appear.

### Q2. Where is the single source of truth, and why not a state library?

SQLite on the device. Messages are written locally first, must survive process death and offline periods, and grow to tens of thousands of rows that need indexed queries and paging. A Redux or Zustand store would keep all of that in JS memory and serialise it on every change; TanStack Query is a cache of server responses, not a place for unsent local writes. So the socket, HTTP catch-up, push handlers and the outbox all write to SQLite, and the screen observes a query for the page it shows. I still use Zustand for drafts and connection state and TanStack Query for profile and settings.

### Q3. Walk me through sending a message in a lift with no signal.

On tap, the repository writes the message with state `sending` and an outbox row in one exclusive transaction, and the live query shows the bubble with a clock icon almost at once. The outbox worker picks the row, encrypts through the native module, and the POST fails with a network error, so it records the attempt and schedules a retry with jittered backoff. When the lift opens, NetInfo reports connectivity and the realtime connection's `onopen` kicks the worker, which sends again with the same `localId` as the idempotency key. The server assigns a `seq`; the worker updates the message to `sent` and deletes the outbox row in one transaction. If the app had been killed in the lift, the outbox row would still be there on the next launch.

### Q4. How do you make sure everyone sees the same order?

The server is the only authority. When it accepts a message it atomically assigns the next sequence number for that conversation, and every client sorts confirmed messages by it. My unconfirmed messages sort after all confirmed ones by local creation time, then move to their real position when the acknowledgement arrives. A unique index on conversation and sequence makes double insertion impossible. Device clocks are only used for display.

### Q5. How does the client detect and recover missed events?

Each device has its own event log on the server with a monotonically increasing cursor, and the client stores the last cursor it applied in the same transaction as the events. If a socket event's cursor is not the stored cursor plus one, there is a gap, so it runs catch-up: paged HTTP requests from the stored cursor until `hasMore` is false. Catch-up is single-flight, and socket events that arrive during it are buffered and applied afterwards, filtered by cursor. On every foreground and reconnect it runs anyway, because pushes and sockets are not guaranteed.

### Q6. What runs in JavaScript and what is native in this design, and why?

JavaScript owns the screens, the message state machine, the sync and outbox logic, the API client and the schema migrations, because they change often and can ship over the air. Native code owns the crypto core, the background media transfers, key storage and the two push handlers. The crypto is native for speed and memory and because the iOS extension cannot run JavaScript; transfers are native because they must finish when the app is suspended; push handlers are native because there is no React Native runtime in an iOS extension and starting headless JS on Android for every push is slow and heavy. The boundary is narrow (encrypt and decrypt with bytes in and bytes out) so it rarely changes.

### Q7. How do you keep the chat screen smooth on a low-end Android phone?

The list is FlashList v2 with chronological data, bottom anchoring through `maintainVisibleContentPosition`, `onStartReached` for history, stable keys from `localId` and item types per message kind. The live query loads only pages of 50 and reuses message objects whose version did not change, so memoised bubbles do not re-render when one row changes. Media rows know their aspect ratio. The keyboard is tracked on the UI thread with react-native-keyboard-controller, and swipe to reply runs on the UI thread with Gesture Handler and Reanimated. Catch-up applies events in pages with a yield between them so the JS thread never blocks for long. I would verify all of this with the Performance panel's frames track on the reference phone.

### Q8. Why not use an inverted FlatList like most tutorials?

It works and many apps ship it: you reverse the data and flip the list so index zero is at the bottom. Its problems are that it is FlatList, so it creates and destroys rows instead of recycling them, some Android devices have had scrolling and performance issues with inversion, and accessibility and focus order can feel reversed. FlashList v2 recycles cells and has `startRenderingFromBottom` and content position maintenance built in, so I can keep chronological data and get stable behaviour when older pages are prepended. If the team already has a well-tuned inverted list, I would not rewrite it just for that.

### Q9. How does an encrypted message become a readable notification on a locked iPhone?

The server sends an alert push with `mutable-content` set and the ciphertext in the payload. iOS launches the Notification Service Extension, a separate Swift process with about 30 seconds and a small memory limit. It loads the session key from a Keychain access group shared with the app, with an accessibility class that is readable after first unlock, decrypts with the same native core as the app's crypto module, looks up the conversation title in the shared SQLite file in the App Group container, and sets the title, body and thread identifier. If anything fails or time runs out, it shows "New message". In an Expo app the extension is added through a config plugin so prebuild regenerates it.

### Q10. On Android, would you use headless JS for push or a native service?

It depends on what the handler does. Headless JS, for example React Native Firebase's background message handler, lets me reuse JavaScript logic, but Android has to start the JS runtime and evaluate my bundle for each push when the app is not running, which costs time, memory and battery and can be killed on aggressive devices. For an encrypted chat the crypto is native anyway, so a Kotlin `FirebaseMessagingService` that decrypts and posts a `MessagingStyle` notification is faster and more predictable. For a simple app that only shows server-provided text, I would not handle data messages at all; I would send notification messages and let the system show them.

### Q11. What goes wrong when the app and a push handler share a database?

Concurrent writers and schema drift. The iOS extension is a separate process, so both processes can open the file: use WAL mode, keep the extension's transactions tiny or read-only, and handle `SQLITE_BUSY` with a short retry. iOS also kills an app that is suspended while it holds a lock on a file in the shared container (exception code `0xdead10cc`), so finish or stop writes when the app goes to the background. The bigger risk in React Native is that the schema is migrated by JavaScript, which can change over the air, while the extension's SQL is compiled into the binary. If an update renames a column the extension uses, notifications break on that binary. So I treat the extension's queries as a contract, keep migrations additive, and have the app tolerate rows that the extension wrote with fewer columns.

### Q12. How do you send a 200 MB video reliably?

Not with `fetch` from JavaScript. The picker gives me a file path; a native module transcodes on a background queue and creates a thumbnail; the message and media rows go into SQLite with an outbox row that depends on the upload; then the module hands the file to an iOS background `URLSession` or an Android `WorkManager` job using a presigned or resumable upload URL. Progress events update JS when the app is alive. When the upload completes, even in the background, native code marks the media as uploaded and the outbox sends the message with the media ID. With E2EE the file is encrypted with a random key before upload and the key travels inside the encrypted message.

### Q13. How do typing indicators and presence work without wasting battery?

They are ephemeral and lossy. Typing is sent over the open socket at most once every three seconds while the composer changes, and the receiver shows it for five seconds after the last event. It is never stored in SQLite and never sent by push. Presence is computed by the server and pushed over the socket only for 1:1 chats the user is looking at. Both disappear when the app goes to the background because the socket closes. Both are behind server flags so they can be switched off during an incident.

### Q14. A user reports duplicate messages. How do you investigate and prevent it?

First identify the path: duplicates with the same `localId` mean the storage layer is not upserting; duplicates with different `localId` mean the sender created two messages, for example a double tap or a retry that generated a new ID. Prevention is layered: the ID is created once at tap and stored in the outbox; every retry uses it as the idempotency key; the server returns the original result for replays; the client inserts with `ON CONFLICT(local_id) DO UPDATE`; and there is a unique index on conversation and sequence. I would add a metric for duplicate-key upserts to catch regressions, broken down by update ID in case a new bundle introduced it.

### Q15. How does the OTA release train affect this design?

Most of the chat logic is JavaScript, so I can fix sync bugs, retry policies and UI over the air with a percentage rollout and roll back quickly. But three things need care. Native pieces (crypto, transfers, push handlers) need a binary, and the runtime version comes from a fingerprint so JS that expects a new crypto method never lands on a binary without it. Schema migrations run from JavaScript, so they must be additive within a runtime version, otherwise an OTA rollback runs older JavaScript against a newer schema. And the native push handlers write to the database, so their SQL is a contract that updates must not break. I also send the update ID with every request and crash, so I can tell which bundle caused a spike.

### Q16. What would you measure to know chat works in production?

Send latency from tap to `sent` and delivery latency from server acceptance to the recipient device, at p50 and p95 per platform and per update. Outbox depth and the number of messages stuck in `sending` for more than five minutes. Catch-up size and gap rate, which reveal socket reliability problems. Decryption failure rate and extension outcomes (decrypted, fallback, timeout). Long tasks on the JS thread during catch-up and slow frames on the chat screen. Crash-free sessions by binary and update ID. Each has an alert threshold, and the ones tied to a release (latency, crashes) are checked during every OTA rollout before widening.

### Q17. How would the design change at ten times the scale or for 100,000-member channels?

Broadcast channels change the model: no per-member receipts, no typing, read counts approximated server-side, and messages fetched by pull rather than fanned out per device, so the client subscribes to a channel cursor rather than receiving every message in its device log. On the client, very large conversations stay fine because the list only ever loads a window, but the conversations table can grow, so I would add archiving and a capped local history for channels with re-fetch on scroll. For ten times the number of users the client barely changes; the server scales fan-out. The client-side risks are bigger catch-ups after long offline periods, so I would add a "reset to recent" path when the backlog exceeds a threshold.

### Q18. What would you build first if you had six weeks and three engineers?

Week one and two: the schema, the repository, the outbox and the sync engine with a fake server, with thorough Jest tests for ordering, duplicates and gaps, because that core is hard to change later. In parallel one engineer builds the chat screen and conversation list on top of the live query. Weeks three and four: the real API, the WebSocket with lifecycle handling, push with server-provided text (no E2EE yet), and Maestro flows for offline send. Weeks five and six: media through native background transfers, observability, flags and a staged rollout. E2EE and the native extension come in the next phase but the design already isolates crypto behind a module, so adding it changes the native band and the push payload, not the sync core.

## Problem solving

### Problem 1: Find the bug in this send handler

```tsx
function Composer({ conversationId }: { conversationId: string }) {
  const [text, setText] = useState('');
  const send = async () => {
    setText('');
    const result = await api.sendMessage(conversationId, { localId: uuidv7(), text });
    queryClient.setQueryData(['messages', conversationId], (old: Message[] = []) => [...old, result]);
  };
  return <TextInput value={text} onChangeText={setText} onSubmitEditing={send} />;
}
```

List every problem and give the fixed design.

#### Solution

1. **Nothing appears until the network answers.** There is no optimistic insert, so on a bad network the user sees nothing.
2. **The message is lost on failure or process death.** It only exists in a closure and an in-flight request.
3. **Retries create duplicates.** A retry by the user would call `uuidv7()` again, so the server cannot recognise it.
4. **Two sources of truth.** The query cache is updated here while the socket may also insert the same message; order and duplicates diverge.
5. **No ordering by server sequence.** Appending to the end ignores the `seq` the server assigned.
6. **Unhandled rejection.** An error in `send` is never caught.

Fixed design: the composer calls `chat.sendText(conversationId, text)`, which writes the message and an outbox row in one transaction and returns the `localId`. The outbox worker sends with that ID as the idempotency key and updates the row with `seq`. The screen renders a live query from SQLite, so socket echoes and acknowledgements update the same row.

### Problem 2: Design the read receipt flow for a 500-member group

Each member's client must show "read by N" on the sender's messages, and the server must not be flooded.

#### Solution

- The reader's client tracks the highest `seq` visible on screen (viewability callback on the list) and sends `POST /read { upToSeq }` debounced by one second and only when the value increases. One request per reading session, not per message.
- The server stores one `read_up_to` per member per conversation and maintains, per message, nothing. It computes "read by N" counts lazily: for the sender's recent messages, the count of members whose watermark is at least that `seq`, cached and pushed as `receipt.aggregate { conversationId, counts: [{ seq, readBy }] }` at most every few seconds.
- The sender's client stores the aggregate in a small table and the bubble shows the count. Tapping opens a details screen that fetches the per-member list on demand.
- For 1:1, the same watermark is pushed to the other member directly and the bubble shows the double tick.

### Problem 3: The catch-up that froze the app

After a two-week holiday a user opens the app; it is unresponsive for four seconds, then fine. Traces show one long JS task in the sync engine. Fix it without changing the server.

#### Solution

The engine fetched with a large page size, decrypted and parsed everything, then applied it in one transaction while the first render also needed the JS thread. Fixes:

1. **Render first.** Show the conversation list from SQLite before catch-up starts; start catch-up after the first frame (`requestAnimationFrame` or a short timeout after mount).
2. **Page size 200, one transaction per page, yield between pages** with `await new Promise<void>((r) => setTimeout(r, 0))` so input and rendering interleave.
3. **Decrypt outside the transaction** and in batches; consider a batch decrypt method on the native module to cut JSI calls.
4. **Coalesce UI updates** from the database listener into one query after the burst, and wrap the conversation list re-sort in `startTransition`.
5. **Threshold reset:** if the backlog is above, for example, 5,000 events, skip historical events for inactive conversations and fetch only the latest page per conversation, then lazily fill history on open.
6. **Measure:** add a metric for catch-up duration and long tasks, broken down by backlog size.

## Recap

- SQLite is the single source of truth; socket, HTTP catch-up and push handlers write to it; the screen observes a paged live query.
- `localId` (UUID v7) for identity and idempotency; server `seq` per conversation for order; device cursor for gaps.
- Message row and outbox row in one transaction; FIFO per conversation, parallel across conversations; retries reuse the key.
- Socket in the foreground, push in the background, single-flight HTTP catch-up on every foreground and reconnect.
- Receipts are watermarks; typing and presence are ephemeral and flag-controlled.
- JavaScript owns product logic; native owns crypto, transfers, keys and the two push handlers, behind a narrow module.
- FlashList v2 with bottom anchoring, item types, stable keys and identity-preserving rows; keyboard and gestures on the UI thread.
- Protect the JS thread during catch-up: paging, short transactions, yielding, coalesced UI updates.
- OTA-safe: fingerprint runtime versions, additive migrations, native extension SQL treated as a contract.
- Measure send and delivery latency, stuck outbox items, gaps, decryption failures and crashes by update ID.
