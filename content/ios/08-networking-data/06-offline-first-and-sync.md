---
title: Offline-First & Sync
summary: Designing iOS apps where the local database is the source of truth, with an outbox for writes, delta-token pulls, idempotency, conflict resolution, optimistic UI, background sync triggers and a worked architecture.
level: senior
tags: [ios, offline-first, sync, outbox, conflict-resolution, idempotency, background-tasks, system-design]
checked: 2026-12-23
---

## Overview

A technician spends forty minutes on an inspection in a basement and taps Submit. An alert says "No connection". They close the app, drive to the next job, and the inspection is gone.

```swift
func submit(_ inspection: Inspection) async throws {
    try await api.send(inspection)
    try store.save(inspection)
}
```

The obvious fix is to swap the two lines. Now the inspection is on the phone, but if the app is killed between the lines, the server never hears about it and nothing remembers that it should. Retrying has its own trap: if only the reply was lost, a second attempt creates a second inspection. No order of these two lines is safe. The section on **the outbox pattern** shows what replaces them.

An **offline-first** app treats the network as an optimisation. Screens read from a local database, user actions write to that database immediately, and a separate sync engine reconciles with the server when it can. The user never waits on a spinner to see their own change.

This is a standard ingredient of senior system design rounds (notes, chat, field service, delivery) because it touches every layer: transactions, concurrency, idempotent APIs, conflict resolution, iOS background limits, schema evolution and testing. The interviewer wants a coherent design and the trade-offs behind it, not a library name.

The principles to state up front:

1. **The local database is the source of truth for the UI.** Views observe queries, never network responses.
2. **Writes are local and durable first.** The entity change and an outbox entry describing it are committed in one local transaction.
3. **Sync is a separate, resumable, idempotent process.** It can be interrupted at any instruction and rerun without duplicating or losing data.
4. **Conflicts are expected and resolved by explicit rules** agreed with the backend, not by whichever request happens to arrive last.
5. **Not everything should be offline.** Payments, irreversible actions and anything needing fresh server truth stay online-only, with clear UI.

## How it works under the hood

### Architecture

```mermaid
flowchart LR
  UI["SwiftUI views observe queries"] -->|"user intent"| Repo["Repository actor"]
  Repo -->|"one transaction: entity plus outbox entry"| DB["Local database"]
  DB -->|"observation, @Query, history"| UI
  Engine["SyncEngine actor: single flight"] -->|"read outbox in order"| DB
  Engine -->|"push with Idempotency-Key and base version"| API["Server API"]
  API -->|"changes since delta token"| Engine
  Engine -->|"apply, merge, advance token"| DB
  Triggers["Launch, foreground, path satisfied, BGAppRefreshTask, silent push, after local write"] --> Engine
```

The repository is the only writer for user actions. The sync engine is the only component that talks to the sync API. The UI does not know whether a change has reached the server, except through an explicit per-record status (pending, synced, failed) that it may choose to display.

### The outbox pattern

You cannot atomically write to a local database and a remote server: the **dual write problem**. If you call the API first, a crash loses the local change or the user sees a spinner offline. If you write locally and then call the API inline, a crash between the two loses the server write forever.

The outbox solves it. Each user action, in **one local transaction**, updates the entity and inserts an outbox row: operation type, entity ID, payload, the server version the edit was based on, a client-generated **idempotency key**, and an ordering sequence. A crash leaves either both or neither. The sync engine later reads the outbox in order, sends each operation, and deletes the row only after the server acknowledges it.

```mermaid
flowchart TD
  Start["Local write commits"] --> Pending["Pending"]
  Pending -->|"sync engine sends"| InFlight["In flight"]
  InFlight -->|"server accepts"| Done["Deleted from outbox"]
  InFlight -->|"timeout or transient error, retry with same key"| Pending
  InFlight -->|"409 with server copy"| Conflict["Conflict"]
  Conflict -->|"merged, new base version and key"| Pending
  InFlight -->|"permanent 4xx"| Rejected["Rejected"]
  Rejected -->|"revert local change, notify user"| Done
```

Details that separate a senior answer:

- **Ordering.** Send operations in sequence per entity, and globally when entities depend on each other (create a project before tasks inside it). Stop at the first transient failure rather than skipping ahead, or a later update can overtake an earlier create.
- **Coalescing.** Five edits to the same note while offline can be collapsed into one upsert, but only for entries that were **never attempted**. An entry that was sent and timed out may have been processed by the server under its idempotency key; changing its payload under the same key would be ignored or rejected.
- **Client-generated IDs.** Create entities with UUIDs on the device (UUIDv4, or time-ordered UUIDv7 if the backend benefits from index locality). The server accepts them, so "create" becomes a naturally idempotent upsert and there is no temporary ID to remap later.

### Idempotency

The network can fail after the server has committed a request but before the response reaches you. The client must retry, and without protection the server applies it twice: two orders, two payments, a duplicated comment. Each outbox entry carries a key generated **when the user made the change**, not when it is sent. The server stores processed keys (with the original response) for a retention window and returns the stored result for a repeated key. With client-generated entity IDs and versioned updates, most operations are idempotent by construction and the key is the safety net.

### Pull: delta tokens, not timestamps

To receive remote changes the client asks "what changed since my checkpoint?".

| Approach | How | Problems |
| --- | --- | --- |
| Full refetch | Download everything each time | Bandwidth, battery, deletes are implicit |
| `updatedAt > lastSeen` | Filter by timestamp | Clock skew, equal timestamps, long transactions commit late and are missed |
| **Opaque delta token** | Server returns changes after a monotonic change sequence, plus a new token | Requires server support; token can expire |

Prefer an opaque **delta token** (CloudKit's `CKServerChangeToken` is the same idea): the server keeps a change log ordered by a monotonic sequence, returns a page of changes and a token, and the client stores the token **in the same transaction** that applies the page, so a crash never skips or double-applies changes. If the token is too old (the server compacted its log), the server answers with something like 410 Gone, and the client falls back to a full resync, merging rather than wiping local pending changes. A full list has no tombstones for old deletes, so the client also removes local rows that the server no longer lists, unless they have unsent edits.

Deletes must be explicit **tombstones** in the change feed, kept on the server long enough for every client to see them. Without tombstones, a deleted row never appears in a delta and lives on every device forever.

### Conflict resolution

A conflict happens when the same record changed locally and on the server since the client's base version. Detect it with **optimistic concurrency**: each push carries the base version (or an `If-Match` ETag); if the server's version differs, it returns 409 (412 is the standard status for a failed `If-Match`) with its current copy.

| Strategy | How | Good for | Risk |
| --- | --- | --- | --- |
| Last-write-wins | Highest timestamp or latest arrival wins the whole record | Settings, single-user data | Silently drops the other edit |
| Server authority | Server's copy always wins; client re-applies or discards | Inventory, prices, anything with business rules | User edits lost; must be surfaced |
| Field-level merge | Three-way merge against the base: non-overlapping field edits both survive | Records edited in different fields by different people | Same-field conflicts still need a rule |
| Domain-specific | Rules per field: sum counters, union tags, keep the earliest check-in time | Business data with known semantics | More code, must be agreed with backend |
| CRDTs | Data types whose merge is mathematically conflict-free | Collaborative text, lists, offline-heavy collaboration | Complexity, metadata growth, tooling |
| Ask the user | Show both versions | Rare, high-value documents | Annoying, users choose badly |

A **three-way merge** needs the base: the server state the local edit started from. Store it with the outbox entry (or keep a "last synced" shadow copy). Then for each field: if only local changed, take local; if only remote changed, take remote; if both changed to different values, apply the tie-break rule.

**CRDTs** (conflict-free replicated data types) at a high level: each replica can apply operations independently, and merging is commutative, associative and idempotent, so every replica converges without coordination. Examples: grow-only and PN counters, last-writer-wins registers with logical clocks, observed-remove sets, and sequence CRDTs for collaborative text (the family used by libraries such as Automerge and Yjs). They shine for collaborative editing offline; for typical CRUD business apps, field-level merge with server validation is simpler and enough.

### Optimistic UI and rollback

The UI shows the local result immediately because the local write is real. Each record carries a sync status so the UI can show a subtle pending indicator if the product wants it. When the server **rejects** an operation permanently (validation failure, permission revoked), the engine must roll back: restore the last server state from the stored base (or delete a locally created record), remove the outbox entry and any later ones built on it, and tell the user what happened in context ("Couldn't save the change to 'Q3 plan': you no longer have access"). When the server **corrects** a value (it normalised a phone number, or a merge changed a field), the pull or the push response overwrites the local copy and the UI updates through observation.

### Background sync on iOS

The app cannot run a sync daemon. Sync runs when the system gives it time:

| Trigger | API | Notes |
| --- | --- | --- |
| Launch and foreground | Scene phase changes | Most reliable; sync immediately |
| After a local write | Repository notifies engine | Debounce a little to batch edits |
| Connectivity returns | `NWPathMonitor` path becomes satisfied | Only while the app is running |
| Periodic refresh | `BGAppRefreshTask` via `BGTaskScheduler` or SwiftUI `.backgroundTask(.appRefresh)` | System decides when, based on usage; about 30 seconds of runtime |
| Longer maintenance | `BGProcessingTask` | Usually while charging and idle; can require network |
| Server says data changed | Silent push (`content-available: 1`) | Throttled by the system; not guaranteed; about 30 seconds |
| Large uploads and downloads | Background `URLSession` | Continues while suspended; delegate-based |
| User-started long job (iOS 26+) | `BGContinuedProcessingTask` | Continues a task the user started in the foreground, with system progress UI |
| Finishing work when backgrounded | `beginBackgroundTask(withName:expirationHandler:)` | A short grace period to finish the current push |

Design the engine so any of these can call `sync()` at any time, concurrently, and the engine runs one pass at a time and reruns once if more work arrived. Expect to be killed at any instruction: everything must be resumable from the database state.

### Schema versioning between client and server

Offline apps keep old data and old outbox entries across app updates, and old app versions keep talking to the server for months. Rules:

- **Version the API** (path or header) and keep at least N-1 client versions working. Additive changes are free; removals and type changes need a new version.
- **Tolerant reader** on both sides: ignore unknown fields, map unknown enum values to an `unknown` case, treat new fields as optional.
- **Outbox entries record the payload schema version** they were written with. After an app update, the engine either sends them with the old version header or migrates them in the local database migration. Never let an update silently drop unsent user work.
- **Minimum supported version** endpoint for a forced update when the server must break compatibility, ideally after the outbox has drained.

### Testing offline behaviour

- **Network Link Conditioner**: on a device in Settings › Developer, and on the Mac as a preference pane from Xcode's Additional Tools. Profiles such as 100% Loss, Very Bad Network, Edge and High Latency DNS reproduce real conditions; airplane mode alone does not test the slow, flaky middle ground where most bugs live.
- **Fake transport with fault injection** for unit tests: fail before the server processes, fail after it processes (lost response), return 409 with a server copy, return 410 for an expired token, delay responses.
- **Crash and resume tests**: run the engine, cancel or "kill" it at random points (inject an error after each step), restart, and assert final convergence: server and client hold the same data, no duplicates, no lost edits.
- **Property-based tests** for merge functions: random base, local and remote values must satisfy your invariants (merge of identical values is identity, non-overlapping edits are preserved).
- **Time**: inject a clock so backoff and token expiry tests are deterministic.

## Code examples

The examples build one worked design: a to-do app with SwiftData storage, an outbox, a single-flight sync engine, field-level merge and background triggers.

### Local models: entity plus outbox

```swift
import Foundation
import SwiftData

nonisolated struct TodoFields: Codable, Sendable, Equatable {
    var title: String
    var isDone: Bool
}

@Model
final class TodoItem {
    #Unique<TodoItem>([\.id])
    var id: UUID                    // generated on the device, accepted by the server
    var title: String
    var isDone: Bool
    var serverVersion: Int          // 0 until the server has seen it
    var hasPendingChanges: Bool     // drives an optional "pending" indicator
    var syncError: String?

    init(id: UUID = UUID(), title: String) {
        self.id = id
        self.title = title
        self.isDone = false
        self.serverVersion = 0
        self.hasPendingChanges = true
    }

    var fields: TodoFields {
        get { TodoFields(title: title, isDone: isDone) }
        set { title = newValue.title; isDone = newValue.isDone }
    }
}

@Model
final class OutboxEntry {
    var key: UUID                   // idempotency key, the same on every retry of this payload
    var entityID: UUID
    var operation: String           // "upsert" or "delete"
    var payload: Data               // encoded TodoFields
    var base: Data?                 // state the edit started from, for three-way merge
    var baseVersion: Int
    var sequence: Int
    var attempts: Int
    var schemaVersion: Int

    init(entityID: UUID, operation: String, payload: Data, base: Data?, baseVersion: Int, sequence: Int) {
        self.key = UUID()
        self.entityID = entityID
        self.operation = operation
        self.payload = payload
        self.base = base
        self.baseVersion = baseVersion
        self.sequence = sequence
        self.attempts = 0
        self.schemaVersion = 1
    }
}

/// Sendable snapshot handed to the sync engine.
struct PendingOperation: Sendable {
    let key: UUID
    let entityID: UUID
    let operation: String
    let payload: Data
    let baseVersion: Int
    let schemaVersion: Int
}
```

### Repository: entity change and outbox entry in one save

```swift
import Foundation
import SwiftData

@ModelActor
actor TodoStore {
    private let encoder = JSONEncoder()

    func create(title: String) throws -> UUID {
        let item = TodoItem(title: title)
        modelContext.insert(item)
        try enqueue(item, operation: "upsert")
        try modelContext.save()                      // atomic: both rows or neither
        return item.id
    }

    func setDone(_ id: UUID, _ done: Bool) throws {
        guard let item = try fetchItem(id) else { return }
        let before = item.fields
        item.isDone = done
        item.hasPendingChanges = true
        try enqueue(item, operation: "upsert", stateBeforeEdit: before)
        try modelContext.save()
    }

    private func enqueue(_ item: TodoItem, operation: String, stateBeforeEdit: TodoFields? = nil) throws {
        let payload = try encoder.encode(item.fields)
        let entityID = item.id
        // Coalesce into the newest entry for the same entity, but never into one already attempted.
        var descriptor = FetchDescriptor<OutboxEntry>(
            predicate: #Predicate<OutboxEntry> { $0.entityID == entityID },
            sortBy: [SortDescriptor(\.sequence, order: .reverse)])
        descriptor.fetchLimit = 1
        if let last = try modelContext.fetch(descriptor).first, last.attempts == 0, last.operation == operation {
            last.payload = payload                   // base and key stay from the first edit
            return
        }
        let base = try stateBeforeEdit.map { try encoder.encode($0) }   // nil only for a create
        modelContext.insert(OutboxEntry(entityID: entityID, operation: operation, payload: payload,
                                        base: base, baseVersion: item.serverVersion,
                                        sequence: try nextSequence()))
    }

    private func nextSequence() throws -> Int {
        var last = FetchDescriptor<OutboxEntry>(sortBy: [SortDescriptor(\.sequence, order: .reverse)])
        last.fetchLimit = 1
        return (try modelContext.fetch(last).first?.sequence ?? 0) + 1
    }

    func fetchItem(_ id: UUID) throws -> TodoItem? {
        var descriptor = FetchDescriptor<TodoItem>(predicate: #Predicate<TodoItem> { $0.id == id })
        descriptor.fetchLimit = 1
        return try modelContext.fetch(descriptor).first
    }
}
```

The base is the state just before the edit: the server's state, or the payload of an earlier entry that is still being sent. Many apps keep a "last synced" shadow copy per entity instead. For brevity local deletes are left out: they would mark the row as deleted (a local tombstone) and enqueue a `delete` entry, so that a pulled change cannot bring the row back before the delete is sent.

### Applying server results: acknowledge, merge, revert, pull

```swift
import Foundation
import SwiftData

struct RemoteTodo: Codable, Sendable {
    let id: UUID
    let fields: TodoFields
    let version: Int
    let isDeleted: Bool
}

/// Three-way, field-level merge. Same-field conflicts: the server wins, by agreement with the backend.
func merge(base: TodoFields?, local: TodoFields, remote: TodoFields) -> TodoFields {
    guard let base else { return remote }            // no base: cannot tell who changed what, so never overwrite the server
    return TodoFields(
        title: local.title != base.title && remote.title == base.title ? local.title : remote.title,
        isDone: local.isDone != base.isDone && remote.isDone == base.isDone ? local.isDone : remote.isDone
    )
}

extension TodoStore {
    func pendingOperations() throws -> [PendingOperation] {
        try modelContext.fetch(FetchDescriptor<OutboxEntry>(sortBy: [SortDescriptor(\.sequence)])).map(snapshot)
    }

    /// Marks the oldest entry as attempted and returns it, in one step: with an `await` in between,
    /// a new edit could coalesce into an entry whose old payload is already on its way.
    func beginNextOperation() throws -> PendingOperation? {
        var descriptor = FetchDescriptor<OutboxEntry>(sortBy: [SortDescriptor(\.sequence)])
        descriptor.fetchLimit = 1
        guard let entry = try modelContext.fetch(descriptor).first else { return nil }
        entry.attempts += 1
        try modelContext.save()                      // persisted before sending
        return snapshot(entry)
    }

    private func snapshot(_ entry: OutboxEntry) -> PendingOperation {
        PendingOperation(key: entry.key, entityID: entry.entityID, operation: entry.operation,
                         payload: entry.payload, baseVersion: entry.baseVersion, schemaVersion: entry.schemaVersion)
    }

    func acknowledge(_ key: UUID, version: Int) throws {
        guard let entry = try entry(key) else { return }
        let later = try entries(for: entry.entityID).filter { $0.key != key }
        for next in later { next.baseVersion = version }   // edits made during the push build on it
        if let item = try fetchItem(entry.entityID) {
            item.serverVersion = version
            item.hasPendingChanges = !later.isEmpty
            item.syncError = nil
        }
        modelContext.delete(entry)
        try modelContext.save()
    }

    /// Server returned 409 with its current copy: merge and requeue against the new base.
    func resolveConflict(_ key: UUID, server: RemoteTodo) throws {
        if let item = try fetchItem(server.id), !server.isDeleted {
            try rebase(item, onto: server)
        } else {
            try removeRecord(server.id)              // delete wins, the same rule as in apply
        }
        try modelContext.save()
    }

    /// Permanent rejection: restore the last server state, or remove a record the server never accepted.
    func rejectAndRevert(_ key: UUID, reason: String) throws {
        guard let entry = try entry(key) else { return }
        if let item = try fetchItem(entry.entityID), item.serverVersion > 0, let base = entry.base {
            item.fields = try JSONDecoder().decode(TodoFields.self, from: base)
            item.syncError = reason
            item.hasPendingChanges = false
            // Later edits of this record were built on the rejected one, so they go too.
            for entry in try entries(for: item.id) { modelContext.delete(entry) }
        } else {
            try removeRecord(entry.entityID)
        }
        try modelContext.save()
    }

    /// Applies one pulled page. Records with pending local edits are merged, not overwritten.
    func apply(_ changes: [RemoteTodo]) throws {
        for remote in changes {
            if remote.isDeleted {
                try removeRecord(remote.id)          // delete wins; drop pending edits for it
                continue
            }
            guard let local = try fetchItem(remote.id) else {
                let item = TodoItem(id: remote.id, title: remote.fields.title)
                item.fields = remote.fields
                item.serverVersion = remote.version
                item.hasPendingChanges = false
                modelContext.insert(item)
                continue
            }
            guard remote.version > local.serverVersion else { continue }   // already have it
            if local.hasPendingChanges {
                try rebase(local, onto: remote)      // skipping it would lose it: the token moves on
                continue
            }
            local.fields = remote.fields
            local.serverVersion = remote.version
        }
        try modelContext.save()
    }

    /// Merges a newer server copy into a record with unsent edits, as one new push against that copy.
    private func rebase(_ item: TodoItem, onto server: RemoteTodo) throws {
        let pending = try entries(for: item.id)
        guard let first = pending.first, let last = pending.last else { return }
        let base = try first.base.map { try JSONDecoder().decode(TodoFields.self, from: $0) }
        let merged = merge(base: base, local: item.fields, remote: server.fields)
        item.fields = merged
        item.serverVersion = server.version
        first.operation = last.operation             // an edit followed by a delete is still a delete
        first.payload = try JSONEncoder().encode(merged)
        first.base = try JSONEncoder().encode(server.fields)
        first.baseVersion = server.version
        first.key = UUID()                           // new payload, so a new request with a new key
        first.attempts = 0
        for entry in pending.dropFirst() { modelContext.delete(entry) }   // item.fields already has their edits
    }

    private func removeRecord(_ id: UUID) throws {
        for entry in try entries(for: id) { modelContext.delete(entry) }
        if let item = try fetchItem(id) { modelContext.delete(item) }
    }

    private func entries(for id: UUID) throws -> [OutboxEntry] {
        try modelContext.fetch(FetchDescriptor<OutboxEntry>(
            predicate: #Predicate<OutboxEntry> { $0.entityID == id }, sortBy: [SortDescriptor(\.sequence)]))
    }

    private func entry(_ key: UUID) throws -> OutboxEntry? {
        var descriptor = FetchDescriptor<OutboxEntry>(predicate: #Predicate<OutboxEntry> { $0.key == key })
        descriptor.fetchLimit = 1
        return try modelContext.fetch(descriptor).first
    }
}
```

### Single-flight sync engine

```swift
import Foundation

enum PushResult: Sendable {
    case accepted(version: Int)
    case conflict(server: RemoteTodo)
    case rejected(reason: String)
}

struct ChangePage: Sendable {
    let changes: [RemoteTodo]
    let nextToken: String
    let hasMore: Bool
}

enum SyncAPIError: Error { case tokenExpired }

protocol SyncAPI: Sendable {
    /// Sends `Idempotency-Key: op.key` and `If-Match: op.baseVersion`.
    func push(_ op: PendingOperation) async throws -> PushResult
    func changes(since token: String?) async throws -> ChangePage
}

actor SyncEngine {
    private let store: TodoStore
    private let api: any SyncAPI
    private let defaults: UserDefaults
    private var running: Task<Void, Error>?
    private var needsAnotherPass = false

    init(store: TodoStore, api: any SyncAPI, defaults: UserDefaults = .standard) {
        self.store = store
        self.api = api
        self.defaults = defaults
    }

    /// Safe to call from any trigger, any number of times.
    func sync() async throws {
        if let running {
            needsAnotherPass = true                  // fold this request into the running sync
            return try await running.value
        }
        let task = Task { try await self.runPasses() }
        running = task
        try await task.value
    }

    func cancel() { running?.cancel() }              // when background time runs out

    private func runPasses() async throws {
        // Cleared here, with no await after the last check of the flag, so no request is lost.
        defer { running = nil }
        repeat {
            needsAnotherPass = false
            try await push()
            try await pull()
        } while needsAnotherPass && !Task.isCancelled
    }

    private func push() async throws {
        // Read the next entry each time: an acknowledgement or a merge changes the ones behind it.
        while let op = try await store.beginNextOperation() {
            try Task.checkCancellation()
            // A thrown transport error stops the loop: later operations must not overtake this one.
            switch try await api.push(op) {
            case .accepted(let version): try await store.acknowledge(op.key, version: version)
            case .conflict(let server): try await store.resolveConflict(op.key, server: server)
            case .rejected(let reason): try await store.rejectAndRevert(op.key, reason: reason)
            }
        }
    }

    private func pull() async throws {
        var token = defaults.string(forKey: "todo.deltaToken")
        do {
            while true {
                try Task.checkCancellation()
                let page = try await api.changes(since: token)
                try await store.apply(page.changes)
                token = page.nextToken
                // Ideally saved in the same transaction as the page; see the note below.
                defaults.set(token, forKey: "todo.deltaToken")
                if !page.hasMore { break }
            }
        } catch SyncAPIError.tokenExpired {
            defaults.removeObject(forKey: "todo.deltaToken")
            needsAnotherPass = true                  // full resync; also drop clean rows the server no longer lists
        }
    }
}
```

Storing the token in `UserDefaults` after the page is applied means a crash in between re-applies the page on the next run, which is harmless because `apply` skips versions it already has. Storing the token in the database inside the same save makes the guarantee exact; that is the version to describe in an interview. A merged conflict stays first in the outbox and is pushed again at once; in production, cap the attempts per entry so that one record cannot loop.

### Triggers: foreground, connectivity, background refresh and silent push

```swift
import BackgroundTasks
import Network
import SwiftData
import SwiftUI
import UIKit

@main
struct TodoApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup { ContentView() }
            .modelContainer(AppEnvironment.shared.container)
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { try? await AppEnvironment.shared.engine.sync() } }
                if phase == .background { scheduleAppRefresh() }
            }
            // Requires the Background fetch mode and the identifier in BGTaskSchedulerPermittedIdentifiers.
            .backgroundTask(.appRefresh("com.example.todo.refresh")) {
                scheduleAppRefresh()                 // keep the chain going
                let engine = AppEnvironment.shared.engine
                await withTaskCancellationHandler {
                    try? await engine.sync()
                } onCancel: {                        // out of time: stop cleanly
                    Task { await engine.cancel() }
                }
            }
    }
}

func scheduleAppRefresh() {
    let request = BGAppRefreshTaskRequest(identifier: "com.example.todo.refresh")
    request.earliestBeginDate = .now.addingTimeInterval(30 * 60)   // a hint, not a schedule
    try? BGTaskScheduler.shared.submit(request)   // iOS 27: submitTaskRequest
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    // Silent push with content-available: 1. Throttled by the system and never guaranteed.
    func application(_ application: UIApplication,
                     didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        do {
            try await AppEnvironment.shared.engine.sync()
            return .newData
        } catch {
            return .failed
        }
    }
}

/// Every stored property is immutable after init and itself thread-safe.
final class AppEnvironment: @unchecked Sendable {
    static let shared = AppEnvironment()
    let container: ModelContainer
    let engine: SyncEngine
    private let monitor = NWPathMonitor()

    private init() {
        container = try! ModelContainer(for: TodoItem.self, OutboxEntry.self)
        // Called from the main actor, a model actor works on the main thread: in production, create and call it in the background.
        engine = SyncEngine(store: TodoStore(modelContainer: container), api: LiveSyncAPI())
        let engine = self.engine
        monitor.pathUpdateHandler = { path in
            if path.status == .satisfied { Task { try? await engine.sync() } }
        }
        monitor.start(queue: DispatchQueue(label: "path"))
    }
}

struct LiveSyncAPI: SyncAPI {
    func push(_ op: PendingOperation) async throws -> PushResult { fatalError("network call") }
    func changes(since token: String?) async throws -> ChangePage { fatalError("network call") }
}

struct ContentView: View { var body: some View { Text("Todos") } }
```

### Testing a lost response

```swift
import Foundation
import SwiftData
import Testing

/// A fake server that remembers idempotency keys and can drop the response after committing.
actor FakeServer: SyncAPI {
    private var rows: [UUID: RemoteTodo] = [:]
    private var processedKeys: [UUID: PushResult] = [:]
    var dropNextResponse = false
    private(set) var appliedCount = 0

    func setDropNextResponse(_ value: Bool) { dropNextResponse = value }

    func push(_ op: PendingOperation) async throws -> PushResult {
        if let previous = processedKeys[op.key] { return previous }          // idempotent replay
        let fields = try JSONDecoder().decode(TodoFields.self, from: op.payload)
        let version = (rows[op.entityID]?.version ?? 0) + 1
        rows[op.entityID] = RemoteTodo(id: op.entityID, fields: fields, version: version, isDeleted: false)
        appliedCount += 1
        let result = PushResult.accepted(version: version)
        processedKeys[op.key] = result
        if dropNextResponse {                                                // committed, response lost
            dropNextResponse = false
            throw URLError(.networkConnectionLost)
        }
        return result
    }

    func changes(since token: String?) async throws -> ChangePage {
        ChangePage(changes: Array(rows.values), nextToken: "t", hasMore: false)
    }
}

@Test func lostResponseIsNotAppliedTwice() async throws {
    let container = try ModelContainer(for: TodoItem.self, OutboxEntry.self,
                                       configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let store = TodoStore(modelContainer: container)
    let server = FakeServer()
    let engine = SyncEngine(store: store, api: server,
                            defaults: UserDefaults(suiteName: UUID().uuidString)!)

    _ = try await store.create(title: "Buy milk")
    await server.setDropNextResponse(true)
    await #expect(throws: URLError.self) { try await engine.sync() }        // first attempt "fails"
    try await engine.sync()                                                  // retry with the same key

    #expect(await server.appliedCount == 1)
    #expect(try await store.pendingOperations().isEmpty)
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I call the API and, on success, save to the database." That is online-first with a cache. Offline, the user's action fails; on a crash between the two steps, data is lost or duplicated. Write locally with an outbox entry first.

> [!TRAP]
> "I generate the idempotency key when sending." A retry after an app restart generates a new key and the server applies the operation twice. The key is created with the outbox entry, saved with it, and reused on every retry.

> [!WARNING]
> Pulling with `updatedAt > lastSync` misses rows written by long transactions and suffers clock skew between servers. Use a server-issued delta token over a monotonic change sequence, with tombstones for deletes.

> [!TRAP]
> "Background fetch keeps us in sync every 15 minutes." `BGAppRefreshTask` runs when the system decides, based on usage, battery and conditions, possibly never for rarely used apps. Silent pushes are throttled. Design for sync on foreground, and treat background triggers as a bonus.

> [!WARNING]
> Coalescing outbox entries that were already attempted silently loses data: the server may have processed the first payload under that key and will treat the merged payload as a replay. Coalesce only never-sent entries.

> [!TRAP]
> "Last-write-wins is fine." It is, for single-user preferences. For shared or multi-device data it silently discards one user's work. State which fields can lose data under your strategy and get the product owner to agree.

> [!WARNING]
> Clearing the local database on a full resync (expired token, logout of another account, schema reset) must not delete unsent outbox entries for the same user. Drain or merge them first.

## Interview questions

### Q1. What does offline-first mean, and how is it different from caching?

In a caching design, the server is the source of truth and the local copy is a performance optimisation: reads try the cache, writes go to the server and fail offline. In an offline-first design, the **local database is the source of truth for the UI**: every read comes from it, every user write commits to it first, and a sync engine reconciles with the server in the background. The network becomes an implementation detail.

The difference shows up in behaviour and architecture. Offline-first writes succeed instantly and survive restarts; caching writes need a connection. Offline-first needs an outbox, idempotent APIs, conflict resolution, sync status and background triggers; caching needs only invalidation. Offline-first is more work, so a senior answer scopes it: make the core workflows offline (notes, tasks, inspections, cart), keep money movement, account changes and anything requiring fresh server truth online-only with clear messaging.

### Q2. Explain the outbox pattern and the problem it solves.

It solves the dual write problem: you cannot make a local database write and a server call atomic. Whichever order you choose, a crash or network failure in between leaves the two out of sync.

With an outbox, every user action performs one local transaction that updates the entity and inserts an outbox row describing the operation: type, entity ID, payload, base version, idempotency key and sequence number. Atomicity is now a local database property, which you have. A sync engine reads the outbox in order, sends each operation with its idempotency key, handles the response (acknowledge, merge on conflict, revert on permanent rejection), and deletes the row only after the server confirms. Because the row survives crashes and the key survives retries, operations are delivered at least once and applied exactly once. The same pattern is used server-side for publishing events from databases; on mobile it is the backbone of every reliable offline write.

### Q3. How do idempotency keys work, and why are client-generated IDs useful?

A request can be processed by the server while its response is lost. The client cannot tell that apart from a request that never arrived, so it must retry, and a non-idempotent retry duplicates the effect. The client attaches a unique key, generated when the user made the change and stored with the outbox entry. The server records keys it has processed, with the result, for a retention window, and on a repeated key returns the stored result instead of applying the operation again.

Client-generated IDs make most operations idempotent by design. If the client creates a task with UUID `7f3a...` and sends "upsert task 7f3a", replaying it produces the same state. There is also no temporary ID mapping: related records created offline can reference the parent's real ID immediately. The key still matters for operations that are not naturally idempotent, such as "increment", "send message" or "submit order". Agree on key format, scope (per user or global) and retention with the backend.

### Q4. How would you design the pull side of sync?

The client stores an opaque delta token and asks the server for changes after it. The server keeps a change log ordered by a monotonic sequence and returns pages of changed records (including tombstones for deletes), each page with a new token and a has-more flag. The client applies a page and stores the new token in the same local transaction, so a crash can only re-apply a page, which is safe because applying checks versions.

Edge cases: records with pending local edits are merged rather than overwritten; tombstones delete locally and drop pending edits according to the agreed rule; a 410 for an expired token triggers a full resync that merges with local pending work instead of wiping, and removes clean local rows the server no longer lists; very large initial syncs are paged and resumable, with the UI usable as soon as the first page lands. Avoid `updatedAt` filters: clock skew and long-running transactions make them miss rows. Silent pushes can carry "something changed" hints so pulls happen sooner, but never the data itself.

### Q5. Compare conflict resolution strategies.

**Last-write-wins** keeps the record with the latest timestamp or arrival: trivial, but silently drops the other edit, so it suits single-user settings. **Server authority** always keeps the server copy and discards or re-applies client edits: right for data with business rules (stock levels, prices, booking slots). **Field-level three-way merge** compares local and remote against the common base and keeps non-overlapping edits from both, with a rule for same-field conflicts: a good default for records edited by several people or devices. **Domain-specific rules** per field (sum counters, union tags, earliest timestamp wins) capture business meaning. **CRDTs** converge mathematically without coordination and suit collaborative editing. **Asking the user** is a last resort for high-value documents.

Conflicts are detected with optimistic concurrency: each push carries the base version or an `If-Match` ETag, and the server returns 409 (or 412 for a failed `If-Match`) with its copy on mismatch. The senior point is that the strategy is a product decision expressed in code, chosen per entity and often per field, and agreed with the backend so both sides implement the same rule.

### Q6. How does a field-level merge know which side changed which field?

It needs the **base**: the version both sides started from. When the user first edits a record locally, store the server state it was based on, either in the outbox entry or as a "last synced" shadow copy of the record. When a conflict arrives with the server's current copy, compare per field: if local differs from base and remote equals base, the user changed it, take local; if remote differs and local equals base, the server changed it, take remote; if both differ from base and from each other, both changed it, apply the tie-break (server wins, latest wins, or a domain rule); if both made the same change, there is nothing to resolve.

Without a base you can only do whole-record last-write-wins, because "different" does not tell you who changed what. After merging, send the merged result as a new push against the server's version, with a new idempotency key, because the payload changed and the server may replay the stored 409 for the old one. Per-field merges suit forms; collections inside a record (a list of checklist items) need element-level identity and their own rules, which is where CRDT-style sets help.

### Q7. What are CRDTs, and when are they worth it on mobile?

Conflict-free replicated data types are data structures where each replica applies changes locally and merges with others using an operation that is commutative, associative and idempotent. Any replicas that have seen the same set of updates end up identical, in any order, without a central coordinator. Examples: a grow-only counter (each device keeps its own count; the value is the sum), an observed-remove set (adds and removes tagged with unique IDs), a last-writer-wins register with logical clocks, and sequence CRDTs for collaborative text where each character has a stable position identifier.

They are worth it when many people or devices edit the same structure offline and you cannot afford lost edits or central coordination: collaborative notes, whiteboards, shared lists, local-first apps. Costs: metadata grows (tombstones, IDs per character) and needs compaction, invariants such as "stock never below zero" cannot be expressed purely in a CRDT, debugging is harder, and the server must speak the same model. For typical business CRUD, server-validated field-level merge is simpler. A good answer names a library family (Automerge, Yjs) without claiming you would write one in an interview.

### Q8. How do you implement optimistic UI and rollback?

The UI already shows the local write because it observes the database, so optimism is free. Add a per-record sync status (pending, synced, failed) and let design decide whether to show it; most apps show nothing for pending and an inline warning for failed.

Rollback is needed only when the server permanently rejects an operation: validation error, permission revoked, the parent was deleted. The engine restores the last known server state from the base stored with the outbox entry, or deletes a record the server never accepted, removes the entry, and records an error the UI can show next to the item with an action (edit and retry, discard). Transient errors are not rollbacks; the entry stays pending with backoff. And when the server accepts but changes values (normalisation, merge), the response or next pull overwrites the local copy and observation updates the UI. Avoid modal error alerts for background failures; the user may be on another screen.

### Q9. How do you guarantee the order of operations and handle dependencies?

Each outbox entry gets a monotonic sequence number at creation, and the engine sends entries in that order, stopping at the first transient failure instead of skipping ahead. That preserves causality: a create always reaches the server before updates to the same record, and a parent before its children. Parallel sending is possible between independent entities, but only if you track dependencies; most apps do not need the throughput.

Two refinements. **Coalescing**: multiple unsent edits to the same entity can collapse into one upsert, and a create followed by a delete of a never-synced record can cancel out entirely, but only for entries never attempted. **Poison messages**: an entry the server permanently rejects must not block the queue forever; revert it, remove it and notify, and if it has dependants (children of a rejected parent), revert those too. Ordering guarantees also need a single writer: a single-flight engine so two triggers do not push the same queue concurrently.

### Q10. How do you run sync in the background on iOS, and what are the limits?

There is no persistent background service. Sync opportunities are: app launch and every foreground (the most reliable, sync immediately), right after local writes (debounced), connectivity changes via `NWPathMonitor` while running, `BGAppRefreshTask` (scheduled through `BGTaskScheduler` or SwiftUI's `.backgroundTask(.appRefresh)`, run at the system's discretion with roughly 30 seconds), `BGProcessingTask` for longer maintenance, typically while charging, silent pushes (`content-available`) that wake the app for about 30 seconds but are throttled, background `URLSession` for large transfers that continue while suspended, `beginBackgroundTask` to finish the current push when the user leaves, and on iOS 26 `BGContinuedProcessingTask` to continue a user-initiated long job with system progress UI.

Limits shape the design: none of the background triggers is guaranteed, apps the user rarely opens get little time, and the app can be killed at any moment. So the engine must be single-flight, resumable from database state and quick: push the outbox first (user work matters most), then pull pages, checking cancellation between steps. Data Protection matters too: the database and the token must be readable while locked.

### Q11. How do you handle schema changes between client versions and the server?

Assume old clients stay in the field for months and outbox entries written by old versions survive app updates. The API is versioned and supports at least the previous client version; changes are additive by default; both sides are tolerant readers (unknown fields ignored, unknown enum values mapped to `unknown`, new fields optional).

On the client, outbox entries record the payload schema version. After an update, either the local database migration rewrites pending payloads to the new format, or the engine sends old entries with their original version and the server accepts both. Never drop unsent user work during a migration. For breaking changes, the server exposes a minimum supported version; the app shows a forced update screen, ideally after the outbox has drained, or keeps the old endpoint alive until telemetry shows old clients are gone. Contract tests in CI that replay recorded payloads from each supported version catch accidental breaks.

### Q12. A user edits a record offline that was deleted on the server. What happens?

It depends on the agreed rule, and the interview answer is to name the options and choose per entity. **Delete wins**: the pull delivers a tombstone, the client deletes the local record and drops its pending edits, and optionally tells the user ("This task was deleted by Alex"). Simple and predictable; risks losing a meaningful edit. **Edit resurrects**: the push of the edit recreates the record on the server, which suits personal data where an accidental delete on another device should be recoverable. **Ask or archive**: move the edited record to a "conflicts" or "recovered" area.

Mechanically, the client sees it in one of two ways: the pull's tombstone arrives first, or the push fails for that entity (a 404 or 410, or a conflict whose server copy is a tombstone). Both paths must lead to the same rule, or behaviour depends on timing. Tombstones on the server must be retained long enough for offline clients to see them, otherwise a client returning after months can resurrect deleted data by accident.

### Q13. How do you test offline behaviour?

At several levels. **Unit tests** of the sync engine against a fake transport with fault injection: fail before processing, fail after processing (lost response), 409 with a server copy, permanent 422, expired token, slow responses. Assert convergence and no duplicates, using an in-memory database. **Crash and resume tests**: inject an error after each step, restart the engine with the same database, and check the final state equals the no-failure run. **Property-based tests** for merge functions with random base, local and remote values.

**Manual and device testing** with the Network Link Conditioner (Settings › Developer on device, or the Mac preference pane), using profiles like Very Bad Network and 100% Loss, because airplane mode only tests the easy case of no network at all. Test transitions: going offline mid-upload, Wi-Fi to cellular, captive portals, the app killed during sync, the device locked during background refresh. Finally **observability in production**: outbox depth, age of the oldest pending entry, conflict and rejection rates, sync duration. Those metrics catch problems no test anticipated.

### Q14. Design offline support for a field-service app where technicians complete inspections in basements with no signal.

Clarify first: how many records per technician, attachments (photos), how long offline (hours or days), who else edits the same job, and what must never happen (two technicians closing the same job, losing photos).

Design: the app downloads the day's jobs, checklists and reference data in the morning (on Wi-Fi, with a `BGProcessingTask` overnight as a fallback). All data lives in a local database: SwiftData or GRDB, with Data Protection that allows background access. Each inspection answer writes the entity and an outbox entry in one transaction; photos are written to Application Support immediately, excluded from backup only once uploaded (until then they are the only copy), referenced by outbox entries and uploaded with a background `URLSession` from files, resumable. The sync engine pushes in order with idempotency keys, then pulls job changes with a delta token. Conflicts: checklist answers merge field-level, job status is server authority (a job reassigned by dispatch wins, and the technician is told), signatures and photos are append-only so they never conflict. The UI shows per-job sync status and a global "3 items waiting to upload" indicator. Observability: outbox depth and age per device, so support can see a technician whose data has not synced for a day.

> [!SENIOR]
> Call out the human side: technicians will force-quit the app, run out of storage and change phones. Show storage warnings before photos fail, block sign-out while the outbox is not empty, and give support a way to export the outbox for recovery. Those decisions prevent more data loss than any merge algorithm.

### Q15. How do you show sync state to users without making them anxious?

Show as little as possible, and only what lets the user act. Most changes should feel saved because they are saved locally; a spinner per row for pending sync teaches users the app is unreliable. Useful signals: a quiet global indicator when offline ("Offline: changes will sync when you're back online"), an inline marker on items that failed permanently with a clear action, a "last updated" time for data that may be stale from the server (prices, availability), and explicit blocking states for actions that genuinely require the server (payment, publishing).

Behind the UI, keep precise per-record status in the database (pending, synced, failed with reason) so you can change presentation without changing the engine. For collaborative contexts, show who changed what after a merge. And measure: if many users see failed states, the problem is the engine or the API contract, not the copy.

## Problem solving

### Problem 1: Three-way merge with conflict reporting

Write a generic three-way merge for records whose fields are exposed as a dictionary of `String: String`, returning the merged record and the list of fields where both sides changed the same field to different values. Same-field conflicts resolve to the remote value.

#### Solution

```swift
struct MergeResult: Equatable, Sendable {
    let merged: [String: String]
    let conflicts: [String]
}

func threeWayMerge(base: [String: String], local: [String: String], remote: [String: String]) -> MergeResult {
    var merged: [String: String] = [:]
    var conflicts: [String] = []
    let keys = Set(base.keys).union(local.keys).union(remote.keys)

    for key in keys.sorted() {
        let b = base[key], l = local[key], r = remote[key]
        switch (l == b, r == b) {
        case (true, true): merged[key] = b                    // nobody changed it
        case (false, true): merged[key] = l                   // only local changed (nil means deleted)
        case (true, false): merged[key] = r                   // only remote changed
        case (false, false):
            if l != r { conflicts.append(key) }               // both changed, differently
            merged[key] = r                                   // tie-break: server wins
        }
    }
    return MergeResult(merged: merged, conflicts: conflicts)
}

// threeWayMerge(base:   ["title": "Plan", "owner": "ana", "due": "mon"],
//               local:  ["title": "Q3 plan", "owner": "ana", "due": "tue"],
//               remote: ["title": "Plan", "owner": "ben", "due": "wed"])
// merged: title "Q3 plan" (local), owner "ben" (remote), due "wed" (conflict, remote wins)
// conflicts: ["due"]
```

Assigning `nil` to a dictionary key removes it, so field deletions merge naturally. Sorting keys makes the conflict list deterministic for tests. The conflict list is what you log and, for important fields, surface to the user.

### Problem 2: Debounced, single-flight sync trigger

Local writes should trigger a sync, but a burst of ten edits in two seconds must produce one sync, and a sync already running must not be duplicated. Write a small actor for this.

#### Solution

```swift
actor SyncScheduler {
    private let action: @Sendable () async -> Void
    private let delay: Duration
    private var pending: Task<Void, Never>?

    init(delay: Duration = .seconds(2), action: @escaping @Sendable () async -> Void) {
        self.delay = delay
        self.action = action
    }

    /// Call after every local write. Restarts the timer; only the last call in a burst fires.
    func schedule() {
        pending?.cancel()
        pending = Task {
            do { try await Task.sleep(for: delay) } catch { return }   // cancelled by a newer call
            guard !Task.isCancelled else { return }                    // replaced just as it woke up
            pending = nil                                              // a newer call must not cancel a running sync
            await action()
        }
    }

    /// For foreground and push triggers: skip the debounce.
    func now() async {
        pending?.cancel()
        pending = nil
        await action()
    }
}

// let scheduler = SyncScheduler { try? await engine.sync() }
// After a write: await scheduler.schedule()
```

Debouncing lives here; single-flight lives in `SyncEngine.sync()`, which folds concurrent requests into the running pass and runs once more if needed. Keeping the two concerns separate makes each easy to test: inject a short delay and a counting action, call `schedule()` ten times, and assert the action ran once.

## Recap

- Offline-first: the local database is the UI's source of truth; the network is reconciled in the background by a sync engine.
- The outbox pattern solves the dual write problem: entity change and outbox entry in one local transaction, sent in order, deleted on acknowledgement.
- Idempotency keys are generated at edit time and reused on every retry; client-generated UUIDs make creates naturally idempotent.
- Pull with an opaque delta token over a monotonic change log, store the token with the applied page, use tombstones, and fall back to a merging full resync on expiry.
- Detect conflicts with base versions or ETags; resolve per entity and field: last-write-wins, server authority, three-way merge, domain rules or CRDTs.
- Optimistic UI is free with a local source of truth; rollback only on permanent rejection, using the stored base.
- iOS background triggers (refresh tasks, processing tasks, silent pushes, background sessions, continued processing on iOS 26) are opportunities, not schedules; sync on foreground and make the engine single-flight and resumable.
- Version payloads and APIs, keep tolerant readers, and never drop unsent work in migrations.
- Test with fault-injecting fakes, crash and resume tests, merge property tests and the Network Link Conditioner, and monitor outbox depth in production.
