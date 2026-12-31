---
title: Broadcast Receivers & Content Providers
summary: How broadcasts are delivered, manifest versus context-registered receivers, implicit broadcast limits, export flags, ordered broadcasts and goAsync, content providers, URIs and ContentResolver, FileProvider and URI grants, providers used for library initialisation and App Startup, and how to secure exported components.
level: advanced
tags: [android, kotlin, broadcast-receiver, content-provider, fileprovider, app-startup, security, ipc]
checked: 2026-12-23
---

## Overview

Broadcast receivers and content providers are the two app components that are not screens and not long-running work. A **broadcast receiver** is a callback the system invokes when an intent is broadcast: the device booted, the locale changed, a package was installed, or another app (or your own) sent an event. A **content provider** is a structured, permission-controlled interface to data, addressed by `content://` URIs and reached through `ContentResolver`, usually from another process: contacts, media, calendar, and your own files shared through `FileProvider`.

Both are old Android APIs that the platform has narrowed year after year, and that is exactly why interviewers ask about them. A senior candidate should know why manifest receivers stopped getting most implicit broadcasts in Android 8, what `RECEIVER_EXPORTED` and `RECEIVER_NOT_EXPORTED` mean and when they are required, how `goAsync` works and what its limits are, how a provider's URIs, MIME types, threading and permissions work, how to share a file without exposing your storage, and why so many libraries used to initialise themselves through an empty content provider (and what App Startup changed). Security runs through all of it: exported receivers and providers are a common source of real vulnerabilities.

Intents and `PendingIntent` are owned by Intents, Deep Links & App Links, startup cost by App Startup & Initialization, storage options by DataStore & Storage Options, and keystores and app hardening by Android Security.

## How it works under the hood

### How a broadcast is delivered

A broadcast is an intent sent through `ActivityManagerService`, which keeps broadcast queues in `system_server`. When you call `sendBroadcast(intent)`, the system:

1. Collects matching **context-registered** receivers (registered at runtime by running processes) and **manifest-declared** receivers (resolved through the package manager).
2. Filters by export rules, receiver permissions, sender permissions and package visibility.
3. Delivers to each receiver by scheduling `onReceive(context, intent)` on that process's main thread. For a manifest receiver whose app is not running, the system **starts the process** first, which is why broadcasts are expensive for the whole device.
4. Tracks a timeout per delivery. A receiver that does not return in time causes a broadcast ANR.

```mermaid
sequenceDiagram
  participant Sender as SenderApp
  participant AMS as BroadcastQueue
  participant A as RunningApp
  participant B as NotRunningApp
  Sender->>AMS: sendBroadcast with Intent
  AMS->>AMS: match dynamic and manifest receivers, check permissions
  AMS->>A: onReceive on main thread
  AMS->>B: fork process via Zygote if allowed
  AMS->>B: onReceive on main thread
  B-->>AMS: return or finish PendingResult
  Note over B: process may be cached or killed right after
```

A receiver object is not a long-lived component. For a manifest receiver, the system creates a new instance for each broadcast, calls `onReceive`, and considers the receiver finished when it returns. After that, the process may be marked cached and killed at any moment, which is why starting a thread or a coroutine from `onReceive` and returning is unreliable.

### Manifest versus context-registered receivers

| | Manifest-declared | Context-registered |
| --- | --- | --- |
| Declared | `<receiver>` in the manifest | `registerReceiver()` at runtime |
| Lives | Always, even when the app is not running (the system starts the process) | Only while the registering context is alive and has not unregistered |
| Gets implicit broadcasts | Only the exempt list since Android 8 | Yes, while registered |
| Export setting | `android:exported` attribute | `RECEIVER_EXPORTED` or `RECEIVER_NOT_EXPORTED` flag |
| Typical use | `BOOT_COMPLETED`, `LOCALE_CHANGED`, explicit broadcasts from your own `PendingIntent`s, `AlarmManager` | Connectivity or battery changes while a screen is visible, events from another app while running |
| Leak risk | None | Forgetting `unregisterReceiver` leaks the context (an activity) |

Context-registered receivers follow the lifetime of what registered them: register in `onStart` and unregister in `onStop`, or use a lifecycle-aware wrapper. Registering with the `Application` context lives as long as the process.

### Implicit broadcast limits

Apps used to declare manifest receivers for `CONNECTIVITY_ACTION` or `ACTION_PACKAGE_ADDED`, so every network change woke dozens of processes. The platform removed this:

| Version | Limit |
| --- | --- |
| Android 7.0 (API 24) | Apps targeting 24+ no longer get `CONNECTIVITY_ACTION` in manifest receivers; `ACTION_NEW_PICTURE` and `ACTION_NEW_VIDEO` are no longer sent |
| Android 8.0 (API 26) | Apps targeting 26+ cannot receive **most implicit broadcasts** in manifest receivers. Explicit broadcasts (with a component or package) still work |
| Android 12 (API 31) | Receivers with intent filters must declare `android:exported` |
| Android 13 (API 33) | `registerReceiver` accepts `RECEIVER_EXPORTED` and `RECEIVER_NOT_EXPORTED` |
| Android 14 (API 34) | Apps targeting 34 **must** pass one of those flags for context-registered receivers, unless they only listen to system broadcasts. For all apps, broadcasts to context-registered receivers of **cached** apps may be queued and merged until the app leaves the cached state |
| Android 16 (API 36) | Ordered broadcast priority is only honoured within one process |

The exempt list for manifest receivers includes `ACTION_BOOT_COMPLETED` and `ACTION_LOCKED_BOOT_COMPLETED`, `ACTION_LOCALE_CHANGED`, `ACTION_TIMEZONE_CHANGED` and `ACTION_TIME_CHANGED`, `ACTION_MY_PACKAGE_REPLACED` (explicit to you anyway), `ACTION_PACKAGE_DATA_CLEARED` and `ACTION_PACKAGE_FULLY_REMOVED` (when the user clears or removes another app, useful for apps that synced its data), USB and Bluetooth connection events, `SMS_RECEIVED` and telephony events for apps with the right permissions, and a few others. Everything else should use the modern replacement: `ConnectivityManager.registerDefaultNetworkCallback`, WorkManager constraints, JobScheduler triggers or a context-registered receiver while the app is running.

### The export question

Since Android 13 you tell the system whether **other apps** may send to a context-registered receiver:

- `RECEIVER_NOT_EXPORTED`: only your own app (same uid) and the system can deliver to it. Use it for app-internal events.
- `RECEIVER_EXPORTED`: other apps may send to it. Use it only when another app is supposed to send this broadcast, and then protect it with a permission.
- No flag: allowed only when every action in the filter is a protected system broadcast (`ACTION_BATTERY_CHANGED`, `ACTION_SCREEN_OFF`). Apps targeting 34+ that omit the flag for anything else get a `SecurityException`.

`ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)` applies the flag on new versions and, on older ones, emulates `NOT_EXPORTED` by registering with a signature permission it declares for your app.

### Ordered broadcasts and results

`sendBroadcast` delivers to all receivers in no guaranteed order and concurrently. `sendOrderedBroadcast` delivers one receiver at a time in **priority** order (`android:priority` or `IntentFilter.setPriority`). Each receiver can read and change the result (`setResultCode`, `setResultData`, `getResultExtras(true)`) and can call `abortBroadcast()` to stop propagation. An optional final `resultReceiver` always runs last.

Since Android 16, priority is only guaranteed **within one process**; across processes the order is not guaranteed and priorities are clamped to the range between `SYSTEM_LOW_PRIORITY` and `SYSTEM_HIGH_PRIORITY`, exclusive. Designs that relied on "my high-priority receiver aborts the broadcast before other apps see it" (SMS filtering apps did this) no longer work, and that was intended.

### `onReceive`, `goAsync` and timeouts

`onReceive` runs on the main thread (or on the `Handler` you passed to `registerReceiver`). The system expects it to finish quickly: 10 seconds for an intent sent with `FLAG_RECEIVER_FOREGROUND` and 60 seconds for any other, whether or not your app is on screen. Android 14+ can extend each to at most double when the process was starved of CPU. A process that only exists because of a broadcast is killable as soon as `onReceive` returns.

`goAsync()` returns a `PendingResult` and tells the system the broadcast is not finished when `onReceive` returns. You do work on another thread and call `pendingResult.finish()` when done. The same timeout still applies, so `goAsync` buys time to do a few seconds of I/O off the main thread, not minutes. Forgetting `finish()` causes an ANR. Anything longer, or anything that must survive process death, goes to WorkManager (an expedited request if it should start soon).

### Sticky broadcasts and in-app events

`sendStickyBroadcast` was deprecated in API 21 because anyone could send or remove sticky broadcasts. The system still keeps a few sticky system broadcasts: `registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))` returns the last battery intent without registering anything.

`LocalBroadcastManager` (an in-process event bus built on broadcasts) is deprecated. It violated layering and was a global mutable bus. Inside one process, use observable state: a repository exposing `Flow`, `StateFlow` or `SharedFlow`. Broadcasts are for crossing process boundaries or reacting to system events.

### Content providers: the architecture

A content provider exposes data as a table-like or file-like interface addressed by URIs:

```text
content://com.example.notes.provider/notes/42
          \_______ authority ______/ \_path_/ id
```

- The **authority** is unique on the device (the install fails if two apps claim the same one) and identifies the provider. Use `${applicationId}.something` so build variants do not clash.
- The **path** names a collection or an item. `UriMatcher` maps patterns (`notes`, `notes/#`) to integer codes.
- Each URI has a MIME type from `getType`: `vnd.android.cursor.dir/vnd.<authority>.<path>` for collections and `vnd.android.cursor.item/...` for single rows.

Clients never touch the provider object. They call `contentResolver.query(uri, ...)`, and the resolver finds the provider for the authority, starting its process if necessary, and calls it over Binder.

```mermaid
flowchart LR
  C["Client app: ContentResolver.query"] --> R["Resolver looks up authority"]
  R --> P{"Provider process running"}
  P -->|"no"| Z["Start process, provider onCreate"]
  P -->|"yes"| B["Binder call to provider"]
  Z --> B
  B --> Q["query on a binder thread"]
  Q --> W["Cursor backed by CursorWindow shared memory"]
  W --> C
```

Facts that come up in interviews:

- **Creation order**: providers declared in the manifest are created during process start, **before `Application.onCreate`** (after `attachBaseContext`). Their `onCreate` runs on the main thread, so it must be cheap.
- **Threading**: `query`, `insert`, `update`, `delete` and `getType` are called on binder threads when the caller is in another process, possibly concurrently, so the implementation must be thread-safe. Calls from the same process run on the caller's thread. Room or a single `SQLiteOpenHelper` handle this, since SQLite connections serialise writes.
- **Cursors** cross processes through a `CursorWindow` in shared memory (2 MB per window by default). Big blobs in rows cause `SQLiteBlobTooBigException` or window refills; put large data in files and return them through `openFile`.
- **Change notification**: after a write, call `context.contentResolver.notifyChange(uri, null)`. Clients register a `ContentObserver` with `registerContentObserver(uri, notifyForDescendants, observer)`. `Cursor.setNotificationUri` lets a returned cursor know it is stale.
- **`call(method, arg, extras)`**: an RPC escape hatch for operations that are not CRUD.
- **Batching**: `applyBatch` with `ContentProviderOperation`s performs several operations in one Binder transaction (and in a transaction, if the provider implements it so).

### Permissions and URI grants

Providers have the richest permission model of any component:

| Mechanism | What it controls |
| --- | --- |
| `android:exported` | Whether other apps can reach the provider at all. Default `false` for apps targeting API 17+ |
| `android:readPermission`, `android:writePermission` (or `android:permission`) | Permissions a caller must hold to read or write |
| `<path-permission>` | Different permissions for sub-paths |
| `android:grantUriPermissions` plus `<grant-uri-permission>` | Whether temporary per-URI grants are allowed |
| `FLAG_GRANT_READ_URI_PERMISSION` / `FLAG_GRANT_WRITE_URI_PERMISSION` on an intent | Grants the receiving component access to the URIs in the intent's data and `ClipData` until its task finishes |
| `Context.grantUriPermission(pkg, uri, flags)` | Explicit grant to a package, revoked with `revokeUriPermission` |
| `FLAG_GRANT_PERSISTABLE_URI_PERMISSION` + `takePersistableUriPermission` | Grants that survive reboot, used by the Storage Access Framework |

URI grants are the reason an unexported provider can still share a single file safely: the provider stays private, and only the one URI is opened to the one recipient for the duration of its task.

### FileProvider and sharing files

Since Android 7.0 (for apps targeting 24+), passing a `file://` URI outside your app throws `FileUriExposedException`: the receiver would need filesystem access to your private directories. `androidx.core.content.FileProvider` turns a file into a `content://` URI that maps to a configured directory, serves it through `openFile`, and works with URI grants. You declare it unexported with `grantUriPermissions="true"`, list the shareable directories in an XML paths file (`files-path`, `cache-path`, `external-files-path` and so on), then call `FileProvider.getUriForFile(context, authority, file)` and attach the URI with a read grant.

Android 17 warns that the system currently grants URI permissions automatically for `ACTION_SEND`, `ACTION_SEND_MULTIPLE` and `ACTION_IMAGE_CAPTURE`, and states this will stop in Android 18. Add the grant flags explicitly now; `StrictMode.VmPolicy.Builder().detectImplicitUriPermissionGrant()` reports where you rely on the implicit grant.

### Providers for library initialisation, and App Startup

Because providers are created before `Application.onCreate` without any code from the app developer, libraries (Firebase, WorkManager, LeakCanary and others) used a trick: ship an empty `ContentProvider` in the library manifest whose `onCreate` initialises the library. Manifest merging adds it to your app, so the library "just works".

The cost: every provider is instantiated by reflection on the main thread at every start of its process (the main one unless `android:process` says otherwise), before your first frame, and you could not control order or laziness. Jetpack **App Startup** replaces N providers with one, `androidx.startup.InitializationProvider`, which runs `Initializer<T>` implementations declared as `<meta-data>` entries. Initializers declare `dependencies()`, so ordering is explicit, and you can disable automatic initialisation of any of them with `tools:node="remove"` and call `AppInitializer.getInstance(context).initializeComponent(...)` lazily. App Startup & Initialization covers measuring the impact.

```mermaid
flowchart TD
  Z["Zygote fork"] --> A["Application attachBaseContext"]
  A --> P["Manifest providers onCreate, main thread"]
  P --> IP["InitializationProvider runs Initializers in dependency order"]
  IP --> O["Application onCreate"]
  O --> F["First activity onCreate"]
```

### Security of exported components

Receivers and providers are entry points that any app can call if exported.

| Risk | Example | Defence |
| --- | --- | --- |
| Spoofed broadcast | An exported receiver for `com.example.LOGOUT` lets any app log the user out or trigger a sync storm | `RECEIVER_NOT_EXPORTED`, explicit intents, `android:permission` with a signature permission |
| Sniffed broadcast | Sending a token in an implicit broadcast; any app with a matching receiver reads it | `setPackage` or explicit component, `sendBroadcast(intent, receiverPermission)` |
| Exported provider data leak | Provider exported for a widget also serves the user's messages | `exported="false"`, URI grants for sharing, path permissions |
| SQL injection | `selection` or `projection` from the caller concatenated into SQL | `SQLiteQueryBuilder` with `setStrict(true)`, `setStrictColumns`, `setStrictGrammar` and a projection map; parameter binding |
| Path traversal | `openFile` builds a path from `uri.lastPathSegment`; `..%2F` escapes the directory | Canonicalise and check the parent, or use `FileProvider` without `root-path` |
| Over-broad FileProvider | `<root-path path="."/>` or `<files-path path="."/>` exposes all private files under grants | Narrow paths to dedicated share directories |
| Intent redirection through a receiver | Receiver forwards an `Intent` from extras | Same defences as for activities |

Android 17 shows the platform doing this to its own providers: for apps targeting 37, Contacts Provider strips account columns from `ContactsContract.Data` and enforces strict column and grammar checks on queries from apps without `READ_CONTACTS`.

## Code examples

### A context-registered receiver as a lifecycle-aware Flow

```kotlin
/**
 * Emits each matching broadcast while collected. Registration follows the collector:
 * collect with repeatOnLifecycle or collectAsStateWithLifecycle.
 */
fun Context.broadcasts(
    filter: IntentFilter,
    exported: Boolean = false,
): Flow<Intent> = callbackFlow {
    val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            trySend(intent)
        }
    }
    ContextCompat.registerReceiver(
        this@broadcasts,
        receiver,
        filter,
        if (exported) ContextCompat.RECEIVER_EXPORTED else ContextCompat.RECEIVER_NOT_EXPORTED
    )
    awaitClose { unregisterReceiver(receiver) }
}

// Usage: power-save mode banner, only while the screen is visible.
@Composable
fun PowerSaveBanner() {
    val context = LocalContext.current
    val powerManager = remember { context.getSystemService<PowerManager>()!! }
    val isPowerSave by remember {
        context.broadcasts(IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED))
            .map { powerManager.isPowerSaveMode }
            .onStart { emit(powerManager.isPowerSaveMode) }
    }.collectAsStateWithLifecycle(initialValue = false)

    if (isPowerSave) Text("Battery saver is on. Sync is paused.")
}
```

`ACTION_POWER_SAVE_MODE_CHANGED` is a protected system broadcast, so `RECEIVER_NOT_EXPORTED` is correct and harmless. `callbackFlow` with `awaitClose` guarantees that cancelling the collector unregisters the receiver, so there is no leak when the screen goes away.

### A manifest receiver that hands work to WorkManager

```xml
<receiver
    android:name=".sync.BootReceiver"
    android:exported="false">
    <intent-filter>
        <action android:name="android.intent.action.BOOT_COMPLETED" />
        <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
    </intent-filter>
</receiver>
<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />
```

```kotlin
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> {
                // onReceive must return quickly. Enqueue durable work and return.
                // (WorkManager reschedules its own work after boot by itself;
                // this is for app-level state such as re-registering geofences.)
                WorkManager.getInstance(context).enqueueUniqueWork(
                    "restore-geofences",
                    ExistingWorkPolicy.REPLACE,
                    OneTimeWorkRequestBuilder<RestoreGeofencesWorker>().build()
                )
            }
        }
    }
}
```

`exported="false"` still receives `BOOT_COMPLETED` because the system, not another app, sends it. Note what this receiver does **not** do: start a `dataSync`, `camera`, `mediaPlayback`, `phoneCall`, `mediaProjection` or `microphone` foreground service, which apps targeting Android 15 cannot do from `BOOT_COMPLETED`.

### `goAsync` with coroutines, safely

```kotlin
/**
 * Runs [block] off the main thread while keeping the broadcast alive.
 * Still bounded by the broadcast timeout: use for a few seconds of I/O at most.
 */
fun BroadcastReceiver.launchAsync(
    context: CoroutineContext = Dispatchers.IO,
    block: suspend CoroutineScope.() -> Unit,
) {
    val pendingResult = goAsync()
    @OptIn(DelicateCoroutinesApi::class)
    GlobalScope.launch(context) {
        try {
            withTimeout(8_000) { block() }      // stay under the 10 s foreground-priority limit
        } catch (e: TimeoutCancellationException) {
            Log.w("Receiver", "Broadcast work timed out", e)
        } finally {
            pendingResult.finish()              // always, or the system reports an ANR
        }
    }
}

class MarkReadReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val conversationId = intent.data?.lastPathSegment?.toLongOrNull() ?: return
        launchAsync {
            val app = context.applicationContext as ChatApp
            app.messages.markRead(conversationId)                 // Room write
            NotificationManagerCompat.from(context).cancel(conversationId.toInt())
        }
    }
}
```

`GlobalScope` is acceptable here only because `PendingResult.finish()` bounds the lifetime and the process may be killed after it anyway; the receiver has no lifecycle of its own to scope to. If the work can take longer or must not be lost, enqueue a worker instead.

### Sending a broadcast only your own app can receive

```kotlin
object AppBroadcasts {
    const val ACTION_SESSION_EXPIRED = "com.example.app.SESSION_EXPIRED"

    fun sessionExpired(context: Context) {
        val intent = Intent(ACTION_SESSION_EXPIRED)
            .setPackage(context.packageName)        // explicit to our package: no other app gets it
        context.sendBroadcast(intent)
    }
}
```

```xml
<!-- Cross-app broadcasts between our own apps: a signature permission. -->
<permission
    android:name="com.example.permission.PARTNER_EVENTS"
    android:protectionLevel="signature" />
<uses-permission android:name="com.example.permission.PARTNER_EVENTS" />

<receiver
    android:name=".partner.PartnerEventReceiver"
    android:exported="true"
    android:permission="com.example.permission.PARTNER_EVENTS">
    <intent-filter>
        <action android:name="com.example.action.PARTNER_EVENT" />
    </intent-filter>
</receiver>
```

For a single process, prefer a `SharedFlow` in a repository over any broadcast. `setPackage` is the minimum when a broadcast is unavoidable, for example to reach a receiver in another process of the same app.

### An ordered broadcast that collects a result

```kotlin
fun queryPluginsForCapabilities(context: Context, onResult: (List<String>) -> Unit) {
    val intent = Intent("com.example.action.COLLECT_CAPABILITIES")
        .setPackage("com.example.plugins")       // our own plugin app
    context.sendOrderedBroadcast(
        intent,
        "com.example.permission.PARTNER_EVENTS",   // receivers must hold this
        object : BroadcastReceiver() {             // final receiver: always runs last
            override fun onReceive(context: Context, intent: Intent) {
                val caps = getResultExtras(true).getStringArrayList("caps").orEmpty()
                onResult(caps)
            }
        },
        /* scheduler = */ null,
        Activity.RESULT_OK,
        /* initialData = */ null,
        /* initialExtras = */ Bundle().apply { putStringArrayList("caps", arrayListOf()) }
    )
}

class PluginCapabilityReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val extras = getResultExtras(true)
        val caps = extras.getStringArrayList("caps") ?: arrayListOf()
        caps += "export-pdf"
        extras.putStringArrayList("caps", caps)
    }
}
```

Since Android 16, the order among receivers in different processes is not guaranteed, so a result aggregation like this must not depend on order.

### A content provider done carefully

```kotlin
class NotesProvider : ContentProvider() {

    companion object {
        const val AUTHORITY = "com.example.notes.provider"
        val NOTES_URI: Uri = Uri.parse("content://$AUTHORITY/notes")
        private const val NOTES = 1
        private const val NOTE_ID = 2

        private val matcher = UriMatcher(UriMatcher.NO_MATCH).apply {
            addURI(AUTHORITY, "notes", NOTES)
            addURI(AUTHORITY, "notes/#", NOTE_ID)
        }

        // Only these columns may be requested, mapped to real column names.
        private val projectionMap = mapOf(
            "_id" to "_id", "title" to "title", "updated_at" to "updated_at"
        )
    }

    // SQLiteOpenHelper opens the file lazily on first getReadableDatabase call.
    private lateinit var helper: NotesDbHelper

    override fun onCreate(): Boolean {
        // Main thread, before Application.onCreate: create objects, no I/O.
        helper = NotesDbHelper(context!!)
        return true
    }

    override fun getType(uri: Uri): String = when (matcher.match(uri)) {
        NOTES -> "vnd.android.cursor.dir/vnd.$AUTHORITY.notes"
        NOTE_ID -> "vnd.android.cursor.item/vnd.$AUTHORITY.notes"
        else -> throw IllegalArgumentException("Unknown URI $uri")
    }

    override fun query(
        uri: Uri, projection: Array<String>?, selection: String?,
        selectionArgs: Array<String>?, sortOrder: String?,
    ): Cursor {
        val builder = SQLiteQueryBuilder().apply {
            tables = "notes"
            setProjectionMap(projectionMap)
            isStrict = true            // rejects malicious selection syntax
            isStrictColumns = true     // rejects columns outside the projection map
            isStrictGrammar = true     // rejects ambiguous grammar such as subqueries
        }
        when (matcher.match(uri)) {
            NOTES -> Unit
            NOTE_ID -> builder.appendWhere("_id = ${ContentUris.parseId(uri)}")   // a Long, not caller text
            else -> throw IllegalArgumentException("Unknown URI $uri")
        }
        val cursor = builder.query(
            helper.readableDatabase,
            projection, selection, selectionArgs, null, null, sortOrder ?: "updated_at DESC"
        )
        cursor.setNotificationUri(context!!.contentResolver, uri)
        return cursor
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri {
        require(matcher.match(uri) == NOTES) { "Insert only into $NOTES_URI" }
        val title = values?.getAsString("title")?.take(200) ?: throw IllegalArgumentException("title required")
        val row = ContentValues().apply {
            put("title", title)
            put("updated_at", System.currentTimeMillis())
        }
        val id = helper.writableDatabase.insertOrThrow("notes", null, row)
        context!!.contentResolver.notifyChange(NOTES_URI, null)
        return ContentUris.withAppendedId(NOTES_URI, id)
    }

    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<String>?): Int =
        throw UnsupportedOperationException("Only query and insert are supported")

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<String>?): Int =
        throw UnsupportedOperationException("Only query and insert are supported")
}
```

`NotesDbHelper` is an ordinary `SQLiteOpenHelper`; a provider over Room 2.x would build the query with `SupportSQLiteQueryBuilder` instead, which has no strict mode, so you check columns, selection and sort order yourself. The strict flags on `SQLiteQueryBuilder` need API 29 (`isStrict` is older). The points that matter: a strict query builder with a projection map, `ContentUris.parseId` for IDs (numbers only), notification URIs, and refusing operations you do not support. The manifest entry would be exported with signature-level read **and** write permissions (a `readPermission` alone would leave `insert` open to every app), or unexported with grants.

### Reading a provider as a Flow

```kotlin
fun ContentResolver.observeQuery(
    uri: Uri,
    projection: Array<String>,
    mapper: (Cursor) -> NoteRow,
): Flow<List<NoteRow>> = callbackFlow {
    val observer = object : ContentObserver(null) {
        override fun onChange(selfChange: Boolean) { trySend(Unit) }
    }
    registerContentObserver(uri, /* notifyForDescendants = */ true, observer)
    trySend(Unit)                                   // initial load
    awaitClose { unregisterContentObserver(observer) }
}
    .conflate()                                      // collapse bursts of changes
    .map {
        query(uri, projection, null, null, null)?.use { cursor ->
            buildList { while (cursor.moveToNext()) add(mapper(cursor)) }
        }.orEmpty()
    }
    .flowOn(Dispatchers.IO)
```

`query` is a Binder call and disk I/O, so it never runs on the main thread. `conflate` matters because a sync writing 500 rows may fire 500 notifications; the collector only needs the latest state. Always close cursors (`use`): an unclosed cursor leaks the shared-memory window and, across processes, a file descriptor.

### Sharing a file with FileProvider

```xml
<provider
    android:name="androidx.core.content.FileProvider"
    android:authorities="${applicationId}.fileprovider"
    android:exported="false"
    android:grantUriPermissions="true">
    <meta-data
        android:name="android.support.FILE_PROVIDER_PATHS"
        android:resource="@xml/file_paths" />
</provider>
```

```xml
<!-- res/xml/file_paths.xml: only a dedicated directory, never "." or root-path. -->
<paths>
    <cache-path name="shared_exports" path="exports/" />
</paths>
```

```kotlin
fun Context.shareInvoice(pdf: File) {
    // pdf must live in cacheDir/exports/, or getUriForFile throws IllegalArgumentException.
    val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", pdf)
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "application/pdf"
        putExtra(Intent.EXTRA_STREAM, uri)
        // ClipData makes the grant apply through the chooser; the flag makes it explicit,
        // which Android 17 recommends ahead of Android 18 dropping implicit grants.
        clipData = ClipData.newRawUri(null, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    startActivity(Intent.createChooser(send, getString(R.string.share_invoice)))
}
```

### App Startup instead of a library provider

```kotlin
class AnalyticsInitializer : Initializer<Analytics> {
    override fun create(context: Context): Analytics =
        Analytics.init(context, AnalyticsConfig(sampleRate = 0.1))

    // Runs after these initializers.
    override fun dependencies(): List<Class<out Initializer<*>>> =
        listOf(WorkManagerInitializer::class.java)
}
```

```xml
<provider
    android:name="androidx.startup.InitializationProvider"
    android:authorities="${applicationId}.androidx-startup"
    android:exported="false"
    tools:node="merge">
    <!-- Initialised at startup, in dependency order. -->
    <meta-data
        android:name="com.example.app.AnalyticsInitializer"
        android:value="androidx.startup" />
    <!-- Remove a library's automatic initialiser to initialise it lazily ourselves. -->
    <meta-data
        android:name="com.example.heavysdk.HeavySdkInitializer"
        tools:node="remove" />
</provider>
```

```kotlin
// Later, when the feature is first used, off the critical startup path.
val sdk = AppInitializer.getInstance(context).initializeComponent(HeavySdkInitializer::class.java)
```

For a library that still ships its own `ContentProvider`, remove it the same way (`<provider android:name="..." tools:node="remove" />`) and call its manual init API, if it has one.

### `openFile` without path traversal

```kotlin
override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    require(mode == "r") { "Read-only" }
    val baseDir = File(context!!.filesDir, "attachments").canonicalFile
    val name = uri.lastPathSegment ?: throw FileNotFoundException("No file")   // already decoded
    val file = File(baseDir, name).canonicalFile
    // Reject anything that resolves outside the base directory (../, symlinks).
    if (file.parentFile != baseDir || !file.isFile) throw FileNotFoundException("Not allowed")
    return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
}
```

`lastPathSegment` returns the decoded segment, so `..%2F..%2Fshared_prefs%2Fsession.xml` arrives as `../../shared_prefs/session.xml`. Canonicalising and comparing the parent is the fix.

## Pitfalls and interview traps

> [!TRAP]
> **"Declare a manifest receiver for `CONNECTIVITY_ACTION` to sync when the network returns."** Manifest receivers stopped getting it in Android 7.0, and most implicit broadcasts in 8.0. Use a WorkManager network constraint for deferred work, or `registerDefaultNetworkCallback` while the app is running.

> [!TRAP]
> **"`goAsync` lets the receiver run long work."** It only moves work off the main thread within the same broadcast timeout (10 seconds for a foreground-priority broadcast, 60 for a background one). Forgetting `finish()` is an ANR, and the process can die right after. Long or must-complete work belongs in WorkManager.

> [!TRAP]
> **"`RECEIVER_EXPORTED` is needed to receive system broadcasts."** System broadcasts reach non-exported receivers. Use `RECEIVER_NOT_EXPORTED` (or no flag for protected system broadcasts only), and `RECEIVER_EXPORTED` only when another app is meant to send to you, with a permission.

> [!WARNING]
> On Android 14+, a context-registered receiver in a **cached** process may get broadcasts late (when the app leaves the cached state) and merged. Code that assumed "registered means I see every event immediately" breaks. Do not use runtime receivers as a background trigger.

> [!TRAP]
> **"Priority lets my receiver see the broadcast first."** Since Android 16, `android:priority` for ordered broadcasts is honoured only within one process. Across apps the order is not guaranteed, so `abortBroadcast()` cannot reliably stop other apps from seeing it.

> [!TRAP]
> **"Content provider methods run on the main thread."** Only `onCreate` (and calls from your own process run on the caller's thread). Cross-process `query`, `insert`, `update` and `delete` run on binder threads, possibly concurrently, so the implementation must be thread-safe.

> [!WARNING]
> Concatenating caller-supplied `selection` or `projection` into SQL in an exported provider is SQL injection: a caller can read tables you never meant to expose. Use `SQLiteQueryBuilder` in strict mode with a projection map and bind arguments.

> [!TRAP]
> **"A `file://` URI is fine to share if the other app has storage permission."** Since Android 7.0 it throws `FileUriExposedException` for apps targeting 24+, and scoped storage means other apps cannot read your private files anyway. Use `FileProvider` with a read grant.

> [!WARNING]
> `<root-path>` or `path="."` in FileProvider paths turns every grant into potential access to all your private files, including databases and preferences, if a URI is ever built from attacker input. Share from a dedicated subdirectory.

> [!TRAP]
> **"An empty ContentProvider is a free place to initialise my SDK."** Every provider is created reflectively on the main thread before `Application.onCreate`, on every start of the main process, even one caused by a push. In a secondary process it does not run at all, so the SDK is not initialised there. Use App Startup so ordering and laziness are controllable, or expose an explicit init call.

## Interview questions

### Q1. What is a BroadcastReceiver and how is it delivered?

A `BroadcastReceiver` is a component whose `onReceive(context, intent)` the system calls when a matching broadcast is sent. Delivery goes through `ActivityManagerService`'s broadcast queues in `system_server`: it matches the intent against runtime-registered and manifest-declared receivers, applies export and permission checks, starts the target process if a manifest receiver's app is not running, and schedules `onReceive` on that process's main thread.

The receiver has no lifetime beyond `onReceive`. When it returns, the broadcast is complete and a process that exists only for it may be killed. That shapes everything: keep `onReceive` short, use `goAsync` for a few seconds of off-main-thread work, and hand anything longer to WorkManager.

### Q2. Manifest-declared versus context-registered receivers: when do you use each?

A manifest receiver is declared in `AndroidManifest.xml` and can be woken when the app is not running, because the system starts the process. Since Android 8 it only gets explicit broadcasts and an exempt list of implicit ones (boot completed, locale and time zone changes, package data cleared and similar). I use it for `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, and as the target of my own `PendingIntent`s (alarms, notification actions), which are explicit.

A context-registered receiver is registered with `registerReceiver` and lives only while registered. It gets implicit broadcasts, so it suits "while this screen is visible, react to battery saver or headset changes". It must be unregistered (leak otherwise) and, for apps targeting 34+, registered with `RECEIVER_EXPORTED` or `RECEIVER_NOT_EXPORTED` unless it only listens to system broadcasts.

### Q3. Why did Android 8 restrict implicit broadcasts?

Because manifest receivers for frequent implicit broadcasts (network changes, package added, camera picture taken) meant every such event started many app processes at once, causing memory pressure and battery drain on the whole device. Android 7 removed the worst offenders (`CONNECTIVITY_ACTION` for manifest receivers, new picture and video broadcasts), and Android 8 removed most implicit broadcasts from manifest receivers for apps targeting 26+.

The replacements are better tools: WorkManager and JobScheduler constraints for "do this when there is network", `ConnectivityManager.NetworkCallback` while running, `ContentObserver` or MediaStore generation APIs for media changes, and explicit broadcasts for app-to-app communication.

### Q4. What do `RECEIVER_EXPORTED` and `RECEIVER_NOT_EXPORTED` do, and when are they required?

They are flags for `registerReceiver`, introduced in Android 13, that say whether other apps can send broadcasts to this runtime receiver. `RECEIVER_NOT_EXPORTED` limits senders to your own app and the system; `RECEIVER_EXPORTED` allows any app. For apps targeting Android 14+, passing one is mandatory unless every action in the filter is a protected system broadcast; otherwise `registerReceiver` throws `SecurityException`.

Before this, runtime receivers were implicitly exported, so an app listening for its own `com.example.REFRESH` action could be triggered by any app. `ContextCompat.registerReceiver` gives the same semantics on older versions.

### Q5. What is `goAsync()` and what are its limits?

`goAsync()` returns a `PendingResult` and marks the broadcast as still in progress after `onReceive` returns, so you can do the work on another thread and call `finish()` when done. It keeps the process at receiver priority until `finish()`.

The limits: the broadcast timeout still applies (10 seconds for a broadcast sent with `FLAG_RECEIVER_FOREGROUND`, 60 seconds for a background one, at most doubled on Android 14+ when the process is starved of CPU), forgetting `finish()` causes an ANR, and nothing survives process death. I use it for one quick database write, such as "mark as read" from a notification action. Anything that involves the network or might take longer goes to WorkManager.

### Q6. How do ordered broadcasts work, and what changed in Android 16?

`sendOrderedBroadcast` delivers to one receiver at a time in priority order. Each receiver can modify the result code, data and extras, and can call `abortBroadcast()` to stop delivery to lower-priority receivers. A final result receiver passed by the sender runs last regardless. The system uses them for some broadcasts where results matter.

Android 16 changed priority semantics for all apps: priority is guaranteed only among receivers in the **same process**, and app priorities are clamped inside the system range. Across apps, delivery order is not guaranteed, so "my app aborts the SMS broadcast before others see it" no longer works. If components must coordinate, they need an explicit channel, not broadcast priority.

### Q7. Why is `LocalBroadcastManager` deprecated, and what replaces it?

It was an in-process event bus with broadcast semantics: any component could send any action to any listener, it encouraged layer violations (a repository broadcasting to an activity), offered no type safety and was easy to leak. Google deprecated it in favour of observable patterns.

Inside one process, I use state and streams: a repository or a use case exposes `StateFlow` for state and `SharedFlow` or a `Channel` for events, scoped by DI, observed lifecycle-aware in the UI. Broadcasts remain for crossing process boundaries and for system events.

### Q8. What is a ContentProvider and when would you write one today?

A content provider exposes data through a standard CRUD and file interface addressed by `content://` URIs, with a rich permission model, reachable from other processes through `ContentResolver`. The system's contacts, calendar and media stores are providers.

I would write one when data must be shared with other apps or processes with fine-grained permissions: a widget or a companion app, data for a keyboard or launcher integration, `FileProvider` for sharing files (usually the androidx one, not a custom provider), sync adapters, or exposing search suggestions. For data used only inside the app, a provider adds IPC overhead and complexity for no benefit; Room plus repositories is the answer.

### Q9. Walk me through a `ContentResolver.query` call end to end.

The client calls `contentResolver.query(uri, projection, selection, args, sort)`. The resolver extracts the authority and asks the system for a provider holder. If the provider's process is not running, the system starts it; during process start the provider's `onCreate` runs on that process's main thread before `Application.onCreate`. The client gets a Binder proxy to the provider (the connection is reference-counted, which keeps the provider process alive while in use).

The query is a Binder call that runs on one of the provider's binder threads. The provider builds a `Cursor`, which is returned across processes as a `CursorWindow` in shared memory, filled in pages (2 MB windows by default). The client iterates the cursor; when it moves past the window the provider fills the next one. The client must close the cursor to release the window and the provider connection.

So a query is never cheap: process start, Binder round trip, disk I/O. It must run off the main thread, and observers should be conflated.

### Q10. How do you make a content provider thread-safe and fast?

Assume concurrent calls on binder threads. Use a thread-safe store: one `SQLiteOpenHelper` or Room database instance (SQLite serialises writes and allows concurrent reads in WAL mode), never per-call connections. Keep `onCreate` trivial because it runs on the main thread during startup; open the database lazily on first use.

For speed: implement `bulkInsert` and `applyBatch` inside a single transaction, return only requested columns, page large results instead of returning huge cursors, put big blobs in files served by `openFile`, and call `notifyChange` once per batch, not per row. On the client side, batch operations with `applyBatch` so many writes cost one Binder transaction.

### Q11. How do permissions work for content providers?

Several layers. `android:exported` decides whether other apps can reach it at all (default false for API 17+ targets). `readPermission` and `writePermission` (or `permission`) require callers to hold permissions, ideally custom ones with `protectionLevel="signature"` for your own apps. `<path-permission>` sets different permissions per path prefix.

On top of that, URI grants give temporary access to specific URIs without exporting the provider: set `grantUriPermissions="true"`, then add `FLAG_GRANT_READ_URI_PERMISSION` to the intent carrying the URI, or call `grantUriPermission`. The grant lasts until the receiving activity's task finishes (or until revoked). Persistable grants (`takePersistableUriPermission`) survive reboots and are how the Storage Access Framework gives long-term access to a document.

### Q12. How do you share a file with another app correctly?

Use `FileProvider`: declare `androidx.core.content.FileProvider` with a unique authority, `exported="false"` and `grantUriPermissions="true"`, list the directories that may be shared in a paths XML (a dedicated subdirectory, not the whole files dir), create the URI with `FileProvider.getUriForFile`, and send it with `ACTION_SEND` (or `ACTION_VIEW`) plus `FLAG_GRANT_READ_URI_PERMISSION` and `ClipData`.

Why not `file://`: since Android 7 it throws `FileUriExposedException`, and the receiver could not read your private storage anyway. Why explicit grant flags: Android 17 says the automatic grant for `ACTION_SEND`, `ACTION_SEND_MULTIPLE` and `ACTION_IMAGE_CAPTURE` goes away in Android 18, and `detectImplicitUriPermissionGrant()` in StrictMode finds the places that rely on it. For camera capture, the same provider supplies the output URI with read and write grants.

### Q13. Why did libraries initialise themselves with a ContentProvider, and what does App Startup change?

Providers declared in the manifest are instantiated automatically during process start, before `Application.onCreate`, and library manifests merge into the app. An empty provider whose `onCreate` calls `MyLibrary.init(context)` gave zero-configuration setup.

The costs add up: each provider is created by reflection on the main thread at every start of the main process, including background starts; secondary processes get no initialisation; ordering between libraries is undefined; and the app cannot make initialisation lazy. App Startup consolidates this into one `InitializationProvider` that runs `Initializer` classes listed as metadata, with explicit `dependencies()` for ordering. Apps can remove any initializer with `tools:node="remove"` and run it later through `AppInitializer`. Several Jetpack libraries (WorkManager, ProcessLifecycleOwner, Emoji2, Profile Installer) use it.

> [!SENIOR]
> In a startup review, I list every merged provider and initializer from the merged manifest, measure each in a startup trace, and move non-critical SDKs (analytics, ads, crash reporters' extras) behind lazy init or an idle-time initialiser. Saving a few hundred milliseconds of cold start this way is common in apps with many SDKs, and it is cheap to keep honest with a macrobenchmark in CI.

### Q14. What are the main security risks of exported receivers and providers?

For receivers: spoofing (any app sends your action and triggers logout, sync or a payment flow) and sniffing (you broadcast sensitive data implicitly and another app receives it). Fixes: `exported="false"` or `RECEIVER_NOT_EXPORTED`, explicit intents or `setPackage`, sender and receiver permissions with `signature` protection, and treating every extra as untrusted input.

For providers: data leakage through an exported provider without permissions, SQL injection through `selection`, `projection` or `sortOrder`, path traversal in `openFile`, and over-broad `FileProvider` paths. Fixes: unexported by default with URI grants, signature permissions, strict `SQLiteQueryBuilder` with a projection map, canonical path checks, and narrow share directories.

Both can also be vehicles for intent redirection if they forward intents from extras. Static analysis (Android lint's security checks, MobSF) and a manifest review in every release catch most of these.

### Q15. How do you observe changes to data in another app's provider?

Register a `ContentObserver` with `contentResolver.registerContentObserver(uri, notifyForDescendants, observer)`. The provider calls `notifyChange(uri)` after writes, and the system dispatches `onChange` to observers of that URI (or ancestors with descendants enabled). The observer only says "something changed", sometimes with the changed URIs and flags on newer APIs; you re-query.

In Kotlin I wrap it in `callbackFlow`, emit on each change, `conflate` to collapse bursts, re-query on `Dispatchers.IO`, and collect lifecycle-aware so the observer is unregistered when the UI stops. For MediaStore, `MediaStore.getGeneration` and `getVersion` help detect changes since the last scan without observing continuously.

### Q16. What happens if two apps declare the same provider authority?

The second app fails to install with `INSTALL_FAILED_CONFLICTING_PROVIDER`. Authorities are device-global. This is a real problem for build variants (debug and release installed side by side) and for libraries that hard-code an authority. The fix is to derive authorities from the application ID: `android:authorities="${applicationId}.fileprovider"` in the manifest and `"$packageName.fileprovider"` in code, or a `BuildConfig` or resource value generated per variant.

### Q17. A receiver handles notification actions and sometimes the action is lost. Why, and how do you fix it?

Likely causes: `onReceive` starts a coroutine or thread and returns, and the process is killed before the work finishes; or the work runs past the broadcast timeout and the process is killed as unresponsive. A cached process on Android 14+ may also see context-registered broadcasts late, but notification actions target manifest receivers through `PendingIntent`, so the first cause is the usual one.

Fix by the size of the work: for a single local write, `goAsync` with `finish()` in `finally`; for anything involving the network, enqueue unique WorkManager work (expedited if the user expects it promptly) and return. Make the operation idempotent, since a user may tap twice or the work may retry, and update the notification immediately from the receiver for feedback.

### Q18. Design how a family of three apps from the same company share a signed-in session.

Requirements: the user signs in once; any of the apps can read the session; no other app can; a sign-out propagates.

- **Store** the session in one "authority" app, or better in each app with a server-side session exchange. If one app holds it, expose a small content provider (`call()` method `getSessionToken`) or a bound AIDL service, protected by a custom permission with `protectionLevel="signature"`, so only apps signed with the company key can access it. Verify callers again in code with `Binder.getCallingUid()` and `PackageManager.hasSigningCertificate`.
- **Token type**: never share the long-lived refresh token. The authority app exchanges it for a short-lived, app-scoped token through the backend, so a compromised app gets limited access.
- **Sign-out**: the authority app sends an explicit broadcast to each sibling package (`setPackage`) with a signature permission, and sibling apps also validate tokens with the server on next use, because broadcasts can be missed when an app is not running.
- **Alternatives**: Android's `AccountManager` with a custom authenticator is the platform mechanism for sharing accounts between apps signed by the same key; Credential Manager handles user credentials and passkeys, which may remove the need to share sessions at all.

> [!SENIOR]
> The senior point is that the platform IPC is only half of the design: tokens must be scoped and revocable on the server, because every client-side channel can fail or be compromised. And signature permissions only work if every app is signed with the same key, which constrains future acquisitions or white-label builds.

## Problem solving

### Problem 1: Turn a callback-style broadcast into a testable state holder

The app must show "Charging" or "On battery" and the battery percentage on a screen, updating live, without leaking receivers and with a unit-testable view model.

#### Solution

```kotlin
data class BatteryState(val percent: Int, val charging: Boolean)

interface BatteryMonitor {
    val state: Flow<BatteryState>
}

class AndroidBatteryMonitor(private val context: Context) : BatteryMonitor {   // pass the application context
    override val state: Flow<BatteryState> = callbackFlow {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                trySend(intent.toBatteryState())
            }
        }
        // ACTION_BATTERY_CHANGED is sticky and protected: registering returns the
        // last value immediately, and no export flag is needed for system broadcasts.
        val sticky = context.registerReceiver(receiver, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        sticky?.let { trySend(it.toBatteryState()) }
        awaitClose { context.unregisterReceiver(receiver) }
    }.distinctUntilChanged()

    private fun Intent.toBatteryState(): BatteryState {
        val level = getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = getIntExtra(BatteryManager.EXTRA_SCALE, 100)
        val status = getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        return BatteryState(
            percent = if (level >= 0 && scale > 0) level * 100 / scale else 0,
            charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                status == BatteryManager.BATTERY_STATUS_FULL,
        )
    }
}

class BatteryViewModel(monitor: BatteryMonitor) : ViewModel() {
    val ui: StateFlow<String> = monitor.state
        .map { "${it.percent}% ${if (it.charging) "Charging" else "On battery"}" }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")
}
```

The receiver is registered only while someone collects (`WhileSubscribed(5_000)` keeps it across a rotation and drops it 5 seconds after the screen stops), so there is no leak and no work in the background. The view model depends on an interface, so a test passes a `flowOf(BatteryState(50, true))` and asserts the text with Turbine. `distinctUntilChanged` avoids recomposing for battery intents that only changed temperature or voltage.

### Problem 2: Find the vulnerabilities in this provider

```xml
<provider
    android:name=".ExportProvider"
    android:authorities="com.example.app.export"
    android:exported="true" />
```

```kotlin
class ExportProvider : ContentProvider() {
    override fun query(uri: Uri, projection: Array<String>?, selection: String?,
                       args: Array<String>?, sort: String?): Cursor? {
        val table = uri.lastPathSegment
        return db.rawQuery("SELECT * FROM $table WHERE $selection ORDER BY $sort", args)
    }
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor =
        ParcelFileDescriptor.open(File(context!!.filesDir, uri.path!!),
            ParcelFileDescriptor.parseMode(mode))
    // ...
}
```

#### Solution

1. **Exported with no permission**: any app can call it. Make it `exported="false"` and share through URI grants, or require a signature-level `android:permission` (a `readPermission` alone does not cover writes).
2. **Table name from the URI**: `content://.../users` or `.../sqlite_master` reads any table. Map allowed paths with `UriMatcher` to fixed table names.
3. **SQL injection** through `selection` and `sort`: a caller passes `1=1 UNION SELECT token FROM sessions`. Use `SQLiteQueryBuilder` with `isStrict`, `isStrictColumns`, `isStrictGrammar` and a projection map, and validate `sort` against an allow-list.
4. **Path traversal** in `openFile`: `uri.path` with `../` (or encoded `%2F`) escapes `filesDir` and returns `shared_prefs` or databases. Canonicalise and check the parent directory, or replace the whole thing with `FileProvider` and a narrow paths file.
5. **Mode from the caller**: `parseMode(mode)` lets a caller open files for **writing**. Accept only `"r"` unless writing is a feature.
6. **Authority hard-coded**: a debug and release build cannot be installed together. Use `${applicationId}.export`.

A corrected sketch keeps the provider private, serves only the export table through a strict builder, and serves files through `FileProvider` with grants. The general lesson for the interview: every argument of a provider call is attacker-controlled input when the provider is exported.

### Problem 3: Initialise five SDKs without slowing cold start

The app's cold start is slow. The merged manifest shows six library `ContentProvider`s plus `Application.onCreate` initialising crash reporting, analytics, remote config, an ads SDK and a feature-flag SDK. Crash reporting must start first; feature flags need remote config; ads are only used on two screens. Propose the setup.

#### Solution

```kotlin
class CrashReportingInitializer : Initializer<Unit> {
    override fun create(context: Context) { CrashReporter.start(context) }
    override fun dependencies(): List<Class<out Initializer<*>>> = emptyList()
}

class RemoteConfigInitializer : Initializer<RemoteConfig> {
    override fun create(context: Context): RemoteConfig =
        RemoteConfig.create(context).also { it.fetchInBackground() }    // never blocks
    override fun dependencies(): List<Class<out Initializer<*>>> =
        listOf(CrashReportingInitializer::class.java)
}

class FeatureFlagsInitializer : Initializer<FeatureFlags> {
    override fun create(context: Context): FeatureFlags =
        FeatureFlags(AppInitializer.getInstance(context)
            .initializeComponent(RemoteConfigInitializer::class.java))
    override fun dependencies(): List<Class<out Initializer<*>>> =
        listOf(RemoteConfigInitializer::class.java)
}

// Ads: no initializer at startup. A lazily created holder in DI, first touched by the ad screens.
@Singleton
class AdsGateway @Inject constructor(@ApplicationContext private val context: Context) {
    private val sdk by lazy { AdsSdk.initialize(context) }
    fun loadBanner(slot: String) = sdk.loadBanner(slot)
}

// Analytics: initialised after the first frame, off the critical path. Registered from the
// activity: an idle handler added in Application.onCreate can fire before the first frame.
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { AppRoot() }
        window.decorView.post {
            Looper.myQueue().addIdleHandler {
                Analytics.init(applicationContext)   // idempotent: runs again after a recreation
                false   // remove the handler after one run
            }
        }
    }
}
```

Steps: list merged providers with the merged manifest view or `aapt2 dump xmltree`; remove each SDK's own provider with `tools:node="remove"` where it offers a manual init; declare crash reporting, remote config and feature flags as App Startup initializers so dependency order is explicit; make ads lazy behind a DI holder; defer analytics to an idle handler after the first frame (accepting that events before it are buffered or lost, which product should agree to). Measure before and after with a Macrobenchmark `StartupTimingMetric` and keep it in CI. The trade-off to state: laziness moves cost to first use, so the first ad screen pays for ads initialisation; prefetching it when the user navigates towards that screen hides most of it.

## Recap

- Broadcasts go through `system_server`; `onReceive` runs on the main thread, the receiver ends when it returns, and a manifest receiver can start your process.
- Manifest receivers get explicit broadcasts and an exempt list of implicit ones since Android 8; use WorkManager constraints and network callbacks instead of `CONNECTIVITY_ACTION`.
- Runtime receivers need `RECEIVER_EXPORTED` or `RECEIVER_NOT_EXPORTED` for apps targeting 34+ (except system-only filters); prefer not exported, and on Android 14+ cached apps get runtime broadcasts queued and merged.
- `goAsync` buys a few seconds off the main thread within the same timeout, and `finish()` is mandatory; longer work goes to WorkManager.
- Ordered broadcasts run by priority with mutable results; since Android 16 priority holds only within a process.
- Providers expose data through `content://authority/path` URIs; `onCreate` runs on the main thread before `Application.onCreate`, other methods on binder threads concurrently; cursors cross processes through 2 MB shared-memory windows.
- Protect providers with `exported="false"` and URI grants, signature permissions, strict query builders and canonical path checks.
- Share files with `FileProvider` from a narrow directory plus explicit `FLAG_GRANT_READ_URI_PERMISSION`; Android 18 will stop implicit grants for share and capture intents.
- Library init through empty providers costs cold start; App Startup consolidates it with explicit dependencies and lets you remove or defer initialisers.
