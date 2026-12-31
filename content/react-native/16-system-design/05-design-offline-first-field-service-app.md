---
title: "Design an Offline-First Field Service App in React Native"
summary: A technician app that works for days without a network, built on a local SQLite database as the source of truth, a transactional outbox, delta sync with cursors and tombstones, field-level conflict rules, a resumable photo pipeline that runs natively in the background, server-defined forms that autosave, safe schema migrations under OTA, and the JS-thread limits that shape all of it.
level: senior
tags: [system-design, offline-first, sync, sqlite, outbox, conflict-resolution, attachments, background-tasks, forms, migrations, react-native]
checked: 2026-12-23
---

## Overview

> "Design a React Native app for field technicians. Each morning a technician gets a schedule of work orders. They drive to sites, often work in basements and plant rooms with no signal, fill in inspection checklists defined by the back office, take many photos, record parts used and time spent, capture the customer's signature and close the job. They may be offline for hours, sometimes days. Dispatchers can reassign or change jobs at any time. Nothing a technician records may ever be lost."

This is the classic offline-first prompt, and in a React Native interview it tests two things at once. The first is distributed-systems thinking on a phone: a local source of truth, an outbox, idempotent sync, conflicts and deletions. The second is whether you know what the JavaScript runtime can and cannot be trusted with: it is single-threaded, it may not be running when the OS gives you background time, it can be reloaded by an OTA update in the middle of a form, and a large `JSON.parse` blocks every tap.

The organising idea:

- **The local database is the source of truth for the UI.** Screens read from SQLite through reactive queries and never wait on the network.
- **Every user action is one local transaction** that changes the data and appends a mutation to an **outbox** in the same transaction. If the transaction commits, the intent is durable.
- **Sync is a background process with two directions**: push the outbox in order with idempotency keys, pull server changes since a cursor, including tombstones. It is restartable at any point.
- **Binary data travels on its own lane**: photos and signatures are files on disk with metadata rows, uploaded by a resumable, native background transfer, never inlined into the data sync.
- **Conflicts are resolved by business rules per field and per entity type**, and the technician's captured evidence is never silently discarded.

> [!NOTE]
> **Coming from Flutter or iOS:** the architecture is the same one you would build with Drift or Isar in Flutter, or SwiftData or Core Data with your own sync engine on iOS: local store, outbox, delta pull, merge. What changes in React Native is where the work runs. Database calls go through JSI into native SQLite, so the query itself can run off the JS thread, but turning rows into JavaScript objects, parsing sync payloads and rendering all compete for the single JS thread. And background execution means a native task waking your JavaScript runtime, which is far heavier than waking a Dart isolate or a Swift `BGTask` handler.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| How long can a technician be offline? | Size of local data, token expiry, conflict window | Hours typically, up to 3 days in remote regions |
| Company-managed devices or personal phones? | MDM, encryption policy, storage budget, update control | Managed Android rugged devices and iPads, under MDM |
| Do dispatchers edit jobs while technicians work offline? | Conflict design | Yes: reschedule, reassign, cancel, add notes |
| How many photos per job, at what size? | Storage, upload strategy, cellular cost | 20 to 80 photos, about 300 to 600 KB each after compression |
| Are forms fixed or defined by the back office? | Form engine, template versioning | Server-defined templates, changed monthly |
| Existing backend or greenfield? | Sync engine choice | Existing REST services and Postgres; sync API can be added |
| Regulatory needs (audit trail, signatures)? | Immutability, timestamps, retention | Signed reports must be immutable with an audit trail |
| Expo or bare? | How native background transfer is added | Expo with development builds and local native modules |

### Functional requirements

1. Download today's and the next few days' jobs, with customer, site, asset history and the form templates they need.
2. Start travel, arrive, start work, pause, complete: a job status flow with timestamps.
3. Fill in dynamic checklists with conditional questions, validation, measurements and photos per question.
4. Capture photos and annotate them; capture a customer signature.
5. Record parts used from a local catalogue and time entries.
6. Complete a job and generate a report, fully offline.
7. See what is pending upload, what failed and when the device last synced.
8. Receive dispatcher changes (new job, reassignment, cancellation) when connectivity allows.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Durability | Zero loss of recorded data, including across crashes, force quits, OTA reloads and low battery shutdowns |
| Offline duration | Fully functional for 3 days without a network |
| UI latency | Every action responds from local data in under 100 ms; no screen shows a network spinner for its own data |
| Sync freshness | Changes pushed within a minute of connectivity returning while the app is open |
| Media | Uploads resume after interruption; Wi-Fi-only option for media |
| Storage | Local data under about 200 MB excluding media; media evicted only after confirmed upload |
| Security | Encrypted at rest, remote wipe through MDM, no data visible after sign-out |
| Supported versions | Devices on app versions up to 60 days old still sync |

### Back-of-envelope numbers

- **Jobs**: 6 to 10 per technician per day; syncing 3 days ahead is about 30 jobs. Each job with customer, site, last 20 asset service records and its form response is about 20 to 50 KB of JSON. Total working set: **a few MB**, comfortably on device.
- **Form templates**: 50 active templates at 20 to 100 KB each, about 3 MB, versioned and rarely changing.
- **Parts catalogue**: 20,000 parts at about 200 bytes is about 4 MB; synced by delta, searched locally with an FTS index.
- **Photos**: 60 photos at 450 KB is **27 MB per job**, around 250 MB per day per technician. Media dominates everything: it needs its own queue, resumable uploads, Wi-Fi preference and careful eviction.
- **Outbox**: a day of offline checklist work is a few thousand small mutations. Batching 100 per request means a few dozen requests when connectivity returns.
- **JS thread cost**: parsing a 5 MB JSON page can take hundreds of milliseconds on a low-end Android device and blocks every interaction. So pull pages are capped (for example 500 records or 1 MB), and applying them is chunked.

### Out of scope

Dispatch optimisation and routing, the back-office form designer, invoicing and ERP integration, technician onboarding. They appear as backend services.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["React Native app"]
    UI["Screens and form engine"] --> RQ["Reactive queries"]
    UI --> CMD["Commands: one transaction each"]
    CMD --> DB["SQLite: data, outbox, cursors"]
    RQ --> DB
    SYNC["Sync engine in JS"] --> DB
    MEDIA["Media service"] --> FILES["Files in documents dir"]
    MEDIA --> DB
  end
  subgraph NATIVE["Native layer"]
    SQL["SQLite over JSI"]
    BGT["Background transfer: URLSession and WorkManager"]
    TASK["Background task scheduler"]
  end
  subgraph BACKEND["Backend"]
    SAPI["Sync API: push and pull"] --> DOM["Job, form, parts services"]
    DOM --> PG["Postgres with change log"]
    UPL["Upload service: presigned and resumable"] --> OBJ["Object storage"]
    DOM --> PUSHS["Push: sync hints"]
  end
  DB --> SQL
  SYNC --> SAPI
  MEDIA --> BGT
  BGT --> UPL
  TASK --> SYNC
  PUSHS --> TASK
```

What to say while drawing:

- **Screens never call the network for their own data.** They query SQLite. The network exists only inside the sync engine and the media service.
- **Commands** are the only way to change data: `completeChecklistItem`, `addPartUsage`, `startJob`, `captureSignature`. Each is one SQLite transaction that updates rows and appends to the outbox.
- **The sync engine** is JavaScript, because its rules change with the product and it benefits from OTA fixes. It runs while the app is in the foreground and opportunistically in background tasks.
- **Background transfer for media is native.** iOS background `URLSession` and Android WorkManager keep uploading while the app is suspended or killed by the system, with no JavaScript involved.
- **The backend keeps a change log** (an append-only sequence per scope) that powers cursor-based pulls and tombstones.

### Module breakdown

| Package | Owns | Notes |
| --- | --- | --- |
| `@field/db` | Schema, migrations, typed queries, transaction helper, change notifications | The only package that talks to SQLite |
| `@field/domain` | Entities, job status machine, merge rules, validation | Pure TypeScript, heavily unit tested |
| `@field/commands` | User intents as transactions plus outbox entries | Called by screens and hooks |
| `@field/sync` | Push, pull, cursors, conflict handling, single-flight scheduler | Runs in foreground and background |
| `@field/media` | Capture, compression, file storage, upload queue, eviction | Calls the native transfer module |
| `@field/native-transfer` | TurboModule over background `URLSession` and WorkManager | Narrow, stable native surface |
| `@field/forms` | Template parser, form renderer, conditional logic, autosave | Uses react-hook-form and zod schemas built from templates |
| `@field/ui` | Design system, large touch targets, glove-friendly controls | Field ergonomics matter |

## How it works under the hood

### Choosing the local store and sync engine

| Option | Strengths | Costs | Fit here |
| --- | --- | --- | --- |
| **SQLite + own sync** (`op-sqlite` or `expo-sqlite`, optionally Drizzle ORM) | Full control of schema, queries, FTS, encryption (SQLCipher builds exist for both), protocol fits the existing backend | You build outbox, cursors, conflicts and tests yourself | Chosen: the domain has strong business rules for conflicts |
| **Sync engine on SQLite** (for example PowerSync with Postgres) | Mature replication, partial sync rules, upload queue, reactive queries out of the box | Vendor or self-hosted service, backend schema coupling, write path still needs your API | Strong alternative if the backend is Postgres and the team is small |
| **WatermelonDB** | Lazy loading, reactive observables, a defined sync protocol (`pullChanges` and `pushChanges`) | Its own model layer and conventions; you still implement the server side | Good for very large local datasets |
| **Realm** | Object database with live objects | MongoDB's Atlas Device Sync and the Device SDKs reached end of life on 30 September 2025; the database continues only as a community open-source project | Not for a new design; a migration topic if you meet it in legacy code |
| **AsyncStorage or MMKV only** | Simple key-value | No queries, no transactions across keys, no indexes | Only for small settings and flags |

> [!SENIOR]
> The senior move is to separate **the store** from **the sync protocol**. Pick SQLite because you need transactions, indexes, full-text search and encryption; then decide whether to build the protocol or adopt an engine. Name the deciding factor: here, conflict rules are business rules (a job cancelled by dispatch but completed by the technician must still be billed and reviewed), so owning the protocol is worth the cost. With a simpler domain and a Postgres backend, an engine like PowerSync saves months.

**Driver choice.** `op-sqlite` is a JSI binding focused on speed, with options such as SQLCipher, extensions and reactive queries. `expo-sqlite` is the Expo-maintained module with an async API, a React provider and context hook, change listeners and a SQLCipher option, and it fits CNG projects without extra setup. Both run SQLite natively; the queries are not executed in JavaScript. Either works; the design does not depend on the choice. Drizzle ORM can sit on top of either for typed schemas, migrations and live queries.

### Data model

| Table | Key columns | Notes |
| --- | --- | --- |
| `jobs` | `id`, `status`, `scheduled_start`, `site_id`, `customer_id`, `template_id`, `template_version`, `assigned_to`, `server_version`, `local_dirty` | Server-assigned IDs for jobs created by dispatch |
| `job_status_events` | `id` (client UUID), `job_id`, `from`, `to`, `occurred_at`, `device_time`, `lat`, `lng` | Append-only audit trail; never conflicts |
| `form_responses` | `job_id`, `field_key`, `value_json`, `base_value_json`, `base_server_version`, `updated_at`, `local_dirty` | One row per field: makes field-level merge and autosave cheap; the base value is what the three-way merge compares against |
| `attachments` | `id` (client UUID), `job_id`, `field_key`, `local_path`, `sha256`, `bytes`, `mime`, `upload_state`, `remote_key`, `uploaded_at` | Metadata only; the file lives on disk. `local_path` is relative to the documents directory, because the absolute path of an iOS app's container can change with an app update |
| `part_usages` | `id` (client UUID), `job_id`, `part_id`, `qty`, `serials` | Append or soft-delete |
| `time_entries` | `id` (client UUID), `job_id`, `kind`, `started_at`, `ended_at` | Append-only with corrections as new rows |
| `signatures` | `id`, `job_id`, `attachment_id`, `signer_name`, `signed_at`, `report_hash` | Immutable once created |
| `templates` | `id`, `version`, `schema_json` | Immutable per version |
| `parts`, `assets`, `sites`, `customers` | Reference data | Delta-synced, FTS index on parts |
| `outbox` | `seq` (autoincrement), `mutation_id` (UUID), `entity`, `entity_id`, `op`, `payload_json`, `schema_version`, `created_at`, `attempts`, `last_error`, `state` | Ordered, durable intents |
| `sync_cursors` | `scope`, `cursor`, `updated_at` | One per pull scope |
| `conflicts` | `id`, `entity`, `entity_id`, `local_json`, `server_json`, `resolution`, `created_at` | Shown to the technician or flagged for the office |

Design choices worth saying:

- **Client-created UUIDs** for everything the device creates, so related rows (a photo attached to a checklist answer on a job) can reference each other before the server has seen any of them. No temporary ID remapping.
- **Append-only where the domain allows**: status events, time entries, photos and signatures do not conflict; they accumulate. Only a few things are truly mutable: form answers, job notes, part quantities.
- **`server_version` per entity** is the base for conflict detection; **`local_dirty`** tells the pull not to overwrite unpushed edits blindly.
- **Templates are immutable per version**, and each job pins the template version it was assigned with, so an in-progress form never changes shape under the technician.

### The write path: one transaction, data plus outbox

```mermaid
sequenceDiagram
  participant UI as Form screen
  participant CMD as Command
  participant DB as SQLite
  participant SE as Sync engine
  participant API as Sync API
  UI->>CMD: answer field pressure to 2.4
  CMD->>DB: begin transaction
  CMD->>DB: upsert form_responses row, mark dirty
  CMD->>DB: insert outbox mutation with UUID
  CMD->>DB: commit
  DB-->>UI: reactive query emits new value
  CMD->>SE: nudge, debounced
  SE->>DB: read outbox batch in seq order
  SE->>API: POST push with mutation ids
  API-->>SE: per mutation applied or conflict, new versions
  SE->>DB: delete acked rows, update versions, record conflicts
```

Rules:

- **The transaction is the durability boundary.** Once it commits, the intent survives a crash, a force quit, an OTA reload and a dead battery. WAL mode makes this cheap. Keep `synchronous` at `FULL`, SQLite's usual default: with `NORMAL` in WAL mode, the last commits can be lost when the power fails (not when the app crashes).
- **The outbox stores intents, not table diffs**: `set_field {jobId, fieldKey, value, baseVersion}`, `add_photo {attachmentId, jobId, fieldKey, sha256}`, `transition_job {jobId, to, occurredAt}`. Intents are what the server needs to apply business rules.
- **Coalescing**: ten edits to the same field before a push become one mutation (update the pending outbox row for that field instead of appending), which keeps the outbox small after a long offline day. Status transitions and appends are never coalesced.
- **Ordering**: the server applies a device's mutations in `seq` order. A dependency (photo metadata before the checklist answer that references it) is satisfied by ordering, not by special cases.
- **Idempotency**: every mutation has a UUID. The server records applied mutation IDs per device for a retention window, so a batch resent after a timeout is applied exactly once.

### The read path: delta pull with cursors and tombstones

- The server keeps a **change log**: every change to an entity in a scope gets a monotonically increasing sequence number. A **scope** is what this technician should have: assigned jobs within the sync window, their sites, customers and asset histories, templates referenced by those jobs, and the parts catalogue.
- The client calls `GET /sync/pull?scope=tech:42&cursor=981233&limit=500` and receives changes after the cursor, plus a new cursor and a `hasMore` flag. Pages are bounded by records and bytes.
- **Deletions and unassignments are tombstones**: `{entity: 'job', id, op: 'remove', reason: 'reassigned'}`. Without tombstones, a job reassigned to someone else stays on this device forever.
- **Applying a page** happens in a transaction per chunk (for example 100 records), yielding to the event loop between chunks so taps stay responsive. The cursor advances only after the whole page is applied.
- **Never clobber local edits**: if a pulled row is `local_dirty`, the merge function runs instead of overwriting (see conflicts below).
- **Cursor too old**: if the server has compacted its log beyond the client's cursor (a device offline for weeks), it answers `410 Gone`, and the client does a **scoped re-snapshot**: push the outbox first, then download the scope fresh and rebuild reference tables, keeping unsynced local rows.
- **Hints, not data, by push**: a silent push or FCM data message says "your scope changed", which schedules a pull. Pushes are best effort, so a periodic pull on foreground is the real mechanism.

### Sync scheduling and the single-flight rule

Sync can be triggered by many things at once: app start, foreground, a command's nudge, NetInfo reporting connectivity, a push hint, a background task, a pull-to-refresh. The engine is **single-flight**: one run at a time; a trigger during a run sets a "run again" flag instead of starting a parallel run. Each run is:

1. Push the outbox until empty, a conflict pauses an entity, or the network fails.
2. Pull all scopes until `hasMore` is false.
3. Kick the media queue (which runs on the native transfer layer independently).

Push before pull means the server sees local intents before the client applies server changes, which reduces conflicts. Failures back off with jitter; an auth failure stops sync and asks for sign-in without touching local data.

> [!TRAP]
> **Two sync runs at once.** A command nudge and a connectivity event fire within milliseconds; two runs read the same outbox batch and push it twice. Idempotency on the server saves you from duplicates, but cursors and conflict records can still be corrupted by interleaved writes. A single-flight scheduler with a rerun flag is the fix, and it is a few lines of TypeScript.

### Conflict resolution

There is no single strategy; there is a **policy per entity type and field**, written down and owned by product and the back office.

| Data | Rule | Why |
| --- | --- | --- |
| Status events, time entries, photos, part usages | Append-only, no conflict; corrections are new rows | Evidence and audit |
| Form answers | Field-level merge: technician's value wins for fields only the technician edits; for office and shared fields, the value the server already holds wins and the technician's value goes into the conflict record | Office rarely edits answers; when it does, both values are visible |
| Job scheduling (time, assignment) | Dispatcher wins | Dispatch owns the schedule |
| Job cancellation versus technician completion | Server accepts the completion, marks the job "completed after cancellation", flags it for review | Work done must not vanish; billing decides |
| Notes (free text) | Keep both versions, concatenated with attribution, or a conflict record the technician resolves | Free text cannot be merged safely |
| Signed reports | Immutable; any change after signing creates a new revision and needs a new signature | Legal |

**Three-way merge per field**: each dirty field remembers the `base_server_version` and the value it was edited from. When a pull brings a newer server version for the same entity, compare base, local and server for each field: if only local changed, keep local and leave it dirty; if only server changed, take server; if both changed to the same value, take it and clear dirty; if both changed differently, apply the rule for that field and record a conflict when a human should know.

**Server-side checks** are the real authority. A push carries `baseVersion` (a newer version that came from this same device's earlier mutations is not a conflict); the server applies the same rules and answers `applied`, `applied_with_merge` (with the resulting entity), or `rejected` with a reason and the current server copy (for example, the job was reassigned and the technician can no longer change it). Rejected mutations move to a **dead-letter state**, visible in the sync screen with the data preserved and exportable, never silently dropped. In the same transaction, the field takes the server's value and stops being dirty, unless a newer edit of it is still pending. A field that stayed dirty would show the refused value for ever, and the merge would keep it over later server values.

> [!NOTE]
> **CRDTs?** For collaborative free text or concurrent list editing, CRDTs (for example Yjs or Automerge) give automatic convergence. This domain is mostly structured fields with clear ownership and append-only evidence, so per-field rules are simpler, explainable to auditors, and cheaper to store. Mention CRDTs, then explain why the rules fit better here.

### Job status as a state machine

```mermaid
stateDiagram-v2
  [*] --> scheduled
  scheduled --> travelling: start travel
  travelling --> on_site: arrive
  on_site --> in_progress: start work
  in_progress --> paused: pause
  paused --> in_progress: resume
  in_progress --> completed: complete with signature
  scheduled --> cancelled: dispatcher
  travelling --> cancelled: dispatcher
  completed --> review: completed after cancellation
```

- Transitions the technician makes are **local first**: the status changes immediately, a status event is appended, and the transition is pushed later with its device timestamp and location.
- Transitions the dispatcher makes arrive by pull. If the job is already `in_progress` locally, a cancellation does not yank the screen away; the technician sees a banner, can finish documenting, and the server applies the review rule.
- **Completion requires**: all required fields valid, a signature, and every required photo captured locally. It does **not** require the photos to be uploaded. The completion mutation carries the attachment manifest (IDs and hashes); the server marks the job "completed, media pending" until every blob arrives.

### Media pipeline: capture, store, upload

This is where most real field apps lose data, so it gets its own lane.

```mermaid
flowchart LR
  CAP["Capture with camera"] --> CMP["Resize and compress"]
  CMP --> MOVE["Move into documents dir"]
  MOVE --> TX["Transaction: attachment row plus outbox"]
  TX --> Q["Upload queue state pending"]
  Q --> NT["Native background transfer"]
  NT --> S3["Presigned or resumable upload"]
  S3 --> ACK["Confirm with sha256"]
  ACK --> DONE["state uploaded, eligible for eviction"]
```

1. **Capture** with `react-native-vision-camera` or `expo-camera`. Photos land in a temporary location.
2. **Compress and resize** (for example to 2048 px on the long edge, JPEG quality around 0.7) with an image manipulation module that runs natively. Never decode full-resolution images into JavaScript.
3. **Move the file into the app's documents directory**, not the caches directory: iOS can purge caches under storage pressure, and Android users or the system can clear cache. Compute a SHA-256 natively.
4. **One transaction** inserts the attachment row (`upload_state = 'pending'`) and the outbox mutation that links it to the job and field. The UI shows the thumbnail from the local file immediately.
5. **Upload** through a native background transfer module: on iOS a background `URLSession` upload task, which the system continues while the app is suspended or even terminated by the system (if the user force-quits the app, iOS cancels its background transfers, so re-enqueue unfinished ones at the next launch); on Android a WorkManager job with network and battery constraints, which survives process death and reboots. JavaScript enqueues `{attachmentId, localPath, uploadUrl, headers}` and receives completion events when it is running; the native side also persists completions so JavaScript can reconcile on the next start.
6. **Resumable protocol**: for large files, S3 multipart upload with presigned part URLs, or a tus-style resumable endpoint, so a dropped connection resumes from the last part, not from zero. For 500 KB photos, a single presigned PUT with retry is often enough; for videos it is not. A presigned URL can expire while a transfer waits for Wi-Fi, so an "expired" answer means asking for a new URL, not marking the photo failed.
7. **Confirm**: the server verifies the hash and size and marks the attachment received; the next pull carries the confirmation.
8. **Evict** local files only when uploaded **and** confirmed **and** older than a retention window (for example 7 days), and only under storage pressure. Thumbnails stay.

Policies: Wi-Fi-only for media by default with a technician override; a daily cellular budget; priority to photos of completed jobs; pause uploads when battery is low.

> [!WARNING]
> **Base64 in JavaScript.** Reading a 5 MB photo into a base64 string to `fetch` it doubles memory, blocks the JS thread for the conversion and fails in the background where JavaScript is not running. Upload files by path from native code. JavaScript should only ever handle file paths and metadata.

### Dynamic forms that never lose input

- **Templates** are JSON documents: sections, fields with types (text, number with unit and range, choice, multi-choice, photo, measurement, signature), validation rules and conditional visibility (`showIf: {field: 'leak_found', equals: true}`).
- **Rendering**: a form engine maps field types to components. `react-hook-form` holds editing state with uncontrolled inputs (few re-renders on long forms), and a `zod` schema is **built from the template at runtime** for validation, so client and server can share the same rules by sharing the template.
- **Autosave**: each field change is written to `form_responses` (debounced about 300 ms per field, flushed immediately on blur, on navigation and when the app goes to the background through `AppState`). The form's source of truth is the database, not component state. If the app is killed, the OS reclaims memory, or an OTA update reloads JavaScript, the technician reopens the job and every answer is there.
- **Long forms**: sections render lazily (a `FlashList` or `SectionList` of sections, or one section per page) so a 300-question inspection does not mount 300 inputs at once.
- **Validation offline**: required fields, ranges and cross-field rules run locally; server-side validation runs again on push and can reject with field-level errors, which become conflicts the technician sees.
- **Template versions**: a job pins `template_version`. New versions apply to new jobs. If the office must force a change on in-progress jobs, it is a migration with explicit mapping, not a silent swap.

### Running work in the background

| Mechanism | What it gives you | Limits |
| --- | --- | --- |
| Foreground sync | Immediate push and pull while the app is open | Only while visible |
| `expo-background-task` | Periodic JavaScript task through WorkManager on Android and `BGTaskScheduler` on iOS | Minimum interval 15 minutes, inexact; iOS runs it when the system decides, often overnight or when charging; not in the simulator |
| Silent push or FCM data message | A hint that can trigger a background task | Best effort, throttled; not a delivery guarantee |
| Native background transfer | Uploads continue while suspended or killed by the system | Upload and download only, no arbitrary code; a force quit by the user cancels them on iOS |
| `beginBackgroundTask` style grace period | A few seconds to finish a push when the app goes to the background | Short; finish the current batch, do not start a full sync |

So the honest design statement is: **the data outbox syncs whenever the app runs and opportunistically in background tasks; media uploads continue natively regardless.** Background tasks run a **bounded** sync: push the outbox, pull one or two pages, stop well before the OS deadline. On iOS, `expo-background-task` exposes an expiration listener so the task can stop cleanly.

> [!TRAP]
> **"The background task syncs every five minutes."** Neither platform promises that. WorkManager's periodic minimum is 15 minutes and is subject to Doze and app standby buckets; `BGTaskScheduler` runs when the system decides. Design for "sync when open, best effort otherwise", and make media independent of JavaScript.

### Threading and the JS thread budget

| Work | Where it runs | Watch out for |
| --- | --- | --- |
| SQL execution | Native SQLite through JSI; async APIs run off the JS thread | Synchronous APIs block the JS thread; use them only for tiny reads at startup |
| Row to object conversion | JS thread | Selecting 10,000 rows with `SELECT *` costs real time; select columns, paginate |
| `JSON.parse` of pull pages | JS thread | Cap page size; chunk the apply; yield between chunks |
| Merge logic | JS thread | Cheap per record; batch to avoid long tasks |
| Image compression, hashing | Native | Never in JavaScript |
| Uploads | Native transfer threads | No JavaScript involvement |
| Rendering long forms | JS thread then UI thread | Lazy sections, uncontrolled inputs |

A good rule: **no single synchronous JavaScript task over about 50 ms during sync**. Chunk work and yield with `await new Promise((r) => setTimeout(r, 0))` between chunks, so taps and text input interleave with sync. Measure with the React Native DevTools Performance panel on the lowest supported device.

> [!NOTE]
> **Coming from Flutter or iOS:** in Flutter you might move heavy JSON decoding to another isolate with `compute`; on iOS you would decode in a background actor. React Native has no general-purpose second JavaScript thread for your app logic by default. Worklet runtimes and multithreading libraries exist (covered in the Offloading Work, Worklets and Background Tasks topic), but the pragmatic answer for sync is smaller pages, chunked application, and native code for anything heavy.

### Authentication and identity offline

- **Tokens expire while offline.** An access token of 15 minutes and a refresh token of 30 days means the refresh works whenever connectivity returns within the window. The device keeps working offline regardless; sync waits for a valid token.
- **Local session lock**: the app opens offline with a device-bound local session, protected by biometrics or a PIN through `expo-local-authentication`, because the technician may need it in a basement with an expired access token.
- **Refresh rejected (revoked, password changed)**: stop sync, keep the outbox and media, ask the **same user** to sign in again, then resume. Never wipe unsynced data on an auth error; that is how a week of work disappears.
- **Different user signs in on a shared device**: refuse until the previous user's outbox is synced, or keep per-user encrypted databases. Shared rugged devices are common in field fleets.
- **Remote wipe** through MDM, plus a server-issued "wipe" flag on the next sync for lost devices.

### Schema migrations and OTA updates

Field devices stay on old versions longer than consumer phones, and offline queues outlive app versions. Two contracts must be versioned:

1. **The local SQLite schema.** Migrations are ordered scripts in the app, recorded in a `schema_migrations` table and run inside a transaction at startup **before** any screen or sync runs. Test upgrades from every schema version still in the field.
2. **The outbox mutation format.** Each mutation stores `schema_version`. The server accepts every mutation version that a supported app version could have queued, for at least as long as a device can be offline plus the update window. A device that queued `set_field@v3` on Friday and upgrades to an app that writes v4 on Monday must still push its v3 mutations.

**The OTA trap**: migrations are JavaScript, so they can ship over the air. But OTA updates can be **rolled back**, and a rollback runs older JavaScript against a database that a newer migration already changed. Rules that keep this safe:

- OTA updates may only add **backward-compatible, additive** migrations: new tables, new nullable columns, new indexes. Older code ignores them.
- Destructive or reshaping migrations (dropping or renaming columns, changing meaning) ship only in **binary releases**, with a new runtime version, so rollback cannot cross them.
- The app refuses to run code whose expected schema version is lower than a recorded "minimum compatible" marker, and instead shows "Update required", rather than corrupting data.
- Never apply an OTA reload during an open form or an active sync; download in the background, apply on the next cold start or when the job list is idle with an empty in-flight state. The outbox itself survives any reload because it is on disk.

### Sync status UX

Technicians and their supervisors need to trust the app. The UI makes sync state visible without making it noisy:

- A global indicator: "All changes synced", "12 changes waiting", "Syncing", "Offline since 10:42".
- Per job: a badge for unsynced data and media pending, with counts and sizes ("18 photos, 7.9 MB").
- A sync screen: outbox count and oldest item age, media queue with per-item state, conflicts and rejected changes with actions, "Upload on mobile data" toggle, last successful sync time.
- A **diagnostics export**: a support bundle (sync logs, outbox metadata without customer data, schema version, app and update IDs) that support can request when something looks stuck.
- **Never block on sync**: closing a job, starting the next job and opening the schedule all work offline. The only blocking warning is on sign-out or device handover with unsynced data.

### Failure modes and edge cases

| Scenario | Behaviour |
| --- | --- |
| App killed mid-form | Answers autosaved per field; reopening restores state |
| Crash during a transaction | SQLite rolls back; the intent was not committed, so the UI never showed it as saved |
| Push request times out after the server applied it | Resent with the same mutation IDs; server de-duplicates |
| Server rejects a mutation | Dead-letter state, visible, exportable, never dropped; the form shows the server's value again |
| Job reassigned while technician works offline | Pull brings a tombstone with reason; local unsynced work is pushed first; server routes it to review |
| Dispatcher cancels a job the technician completed | Completion accepted and flagged; both histories visible |
| Device offline for weeks, cursor compacted | `410 Gone`; push outbox, then scoped re-snapshot preserving unsynced rows |
| Storage full | Pre-flight check before capture; compress harder; evict confirmed media; warn early at a threshold |
| Photo file missing on disk (user cleared data, restore) | Attachment marked lost, technician prompted to retake if the job is open; server told explicitly |
| Clock wrong on device | Server receipt time drives ordering; device time recorded for audit only |
| OTA rollback after an additive migration | Older code ignores new columns; no data loss |
| Template version deleted on server while in use | Templates are immutable and retained while any job references them |
| Auth revoked while offline | Work continues offline under the local session; sync pauses; data kept for the same user |
| Very large pull after a long weekend | Paged, chunked apply with yields; progress shown; app stays usable |

### Performance

- **Startup**: open the database, run migrations, render the schedule from local data. No network on the critical path. Keep startup queries indexed and column-limited.
- **Lists**: FlashList for jobs, parts and history; reactive queries limited to visible windows.
- **Search**: SQLite FTS5 for parts and assets, queried as the technician types, debounced.
- **Reactive queries**: notify per table change, then re-run only the affected queries; batch notifications during sync so one pull page triggers one re-render, not hundreds.
- **Memory**: thumbnails via an image component with disk caching for local files; never load full-size photos in lists.
- **Battery**: sync triggered by events and connectivity, not tight timers; media uploads with constraints.

### Security and privacy

- **Encryption at rest**: the database encrypted with SQLCipher (both `op-sqlite` and `expo-sqlite` offer it), its key created on device and stored in Keychain or Keystore; media files protected with file protection classes on iOS and app-private storage on Android, with encryption for sensitive customers if required.
- **MDM**: managed app configuration, remote wipe, no backups of the database to personal cloud storage.
- **Least data**: sync scope limited to assigned jobs and needed reference data; evict completed jobs after a retention window.
- **Audit trail**: append-only status events and signatures with a report hash; server-side verification.
- **Transport**: TLS everywhere; certificate pinning only if a customer's contract demands it, with a backup key and a rotation plan.
- **Secrets**: no API keys in the bundle; uploads through short-lived presigned URLs requested by the sync engine.

### Testing

| Level | What | How |
| --- | --- | --- |
| Domain | Merge rules, status machine, form validation | Jest, table-driven, property-based tests for merge convergence |
| Database | Migrations from every past version, transactional commands | Jest against a real SQLite (Node binding in tests, or on-device test runner); fixture databases per old schema |
| Sync | Push and pull against a fake server with failure injection | Deterministic simulator: timeouts after apply, duplicate deliveries, reordered pages, `410 Gone`, rejected mutations |
| Media | Queue states, eviction rules | Jest with the native transfer module mocked; native tests for the module itself |
| Components | Forms, sync screen | React Native Testing Library |
| End to end | Full day offline, then reconnect | Detox or Maestro on real devices; network toggled through device farm controls or `adb` on Android |
| Chaos | Kill the app during transactions, uploads and migrations | Scripted force-quits in CI on emulators; field pilots |

> [!TIP]
> Build a **sync simulator** early: two fake clients and a fake server in one Jest test, driven by a random schedule of edits, disconnections and syncs, asserting that everything converges and nothing is lost. It finds the bugs that unit tests never will.

### Observability

| Metric | Why |
| --- | --- |
| Outbox size and age of the oldest mutation (p50, p95), per device | Detects stuck devices before technicians notice |
| Media queue size, bytes pending, upload failures by reason | Storage and network health |
| Conflict rate and dead-letter count by entity and rule | Policy quality |
| Pull duration and records per pull; `410 Gone` re-snapshots | Server log retention and scope sizing |
| Time from job completion to server receipt, and to media complete | Business SLA |
| Long JS tasks during sync | UI responsiveness |
| Migration duration and failures by from-version | Upgrade safety |
| Storage used and free per device | Eviction tuning |

Logs are written locally (bounded ring file), uploaded with the diagnostics bundle or periodically, and tagged with app version, OTA update ID and schema version.

### Rollout

- Pilot with one region's technicians before fleet-wide release; MDM controls binary rollout.
- OTA updates staged by percentage and by region, with extra scrutiny on anything touching sync or migrations.
- Server sync API versioned; new fields optional; old mutation versions accepted for the support window.
- Kill switches: pause media on cellular, reduce pull page size, disable a merge rule and route conflicts to review.

### Trade-offs

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Local store | SQLite | Key-value or document store | Transactions, indexes, FTS, encryption |
| Sync protocol | Own outbox and cursor protocol | Sync engine | Business-rule conflicts; existing backend |
| Write model | Intent mutations in an outbox | Row diffs | Server can apply rules and validation |
| Conflicts | Per-field rules, append-only evidence | Last write wins everywhere, or CRDTs | Explainable, lossless for evidence, cheap |
| Media | Native background transfer, own queue | Upload in JS with `fetch` | Survives suspension and process death; no base64 in JS |
| Forms | Database as source of truth with autosave | Component state saved on submit | Survives kills and OTA reloads |
| Migrations under OTA | Additive only over the air | Any migration in any update | Rollback safety |

### What a senior answer adds

- States the durability boundary (the transaction that writes data and outbox together) and designs everything around it.
- Separates the store choice from the sync protocol choice and names the deciding factor.
- Gives a conflict policy per entity and field, owned by the business, with append-only evidence.
- Treats media as a separate, native, resumable pipeline and refuses to move file bytes through JavaScript.
- Is honest about background execution limits on both platforms.
- Versions both the local schema and the mutation format, and explains why OTA updates may only carry additive migrations.
- Protects user data on auth errors and device handovers.

## Code examples

### Schema, migrations and a transactional command with an outbox

```typescript
// @field/db/database.ts
import * as SQLite from 'expo-sqlite';

export type Db = SQLite.SQLiteDatabase;

let lastWrite: Promise<unknown> = Promise.resolve();

/** Every write goes through here, one after another: two at once fail with "database is locked". */
export function writeTransaction(db: Db, task: (tx: Db) => Promise<void>): Promise<void> {
  const run = lastWrite.then(() => db.withExclusiveTransactionAsync(task));
  lastWrite = run.catch(() => undefined); // a failed write must not block the next one
  return run;
}

// The tables this page's code uses most; attachments, conflicts and reference data are left out.
// Ordered migrations. Only additive ones may ship over the air (see the OTA rules).
const MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY NOT NULL,
        status TEXT NOT NULL,
        template_id TEXT NOT NULL,
        template_version INTEGER NOT NULL,
        server_version INTEGER NOT NULL DEFAULT 0,
        local_dirty INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE form_responses (
        job_id TEXT NOT NULL,
        field_key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        base_value_json TEXT,            -- server value the first unsynced edit started from
        base_server_version INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        local_dirty INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (job_id, field_key)
      );
      CREATE TABLE outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        mutation_id TEXT NOT NULL UNIQUE,
        entity TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        op TEXT NOT NULL,
        coalesce_key TEXT,               -- non-null for mutations that may be merged
        payload_json TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', -- pending | dead
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX outbox_coalesce ON outbox (coalesce_key) WHERE coalesce_key IS NOT NULL;
      CREATE TABLE sync_cursors (scope TEXT PRIMARY KEY NOT NULL, cursor TEXT NOT NULL);
    `,
  },
  {
    version: 2, // additive: safe to ship over the air
    sql: `ALTER TABLE jobs ADD COLUMN cancelled_by_dispatch INTEGER;`,
  },
];

export async function openDatabase(): Promise<Db> {
  const db = await SQLite.openDatabaseAsync('field.db');
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await migrate(db);
  return db;
}

async function migrate(db: Db) {
  await db.execAsync(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY NOT NULL);',
  );
  const row = await db.getFirstAsync<{ v: number | null }>(
    'SELECT MAX(version) AS v FROM schema_migrations',
  );
  const current = row?.v ?? 0;
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    // Each migration and its bookkeeping commit together or not at all.
    await writeTransaction(db, async (tx) => {
      await tx.execAsync(m.sql);
      await tx.runAsync('INSERT INTO schema_migrations (version) VALUES (?)', m.version);
    });
  }
}
```

```typescript
// @field/commands/setFieldValue.ts
import { randomUUID } from 'expo-crypto';
import { writeTransaction, type Db } from '@field/db';
import { notifyTables } from '@field/db/changes';
import { syncScheduler } from '@field/sync';

const MUTATION_SCHEMA_VERSION = 4;

/**
 * One user intent = one transaction that updates the data AND records the intent.
 * If this resolves, the answer is durable, whatever happens to the process next.
 */
export async function setFieldValue(
  db: Db,
  input: { jobId: string; fieldKey: string; value: unknown },
): Promise<void> {
  const now = Date.now();
  const valueJson = JSON.stringify(input.value);
  const coalesceKey = `set_field:${input.jobId}:${input.fieldKey}`;

  await writeTransaction(db, async (tx) => {
    const job = await tx.getFirstAsync<{ server_version: number }>(
      'SELECT server_version FROM jobs WHERE id = ?',
      input.jobId,
    );
    if (!job) throw new Error(`Unknown job ${input.jobId}`);

    // Keep the base value and version of the FIRST unsynced edit, so merges compare against them.
    await tx.runAsync(
      `INSERT INTO form_responses (job_id, field_key, value_json, base_server_version, updated_at, local_dirty)
       VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT (job_id, field_key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at,
         base_value_json = CASE WHEN form_responses.local_dirty = 1
           THEN form_responses.base_value_json ELSE form_responses.value_json END,
         base_server_version = CASE WHEN form_responses.local_dirty = 1
           THEN form_responses.base_server_version ELSE excluded.base_server_version END,
         local_dirty = 1`,
      input.jobId,
      input.fieldKey,
      valueJson,
      job.server_version,
      now,
    );
    const saved = await tx.getFirstAsync<{ base: number }>(
      'SELECT base_server_version AS base FROM form_responses WHERE job_id = ? AND field_key = ?',
      input.jobId,
      input.fieldKey,
    );

    const payload = JSON.stringify({
      jobId: input.jobId,
      fieldKey: input.fieldKey,
      value: input.value,
      baseVersion: saved?.base ?? job.server_version,
      editedAt: now,
    });

    // Coalesce: many edits to one field before a push become one pending mutation.
    const updated = await tx.runAsync(
      `UPDATE outbox SET payload_json = ?, created_at = ?
       WHERE coalesce_key = ? AND state = 'pending' AND attempts = 0`,
      payload,
      now,
      coalesceKey,
    );
    if (updated.changes === 0) {
      await tx.runAsync(
        `INSERT INTO outbox (mutation_id, entity, entity_id, op, coalesce_key, payload_json, schema_version, created_at)
         VALUES (?, 'job', ?, 'set_field', ?, ?, ?, ?)`,
        randomUUID(),
        input.jobId,
        coalesceKey,
        payload,
        MUTATION_SCHEMA_VERSION,
        now,
      );
    }
  });

  notifyTables(['form_responses', 'outbox']); // reactive queries re-run
  syncScheduler.nudge(); // debounced; sync only if online
}
```

The `attempts = 0` condition matters: a mutation that is already in flight must not be rewritten, otherwise the server could apply one payload while the client believes it sent another. Edits after a send start a new mutation.

### Single-flight sync scheduler

```typescript
// @field/sync/scheduler.ts
type RunReason = 'start' | 'foreground' | 'nudge' | 'online' | 'push_hint' | 'background' | 'manual' | 'retry';

export class SyncScheduler {
  private running: Promise<void> | null = null;
  private rerun = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly runOnce: (reason: RunReason, signal: AbortSignal) => Promise<void>,
    private readonly isOnline: () => boolean,
  ) {}

  /** Debounced trigger used after local writes. */
  nudge() {
    this.schedule('nudge', 1_500);
  }

  private schedule(reason: RunReason, delayMs: number) {
    if (this.timer) clearTimeout(this.timer);
    // A failed run has already scheduled its own retry, so nothing is left to do here.
    this.timer = setTimeout(() => void this.trigger(reason).catch(() => undefined), delayMs);
  }

  /**
   * At most one run at a time; a trigger during a run schedules exactly one more.
   * Rejects when the run failed; a retry is then already scheduled.
   */
  trigger(reason: RunReason, signal: AbortSignal = new AbortController().signal): Promise<void> {
    if (!this.isOnline()) return Promise.resolve();
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.rerun = false;
          await this.runOnce(reason, signal);
          this.failures = 0;
        } while (this.rerun && !signal.aborted);
        // This run was cut short, but the trigger that arrived during it still counts.
        if (this.rerun) this.schedule('retry', 0);
      } catch (error) {
        this.failures += 1;
        const cap = Math.min(300_000, 2_000 * 2 ** Math.min(this.failures, 8));
        this.schedule('retry', Math.random() * cap); // exponential backoff with jitter
        throw error;
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }
}
```

### Push and pull with chunked application

```typescript
// @field/sync/runOnce.ts
import { writeTransaction, type Db } from '@field/db';
import { notifyTables } from '@field/db/changes';
import { applyServerRecord } from './merge';
import { api, AuthError } from './api';
import { authEvents } from '@field/auth';
import { rebuildScope } from './rebuildScope';

const PUSH_BATCH = 100;
const APPLY_CHUNK = 100;
const yieldToEventLoop = () => new Promise<void>((r) => setTimeout(r, 0));

export async function runOnce(db: Db, signal: AbortSignal): Promise<void> {
  try {
    await pushOutbox(db, signal);
    await pullScope(db, 'tech', signal);
  } catch (error) {
    if (error instanceof AuthError) {
      // Stop syncing, keep every local row, ask the same user to sign in again.
      authEvents.emit('reauth_required');
      return;
    }
    throw error; // the scheduler backs off with jitter
  }
}

type OutboxRow = {
  seq: number;
  mutation_id: string;
  op: string;
  payload_json: string;
  schema_version: number;
};

async function pushOutbox(db: Db, signal: AbortSignal) {
  while (!signal.aborted) {
    let batch: OutboxRow[] = [];
    // Read and mark as attempted in ONE transaction. Between two separate steps, setFieldValue
    // could still coalesce into a row whose old payload we are about to send, and lose that edit.
    await writeTransaction(db, async (tx) => {
      batch = await tx.getAllAsync<OutboxRow>(
        `SELECT seq, mutation_id, op, payload_json, schema_version
         FROM outbox WHERE state = 'pending' ORDER BY seq LIMIT ?`,
        PUSH_BATCH,
      );
      if (batch.length === 0) return;
      await tx.runAsync(
        `UPDATE outbox SET attempts = attempts + 1 WHERE state = 'pending' AND seq <= ?`,
        batch[batch.length - 1].seq,
      );
    });
    if (batch.length === 0) return;

    const results = await api.push(
      batch.map((m) => ({
        mutationId: m.mutation_id,
        op: m.op,
        schemaVersion: m.schema_version,
        payload: JSON.parse(m.payload_json),
      })),
      signal,
    ); // the server applies in order and de-duplicates by mutationId
    if (results.length === 0) throw new Error('Push answered without results'); // back off, do not spin

    await writeTransaction(db, async (tx) => {
      for (const r of results) {
        if (r.status === 'applied' || r.status === 'applied_with_merge') {
          await tx.runAsync('DELETE FROM outbox WHERE mutation_id = ?', r.mutationId);
          // Clears local_dirty only for fields with no other PENDING outbox row: a newer edit may be waiting.
          if (r.entity) await applyServerRecord(tx, r.entity, { fromPush: true });
        } else {
          // Rejected: the refused value stays in the dead row, for the sync screen.
          await tx.runAsync(
            `UPDATE outbox SET state = 'dead', last_error = ? WHERE mutation_id = ?`,
            r.reason,
            r.mutationId,
          );
          // The form goes back to the server's copy. Left dirty, it would show the refused value for ever.
          if (r.entity) await applyServerRecord(tx, r.entity, { fromPush: true });
        }
      }
    });
    notifyTables(['outbox', 'jobs', 'form_responses']);
  }
}

async function pullScope(db: Db, scope: string, signal: AbortSignal) {
  let cursor =
    (await db.getFirstAsync<{ cursor: string }>('SELECT cursor FROM sync_cursors WHERE scope = ?', scope))
      ?.cursor ?? '0';

  while (!signal.aborted) {
    const page = await api.pull({ scope, cursor, limit: 500 }, signal);
    if (page.status === 'cursor_expired') {
      await rebuildScope(db, scope, signal); // push already ran; keeps unsynced rows
      return;
    }

    // Apply in small transactions and yield, so the UI stays responsive.
    for (let i = 0; i < page.changes.length; i += APPLY_CHUNK) {
      const chunk = page.changes.slice(i, i + APPLY_CHUNK);
      await writeTransaction(db, async (tx) => {
        for (const change of chunk) await applyServerRecord(tx, change, { fromPush: false });
      });
      await yieldToEventLoop();
    }

    // Advance the cursor only after the whole page is applied.
    await writeTransaction(db, async (tx) => {
      await tx.runAsync(
        'INSERT INTO sync_cursors (scope, cursor) VALUES (?, ?) ON CONFLICT (scope) DO UPDATE SET cursor = excluded.cursor',
        scope,
        page.nextCursor,
      );
    });
    notifyTables(['jobs', 'form_responses', 'attachments', 'parts']);
    cursor = page.nextCursor;
    if (!page.hasMore) return;
  }
}
```

`authEvents`, `rebuildScope` and the `api` client are small modules of their own; the important properties are the ordering (push before pull), the cursor advancing only after a full page, and rejected mutations never being deleted while the form returns to the server's value.

### Three-way merge for a form field

```typescript
// @field/sync/mergeField.ts
export type FieldOwner = 'technician' | 'office' | 'shared';

export interface FieldMergeInput<T> {
  base: T | undefined; // the server value the local edit started from
  local: T | undefined; // current local value (dirty)
  server: T; // newest server value
  owner: FieldOwner;
}

export type FieldMergeResult<T> =
  | { value: T; keepDirty: boolean; conflict: false }
  | { value: T; keepDirty: boolean; conflict: true; losing: T | undefined };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function mergeField<T>({ base, local, server, owner }: FieldMergeInput<T>): FieldMergeResult<T> {
  const localChanged = !same(local, base);
  const serverChanged = !same(server, base);

  if (!localChanged) return { value: server, keepDirty: false, conflict: false };
  if (!serverChanged) return { value: local as T, keepDirty: true, conflict: false };
  if (same(local, server)) return { value: server, keepDirty: false, conflict: false };

  // Both sides changed the field differently: apply the ownership rule and keep a record.
  if (owner === 'technician') {
    return { value: local as T, keepDirty: true, conflict: true, losing: server };
  }
  // Office-owned and shared fields: server wins, local value preserved in the conflict record.
  return { value: server, keepDirty: false, conflict: true, losing: local };
}
```

`JSON.stringify` equality is fine for small field values with stable key order; for objects whose key order may differ, use a structural equality helper. When the result says `keepDirty: false`, the caller also deletes that field's unsent outbox row in the same transaction, otherwise the next push would send the losing value anyway.

### Storing photos durably and handing them to native upload

```typescript
// @field/media/storePhoto.ts
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { randomUUID } from 'expo-crypto';
import { writeTransaction, type Db } from '@field/db';
import { notifyTables } from '@field/db/changes';
import { syncScheduler } from '@field/sync';
import NativeTransfer from '@field/native-transfer';
import { mediaQueue } from './mediaQueue';

const attachmentsDir = new Directory(Paths.document, 'attachments'); // not caches: never purged by the OS

export async function storePhoto(
  db: Db,
  input: { jobId: string; fieldKey: string; capturedUri: string },
): Promise<string> {
  if (!attachmentsDir.exists) attachmentsDir.create();

  // Resize and compress natively; JavaScript only sees a file URI.
  const image = await ImageManipulator.manipulate(input.capturedUri).resize({ width: 2048 }).renderAsync();
  const compressed = await image.saveAsync({ compress: 0.7, format: SaveFormat.JPEG });

  const attachmentId = randomUUID();
  const stored = new File(attachmentsDir, `${attachmentId}.jpg`);
  await new File(compressed.uri).move(stored); // durable location, finished before we hash it
  const sha256 = await NativeTransfer.sha256(stored.uri); // hashed natively, no bytes in JS

  await writeTransaction(db, async (tx) => {
    await tx.runAsync(
      `INSERT INTO attachments (id, job_id, field_key, local_path, sha256, bytes, mime, upload_state)
       VALUES (?, ?, ?, ?, ?, ?, 'image/jpeg', 'pending')`,
      attachmentId,
      input.jobId,
      input.fieldKey,
      `attachments/${stored.name}`, // relative: the absolute iOS path can change with an app update
      sha256,
      stored.size ?? 0,
    );
    await tx.runAsync(
      `INSERT INTO outbox (mutation_id, entity, entity_id, op, payload_json, schema_version, created_at)
       VALUES (?, 'job', ?, 'add_photo', ?, 4, ?)`,
      randomUUID(),
      input.jobId,
      JSON.stringify({ attachmentId, jobId: input.jobId, fieldKey: input.fieldKey, sha256 }),
      Date.now(),
    );
  });

  notifyTables(['attachments', 'outbox']);
  syncScheduler.nudge();
  // The media queue asks the server for an upload URL, then enqueues a native background upload.
  mediaQueue.kick();
  return attachmentId;
}
```

Older code uses `manipulateAsync`, which is deprecated in favour of the contextual API shown here. If the app dies between the move and the transaction, the file is an orphan without a row; a sweep at startup removes it. The key properties are native compression, a durable directory, a native hash and one transaction for metadata plus outbox.

### Background task registration

```typescript
// @field/sync/backgroundSync.ts
// Must be imported at the top level of the app entry so the task is defined
// before the OS invokes it in a background launch.
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { getDatabase } from '@field/db';
import { runBoundedSync } from './runBoundedSync';

export const FIELD_SYNC_TASK = 'field-sync';

TaskManager.defineTask(FIELD_SYNC_TASK, async () => {
  try {
    const db = await getDatabase(); // opens and migrates if this is a cold background launch
    // Push the outbox and pull at most two pages; stop long before the OS deadline.
    // It goes through syncScheduler, so it joins a running sync instead of starting a second one.
    await runBoundedSync(db, { maxPullPages: 2, budgetMs: 20_000 });
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundSync() {
  // Minimum interval is 15 minutes and inexact: the system decides when this runs.
  await BackgroundTask.registerTaskAsync(FIELD_SYNC_TASK, { minimumInterval: 15 });
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"We cache API responses and replay failed requests when online."** That is offline-tolerant, not offline-first. Without a local source of truth, an outbox written in the same transaction as the data, idempotent mutations and a pull protocol with tombstones, you get lost edits, duplicates and ghost jobs.

> [!TRAP]
> **Wiping local data on a 401.** An expired or revoked session is not a reason to delete a week of unsynced inspections. Pause sync, keep everything, re-authenticate the same user.

> [!TRAP]
> **Storing photos in the caches directory.** iOS may purge it under storage pressure and Android cache can be cleared. Evidence belongs in the documents directory until the server confirms it.

> [!TRAP]
> **Destructive migrations in an OTA update.** A rollback then runs old JavaScript against a reshaped database. Only additive migrations go over the air.

> [!WARNING]
> **Large pull pages parsed in one go.** A multi-megabyte `JSON.parse` and a single giant transaction freeze the UI on low-end Android. Cap page sizes, apply in chunks, yield between them.

> [!WARNING]
> **Form state only in React.** If answers live in component state until Submit, a crash, an OS memory kill or an OTA reload loses them. Autosave each field to the database.

Other misses:

- No tombstones, so reassigned jobs never disappear.
- Last write wins everywhere, silently discarding the technician's evidence.
- Uploading media through JavaScript as base64.
- Promising periodic background sync at a fixed interval.
- Server not accepting old mutation versions from devices that were offline across an app update.

## Interview questions

### Q1. What does "offline-first" mean for the architecture of this app?

It means the local database is the source of truth for every screen and the network is a background concern. Screens query SQLite and render instantly; they never wait for a request to show their own data. Every user action is a command that runs one local transaction, changing the data and appending an intent to an outbox in the same transaction, so the moment it commits the work is durable. A sync engine pushes the outbox with idempotency keys and pulls server changes since a cursor, including tombstones for deletions. Media travels separately, as files uploaded by a native background transfer. The test I use: put the device in airplane mode for a day of work, and the only visible difference should be the sync indicator.

### Q2. Which local database would you use in React Native, and why?

SQLite, because I need transactions spanning several tables (data plus outbox), indexes for schedule and history queries, full-text search for the parts catalogue, and encryption at rest. For the binding, `op-sqlite` is a fast JSI binding with SQLCipher and reactive queries, and `expo-sqlite` is the Expo-maintained module with an async API, a provider and hook, change listeners and a SQLCipher option, which fits a CNG project. Either runs SQLite natively; the choice is about ergonomics and ecosystem, not correctness. I might add Drizzle for typed schemas and migrations. I would not pick AsyncStorage or MMKV for this data, since they have no transactions across keys or queries, and I would not start a new design on Realm now that Atlas Device Sync reached end of life in September 2025.

### Q3. How do you record local changes so none are lost and none are sent twice?

Each command writes the changed rows and an outbox entry in one SQLite transaction. The outbox entry is an intent such as `set_field` with the job, field, value and the base server version, plus a client-created mutation UUID and a schema version. The sync engine sends pending entries in sequence order, in batches, and the server records applied mutation IDs per device, so a batch resent after a timeout is applied once. Entries are deleted only after the server acknowledges them. Rejected entries move to a dead-letter state that is visible and exportable, never deleted, and the form shows the server's value again. I coalesce repeated edits to the same field only while the entry has not been sent yet, so an in-flight payload is never rewritten.

### Q4. How does the pull side work?

The server keeps an ordered change log per scope, where a scope is what this technician should have: assigned jobs in the window, their sites, customers, asset histories, the templates those jobs use and reference data like parts. The client asks for changes after its cursor with a page limit and gets back changes, a new cursor and a `hasMore` flag. Deletions and unassignments come as tombstones with a reason. Each page is applied in small transactions with yields between them so the UI stays responsive, rows with unsynced local edits go through the merge function instead of being overwritten, and the cursor only advances after the whole page is applied. If the cursor is too old because the server compacted its log, the server says so and the client pushes its outbox, then rebuilds the scope while keeping unsynced rows.

### Q5. A dispatcher cancels a job while the technician, offline, completes it. What happens?

The technician's completion is local first, so they finish normally and get their report. When the device reconnects, it pushes before it pulls, so the server receives the completion with its device timestamps and evidence. The business rule is that work done is never discarded: the server accepts the completion, marks the job as completed after cancellation and flags it for review, because someone has to decide about billing. The pull then brings the job's new state to the device, and the technician sees a note rather than a job that vanished. The key is that this is a written business rule, owned by the back office, not an accident of last write wins.

### Q6. How do you resolve conflicts on form answers?

Per field, with a three-way merge. Each dirty field remembers the server version it was edited from. When a newer server version arrives, I compare base, local and server: only local changed means keep local and stay dirty; only server changed means take server; both changed to the same value means take it; both changed differently means apply the field's ownership rule. Technician-owned fields keep the local value, office-owned and shared fields take the server value, and in both cases the losing value goes into a conflict record so nothing is silently lost. Evidence like photos, time entries and status events are append-only and never conflict. The server runs the same rules authoritatively and can answer with a merged entity.

### Q7. Why not CRDTs?

CRDTs guarantee convergence without coordination and are great for collaborative text or lists. Here, most data is structured fields with clear ownership, evidence that is append-only, and legal artefacts like signed reports that must be immutable. Per-field rules are simpler to implement, cheaper to store, and much easier to explain to auditors and support staff. If we added a shared notes document edited concurrently by office and field, I would consider a CRDT library for that one field type.

### Q8. How do you handle photos?

They get their own pipeline. I compress and resize natively, move the file into the documents directory rather than caches, hash it natively, and in one transaction insert an attachment row and an outbox mutation linking it to the job and field. The UI shows the local file immediately. Uploads go through a native background transfer module: background `URLSession` on iOS and WorkManager on Android, so they continue when the app is suspended or killed by the system; unfinished ones are re-enqueued at launch, because a force quit cancels them on iOS. JavaScript only handles paths and metadata, never bytes. Large files use resumable or multipart uploads. The server verifies the hash, and files are evicted locally only after confirmation and a retention period, under storage pressure. Job completion does not wait for uploads; the server tracks the job as completed with media pending.

### Q9. Can you rely on background sync in React Native?

Only as a bonus. `expo-background-task` uses WorkManager on Android and `BGTaskScheduler` on iOS; the minimum interval is 15 minutes, it is inexact, and iOS often runs it in windows the system chooses, such as overnight while charging. Silent pushes are best effort. So the data outbox syncs reliably whenever the app is running and opportunistically in background tasks, each of which runs a bounded sync and stops well before the deadline. Media, which is the bulk of the data, does not depend on JavaScript at all because the native transfer layer keeps going. I say that honestly in the interview rather than promising a sync every five minutes.

### Q10. How do you keep the UI responsive while syncing thousands of records?

By respecting the single JS thread. SQLite queries run natively, but parsing JSON pages, converting rows to objects and running merges happen on the JS thread. So pull pages are capped by count and bytes, application is chunked into small transactions with a yield to the event loop between chunks, queries select only needed columns, and reactive query notifications are batched so one page produces one re-render. Image work and hashing are native. I measure long tasks on the lowest supported Android device and set a budget, for example no task over 50 ms during sync.

### Q11. How do you make sure a technician never loses form input?

The database is the form's source of truth, not React state. Each field change is written to a per-field row, debounced briefly and flushed immediately on blur, on navigation and when the app moves to the background. React Hook Form manages editing with uncontrolled inputs so long forms stay fast, and validation uses a zod schema built from the template. If the app crashes, the OS kills it for memory, or an OTA update reloads JavaScript, reopening the job shows every answer. Templates are pinned by version per job so an in-progress form never changes shape.

### Q12. How do you handle schema changes when devices run different app versions and some are offline for days?

I version two contracts. The local SQLite schema is migrated at startup by ordered migrations in transactions, tested from every version still in the field. The outbox mutation format carries a schema version, and the server accepts every version a supported app could have queued, for at least the maximum offline period plus the update window. Then there is the OTA problem: migrations are JavaScript and can ship over the air, but an OTA rollback would run older code on a newer schema. So only additive migrations ship over the air, destructive ones go in binary releases with a new runtime version, and the app refuses to run against a schema newer than it can handle, showing an update prompt instead of corrupting data.

### Q13. What happens when the technician's session expires while offline?

Nothing changes for their work. The app opens with a device-bound local session protected by biometrics or a PIN, and everything works from local data. Sync pauses until a token refresh succeeds. If the refresh token is rejected because it was revoked, sync stops and the app asks the same user to sign in again; it keeps the outbox and media untouched. A different user signing in on a shared device is blocked until the previous user's data is synced, or each user gets a separate encrypted database. Wiping data on an auth error is the single worst bug you can ship in a field app.

### Q14. How do you test sync?

At several levels. Merge rules and the job state machine get table-driven and property-based Jest tests. Migrations are tested by opening fixture databases from every past schema version and running them forward. The sync engine runs against a fake server with failure injection: timeouts after the server applied a batch, duplicates, reordered pages, expired cursors and rejected mutations. The most valuable piece is a simulator: two clients and a server in one test, driven by a random schedule of edits, disconnects and syncs, asserting convergence and no data loss. On devices, Detox or Maestro runs a full offline day and reconnect, plus scripted force-quits during transactions, uploads and migrations.

### Q15. What would you monitor to know sync is healthy?

Per device, outbox size and the age of the oldest pending mutation, which catches stuck devices before technicians call support. Media queue bytes and failure reasons. Conflict and dead-letter rates by entity and rule, which tell the business whether its policies are right. Pull durations and cursor-expired re-snapshots, which size log retention. Time from job completion to server receipt and to media complete, which is the business SLA. Long JS tasks during sync, migration durations and failures by starting version, and free storage. Everything tagged with app version, OTA update ID and schema version, with a diagnostics bundle that support can request.

### Q16. A customer asks for this to work with their existing REST backend. Do you build a sync protocol or adopt a sync engine?

It depends on the domain rules and the backend. If conflicts are business rules, as they are here, and the backend team can add a push endpoint that applies intents and a change-log based pull endpoint, I build the protocol: it is a few well-understood pieces and we own the semantics. If the backend is Postgres, the conflict needs are simple, and the team is small, an engine like PowerSync gives partial replication, an upload queue and reactive queries quickly, at the cost of a service to run or pay for and some coupling to its model. Either way the app's command layer and UI stay the same, which is why I keep sync behind its own package.

### Q17. How would OTA updates be handled for this fleet?

OTA is valuable because managed devices often update binaries slowly through MDM. I use runtime versions tied to the native fingerprint, staged rollouts by region, and dashboards by update ID that include sync health, not just crashes. The apply policy is strict: never reload during an open form or an active sync; download in the background and apply on the next cold start or when the job list is idle. Updates touching sync or migrations get extra review and smaller initial percentages, and only additive migrations ship over the air. The outbox survives any reload because it is on disk, so even a badly timed reload loses nothing.

## Recap

- Local SQLite is the source of truth; screens read through reactive queries and never wait for the network.
- Each command is one transaction: data plus an intent in the outbox, with client UUIDs and a schema version.
- Push in order with idempotent mutation IDs, then pull by cursor with tombstones, applying pages in chunks; rejected mutations go to a visible dead-letter state.
- Conflicts are per-field business rules with three-way merge; evidence is append-only; signed reports are immutable.
- Media is a separate lane: native compression and hashing, documents directory, native background transfer, resumable uploads, eviction only after confirmation.
- Forms autosave every field to the database and pin their template version.
- Background tasks are opportunistic (15-minute minimum, inexact); media upload does not depend on JavaScript.
- Respect the JS thread: capped pages, chunked apply, yields, native work for anything heavy.
- Version both the local schema and the mutation format; only additive migrations over the air; never wipe data on auth errors.
