---
title: Design an Offline-First Notes App
summary: A Keep-style notes app on Android phones, tablets and ChromeOS that works offline for weeks and syncs across devices, with Room as the single source of truth, field-level change tracking with hybrid logical clocks, a WorkManager sync engine under Doze and job quotas, conflicts and tombstones, attachments, FTS search, reminders under exact-alarm rules, Glance widgets, encrypted notes and the Auto Backup trap.
level: senior
tags: [android, kotlin, system-design, offline-first, sync, room, workmanager, fcm, conflict-resolution, glance]
checked: 2026-12-23
---

## Overview

> "Design a notes app like Google Keep. Users write notes and checklists on Android phones, tablets and Chromebooks, and on the web. Everything must work offline, on a week-long trip with no signal, and appear on the other devices when they reconnect. Notes can have photos and reminders, can be shared with another person, and there is a home screen widget. Walk me through the Android client."

There is no map, no video, no payment. What makes this hard is that **the device is where data is written**, possibly on three devices at once with nobody online to arbitrate. The interviewer is checking whether you can turn that into decisions: what the local schema looks like, how you know what changed, how two offline edits of one note merge, what a delete means when another device edited the same note, how sync runs under Doze, App Standby buckets and Android 16 job quotas, and how a widget, a share sheet and a reminder all write the same data safely.

The core idea to state early: **Room is the only source of truth the UI reads. Every write is local first and records what changed in the same transaction. Sync is a background protocol, run by WorkManager, that moves those changes through the server, and conflict resolution is a deliberate per-field policy rather than an accident of whoever uploaded last.**

Offline-First & Sync in the Networking & Data section owns the generic mechanics (read and write paths, the outbox, delta sync, a three-way merge example). This page applies them to a full product and adds what a system design round expects on top: clocks, tombstone retention, attachments, search, reminders, widgets, encryption, backup and schema evolution across app versions.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Android only, or also web and iOS? | Cross-platform rules out platform sync services; the protocol must be portable | Own backend, Android first, web and iOS as other clients of the same protocol |
| Real-time co-editing or "share and both can edit"? | Co-editing needs CRDTs on the body; occasional edits can use field merge | Shared notes with occasional concurrent edits |
| How long offline? | Weeks offline means large local change sets and tombstones that may expire | Up to a few weeks; longer means a full resync |
| Note and attachment sizes? | Room's 2 MB `CursorWindow` limit per row read, upload strategy | Bodies up to about 500 KB of text; attachments up to 50 MB |
| End-to-end encryption? | Rules out server-side search and server-side merge | Optional "locked notes" with a passphrase; other notes encrypted in transit and at rest on the server |
| Reminders? | Exact alarm permissions, rescheduling after reboot, duplicates across devices | Time-based reminders that fire on every signed-in device and dismiss everywhere |
| Minimum Android version? | Photo picker, exact alarm rules, `ProgressStyle`, data extraction rules | minSdk 26, targetSdk 36 |

### Functional requirements

1. Create, edit, pin, archive, label, colour and delete notes; checklists with reorderable items; trash with 30-day restore.
2. Everything works offline, including search and opening downloaded attachments.
3. Changes reach the user's other devices within seconds when both are online, and eventually after reconnecting.
4. Attach photos from the photo picker or camera; capture text shared from other apps.
5. Full-text search across titles, bodies and checklist items, offline.
6. Share a note with another user; both can edit.
7. Time reminders; a home screen widget with pinned notes and tickable checklists; app shortcuts.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Data loss | Zero: no user edit is silently discarded, including in conflicts and after process death |
| Local write latency | Keystroke path never blocks the main thread; persisted within about 300 ms of a pause |
| Cold start to note list | Under 1 s on a mid-range phone, from Room only |
| Propagation when both devices are online | p95 under 5 s from save to visible on the other device while it is in the foreground |
| Battery | No polling loops; background sync only through WorkManager and FCM; batched uploads |
| Storage | Text store tens of MB for heavy users; attachments cached with eviction |

### Back-of-envelope numbers

- 10 million monthly users, 2 to 3 devices each. A heavy user has 5,000 notes averaging 2 KB: about 10 MB of text plus metadata and FTS index.
- **Typing is chatty.** Persisting on each pause gives a write every few seconds; syncing each would be hundreds of requests an hour. Persist locally on pause (debounced 300 ms), sync at most every few seconds while active, and **coalesce** so only the latest state of each changed note travels.
- Attachments: heavy users have several GB. Not everything can live on every device, so originals download on demand and are evicted; thumbnails stay.
- Server: 10 million users times about 20 sync rounds a day is 200 million calls a day, roughly 2,300 a second on average. Modest, as long as the client does not multiply it with chatty sync.
- WorkManager's periodic work has a 15-minute minimum interval, and execution is deferred under Doze and bucket limits, so periodic sync is a safety net, never the main trigger.

### Out of scope

Rich text layout internals, handwriting, server storage and sharding, the server search index for the web client. Named as boxes.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["Android app process"]
    UI["Compose screens: list, editor, search"] --> VM["ViewModels"]
    WID["Glance widget and app shortcuts"] --> REPO
    SHARE["Share target activity"] --> REPO
    VM --> REPO["NotesRepository: local-first writes"]
    REPO --> DB["Room: notes, items, FTS, outbox, sync state"]
    REPO --> FILES["Attachment store: filesDir and cacheDir"]
    SCHED["SyncScheduler"] --> WM["WorkManager"]
    WM --> SW["SyncWorker: push, then pull"]
    WM --> AW["AttachmentWorker: resumable uploads"]
    SW --> DB
    AW --> FILES
    FCMS["FirebaseMessagingService"] --> SCHED
    REM["ReminderScheduler: AlarmManager"] --> DB
  end
  subgraph BACKEND["Backend"]
    API["Sync API: mutations and change feed"] --> STORE["Notes store with revisions"]
    BLOB["Blob storage with resumable uploads"]
    PUSH["Push: FCM tickles"]
    STORE --> PUSH
  end
  SW --> API
  AW --> BLOB
  PUSH --> FCMS
```

What to say while drawing:

- **Every writer goes through `NotesRepository`**: the editor, the widget, the share target, a notification action, a Quick Settings tile. They are all in one process on Android, so unlike iOS app extensions there is no shared container problem, but there are still concurrent writers, and Room transactions are what keep them correct.
- **Room holds both the data and the sync bookkeeping**: per-note sync state, the outbox, the server cursor. A write and its "needs upload" record commit together or not at all.
- **WorkManager runs sync** because it survives process death and reboots, respects constraints, and is the platform's sanctioned path for deferrable background work. Foreground sync triggers just enqueue the same unique work.
- **FCM carries a tickle, not data**: "your notes changed", which enqueues a pull. The payload never holds note content.

### Module breakdown

| Gradle module | Owns |
| --- | --- |
| `:core:model` | `Note`, `ChecklistItem`, `Hlc`, merge policy (pure Kotlin, multiplatform-ready) |
| `:core:database` | Room database, entities, DAOs, FTS, migrations and migration tests |
| `:core:sync` | Protocol DTOs, `SyncWorker`, `SyncScheduler`, conflict handling |
| `:core:attachments` | File store, thumbnails, `AttachmentWorker`, eviction |
| `:feature:list`, `:feature:editor`, `:feature:search` | Screens and ViewModels |
| `:feature:widget`, `:feature:reminders`, `:feature:share` | Glance widget, alarms and notifications, share target |

The merge policy and clock live in a pure Kotlin module with no Android dependency, so they are unit-tested exhaustively and can be shared with a KMP iOS client later.

## How it works under the hood

### Data model

| Table | Key columns | Purpose |
| --- | --- | --- |
| `notes` | `id` (client UUID), `title`, `body`, `colour`, `pinned`, `archived`, `deletedAt`, per-field clocks, `serverVersion`, `baseBody`, `syncState`, `extras` | The note and everything sync needs |
| `checklist_items` | `id`, `noteId`, `text`, `checked`, `position` (fractional index string), clocks, `deletedAt` | Items are rows, so two devices editing different items never conflict |
| `notes_fts` | FTS4 over `title`, `body` with `contentEntity = notes` | Offline search without duplicating text |
| `attachments` | `id`, `noteId`, `sha256`, `mime`, `size`, `localPath`, `thumbPath`, `remoteKey`, `uploadState` | Attachments travel separately from text |
| `outbox` | `entityType`, `entityId` (unique together), `changedFields`, `localRevision`, `frozen`, `enqueuedAt`, `attempts` | One coalesced row per changed entity; `frozen` is the exact mutation being sent, until its outcome is known |
| `sync_meta` | `cursor`, `deviceId`, `lastFullSyncAt` | Pull position and identity of this install |

Design choices worth saying out loud:

- **Client-generated IDs** (UUIDs) let a note exist, be linked and be edited offline before the server has seen it. No ID remapping, no "temporary ID" bugs.
- **Checklist items are separate rows with a fractional `position`** ("a0", "a0V", "a1"), so reordering one item changes one row, and two devices inserting at the same spot both survive. Integer positions would rewrite every row below and conflict on all of them.
- **Per-field clocks**: `titleClock`, `bodyClock`, `metaClock` (pin, colour, archive, labels) as hybrid logical clock strings. Merging compares these groups, not whole notes. Fields that share a clock compete: a pin on one device and a colour change on another keep only the later one, so split the group if that matters.
- **`baseBody`** keeps the last body both sides agreed on (the "shadow"), so a body conflict can be merged three ways instead of one side winning.
- **`extras`** stores fields this app version does not understand, so an older client never drops them when it uploads.
- **Soft deletes**: `deletedAt` is a synced field; the trash is just a query. A hard purge happens later, after the tombstone has propagated.
- **Room 2.x or 3.0**: Room 3.0 (package `androidx.room3`, KSP only, coroutine-only APIs, multiplatform first) is stable since July 2026. A new app can start there; an existing one migrates when convenient, because the design does not depend on the version.

### The sync protocol

| Call | Body or response | Notes |
| --- | --- | --- |
| `POST /sync/push` | A batch of mutations: `{mutationId, entityType, entityId, baseVersion, fields: {name: {value, clock}}}` | Idempotent by `mutationId` (device ID, entity and local revision); a retry repeats the identical mutation; partial field updates, never whole objects |
| Push response | Per mutation: `applied` with new `serverVersion`, `conflict` with the server's current fields and clocks, or `rejected` (for example the note was purged long ago) | The client merges conflicts locally and pushes again; rejected text is kept as a new note, never dropped |
| `GET /sync/changes?cursor=&limit=500` | Changed entities with versions and clocks, a new `cursor`, `hasMore` | Pages until `hasMore` is false |
| Stale cursor | `410 Gone` | Cursor older than tombstone retention: full resync |
| `POST /attachments/uploads` | Starts a resumable upload, returns an upload URL and offset | Content-addressed by SHA-256: an existing blob returns "already present" |
| `PUT /devices/{deviceId}` | FCM token | Refreshed on `onNewToken` |

**Push before pull, in one worker run.** Pushing first means the pull that follows already includes our own changes with server versions, so the client never sees its own edit come back as "remote" and conflict with itself. The pull applies each incoming entity in a transaction: if the local row is not dirty, overwrite; if it is dirty, merge per field and leave it dirty so the next push sends the merged result.

```mermaid
sequenceDiagram
  participant E as Editor
  participant R as Repository
  participant DB as Room
  participant W as SyncWorker
  participant S as Server
  E->>R: body changed, debounced
  R->>DB: update note and upsert outbox row in one transaction
  R->>W: enqueue unique sync work
  W->>DB: read outbox batch, freeze its mutations
  W->>S: push mutations with base versions and clocks
  S-->>W: applied versions or conflicts
  W->>DB: clear applied outbox rows, merge conflicts, mark dirty again
  W->>S: get changes since cursor
  S-->>W: changed entities, new cursor
  W->>DB: apply or merge each entity, store cursor
  W->>W: outbox not empty, loop again
```

### Clocks: why a hybrid logical clock

Per-field "last writer wins" needs a notion of "later". The candidates:

| Clock | Problem |
| --- | --- |
| Device wall clock | Phones are often minutes or years off; a phone set to 2030 wins every conflict forever |
| Server receive time | The order uploads arrive, not the order edits happened: a week-old offline edit beats this morning's |
| Version vectors | Detect concurrency precisely but do not choose a winner; still need a tiebreak |
| **Hybrid logical clock (HLC)** | Physical time when clocks are sane, a logical counter when they are not; totally ordered with a node ID tiebreak |

An HLC timestamp is `(wallMillis, counter, nodeId)`. On every local event it takes `max(previous, now)` and bumps the counter if time did not move; on every received timestamp it takes the max of its own, the remote and now. So causality is preserved (an edit made after seeing another always orders after it), it stays close to real time for "last edit wins" to feel right to users, and a device with a clock far in the future cannot run ahead unboundedly if the server rejects timestamps more than, say, a few minutes ahead of its own time and the client then resets its clock to the server's.

### Conflict resolution policy

| Field or case | Policy | Why |
| --- | --- | --- |
| Title, colour, pinned, archived, labels | Per-field last writer wins by HLC | Small values; whole-field replacement is what users expect |
| Body | Three-way text merge against `baseBody` (diff-match-patch style) | Two people adding paragraphs to different parts should both survive |
| Body merge fails (overlapping edits) | Keep the remote body, save the local body as a **conflict copy** note linked to the original | Never discard user text; make it visible |
| Checklist items | Row level: each item merges independently; `checked` by HLC, `text` by HLC | Most "conflicts" disappear when items are rows |
| Delete versus edit | Edit wins if its clock is later than the delete's clock, which restores the note from trash | Losing a later edit is worse than an unexpected undelete |
| Locked (encrypted) notes | No server merge possible; any conflict produces a conflict copy | The server cannot read the text |

```mermaid
stateDiagram-v2
  [*] --> Synced
  Synced --> Dirty: local edit
  Dirty --> Pushing: worker reads outbox
  Pushing --> Synced: applied and no newer edit
  Pushing --> Dirty: edited during push
  Pushing --> Merging: server reports conflict
  Merging --> Dirty: merged locally
  Synced --> Synced: remote change applied
```

The "edited during push" edge is the classic race: the worker reads version A, the user types B, the server acknowledges A. The worker must clear the outbox row **only if it still describes what was pushed** (compare a local revision counter that every edit bumps), otherwise B is never uploaded.

The second race is a lost answer. The server applied A, the response never arrived, and the user typed B. If the retry sends B against the old base version, the server reports a conflict with A, the user's own text, and the client may create a conflict copy of the user's own note. So the worker **freezes the mutation in the outbox row before the first send** and repeats exactly that mutation until it gets an answer; B, or a delete, goes out afterwards on top of the new version.

### Deletes, tombstones and very old devices

- A delete is a field change (`deletedAt` with a clock) that syncs like any other. After 30 days in trash, the client purges locally and the server purges the row but keeps a **tombstone** (id, deleted clock) for a retention window, say 60 days.
- A device whose cursor is older than the retention window gets `410 Gone`. It cannot know which of its notes were deleted elsewhere, so it does a **full resync**: fetch all live IDs and versions, push its own dirty rows first, then delete local clean rows the server no longer has. Dirty local rows for notes that no longer exist are kept as new notes rather than lost.
- Without tombstones, an offline device uploads its stale copy and the deleted note "comes back", the most common bug report in naive sync.

### Scheduling sync with WorkManager

| Trigger | What it enqueues | Notes |
| --- | --- | --- |
| Local edit | Unique one-time work `sync`, network constraint, 2 to 5 s initial delay; skipped when a run is already waiting | Coalesces bursts of typing into one run |
| App goes to background with pending changes | Same, as **expedited** with `OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST` | The user just made these edits; getting them up before the process is cached is worth quota |
| App start and foreground | Same unique work | Pulls what changed while away |
| FCM tickle (normal priority, data only, collapse key `sync`) | Same unique work | No visible notification, so it must not be high priority |
| Safety net | Unique periodic work, every 6 to 12 hours, network and battery-not-low constraints | Catches lost tickles and long Doze |
| "Sync now" pull-to-refresh | Same, expedited | User-initiated |

**Choosing the `ExistingWorkPolicy`.** Always using `KEEP` drops too much: an edit or a tickle that arrives when the running worker has already done its last check waits for the next trigger, and an expedited request is ignored while a delayed one waits. Always using `APPEND_OR_REPLACE` builds a long chain during a week offline. So the scheduler looks first: a run that has not started will see the change, so nothing is enqueued (or it is replaced when the new request is urgent); if a run is in progress, one more is appended. The worker also **loops until the outbox is empty**, so most edits made during a run need no extra run.

Platform details that matter:

- **Doze and buckets** defer work to maintenance windows; App Standby buckets limit how often a rarely used app's jobs run. That is acceptable for sync; it is why the foreground triggers exist.
- **Android 16 job quotas**: jobs started while the app is visible and continuing after it goes to the background now count against the runtime quota, so a huge initial sync should page and checkpoint (store the cursor after each page) to resume cleanly when stopped. `WorkInfo.stopReason` tells you why a run was stopped.
- **Expedited work before Android 12** runs as a foreground service, so the worker must implement `getForegroundInfo()` or the work fails on older devices.
- **Workers must be idempotent and resumable**: they can be stopped at any time (constraints lost, quota, process death) and rerun from scratch.

> [!SENIOR]
> The senior answer separates **triggers** from **the engine**. Everything (edits, lifecycle, FCM, periodic, pull-to-refresh) enqueues the same unique work, and one worker drains to empty. That gives coalescing, single-flight execution across processes and app restarts, and one place to reason about cancellation, instead of five code paths that each "sync".

### The editor: never losing a keystroke

- The editor uses a `TextFieldState` (the state-based text field API in Material 3 1.4+). The ViewModel observes `snapshotFlow { state.text }`, debounces 300 ms and writes to Room; on `ON_STOP` it flushes immediately. Process death can lose at most the last few hundred milliseconds, which is why the debounce is short.
- `TextFieldState` has an `undoState`, so undo and redo are local and need no sync awareness; each persisted save is a sync point, not each undo step.
- The ViewModel holds only the note ID in `SavedStateHandle`; content always reloads from Room, so process death and configuration changes restore the real latest text.
- **Remote changes while editing**: if a pull changes the note being edited, the editor does not replace the text under the cursor. It merges into the editor's text using the same three-way merge, or, if that fails, shows "This note was changed on another device" with a choice. Each save also passes the text the editor started from, so the repository merges when the row has moved on; writing the whole body blindly would silently undo the other device's edit.
- **Row size**: Android's `CursorWindow` (2 MB per window by default) cannot read a row bigger than the window, so a pathological body hits `SQLiteBlobTooBigException`. Cap body size in the editor, or store very large bodies in files referenced from the row.
- **Two windows on one note** (tablets and ChromeOS with multiple instances): both editors write through the repository, and each observes the other's saves through Room's invalidation; the three-way merge handles it like a remote change.

### Attachments

- **Picking**: the photo picker (`PickVisualMedia`) needs no storage permission. The returned URI grant is temporary, so the file is **copied into `filesDir/attachments/<uuid>` at once**, hashed (SHA-256) and thumbnailed at the target size (`ImageDecoder` on API 28+, `BitmapFactory` below); the note references the attachment ID immediately, offline.
- **Upload** is a separate `CoroutineWorker` per attachment (unique by attachment ID) with unmetered-or-any network per user setting. It uses a resumable upload session and stores the offset, so a 50 MB video survives a flaky train connection. Content addressing makes re-uploads and duplicates free.
- **Ordering**: a note can sync before its attachment finishes uploading; other devices show a placeholder with "Uploading from another device" until the blob is available.
- **Storage tiers**: originals not yet uploaded live in `filesDir` (never evicted); downloaded originals live in `cacheDir` (the system can clear it under storage pressure) with an LRU budget; thumbnails stay in `filesDir`.
- **Large uploads**: a long user-started upload can run as a long-running worker with `setForeground(ForegroundInfo(..., FOREGROUND_SERVICE_TYPE_DATA_SYNC))`, mindful that `dataSync` FGS time is capped at 6 hours per 24 hours on Android 15+; user-initiated data transfer jobs (Android 14+) are the platform's alternative for large user-started transfers.

### Search

- **FTS4 through Room** (`@Fts4(contentEntity = NoteEntity::class)`) indexes title and body without storing the text twice; Room creates the triggers that keep the index in step with the `notes` table. Checklist items get their own FTS table or are folded into a searchable column.
- **Tokenizer**: `unicode61` handles case folding and diacritics; the ICU tokenizer helps languages without spaces. Room does not support FTS5, so ranking uses FTS4's `matchinfo` or a simple heuristic (title match first, then recency).
- **User input must be sanitised** before `MATCH`: quotes, `*`, `-` and `NEAR` are operators. Tokenise the query, quote each term and add `*` for prefix matching (see Problem 1).
- Locked notes are not searchable: the triggers index what is in the row, which is ciphertext, and the text only exists decrypted in memory.

### Reminders under exact-alarm rules

- A reminder is a synced field on the note (`remindAt`, `reminderDone` with clocks), so it fires on every device and "Done" on one dismisses it everywhere at the next sync.
- **Exact alarms**: since Android 14, `SCHEDULE_EXACT_ALARM` is denied by default for most newly installed apps targeting 33+, and `USE_EXACT_ALARM` is reserved by Play policy for alarm clock and calendar apps. A notes app requests `SCHEDULE_EXACT_ALARM` with a rationale, checks `canScheduleExactAlarms()`, and falls back to `setWindow` when it is not granted: up to about ten minutes late while the phone is in use, but held back to a maintenance window in Doze (`setAndAllowWhileIdle` is the inexact call that runs in Doze, with a looser time). Listen for `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` to upgrade.
- **Rescheduling**: alarms do not survive reboot or force stop, so app start, a `BOOT_COMPLETED` receiver, `TIME_SET` and `TIMEZONE_CHANGED`, and every sync that touches reminders re-run `ReminderScheduler.reconcile()`, which reads Room and makes `AlarmManager` match it (one `PendingIntent` per note, `FLAG_IMMUTABLE`, made unique by a data URI with the note ID).
- The alarm receiver posts a notification with "Done" and "Snooze" actions that write through the repository, which marks the note dirty and enqueues sync.

### Widgets, shortcuts and the share sheet

- **Glance widget**: `GlanceAppWidget` reads pinned notes from the repository in `provideGlance`, and checklist taps use `actionRunCallback`, which writes through the repository like any other writer. After writes, the repository calls `updateAll` (throttled), because widgets do not observe Room by themselves.
- **App shortcuts** ("New note", "New list") and a Quick Settings tile open the editor or create a note directly.
- **Share target**: an activity with `ACTION_SEND` filters for `text/plain` and `image/*` creates a note from shared content, copying any image URI into app storage before the grant expires.

### Locked notes and encryption

- **At rest**: app-private storage is already protected by the platform's file-based encryption. Extra encryption of the whole database (for example SQLCipher) costs performance and key management; it is justified for locked notes, not all notes.
- **Locked notes across devices** cannot use a Keystore key alone, because Keystore keys never leave the device. A passphrase derives a key (Argon2 or PBKDF2 with a stored salt) that unwraps a per-account content key; note bodies are encrypted with it before they enter Room and before upload. On each device, the content key can be cached wrapped by a Keystore key that requires user authentication, unlocked with `BiometricPrompt` and a `CryptoObject`.
- Consequences to state: no server search or merge for locked notes, conflicts become copies, and a forgotten passphrase means the data is gone unless a recovery key was exported.

### Auto Backup and device migration

Android Auto Backup backs up the app's databases and files by default (up to 25 MB per app) and restores them on a new device or after reinstall. For a sync app that is a trap: the restored database carries the old device's `deviceId`, sync cursor and outbox, so two installs share one device ID and mutation numbering, old mutations are pushed again, deleted notes may come back, and the pull starts from a cursor that may be long out of date.

Two fixes, usually both:

- Exclude the database, or at least sync metadata, with `dataExtractionRules` (Android 12+) and `fullBackupContent` for older versions; after sign-in, a fresh device does a full sync from the server.
- Detect a restore: keep an installation ID in `noBackupFilesDir` (never backed up). If the database's `deviceId` does not match it on startup, reset `sync_meta`, mark every row as needing a full reconciliation, and get a new `deviceId` and HLC node ID. Keep the outbox: it may hold edits that never left the old phone, and they go through the normal conflict check.

### Schema evolution across app versions

- **Room migrations** with `@AutoMigration` where possible and hand-written ones otherwise, all covered by `MigrationTestHelper` tests from every shipped schema version.
- **Protocol evolution**: users run old app versions for months. Mutations carry only changed fields, and unknown fields from the server are kept in `extras` and never sent back as deletions, so an old client editing the title does not wipe a newer field such as a background image.
- **New enum values** (a new note colour) decode to an `Unknown` case that renders as a default and round-trips the raw value.
- **Breaking changes** use a capability header and a minimum supported version returned by the sync API, with an in-app update prompt (Play In-App Updates) when a client is too old to sync safely.

### Sharing and collaboration

- Shared notes have an ACL on the server; a collaborator's devices receive them through their own change feed. Edits merge with the same per-field policy.
- **Revocation** arrives as a change that removes access; the client deletes the local copy (including attachments and FTS rows) rather than keeping an orphan.
- Real-time co-editing of the body would need a CRDT (for example a sequence CRDT library) or operational transform, plus a socket while the note is open. For occasional edits, three-way merge with conflict copies is simpler and small; a senior answer says when that trade flips.

### Failure modes and edge cases

| Scenario | Behaviour |
| --- | --- |
| Edit during a push | Outbox row cleared only if unchanged since read; the new edit pushes next loop |
| Push succeeds, response lost | Retry the frozen mutation with the same `mutationId`; the server returns the original result; later edits follow |
| Worker stopped by quota or constraints | Cursor stored per page; next run resumes; mutations are idempotent |
| Device offline longer than tombstone retention | `410 Gone`, full resync, dirty rows preserved |
| Restored from backup on a new phone | Installation ID mismatch: new device ID, cursor reset, unsent edits kept, full reconciliation |
| Device clock years in the future | HLC bounded by server checks; the server rejects far-future clocks, the client resets its clock to the server's and re-stamps its unsent edits |
| Body conflict that cannot merge | Conflict copy note, visible and linked |
| Attachment not yet uploaded by the other device | Placeholder; fetched when available |
| Sign out with unsynced changes | Warn, offer to sync first; then wipe Room, files, alarms, WorkManager work and the FCM token mapping |
| Exact alarm permission revoked | Fall back to inexact alarms; reminders arrive late (later still in Doze), not never |

### Performance

- **Cold start**: the list is a Room `Flow` with a narrow projection (id, title, snippet, colour, pinned, updatedAt), not full bodies. Paging 3 with a Room `PagingSource` for very large accounts.
- **Typing**: no work on the main thread per keystroke beyond the text field; saving is debounced, off the main thread, and writes one row plus one outbox row.
- **Sync**: batches of a few hundred mutations, gzip, one transaction per page on apply; FTS updates ride the same transaction through Room's triggers.
- **Initial sync** for a 5,000-note account: page the change feed, store the cursor after each page, show the list progressively; attachments download lazily.

### Testing

- **Pure merge and clock tests** in `:core:model`: property-based tests that merging A into B equals merging B into A for LWW fields, HLC monotonicity under clock jumps, three-way body merges.
- **Two-device simulation**: two repositories with in-memory Room databases and a fake server in one JVM test, scripted offline edits, then sync both and assert convergence.
- **Workers**: `TestListenableWorkerBuilder` for `SyncWorker`, and WorkManager's test driver for constraints and delays; Robolectric or instrumented tests for Room.
- **Migrations**: `MigrationTestHelper` from every exported schema.
- **Platform**: `adb shell bmgr` backup and restore, `dumpsys deviceidle force-idle`, process death in the editor (`am kill` while backgrounded), exact alarm permission toggled in settings.

### Observability

| Metric | Why |
| --- | --- |
| Outbox age p50 and p95 (oldest unsynced change) | The single best health signal for an offline-first app |
| Sync run outcomes and `WorkInfo.stopReason` distribution | Quota, constraints, crashes |
| Conflicts per thousand pushes, conflict copies created | Merge policy quality |
| `410` full resyncs and restore detections | Tombstone retention and backup handling |
| Save-to-acknowledged latency | End-to-end propagation |
| Database size, FTS size, migration failures | Storage and upgrade safety |

### Trade-offs to state

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Change tracking | Coalesced outbox rows plus per-field clocks | Full operation log | Smaller, simpler; we do not need history on the device |
| Clock | Hybrid logical clock | Wall clock or server time | Survives bad device clocks and preserves causality |
| Body merge | Three-way merge with conflict copies | CRDT | Smaller, debuggable; CRDT only for real co-editing |
| Sync engine | One unique WorkManager job, drain to empty | Foreground socket sync | Survives process death, respects battery rules |
| Realtime | FCM tickle, normal priority | Persistent socket | Notes are not chat; seconds of delay are fine |
| Backup | Exclude sync state, detect restore | Default Auto Backup | Prevents resurrected notes and cursor corruption |

### What a senior answer adds

- Names the clock problem and picks an HLC, with the server bounding far-future clocks.
- Treats deletes as data: tombstones, a retention window and the `410` full-resync path.
- Separates sync triggers from one unique, draining WorkManager job, and knows Doze, buckets, Android 16 quotas and expedited work before Android 12.
- Spots the Android-specific traps: Auto Backup restoring sync state, `CursorWindow` row limits, temporary URI grants from the picker, exact-alarm permissions, widgets not observing Room.
- Plans for version skew: partial updates, preserved unknown fields, minimum version gate.

## Code examples

### Entities with sync metadata and FTS

```kotlin
@Entity(tableName = "notes", indices = [Index("updatedAt"), Index("deletedAt")])
data class NoteEntity(
    @PrimaryKey val id: String,              // client-generated UUID
    val title: String,
    val body: String,
    val colour: Int,
    val pinned: Boolean,
    val archived: Boolean,
    val deletedAt: Long?,                    // soft delete; trash is a query
    val titleClock: String,                  // encoded HLC per field group, sortable as text
    val bodyClock: String,
    val metaClock: String,                   // colour, pinned, archived, labels
    val deleteClock: String?,
    val serverVersion: Long,                 // 0 until the server has seen it
    val baseBody: String?,                   // last body agreed with the server (merge base)
    val localRevision: Long,                 // bumps on every local write
    val updatedAt: Long,
    val extras: String = "{}",               // fields from newer versions, round-tripped untouched
)

@Fts4(contentEntity = NoteEntity::class, tokenizer = FtsOptions.TOKENIZER_UNICODE61)
@Entity(tableName = "notes_fts")
data class NoteFts(val title: String, val body: String)  // Room keeps it in step with triggers

@Entity(tableName = "outbox", primaryKeys = ["entityType", "entityId"])
data class OutboxEntity(
    val entityType: String,                  // "note", "item", "attachment"
    val entityId: String,
    val changedFields: Set<String>,          // TypeConverter to a comma list
    val localRevision: Long,                 // what the row described when last written
    val enqueuedAt: Long,
    val frozen: String? = null,              // the exact mutation being sent, until its outcome is known
    val attempts: Int = 0,
)
```

The search query joins on the implicit `rowid`: `SELECT notes.* FROM notes JOIN notes_fts ON notes.rowid = notes_fts.rowid WHERE notes_fts MATCH :query AND notes.deletedAt IS NULL`. The table has a text primary key, so SQLite may renumber `rowid` in a `VACUUM`; rebuild the index after one (`INSERT INTO notes_fts(notes_fts) VALUES('rebuild')`).

### A hybrid logical clock

```kotlin
data class Hlc(val wallMs: Long, val counter: Int, val node: String) : Comparable<Hlc> {
    override fun compareTo(other: Hlc): Int =
        compareValuesBy(this, other, Hlc::wallMs, Hlc::counter, Hlc::node)

    /** Zero-padded so that string order equals clock order. ROOT: some locales have their own digits. */
    fun encode(): String = "%015d:%05d:%s".format(Locale.ROOT, wallMs, counter, node)

    companion object {
        fun decode(s: String): Hlc = s.split(':', limit = 3).let { Hlc(it[0].toLong(), it[1].toInt(), it[2]) }
    }
}

/** One per install. `node` is the deviceId; the last value is persisted so restarts never go back. */
class HlcClock(
    private val node: String,
    initial: Hlc? = null,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private var last = initial ?: Hlc(0, 0, node)
    private var offsetMs = 0L                                // server time minus phone time, after a reset

    /** For a local edit. */
    @Synchronized fun tick(): Hlc {
        val wall = now() + offsetMs
        last = if (wall > last.wallMs) Hlc(wall, 0, node) else last.copy(counter = last.counter + 1, node = node)
        return last
    }

    /** For every clock received from the server, so later local edits order after what we saw. */
    @Synchronized fun receive(remote: Hlc): Hlc {
        val wall = now() + offsetMs
        val maxWall = maxOf(wall, last.wallMs, remote.wallMs)
        val counter = when {
            maxWall == last.wallMs && maxWall == remote.wallMs -> maxOf(last.counter, remote.counter) + 1
            maxWall == last.wallMs -> last.counter + 1
            maxWall == remote.wallMs -> remote.counter + 1
            else -> 0
        }
        last = Hlc(maxWall, counter, node)
        return last
    }

    /** The server refused our clock as too far ahead: follow its time from now on, even backwards. */
    @Synchronized fun resetTo(serverMs: Long) {
        offsetMs = serverMs - now()
        last = Hlc(serverMs, 0, node)
    }
}
```

The server rejects clocks more than a few minutes ahead of its own time; the client then calls `resetTo` with the server's time and gives its unsent edits new clocks from `tick()`. `receive` would not help here, because it keeps the larger value, 2030. That one rule stops a phone set to 2030 from winning every conflict forever.

### A local-first edit that records its own sync work

```kotlin
@Dao
abstract class NoteDao {
    @Query("SELECT * FROM notes WHERE id = :id") abstract suspend fun get(id: String): NoteEntity?
    @Upsert abstract suspend fun upsert(note: NoteEntity)
    @Query("SELECT * FROM outbox WHERE entityType = :type AND entityId = :id")
    abstract suspend fun outboxRow(type: String, id: String): OutboxEntity?
    @Upsert abstract suspend fun upsertOutbox(row: OutboxEntity)

    /** The note and its outbox row commit together, or not at all. */
    @Transaction
    open suspend fun editBody(id: String, body: String, clock: Hlc, nowMs: Long) {
        val note = get(id) ?: return
        if (note.body == body) return                       // debounced duplicate
        val revision = note.localRevision + 1
        upsert(note.copy(body = body, bodyClock = clock.encode(), localRevision = revision, updatedAt = nowMs))
        // Coalesce: one row per note. An existing row keeps its enqueuedAt (the OLDEST unsynced
        // change) and its frozen mutation, which may already be on the server.
        val row = outboxRow("note", id) ?: OutboxEntity("note", id, emptySet(), revision, enqueuedAt = nowMs)
        upsertOutbox(row.copy(changedFields = row.changedFields + "body", localRevision = revision))
    }

    /** Clears the row only if nobody edited the note after the worker read it. */
    @Query("DELETE FROM outbox WHERE entityType = :type AND entityId = :id AND localRevision = :revision")
    abstract suspend fun clearIfUnchanged(type: String, id: String, revision: Long): Int
}

class NotesRepository @Inject constructor(
    private val dao: NoteDao,
    private val clock: HlcClock,
    private val scheduler: SyncScheduler,
    private val widgets: WidgetUpdater,
) {
    suspend fun editBody(id: String, body: String) {
        dao.editBody(id, body, clock.tick(), System.currentTimeMillis())
        scheduler.requestSync()                              // after the commit; coalesces bursts
        widgets.requestUpdate()                              // throttled Glance updateAll
    }
}
```

### Editor ViewModel: debounced saves, flush on stop

```kotlin
@OptIn(FlowPreview::class)
@HiltViewModel
class EditorViewModel @Inject constructor(
    savedState: SavedStateHandle,
    private val repo: NotesRepository,
    @ApplicationScope private val appScope: CoroutineScope,
) : ViewModel() {
    private val noteId: String = checkNotNull(savedState["noteId"])  // only the ID survives process death
    val body = TextFieldState()                                       // has undoState built in
    private var loaded = false

    init {
        viewModelScope.launch {
            val note = repo.load(noteId) ?: return@launch
            body.setTextAndPlaceCursorAtEnd(note.body)
            loaded = true
            snapshotFlow { body.text.toString() }
                .drop(1)                                              // the text we just loaded
                .debounce(300)
                .collect { repo.editBody(noteId, it) }
            // Simplified: the real call also passes the text this edit started from, so a body that
            // a sync or a second window changed meanwhile is merged instead of overwritten.
        }
    }

    /** Called from LifecycleEventEffect(ON_STOP): the process may be cached and killed after this. */
    fun flush() {
        if (!loaded) return
        val text = body.text.toString()
        appScope.launch { repo.editBody(noteId, text) }               // outlives viewModelScope
    }

    override fun onCleared() = flush()                                // closed within the 300 ms
}
```

### Scheduling: one unique job for every trigger

```kotlin
class SyncScheduler @Inject constructor(private val workManager: WorkManager) {

    /** Call after the Room transaction has committed. */
    suspend fun requestSync(expedited: Boolean = false) {
        val states = workManager.getWorkInfosForUniqueWorkFlow(SYNC).first().map { it.state }
        val policy = when {
            // This run may be past its last look at the outbox: make sure one more follows.
            WorkInfo.State.RUNNING in states ->
                if (WorkInfo.State.BLOCKED in states) return else ExistingWorkPolicy.APPEND_OR_REPLACE
            // Not started yet, so it will see this change. An urgent request skips its delay or backoff.
            WorkInfo.State.ENQUEUED in states ->
                if (expedited) ExistingWorkPolicy.REPLACE else return
            else -> ExistingWorkPolicy.APPEND_OR_REPLACE
        }
        val request = OneTimeWorkRequestBuilder<SyncWorker>()
            .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .apply {
                // Expedited work cannot have an initial delay.
                if (expedited) setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                else setInitialDelay(3, TimeUnit.SECONDS)            // let a typing burst settle
            }
            .build()
        workManager.enqueueUniqueWork(SYNC, policy, request)
    }

    fun schedulePeriodic() {
        val request = PeriodicWorkRequestBuilder<SyncWorker>(8, TimeUnit.HOURS)
            .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED, requiresBatteryNotLow = true))
            .build()
        workManager.enqueueUniquePeriodicWork(SYNC_PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, request)
    }

    private companion object {
        const val SYNC = "sync"
        const val SYNC_PERIODIC = "sync-periodic"
    }
}
```

The periodic and one-time jobs have different unique names, so they can run at the same moment; the engine's `Mutex` below makes them take turns. A `ProcessLifecycleOwner` observer calls `requestSync(expedited = true)` on `ON_STOP` when the outbox is not empty (in the application scope), and the FCM service calls `requestSync()` on a tickle. Two callers at once can append two runs, which only costs an empty pass.

### The worker and the engine: push, pull, drain

```kotlin
@HiltWorker
class SyncWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val engine: SyncEngine,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result = when (engine.syncUntilClean()) {
        SyncOutcome.Clean -> Result.success()
        SyncOutcome.Retry -> if (runAttemptCount < 10) Result.retry() else Result.failure()
        SyncOutcome.SignedOut -> Result.failure()
    }

    // Expedited work runs as a foreground service before Android 12, which needs this.
    override suspend fun getForegroundInfo(): ForegroundInfo = SyncNotifications.foregroundInfo(applicationContext)
}

@Singleton
class SyncEngine @Inject constructor(
    private val db: NotesDatabase,
    private val api: SyncApi,
    private val merger: NoteMerger,
) {
    private val mutex = Mutex()                       // one sync at a time in this process

    suspend fun syncUntilClean(): SyncOutcome = mutex.withLock {
        repeat(MAX_ROUNDS) {
            try {
                push()
                pull()
            } catch (e: CancellationException) {
                throw e                                  // stopped by WorkManager: rerun later
            } catch (e: IOException) {
                return SyncOutcome.Retry
            } catch (e: HttpException) {
                // 401 only gets here after the authenticator's refresh was really rejected.
                return if (e.code() == 401) SyncOutcome.SignedOut else SyncOutcome.Retry
            }
            if (db.outboxDao().count() == 0) return SyncOutcome.Clean   // edits made meanwhile loop again
        }
        SyncOutcome.Retry
    }

    private suspend fun push() {
        repeat(MAX_PUSH_BATCHES) {
            // Freeze each mutation (ID, values, base version) in its row BEFORE sending. A retry after a
            // timeout or process death repeats it exactly, even if the note was edited or deleted since.
            // ID = device + entity + revision, so the server ignores one it has already applied.
            val batch = db.withTransaction {
                db.outboxDao().oldest(limit = 200).map { merger.frozenOrFreeze(it) }
            }
            if (batch.isEmpty()) return
            val results = api.push(PushRequest(batch))
            db.withTransaction {
                for (r in results) when (r) {
                    is PushResult.Applied -> {
                        merger.markApplied(r)            // serverVersion, baseBody = frozen body; unfreezes
                        db.noteDao().clearIfUnchanged(r.entityType, r.entityId, r.localRevision)
                    }
                    // Merges into the note as it is NOW, including edits made during the request, under a
                    // new revision (so a new mutation ID), and unfreezes; the next batch pushes it.
                    is PushResult.Conflict -> merger.mergeRemote(r.current)
                    is PushResult.Rejected -> merger.keepAsNewNote(r)   // never drop the user's text
                }
            }
        }
    }

    private suspend fun pull() {
        var cursor = db.metaDao().cursor()
        do {
            val page = try {
                api.changes(cursor, limit = 500)
            } catch (e: HttpException) {
                if (e.code() == 410) return fullResync() else throw e
            }
            db.withTransaction {
                page.changes.forEach { merger.applyRemote(it) }
                db.metaDao().setCursor(page.cursor)      // checkpoint per page: resumable
            }
            cursor = page.cursor
        } while (page.hasMore)
    }

    private suspend fun fullResync() { /* push dirty rows, fetch live IDs, drop clean rows the server lacks */ }

    private companion object { const val MAX_ROUNDS = 5; const val MAX_PUSH_BATCHES = 20 }
}
```

`merger.applyRemote` overwrites a clean row, or for a dirty row takes each field group with the larger clock, three-way merges the body against `baseBody`, and creates a conflict copy if that merge fails. Every remote clock also goes through `HlcClock.receive`.

### Backup rules and restore detection

```xml
<!-- res/xml/data_extraction_rules.xml, referenced by android:dataExtractionRules (Android 12+);
     a matching full_backup_content.xml covers older versions. -->
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="database" path="notes.db" />
        <exclude domain="database" path="notes.db-wal" />
        <exclude domain="database" path="notes.db-shm" />
    </cloud-backup>
    <device-transfer>
        <exclude domain="database" path="notes.db" />
        <exclude domain="database" path="notes.db-wal" />
        <exclude domain="database" path="notes.db-shm" />
    </device-transfer>
</data-extraction-rules>
```

```kotlin
/** Belt and braces: catches restores from older backups or OEM transfer tools. */
class InstallGuard @Inject constructor(@ApplicationContext context: Context, private val db: NotesDatabase) {
    private val idFile = File(context.noBackupFilesDir, "installation_id")   // never backed up

    suspend fun verify() {
        val installationId = idFile.takeIf { it.exists() }?.readText()
            ?: UUID.randomUUID().toString().also { idFile.writeText(it) }
        val meta = db.metaDao().get() ?: return
        if (meta.installationId != installationId) {
            db.withTransaction {
                db.metaDao().resetForNewInstall(installationId, newDeviceId = UUID.randomUUID().toString())
                // The outbox stays: it may hold edits that never left the old phone. Frozen mutations keep
                // their IDs, so the server ignores those it already has; the rest is conflict-checked.
                db.noteDao().markAllForReconcile()       // full resync decides what is current
            }
        }
    }
}
```

### Reminders with an exact-alarm fallback

```kotlin
class ReminderScheduler @Inject constructor(
    @ApplicationContext private val context: Context,
    private val alarms: AlarmManager,
) {
    fun schedule(noteId: String, atMillis: Long) {
        val pending = pendingIntentFor(noteId)
        if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, pending)
        } else {
            // Not granted (the default for new installs on Android 14): up to ten minutes late, more in Doze.
            alarms.setWindow(AlarmManager.RTC_WAKEUP, atMillis, 10 * 60_000L, pending)
        }
    }

    fun cancel(noteId: String) = alarms.cancel(pendingIntentFor(noteId))

    private fun pendingIntentFor(noteId: String): PendingIntent =
        PendingIntent.getBroadcast(
            context, 0,
            Intent(context, ReminderReceiver::class.java)
                .setData(Uri.parse("notes://reminder/$noteId")),   // unique per note, no request-code collisions
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
}
```

`reconcile()` (not shown) reads every not-done reminder from Room, shows the ones that came due while the phone was off, and calls `schedule` or `cancel` so `AlarmManager` matches the database; it runs at app start and after boot, time and time-zone changes, permission changes and any sync that touched reminders.

## Pitfalls and interview traps

> [!TRAP]
> **"Last write wins by `updatedAt`."** Whose clock? Device clocks are wrong, and server receive time orders uploads, not edits, so a week-old offline edit beats this morning's. Use per-field hybrid logical clocks, bounded by the server, and merge bodies three ways.

> [!TRAP]
> **Clearing the outbox after a successful push without checking it is unchanged.** The user typed while the request was in flight; deleting the row loses that edit's upload until the next unrelated change. Clear only if the row's revision still matches what was pushed, and after a timeout resend the frozen mutation, not the newer text under the old base version.

> [!TRAP]
> **Hard deletes.** Without tombstones, a device that was offline uploads its stale copy and the note comes back. Deletes are synced fields; tombstones live for a retention window; older cursors get `410` and a full resync.

> [!TRAP]
> **"Run sync from a coroutine when the app goes to the background."** The process is cached shortly after and may be killed; the coroutine dies with it. Enqueue unique work (expedited when the user just edited) so WorkManager owns it across process death and reboots.

> [!WARNING]
> **Default Auto Backup in a sync app.** Restoring the database on a new phone restores another install's device ID, cursor and outbox: old mutations are pushed again and deleted notes reappear. Exclude sync state from backup and detect restores with an ID kept in `noBackupFilesDir`.

> [!WARNING]
> **Keeping the photo picker's URI instead of the file.** The read grant is temporary; when the upload worker runs after a restart, the URI is unreadable and the attachment is lost. Copy the file into app storage the moment it is picked.

## Interview questions

### Q1. What does offline-first mean for the architecture of this app?

The UI only ever reads Room, and every write goes to Room first, in the same transaction as the record that says it needs uploading. Sync is a separate background process that pushes those records and pulls remote changes into Room, so the app behaves identically online and offline; the network only changes how quickly other devices see things. That shapes everything else: client-generated IDs, soft deletes, per-field clocks, and a sync engine in WorkManager rather than in a screen.

### Q2. How do you know what to upload?

An outbox table with one row per changed entity, written in the same Room transaction as the change, with the set of changed fields and the note's local revision. Repeated edits update the same row, so a typing session produces one upload of the latest state, not hundreds. The worker reads a batch, freezes the partial field updates in the row with a mutation ID derived from device, entity and revision, sends exactly that until it gets an answer, and deletes a row only if its revision still matches, so edits made during the push are never lost. A dirty flag on the note works for simple apps but loses which fields changed and makes coalescing across entity types harder.

### Q3. Two devices edit the same note offline. Walk me through the merge.

Each field group has its own hybrid logical clock. When the second device pushes, the server reports a conflict with its current fields and clocks. The client takes, for title and metadata, whichever side has the later clock; for the body it runs a three-way merge against `baseBody`, the last body both sides agreed on, so non-overlapping edits both survive. If the edits overlap, the remote body stays in the note and the local body becomes a linked conflict copy, so no text is lost. The merged note stays dirty and is pushed again with the new base version. Checklist items are separate rows, so editing different items never conflicts at all.

> [!SENIOR]
> State the policy per field and why, and say what the user sees when the merge cannot be automatic. "The server resolves it" is not an answer for text.

### Q4. Why a hybrid logical clock rather than timestamps or version vectors?

Wall clocks on phones are often wrong, sometimes by years, and server time reflects when an upload arrived, not when the edit happened. Version vectors detect concurrency precisely but do not choose a winner. An HLC combines physical time with a logical counter and a node ID: it stays close to real time so "last edit wins" matches what users expect, it never goes backwards, it orders an edit after anything the device has already seen, and it is totally ordered. Encoded as zero-padded strings, it compares correctly as text in Kotlin and in SQLite. The server rejects clocks far ahead of its own time so a broken clock cannot dominate.

### Q5. How do deletes work, and what happens to a device that was offline for four months?

A delete sets `deletedAt` with a clock and syncs like any field; trash is a query, and restore is an edit. After 30 days the note is purged, but the server keeps a tombstone for a retention window, say 60 days, so devices that reconnect learn about the delete. Edit versus delete is resolved by clock: an edit later than the delete restores the note. A device whose cursor is older than the retention window gets `410 Gone` and performs a full resync: it pushes its dirty rows first, fetches the set of live IDs and versions, and removes local clean rows the server no longer has, keeping its own unsynced notes as new notes.

### Q6. How do you schedule sync on Android?

Every trigger requests one unique `OneTimeWorkRequest` named "sync" with a network constraint: local edits with a few seconds of delay to coalesce typing, app start and foreground, FCM tickles, and pull-to-refresh. When the app goes to the background with pending changes, the request is expedited with fallback to normal work, because the user just made those edits, and it replaces a run that is still waiting. A unique periodic job every several hours is the safety net. The worker drains the outbox until it is empty. A trigger during a run appends one more, because plain `KEEP` would drop an edit that lands after the last check, and a `Mutex` serialises it with the periodic job. Doze and buckets defer background runs; Android 16 counts jobs that continue after the app leaves the foreground against quota; and before Android 12 expedited work runs as a foreground service, so the worker provides `getForegroundInfo`.

### Q7. Why is the FCM tickle normal priority?

It does not show a notification. High-priority messages are meant for things the user sees immediately, and FCM can deprioritise apps that send high-priority messages without visible notifications. A notes tickle only needs to enqueue a sync, and a delay of seconds or until the next maintenance window is fine. The payload carries no note content, just "changed", with a collapse key so a burst of changes produces one message for an offline device.

### Q8. How does the editor avoid losing text on process death?

The text field's `TextFieldState` is observed with `snapshotFlow`, debounced by 300 ms and saved to Room off the main thread; on `ON_STOP` the ViewModel flushes immediately using an application scope, because the process can be cached and killed soon after. The ViewModel keeps only the note ID in `SavedStateHandle` and reloads content from Room, so recreation shows the real latest text. Worst case, a few hundred milliseconds of typing is lost if the process is killed while visible, which is rare. Very large bodies are capped or stored in files because Room cannot read a row bigger than the 2 MB cursor window.

### Q9. How do attachments sync without slowing down text sync?

They travel separately. When picked, the file is copied from the photo picker's temporary URI into app storage, hashed and thumbnailed, and the note references the attachment ID at once. A unique worker per attachment uploads it with a resumable protocol, storing the offset so a flaky connection resumes rather than restarts; content addressing by SHA-256 makes duplicates free. The note's text syncs immediately and other devices show a placeholder until the blob exists. Originals awaiting upload live in `filesDir`, downloaded originals in `cacheDir` with an LRU budget, thumbnails always local. Long uploads can use a long-running worker with a `dataSync` foreground notification, remembering the 6-hour daily cap on Android 15+.

### Q10. How do you implement offline search?

Room FTS4 with the notes table as the content entity, so text is not stored twice and Room's triggers keep the index current inside the same transactions as edits. The `unicode61` tokenizer handles case and diacritics; ICU helps languages without spaces. Room does not support FTS5, so ranking is FTS4 `matchinfo` or a simple title-first, then recency heuristic. User input is tokenised, stripped of FTS operators and turned into prefix terms before `MATCH`, otherwise a stray quote or hyphen throws or changes meaning. Locked notes are not searchable, because the index only sees their ciphertext.

### Q11. How do reminders work across devices, and what permissions are involved?

The reminder is a synced field with a clock, so every device schedules it and marking it done on one dismisses it on the others after sync. Scheduling uses `AlarmManager`. Since Android 14 the exact alarm permission is denied by default for most new installs, and `USE_EXACT_ALARM` is reserved by Play policy for alarm and calendar apps, so the app asks for `SCHEDULE_EXACT_ALARM` with a rationale, uses `setExactAndAllowWhileIdle` when `canScheduleExactAlarms()` is true and `setWindow` otherwise, which can be late, especially in Doze. Alarms do not survive reboot or force stop, so a reconcile step rebuilds them from Room at app start and after boot, time changes, permission changes and syncs.

### Q12. The widget, a share-sheet capture and the editor can all write. How do you keep that safe?

All of them call the same repository, which writes in Room transactions and records outbox rows, so they are just more local writers. On Android they run in the same process, so there is no cross-process store like iOS app groups, but they can run at the same time, which is why every write is transactional and coalesced per entity. Glance widgets do not observe Room, so the repository triggers a throttled `updateAll` after writes. The share target copies incoming URIs into app storage before the grant expires.

### Q13. Why can Auto Backup break sync, and how do you fix it?

Auto Backup restores the app's database on a new device or reinstall by default. For a sync app the restored database carries another install's device ID, sync cursor and outbox, so two installs share one identity, old mutations are pushed again, deleted notes can come back, and the pull starts from an old position. Exclude the database or sync metadata with `dataExtractionRules` and `fullBackupContent`, and detect restores with an installation ID kept in `noBackupFilesDir`: on mismatch, reset the cursor, take a new device ID and run a full reconciliation, but keep the outbox, because it may hold edits that were never uploaded.

### Q14. How do you evolve the schema when devices run different app versions?

Locally, Room migrations, preferably auto-migrations, each covered by migration tests from every exported schema. On the wire, mutations carry only changed fields, and fields the client does not understand are stored in an `extras` column and never sent back as removals, so an old client editing a title cannot wipe a field a newer client added. Unknown enum values map to an `Unknown` case that round-trips the raw value. Breaking protocol changes go behind a capability header, and the sync API can return a minimum version that triggers an in-app update.

### Q15. How would you add locked, end-to-end encrypted notes?

A passphrase derives a key with Argon2 or PBKDF2 that unwraps a per-account content key; bodies are encrypted before they reach Room or the network, so the server only stores ciphertext. Keystore keys cannot leave a device, so they are only used locally: each device caches the content key wrapped by a Keystore key that requires authentication and unlocks it with `BiometricPrompt` and a `CryptoObject`. The cost: no server search or merge for those notes, so conflicts become copies, they cannot be searched, and a lost passphrase loses the data unless a recovery key exists.

### Q16. Would you use CRDTs?

Not for the first version. Per-field clocks and row-level checklist items remove most conflicts, and a three-way body merge with conflict copies handles the rest with small, debuggable code. A sequence CRDT becomes worth its cost when the product wants real-time co-editing of the same paragraph by several people, which also brings a socket while the note is open, metadata growth and harder debugging. The design keeps the body merge behind an interface so a CRDT can replace it for shared notes only.

## Problem solving

### Problem 1: Turn user input into a safe FTS4 query

Users type things like `"meeting notes" -draft c++`. Passing that straight to `MATCH` can throw a syntax error or treat `-` and quotes as operators. Write a function that produces a safe prefix query, or `null` when nothing searchable remains.

#### Solution

```kotlin
private val separators = Regex("[^\\p{L}\\p{N}]+")

fun toFtsQuery(input: String, maxTerms: Int = 8): String? {
    val terms = input.lowercase()          // FTS operators (AND, OR, NOT, NEAR) are upper case only
        .split(separators)                 // drops quotes, minus signs, asterisks, parentheses
        .filter { it.isNotEmpty() }
        .distinct()
        .take(maxTerms)                    // bound the query cost
    if (terms.isEmpty()) return null
    return terms.joinToString(" ") { "$it*" }   // implicit AND of prefix terms
}

// toFtsQuery("\"Meeting notes\" -draft c++")  ==  "meeting* notes* draft* c*"
```

Splitting on anything that is not a letter or digit removes every FTS operator character, and lowercasing defuses the keyword operators, which are case-sensitive. Each term gets `*` so results appear while typing. The cost is O(n) in the input length. The trade-off is that users cannot write phrase or exclusion queries; if the product wants them, parse a tiny grammar and build the expression explicitly instead of passing raw text through. The query is still passed as a bound parameter, never concatenated into SQL.

### Problem 2: Ordering checklist items without rewriting rows

Items need an order that survives concurrent inserts and moves on several offline devices. With integer positions, moving one item rewrites every row after it, and each rewrite is a conflict. Write `keyBetween(a, b)` that returns a string sorting strictly between two keys (either may be absent, meaning the start or the end).

#### Solution

```kotlin
private const val DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz" // ASCII order

fun keyBetween(a: String?, b: String?): String {
    require(a == null || b == null || a < b) { "a must sort before b" }
    val lo = a.orEmpty()
    var hi: String? = b
    val out = StringBuilder()
    var i = 0
    while (true) {
        val l = if (i < lo.length) DIGITS.indexOf(lo[i]) else 0
        val h = when {
            hi == null -> DIGITS.length                 // no upper bound
            i < hi.length -> DIGITS.indexOf(hi[i])
            else -> 0
        }
        if (h - l > 1) return out.append(DIGITS[(l + h) / 2]).toString()
        out.append(DIGITS[l])
        if (h == l + 1) hi = null                       // anything after this prefix is below b
        i++
    }
}

// keyBetween(null, null) == "V"; keyBetween("V", null) == "k"; keyBetween(null, "1") == "0V"
```

The keys behave like base-62 fractions compared as strings, which is exactly how SQLite's default binary collation and Kotlin's `String.compareTo` order them. Each call walks the common prefix once, so it is O(length of the keys), and keys only grow by a character when two neighbours are adjacent. A move changes one row's `position`, a single field with its own clock. Two devices inserting at the same spot offline can produce the same key, so the sort uses `position` then item `id` as a tiebreak (`keyBetween` cannot split two equal keys, so an insert between them first gives the second one a new key), and a periodic rebalance (done by one device and synced) can shorten long keys.

## Recap

- Room is the only source of truth; each write and its outbox row commit in one transaction.
- Client UUIDs, soft deletes with tombstones, per-field hybrid logical clocks, `baseBody` for three-way merges, `extras` for forward compatibility.
- Push before pull in one worker run; freeze a mutation before its first send; clear outbox rows only if unchanged; drain until empty.
- Every trigger enqueues one unique WorkManager job; expedited on background with pending edits; periodic safety net; FCM tickles at normal priority.
- Conflicts: last writer wins per field by HLC, three-way body merge, conflict copies when automatic merge fails, edit beats an older delete.
- `410` and full resync for devices older than tombstone retention.
- Attachments copied out of temporary URIs, uploaded resumably and content-addressed, evicted from cache, thumbnails kept.
- FTS4 through Room with sanitised prefix queries; reminders with an exact-alarm fallback and reconcile after reboot.
- Exclude sync state from Auto Backup and detect restores; plan for app version skew with partial updates and preserved unknown fields.
