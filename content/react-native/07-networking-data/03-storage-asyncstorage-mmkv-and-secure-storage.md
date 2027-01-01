---
title: "Storage: AsyncStorage, MMKV & Secure Storage"
summary: Where each kind of local data belongs in a React Native app, how AsyncStorage, MMKV and the Keychain or Keystore work underneath, and how to encrypt, migrate and clear persisted data safely.
level: advanced
tags: [react-native, storage, asyncstorage, mmkv, securestore, keychain, keystore, persistence, encryption]
checked: 2026-12-23
---

## Overview

The bug report says "New install opens another person's account", and an Android developer closes it: cannot reproduce. On an iPhone it takes two minutes. A tester deletes the app without signing out and hands over the phone. A colleague installs the app again and is looking at the tester's orders.

```ts
const token = await SecureStore.getItemAsync('refreshToken'); // still there
if (token) await restoreSession(token);
```

Deleting the app removed its files. But the token was in the iOS Keychain, which is not part of the app's folder, and items there can survive. On Android the same call returns `null`. Each kind of storage has its own answer to "who can read this, and when is it gone?"

The wrong place also gives you tokens in plain text on disk, a settings screen that flickers because reads are asynchronous, or an app that takes two seconds to start because it parses a 5 MB JSON blob.

React Native has three families of local storage, plus databases (covered in the databases and offline-first sync topic):

- **Simple key-value stores**: AsyncStorage (asynchronous, strings only) and MMKV (synchronous, typed, fast). Expo also ships a key-value store on top of SQLite (`expo-sqlite/kv-store`).
- **Secure storage**: the iOS Keychain and the Android Keystore, through `expo-secure-store` or `react-native-keychain`. For small secrets only.
- **Files**: `expo-file-system` and friends, for images, downloads and anything large.

Interviewers want to hear what each one is underneath, what threat it protects against (and does not), how persisted data evolves across app versions, and how logout clears everything.

> [!NOTE]
> **Coming from Flutter or iOS:** AsyncStorage is the React Native counterpart of `shared_preferences` or `UserDefaults`, but asynchronous across the board. MMKV is the same Tencent library you may know from iOS or from Flutter's `mmkv` package. `expo-secure-store` plays the role of `flutter_secure_storage` or a thin Keychain wrapper, and it writes to exactly the same Keychain and Keystore you use natively.

## How it works under the hood

### Kinds of local data and where they belong

| Data | Example | Store | Why |
| --- | --- | --- | --- |
| Secrets | Refresh token, encryption keys, PINs | Keychain or Keystore (`expo-secure-store`, `react-native-keychain`) | Encrypted with hardware-backed keys, excluded from plain backups, optional biometric gating |
| Small app state | Theme, onboarding done, last selected tab, feature-flag snapshot | MMKV (or AsyncStorage) | Fast, simple, read at startup |
| Persisted UI state | A Zustand or Redux slice, a form draft | MMKV through the library's persist adapter | Synchronous hydration avoids a flash of default state |
| Server cache | TanStack Query or Apollo cache for instant start | MMKV for small caches, SQLite for large ones | Avoid one giant JSON string |
| Structured, queryable data | Messages, orders, offline records | SQLite (expo-sqlite, op-sqlite) or a database on top | Indexes, partial reads, transactions |
| Binary and large content | Images, PDFs, audio, downloads | File system, path stored in the database | Never base64 into a key-value store |

The rule of thumb: key-value stores hold **small** values that you read **whole**. The moment you filter, sort, paginate or store more than a few hundred kilobytes in a value, you want a database or files.

### AsyncStorage

`@react-native-async-storage/async-storage` is the community successor of the AsyncStorage that used to ship in React Native core. It stores **strings only** (you `JSON.stringify` everything) and every call returns a promise.

How it works:

- Every call goes from JavaScript to a native module and back asynchronously. Even reading one boolean needs an `await`, which means components render once with a default value and again when the value arrives, unless you hydrate before rendering.
- On Android the classic implementation is an SQLite table; on iOS it writes files in the app's Application Support directory (the named instances of v3 use SQLite on both). Neither is encrypted beyond the operating system's file protection.
- The Android implementation has historically had a total size cap (6 MB by default, configurable), which surprises teams that persist a whole query cache into it.

**AsyncStorage v3** changed the API:

- It is no longer a single global store. You create isolated, named instances with `createAsyncStorage('user')`.
- Callbacks were removed; every method is promise-based.
- `multiGet`, `multiSet` and `multiRemove` were renamed to `getMany`, `setMany` and `removeMany`, on the default export too (`getMany` returns a record keyed by name with `null` for missing keys).
- `mergeItem` was removed because its behaviour was inconsistent across platforms, and the `useAsyncStorage` hook was removed for now.
- Errors are `AsyncStorageError` instances with a `type`.
- The default export has the new method names but keeps using the v2 storage, so existing data stays readable and you can migrate instance by instance. v3 needs React Native 0.76 or later.

AsyncStorage is still the most portable choice (it works in Expo Go and on the web) and fine for a handful of values. For anything read at startup or on a hot path, MMKV is better.

### MMKV

MMKV is a key-value store from Tencent, used in WeChat. `react-native-mmkv` exposes it to JavaScript through JSI, so calls are **synchronous** and cost microseconds.

How MMKV works:

1. The data file is **memory-mapped** (`mmap`): the operating system maps the file into the process's address space, so reads are memory reads and the OS writes dirty pages back to disk.
2. Values are encoded with a compact protobuf-style format and **appended** to the file. Updating a key appends a new entry; the in-memory index points to the latest.
3. When the file fills up, MMKV **compacts** it (rewrites only the live entries) and grows the file if needed.
4. A CRC check detects corruption; writes are durable once the mapped pages reach disk, which the OS does even if the app crashes (but not necessarily on sudden power loss).

```mermaid
flowchart LR
  JS["storage.set from JS"] --> JSI["JSI call, synchronous"]
  JSI --> IDX["In-memory index"]
  JSI --> MAP["Append to memory-mapped file"]
  MAP --> OS["OS flushes pages to disk"]
  MAP --> CMP["Compaction when full"]
```

**react-native-mmkv v4** is a **Nitro Module** (built with `react-native-nitro-modules`, which you install alongside it) and requires React Native 0.75 or later. Compared with v3, instances are created with `createMMKV()` instead of `new MMKV()`, `delete()` became `remove()`, and the iOS app group key in `Info.plist` is `AppGroupIdentifier`. Options include `id` (separate files per instance), `path`, `encryptionKey` with `encryptionType` (AES-128 by default, `'AES-256'` available), `mode: 'multi-process'` for sharing with app extensions, `readOnly`, and `compareBeforeSet` to skip identical writes. It needs native code, so it works in development builds and bare apps but not in Expo Go.

Trade-offs to state in an interview:

- Synchronous reads are perfect for startup hydration and for state libraries' persist middleware.
- Synchronous **writes** of large values still run on the JS thread (encoding and copying), so writing a 2 MB JSON string on every keystroke is still a bad idea.
- The whole file is mapped, so a store with tens of megabytes costs address space and memory pressure. Split by purpose into several instances (`id: 'settings'`, `id: 'query-cache'`) and clear caches independently.
- Encryption protects the file at rest, but only as well as you protect the key (see below).

### `expo-sqlite/kv-store`

Expo's SQLite package includes a key-value store (`import Storage from 'expo-sqlite/kv-store'`) designed as a drop-in replacement for AsyncStorage, with synchronous variants such as `getItemSync` and `setItemSync`. `expo-sqlite/localStorage/install` installs a web-style `localStorage` global backed by it. It is a good choice when an Expo app already uses SQLite and wants fewer native dependencies; MMKV is still faster for very hot paths.

### The iOS Keychain

The Keychain is an encrypted database managed by the `securityd` daemon, not by your app. Items are encrypted with keys derived from the device's hardware key (in the Secure Enclave on modern devices) and, depending on the **accessibility class**, the user's passcode.

- **Accessibility class** decides when an item can be read: `WHEN_UNLOCKED` (default in `expo-secure-store`), `AFTER_FIRST_UNLOCK` (readable after the first unlock since boot, needed for background tasks and silent pushes), `WHEN_PASSCODE_SET_THIS_DEVICE_ONLY` (deleted if the passcode is removed), and `..._THIS_DEVICE_ONLY` variants that are never migrated to another device through a backup.
- **Access control** can require biometrics or the passcode for each read; with "current biometry set", adding a new fingerprint or face invalidates the item.
- **Persistence**: Keychain items can survive uninstalling and reinstalling the app. This is the classic "I deleted the app and I am still logged in" bug; Apple has never guaranteed either behaviour, so do not depend on it, and handle it explicitly.
- **Sharing**: access groups let apps from the same team (or an app and its extensions) share items.

### The Android Keystore

The Android Keystore holds **keys, not data**. Keys are generated inside a Trusted Execution Environment or a StrongBox secure element and cannot be exported; your app asks the Keystore to encrypt or decrypt with them. Libraries therefore store the **encrypted value** somewhere ordinary (`expo-secure-store` uses SharedPreferences, encrypted with a Keystore key) and keep the key in the Keystore.

- Keys can require user authentication (biometric or device credential) for use, and are invalidated when biometrics change.
- Data is deleted on uninstall.
- **Android Auto Backup** can copy SharedPreferences to the user's Google account. A restored encrypted value is useless on the new device because the key did not travel with it, so secure-storage entries must be excluded from backup. `expo-secure-store`'s config plugin configures that exclusion by default (`configureAndroidBackup`); if you provide your own backup rules, you must exclude it yourself.

### `expo-secure-store` and `react-native-keychain`

| | `expo-secure-store` | `react-native-keychain` |
| --- | --- | --- |
| API | `setItemAsync`, `getItemAsync`, `deleteItemAsync` (plus blocking `setItem` and `getItem`), key and string value | `setGenericPassword` and `getGenericPassword` (username and password pair per service), internet credentials |
| iOS options | `keychainAccessible`, `keychainService`, `accessGroup`, `requireAuthentication` | Accessible, access control flags, access group, authentication prompts |
| Android | Values in SharedPreferences encrypted with a Keystore key; `requireAuthentication` (`true`; from SDK 59, in beta, `'biometry'` or `'deviceCredentials'`, with booleans deprecated) maps to user authentication on the key | Keystore-backed ciphers with selectable storage types |
| Biometrics | `requireAuthentication` and `canUseBiometricAuthentication()` | Fine-grained access control and security level checks |
| Setup | Config plugin (`faceIDPermission`, `configureAndroidBackup`) | Native install, manual `NSFaceIDUsageDescription` |

Practical limits: secure storage is slow compared with MMKV (it crosses into a system daemon or does cryptography per call), can fail when the device is locked (with the default accessibility), and is meant for **small** values. Some iOS versions have historically rejected values above roughly 2 KB. Store a token or a key, not a profile object.

### Encrypting everything else

The standard pattern: generate a random key on first launch, store it in secure storage, and use it to encrypt the larger stores.

```mermaid
sequenceDiagram
  participant App as App start
  participant SS as Secure storage
  participant KV as MMKV or SQLCipher
  App->>SS: read storage key
  alt first launch
    App->>App: generate random key
    App->>SS: save key, this device only
  end
  App->>KV: open with the key
  KV-->>App: decrypted reads from now on
```

- MMKV takes `encryptionKey` and `encryptionType`.
- SQLite databases use SQLCipher (`expo-sqlite` with the `useSQLCipher` config option, or op-sqlite's SQLCipher build), keyed with `PRAGMA key`.
- Be honest about the threat model: this protects data at rest against someone reading the app's files from a backup, a lost unlocked device's file system, or a forensic copy. It does not protect against code running inside your app on a rooted or jailbroken device, which can read the key the same way your app does. That is covered in the security topic.

### Versioning and migrating persisted data

Persisted data outlives the code that wrote it. Version 3.2 of the app must read what 2.7 stored. Rules:

- Store a **schema version** with every persisted blob (Zustand's `persist` and `redux-persist` both have `version` and `migrate`).
- Write **forward-only migration functions** (`v1 -> v2 -> v3`) and test them with fixtures captured from real old versions.
- When a migration fails, **fall back** to defaults for caches and preferences rather than crashing; never silently drop data the user created.
- Changing storage engines (AsyncStorage to MMKV) is a one-time migration: copy, verify, mark done, then delete the old data in a later release.
- Validate what you read (with a schema) before using it, because a bad write or a downgrade can leave anything in there.

### Clearing on logout and after reinstall

Logout must clear every place user data lives: secure tokens, MMKV and AsyncStorage instances, the query or Apollo cache in memory and on disk, SQLite databases, downloaded files, cookies in the native cookie store, and push registration on the server. A **single `wipeUserData()` function** that every logout path calls is the only reliable way; scattered `removeItem` calls always miss something.

After a reinstall on iOS the Keychain may still contain the previous session while MMKV and files are gone. Detect a first launch with a flag in MMKV (which does not survive uninstall) and delete stale Keychain items when the flag is absent.

## Code examples

### A typed MMKV wrapper with separate instances

```typescript
// storage/kv.ts
import { createMMKV } from 'react-native-mmkv';
import { z } from 'zod';

// Separate files: settings survive logout, the user store and caches do not.
export const settingsStorage = createMMKV({ id: 'settings' });
export const cacheStorage = createMMKV({ id: 'cache' });

/** Read and validate a JSON value; returns the fallback for missing or invalid data. */
export function readJson<T>(storage: ReturnType<typeof createMMKV>, key: string, schema: z.ZodType<T>, fallback: T): T {
  const raw = storage.getString(key);
  if (raw === undefined) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;                                  // corrupted or truncated JSON
  }
}

export function writeJson(storage: ReturnType<typeof createMMKV>, key: string, value: unknown) {
  storage.set(key, JSON.stringify(value));
}

// Usage, elsewhere in the app. Primitive values are stored natively, without JSON.
settingsStorage.set('onboarding.done', true);
const done = settingsStorage.getBoolean('onboarding.done') ?? false;   // synchronous
settingsStorage.remove('legacy.flag');                                  // v4: remove, not delete
```

### An encrypted MMKV instance keyed from secure storage

```typescript
// storage/secureKv.ts
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { createMMKV } from 'react-native-mmkv';

const KEY_NAME = 'userStore.encryptionKey';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

let keyPromise: Promise<string> | null = null;

// Shared, so two parallel callers can never create two different keys.
function getOrCreateKey(): Promise<string> {
  keyPromise ??= loadOrCreateKey().catch((e) => {
    keyPromise = null;                                // for example a locked Keychain: try again next time
    throw e;
  });
  return keyPromise;
}

async function loadOrCreateKey(): Promise<string> {
  const existing = await SecureStore.getItemAsync(KEY_NAME);
  if (existing) return existing;
  // 16 random bytes as 32 hex characters: fits AES-256's 32-byte key limit with 128 bits of entropy.
  const key = toHex(Crypto.getRandomBytes(16));
  // Background tasks can open the store while the phone is locked; the key never leaves this device.
  await SecureStore.setItemAsync(KEY_NAME, key, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
  return key;
}

let userStore: ReturnType<typeof createMMKV> | null = null;

/** Call once after login (and on start when a session exists), before any read. */
export async function openUserStore(userId: string) {
  const encryptionKey = await getOrCreateKey();
  userStore = createMMKV({ id: `user.${userId}`, encryptionKey, encryptionType: 'AES-256' });
  return userStore;
}

export function getUserStore() {
  if (!userStore) throw new Error('User store not opened');
  return userStore;
}
```

The accessibility choice matters: the `AFTER_FIRST_UNLOCK` classes let a background task or a notification extension open the store while the phone is locked; `WHEN_UNLOCKED` (the default) is stricter but makes background reads fail. The `_THIS_DEVICE_ONLY` variant of either keeps the item from moving to another device through a backup. Only `ALWAYS` and `ALWAYS_THIS_DEVICE_ONLY` are deprecated.

### Storing tokens with `expo-secure-store`

```typescript
// auth/tokenStore.ts
import * as SecureStore from 'expo-secure-store';

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'com.example.app.auth',          // namespace; must be passed again on read
  // Background refresh works after the first unlock, and the token never moves to another device.
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export const tokenStore = {
  async save(tokens: { accessToken: string; refreshToken: string }) {
    // Two small values, never one big JSON object: some iOS versions reject large items.
    await SecureStore.setItemAsync('refreshToken', tokens.refreshToken, OPTIONS);
    await SecureStore.setItemAsync('accessToken', tokens.accessToken, OPTIONS);
  },
  getRefreshToken: () => SecureStore.getItemAsync('refreshToken', OPTIONS),
  getAccessToken: () => SecureStore.getItemAsync('accessToken', OPTIONS),
  async clear() {
    await Promise.all([
      SecureStore.deleteItemAsync('refreshToken', OPTIONS),
      SecureStore.deleteItemAsync('accessToken', OPTIONS),
    ]);
  },
};
```

### Biometric-gated secret

```typescript
// auth/biometricVault.ts
import * as SecureStore from 'expo-secure-store';

export async function saveQuickUnlockSecret(secret: string) {
  if (!SecureStore.canUseBiometricAuthentication()) return false;
  await SecureStore.setItemAsync('quickUnlock', secret, {
    requireAuthentication: true,                      // iOS: current biometry set; Android: user auth on the key
    authenticationPrompt: 'Unlock with biometrics',
  });
  return true;
}

export async function readQuickUnlockSecret(): Promise<string | null> {
  try {
    // Shows the system biometric prompt.
    return await SecureStore.getItemAsync('quickUnlock', {
      requireAuthentication: true,                    // from SDK 59 (beta): 'biometry'
      authenticationPrompt: 'Unlock with biometrics',
    });
  } catch {
    // User cancelled, too many attempts, or biometrics changed and the key was invalidated.
    return null;   // fall back to password login, and re-enrol quick unlock afterwards
  }
}
```

### Zustand persistence on MMKV with versioned migrations

```typescript
// state/settingsStore.ts
import { create } from 'zustand';
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware';
import { settingsStorage } from '../storage/kv';

const mmkvStateStorage: StateStorage = {
  getItem: (name) => settingsStorage.getString(name) ?? null,   // synchronous: no hydration flash
  setItem: (name, value) => settingsStorage.set(name, value),
  removeItem: (name) => { settingsStorage.remove(name); },
};

type ThemeMode = 'system' | 'light' | 'dark';

interface SettingsState {
  theme: ThemeMode;
  haptics: boolean;
  setTheme: (theme: ThemeMode) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      theme: 'system',
      haptics: true,
      setTheme: (theme) => set({ theme }),
    }),
    {
      name: 'settings-v',
      storage: createJSONStorage(() => mmkvStateStorage),
      version: 2,
      // Forward-only migrations from whatever version is on disk.
      migrate: (persisted, version) => {
        let state = persisted as Record<string, unknown>;
        if (version < 1) {
          // v0 stored `darkMode: boolean`
          state = { ...state, theme: state.darkMode ? 'dark' : 'system' };
          delete state.darkMode;
        }
        if (version < 2) {
          state = { ...state, haptics: true };       // new setting with a default
        }
        return state as unknown as SettingsState;
      },
      partialize: (s) => ({ theme: s.theme, haptics: s.haptics }),   // never persist functions
    },
  ),
);
```

Because the MMKV adapter is synchronous, the store is hydrated during module initialisation and the first render already has the user's theme. With AsyncStorage the first render uses defaults and you must wait for `onRehydrateStorage` or show a splash screen until hydration finishes.

### Reading a value reactively in a component

```tsx
// features/settings/CompactModeToggle.tsx
import { Switch, Text, View } from 'react-native';
import { useMMKVBoolean } from 'react-native-mmkv';
import { settingsStorage } from '../../storage/kv';

export function CompactModeToggle() {
  // Re-renders when the key changes anywhere in the app, including outside React.
  const [compact = false, setCompact] = useMMKVBoolean('ui.compact', settingsStorage);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Text>Compact mode</Text>
      <Switch value={compact} onValueChange={setCompact} />
    </View>
  );
}
```

### AsyncStorage v3 instances

```typescript
// storage/asyncStores.ts
import { createAsyncStorage } from '@react-native-async-storage/async-storage';

const draftStorage = createAsyncStorage('drafts');    // isolated from every other instance

export async function loadDrafts(ids: string[]) {
  // v3: getMany returns a record, with null for keys that do not exist.
  const values = await draftStorage.getMany(ids.map((id) => `draft:${id}`));
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key.slice('draft:'.length), value ? (JSON.parse(value) as string) : null]),
  );
}

export const saveDraft = (id: string, text: string) => draftStorage.setItem(`draft:${id}`, JSON.stringify(text));
export const clearDrafts = () => draftStorage.clear();   // clears only this instance
```

### One-time migration from AsyncStorage to MMKV

```typescript
// storage/migrateFromAsyncStorage.ts
import AsyncStorage from '@react-native-async-storage/async-storage';   // default export: still the v2 storage
import { settingsStorage } from './kv';

const MIGRATION_FLAG = 'migration.asyncStorageToMmkv.done';

export async function migrateFromAsyncStorage() {
  if (settingsStorage.getBoolean(MIGRATION_FLAG)) return;

  const keys = await AsyncStorage.getAllKeys();
  const entries = await AsyncStorage.getMany(keys);   // multiGet before v3
  for (const [key, value] of Object.entries(entries)) {
    // Values stay strings: 'true' must be read with getString, not getBoolean. Tokens go to secure storage instead.
    // Do not overwrite values the new code may already have written.
    if (value !== null && !settingsStorage.contains(key)) settingsStorage.set(key, value);
  }

  settingsStorage.set(MIGRATION_FLAG, true);
  // Delete the old data in a later release, once crash and analytics data show the migration is healthy.
}
```

Run it while the splash screen is visible and before the modules that create the state stores are imported, because those read MMKV synchronously at import time.

### Detecting a reinstall and clearing stale Keychain items

```typescript
// auth/firstLaunch.ts
import { settingsStorage } from '../storage/kv';
import { tokenStore } from './tokenStore';

export async function clearStaleKeychainOnReinstall() {
  // MMKV lives in the app container and is deleted on uninstall; Keychain items may survive.
  if (settingsStorage.getBoolean('install.seen')) return;
  // Existing users have no flag either when this code first ships. Other local data means an update, not a
  // reinstall: without this check, the update would log everyone out. Run it before anything writes settings.
  if (settingsStorage.getAllKeys().length === 0) await tokenStore.clear();
  settingsStorage.set('install.seen', true);
}
```

### One function that wipes user data

```typescript
// auth/wipeUserData.ts
import { cacheStorage, getUserStoreIfOpen, settingsStorage } from '../storage';
import { tokenStore } from './tokenStore';
import { queryClient } from '../api/queryClient';
import { closeAndDeleteDatabase } from '../db';
import { deleteUserFiles } from '../files';
import { Networking } from 'react-native';

export async function wipeUserData() {
  await queryClient.cancelQueries();            // a late response must not refill the cache
  queryClient.clear();                          // in-memory server cache
  cacheStorage.clearAll();                      // persisted caches
  getUserStoreIfOpen()?.clearAll();             // per-user encrypted store
  settingsStorage.remove('session.userId');     // keep device-level settings such as theme
  const results = await Promise.allSettled([
    tokenStore.clear(),                         // Keychain or Keystore
    closeAndDeleteDatabase(),                   // SQLite file
    deleteUserFiles(),                          // downloads, cached attachments
    new Promise((resolve) => Networking.clearCookies(resolve)),   // native cookie store
  ]);
  for (const r of results) if (r.status === 'rejected') console.error('Wipe step failed', r.reason);
}
```

`Promise.allSettled` makes sure one failing step (for example a locked Keychain) does not stop the others. Log failures; a logout that leaves data behind is a privacy incident.

## Pitfalls and interview traps

> [!TRAP]
> "AsyncStorage is secure because it is in the app sandbox." It is plain text on disk. Anyone with a rooted Android phone or a jailbroken iPhone can read it, and Android backups can include it (on iOS, AsyncStorage excludes its folder from backups by default). Tokens and personal secrets belong in the Keychain or Keystore.

> [!TRAP]
> "MMKV is encrypted, so the problem is solved." Only if you configure an `encryptionKey`, and only as well as the key is protected. A key hard-coded in JavaScript is in the bundle and is public. Generate it per install and keep it in secure storage.

> [!WARNING]
> Storing large blobs in key-value stores. A 5 MB persisted query cache in AsyncStorage can hit the Android size cap; in MMKV it costs JS-thread time to serialise on every write and memory for the mapped file. Persist only what the first screen needs, throttle writes, or move to SQLite.

> [!TRAP]
> "Deleting the app logs the user out." On iOS, Keychain items can survive uninstall. If a stale refresh token remains, a reinstall may silently restore the old session, possibly for a different person on a shared device. Clear secure storage on the first launch after install.

> [!WARNING]
> Reading secure storage on every request. Keychain and Keystore calls are slow and can fail while the device is locked (with `WHEN_UNLOCKED`). Read the access token once, keep it in memory, and handle failures in background tasks.

> [!TRAP]
> Persisting state without a version. The first time a persisted shape changes, old installs crash on launch with `undefined is not an object`. Always store a version and write migrations, and validate what you read.

> [!WARNING]
> Android Auto Backup restoring encrypted values without their key. After a restore to a new phone, decryption fails and naive code crashes. Exclude secure storage from backups (the `expo-secure-store` plugin does by default) and treat decryption failure as "not logged in".

> [!TRAP]
> Biometric-protected items disappearing. With "current biometry set" semantics, enrolling a new fingerprint or face invalidates the item. Expect `null` or an error and fall back to the password flow.

## Interview questions

### Q1. Where would you store a refresh token, user settings, a cached feed and downloaded images, and why?

The refresh token goes in secure storage: the iOS Keychain or an Android Keystore-protected entry, through `expo-secure-store` or `react-native-keychain`. It is the most valuable secret on the device, so it gets hardware-backed encryption, exclusion from plain backups and, if the product needs it, biometric gating. I keep the short-lived access token in memory and read secure storage only on start and refresh.

Settings go in MMKV: small, read synchronously at startup so the first render already has the right theme and language. The cached feed depends on size: the first page for an instant start fits in an MMKV instance of its own; anything that grows (all messages, offline records) goes in SQLite, where I can query and page. Downloaded images go on the file system through `expo-file-system` or the image library's disk cache, with only the path stored in the database. Large binary data never goes into a key-value store as base64.

### Q2. How does AsyncStorage work, and what are its limitations?

It is a string key-value store implemented by a native module: historically SQLite on Android and files in the app's Application Support directory on iOS. Every call is asynchronous across the JS to native boundary.

Limitations: strings only, so everything goes through `JSON.stringify` and `JSON.parse`; asynchronous reads mean the first render cannot use persisted values unless you hydrate before rendering, which causes flashes of default state; no encryption; no queries, so filtering means loading everything; and the Android implementation has historically had a total size cap of about 6 MB by default.

Version 3 modernised the API: named instances through `createAsyncStorage`, promise-only methods, `getMany`, `setMany` and `removeMany` instead of the `multi*` methods, no `mergeItem`, and typed `AsyncStorageError`s, while the default export keeps the v2 storage so existing data is not lost.

### Q3. Why is MMKV so much faster than AsyncStorage?

Three reasons. The call path: `react-native-mmkv` uses JSI (v4 through Nitro Modules), so JavaScript calls a C++ function directly and synchronously, without serialising arguments into messages and waiting for an asynchronous reply. The storage engine: MMKV memory-maps its file, so a read is a lookup in an in-memory index and a memory read, and a write is an append to mapped memory that the operating system flushes later. And typed values: booleans and numbers are stored natively instead of as JSON strings.

The trade-off is that MMKV is a key-value store, not a database: values are read whole, the file is mapped into memory, and large synchronous writes still cost time on the JS thread. Benchmarks quoting "30 times faster" measure tiny values; the real-world benefit is synchronous startup hydration and no async waterfall for settings.

### Q4. What changed in react-native-mmkv v4?

It was rebuilt as a Nitro Module, so you install `react-native-nitro-modules` next to it, and it requires React Native 0.75 or later. The API changes are small but break code: you create instances with `createMMKV()` instead of `new MMKV()`, `delete()` is now `remove()` (because `delete` is a reserved word in C++, where the implementation lives), and the iOS app group key in `Info.plist` is `AppGroupIdentifier`. Configuration options include `id`, `path`, `encryptionKey` with `encryptionType` (AES-128 default, AES-256 available), `mode: 'multi-process'`, `readOnly` and `compareBeforeSet`. The hooks (`useMMKVString`, `useMMKVBoolean`, `useMMKVNumber`) and value-change listeners are still there.

Practically, an upgrade is a codemod-sized change plus a native rebuild, and it is one more reason to wrap storage in your own module: only that module changes.

### Q5. How does the iOS Keychain differ from the Android Keystore?

The Keychain stores **data**: you hand it a secret and it encrypts and stores it in a system database, managed by `securityd`, with keys protected by the Secure Enclave. You choose an accessibility class (when the item is readable relative to device unlock and whether it can migrate to another device via backup) and optional access control (biometrics or passcode per read). Items can survive app uninstall, and they can be shared across apps through access groups.

The Android Keystore stores **keys**: it generates keys inside the TEE or a StrongBox chip, they never leave it, and your app asks it to encrypt or decrypt. So Android libraries store the ciphertext somewhere ordinary (SharedPreferences or a file) and the key in the Keystore. Keys can require user authentication and are invalidated when biometrics change. Everything is deleted on uninstall, and backups must exclude the ciphertext because the key cannot be restored.

A library such as `expo-secure-store` hides the difference behind one API, but behaviour around uninstall, backup and locked-device access still differs, and a senior answer mentions it.

### Q6. What does this code risk?

```typescript
await AsyncStorage.setItem('session', JSON.stringify({ accessToken, refreshToken, user }));
```

Three risks. Security: the refresh token is stored in plain text in the app's data directory, readable on a rooted or jailbroken device, in a forensic copy or, on Android, in a backup. Size and coupling: the user object grows over time and is rewritten whenever a token rotates. And correctness: no version, so changing the `user` shape later breaks old installs.

Better: refresh token (and access token if it must survive restarts) in secure storage as two small values; user profile in the server cache or MMKV with a version; and a single `wipeUserData` function that clears all of them on logout.

### Q7. How do you encrypt an MMKV store or a SQLite database, and where does the key live?

Generate a random key on first use with a cryptographically secure source (`expo-crypto`'s `getRandomBytes` or `crypto.getRandomValues` from a polyfill), store it in secure storage, and pass it to the store when opening it: `createMMKV({ id, encryptionKey, encryptionType: 'AES-256' })` for MMKV, or SQLCipher with `PRAGMA key` for SQLite. MMKV's key is limited to 16 bytes for AES-128 and 32 bytes for AES-256, so I encode enough random bytes to fit.

The key's accessibility class is a product decision: an `AFTER_FIRST_UNLOCK` class if background tasks or extensions must read the data while the phone is locked, a `WHEN_UNLOCKED` class if not, and for a key normally the `_THIS_DEVICE_ONLY` variant, so it never leaves the device.

What it protects: data at rest from backups, file extraction and lost devices. What it does not: an attacker who can run code in your app's process on a compromised device, because the app must be able to read the key. I say that explicitly rather than presenting encryption as absolute.

### Q8. Your settings screen briefly shows the default theme before switching to dark mode. Why, and how do you fix it?

Because persisted state is read asynchronously. With AsyncStorage, the store initialises with defaults, the first frame renders in the light theme, and only after the `getItem` promise resolves does the state update to dark. The flash is the time between those two renders.

Fixes: use a synchronous store (MMKV or `expo-sqlite/kv-store`'s sync API) for values that affect the first frame, so the persist middleware hydrates during initialisation; or keep the native splash screen visible until hydration finishes (`expo-splash-screen`'s `preventAutoHideAsync` and `hideAsync`); or for theme specifically, default to the system scheme so most users never see a change. I prefer the synchronous store, because hiding a flash behind the splash screen also lengthens startup.

### Q9. How do you version and migrate persisted state?

Every persisted blob carries a version number. On read, if the stored version is older than the current one, a chain of forward-only migration functions runs (`v1 to v2`, `v2 to v3`), each a small pure function that is easy to unit test with fixtures captured from real installs. Zustand's `persist` and `redux-persist` both support `version` and `migrate`; for raw MMKV or SQLite I implement the same pattern.

Rules I enforce: validate the migrated result with a schema; if migration fails for a cache or preference, reset to defaults and report it, but for user-created data (drafts, offline records) never discard: keep the raw value and surface the problem; do not remove fields that older app versions (which might still read shared storage, for example an extension) depend on; and test downgrades if the product allows them, which usually means reading newer versions defensively.

> [!SENIOR]
> Persisted state is an API between your app's versions. I treat changes to it like backend API changes: reviewed, versioned, with migration tests in CI. The most expensive bugs I have seen in mobile apps were not crashes in new code but crashes in old data.

### Q10. How do you migrate an existing app from AsyncStorage to MMKV without losing data?

A one-time, idempotent migration on startup, before stores hydrate: check a "migrated" flag in MMKV; if absent, read all AsyncStorage keys with `getAllKeys` and `getMany` (`multiGet` before v3), copy each value into MMKV unless MMKV already has that key, then set the flag. I keep the old AsyncStorage data for at least one release so a rollback or a bad migration can be recovered, and delete it in a later version once metrics show success. I log the number of keys migrated and any failures.

Two details: the default AsyncStorage export in v3 still reads the v2 storage, so old data remains accessible during the migration; and because MMKV-backed stores hydrate at import time, the migration must run before those modules are imported, for example in the app entry file behind the splash screen.

### Q11. What happens to the user's data when they uninstall and reinstall the app?

On Android, everything in the app's private storage is deleted, including SharedPreferences, MMKV files, SQLite databases and Keystore keys. Auto Backup may later restore files and preferences from the user's Google account, unless excluded, but Keystore keys are never restored, so restored ciphertext cannot be decrypted.

On iOS, the app container (files, MMKV, SQLite, `UserDefaults`) is deleted, but Keychain items can remain. A reinstall can therefore find a refresh token from the previous installation, possibly belonging to a previous owner of the device. I handle it explicitly: a flag in MMKV marks that this installation has launched; if the flag is missing and there is no other local data (an existing user updating to the first version with this check has data but no flag), I delete the app's Keychain items before reading the session. Apple has changed this behaviour in betas before, so I do not rely on it either way.

### Q12. How would you implement "unlock with Face ID" for a banking app?

The biometric check must protect a secret, not just show a prompt. A design that calls a local authentication API and then reads the token from ordinary storage can be bypassed on a compromised device by skipping the check.

So I store a secret (a refresh token or a key that unlocks the local session) with access control that requires biometrics: `requireAuthentication: true` (`'biometry'` from SDK 59) in `expo-secure-store` or access control flags in `react-native-keychain`. Reading it triggers the system prompt, and the OS releases the secret only after successful authentication. With "current biometry set" semantics, enrolling a new fingerprint invalidates the item, which is what a bank wants: someone who adds their own face to the phone cannot unlock the app.

Fallbacks: if the read fails (cancelled, locked out, invalidated), go to password login and offer to re-enrol. On the server side, the refresh token stays revocable and bound to the device, so losing the phone means revoking the session, not trusting local storage forever.

### Q13. Why should you not put large data in secure storage?

Because it is designed for small secrets. Each access crosses into a system service (`securityd` on iOS) or performs cryptography with a hardware-backed key (Android), so it is slow compared with MMKV. Some iOS versions have historically rejected Keychain values above about 2 KB, and on Android the encrypted SharedPreferences file is loaded into memory as a whole. Large values also make biometric-protected reads slow and failure-prone.

The right pattern is envelope encryption: store a small key in secure storage and use it to encrypt the large data in MMKV, SQLCipher or files.

### Q14. What does this print on a fresh install, and on the second launch?

```typescript
import { createMMKV } from 'react-native-mmkv';
const storage = createMMKV();

console.log(storage.getNumber('launches'));
storage.set('launches', (storage.getNumber('launches') ?? 0) + 1);
console.log(storage.getNumber('launches'));
console.log(storage.contains('launches'), storage.contains('missing'));
```

On a fresh install: `undefined`, then `1`, then `true false`. A missing key returns `undefined`, not `null` or zero, which is why the `?? 0` is needed. After `set` with a number, `getNumber` returns `1` immediately: the write and the read are synchronous, with no `await` anywhere. `contains` reports whether a key exists regardless of its type.

On the second launch: `1`, `2`, `true false`, because the value persisted in the memory-mapped file.

The interview point is the contrast with AsyncStorage, where the same logic needs two `await`s and a component would render once before the value is known. A second point: MMKV stores typed values, so define one accessor per key with a fixed type instead of reading the same key with `getString` in one place and `getNumber` in another.

### Q15. How do you make sure logout really removes all user data?

I make it one function, `wipeUserData()`, that every logout path calls (user-initiated, 401 from the refresh endpoint, account deletion, remote wipe). It clears the in-memory server cache (TanStack Query or Apollo), persisted caches, per-user MMKV instances, secure-storage tokens, SQLite databases (closing connections first), downloaded files, the native cookie store, and in-memory singletons such as the WebSocket client. It unregisters the push token on the server. Device-level preferences such as theme can survive.

To keep it correct as the app grows: per-user data goes in per-user namespaces (an MMKV `id` or database name that includes the user ID), so wiping is "delete the namespace" rather than a list of keys; I use `Promise.allSettled` so one failure does not stop the rest; and an end-to-end test logs in, creates data in every store, logs out, logs in as another user and asserts nothing leaked.

### Q16. When would you still choose AsyncStorage today?

When portability and simplicity matter more than speed: an app that must run in Expo Go during early development (MMKV needs a development build), a library that must not add a native dependency with specific requirements, a web target where AsyncStorage maps to `localStorage`, or an app with a handful of values read after startup where the async API is not a problem. Its v3 API with isolated instances is also a clean fit for modular apps.

For values on the startup path, for state-library persistence, and for anything read often, I choose MMKV or the synchronous `expo-sqlite/kv-store`, because asynchronous hydration costs either a flash of wrong state or a longer splash screen.

### Q17. How do you share data between the app and an extension (widget, notification service, share extension)?

The extension is a separate process, and on iOS a separate sandbox, so it cannot read the app's container. On iOS, both targets join an **App Group** and store shared data in the group container: MMKV supports this with `mode: 'multi-process'` and the `AppGroupIdentifier` key in `Info.plist`; for secrets, both targets join a Keychain **access group**. On Android, widgets and services run in the same app (often the same process), so shared files or a multi-process MMKV instance work; for a separate process, use multi-process mode or a content provider.

Two things to plan: the extension usually runs native code, not JavaScript, so the shared format must be simple (strings, JSON with a version) and readable from Swift or Kotlin; and concurrent writes from two processes need the multi-process mode, which uses file locks and is slower than single-process.

### Q18. As a lead, how would you set storage standards for a team of 20 engineers?

I would publish a short decision table (secrets in secure storage; small state in MMKV through our wrapper; structured data in SQLite through the repository layer; files on disk) and enforce it with code rather than documentation: a lint rule that forbids importing `react-native-mmkv`, AsyncStorage or `expo-secure-store` outside the `storage` module, so every access goes through typed accessors with versions and validation.

The storage module owns key naming (namespaced per feature and per user), migrations with tests, encryption keys, and the `wipeUserData` function. New persisted keys need review, like an API change. I would add a debug screen in internal builds that lists stores, sizes and versions, which makes support issues much faster to diagnose, and a CI check for startup time so nobody adds a large synchronous read to the launch path unnoticed.

## Problem solving

### Problem 1: A typed, versioned key-value accessor

Design a helper `defineKey` so each persisted key is declared once with a schema, a default and a version, and reads are validated.

#### Solution

```typescript
// storage/defineKey.ts
import { z } from 'zod';
import type { createMMKV } from 'react-native-mmkv';

type Store = ReturnType<typeof createMMKV>;

export function defineKey<T>(
  store: Store,
  name: string,
  schema: z.ZodType<T>,
  defaultValue: T,
  options: { version: number; migrate?: (old: unknown, fromVersion: number) => unknown } = { version: 1 },
) {
  const fullKey = `${name}@v`;
  return {
    get(): T {
      const raw = store.getString(fullKey);
      if (raw === undefined) return defaultValue;
      try {
        const envelope = JSON.parse(raw) as { v: number; data: unknown };
        const data =
          envelope.v < options.version && options.migrate ? options.migrate(envelope.data, envelope.v) : envelope.data;
        const parsed = schema.safeParse(data);
        return parsed.success ? parsed.data : defaultValue;
      } catch {
        return defaultValue;
      }
    },
    set(value: T) {
      store.set(fullKey, JSON.stringify({ v: options.version, data: value }));
    },
    remove() {
      store.remove(fullKey);
    },
  };
}

// Usage
// export const recentSearches = defineKey(settingsStorage, 'search.recent', z.array(z.string()).max(20), [], { version: 1 });
// recentSearches.set(['pizza', 'sushi']);
```

Each key is declared in one place with its type, default and version, call sites cannot misspell keys or read them with the wrong type, and corrupted or outdated values fall back safely.

### Problem 2: Throttled persistence of a fast-changing value

A text editor keeps a draft in a Zustand store and persists it. Writing on every keystroke causes jank on low-end Android. Persist at most every 500 ms, always persist the latest value, and flush when the app goes to the background.

#### Solution

```typescript
// drafts/persistDraft.ts
import { AppState } from 'react-native';
import { cacheStorage } from '../storage/kv';

let pending: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (pending !== null) {
    cacheStorage.set('draft.current', pending);
    pending = null;
  }
}

export function persistDraft(text: string) {
  pending = text;                         // always keep the latest
  if (!timer) timer = setTimeout(flush, 500);
}

// The OS can suspend or kill the app after it leaves the foreground: write now.
AppState.addEventListener('change', (state) => {
  if (state !== 'active') flush();
});
```

This is a trailing throttle: at most two writes per second, always ending with the latest text (a crash can lose at most the last half second), plus a flush on background because iOS may terminate the suspended app without further notice.

### Problem 3: Review a storage design

A teammate proposes: "We will store the whole Redux state in AsyncStorage with redux-persist, including the access token, the refresh token, the 3,000-message chat history and the user's card's last four digits." Give a review.

#### Solution

- **Tokens**: move to secure storage, keep the access token in memory. A persisted Redux tree is plain text.
- **Chat history**: 3,000 messages serialised as one JSON string is rewritten on every new message and parsed on every launch on the JS thread. Move it to SQLite with an index on conversation and time, load the latest page, and page backwards.
- **Card digits**: the last four digits are low sensitivity, but anything payment-related should be minimal and come from the server; do not persist it unless there is a product reason.
- **AsyncStorage size**: the Android implementation's historical 6 MB cap would eventually be hit by the chat history alone.
- **Hydration**: asynchronous hydration delays the first meaningful render. Persist only small slices (settings, session flags) with a synchronous store (MMKV), using a `whitelist` or `partialize`.
- **Versioning**: add `version` and `migrate` now, before the first release, not after the first incompatible change.
- **Logout**: define `wipeUserData` covering all of the above.

## Recap

- Secrets in the Keychain or Keystore; small state in MMKV (or AsyncStorage); structured data in SQLite; large binaries as files with paths in the database.
- AsyncStorage is asynchronous and string-only, unencrypted, and historically capped at about 6 MB on Android. v3 adds named instances (`createAsyncStorage`), `getMany`/`setMany`/`removeMany`, removes `mergeItem`, and keeps the v2 storage behind the default export.
- MMKV is memory-mapped, append-only with compaction, synchronous through JSI; v4 is a Nitro Module (`createMMKV`, `remove`, React Native 0.75+), supports AES-128 or AES-256 encryption and multi-process mode, and does not run in Expo Go.
- The Keychain stores data and can survive uninstall; the Keystore stores keys and everything is deleted on uninstall; exclude secure entries from Android Auto Backup.
- `expo-secure-store` options: `keychainAccessible`, `keychainService`, `accessGroup`, `requireAuthentication`; keep values small (some iOS versions reject about 2 KB and above).
- Encrypt large stores with a random per-install key kept in secure storage; be clear that this protects data at rest, not a compromised device.
- Version every persisted blob and write tested, forward-only migrations; validate what you read.
- One `wipeUserData()` clears every store, cache, database, file, cookie and token; clear stale Keychain items on the first launch after a reinstall.
