---
title: Room
summary: Entities, DAOs and the generated code, threading and WAL, transactions, the invalidation tracker behind Flow queries, relations, type converters, indices and FTS, manual and auto migrations with tests, Room 3.0 (androidx.room3) and Kotlin Multiplatform, SQLite performance, and Room versus SQLDelight and Realm.
level: advanced
tags: [android, kotlin, jetpack, room, sqlite, database, migrations, flow, kmp]
checked: 2026-12-23
---

## Overview

Room is the Jetpack persistence library on top of SQLite. You describe tables as annotated classes (`@Entity`), queries as annotated functions (`@Dao`), and the database as an abstract class (`@Database`). An annotation processor (KSP) checks every SQL statement against the schema at compile time and generates the implementation: cursor or statement reading, binding parameters, transactions, observation and migrations support.

Room matters in interviews because it sits at the centre of the recommended architecture: the **database is the single source of truth**, the UI observes `Flow` queries, and the network only writes into the database. A senior candidate is expected to explain how `Flow` queries know when to re-run, why a `@Relation` needs `@Transaction`, how WAL changes concurrency, how to write and test a migration without losing user data, and what Room 3.0 changed.

There are two Rooms in production in December 2026:

| | Room 2.x | Room 3.0 |
| --- | --- | --- |
| Package and artifacts | `androidx.room`, `androidx.room:room-runtime` | `androidx.room3`, `androidx.room3:room3-runtime` |
| Status | Maintenance (2.8.5 is the latest stable) | Stable since 1 July 2026 (3.0.3 current, 3.1 at release candidate) |
| Code generation | KSP (Kotlin codegen) or kapt/javac (Java codegen) | KSP only, Kotlin codegen only |
| SQLite access | `SupportSQLite` by default, `SQLiteDriver` optional since 2.7 | `SQLiteDriver` only (wrapper artifact for legacy calls) |
| DAO style | Blocking, `suspend`, `Flow`, `LiveData`, Rx, Guava | `suspend` or reactive; other types through `@DaoReturnTypeConverters` |
| Platforms | Android, JVM, iOS, macOS, Linux (KMP since 2.7) | Adds JS and WasmJS |

Most of the concepts (entities, DAOs, SQL verification, invalidation, migrations) are the same in both. The page uses Room 2.x syntax unless it says otherwise and then shows the Room 3.0 differences in their own section.

## How it works under the hood

### Compile time: annotations in, verified code out

```mermaid
flowchart LR
  A["@Entity, @Dao, @Database sources"] --> K["Room compiler via KSP"]
  K --> V["Parse and verify every SQL statement against the schema"]
  V --> G["AppDatabase_Impl and UserDao_Impl"]
  V --> S["Exported schema JSON per version"]
  G --> R["Runtime: RoomDatabase, InvalidationTracker, connection pool"]
```

At build time Room builds an in-memory model of the schema from the entities, then parses each `@Query` with its own SQLite grammar. It verifies table and column names, checks that the result columns can be mapped to the return type, and warns about unused columns or a `@Relation` without `@Transaction`. A typo in a column name is a compile error, not a crash in production.

It generates:

- `AppDatabase_Impl`: creates tables, computes an **identity hash** of the schema, wires the `InvalidationTracker`, and instantiates DAOs lazily.
- `XxxDao_Impl`: one method per DAO function, with statement preparation, binding and row mapping.
- A schema JSON file per database version in the configured schema directory (when `exportSchema` is true, the default). These files are what auto migrations and migration tests use, so they belong in version control.

At runtime, on first open, Room compares the identity hash stored in its `room_master_table` with the compiled one. If the schema changed but the version did not, it throws "Room cannot verify the data integrity". If the version increased, it looks for a migration path.

### The SQLite stack: SupportSQLite versus drivers

Room 2.x historically used `SupportSQLiteOpenHelper`, a thin wrapper over the framework's `android.database.sqlite` classes. That means the SQLite version is whatever the device's Android version ships, results go through a `CursorWindow` (2 MB by default per window, so very large rows fail), and the code only runs on Android.

Room 2.7 added the **`SQLiteDriver`** API from `androidx.sqlite`, the basis of Kotlin Multiplatform support:

| Driver | What it is | When |
| --- | --- | --- |
| `AndroidSQLiteDriver` | The framework SQLite through the new API | Android-only apps that want the smallest APK |
| `BundledSQLiteDriver` | SQLite compiled into the app (native library, all platforms) | Same SQLite version everywhere, newer features (JSON functions, `RETURNING`, `UPSERT` syntax), KMP |
| `NativeSQLiteDriver` | System SQLite on Apple platforms | iOS and macOS targets |
| `WebWorkerSQLiteDriver` | Sends the work to a Web Worker that you supply (the sample worker runs SQLite WASM and stores the file in OPFS) | Room 3.0 web targets |

Setting a driver with `setDriver(...)` turns off Room's "compatibility mode": calls to `openHelper.writableDatabase` and other `SupportSQLite` APIs then throw. Room 2.8 and 3.0 provide a `sqlite-wrapper` artifact whose `getSupportWrapper()` gives legacy code a `SupportSQLiteDatabase` view over the driver while it is migrated.

`BundledSQLiteDriver` adds a native library per ABI to the APK; measure the cost for your build with APK Analyzer. In exchange the SQLite version and compile options stop varying by OS version, which removes a class of "works on Android 14, fails on Android 9" bugs.

### Threading and connections

Room refuses to run a blocking query on the main thread: it throws `IllegalStateException` ("Cannot access database on the main thread...") unless the builder calls `allowMainThreadQueries()`, which should only ever appear in tests.

| Room version | How work is dispatched |
| --- | --- |
| 2.x with `SupportSQLite` | `suspend` DAO functions switch to a dispatcher built from the **query executor** (the Architecture Components IO pool unless you set one); transactions run on a **transaction executor** that confines the whole transaction to one thread |
| 2.7+ with a driver | `setQueryCoroutineContext(Dispatchers.IO)` sets the context; Room manages its own connection pool with one writer connection and several reader connections in WAL mode |
| 3.0 | Coroutines only; `Executor` configuration is gone; `useReaderConnection` / `useWriterConnection` and the transaction helpers are all `suspend` |

Room's coroutine support is main-safe: you can call a `suspend` DAO function from `viewModelScope` without `withContext(Dispatchers.IO)`.

### WAL: write-ahead logging

Room's default journal mode is `AUTOMATIC`, which resolves to **write-ahead logging** on all but low-RAM devices. In WAL mode, writes append to a `-wal` file instead of overwriting pages in the main file, and a separate `-shm` file indexes it.

- **Readers do not block writers and writers do not block readers.** Each reader sees a consistent snapshot as of the start of its read transaction. Only one writer at a time.
- **Checkpoints** copy WAL pages back into the main database file, automatically when the WAL grows past a threshold, or when the last connection closes.
- **Consequences**: a database is three files (`app.db`, `app.db-wal`, `app.db-shm`). Copying only `app.db` for a backup or a bug report loses recent writes. Close the database or run a checkpoint (`PRAGMA wal_checkpoint(TRUNCATE)`) first, and never copy or replace the main file while a connection is open.

```mermaid
sequenceDiagram
  participant W as Writer
  participant R as Reader
  participant DB as MainFile
  participant L as WalFile
  W->>L: append changed pages, commit
  R->>DB: read snapshot, older pages
  R->>L: read pages committed before snapshot
  Note over DB,L: checkpoint copies WAL pages into the main file
```

### Transactions

A Room transaction groups statements so they commit or roll back together and holds the single writer connection for its duration.

- `@Transaction` on a DAO function (abstract or open with a body) wraps it.
- In Room 2.x: `db.withTransaction { }` (from the merged `room-ktx` code) for `suspend` code, `runInTransaction { }` for blocking code. With a driver: `useWriterConnection { it.immediateTransaction { } }`.
- In Room 3.0: `withWriteTransaction { }` and `withReadTransaction { }`.

Two rules that cause production bugs:

1. **Do not block inside a transaction waiting for work on another thread that also needs the database.** In Room 2.x the transaction thread holds the writer connection; a `runBlocking` or `Future.get()` that waits on a DAO write scheduled elsewhere deadlocks. Room's coroutine transaction APIs carry a context element so nested DAO calls from the same coroutine reuse the transaction's connection; leaving that coroutine (for example `launch` in another scope) loses it.
2. **Keep transactions short and free of network I/O.** A transaction that awaits an HTTP call holds the writer and blocks every other write in the app.

### The invalidation tracker: how `Flow` queries update

`InvalidationTracker` is how Room knows that a query's result may have changed.

1. On open, Room creates a temporary table (`room_table_modification_log`) with one row per observed table.
2. When a table is first observed, Room installs `AFTER INSERT`, `AFTER UPDATE` and `AFTER DELETE` triggers on it that mark the table's row as invalidated.
3. After each write transaction ends, Room reads and resets the log and notifies observers of the tables that changed.
4. A `Flow` query registers an observer for every table the query reads (including tables behind views and `@Relation`s). On notification it re-runs the whole query on the query context and emits the new result.

```mermaid
flowchart TD
  T["Write transaction commits"] --> TR["Triggers flagged table rows in modification log"]
  TR --> C["Tracker checks log after transaction"]
  C --> N["Notify observers of changed tables"]
  N --> F1["Flow query on users re-runs and emits"]
  N --> F2["Flow query on orders, not notified"]
```

The granularity is **the table, not the row and not the result**. An update to any row of `message` re-runs every `Flow` that reads `message`, and the flow emits even if its result is identical. Hence `distinctUntilChanged()` on most Room flows, and narrow queries for hot screens.

Other details:

- Several writes in one transaction cause one notification, which is another reason to batch writes in a transaction.
- Writes made outside Room (raw SQL on another connection, another process) are not seen unless they go through Room's tracker. `enableMultiInstanceInvalidation()` broadcasts invalidations between `RoomDatabase` instances of the same file in different processes through a bound service.
- In Room 2.7+ and 3.0, `db.invalidationTracker.createFlow("Artist")` exposes invalidations as a `Flow<Set<String>>`; Room 3.0 removed the older `InvalidationTracker.Observer` API.

### Entities, keys, indices and foreign keys

- **Primary keys**: one column with `@PrimaryKey(autoGenerate = true)` (a `Long` becomes the SQLite `rowid` alias), or composite keys in `@Entity(primaryKeys = [...])`. Server-generated IDs (strings or UUIDs) are fine as primary keys; in an offline-first app you often have both a local and a server ID.
- **Indices**: `@Entity(indices = [Index("conversationId", "sentAt")])`. Columns you filter, join or sort by on a large table usually need one, and each index makes writes a little slower; a composite index serves queries that filter by its leftmost columns.
- **Foreign keys**: `ForeignKey(entity = ..., parentColumns = ..., childColumns = ..., onDelete = ForeignKey.CASCADE)`. SQLite does not index the child column automatically, so Room warns until you add an index; without it every parent delete scans the child table.
- **`@Embedded`** flattens a nested object's fields into columns (with an optional `prefix`).
- **Type converters** (`@TypeConverter`, registered with `@TypeConverters`) map unsupported types (`Instant`, enums with stable codes, small value objects) to supported ones. In Room 3.0 they are renamed `@ColumnTypeConverter` and `@ColumnTypeConverters`.

### Relations

Three ways to read related data:

| Approach | How | Good for |
| --- | --- | --- |
| `@Relation` in a result class | Room runs one query for parents, then one batched `IN (...)` query per relation, and stitches the graph | One-to-many and many-to-many (`@Junction`) object graphs |
| Multimap return type | `Map<Artist, List<Song>>` from a single `JOIN` query (Room 2.4+) | Grouped results from one statement |
| Plain `JOIN` into a flat data class | One query, one row per result | Lists, projections, performance-critical screens |

Because `@Relation` runs several queries, they must run in one transaction to see a consistent snapshot; Room warns if the DAO function lacks `@Transaction`. Batched `IN` lists are chunked to stay under SQLite's host parameter limit (999 on SQLite versions before 3.32, which older Android releases still ship).

### Migrations

The `@Database(version = N)` number is the contract. On open, if the on-disk version is lower, Room finds a path of migrations (manual `Migration(from, to)` objects and generated auto migrations), runs them in one transaction, and then **validates** every table against the expected schema. A mismatch throws an `IllegalStateException` listing "Expected" and "Found" table info. If no path exists, Room throws, unless you configured destructive fallback.

```mermaid
flowchart TD
  O["Open database, disk version 3, code version 5"] --> P{"Migration path 3 to 5 found"}
  P -->|"yes"| M["Run migrations in one transaction"]
  M --> V{"Schema matches expected"}
  V -->|"yes"| OK["Open succeeds"]
  V -->|"no"| E1["IllegalStateException, migration did not handle table"]
  P -->|"no"| D{"Destructive fallback configured"}
  D -->|"yes"| W["Drop and recreate, all data lost"]
  D -->|"no"| E2["IllegalStateException, no migration path"]
```

**Auto migrations** (`@Database(autoMigrations = [AutoMigration(from = 1, to = 2)])`) diff the two exported schema JSON files and generate the SQL. They handle added tables and columns automatically. Renames and deletions are ambiguous (a renamed column looks like a delete plus an add), so they need an `AutoMigrationSpec` annotated with `@RenameColumn`, `@DeleteColumn`, `@RenameTable` or `@DeleteTable`; the spec's `onPostMigrate` can run data fixes.

**Manual migrations** are needed for data transformations (split a column, change a type, backfill values). SQLite's `ALTER TABLE` is limited: it can add columns and rename, but changing a column's type or constraints requires the **recreate-table** sequence: create the new table, copy data with `INSERT INTO ... SELECT`, drop the old table, rename the new one, recreate indices. Auto migrations do exactly this when needed.

Destructive fallback: `fallbackToDestructiveMigration(dropAllTables = true)` deletes all data when no path exists. Acceptable for a pure cache database, unacceptable for anything that holds unsynced user data. `fallbackToDestructiveMigrationOnDowngrade` handles the case where a user installs an older build over a newer one (common with internal testers and rollbacks).

### Full-text search

`@Fts4` entities create SQLite FTS4 virtual tables, which use an inverted index for word and prefix search (`MATCH 'kot*'`) instead of a full scan with `LIKE '%kot%'`. With `contentEntity = Song::class`, the FTS table is an external-content index over a normal table and Room generates triggers to keep it in sync. Room 3.0 adds `@Fts5` with tokenizer options including trigram, which supports substring search; on Android it needs `BundledSQLiteDriver`, because the framework SQLite does not guarantee FTS5.

### Room 3.0 in one table

| Area | Room 2.x | Room 3.0 |
| --- | --- | --- |
| Imports | `androidx.room.*` | `androidx.room3.*` |
| Gradle plugin | `id("androidx.room")`, `room { schemaDirectory(...) }` | `id("androidx.room3")`, `room3 { schemaDirectory(...) }` |
| Processor | KSP or kapt | KSP only (still processes Java sources) |
| Blocking DAO functions | Allowed | Not allowed: `suspend` or reactive only |
| Executors | `setQueryExecutor`, `setTransactionExecutor` | Removed; `setQueryCoroutineContext` |
| SQLite API | `SupportSQLiteDatabase` | `SQLiteDriver` and `SQLiteConnection`; `room3-sqlite-wrapper` for legacy code |
| Migrations, callbacks | `migrate(db: SupportSQLiteDatabase)` | `suspend fun migrate(connection: SQLiteConnection)` with `executeSQL` |
| Transactions | `withTransaction`, `runInTransaction` | `withWriteTransaction`, `withReadTransaction` |
| Raw queries | `SupportSQLiteQuery` | `RoomRawQuery` |
| Type converters | `@TypeConverter`, `@TypeConverters`, `addTypeConverter` | `@ColumnTypeConverter`, `@ColumnTypeConverters`, `addColumnTypeConverter` |
| LiveData, Rx, Paging, Guava | Built-in return types | `@DaoReturnTypeConverters(LiveDataDaoReturnTypeConverter::class)` and friends, from `room3-livedata`, `room3-rxjava3`, `room3-paging`, `room3-guava` |
| Invalidation observers | `InvalidationTracker.Observer` | Removed; `invalidationTracker.createFlow(...)` |
| New | | JS and WasmJS targets, `@Fts5`, `WITHOUT ROWID` tables, composite keys in `@Relation`, default parameter values in result classes |

The official migration path has two phases: first modernise on Room 2.8 (KSP, `suspend` DAOs, `SQLiteConnection`-based migrations and callbacks, `createFlow` instead of observers, set a driver last), then switch packages to `androidx.room3` and rename the converter APIs. Because Room 3.0 lives in a different package, both versions can coexist on the classpath during a migration (for example a library still on Room 2).

### Room versus the alternatives

| | Room | SQLDelight | Realm (Kotlin SDK) |
| --- | --- | --- | --- |
| Model | Annotated Kotlin classes, SQL in annotations | You write `.sq` files with SQL; Kotlin is generated from them | Object database, live objects |
| SQL control | Full SQL in queries, schema from classes | Full SQL for schema and queries, first class | No SQL |
| KMP | Yes (2.7+), web in 3.0 | Yes, mature, including JS | Yes |
| Migrations | Auto migrations from schema diffs, plus manual | `.sqm` migration files, verified against schema | Schema version and migration block |
| Reactive | `Flow` via invalidation tracker | `Flow` via query listeners (`asFlow()`) | Live objects and `Flow` |
| Status in 2026 | Jetpack default | Actively maintained | MongoDB deprecated Atlas Device Sync and the Device SDKs (announced 2024); not a choice for new projects |

The senior framing: Room is the default on Android and now multiplatform; SQLDelight is the choice for teams that want the schema to be SQL first or that were on KMP before Room supported it; object databases trade SQL power and tooling for convenience and are a risk when their vendor changes direction.

## Code examples

### Gradle setup (Room 2.8 with KSP and the Room Gradle plugin)

```toml
[versions]
room = "2.8.5"

[libraries]
androidx-room-runtime = { module = "androidx.room:room-runtime", version.ref = "room" }
androidx-room-compiler = { module = "androidx.room:room-compiler", version.ref = "room" }
androidx-room-paging = { module = "androidx.room:room-paging", version.ref = "room" }
androidx-room-testing = { module = "androidx.room:room-testing", version.ref = "room" }

[plugins]
room = { id = "androidx.room", version.ref = "room" }
# ksp plugin alias omitted: use the KSP release that matches your Kotlin version
```

```kotlin
// feature or core:database module build.gradle.kts
plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.ksp)
    alias(libs.plugins.room)
}

room {
    // Required by the plugin: exported schema JSON per version, committed to git
    schemaDirectory("$projectDir/schemas")
}

dependencies {
    implementation(libs.androidx.room.runtime)   // room-ktx is merged into runtime since 2.7
    ksp(libs.androidx.room.compiler)
    androidTestImplementation(libs.androidx.room.testing)
}
```

Keep Room in one `core:database` module. Only that module needs KSP for Room, which keeps annotation processing out of feature modules' builds, and it is the module that later moves to Room 3.0.

### Entities, converters, DAO and database

```kotlin
import androidx.room.*
import kotlinx.coroutines.flow.Flow
import java.time.Instant

@Entity(tableName = "conversation")
data class ConversationEntity(
    @PrimaryKey val id: String,          // server ID
    val title: String,
    val lastActivityAt: Instant,
)

@Entity(
    tableName = "message",
    foreignKeys = [
        ForeignKey(
            entity = ConversationEntity::class,
            parentColumns = ["id"],
            childColumns = ["conversationId"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    // Serves "WHERE conversationId = ? ORDER BY sentAt" and the foreign key
    indices = [Index("conversationId", "sentAt")],
)
data class MessageEntity(
    @PrimaryKey val id: String,
    val conversationId: String,
    val body: String,
    val sentAt: Instant,
    val status: MessageStatus,
    @ColumnInfo(defaultValue = "0") val isRead: Boolean = false,
)

enum class MessageStatus(val code: String) {
    PENDING("pending"), SENT("sent"), FAILED("failed");
    companion object { fun fromCode(code: String) = entries.first { it.code == code } }
}

/** Store stable codes, not names or ordinals, so renaming an enum entry is not a migration. */
class Converters {
    @TypeConverter fun instantToMillis(value: Instant?): Long? = value?.toEpochMilli()
    @TypeConverter fun millisToInstant(value: Long?): Instant? = value?.let(Instant::ofEpochMilli)
    @TypeConverter fun statusToCode(status: MessageStatus): String = status.code
    @TypeConverter fun codeToStatus(code: String): MessageStatus = MessageStatus.fromCode(code)
}

@Dao
interface MessageDao {
    // Re-runs whenever the message table changes; callers add distinctUntilChanged
    @Query(
        "SELECT * FROM message WHERE conversationId = :conversationId " +
            "ORDER BY sentAt DESC LIMIT :limit",
    )
    fun observeLatest(conversationId: String, limit: Int): Flow<List<MessageEntity>>

    @Query("SELECT COUNT(*) FROM message WHERE isRead = 0")
    fun observeUnreadCount(): Flow<Int>

    @Upsert                                   // insert or update, never delete-then-insert
    suspend fun upsert(messages: List<MessageEntity>)

    @Query("UPDATE message SET isRead = 1 WHERE conversationId = :conversationId AND isRead = 0")
    suspend fun markRead(conversationId: String): Int   // returns rows changed

    @Query("DELETE FROM message WHERE sentAt < :cutoff")
    suspend fun deleteOlderThan(cutoff: Instant): Int
}

@Database(
    entities = [ConversationEntity::class, MessageEntity::class],
    version = 3,
    autoMigrations = [AutoMigration(from = 1, to = 2)],
)
@TypeConverters(Converters::class)
abstract class ChatDatabase : RoomDatabase() {
    abstract fun messageDao(): MessageDao
    abstract fun conversationDao(): ConversationDao
}
```

Build exactly one instance per process, usually as a DI singleton:

```kotlin
fun buildChatDatabase(context: Context): ChatDatabase =
    Room.databaseBuilder(context.applicationContext, ChatDatabase::class.java, "chat.db")
        .addMigrations(MIGRATION_2_3)
        // Only for downgrades seen with internal builds; never for upgrades of user data
        .fallbackToDestructiveMigrationOnDowngrade(dropAllTables = true)
        .build()
```

### Relations: many-to-many with `@Junction`, and a flat projection

```kotlin
// Add both entities to @Database(entities = ...); that is a schema change, so bump the version
@Entity(tableName = "user")
data class UserEntity(@PrimaryKey val id: String, val displayName: String)

@Entity(
    tableName = "participant",
    primaryKeys = ["conversationId", "userId"],
    indices = [Index("userId")],                // the PK index covers conversationId lookups
)
data class ParticipantCrossRef(val conversationId: String, val userId: String)

data class ConversationWithParticipants(
    @Embedded val conversation: ConversationEntity,
    @Relation(
        parentColumn = "id",
        entityColumn = "id",
        associateBy = Junction(
            value = ParticipantCrossRef::class,
            parentColumn = "conversationId",
            entityColumn = "userId",
        ),
    )
    val participants: List<UserEntity>,
)

/** One row per conversation for the inbox list: one statement, no object graph. */
data class InboxRow(
    val id: String,
    val title: String,
    val lastBody: String?,
    val unreadCount: Int,
)

@Dao
interface ConversationDao {
    // Several queries under the hood (parents, then batched IN queries), so @Transaction
    @Transaction
    @Query("SELECT * FROM conversation WHERE id = :id")
    fun observeWithParticipants(id: String): Flow<ConversationWithParticipants?>

    @Query(
        """
        SELECT c.id, c.title,
          (SELECT m.body FROM message m WHERE m.conversationId = c.id
             ORDER BY m.sentAt DESC LIMIT 1) AS lastBody,
          (SELECT COUNT(*) FROM message m WHERE m.conversationId = c.id
             AND m.isRead = 0) AS unreadCount
        FROM conversation c
        ORDER BY c.lastActivityAt DESC
        """,
    )
    fun observeInbox(): Flow<List<InboxRow>>

    // MAX: syncing a page of old messages must not move the time backwards
    @Query("UPDATE conversation SET lastActivityAt = MAX(lastActivityAt, :at) WHERE id = :id")
    suspend fun touch(id: String, at: Instant)
}
```

For the detail screen the object graph is convenient; for the inbox list a flat projection with only the columns the row shows is cheaper and avoids loading every participant of every conversation.

### Transactions around a sync

```kotlin
import androidx.room.withTransaction

class MessageRepository(
    private val db: ChatDatabase,
    private val api: ChatApi,
) {
    private val messages = db.messageDao()
    private val conversations = db.conversationDao()

    fun observeConversation(id: String): Flow<List<MessageEntity>> =
        messages.observeLatest(id, limit = 50)
            .distinctUntilChanged()         // table-level invalidation re-emits equal lists

    suspend fun sync(conversationId: String) {
        // 1. Network first, outside any transaction: never hold the writer during I/O
        val page = api.fetchMessages(conversationId)

        // 2. All writes atomically: one commit, one invalidation, consistent readers
        db.withTransaction {
            messages.upsert(page.messages.map { it.toEntity() })
            page.messages.maxOfOrNull { it.sentAt }?.let { conversations.touch(conversationId, it) }
        }
    }
}
```

`ChatApi`, its DTOs and `toEntity()` are ordinary networking code. The two rules shown: network outside, writes grouped inside, so observers see either the old state or the new one, never half of a sync.

### Migrations: manual recreate-table, auto migration with a spec, and tests

Schema history for this example: version 2 stored `status` as an `INTEGER` ordinal; version 3 stores a `TEXT` code. Changing a column's type needs the recreate-table dance.

```kotlin
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

val MIGRATION_2_3 = object : Migration(2, 3) {
    override fun migrate(db: SupportSQLiteDatabase) {
        // Copy createSql from schemas/.../3.json so it matches what Room expects exactly
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS message_new (
              id TEXT NOT NULL, conversationId TEXT NOT NULL, body TEXT NOT NULL,
              sentAt INTEGER NOT NULL, status TEXT NOT NULL,
              isRead INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(id),
              FOREIGN KEY(conversationId) REFERENCES conversation(id)
                ON UPDATE NO ACTION ON DELETE CASCADE)
            """.trimIndent(),
        )
        db.execSQL(
            """
            INSERT INTO message_new (id, conversationId, body, sentAt, status, isRead)
            SELECT id, conversationId, body, sentAt,
                   CASE status WHEN 0 THEN 'pending' WHEN 1 THEN 'sent' ELSE 'failed' END,
                   isRead
            FROM message
            """.trimIndent(),
        )
        db.execSQL("DROP TABLE message")
        db.execSQL("ALTER TABLE message_new RENAME TO message")
        // Indices are dropped with the old table: recreate them with Room's names
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS index_message_conversationId_sentAt " +
                "ON message (conversationId, sentAt)",
        )
    }
}
```

A rename is a good fit for an auto migration, once you tell Room it is a rename and not a delete plus an add:

```kotlin
@Database(
    entities = [ConversationEntity::class, MessageEntity::class],
    version = 4,
    autoMigrations = [
        AutoMigration(from = 1, to = 2),
        AutoMigration(from = 3, to = 4, spec = ChatDatabase.RenameTitle::class),
    ],
)
@TypeConverters(Converters::class)
abstract class ChatDatabase : RoomDatabase() {
    // ConversationEntity.title is now ConversationEntity.name
    @RenameColumn(tableName = "conversation", fromColumnName = "title", toColumnName = "name")
    class RenameTitle : AutoMigrationSpec

    abstract fun messageDao(): MessageDao
    abstract fun conversationDao(): ConversationDao
}
```

Migration tests run on a device or emulator with the exported schemas packaged as androidTest assets:

```kotlin
import androidx.room.testing.MigrationTestHelper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ChatMigrationTest {
    private val dbName = "migration-test.db"

    @get:Rule
    val helper = MigrationTestHelper(
        InstrumentationRegistry.getInstrumentation(),
        ChatDatabase::class.java,
    )

    @Test
    fun migrate2To3_convertsStatusOrdinalsToCodes() {
        // Create version 2 from 2.json and insert data with raw SQL (entities are already v4)
        helper.createDatabase(dbName, 2).use { db ->
            db.execSQL("INSERT INTO conversation (id, title, lastActivityAt) VALUES ('c1', 'Team', 0)")
            db.execSQL(
                "INSERT INTO message (id, conversationId, body, sentAt, status, isRead) " +
                    "VALUES ('m1', 'c1', 'hi', 0, 1, 0)",
            )
        }

        // Runs the migration and validates the schema against 3.json
        val db = helper.runMigrationsAndValidate(dbName, 3, true, MIGRATION_2_3)

        db.query("SELECT status FROM message WHERE id = 'm1'").use { cursor ->
            cursor.moveToFirst()
            assertEquals("sent", cursor.getString(0))
        }
    }

    @Test
    fun migrateFromOldestToLatest_opensWithRealBuilder() {
        helper.createDatabase("chat.db", 1).close()
        // The production builder itself, so a migration missing from its list fails here
        val db = buildChatDatabase(ApplicationProvider.getApplicationContext())
        db.openHelper.writableDatabase   // forces open and migration
        db.close()
    }
}
```

The second test catches the most common production failure: a migration that exists but is not registered on the real builder. With a driver configured (Room 2.7+), `MigrationTestHelper` has a driver-based constructor and `createDatabase` returns an `SQLiteConnection` instead.

### Full-text search with FTS4

```kotlin
@Fts4(contentEntity = MessageEntity::class)
@Entity(tableName = "message_fts")
data class MessageFts(val body: String)     // indexes message.body, kept in sync by triggers

@Dao
interface SearchDao {
    @Query(
        """
        SELECT message.* FROM message
        JOIN message_fts ON message.rowid = message_fts.rowid
        WHERE message_fts MATCH :ftsQuery
        ORDER BY message.sentAt DESC
        LIMIT 100
        """,
    )
    fun search(ftsQuery: String): Flow<List<MessageEntity>>
}

/** "kot cor" becomes "kot*" "cor*": each word a quoted prefix term, so user input is never parsed as syntax. */
fun toFtsQuery(input: String): String =
    input.trim()
        .split(Regex("\\s+"))
        .filter { it.isNotBlank() }
        .joinToString(" ") { word -> "\"" + word.replace("\"", "\"\"") + "*\"" }
```

`LIKE '%term%'` cannot use an index and scans every row; FTS uses an inverted index. Quoting each token stops a user typing `OR` or `-` from changing the query, and from producing an FTS syntax error that would crash the collector.

### Room 3.0: the same database

```kotlin
// build.gradle.kts
plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.ksp)
    id("androidx.room3") version "3.0.3"
}

room3 {
    schemaDirectory("$projectDir/schemas")
}

dependencies {
    implementation("androidx.room3:room3-runtime:3.0.3")
    implementation("androidx.room3:room3-paging:3.0.3")   // only if a DAO returns PagingSource
    implementation(libs.androidx.sqlite.bundled)           // BundledSQLiteDriver
    ksp("androidx.room3:room3-compiler:3.0.3")
}
```

```kotlin
import androidx.paging.PagingSource
import androidx.room3.*
import androidx.room3.migration.Migration
import androidx.room3.paging.PagingSourceDaoReturnTypeConverter
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.execSQL
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import kotlinx.coroutines.Dispatchers

@Dao
@DaoReturnTypeConverters(PagingSourceDaoReturnTypeConverter::class)
interface MessageDao {
    @Query("SELECT * FROM message WHERE conversationId = :id ORDER BY sentAt DESC")
    fun pagingSource(id: String): PagingSource<Int, MessageEntity>   // needs the converter

    @Query("SELECT COUNT(*) FROM message WHERE isRead = 0")
    fun observeUnreadCount(): Flow<Int>                              // reactive: may be non-suspend

    @Query("SELECT * FROM message WHERE id = :id")
    suspend fun byId(id: String): MessageEntity?                     // one-shot: must be suspend

    @Upsert
    suspend fun upsert(messages: List<MessageEntity>)
}

class Converters {
    @ColumnTypeConverter fun instantToMillis(value: Instant?): Long? = value?.toEpochMilli()
    @ColumnTypeConverter fun millisToInstant(value: Long?): Instant? = value?.let(Instant::ofEpochMilli)
    // Without these two, Room would fall back to storing the enum's name
    @ColumnTypeConverter fun statusToCode(status: MessageStatus): String = status.code
    @ColumnTypeConverter fun codeToStatus(code: String): MessageStatus = MessageStatus.fromCode(code)
}

// autoMigrations for versions 1 to 4 stay as before, left out here
@Database(entities = [ConversationEntity::class, MessageEntity::class], version = 5)
@ColumnTypeConverters(Converters::class)
abstract class ChatDatabase : RoomDatabase() {
    abstract fun messageDao(): MessageDao
}

val MIGRATION_4_5 = object : Migration(4, 5) {
    override suspend fun migrate(connection: SQLiteConnection) {
        connection.execSQL("ALTER TABLE message ADD COLUMN editedAt INTEGER")
    }
}

fun buildChatDatabase(context: Context): ChatDatabase =
    Room.databaseBuilder<ChatDatabase>(context, "chat.db")
        .addMigrations(MIGRATION_4_5)                // plus MIGRATION_2_3, converted the same way
        .setDriver(BundledSQLiteDriver())
        .setQueryCoroutineContext(Dispatchers.IO)    // replaces query and transaction executors
        .build()

suspend fun ChatDatabase.replaceConversation(messages: List<MessageEntity>) =
    withWriteTransaction {                           // Room 2.x: withTransaction
        messageDao().upsert(messages)
    }
```

What did not change: entities, `@Query` SQL, `@Upsert`, `@Relation`, auto migrations and the exported schema format. What did: package names, every database operation is a coroutine, `SQLiteConnection` replaces `SupportSQLiteDatabase`, converters are renamed and non-`Flow` reactive return types are opt-in through converters. In a KMP module, the database class in common code also needs `@ConstructedBy` with an `expect object` implementing `RoomDatabaseConstructor`, which the compiler fills in for each platform.

## Pitfalls and interview traps

> [!TRAP]
> **"`@Insert(onConflict = REPLACE)` is an upsert."** SQLite's `REPLACE` deletes the conflicting row and inserts a new one. That fires `ON DELETE CASCADE` on child rows (a re-synced conversation deletes all its messages), fires delete triggers and can change the `rowid`. Use `@Upsert` (Room 2.5+), which inserts or updates in place.

> [!TRAP]
> **"A `Flow` query emits only when my rows change."** Invalidation is per table. Any write to a table the query reads re-runs the query, and the flow emits even if the result is equal. Add `distinctUntilChanged()`, keep hot queries narrow, and batch writes in transactions so one sync causes one emission.

> [!TRAP]
> **"Room runs my `@Relation` in one query."** It runs the parent query and then one batched `IN (...)` query per relation, so without `@Transaction` a write between them can produce an inconsistent graph. It also loads every related row; a flat `JOIN` projection is often cheaper for lists.

> [!TRAP]
> **"I can edit an exported schema JSON or a migration that already shipped."** Shipped migrations and schema files are history. Users on every old version run them. Fix forward with a new version and a new migration; never change what version N means.

> [!TRAP]
> **"Storing a list as a JSON string with a type converter is fine."** It is fine for a small value you never query by. You cannot filter or index inside it, every change rewrites the whole column, and invalidation is still per table. If you need to query it, it is a table.

> [!TRAP]
> **"Two `RoomDatabase` instances on the same file are harmless."** Each has its own invalidation tracker and connections: writes through one do not update `Flow`s from the other, and in WAL mode you double the connection and memory cost. One instance per process, from DI. Across processes, `enableMultiInstanceInvalidation()`.

> [!WARNING]
> `fallbackToDestructiveMigration()` on a database that holds unsynced user data (drafts, outbox, offline edits) silently deletes that data the first time a migration is missing. It turns a crash you would see in pre-launch testing into data loss you hear about from users. Keep it for pure cache databases only, and test the full migration path in CI.

> [!WARNING]
> Copying only `app.db` while the app runs (for a debug export, a backup feature or a "reset" that replaces the file) loses or corrupts recent writes in WAL mode, because they live in `app.db-wal`. Close the database or checkpoint first, and treat the three files as one.

> [!WARNING]
> On Room 2.x with `SupportSQLite`, a row larger than the `CursorWindow` (2 MB by default) throws "Row too big to fit into CursorWindow". Do not store images or large blobs in the database; store a file path. Large lists of rows are fine; one huge row is not.

## Interview questions

### Q1. What does Room give you over using SQLite directly?

Compile-time verified SQL, generated mapping code, coroutine and `Flow` integration, and a migration system. With raw `SQLiteOpenHelper` you hand-write cursor parsing, a typo in a column name is a runtime crash, observing changes is manual, and migrations are ad-hoc `onUpgrade` code with no validation.

Room parses every `@Query` against the schema at build time, generates `Dao_Impl` classes, refuses main-thread blocking queries, re-runs `Flow` queries when their tables change through its invalidation tracker, and validates the schema after migrations. It is still SQLite underneath, so you keep full SQL (joins, subqueries, indices, FTS) and the performance model you already know.

### Q2. How does Room know when to re-emit a `Flow` query?

Through the `InvalidationTracker`. Room creates a temporary modification log table and installs `AFTER INSERT`, `UPDATE` and `DELETE` triggers on every observed table. After each write transaction it checks the log, resets it and notifies observers of the tables that changed. A `Flow` query observes all tables it reads (Room knows them from parsing the SQL), and on notification it re-runs the query and emits.

So granularity is per table: an update to one message re-runs every flow that reads the `message` table, and emits even if the result is equal. In production you add `distinctUntilChanged()`, group writes in a transaction so a sync causes one notification, and consider denormalised summary tables for very hot screens.

> [!SENIOR]
> Mention what the tracker cannot see: writes from another process or another `RoomDatabase` instance. `enableMultiInstanceInvalidation()` bridges processes through a bound service; a second instance in the same process is simply a bug.

### Q3. How does threading work in Room?

Room never lets you block the main thread: a blocking DAO call on the main thread throws unless `allowMainThreadQueries()` is set. `suspend` DAO functions and `Flow` queries are main-safe: Room switches to its own query context internally, so calling them from `viewModelScope` is fine without `withContext(Dispatchers.IO)`.

In Room 2.x with `SupportSQLite`, work runs on a query executor and transactions on a transaction executor that confines a transaction to one thread. With a driver (2.7+) and in Room 3.0, you set a coroutine context with `setQueryCoroutineContext`, and Room manages a connection pool: one writer, several readers in WAL mode. Room 3.0 removes executors and blocking DAO functions entirely.

### Q4. What does `@Transaction` do, and when must you use it?

It runs the function in a database transaction: all statements commit together or roll back together, and readers see either the state before or after. You need it for multi-statement writes that must be atomic (insert messages and update the conversation's cursor), for read functions that return `@Relation` result classes (several queries that must see one snapshot), and for any read-modify-write logic.

For logic that spans several DAOs, use `db.withTransaction { }` in Room 2.x or `withWriteTransaction { }` in Room 3.0. Keep transactions short: they hold the single writer connection. Never do network I/O inside one, and never block inside one waiting for a DAO call running on another coroutine or thread, which can deadlock on the writer.

### Q5. `@Insert(onConflict = REPLACE)` versus `@Upsert`: what is the difference?

`REPLACE` is SQLite's conflict resolution: on a primary key or unique conflict it deletes the existing row and inserts the new one. The delete is real: `ON DELETE CASCADE` foreign keys delete child rows, delete triggers fire, and an `INTEGER PRIMARY KEY` or `rowid` may change. `@Upsert` (Room 2.5+) tries an insert and, on a conflict, updates the row with the same primary key in place, so children and row identity survive. A conflict on another unique column under a new primary key is therefore not merged: the update matches no row.

A real bug this causes: a sync that re-inserts conversations with `REPLACE` wipes every message in those conversations through the cascade. The Room 3.1 release candidate notes that on SQLite 3.24+ (for example with the bundled driver) `@Upsert` uses the native `INSERT ... ON CONFLICT` syntax, and that secondary-unique conflict then throws.

### Q6. How do you model relations in Room, and what does each approach cost?

Three options. `@Relation` (with `@Junction` for many-to-many) on a result class: convenient object graphs; Room runs the parent query and then batched `IN` queries for each relation and stitches results, so it needs `@Transaction` and loads every related row. Multimap return types (`Map<Artist, List<Song>>`, Room 2.4+): one `JOIN` query grouped by Room. Flat `JOIN` projections into a data class with only the columns you need: cheapest, ideal for list rows.

My rule: object graphs for detail screens and writes, flat projections for lists and anything that scrolls. Room entities have no lazy loading, unlike an ORM, so there is no N+1 by accident, but there is "load everything" by accident.

### Q7. Walk me through Room migrations. What happens on open when the version changes?

Room reads the stored version and identity hash. If the schema changed but the version did not, it throws ("cannot verify the data integrity"). If the stored version is lower, it finds a chain of migrations from the stored version to the current one, taking the longest step available from each version, runs them in one transaction, and validates every table, index and view against the compiled schema. A mismatch throws with "Expected" and "Found" details. No path and no destructive fallback means a crash on open.

Auto migrations diff the exported schemas and handle additions automatically; renames and deletions need an `AutoMigrationSpec` with `@RenameColumn`, `@DeleteColumn` and friends. Manual `Migration` objects are for data changes and type changes, which require the SQLite recreate-table sequence. Both need `exportSchema` and the schema JSON files in git.

```kotlin
AutoMigration(from = 3, to = 4, spec = RenameTitle::class)
```

### Q8. How do you test migrations, and what do you run in CI?

`MigrationTestHelper` from `room-testing`: create the database at the old version from its exported schema, insert representative data with raw SQL, run `runMigrationsAndValidate` to the new version, then assert on the data with raw SQL. Validation checks the resulting schema matches the new schema JSON exactly.

In CI I add one test per manual migration with real data shapes (nulls, empty strings, unknown enum codes), one test that creates the oldest supported version and opens it with the production builder (catches an unregistered migration), and auto migration tests for each version pair. These are instrumented tests, so they run on Gradle Managed Devices or a device farm.

> [!SENIOR]
> Add the release discipline: a lint or CI check that the schema directory contains a JSON for every version number, that no existing schema file changed in the diff, and that the database version bumped when an entity changed. This turns "forgot the migration" into a red build instead of a crash spike.

### Q9. What is WAL and why does it matter for an app?

Write-ahead logging: writes append to a `-wal` file and readers read a consistent snapshot from the main file plus the WAL. Readers do not block the writer and the writer does not block readers, so a background sync does not stall the UI's queries. Only one writer at a time. Checkpoints copy WAL pages back into the main file. Room enables WAL by default (`JournalMode.AUTOMATIC`) except on low-RAM devices.

Consequences to mention: the database is three files, so file-level backup or replacement must close or checkpoint first; long-running read transactions prevent checkpoints and let the WAL grow; and since there is one writer, long write transactions are still the bottleneck.

### Q10. Importing 50,000 rows takes 40 seconds. What do you do?

Almost always the cause is one transaction per row: each commit is a disk sync. Wrap the import in transactions: one transaction for everything, or chunks of a few thousand rows so you can report progress and avoid holding the writer too long. Use a single DAO call with a list (`@Upsert suspend fun upsert(items: List<T>)`), which reuses one prepared statement.

Then check indices: every index is updated on insert, so for a one-off bulk load into an empty table it can be faster to create secondary indices after the load (inside a migration or a manual step). Avoid `REPLACE` because it turns updates into delete plus insert. Measure with a benchmark rather than guessing; the transaction change alone is typically the order-of-magnitude win.

### Q11. A query on a large table is slow. How do you investigate?

Run `EXPLAIN QUERY PLAN` on the exact SQL (Database Inspector in Android Studio can run it against the live database). `SCAN message` means a full table scan; `SEARCH message USING INDEX ...` means an index is used. Add a composite index that matches the `WHERE` columns first and the `ORDER BY` column last, so SQLite can avoid a separate sort (`USE TEMP B-TREE FOR ORDER BY` in the plan is the sign). `LIKE '%x%'` cannot use a normal index, so text search needs FTS.

Also check what is selected (`SELECT *` with a large text column for a list row), whether a `@Relation` loads more than needed, and whether a `Flow` re-runs too often because of unrelated writes to the same table.

### Q12. When do you use type converters, and what do you avoid?

For types SQLite does not store directly but that are single values: `Instant` to epoch millis, `UUID` to string or bytes, enums to stable codes, small value classes. Avoid storing collections or nested objects as JSON through a converter when you will ever filter, sort or join by their contents; that is a separate table. Prefer stable codes over enum names or ordinals: Room stores enums by name by default, so after renaming an enum constant, reading old rows throws.

In Room 3.0 the annotations are `@ColumnTypeConverter` and `@ColumnTypeConverters`, and `@ProvidedColumnTypeConverter` with `addColumnTypeConverter` when the converter needs dependencies.

### Q13. How would you implement search?

For anything beyond tiny tables, FTS: an `@Fts4` (or `@Fts5` in Room 3.0) entity over the searchable columns with `contentEntity` pointing at the real table, so Room keeps the index in sync with triggers. Query with `MATCH`, join back to the content table on `rowid`, and build the match expression from user input by quoting each token and adding `*` for prefix search, so user input is never parsed as FTS syntax.

FTS4 is word and prefix based; it does not find substrings in the middle of words. FTS5 with the trigram tokenizer does, at a larger index size, and on Android it needs the bundled driver. For ranking, FTS provides `matchinfo` (FTS4) or `bm25` (FTS5). Debounce the query text in the ViewModel and use `flatMapLatest` so old searches are cancelled.

### Q14. What changed in Room 3.0, and why?

Room 3.0 (stable since 1 July 2026) is a breaking release built for Kotlin Multiplatform, including web. It moves to the `androidx.room3` package and artifacts, generates only Kotlin through KSP (no kapt or Java codegen, though KSP still processes Java sources), removes `SupportSQLite` in favour of the `SQLiteDriver` API, makes every database operation a coroutine (DAO functions must be `suspend` or reactive), removes executors in favour of a coroutine context, renames type converters to `@ColumnTypeConverter`, and moves LiveData, Rx, Guava and Paging return types into opt-in `@DaoReturnTypeConverters`. It adds JS and WasmJS targets with a Web Worker driver, `@Fts5`, `WITHOUT ROWID` tables and composite keys in `@Relation`.

Why: web targets need asynchronous I/O, so blocking APIs could not stay; `SupportSQLite` is Android-only; and Java code generation held back Kotlin features. Room 2.x is in maintenance with bug-fix releases.

### Q15. How would you migrate a large app from Room 2.6 to Room 3.0?

In two phases, each shippable. Phase 1 on Room 2.8: move from kapt to KSP; convert blocking DAO functions to `suspend` (the main effort in old codebases, often wrapping legacy Java callers); replace custom executors with `setQueryCoroutineContext`; convert migrations, callbacks and `@RawQuery` to `SQLiteConnection` and `RoomRawQuery`; replace `InvalidationTracker.Observer` with `createFlow`; finally set a driver, which disables compatibility mode, using `room-sqlite-wrapper` for any code that still needs `SupportSQLiteDatabase`. Phase 2: switch dependencies and imports to `androidx.room3`, rename converter annotations, make migrations and callbacks `suspend`, and register DAO return type converters for LiveData or Paging.

The schema and the on-disk database do not change, so there is no data migration. The risk is behavioural: threading, transactions and driver differences. I would roll it out behind normal staged rollout with migration tests and a crash and ANR watch, and since the packages differ, a library still on Room 2 can coexist.

> [!SENIOR]
> Explain the sequencing choice: setting the driver last in phase 1 means every earlier step is a small refactor on the SQLite stack you already run, and the one risky switch is isolated in its own release where a regression is easy to attribute.

### Q16. `BundledSQLiteDriver` or the framework SQLite?

The framework SQLite (`SupportSQLite` or `AndroidSQLiteDriver`) adds nothing to the APK but its version depends on the device's Android release, so features like the JSON functions, `RETURNING`, `DROP COLUMN` or the native upsert syntax may be missing on older devices, and behaviour can differ subtly. `BundledSQLiteDriver` ships a known SQLite build with the app: same version on every device and every KMP platform, no `CursorWindow` row size limit, at the cost of native library size per ABI.

For a KMP app or one that relies on newer SQLite features, bundled. For a size-sensitive Android-only app that uses plain SQL, the framework driver is fine.

### Q17. Room, SQLDelight or Realm for a new project in 2026?

Room by default on Android: Jetpack-supported, verified SQL, auto migrations, Paging integration, and since 2.7 Kotlin Multiplatform, with web targets in 3.0. SQLDelight if the team wants schema-first SQL (`.sq` files generate Kotlin), already uses it in KMP, or needs its mature JS support and migration verification; both are good. Realm I would not pick for a new project: MongoDB deprecated Atlas Device Sync and the Realm Device SDKs, and an object database also gives up SQL tooling, joins and the inspection tools Android Studio has for SQLite.

The deciding factors are team familiarity, KMP targets, and whether you want Kotlin classes or SQL files as the source of truth for the schema.

### Q18. How do you use Room in a multi-process app?

One `RoomDatabase` per process on the same file, built with `enableMultiInstanceInvalidation()`, so a write in the sync process invalidates `Flow` queries in the UI process. SQLite itself handles cross-process locking on the file. Keep writes in one process where possible to avoid contention, and remember that `ProcessLifecycleOwner`, in-memory caches and singletons are per process. Many apps that think they need multiple processes do not; a single process with WorkManager is simpler.

### Q19. Design the local database for an offline-first chat app.

Tables: `conversation`, `message`, `user`, `participant` (junction), and an `outbox` (or a status column on `message`) for locally created messages not yet acknowledged. Messages have both a client-generated ID (stable across retries, used for idempotency) and a nullable server ID and server sequence number. Indices: `message(conversationId, serverSequence)` for timelines (the server's order, with unsent messages shown last), `message(status)` for the outbox query. A `sync_state` table stores per-conversation cursors.

The UI reads only from Room: the timeline is a `PagingSource` or a `Flow` of the latest N messages, the inbox is a flat projection. Sync writes server pages in transactions with `@Upsert` and advances the cursor in the same transaction. Sending inserts a `PENDING` message and enqueues a WorkManager job that posts each conversation's pending messages in order and marks them `SENT`; a failed message is not overtaken by a later one. For the hot inbox, I would denormalise `unreadCount` and `lastMessagePreview` onto `conversation`, updated in the same transaction as message writes, instead of correlated subqueries per row.

> [!SENIOR]
> Talk about retention and size: cap messages per conversation locally, delete old media references, `VACUUM` rarely (it rewrites the file, and may renumber the implicit `rowid`s that an FTS table links to), and track database size in analytics. Also mention that the schema is now a public contract with every installed version, so additive changes and feature flags beat destructive redesigns.

## Problem solving

### Problem 1: Split a column without losing data

Version 1 of `contact` has an integer `id`, `fullName TEXT NOT NULL` and a unique `phone TEXT NOT NULL`. Version 2 must have `firstName TEXT NOT NULL` and `lastName TEXT` (nullable), and drop `fullName`. Write the migration and its test. Assume the device SQLite may be older than 3.35 (no `DROP COLUMN`).

#### Solution

A data transformation plus a column removal: a manual migration with the recreate-table sequence. Split on the first space in SQL so the work stays inside SQLite.

```kotlin
val MIGRATION_1_2 = object : Migration(1, 2) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS contact_new (
              id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
              firstName TEXT NOT NULL,
              lastName TEXT,
              phone TEXT NOT NULL)
            """.trimIndent(),
        )
        db.execSQL(
            """
            INSERT INTO contact_new (id, firstName, lastName, phone)
            SELECT id,
              CASE WHEN instr(trim(fullName), ' ') > 0
                   THEN substr(trim(fullName), 1, instr(trim(fullName), ' ') - 1)
                   ELSE trim(fullName) END,
              CASE WHEN instr(trim(fullName), ' ') > 0
                   THEN trim(substr(trim(fullName), instr(trim(fullName), ' ') + 1))
                   ELSE NULL END,
              phone
            FROM contact
            """.trimIndent(),
        )
        db.execSQL("DROP TABLE contact")
        db.execSQL("ALTER TABLE contact_new RENAME TO contact")
        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS index_contact_phone ON contact (phone)")
    }
}

@Test
fun migrate1To2_splitsNames() {
    helper.createDatabase(DB, 1).use { db ->
        db.execSQL("INSERT INTO contact (id, fullName, phone) VALUES (1, 'Ada Lovelace', '1')")
        db.execSQL("INSERT INTO contact (id, fullName, phone) VALUES (2, 'Cher', '2')")
        db.execSQL("INSERT INTO contact (id, fullName, phone) VALUES (3, '  Jean Luc Picard ', '3')")
    }
    val db = helper.runMigrationsAndValidate(DB, 2, true, MIGRATION_1_2)
    db.query("SELECT firstName, lastName FROM contact ORDER BY id").use { c ->
        c.moveToNext(); assertEquals("Ada", c.getString(0)); assertEquals("Lovelace", c.getString(1))
        c.moveToNext(); assertEquals("Cher", c.getString(0)); assertTrue(c.isNull(1))
        c.moveToNext(); assertEquals("Jean", c.getString(0)); assertEquals("Luc Picard", c.getString(1))
    }
}
```

Copy the `CREATE TABLE` from `schemas/.../2.json` so validation passes (it compares column names, types, nullability, primary key, foreign keys and indices). Keep the `id` values so foreign keys from other tables stay valid. Cost is O(n) in rows, in one transaction that Room opens for you. The test covers the edge cases that real data has: single names and stray whitespace. On a newer SQLite (bundled driver), you could add columns, update and `ALTER TABLE ... DROP COLUMN`, but the recreate approach works everywhere.

### Problem 2: The inbox that recomposes on every message

The inbox screen shows 200 conversations with last message and unread count using the correlated-subquery `observeInbox()` above. During an active sync of a busy group, the inbox query runs dozens of times per second and the list janks. Fix it.

#### Solution

Three causes: each message insert is its own transaction (one invalidation each), the query re-runs on any change to `message`, and the query does two correlated subqueries per conversation.

1. **Batch writes**: the sync writes each page in one `withTransaction`, so a page of 100 messages causes one invalidation, not 100.
2. **Denormalise the summary**: add `lastMessagePreview`, `lastActivityAt` and `unreadCount` to `conversation`, maintained in the same transaction as the message writes. The inbox query becomes a plain indexed read of one table and no longer depends on `message` at all, so writes that touch only `message` (a delivery status, for example) do not re-run it.
3. **Stop equal emissions** with `distinctUntilChanged()`, and give the list stable keys so only changed rows recompose.

```kotlin
@Dao
interface InboxDao {
    @Query("SELECT id, title, lastMessagePreview, unreadCount FROM conversation ORDER BY lastActivityAt DESC")
    fun observeInbox(): Flow<List<InboxSummary>>

    // COALESCE keeps the old time when no messages are left
    @Query(
        """
        UPDATE conversation SET
          lastMessagePreview = (SELECT body FROM message WHERE conversationId = :id ORDER BY sentAt DESC LIMIT 1),
          lastActivityAt = COALESCE((SELECT MAX(sentAt) FROM message WHERE conversationId = :id), lastActivityAt),
          unreadCount = (SELECT COUNT(*) FROM message WHERE conversationId = :id AND isRead = 0)
        WHERE id = :id
        """,
    )
    suspend fun refreshSummary(id: String)
}

data class InboxSummary(val id: String, val title: String, val lastMessagePreview: String?, val unreadCount: Int)

suspend fun ChatDatabase.applyPage(conversationId: String, page: List<MessageEntity>) =
    withTransaction {
        messageDao().upsert(page)
        inboxDao().refreshSummary(conversationId)   // same transaction: one invalidation
    }
```

Add an index on `conversation(lastActivityAt)` for the sort. Trade-off: denormalised columns can drift if some write path forgets to refresh them, so all message writes go through one repository function, and a periodic consistency check (or a debug assertion in tests) recomputes and compares. The inbox now costs O(conversations) with an index scan, and sync of one group invalidates the inbox once per page.

### Problem 3: Deduplicated bulk import with progress

Import up to 50,000 contacts from a file into Room. Phone numbers are unique; an existing contact with the same phone must be updated, not duplicated, and must keep its `id` (other tables reference it). Report progress to the UI and keep the app responsive.

#### Solution

A unique index on `phone`, a lookup of existing IDs per chunk, `@Upsert` keyed on the primary key, chunked transactions and progress from a `Flow`.

```kotlin
@Entity(tableName = "contact", indices = [Index(value = ["phone"], unique = true)])
data class ContactEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val firstName: String,
    val lastName: String?,
    val phone: String,
)

data class PhoneId(val id: Long, val phone: String)

@Dao
interface ContactDao {
    @Query("SELECT id, phone FROM contact WHERE phone IN (:phones)")
    suspend fun idsForPhones(phones: List<String>): List<PhoneId>

    // id = 0 inserts a new row; a known id updates that row in place
    @Upsert
    suspend fun upsert(contacts: List<ContactEntity>)
}

class ContactImporter(private val db: ContactsDatabase) {
    private val dao = db.contactDao()

    fun import(rows: Sequence<ContactRow>, total: Int): Flow<Int> = flow {
        var done = 0
        // 500 keeps the IN list under the 999 host parameter limit of older SQLite
        rows.chunked(500).forEach { chunk ->
            val deduped = chunk.associateBy { normalise(it.phone) }       // last row wins in the file
            db.withTransaction {
                val existing = dao.idsForPhones(deduped.keys.toList())
                    .associate { it.phone to it.id }
                dao.upsert(
                    deduped.map { (phone, row) ->
                        ContactEntity(
                            id = existing[phone] ?: 0,                     // keep the existing id
                            firstName = row.first,
                            lastName = row.last,
                            phone = phone,
                        )
                    },
                )
            }
            done += chunk.size
            emit(done * 100 / total)               // progress after each committed chunk
        }
    }.flowOn(Dispatchers.Default)                  // parsing and mapping off the main thread

    private fun normalise(phone: String) = phone.filter { it.isDigit() || it == '+' }
}
data class ContactRow(val first: String, val last: String?, val phone: String)
```

Why not `REPLACE`: it would delete the old row and insert a new one with a new `id`, breaking references and firing cascades. Why not a bare `@Upsert` of new entities: it falls back to an update by primary key, and a new entity's key is `0`, so a phone conflict would not update the existing row (from Room 3.1 on SQLite 3.24+ it throws). Looking up IDs first makes the upsert target the right row, and doing it inside the same transaction means no other writer can insert the same phone in between.

Chunks of a few hundred rows keep each transaction short (other writes are not starved), commit progress so a crash loses at most one chunk, and still remove the per-row commit cost that makes naive imports slow. Run it from a `CoroutineWorker` if it must survive leaving the screen. Complexity is O(n log n) for n rows (index lookups and inserts into B-trees). Normalising phones before the lookup is what makes deduplication correct, and deduplicating within the chunk avoids a unique constraint failure when the file itself contains duplicates.

## Recap

- Room verifies SQL at compile time with KSP and generates DAO implementations; the identity hash catches schema changes without a version bump.
- Two generations: Room 2.x (`androidx.room`, maintenance, 2.8.5) and Room 3.0 (`androidx.room3`, stable July 2026, KSP and coroutines only, `SQLiteDriver` only, web targets).
- `Flow` queries re-run through the invalidation tracker: triggers, a modification log, per-table granularity; use `distinctUntilChanged` and transactions.
- Room is main-safe for `suspend` and `Flow`; WAL (default) lets readers and one writer run concurrently; the database is three files.
- Transactions: `@Transaction`, `withTransaction` (2.x), `withWriteTransaction` (3.0); keep them short, no network inside, no blocking waits.
- `@Upsert` updates in place; `REPLACE` deletes and reinserts, firing cascades.
- Relations: `@Relation` (needs `@Transaction`, loads everything), multimap, or flat projections for lists.
- Migrations: export schemas to git, auto migrations with specs for renames and deletes, manual recreate-table for type changes, test with `MigrationTestHelper`, destructive fallback only for caches.
- Performance: transactions for bulk writes, composite indices checked with `EXPLAIN QUERY PLAN`, FTS instead of `LIKE '%x%'`, no large blobs in rows.
- Choose Room by default, SQLDelight for SQL-first or established KMP setups; avoid Realm for new work.
