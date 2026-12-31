---
title: Core Data
summary: The Core Data stack from the model to the SQLite file, faulting, contexts and their queues, merging, batch operations, migrations including staged migration, persistent history, CloudKit and performance.
level: advanced
tags: [ios, core-data, persistence, sqlite, concurrency, migration, cloudkit, performance]
checked: 2026-12-23
---

## Overview

Core Data is Apple's object graph and persistence framework. It is not a database: it manages a graph of objects in memory, tracks changes, enforces relationships and validation, supports undo, and can persist that graph to SQLite. SwiftData (iOS 17+) is built on the same engine, so even teams that never write `NSManagedObjectContext` inherit its behaviour.

Interviewers still ask about Core Data because large, long-lived apps run on it, and because its concurrency rules are a good test of whether you understand thread confinement. The classic questions: what is a fault, why does accessing an object from the wrong queue crash only sometimes, how do two contexts see each other's changes, how do you import 100,000 rows without freezing the UI, what qualifies for lightweight migration, and why does a widget writing to the same store not update the app. Senior questions add persistent history, CloudKit constraints, staged migrations (iOS 17) and fitting Core Data into Swift 6 strict concurrency.

## How it works under the hood

### The stack

```mermaid
flowchart TB
  View["viewContext: main queue"] --> PSC["NSPersistentStoreCoordinator: row cache"]
  BG1["Background context: private queue"] --> PSC
  BG2["Import context: private queue"] --> PSC
  PSC --> Store["NSPersistentStore: SQLite file plus WAL"]
  Model["NSManagedObjectModel: compiled .momd"] --> PSC
  Container["NSPersistentContainer"] -.->|"creates and owns"| PSC
  Container -.-> View
```

- **`NSManagedObjectModel`**: the schema (entities, attributes, relationships, fetch indexes, constraints), compiled from `.xcdatamodeld` into a `.momd` bundle. Each model version has a version hash per entity, which is how Core Data decides whether a store needs migration.
- **`NSPersistentStoreCoordinator`**: mediates between contexts and stores. It holds a **row cache** of recently fetched raw values, so firing a fault often does not hit SQLite. For SQLite stores it keeps a connection pool, so several contexts can read at the same time while writes go one at a time.
- **`NSPersistentStore`**: usually SQLite (in WAL journal mode by default, so you get `.sqlite`, `-wal` and `-shm` files), sometimes in-memory or binary. Copying only the `.sqlite` file for a backup loses recent changes still in the WAL.
- **`NSManagedObjectContext`**: a scratchpad and unit of work. It owns managed objects, tracks inserts, updates and deletes, validates and propagates relationship changes, supports undo, and pushes changes to its parent (the coordinator or another context) on `save()`.
- **`NSPersistentContainer`** (iOS 10+) wires all of this up: `loadPersistentStores`, a main-queue `viewContext`, `newBackgroundContext()` and `performBackgroundTask(_:)`.

### Managed objects, uniquing and faults

Within one context there is at most one managed object per `NSManagedObjectID` (**uniquing**), so two fetches return the same instance and identity comparisons work.

A **fault** is a managed object whose property values are not loaded yet. It knows its entity and object ID, nothing more. Fetch requests return faults by default (`returnsObjectsAsFaults = true`) and to-many relationships are faults too. Accessing any persistent property **fires** the fault: Core Data looks in the coordinator's row cache and, if needed, runs SQL to fill the object. Faulting keeps the number of realised objects proportional to what you touch. By default the fetch still reads every matching row into the row cache, so a list of 50,000 rows is only cheap together with `fetchBatchSize`.

You can turn a realised object back into a fault with `context.refresh(object, mergeChanges: false)` to release memory during long imports, or call `context.reset()` to drop everything. Firing a fault for an object deleted in the store by someone else raises an exception unless `shouldDeleteInaccessibleFaults` (default true) replaces it with a deleted placeholder.

New objects have **temporary** object IDs until the first save. A temporary ID passed to another context is useless; call `obtainPermanentIDs(for:)` or save first.

### Contexts and queues

Every context is bound to one queue at creation: `.mainQueueConcurrencyType` (the `viewContext`) or `.privateQueueConcurrencyType` (background contexts). All access to a context **and its managed objects** must happen on that queue:

- `perform { }` enqueues a block asynchronously. The async version, `try await context.perform { }` (iOS 15+), returns the block's value.
- `performAndWait { }` runs the block synchronously on the context's queue and is reentrant. Use it sparingly; on the main queue it blocks the UI.
- For the `viewContext`, being on the main thread (or main actor) is enough.

Managed objects are not thread-safe and not `Sendable`. `NSManagedObjectID` is immutable and thread-safe: pass IDs across queues and re-fetch with `context.object(with:)` or `existingObject(with:)` on the other side. Launch with `-com.apple.CoreData.ConcurrencyDebug 1` to crash immediately on any cross-queue access; without it, violations corrupt state silently or crash rarely.

### How contexts see each other's changes

When a context saves, its changes go to its parent. Sibling contexts attached to the same coordinator do not update automatically; they hold stale snapshots until they refetch or merge. Two mechanisms connect them:

- `viewContext.automaticallyMergesChangesFromParent = true`: the `viewContext` listens for saves from other contexts on the same coordinator and merges them on the main queue, which updates objects and fires `NSFetchedResultsController` and SwiftUI `@FetchRequest` updates.
- Manual merging with `mergeChanges(fromContextDidSave:)` from a `NSManagedObjectContextDidSave` notification, or `NSManagedObjectContext.mergeChanges(fromRemoteContextSave:into:)` with object ID dictionaries (used after batch operations).

Changes made in **another process** (a widget or share extension) or by **batch requests** never go through a context, so neither mechanism sees them on its own. That is what persistent history tracking solves.

### Merge policies and conflicts

Core Data uses optimistic locking. When a context saves an object whose row changed in the store since the context loaded it, there is a conflict. The context's `mergePolicy` decides:

| Merge policy | Outcome |
| --- | --- |
| `NSErrorMergePolicy` (default) | Save fails with conflict details in the error |
| `NSMergeByPropertyObjectTrumpMergePolicy` | Per property: in-memory changes win, other store values kept |
| `NSMergeByPropertyStoreTrumpMergePolicy` | Per property: store values win over in-memory changes |
| `NSOverwriteMergePolicy` | The whole in-memory object overwrites the store |
| `NSRollbackMergePolicy` | In-memory changes to conflicting objects are discarded |

Unique constraints (entity-level, iOS 9+) also resolve through the merge policy: with an object-trump policy, inserting an object whose constrained attribute matches an existing row becomes an update (upsert).

### Batch requests

`NSBatchInsertRequest` (iOS 13+), `NSBatchUpdateRequest` and `NSBatchDeleteRequest` run SQL directly against the store. They are orders of magnitude faster for bulk work because no managed objects are created, but they bypass contexts: no validation, no change tracking in memory, and contexts holding the affected objects are stale until you merge the returned object IDs or process persistent history. Batch insert honours unique constraints and the context's merge policy, so it can upsert.

### Migrations

Each model version produces entity version hashes. At load time, if the store's metadata does not match the current model, Core Data migrates.

- **Lightweight (inferred) migration**: Core Data infers a mapping model for additive and simple changes (add an attribute that is optional or has a default, remove an attribute, make an attribute optional, rename with a renaming identifier, add a relationship, add an entity, some changes in inheritance). `NSPersistentContainer` enables it by default (`shouldMigrateStoreAutomatically` and `shouldInferMappingModelAutomatically`). It is often performed in place inside SQLite and is fast.
- **Heavyweight migration**: a custom `.xcmappingmodel` with `NSEntityMigrationPolicy` subclasses, for transformations such as splitting an attribute or changing types. It loads source and destination objects into memory and can be slow and memory-hungry on big stores.
- **Staged migration** (iOS 17+): `NSStagedMigrationManager` with an ordered list of stages, each `NSLightweightMigrationStage` or `NSCustomMigrationStage` with `willMigrateHandler` and `didMigrateHandler` closures that run code with a context between model versions. It replaces most heavyweight mapping models: decompose a complex change into lightweight steps and run small pieces of data-fixing code between them.

### Persistent history tracking

With `NSPersistentHistoryTrackingKey` enabled, the store records every transaction (who wrote it, which objects changed). Any process can ask "what changed since this token?" with `NSPersistentHistoryChangeRequest.fetchHistory(after:)`, merge those changes into its contexts, and store the new token. With `NSPersistentStoreRemoteChangeNotificationPostOptionKey`, the coordinator posts `NSPersistentStoreRemoteChange` for every write to the store, including writes from another process or a batch request, and your own saves. You must periodically purge old history with `deleteHistory(before:)` once every consumer (app, widget, extension) has processed it. Set `transactionAuthor` on contexts so you can skip your own transactions.

### CloudKit

`NSPersistentCloudKitContainer` (iOS 13+) mirrors a store to a CloudKit private database (and shared and public databases in later releases, with sharing from iOS 15). It relies on persistent history to know what to export, imports remote changes in the background, and posts events you can observe. The model must follow CloudKit's rules:

- No unique constraints.
- All relationships optional, and every relationship has an inverse.
- No `Deny` delete rule.
- Attributes optional or with a default value.
- No ordered relationships.
- Schema changes are additive once the schema is deployed to production.

Sync is eventually consistent and conflict resolution is last writer wins per record, so it is a good fit for personal data, not for collaborative data with strong invariants. Run `initializeCloudKitSchema()` in development to create the CloudKit schema, then deploy it in the CloudKit console.

### Performance levers

- `fetchBatchSize` (for example 20 to 50) on list fetches: Core Data fetches IDs for all matches, then loads objects in batches as you access them.
- `relationshipKeyPathsForPrefetching` to avoid one query per row when each cell shows a related object (the N+1 problem).
- `propertiesToFetch` with `.dictionaryResultType` for read-only aggregates; `count(for:)` instead of fetching to count; `NSExpression` aggregates for sums.
- Fetch indexes in the model for attributes you filter or sort on.
- Avoid fetching inside loops; fetch once with an `IN` predicate.
- Derived attributes (iOS 13+) for denormalised values such as counts, computed by SQLite on save.
- `-com.apple.CoreData.SQLDebug 1` prints the SQL and timings; the Core Data instruments show fetches, faults and saves.

## Code examples

### A persistence controller set up for real apps

```swift
import CoreData

final class PersistenceController: @unchecked Sendable {
    // The container is fully configured in init and only read afterwards.
    static let shared = PersistenceController()
    let container: NSPersistentContainer

    init(inMemory: Bool = false) {
        container = NSPersistentContainer(name: "Model")
        let description = container.persistentStoreDescriptions.first!
        if inMemory {
            description.url = URL(fileURLWithPath: "/dev/null")
        } else {
            // Shared container so a widget or extension can open the same store.
            let groupURL = FileManager.default
                .containerURL(forSecurityApplicationGroupIdentifier: "group.com.example.app")!
            description.url = groupURL.appendingPathComponent("Model.sqlite")
        }
        description.setOption(true as NSNumber, forKey: NSPersistentHistoryTrackingKey)
        description.setOption(true as NSNumber, forKey: NSPersistentStoreRemoteChangeNotificationPostOptionKey)

        container.loadPersistentStores { _, error in
            if let error { fatalError("Store failed to load: \(error)") } // report and recover in production
        }

        let viewContext = container.viewContext
        viewContext.automaticallyMergesChangesFromParent = true
        // NSMergePolicy's class properties: the global NSMerge... variables can fail Swift 6 concurrency checks.
        viewContext.mergePolicy = NSMergePolicy.mergeByPropertyStoreTrump  // UI never overrides fresher data
        viewContext.transactionAuthor = "app.ui"
        viewContext.name = "viewContext"
    }

    func newImportContext() -> NSManagedObjectContext {
        let context = container.newBackgroundContext()
        context.mergePolicy = NSMergePolicy.mergeByPropertyObjectTrump     // imports upsert
        context.transactionAuthor = "app.import"
        context.undoManager = nil                                          // nil by default on iOS; keep it that way
        return context
    }
}
```

### Passing object IDs, not objects

```swift
import CoreData

@objc(Article)
final class Article: NSManagedObject {
    @NSManaged var id: UUID
    @NSManaged var title: String
    @NSManaged var isRead: Bool
}

struct ArticleSummary: Sendable, Identifiable {
    let id: UUID
    let title: String
    let objectID: NSManagedObjectID
}

func markRead(_ objectID: NSManagedObjectID, in container: NSPersistentContainer) async throws {
    let context = container.newBackgroundContext()
    try await context.perform {
        // Re-fetch on this context's queue; the ID is safe to send across queues.
        guard let article = try context.existingObject(with: objectID) as? Article else { return }
        article.isRead = true
        try context.save()   // viewContext merges automatically
    }
}

func loadSummaries(in container: NSPersistentContainer) async throws -> [ArticleSummary] {
    let context = container.newBackgroundContext()
    return try await context.perform {
        let request = NSFetchRequest<Article>(entityName: "Article")
        request.sortDescriptors = [NSSortDescriptor(key: "title", ascending: true)]
        request.fetchBatchSize = 50
        // Map to Sendable values inside perform; never return managed objects.
        return try context.fetch(request).map {
            ArticleSummary(id: $0.id, title: $0.title, objectID: $0.objectID)
        }
    }
}
```

### Fast import with NSBatchInsertRequest

```swift
import CoreData

struct ArticleDTO: Decodable, Sendable {
    let id: UUID
    let title: String
}

func importArticles(_ dtos: [ArticleDTO], controller: PersistenceController) async throws {
    let context = controller.newImportContext()
    try await context.perform {
        var index = 0
        // The entity has a unique constraint on `id`, so with object-trump this upserts.
        let request = NSBatchInsertRequest(entity: Article.entity()) { (row: NSMutableDictionary) -> Bool in
            guard index < dtos.count else { return true }   // true means "done"
            row["id"] = dtos[index].id
            row["title"] = dtos[index].title
            // No `isRead` here: writing false would mark read articles unread on every import.
            // The model's default value covers new rows.
            index += 1
            return false
        }
        request.resultType = .objectIDs
        let result = try context.execute(request) as? NSBatchInsertResult
        let ids = result?.result as? [NSManagedObjectID] ?? []

        // Batch requests bypass contexts: tell the viewContext what changed. An upsert also changes
        // existing rows, and an FRC reloads those only if they are listed as updated.
        NSManagedObjectContext.mergeChanges(
            fromRemoteContextSave: [NSInsertedObjectsKey: ids, NSUpdatedObjectsKey: ids],
            into: [controller.container.viewContext]
        )
    }
}
```

With persistent history and remote change notifications enabled, you can skip the manual merge and let the history processor pick up the transaction instead. Do one or the other, not both.

### Processing persistent history from extensions

```swift
import CoreData

/// All mutable state is touched only inside `context.perform`, which serialises access.
final class HistoryProcessor: @unchecked Sendable {
    private let context: NSManagedObjectContext
    private let viewContext: NSManagedObjectContext
    private var lastToken: NSPersistentHistoryToken?

    init(container: NSPersistentContainer) {
        context = container.newBackgroundContext()
        viewContext = container.viewContext
        lastToken = Self.loadToken()
    }

    func processNewHistory() async throws {
        try await context.perform { [self] in
            let request = NSPersistentHistoryChangeRequest.fetchHistory(after: lastToken)
            let result = try context.execute(request) as? NSPersistentHistoryResult
            let all = result?.result as? [NSPersistentHistoryTransaction] ?? []
            guard let newest = all.last?.token else { return }

            var inserted: [NSManagedObjectID] = [], updated: [NSManagedObjectID] = [], deleted: [NSManagedObjectID] = []
            for transaction in all where transaction.author != "app.ui" {   // skip our own UI saves
                for change in transaction.changes ?? [] {
                    switch change.changeType {
                    case .insert: inserted.append(change.changedObjectID)
                    case .update: updated.append(change.changedObjectID)
                    case .delete: deleted.append(change.changedObjectID)
                    @unknown default: break
                    }
                }
            }
            // Thread-safe: performs the merge on each target context's own queue.
            NSManagedObjectContext.mergeChanges(
                fromRemoteContextSave: [NSInsertedObjectsKey: inserted,
                                        NSUpdatedObjectsKey: updated,
                                        NSDeletedObjectsKey: deleted],
                into: [viewContext]
            )
            lastToken = newest            // advance past every transaction, ours included
            Self.save(newest)
        }
    }

    private static func loadToken() -> NSPersistentHistoryToken? {
        guard let data = UserDefaults(suiteName: "group.com.example.app")?.data(forKey: "historyToken") else { return nil }
        return try? NSKeyedUnarchiver.unarchivedObject(ofClass: NSPersistentHistoryToken.self, from: data)
    }

    private static func save(_ token: NSPersistentHistoryToken) {
        let data = try? NSKeyedArchiver.archivedData(withRootObject: token, requiringSecureCoding: true)
        UserDefaults(suiteName: "group.com.example.app")?.set(data, forKey: "historyToken")
    }
}

// Trigger: for await _ in NotificationCenter.default.notifications(named: .NSPersistentStoreRemoteChange) { ... }
```

Each target (app, widget, extension) keeps its own token key. Purge old history on a schedule with `NSPersistentHistoryChangeRequest.deleteHistory(before:)` once every consumer's token has moved past it.

### NSFetchedResultsController with a diffable data source

```swift
import CoreData
import UIKit

final class ArticlesViewController: UITableViewController, @MainActor NSFetchedResultsControllerDelegate {
    private var frc: NSFetchedResultsController<Article>!
    private var dataSource: UITableViewDiffableDataSource<String, NSManagedObjectID>!
    var context: NSManagedObjectContext!

    override func viewDidLoad() {
        super.viewDidLoad()
        dataSource = UITableViewDiffableDataSource(tableView: tableView) { [weak self] table, indexPath, objectID in
            let cell = table.dequeueReusableCell(withIdentifier: "cell", for: indexPath)
            let article = self?.context.object(with: objectID) as? Article
            var content = cell.defaultContentConfiguration()
            content.text = article?.title
            cell.contentConfiguration = content
            return cell
        }

        let request = NSFetchRequest<Article>(entityName: "Article")
        request.sortDescriptors = [NSSortDescriptor(key: "title", ascending: true)]
        request.fetchBatchSize = 30
        frc = NSFetchedResultsController(fetchRequest: request, managedObjectContext: context,
                                         sectionNameKeyPath: nil, cacheName: nil)
        frc.delegate = self
        try? frc.performFetch()
    }

    func controller(_ controller: NSFetchedResultsController<any NSFetchRequestResult>,
                    didChangeContentWith snapshot: NSDiffableDataSourceSnapshotReference) {
        let typed = snapshot as NSDiffableDataSourceSnapshot<String, NSManagedObjectID>
        dataSource.apply(typed, animatingDifferences: view.window != nil)
    }
}
```

### Staged migration (iOS 17+)

```swift
import CoreData

func makeStagedMigrationManager() -> NSStagedMigrationManager {
    // Checksums come from NSManagedObjectModel.versionChecksum or the Xcode build log.
    // File URLs: with names for both versions, Core Data stops with "Duplicate version checksums".
    let models = Bundle.main.url(forResource: "Model", withExtension: "momd")!
    let v1 = NSManagedObjectModelReference(fileURL: models.appending(path: "Model.mom"), versionChecksum: "V1_CHECKSUM")
    let v2 = NSManagedObjectModelReference(fileURL: models.appending(path: "Model 2.mom"), versionChecksum: "V2_CHECKSUM")

    // v1 -> v2: add `normalizedTitle`, then backfill it in code.
    let addAndBackfill = NSCustomMigrationStage(migratingFrom: v1, to: v2)
    addAndBackfill.didMigrateHandler = { manager, _ in
        guard let context = manager.container?.newBackgroundContext() else { return }
        try context.performAndWait {
            let request = NSFetchRequest<NSManagedObject>(entityName: "Article")
            request.fetchBatchSize = 500
            for article in try context.fetch(request) {
                let title = article.value(forKey: "title") as? String ?? ""
                article.setValue(title.lowercased(), forKey: "normalizedTitle")
            }
            try context.save()
        }
    }
    return NSStagedMigrationManager([addAndBackfill])
}

// Before loadPersistentStores:
// description.setOption(makeStagedMigrationManager(), forKey: NSPersistentStoreStagedMigrationManagerOptionKey)
```

## Pitfalls and interview traps

> [!TRAP]
> "It works in testing, so the threading is fine." Cross-queue access to a managed object often works by luck and fails rarely in production. Always run debug builds with `-com.apple.CoreData.ConcurrencyDebug 1`, which turns every violation into an immediate crash.

> [!TRAP]
> "I'll pass the managed object to the background task." Managed objects belong to their context's queue. Pass the `NSManagedObjectID` (after a save, so it is permanent) and re-fetch on the other side.

> [!WARNING]
> Batch insert, update and delete requests bypass every context. Without merging the returned object IDs or processing history, the UI keeps showing deleted rows or old values, and later saves can conflict.

> [!TRAP]
> "Lightweight migration handles renames automatically." Only if you set the **renaming identifier** in the new model version to the old name. Otherwise Core Data sees a deletion and an addition and the data in that attribute is lost.

> [!WARNING]
> Copying only `Model.sqlite` for backup or debugging misses everything in the `-wal` file. Use `NSPersistentStoreCoordinator.replacePersistentStore` or `migratePersistentStore` to copy stores safely.

> [!TRAP]
> "`automaticallyMergesChangesFromParent` will pick up my widget's writes." It only merges saves from contexts on the same coordinator in the same process. Another process needs persistent history tracking and remote change notifications.

> [!WARNING]
> A parent-child context chain where the child saves "into" the main context means every background save does work on the main queue. Prefer sibling contexts on the coordinator for background work.

## Interview questions

### Q1. Explain the Core Data stack.

The **model** (`NSManagedObjectModel`) is the schema compiled from the `.xcdatamodeld`. The **persistent store coordinator** connects the model to one or more **persistent stores**, usually SQLite, and keeps a row cache. **Managed object contexts** sit on top: each is a scratchpad that holds managed objects, tracks changes, validates, maintains inverse relationships, supports undo and pushes changes down on save. `NSPersistentContainer` creates the stack, loads stores, exposes a main-queue `viewContext` and creates private-queue background contexts.

The key mental model is that the context is a unit of work over an object graph, not a database connection. Nothing reaches disk until `save()`, and a save writes the whole set of changes atomically. Multiple contexts on one coordinator are independent snapshots of the same store, which is what makes concurrency possible and also why merging is a topic of its own.

### Q2. What is a fault, and why does Core Data use them?

A fault is a managed object that has an identity (entity and object ID) but no loaded property values. Fetch results and to-many relationships come back as faults by default. When you access a persistent property, the fault fires: Core Data checks the coordinator's row cache and, if needed, runs SQL to populate the object.

Faulting keeps memory and I/O proportional to the data you actually touch. A list of 50,000 rows with a fetch batch size of 30 only realises the visible rows. The costs are hidden queries: touching a relationship for each cell triggers one fetch per cell (the N+1 problem), which you fix with `relationshipKeyPathsForPrefetching`. You can re-fault objects with `refresh(_:mergeChanges: false)` to free memory during long operations. And if a fault's row was deleted by another context, firing it yields a deleted placeholder or an exception, depending on `shouldDeleteInaccessibleFaults`.

### Q3. How do Core Data contexts relate to threads? When do you use perform versus performAndWait?

Each context is created with a concurrency type and owns a queue: the main queue for `viewContext`, a private serial queue for background contexts. Every access to the context and its managed objects must happen on that queue. For a private context, that means inside `perform` or `performAndWait`; for the `viewContext`, on the main thread.

`perform` schedules the block asynchronously and returns immediately; its async form `try await context.perform { ... }` returns the block's value and is what you use in modern code. `performAndWait` runs the block synchronously on the context's queue and blocks the caller until it finishes; it is reentrant, so nested calls on the same context do not deadlock. Use `performAndWait` only when a synchronous API forces you to, such as a migration handler, and never from the main thread for heavy work, because that blocks the UI exactly like doing it on the main context.

### Q4. What is wrong with this code?

```swift
let article = try viewContext.fetch(request).first!
Task.detached {
    let context = container.newBackgroundContext()
    await context.perform {
        article.isRead = true   // ❌
        try? context.save()
    }
}
```

The managed object belongs to the `viewContext` and is mutated on a background context's queue. That is a cross-queue access, and the background context is not even the object's owner, so `save()` on it saves nothing related to `article`. The change may silently go nowhere, corrupt the `viewContext`'s state, or crash. In Swift 6 mode, capturing a non-Sendable `NSManagedObject` that belongs to the main actor's `viewContext` in a detached task is also a compile error, which is the compiler catching this bug.

The fix: capture `article.objectID` (permanent, since it was fetched from the store), then inside `perform` call `context.existingObject(with:)`, mutate that instance and save. The `viewContext` receives the change through `automaticallyMergesChangesFromParent`. If the object was just inserted and not saved, its ID is temporary: save or call `obtainPermanentIDs(for:)` first.

### Q5. What does automaticallyMergesChangesFromParent do, and how do merge policies fit in?

When set on a context (typically `viewContext`), the context observes saves of other contexts that share its parent, either its parent context or, for a root context, the same coordinator, and merges the changes in on its own queue. Objects update, deleted objects are removed, and `NSFetchedResultsController` and `@FetchRequest` refresh. Without it, the view context keeps showing its old snapshot until you refetch or merge manually.

Merge policies are a different mechanism: they resolve conflicts at **save** time, when the store row changed since this context loaded the object, and they also resolve unique constraint violations. The default `NSErrorMergePolicy` fails the save, which is rarely what you want. A common setup is `NSMergeByPropertyStoreTrumpMergePolicy` on the view context, so a stale UI edit never overwrites fresher imported data on the same property, and `NSMergeByPropertyObjectTrumpMergePolicy` on import contexts, so server data wins and unique constraints upsert. Choose deliberately; it is your conflict resolution strategy.

### Q6. Parent-child contexts or sibling contexts on the coordinator?

A child context's parent is another context, and saving the child pushes changes into the parent in memory, not to disk. Children are useful as a **scratchpad**: an editing screen creates a child of the `viewContext`, the user edits, and Cancel throws the child away while Save pushes changes up and then saves the parent. That is clean and cheap.

For background work, prefer **sibling** contexts attached directly to the coordinator (`newBackgroundContext()`). A background child of the main context would push every save through the main queue, and fetches in a child go through the parent, which means main-queue work again. Siblings write to the store independently, and the `viewContext` merges via `automaticallyMergesChangesFromParent`. The cost of siblings is that conflicts are real and need merge policies, which a single main context with children avoids.

### Q7. When do you use batch insert, update and delete, and what are the caveats?

Use them for bulk operations where per-object work would be slow: importing thousands of records from a server, marking all messages read, deleting expired cache rows. They execute as SQL against the store and avoid creating managed objects, so memory stays flat and they are typically an order of magnitude or more faster.

Caveats: they bypass contexts, so no validation runs, no `willSave` hooks fire, and in-memory contexts are not informed. You must merge the result (request `.objectIDs` result type and call `NSManagedObjectContext.mergeChanges(fromRemoteContextSave:into:)`) or rely on persistent history with remote change notifications. Batch insert works on one entity at a time and cannot set relationships in that pass, so imports of related data usually batch-insert the parents, then the children with foreign key attributes, then link or use fetches by ID. Unique constraints plus an object-trump merge policy give you upserts, which makes server imports idempotent.

### Q8. How does NSFetchedResultsController work, and how do you use it with modern collection views?

An FRC executes a fetch request on a context, keeps the results, and observes that context's change notifications. When objects matching the request are inserted, deleted, updated or moved, it computes the difference and tells its delegate. It can group results into sections with `sectionNameKeyPath` and cache section info.

With diffable data sources, implement `controller(_:didChangeContentWith:)`, which delivers an `NSDiffableDataSourceSnapshotReference` of object IDs that you cast to `NSDiffableDataSourceSnapshot<String, NSManagedObjectID>` and apply. Item identifiers are object IDs, so an attribute change on an existing row keeps the same identifier; the delivered snapshot marks such rows as reloaded, so applying it shows in-place edits too. The FRC only sees changes in its context, so background saves must be merged into that context, usually through `automaticallyMergesChangesFromParent`. In SwiftUI, `@FetchRequest` and `@SectionedFetchRequest` are wrappers around the same machinery.

### Q9. What qualifies for lightweight migration, and what do you do when it does not?

Lightweight migration infers a mapping model for structural changes: adding an entity, adding an optional attribute or one with a default value, removing attributes or entities, making a non-optional attribute optional, renaming entities and attributes with a renaming identifier, and adding relationships. `NSPersistentContainer` enables it by default, and for SQLite it often runs in place quickly.

For anything that needs data transformation, such as splitting `fullName` into two attributes or changing a string to a number, the old answer was a heavyweight migration with a mapping model and `NSEntityMigrationPolicy`, which loads objects into memory and can be slow. Since iOS 17 the better answer is **staged migration**: break the change into lightweight stages, add an intermediate model version, and run custom code in a `NSCustomMigrationStage`'s `willMigrateHandler` or `didMigrateHandler` to transform data between stages. Whatever you choose, keep every model version in the bundle, test migrating real stores from every shipped version, and keep migration off the main thread at launch for large stores, with UI for progress.

### Q10. A widget writes to the shared store, but the app does not show the change until relaunch. Why, and how do you fix it?

The widget runs in another process with its own coordinator and contexts. The app's `automaticallyMergesChangesFromParent` only reacts to saves in the app's own process, so the app's `viewContext` keeps its old snapshot.

Enable persistent history tracking and remote change notifications on the store description in both processes. The app observes `NSPersistentStoreRemoteChange`, fetches history after its last stored token, filters out its own transactions by `transactionAuthor`, merges each transaction's `objectIDNotification()` into the `viewContext`, and persists the new token, typically in a shared `UserDefaults` suite. Periodically delete history older than the oldest token any target still needs. The same mechanism makes batch requests visible to contexts and is what `NSPersistentCloudKitContainer` uses internally, so it is worth setting up from day one even before you need it.

### Q11. What constraints does NSPersistentCloudKitContainer put on your model?

CloudKit records do not support some Core Data features, so the model must avoid them: no unique constraints, every relationship optional with an inverse, no `Deny` delete rule, attributes optional or with defaults, no ordered relationships. Once the CloudKit schema is promoted to production, changes must be additive: you can add fields and record types but not delete or rename them, so plan models with that in mind.

Behaviourally, sync is asynchronous and eventually consistent, conflict resolution is effectively last writer wins per record, and you get no server-side logic. That suits personal, single-user data such as notes, settings and history. It does not suit shared data with invariants, such as inventory counts. Because unique constraints are unavailable, deduplication after sync (two devices created "the same" default record) is your job, usually by processing persistent history and merging duplicates deterministically.

### Q12. A list backed by Core Data with 50,000 rows scrolls badly. How do you find and fix the problem?

Measure first. Turn on `-com.apple.CoreData.SQLDebug 1` and use the Core Data and Time Profiler instruments to see how many fetches, how much fault firing and where main-thread time goes.

Common fixes: set `fetchBatchSize` so only visible rows are realised; add `relationshipKeyPathsForPrefetching` when cells show related objects, which removes one query per cell; add fetch indexes for the sort and predicate attributes; avoid computed properties in cells that touch to-many relationships (use derived attributes for counts); keep images and large blobs out of the row (external storage or files); and make sure heavy imports happen on background contexts with merges in batches, so the `viewContext` is not saving and merging huge change sets on every scroll. If the `viewContext` has accumulated thousands of realised objects, consider `refreshAllObjects()` at a quiet moment. Finally check that cell configuration does not run a fetch each time.

### Q13. Is Core Data a database?

No. Core Data is an object graph management and persistence framework. Its job is to manage a graph of model objects in memory: change tracking, relationship maintenance with inverses and delete rules, validation, undo and redo, faulting and uniquing. Persistence is one of its features, usually backed by SQLite.

That distinction explains its behaviour. You do not write SQL; you express fetches with predicates that Core Data translates. Saves are units of work that may touch many rows. You get object identity within a context. And you pay costs a raw database would not: objects must be loaded into memory to change them (except batch requests), and all access is constrained to context queues. When you truly need a database, with complex joins, full-text search, aggregate queries, or SQL you control, SQLite with a library such as GRDB is often the better tool.

### Q14. How do you use Core Data safely with Swift 6 strict concurrency?

Treat contexts as the isolation domain and keep managed objects inside them. Do all work in `try await context.perform { }`, and only let `Sendable` values cross the boundary: `NSManagedObjectID`s and plain value structs you map to inside the block. Never return a managed object from `perform`, and never capture one in a `Task`. Managed objects are not `Sendable`, so the compiler catches many of these mistakes, but not all, so keep `ConcurrencyDebug` on in debug builds.

UI code talks to the `viewContext` on the main actor, which matches its main-queue confinement. Background work lives in a repository that creates a fresh background context per operation or owns a long-lived one, and exposes async functions that return value types. Some Core Data types still need `@preconcurrency import CoreData` or `@unchecked Sendable` wrappers in places where Apple's annotations lag; keep those wrappers tiny and documented. For notifications, iterate `NotificationCenter.default.notifications(named:)` and extract IDs immediately rather than passing notification objects around.

### Q15. In 2026, would you start a new app on Core Data, SwiftData or something else?

It depends on constraints, and saying so with reasons is the senior answer. **SwiftData** is the default for a new SwiftUI app with a modest model, iOS 17 or later as minimum, and optional CloudKit sync: far less code, macros instead of model files, and `@Query` integration. **Core Data** is still the safer choice when you need features SwiftData does not expose well yet: fine-grained batch operations, `NSFetchedResultsController` in UIKit, mature staged migrations, sectioned fetches before iOS 27, derived attributes, or you support older OS versions. It also wins when the team already has deep Core Data experience. The two can share one store, so migrating gradually is possible.

**SQLite with GRDB** (or similar) fits apps whose data is relational and query-heavy, need full-text search, need precise control of SQL and performance, or share a schema with a server or an Android app. **Realm** is now a riskier bet for new projects since its sync service was deprecated. My usual recommendation: wrap persistence behind repository protocols regardless, so the choice can change without rewriting features.

> [!SENIOR]
> The best answers describe a migration path, not a one-time choice. For example: keep Core Data for the existing store, add new features on SwiftData models backed by the same SQLite file, move entities over one by one, and use persistent history so both layers see each other's writes.

## Problem solving

### Problem 1: Import 100,000 records without freezing the UI or exhausting memory

The server returns a paged feed of products. Each page has 2,000 items. Write an importer that upserts every page into Core Data on a background context, keeps memory flat, and lets the UI (an FRC on the `viewContext`) update once per page.

#### Solution

```swift
import CoreData

struct ProductDTO: Decodable, Sendable {
    let sku: String
    let name: String
    let priceCents: Int
}

protocol ProductPages: Sendable {
    func page(after cursor: String?) async throws -> (items: [ProductDTO], next: String?)
}

func importAllProducts(api: some ProductPages, controller: PersistenceController) async throws {
    let context = controller.newImportContext()        // object-trump merge policy, undo disabled
    var cursor: String?
    repeat {
        try Task.checkCancellation()
        let page = try await api.page(after: cursor)   // network happens off the context queue
        let items = page.items
        try await context.perform {
            var index = 0
            // `sku` has a unique constraint, so repeated imports update instead of duplicating.
            let insert = NSBatchInsertRequest(entityName: "Product") { (row: NSMutableDictionary) -> Bool in
                guard index < items.count else { return true }
                row["sku"] = items[index].sku
                row["name"] = items[index].name
                row["priceCents"] = items[index].priceCents
                index += 1
                return false
            }
            insert.resultType = .objectIDs
            let ids = (try context.execute(insert) as? NSBatchInsertResult)?.result as? [NSManagedObjectID] ?? []
            NSManagedObjectContext.mergeChanges(
                fromRemoteContextSave: [NSInsertedObjectsKey: ids, NSUpdatedObjectsKey: ids],   // an upsert is both
                into: [controller.container.viewContext]
            )
            context.reset()                            // drop anything the context cached
        }
        cursor = page.next
    } while cursor != nil
}
```

Why it works: batch inserts never create managed objects, so memory does not grow with the total count. The unique constraint plus object-trump policy makes the import idempotent, so a crash halfway and a restart cause no duplicates. The `viewContext` merges once per page, giving the FRC one diff per 2,000 rows instead of 100,000 individual changes. Network and Core Data work interleave without blocking the main actor, and cancellation is checked between pages.

### Problem 2: Make an editing screen cancellable

A form edits an existing `Article`. Cancel must discard all edits, Save must persist them, and the list behind the form must not show half-edited values while the form is open. Show how you would structure the contexts.

#### Solution

```swift
import CoreData
import SwiftUI

@MainActor
final class EditArticleModel: ObservableObject {
    let scratch: NSManagedObjectContext
    let article: Article

    init(articleID: NSManagedObjectID, viewContext: NSManagedObjectContext) throws {
        // A main-queue child of the viewContext: edits stay here until saved.
        scratch = NSManagedObjectContext(concurrencyType: .mainQueueConcurrencyType)
        scratch.parent = viewContext
        scratch.automaticallyMergesChangesFromParent = false   // the form should not shift under the user
        guard let object = try scratch.existingObject(with: articleID) as? Article else {
            throw CocoaError(.coreData)
        }
        article = object
    }

    func save() throws {
        if scratch.hasChanges { try scratch.save() }   // pushes into viewContext (memory only)
        // Checked separately, so a retry after a failed store save still persists.
        if let parent = scratch.parent, parent.hasChanges { try parent.save() }
    }

    func cancel() {
        scratch.rollback()                    // or simply discard the scratch context
    }
}

struct EditArticleView: View {
    @StateObject var model: EditArticleModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            TextField("Title", text: Binding(get: { model.article.title },
                                             set: { model.article.title = $0; model.objectWillChange.send() }))
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { model.cancel(); dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") {
                    do { try model.save(); dismiss() }
                    catch { print("Save failed: \(error)") }   // stay open; show an alert in a real app
                }
            }
        }
    }
}
```

The child context isolates in-progress edits, so the list on the `viewContext` never sees them. Save is two steps: child into parent, then parent to disk. Cancel throws the edits away without touching the store. `NSManagedObject` conforms to `ObservableObject`, so in a real app you can observe the article directly with `@ObservedObject` instead of the manual `objectWillChange` call.

## Recap

- Core Data is an object graph manager with persistence: model, coordinator with row cache, stores (SQLite plus WAL) and contexts as units of work.
- Faults are identity without data; they keep memory proportional to use, but hidden faulting causes N+1 queries. Use `fetchBatchSize` and prefetching.
- Every context and its objects are confined to one queue; use `perform` (async) and pass `NSManagedObjectID`s. Debug with `ConcurrencyDebug`.
- `automaticallyMergesChangesFromParent` merges in-process saves; merge policies resolve conflicts and unique constraints at save time.
- Batch requests are fast but bypass contexts: merge the returned IDs or process history.
- Lightweight migration covers structural changes; staged migration (iOS 17) replaces most heavyweight mapping models.
- Persistent history tracking connects extensions, batch requests and CloudKit; purge it once all consumers have caught up.
- CloudKit mirroring requires optional relationships with inverses, defaults or optional attributes, and no unique constraints.
- Choose Core Data, SwiftData or GRDB on constraints, and hide the choice behind repositories.
