---
title: "Design a Chat App: 1:1 and Group Messaging"
summary: Message IDs and ordering, the outbox send pipeline with optimistic UI, delivery and read receipts, WebSocket resume and gap filling, a drift schema with history pagination, media uploads, push and notification extensions, presence cost, end-to-end encryption, search and multi-device sync.
level: senior
tags: [system-design, chat, realtime, websocket, drift, offline, push-notifications, encryption]
checked: 2026-12-23
---

## Overview

> "Design a messaging app like WhatsApp or Slack. Users can chat one to one and in groups, send text, photos and videos, see when messages are delivered and read, and get notifications when the app is closed. It should feel instant and work on bad networks. Focus on the mobile client."

Chat is the classic mobile design prompt because it forces you to solve **local-first data** properly. The user expects a message they typed to appear instantly, survive the app being killed, arrive exactly once, in the right order, on every device of every recipient, even if they were in a lift when they pressed Send. Every one of those words maps to a mechanism: client IDs, an outbox, server sequence numbers, acknowledgements, resume tokens, gap filling and idempotent writes.

The core idea of a good answer: **the local database is the single source of truth for the UI; the network layer is a set of background workers that reconcile it with the server.** The UI never waits on the network to show something the user did.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption |
| --- | --- | --- |
| Is end-to-end encryption required? | Changes push, search, backup, multi-device and moderation | Design for E2EE as a later phase, keep it possible; discuss it explicitly |
| Maximum group size? | Fan-out cost of receipts, typing and presence | Groups up to 1,000 members; large channels out of scope |
| Multi-device? | Per-device delivery and read-state sync | Phone plus up to 4 linked devices |
| Message edit, delete, reactions, replies? | Event types beyond "new message" | Edit, delete for everyone and reactions are in scope as events |
| History retention? | Local storage and server pagination | Server keeps history; device keeps what the user has scrolled or synced, capped |
| Voice and video calls? | Entirely separate realtime media stack | Out of scope |

### Functional requirements

1. List of conversations sorted by last activity, with unread counts and previews.
2. Send and receive text in 1:1 and group conversations.
3. Send photos and videos with thumbnails and progress; download on demand.
4. Message states: pending, sent, delivered, read, failed with retry.
5. Typing indicators and online or last-seen presence for 1:1 chats.
6. Push notifications when the app is not in the foreground, grouped by conversation, with inline reply.
7. Search messages.
8. Works offline: read history, compose and queue messages.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Send latency, user perspective | Message visible in own chat under 50 ms after tap, regardless of network |
| Delivery latency | p95 under 500 ms sender to recipient when both are online |
| Exactly-once appearance | No duplicates after retries, reconnects or multiple delivery paths |
| Ordering | Same order for all participants in a conversation |
| Durability | A message accepted by the app is never lost, including on process death |
| Battery | No persistent socket in the background; push for wake-ups |
| Storage | User-visible storage manager; media cache capped and evictable |

### Back-of-envelope numbers

Assumptions for an average active user:

- Sends 40 messages per day, receives 150. Text body averages 60 to 100 bytes; with IDs, timestamps and metadata a message envelope is 300 to 500 bytes on the wire and in the database.
- One year of text for that user: about 190 messages per day times 365 times 0.5 KB, so **about 35 MB**. Text is cheap; you can keep years of it.
- Media dominates: a compressed photo is 150 to 400 KB, a 30 s video 3 to 8 MB. A user receiving 20 photos a day accumulates several GB a year, so **media needs eviction and auto-download policies**.
- A group of 1,000 members where everyone reads a message produces 1,000 read receipts for one message. **Receipts must be watermarks, not per-message events.**
- Typing indicators in a 1,000-member group would multiply every keystroke burst by 1,000. **Typing is throttled and disabled above a group size threshold.**
- Push payloads must fit in 4 KB on both APNs and FCM.

### Out of scope

Server storage design, spam and abuse ML, calls, large broadcast channels, payments inside chat.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["Flutter app"]
    UI["Conversation list and chat screens"]
    SH["State holders"]
    REPO["Message repository"]
    DB["drift DB: conversations, messages, outbox, receipts, FTS index"]
    OW["Outbox worker"]
    RC["Realtime client: WebSocket"]
    SYNC["Sync engine: resume and gap fill"]
    MU["Media pipeline: compress, thumbnail, upload"]
    PH["Push handler"]
    CR["Crypto: session store and keys"]
  end
  subgraph NATIVE["Native extensions"]
    NSE["iOS Notification Service Extension"]
    BGU["Background transfer: URLSession and WorkManager"]
  end
  UI --> SH --> REPO --> DB
  DB --> SH
  REPO --> OW --> RC
  RC --> SYNC --> DB
  MU --> BGU
  PH --> SYNC
  RC --> GW["Chat gateway"]
  GW --> MS["Message service and per-conversation sequencer"]
  MS --> PS["Push service"]
  PS --> APNS["APNs and FCM"]
  APNS --> NSE
  BGU --> MED["Media service and CDN"]
  CR --> KS["Key directory service"]
```

What to say while drawing:

- **The UI only observes the database.** Sending writes to the DB; receiving writes to the DB; the chat screen is a reactive query.
- **The outbox worker** sends queued messages over the socket when connected, or over HTTP as a fallback, and is woken by connectivity changes, app start and push.
- **The sync engine** owns "am I up to date?": resume tokens on reconnect, per-conversation gap detection, and catch-up fetches after a push.
- **Media** has its own pipeline because it is large, slow and must continue in the background.
- **The server assigns order**: a sequencer gives each message a monotonically increasing sequence number per conversation.

## How it works under the hood

### Message model and IDs

| Field | Who sets it | Purpose |
| --- | --- | --- |
| `id` (client message ID) | Sender's device, UUID v7 or ULID | Identity from the moment of creation; idempotency key; de-duplication |
| `conversationId` | Sender | Routing |
| `senderId`, `senderDeviceId` | Sender, verified by server from auth | Display, multi-device |
| `seq` | Server sequencer | Total order within the conversation; gap detection |
| `serverTime` | Server | Display timestamp shared by all participants |
| `createdAtLocal` | Sender's device | Ordering of the sender's own pending messages only |
| `kind` | Sender | text, image, video, file, system, edit, delete, reaction |
| `body` or `ciphertext` | Sender | Content, encrypted when E2EE |
| `attachments` | Sender after upload | Media IDs, sizes, dimensions, thumbnails, keys |
| `replyTo`, `editOf` | Sender | References by client message ID |

Why **client-generated IDs**: the message must exist, be renderable, be referenced (a reply to a pending message) and be retried before the server has ever seen it. UUID v7 and ULID are time-ordered, so they index well and sort roughly by creation time, but they are never used for cross-user ordering, because device clocks lie.

Why **server sequence numbers per conversation**: a single sequencer per conversation gives every participant the same order cheaply, and gaps in the sequence tell a client precisely what it missed. A global sequence across all conversations would be a scalability bottleneck; per-conversation sequences shard naturally.

For sync, the server also keeps a **per-user event log** (new message in conversation X, receipt watermark moved, conversation renamed) with its own per-user cursor. Reconnecting clients ask "give me events after cursor C", which is cheaper than checking every conversation.

### Send pipeline: outbox and optimistic UI

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Chat screen
  participant DB as Local DB
  participant OW as Outbox worker
  participant GW as Chat gateway
  U->>UI: taps Send
  UI->>DB: insert message pending and outbox row in one transaction
  DB-->>UI: stream emits, bubble shows with clock icon
  OW->>DB: read due outbox rows
  OW->>GW: send message with client id
  GW-->>OW: ack with seq and serverTime
  OW->>DB: set seq, status sent, delete outbox row
  DB-->>UI: bubble shows single tick
  GW-->>DB: delivered watermark later, through the sync engine
  DB-->>UI: bubble shows two ticks
```

Properties of this design:

1. **Atomic enqueue**: the message row and its outbox row are written in one transaction. Either both exist or neither does.
2. **Durability**: once the transaction commits, the message survives process death. On next launch the worker finds the outbox row.
3. **Idempotent server**: the server de-duplicates on `(senderId, clientMessageId)`. A retry after a lost ack returns the original `seq`.
4. **Per-conversation FIFO, cross-conversation parallel**: messages in one conversation are sent one at a time in enqueue order, so the server assigns sequence numbers in the order the user typed. Different conversations proceed in parallel, so one stuck conversation does not block others.
5. **Retry policy**: transient errors back off exponentially with jitter (1 s up to 60 s). Permanent errors (blocked by recipient, conversation deleted, message too large) mark the message `failed` with a reason and a manual retry button. After about 24 hours of transient failure, mark failed and tell the user. A manual retry reuses the same client ID, because an attempt that timed out may have reached the server.
6. **Pending messages render at the bottom** in local creation order, below all server-sequenced messages, until they get a sequence number.

> [!TIP]
> The outbox is a general pattern. Reactions, edits, deletes, read watermarks and "mark conversation as read" all go through the same outbox with their own idempotency keys. One mechanism, one set of tests, one set of metrics.

### Delivery and read receipts

| State | Meaning | Source |
| --- | --- | --- |
| Pending | In local outbox | Local |
| Sent | Server accepted and sequenced | Ack from server |
| Delivered | Reached at least one device of the recipient (1:1) or all members (group, optional) | Derived from the delivered watermark |
| Read | Recipient opened the conversation past this message | Derived from the read watermark |
| Failed | Permanent error or gave up retrying | Local |

The scalable design is **watermarks**: each member's device reports "delivered up to seq N" and "read up to seq M" for a conversation, where N is the highest sequence with no hole before it. The server stores two integers per member per conversation and fans out watermark changes. The client derives each message's state by comparing its `seq` with the watermarks.

In a 1,000-member group, per-message receipts would be 1,000 events per message; watermarks collapse that to one small update per member per reading session, and the sender's UI can show "read by 312" by counting watermarks at or above the message's `seq`. Large groups typically show detailed receipts only on demand ("Message info").

Read watermarks are sent **when messages are actually visible on screen**, debounced (for example 500 ms after scrolling settles), and only move forward.

> [!SENIOR]
> A senior answer generalises the pattern: anything that grows as messages times members (receipts, reactions counts, "seen by") should be stored as per-member state that only moves forward, and the per-message view should be derived. It turns an O(messages x members) fan-out into O(members), and it makes the state idempotent: replaying a watermark is harmless.

### Realtime: connection, resume and gap filling

While the app is in the foreground, one WebSocket carries:

- Downstream: new messages, edits, deletes, reactions, receipt watermarks, typing, presence, conversation metadata changes.
- Upstream: outbox sends (with acks), watermarks, typing.

Connection lifecycle:

1. **Connect** with the access token in a header, the device ID, and the last per-user sync cursor.
2. The server replays events after the cursor if it still has them in its log (for example the last few days), or replies `resync_required`, in which case the client fetches conversation snapshots page by page.
3. **Heartbeats** every 20 to 30 s; reconnect if no frame for about 45 s. Reconnect with exponential backoff and full jitter; reconnect immediately on network change.
4. **Each downstream event carries the per-user cursor**; the client persists the cursor in the same transaction that applies the event. That makes resume exact: what is in the DB is what the cursor says.
5. **Close the socket** a few seconds after going to the background. On iOS the app is suspended anyway; on Android keeping it open drains battery. Push takes over.

**Gap filling per conversation**: the client tracks the highest **contiguous** sequence number it has for each conversation. If it receives `seq = 105` while its contiguous high is 101, it stores 105, marks the range 102 to 104 as missing, and fetches it with `GET /conversations/{id}/messages?afterSeq=101&limit=...`. For a conversation that is new on this device, the marker starts at the `seq` of the first snapshot, not at 0, or the first message would trigger a download of the whole history. Gaps happen when a push arrives with one message while the socket was down, or when the server's replay log was trimmed.

### Ordering

- **Display order** is `seq` ascending for sequenced messages, then the user's own pending messages by local creation time.
- **Never sort by device timestamps across users.** Two phones with clocks a minute apart will interleave messages wrongly.
- When a pending message gets its `seq`, it may move up, above a message from someone else that arrived before the ack but was sequenced later. That is correct (everyone sees the same order) and rarely visible, because it needs someone else to send between the server accepting my message and my phone receiving the ack.
- Edits, deletes and reactions are events that **reference** a message by client ID; they do not change the referenced message's position.

### Local database and history pagination

Tables (drift on SQLite):

| Table | Key columns | Notes |
| --- | --- | --- |
| `conversations` | `id`, `title`, `lastSeq`, `contiguousSeq`, `lastPreview`, `lastActivityAt`, `unreadCount`, `readWatermark`, `muted` | Drives the conversation list; updated in the same transaction as messages |
| `messages` | `id` (client ID), `conversationId`, `seq` (nullable), `senderId`, `kind`, `body`, `status`, `serverTime`, `createdAtLocal` | Index on `(conversationId, seq)`; unique on that pair when not null |
| `outbox` | `id`, `messageId` or event payload, `conversationId`, `attempts`, `nextAttemptAt`, `lastError` | Processed by the worker |
| `attachments` | `id`, `messageId`, `mime`, `size`, `width`, `height`, `localPath`, `remoteId`, `uploadState`, `thumbnail` | Separate so media state changes do not rewrite messages |
| `members_watermarks` | `conversationId`, `userId`, `deliveredSeq`, `readSeq` | Derived message states |
| `sync_state` | `userCursor`, known gaps per conversation | Resume and gap filling |
| `messages_fts` | FTS5 virtual table on message text | Local search |

**History pagination** uses keyset on `seq`:

- Open a conversation: query the newest 50 messages locally and render immediately.
- Scroll up: query `seq < oldestLoadedSeq` limit 50 locally. If the local DB has fewer than requested, or the range overlaps a known gap, fetch `beforeSeq` from the server, insert, and the reactive query updates.
- Use a reversed list (`reverse: true`) so the newest message sits at the bottom and loading an older page at the far end does not move the reading position. A new message is inserted at index 0, which does shift the content for someone who has scrolled up, because Flutter measures the offset from the bottom: put messages that arrive meanwhile in a second sliver before the `center` sliver of a reversed `CustomScrollView`, or show a "new messages" button and insert them when the user returns to the bottom.
- Keep the query window bounded (for example last 200 loaded messages) and drop far-away pages from memory, not from the DB.

**Storage management**: text stays (cheap); media files are evicted LRU when the cache passes a user-configurable cap, keeping thumbnails so the chat still renders. Show a storage screen per conversation so users can free space.

### Media upload and download

Pipeline for an outgoing photo or video:

1. **Pick** with the system photo picker (no broad library permission needed for one-off picks).
2. **Process in an isolate**: resize photos to a maximum edge (for example 1,600 to 2,048 px), re-encode to JPEG or keep HEIC where the recipient supports it, strip EXIF location by default; generate a small thumbnail (about 10 to 20 KB) and a blurhash-style placeholder string for instant rendering. Video is transcoded natively (platform encoders are hardware accelerated) to a target bitrate.
3. **Create the message immediately** with a local attachment path, so the bubble shows with a progress ring.
4. **Encrypt** the file with a random per-file key when E2EE is on; the key travels inside the encrypted message, not to the media server.
5. **Upload** in chunks to a resumable endpoint (the tus protocol or a cloud provider's resumable or multipart upload). Chunks of a few MB; the server reports the committed offset so a resumed upload continues from there.
6. **Send the message** through the outbox once the upload reports a media ID. The message must not be sequenced before its media exists, or recipients get a broken bubble.

**Background uploads**: on iOS a background `URLSession` performs uploads from a file even when the app is suspended, and wakes the app when done. On Android, WorkManager runs the upload with network constraints, as a long-running worker with a foreground notification for large videos (or a user-initiated data transfer job on Android 14+). Flutter plugins such as `background_downloader` wrap these OS mechanisms; the important design point is that uploads are file-based and owned by the OS, not by a Dart `Future` that dies with the app.

**Downloads**: thumbnails come inline or with the message; full media downloads on tap or automatically based on settings (Wi-Fi only for videos by default, photos on cellular). Use the CDN with signed, expiring URLs; cache on disk with the LRU policy above.

### Push notifications

Two kinds of FCM message matter:

| Type | Android behaviour | iOS behaviour (via APNs) |
| --- | --- | --- |
| Notification message | System displays it when the app is in the background; the app cannot decrypt, rewrite or suppress it (FlutterFire still calls the Dart background handler, but the notification is already the system's) | Displayed by the system |
| Data message | Delivered to the app's handler (in Flutter, a background isolate handler) which can fetch and build a local notification | Silent background push with `content-available`; heavily throttled and not delivered if the user force-quit the app |

Design for chat:

- **Android**: send high-priority data messages, so the app can sync the conversation, decrypt, and post a notification it built itself (grouped by conversation with `MessagingStyle`, inline reply, mark-as-read actions). Use normal priority for non-urgent events, because Android may deprioritise apps whose high-priority messages do not result in a visible notification.
- **iOS**: send an alert push with `mutable-content: 1`. A **Notification Service Extension** (native Swift, a separate process with a short time budget and a tight memory limit) receives it, decrypts the payload or fetches the message, and rewrites title and body. Set `thread-id` so iOS groups by conversation. Silent pushes are only a hint because iOS throttles them.
- **De-duplicate**: the push carries conversation ID, seq and client message ID; if the socket already delivered it, the foreground app suppresses the banner.
- **Suppress** notifications for the conversation currently on screen; update badge counts from the server's unread total.
- **Payload size**: at most 4 KB, so long messages are truncated or fetched by the extension.

> [!NOTE]
> With E2EE the server cannot put message text in the push, so it sends ciphertext (or just an ID), and the device decrypts. On iOS that means the Notification Service Extension must access the crypto session store, which is why apps put keys in a shared Keychain access group and the session database in a shared app group container. The extension is native code: its memory limit leaves no room for a Flutter engine.

### Typing indicators and presence

These are the most expensive features per byte of value, so they get strict rules:

- **Typing**: send `typing` at most once every 3 to 5 s while the user types; receivers expire the indicator 6 to 8 s after the last event. Never persisted, never queued in the outbox, dropped when offline. Disabled in groups above a size threshold (for example 50 to 100), or shown as "several people are typing" with server-side aggregation.
- **Presence**: maintained by the gateway from socket connections, not by explicit client messages. Clients subscribe to presence only for conversations on screen (the open 1:1 chat or the visible part of the list), not for all contacts. Last-seen updates are coarse (to the minute) and respect privacy settings.
- **Cost reasoning**: one keystroke burst in a 1,000-member group could fan out to 1,000 sockets; that is why the threshold exists.

### End-to-end encryption at a high level

The widely used approach is the **Signal Protocol**:

1. **Identity and pre-keys**: each device generates a long-term identity key pair, a signed pre-key and a batch of one-time pre-keys, and uploads the public parts to a key directory service.
2. **Session setup**: to message a device for the first time, the sender fetches that device's key bundle and runs an asynchronous key agreement (X3DH, and in newer versions a post-quantum variant called PQXDH), which works even if the recipient is offline.
3. **Double Ratchet**: every message advances a symmetric ratchet, and every round trip advances a Diffie-Hellman ratchet. This gives **forward secrecy** (old messages stay safe if a key leaks later) and **post-compromise security** (the session heals after a compromise).
4. **Groups**: either pairwise encryption to every member device (simple, expensive for large groups) or **Sender Keys**, where each sender distributes a group sending key once over pairwise sessions and then encrypts each group message once. The **MLS** standard (RFC 9420) is designed for large groups with efficient membership changes.
5. **Multi-device**: every device has its own identity. The sender encrypts each message for every device of every recipient, and for its own other devices.
6. **Verification**: safety numbers or QR codes let users verify identity keys out of band; key changes are shown in the chat.

Client implications: use a vetted library (for example libsignal through FFI) instead of writing crypto; store keys in Keychain or Keystore and session state in an encrypted DB; search, link previews and moderation must work on the device; backups must be encrypted with a user-held key; and the server still sees metadata (who talks to whom and when) unless you invest in metadata protection.

### Search

- **Local full-text search** with SQLite FTS5 through drift: a virtual table indexed on message text, updated in the same transaction as inserts, edits and deletes.
- Tokenisation matters: the default tokenizer splits on whitespace and punctuation, which is poor for Chinese, Japanese and Thai; consider a trigram tokenizer or n-gram indexing for those locales.
- Search only covers what is on the device; with E2EE, that is the only option. Without E2EE, add server search for older history and merge results.
- Run queries off the UI isolate if the index is large; show results grouped by conversation and jump to the message by loading a page around its `seq`.

### Multi-device sync

- Each device has its own socket, push token and sync cursor; the server's per-user event log is consumed independently by each device.
- **Read state** is shared: reading on the laptop moves the read watermark, which the server fans out to the phone, which clears its notifications and unread badge.
- Messages sent from one device appear on the user's other devices as normal events (sender's own device ID lets the UI mark them as "you").
- **New device history**: without E2EE, page history from the server on demand. With E2EE, history either comes from a direct device-to-device transfer or from an encrypted backup; otherwise the new device starts empty, which must be explained to users.
- Device list changes are visible security events.

### Observability

| Metric | Why |
| --- | --- |
| Send success rate and time to ack (p50, p95) | The core user promise |
| End-to-end latency (sender enqueue to recipient display), sampled | Detects gateway or fan-out problems |
| Outbox depth and age of oldest pending item | Stuck sends, per app version |
| Reconnects per foreground hour, time disconnected | Network layer health |
| Gap fills per session and `resync_required` rate | Replay log sizing, sync bugs |
| Push received to notification displayed, decrypt failures in the extension | Notification reliability |
| DB size and media cache size percentiles | Storage complaints before they happen |
| Duplicate detection count | Proves idempotency is working, alerts when it spikes |

### Testing and rollout

- Unit tests for the sync engine with a fake server that can drop, duplicate, reorder and delay events; assert the DB converges to the same state.
- Property-based style tests: random sequences of send, receive, disconnect and restart, checking invariants (no duplicates, ordered by seq, no message lost).
- Migration tests for every drift schema version.
- Integration tests with Patrol for notification permission, receiving a push and tapping it into the right conversation.
- Rollout: protocol changes negotiated by capability; new message kinds rendered as "update the app to see this message" on old clients; staged rollout and kill switches for typing, presence and media auto-download.

## Code examples

### drift schema

```dart
import 'package:drift/drift.dart';

part 'chat_database.g.dart';

// Delivered and read are derived from the member watermarks, not stored here.
enum MessageStatus { pending, sent, failed }

class Conversations extends Table {
  TextColumn get id => text()();
  TextColumn get title => text()();
  IntColumn get lastSeq => integer().withDefault(const Constant(0))();
  // Highest seq with no hole before it; starts at the first snapshot's lastSeq.
  IntColumn get contiguousSeq => integer().withDefault(const Constant(0))();
  IntColumn get readWatermark => integer().withDefault(const Constant(0))();
  IntColumn get unreadCount => integer().withDefault(const Constant(0))();
  TextColumn get lastPreview => text().nullable()();
  DateTimeColumn get lastActivityAt => dateTime().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

// Unique, but SQLite lets any number of rows with a NULL seq coexist.
@TableIndex(
  name: 'idx_messages_conversation_seq',
  columns: {#conversationId, #seq},
  unique: true,
)
class Messages extends Table {
  TextColumn get id => text()(); // client message ID, UUID v7
  TextColumn get conversationId => text().references(Conversations, #id)();
  TextColumn get senderId => text()();
  IntColumn get seq => integer().nullable()(); // null until the server acks
  TextColumn get kind => text()(); // text, image, video, system, ...
  TextColumn get body => text().nullable()();
  // textEnum stores the name, so reordering the enum cannot corrupt data.
  TextColumn get status => textEnum<MessageStatus>()();
  DateTimeColumn get createdAtLocal => dateTime()();
  DateTimeColumn get serverTime => dateTime().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

class OutboxItems extends Table {
  IntColumn get id => integer().autoIncrement()(); // FIFO order
  TextColumn get messageId => text().references(Messages, #id)();
  TextColumn get conversationId => text()();
  IntColumn get attempts => integer().withDefault(const Constant(0))();
  DateTimeColumn get nextAttemptAt => dateTime()();
  TextColumn get lastError => text().nullable()();
}

@DriftDatabase(tables: [Conversations, Messages, OutboxItems])
class ChatDatabase extends _$ChatDatabase {
  ChatDatabase(super.executor);

  @override
  int get schemaVersion => 1;

  /// Newest first, pending (unsequenced) messages before everything else,
  /// for a reversed list where index 0 is the bottom of the screen.
  Stream<List<Message>> watchLatest(String conversationId, {int limit = 50}) {
    final query = select(messages)
      ..where((m) => m.conversationId.equals(conversationId))
      ..orderBy([
        (m) => OrderingTerm.desc(m.seq.isNull()),
        (m) => OrderingTerm.desc(m.seq),
        (m) => OrderingTerm.desc(m.createdAtLocal),
        // drift stores DateTime in whole seconds by default, so break ties by insertion.
        (m) => OrderingTerm.desc(m.rowId),
      ])
      ..limit(limit);
    return query.watch();
  }

  /// Keyset pagination for scrolling up.
  Future<List<Message>> olderThan(String conversationId, int beforeSeq,
      {int limit = 50}) {
    final query = select(messages)
      ..where((m) =>
          m.conversationId.equals(conversationId) &
          m.seq.isSmallerThanValue(beforeSeq))
      ..orderBy([(m) => OrderingTerm.desc(m.seq)])
      ..limit(limit);
    return query.get();
  }

  /// Message row and outbox row commit together or not at all.
  Future<void> enqueueText({
    required String id,
    required String conversationId,
    required String senderId,
    required String text,
  }) {
    final now = DateTime.now();
    return transaction(() async {
      await into(messages).insert(MessagesCompanion.insert(
        id: id,
        conversationId: conversationId,
        senderId: senderId,
        kind: 'text',
        body: Value(text),
        status: MessageStatus.pending,
        createdAtLocal: now,
      ));
      await into(outboxItems).insert(OutboxItemsCompanion.insert(
        messageId: id,
        conversationId: conversationId,
        nextAttemptAt: now,
      ));
      // The conversation's preview and lastActivityAt are updated here too.
    });
  }

  /// Server ack: assign order, mark sent, remove from the outbox.
  Future<void> markSent(String id, int seq, DateTime serverTime) {
    return transaction(() async {
      await (update(messages)..where((m) => m.id.equals(id))).write(
        MessagesCompanion(
          seq: Value(seq),
          serverTime: Value(serverTime),
          status: const Value(MessageStatus.sent),
        ),
      );
      await (delete(outboxItems)..where((o) => o.messageId.equals(id))).go();
    });
  }
}
```

### Outbox worker: FIFO per conversation, parallel across conversations

```dart
import 'dart:async';
import 'dart:math';

sealed class SendResult {
  const SendResult();
}

final class Acked extends SendResult {
  const Acked(this.seq, this.serverTime);
  final int seq;
  final DateTime serverTime;
}

final class TransientFailure extends SendResult {
  const TransientFailure(this.reason);
  final String reason;
}

final class PermanentFailure extends SendResult {
  const PermanentFailure(this.reason);
  final String reason;
}

abstract interface class MessageTransport {
  /// Sends over the socket if connected, otherwise HTTP. The server
  /// de-duplicates by client message ID, so calling twice is safe.
  Future<SendResult> send(String messageId);
}

typedef OutboxEntry = ({
  int id,
  String messageId,
  String conversationId,
  int attempts,
  DateTime nextAttemptAt,
});

abstract interface class OutboxStore {
  Future<Set<String>> conversationsWithPending();
  /// The conversation's oldest outbox entry, due or not.
  Future<OutboxEntry?> head(String conversationId);
  Future<void> markSent(String messageId, int seq, DateTime serverTime);
  Future<void> reschedule(int outboxId, int attempts, DateTime next, String error);
  /// Marks the message failed AND removes its outbox entry, so a permanent
  /// failure does not block the rest of the conversation's queue.
  Future<void> markFailed(String messageId, String reason);
}

class OutboxWorker {
  OutboxWorker(this._store, this._transport);

  final OutboxStore _store;
  final MessageTransport _transport;
  final _random = Random();
  final _busy = <String>{};
  final _kickedAgain = <String>{};

  /// Call on enqueue, on reconnect, on app start and after a push. Each
  /// conversation drains on its own, so a slow one does not hold up the rest.
  Future<void> kick() async {
    final drains = <Future<void>>[];
    for (final id in await _store.conversationsWithPending()) {
      if (_busy.add(id)) {
        drains.add(_drain(id));
      } else {
        _kickedAgain.add(id); // its drain looks once more before it ends
      }
    }
    await Future.wait(drains);
  }

  Future<void> _drain(String conversationId) async {
    try {
      while (true) {
        _kickedAgain.remove(conversationId);
        // Only the head of the queue may be sent, and only when it is due. A
        // later message never overtakes an earlier one that is waiting out
        // its backoff, which preserves typed order.
        final head = await _store.head(conversationId);
        if (head == null || head.nextAttemptAt.isAfter(DateTime.now())) {
          // A message enqueued during the query above would otherwise be missed.
          if (_kickedAgain.contains(conversationId)) continue;
          return;
        }
        await _process(head);
      }
    } finally {
      _busy.remove(conversationId);
    }
  }

  Future<void> _process(OutboxEntry item) async {
    SendResult result;
    try {
      result = await _transport.send(item.messageId);
    } catch (e) {
      result = TransientFailure('$e'); // unknown outcome: retry with the same ID
    }
    switch (result) {
      case Acked(:final seq, :final serverTime):
        await _store.markSent(item.messageId, seq, serverTime);
      case PermanentFailure(:final reason):
        await _store.markFailed(item.messageId, reason);
      case TransientFailure(:final reason):
        final attempts = item.attempts + 1;
        // Cap the exponent too: 2^63 overflows after enough retries.
        final capSeconds = min(60, pow(2, min(attempts, 6)).toInt());
        final next = DateTime.now()
            .add(Duration(milliseconds: _random.nextInt(capSeconds * 1000) + 1));
        await _store.reschedule(item.id, attempts, next, reason);
    }
  }
}
```

> [!NOTE]
> A drain ends when its conversation has nothing due right now; a rescheduled item is picked up by the next `kick`. A production worker also sets a timer for the earliest `nextAttemptAt`, and when the network returns it clears the backoff before it kicks, so backoff waits do not depend on the user doing something.

### Applying incoming messages with gap detection

```dart
final class IncomingMessage {
  const IncomingMessage({
    required this.id,
    required this.conversationId,
    required this.seq,
    required this.senderId,
    required this.body,
    required this.serverTime,
  });

  final String id;
  final String conversationId;
  final int seq;
  final String senderId;
  final String? body;
  final DateTime serverTime;
}

abstract interface class SyncStore {
  Future<int> contiguousSeq(String conversationId);
  /// Upsert by client ID; the echo of my own pending message marks it sent.
  Future<void> upsert(IncomingMessage message);
  /// Advance the contiguous marker while the next seq is present locally.
  Future<void> advanceContiguous(String conversationId);
}

abstract interface class HistoryApi {
  /// The oldest missing messages first; may return fewer than asked (page limit).
  Future<List<IncomingMessage>> range(String conversationId,
      {required int afterSeq, required int upToSeq});
}

class IncomingApplier {
  IncomingApplier(this._store, this._api);

  final SyncStore _store;
  final HistoryApi _api;
  final _fillsInFlight = <String, Future<bool>>{};

  /// Throws if a fill fails (offline, 5xx). The message is stored by then and
  /// the marker has not moved, so the next event or reconnect tries again.
  Future<void> apply(IncomingMessage message) async {
    final id = message.conversationId;
    await _store.upsert(message); // duplicates are harmless upserts
    await _store.advanceContiguous(id);
    // Still below message.seq means a hole. Fetch it once per conversation even
    // if several messages arrive meanwhile, then look again: a fill that was
    // already running may have stopped below this message.
    while (await _store.contiguousSeq(id) < message.seq) {
      final running = _fillsInFlight[id];
      if (running != null) {
        await running;
        continue;
      }
      final fill = _fill(id, upToSeq: message.seq - 1).whenComplete(() {
        // Braces matter: `=> _fillsInFlight.remove(id)` would return the fill
        // itself, and whenComplete would then wait for it for ever.
        _fillsInFlight.remove(id);
      });
      _fillsInFlight[id] = fill;
      if (!await fill) return; // the server has nothing more to give
    }
  }

  /// Fetches one page of the hole. Returns false if that made no progress.
  Future<bool> _fill(String conversationId, {required int upToSeq}) async {
    final from = await _store.contiguousSeq(conversationId);
    final missing =
        await _api.range(conversationId, afterSeq: from, upToSeq: upToSeq);
    for (final m in missing) {
      await _store.upsert(m);
    }
    await _store.advanceContiguous(conversationId);
    return await _store.contiguousSeq(conversationId) > from;
  }
}
```

### Throttled typing indicator

```dart
import 'dart:async';

/// Sender side: at most one "typing" event every [minInterval].
class TypingSender {
  TypingSender(this._emit, {this.minInterval = const Duration(seconds: 4)});

  final void Function() _emit;
  final Duration minInterval;
  DateTime? _lastSent;

  void onTextChanged(String text) {
    if (text.trim().isEmpty) return;
    final now = DateTime.now();
    final last = _lastSent;
    if (last == null || now.difference(last) >= minInterval) {
      _lastSent = now;
      _emit(); // fire and forget, never queued in the outbox
    }
  }

  void onMessageSent() => _lastSent = null;
}

/// Receiver side: indicator expires unless refreshed.
class TypingTracker {
  TypingTracker({this.ttl = const Duration(seconds: 7)});

  final Duration ttl;
  final _timers = <String, Timer>{};
  final _controller = StreamController<Set<String>>.broadcast();

  Stream<Set<String>> get typingUsers => _controller.stream;

  void onTyping(String userId) {
    _timers[userId]?.cancel();
    _timers[userId] = Timer(ttl, () => _remove(userId));
    _controller.add(_timers.keys.toSet());
  }

  // A real message from the user also clears their indicator.
  void onMessageFrom(String userId) => _remove(userId);

  void _remove(String userId) {
    final timer = _timers.remove(userId);
    if (timer == null) return; // was not typing
    timer.cancel();
    _controller.add(_timers.keys.toSet());
  }

  void dispose() {
    for (final t in _timers.values) {
      t.cancel();
    }
    _controller.close();
  }
}
```

### Background push handler (Android data messages)

```dart
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

// Must be a top-level function. It runs in a separate background isolate,
// so no providers, widgets or in-memory app state are available here.
@pragma('vm:entry-point')
Future<void> onBackgroundMessage(RemoteMessage message) async {
  await Firebase.initializeApp();
  final conversationId = message.data['conversation_id'];
  final seq = int.tryParse(message.data['seq'] ?? '');
  if (conversationId == null || seq == null) return;

  // Open the database in this isolate, fetch anything missing up to `seq`,
  // decrypt if needed, then show a grouped local notification. Keep the work
  // short: the OS gives a data message handler limited time. drift streams in the
  // UI isolate do not see this isolate's writes unless both share one connection
  // (shareAcrossIsolates), so otherwise refresh the queries on resume.
  // await BackgroundSync.open().catchUp(conversationId, upToSeq: seq);
  // await ChatNotifications.showForConversation(conversationId);
}

Future<void> configurePush() async {
  FirebaseMessaging.onBackgroundMessage(onBackgroundMessage);
}
```

### Conversation screen state with Riverpod

```dart
import 'package:flutter_riverpod/flutter_riverpod.dart';

final chatDatabaseProvider = Provider<ChatDatabase>(
  (ref) => throw UnimplementedError('overridden at startup'),
);

// One reactive query per open conversation; disposed when the screen closes.
final conversationMessagesProvider =
    StreamProvider.autoDispose.family<List<Message>, String>((ref, conversationId) {
  final db = ref.watch(chatDatabaseProvider);
  return db.watchLatest(conversationId, limit: 50);
});
```

## Pitfalls and interview traps

> [!TRAP]
> **Ordering by timestamps.** Sorting by `createdAt` from devices interleaves messages wrongly whenever clocks differ, and they always differ. Order comes from the server sequence per conversation; the device timestamp only orders the user's own pending messages.

> [!TRAP]
> **"The UI calls the API and shows the message when the request succeeds."** That makes sending feel slow, loses messages when the app is killed, and breaks offline. Write to the local DB and outbox first, render from the DB, and reconcile in the background.

> [!TRAP]
> **Per-message read receipts in groups.** A read event per message per member is quadratic noise. Use per-member watermarks ("read up to seq N") and derive message states.

> [!TRAP]
> **Keeping the WebSocket open in the background for instant delivery.** iOS suspends the app and its sockets; Android drains battery and may be restricted. Close the socket in the background and rely on push plus catch-up sync on resume.

> [!WARNING]
> **Sending the message before its media is uploaded.** Recipients get a bubble pointing at nothing, and a failed upload leaves a permanent broken message. Upload first, then sequence the message that references the uploaded media ID.

Other common misses:

- Using the server message ID as the only identity, so retries create duplicates.
- Trusting a push to contain the message (payloads are truncated, pushes are dropped).
- Forgetting that the iOS Notification Service Extension has to be native code, not Dart.
- Unbounded media cache and no storage manager.
- Typing indicators queued in the outbox and delivered minutes later.

## Interview questions

### Q1. Why generate message IDs on the client?

Because the message has to exist before the server knows about it: it renders instantly, can be replied to, edited or retried, and survives process death. A client-generated ID (UUID v7 or ULID, which are time-ordered and index well) is the identity from creation and doubles as the idempotency key: the server de-duplicates on sender plus client ID, so retries after lost acks never create duplicates. The server still assigns its own sequence number for ordering, so I get identity from the client and order from the server.

### Q2. How do you guarantee messages appear in the same order for everyone?

A sequencer on the server assigns a strictly increasing sequence number per conversation when it accepts a message, and every client displays sequenced messages by that number. Device clocks are never used across users. The sender's own unsequenced messages sit at the bottom in local creation order until their acks arrive; the outbox sends one message at a time per conversation so the server sequences them in typing order. Edits and reactions reference messages and do not change their position.

### Q3. Walk me through what happens when I send a message in a lift with no signal.

The tap inserts the message as pending and an outbox row in one transaction; the reactive query shows the bubble with a clock icon immediately. The outbox worker tries, fails with a transient error, and schedules a retry with exponential backoff and jitter. If I close the app, the rows are still on disk. When the network comes back, the connectivity listener clears the backoff and kicks the worker, it sends with the same client ID, receives the ack with a sequence number, and marks the message sent in the same transaction that removes the outbox row. If something in between delivered it already, the server returns the original sequence number.

### Q4. How do you implement delivered and read receipts efficiently?

As watermarks per member per conversation: "delivered up to seq N" and "read up to seq M". Devices report them when messages are received and when they become visible on screen (debounced), the server stores two integers per member and fans out changes, and the sender's client derives each message's tick state by comparing its sequence with the watermarks. In a 1,000-member group that is one update per member per reading session instead of one per member per message, and "read by 312" is a count of watermarks at or above that sequence.

### Q5. How does the client know it missed messages, and how does it recover?

Two levels. Globally, every event carries a per-user sync cursor that I persist in the same transaction that applies the event; on reconnect I send it and the server replays what I missed or tells me to resync. Per conversation, I track the highest contiguous sequence I have; receiving a sequence beyond it means a hole, so I fetch that range from the history endpoint, once per conversation even if more messages arrive meanwhile, and check again when the fetch ends. Pushes that arrive while the socket is down trigger the same catch-up.

### Q6. What does your local schema look like and how do you paginate history?

Conversations, messages, outbox, attachments, member watermarks, sync state and an FTS5 table, in drift. Messages are keyed by client ID with an index on conversation and sequence. Opening a chat renders the newest 50 from the DB immediately; scrolling up uses keyset pagination on sequence locally and falls back to the server when the local range is short or overlaps a known gap. The list is reversed so older pages load without moving the reading position; while the user is scrolled up, new messages go into a sliver before the `center` one or wait behind a "new messages" button, because inserting at index 0 shifts the content. Only a bounded window stays in memory.

### Q7. How do you upload a 200 MB video reliably?

Compress first, natively, to a target bitrate, which usually removes most of the size. Then a resumable chunked upload: the server tracks the committed offset, so after any interruption the client asks for the offset and continues. The upload is file-based and handed to the OS: a background URLSession on iOS and WorkManager with a foreground notification, or a user-initiated data transfer job on newer Android, so it continues when the app is backgrounded. The message referencing the media is sequenced only after the upload completes; the bubble shows progress from the local attachment row meanwhile.

### Q8. Data messages or notification messages for chat push?

On Android, high-priority data messages, so my code can sync, decrypt and build a proper conversation-grouped notification with reply actions; in Flutter that handler runs in a background isolate. On iOS, an alert push with `mutable-content` processed by a Notification Service Extension written in Swift, which decrypts or fetches content within a short time and memory budget, because silent pushes are throttled and not reliable for user-visible messages. Either way the push is a hint: it carries IDs and sequence numbers, the app de-duplicates with socket delivery, and opening the app triggers a full catch-up.

### Q9. How expensive are typing indicators and presence, and how do you limit them?

Expensive relative to their value, because they fan out to every member and are triggered by keystrokes. I throttle typing to one event every few seconds with a short expiry on the receiver, never persist or queue it, and disable or aggregate it above a group size threshold. Presence comes from socket connections on the server rather than client heartbeats, clients subscribe only to conversations on screen, and last-seen is coarse and privacy controlled.

### Q10. Explain end-to-end encryption in a chat app at a level a mobile lead should know.

Each device has an identity key and uploads signed and one-time pre-keys to a directory. To start a session, the sender fetches the recipient device's bundle and runs an asynchronous key agreement (X3DH or its post-quantum successor PQXDH), then the Double Ratchet derives a new key for every message, giving forward secrecy and post-compromise security. Groups use pairwise fan-out or Sender Keys, and MLS is the standard for large groups. Each device of each participant is a separate recipient. On the client this means a vetted library through FFI, keys in Keychain or Keystore, decryption in the iOS notification extension, local-only search, and encrypted backups. The server still sees metadata.

### Q11. How do you implement search?

Locally with SQLite FTS5 through drift, maintained in the same transactions that insert, edit and delete messages, so it never drifts from the data. I would check the tokenizer for languages without spaces and use trigram or n-gram indexing there. Results group by conversation, and tapping one loads a page of history around that sequence. Without E2EE I can add server search for history not on the device and merge results; with E2EE, local is the only option, which is a product trade-off to state.

### Q12. How does multi-device sync work?

Every device is an independent client with its own socket, push token and cursor into the per-user event log. Messages I send from one device arrive on my other devices as ordinary events. Read watermarks are per user, so reading on the laptop clears the phone's badge and notifications. A new device pulls history from the server without E2EE; with E2EE it needs a device-to-device transfer or an encrypted backup. With E2EE, senders also encrypt for every device of every recipient, so the device list is security relevant and changes are shown to users.

### Q13. What would you measure to know the chat is healthy?

Send success rate and time to ack, sampled end-to-end latency from sender enqueue to recipient display, outbox depth and the age of the oldest pending item by app version, reconnects and time disconnected per foreground hour, gap fills and resync rates, push-to-notification latency and extension decrypt failures, duplicates caught by de-duplication, and DB and media cache size percentiles. Alerts on the oldest pending age and on send success are the two that catch most real incidents.

### Q14. What changes if groups grow to 100,000 members?

It stops being a group and becomes a channel. Fan-out on write to every member's inbox becomes too expensive, so the server switches to fan-out on read: members pull from the channel's log. Receipts become aggregate counts, typing and presence disappear, push becomes a digest or mention-only, and sending is restricted to admins. On the client, the channel behaves more like a feed with cursor pagination than like a chat, and E2EE with pairwise or sender keys no longer fits, which is why large public channels are usually not end-to-end encrypted.

## Recap

- Local DB is the single source of truth; the UI renders queries; networking reconciles in the background.
- Client-generated time-ordered IDs for identity and idempotency; server per-conversation sequence for order.
- Outbox: message and outbox row in one transaction; FIFO per conversation, parallel across conversations; idempotent server.
- Receipts as per-member watermarks, never per-message events in groups.
- WebSocket in the foreground with heartbeats, backoff with jitter, a persisted per-user cursor for resume, and per-conversation gap filling.
- drift schema with keyset pagination on sequence, reversed list, bounded memory window, LRU media eviction.
- Media: compress in isolates or natively, resumable chunked upload owned by the OS, send the message after the upload.
- Push: Android data messages handled in a background isolate; iOS Notification Service Extension in Swift; push is a hint, not the data.
- Typing and presence are throttled, ephemeral and limited by group size.
- E2EE: Signal Protocol, per-device sessions, Sender Keys or MLS for groups, local search, encrypted backups.
