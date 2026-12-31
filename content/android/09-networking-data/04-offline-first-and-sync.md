---
title: Offline-First & Sync
summary: The database as single source of truth, read and write paths, write strategies, the outbox pattern drained by WorkManager, pull, push and delta sync, conflict resolution from last write wins to versions and CRDTs, the Now in Android approach, and how to test sync.
level: senior
tags: [android, kotlin, offline-first, sync, room, workmanager, outbox, conflict-resolution, crdt, architecture]
checked: 2026-12-23
---

## Overview

A couple share a shopping list. One of them has set the phone's clock a day ahead to collect a bonus in a game, and then adds "milk". The other changes it to "oat milk". After the next sync it says "milk" again, on both phones, all day long.

```kotlin
fun resolve(local: Item, remote: Item) =
    if (local.editedAt >= remote.editedAt) local else remote
```

The rule is "the last edit wins", but `editedAt` comes from the phone that made the edit. A phone whose clock already shows tomorrow always looks like the last editor. Nothing fails and nothing is logged; one person's changes just disappear. What should decide instead of the clock is a question for you and the backend team.

An **offline-first** app performs its core functions without a network connection. Its local database is the **single source of truth**: the UI only ever reads from it, network responses are written into it, and user changes are written to it first and pushed to the server later. The network keeps the local copy up to date, and no screen waits on it.

Google's architecture guidance recommends this shape for the data layer, and Now in Android is the reference sample. It is a common senior interview theme because it combines Room and `Flow`, WorkManager and background limits, API contracts, idempotency, conflict resolution, and UX for "saved but not yet synced".

Expect "The user edits a note on the subway. What happens, step by step, until the server has it?" and "How do you sync 50,000 records without downloading everything every time?". A good answer separates the read path, the write path and synchronisation, and is explicit about the consistency the product needs.

Room and WorkManager mechanics live in section 08, the network-side contracts (idempotency keys, ETags, pagination) in the previous topic, and the full offline notes case study in section 16.

## How it works under the hood

### The single source of truth

```mermaid
flowchart LR
  UI["UI: Compose or Views"] -->|"observes"| VM["ViewModel: StateFlow of UiState"]
  VM -->|"collects Flow"| REPO["Repository"]
  REPO -->|"reads Flow"| DB["Room: source of truth"]
  REPO -->|"writes first"| DB
  REPO -->|"enqueue"| WM["WorkManager: sync and outbox"]
  WM -->|"push pending changes"| API["Server API"]
  WM -->|"pull changes"| API
  WM -->|"write results"| DB
```

The defining property: **nothing in the UI path waits on the network**. A screen opens, collects a `Flow` from Room, and renders whatever is there instantly. If data is stale, a refresh is triggered; when it completes, it writes to Room, and Room's invalidation tracker makes the same `Flow` re-emit. The UI does not know or care whether a value came from the cache or the server.

Compare this with a "network-first with cache" design, where the repository calls the API and falls back to the cache on failure. That design has two sources of truth, two code paths for every screen, and inconsistent results depending on which one answered. Offline-first has one.

### The read path

A repository exposes reads as `Flow` from the local data source, and separately offers a way to refresh:

| Trigger | Example | Notes |
| --- | --- | --- |
| Screen opened | Refresh if older than N minutes | Cheap with ETags or a change token |
| Pull to refresh | User-initiated, forced | Shows a refresh indicator, not a full loading state |
| App start | One expedited sync | Now in Android does this |
| Periodic | WorkManager periodic work | Minimum interval 15 minutes, deferred by Doze and standby buckets |
| Push | FCM data message "something changed" | Best freshness with least polling |
| Connectivity regained | Drain queues, resync | WorkManager's network constraint handles it |

UI state reflects this separation: a screen shows **content plus a refresh status**, not a full-screen spinner when data already exists. Loading is only "no data yet and fetching"; an error while cached data is shown is a non-blocking message.

### The write path: three strategies

Google's offline-first guide names three write strategies:

| Strategy | How it works | Use for | Needs conflict handling |
| --- | --- | --- | --- |
| Online-only | Write to the network; on success, write locally; on failure, tell the user (after a timeout the outcome is unknown: check it, don't report a failure) | Payments, bookings, anything that must be confirmed now | No |
| Queued | Put the write in a queue and send it when online, with backoff | Analytics, logs, non-critical telemetry | Rarely |
| Lazy | Write locally first, then queue the network write | User content that must not be lost: notes, to-dos, drafts, likes | Yes |

An offline-first app does not have to make every write lazy; it is a per-feature decision. A messaging app may write messages lazily (with a "sending" tick) while keeping "delete account" online-only.

### The outbox pattern

A lazy write must survive process death, reboots and days without network. The standard design is a **transactional outbox**: in the same database transaction that changes the local data, insert a row describing the pending server operation. A worker drains the outbox when the network is available.

```mermaid
sequenceDiagram
  participant UI
  participant Repo as Repository
  participant DB as Room
  participant WM as WorkManager
  participant API as Server
  UI->>Repo: saveNote with new text
  Repo->>DB: one transaction: update note, mark pending, insert outbox row
  DB-->>UI: Flow re-emits, note shows as pending
  Repo->>WM: enqueue unique sync work with network constraint
  Note over WM: waits for connectivity, survives process death
  WM->>DB: read oldest outbox row, freeze the body to send
  WM->>API: PUT note with idempotency key and base version
  API-->>WM: 200 with new server version
  WM->>DB: one transaction: delete outbox row, store version, mark synced
  DB-->>UI: Flow re-emits, note shows as synced
```

Design points that separate a working outbox from a buggy one:

- **Same transaction.** If the note is saved but the outbox insert fails (or the process dies between them), the change is never sent. One transaction makes them atomic.
- **Client-generated IDs.** Create records with a UUID on the device. The server accepts it as the primary key, so there is no "temporary ID to server ID" remapping across related rows and queued operations.
- **Idempotency.** Each outbox row carries an idempotency key, so a request that succeeded on the server but whose response was lost is safe to resend. The key belongs to one exact body: a retry repeats the same body, and a newer edit goes out under a new key. A newer body under the old key gets the old stored result back and is silently lost.
- **Ordering.** Operations on the same entity must be sent in order (create before update before delete). Operations on different entities can usually go in parallel, but a single ordered drain is simpler and fast enough for most apps.
- **Coalescing.** Ten edits to the same note while offline can become one `PUT` with the final state; a create followed by a delete can cancel out entirely, but only if the create was never sent. An operation that may already have reached the server must stay in the queue.
- **Poison messages.** An operation the server permanently rejects (400, 422) must not block the queue forever. Move it to a failed state, surface it to the user, and continue with unrelated operations. Operations that depend on it (later messages in the same conversation) must not overtake it.
- **Visibility.** Rows carry a sync status (`SYNCED`, `PENDING`, `FAILED`) so the UI can show a pending indicator and offer retry or discard.
- **Versioned payloads.** An outbox row written by app version N may be sent by version N+1 after an update. Store a payload version or store the operation as "send the current state of entity X" and freeze the body only when it is first sent.

### Synchronisation: pull, push and delta

| Approach | How | Strengths | Weaknesses |
| --- | --- | --- | --- |
| Pull (on demand) | Fetch when a screen needs data, for example `RemoteMediator` | Simple, no server support needed | Data use grows with navigation, poor for long offline periods and relational data |
| Push (server-notified) | Baseline sync at start, then FCM says what changed, app fetches only that | Fresh, minimal data use, handles long offline periods | Needs server-side change tracking and versioning |
| Hybrid | Pull for feeds, push for user-owned data | Each data type gets the right model | Two mechanisms to maintain |

Whatever triggers it, efficient sync is **delta sync**: the client keeps a cursor describing what it has (a change token, a version number per collection, or a server timestamp), and asks "what changed since this?". The server returns upserts and **tombstones** (records of deletions). Without tombstones, a deleted record lingers forever on devices that were offline when it was deleted.

```mermaid
flowchart TD
  A["Read stored change token"] --> B["GET changes since token"]
  B -->|"200 with upserts, tombstones, new token"| C["One transaction: apply upserts, apply deletes, save token"]
  B -->|"410 Gone: token expired"| D["Full resync: fetch snapshot, replace rows without pending changes, save token"]
  B -->|"network error"| E["Result.retry with backoff"]
  C --> F["hasMore?"]
  F -->|"yes"| B
  F -->|"no"| G["Done"]
```

Two rules keep delta sync correct:

1. **Save the new token in the same transaction as the data.** If the token is saved before the data and the process dies, those changes are skipped forever. If data is saved and the token is not, the next sync re-applies them, which is harmless if upserts are idempotent.
2. **Push local changes before pulling, and make the pull skip rows that still have pending local changes** (the user can edit between the two). Otherwise the server's older copy replaces the user's unsent edit.

### Conflict resolution

A conflict happens when two writers change the same data from the same base without seeing each other's change: two devices of one user, or two users of a shared document. The options, from simplest to most powerful:

| Strategy | How | Good for | Risk |
| --- | --- | --- | --- |
| Last write wins (LWW) | Each write carries a timestamp; the server keeps the newest | Settings, simple single-user records | Silently drops the losing edit; device clocks are unreliable |
| Server wins / client wins | Fixed precedence | Server-computed data; drafts | Same silent loss |
| Optimistic concurrency (versions) | Write sends the base version; server rejects with 409 or 412 if it changed | Records where losing an edit is unacceptable | Client must merge or ask the user |
| Field-level merge | Compare base, local and remote per field (three-way merge) | Forms and documents where people edit different fields | Same-field conflicts still need a rule |
| User resolution | Show both versions, let the user choose | High-value content | UX cost |
| CRDTs | Data types designed so concurrent updates merge automatically and deterministically | Collaborative text, counters, sets, multi-device without a central arbiter | Metadata overhead, complexity, tombstone growth |

Google's offline-first guide uses LWW with timestamps, where the server discards writes older than its current state. It is the right default for many apps, with one caveat that interviewers probe: **device clocks are wrong**. They drift, users change them, and two devices can disagree by minutes. Mitigations: use server-assigned timestamps or versions where possible, or a **hybrid logical clock** (physical time combined with a counter that never goes backwards) when ordering must be decided on devices. An HLC guarantees that an edit made after seeing another one orders after it; between truly concurrent edits, a fast clock still wins.

**Optimistic concurrency** is the most practical upgrade. Each record has a version (an integer or an ETag). Updates send it (`If-Match: "v7"` or a `baseVersion` field). If the server's version is still 7, it applies the change and returns version 8. If not, it returns 409 Conflict (or 412 Precondition Failed for `If-Match`) with the current server copy, and the client does a three-way merge using the base it stored, its local copy and the server copy.

**CRDTs** (conflict-free replicated data types) avoid conflicts by construction. Each replica applies operations or merges states, and all replicas converge to the same value regardless of order, as long as they eventually receive the same updates. Common ones:

| CRDT | Represents | Merge rule |
| --- | --- | --- |
| G-Counter | Counter that only grows | Per-replica counts, merge takes the max per replica, value is the sum |
| PN-Counter | Counter with increments and decrements | Two G-Counters, value is P minus N |
| LWW-Register | Single value | Keep the value with the highest (timestamp, replica ID) |
| OR-Set | Set with add and remove | Adds carry unique tags; remove deletes only observed tags, so a concurrent add survives |
| Sequence CRDTs (RGA and others) | Ordered lists, collaborative text | Elements carry unique, ordered IDs |

Libraries such as Automerge and Yjs implement these for documents. On mobile they are worth it for genuinely collaborative or peer-to-peer data; for most CRUD apps, versions plus a field-level merge are simpler and sufficient. The interview value is knowing the trade-off: CRDTs give automatic convergence, not necessarily the result a user intended.

### Deletes

Deletes need care in both directions:

- **Local delete while offline**: mark the row as deleted (soft delete, hidden from queries) and queue the delete. Hard-delete only after the server confirms, or the outbox loses the entity's ID and version. The exception is a note whose create was never sent.
- **Remote delete**: the server keeps tombstones for at least as long as a client may stay offline, and delta sync delivers them. A client that comes back after the tombstones expired gets a 410 and does a full resync.
- **Edit versus delete conflict**: decide the rule explicitly. Many apps let an edit "resurrect" a deleted record; others let the delete win and notify the user.

### WorkManager as the sync engine

WorkManager is the right tool for sync because it persists requests, respects constraints (network, battery, storage), retries with backoff and runs after process death and reboot. The pieces used for sync:

| Need | WorkManager feature |
| --- | --- |
| Only one sync at a time | `enqueueUniqueWork(name, ExistingWorkPolicy.KEEP, request)` |
| Re-run after the current sync to pick up new outbox rows | `APPEND_OR_REPLACE`, or have the worker loop until the outbox is empty |
| Wait for connectivity | `Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED)` |
| Run soon after app start | `setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)` |
| Retry transient failures | `Result.retry()` with `setBackoffCriteria(EXPONENTIAL, ...)` (minimum 10 seconds, maximum 5 hours) |
| Periodic refresh | `PeriodicWorkRequest`, minimum interval 15 minutes |
| Show sync status | `getWorkInfosForUniqueWorkFlow(name)` |
| Server-triggered sync | FCM data message, `onMessageReceived` enqueues the unique work |

Limits to keep in mind: a worker gets about 10 minutes per run before the system stops it, so large syncs must be resumable (page by page, token saved per page); expedited work has a quota; periodic work is deferred heavily for apps in rare standby buckets; and on Android 11 and lower an expedited `CoroutineWorker` must implement `getForegroundInfo()` because it runs as a foreground service there.

### The Now in Android approach

Now in Android (NiA) is a read-heavy app, so it demonstrates the read path and delta sync rather than an outbox:

- Each repository (`OfflineFirstTopicsRepository`, `OfflineFirstNewsRepository`) reads from Room DAOs and maps entities with `asExternalModel()`.
- Repositories implement `Syncable` with `suspend fun syncWith(synchronizer: Synchronizer): Boolean`.
- A `Synchronizer` provides and updates **change list versions** (one version number per data type), stored in DataStore.
- A shared helper, `changeListSync`, does the delta: read the local version, fetch the change list since that version (each entry has an ID, a version and an `isDelete` flag), delete the IDs marked deleted, fetch and upsert the changed ones, then store the new version.
- `SyncWorker`, a Hilt `CoroutineWorker`, calls `sync()` on all repositories in parallel with `async`/`awaitAll` and returns `Result.retry()` if any fails.
- Sync is enqueued at startup as unique, expedited work with `ExistingWorkPolicy.KEEP` and a network constraint; a `SyncManager` exposes `isSyncing` from WorkInfo; FCM messages can request a sync.
- User data (followed topics, bookmarks) is local only, in Proto DataStore, which is why NiA has no write outbox.

```mermaid
flowchart LR
  SW["SyncWorker"] -->|"async"| T["Topics repository"]
  SW -->|"async"| N["News repository"]
  T --> CL["changeListSync"]
  N --> CL
  CL -->|"version since"| NET["Network: change list"]
  CL -->|"deletes and upserts"| DAO["Room DAOs"]
  CL -->|"new version"| DS["DataStore: change list versions"]
```

It is a good answer to "how would you structure sync?" because it is small, testable (repositories are synced through an interface; tests use fake network sources and test DAOs) and shows separation of concerns. Point out its limit too: change-list sync of whole entities is fine for a content app, and a write-heavy app needs the outbox and conflict handling on top.

### UX of offline-first

- **Optimistic UI**: the user's change is visible immediately because it is written to the source of truth, not because the UI faked it.
- **Pending indicators**: per-item sync status ("sending", a clock icon, "not synced") and a global "offline, changes will sync" banner.
- **Failure surfacing**: permanently failed operations appear where the user can retry, edit or discard them; never silently drop user data.
- **Freshness cues**: "updated 3 hours ago" when showing old data offline.
- **Multi-account**: the database belongs to an account. Sign-out clears it (and the outbox, after warning about unsynced changes), or each account gets its own database file.

## Code examples

### Entities with sync metadata

```kotlin
import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey
import java.util.UUID

enum class SyncStatus { SYNCED, PENDING, FAILED }

@Entity(tableName = "notes", indices = [Index("updated_at")])
data class NoteEntity(
    @PrimaryKey val id: String,                       // client-generated UUID, also used by the server
    val title: String,
    val body: String,
    @ColumnInfo(name = "updated_at") val updatedAtMs: Long,      // last edit time, for sorting only
    @ColumnInfo(name = "server_version") val serverVersion: Long?, // null until first sync
    @ColumnInfo(name = "base_title") val baseTitle: String?,     // last synced values for three-way merge
    @ColumnInfo(name = "base_body") val baseBody: String?,
    @ColumnInfo(name = "is_deleted") val isDeleted: Boolean = false, // soft delete until confirmed
    @ColumnInfo(name = "sync_status") val syncStatus: SyncStatus = SyncStatus.SYNCED,
)

enum class OutboxOp { UPSERT, DELETE }

@Entity(tableName = "outbox", indices = [Index("entity_id")])
data class OutboxEntity(
    @PrimaryKey(autoGenerate = true) val seq: Long = 0,  // global order of operations
    @ColumnInfo(name = "entity_id") val entityId: String,
    val op: OutboxOp,
    @ColumnInfo(name = "idempotency_key") val idempotencyKey: String,
    // What the first attempt sent, kept until its outcome is known. Null: never sent.
    @ColumnInfo(name = "sent_title") val sentTitle: String? = null,
    @ColumnInfo(name = "sent_body") val sentBody: String? = null,
    @ColumnInfo(name = "created_at") val createdAtMs: Long,
)

fun newOutboxRow(entityId: String, op: OutboxOp, nowMs: Long) = OutboxEntity(
    entityId = entityId, op = op, idempotencyKey = UUID.randomUUID().toString(), createdAtMs = nowMs,
)
```

A new outbox row says "upsert the current state of note X", not a request body. The worker reads the note when it first sends, so coalesced edits and app updates between queueing and sending are handled naturally. From that moment the row is frozen: a retry sends the same body with the same key until the outcome is known. Room 3 (stable since July 2026) moves these annotations to the `androidx.room3` package and is coroutine-only; the design is identical.

### DAOs for notes and the outbox

```kotlin
import androidx.room.Dao
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

@Dao
interface NoteDao {
    // Read path: the only thing the UI observes.
    @Query("SELECT * FROM notes WHERE is_deleted = 0 ORDER BY updated_at DESC")
    fun observeNotes(): Flow<List<NoteEntity>>

    @Query("SELECT * FROM notes WHERE id = :id")
    suspend fun note(id: String): NoteEntity?

    @Upsert suspend fun upsert(note: NoteEntity)
    @Upsert suspend fun upsertAll(notes: List<NoteEntity>)

    @Query("DELETE FROM notes WHERE id IN (:ids)")
    suspend fun hardDelete(ids: List<String>)

    @Query("SELECT id FROM notes WHERE sync_status != 'SYNCED'")
    suspend fun idsWithLocalChanges(): List<String>
}

@Dao
interface OutboxDao {
    @Query("SELECT * FROM outbox ORDER BY seq LIMIT 1")
    suspend fun oldest(): OutboxEntity?

    @Query("SELECT * FROM outbox WHERE entity_id = :entityId ORDER BY seq")
    suspend fun forEntity(entityId: String): List<OutboxEntity>

    @androidx.room.Insert suspend fun insert(op: OutboxEntity)
    @androidx.room.Update suspend fun update(op: OutboxEntity)

    @Query("DELETE FROM outbox WHERE seq = :seq")
    suspend fun delete(seq: Long)

    @Query("DELETE FROM outbox WHERE entity_id = :entityId")
    suspend fun deleteForEntity(entityId: String)

    @Query("DELETE FROM outbox WHERE entity_id = :entityId AND sent_title IS NULL")
    suspend fun deleteNeverSent(entityId: String)

    @Query("SELECT COUNT(*) FROM outbox")
    fun observePendingCount(): Flow<Int>
}
```

The coalescing rules for pending operations on the same entity are applied in the repository's write functions below: an update while an unsent upsert is pending adds nothing (the worker sends the latest state), a delete of a note that was never sent removes both the note and its pending create, and any other delete replaces unsent upserts with a delete. A row that has been sent at least once is never coalesced away, because the server may have applied it; later operations queue behind it.

### The offline-first repository

```kotlin
import androidx.room.withTransaction
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.util.UUID

fun interface SyncRequester { fun requestSync() }

data class Note(val id: String, val title: String, val body: String, val isSynced: Boolean)

fun NoteEntity.asExternalModel() = Note(id, title, body, isSynced = syncStatus == SyncStatus.SYNCED)

class OfflineFirstNotesRepository(
    private val db: NotesDatabase,                 // RoomDatabase with noteDao() and outboxDao()
    private val syncScheduler: SyncRequester,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val notes = db.noteDao()
    private val outbox = db.outboxDao()

    // Reads never touch the network.
    fun observeNotes(): Flow<List<Note>> = notes.observeNotes().map { list -> list.map { it.asExternalModel() } }

    val pendingChanges: Flow<Int> = outbox.observePendingCount()

    // Lazy write: local first, outbox in the same transaction, then ask for a sync.
    suspend fun save(id: String?, title: String, body: String): String {
        val noteId = id ?: UUID.randomUUID().toString()
        db.withTransaction {
            val existing = notes.note(noteId)
            if (existing?.isDeleted == true) return@withTransaction   // a late autosave must not undo a delete
            val updated = (existing ?: NoteEntity(
                id = noteId, title = title, body = body, updatedAtMs = now(),
                serverVersion = null, baseTitle = null, baseBody = null,
            )).copy(title = title, body = body, syncStatus = SyncStatus.PENDING, updatedAtMs = now())
            notes.upsert(updated)
            // Coalesce only into an upsert that was never sent; a sent one is frozen with its key.
            if (outbox.forEntity(noteId).none { it.op == OutboxOp.UPSERT && it.sentTitle == null }) {
                outbox.insert(newOutboxRow(noteId, OutboxOp.UPSERT, now()))
            }
        }
        syncScheduler.requestSync()     // unique work, network constraint: safe to call often
        return noteId
    }

    // Soft delete plus coalescing, in one transaction.
    suspend fun delete(id: String) {
        db.withTransaction {
            val existing = notes.note(id) ?: return@withTransaction
            if (existing.isDeleted) return@withTransaction
            outbox.deleteNeverSent(id)                 // unsent upserts are superseded
            if (existing.serverVersion == null && outbox.forEntity(id).isEmpty()) {
                notes.hardDelete(listOf(id))           // no create was ever sent: nothing to undo
            } else {
                notes.upsert(existing.copy(isDeleted = true, syncStatus = SyncStatus.PENDING, updatedAtMs = now()))
                outbox.insert(newOutboxRow(id, OutboxOp.DELETE, now()))   // behind any upsert already sent
            }
        }
        syncScheduler.requestSync()
    }
}
```

`requestSync()` is called after the transaction commits. If the process dies in between, nothing is lost: the outbox row exists and the next app start (or periodic sync) drains it.

### The sync worker: push the outbox, then pull deltas

```kotlin
import android.content.Context
import androidx.room.withTransaction
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import retrofit2.HttpException
import java.io.IOException

// Network contract for this example. Offline and timeouts throw IOException;
// any status not modelled below (401, 429, 5xx) throws HttpException.
interface NotesApi {
    /** PUT /notes/{id} with If-Match: baseVersion (null for create). */
    suspend fun upsert(id: String, title: String, body: String, baseVersion: Long?, idempotencyKey: String): UpsertResult
    /** An already deleted note counts as Ok. */
    suspend fun delete(id: String, baseVersion: Long, idempotencyKey: String): DeleteResult
    suspend fun changesSince(token: String?): ChangesResult
}

sealed interface UpsertResult {
    data class Ok(val serverVersion: Long) : UpsertResult
    data class Conflict(val server: RemoteNote) : UpsertResult      // 409 or 412 with the server copy
    data object Gone : UpsertResult                                 // 410: the base version was deleted
    data class Rejected(val reason: String) : UpsertResult          // 400, 403 or 422: permanent
}
sealed interface DeleteResult {
    data object Ok : DeleteResult
    data class Conflict(val server: RemoteNote) : DeleteResult      // edited since our base version
    data class Rejected(val reason: String) : DeleteResult
}
data class RemoteNote(val id: String, val title: String, val body: String, val version: Long, val updatedAtMs: Long)
sealed interface ChangesResult {
    data class Page(val upserts: List<RemoteNote>, val deletedIds: List<String>, val nextToken: String, val hasMore: Boolean) : ChangesResult
    data object TokenExpired : ChangesResult                         // 410 Gone
}

class NotesSyncWorker(
    context: Context,
    params: WorkerParameters,
    private val db: NotesDatabase,          // provided by a WorkerFactory or Hilt's @HiltWorker
    private val api: NotesApi,
    private val tokenStore: SyncTokenStore,
) : CoroutineWorker(context, params) {

    private val notes = db.noteDao()
    private val outbox = db.outboxDao()

    override suspend fun doWork(): Result = try {
        // The periodic and one-time jobs have different unique names, so they can overlap: take turns.
        syncLock.withLock {
            pushOutbox()       // push first, so most conflicts are settled before the pull
            pullChanges()
        }
        Result.success()
    } catch (e: CancellationException) {
        throw e                // stopped by the system: WorkManager reschedules
    } catch (e: IOException) {
        retryOrGiveUp()
    } catch (e: HttpException) {
        if (e.code() >= 500 || e.code() == 408 || e.code() == 429) retryOrGiveUp() else Result.failure()
    }

    // Giving up loses nothing: the rows stay in the outbox for the next trigger.
    private fun retryOrGiveUp() = if (runAttemptCount < MAX_ATTEMPTS) Result.retry() else Result.failure()

    private suspend fun pushOutbox() {
        while (true) {
            val op = claimOldest() ?: return      // one at a time, in order
            when (op.op) {
                OutboxOp.UPSERT -> pushUpsert(op)
                OutboxOp.DELETE -> pushDelete(op)
            }
        }
    }

    // Record what is about to be sent before sending it, so a retry repeats exactly the same request.
    private suspend fun claimOldest(): OutboxEntity? = db.withTransaction {
        val op = outbox.oldest()
        if (op == null || op.op == OutboxOp.DELETE || op.sentTitle != null) return@withTransaction op
        val note = notes.note(op.entityId) ?: return@withTransaction op
        op.copy(sentTitle = note.title, sentBody = note.body).also { outbox.update(it) }
    }

    private suspend fun pushUpsert(op: OutboxEntity) {
        val id = op.entityId
        val title = op.sentTitle ?: return outbox.delete(op.seq)    // the note no longer exists
        val body = op.sentBody.orEmpty()
        val result = api.upsert(id, title, body, notes.note(id)?.serverVersion, op.idempotencyKey)

        db.withTransaction {
            // Read again: the user may have edited or deleted the note while the request was in flight.
            val current = notes.note(id) ?: return@withTransaction outbox.delete(op.seq)
            when (result) {
                is UpsertResult.Ok -> {
                    outbox.delete(op.seq)
                    // A newer edit has its own row, which the next loop sends on top of this version.
                    val done = outbox.forEntity(id).isEmpty()
                    notes.upsert(
                        current.copy(
                            serverVersion = result.serverVersion,
                            baseTitle = title, baseBody = body,      // what the server now has
                            syncStatus = if (done) SyncStatus.SYNCED else SyncStatus.PENDING,
                        )
                    )
                }
                is UpsertResult.Conflict -> {
                    if (current.isDeleted) {
                        outbox.delete(op.seq)      // the queued delete meets the same conflict and decides
                    } else {
                        replaceQueued(resolveConflict(current, result.server))
                    }
                }
                UpsertResult.Gone -> {
                    // Policy: an unsent edit survives a remote delete, so create the note again.
                    if (current.isDeleted) {
                        outbox.delete(op.seq)
                    } else {
                        replaceQueued(
                            current.copy(
                                serverVersion = null, baseTitle = null, baseBody = null,
                                syncStatus = SyncStatus.PENDING,
                            )
                        )
                    }
                }
                is UpsertResult.Rejected -> {
                    outbox.delete(op.seq)          // poison message: do not block the queue
                    if (outbox.forEntity(id).isEmpty()) notes.upsert(current.copy(syncStatus = SyncStatus.FAILED))
                }
            }
        }
    }

    // The merged note replaces everything queued for it. New content, so a new idempotency key.
    private suspend fun replaceQueued(note: NoteEntity) {
        notes.upsert(note)
        outbox.deleteForEntity(note.id)
        if (note.syncStatus == SyncStatus.PENDING) {
            outbox.insert(newOutboxRow(note.id, OutboxOp.UPSERT, System.currentTimeMillis()))
        }
    }

    private suspend fun pushDelete(op: OutboxEntity) {
        val note = notes.note(op.entityId)
        val version = note?.serverVersion
        // No version: its create was rejected, so the server has nothing to delete.
        val result = if (version == null) DeleteResult.Ok else api.delete(note.id, version, op.idempotencyKey)
        db.withTransaction {
            outbox.delete(op.seq)
            when (result) {
                DeleteResult.Ok -> notes.hardDelete(listOf(op.entityId))
                // Policy: someone else's edit that we had not seen survives our delete.
                is DeleteResult.Conflict -> notes.upsert(result.server.toEntity())
                is DeleteResult.Rejected ->
                    note?.let { notes.upsert(it.copy(isDeleted = false, syncStatus = SyncStatus.FAILED)) }
            }
        }
    }

    private suspend fun pullChanges() {
        var token = tokenStore.read()
        while (true) {
            when (val page = api.changesSince(token)) {
                ChangesResult.TokenExpired -> { fullResync(); return }
                is ChangesResult.Page -> {
                    db.withTransaction {
                        val dirty = notes.idsWithLocalChanges().toSet()
                        // Never touch rows with unsent local changes. Their next push carries the old
                        // base version, so the server answers Conflict or Gone and nothing is missed.
                        notes.upsertAll(page.upserts.filter { it.id !in dirty }.map { it.toEntity() })
                        notes.hardDelete(page.deletedIds.filter { it !in dirty })
                        tokenStore.write(page.nextToken)       // same transaction scope as the data
                    }
                    token = page.nextToken
                    if (!page.hasMore) return
                }
            }
        }
    }

    private suspend fun fullResync() {
        /* fetch snapshot pages, replace SYNCED rows, delete SYNCED rows missing from it, store new token */
    }

    companion object {
        const val MAX_ATTEMPTS = 8
        private val syncLock = Mutex()
    }
}

fun RemoteNote.toEntity() = NoteEntity(
    id = id, title = title, body = body, updatedAtMs = updatedAtMs,
    serverVersion = version, baseTitle = title, baseBody = body, syncStatus = SyncStatus.SYNCED,
)

interface SyncTokenStore { suspend fun read(): String?; suspend fun write(token: String) }
```

Two details carry most of the correctness. Every result is applied to a fresh read of the note, never to the copy read before the request, so an edit made in the meantime is not overwritten. And the delete policy is explicit in both directions: a delete never silently discards an edit its author had not seen.

For `tokenStore.write` to be truly atomic with the data, the token must live in the same Room database (a one-row `sync_state` table). Keeping it in DataStore, as NiA does with change list versions, is acceptable when re-applying a page is idempotent, which upserts and deletes by ID are.

### Three-way merge on conflict

```kotlin
// base = last synced state, local = our pending state, server = current server state.
fun resolveConflict(local: NoteEntity, server: RemoteNote): NoteEntity {
    val baseTitle = local.baseTitle
    val baseBody = local.baseBody

    fun mergeField(base: String?, mine: String, theirs: String): String? = when {
        mine == theirs -> mine                 // both made the same change
        base == mine -> theirs                 // only the server changed it
        base == theirs -> mine                 // only we changed it
        else -> null                           // both changed it differently: true conflict
    }

    val title = mergeField(baseTitle, local.title, server.title)
    val body = mergeField(baseBody, local.body, server.body)

    return if (title != null && body != null) {
        val changedFromServer = title != server.title || body != server.body
        local.copy(
            title = title,
            body = body,
            serverVersion = server.version,               // rebase onto the server version
            baseTitle = server.title, baseBody = server.body,
            syncStatus = if (changedFromServer) SyncStatus.PENDING else SyncStatus.SYNCED,
        )
    } else {
        // Same field edited on both sides. Product decision: keep both versions visible.
        local.copy(
            title = title ?: local.title,
            body = buildString {
                append(body ?: local.body)
                if (title == null) append("\n\n--- Title on the other device: ${server.title} ---")
                if (body == null) append("\n\n--- Conflicting copy from another device ---\n${server.body}")
            },
            serverVersion = server.version,
            baseTitle = server.title, baseBody = server.body,
            syncStatus = SyncStatus.PENDING,
        )
    }
}
```

If the merged result differs from the server, it stays `PENDING` and gets a new outbox row, so the loop sends it with the new base version and a new key. If it equals the server copy, the conflict resolved itself.

### Scheduling sync and exposing status

```kotlin
import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.util.concurrent.TimeUnit

class SyncScheduler(context: Context) : SyncRequester {
    private val workManager = WorkManager.getInstance(context)

    private val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()

    /** Called after every local write and on app start. Each call appends a run, so debounce autosave. */
    override fun requestSync() {
        val request = OneTimeWorkRequestBuilder<NotesSyncWorker>()
            .setConstraints(constraints)
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        // APPEND_OR_REPLACE: if a sync is running, queue one more after it so writes made
        // during the run are pushed. KEEP would drop this request while one is running.
        workManager.enqueueUniqueWork(SYNC_NOW, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }

    /** Safety net: catches anything missed, for example if a push message never arrived. */
    fun schedulePeriodicSync() {
        val request = PeriodicWorkRequestBuilder<NotesSyncWorker>(6, TimeUnit.HOURS)
            .setConstraints(constraints)
            .build()
        workManager.enqueueUniquePeriodicWork(SYNC_PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    val isSyncing: Flow<Boolean> = workManager.getWorkInfosForUniqueWorkFlow(SYNC_NOW)
        .map { infos -> infos.any { it.state == WorkInfo.State.RUNNING } }

    companion object {
        const val SYNC_NOW = "notes-sync"
        const val SYNC_PERIODIC = "notes-sync-periodic"
    }
}
```

The expedited request runs as a foreground service on Android 11 and lower, so `NotesSyncWorker` must override `getForegroundInfo()` for those versions. An alternative to `APPEND_OR_REPLACE` is `KEEP` plus a worker that loops until the outbox is empty, which is what `pushOutbox` already does; the append covers writes that arrive after the push loop finished but before the worker returned.

### A CRDT example: a counter that merges across devices

```kotlin
// G-Counter per replica, combined into a PN-Counter: supports offline +1 and -1 on many devices.
data class PNCounter(
    val increments: Map<String, Long> = emptyMap(),   // replicaId -> total increments by that replica
    val decrements: Map<String, Long> = emptyMap(),
) {
    val value: Long get() = increments.values.sum() - decrements.values.sum()

    fun increment(replicaId: String) =
        copy(increments = increments + (replicaId to (increments[replicaId] ?: 0) + 1))

    fun decrement(replicaId: String) =
        copy(decrements = decrements + (replicaId to (decrements[replicaId] ?: 0) + 1))

    // Commutative, associative and idempotent: merge order and duplicates do not matter.
    fun merge(other: PNCounter) = PNCounter(
        increments = (increments.keys + other.increments.keys).associateWith {
            maxOf(increments[it] ?: 0, other.increments[it] ?: 0)
        },
        decrements = (decrements.keys + other.decrements.keys).associateWith {
            maxOf(decrements[it] ?: 0, other.decrements[it] ?: 0)
        },
    )
}
```

Because `merge` takes the maximum per replica, receiving the same state twice changes nothing (idempotent), and two devices that each added one like offline end with a total of two after merging, in any order. A naive "send my count" with last write wins would end at one.

### Testing sync

```kotlin
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.work.ListenableWorker
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.TestListenableWorkerBuilder
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

// Fake network: deterministic, scriptable, records what was sent.
class FakeNotesApi : NotesApi {
    private val outcomes = mutableMapOf<String, UpsertResult.Ok>()   // idempotency key to stored result
    val serverNotes = mutableMapOf<String, RemoteNote>()
    var failNextUpsertWithTimeoutAfterApplying = false

    override suspend fun upsert(
        id: String, title: String, body: String, baseVersion: Long?, idempotencyKey: String,
    ): UpsertResult {
        // Idempotency first: a replay of an applied request returns the stored outcome.
        outcomes[idempotencyKey]?.let { return it }
        val current = serverNotes[id]
        if (current != null && current.version != baseVersion) return UpsertResult.Conflict(current)
        if (current == null && baseVersion != null) return UpsertResult.Gone
        val saved = RemoteNote(id, title, body, version = (current?.version ?: 0) + 1, updatedAtMs = 0)
        serverNotes[id] = saved
        val outcome = UpsertResult.Ok(saved.version).also { outcomes[idempotencyKey] = it }
        if (failNextUpsertWithTimeoutAfterApplying) {
            failNextUpsertWithTimeoutAfterApplying = false
            throw java.net.SocketTimeoutException("response lost")   // the ambiguous case
        }
        return outcome
    }
    override suspend fun delete(id: String, baseVersion: Long, idempotencyKey: String) = DeleteResult.Ok
    override suspend fun changesSince(token: String?) =
        ChangesResult.Page(emptyList(), emptyList(), nextToken = "t1", hasMore = false)
}

@RunWith(RobolectricTestRunner::class)
class NotesSyncTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val db = Room.inMemoryDatabaseBuilder(context, NotesDatabase::class.java).build()
    private val api = FakeNotesApi()
    private val tokens = InMemoryTokenStore()
    private val repo = OfflineFirstNotesRepository(db, syncScheduler = { })

    private fun worker() = TestListenableWorkerBuilder<NotesSyncWorker>(context)
        .setWorkerFactory(object : WorkerFactory() {
            override fun createWorker(c: Context, name: String, p: WorkerParameters): ListenableWorker =
                NotesSyncWorker(c, p, db, api, tokens)
        })
        .build()

    @Test
    fun `lost response is retried with the same idempotency key and creates one note`() = runTest {
        val id = repo.save(id = null, title = "Groceries", body = "Milk")
        api.failNextUpsertWithTimeoutAfterApplying = true

        assertEquals(ListenableWorker.Result.retry(), worker().doWork())   // timeout: retry
        assertEquals(ListenableWorker.Result.success(), worker().doWork()) // same key, deduplicated

        assertEquals(1, api.serverNotes.size)
        assertEquals(0, repo.pendingChanges.first())
        assertEquals(true, repo.observeNotes().first().single { it.id == id }.isSynced)
    }
}
```

`InMemoryTokenStore` is a trivial test double. The same structure tests conflicts (seed `serverNotes` with a newer version), offline queues (several saves, one worker run), tombstones (a `Page` with `deletedIds`), and token expiry (return `TokenExpired`). Also edit and delete the note between the lost response and the retry: both must end with the newest state on the server.

## Pitfalls and interview traps

> [!TRAP]
> **"Offline-first means caching API responses."** A cache is a fallback; offline-first makes the database the only thing the UI reads. Network responses are written into it and user writes go to it first. If a screen calls the API and only falls back to the cache on error, it is network-first with a cache, with two sources of truth.

> [!TRAP]
> **"Save the note, then enqueue the upload."** Two separate steps lose data if the process dies between them, and a plain WorkManager request with the note in its input data duplicates state (and input data is limited to 10 KB). Write the change and an outbox row in one database transaction, and let the worker read the current state when it sends.

> [!TRAP]
> **"Last write wins by device timestamp is safe."** Device clocks drift and can be changed by the user, so a device set a day ahead wins every conflict for a day. Use server-assigned versions or timestamps (a hybrid logical clock keeps causal order but not fairness between concurrent edits), and remember that LWW silently discards the losing edit.

> [!TRAP]
> **"Pull then push."** Pulling first can overwrite a local edit that has not been sent yet with the server's older copy. Push pending changes first, and still skip rows with pending changes during the pull: the user may edit between the two, and the next push resolves them.

> [!TRAP]
> **"Delete the row when the user deletes it."** A hard delete loses the ID and version the outbox needs, and a remote delete without tombstones never reaches devices that were offline. Soft-delete locally until the server confirms, and have the server keep tombstones for longer than any client stays offline.

> [!TRAP]
> **"`ExistingWorkPolicy.KEEP` is always right for sync."** If a sync is already running when the user makes another change, `KEEP` drops the new request; the change waits for the next trigger. Either loop in the worker until the outbox is empty, or use `APPEND_OR_REPLACE` so another run follows.

> [!TRAP]
> **"CRDTs solve conflicts, so use them everywhere."** They guarantee convergence, not the outcome the user meant, and they carry metadata and tombstone growth. For most CRUD data, versions with a field-level merge are simpler and give better results.

> [!WARNING]
> **A poison operation blocks the queue.** If the server permanently rejects the oldest outbox row (validation error) and the worker retries it forever, nothing after it ever syncs. Classify failures: retry transient ones, mark permanent ones as failed and move on, and show them to the user.

> [!WARNING]
> **Saving the sync token before the data.** If the process dies after the token is saved and before the page is written, those changes are skipped permanently. Save the token in the same transaction as the data, or after it, and make page application idempotent.

> [!WARNING]
> **Sign-out with a shared database.** If the database and outbox are not cleared or separated per account, the next user sees the previous user's notes, or worse, the outbox pushes them to the new account. Clear on sign-out (after warning about unsynced changes) or use one database per account.

## Interview questions

### Q1. What does offline-first mean, and how is it different from caching?

Offline-first means the app's core features work without a network, because the **local database is the single source of truth**. The UI reads only from the database through `Flow`; network responses are written into the database; user changes are written to the database first and synchronised later.

Caching is a fallback inside a network-first design: the screen asks the server and uses stored data when the request fails. That gives two sources of truth, two code paths per screen, and inconsistencies when they disagree. In offline-first there is one read path, the network only updates the store, and every screen observing a record sees the same value at the same time.

The minimum bar, as Google's guide puts it, is reading without a network. Writing offline is a separate, per-feature decision.

### Q2. Walk me through the read path of an offline-first screen.

The ViewModel collects a `Flow<List<Entity>>` from a DAO through the repository, maps it to domain and UI models, and exposes a `StateFlow<UiState>` with `stateIn(viewModelScope, WhileSubscribed(5_000), initial)`. The UI renders immediately from whatever is in the database.

Separately, the repository decides whether to refresh: on screen open if the data is older than a threshold, on pull to refresh, on app start, on a push message, or periodically. A refresh fetches from the network (ideally a delta or conditional request), writes to Room in a transaction, and Room's invalidation tracker makes the observing query re-emit. The UI state carries content and a refresh status separately, so existing data stays on screen while refreshing, and a refresh error is a non-blocking message rather than an error screen.

### Q3. What write strategies are there, and how do you choose?

Three. **Online-only**: write to the server, then to the database on success, and show an error otherwise; for operations that must be confirmed now, such as payments or bookings. **Queued**: put the write in a persistent queue and send it later with backoff; for analytics and logs. **Lazy**: write locally first, then queue the server write; for user content that must never be lost, such as notes, messages or to-dos.

The choice is per feature and depends on two questions: does the user need confirmation from the server before continuing, and can a conflict happen? Lazy writes give the best UX and require conflict handling and a pending-state UI. An app can mix them: messages lazy, account deletion online-only.

### Q4. Explain the outbox pattern and why it must be transactional.

An outbox is a table of pending server operations. When the user changes data, the same database transaction that updates the local row also inserts an outbox row ("upsert note X", with an idempotency key). A worker drains the outbox when online: sends each operation, and on success deletes the row and marks the entity synced, again in one transaction.

It must be transactional because the two writes are one logical event. If the local change commits and the outbox insert does not (crash, process death), the change exists locally but is never sent, and nothing will ever notice. With one transaction, either both exist or neither does. The same reasoning applies on completion: marking synced and deleting the outbox row together prevents a resend or a lost "pending" flag.

Storing "send the current state of X" rather than a request body makes coalescing natural and survives app updates between queueing and sending. Once a send is attempted, the body is frozen with its key until the outcome is known, and newer edits queue behind it.

### Q5. Why use client-generated IDs in an offline-first app?

Because an entity created offline needs an ID immediately: other rows reference it, the UI navigates to it, and outbox operations target it. If the server assigns IDs, the client has to invent a temporary ID and later rewrite it everywhere (foreign keys, pending operations, navigation state, deep links), which is error-prone.

With UUIDs generated on the device (version 4 random, or version 7 time-ordered for better index locality), the server accepts the client's ID as the primary key. Creates become idempotent too: a retried "create note X" is recognisably the same note. The server must validate that the ID is well formed and not already owned by another user.

### Q6. How does WorkManager fit into sync, and which settings matter?

WorkManager is the sync engine because it persists work across process death and reboots, waits for constraints, and retries with backoff. I enqueue sync as **unique work** so only one runs at a time, with a `NetworkType.CONNECTED` constraint. After a local write, `APPEND_OR_REPLACE` (or `KEEP` with a worker that loops until the outbox is empty) ensures new changes are not dropped while a sync runs. At app start I use an expedited request with `RUN_AS_NON_EXPEDITED_WORK_REQUEST` as the out-of-quota policy. A periodic request (minimum 15 minutes, in practice hours) is a safety net. FCM data messages enqueue the same unique work for server-driven freshness.

The worker returns `Result.retry()` for transient failures with exponential backoff (minimum 10 seconds), `Result.success()` otherwise, and must be resumable because a run is limited to about 10 minutes. `getWorkInfosForUniqueWorkFlow` gives the UI an `isSyncing` state. On Android 11 and lower, expedited work runs as a foreground service, so the worker implements `getForegroundInfo()`.

### Q7. What is delta sync, and what are tombstones for?

Delta sync downloads only what changed since the client's last sync. The client stores a cursor (a change token, a version per collection, or a server timestamp), sends it, and receives upserts, deletions and a new cursor, page by page until `hasMore` is false.

Tombstones are records of deletions. Without them, the server can only say "here are the records that exist and changed"; a record deleted while a device was offline never appears in a delta, so that device keeps it forever. The server keeps tombstones for a retention window longer than typical offline periods; a client whose token is older than that window gets a 410 Gone and does a full resync.

Correctness details: apply the page and store the new token atomically (or token after data, with idempotent application), push local changes before pulling, and skip or merge rows that have pending local edits.

### Q8. How does Now in Android implement sync?

NiA's repositories are offline-first: they read from Room DAOs and map entities to external models. Each implements `Syncable`, whose `syncWith(synchronizer)` uses a shared `changeListSync` helper. The `Synchronizer` stores a **change list version** per data type in DataStore. `changeListSync` reads the current version, asks the network for the change list since it (entries with an ID, a version and an `isDelete` flag), deletes the IDs flagged as deleted, fetches and upserts the changed IDs, and saves the new version.

A Hilt `CoroutineWorker`, `SyncWorker`, runs all repositories' syncs in parallel with `async`/`awaitAll` and returns `Result.retry()` if any fail. Sync is enqueued at startup as unique expedited work with `KEEP` and a network constraint, and a `SyncManager` exposes `isSyncing` from WorkInfo. It is a read-heavy app with local-only user data, so it has no outbox: a write-heavy app adds the outbox and conflict handling on top of this structure.

### Q9. Two devices edit the same note offline. How do you resolve the conflict?

First I ask what the product needs, because there is no universal answer. Then I pick from a ladder:

1. **Last write wins** with server-assigned order: simplest, acceptable for settings or low-value data, but it silently drops an edit.
2. **Optimistic concurrency**: each write carries the base version; the server rejects stale writes with 409 and returns its copy.
3. **Three-way merge** on the client using the stored base, local and server copies: fields changed on only one side merge automatically.
4. **Same-field conflicts** get a product rule: keep both (a "conflicting copy" like many sync tools do), ask the user, or prefer one side.
5. **CRDTs** for truly collaborative content such as shared text, where concurrent edits must interleave.

For a notes app I would choose versions plus a field-level three-way merge, and for a same-field text conflict keep both versions visible rather than discard either. I would also log conflict rates, because a high rate means the sync granularity is too coarse (whole note instead of fields or paragraphs).

> [!SENIOR]
> The senior points: conflicts are a product decision before they are a technical one, the base version must be stored at sync time for a three-way merge to be possible, device clocks cannot be trusted for ordering, and conflict frequency is a metric that tells you whether the data model's granularity is right.

### Q10. What is a CRDT? Give an example and say when you would use one.

A conflict-free replicated data type is a data structure whose replicas can be updated independently and merged in any order, any number of times, always converging to the same state. Merge is commutative, associative and idempotent.

Example: a like counter as a PN-Counter. Each device keeps its own increment and decrement totals per replica ID; merging takes the maximum per replica; the value is the sum of increments minus the sum of decrements. Two devices that each liked something offline converge to +2, whereas "send my count" with last write wins would give +1. Others: LWW-Register for single values, OR-Set for sets where a concurrent add beats a remove, sequence CRDTs for collaborative text (as in Automerge and Yjs).

I would use them for collaborative editing, counters and sets edited on many devices, or peer-to-peer sync without a central arbiter. I would not use them for ordinary CRUD records: they add metadata, tombstones that grow over time, and they converge to a deterministic result that may still not be what the user intended.

### Q11. How do you handle deletes in an offline-first app?

Locally, a delete is a **soft delete**: set `is_deleted`, hide it from queries, queue a delete operation. Hard-delete only after the server confirms, because the outbox needs the ID and version, and the UI may offer undo. If its create was never sent, delete it outright and drop the pending create: there is nothing to undo. If a create was attempted and its result is unknown, the server may have it, so the delete is queued behind it.

Remotely, deletes arrive as **tombstones** in delta sync and are applied by ID, skipping rows with pending local edits. The edit-versus-delete conflict needs an explicit rule: either the edit resurrects the record (the server returns 409 to the delete with the newer copy) or the delete wins and the user is told. Tombstone retention defines how long a device can be offline before needing a full resync.

### Q12. How do you show sync state in the UI?

Per item, from the entity's sync status column: a subtle "sending" or clock indicator for `PENDING`, an error badge with retry or discard for `FAILED`, nothing for `SYNCED`. Globally, a pending-count `Flow` from the outbox and `isSyncing` from WorkManager drive a small banner such as "3 changes will sync when you're online". When showing old data offline, a freshness label ("updated 2 hours ago") sets expectations.

What I avoid: blocking spinners for data that exists, and silent failure. A permanently rejected change must be visible somewhere the user will find it, because from their point of view it is saved.

### Q13. What happens to unsynced changes when the user signs out?

They belong to the account that made them, so they must never be pushed under another account. On sign-out I check the outbox: if it is not empty, I try a final sync, and if that is impossible, warn the user that unsynced changes will be lost (or offer to wait). Then I cancel sync work for that account, clear the database, the outbox, sync tokens, the HTTP cache and any in-memory caches, and clear the auth plugin's cached tokens.

A cleaner design for multi-account apps is one database file per account (name derived from the account ID). Switching accounts switches the database, and nothing leaks across, at the cost of managing several databases and their migrations.

### Q14. How do you test an offline-first sync implementation?

In layers:

- **Unit tests with fakes**: a fake network data source that is scriptable (fail the next call, return a conflict, lose a response after applying it) and an in-memory Room database (Robolectric or an instrumented test). Test the repository's write path (local row plus outbox row in one transaction), the merge function (pure, so table-driven or property-based tests), and coalescing rules.
- **Worker tests** with `TestListenableWorkerBuilder` and a custom `WorkerFactory`, asserting `Result.success`, `Result.retry` and the database state afterwards. `WorkManagerTestInitHelper` tests scheduling, constraints and unique-work policies.
- **Scenario tests**: offline queue of several writes, conflict on the second device, tombstone delivery, token expiry with full resync, permanent rejection not blocking the queue, and the ambiguous timeout case to prove idempotency.
- **Process death**: kill the app between the local write and the sync (or mid-sync) and check nothing is lost or duplicated; on a device, use airplane mode and `adb shell am kill`.
- **Determinism**: inject clocks and dispatchers, avoid real time, and use `runTest`.

> [!SENIOR]
> I would also add production telemetry as part of testing: outbox age (oldest pending operation), conflict rate, permanent failure rate and full-resync rate. Sync bugs often appear only with real users' offline patterns, and these four numbers find them.

### Q15. A user says their note "came back" after they deleted it. What could cause that?

Several things, and I would check them in this order:

1. The pull applied a remote upsert for a row that had a pending local delete, because the pull did not skip rows with pending changes, or pulled before pushing.
2. The local delete was a hard delete, so the outbox had nothing to send, and the next full or delta sync re-downloaded the note from the server. The subtle version: the delete cancelled a pending create whose response had been lost, although the server had applied it.
3. Edit-versus-delete conflict policy: another device edited the note after the delete, and the server resolved it as "edit resurrects".
4. Tombstones expired on the server before this device synced, and a full resync merged instead of replacing local data.
5. The delete reached the server but its response was lost, the retry used a new idempotency key, and the server treated it as a delete of an already deleted record and returned an error that the client mapped to "restore".

The fix depends on the cause; the investigation starts with a sync event log (operation, version, result) that I would want in the app already, in debug builds at least.

### Q16. How would you sync a very large dataset, for example 100,000 records, on first launch?

Not with one request. Options, often combined:

- **Paged snapshot**: fetch the initial state in pages, each written in its own transaction, with a resumable cursor stored after each page, so a worker stopped after 10 minutes or by process death continues where it left off.
- **Prioritise**: sync what the first screen needs first (recent items), the rest in the background.
- **Bulk formats**: a compressed snapshot file (for example a prebuilt SQLite database or newline-delimited JSON streamed and decoded element by element) can be much faster than paged JSON API calls; Room can be created from a prepackaged database file.
- **Constraints**: unmetered network and charging for the bulk part, expedited only for the first page.
- **Database work**: batch inserts in transactions, defer index creation if appropriate, and make sure observers do not re-query after every small transaction (write in larger chunks).

After the snapshot, the stored token switches the app to delta sync. That token must be the one issued when the snapshot started, or changes made during the download are missed.

### Q17. When is offline-first the wrong choice?

When the data is only valid live, or correctness requires the server at the moment of action: stock trading prices, seat availability at checkout, payments, real-time collaborative sessions that are meaningless offline, or regulated data that must not be stored on the device. It is also overkill for apps whose content is cheap to refetch and has no value offline.

Even then, parts of the app are often offline-first: the order history, the profile, drafts. The decision is per feature and per data type, and a senior answer says which features get which strategy and why, rather than "the app is offline-first".

### Q18. Design sync for a team-shared to-do list where several users edit the same lists offline.

Model: lists and tasks with client-generated IDs; tasks have per-field values (title, done, assignee, position) and a server version. Writes are lazy through an outbox, sending field-level patches with the base version and an idempotency key.

Server: applies patches field by field; a field changed by someone else since the base version is a conflict only if the same field changed. Most edits merge automatically (one user ticks done, another renames). For same-field conflicts, last write by server order wins for small fields (done, assignee), and the losing user gets a lightweight notice. Ordering within a list uses fractional indexing (a position string between neighbours) so concurrent moves rarely collide. Deletes produce tombstones; an edit after a delete resurrects the task by policy.

Client sync: push the outbox, then pull deltas for each list the user belongs to, with FCM data messages ("list L changed") triggering expedited sync while the app is in the background, and a WebSocket for live updates while the list is open. Membership changes (removed from a list) arrive as list tombstones and remove local data.

> [!SENIOR]
> What lifts this: choosing field-level granularity on purpose to reduce conflicts, fractional indexing for ordering, deciding per field which conflict rule applies, explaining what users see in each conflict, and defining the metrics (conflict rate, sync latency, outbox age) and the server's tombstone retention, which sets how long a device can be offline before a full resync.

## Problem solving

### Problem 1: Coalesce an outbox

The outbox contains operations in order: `CREATE(a)`, `UPDATE(a)`, `UPDATE(b)`, `DELETE(a)`, `UPDATE(b)`, `CREATE(c)`, `DELETE(b)`. Entity `b` existed on the server before this offline session; `a` and `c` are new. Write a function that reduces the list to the minimal set of operations to send, preserving correctness.

#### Solution

These rules are only for operations that were never sent (a `CREATE` whose response was lost may exist on the server and cannot be cancelled out). Per entity, applied in order:

| Previous pending | New | Result |
| --- | --- | --- |
| none | any | the new operation |
| CREATE | UPDATE | CREATE (sends the latest state) |
| CREATE | DELETE | nothing (the server never saw it) |
| UPDATE | UPDATE | UPDATE |
| UPDATE | DELETE | DELETE |
| DELETE | CREATE | UPDATE (re-creation of an existing server ID) or a policy error |

```kotlin
enum class Op { CREATE, UPDATE, DELETE }
data class Pending(val seq: Long, val entityId: String, val op: Op)

fun coalesce(ops: List<Pending>): List<Pending> {
    // LinkedHashMap keeps first-seen order per entity; we keep the earliest seq for ordering.
    val byEntity = LinkedHashMap<String, Pending?>()
    for (op in ops.sortedBy { it.seq }) {
        val previous = byEntity[op.entityId]
        byEntity[op.entityId] = when {
            previous == null -> op                                   // first op, or after a cancelled CREATE+DELETE
            previous.op == Op.CREATE && op.op == Op.UPDATE -> previous
            previous.op == Op.CREATE && op.op == Op.DELETE -> null    // cancel out entirely
            previous.op == Op.UPDATE && op.op == Op.UPDATE -> previous
            previous.op == Op.UPDATE && op.op == Op.DELETE -> previous.copy(op = Op.DELETE)
            previous.op == Op.DELETE && op.op == Op.CREATE -> previous.copy(op = Op.UPDATE)
            else -> error("Illegal sequence ${previous.op} then ${op.op} for ${op.entityId}")
        }
    }
    return byEntity.values.filterNotNull().sortedBy { it.seq }
}

// Input: CREATE(a)#1, UPDATE(a)#2, UPDATE(b)#3, DELETE(a)#4, UPDATE(b)#5, CREATE(c)#6, DELETE(b)#7
// Output: DELETE(b)#3, CREATE(c)#6
```

`a` disappears (created and deleted offline), `b` becomes a single delete, `c` a single create. Keeping the earliest sequence number is fine while entities are independent. When they reference each other it is not enough: if a task created first is later moved into a list created after it, the coalesced `CREATE(task)` would go out before its list exists. Then order by dependency: create parents first, delete them last. Complexity is O(n log n) for the sort and O(n) for the pass. In the database, the same rules are applied at write time (as the repository's `save` and `delete` do), so the outbox holds one unsent row per entity, plus at most the operations already sent whose result is unknown.

### Problem 2: Field-level three-way merge with a clear policy

A profile has `displayName`, `bio`, `avatarUrl` and `tags: Set<String>`. Write a merge that combines base, local and remote: scalar fields merge when only one side changed and prefer remote on a true conflict (and report it); tags merge as sets so additions and removals from both sides are kept.

#### Solution

```kotlin
data class ProfileDoc(
    val displayName: String,
    val bio: String,
    val avatarUrl: String?,
    val tags: Set<String>,
)

data class MergeResult(val merged: ProfileDoc, val conflicts: List<String>)

fun merge(base: ProfileDoc, local: ProfileDoc, remote: ProfileDoc): MergeResult {
    val conflicts = mutableListOf<String>()

    fun <T> field(name: String, b: T, l: T, r: T): T = when {
        l == r -> l
        l == b -> r                    // only remote changed
        r == b -> l                    // only local changed
        else -> { conflicts += name; r } // both changed differently: policy prefers remote
    }

    // Sets: apply both sides' additions and removals relative to the base.
    val added = (local.tags - base.tags) + (remote.tags - base.tags)
    val removed = (base.tags - local.tags) + (base.tags - remote.tags)
    val tags = (base.tags - removed) + added

    return MergeResult(
        merged = ProfileDoc(
            displayName = field("displayName", base.displayName, local.displayName, remote.displayName),
            bio = field("bio", base.bio, local.bio, remote.bio),
            avatarUrl = field("avatarUrl", base.avatarUrl, local.avatarUrl, remote.avatarUrl),
            tags = tags,
        ),
        conflicts = conflicts,
    )
}
```

Example: base tags `{kotlin, android}`, local adds `compose` and removes `android`, remote adds `kmp`. Result: `{kotlin, compose, kmp}`. A tag removed on either side is removed, a tag added on either side is added, and because additions are by definition not in the base, the two never collide. The limit of a three-way set merge is that it cannot see history within one side: "removed then re-added" looks like "unchanged". When that distinction matters, per-element tags (an OR-Set) are the tool. The merge is a pure function, O(n) in the size of the tag sets, and easy to test exhaustively with a table of base, local and remote cases. The `conflicts` list drives a "your bio was changed on another device" notice. This only works if the base is stored at every successful sync, which is the requirement interviewers want to hear.

### Problem 3: Review this sync worker

```kotlin
class UploadWorker(ctx: Context, params: WorkerParameters, private val api: Api, private val dao: Dao) :
    CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val pending = dao.pending()
        pending.forEach { item ->
            try {
                api.upload(item.toDto())
                dao.markSynced(item.id)
            } catch (e: Exception) {
                return Result.retry()
            }
        }
        dao.saveSyncToken(api.changesSince(dao.syncToken()).token)
        dao.applyChanges(api.changesSince(dao.syncToken()).changes)
        return Result.success()
    }
}

// Enqueued on every save:
WorkManager.getInstance(ctx).enqueue(OneTimeWorkRequestBuilder<UploadWorker>().build())
```

Find the problems and describe the fixes.

#### Solution

| Problem | Consequence | Fix |
| --- | --- | --- |
| `enqueue` instead of unique work | Ten saves start ten concurrent workers that upload the same items | `enqueueUniqueWork` with `APPEND_OR_REPLACE` or `KEEP` plus a draining loop |
| No network constraint | Runs offline, fails, burns retries and battery | `setRequiredNetworkType(CONNECTED)` |
| No idempotency key | A lost response plus retry uploads twice | Persist a key per pending item and send it |
| `catch (e: Exception)` | Swallows `CancellationException` when WorkManager stops the worker; also retries permanent 4xx failures again and again | Rethrow cancellation, classify errors, mark permanent failures as failed and continue |
| One permanent failure blocks the rest | Poison message: nothing after it ever syncs | Per-item outcome, skip failed items |
| `markSynced` after a slow upload | If the user edited the item during upload, the newer edit is marked synced and never sent | Compare a local revision (or the content sent) before marking synced |
| Token saved before changes are applied | If the process dies in between, those changes are skipped forever | Apply changes and save token in one transaction |
| `changesSince` called twice | The second call reads the token just saved, so it asks for changes after the delta it should apply: that delta is skipped on every run, even without a crash | Call once, use its changes and token together |
| Single page only | `hasMore` ignored, large deltas truncated | Loop until `hasMore` is false, saving progress per page |
| No conflict handling | Server 409s become retries forever | Handle conflict responses with a merge |

A corrected shape is the `NotesSyncWorker` above: push with per-item outcomes and idempotency keys, then pull page by page with token and data in one transaction, all inside unique work with a network constraint. Each issue in the table is a real production bug class: duplicates, lost edits, stuck queues and skipped changes.

## Recap

- Offline-first means the database is the single source of truth: the UI only reads `Flow`s from Room, the network only writes into it, and nothing in the UI path waits on the network.
- Separate the read path (observe locally, refresh on triggers, show content plus refresh status) from the write path (online-only, queued or lazy, chosen per feature).
- Lazy writes use a transactional outbox: the local change and the pending operation commit together; operations carry idempotency keys, target client-generated IDs, coalesce per entity and never let a poison message block the queue.
- WorkManager is the sync engine: unique work with a network constraint, expedited at start, periodic as a safety net, FCM-triggered for freshness, `Result.retry()` with backoff, resumable within the 10-minute run limit.
- Delta sync uses a stored change token, returns upserts and tombstones, saves the token atomically with the data, pushes before pulling, and falls back to a full resync on 410.
- Conflict resolution is a product decision: last write wins (with trustworthy ordering, not device clocks), optimistic concurrency with versions, three-way field merges using a stored base, user resolution, and CRDTs for collaborative data.
- Deletes are soft until confirmed locally and delivered as tombstones remotely; decide the edit-versus-delete rule explicitly.
- Now in Android shows the read path and change-list delta sync with `Syncable`, `Synchronizer` and a `SyncWorker`; write-heavy apps add the outbox and conflicts on top.
- Test with fakes, in-memory Room and `TestListenableWorkerBuilder`, script the ambiguous timeout, conflicts, tombstones and process death, and monitor outbox age, conflict rate and resync rate in production.
