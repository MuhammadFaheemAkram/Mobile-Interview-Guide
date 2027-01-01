---
title: Work offline and sync later
question: How do you make a feature work offline and sync later?
summary: "The same design on every platform: the local database is the truth, an outbox holds the unsent work, and every retry is safe."
from:
  ios:
    - networking-data/offline-first-and-sync: "Explain the outbox pattern and the problem it solves."
    - networking-data/offline-first-and-sync: "How do idempotency keys work, and why are client-generated IDs useful?"
  android:
    - networking-data/offline-first-and-sync: "Explain the outbox pattern and why it must be transactional."
    - networking-data/offline-first-and-sync: "Two devices edit the same note offline. How do you resolve the conflict?"
  flutter:
    - data-networking/offline-first-and-sync: "Explain the outbox pattern."
    - data-networking/offline-first-and-sync: "How do idempotency keys work and why are they needed?"
  react-native:
    - networking-data/databases-and-offline-first-sync: "What is the outbox pattern and what makes it reliable?"
    - networking-data/databases-and-offline-first-sync: "Two technicians edit the same job offline and both sync later. What happens?"
checked: 2026-12-24
---

The screen reads only from the local database, never from the network. An edit writes two things in one transaction: the changed record, and an outbox entry that says what to send. A sync engine sends the entries in order and deletes each one after the server confirms it. Every entry carries an idempotency key, so a retry can't apply the change twice, and the version it was based on, so the server can detect a conflict.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| Local database | SwiftData, Core Data or GRDB | Room | drift | `expo-sqlite` or op-sqlite |
| How the screen updates | `@Query` or observation | A `Flow` from the DAO | A stream from `watch()` | A live query or a change listener |
| One transaction | One `save()` on one context | `withTransaction`, or `withWriteTransaction` in Room 3 | `db.transaction` | `withExclusiveTransactionAsync`, only on `txn` |
| One sync at a time | An actor that shares the running task | Unique work in WorkManager | One shared `Future`, plus a database lease | One shared promise for all triggers |
| Sync when the app is closed | When iOS allows it, maybe never | WorkManager, when there is network | `workmanager`: soon on Android, maybe never on iOS | `expo-background-task`: repeating, and maybe never on iOS |
| When you get it wrong | Edit saved but never queued, after a crash between two saves | A new key for each attempt, so the edit is applied twice | Two isolates send the same entry | A half-written change, or `database is locked` |

## iOS

With SwiftData I use a `@ModelActor`. I call it from a background task, because a call from the main actor does its work on the main thread. The context of a model actor doesn't autosave, so one explicit `save()` commits the note and the outbox entry together.

```swift
@ModelActor
actor NoteStore {
    func saveEdit(noteID: UUID, body: String) throws {
        let query = FetchDescriptor<Note>(predicate: #Predicate { $0.id == noteID })
        guard let note = try modelContext.fetch(query).first else { return }
        note.body = body
        note.isPending = true
        modelContext.insert(OutboxEntry(
            key: UUID(),                  // reused on every retry
            noteID: noteID,
            body: body,
            baseVersion: note.serverVersion))
        try modelContext.save()           // both rows or neither
    }
}
```

After the save I start a sync. I start one again on launch, on foreground and when the network returns. The trap is "I call the API, and save if it succeeds". That is a cache, not offline support. Without network the edit fails, and a crash between the two steps leaves the phone and the server different.

## Android

Room gives me the transaction, and WorkManager runs the sync when there is network, even after the process has died.

```kotlin
suspend fun saveEdit(noteId: String, body: String) {
    db.withTransaction {
        val note = notes.note(noteId) ?: return@withTransaction
        notes.upsert(note.copy(body = body, isPending = true))
        outbox.insert(
            OutboxEntity(
                key = UUID.randomUUID().toString(),   // reused on every retry
                noteId = noteId,
                body = body,
                baseVersion = note.serverVersion,
            )
        )
    }
    syncScheduler.requestSync()   // unique work, needs network
}
```

If the process dies before `requestSync()`, the entry is still in the table and the next start sends it. The trap is to use WorkManager itself as the outbox, with the edit in the input data. That data is limited to 10 KB, and enqueueing isn't part of my Room transaction. So the edit can be saved and never sent. The worker should receive no payload and read the table.

## Flutter

I use drift, because its queries are streams and the UI updates by itself after the write. Every statement inside `transaction` must be awaited.

```dart
Future<void> saveEdit(String noteId, String body) => db.transaction(() async {
      final note = await (db.select(db.notes)
            ..where((n) => n.id.equals(noteId)))
          .getSingle();
      await (db.update(db.notes)..where((n) => n.id.equals(noteId))).write(
        NotesCompanion(body: Value(body), isPending: const Value(true)),
      );
      await db.into(db.outbox).insert(OutboxCompanion.insert(
            key: const Uuid().v4(), // reused on every retry
            noteId: noteId,
            body: body,
            baseVersion: note.serverVersion,
          ));
    });
```

A background task runs in another isolate with its own database connection. A lock in Dart memory can't stop both isolates from syncing, so I use a lease row in the database. The trap is to ask `connectivity_plus` whether we're online and then choose between the API and the database. A Wi-Fi connection doesn't mean that the server answers. I always write locally first, and use connectivity only as a reason to try a sync.

## React Native

I use SQLite, because a key-value store can't write a record and an outbox entry in one transaction.

```typescript
export function saveEdit(db: SQLiteDatabase, noteId: string, body: string) {
  return db.withExclusiveTransactionAsync(async (txn) => {
    const note = await txn.getFirstAsync<{ version: number }>(
      'SELECT version FROM notes WHERE id = ?', noteId);
    if (!note) return;
    await txn.runAsync(
      'UPDATE notes SET body = ?, pending = 1 WHERE id = ?', body, noteId);
    await txn.runAsync(
      'INSERT INTO outbox (key, note_id, body, base_version) VALUES (?, ?, ?, ?)',
      randomUUID(), noteId, body, note.version);   // key reused on every retry
  });
}
```

Only calls on `txn` belong to the transaction. Another write at the same moment fails with `database is locked`, so all writes go through one small queue. The trap is to call a persisted TanStack Query cache offline support. By default it saves only paused mutations. One that was in flight when the app died is lost, and there is no answer for conflicts. It is fine for a few simple actions, not for editing records.

## Changing platform

- **From Android to iOS:** you lose the scheduler that runs your sync when the network returns. On iOS the reliable moments are launch, foreground and right after the edit.
- **From iOS to Android:** the sync can run in a process with no screen. The worker must build its own dependencies and read everything from the database.
- **From native to Flutter:** the background sync shares no memory with the UI. A write there doesn't refresh the UI's drift streams unless both use the same database isolate.
- **From native or Flutter to React Native:** check which transaction function you call. `withTransactionAsync` can include other queries that run at the same time.

## What a lead adds

The conflict rule is a product decision, made per field and agreed with the backend before any code. My default is a version check: the server answers 409 to an old base version, the client merges fields that only one side changed, and two edits to the same text are both kept. I also say what must not work offline, such as payments. In production I watch the age of the oldest outbox entry and the conflict rate.
