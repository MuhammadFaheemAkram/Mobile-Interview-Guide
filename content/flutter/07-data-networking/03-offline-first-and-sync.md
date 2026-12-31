---
title: Offline-First and Sync
summary: Local database as the source of truth, the outbox pattern, sync engine design with cursors and idempotency keys, conflict resolution, optimistic UI, background sync and testing offline scenarios.
level: senior
tags: [flutter, offline-first, sync, outbox, drift, conflict-resolution, background-tasks, system-design]
checked: 2026-12-23
---

## Overview

Inside a lift, a courier corrects the delivery note: "Gate code 4471". The app has no signal, but it saves the text and shows it. The doors open, the phone reconnects, and the note on the screen changes back to the old code.

```dart
for (final note in page.notes) {
  await db.into(db.notes).insertOnConflictUpdate(note.toCompanion());
}
```

The sync pulled the latest notes before it had sent the courier's edit, and the server's copy was still the old one. This loop wrote it over the only text that was right. The missing question is one line long: does this note have a change that the server has not seen? The apply step in the sync service below asks it.

An **offline-first** app treats the network as an optimisation, not a requirement. Reads come from a local database, writes go to the local database first, and a sync engine reconciles with the server whenever it can. The user never waits for the network to see their own change.

It is a favourite system design topic because it touches data modelling, concurrency, idempotency, conflict resolution, background limits and testing. Ride-hailing, field-service, notes and messaging apps all need some version of it.

Core principles:

1. **The local database is the source of truth for the UI.** Screens observe database queries, never network responses.
2. **Writes are local and durable first.** A write is committed locally together with an outbox entry in one transaction.
3. **Sync is a separate, idempotent, resumable process.** It pushes pending changes and pulls remote changes, and can be interrupted at any point without corruption.
4. **Conflicts are expected and resolved by explicit rules**, not by whichever request arrived last by accident.

## How it works under the hood

### Architecture

```mermaid
flowchart LR
  UI["Screens observe queries"] -->|"user action"| Repo["Repository"]
  Repo -->|"one transaction"| DB["Local DB: entities plus outbox"]
  DB -->|"watch streams"| UI
  Sync["Sync engine"] -->|"read pending outbox"| DB
  Sync -->|"push with idempotency key"| API["Server API"]
  API -->|"changes since cursor"| Sync
  Sync -->|"upsert and resolve conflicts"| DB
  Triggers["App start, resume, connectivity, timer, push, background task"] --> Sync
```

### The outbox pattern

The **outbox pattern** solves the dual-write problem: you cannot atomically write to a local database and a remote server. Instead, every local change writes two things in a single local transaction: the entity change, and an outbox row describing the operation to send (create, update, delete, plus payload and an idempotency key). A crash can only leave both or neither. The sync engine later reads the outbox in order, sends each operation, and deletes the row once the server confirms.

### Push: idempotency keys

Networks fail after the server has processed a request but before the client hears back. The client then retries, and without protection the server applies the operation twice (two rides, two payments). Each outbox entry carries a client-generated **idempotency key** (a UUID created when the change was made, not when it is sent). The server stores keys it has processed and returns the original result for a repeated key. Client-generated entity IDs (UUIDs) help too: "create note 7f3a..." is naturally idempotent with an upsert.

### Pull: cursors and updatedAt

To pull, the client asks for changes since its last checkpoint. Options:

- **Server-issued cursor or sequence number** (best): the server assigns a monotonically increasing change sequence to every write. The client stores the last sequence it processed and asks for `changes?since=1234`. No clock problems, no missed writes.
- **`updatedAt` timestamp** (common but fragile): ask for rows updated after the max `updatedAt` seen. Clock skew between servers, equal timestamps and long-running transactions can make rows slip through. If you must use it, use the server's clock only, overlap the window slightly, and deduplicate.

Deletes must be explicit: the server keeps **tombstones** (`isDeleted = true` plus the time) for long enough that all clients have seen them, otherwise a deleted row simply never appears in the change feed and lives forever on devices.

### Conflict resolution

A conflict happens when the same record changed on the device and on the server since the last sync. Strategies:

| Strategy | How | Good for | Risk |
| --- | --- | --- | --- |
| Last-write-wins (LWW) | Highest timestamp or version wins the whole record | Simple personal data, settings | Silent data loss of the other edit |
| Server wins | Server state always replaces local | Server-authoritative data: prices, ride status, balances | Local edits discarded; must tell the user |
| Client wins | Local pending change always overwrites | Single-device data | Overwrites other devices' edits |
| Field-level merge | Merge per field; only fields both sides changed conflict | Profiles, forms, task fields | Needs per-field tracking |
| Manual resolution | Show both versions, user chooses | Documents, high-value data | UX cost |
| CRDTs | Data types that merge mathematically without conflicts | Collaborative text, counters, sets | Complexity, metadata size |

**Version numbers** detect conflicts reliably: each record has a `version` the server increments on every write. The client sends the `baseVersion` it edited; if the server's current version is higher, the server rejects with a conflict (HTTP 409) and returns the current record, and the client applies its strategy. **Version vectors** extend this to multiple writers: each replica keeps a counter per device, which can tell "A happened before B" from "A and B are concurrent". **CRDTs** (conflict-free replicated data types, such as grow-only counters, observed-remove sets, and sequence CRDTs for text) guarantee that all replicas converge regardless of order, at the cost of extra metadata and more complex implementation; they are the right tool for real-time collaboration, rarely for ordinary business records.

### Optimistic UI and rollback

Because the UI observes the local database, the user's change appears immediately. That is **optimistic UI**. If a conflict resolves as server-wins, the sync engine writes the server version back. If the server rejects the change permanently (validation error, permission denied), it marks the record as failed and tells the user, who can fix and retry it or discard it (back to the server version). Each entity therefore carries a **sync status** (`synced`, `pending`, `failed`), which also drives small UI hints like a "waiting to sync" icon.

### Background sync and platform limits

- **Android**: `WorkManager` runs deferrable work with constraints (network connected, battery not low) and survives process death and reboot; periodic work has a 15 minute minimum interval.
- **iOS**: `BGTaskScheduler` offers app refresh tasks (short, around 30 seconds) and processing tasks (longer, usually when charging and idle). The system decides when they run based on usage patterns; there is no guaranteed schedule. Silent push notifications can wake the app, also at the system's discretion.

In Flutter, the `workmanager` plugin wraps both: for scheduled work it starts a headless Dart isolate that runs your callback. (The exception is `registerOneOffTask` on iOS. It isn't scheduled at all: it starts at once, normally in the engine that is already running, inside a short background grace period, and ignores the network constraint. For work that can wait, register a processing or periodic task there.) The headless isolate has no widgets and does not share memory with the UI isolate, so the sync engine must be constructible from scratch (open the database, read tokens from secure storage, create the client) in a top-level function annotated with `@pragma('vm:entry-point')`. The most reliable syncs still happen in the foreground: on app start, on resume, when connectivity returns, and right after a local write.

### Retries and backoff

Classify every push failure:

- **Transient** (timeouts, 408, 429, 5xx, connection errors): keep the entry, increase `attempts`, set `nextAttemptAt` with exponential backoff and jitter.
- **Auth** (401 after refresh failed): pause sync until the user signs in again.
- **Permanent** (400 validation, 403, 404 on update): remove the entry, mark the entity failed, surface it. A 409 goes to conflict resolution, and a 404 on delete counts as done.

Process the outbox **in order per entity**: if "create note" fails transiently, "update note" behind it must wait, otherwise the update reaches the server before the create.

## Code examples

### Tables (drift)

```dart
enum SyncStatus { synced, pending, failed }

enum OutboxOp { upsert, delete }

class Notes extends Table {
  TextColumn get id => text()(); // client-generated UUID
  TextColumn get title => text()();
  TextColumn get body => text()();
  IntColumn get version => integer().withDefault(const Constant(0))(); // server version
  DateTimeColumn get updatedAt => dateTime()();
  BoolColumn get isDeleted => boolean().withDefault(const Constant(false))(); // soft delete
  IntColumn get syncStatus => intEnum<SyncStatus>()();

  @override
  Set<Column<Object>> get primaryKey => {id};
}

@DataClassName('OutboxEntry')
class Outbox extends Table {
  IntColumn get id => integer().autoIncrement()(); // also defines processing order
  TextColumn get entityType => text()(); // 'note'
  TextColumn get entityId => text()();
  TextColumn get op => textEnum<OutboxOp>()();
  TextColumn get payload => text()(); // JSON snapshot of the change
  IntColumn get baseVersion => integer()(); // server version the change is based on
  TextColumn get idempotencyKey => text().unique()();
  IntColumn get attempts => integer().withDefault(const Constant(0))();
  DateTimeColumn get nextAttemptAt => dateTime().nullable()();
  DateTimeColumn get createdAt => dateTime()();
}

@DataClassName('SyncCheckpoint')
class SyncCheckpoints extends Table {
  TextColumn get stream => text()(); // e.g. 'notes'
  TextColumn get cursor => text()();

  @override
  Set<Column<Object>> get primaryKey => {stream};
}

@DriftDatabase(tables: [Notes, Outbox, SyncCheckpoints])
class SyncDatabase extends _$SyncDatabase {
  SyncDatabase([QueryExecutor? executor]) : super(executor ?? driftDatabase(name: 'sync'));

  @override
  int get schemaVersion => 1;
}
```

### Repository: local write plus outbox in one transaction

```dart
class NotesRepository {
  NotesRepository(this._db, this._sync, {Uuid? uuid}) : _uuid = uuid ?? const Uuid();

  final SyncDatabase _db;
  final SyncService _sync;
  final Uuid _uuid;

  /// The UI observes this; it updates instantly on local writes and after sync.
  Stream<List<Note>> watchNotes() {
    final query = _db.select(_db.notes)
      ..where((n) => n.isDeleted.equals(false))
      ..orderBy([(n) => OrderingTerm.desc(n.updatedAt)]);
    return query.watch();
  }

  /// [baseVersion] is the version an open editor loaded. Without it, a pull that
  /// lands while the user types would hide the conflict.
  Future<String> saveNote({
    String? id,
    int? baseVersion,
    required String title,
    required String body,
  }) async {
    final noteId = id ?? _uuid.v4();
    final now = DateTime.now().toUtc();

    await _db.transaction(() async {
      final existing = await (_db.select(_db.notes)..where((n) => n.id.equals(noteId)))
          .getSingleOrNull();
      if (existing != null && existing.isDeleted) {
        // Deleted while the editor was open: saving must not resurrect it silently.
        throw StateError('Note $noteId was deleted'); // UI offers "save as new note"
      }

      await _db.into(_db.notes).insertOnConflictUpdate(
            NotesCompanion.insert(
              id: noteId,
              title: title,
              body: body,
              updatedAt: now,
              version: Value(existing?.version ?? 0),
              syncStatus: SyncStatus.pending,
            ),
          );

      await _db.into(_db.outbox).insert(
            OutboxCompanion.insert(
              entityType: 'note',
              entityId: noteId,
              op: OutboxOp.upsert,
              payload: jsonEncode({'id': noteId, 'title': title, 'body': body}),
              baseVersion: baseVersion ?? existing?.version ?? 0,
              idempotencyKey: _uuid.v4(), // fixed now, reused on every retry
              createdAt: now,
            ),
          );
    });

    _sync.requestSync(); // fire and forget; sync is debounced and single-flight
    return noteId;
  }

  Future<void> deleteNote(String id) async {
    final now = DateTime.now().toUtc();
    await _db.transaction(() async {
      final note = await (_db.select(_db.notes)..where((n) => n.id.equals(id))).getSingle();
      await (_db.update(_db.notes)..where((n) => n.id.equals(id))).write(
        NotesCompanion(
          isDeleted: const Value(true),
          updatedAt: Value(now),
          syncStatus: const Value(SyncStatus.pending),
        ),
      );
      await _db.into(_db.outbox).insert(
            OutboxCompanion.insert(
              entityType: 'note',
              entityId: id,
              op: OutboxOp.delete,
              payload: jsonEncode({'id': id}),
              baseVersion: note.version,
              idempotencyKey: _uuid.v4(),
              createdAt: now,
            ),
          );
    });
    _sync.requestSync();
  }
}
```

### Sync service: single-flight push then pull

```dart
/// Result of pushing one operation, decided by the API layer from the HTTP response.
sealed class PushOutcome {
  const PushOutcome();
}

final class PushAccepted extends PushOutcome {
  const PushAccepted(this.serverNote);
  final NoteDto serverNote; // includes the new server version
}

final class PushConflict extends PushOutcome {
  const PushConflict(this.serverNote); // HTTP 409 with the current server record
  final NoteDto serverNote;
}

final class PushRejected extends PushOutcome {
  const PushRejected(this.reason); // permanent: 400, 403, 404 on an update
  final String reason;
}

final class PushRetryLater extends PushOutcome {
  const PushRetryLater(); // transient: timeout, 408, 429, 5xx, no connection
}

final class PushUnauthorized extends PushOutcome {
  const PushUnauthorized();
}

class SyncService {
  SyncService(this._db, this._api, {this.batchSize = 50});

  final SyncDatabase _db;
  final NotesApi _api;
  final int batchSize;
  final _uuid = const Uuid();

  Future<void>? _running;
  bool _rerunRequested = false;
  Timer? _debounce;

  /// Called after local writes, on resume and by a slow timer.
  void requestSync() {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 500), () async {
      try {
        await syncNow();
      } catch (e, s) {
        debugPrint('sync failed: $e\n$s'); // nobody awaits this run
      }
    });
  }

  /// The network is back: drop the backoff, or a ready entry could wait 10 minutes.
  Future<void> retryNow() async {
    await _db.update(_db.outbox).write(const OutboxCompanion(nextAttemptAt: Value(null)));
    requestSync();
  }

  void dispose() => _debounce?.cancel();

  /// Single-flight: concurrent callers share one run; a request during a run
  /// schedules exactly one more run afterwards.
  Future<void> syncNow() {
    final running = _running;
    if (running != null) {
      _rerunRequested = true;
      return running;
    }
    return _running = _runLoop();
  }

  Future<void> _runLoop() async {
    try {
      do {
        _rerunRequested = false;
        final canContinue = await _push();
        if (!canContinue) return; // auth problem: stop until the user signs in
        await _pull();
      } while (_rerunRequested);
    } finally {
      // Same synchronous step as the last check, so no request falls in between.
      _running = null;
    }
  }

  // ---------- push ----------

  /// Sends only the oldest queued operation of each entity, so an update can never
  /// overtake its create, and repeats until nothing is due. An entity that is
  /// backing off holds up its own later entries, not other entities.
  Future<bool> _push() async {
    while (true) {
      final heads = await _dueHeads();
      if (heads.isEmpty) return true;
      for (final entry in heads) {
        if (!await _pushOne(entry)) return false;
      }
    }
  }

  Future<List<OutboxEntry>> _dueHeads() {
    final older = _db.alias(_db.outbox, 'older');
    final query = _db.select(_db.outbox)
      ..where((o) => notExistsQuery(
            _db.select(older)
              ..where((p) => p.entityId.equalsExp(o.entityId) & p.id.isSmallerThan(o.id)),
          ))
      ..where((o) =>
          o.nextAttemptAt.isNull() |
          o.nextAttemptAt.isSmallerOrEqualValue(DateTime.now().toUtc()))
      ..orderBy([(o) => OrderingTerm.asc(o.id)])
      ..limit(batchSize);
    return query.get();
  }

  /// Returns false when the session is no longer valid.
  Future<bool> _pushOne(OutboxEntry entry) async {
    final entityId = entry.entityId;
    final outcome = await _api.push(
      op: entry.op,
      payload: jsonDecode(entry.payload) as Map<String, dynamic>,
      baseVersion: entry.baseVersion,
      idempotencyKey: entry.idempotencyKey,
    );

    // The user may have saved again while the request was out, so every branch
    // looks at what is in the database now.
    switch (outcome) {
      case PushAccepted(:final serverNote):
        await _db.transaction(() async {
          await _deleteEntry(entry.id);
          await _applyServerNote(serverNote, fromPush: true);
        });
      case PushConflict(:final serverNote):
        await _db.transaction(() => _resolveConflict(entityId, serverNote));
      case PushRejected():
        await _db.transaction(() async {
          await _deleteEntry(entry.id);
          await _markFailed(entry); // UI offers "edit and retry" or "discard"
        });
      case PushRetryLater():
        await _scheduleRetry(entry);
      case PushUnauthorized():
        return false;
    }
    return true;
  }

  Future<void> _scheduleRetry(OutboxEntry entry) {
    final attempts = entry.attempts + 1;
    // 2s, 4s, 8s ... capped at 10 minutes. Half of it is random, so that clients
    // do not all come back together after an outage.
    final halfMs = min(600, 1 << min(attempts, 10)) * 500;
    final next = DateTime.now().toUtc().add(
          Duration(milliseconds: halfMs + Random().nextInt(halfMs)),
        );
    return (_db.update(_db.outbox)..where((o) => o.id.equals(entry.id))).write(
      OutboxCompanion(attempts: Value(attempts), nextAttemptAt: Value(next)),
    );
  }

  Future<void> _deleteEntry(int id) =>
      (_db.delete(_db.outbox)..where((o) => o.id.equals(id))).go();

  /// Keeps the user's text and flags it. A rejected delete brings the note back.
  Future<void> _markFailed(OutboxEntry entry) async {
    if (await _hasOutboxEntry(entry.entityId)) return; // a later edit is still queued
    await (_db.update(_db.notes)..where((n) => n.id.equals(entry.entityId))).write(
      NotesCompanion(
        syncStatus: const Value(SyncStatus.failed),
        isDeleted: entry.op == OutboxOp.delete ? const Value(false) : const Value.absent(),
      ),
    );
  }

  Future<void> _enqueue(String noteId, OutboxOp op, Map<String, Object?> payload, int baseVersion) {
    return _db.into(_db.outbox).insert(
          OutboxCompanion.insert(
            entityType: 'note',
            entityId: noteId,
            op: op,
            payload: jsonEncode(payload),
            baseVersion: baseVersion,
            idempotencyKey: _uuid.v4(), // a new operation, so a new key
            createdAt: DateTime.now().toUtc(),
          ),
        );
  }

  // ---------- conflict resolution ----------

  /// Notes are user-owned, so the policy is "latest local edit wins, rebased on
  /// the server's version". A product with shared notes would merge per field here.
  Future<void> _resolveConflict(String noteId, NoteDto server) async {
    // Replace every queued operation for this note with one rebased operation.
    await (_db.delete(_db.outbox)..where((o) => o.entityId.equals(noteId))).go();
    final local = await (_db.select(_db.notes)..where((n) => n.id.equals(noteId)))
        .getSingleOrNull();

    if (server.isDeleted) {
      // Deleted on the server: accept the tombstone and drop the local edit
      // (tell the user; Q9 has the alternatives).
      await _db.into(_db.notes).insertOnConflictUpdate(
            server.toCompanion(syncStatus: SyncStatus.synced),
          );
      return;
    }
    if (local == null) return;

    // Adopt the server version so the re-sent operation is based on it.
    await (_db.update(_db.notes)..where((n) => n.id.equals(noteId)))
        .write(NotesCompanion(version: Value(server.version)));

    if (local.isDeleted) {
      await _enqueue(noteId, OutboxOp.delete, {'id': noteId}, server.version);
    } else {
      await _enqueue(
        noteId,
        OutboxOp.upsert,
        {'id': noteId, 'title': local.title, 'body': local.body},
        server.version,
      );
    }
  }

  // ---------- pull ----------

  Future<void> _pull() async {
    var cursor = await _readCursor('notes');
    while (true) {
      final page = await _api.changesSince(cursor: cursor, limit: batchSize);
      if (page == null) return; // transient failure; try again on the next sync

      await _db.transaction(() async {
        for (final serverNote in page.items) {
          await _applyServerNote(serverNote, fromPush: false);
        }
        // Cursor saved in the same transaction as the data: never skip or double-apply.
        await _db.into(_db.syncCheckpoints).insertOnConflictUpdate(
              SyncCheckpointsCompanion.insert(stream: 'notes', cursor: page.nextCursor),
            );
      });

      cursor = page.nextCursor;
      if (!page.hasMore) return;
    }
  }

  Future<String?> _readCursor(String stream) async {
    final row = await (_db.select(_db.syncCheckpoints)..where((c) => c.stream.equals(stream)))
        .getSingleOrNull();
    return row?.cursor;
  }

  /// Applies a server record without clobbering edits that are still queued.
  Future<void> _applyServerNote(NoteDto server, {required bool fromPush}) async {
    if (await _hasOutboxEntry(server.id)) {
      if (fromPush) {
        // Later local edits are still queued: keep the local content, adopt the
        // new server version and rebase the queued entries on it, so they do not
        // conflict with the change we just pushed ourselves.
        await (_db.update(_db.notes)..where((n) => n.id.equals(server.id)))
            .write(NotesCompanion(version: Value(server.version)));
        await (_db.update(_db.outbox)..where((o) => o.entityId.equals(server.id)))
            .write(OutboxCompanion(baseVersion: Value(server.version)));
      }
      // On pull, skip: the queued push will meet a 409 and resolve the conflict.
      return;
    }

    final local = await (_db.select(_db.notes)..where((n) => n.id.equals(server.id)))
        .getSingleOrNull();
    if (local != null && local.version > server.version) return; // stale page
    if (!fromPush && local?.syncStatus == SyncStatus.failed) {
      return; // keep the rejected text until the user retries or discards it
    }

    await _db.into(_db.notes).insertOnConflictUpdate(
          server.toCompanion(syncStatus: SyncStatus.synced),
        );
  }

  Future<bool> _hasOutboxEntry(String entityId) async {
    final count = countAll();
    final query = _db.selectOnly(_db.outbox)
      ..addColumns([count])
      ..where(_db.outbox.entityId.equals(entityId));
    return (await query.map((row) => row.read(count)).getSingle())! > 0;
  }
}
```

The `NoteDto` used above is a freezed DTO with `id`, `title`, `body`, `version`, `updatedAt` and `isDeleted`, plus a `toCompanion` helper that maps it to `NotesCompanion`. `NotesApi.push` maps HTTP outcomes to `PushOutcome` (2xx accepted, 409 conflict with the server record, 400, 403 and 404 rejected, but 404 on a delete accepted with a tombstone, 401 unauthorized after the refresh token is rejected, everything transient as retry later). `changesSince` returns `null` on transient failure.

### Sync sequence

```mermaid
sequenceDiagram
  participant UI
  participant Repo as Repository
  participant DB as LocalDB
  participant Sync as SyncService
  participant API as Server
  UI->>Repo: save note
  Repo->>DB: transaction writes note pending and outbox entry
  DB-->>UI: watch stream emits the new note
  Repo->>Sync: requestSync
  Sync->>DB: read due outbox entries in order
  Sync->>API: push with idempotency key and base version
  alt accepted
    API-->>Sync: 200 with new server version
    Sync->>DB: delete entry and mark note synced
  else conflict
    API-->>Sync: 409 with current server record
    Sync->>DB: merge and enqueue a new entry
  else transient error
    API-->>Sync: timeout or 503
    Sync->>DB: increase attempts and set next attempt time
  end
  Sync->>API: get changes since cursor
  API-->>Sync: changed records and next cursor
  Sync->>DB: upsert records and save cursor in one transaction
  DB-->>UI: watch stream emits merged data
```

### Triggers: foreground and background

```dart
class SyncTriggers {
  SyncTriggers(this._sync) {
    _sync.requestSync(); // app start
    _lifecycle = AppLifecycleListener(onResume: _sync.requestSync);
    // Connectivity changed to something other than none: a hint to try again.
    _connectivity = Connectivity().onConnectivityChanged.listen((results) {
      if (!results.contains(ConnectivityResult.none)) unawaited(_sync.retryNow());
    });
    // While the app is open, nothing else wakes an entry whose backoff has ended.
    _timer = Timer.periodic(const Duration(minutes: 1), (_) => _sync.requestSync());
  }

  final SyncService _sync;
  late final AppLifecycleListener _lifecycle;
  late final StreamSubscription<List<ConnectivityResult>> _connectivity;
  late final Timer _timer;

  void dispose() {
    _lifecycle.dispose();
    unawaited(_connectivity.cancel());
    _timer.cancel();
  }
}

// Background: the workmanager plugin runs this in a fresh headless isolate.
@pragma('vm:entry-point')
void syncCallbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    // Nothing from the UI isolate exists here: build the graph from scratch.
    final db = SyncDatabase();
    try {
      final api = NotesApi(await createBackgroundDio());
      await SyncService(db, api).syncNow();
      return true; // entries that hit a transient failure wait for the next run
    } catch (_) {
      return false; // WorkManager retries with backoff; iOS does not
    } finally {
      await db.close();
    }
  });
}

Future<void> registerBackgroundSync() async {
  await Workmanager().initialize(syncCallbackDispatcher);
  await Workmanager().registerPeriodicTask(
    'notes-sync',
    'notesSync',
    frequency: const Duration(minutes: 15), // Android minimum; iOS decides on its own
    constraints: Constraints(networkType: NetworkType.connected),
  );
}
```

> [!WARNING]
> Two isolates (UI and background) opening the same SQLite file can both write. SQLite handles locking, but drift streams in the UI isolate will not see the background isolate's writes automatically. Either re-query on resume, or use drift's shared isolate setup so both connect to one database isolate. Also guard against both isolates syncing at the same time, for example with a lease row in the database.

### Testing offline scenarios

- **Unit tests for the sync engine** with an in-memory drift database (`NativeDatabase.memory()`) and a fake API that scripts outcomes: accepted, 409, 503 then 200, 401. Assert on table contents, not on calls.
- **Crash consistency**: write, then simulate a failure between steps (throw inside the transaction) and assert that either both the note and the outbox row exist or neither does.
- **Idempotency**: make the fake API process a push but report a timeout, run sync again, and assert the server saw the same idempotency key twice and created one record.
- **Ordering**: create then update the same note with the first push failing transiently; assert the update is not sent before the create.
- **Conflict matrix**: edit locally and on the server, delete locally while edited on the server, and the reverse.
- **Migrations**: upgrade from the previous schema with pending outbox rows and assert none are lost.
- **Device tests**: airplane mode toggles, network link conditioner on iOS, throttled emulator networks on Android, and killing the app mid-sync, using `integration_test` or Patrol for native toggles.

```dart
test('a timed-out push is retried with the same idempotency key', () async {
  final db = SyncDatabase(NativeDatabase.memory());
  final api = FakeNotesApi()
    ..script = [const PushRetryLater(), PushAccepted(serverNote(id: 'n1', version: 1))];
  final sync = SyncService(db, api);
  final repo = NotesRepository(db, sync);

  await repo.saveNote(id: 'n1', title: 'Pickup notes', body: 'Gate 3');
  await sync.syncNow(); // first attempt: transient failure

  // Make the entry due again instead of waiting for backoff.
  await db.update(db.outbox).write(const OutboxCompanion(nextAttemptAt: Value(null)));
  await sync.syncNow();
  sync.dispose(); // cancel the debounced sync scheduled by saveNote

  expect(api.receivedKeys, hasLength(2));
  expect(api.receivedKeys.toSet(), hasLength(1)); // same key both times
  expect(await db.select(db.outbox).get(), isEmpty);
  final note = await db.select(db.notes).getSingle();
  expect(note.syncStatus, SyncStatus.synced);
  await db.close();
});
```

## Pitfalls and interview traps

> [!TRAP]
> "Offline support means caching GET responses." That only covers reading. Offline-first means writes work offline too, which requires a durable queue (the outbox), idempotent replay, ordering, and conflict handling. A cache without an outbox loses every change made offline when the app is killed.

> [!TRAP]
> Generating the idempotency key at send time. If the key is created when the request is sent, every retry gets a new key and the server cannot deduplicate. The key must be created when the change is made and stored in the outbox row.

> [!TRAP]
> Pulling with `updatedAt > lastSync` using the device clock. Device clocks are wrong, and server timestamps can collide or commit out of order. Use a server-issued cursor or sequence, or at least the server's own timestamps with an overlap window and deduplication.

> [!TRAP]
> Overwriting pending local edits with pulled data. If the pull applies the server version of a note the user edited offline, the edit disappears from the screen and is then pushed on top of a different base. Skip or merge records that have pending outbox entries.

- Forgetting tombstones: hard deletes on the server never reach clients.
- Saving the pull cursor before applying the page: a crash skips data forever. Save both in one transaction.
- Unbounded outbox growth when one entry is permanently failing and blocks everything behind it. Classify permanent errors and move them out of the queue.
- Relying on background tasks for correctness. iOS may not run them for days. Foreground sync is the backbone.
- Using `DateTime.now()` without `.toUtc()` for stored timestamps, producing confusing ordering across time zones.

## Interview questions

### Q1. What does offline-first mean and how is it different from caching?

Offline-first means the local database is the source of truth for the UI and writes succeed locally without the network, with a sync engine reconciling later. Caching only makes reads faster or available offline. The difference is writes: offline-first needs a durable outbox, idempotent replay, ordering guarantees and conflict resolution, so a change made in a tunnel survives the app being killed and is applied on the server exactly once.

### Q2. Explain the outbox pattern.

Each local change writes the entity and an outbox row (operation, payload, base version, idempotency key) in one local transaction, so they are atomic. A sync worker reads the outbox in order, sends each operation, and deletes the row only after the server confirms. It solves the dual-write problem between local storage and a remote server: there is no window where the data is saved but the intent to sync is lost, or the reverse.

### Q3. How do idempotency keys work and why are they needed?

A unique key is generated when the user makes the change and stored with the outbox entry. The server records each processed key with its result. If the client retries because a response was lost, the server recognises the key and returns the original result instead of applying the operation again. Without it, a timeout after the server committed a "create ride" would create a second ride on retry. Client-generated UUIDs for entities make creates naturally idempotent as well.

### Q4. How would you design the pull side of sync?

Ask the server for changes since a checkpoint, page by page. The best checkpoint is a server-issued cursor or monotonically increasing sequence number covering all writes, including tombstones for deletes. Apply each page and save the new cursor in the same local transaction, so a crash never skips or double-applies data. Skip records with pending local changes or merge them. For a first sync or after a long absence, the server may tell the client to do a full resync instead.

### Q5. Compare conflict resolution strategies.

Last-write-wins is simple but silently drops one edit, fine for settings. Server-wins suits server-authoritative data like ride status or prices. Field-level merge keeps non-overlapping edits and only conflicts on fields both sides changed, good for forms and profiles. Manual resolution shows both versions for valuable documents. CRDTs converge automatically and suit collaborative editing, at a complexity cost. Detect conflicts with per-record server versions (base version sent with each change, 409 on mismatch), and choose a strategy per entity type, not one for the whole app.

### Q6. What are version vectors and when would you need them over a single version number?

A single server version detects that someone else changed the record since you read it, which is enough when the server is the single authority. A version vector keeps one counter per replica, so you can tell whether one change happened after another or whether they were concurrent. You need it for peer-to-peer or multi-master sync where there is no single ordering authority, for example devices syncing directly or multiple regional servers accepting writes.

### Q7. How do you implement optimistic UI with rollback in an offline-first app?

The write goes to the local database with status pending, and the UI, which observes the database, shows it immediately. When the push succeeds, the status becomes synced and the server version is stored. If a conflict resolves as server-wins, the sync engine writes the server version back. If the server rejects the change permanently, the engine keeps the user's text, marks the record failed, and the UI offers to retry or discard (discard restores the server version or removes the local-only record). The UI code never handles rollback itself; it just renders what the database says.

### Q8. How do you run sync in the background on iOS and Android from Flutter?

Through a plugin such as `workmanager`, which uses WorkManager on Android (constraints like network connected, survives reboot, 15 minute minimum for periodic work) and BGTaskScheduler on iOS (the system decides when, often rarely, with short time budgets, and needs task identifiers registered in Info.plist). The callback of a scheduled task runs in a headless isolate, so it must rebuild its dependencies from scratch. On iOS a one-off task is different: it runs at once in a short grace period and is not scheduled, so later work needs a processing or periodic task. Because iOS gives no guarantees, background sync is best effort; correctness relies on foreground triggers: app start, resume, connectivity regained and after each local write.

### Q9. What happens if the user edits a record offline that was deleted on the server?

It is a delete-versus-edit conflict, and the product decides the rule. Options: delete wins (discard the edit and tell the user), edit wins (resurrect the record on the server), or ask the user. In a notes app I might let the edit resurrect the note because the user clearly still wants it; in a ride or order context the server's cancellation must win. Either way, tombstones on the server are what let the client detect the deletion at all.

### Q10. How do you guarantee the order of operations?

Process the outbox by insertion order (an autoincrement ID), and if an entry for an entity fails transiently, skip later entries for the same entity in that run so an update never overtakes its create. Independent entities can proceed. Optionally coalesce operations per entity before sending (several updates collapse into one, create then delete cancels out) to reduce traffic, but only entries that have never been sent: one that timed out may already be applied, so its body and key are frozen.

### Q11. How do you test an offline-first sync engine?

With an in-memory database and a scripted fake server, I test each push outcome, idempotent retry after a lost response, ordering with failures, the full conflict matrix, cursor persistence across a simulated crash, and migrations with pending outbox rows. On devices I test airplane mode, slow and lossy networks, and killing the app mid-sync. I also add metrics in production: outbox size, oldest pending entry age and sync failure reasons, because sync bugs are usually found in the field.

> [!SENIOR]
> Offline-first is a product decision before it is an engineering one. I start by classifying entities: which are user-owned and editable offline (notes, drafts, preferences), which are server-authoritative and read-only offline (prices, ride status), and which must never be queued (payments, which need a live confirmation). That classification sets the conflict rule and the UX for each entity, and it keeps the sync engine from becoming a generic system that tries to handle everything and handles nothing well. Then I add observability: outbox depth and age per user, conflict rates and rejection reasons, so we can see sync health on a dashboard rather than from support tickets.

### Q12. Would you use Riverpod's experimental offline persistence for this?

Not as the backbone. It is designed to persist provider state between launches, which is useful for caching small pieces of state. An offline-first app needs queryable local data shared across screens, an outbox with ordering and retries, conflict resolution and migrations, which is a database and a sync engine. I might use provider persistence for small UI state, but the data layer would be drift plus an explicit sync service, with providers simply watching the database.

## Recap

- The local database is the UI's source of truth; screens watch queries.
- Write the entity and an outbox entry in one transaction.
- Push in order with idempotency keys created at write time; per-entity ordering on failure.
- Pull with a server cursor; save data and cursor in one transaction; tombstones for deletes.
- Detect conflicts with server versions; choose LWW, server-wins, field merge, manual or CRDT per entity.
- Optimistic UI is free when the UI observes the database; rollback is a database write.
- Classify failures: transient (backoff), auth (pause), permanent (remove, mark failed).
- Background sync via WorkManager and BGTaskScheduler is best effort; foreground triggers do the real work.
- Test with in-memory databases, scripted fake servers, crash and conflict matrices.
