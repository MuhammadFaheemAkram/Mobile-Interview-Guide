---
title: SwiftData
summary: How SwiftData's macros, containers and contexts map onto the Core Data engine, plus queries, predicates, indexes, inheritance, background work with ModelActor, migrations, CloudKit and the limits that matter.
level: advanced
tags: [ios, swiftdata, persistence, swiftui, modelactor, migration, cloudkit, macros]
checked: 2026-12-23
---

## Overview

SwiftData (iOS 17+) is Apple's Swift-first persistence framework. You declare models as plain Swift classes with the `@Model` macro, create a `ModelContainer`, read and write through a `ModelContext`, and let SwiftUI views observe data with `@Query`. Under the hood it runs on the Core Data engine and stores data in SQLite, which is why many Core Data ideas (contexts, faults, delete rules, merge behaviour, lightweight migration) reappear with new names.

Interviews about SwiftData test three things. First, whether you understand what the macros generate and how observation and persistence connect. Second, whether you can do background work correctly under Swift 6 concurrency, where models are not `Sendable` and `ModelActor` is the tool. Third, judgement: what SwiftData still does poorly, when you would choose Core Data or GRDB instead, and how features added since launch (`#Index` and `#Unique` and custom data stores in iOS 18, model inheritance in iOS 26, sectioned queries and `ResultsObserver` in iOS 27) change that answer.

## How it works under the hood

### The pieces

```mermaid
flowchart TB
  Model["@Model classes: schema from code"] --> Schema["Schema and VersionedSchema"]
  Schema --> Container["ModelContainer: Sendable, owns the store"]
  Config["ModelConfiguration: URL, in-memory, CloudKit, app group"] --> Container
  Container --> Main["mainContext: MainActor, autosave"]
  Container --> Actor["ModelActor context: background"]
  Main --> Query["@Query in SwiftUI views"]
  Container --> Store["Default store: Core Data and SQLite, or a custom DataStore"]
```

- **`@Model`** is a macro attached to a class. It adds conformance to `PersistentModel` and `Observable`, replaces each stored property with accessors that read and write through a backing data object bound to a context, and generates the schema metadata (`Schema.PropertyMetadata`) from your declarations. There is no `.xcdatamodeld`: the Swift code is the schema.
- **`ModelContainer`** (iOS 17+) describes and owns the persistent storage: the schema, one or more `ModelConfiguration`s (file location, in-memory, read-only, app group, CloudKit database) and an optional migration plan. It is `Sendable` and usually created once per app.
- **`ModelContext`** tracks changes to model instances, fetches, inserts, deletes and saves. It is **not** `Sendable`. `container.mainContext` is bound to the main actor and is what `@Query` and `@Environment(\.modelContext)` use.
- **`@Query`** is a SwiftUI property wrapper that runs a fetch on the environment's context and re-runs it when relevant changes are saved or made in that context, invalidating the view.

### What @Model generates

For each stored property the macro generates an accessor that calls into the model's backing data with observation registrar calls around it, so SwiftUI tracks reads like any `@Observable` type. Values are not loaded until accessed (like Core Data faults), and relationships are resolved lazily. Supported property types are value types that are `Codable` (stored as attributes or composite attributes), enums with `Codable` raw or associated values, collections of those, other `@Model` types (relationships), and optionals of all of them.

Attribute macros customise storage:

| Macro or option | Effect |
| --- | --- |
| `@Attribute(.unique)` | Unique constraint on one property; inserting a duplicate updates the existing row (upsert) |
| `@Attribute(.externalStorage)` | Large `Data` stored next to the database file instead of inside the row |
| `@Attribute(originalName: "old")` | Rename without losing data in lightweight migration |
| `@Attribute(.preserveValueOnDeletion)` | Keep the value in history tombstones after deletion (the history API needs iOS 18) |
| `@Transient` | Not persisted; must have a default value |
| `@Relationship(deleteRule:inverse:)` | Configure relationship delete rule and inverse |
| `#Unique<Model>([\.a, \.b])` (iOS 18) | Compound unique constraints |
| `#Index<Model>([\.a], [\.b, \.c])` (iOS 18) | Database indexes for faster filtering and sorting |

### Relationships and delete rules

Relationships are declared as properties of `@Model` types (to-one) or arrays of them (to-many). SwiftData infers inverses in many simple cases, but specify `inverse:` explicitly when there is more than one relationship between two types or when it matters for correctness. Delete rules:

| Rule | Deleting the owner... |
| --- | --- |
| `.nullify` (default) | Sets the inverse reference to `nil` on related objects |
| `.cascade` | Deletes related objects too |
| `.deny` | `save()` throws while related objects exist. Test it: on iOS 26 and 27, an owner whose to-many relationship names its `inverse:` is deleted anyway |
| `.noAction` | Leaves related objects untouched; you keep integrity |

Inserting a model with related models inserts the whole graph. Setting one side of a relationship updates the inverse automatically once both objects are in a context.

### Autosave

The main context has `autosaveEnabled = true`: it saves pending changes after UI events and lifecycle moments, such as the app going to the background, and periodically. That is convenient for simple apps and a source of surprise for larger ones: edits are persisted before the user taps Save, and errors from autosave are not surfaced to your code. For contexts you create yourself, including the one inside a `ModelActor`, call `try modelContext.save()` explicitly and do not rely on autosave. For edit-then-confirm flows, set `autosaveEnabled = false` on a dedicated context, or edit a value copy and write it back on Save.

### Predicates

`#Predicate` is a macro that turns a Swift closure into a `Predicate<Model>` value, a tree of `PredicateExpressions` built at compile time. The store translates that tree into SQL. Consequences:

- Only supported operations work: comparisons, boolean logic, arithmetic, optional handling with `??` and `flatMap`, collection operations such as `contains(where:)` and `allSatisfy`, string functions such as `localizedStandardContains`, `starts(with:)` and case-insensitive comparisons. You cannot call your own functions or computed properties, because they have no SQL translation.
- Captured values must be simple values captured before the predicate (capture `let now = Date.now` outside, not inside).
- Some predicates compile but fail at runtime when the store cannot translate them, so run each predicate through a real `fetch`, not only through `evaluate(_:)` on objects.
- iOS 17.4 added composition: a predicate can call another predicate's `evaluate(_:)`, so you can build filters from parts.

### Concurrency: ModelActor and identifiers

Models and `ModelContext` are not `Sendable`. `ModelContainer` and `PersistentIdentifier` are. So the pattern for background work is:

1. Create a `@ModelActor` actor from the container. The macro adds `modelContainer`, `modelExecutor`, a `modelContext` bound to the actor's executor, and `init(modelContainer:)`.
2. Pass `PersistentIdentifier`s or plain value DTOs into its methods, never model instances.
3. Inside the actor, get the model with `modelContext.model(for:)` or a `FetchDescriptor` (`model(for:)` does not check that the row still exists, and reading a deleted one crashes), mutate, and `save()`.
4. Return `PersistentIdentifier`s or `Sendable` value types to callers.

```mermaid
sequenceDiagram
  participant UI as "View on MainActor"
  participant MA as "ImportActor ModelActor"
  participant DB as "SQLite store"
  UI->>MA: "import DTOs, Sendable values"
  MA->>DB: "fetch existing by id, upsert, save"
  MA-->>UI: "return identifiers or counts"
  DB-->>UI: "main context sees saved changes, @Query refreshes"
```

A gotcha: a `ModelActor` can execute its context work on the main thread. On iOS 26 and 27 its default executor usually works on the thread that calls it, so a call from the main actor blocks the main thread, wherever the actor was created. On older systems, according to reports, the thread that created it decides. Create and call the actor in a background context, for example inside a `Task.detached` or a nonisolated `@concurrent` function, and verify in Instruments that imports do not appear on the main thread.

### Migrations

Without a plan, SwiftData performs **lightweight migration** automatically for additive changes: new models, new optional properties or ones with defaults, removed properties, renames with `@Attribute(originalName:)`, new relationships. For anything else, version your schema:

- Each version is an enum conforming to `VersionedSchema` with a `versionIdentifier` and a `models` list, and the model classes nested inside it.
- A `SchemaMigrationPlan` lists `schemas` in order and `stages`: `.lightweight(fromVersion:toVersion:)` or `.custom(fromVersion:toVersion:willMigrate:didMigrate:)`. `willMigrate` runs with a context on the old schema (deduplicate before a new unique constraint), `didMigrate` on the new one (backfill a new property).
- Pass the plan to `ModelContainer(for:migrationPlan:configurations:)`.

Start versioning from your first release: adding `VersionedSchema` after shipping unversioned models works, but it is easier to reason about when V1 is explicit.

### CloudKit sync

A `ModelConfiguration` with `cloudKitDatabase: .automatic` (the default when the app has the iCloud and CloudKit capability with a container) or `.private("iCloud.com.example.app")` mirrors the store to the user's private CloudKit database through `NSPersistentCloudKitContainer`. The same constraints apply as for Core Data: no unique constraints (`.unique`, `#Unique`), every property optional or with a default value, every relationship optional and with an inverse, no `.deny` delete rule, and additive-only schema changes once deployed. Sync is eventual, conflicts resolve as last writer wins per record, and only the private database is supported through SwiftData's configuration. Turning CloudKit on later means auditing the model for these rules, which is why it is a day-one decision.

### iOS 18, 26 and 27 additions

- **`#Unique` and `#Index`** (iOS 18) add compound uniqueness and indexes in code.
- **History** (iOS 18): `modelContext.fetchHistory(HistoryDescriptor<DefaultHistoryTransaction>())` returns transactions with inserted, updated and deleted changes and tokens, the SwiftData face of persistent history. Use it to sync with your own server, to react to widget writes, and with `.preserveValueOnDeletion` to know which server ID a deleted row had.
- **Custom data stores** (iOS 18): implement the `DataStore` protocol with your own `DataStoreConfiguration` to back SwiftData models with something other than the default SQLite store (a JSON file, a different database, a remote service), while views keep using `@Query` and `ModelContext`.
- **Model inheritance** (iOS 26): a `@Model` class can subclass another `@Model` class. Queries on the base type return instances of all subclasses, and you can query a subclass directly. Use it for real "is-a" hierarchies that share most properties and are queried together (a `Trip` with `BusinessTrip` and `PersonalTrip`); prefer composition or an enum property when the types share little.
- **iOS 27**: `@Query` accepts `sectionBy:` for sectioned results, `ResultsObserver` observes a fetch outside SwiftUI views, `HistoryObserver` tells you when new history transactions arrive, and `@Attribute(.codable)` stores `Codable` types you do not own as opaque values (not usable in predicates or sorting).

## Code examples

### Models, relationships, indexes and uniqueness

```swift
import Foundation
import SwiftData

@Model
final class Trip {
    #Unique<Trip>([\.remoteID])                         // iOS 18: compound or single uniqueness
    #Index<Trip>([\.startDate], [\.name, \.startDate])   // iOS 18: speeds up sort and filter

    var remoteID: String
    var name: String
    var startDate: Date
    var endDate: Date
    @Attribute(.externalStorage) var coverImage: Data?
    @Relationship(deleteRule: .cascade, inverse: \Stop.trip) var stops: [Stop] = []
    @Transient var isExpanded = false                    // UI-only, never stored

    init(remoteID: String, name: String, startDate: Date, endDate: Date) {
        self.remoteID = remoteID
        self.name = name
        self.startDate = startDate
        self.endDate = endDate
    }
}

@Model
final class Stop {
    var title: String
    var arrival: Date
    var trip: Trip?

    init(title: String, arrival: Date) {
        self.title = title
        self.arrival = arrival
    }
}
```

### Container, environment and @Query

```swift
import SwiftUI
import SwiftData

@main
struct TripsApp: App {
    let container: ModelContainer = {
        let config = ModelConfiguration(
            "Trips",
            groupContainer: .identifier("group.com.example.trips"),  // shared with widgets
            cloudKitDatabase: .none
        )
        return try! ModelContainer(for: Trip.self, Stop.self, configurations: config)
    }()

    var body: some Scene {
        WindowGroup { NavigationStack { TripList() } }
            .modelContainer(container)
    }
}

struct TripList: View {
    @Environment(\.modelContext) private var context
    @Query(sort: \Trip.startDate, order: .reverse) private var trips: [Trip]

    var body: some View {
        List {
            ForEach(trips) { trip in
                NavigationLink(trip.name) { TripDetail(trip: trip) }
            }
            .onDelete { offsets in
                offsets.map { trips[$0] }.forEach { context.delete($0) }   // cascade removes stops
            }
        }
    }
}

struct TripDetail: View {
    @Bindable var trip: Trip   // @Model types are Observable, so @Bindable works
    var body: some View { Form { TextField("Name", text: $trip.name) } }
}
```

### Dynamic queries from parent state

```swift
import SwiftUI
import SwiftData

struct SearchResults: View {
    @Query private var trips: [Trip]

    init(search: String, upcomingOnly: Bool) {
        let now = Date.now                      // capture outside the predicate
        let predicate = #Predicate<Trip> { trip in
            (search.isEmpty || trip.name.localizedStandardContains(search))
            && (!upcomingOnly || trip.startDate > now)
        }
        _trips = Query(filter: predicate, sort: [SortDescriptor(\.startDate)])
    }

    var body: some View {
        List(trips) { Text($0.name) }
    }
}
```

### Background import with a ModelActor

```swift
import Foundation
import SwiftData

struct TripDTO: Sendable, Decodable {
    let id: String
    let name: String
    let start: Date
    let end: Date
}

@ModelActor
actor TripImporter {
    /// Upserts by remote ID. Takes and returns only Sendable values.
    func upsert(_ dtos: [TripDTO]) throws -> [PersistentIdentifier] {
        let ids = dtos.map(\.id)
        let existing = try modelContext.fetch(
            FetchDescriptor<Trip>(predicate: #Predicate<Trip> { ids.contains($0.remoteID) })
        )
        // Not uniqueKeysWithValues: it traps if the store ever holds a duplicate.
        var byRemoteID = Dictionary(existing.map { ($0.remoteID, $0) }, uniquingKeysWith: { first, _ in first })

        for dto in dtos {
            if let trip = byRemoteID[dto.id] {
                trip.name = dto.name
                trip.startDate = dto.start
                trip.endDate = dto.end
            } else {
                let trip = Trip(remoteID: dto.id, name: dto.name, startDate: dto.start, endDate: dto.end)
                modelContext.insert(trip)
                byRemoteID[dto.id] = trip
            }
        }
        try modelContext.save()                 // explicit: do not rely on autosave here
        return byRemoteID.values.map(\.persistentModelID)
    }

    func rename(_ id: PersistentIdentifier, to name: String) throws {
        let match = FetchDescriptor<Trip>(predicate: #Predicate<Trip> { $0.persistentModelID == id })
        guard let trip = try modelContext.fetch(match).first else { return }   // deleted meanwhile
        trip.name = name
        try modelContext.save()
    }
}

// Create and call the actor off the main actor so its context work runs in the background.
@concurrent
func runImport(_ dtos: [TripDTO], container: ModelContainer) async throws -> Int {
    let importer = TripImporter(modelContainer: container)
    return try await importer.upsert(dtos).count
}
```

`#Unique` on `remoteID` would also upsert on insert, but an explicit fetch-then-update keeps the behaviour obvious, works with CloudKit (which forbids unique constraints), and lets you decide field by field which side wins.

### Versioned schema and migration plan

```swift
import Foundation
import SwiftData

enum SchemaV1: VersionedSchema {
    static let versionIdentifier = Schema.Version(1, 0, 0)
    static var models: [any PersistentModel.Type] { [Contact.self] }

    @Model final class Contact {
        var fullName: String
        init(fullName: String) { self.fullName = fullName }
    }
}

enum SchemaV2: VersionedSchema {
    static let versionIdentifier = Schema.Version(2, 0, 0)
    static var models: [any PersistentModel.Type] { [Contact.self] }

    @Model final class Contact {
        var fullName: String
        var givenName: String = ""     // new, with defaults so the lightweight part succeeds
        var familyName: String = ""
        init(fullName: String) { self.fullName = fullName }
    }
}

enum ContactsMigrationPlan: SchemaMigrationPlan {
    static var schemas: [any VersionedSchema.Type] { [SchemaV1.self, SchemaV2.self] }
    // Computed: a stored `static var` is mutable global state, an error under Swift 6.
    static var stages: [MigrationStage] {
        [.custom(
            fromVersion: SchemaV1.self,
            toVersion: SchemaV2.self,
            willMigrate: nil,
            didMigrate: { context in
                // Runs on the new schema: backfill the split names.
                for contact in try context.fetch(FetchDescriptor<SchemaV2.Contact>()) {
                    let parts = contact.fullName.split(separator: " ", maxSplits: 1).map(String.init)
                    contact.givenName = parts.first ?? ""
                    contact.familyName = parts.count > 1 ? parts[1] : ""
                }
                try context.save()
            }
        )]
    }
}

typealias Contact = SchemaV2.Contact   // app code always uses the latest version

func makeContactsContainer() throws -> ModelContainer {
    try ModelContainer(
        for: Schema(versionedSchema: SchemaV2.self),
        migrationPlan: ContactsMigrationPlan.self,
        configurations: ModelConfiguration("Contacts")
    )
}
```

### Model inheritance (iOS 26+)

```swift
import Foundation
import SwiftData

@available(iOS 26, *)
@Model
class Expense {
    var amountCents: Int
    var date: Date
    init(amountCents: Int, date: Date) {
        self.amountCents = amountCents
        self.date = date
    }
}

@available(iOS 26, *)
@Model
final class TravelExpense: Expense {
    var destination: String
    init(amountCents: Int, date: Date, destination: String) {
        self.destination = destination
        super.init(amountCents: amountCents, date: date)
    }
}

// A @Query<Expense> returns both Expense and TravelExpense instances;
// a @Query<TravelExpense> returns only the subclass.
```

### Testing with an in-memory container

```swift
import Foundation
import SwiftData
import Testing

@MainActor
@Test func cascadeDeleteRemovesStops() throws {
    let config = ModelConfiguration(isStoredInMemoryOnly: true)
    let container = try ModelContainer(for: Trip.self, Stop.self, configurations: config)
    let context = container.mainContext

    let trip = Trip(remoteID: "t1", name: "Lisbon", startDate: .now, endDate: .now)
    context.insert(trip)                                   // insert before wiring relationships
    trip.stops.append(Stop(title: "Alfama", arrival: .now))
    try context.save()

    context.delete(trip)
    try context.save()

    #expect(try context.fetchCount(FetchDescriptor<Stop>()) == 0)
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I'll pass the `Trip` into my background task." Models are not `Sendable` and belong to the context that fetched them. Pass `trip.persistentModelID` and fetch it again with `modelContext.model(for:)` inside the `ModelActor`.

> [!TRAP]
> "`@Query` works in my view model." `@Query` is a SwiftUI property wrapper that needs the view's environment. In an `@Observable` view model, use `ResultsObserver` (iOS 27), or on older versions a `FetchDescriptor` with a context that you refetch on change, or keep the query in the view and pass results down.

> [!WARNING]
> Autosave on the main context persists edits as the user types. If your UI has a Cancel button, edit a copy or use a separate context with `autosaveEnabled = false`, otherwise "Cancel" does not undo anything.

> [!TRAP]
> "This predicate compiles, so it works." Some predicates compile but cannot be translated to SQL and fail at runtime or behave differently in the store than when evaluated in Swift. Computed properties, custom functions and some enum comparisons are the usual culprits. Test every predicate with a real `fetch` (a container with an in-memory store is enough).

> [!WARNING]
> `@Attribute(.unique)` and `#Unique` cannot be used with CloudKit sync. Adding CloudKit to an app with unique constraints means a schema change and a deduplication strategy.

> [!TRAP]
> "Default values on stored properties are enough for migration." A new non-optional property needs a default **in the declaration** for lightweight migration to fill existing rows. A value assigned only in `init` does not exist for rows that were never initialised by your code.

## Interview questions

### Q1. What does the @Model macro do?

`@Model` turns a class into a persistent model. It adds conformance to `PersistentModel` and `Observable`, rewrites every stored property into accessors that read and write through a backing data object owned by a `ModelContext`, adds observation tracking to those accessors, and generates the schema metadata SwiftData uses to build the store. Properties marked `@Transient` are left alone; `@Attribute` and `@Relationship` adjust storage and relationship behaviour.

The practical consequences: models must be classes (identity matters for change tracking and relationships); they are observable, so SwiftUI views update when properties they read change, and `@Bindable` works on them; values load lazily, like Core Data faults; and a model instance is only meaningful inside the context it belongs to. There is no model file; the Swift declaration is the schema, so changing a property is a schema change with migration implications.

### Q2. What is the difference between ModelContainer and ModelContext?

The **container** describes and owns storage: the schema, configurations (on-disk location, in-memory, read-only, app group, CloudKit) and the migration plan. It is `Sendable`, heavy to create and usually one per app. The **context** is the working area: it fetches models, tracks inserts, changes and deletes, and saves them to the container's store. It is cheap, not `Sendable`, and tied to one isolation domain.

`container.mainContext` is a main-actor context with autosave, which `.modelContainer(_:)` injects into the SwiftUI environment and `@Query` uses. Background work uses a context created inside a `ModelActor`. Mapping to Core Data: container is roughly `NSPersistentContainer`, context is `NSManagedObjectContext`, and `PersistentIdentifier` is `NSManagedObjectID`.

### Q3. How does @Query work, and how do you build a query from runtime parameters?

`@Query` runs a `FetchDescriptor` against the model context in the view's environment and stores the results in a property that the view reads like an array. It observes the context, so when relevant models are inserted, deleted or changed and saved (or changed in that context), it refetches and invalidates the view. It supports `filter:` with `#Predicate`, `sort:`, `order:`, `animation:` and a full `FetchDescriptor` with fetch limits.

Because property wrapper arguments are evaluated at initialisation, dynamic queries are built in the view's `init` by assigning to the underscored storage: `_trips = Query(filter: predicate, sort: ...)`. The parent passes the search text or filter as an init parameter, and when it changes, SwiftUI creates a new child view value with a new query. Capture values such as `Date.now` in local constants before building the predicate.

### Q4. What does this print?

```swift
let trip = Trip(remoteID: "t1", name: "Rome", startDate: .now, endDate: .now)
let stop = Stop(title: "Colosseum", arrival: .now)
context.insert(trip)
trip.stops.append(stop)
try context.save()

context.delete(trip)
try context.save()
print(try context.fetchCount(FetchDescriptor<Stop>()))
```

With `Trip.stops` declared as `@Relationship(deleteRule: .cascade, inverse: \Stop.trip)`, it prints `0`: deleting the trip deletes its stops. With the default `.nullify` rule it prints `1`, and the remaining stop's `trip` is `nil`, an orphan you must clean up or design for.

Note that appending to `trip.stops` after inserting the trip is enough to insert the stop: relationships pull related models into the context. A senior follow-up: decide delete rules per relationship from the domain ("a stop cannot exist without a trip" means cascade; "a tag outlives an article" means nullify), and remember that cascades can delete far more than intended in deep graphs.

### Q5. How does autosave work, and when should you save explicitly?

The main context saves automatically after certain UI events and lifecycle moments, for example when the app moves to the background, and periodically. You do not see autosave errors, and you do not control the timing.

Save explicitly whenever correctness matters: after a background import inside a `ModelActor` (do not rely on autosave there), before handing data to another process such as a widget, before a network sync reads local changes, and at the confirm step of an edit flow. For edit-then-confirm UIs, avoid editing live models on the main context, because autosave persists half-finished edits: edit a value copy and apply on Save, or use a dedicated context with autosave disabled and `rollback()` on Cancel. Also call `save()` in tests so you exercise the store, not just in-memory objects.

### Q6. How does #Predicate work, and what are its limitations?

`#Predicate` is an expression macro. It type-checks the closure as Swift, then expands it into a tree of `PredicateExpressions` values wrapped in a `Predicate<Model>`. SwiftData translates that tree into SQL for the store. Because it is data, not a closure, it can be inspected, serialised and translated, which a normal Swift closure cannot.

The limitation follows directly: only expressions with a translation are allowed. You cannot call your own methods or computed properties, use arbitrary standard library functions, or reference non-persisted state; values must be captured from outside the predicate; and some constructs that compile, such as certain enum or deeply optional comparisons, fail at runtime when the store cannot translate them. Workarounds: persist the value you want to filter on (a stored `rawStatus` string instead of filtering an enum through a computed property), split complex predicates into composed parts (`evaluate` from iOS 17.4), and test each predicate against an actual store.

### Q7. What do #Unique and #Index add in iOS 18, and how do unique constraints behave on insert?

`#Unique<Model>([\.a, \.b], [\.c])` declares one or more unique constraints, each possibly compound, inside the model. iOS 17 only had single-property `@Attribute(.unique)`. `#Index<Model>([\.a], [\.b, \.c])` declares database indexes, which speed up predicates and sorts on those properties at the cost of slightly slower writes and more storage.

When you insert a model whose unique key matches an existing row, SwiftData performs an **upsert**: the existing row is updated with the new values rather than failing. That is convenient for imports but can surprise you: a new object that "collides" silently replaces another's data. Unique constraints are not supported with CloudKit sync, so apps that sync deduplicate themselves, typically fetching by remote ID before inserting. Add indexes based on measured query patterns, not on every property.

### Q8. How do you do background work with SwiftData under Swift 6?

Use a `@ModelActor` actor. The macro gives it a `modelContainer`, a `modelExecutor` and a `modelContext` isolated to the actor, plus `init(modelContainer:)`. Because `ModelContainer` is `Sendable`, you can create the actor anywhere; because models and contexts are not, nothing else may cross.

So every method takes `Sendable` inputs (DTOs, `PersistentIdentifier`s, primitive values) and returns `Sendable` outputs. Inside, you fetch with `FetchDescriptor` or `modelContext.model(for:)`, mutate, and call `save()` explicitly. The main context then sees the saved changes, and `@Query` views refresh. Two production details: create and call the actor in a non-main context (on iOS 26 and 27, a call from the main actor runs its context work on the main thread), and batch large imports into chunks with a save per chunk so memory and main-context merge work stay bounded.

### Q9. How do migrations work in SwiftData?

Additive changes (new models, new properties that are optional or have declared defaults, removed properties, renames via `@Attribute(originalName:)`) migrate automatically. For anything that needs code, you version the schema: each version is a `VersionedSchema` enum with a `Schema.Version` and its model types nested inside; a `SchemaMigrationPlan` lists the schemas in order and the stages between them, each `.lightweight` or `.custom` with `willMigrate` and `didMigrate` closures that receive a `ModelContext`.

`willMigrate` runs against the old schema, which is where you deduplicate before adding a uniqueness constraint or move data out of a property that will disappear. `didMigrate` runs against the new schema to backfill values. App code uses a `typealias` to the latest version's types. Keep every shipped version in the code, test upgrading real stores from each release, and keep heavy migrations off the launch path with progress UI. Under the hood these become Core Data staged migrations.

### Q10. When would you use SwiftData model inheritance (iOS 26), and when not?

Use it when types form a real "is-a" hierarchy, share most of their stored properties, and you want to query them together: `Expense` with `TravelExpense` and `MealExpense`, where most screens list all expenses and a few screens care about subclass details. A query on the base type returns every subclass instance, and you can query a subclass alone.

Avoid it when subclasses share little (you end up with a wide base type), when the variants are better modelled as an enum property plus optional fields, or when you need to support iOS versions before 26, because the hierarchy is part of the schema, so gating subclasses with `@available` leaves you with a different schema per OS version. Inheritance also deepens migration and CloudKit complexity: changing the hierarchy later is a schema change. Composition (an `Expense` with an optional `TravelDetails` relationship) is still the more flexible default.

### Q11. What constraints does CloudKit sync put on SwiftData models?

No unique constraints (`@Attribute(.unique)` or `#Unique`), every attribute optional or with a default value, every relationship optional and with an inverse, no `.deny` delete rule, and the schema must evolve additively once it is deployed to the CloudKit production environment. The app needs the iCloud capability with CloudKit, a container identifier and background remote notifications, and the configuration's `cloudKitDatabase` must point to it (`.automatic` picks the first container).

Behaviour to explain: sync is eventual and runs in the background, conflict resolution is last writer wins per record, only the user's private database is supported through SwiftData's configuration, and the simulator and development environment behave differently from production. Because unique constraints are banned, two devices can create duplicates of "the same" object, so you need a deterministic deduplication pass, typically driven by history. CloudKit sync is a good fit for personal data, not for multi-user data with server-side rules.

### Q12. What are custom data stores and the history API (iOS 18) for?

**Custom data stores** let you keep SwiftData's model layer, `ModelContext` and `@Query`, while replacing the storage engine. You implement the `DataStore` protocol (fetch and save requests) and a matching `DataStoreConfiguration`, then pass that configuration to the container. Uses: a document-based app whose file format is JSON, a store backed by another database, or a facade over an existing persistence layer during migration.

The **history API** exposes persistent history to SwiftData: `fetchHistory` with a `HistoryDescriptor` returns transactions with inserted, updated and deleted changes and a token to resume from, and `deleteHistory` purges old entries. You use it to notice changes made by widgets or extensions, to drive your own server sync ("send everything changed since token T"), and with `@Attribute(.preserveValueOnDeletion)` to know the server ID of a deleted row so you can send a delete. It is the piece that made SwiftData viable for apps with their own sync.

### Q13. How do you use SwiftData with an MVVM or layered architecture?

`@Query` works only in SwiftUI views, so there are two honest options. Option one, view-centric: let views own `@Query` for lists and use `@Environment(\.modelContext)` for simple mutations, with small helper types for logic. This is idiomatic and productive for small and medium apps. Option two, layered: hide SwiftData behind a repository protocol that exposes value types or models, used by `@Observable` view models. The repository fetches with `FetchDescriptor` and refetches when it is told data changed, for example from `ModelContext.didSave` notifications or the history API; from iOS 27 it can use `ResultsObserver` instead.

The trade-off: the layered approach loses `@Query`'s automatic observation and some ergonomics, but gains testability, a clear boundary for background work through a `ModelActor`, and the freedom to swap SwiftData for Core Data or GRDB later. In larger teams I prefer the layered version for domain data and keep `@Query` for simple, view-local lists.

### Q14. How do you test SwiftData code?

Create a container with `ModelConfiguration(isStoredInMemoryOnly: true)` per test, so each test starts empty and tests can run in parallel. Insert fixtures, call the code under test, call `save()` so the real store runs (constraints, delete rules, predicates), and assert with `fetch` and `fetchCount`. Mark tests that use `mainContext` with `@MainActor`, or test through a `ModelActor` with `async` tests.

What to cover: predicates (they can fail at runtime), delete rules, upsert behaviour of unique constraints, and migrations. For migrations, keep a small SQLite store produced by each shipped version as a test resource, open it with the current container and migration plan in a test, and assert the data. That single test catches most of the bugs that otherwise surface as launch crashes after an update.

### Q15. SwiftData, Core Data or GRDB: how do you choose?

| Need | SwiftData | Core Data | GRDB or SQLite |
| --- | --- | --- | --- |
| Minimum OS | iOS 17+ (inheritance iOS 26) | Any supported iOS | Any |
| Schema definition | Swift macros | Model editor or code | SQL migrations in code |
| SwiftUI integration | `@Query`, observable models | `@FetchRequest` | Library observation or your own |
| Background work | `ModelActor` | Background contexts | Database pools, value types |
| Bulk operations | Limited (batch delete) | Batch insert, update, delete | Full SQL |
| Complex queries, joins, FTS | Limited by predicates | Better, still predicate based | Full SQL, FTS5 |
| CloudKit sync | Built in (private DB) | Built in, more control | Do it yourself |
| Migrations | Versioned schemas | Lightweight, staged | Explicit SQL migrations |
| Values are `Sendable` | No (classes) | No (classes) | Yes (structs) |

My default for a new SwiftUI app on iOS 17 or later with a moderate model is SwiftData. I choose Core Data when I need mature bulk operations, UIKit fetched results controllers, older OS support, or the team already owns a large Core Data model. I choose GRDB when the data is relational and query-heavy, needs full-text search, must share a schema with a server or an Android app, or when value types and explicit SQL make concurrency simpler. Whatever I choose sits behind repositories.

### Q16. What known limitations of SwiftData would you raise in a design review?

`@Query` only works in SwiftUI views. Before iOS 27, observing data in view models, services or UIKit needs notifications, history or manual refetching, and sectioned results are manual; iOS 27 adds `ResultsObserver` and `sectionBy:`. Predicates support a subset of Swift and some fail only at runtime. Bulk operations are limited: no batch insert or update, so large imports create model objects and need chunking. Large data sets with deep relationship traversal can be slower than hand-tuned Core Data or SQL.

Concurrency needs discipline: models are not `Sendable`, `ModelActor` has executor subtleties, and contexts in different isolation domains only see each other's changes after saves. CloudKit forbids unique constraints. Migrations have improved but must be tested against real stores. Each yearly release has added features (indexes, history, custom stores, inheritance, observers) and fixed behaviour, so the minimum deployment target changes what you can rely on. None of these are blockers; they are the reasons to hide persistence behind repositories and prototype the hardest query early.

> [!SENIOR]
> In a review I ask for one spike before committing: the biggest import the app will do and the slowest screen query, measured on the oldest supported device. If SwiftData meets the budget there, it meets it everywhere else, and the decision stops being a matter of taste.

## Problem solving

### Problem 1: Sync a remote list without duplicates and without blocking the UI

Fetch pages of `TripDTO` from an API and store them so that the list (`@Query` on the main context) updates once per page, no trip is ever duplicated, and trips deleted on the server are removed locally. The server returns all trips for the user across pages.

#### Solution

```swift
import Foundation
import SwiftData

@ModelActor
actor TripSync {
    func sync(pages: AsyncThrowingStream<[TripDTO], Error>) async throws {
        var seen = Set<String>()
        for try await page in pages {
            let ids = page.map(\.id)
            let existing = try modelContext.fetch(
                FetchDescriptor<Trip>(predicate: #Predicate<Trip> { ids.contains($0.remoteID) })
            )
            var byID = Dictionary(existing.map { ($0.remoteID, $0) }, uniquingKeysWith: { first, _ in first })
            for dto in page {
                seen.insert(dto.id)
                if let trip = byID[dto.id] {
                    // Avoid no-op writes, which would mark the row as changed.
                    if trip.name != dto.name { trip.name = dto.name }
                    if trip.startDate != dto.start { trip.startDate = dto.start }
                    if trip.endDate != dto.end { trip.endDate = dto.end }
                } else {
                    let trip = Trip(remoteID: dto.id, name: dto.name, startDate: dto.start, endDate: dto.end)
                    modelContext.insert(trip)
                    byID[dto.id] = trip            // the same ID may appear twice in a page
                }
            }
            try modelContext.save()            // one save per page: one UI refresh per page
        }

        // A cancelled task ends the stream loop normally, so check before deleting anything.
        try Task.checkCancellation()

        // Remove local trips the server no longer has. Ask for the IDs only.
        var descriptor = FetchDescriptor<Trip>()
        descriptor.propertiesToFetch = [\.remoteID]
        for trip in try modelContext.fetch(descriptor) where !seen.contains(trip.remoteID) {
            modelContext.delete(trip)          // cascade removes its stops
        }
        try modelContext.save()
    }
}

@concurrent
func refreshTrips(container: ModelContainer, pages: AsyncThrowingStream<[TripDTO], Error>) async throws {
    try await TripSync(modelContainer: container).sync(pages: pages)
}
```

Fetching existing rows by a page's IDs keeps lookups to one query per page. Saving per page bounds memory and lets `@Query` show progress. The delete pass only runs after the full stream completes successfully; if a page throws or the task is cancelled (which ends the `for try await` loop without an error), nothing is deleted, so a partial sync never wipes data. The actor is created inside a `@concurrent` function so its work stays off the main thread. For very large data sets, a delta API with tombstones replaces the full scan.

### Problem 2: Add a unique constraint to a model that already has duplicates

Version 1 of `Tag` had no uniqueness. Users now have duplicate tags with the same `name`. Version 2 adds `#Unique<Tag>([\.name])`. Write the migration so that duplicates are merged, keeping the oldest tag and moving article references onto it.

#### Solution

```swift
import Foundation
import SwiftData

enum TagsV1: VersionedSchema {
    static let versionIdentifier = Schema.Version(1, 0, 0)
    static var models: [any PersistentModel.Type] { [Tag.self, Note.self] }

    @Model final class Tag {
        var name: String
        var created: Date
        @Relationship(inverse: \Note.tags) var notes: [Note] = []
        init(name: String, created: Date) { self.name = name; self.created = created }
    }
    @Model final class Note {
        var text: String
        var tags: [Tag] = []
        init(text: String) { self.text = text }
    }
}

enum TagsV2: VersionedSchema {
    static let versionIdentifier = Schema.Version(2, 0, 0)
    static var models: [any PersistentModel.Type] { [Tag.self, Note.self] }

    @Model final class Tag {
        #Unique<Tag>([\.name])
        var name: String
        var created: Date
        @Relationship(inverse: \Note.tags) var notes: [Note] = []
        init(name: String, created: Date) { self.name = name; self.created = created }
    }
    @Model final class Note {
        var text: String
        var tags: [Tag] = []
        init(text: String) { self.text = text }
    }
}

enum TagsMigrationPlan: SchemaMigrationPlan {
    static var schemas: [any VersionedSchema.Type] { [TagsV1.self, TagsV2.self] }
    static var stages: [MigrationStage] {
        [.custom(fromVersion: TagsV1.self, toVersion: TagsV2.self,
                 willMigrate: { context in
                     // Old schema: merge duplicates before the constraint exists.
                     let tags = try context.fetch(FetchDescriptor<TagsV1.Tag>(sortBy: [SortDescriptor(\.created)]))
                     var keeper: [String: TagsV1.Tag] = [:]
                     for tag in tags {
                         let key = tag.name.lowercased()
                         if let original = keeper[key] {
                             for note in tag.notes where !note.tags.contains(where: { $0 === original }) {
                                 note.tags.append(original)
                             }
                             context.delete(tag)
                         } else {
                             keeper[key] = tag
                         }
                     }
                     try context.save()
                 },
                 didMigrate: nil)]
    }
}
```

The deduplication must run in `willMigrate`, against the old schema, because once the new schema with the unique constraint is applied, duplicates would either fail the migration or be silently upserted into each other with unpredictable winners. Sorting by `created` makes the result deterministic, and moving note references before deleting keeps every note's tags intact. Comparing names lowercased matches how users think of duplicates; whether to do that is a product decision worth stating in the interview.

## Recap

- `@Model` makes a class persistent and `Observable`; the Swift declaration is the schema, stored in SQLite through the Core Data engine.
- `ModelContainer` is `Sendable` and owns storage; `ModelContext` is not `Sendable` and tracks changes; `mainContext` autosaves on the main actor.
- `@Query` is SwiftUI-only (`ResultsObserver` covers other code from iOS 27); build dynamic queries in `init` and capture values outside predicates.
- `#Predicate` is a translatable expression tree: no custom functions or computed properties; test predicates against a real store.
- iOS 18 added `#Unique`, `#Index`, history and custom data stores; iOS 26 added model inheritance; iOS 27 added sectioned queries and observers.
- Background work goes through `@ModelActor`, passing `PersistentIdentifier`s and DTOs; save explicitly, and create and call the actor off the main thread.
- Version schemas with `VersionedSchema` and `SchemaMigrationPlan`; dedupe in `willMigrate`, backfill in `didMigrate`.
- CloudKit sync forbids unique constraints and requires optional or defaulted properties and optional relationships with inverses.
- Choose SwiftData, Core Data or GRDB on OS support, query needs, bulk work and team experience, behind a repository boundary.
