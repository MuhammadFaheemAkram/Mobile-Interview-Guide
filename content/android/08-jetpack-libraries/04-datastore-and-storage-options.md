---
title: DataStore & Storage Options
summary: Why SharedPreferences causes ANRs and data bugs, how DataStore works (Preferences versus typed DataStore, atomic updates, corruption handling, multi-process), migrating from SharedPreferences, synchronous access, and choosing between internal, cache, external, MediaStore and backup-aware storage for each kind of data.
level: core
tags: [android, kotlin, jetpack, datastore, sharedpreferences, storage, scoped-storage, mediastore, backup]
checked: 2026-12-23
---

## Overview

Every app stores small key-value settings, structured data, files and media. For a decade the default for settings was `SharedPreferences`, and it is still in most codebases. Jetpack **DataStore** replaces it with a coroutine and `Flow` based API that never blocks the main thread, reports errors and updates data atomically.

DataStore comes in two flavours:

- **Preferences DataStore**: typed keys, untyped schema, the direct replacement for `SharedPreferences`.
- **Typed DataStore** (often called Proto DataStore): one immutable object of your own type, serialised with Protocol Buffers or kotlinx.serialization, with a real schema.

The second half of this page is about **where** data should live on Android: internal storage, the cache directory, app-specific external storage, shared storage through `MediaStore` and the Storage Access Framework, and what Auto Backup copies. Interviewers ask this as a design question ("where would you store each of these?") and as a debugging question ("why do we get ANRs in `QueuedWork`?").

> [!NOTE]
> Versions on this page: DataStore 1.3.0 is the current stable release (October 2026), 1.4.0 is in alpha. 1.1 added multi-process support and Kotlin Multiplatform, 1.2 added Direct Boot support and a Guava API for Java, 1.3 added `datastore-tink` encryption, web storage for KMP and `DataStore.Builder`. Encryption keys and the Keystore are covered in Android Security; databases in Room.

## How it works under the hood

### Why `SharedPreferences` causes problems

`SharedPreferences` stores a map in an XML file under `shared_prefs/`. Its implementation explains its bugs:

- **Whole file in memory, loaded lazily.** `getSharedPreferences(name)` starts loading the XML on a background thread, but the first `getString`/`getInt` waits until loading has finished. Called from `Application.onCreate` or an activity, that is disk I/O on the main thread, invisible in the code.
- **Every write rewrites the whole file.** There are no partial writes. A large preferences file (people store JSON blobs) makes every `apply` expensive.
- **`commit()` vs `apply()`.** `commit()` writes synchronously on the calling thread and returns a `Boolean`. `apply()` updates the in-memory map immediately and queues the disk write. It looks asynchronous, but the framework waits for queued writes (`QueuedWork.waitToFinish()`) on the main thread when an activity is stopped (`onStop`), and when a service handles a start command or is stopped. Many queued writes, or a slow disk, block the main thread at exactly those moments: a well-known source of ANRs in Play vitals with `QueuedWork` in the stack.
- **No error signalling.** `apply()` cannot report a failed write. Parse errors on load silently give you an empty map.
- **No type safety.** `putInt("count")` then `getString("count")` throws `ClassCastException` at runtime.
- **No consistency.** Two threads doing read-modify-write (`count = get + 1; put(count)`) lose updates; there is no transaction.
- **Multi-process does not work.** `MODE_MULTI_PROCESS` was deprecated in API 23 and never gave reliable cross-process consistency.
- **Listener trap.** `registerOnSharedPreferenceChangeListener` keeps listeners in a weak map, so a lambda that nothing else references is garbage collected and stops firing.

```mermaid
sequenceDiagram
  participant UI as MainThread
  participant SP as SharedPrefs
  participant Q as QueuedWork
  participant D as Disk
  UI->>SP: edit, putString, apply
  SP->>SP: update in-memory map
  SP->>Q: enqueue full-file write
  Q->>D: write XML in background
  UI->>Q: activity onStop, waitToFinish
  Note over UI,Q: main thread blocks until all queued writes finish
```

### DataStore's model

DataStore manages **one value of type `T` per file**. For Preferences DataStore, `T` is `Preferences` (an immutable map with typed keys); for typed DataStore, `T` is your immutable class.

- **Reads**: `data: Flow<T>`. The first collection reads and deserialises the file on DataStore's dispatcher, then caches the value in memory. Collectors receive the current value and every new value after a successful write. Read errors are delivered as exceptions in the flow, not swallowed.
- **Writes**: `updateData { current -> new }` (or `edit { prefs -> ... }` for Preferences). Updates are **serialised**: a single internal actor processes them one by one, each transform sees the result of the previous one, so read-modify-write is atomic. The call suspends until the new value is durably written, and throws if the write fails.
- **Durability**: the new value is written to a temporary file which is then renamed over the old one. Rename within a directory is atomic, so a crash mid-write leaves the previous file intact.
- **Corruption**: if deserialisation throws `CorruptionException`, a `CorruptionHandler` decides what to do, typically `ReplaceFileCorruptionHandler { defaultValue }`. Without one, the exception surfaces in `data` and `updateData`.

```mermaid
flowchart TD
  U1["updateData from ViewModel"] --> A["Single update actor"]
  U2["updateData from Worker"] --> A
  A --> T["transform current value"]
  T --> E{"new value equals current"}
  E -->|"yes"| N["no write"]
  E -->|"no"| W["serialise to temp file, then atomic rename"]
  W --> C["update in-memory cache"]
  C --> F["data Flow emits to all collectors"]
```

Two rules follow from the design and are enforced at runtime:

1. **One `DataStore` instance per file per process.** Two instances would each cache and write the file independently. DataStore detects this and throws `IllegalStateException` when reading or updating. The `preferencesDataStore` and `dataStore` property delegates at the top level of a file, or a DI singleton, guarantee one instance.
2. **`T` must be immutable.** DataStore compares and caches values; mutating an object it handed out corrupts that cache invisibly. Protobuf-generated classes and Kotlin data classes with `val` properties (and immutable collections) satisfy this.

### Preferences DataStore versus typed DataStore

| | Preferences DataStore | Typed DataStore (Proto or kotlinx.serialization) |
| --- | --- | --- |
| Value | `Preferences`, a map of typed keys | Your own immutable class |
| Schema | None: keys are created in code | Defined by `.proto` or a `@Serializable` class |
| Type safety | Per key (`intPreferencesKey`) | Whole object, compile time |
| Defaults | Handled at every read site (`?: default`) | One `defaultValue` in the serializer |
| Evolution | Add keys freely; renames are manual | Proto: field numbers; JSON: defaults and `ignoreUnknownKeys` |
| Setup | One delegate | Serializer, plus protobuf Gradle plugin for Proto |
| Best for | A handful of independent flags | Settings objects, structured state, anything with invariants |

kotlinx.serialization with JSON is a common choice for typed DataStore in Kotlin-first teams because it avoids the protobuf toolchain; protobuf gives a compact binary format and well-defined schema evolution rules.

### Multi-process DataStore

`MultiProcessDataStoreFactory.create(serializer, produceFile)` (stable since 1.1) coordinates several processes on the same file with file locks and a shared version counter, so each process sees the others' writes and updates stay atomic across processes. Every process must create the store this way; mixing a single-process and a multi-process instance on the same file is unsupported. It costs more per operation than the single-process store, so use it only where a second process (a `:sync` or `:media` service) really writes the same data.

### Migrations

`DataMigration<T>` has three functions: `shouldMigrate(current)`, `migrate(current)` and `cleanUp()`. Migrations passed to the builder run **before the first read or write**; if one throws, the read fails and the migration is attempted again next time; `cleanUp` runs only after the migrated value is committed.

`SharedPreferencesMigration` is the built-in one: it copies keys from a `SharedPreferences` file into the DataStore and then deletes those keys (and the file if it is empty). For typed DataStore you pass a lambda that maps the old preferences (`SharedPreferencesView`) onto your object. The same mechanism handles your own schema changes, for example a `schemaVersion` field in a typed store.

### Synchronous access

DataStore has no synchronous getter on purpose. When something must read a value synchronously (an OkHttp interceptor needs the base URL or a token, an old Java API returns a value), the options are:

- **Keep an in-memory copy**: an application-scoped `StateFlow` built with `stateIn` from `data`, preloaded early at startup off the main thread, read with `.value`.
- **Preload, then block briefly**: start `data.first()` early in a background coroutine; later `runBlocking { data.first() }` returns from the cache almost immediately. Doing it cold on the main thread is the same main-thread I/O that made `SharedPreferences` dangerous.

### Newer DataStore features worth knowing

| Feature | Version | What it gives |
| --- | --- | --- |
| Kotlin Multiplatform, `OkioStorage` and `FileStorage` | 1.1 | Same store on Android, iOS, JVM; `FileStorage` is the default on Android since 1.1.4 |
| `MultiProcessDataStoreFactory` stable | 1.1 | Cross-process consistency |
| Direct Boot (`createInDeviceProtectedStorage`, `deviceProtectedDataStore`) | 1.2 | Settings readable before the user unlocks the device, for alarms and similar |
| `datastore-guava` (`GuavaDataStore`) | 1.2 | `ListenableFuture` API for Java code |
| `datastore-tink` (`AeadSerializer`) | 1.3 | Encrypts the serialised bytes with a Tink AEAD primitive |
| `DataStore.Builder` | 1.3 | Builder alternative to `DataStoreFactory`, takes a `CoroutineContext` |
| Web storage for KMP | 1.3 | Session storage, local storage and OPFS on web targets |

### Where data can live on Android

```mermaid
flowchart TD
  D["What kind of data"] --> P["Private to the app"]
  D --> S["Shared with the user or other apps"]
  P --> I["Internal: filesDir, databases, datastore"]
  P --> C["Cache: cacheDir, may be cleared"]
  P --> NB["noBackupFilesDir: excluded from backup"]
  P --> X["App-specific external: getExternalFilesDir"]
  S --> M["MediaStore: photos, video, audio, Downloads"]
  S --> SAF["Storage Access Framework and photo picker: user picks"]
```

| Location | API | Permission | Removed on uninstall | Backed up by Auto Backup |
| --- | --- | --- | --- | --- |
| Internal files | `filesDir`, `openFileOutput` | None | Yes | Yes |
| Databases, DataStore, SharedPreferences | `getDatabasePath`, `filesDir/datastore`, `shared_prefs` | None | Yes | Yes |
| Cache | `cacheDir` | None | Yes | No |
| No-backup | `noBackupFilesDir` | None | Yes | No |
| App-specific external | `getExternalFilesDir(type)`, `externalCacheDir` | None (API 19+) | Yes | Files yes, external cache no |
| Shared media | `MediaStore` | None for own files; `READ_MEDIA_*` to read others' (API 33+) | No | No (user's data) |
| User-chosen documents | SAF (`ACTION_CREATE_DOCUMENT`, `ACTION_OPEN_DOCUMENT`), photo picker | None | No | No |

Key facts:

- **Internal storage** is private to the app's Linux user and, on devices launching with Android 10 or later, protected by file-based encryption tied to the user's credentials. It is the default for anything private.
- **The cache directory** can be cleared by the system when storage is low, and by the user from settings. `StorageManager.getCacheQuotaBytes` (API 26) gives the app's quota; apps above it are cleared first. Anything in cache must be re-creatable.
- **App-specific external storage** used to mean "the SD card". Today it is usually the same physical storage, is not more secure (and on older versions other apps with storage permission could read it), and exists mainly for large files you want counted separately. Do not put secrets there.
- **Scoped storage**: introduced in Android 10 and enforced for apps targeting Android 11 (API 30) or higher (`requestLegacyExternalStorage` is then ignored). Apps write to shared collections through `MediaStore` without any permission and read other apps' media only with `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO` or `READ_MEDIA_AUDIO` (Android 13+), or partial access to selected photos (Android 14+). The photo picker and SAF avoid permissions entirely. `MANAGE_EXTERNAL_STORAGE` ("all files access") is restricted by Google Play policy to file managers, backup apps and similar. The Permissions & Privacy topic covers the permission flow.
- **Auto Backup** (API 23+) backs up up to 25 MB per app to the user's Google account, including files, databases, shared preferences and DataStore files, excluding cache and no-backup directories. On Android 12+ `dataExtractionRules` controls cloud backup and device-to-device transfer separately; older versions use `fullBackupContent`.

### Encryption at rest

Two layers: the **platform** encrypts internal storage with file-based encryption on modern devices, which protects a lost, locked phone. **App-level encryption** adds protection where the threat model includes rooted devices, backups and forensic access to an unlocked device: tokens, health data, financial data.

`EncryptedSharedPreferences` and `EncryptedFile` from `androidx.security:security-crypto` are deprecated: every API in 1.1.0 is marked deprecated "in favour of existing platform APIs and direct use of Android Keystore". The current options are Tink directly, or DataStore with `datastore-tink`'s `AeadSerializer` wrapping your serializer, with the Tink keyset protected by a Keystore key. Key management belongs to the Android Security topic.

## Code examples

### The `SharedPreferences` patterns you will meet in legacy code

```kotlin
val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

// 1. Main-thread disk read on first access (blocks until the XML is loaded)
val token = prefs.getString("token", null)

// 2. apply(): returns at once, but the write is awaited on the main thread at onStop
prefs.edit().putLong("last_sync", System.currentTimeMillis()).apply()

// 3. Lost update: two threads read 5, both write 6
val count = prefs.getInt("launch_count", 0)
prefs.edit().putInt("launch_count", count + 1).apply()

// 4. The listener is held weakly: this lambda may stop firing after a GC
prefs.registerOnSharedPreferenceChangeListener { _, key -> println("changed $key") }
```

The KTX `edit { }` extension (`prefs.edit { putBoolean("x", true) }`) uses `apply()` by default and `commit = true` to switch. It changes the syntax, not the behaviour.

### Preferences DataStore with migration from `SharedPreferences`

```kotlin
import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.SharedPreferencesMigration
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import java.io.IOException

// Top level: exactly one instance per process for this file
private val Context.settingsStore: DataStore<Preferences> by preferencesDataStore(
    name = "settings",
    // Runs once before the first read: copies keys, then deletes them from the old file
    produceMigrations = { context -> listOf(SharedPreferencesMigration(context, "settings")) },
)

data class UserSettings(val notificationsEnabled: Boolean, val language: String?, val lastSync: Long)

class SettingsRepository(private val context: Context) {
    private object Keys {
        val NOTIFICATIONS = booleanPreferencesKey("notifications_enabled")
        val LANGUAGE = stringPreferencesKey("language")
        val LAST_SYNC = longPreferencesKey("last_sync")
    }

    val settings: Flow<UserSettings> = context.settingsStore.data
        .catch { e ->
            // Disk read errors arrive here; anything else is a bug and must crash.
            // After the fallback the flow completes, so this collector gets no later updates.
            if (e is IOException) emit(emptyPreferences()) else throw e
        }
        .map { p ->
            UserSettings(
                notificationsEnabled = p[Keys.NOTIFICATIONS] ?: true,
                language = p[Keys.LANGUAGE],
                lastSync = p[Keys.LAST_SYNC] ?: 0L,
            )
        }

    suspend fun setNotifications(enabled: Boolean) {
        context.settingsStore.edit { it[Keys.NOTIFICATIONS] = enabled }   // atomic, suspends until durable
    }

    suspend fun recordSync(at: Long) {
        context.settingsStore.edit { it[Keys.LAST_SYNC] = at }
    }
}
```

The old key names are kept so the migration copies values one to one. Defaults live in one mapping function, not at every call site.

### Typed DataStore with kotlinx.serialization, corruption handling and a schema migration

```kotlin
import androidx.datastore.core.CorruptionException
import androidx.datastore.core.DataMigration
import androidx.datastore.core.DataStore
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.Serializer
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import androidx.datastore.dataStoreFile
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.InputStream
import java.io.OutputStream

@Serializable
data class AppPreferences(
    val schemaVersion: Int = 2,
    val theme: Theme = Theme.SYSTEM,
    val dynamicColor: Boolean = true,
    val pinnedTopicIds: List<String> = emptyList(),   // List is read-only; never cast and mutate it
)

@Serializable
enum class Theme { SYSTEM, LIGHT, DARK }

object AppPreferencesSerializer : Serializer<AppPreferences> {
    private val json = Json {
        ignoreUnknownKeys = true   // a newer app version may have written extra fields
        encodeDefaults = true
    }

    override val defaultValue = AppPreferences()

    override suspend fun readFrom(input: InputStream): AppPreferences =
        try {
            json.decodeFromString(AppPreferences.serializer(), input.readBytes().decodeToString())
        } catch (e: SerializationException) {
            throw CorruptionException("Cannot read app preferences", e)
        }

    override suspend fun writeTo(t: AppPreferences, output: OutputStream) {
        output.write(json.encodeToString(AppPreferences.serializer(), t).encodeToByteArray())
    }
}

/**
 * Version 1 files (saved with schemaVersion = 1) could contain duplicate pins; clean them once.
 * This works only because version 1 wrote its schemaVersion: a file without the field decodes as 2.
 */
object PinnedTopicsMigration : DataMigration<AppPreferences> {
    override suspend fun shouldMigrate(currentData: AppPreferences) = currentData.schemaVersion < 2
    override suspend fun migrate(currentData: AppPreferences) =
        currentData.copy(schemaVersion = 2, pinnedTopicIds = currentData.pinnedTopicIds.distinct())
    override suspend fun cleanUp() = Unit
}

// In a DI module, as a singleton
fun provideAppPreferencesStore(context: Context, ioScope: CoroutineScope): DataStore<AppPreferences> =
    DataStoreFactory.create(
        serializer = AppPreferencesSerializer,
        corruptionHandler = ReplaceFileCorruptionHandler { AppPreferencesSerializer.defaultValue },
        migrations = listOf(PinnedTopicsMigration),
        scope = ioScope,                                   // e.g. CoroutineScope(Dispatchers.IO + SupervisorJob())
        produceFile = { context.dataStoreFile("app_preferences.json") },
    )

suspend fun DataStore<AppPreferences>.togglePinned(topicId: String) = updateData { current ->
    val pinned = current.pinnedTopicIds
    current.copy(pinnedTopicIds = if (topicId in pinned) pinned - topicId else pinned + topicId)
}
```

`updateData` gives an atomic read-modify-write: two quick taps on "pin" from different coroutines cannot lose one another's change. `ReplaceFileCorruptionHandler` resets to defaults instead of failing forever; log it, because silent resets hide bugs.

### Reading a value synchronously in an OkHttp interceptor

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException

class EnvironmentHolder(store: DataStore<AppEnvironment>, appScope: CoroutineScope) {
    // Eagerly loaded at startup on DataStore's dispatcher, then kept in memory
    val current: StateFlow<AppEnvironment?> = store.data
        .map<AppEnvironment, AppEnvironment?> { it }
        // Uncaught, a disk read error would fail the coroutine in appScope and crash the app
        .catch { e -> if (e is IOException) emit(AppEnvironment.DEFAULT) else throw e }
        .stateIn(appScope, SharingStarted.Eagerly, initialValue = null)
}

class EnvironmentInterceptor(private val holder: EnvironmentHolder) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        // OkHttp calls this on its own background threads, never the main thread
        val env = holder.current.value ?: AppEnvironment.DEFAULT   // not loaded yet: safe default
        val request = chain.request().newBuilder()
            .header("X-Env", env.name)
            .build()
        return chain.proceed(request)
    }
}

@kotlinx.serialization.Serializable
data class AppEnvironment(val name: String) {
    companion object { val DEFAULT = AppEnvironment("production") }
}
```

The interceptor never blocks on disk and never calls `runBlocking`. If a value is truly required before the first request (an auth token), the request path can suspend on `holder.current.filterNotNull().first()` in a repository before calling Retrofit, which is the coroutine-friendly place to wait.

### Multi-process DataStore

```kotlin
import androidx.datastore.core.MultiProcessDataStoreFactory

// Same code in the app process and in the ":sync" service process
val syncStateStore: DataStore<SyncState> = MultiProcessDataStoreFactory.create(
    serializer = SyncStateSerializer,
    produceFile = { context.dataStoreFile("sync_state.json") },
)
```

Every process that touches `sync_state.json` must use `MultiProcessDataStoreFactory`. Each process still keeps one instance.

### Testing DataStore on the JVM

```kotlin
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CounterStoreTest {
    @get:Rule val tmp = TemporaryFolder()
    private val key = intPreferencesKey("count")

    @Test
    fun `concurrent increments are not lost`() = runTest {
        val store = PreferenceDataStoreFactory.create(
            scope = backgroundScope,                                  // cancelled when the test ends
            produceFile = { tmp.newFile("test.preferences_pb") },     // extension is checked
        )
        val jobs = List(100) { launch { store.edit { it[key] = (it[key] ?: 0) + 1 } } }
        jobs.forEach { it.join() }
        assertEquals(100, store.data.first()[key])
    }
}
```

`datastore-preferences-core` is pure Kotlin, so this runs as a local unit test. The same test with `SharedPreferences` would need Robolectric and would fail the "not lost" assertion under real concurrency.

### Encrypting a typed DataStore with `datastore-tink`

```kotlin
import androidx.datastore.tink.AeadSerializer
import com.google.crypto.tink.Aead
import com.google.crypto.tink.RegistryConfiguration

// keysetHandle comes from Tink's Android keyset manager, wrapped by a Keystore key
// (see Android Security for key generation, rotation and backup implications)
val encryptedSerializer = AeadSerializer(
    aead = keysetHandle.getPrimitive(RegistryConfiguration.get(), Aead::class.java),
    wrappedSerializer = SessionSerializer,
    associatedData = "session.json".encodeToByteArray(),   // binds ciphertext to this file
)

val sessionStore = DataStoreFactory.create(
    serializer = encryptedSerializer,
    produceFile = { context.dataStoreFile("session.json") },
)
```

### Saving an image to the gallery under scoped storage

```kotlin
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

suspend fun saveToGallery(context: Context, bitmap: Bitmap, name: String): Uri? =
    withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val collection =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            } else {
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI   // needs WRITE_EXTERNAL_STORAGE maxSdkVersion 28
            }
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "$name.jpg")
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/MyApp")
                put(MediaStore.Images.Media.IS_PENDING, 1)    // hidden from other apps while writing
            }
        }
        val uri = resolver.insert(collection, values) ?: return@withContext null
        try {
            val written = resolver.openOutputStream(uri)
                ?.use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) } // false if encoding failed
                ?: error("No output stream for $uri")
            check(written) { "Could not encode the image" }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
            uri
        } catch (e: Exception) {
            resolver.delete(uri, null, null)                    // do not leave a broken entry
            throw e
        }
    }
```

No permission is needed on Android 10+ to add your own media. To read the user's photos, prefer the photo picker (`PickVisualMedia`), which needs no permission at all.

### Backup rules: exclude what cannot or should not be restored

```xml
<!-- res/xml/data_extraction_rules.xml, referenced by android:dataExtractionRules (Android 12+) -->
<data-extraction-rules>
    <cloud-backup>
        <!-- Encrypted with a Keystore key, which is never backed up: ciphertext would be useless -->
        <exclude domain="file" path="datastore/session.json" />
        <!-- Server data that sync can rebuild -->
        <exclude domain="database" path="cache.db" />
    </cloud-backup>
    <device-transfer>
        <exclude domain="file" path="datastore/session.json" />
    </device-transfer>
</data-extraction-rules>
```

```xml
<!-- res/xml/backup_rules.xml, referenced by android:fullBackupContent (Android 6 to 11) -->
<full-backup-content>
    <exclude domain="file" path="datastore/session.json" />
    <exclude domain="database" path="cache.db" />
</full-backup-content>
```

Database exclusions should cover the WAL companion files too (`cache.db-wal`, `cache.db-shm`) where your configuration includes them.

## Pitfalls and interview traps

> [!TRAP]
> **"`apply()` is asynchronous, so it can never cause an ANR."** The write is queued, but the framework waits for the queue on the main thread when an activity stops and when a service handles a start command or stops. Many or large `apply()` calls show up in Play vitals as ANRs inside `QueuedWork.waitToFinish`. Moving to DataStore removes the hidden wait.

> [!TRAP]
> **"I'll create the DataStore where I need it."** A second instance for the same file in the same process makes DataStore throw `IllegalStateException` on read or update. Declare the delegate once at the top level of a file, or provide one instance from DI, and inject it.

> [!TRAP]
> **"`runBlocking { dataStore.data.first() }` in `onCreate` is fine, it's small."** On a cold start it reads and parses the file on the main thread, which is the exact problem DataStore exists to remove. Preload in the background and keep a `StateFlow`; block only where you can prove the value is already cached, and never on the main thread for a cold read.

> [!TRAP]
> **"DataStore is a good place for the list of cached articles."** DataStore rewrites the whole file on every update and keeps the whole value in memory. It has no queries, no partial updates and no referential integrity. Lists that grow, anything you query or page, and relational data belong in Room.

> [!TRAP]
> **"`catch` everything on `data` and emit defaults."** Only `IOException` means "could not read the file" (`CorruptionException` is a subclass of it). Catching every exception also hides bugs in your own mapping and serializer code, and silently resets user settings. Catch `IOException`, use a `CorruptionHandler` for corrupt files, and let everything else crash in testing.

> [!TRAP]
> **"`getExternalFilesDir` is safer because it is not internal storage."** It is less protected, not more: historically readable by apps with storage permission, possibly on removable media, and it is not where secrets belong. Internal storage is private to the app's Linux user.

> [!TRAP]
> **"`EncryptedSharedPreferences` is the recommended way to store tokens."** All of `security-crypto` is deprecated in 1.1.0 in favour of platform APIs and the Keystore. Use Tink directly or DataStore with `datastore-tink`, with the keyset protected by a Keystore key.

> [!WARNING]
> Data encrypted with an Android Keystore key and then restored by Auto Backup onto a new device cannot be decrypted: Keystore keys are never backed up. Apps that do not exclude such files crash or log the user out on first launch after a device migration. Exclude them in `dataExtractionRules` and `fullBackupContent`, and handle decryption failure by resetting that data.

> [!WARNING]
> Mutating the object you got from a typed DataStore (for example casting a `List` to `MutableList` and adding to it) changes DataStore's cached value without a write. The UI may show a value that is not on disk and is lost on the next process start. Keep `T` deeply immutable and change it only inside `updateData`.

## Interview questions

### Q1. What is wrong with `SharedPreferences`?

It looks simple but hides main-thread I/O and has no consistency guarantees. The first read blocks until the XML file is loaded. `commit()` writes synchronously on the caller's thread. `apply()` returns at once, but the framework waits for pending writes on the main thread when activities stop and when services start or stop, which causes ANRs. Every write rewrites the whole file. Errors are swallowed. There is no type safety, so the wrong getter throws `ClassCastException`. Read-modify-write from two threads loses updates. Multi-process mode is deprecated and unreliable.

None of these are visible in the API, which is why they show up as unexplained ANRs and "my setting reset itself" bug reports rather than as code review comments.

### Q2. `apply()` versus `commit()`: which would you use and why does `apply()` still cause ANRs?

`commit()` writes to disk on the calling thread and returns whether it succeeded; it is fine on a background thread when you need the result. `apply()` updates memory immediately and queues the disk write, returning nothing. Use `apply()` from the main thread if you must stay on `SharedPreferences`.

The ANR comes from `QueuedWork`: to avoid losing data when the process is killed after the app leaves the screen, `ActivityThread` calls `QueuedWork.waitToFinish()` on the main thread after an activity's `onStop`, after a service's `onStartCommand` and when a service stops. (Waiting at `onPause` applied only to apps targeting Android 2.x, although many articles still repeat it.) If several large files have queued writes, the main thread waits for all of them, and the ANR stack points at Android internals rather than your code.

> [!SENIOR]
> Explain how you would find it: ANR clusters in Play vitals or Crashlytics with `QueuedWork.waitToFinish` frames, correlated with a feature that writes preferences on every scroll or keystroke. The fix order: stop writing hot values, move the store to DataStore, and audit preference file sizes.

### Q3. How does DataStore guarantee consistency?

It manages one immutable value per file and funnels all updates through a single actor. `updateData { current -> new }` runs transforms one at a time, each seeing the latest committed value, so read-modify-write is atomic within a process. The new value is written to a temporary file and atomically renamed over the old one, so a crash cannot leave a half-written file. `updateData` suspends until the write is durable and throws if it fails; only then does the `data` flow emit the new value to every collector.

Reads are served from an in-memory cache after the first load, and DataStore insists on exactly one instance per file so that cache is the only one.

### Q4. Preferences DataStore or typed DataStore?

Preferences DataStore for a handful of independent flags: it is a drop-in replacement for `SharedPreferences` with typed keys, no schema and no build setup. Typed DataStore when the data has structure or invariants: a settings object with a theme enum, a list of pinned items, a version number. You get compile-time type safety for the whole object, one place for defaults, and explicit schema evolution.

For typed DataStore, choose Protobuf when you want a compact binary format and protobuf's well-known evolution rules (and you accept the Gradle plugin), or kotlinx.serialization JSON when the team is Kotlin-first and wants no extra toolchain. In both cases the type must be immutable.

### Q5. Why must there be only one DataStore instance per file?

Each instance holds its own in-memory cache and its own update actor. Two instances would serialise their own updates but not each other's, so writes would overwrite each other and caches would disagree. DataStore detects multiple active instances for the same file in one process and throws `IllegalStateException`.

The practical answer: declare `by preferencesDataStore("settings")` once at the top level of a Kotlin file, or provide a singleton from Hilt or Koin. In tests, create a fresh store per test on a temporary file and cancel its scope at the end (`backgroundScope` in `runTest`).

### Q6. How do you handle read errors and corrupted files?

Two different cases. `IOException` while reading (the disk failed) is delivered through the `data` flow; handle it with `catch { if (it is IOException) emit(default) else throw it }` so the UI shows defaults and the app keeps running, without hiding real bugs. The flow completes after that fallback, so a new collection is needed to try reading again. A file that is readable but cannot be parsed makes your serializer throw `CorruptionException`; a `ReplaceFileCorruptionHandler { default }` passed to the builder replaces the file with a default value. `CorruptionException` is itself an `IOException`, so without a handler the `catch` above shows defaults while every later write keeps failing.

Log both, with the file name, because a corruption reset means users lost settings. DataStore 1.3 includes the file path in `CorruptionException` messages, and 1.4.0-alpha fixes a case where serializers that do not flush could leave zero-filled files after power loss.

### Q7. How do you migrate from `SharedPreferences` to DataStore without losing data?

Pass `SharedPreferencesMigration(context, "old_prefs_name")` in `produceMigrations` (or `migrations` for a factory). Before the first read, DataStore copies the keys into the new store, commits, and then deletes the migrated keys from the old file. For typed DataStore, the migration takes a lambda that maps the old `SharedPreferencesView` onto your object, which is also the place to fix types (an `Int` theme becomes an enum).

Then remove all remaining `SharedPreferences` reads for those keys in the same release, because after migration they return defaults. The migration retries if it throws, so it must be idempotent. Ship it with tests that create a real old preferences file and assert the migrated object.

### Q8. Something needs a setting synchronously. What do you do?

First question whether it really must be synchronous. Usually the caller can suspend: a repository can `first()` the value before making a request. If it is a synchronous API (an OkHttp interceptor, a Java callback), keep an application-scoped `StateFlow` built with `stateIn(appScope, SharingStarted.Eagerly, initial)` from `data`, start it early in `Application.onCreate` so the read happens in the background, and read `.value` with a safe default while not loaded.

`runBlocking { data.first() }` is acceptable only off the main thread and after a preload, when the call returns from memory. Doing it cold on the main thread reintroduces the main-thread disk read of `SharedPreferences`.

### Q9. How does multi-process DataStore work?

`MultiProcessDataStoreFactory.create(...)` coordinates processes on the same file: updates take a cross-process file lock, and a shared version counter tells each process when its cached value is stale so it re-reads. Every process must construct the store this way, and each process still has a single instance. It is slower than the single-process store, so use it only for data that more than one process writes, such as sync state shared between the UI process and a `:sync` service process. Mixing single-process and multi-process instances on the same file is unsupported.

### Q10. DataStore or Room?

DataStore for small, whole-value data read and written as a unit: settings, onboarding flags, a session object, the last selected tab. Room for anything that grows, that you query, sort, page or join, that needs partial updates or referential integrity, or that is shared with other entities. DataStore rewrites the entire file on each update and keeps it all in memory, so a list of thousands of items is both slow and memory-hungry there.

A rule of thumb: if you would want a `WHERE` clause, it is Room.

### Q11. How do you evolve a typed DataStore schema?

Treat the stored file as a contract with every installed version. With Protobuf: add fields with new numbers, never reuse or change a field's number or type, and rely on defaults for missing fields. With kotlinx.serialization JSON: give every new property a default, set `ignoreUnknownKeys = true` so an older app can read a file written by a newer one (downgrades and rollbacks happen), and avoid renaming properties without `@SerialName`.

For changes that need data transformation, keep a `schemaVersion` field, written to the file from the first release, and use a `DataMigration` that runs once when the version is old. Never rely on enum ordinals; serialise names or codes.

### Q12. Internal storage, cache, or external app-specific storage: how do you choose?

Internal (`filesDir`) for anything private that must persist: it is private to the app's Linux user, encrypted by the platform on modern devices, and backed up by default unless excluded. Cache (`cacheDir`) for anything re-creatable (thumbnails, HTTP cache, temporary exports): the system may delete it when storage is low, and the app's cache quota (`getCacheQuotaBytes`) decides who is cleared first. `noBackupFilesDir` for private data that must not be restored on another device (installation IDs, device-bound tokens). App-specific external storage for large, non-sensitive files where you want them separate from internal data; it is not more secure.

All of these are deleted on uninstall. Data the user expects to keep after uninstalling (their photos, exported documents) must go to shared storage.

### Q13. Explain scoped storage. How do you save a photo to the gallery and let the user pick a file?

Since Android 10, and enforced for apps targeting Android 11+, apps cannot browse the shared filesystem with file paths. Each app has its own private and app-specific directories, and shared files go through `MediaStore` (photos, videos, audio, downloads) or the Storage Access Framework (documents the user chooses). Writing your own media through `MediaStore` needs no permission: insert a row with `RELATIVE_PATH` and `IS_PENDING = 1`, write to the returned URI, then clear `IS_PENDING`. Reading other apps' media requires `READ_MEDIA_IMAGES`/`VIDEO`/`AUDIO` on Android 13+, and Android 14 lets users grant only selected photos.

To let the user pick, use the photo picker (`PickVisualMedia`) for images and video and `ACTION_OPEN_DOCUMENT` for other files; neither needs a permission, and `takePersistableUriPermission` keeps access across restarts. `MANAGE_EXTERNAL_STORAGE` is restricted by Play policy to apps whose core function needs broad file access.

### Q14. Where would you store each of these: auth token, theme preference, 5,000 cached products, downloaded podcast episodes, image thumbnails, a user's exported PDF?

| Data | Where | Why |
| --- | --- | --- |
| Auth token | Typed DataStore with `datastore-tink`, excluded from backup | Small, sensitive, must not restore to another device |
| Theme preference | Preferences DataStore | Small flag, observed by UI |
| 5,000 cached products | Room | Queried, paged, partially updated |
| Downloaded episodes | `filesDir` (or `getExternalFilesDir` for size), path in Room, excluded from backup | Large files, app-managed, re-downloadable but expensive; over 25 MB the app's cloud backup stops |
| Thumbnails | `cacheDir` via the image loader's disk cache | Re-creatable, may be cleared |
| Exported PDF | SAF `ACTION_CREATE_DOCUMENT` or `MediaStore.Downloads` | User owns it, must survive uninstall |

The answer interviewers want is the reasoning: lifetime, size, sensitivity, who owns it, whether it is queryable, and what happens on uninstall and on restore to a new device.

### Q15. Is data already encrypted at rest? When would you encrypt it yourself, and how?

Devices launching with Android 10 or later must use file-based encryption, so internal storage is encrypted with keys tied to the user's credentials, which protects a lost locked phone. App-level encryption adds protection against a rooted or compromised device, forensic extraction from an unlocked device, and backups. I add it for tokens, health and financial data, and anything regulation requires.

`EncryptedSharedPreferences` is deprecated (the whole `security-crypto` library is, in favour of platform APIs and the Keystore). Today: Tink with a keyset protected by an Android Keystore key, either directly for files or through `datastore-tink`'s `AeadSerializer` around a DataStore serializer. Pass associated data (the file name) so ciphertext cannot be swapped between files. Exclude encrypted files from backup, because the Keystore key does not travel.

### Q16. What does Auto Backup include, and what can go wrong?

On API 23+, Auto Backup copies up to 25 MB of app data to the user's Google Drive: files, databases, shared preferences and DataStore files, excluding the cache, code cache and no-backup directories. On Android 12+ `dataExtractionRules` configures cloud backup and device-to-device transfer separately; older versions use `fullBackupContent`. Restore happens at install time on a new device.

What goes wrong: restored files encrypted with a Keystore key that no longer exists; restored installation IDs or push tokens that now identify two devices; restored caches that are stale against a new server schema; and a restored database from an older app version, which your migrations must handle. Exclude device-bound and re-creatable data, and test restore with `adb shell bmgr`.

> [!SENIOR]
> Mention that backup is a product decision too: users expect settings and drafts to follow them to a new phone. Excluding everything is as wrong as including everything. Decide per file, document it next to the rules, and test both cloud restore and device transfer before a release that changes storage.

### Q17. How do you test code that uses DataStore?

Preferences and typed DataStore cores are pure Kotlin, so they run in local JVM tests. Create a real store per test with `PreferenceDataStoreFactory.create` or `DataStoreFactory.create`, using a `TemporaryFolder` file (Preferences files must end in `.preferences_pb`) and `runTest`'s `backgroundScope` so it is cancelled with the test. For repository tests, a real store on a temp file is usually better than a fake. For ViewModel tests, inject a fake repository. Test migrations by writing a real `SharedPreferences` file (Robolectric) or an old-format file and asserting the migrated value.

### Q18. In a multi-module app, how would you organise settings storage?

Each feature owns its own DataStore file and exposes a repository interface from its API module, rather than one shared "settings" file that every team edits. Shared app-wide settings (theme, locale) live in a `core:datastore` module with typed DataStore and a clear owner. Instances are created once in DI. Keys and serializers are internal to the owning module so no one reads another feature's keys directly.

This keeps migrations local, avoids merge conflicts in one giant proto, limits the blast radius of a corrupt file, and makes backup rules reviewable per feature. For Kotlin Multiplatform, DataStore 1.1+ runs in common code with `OkioStorage`, so the same repositories serve Android and iOS.

## Problem solving

### Problem 1: Migrate legacy settings with a type change

Legacy code stores `theme` in `SharedPreferences("app")` as an `Int` (0 system, 1 light, 2 dark) and `font_scale` as a `String` such as `"1.15"`. Move both to the typed `AppPreferences` DataStore, where `theme` is an enum and `fontScale` a `Float`, without losing values and without reading `SharedPreferences` afterwards.

#### Solution

A typed `SharedPreferencesMigration` that maps old values defensively, limited to the two keys so unrelated keys in the same file are left alone.

```kotlin
import androidx.datastore.migrations.SharedPreferencesMigration
import androidx.datastore.migrations.SharedPreferencesView

@Serializable
data class AppPreferences(
    val schemaVersion: Int = 2,
    val theme: Theme = Theme.SYSTEM,
    val fontScale: Float = 1f,
)

fun legacySettingsMigration(context: Context) =
    SharedPreferencesMigration(
        context = context,
        sharedPreferencesName = "app",
        keysToMigrate = setOf("theme", "font_scale"),   // deleted from "app" after success
    ) { old: SharedPreferencesView, current: AppPreferences ->
        current.copy(
            theme = when (old.getInt("theme", 0)) {
                1 -> Theme.LIGHT
                2 -> Theme.DARK
                else -> Theme.SYSTEM                       // unknown values fall back, never crash
            },
            fontScale = old.getString("font_scale", null)
                ?.toFloatOrNull()
                ?.coerceIn(0.85f, 2f)
                ?: current.fontScale,
        )
    }

val Context.appPreferences: DataStore<AppPreferences> by dataStore(
    fileName = "app_preferences.json",
    serializer = AppPreferencesSerializer,
    produceMigrations = { context -> listOf(legacySettingsMigration(context)) },
)
```

The migration runs before the first read, once: after it commits, `cleanUp` removes the two keys, so `shouldMigrate` is false on the next start. Validation (`toFloatOrNull`, `coerceIn`, a default branch) matters because old files contain whatever any past version wrote. In the same release, delete every `getSharedPreferences("app")` read of those keys. Test it with Robolectric: write the old file, build the store on a temp file with the migration, assert `data.first()`.

### Problem 2: Settings needed by OkHttp and at cold start

The app supports a debug "environment switcher" (production, staging) stored in DataStore. The Retrofit base URL and an `X-Env` header depend on it. A teammate proposes `runBlocking { store.data.first() }` inside the interceptor and in `Application.onCreate`. Propose a better design.

#### Solution

Separate loading from reading. Load once in the background at startup and hold the value in memory; make the request path wait in a coroutine where waiting is natural.

```kotlin
// AppEnvironment holds the environment's name and its Retrofit baseUrl
class EnvironmentRepository(
    private val store: DataStore<AppEnvironment>,
    appScope: CoroutineScope,
) {
    val environment: StateFlow<AppEnvironment?> = store.data
        .map<AppEnvironment, AppEnvironment?> { it }
        .catch { e -> if (e is IOException) emit(AppEnvironment.DEFAULT) else throw e } // disk error
        .stateIn(appScope, SharingStarted.Eagerly, null)     // starts reading immediately, off main

    /** For suspending callers (repositories) that must not use a default. */
    suspend fun await(): AppEnvironment = environment.filterNotNull().first()

    suspend fun switchTo(env: AppEnvironment) = store.updateData { env }
}

class ApiFactory(private val envRepo: EnvironmentRepository) {
    private val cache = ConcurrentHashMap<String, ProductApi>()

    /** Base URL is fixed per Retrofit instance, so build one per environment, lazily. */
    suspend fun productApi(): ProductApi {
        val env = envRepo.await()
        return cache.getOrPut(env.name) { buildRetrofit(env.baseUrl).create(ProductApi::class.java) }
    }
}
```

The interceptor reads `environment.value ?: AppEnvironment.DEFAULT`, which never blocks. Repositories call `apiFactory.productApi()`, which suspends only until the first load finishes (milliseconds after startup). `Application.onCreate` only constructs the repository, which triggers the background read; it does no I/O itself. Switching environments writes through `updateData`, and the next API call picks the new instance. Trade-off: two Retrofit instances may exist in debug builds, which is acceptable; in release builds the switcher module is not included at all.

### Problem 3: Storage plan for an offline podcast app

Design storage for: subscriptions and episode metadata (tens of thousands of rows), playback positions updated every few seconds, downloaded audio files (GBs), artwork, user settings, an OPML export the user can share, and a "download only on Wi-Fi" flag. Cover backup and uninstall behaviour.

#### Solution

| Data | Storage | Backup | Notes |
| --- | --- | --- | --- |
| Subscriptions, episodes | Room | Yes | Queried, paged, joined; server can rebuild but re-sync is slow |
| Playback positions | Room column on episode, written at most every 10 s and on pause | Yes | Throttle writes; one transaction per save; never DataStore (whole-file rewrites) |
| Downloaded audio | `getExternalFilesDir(DIRECTORY_PODCASTS)` or `filesDir`, path and size in Room | No (exclude) | Gigabytes would pass the 25 MB limit, and then the app's cloud backup stops completely; re-downloadable |
| Artwork | Image loader disk cache in `cacheDir` | No | Re-creatable, system may clear under pressure |
| Settings, Wi-Fi flag | Preferences or typed DataStore | Yes | Small, observed by UI and by WorkManager constraints |
| OPML export | SAF `ACTION_CREATE_DOCUMENT` | User's file | User owns it, survives uninstall, no permission |

Design points: Room is the single source of truth for what is downloaded; a startup reconciliation job deletes orphaned files and clears paths whose files vanished (the user can clear storage, and external app-specific storage may be removed). Downloads run in WorkManager with the network constraint derived from the Wi-Fi flag. Check `StorageManager.getAllocatableBytes` or free space before large downloads and surface a clear error. On a new device, backup restores subscriptions, positions and settings but not audio, so the app shows episodes as "not downloaded" rather than broken. On uninstall, everything except the user's exported OPML is removed, which is what users expect.

## Recap

- `SharedPreferences` hides main-thread I/O (first read, `apply` waits at `onStop`), rewrites whole files, swallows errors, has no type safety and loses concurrent updates.
- DataStore holds one immutable value per file, exposes `data: Flow<T>`, serialises updates through one actor, and writes atomically through a temp file and rename.
- Exactly one instance per file per process (top-level delegate or DI singleton); mixing single and multi-process instances is unsupported.
- Preferences DataStore for a few flags; typed DataStore (Proto or kotlinx.serialization) for structured settings with a schema and one set of defaults.
- Handle `IOException` in `data`, corrupt files with `ReplaceFileCorruptionHandler`, and schema changes with `DataMigration`; `SharedPreferencesMigration` moves legacy data once.
- No synchronous API: preload into a `StateFlow` and read `.value`, or suspend; never cold `runBlocking` on the main thread.
- DataStore for small whole values, Room for anything queried, large or relational.
- Internal storage for private data, cache for re-creatable data, `noBackupFilesDir` for device-bound data, `MediaStore` and SAF for user-owned files under scoped storage.
- `security-crypto` is deprecated; use Tink or `datastore-tink` with a Keystore-protected keyset, and exclude encrypted files from backup.
- Auto Backup restores up to 25 MB per app; decide per file what follows the user, and test restore.
