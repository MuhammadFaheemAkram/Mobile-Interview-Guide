---
title: "Design an Offline-First Field Service App"
summary: A local-first app that works for days without a network, covering sync scopes, a push and pull sync protocol, conflict resolution with hybrid logical clocks, attachments, background sync limits on iOS and Android, schema migrations across app versions, encryption, multi-device, testing sync and sync health observability.
level: senior
tags: [system-design, offline-first, sync, conflict-resolution, drift, background-work, encryption, migrations]
checked: 2026-12-23
---

## Overview

> "Field technicians maintain equipment at remote sites: wind farms, mines, rural clinics. They get work orders, fill in inspection checklists, record parts used, take photos and capture a customer signature. They can be offline for several days. Dispatchers in the office reassign and edit work orders at the same time. Design the mobile app."

The same prompt appears as "design an offline notes app" or "design a to-do app that syncs across devices". It is the most demanding prompt for **data architecture** on the client, because offline is not a degraded mode here; it is the normal mode. The interviewer wants to see that you treat sync as a **protocol** with clear semantics, not as "retry the API calls later", and that you can reason about conflicts, clocks, migrations and the operating systems' background limits.

The core idea: **the device database is the primary copy for the user. Every read and write is local and instant. Sync is a background process that exchanges changes with the server, and its rules for merging are explicit, per kind of data.**

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption |
| --- | --- | --- |
| How long offline? | Storage, auth expiry, conflict likelihood, migration across versions | Up to 5 days, sometimes 2 weeks |
| Who else edits the same data? | Conflict strategy | Dispatchers edit work orders on the web; a technician may use a phone and a tablet |
| What data does a technician need offline? | Partial replication and initial sync size | Their assigned work orders, the assets at those sites, the parts catalogue for their region, form templates |
| Are there legal or audit requirements? | Append-only logs, signatures, tamper evidence | Yes: completed inspections are records of compliance |
| Device fleet? | Background behaviour, storage, MDM | Company-managed Android rugged devices and iPhones, both with MDM |
| Media volume? | Upload pipeline, storage | 5 to 20 photos per work order |

### Functional requirements

1. Download assigned work orders and the reference data needed to complete them.
2. Fill dynamic forms (checklists, measurements, free text), record parts used, add photos and a signature, change status (en route, on site, completed).
3. Everything works offline, including search across the local data.
4. Changes sync automatically when connectivity appears, and manually with "Sync now".
5. Dispatcher changes (reassignment, new instructions, cancelled orders) reach the device on next sync.
6. Conflicts are resolved automatically where safe and surfaced when not.
7. Clear sync status: last synced time, pending changes, items needing attention.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Local operation latency | Every screen and save under 100 ms, regardless of network |
| Durability | No accepted change is ever lost, including on crash, battery death or app update |
| Convergence | After all devices and the server sync, everyone sees the same data |
| Initial sync | Under 2 minutes on 4G for a typical technician scope |
| Storage | Works within 2 GB of free space; warns early |
| Security | Data encrypted at rest; device loss does not leak customer data |
| Compatibility | A device that comes back after two weeks offline on an old app version can still sync |

### Back-of-envelope numbers

Assumptions:

- 15 work orders per day, 5 days offline: 75 work orders, each with a form of about 50 fields. Structured data per work order is a few tens of KB. **Structured data is small.**
- Reference data scoped to the technician's region: 5,000 to 10,000 assets at about 1 KB each and 20,000 parts at about 200 bytes each, so **10 to 15 MB**. Initial sync must be compressed and paged, and delta sync afterwards.
- Local mutations: 15 forms of 50 fields plus status changes is roughly 800 per day, so about 4,000 pending mutations after 5 days offline. Pushing them in batches of 100 to 200 takes 20 to 40 requests.
- Photos: 15 per work order at about 300 KB after compression is 4.5 MB per order and **over 300 MB for 75 orders**. Media dominates storage and upload time, so it gets its own pipeline and storage policy.
- On a weak 3G link of about 1 Mbps upstream, 300 MB takes about 40 minutes. Uploads must be resumable and run in the background.

### Out of scope

Dispatch optimisation, the web console, the server's storage engine, invoicing.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["Flutter app"]
    UI["Screens and forms"]
    ST["State holders: Bloc or Notifier"]
    RP["Repositories"]
    DB["Encrypted drift DB: records, field values, mutation log, sync state"]
    ML["Mutation log"]
    SE["Sync engine: push, pull, merge"]
    CR["Conflict resolver and rules"]
    AS["Attachment store: content addressed files"]
    UP["Attachment uploader"]
    BG["Background scheduler"]
    TL["Sync telemetry"]
  end
  UI --> ST --> RP --> DB
  RP --> ML --> DB
  BG --> SE
  SE --> ML
  SE --> CR --> DB
  RP --> AS --> UP
  SE --> SYNC["Sync API: push mutations, pull changes"]
  UP --> BLOB["Blob storage with resumable uploads"]
  SYNC --> CL["Server change log per scope"]
  SE --> TL --> OBS["Telemetry ingest"]
```

What to say while drawing:

- **Repositories write to the database and append to the mutation log in the same transaction.** The UI reads only the database.
- **The sync engine** is a headless component: it can run from the UI, from a background task, or from a push hint, and it never depends on widgets or `BuildContext`.
- **The server keeps a change log per sync scope** (for example "work orders assigned to technician T", "assets in region R"), which makes pull a simple cursor read.
- **Attachments** are files addressed by their hash, uploaded independently of records, so a 300 MB photo backlog never blocks a 2 KB status change.

## How it works under the hood

### Local-first principles

1. **Local writes are the truth for the user.** The UI never waits on the network to show the result of a user action.
2. **Sync is incremental and resumable.** Every step can be interrupted (app killed, network gone) and restarted without corrupting state.
3. **Changes are operations, not snapshots.** The device sends what the user did ("set field `pressure` to 4.2 bar", "add part P-100 quantity 2", "complete work order"), so the server can merge intelligently.
4. **Every operation is idempotent.** Each mutation has a client-generated ID; the server records which IDs it has applied.
5. **Merge rules are explicit per data type**, not one global policy.

### Partial replication: sync scopes

A technician does not need the whole company database. The server defines **scopes**:

| Scope | Content | Size | Change rate |
| --- | --- | --- | --- |
| `assignments:{technicianId}` | Work orders assigned to the technician, plus their forms, parts used, notes | Small | High |
| `site:{siteId}` | One scope per site in those work orders, with its assets, so a new site does not reset the others' cursors | Medium | Low |
| `catalogue:{region}` | Parts catalogue and price lists | 5 to 10 MB | Low, weekly |
| `templates:{orgId}` | Form templates and validation rules | Small | Low |

When a work order is reassigned to someone else, the server emits a **removal** for that scope, and the device deletes the local copy, after first pushing any pending mutations and photos for it, which the server then resolves (for example accepts measurements already taken and notifies the dispatcher).

### The sync protocol

```mermaid
sequenceDiagram
  participant SE as Sync engine
  participant DB as Local DB
  participant API as Sync API
  SE->>DB: read pending mutations, oldest first
  SE->>API: push batch with deviceId, schemaVersion, mutations
  API-->>SE: per mutation result: applied, rejected, or conflict
  SE->>DB: mark applied, record rejections, keep order
  SE->>DB: read cursors per scope
  SE->>API: pull changes after cursors
  API-->>SE: changes, tombstones, next cursors, hasMore
  SE->>DB: merge changes and save cursors in one transaction
  SE->>API: repeat pull while hasMore
```

**Push** (local to server):

- Mutations are sent oldest first in batches of 100 to 200, with the device ID and the client's schema version.
- Each mutation carries: mutation ID (UUID v7), entity type and ID, operation, payload, the **hybrid logical clock** (HLC) timestamp when it was made and, for changes the server validates such as status, the **base version** of the entity the device last saw. The server ignores versions created by this same device when it checks the base, otherwise "on site" and "completed" in one batch would conflict with each other.
- The server applies each mutation idempotently and answers per mutation: `applied` (with the new server version), `rejected` (validation or permission, with a reason), or `conflict`. The last two include the server's current state, and the device writes that state over its own value: merging by HLC would let the refused value win locally forever, because it is newer.
- An unanswered push is repeated unchanged, with the same IDs and bodies, because the server may already have applied it.
- The device marks applied mutations as confirmed. It does **not** delete them until its local copy has reached that server version, so the UI never flickers back to an older value. After a lost answer, an earlier pull may already have brought it, and then they go at once.

**Pull** (server to local):

- For each scope, the device sends its cursor; the server returns changes after it from the scope's change log: upserts, and **tombstones** for deletes.
- Changes are applied and the new cursor saved **in the same transaction**, so a crash can never skip or double-apply a page.
- First sync (no cursor) gets a compressed snapshot and a cursor. Very large scopes are downloaded as a file and imported in an isolate with a progress screen.
- If a cursor is too old (the server trimmed its log), the server answers "reset", and the device re-downloads the scope snapshot, deletes synced rows that are not in it, and keeps its pending mutations.

**Push first, then pull.** Pushing first means the pull already contains the server's merge of our own changes, and the device can drop confirmed mutations. Pulling first works too but causes an extra round of rebasing.

**Rebase local pending changes**: what the user sees is server state **plus** pending local mutations replayed on top. In practice, for field-level data, storing a value with its HLC per field and merging by HLC (below) gives the same result without a separate replay step. For operations like "add part quantity 2", the local view is computed as server quantity plus pending deltas.

### Conflict resolution choices

| Strategy | How it works | Good for | Risk |
| --- | --- | --- | --- |
| Last writer wins, whole record | Newest timestamp replaces the record | Simple settings | Silently loses concurrent edits to different fields |
| Field-level last writer wins | Each field keeps its own timestamp; newest per field wins | Forms, profiles, most structured data | Concurrent edits to the same field still lose one value |
| Server authoritative with rejection | Server validates against domain rules and rejects invalid transitions | Status changes, assignments, money | Needs UI to show rejected changes |
| Append-only | Records are never updated, only added | Notes, logs, photos, audit events, signatures | None for merge; needs compaction and display logic |
| Commutative operations | Increments and set additions instead of overwrites | Quantities, tags, checklists of items | Need care with deletes |
| CRDTs | Data types that merge mathematically (counters, sets, sequences, text) | Collaborative rich text, shared lists | Library and storage overhead; harder to reason about business rules |
| Manual resolution | Keep both versions and ask a person | Rare, high-value conflicts | Users hate it; use sparingly |

For this app, a mix:

- **Form answers**: field-level last writer wins by HLC. Two people rarely edit the same measurement, and when they do, the latest is usually right.
- **Parts used**: commutative add and remove operations per line, not overwrites of a total.
- **Photos, notes, signatures, audit events**: append-only. No conflicts by construction.
- **Work order status and assignment**: server authoritative with a state machine. If the dispatcher cancelled an order that the technician completed offline, the server keeps the completion as a fact, marks the order for dispatcher review, and the technician sees a notice. The business decides which wins; the protocol only needs to make the decision explicit.
- **Free-text instructions edited by both sides**: field-level by default; a CRDT text type only if real collaborative editing is a requirement.

> [!SENIOR]
> The senior move is to refuse a single global conflict policy. Say: "I pick the merge rule per kind of data. Most of the data can be designed so conflicts cannot happen: append-only for evidence, commutative operations for counts. What remains is field-level merge with hybrid logical clocks, and a small set of domain rules the server enforces and surfaces to people."

### Clocks: why hybrid logical clocks

Device wall clocks are wrong, sometimes by hours (a time set by hand, dead RTC batteries on rugged devices). Last-writer-wins by wall clock lets a device with a fast clock win every conflict.

A **hybrid logical clock** combines a physical timestamp with a logical counter and a node ID:

- On a local event: take `max(wallClock, lastHlc.physical)`; if unchanged, increment the counter.
- On receiving a remote HLC: advance to the maximum of local wall clock, local HLC and remote HLC, adjusting the counter.
- Compare by physical part, then counter, then node ID for a deterministic tie-break.

HLCs stay close to real time (useful for humans and audits) but respect causality: a change made after seeing another change always has a larger HLC. The **server** rejects HLCs more than a few minutes ahead of its own time, to stop one broken device from poisoning the clocks; that device then resets its clock to the server's time and gives its unsent edits new timestamps. A device cannot make this check on what it pulls: if its own clock is behind, every good timestamp looks too far ahead.

### Deletes and tombstones

- Deletes are synced as **tombstones** (ID, deleted HLC), not by omission.
- A tombstone beats any update with a smaller HLC; an update with a larger HLC after a delete is a resurrection, which most business data should reject (server rule) rather than allow.
- Tombstones are kept on the server longer than the maximum supported offline period (for example 90 days), otherwise a device that was offline longer can resurrect deleted data. Devices that come back after the tombstone window get a scope reset.

### Attachments

- **Content addressing**: when a photo is captured, it is compressed (in an isolate or natively), hashed with SHA-256, and stored in the app's private directory under its hash. Records reference attachments by hash.
- **Separate pipeline**: a record mutation saying "photo abc123 belongs to work order W" syncs in milliseconds; the file uploads on its own schedule. The server shows "photo pending upload" until the bytes arrive.
- **Dedup**: before uploading, ask the server whether it has the hash; a re-taken or re-attached photo is uploaded once.
- **Resumable uploads**: multipart with a presigned URL per part, or a resumable protocol. Presigned URLs expire, so ask for them when the upload starts, and never send the API token to the storage host. The server verifies the hash after upload, which also detects corruption.
- **Upload order**: small and recent first (signatures, then photos of completed orders, then the rest), so compliance-critical evidence lands early.
- **Storage policy**: after a confirmed upload, keep a thumbnail and evict the original after a retention period or under storage pressure. Never evict an un-uploaded original; warn the user when free space runs low instead.
- **Downloads** of attachments from other users (site photos from previous visits) are lazy and thumbnail-first, with prefetch for the next day's work orders on Wi-Fi.

### Background sync on iOS and Android

Sync will run in four situations, in order of reliability:

1. **App in the foreground**: sync on launch, on resume, on connectivity regained, after local changes (debounced by a few seconds), and on "Sync now". This is the most reliable path and covers most real usage.
2. **Android background**: WorkManager periodic work (minimum interval 15 minutes, and the OS batches it) with a network constraint, plus one-time work enqueued on local change with a network constraint, so it usually runs soon after connectivity appears, even if the app was swiped away (but not after a force stop). Large uploads run as long-running work with a foreground notification, or as user-initiated data transfer jobs on Android 14+.
3. **iOS background**: `BGAppRefreshTask` for short syncs, scheduled opportunistically by the system based on how often the user opens the app; `BGProcessingTask` for longer work, often at night and on power; a background `URLSession` for attachment uploads, which the system continues even if the app is suspended; and silent push as a throttled hint. iOS 26 adds `BGContinuedProcessingTask` for user-started work that should continue with system-visible progress after the user leaves the app.
4. **Push hint**: the server sends a data push when something important changes for the technician (an urgent new work order). A high-priority message that shows a notification normally wakes an Android app, though not a force-stopped one; on iOS it is best effort.

Flutter specifics:

- Background tasks start a **headless Flutter engine** and run a Dart entry point in a background isolate (for example with the `workmanager` plugin). Engine start costs time and memory, so the entry point must be lean: open the database, build the sync engine with a minimal dependency graph, run, close.
- The sync engine must be **UI independent**: no providers that depend on widgets, no `BuildContext`, no navigation.
- **One sync at a time across isolates**: a foreground sync and a background task can overlap. Use a lock in the database (a row with an owner and a lease time) or a platform-level unique work name, and make every sync step safe to repeat anyway.
- On iOS, keep background work short and checkpointed; the system can expire a task at any time, and an expired task should leave the database consistent because every step is a transaction.

### Schema migrations across app versions

Offline-first apps have a harder migration problem than online apps, on two sides.

**Local database migrations**:

- drift tracks `schemaVersion`; migrations are written step by step from each version to the next, and drift's tooling can export schema snapshots and generate tests that migrate a real database from every old version.
- Migrations run before the database is used, with a progress screen if heavy. Drift does not wrap `onUpgrade` in a transaction, so do that yourself: otherwise a crash halfway leaves a schema that the next start cannot upgrade. Large data rewrites run in an isolate.
- Take a copy of the database before a risky migration (with `VACUUM INTO`, because copying the main file alone can miss recent writes in the WAL file) and keep it until the first successful sync after the upgrade.

**Pending mutations created by an old version**:

- A device may hold a week of mutations written by version 3.12 when it updates to 3.14. Mutation payloads carry their own **payload version**, and the client either upgrades them during the local migration or sends them as they are with their version, and the server accepts both.

**Server compatibility with old clients**:

- A technician may be offline for two weeks on an old version, then come online and sync before updating. The sync API must accept at least the last few protocol versions; the server translates older mutation formats.
- **Protocol negotiation**: the push request includes the client schema version and capabilities; the server answers with what it can accept. If the client is too old, the server still accepts the pending mutations (never lose field work), then tells the client to update before pulling new data.
- Forced update is therefore **soft at the data layer**: you can block new work, but you must always be able to drain the old outbox.

> [!WARNING]
> Never ship a forced update that requires the user to log out or clear data. For an offline-first app, that deletes unsynced work. Upgrades must preserve and drain the mutation log first.

### Encryption and device security

- **Database encryption** with SQLCipher (the `sqlite3` package's build hook can bundle it for drift). A random 256-bit key is generated on first launch and stored in the Keychain or in Android Keystore-protected storage. On iOS the Keychain item uses an accessibility class available after first unlock, otherwise background sync cannot open the database while the device is locked.
- **Files**: iOS Data Protection classes on attachment files (complete-until-first-authentication for the same background reason); on Android, app-private storage plus file-level encryption for sensitive documents.
- **Offline authentication policy**: tokens expire, but a technician on day 3 offline must keep working. Allow offline use for a bounded period (for example 7 to 14 days) with local unlock (device biometrics or PIN), then require online re-authentication before more data is created. This is a security versus productivity trade-off to agree with the business.
- **Lost device**: MDM remote wipe; plus a server-side device revocation that, on next contact, tells the app to push what it has (if the user is still legitimate) and wipe local data.
- **Least data**: sync scopes keep only what the technician needs; completed and synced work orders are purged after a retention window.

### Multi-device

- Each device is a separate sync client with its own device ID, cursors and mutation log. A technician's phone and tablet converge through the server using exactly the same rules as technician versus dispatcher.
- Node IDs in the HLC are per device, so ties are deterministic.
- Drafts that should not sync (a half-filled form the user wants to discard) are local-only until submitted; decide explicitly which state syncs.

### Sync UX

- A global indicator: "All changes synced", "12 changes waiting for network", "Syncing 3 of 40 photos", "Last synced 2 hours ago".
- A per-record badge for pending and rejected items, and an **attention inbox** for conflicts and rejections that need a human.
- Storage warnings before trouble: free space and pending upload size.
- Never block a screen on sync; never show a full-screen spinner for background work.

### Testing sync

Sync is where bugs hide for months, so test it more than anything else:

- **Deterministic simulation**: an in-memory fake server and several simulated clients in one test, with a fake clock and a seeded random generator. Each step randomly picks an action: edit, delete, go offline, come online, crash mid-sync, upgrade schema. After a final full sync, assert invariants: all replicas equal (convergence), no applied mutation lost, no mutation applied twice, tombstones respected.
- **Golden scenario tests** for the business rules: dispatcher cancels while technician completes offline; two devices edit the same field; reassignment with pending changes.
- **Migration tests** from every shipped schema version, using real anonymised database fixtures, including pending mutations.
- **Crash tests**: kill the process at every transaction boundary in an integration test; restart and verify consistency.
- **Field tests**: airplane mode for several days on real devices, then sync; long-running background behaviour on the actual rugged device models.

### Observability of sync health

| Metric | Why |
| --- | --- |
| Time since last successful sync per device, and percentage of active devices synced in the last 24 h | Detects devices that silently stopped syncing |
| Pending mutation count and age of the oldest | Stuck outboxes |
| Push results by type: applied, rejected by reason, conflict by rule | Protocol and business rule health |
| Pull duration, pages per sync, cursor resets | Server log sizing, scope design |
| Attachment backlog in bytes and count, upload failure rate | Media pipeline |
| Initial sync duration and failure rate | Onboarding experience |
| Local migration duration and failures by from and to version | Release safety |
| Database size and free disk space percentiles | Storage problems before they become data loss |

Plus a **diagnostics screen** for support: device ID, app and schema version, cursors, pending counts, last errors, and an "export sync log" action that uploads a redacted log with consent. A server-side report of devices not synced for more than a day lets operations call the technician before data is lost.

## Code examples

### Hybrid logical clock

```dart
import 'dart:math';

final class Hlc implements Comparable<Hlc> {
  const Hlc(this.millis, this.counter, this.nodeId);

  final int millis; // physical component, ms since epoch
  final int counter; // logical component
  final String nodeId; // device id, deterministic tie-break

  @override
  int compareTo(Hlc other) {
    if (millis != other.millis) return millis.compareTo(other.millis);
    if (counter != other.counter) return counter.compareTo(other.counter);
    return nodeId.compareTo(other.nodeId);
  }

  bool operator >(Hlc other) => compareTo(other) > 0;

  /// Sortable string form, safe to store in a TEXT column and compare.
  String pack() =>
      '${millis.toString().padLeft(15, '0')}:${counter.toString().padLeft(5, '0')}:$nodeId';

  static Hlc unpack(String packed) {
    final parts = packed.split(':');
    return Hlc(int.parse(parts[0]), int.parse(parts[1]), parts.sublist(2).join(':'));
  }
}

class HlcClock {
  HlcClock(this.nodeId, {int Function()? wallClock, Hlc? last, this.maxDrift})
      : _wall = wallClock ?? (() => DateTime.now().millisecondsSinceEpoch),
        _last = last ?? Hlc(0, 0, nodeId);

  final String nodeId;
  final int Function() _wall;
  // Save and reload this in the same transaction as each write: the clock must
  // not go back after a restart, and two isolates must not issue the same stamp.
  Hlc _last;

  /// Set on the server only (say 5 minutes). A device whose own clock is behind
  /// would refuse every good timestamp and could never pull.
  final Duration? maxDrift;

  /// Timestamp for a local event.
  Hlc tick() {
    final wall = _wall();
    _last = wall > _last.millis
        ? Hlc(wall, 0, nodeId)
        : Hlc(_last.millis, _last.counter + 1, nodeId);
    return _last;
  }

  /// Merge a timestamp received from the server or another device.
  Hlc receive(Hlc remote) {
    final wall = _wall();
    if (maxDrift case final limit? when remote.millis - wall > limit.inMilliseconds) {
      throw StateError('Remote clock too far ahead, refusing to adopt it');
    }
    final millis = max(wall, max(_last.millis, remote.millis));
    final int counter;
    if (millis == _last.millis && millis == remote.millis) {
      counter = max(_last.counter, remote.counter) + 1;
    } else if (millis == _last.millis) {
      counter = _last.counter + 1;
    } else if (millis == remote.millis) {
      counter = remote.counter + 1;
    } else {
      counter = 0;
    }
    _last = Hlc(millis, counter, nodeId);
    return _last;
  }
}
```

### Mutations as operations

```dart
sealed class Mutation {
  const Mutation({required this.id, required this.entityId, required this.hlc});

  final String id; // UUID v7, idempotency key
  final String entityId;
  final Hlc hlc;

  static const payloadVersion = 2; // bump when a payload shape changes

  /// Called once, when the mutation is saved. The stored JSON is what gets sent.
  Map<String, Object?> toJson();
}

final class SetFormField extends Mutation {
  const SetFormField({
    required super.id,
    required super.entityId, // work order id
    required super.hlc,
    required this.fieldId,
    required this.value,
  });

  final String fieldId;
  final Object? value;

  @override
  Map<String, Object?> toJson() => {
        'id': id,
        'type': 'set_form_field',
        'v': Mutation.payloadVersion,
        'entityId': entityId,
        'hlc': hlc.pack(),
        'fieldId': fieldId,
        'value': value,
      };
}

// Commutative: two devices adding parts never overwrite each other.
final class AdjustPartQuantity extends Mutation {
  const AdjustPartQuantity({
    required super.id,
    required super.entityId,
    required super.hlc,
    required this.partNumber,
    required this.delta,
  });

  final String partNumber;
  final int delta;

  @override
  Map<String, Object?> toJson() => {
        'id': id,
        'type': 'adjust_part_quantity',
        'v': Mutation.payloadVersion,
        'entityId': entityId,
        'hlc': hlc.pack(),
        'partNumber': partNumber,
        'delta': delta,
      };
}

// Server validates the transition against its state machine.
final class RequestStatusChange extends Mutation {
  const RequestStatusChange({
    required super.id,
    required super.entityId,
    required super.hlc,
    required this.to,
    required this.baseVersion,
  });

  final String to;
  final int baseVersion; // what the device saw when the user acted

  @override
  Map<String, Object?> toJson() => {
        'id': id,
        'type': 'request_status_change',
        'v': Mutation.payloadVersion,
        'entityId': entityId,
        'hlc': hlc.pack(),
        'to': to,
        'baseVersion': baseVersion,
      };
}
```

### Field-level merge by HLC

```dart
final class FieldValue {
  const FieldValue(this.value, this.hlc, {this.deleted = false});
  final Object? value;
  final Hlc hlc;
  final bool deleted; // tombstone for this field
}

/// Deterministic, commutative and idempotent: merge(a, b) == merge(b, a),
/// and merging the same remote state twice changes nothing.
Map<String, FieldValue> mergeFields(
  Map<String, FieldValue> local,
  Map<String, FieldValue> remote,
) {
  final result = Map<String, FieldValue>.of(local);
  remote.forEach((fieldId, incoming) {
    final existing = result[fieldId];
    if (existing == null || incoming.hlc > existing.hlc) {
      result[fieldId] = incoming;
    }
  });
  return result;
}
```

### Sync engine: push, then paged pull with atomic cursors

```dart
final class PushResult {
  const PushResult.applied(this.mutationId, this.serverVersion)
      : rejectedReason = null,
        serverState = null;
  const PushResult.rejected(this.mutationId, String this.rejectedReason, this.serverState)
      : serverVersion = null;
  const PushResult.conflict(this.mutationId, Map<String, Object?> this.serverState)
      : serverVersion = null,
        rejectedReason = null;

  final String mutationId;
  final int? serverVersion;
  final String? rejectedReason;
  final Map<String, Object?>? serverState; // replaces the refused local value
}

final class ChangeBatch {
  const ChangeBatch(this.scope, this.changes, this.nextCursor, this.hasMore);
  final String scope;
  final List<Map<String, Object?>> changes; // upserts and tombstones
  final String nextCursor;
  final bool hasMore;
}

abstract interface class SyncApi {
  Future<List<PushResult>> push({
    required String deviceId,
    required int schemaVersion,
    // The stored JSON, unchanged: a retry must send the same body, even if the
    // app was updated in between.
    required List<Map<String, Object?>> mutations,
  });
  Future<ChangeBatch> pull(String scope, {String? cursor, int limit});
}

abstract interface class SyncStore {
  /// Unanswered mutations only (not confirmed or refused ones), oldest first.
  Future<List<Map<String, Object?>>> pendingMutations({int limit});
  Future<void> applyPushResults(List<PushResult> results);
  Future<Map<String, String?>> cursors(); // scope -> cursor
  /// Merges changes AND stores the new cursor in ONE transaction.
  Future<void> applyChanges(ChangeBatch batch);
  /// True if the lease is free or expired. [owner] is unique per isolate.
  Future<bool> tryAcquireSyncLease(String owner, Duration lease);
  Future<void> releaseSyncLease(String owner);
}

class SyncEngine {
  SyncEngine(this._api, this._store, {required this.deviceId, required this.schemaVersion});

  final SyncApi _api;
  final SyncStore _store;
  final String deviceId;
  final int schemaVersion;

  Future<bool>? _running;
  bool _requested = false;

  /// Safe to call from the UI isolate or a background isolate. Every step
  /// is a transaction, so an interrupted run can simply be repeated.
  /// Calls during a run share it and add one more round, so an edit made while
  /// it is pulling is not left behind. False means another isolate holds the
  /// lease and may be past our newest edit: try again later.
  Future<bool> run({required String owner}) {
    _requested = true;
    return _running ??= _runRounds(owner);
  }

  Future<bool> _runRounds(String owner) async {
    try {
      while (_requested) {
        _requested = false;
        // Foreground and background syncs can overlap; the lease lives in the DB
        // because isolates do not share memory. It only saves work: it can expire
        // during a long run, and an overlap is safe because steps are repeatable.
        if (!await _store.tryAcquireSyncLease(owner, const Duration(minutes: 2))) {
          return false;
        }
        try {
          await _pushAll();
          await _pullAll();
        } finally {
          await _store.releaseSyncLease(owner);
        }
      }
      return true;
    } finally {
      _running = null; // same synchronous step as the last check of _requested
    }
  }

  Future<void> _pushAll() async {
    while (true) {
      final batch = await _store.pendingMutations(limit: 150);
      if (batch.isEmpty) return;
      final results = await _api.push(
        deviceId: deviceId,
        schemaVersion: schemaVersion,
        mutations: batch,
      );
      if (results.length != batch.length) {
        throw StateError('Unanswered mutations would be sent in an endless loop');
      }
      // Applied ones become confirmed; for the others the server's state is
      // restored and the refused change goes to the attention inbox.
      await _store.applyPushResults(results);
    }
  }

  Future<void> _pullAll() async {
    final done = <String>{};
    while (true) {
      // Read the scopes again each time: a new work order can add a site scope,
      // and the technician may drive off before the next sync.
      final cursors = await _store.cursors();
      final scope = cursors.keys.where((s) => !done.contains(s)).firstOrNull;
      if (scope == null) return;
      var cursor = cursors[scope];
      while (true) {
        final batch = await _api.pull(scope, cursor: cursor, limit: 500);
        await _store.applyChanges(batch); // merge + cursor, atomically
        cursor = batch.nextCursor;
        if (!batch.hasMore) break;
      }
      done.add(scope);
    }
  }
}
```

### Content-addressed attachment hashing in an isolate

```dart
import 'dart:io';
import 'dart:isolate';

import 'package:convert/convert.dart';
import 'package:crypto/crypto.dart';

/// Streams the file through SHA-256 in a background isolate, so a 10 MB photo
/// never blocks the UI and never has to fit in memory at once.
Future<String> sha256OfFile(String path) => Isolate.run(() async {
      final output = AccumulatorSink<Digest>();
      final input = sha256.startChunkedConversion(output);
      await for (final chunk in File(path).openRead()) {
        input.add(chunk);
      }
      input.close();
      return output.events.single.toString();
    });

/// Moves a captured file into the content-addressed store.
Future<String> storeAttachment(String capturedPath, Directory store) async {
  final hash = await sha256OfFile(capturedPath);
  final target = File('${store.path}/$hash');
  if (!await target.exists()) {
    await File(capturedPath).rename(target.path); // same volume: cheap
  } else {
    await File(capturedPath).delete(); // duplicate content, keep one copy
  }
  return hash;
}
```

### Background entry point with WorkManager

```dart
import 'package:workmanager/workmanager.dart';

const syncTaskName = 'field_sync';

// Runs in a background isolate on a headless engine: build only what sync
// needs, no widgets, no providers bound to the UI.
@pragma('vm:entry-point')
void callbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    // final deps = await BackgroundDependencies.open(); // DB, API, clock
    try {
      // return await deps.syncEngine.run(owner: 'background-${uuid.v4()}');
      return true;
    } catch (_) {
      return false; // WorkManager retries with backoff; iOS does not
    } finally {
      // await deps.close();
    }
  });
}

Future<void> scheduleBackgroundSync() async {
  await Workmanager().initialize(callbackDispatcher);
  await Workmanager().registerPeriodicTask(
    'periodic-sync',
    syncTaskName,
    frequency: const Duration(hours: 1), // Android minimum is 15 minutes; iOS ignores it
    constraints: Constraints(networkType: NetworkType.connected),
  );
}
```

> [!NOTE]
> Periodic background work is best effort on both platforms. The plugin maps to WorkManager on Android and to the BackgroundTasks framework on iOS, where the unique name must be listed under `BGTaskSchedulerPermittedIdentifiers` in `Info.plist` and the system decides when, and whether, to run it. The design must be correct if background sync never runs; it only makes syncs happen sooner.

### Local schema migration with drift

```dart
import 'package:drift/drift.dart';

part 'field_database.g.dart';

class WorkOrders extends Table {
  TextColumn get id => text()();
  TextColumn get status => text()();
  IntColumn get serverVersion => integer()();
  TextColumn get title => text()();
  // Added in schema version 2:
  IntColumn get priority => integer().withDefault(const Constant(0))();

  @override
  Set<Column> get primaryKey => {id};
}

class PendingMutations extends Table {
  TextColumn get id => text()(); // mutation id
  TextColumn get entityId => text()();
  TextColumn get hlc => text()(); // packed HLC, sortable as text
  TextColumn get payload => text()(); // JSON with its own payload version
  // Server version from the answer; null while unanswered.
  IntColumn get confirmedVersion => integer().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

@DriftDatabase(tables: [WorkOrders, PendingMutations])
class FieldDatabase extends _$FieldDatabase {
  FieldDatabase(super.executor);

  @override
  int get schemaVersion => 2;

  @override
  MigrationStrategy get migration => MigrationStrategy(
        onCreate: (m) => m.createAll(),
        onUpgrade: (m, from, to) async {
          // Step by step: a device can jump from any old version. All steps or
          // none: drift does not open a transaction here by itself.
          await transaction(() async {
            if (from < 2) {
              await m.addColumn(workOrders, workOrders.priority);
            }
          });
          // Pending mutations are left as they are: each carries its own
          // payload version and the server accepts older versions.
        },
        beforeOpen: (details) async {
          await customStatement('PRAGMA foreign_keys = ON');
        },
      );
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Offline support means we retry failed API calls later."** A retry queue of raw HTTP requests has no ordering guarantees, no merge semantics, no idempotency and breaks the moment the API changes between app versions. Offline-first needs a local source of truth, a mutation log of domain operations with IDs, and a defined sync protocol.

> [!TRAP]
> **Last writer wins by device clock.** One device with a wrong clock wins every conflict, forever. Use hybrid logical clocks or server-assigned versions, and have the server refuse absurd future timestamps.

> [!TRAP]
> **Deleting by omission.** If the server simply stops sending a record, devices never learn it was deleted, and a device that edits it resurrects it. Sync deletes as tombstones and keep tombstones longer than the longest supported offline period.

> [!TRAP]
> **Forcing users to update by reinstalling or logging out.** For an offline-first app, that destroys unsynced work. The server must accept old mutation formats long enough for any device to drain its outbox.

> [!WARNING]
> **Background sync as the main sync path.** iOS decides when background tasks run, may not run them at all for rarely used apps, and expires them quickly. Android batches periodic work. Sync on foreground events and connectivity changes first; treat background sync as a bonus.

Other common misses:

- Saving the cursor in a separate transaction from the data it describes.
- Uploading attachments inline with record sync, so one big video blocks all status updates.
- Database keys in a Keychain class that is unavailable while the device is locked, so background sync fails silently.
- No way for support to see a device's sync state.
- One global conflict rule for all data types.

## Interview questions

### Q1. What does "offline-first" mean, and how is it different from caching?

Offline-first means the local database is the primary copy for the user: every read and write is local, the app is fully functional without a network, and synchronisation is a background protocol. Caching keeps a read-only copy of server data to speed things up or show something when offline, but writes still need the server. Offline-first needs a mutation log, idempotent operations, merge rules, clocks and migrations; caching needs eviction and freshness. Most apps need caching; only apps whose users must create data without connectivity need full offline-first.

### Q2. Walk me through your sync protocol.

Push, then pull. Push sends pending mutations oldest first in batches with the device ID and schema version; each mutation has an ID, an HLC timestamp and, for status changes, a base version. The server applies them idempotently and answers per mutation with applied, rejected or conflict. Pull then reads each sync scope's change log after the stored cursor, returning upserts and tombstones in pages; each page is merged and its cursor saved in one transaction. Every step is resumable. First sync gets a snapshot, and an expired cursor triggers a scope reset that keeps pending mutations.

### Q3. Why send operations instead of whole records?

Because operations carry intent, and intent is what makes merging possible. "Set field pressure to 4.2" can be merged with a concurrent change to field temperature; a whole-record overwrite cannot. "Add two of part P" commutes with another device adding one, while overwriting a total loses one of them. Operations are also smaller, easier to audit, and can be versioned and translated by the server when formats change.

### Q4. How do you resolve conflicts?

Per kind of data. Evidence such as photos, notes, signatures and audit events is append-only, so it cannot conflict. Quantities and sets use commutative operations. Form fields use field-level last writer wins by hybrid logical clock. Status and assignment changes are validated by the server against a state machine, and true business conflicts, like completing an order the dispatcher cancelled, are kept as facts and surfaced to a person. CRDTs are reserved for collaborative text if that is a real requirement. The point is to design most conflicts away and make the rest explicit.

### Q5. What is a hybrid logical clock and why use one?

It is a timestamp made of a physical time component, a logical counter and a node ID. Local events take the maximum of the wall clock and the last HLC, incrementing the counter if time did not advance; received timestamps push the local clock forward. It stays close to real time for humans and audits, but it respects causality, so a change made after seeing another change always sorts after it, even if the device clock is behind. With a server-side drift limit that refuses absurd future values, one fast clock can no longer win every conflict. A device whose clock is behind can still lose to an older edit it had not seen, so I use it only for fields where that is acceptable.

### Q6. How do you handle deletes?

As tombstones with an HLC, synced like any other change. A tombstone beats older updates; a newer update after a delete is treated by server rules, usually as rejected rather than resurrection. Tombstones are retained longer than the maximum supported offline period, and devices offline longer than that get a scope reset instead of incremental sync, so deleted data cannot come back.

### Q7. How do you sync 300 MB of photos taken offline?

Separately from records. Each photo is compressed, hashed and stored under its hash; the record mutation references the hash and syncs immediately. An uploader checks whether the server already has the hash, then uploads resumably, for example multipart with presigned URLs requested at upload time, ordered by importance: signatures and completed orders first. It runs in the foreground, through a background URLSession on iOS, and through WorkManager long-running or user-initiated transfer work on Android. The server verifies the hash. After a confirmed upload the original can be evicted, keeping a thumbnail; un-uploaded originals are never evicted.

### Q8. What can you rely on for background sync on iOS and Android?

Very little, so I design for foreground sync first: on launch, resume, connectivity change and after local edits. On Android, WorkManager one-time work with a network constraint usually runs soon after connectivity returns, and periodic work runs at a minimum of 15 minutes, batched by the OS. On iOS, `BGAppRefreshTask` and `BGProcessingTask` run when the system decides, based on usage and conditions; background URLSession uploads are reliable; silent pushes are throttled hints. In Flutter, background tasks start a headless engine, so the sync engine must be independent of the UI and cheap to construct, and a database lease prevents foreground and background syncs from overlapping.

### Q9. A technician comes back after two weeks offline on an old app version. What happens?

Sync must still drain their work. The push includes their schema version; the server accepts older mutation payload versions and translates them. After pushing, if their version is below the minimum, the server can stop serving new pulls and the app asks for an update, but nothing they captured is lost. If their cursors are older than the server's log or tombstone retention, they get a scope reset after the push. Locally, when they update, drift migrations run step by step from their version, and pending mutations keep their own payload versions.

### Q10. How do you encrypt the local data without breaking background sync?

SQLCipher for the database with a random key stored in the Keychain or Keystore-protected storage, and data protection classes on files. The key and files must use an accessibility class that is available after the first unlock, not only while unlocked; otherwise a background task on a locked device cannot open the database. Combined with bounded offline sessions, local unlock with biometrics or PIN, MDM remote wipe and server-side device revocation, that covers device loss without blocking legitimate offline work.

### Q11. How do you test a sync engine?

With deterministic simulation: an in-memory fake server and several simulated clients in one test, a fake clock and a seeded random generator, randomly interleaving edits, deletes, disconnects, crashes mid-sync and schema upgrades, then checking invariants after a final full sync: replicas converge, no mutation is lost or applied twice, tombstones hold. On top: scenario tests for business conflicts, migration tests from every shipped schema with real fixtures and pending mutations, crash tests at every transaction boundary, and multi-day airplane-mode field tests on real devices.

### Q12. How would you know in production that sync is healthy?

Per device: time since last successful sync, pending mutation count and oldest age, attachment backlog, database size and free space. Fleet-wide: percentage of active devices synced in the last 24 hours, push outcomes by rejection reason and conflict rule, cursor resets, initial sync duration, migration failures by version pair, upload failure rate. Alerts on devices with old pending mutations, because that is where data loss starts. And a diagnostics screen and redacted log export for support.

### Q13. When would you choose CRDTs?

When several people edit the same rich structure concurrently and must see each other's changes merged without losing any: collaborative text, shared lists with reordering, whiteboards. CRDT libraries such as Automerge or Yjs give convergence by construction. For forms and business records, CRDTs are usually overkill: they keep history metadata, increase storage, and do not encode business rules like "cannot complete a cancelled order". I use simpler designs there and reserve CRDTs for genuinely collaborative content.

## Recap

- The device database is the primary copy; every read and write is local; sync is a background protocol.
- Sync scopes give partial replication; first sync is a snapshot, then delta pulls by cursor.
- Push operations with IDs, HLC timestamps and base versions; the server answers per mutation.
- Pull pages and save cursors in the same transaction as the data.
- Choose merge rules per data type: append-only, commutative operations, field-level LWW by HLC, server state machines, CRDTs only for collaborative text.
- Tombstones for deletes, retained longer than the longest supported offline period.
- Attachments are content addressed, uploaded separately, deduplicated, resumable, never evicted before upload.
- Foreground sync first; WorkManager and BackgroundTasks are best effort; headless engines need a UI-free sync engine and a DB lease.
- Migrations: step-by-step local migrations, versioned mutation payloads, server accepts old protocols; never force data loss on update.
- Encrypt with SQLCipher and data protection, using classes available after first unlock; measure sync health per device and fleet.
