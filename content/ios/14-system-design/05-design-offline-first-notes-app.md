---
title: "Design an Offline-First Notes App for iPhone, iPad and Mac"
summary: A notes and tasks app that works fully offline and syncs across devices, with a SwiftData or Core Data store, a change-tracking sync engine, conflict resolution, CloudKit versus your own backend, attachments, search, sharing, and widgets and App Intents over an App Group.
level: senior
tags: [system-design, offline-first, sync, swiftdata, core-data, cloudkit, cksyncengine, app-intents, widgets]
checked: 2026-12-23
---

## Overview

> "Design a notes app like Apple Notes or Bear. Users create notes and checklists on iPhone, iPad and Mac. It must work completely offline, on a plane for a week if needed, and everything must appear on the other devices when they are back online. Notes can have images and PDFs attached. Users can share a note with someone else. There is a widget and Siri or Shortcuts support. Walk me through the iOS client."

This prompt looks easy and is not. There is no realtime map, no payments, no video. What makes it hard is that **the device is the primary place where data is written**, possibly on three devices at once, with nobody online to arbitrate. Every decision the interviewer cares about follows from that: what the local store looks like, how you know what changed, how you merge two edits of the same note, what happens to deletes, how attachments travel separately from text, and how a widget process and an App Intent read and write the same data as the app.

The core idea to state early: **the local database is the only source of truth the UI ever reads. Sync is a background protocol that moves changes between local databases through a server, and conflict resolution is a deliberate, per-field policy, not an accident of whoever uploads last.**

The interviewer is also checking whether you know Apple's own building blocks well enough to choose between them: SwiftData or Core Data, `NSPersistentCloudKitContainer`, `CKSyncEngine` (iOS 17+), or your own sync backend. A senior answer picks one with reasons and knows exactly what it gives up.

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Apple platforms only, or also Android and web? | CloudKit is Apple-only (a web client is possible through CloudKit JS, Android is not realistic). Cross-platform pushes you to your own backend | Start Apple-only; I will show what changes if Android is added |
| Is collaboration real-time co-editing or "share a copy and both can edit"? | Real-time co-editing needs CRDTs or operational transform on the body; simple sharing can live with field-level merge | Shared notes with occasional concurrent edits, not Google Docs style |
| How long offline? | Days offline means unbounded local change queues and real conflicts | Up to weeks |
| Note size and attachment sizes? | Drives whether bodies are synced whole or as deltas, and how attachments are stored | Bodies up to about 1 MB of text, attachments up to 100 MB |
| End-to-end encryption required? | Rules out server-side search and server-side merge | Optional "locked notes" with a user passcode; normal notes encrypted in transit and at rest by the server |
| Do we need history or version restore? | Affects whether the server keeps revisions | Last 30 days of revisions server-side, nice to have |
| Minimum iOS version? | `CKSyncEngine` and SwiftData need iOS 17; SwiftData history needs iOS 18 | iOS 17 minimum |

### Functional requirements

1. Create, edit, delete, pin, move notes between folders; checklists with tickable items.
2. Everything works offline: create, edit, delete, search, open attachments that were downloaded.
3. Changes appear on the user's other devices within seconds when both are online, and eventually when they reconnect.
4. Attach images, scans and PDFs; thumbnails visible offline; full file downloaded on demand or eagerly on Wi-Fi.
5. Full-text search across titles, bodies and checklist items, offline.
6. Share a note with another user; both can edit.
7. Widget showing pinned or recent notes; interactive checklist widget; Siri and Shortcuts actions ("Add a note", "Add item to Groceries") through App Intents; Spotlight results.
8. Trash with 30-day restore.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Local write latency | Under 16 ms on the main thread for a keystroke-level save path; disk work off the main actor |
| Launch to editable note list | Under 400 ms to first frame on a recent iPhone, data from local store only |
| Sync propagation when both online | p95 under 5 s from save on device A to visible on device B (foreground) |
| Data loss | Zero. No user-visible edit may be silently discarded, even in conflicts |
| Storage | Text store in the low tens of MB for heavy users; attachments managed by a cache with eviction |
| Battery | Sync batches work; no polling loops; background sync only via system scheduling and pushes |
| Privacy | Notes are private by default, protected at rest with Data Protection, nothing indexed server-side for ads |

### Scale estimates

- 10 million monthly users, 3 devices each on average.
- Heavy user: 5,000 notes, average 2 KB of text, so about 10 MB of text plus metadata. Median user far less.
- Edit rate: a typing user generates a save every few seconds. If every save became a network write, one hour of writing would be over a thousand requests. **Debounce**: persist locally on every pause (300 to 500 ms), but sync at most every few seconds and only the latest state of each changed note.
- Attachments: heavy users 2 to 5 GB. You cannot keep all of it on every device, so attachments are fetched lazily and evicted.
- Server side, as an upper bound (every monthly user active every day): 10M users x maybe 20 sync round trips a day = 200M sync calls a day, about 2,300 per second on average. Not a hard backend problem, but the client must not make it 10x worse with chatty sync.

### Out of scope

Rich text layout engine details, handwriting recognition, server storage and sharding, and the backend search index. I will name them as boxes.

### High-level architecture

```mermaid
flowchart TD
  subgraph APP["App process: iPhone, iPad, Mac"]
    UI["SwiftUI views"] --> VM["@Observable screen models"]
    VM --> REPO["NotesRepository"]
    REPO --> STORE["NoteStore @ModelActor"]
    REPO --> SYNC["SyncCoordinator actor"]
    SYNC --> API["SyncAPI client or CKSyncEngine"]
    SYNC --> ATT["AttachmentTransfer: background URLSession"]
    REPO --> IDX["SearchIndex: SQLite FTS5 plus Core Spotlight"]
  end
  subgraph GROUP["App Group container"]
    DB["SQLite store"]
    FILES["Attachment files"]
  end
  subgraph EXT["Extensions"]
    W["Widget extension"]
    INT["App Intents"]
    SH["Share extension"]
  end
  STORE --> DB
  ATT --> FILES
  W --> DB
  INT --> DB
  SH --> DB
  API --> BE["Sync service or CloudKit"]
  ATT --> BLOB["Blob storage or CKAsset"]
  BE --> PUSH["APNs silent push"]
  PUSH --> SYNC
```

What to say while drawing:

- **The SQLite store lives in the App Group container**, not in the app's own sandbox, because the widget, App Intents and share extension run in other processes and must read and write the same data.
- **`NoteStore` is the only writer.** In the app it is a `@ModelActor`; extensions create their own instance against the same file. SQLite with write-ahead logging handles cross-process locking; your job is to notice when another process changed the data.
- **`SyncCoordinator` is an actor** that serialises sync passes. It never touches SwiftData models directly; it exchanges `Sendable` value snapshots with `NoteStore`.
- **Attachments use a separate pipeline** with a background `URLSession`, because a 100 MB upload must survive the app being suspended and must not block text sync.
- **Search has its own index**, kept in sync by the repository, because SwiftData predicates are not a full-text engine.

### Module breakdown

| Module (Swift package target) | Responsibility | Depends on |
| --- | --- | --- |
| `NotesModel` | `@Model` types, schema versions, migration plan | SwiftData |
| `NotesStore` | `@ModelActor` store, snapshots, change log | `NotesModel` |
| `SyncCore` | Merge policy, change log protocol, `SyncCoordinator` (pure Swift, heavily tested) | `NotesStore` interfaces only |
| `SyncBackendHTTP` or `SyncBackendCloudKit` | Transport: own REST API or `CKSyncEngine` adapter | `SyncCore` |
| `Attachments` | File storage, thumbnails, background transfers, eviction | Foundation, QuickLookThumbnailing |
| `Search` | FTS5 index and Core Spotlight donation | GRDB or SQLite3 |
| `NotesUI` | Screens, editors | `NotesStore`, `Search` |
| `NotesIntents` | `AppIntent`, `AppEntity`, `EntityQuery` | `NotesStore` |
| `NotesWidgets` | Widget timelines, interactive checklist widget | `NotesStore`, `NotesIntents` |

The split that matters is `SyncCore` versus the backends: merge policy and change tracking are the same whichever transport you pick, and they are the part with all the tests.

### Data model

Every syncable entity carries the same sync metadata:

| Field | Purpose |
| --- | --- |
| `id: UUID` | Client-generated, stable forever. Never use the database's own row identifier as a sync identity |
| `updatedAt: Date` | Local edit time, used for display and as a last tie-breaker only |
| `deletedAt: Date?` | **Tombstone**. Deletes are updates that set this; rows are purged only after the server confirms and a retention window passes |
| `serverVersion: Int64?` or `systemFields: Data?` | The server's version token for this record (a revision number for your own backend, the encoded system fields of a `CKRecord` for CloudKit) |
| `base: Data?` | Encoded copy of the fields as last agreed with the server. This is the "common ancestor" for three-way merge |
| `dirty: Bool` | Has local changes not yet confirmed by the server |

Entities: `Folder`, `Note` (title, body, folder, pinned, checklist items as a relationship or an embedded ordered array), `Attachment` (id, noteID, filename, UTType, byte size, content hash, local state: `remoteOnly`, `downloading`, `available`, `uploadPending`), and `ChangeLogEntry` if you use an explicit change log rather than dirty flags.

> [!NOTE]
> **Dirty flags versus a change log.** A dirty flag per row is simple: on sync, send the current state of every dirty row. It naturally coalesces a hundred edits of one note into one upload. An append-only change log records each operation; it is needed for operation-based sync (CRDTs, operational transform) and for features like "undo across devices", but it grows and must be compacted. For a notes app with field-level merge, **dirty flags plus a stored base snapshot** are enough. SwiftData history (iOS 18+) and Core Data persistent history tracking give you a change log for free if you need one, mainly to notice changes made by other processes.

Checklist item order is its own small problem. Storing an integer index means moving one item rewrites many rows, which produces conflicts on every reorder. Use **fractional indexing** (a sortable string or `Double` between the neighbours, with the item ID as tie-breaker when two devices pick the same value) so a move changes one item.

### API contract

For your own backend, the sync API is two calls plus blobs:

```bash
# Push local changes. One request carries up to N changed records.
POST /v1/sync/push
{ "deviceId": "…", "changes": [
    { "id": "note-uuid", "type": "note", "baseVersion": 41,
      "fields": { "title": "…", "body": "…", "folderId": "…", "pinned": false },
      "deleted": false, "clientUpdatedAt": "2026-12-19T09:00:00Z" } ] }
# Response per record: accepted with new version, or conflict with the server copy.
{ "results": [ { "id": "note-uuid", "status": "accepted", "version": 42 },
               { "id": "other",     "status": "conflict", "server": { "version": 57, "fields": { } } } ] }

# Pull everything changed since a cursor, paginated.
GET /v1/sync/pull?cursor=opaque&limit=500
{ "changes": [ … ], "nextCursor": "opaque", "hasMore": true }

# Attachments: ask for a pre-signed upload URL, upload the bytes directly to blob storage.
POST /v1/attachments { "id": "uuid", "sha256": "…", "size": 1048576, "contentType": "application/pdf" }
→ { "uploadUrl": "https://…", "alreadyExists": false }
```

Rules that make it work:

- **`baseVersion` on every push** makes the server do optimistic concurrency: if the server's version is not the one you started from, it returns `conflict` with its copy instead of overwriting. The client merges and pushes again.
- **The pull cursor is opaque** and encodes the position in the server's change feed for this user. It is stored in the same local transaction as the pulled batch, never before it.
- **Pushes are safe to repeat**: re-sending the same change after a timeout either returns `accepted` with the same version or a conflict that merges to the same result. The client also keeps the snapshot it sent: if the server copy in a conflict equals that snapshot, it is our own lost push, so it becomes the new base. Otherwise a user who kept typing would get a conflict copy against themselves.
- **Attachments are content-addressed** by SHA-256 within one user's account (never across users: a hash must not be enough to claim someone else's file), so the same PDF attached twice uploads once, and an interrupted upload can be retried or resumed safely.
- **Server time** is returned in responses; the client never orders changes by its own clock.

With **CloudKit**, the same roles map onto CloudKit concepts: records in a custom zone in the private database, a change token per zone instead of a cursor, `recordChangeTag` instead of `baseVersion` (a save with a stale tag fails with `serverRecordChanged` and gives you the server record), `CKAsset` for attachments, and a `CKShare` for sharing. A `CKRecord` holds at most 1 MB of data outside its assets, so the longest note bodies must also go into a `CKAsset`.

### Client data flow and state

```mermaid
sequenceDiagram
  participant U as User
  participant V as Editor view
  participant S as NoteStore
  participant C as SyncCoordinator
  participant B as Backend
  U->>V: types
  V->>S: save after 400 ms pause, mark dirty
  S-->>V: observed change re-renders list
  S->>C: requestSync debounced
  C->>S: dirty snapshots with base
  C->>B: push with baseVersion
  B-->>C: accepted or conflict with server copy
  C->>S: apply results, merge conflicts, update base
  C->>B: pull since cursor
  B-->>C: remote changes and next cursor
  C->>S: merge remote changes, store cursor in same transaction
```

State placement:

| State | Where it lives |
| --- | --- |
| Text being edited, selection, scroll | Editor view state, persisted to the store on pause |
| Note list, folders, search results | Derived from the store through `@Query` or a screen model |
| Sync status ("Syncing", "Offline", "3 changes waiting") | `@Observable` `SyncStatus` published by the coordinator on the main actor |
| Cursor or change token, CKSyncEngine state serialisation | Store metadata table, committed with the data it describes |
| Attachment availability | `Attachment` rows plus files on disk |

The editor is a special case. If a remote change arrives for the note being edited, you must not replace the text under the user's cursor. The editor holds its own working copy, and remote changes are merged into it (or deferred until the user pauses), never assigned over it.

### Concurrency model

- **UI and screen models are `@MainActor`** (and with main-actor default isolation, which new Xcode app targets use since Xcode 26, that is the default there anyway).
- **`NoteStore` is a `@ModelActor` actor** owning its own `ModelContext` on its own executor (call it from a background task: called from the main actor, its work runs on the main thread). All writes go through it. SwiftData `@Model` instances are **not `Sendable`** and must not cross actors; pass `PersistentIdentifier` (which is `Sendable`) or value snapshots.
- **The main actor reads through its own context** (`@Query`, or `container.mainContext`). Saves from the store actor's context become visible to the main context after save; SwiftData merges them.
- **`SyncCoordinator` is a plain actor** that runs one sync pass at a time. Because actors are re-entrant, "one at a time" is not automatic: two callers can both enter `sync()` and interleave at every `await`. You coalesce explicitly with an in-flight `Task` and a "run again" flag (see the code).
- **Merge logic is pure and synchronous**: no actor, no I/O, trivially testable.
- **Background execution**: a `BGAppRefreshTask` for opportunistic pulls, silent pushes to trigger a pull, and a background `URLSession` for attachments. A sync pass started in the foreground that is still running when the app moves to the background is wrapped in `beginBackgroundTask` so it can finish cleanly (you get roughly 30 seconds, not minutes). This matters more with an App Group store: iOS terminates an app that is suspended while holding a lock on a file in the shared container (`0xdead10cc`).

### Offline and caching

This is offline level 4 from the framework: the app is fully functional offline and sync is a protocol.

- **Writes never wait for the network.** A save is a local transaction plus a dirty flag. The UI shows a subtle "Not synced" indicator per note only if it has been dirty for a long time, not on every keystroke.
- **Pull applies in pages** of a few hundred records per transaction, so a device returning after months does not hold one giant transaction or block the UI.
- **Deletes are tombstones.** If device A deletes a note and device B, offline, edits it, the server receives an edit with a stale base and a delete. The policy (below) decides; without tombstones, device B would simply re-create the note and the delete would be lost silently, or worse, the edit would be.
- **Tombstone retention**: keep tombstones on the server for longer than the longest offline period you support (for example 90 days). A device offline longer than that is told to do a full resync, which compares IDs.
- **Attachments**: thumbnails are always downloaded (small, needed for the list). Originals are downloaded on open, or eagerly on Wi-Fi and power for pinned notes. An LRU cache with a size cap (for example 2 GB or a percentage of free space) evicts originals not opened recently; eviction marks the row `remoteOnly`, it never deletes data that has not been uploaded.
- **Store attachments as files, not blobs in SQLite.** Large blobs bloat the database, slow down every query and make backups heavy. SwiftData's `@Attribute(.externalStorage)` stores large `Data` outside the main file for you; for attachments you manage yourself, write files into the App Group container and keep the path relative.

### Conflict resolution

Name the policy per field. This is the heart of the interview.

| Field | Concurrent edit policy | Reason |
| --- | --- | --- |
| `title` | Three-way merge; if both changed, the server copy wins and the losing title is kept in the note's history | Short field; users rarely edit both copies |
| `body` | Three-way merge; if both changed, try a line-level text merge; if that conflicts, keep the server version and save the local version as a **conflict copy** note ("Shopping (conflict from iPad)") | Never lose typed text |
| `pinned`, `folderID` | Three-way merge; if both moved the note, the server copy wins (a Bool cannot clash: two changes from the same base are equal) | Cheap to fix by hand |
| Checklist items | Merge as a set keyed by item ID; per item, a three-way merge of text and tick state; order uses fractional index | Two people ticking different items must both stick |
| Delete versus edit | **Edit wins**: an edit on one device beats a delete on another and restores the note. An edit followed by a delete on the same device is still a delete | Losing edits is worse than resurrecting a note |
| Delete versus delete | No conflict | |

Three-way merge per field: with the base (what both sides started from), local and remote values, if local equals base take remote; if remote equals base take local; if both changed and are equal, no conflict; only if both changed differently is there a real conflict. Most "conflicts" in a last-writer-wins design are not conflicts at all: device A changed the title and device B moved the note to another folder. Field-level merge keeps both; whole-record last writer wins loses one of them.

> [!SENIOR]
> Explain when you would move to CRDTs. If the product grows into real-time co-editing of the same paragraph, field-level merge with conflict copies stops being acceptable. Text CRDTs (sequence CRDTs such as RGA or YATA, available in libraries such as Automerge and Yjs) merge concurrent character edits deterministically without a server arbiter. The cost: every character carries metadata, documents grow and need compaction, the server must store and relay operations, and debugging is harder. For a personal notes app with occasional sharing, conflict copies are cheaper and honest. Say that you would measure the conflict-copy rate first and only adopt CRDTs if it is high enough to hurt.

### CloudKit with CKSyncEngine versus your own backend

| Option | What you get | What you give up |
| --- | --- | --- |
| SwiftData with `cloudKitDatabase: .automatic` | Zero sync code. Mirrors the store to the user's private CloudKit database | No control over conflict policy (last writer wins per record), no CKShare sharing in SwiftData's built-in sync at the time of writing, model constraints: no unique attributes, every property optional or defaulted, relationships optional. Hard to observe or debug |
| Core Data `NSPersistentCloudKitContainer` | Same mirroring for Core Data, plus shared and public databases and `CKShare` support (iOS 15+) | Still a black box for merge policy; schema must be CloudKit-compatible |
| **`CKSyncEngine` (iOS 17+)** with your own store | Apple handles scheduling, change tokens, push subscriptions, batching, retries, account changes. You own the local store, record mapping and merge | You still write mapping and conflict code; Apple platforms only; CloudKit quotas and limits; server-side logic is impossible (no server code runs in CloudKit) |
| Own backend (REST or gRPC sync API) | Any platform, server-side merge, search, history, admin tools, analytics, E2E designs you control | You build and run the whole sync service, auth, push, blob storage, and pay for storage that CloudKit gives users from their own iCloud quota |

My recommendation for an Apple-only product: **`CKSyncEngine` with a local SwiftData or GRDB store**. It costs you nothing in server bills (data counts against their iCloud storage), Apple runs the infrastructure, and you still own merge policy and the store. Choose your own backend as soon as Android or web is a real requirement, or if you need server-side features such as shared workspaces with permissions, server search, or business analytics on content.

How `CKSyncEngine` works, in the depth an interviewer wants:

1. You create one engine per database (private, and a second for shared) with a `Configuration` holding the database, the **last state serialisation** you persisted, and a delegate.
2. When a local record changes, you tell the engine: `state.add(pendingRecordZoneChanges: [.saveRecord(id)])` or `.deleteRecord(id)`. The engine keeps that intent in its state, which you persist.
3. When the engine decides to send (soon after changes, respecting system conditions), it calls `nextRecordZoneChangeBatch`, and you build `CKRecord`s on demand from your store.
4. It calls `handleEvent` with events such as `stateUpdate` (persist the new serialisation), `fetchedRecordZoneChanges` (apply remote modifications and deletions), `sentRecordZoneChanges` (mark saved, handle failures like `serverRecordChanged` with the server record attached), and `accountChange` (sign-in, sign-out, switch account: wipe or re-upload local data).
5. It registers CloudKit subscriptions and handles the silent pushes that say "something changed", then fetches automatically. You need the remote notifications background mode.
6. Events are delivered serially, so the delegate handles one at a time; you must not call `fetchChanges` or `sendChanges` from inside `handleEvent`.

> [!WARNING]
> If your app has the iCloud entitlement for `CKSyncEngine` and you also create a SwiftData `ModelContainer` with the default configuration, SwiftData's `.automatic` CloudKit setting tries to mirror the store itself, and your container may fail to load because of unique constraints or non-optional properties. Pass `cloudKitDatabase: .none` explicitly when you run your own sync.

### Real-time and push

- **Foreground**: after each local save, a debounced sync (2 to 5 s). For your own backend, a WebSocket or SSE channel while the app is foregrounded can carry "user X changed record Y" hints; for a notes app a silent push is usually enough, but its timing is not guaranteed, so a strict 5 s target needs the socket.
- **Background**: the server sends a **silent push** (`content-available: 1`, `apns-push-type: background`, priority 5) when the user's data changes. iOS wakes the app for about 30 seconds to pull. Silent pushes are **throttled and best effort**: the system may coalesce or drop them, especially in Low Power Mode or when the user force-quits the app. So you also pull on launch, on foreground and from a `BGAppRefreshTask`.
- **Never put note content in a push.** It is a hint to fetch.
- **Mac and iPad**: same code paths; on the Mac, the app may stay running for days, so periodic foreground sync matters more than background tasks.

### Sharing and collaboration basics

- With CloudKit: copy the note (and its attachments) into its own record zone (a record cannot change zone, so you save new records and delete the old ones) and create a `CKShare` for the zone (zone-wide sharing, iOS 15+), or share a root record. Present `UICloudSharingController` or SwiftUI's `ShareLink` with a CloudKit transfer representation. The recipient accepts through the system, and their app syncs it from the **shared database** with a second sync engine.
- With your own backend: notes belong to a "space" with an ACL; sharing adds a member; the pull feed includes changes to all spaces the user belongs to. Invitations are links with server-side tokens.
- Concurrent edits from two people use the same merge policy. Show presence ("Ana is editing") only if you add a realtime channel; it is optional.
- Permissions are enforced on the server. The client hides the edit UI for read-only shares, but a modified client must still be rejected.

### Widgets, App Intents and Spotlight over the App Group

- **One store file in the App Group container** (`ModelConfiguration(groupContainer: .identifier("group.com.example.notes"))`). The widget opens it read-mostly; App Intents write to it.
- **Widgets do not run continuously.** WidgetKit asks for a timeline, renders it into an archived view and shows that. After the app changes data, call `WidgetCenter.shared.reloadTimelines(ofKind:)`. The widget extension has a small memory budget (tens of MB), so its timeline provider reads only what it shows, with a tight fetch limit.
- **Interactive widgets (iOS 17+)** run an `AppIntent` in the widget extension's process when the user taps a `Button(intent:)` or `Toggle(isOn:intent:)`, for example ticking a checklist item. That intent writes to the shared store and marks the item dirty. The main app learns about it next time it becomes active.
- **Cross-process change detection**: the main app's context does not automatically see writes made by the widget process. On becoming active, consume SwiftData history (iOS 18+) or Core Data persistent history (`NSPersistentStoreRemoteChange` notifications), or simply refetch and trigger a sync. Each process keeps its own history token.
- **App Intents** expose `AddNoteIntent`, `AppendChecklistItemIntent`, and a `NoteEntity` with an `EntityQuery` so Shortcuts and Siri can pick notes by name. `AppShortcutsProvider` gives zero-setup phrases. Intents run in the app's process or an extension; either way they use the same store API.
- **Spotlight**: donate notes with `CSSearchableIndex` (title, snippet, `contentType` text) so system search finds them; remove items on delete. Do not index locked notes.

### Search

- SwiftData `#Predicate` with `localizedStandardContains` works for small data but scans; it is not ranked, matches substrings rather than words, and gets slow at thousands of long bodies.
- Use **SQLite FTS5** in a separate database file (directly or through GRDB) keyed by note ID: tokenised, ranked with `bm25`, prefix queries, snippets for highlighting. Update the index in the same store actor after each committed change, including changes from sync.
- The index is a separate file, so it is not in the same transaction as the note: record the last indexed change and catch up at launch (this also picks up notes written by the widget or an intent). Rebuild the index from the store if its schema version changes or it is missing; it is derived data and can always be regenerated.

### Failure modes and edge cases

| Scenario | Handling |
| --- | --- |
| App killed mid-sync | Dirty flags stay set until the server confirms; the pull cursor is saved in the same transaction as the pulled data. Next launch resumes safely |
| Push succeeded but response lost | Re-push with same base version: server sees the same content and returns accepted, or returns a conflict whose copy equals what we sent, which becomes the new base |
| Clock skew between devices | Ordering uses server versions; device time only for display and final tie-break |
| User signs out of iCloud or switches account | `accountChange` event: stop sync, ask whether to keep local data on device, never upload one account's notes into another account |
| iCloud storage full | `quotaExceeded`: pause uploads, show a clear banner, keep working locally |
| Schema migration while another device is on the old version | Additive record fields only; old clients ignore unknown fields but must **preserve** them on re-upload (keep the raw JSON; CloudKit leaves keys you did not set alone), or they will wipe new fields |
| Huge first sync on a new device | Paginated pull with progress, list usable as soon as the first pages land, attachments lazy |
| Corrupt local store | Detect on open, move aside, rebuild from server; never silently start empty while dirty data might exist |
| Device offline longer than tombstone retention | Server answers "full resync required"; client compares ID sets, deletes clean local rows the server no longer has, and keeps local-only dirty rows as new |
| Widget writes while app is mid-sync | Both go through the store; dirty flag set by widget is picked up by the next pass because the coordinator re-reads dirty rows each pass |

> [!TRAP]
> **Dropping unknown fields.** Version 3 of the app adds `colour` to notes. A device still on version 2 edits the title and uploads its whole record, without `colour`, and the server stores it: the colour is gone on every device. Old clients must round-trip what they do not understand. With your own backend, keep the raw record and modify it, or send only the changed fields. CloudKit saves only the keys you set on the record, so an unknown key survives there, but not if you pack all fields into one encoded blob.

### Performance

- Launch reads only the first screen of the note list (sorted by `updatedAt`, `fetchLimit` around 50, `propertiesToFetch` without bodies). Index `updatedAt` and `folderID` (`#Index` on iOS 18+).
- Keystroke saves are debounced; the editor never triggers a SwiftData save per character.
- Sync work runs off the main actor; applying 500 pulled records is one transaction on the store actor, then one UI refresh.
- Thumbnails generated with QuickLookThumbnailing at display size, cached on disk; never decode a full-resolution scan for a list cell.
- Large bodies: render with TextKit 2 in a `UITextView` or the iOS 26+ rich text `TextEditor`; avoid recomputing attributed strings for the whole note on every change.

### Security and privacy

- Data Protection: the store and attachments use `NSFileProtectionCompleteUntilFirstUserAuthentication` (the default) so background sync works after the first unlock. Locked notes use stronger protection or app-level encryption.
- **Locked notes**: encrypt the body with a key derived from the user's passcode (PBKDF2 or a modern KDF with a salt) and optionally wrapped by a Keychain item protected by biometrics. The server stores ciphertext only; search and Spotlight skip them.
- Tokens for your own backend in the Keychain with an access group shared with extensions that need to sync (usually only the app).
- `PrivacyInfo.xcprivacy` declares any required-reason APIs (for example file timestamp APIs, `UserDefaults`), and the App Store privacy label states that notes are user content not used for tracking.
- Shared notes: permission checks on the server; invitation links expire; removing a member stops their access to future changes (they may keep a local copy, which you should say honestly).

### Testing

- **Merge policy**: table-driven Swift Testing tests with `@Test(arguments:)` covering every field combination, delete versus edit, and checklist set merges.
- **Sync protocol**: an in-memory fake backend that can reorder, duplicate and drop responses; property-based style tests that run random operation sequences on two simulated devices and assert they converge to the same state with no lost text.
- **Store**: tests with `ModelConfiguration(isStoredInMemoryOnly: true)`, plus migration tests that open fixtures from every shipped schema version.
- **CloudKit adapter**: thin; tested against the development environment in a nightly job, with a reset zone per run.
- **Extensions**: unit tests for timeline providers and intents against an in-memory store; UI tests for widget configuration are limited, so keep logic out of the widget views.
- **Manual chaos**: Network Link Conditioner, airplane mode during upload, two devices editing the same note offline.

### Observability

- Sync health: passes per day, pass duration, records pushed and pulled, push conflict rate, **conflict-copy rate**, time from local save to server acknowledgement, dirty records older than 24 hours (should be near zero).
- Errors by code (`quotaExceeded`, `networkFailure`, `zoneNotFound`, auth errors), by app version.
- Store: open failures, migration failures, store size distribution, attachment cache size.
- Privacy: no note content or titles in logs or analytics, ever. Log IDs and counts only.
- Support tool: a hidden "export sync diagnostics" that writes counters and the last N sync events (no content) to a file the user can attach.

### Rollout and feature flags

- New sync protocol versions behind a server-controlled flag, rolled out per user cohort, with the server able to tell clients to stop syncing ("sync paused for maintenance") without a release.
- Schema changes ship in two steps: first a release that **reads and preserves** the new field, then, once most users are on it, a release that writes it.
- A kill switch for interactive widget writes and for eager attachment downloads.
- Migrating existing users from one sync backend to another (for example from `NSPersistentCloudKitContainer` mirroring to `CKSyncEngine`) is a one-way, per-device migration with a marker in the store; both systems must never write the same CloudKit zone at once.

### Trade-offs to state

| Decision | Chosen | Rejected and why |
| --- | --- | --- |
| Source of truth | Local store | Server-first would break offline editing |
| Merge | Field-level three-way merge with conflict copies | Whole-record last writer wins loses edits; CRDTs are heavier than the product needs today |
| Sync transport | `CKSyncEngine` for Apple-only | SwiftData automatic sync hides merge policy and lacks sharing; own backend only when cross-platform |
| Deletes | Tombstones with retention | Hard deletes cannot propagate reliably |
| Attachments | Separate content-addressed pipeline, lazy originals | Syncing blobs with text would block text sync and waste storage |
| Search | FTS5 side index plus Spotlight | Predicates are unranked and slow at scale |

### What a senior answer adds

- Says out loud that **"offline-first" is a data-ownership decision**, then derives tombstones, base snapshots and per-field merge from it, instead of listing features.
- Distinguishes **conflicts that are real** (both changed the same field) from false conflicts created by coarse-grained last writer wins.
- Knows the Apple-specific traps: SwiftData's automatic CloudKit mirroring, `@Model` types not being `Sendable`, cross-process changes from extensions not being observed automatically, silent push throttling.
- Treats schema evolution across devices on different app versions as a first-class problem.
- Brings numbers: debounce intervals, page sizes, tombstone retention, cache caps.
- Plans how to know it works: conflict-copy rate and "dirty older than 24 h" are the two metrics that would page someone.

## Code examples

### The model, in an App Group store, with sync metadata

```swift
import Foundation
import SwiftData

@Model
final class Note {
    @Attribute(.unique) var id: UUID          // client-generated sync identity
    var title: String
    var body: String
    var folderID: UUID?
    var isPinned: Bool
    var updatedAt: Date
    var deletedAt: Date?                      // tombstone, purged later
    // Sync metadata
    var isDirty: Bool                         // local changes not yet confirmed
    var serverVersion: Int64?                 // version we last agreed with the server
    var baseFields: Data?                     // encoded NoteFields at serverVersion

    init(id: UUID = UUID(), title: String, body: String, folderID: UUID? = nil) {
        self.id = id
        self.title = title
        self.body = body
        self.folderID = folderID
        self.isPinned = false
        self.updatedAt = .now
        self.isDirty = true
    }
}

/// Value snapshot that can cross actor boundaries and go over the wire.
struct NoteFields: Codable, Sendable, Equatable {
    var title: String
    var body: String
    var folderID: UUID?
    var isPinned: Bool
    var isDeleted: Bool
}

enum SharedStore {
    static let groupID = "group.com.example.notes"

    static func makeContainer() throws -> ModelContainer {
        let configuration = ModelConfiguration(
            "Notes",
            schema: Schema([Note.self]),
            groupContainer: .identifier(groupID),   // shared with widget and intents
            cloudKitDatabase: .none                 // we run our own sync
        )
        return try ModelContainer(for: Note.self, configurations: configuration)
    }
}
```

### A `@ModelActor` store that hands out `Sendable` snapshots

```swift
import Foundation
import SwiftData

struct DirtyNote: Sendable {
    let id: UUID
    let baseVersion: Int64?
    let fields: NoteFields
}

@ModelActor
actor NoteStore {
    func create(title: String, body: String) throws -> UUID {
        let note = Note(title: title, body: body)
        modelContext.insert(note)
        try modelContext.save()
        return note.id
    }

    func dirtyNotes(limit: Int) throws -> [DirtyNote] {
        var descriptor = FetchDescriptor<Note>(predicate: #Predicate { $0.isDirty })
        descriptor.fetchLimit = limit
        return try modelContext.fetch(descriptor).map { note in
            DirtyNote(id: note.id, baseVersion: note.serverVersion, fields: note.fields)
        }
    }

    /// Server accepted our copy: it becomes the new base for future merges.
    func markAccepted(id: UUID, version: Int64, sentFields: NoteFields) throws {
        guard let note = try fetch(id) else { return }
        note.serverVersion = version
        note.baseFields = try JSONEncoder().encode(sentFields)
        // Only clear dirty if the user did not edit again while we were uploading.
        if note.fields == sentFields { note.isDirty = false }
        try modelContext.save()
    }

    private func fetch(_ id: UUID) throws -> Note? {
        var descriptor = FetchDescriptor<Note>(predicate: #Predicate { $0.id == id })
        descriptor.fetchLimit = 1
        return try modelContext.fetch(descriptor).first
    }
}

extension Note {
    var fields: NoteFields {
        NoteFields(title: title, body: body, folderID: folderID,
                   isPinned: isPinned, isDeleted: deletedAt != nil)
    }
}
```

The `if note.fields == sentFields` check is the detail people miss: the user can keep typing during the upload, and clearing the dirty flag unconditionally would lose those keystrokes from the next sync.

### Three-way merge per field

```swift
import Foundation

struct MergeResult: Sendable, Equatable {
    var fields: NoteFields
    var conflictCopyBody: String?   // local body preserved as a new note when both changed it
    var discardedTitle: String?     // losing title, kept in the note's history
}

/// Pure function: no I/O, no actors, exhaustively testable.
func merge(base: NoteFields?, local: NoteFields, remote: NoteFields) -> MergeResult {
    func pick<T: Equatable>(_ field: KeyPath<NoteFields, T>) -> (value: T, clash: Bool) {
        let l = local[keyPath: field], r = remote[keyPath: field]
        if l == r { return (l, false) }
        if let base {
            if l == base[keyPath: field] { return (r, false) }   // only remote changed
            if r == base[keyPath: field] { return (l, false) }   // only local changed
        }
        return (r, true)   // both changed, or no base to compare with: remote wins by default
    }

    let title = pick(\.title)
    let body = pick(\.body)

    // Edit beats delete, but only an edit on a side that did not delete the note itself.
    func isLiveEdit(_ side: NoteFields) -> Bool {
        let before = base ?? remote
        return !side.isDeleted && (side.title != before.title || side.body != before.body)
    }
    let deleted = pick(\.isDeleted).value && !isLiveEdit(local) && !isLiveEdit(remote)

    return MergeResult(
        fields: NoteFields(title: title.value, body: body.value, folderID: pick(\.folderID).value,
                           isPinned: pick(\.isPinned).value, isDeleted: deleted),
        conflictCopyBody: body.clash ? local.body : nil,   // never lose typed text
        discardedTitle: title.clash ? local.title : nil
    )
}
```

### A sync coordinator that coalesces concurrent requests

```swift
import Foundation

protocol SyncAPI: Sendable {
    func push(_ changes: [DirtyNote]) async throws -> [PushResult]
    func pull(cursor: String?, limit: Int) async throws -> PullPage
}

enum PushResult: Sendable {
    case accepted(id: UUID, version: Int64)
    case conflict(id: UUID, serverVersion: Int64, server: NoteFields)
}

struct PullPage: Sendable {
    let changes: [(id: UUID, version: Int64, fields: NoteFields)]
    let nextCursor: String?
    let hasMore: Bool
}

protocol SyncStore: Sendable {
    func dirtyNotes(limit: Int) async throws -> [DirtyNote]
    func apply(_ results: [PushResult], sent: [DirtyNote]) async throws
    func applyRemote(_ page: PullPage) async throws   // merges and stores cursor in one transaction
    func cursor() async throws -> String?
}

actor SyncCoordinator {
    private let api: any SyncAPI
    private let store: any SyncStore
    private var inFlight: Task<Void, any Error>?
    private var rerunRequested = false

    init(api: any SyncAPI, store: any SyncStore) {
        self.api = api
        self.store = store
    }

    /// Safe to call from anywhere, any number of times.
    func requestSync() async throws {
        if let inFlight {
            rerunRequested = true            // new changes arrived mid-pass
            return try await inFlight.value
        }
        let task = Task { try await self.runPasses() }
        inFlight = task
        try await task.value
    }

    func cancel() { inFlight?.cancel() }     // for a background task's expiration handler

    private func runPasses() async throws {
        // Cleared here, with no await after the last rerun check, so no request is missed.
        defer { inFlight = nil }
        repeat {
            rerunRequested = false
            try await pushAll()
            try await pullAll()
        } while rerunRequested && !Task.isCancelled
    }

    private func pushAll() async throws {
        while true {
            let batch = try await store.dirtyNotes(limit: 100)
            guard !batch.isEmpty else { return }
            let results = try await api.push(batch)
            try await store.apply(results, sent: batch)   // conflicts are merged and stay dirty
            for case .conflict in results { rerunRequested = true }   // push the merged rows next pass
            if batch.count < 100 { return }
        }
    }

    private func pullAll() async throws {
        var cursor = try await store.cursor()
        var hasMore = true
        while hasMore {
            try Task.checkCancellation()
            let page = try await api.pull(cursor: cursor, limit: 500)
            try await store.applyRemote(page)
            cursor = page.nextCursor
            hasMore = page.hasMore
        }
    }
}
```

> [!NOTE]
> `pushAll` stops when a batch comes back smaller than the limit. A conflict leaves the merged row dirty, so it asks for one more pass, which pushes it with the new base version. In production you also cap attempts per row, so a row that keeps conflicting cannot turn this into a hot loop, and surface such rows.

### `CKSyncEngine` delegate in outline

```swift
import CloudKit

actor CloudNotesSync: CKSyncEngineDelegate {
    private let store: any CloudRecordStore
    private var engine: CKSyncEngine?

    init(store: any CloudRecordStore) { self.store = store }

    func start(savedState: CKSyncEngine.State.Serialization?) {
        let configuration = CKSyncEngine.Configuration(
            database: CKContainer.default().privateCloudDatabase,
            stateSerialization: savedState,
            delegate: self
        )
        let engine = CKSyncEngine(configuration)
        if savedState == nil {                       // first run: the custom zone must exist
            engine.state.add(pendingDatabaseChanges: [.saveZone(CKRecordZone(zoneID: NotesZone.id))])
        }
        self.engine = engine
    }

    /// Called by the store after a local commit. Moving a note to the trash is a save that
    /// sets `deletedAt`; pass `deleted: true` only when the trash purges it.
    func noteChanged(_ recordName: String, deleted: Bool) {
        let id = CKRecord.ID(recordName: recordName, zoneID: NotesZone.id)
        engine?.state.add(pendingRecordZoneChanges: [deleted ? .deleteRecord(id) : .saveRecord(id)])
    }

    func handleEvent(_ event: CKSyncEngine.Event, syncEngine: CKSyncEngine) async {
        switch event {
        case .stateUpdate(let update):
            await store.saveEngineState(update.stateSerialization)   // persist every time
        case .fetchedRecordZoneChanges(let changes):
            for modification in changes.modifications {
                await store.applyRemote(NoteRecordSnapshot(modification.record))
            }
            for deletion in changes.deletions {
                await store.applyRemoteDeletion(deletion.recordID.recordName)
            }
        case .sentRecordZoneChanges(let sent):
            for saved in sent.savedRecords {
                await store.markSynced(NoteRecordSnapshot(saved))
            }
            for failure in sent.failedRecordSaves where failure.error.code == .serverRecordChanged {
                guard let server = failure.error.serverRecord else { continue }
                await store.mergeWithServer(NoteRecordSnapshot(server))   // three-way merge
                syncEngine.state.add(pendingRecordZoneChanges: [.saveRecord(server.recordID)])
            }
        case .accountChange(let change):
            await store.handleAccountChange(isSignOut: change.changeType.isSignOut)
        default:
            break
        }
    }

    func nextRecordZoneChangeBatch(_ context: CKSyncEngine.SendChangesContext,
                                   syncEngine: CKSyncEngine) async -> CKSyncEngine.RecordZoneChangeBatch? {
        let pending = syncEngine.state.pendingRecordZoneChanges
            .filter { context.options.scope.contains($0) }
        let store = self.store
        return await CKSyncEngine.RecordZoneChangeBatch(pendingChanges: pending) { recordID in
            // Build the CKRecord from the stored system fields so the change tag is preserved.
            await store.makeRecord(for: recordID.recordName)   // nil skips the change
        }
    }
}
```

`CloudRecordStore`, `NoteRecordSnapshot`, `NotesZone` and the `isSignOut` helper are your own types: a `Sendable` protocol over the store, a value type that copies the fields out of a `CKRecord`, a constant zone ID, and a small extension on the account change type. The shape to remember: persist state on every `stateUpdate`, never build records from scratch (start from stored system fields), merge on `serverRecordChanged` and re-queue.

### An App Intent and an interactive widget writing to the shared store

```swift
import AppIntents
import WidgetKit
import SwiftData

struct AddNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Note"
    static let description = IntentDescription("Creates a note in your notes app.")

    @Parameter(title: "Text") var text: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let container = try SharedStore.makeContainer()
        let store = NoteStore(modelContainer: container)
        let title = String(text.prefix(60))
        _ = try await store.create(title: title, body: text)
        WidgetCenter.shared.reloadTimelines(ofKind: "RecentNotes")
        return .result(dialog: "Added \(title).")
    }
}

struct NotesShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AddNoteIntent(),
                    phrases: ["Add a note in \(.applicationName)"],
                    shortTitle: "Add Note",
                    systemImageName: "square.and.pencil")
    }
}
```

The new note is created dirty, so the app's next sync pass uploads it. If the intent runs in the app's process, you can also call the coordinator directly; if it runs in an extension, the app notices the change when it becomes active.

### Donating notes to Spotlight

```swift
import CoreSpotlight
import UniformTypeIdentifiers

func indexInSpotlight(_ notes: [(id: UUID, title: String, snippet: String, isLocked: Bool)]) async throws {
    let items = notes.filter { !$0.isLocked }.map { note in
        let attributes = CSSearchableItemAttributeSet(contentType: .text)
        attributes.title = note.title
        attributes.contentDescription = String(note.snippet.prefix(300))
        return CSSearchableItem(uniqueIdentifier: note.id.uuidString,
                                domainIdentifier: "notes",
                                attributeSet: attributes)
    }
    try await CSSearchableIndex.default().indexSearchableItems(items)
}
```

### Testing the merge policy with Swift Testing

```swift
import Testing
import Foundation

struct MergeTests {
    let base = NoteFields(title: "Groceries", body: "milk", folderID: nil, isPinned: false, isDeleted: false)

    @Test func changesToDifferentFieldsBothSurvive() {
        var local = base; local.title = "Weekend groceries"
        var remote = base; remote.isPinned = true
        let result = merge(base: base, local: local, remote: remote)
        #expect(result.fields.title == "Weekend groceries")
        #expect(result.fields.isPinned)
        #expect(result.conflictCopyBody == nil)
    }

    @Test func concurrentBodyEditsKeepAConflictCopy() {
        var local = base; local.body = "milk, eggs"
        var remote = base; remote.body = "milk, bread"
        let result = merge(base: base, local: local, remote: remote)
        #expect(result.fields.body == "milk, bread")
        #expect(result.conflictCopyBody == "milk, eggs")
    }

    @Test func editBeatsDelete() {
        var local = base; local.body = "milk, eggs"
        var remote = base; remote.isDeleted = true
        #expect(merge(base: base, local: local, remote: remote).fields.isDeleted == false)
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"We use last writer wins on the record."** It silently drops one side of every concurrent edit, including the very common case where the two edits touched different fields. Say field-level three-way merge with a stored base, and name what happens when the same field really clashes.

> [!TRAP]
> **Hard deletes.** If deleting removes the row, the other devices never learn about the delete (there is nothing to sync), or a device that was offline re-uploads the note. Deletes are tombstones until every device has had a chance to see them.

> [!TRAP]
> **Passing `@Model` objects to a background actor.** SwiftData models are bound to their `ModelContext` and are not `Sendable`. Swift 6 rejects it at compile time; in older code it "works" until it crashes. Pass `PersistentIdentifier` or value snapshots, and fetch again inside the other actor.

> [!TRAP]
> **Ordering by device clocks.** A device whose clock is an hour fast wins every last-writer-wins tie for an hour. Use server versions for ordering and only use `updatedAt` for display.

> [!WARNING]
> **Clearing the dirty flag after upload without checking.** The user kept typing while the request was in flight. If you clear `isDirty` unconditionally, those edits stay local until the next unrelated edit, and may be lost if a remote change then overwrites the base. Compare what you sent with what is stored now.

> [!WARNING]
> **Assuming silent pushes arrive.** They are throttled, coalesced, and not delivered at all after the user force-quits the app. Always pull on launch, on foreground and in a background refresh task.

Other common misses:

- Saving the pull cursor before the pulled data is committed (a crash then skips those changes forever).
- Storing attachments as blobs inside the SQLite file.
- Forgetting the widget and intents run in another process with their own memory limits and their own view of the store.
- Debouncing sync but not local saves, or the other way round.
- No plan for iCloud account changes.

## Interview questions

### Q1. What does "offline-first" mean for the architecture of a notes app?

It means the local database is the primary place data is written and the only thing the UI reads. Every user action is a local transaction that succeeds immediately, whatever the network is doing. Sync is a separate background protocol that exchanges changes with a server and other devices, and it must handle the fact that several devices may have edited the same data with nobody arbitrating at the time. That single decision brings in client-generated IDs, per-record sync metadata (a server version and a base snapshot), dirty tracking, tombstones for deletes, a resumable pull cursor committed with the data, and an explicit conflict policy. It also means sync is invisible most of the time: the user should only see a status when something needs their attention, such as a full iCloud quota.

### Q2. How do you track which local changes need to be uploaded?

For a notes app I use a dirty flag on each syncable row plus the server version and a stored copy of the fields as last agreed with the server. A sync pass reads dirty rows, sends their current state with the base version, and clears the flag only when the server accepts and the row has not been edited again in the meantime. This naturally coalesces many edits of one note into one upload. An append-only change log is the alternative: necessary for operation-based sync such as CRDTs, and useful to detect changes from other processes. SwiftData history on iOS 18 and Core Data persistent history tracking provide such a log, which I use for cross-process change detection rather than as the upload queue.

### Q3. Walk me through resolving a conflict when two devices edit the same note offline.

Both devices have the same base version, say 41. Device A uploads first and the server moves to version 42. Device B uploads with base 41; the server sees the mismatch and returns a conflict with its version 42. Device B now has three copies: the base (stored when it last synced), its local copy, and the server copy. It merges per field: a field changed only on one side takes that side's value; a field changed identically on both is fine; a field changed differently on both is a real conflict. For the title and folder I let the server copy win and keep the losing title in the note's history. For the body I first try a line-level merge and, if that fails, keep the server body and save the local body as a conflict copy note, because typed text must never disappear. Then it uploads the merged result with base 42.

### Q4. Why do you need tombstones, and how long do you keep them?

Because a delete has to be synced like any other change. If deleting removes the row, there is nothing to send, other devices keep the note, and a device that was offline re-uploads it as if it were new. A tombstone is the row with a `deletedAt` timestamp; it syncs, other devices hide the note, and it supports a trash with restore. The server keeps tombstones longer than the longest offline period it supports, for example 90 days. A device that comes back after that gets a "full resync required" answer and reconciles by comparing ID sets. Locally, tombstones are purged once the server has confirmed them and the trash window has passed.

### Q5. CKSyncEngine, SwiftData's automatic CloudKit sync, or your own backend: how do you choose?

SwiftData with automatic CloudKit is the fastest start but gives me no control over conflicts, no CKShare-based sharing in its built-in sync at the time of writing, and constraints on the model: no unique attributes, everything optional or defaulted. `NSPersistentCloudKitContainer` adds sharing and shared databases but is still a black box for merging. `CKSyncEngine`, iOS 17+, handles scheduling, change tokens, subscriptions, batching and account changes, while I keep my own store and merge policy; for an Apple-only notes app that is my default, and users' data counts against their own iCloud storage. I choose my own backend when Android or web is required, or when I need server logic: permissions for shared workspaces, server-side search, revision history or analytics on content.

### Q6. How does CKSyncEngine actually work?

You create an engine per database with a configuration containing the database, the last state serialisation you saved, and a delegate. When a local record changes, you add a pending save or delete to the engine's state. The engine decides when to sync, respecting system conditions; when sending, it asks your delegate for the next batch and you build `CKRecord`s on demand, ideally from stored system fields so the change tag is preserved. It reports events to `handleEvent`: state updates you must persist, fetched modifications and deletions to apply, sent results including failures such as `serverRecordChanged` with the server record attached, and account changes. It sets up subscriptions so silent pushes trigger fetches. Events arrive serially, and you must not call `fetchChanges` or `sendChanges` from inside the event handler.

### Q7. How do the widget and App Intents share data with the app, and what goes wrong?

The store lives in the App Group container and every process opens the same SQLite file through the same store API. SQLite's locking and write-ahead log keep concurrent access consistent, as long as no process is suspended while holding a lock, because iOS then terminates it. The other problems are elsewhere. First, the app's context does not see writes from the widget's process automatically, so on becoming active it consumes persistent history or refetches. Second, the widget extension has a tight memory budget, so its timeline provider fetches only what it renders with a fetch limit. Third, widgets show archived snapshots; after the app changes data it must call `reloadTimelines`. Fourth, interactive widget buttons run an `AppIntent` in the extension, which writes to the store and marks rows dirty; the app syncs them later. And with SwiftData, I set `cloudKitDatabase: .none` so no process tries to mirror the store on its own.

### Q8. Your sync function can be called from a save, a push, a timer and a background task at the same time. How do you keep it safe?

I put it in an actor, but an actor alone is not enough because actors are re-entrant: two calls can both enter `sync()` and interleave at every `await`, running two passes over the same dirty rows. So the coordinator keeps the in-flight `Task`: if a pass is running, a new caller sets a "run again" flag and awaits the existing task; when the pass finishes it loops once more if the flag was set. That coalesces any number of triggers into at most one running pass plus one follow-up. The pass itself checks cancellation between pages, and the store applies each page in one transaction so cancelling midway leaves consistent data.

### Q9. How do you sync attachments without hurting text sync?

They use a separate pipeline. Text sync carries only attachment metadata: ID, content hash, size, type. Files are content-addressed by SHA-256: the client asks the server whether the hash exists, gets a pre-signed upload URL if not, and uploads with a background `URLSession` so the transfer survives suspension and is retried by the system. With CloudKit the equivalent is a `CKAsset`, with a separate record per attachment so large assets do not slow down note records. On other devices, thumbnails download eagerly and originals on demand or on Wi-Fi and power. A size-capped LRU cache evicts originals, never data that has not been uploaded. Files live in the App Group container, not as blobs in SQLite.

### Q10. A user's iPad has been offline for four months. What happens when it reconnects?

First it pushes its dirty rows. Many will conflict because the server moved on, and they merge against their stored bases, so nothing typed on the iPad is lost. Then it pulls from its old cursor. If the server still has the change feed back to that point, it returns paginated changes; I apply them in pages of a few hundred per transaction, with a progress indicator, and the list is usable from the first page. If the cursor is older than the server's tombstone and change-log retention, the server says "full resync": the client downloads the full set of current IDs and versions, deletes local rows that are missing from it and are clean, keeps local-only dirty rows as new notes, and re-downloads changed rows. Attachments stay lazy throughout.

### Q11. How do you evolve the schema when devices run different app versions?

Changes are additive and shipped in two steps. The first release reads the new field and, critically, preserves it when uploading, so older and newer clients do not erase each other's data. CloudKit saves only the keys I set, so unknown keys survive as long as I don't pack all fields into one blob; with my own backend, the server merges partial updates or the client round-trips unknown fields. Only when most active devices are on that release does a second release start writing the field. Locally, SwiftData migrations use a `VersionedSchema` and a `SchemaMigrationPlan`, and I test opening fixtures from every shipped schema version. A breaking change gets a new record type and a dual-write period.

### Q12. Would you use CRDTs here?

Not at first. A CRDT merges concurrent edits deterministically, which is ideal for real-time co-editing of the same text. But it adds metadata per character, documents grow and need compaction, the server must store and relay operations rather than whole records, and it is harder to debug and migrate. For personal notes with occasional sharing, field-level three-way merge with conflict copies loses nothing and is simple. I would instrument the conflict-copy rate per thousand syncs and per shared note, and if sharing grows into simultaneous editing and that rate becomes a real support problem, move note bodies to a text CRDT such as Automerge's, keeping metadata fields on the simpler model.

### Q13. How do you implement fast offline search?

SwiftData predicates with `localizedStandardContains` scan every body and are not ranked, so beyond a few hundred notes they are slow and give poor results. I keep a SQLite FTS5 index in a separate database file, keyed by note ID, updated by the store actor after each commit including those from sync. FTS5 gives tokenisation, prefix queries, `bm25` ranking and snippets for highlighting. It is derived data, so if it is missing or its version changes I rebuild it in the background. For system-wide search I donate notes to Core Spotlight with `CSSearchableIndex`, skipping locked notes, and remove them on delete.

### Q14. What would you monitor to know sync is healthy, and what would page someone?

Passes per user per day, pass duration, records pushed and pulled, conflict rate, conflict-copy rate, latency from local save to server acknowledgement, error codes such as quota exceeded and zone not found, store open and migration failures, all segmented by app and OS version, and never containing note content. Two metrics would page: dirty records older than 24 hours on devices that have been online (sync is stuck, data is at risk), and a jump in conflict-copy rate after a release (merge logic regressed). Store open failures would page too, because they can mean data loss. Each new sync behaviour ships behind a flag with a server-side pause switch, so the first response to an alert is to stop the damage without a release.

## Recap

- The local store is the single source of truth; writes never wait for the network.
- Every syncable row has a client UUID, server version, stored base snapshot, dirty flag and a tombstone field.
- Merge per field with a three-way merge; real body conflicts produce a conflict copy, edit beats delete.
- Pull cursor or change token is committed in the same transaction as the data it describes.
- `CKSyncEngine` (iOS 17+) for Apple-only; own backend for cross-platform or server features; set `cloudKitDatabase: .none` when you run your own sync.
- `@ModelActor` store, `Sendable` snapshots across actors, and a coordinator that coalesces re-entrant sync calls.
- Attachments: content-addressed, background `URLSession` or `CKAsset`, lazy originals, size-capped cache.
- App Group store shared by app, widget and intents; detect cross-process changes with history or refetch; reload widget timelines.
- FTS5 for offline search, Core Spotlight for system search, locked notes excluded.
- Watch dirty-older-than-24-hours and conflict-copy rate; ship schema changes read-first, write-later.
