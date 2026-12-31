---
title: Local Storage and Caching
summary: shared_preferences, secure storage, SQLite with sqflite and drift, NoSQL options and their maintenance status, files, migrations, caching strategies, image caching, encryption at rest and the repository pattern.
level: advanced
tags: [flutter, storage, drift, sqlite, caching, secure-storage, repository]
checked: 2026-12-23
---

## Overview

Choosing local storage is a data-modelling decision, not a package preference. Interviewers want to hear that you match the store to the data: small settings in key-value storage, secrets in the platform keystore, relational or queryable data in SQLite, blobs in files, and that you think about migrations, encryption and cache invalidation from day one.

## How it works under the hood

### What each option really is

| Option | Backed by | Good for | Not for |
| --- | --- | --- | --- |
| `shared_preferences` | `NSUserDefaults` on iOS, DataStore or SharedPreferences on Android, `localStorage` on web | Small flags and settings | Secrets, lists of records, large data |
| `flutter_secure_storage` | Keychain on iOS and macOS, Keystore-backed encryption on Android | Tokens, keys, small secrets | Large values, frequent writes |
| `sqflite` | Platform SQLite via plugin | Relational data with raw SQL | Web (needs a separate implementation) |
| `drift` | SQLite (native library through FFI, or Wasm on web) | Type-safe queries, reactive streams, migrations | Tiny apps where a few prefs suffice |
| ObjectBox | Its own embedded object store | Fast object persistence, on-device vector search | Teams wanting plain SQL |
| `sembast` | A single file loaded into memory, pure Dart | Small NoSQL datasets, simple JSON documents | Large datasets (whole DB in memory) |
| Hive, Isar | Custom binary formats | Existing apps that use them | New projects without checking maintenance |
| Files via `path_provider` | The app's sandbox directories | Images, PDFs, downloads, exports | Structured queries |

### shared_preferences APIs

`shared_preferences` now has three APIs:

- **`SharedPreferences`** (legacy): loads every key into an in-memory cache at `getInstance()`, then reads are synchronous. Simple, but all keys are loaded, and writes from other isolates or native code are not seen.
- **`SharedPreferencesAsync`**: every read and write goes to the platform. Always fresh, no cache, all calls async.
- **`SharedPreferencesWithCache`**: a cache you configure with an allow-list of keys, synchronous reads, explicit `reloadCache()`.

New code should use one of the two newer APIs. On Android, the newer APIs use DataStore Preferences by default.

### Secure storage

On iOS, `flutter_secure_storage` writes to the **Keychain**, with an accessibility option controlling when items can be read (for example only after first unlock, which matters for background refresh). Keychain items can survive app uninstall on iOS, which surprises people. On Android, values are encrypted with keys held in the **Android Keystore**, which can be hardware-backed. It is meant for small secrets, not for bulk data: it is slow, and some Android devices have had Keystore bugs, so handle read failures by treating the user as signed out rather than crashing.

### SQLite, sqflite and drift

**SQLite** is the default relational store on both platforms: transactional, durable, and battle tested. Two common ways to use it:

- **`sqflite`**: a plugin that sends SQL over a platform channel to the native SQLite. You write raw SQL and map `Map<String, Object?>` rows yourself. Mature and simple, but untyped and not reactive.
- **`drift`**: a persistence library on top of SQLite. You define tables in Dart (or `.drift` SQL files), and `drift_dev` generates typed data classes, companions and query APIs. It validates SQL at build time, supports **reactive queries** (`watch()` returns a `Stream` that re-emits when any table the query reads changes), transactions, batches, DAOs, complex joins, and a migration system with schema snapshots and generated migration tests. On native it uses the `sqlite3` library through FFI and can run the database in a background isolate.

### Reactive queries: how drift knows to re-emit

Drift tracks which tables each query reads. When a write through drift touches a table, it notifies streams that depend on it, and they re-run their query. This is what enables "UI observes the database" in offline-first apps. It only sees writes made through the same drift database instance (or ones you explicitly mark with `notifyUpdates`), not writes from native code or an unconnected second instance on the same file.

### NoSQL maintenance status

Be honest about this in interviews:

- **Hive** (the original package) and **Isar** were popular but their original author stopped maintaining them; Isar 4 never reached a stable release. Community forks (`hive_ce`, `isar_community`) keep them working. Existing apps can continue with care, but new projects should weigh the bus factor.
- **ObjectBox** is commercially maintained, fast, and has sync and vector search as features.
- **`sembast`** is pure Dart and maintained, good for small document stores, but keeps the database in memory.

For most new apps, SQLite through drift is the safest default: the storage engine is the most widely deployed database in the world, and only the Dart layer depends on one maintainer.

## Code examples

### Settings with SharedPreferencesWithCache

```dart
class SettingsStore {
  SettingsStore._(this._prefs);

  final SharedPreferencesWithCache _prefs;

  static const _themeKey = 'theme_mode';
  static const _onboardedKey = 'onboarded';

  static Future<SettingsStore> create() async {
    final prefs = await SharedPreferencesWithCache.create(
      cacheOptions: const SharedPreferencesWithCacheOptions(
        allowList: {_themeKey, _onboardedKey}, // only these keys are cached and allowed
      ),
    );
    return SettingsStore._(prefs);
  }

  ThemeMode get themeMode => ThemeMode.values.byName(_prefs.getString(_themeKey) ?? 'system');
  Future<void> setThemeMode(ThemeMode mode) => _prefs.setString(_themeKey, mode.name);

  bool get onboarded => _prefs.getBool(_onboardedKey) ?? false;
  Future<void> setOnboarded() => _prefs.setBool(_onboardedKey, true);
}
```

### Token storage with flutter_secure_storage

```dart
class SecureTokenStore implements TokenStore {
  SecureTokenStore([FlutterSecureStorage? storage])
      : _storage = storage ??
            const FlutterSecureStorage(
              // Readable after the first unlock, so background refresh can use it. Stays on this device.
              iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock_this_device),
            );

  final FlutterSecureStorage _storage;
  String? _cachedAccess; // avoid a platform call on every request
  bool _loaded = false;

  @override
  Future<String?> accessToken() async {
    if (_loaded) return _cachedAccess;
    final stored = await _storage.read(key: 'access_token');
    // A save or clear that ran during the read wins over the old value.
    if (!_loaded) {
      _cachedAccess = stored;
      _loaded = true;
    }
    return _cachedAccess;
  }

  @override
  Future<String?> refreshToken() => _storage.read(key: 'refresh_token');

  @override
  Future<void> save({required String access, required String refresh}) async {
    _cachedAccess = access;
    _loaded = true;
    // Refresh token first: if the app dies in between, an old access token can
    // still be refreshed, but a lost rotated refresh token means a new sign-in.
    await _storage.write(key: 'refresh_token', value: refresh);
    await _storage.write(key: 'access_token', value: access);
  }

  Future<void> clear() async {
    _cachedAccess = null;
    _loaded = true;
    await _storage.deleteAll();
  }
}
```

> [!TIP]
> Because iOS Keychain items can survive reinstall, store a "first launch done" flag in `shared_preferences` (which is wiped on uninstall) and clear the Keychain on a fresh install. Otherwise a reinstalled app may silently sign in an old account.

### A drift database with a reactive query and migrations

```dart
// tables.dart
class Places extends Table {
  TextColumn get id => text()();
  TextColumn get name => text()();
  RealColumn get lat => real()();
  RealColumn get lng => real()();
  BoolColumn get isFavorite => boolean().withDefault(const Constant(false))();
  DateTimeColumn get updatedAt => dateTime()();
  // Added in schema version 2.
  TextColumn get category => text().nullable()();

  @override
  Set<Column<Object>> get primaryKey => {id};
}

// database.dart
@DriftDatabase(tables: [Places])
class AppDatabase extends _$AppDatabase {
  AppDatabase([QueryExecutor? executor]) : super(executor ?? _open());

  // Tests pass NativeDatabase.memory(); the app opens a file via drift_flutter.
  static QueryExecutor _open() => driftDatabase(name: 'app');

  @override
  int get schemaVersion => 2;

  @override
  MigrationStrategy get migration => MigrationStrategy(
        onCreate: (m) => m.createAll(),
        onUpgrade: (m, from, to) async {
          // Drift adds no transaction here, so a crash halfway must not leave half a migration.
          await transaction(() async {
            if (from < 2) await m.addColumn(places, places.category);
          });
        },
        beforeOpen: (details) async {
          await customStatement('PRAGMA foreign_keys = ON');
        },
      );

  // Reactive: emits a new list whenever the places table changes.
  Stream<List<Place>> watchFavorites() {
    final query = select(places)
      ..where((p) => p.isFavorite.equals(true))
      ..orderBy([(p) => OrderingTerm.asc(p.name)]);
    return query.watch();
  }

  /// The server sends the full list, so a place that is missing from it is no
  /// longer a favourite. One transaction: the UI never sees the half-way state.
  Future<void> replaceFavorites(List<PlacesCompanion> rows) {
    return transaction(() async {
      await (update(places)..where((p) => p.isFavorite.equals(true)))
          .write(const PlacesCompanion(isFavorite: Value(false)));
      await batch((b) => b.insertAllOnConflictUpdate(places, rows));
    });
  }

  Future<int> toggleFavorite(String id, {required bool value}) {
    return (update(places)..where((p) => p.id.equals(id)))
        .write(PlacesCompanion(isFavorite: Value(value)));
  }
}
```

For non-trivial apps, drift's tooling can export schema snapshots for each version and generate step-by-step migrations and tests that check that migrating from every old version produces the current schema. Use it: untested migrations are a top source of startup crashes after updates.

### The same query with sqflite, for contrast

```dart
Future<List<Place>> favorites(Database db) async {
  final rows = await db.query(
    'places',
    where: 'is_favorite = ?',
    whereArgs: [1], // always bind arguments; never interpolate strings into SQL
    orderBy: 'name ASC',
  );
  return rows.map(Place.fromRow).toList(); // manual mapping, no compile-time checks
}
```

### Files with path_provider

```dart
Future<File> saveReceiptPdf(String rideId, List<int> bytes) async {
  // Documents: content the user created, kept and backed up.
  // Application support: app-internal files that must persist.
  // Temporary: caches the OS may delete at any time.
  final dir = await getApplicationSupportDirectory();
  final file = File('${dir.path}/receipts/$rideId.pdf');
  await file.parent.create(recursive: true);
  // Write to a temp file then rename, so a crash never leaves a half-written file.
  final tmp = File('${file.path}.tmp');
  await tmp.writeAsBytes(bytes, flush: true);
  return tmp.rename(file.path);
}
```

### Choosing storage by data type

| Data | Store |
| --- | --- |
| Theme, locale, onboarding flags | `shared_preferences` |
| Access and refresh tokens, encryption keys | `flutter_secure_storage` |
| Entities with relationships, lists, search, offline data | SQLite via drift |
| Small JSON documents with no relations | `sembast` or a JSON file |
| Images, audio, PDFs, downloads | Files in the right directory, metadata in the database |
| Cached HTTP responses | HTTP cache interceptor or a cache table |
| Large ML embeddings with similarity search | An object store with vector search, or a SQLite extension |

### Caching strategies

| Strategy | How it works | Use when |
| --- | --- | --- |
| Cache-aside | Repository checks cache, falls back to network, then writes cache | Most read-heavy data |
| Stale-while-revalidate | Return cached value immediately, refresh in the background, update UI | Feeds, profiles, anything where slightly stale is fine |
| TTL | Each entry has an expiry; expired entries trigger a fetch | Prices, availability, config |
| LRU | Evict least recently used when over a size limit | Memory caches, images, bounded disk caches |
| Write-through | Writes go to cache and server together | Simple settings sync |
| Network-first with fallback | Try network, use cache if it fails | Data that must be fresh when possible |

A stale-while-revalidate repository with a TTL:

```dart
class PlacesRepository {
  PlacesRepository(this._db, this._api, {this.ttl = const Duration(minutes: 10)});

  final AppDatabase _db;
  final PlacesApi _api;
  final Duration ttl;
  DateTime? _lastFetch;
  Future<void>? _inFlight; // de-duplicate concurrent refreshes

  /// The UI watches the database; the network only ever writes into it.
  Stream<List<Place>> watchFavorites() {
    unawaited(refreshIfStale());
    return _db.watchFavorites();
  }

  Future<void> refreshIfStale({bool force = false}) {
    final last = _lastFetch;
    final age = last == null ? null : DateTime.now().difference(last);
    // A negative age means the phone's clock moved back: treat it as stale.
    final fresh = age != null && !age.isNegative && age < ttl;
    if (fresh && !force) return Future.value();
    return _inFlight ??= _refresh().whenComplete(() => _inFlight = null);
  }

  Future<void> _refresh() async {
    try {
      final dtos = await _api.favorites();
      await _db.replaceFavorites(dtos.map((d) => d.toCompanion()).toList());
      _lastFetch = DateTime.now();
    } on Exception {
      // Keep showing cached data; surface the error through a separate status stream if needed.
    }
  }
}
```

The in-memory `_lastFetch` resets on restart. If cache freshness must survive restarts, store a `fetched_at` per resource in the database.

### Image caching

`cached_network_image` downloads images into a disk cache (via `flutter_cache_manager`) and shows them from disk on later loads, with placeholders and error widgets. Flutter's own `ImageCache` is an in-memory cache of decoded images, limited by count and bytes (`PaintingBinding.instance.imageCache.maximumSizeBytes`). Two senior-level points:

- Decode at display size with `memCacheWidth` or `memCacheHeight` (or `ResizeImage`), otherwise a 4000-pixel photo decodes at full size and burns memory in a list.
- Set cache headers or a custom `CacheManager` with a stale period and max object count so the disk cache does not grow without bound.

### Encryption at rest

The OS already encrypts app files at rest (Data Protection on iOS, file-based encryption on Android). By default they stay locked only until the first unlock after a restart, which still covers most threats. For regulated data or rooted and jailbroken threat models, encrypt the database itself:

- **SQLCipher** is an encrypted SQLite build. With drift, tell the `sqlite3` package's build hook to bundle it (`hooks: user_defines: sqlite3: source: sqlcipher4` in `pubspec.yaml`; `sqlcipher_flutter_libs` was the way before `sqlite3` 3.x) and set the key with `PRAGMA key` before anything reads or writes the database.
- Generate a random key on first launch and store it in secure storage, never hard-coded.
- Plan for key loss: if the Keystore entry is wiped, the database is unreadable. For a cache, delete and re-sync; for user-generated data, this needs a recovery design.

```dart
QueryExecutor openEncrypted(File file, String key) {
  return NativeDatabase.createInBackground(
    file,
    setup: (rawDb) {
      // Plain SQLite ignores PRAGMA key silently and would store plain text.
      if (rawDb.select('PRAGMA cipher_version').isEmpty) {
        throw StateError('SQLCipher is not bundled');
      }
      // Must come before any statement that touches the database file.
      // Escape single quotes so the key is a valid SQL string literal.
      rawDb.execute("PRAGMA key = '${key.replaceAll("'", "''")}'");
    },
  );
}
```

### Repository pattern combining remote and local

```mermaid
flowchart LR
  UI["Widget or ViewModel"] -->|"watch"| R["Repository"]
  R -->|"stream"| DB["Local database"]
  R -->|"fetch when stale"| API["Remote API"]
  API -->|"upsert"| DB
  DB -->|"emits new rows"| R
  R -->|"domain models"| UI
```

The repository hides where data comes from, decides when to refresh, maps DTOs and rows to domain models, and is the only class that knows about both sources. The UI never calls the API directly. That one rule is what lets you add offline support, change the cache policy or swap the database later without touching screens.

## Pitfalls and interview traps

> [!TRAP]
> Storing tokens in `shared_preferences`. It is plain-text storage readable on rooted devices and included in some backups. Tokens go in `flutter_secure_storage` (Keychain or Keystore). The reverse mistake also exists: using secure storage for large or frequently written data, which is slow and fragile.

> [!TRAP]
> "drift's watch() sees every change to the database." It sees changes made through that drift instance (or others connected to the same database isolate). Writes from native code, another process, or a second database object on the same file are invisible unless you trigger `notifyUpdates` or re-query.

> [!TRAP]
> Forgetting migrations. Bumping `schemaVersion` without an `onUpgrade` path, or changing a table in place, works on fresh installs and crashes for every existing user. Test migrations from every shipped version.

> [!WARNING]
> Opening a database in `main()` before `runApp` delays the first frame. Open it lazily or in parallel with the splash screen, and run heavy queries in a background isolate (drift's `createInBackground` or `driftDatabase` with its default isolate setup).

- `getTemporaryDirectory()` can be cleared by the OS at any time. Do not keep anything there you cannot re-download.
- Building SQL with string interpolation invites SQL injection from user input and breaks on quotes. Bind arguments.
- Caching without invalidation: decide up front what makes each cache stale (time, a push message, a user action).

## Interview questions

### Q1. How do you choose a local storage solution?

By data type and access pattern. Small settings: `shared_preferences`. Secrets: `flutter_secure_storage`. Structured, queryable or relational data, especially if the UI should react to changes: SQLite through drift. Blobs: files, with metadata in the database. I also weigh web support, encryption needs, migration tooling and maintenance health. Most apps end up with three of these together, wrapped behind repositories.

### Q2. What is the difference between SharedPreferences, SharedPreferencesAsync and SharedPreferencesWithCache?

The legacy `SharedPreferences` loads everything into memory at `getInstance()` and serves synchronous reads from that cache, which can be stale if native code or another isolate writes. `SharedPreferencesAsync` has no cache: every call goes to the platform, so it is always fresh but always async. `SharedPreferencesWithCache` keeps a cache restricted to an allow-list of keys with synchronous reads and an explicit reload. I use `WithCache` for settings read in `build` and `Async` when values may change outside Dart.

### Q3. How does flutter_secure_storage protect data on each platform?

On iOS and macOS it uses the Keychain, with an accessibility level that decides when items are readable (for example after first unlock). On Android it encrypts values with keys held in the Android Keystore, often hardware-backed. It protects secrets at rest from other apps and casual extraction. It does not protect against a compromised device at runtime, and Keychain items may survive reinstall on iOS, so I clear them on a detected fresh install.

### Q4. sqflite or drift?

sqflite is a thin, mature plugin for raw SQL: fine for simple schemas or teams that want direct control. drift adds compile-time checked queries, generated typed models, reactive streams, transactions, DAOs, web support and migration tooling with tests. For any app where the database is central, especially offline-first apps where the UI observes the database, I choose drift. The extra build step pays for itself the first time a migration test catches a bug.

### Q5. What would you consider before using Hive or Isar in a new project?

Maintenance. The original authors stopped maintaining both, and Isar's next major version was never stabilised. Community forks keep them alive, but adopting them means depending on a small group for a critical part of the app, including native binaries for new OS versions and page-size requirements. For a new project I prefer SQLite through drift, or ObjectBox if I need its specific features, unless the team already knows the fork well and accepts the risk.

### Q6. How do you handle database schema migrations?

Version the schema and write explicit, step-by-step migrations (`if (from < 2) addColumn...`) that run in order. Keep a snapshot of every shipped schema and test migrating from each version to the latest, which drift can generate. Make migrations additive where possible, backfill data in the same transaction, and copy the data over before you rename or drop a column, because users can jump from any old version. For pure caches, a simpler strategy is to drop and recreate tables and re-download.

### Q7. Explain stale-while-revalidate and when you would use it.

Return the cached value immediately so the screen renders instantly, then refresh from the network in the background and update the UI when new data arrives. It gives the speed of a cache with eventual freshness. Good for feeds, profiles, lists of places. Not for data where showing a stale value is harmful, like a payment balance before a transaction; there, I show cached data clearly marked as refreshing or use network-first.

### Q8. How do you cache images efficiently in a long list?

Use a disk cache (`cached_network_image`) so images are not re-downloaded, and decode at the displayed size (`memCacheWidth` or `memCacheHeight`, since setting both can distort the image, or `ResizeImage`) so the in-memory decoded cache does not explode. Bound the disk cache with a stale period and max count, size the `ImageCache` sensibly, and request appropriately sized images from a CDN rather than downloading originals. Profile memory in DevTools while scrolling to confirm.

### Q9. How would you encrypt a local database, and what are the risks?

Use SQLCipher-backed SQLite, generate a random key on first launch, store the key in secure storage, and set it with `PRAGMA key` before the first read or write. Risks: losing the key (Keystore wipes, restore to a new device) makes the data unreadable, so I treat the database as a re-syncable cache when possible; encryption adds some CPU cost; and the key is only as safe as the device's keystore. For most apps, OS file protection plus secure token storage is sufficient, and full database encryption is for regulated data.

### Q10. What is the repository pattern and why does it matter for offline support?

A repository is the single entry point for a type of data. It hides data sources, chooses between cache and network, maps DTOs to domain models, and exposes `Future`s and `Stream`s. If the UI only talks to repositories, adding an offline cache, changing the refresh policy or replacing the backend protocol does not touch any screen. For offline-first apps, the repository's stream comes from the local database, and the network only writes into it.

### Q11. Where should files go: documents, support or temporary directory?

Documents for user-created content the user would expect to keep and that should be backed up. Application support for app-internal files that must persist but are not user documents, like downloaded receipts or model files. Temporary for caches the OS may purge. On iOS, mark large re-downloadable files as excluded from iCloud backup to avoid review issues and wasted backup space.

> [!SENIOR]
> I treat the local database schema like a public API. It outlives app versions, it is migrated on millions of devices you cannot inspect, and a bad migration is a crash on launch with no way to hotfix the data. So migrations get tests from every shipped version, schema changes get a design review, and we keep a kill switch to drop and rebuild cache-only tables if something goes wrong in the field.

## Recap

- Match storage to data: prefs for flags, secure storage for secrets, SQLite for records, files for blobs.
- Prefer `SharedPreferencesAsync` or `SharedPreferencesWithCache` in new code.
- Secure storage: Keychain on iOS (can survive reinstall), Keystore-backed encryption on Android.
- drift: typed SQL, reactive `watch()`, transactions, migrations with schema snapshots and tests.
- Hive and Isar: original authors stopped; community forks exist; weigh the risk.
- Caching: cache-aside, stale-while-revalidate, TTL, LRU; always define invalidation.
- Images: disk cache plus decode at display size.
- Encrypt with SQLCipher only when needed; key in secure storage; plan for key loss.
- Repositories hide sources and are what make offline support possible.
