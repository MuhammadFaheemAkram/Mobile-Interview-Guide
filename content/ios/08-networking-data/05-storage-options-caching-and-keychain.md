---
title: Storage Options, Caching & Keychain
summary: Where each kind of data belongs on iOS (UserDefaults, the sandbox directories, Keychain, databases), how Data Protection and Keychain accessibility work, and how to design memory and disk caches that behave under pressure.
level: core
tags: [ios, storage, userdefaults, file-system, keychain, data-protection, nscache, image-cache, sqlite]
checked: 2026-12-23
---

## Overview

Every morning, a few people open the app and find the sign-in screen. No developer can reproduce it at a desk. The refresh token is in the Keychain, as it should be, saved with the default settings. A background refresh runs at night:

```swift
func refreshInBackground() async {
    guard let token = try? keychain.read("refresh-token") else {
        return signOut()
    }
    // renew the session with token
}
```

At night the phone is locked. By default, a Keychain item can be read only while the device is unlocked, so the read failed with `errSecInteractionNotAllowed`. `try?` turned "not now" into "no token", and the app signed the user out. The token was in the right store, with the wrong rule about **when** it can be read.

"Where would you store this?" is one of the most common iOS interview questions, and one of the easiest to answer badly. Tokens in `UserDefaults`, a 30 MB JSON blob in a preferences plist, an image cache that grows until the OS kills the app: each is a real bug.

A good answer matches each kind of data to a store by four properties: **sensitivity** (does it need encryption beyond the default, or the Keychain), **size and access pattern** (a few values, large blobs, queryable records), **lifetime** (can the system purge it, should it be backed up, should it survive reinstall) and **sharing** (app extensions, other apps from the same team, other devices). This page covers each store, the protection underneath (Data Protection classes and Keychain accessibility), and cache design, ending with the two-tier image cache of many system design rounds.

## How it works under the hood

### The app sandbox

```mermaid
flowchart TB
  Bundle["App bundle: read-only, signed"]
  subgraph Container["Data container"]
    Docs["Documents: user content, backed up"]
    subgraph Library["Library"]
      AppSupport["Application Support: app data, backed up"]
      Caches["Caches: re-creatable, not backed up, purgeable"]
      Prefs["Preferences: UserDefaults plist"]
    end
    Tmp["tmp: short-lived, purged any time"]
  end
  Group["App group container: shared with extensions"]
  KC["Keychain: outside the container, managed by securityd"]
```

| Location | Backed up | Purged by the system | Visible to user | Use for |
| --- | --- | --- | --- | --- |
| `Documents` | Yes | No | In Files app if file sharing is enabled | Documents the user created or imported |
| `Library/Application Support` | Yes | No | No | Databases, app-generated data the app needs |
| `Library/Caches` | No | Yes, when storage is low and the app is not running | No | Re-downloadable content, image and response caches |
| `tmp` | No | Yes, any time the app is not running | No | Files needed for one operation |
| App group container | Yes | No | No | Data shared with widgets and extensions |
| Keychain | Yes (encrypted; `ThisDeviceOnly` items do not migrate) | No | No | Secrets: tokens, passwords, keys |

Storing large re-downloadable data in `Documents` or `Application Support` without excluding it from backup is a classic App Review rejection and a waste of the user's iCloud quota. Set `isExcludedFromBackup` through `URLResourceValues` for such files, or put them in `Caches`.

### UserDefaults

`UserDefaults` is a key-value store for small preferences. Under the hood, values live in a property list per domain in `Library/Preferences`, managed by the `cfprefsd` daemon. Your process keeps an in-memory copy, so reads are fast and writes return immediately and are persisted asynchronously. The whole domain is loaded, so a large plist slows launch and wastes memory for every read.

What not to store:

- **Secrets** (tokens, passwords): the plist is not encrypted beyond file-level Data Protection, it is included in backups, and it is trivial to read on a jailbroken device or from an unencrypted backup.
- **Large data** (images, JSON responses, arrays of records): it bloats memory and launch time.
- **Data that needs queries or transactions**: use a database.

`UserDefaults(suiteName: "group.com.example.app")` reads and writes the shared domain in an app group, so the app and its widget see the same values. `register(defaults:)` provides fallback values in memory without writing them. In SwiftUI, `@AppStorage` wraps a key and invalidates views on change. `UserDefaults` is one of the required-reason APIs, so its use must be declared in the privacy manifest.

### Keychain

The Keychain is an encrypted database managed by the `securityd` daemon. Your app talks to it through `SecItemAdd`, `SecItemCopyMatching`, `SecItemUpdate` and `SecItemDelete`, each a synchronous IPC call. Items have a **class** (`kSecClassGenericPassword` for app secrets, `kSecClassInternetPassword`, `kSecClassKey`, `kSecClassCertificate`, `kSecClassIdentity`), identifying attributes (for generic passwords: `kSecAttrService` and `kSecAttrAccount`), the secret in `kSecValueData`, and protection attributes.

Items are encrypted with keys derived from the device's hardware key and, for most accessibility classes, the user's passcode, inside the Secure Enclave-protected key hierarchy. Each item's **accessibility** decides when it can be decrypted:

| `kSecAttrAccessible` | Readable | Migrates to a new device via an encrypted backup |
| --- | --- | --- |
| `WhenUnlocked` (default) | Only while the device is unlocked | Yes |
| `AfterFirstUnlock` | After the first unlock since boot, including while locked later | Yes |
| `WhenUnlockedThisDeviceOnly` | While unlocked | No |
| `AfterFirstUnlockThisDeviceOnly` | After first unlock | No |
| `WhenPasscodeSetThisDeviceOnly` | While unlocked, and only if a passcode is set; deleted if the passcode is removed | No |

Choose by when the secret is needed. A refresh token used by background refresh or a background URLSession must be readable while the phone is locked, so `AfterFirstUnlockThisDeviceOnly`. A key that protects highly sensitive data only used in the foreground can be `WhenUnlocked...` or protected with access control.

**Access control** (`SecAccessControlCreateWithFlags`) adds user presence requirements on top: `.biometryCurrentSet` (Face ID or Touch ID, invalidated if biometrics change), `.biometryAny`, `.userPresence` (biometry or passcode), `.devicePasscode`. Reading such an item makes the system show the biometric prompt itself, and the decryption key is only released by the Secure Enclave after a successful match. That is far stronger than calling `LAContext.evaluatePolicy` and then reading an unprotected item, which a tampered app can bypass by skipping the `if`.

**Access groups** (`kSecAttrAccessGroup`, with the keychain-access-groups or app group entitlement) let apps and extensions from the same team share items. **`kSecAttrSynchronizable`** syncs an item through iCloud Keychain to the user's other devices.

Keychain items are not deleted when the app is uninstalled. A reinstalled app can find a token from the previous install; many apps clear the Keychain on first launch by checking a flag in `UserDefaults`, which is deleted on uninstall. Check it only when protected data is available: before the first unlock after a reboot (a push or a prewarmed launch), `UserDefaults` can read as empty, and the check would log the user out.

### Data Protection

Every file is encrypted with a per-file key, wrapped by a **class key** that depends on the file's protection class:

| `FileProtectionType` | Readable when | Notes |
| --- | --- | --- |
| `.complete` | Only while unlocked; key discarded shortly after lock | Background code cannot read or write the file while locked |
| `.completeUnlessOpen` | Files already open stay usable after lock; new files can be created while locked | Good for finishing a download in the background |
| `.completeUntilFirstUserAuthentication` | After the first unlock since boot | The default for app files |
| `.none` | Always | Protected only by the hardware key |

You set it with `Data.write(to:options: .completeFileProtection)`, `FileManager.setAttributes`, or as a default for the app with the Data Protection entitlement. The trade-off is availability versus protection: making your database `.complete` means a background refresh, silent push handler or background URLSession completion cannot open it while the device is locked, and you get errors such as `SQLITE_AUTH` ("authorization denied") or `SQLITE_IOERR` in production only. `UIApplication.isProtectedDataAvailable` and `protectedDataWillBecomeUnavailable` notifications tell you the current state.

### NSCache versus a dictionary

`NSCache` is an in-memory key-value cache built for exactly this job:

- **Thread-safe**: you can read and write from any thread without your own lock.
- **Evicts automatically** when the system is under memory pressure, and can evict at any time, so treat every lookup as possibly missing.
- **Limits**: `countLimit` and `totalCostLimit` (with a cost per object, typically decoded byte size). They are guidelines, not strict guarantees, and eviction order is not documented as LRU.
- **Does not copy keys** (unlike `NSDictionary`), and keys and values must be objects (`NSString`, `NSURL`, class instances).
- Works with `NSDiscardableContent` objects that can discard their contents without being removed.

A Swift `Dictionary` used as a cache has none of this: you must lock it, bound it, evict it on memory warnings, and implement a policy yourself. A dictionary is right only when you need guaranteed presence or a precise LRU policy, and then you wrap it in a lock or an actor.

### Decoded image cost

An image's memory cost is its **decoded** bitmap, not its file size: width × height × 4 bytes in sRGB. A 4000 × 3000 photo is about 48 MB decoded, even if the JPEG is 3 MB. Displaying it in a 100 × 100 point thumbnail on a 3x screen needs a 300 × 300 bitmap, about 360 KB. Downsampling with ImageIO (`CGImageSourceCreateThumbnailAtIndex` with `kCGImageSourceThumbnailMaxPixelSize`) decodes straight to the target size without ever allocating the full bitmap. `UIImage.preparingThumbnail(of:)` (iOS 15+) also returns a decoded image at a smaller size. `byPreparingForDisplay()` only decodes ahead of time, at full size: it avoids decoding on the main thread at first render, not the memory cost.

### Two-tier image cache

```mermaid
flowchart LR
  Request["Cell asks for URL at target size"] --> Mem{"Memory: NSCache of decoded images"}
  Mem -- "hit" --> Show["Display"]
  Mem -- "miss" --> InFlight{"Same request in flight?"}
  InFlight -- "yes" --> Await["Await shared task"]
  InFlight -- "no" --> Disk{"Disk: Caches directory, LRU by date"}
  Disk -- "hit" --> Decode["Downsample and decode off main"]
  Disk -- "miss" --> Net["URLSession download"]
  Net --> Write["Write original bytes to disk"]
  Write --> Decode
  Decode --> Store["Store in memory with cost"]
  Store --> Show
  Await --> Show
```

Design points interviewers look for:

- **Memory tier** stores decoded, downsampled images keyed by URL plus target size, with cost equal to bitmap bytes and a total limit around a fraction of the device's memory.
- **Disk tier** stores encoded bytes (small, re-decodable) in `Caches`, named by a hash of the URL, with a size cap and LRU eviction by last-access date that you maintain yourself, since file access times are not reliable.
- **Request coalescing**: ten cells asking for the same avatar produce one download.
- **Cancellation**: when a cell is reused, cancel its request; but do not cancel a shared download that other cells still wait for.
- **Decoding and downsampling off the main thread**, so scrolling never decodes on the main thread.
- **Respecting HTTP caching** where appropriate, or deliberately bypassing `URLCache` so you do not store the same bytes twice.
- **Purging**: the memory tier responds to memory warnings automatically with `NSCache`; the disk tier trims on launch or in a background task.

### SQLite and GRDB

When data is relational and query-heavy, SQLite directly gives you SQL, indexes, full-text search (FTS5), JSON functions and predictable performance. The C API is verbose and unsafe from Swift, so most teams use **GRDB**: Swift record types (often `Codable` structs) mapped to tables, explicit migrations, a `DatabasePool` with WAL mode for concurrent reads and serialised writes, and value observation that publishes query results when the tables they depend on change. Because records are structs, they are `Sendable`, which fits Swift 6 better than managed object classes. The trade-off is that you design the schema and write SQL or query interface code yourself, and there is no built-in CloudKit sync.

## Code examples

### A small, Sendable Keychain wrapper

```swift
import Foundation
import Security

struct Keychain: Sendable {
    enum Accessibility: Sendable {
        case afterFirstUnlockThisDeviceOnly, whenUnlockedThisDeviceOnly, whenPasscodeSetThisDeviceOnly
        var value: CFString {
            switch self {
            case .afterFirstUnlockThisDeviceOnly: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            case .whenUnlockedThisDeviceOnly: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            case .whenPasscodeSetThisDeviceOnly: kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
            }
        }
    }

    enum KeychainError: Error { case status(OSStatus) }

    let service: String
    var accessGroup: String? = nil     // e.g. "TEAMID.com.example.shared" to share with extensions

    private func baseQuery(_ account: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        if let accessGroup { query[kSecAttrAccessGroup as String] = accessGroup }
        return query
    }

    func set(_ data: Data, for account: String,
             accessibility: Accessibility = .afterFirstUnlockThisDeviceOnly) throws {
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: accessibility.value
        ]
        var status = SecItemUpdate(baseQuery(account) as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            let add = baseQuery(account).merging(attributes) { $1 }
            status = SecItemAdd(add as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw KeychainError.status(status) }
    }

    func data(for account: String) throws -> Data? {
        var query = baseQuery(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw KeychainError.status(status) }
        return result as? Data
    }

    func remove(_ account: String) throws {
        let status = SecItemDelete(baseQuery(account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError.status(status) }
    }
}

// Clear secrets left over from a previous install (UserDefaults is wiped on uninstall, the Keychain is not).
// Call it only when UIApplication.shared.isProtectedDataAvailable: before first unlock the flag can read as false.
func clearKeychainOnFreshInstall(_ keychain: Keychain) {
    let defaults = UserDefaults.standard
    guard !defaults.bool(forKey: "hasLaunchedBefore") else { return }
    try? keychain.remove("refreshToken")
    defaults.set(true, forKey: "hasLaunchedBefore")
}
```

### A biometry-protected secret

```swift
import Foundation
import LocalAuthentication
import Security

enum BiometricVault {
    static func store(_ secret: Data, account: String) throws {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
            .biometryCurrentSet,                       // invalidated if Face ID enrolment changes
            &error
        ) else { throw error!.takeRetainedValue() as Error }

        let identity: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "vault",
            kSecAttrAccount as String: account
        ]
        _ = SecItemDelete(identity as CFDictionary)   // replace any previous item
        let add = identity.merging([
            kSecValueData as String: secret,
            kSecAttrAccessControl as String: access    // instead of kSecAttrAccessible
        ]) { $1 }
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else { throw Keychain.KeychainError.status(status) }
    }

    /// Shows the Face ID prompt. SecItemCopyMatching blocks its thread until the user responds, so it runs
    /// on a dispatch queue: never on the main actor, and not on Swift concurrency's small thread pool.
    static func read(account: String) async throws -> Data? {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result { try readBlocking(account: account) })
            }
        }
    }

    private nonisolated static func readBlocking(account: String) throws -> Data? {
        let context = LAContext()
        context.localizedReason = "Unlock your saved card"
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "vault",
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecUseAuthenticationContext as String: context
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess: return result as? Data
        case errSecItemNotFound, errSecUserCanceled: return nil
        default: throw Keychain.KeychainError.status(status)
        }
    }
}
```

### Files: right directory, protection and backup exclusion

```swift
import Foundation

enum AppFiles {
    static var applicationSupport: URL {
        let url = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true) // not created by default
        return url
    }

    static var caches: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    }

    /// Writes atomically with an explicit protection class.
    static func save(_ data: Data, named name: String, sensitive: Bool) throws -> URL {
        let url = applicationSupport.appendingPathComponent(name)
        var options: Data.WritingOptions = [.atomic]
        options.insert(sensitive ? .completeFileProtection : .completeFileProtectionUntilFirstUserAuthentication)
        try data.write(to: url, options: options)
        return url
    }

    /// Large, re-downloadable content that must not be purged (offline maps, course videos).
    static func excludeFromBackup(_ url: URL) throws {
        var url = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }
}

// Shared preferences between the app and its widget. UserDefaults is documented as thread-safe.
nonisolated(unsafe) let shared = UserDefaults(suiteName: "group.com.example.app")!
// shared.set(42, forKey: "unreadCount")
```

### Downsampling with ImageIO

```swift
import ImageIO
import UIKit

/// Decodes straight to the display size: memory is proportional to the target, not the source.
/// The limit applies to the longer side, so an image that fills a cell by cropping needs a larger pointSize.
nonisolated func downsample(_ data: Data, to pointSize: CGSize, scale: CGFloat) -> UIImage? {
    let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary   // do not decode the full image
    guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions) else { return nil }
    let maxPixels = max(pointSize.width, pointSize.height) * scale
    let options = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceShouldCacheImmediately: true,        // decode now, on this background thread
        kCGImageSourceCreateThumbnailWithTransform: true,  // respect EXIF orientation
        kCGImageSourceThumbnailMaxPixelSize: maxPixels
    ] as CFDictionary
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
    return UIImage(cgImage: cgImage, scale: scale, orientation: .up)
}
```

### A two-tier image pipeline

```swift
import CryptoKit
import UIKit

/// NSCache is documented as thread-safe, so this wrapper can be used without an actor hop.
nonisolated final class MemoryImageCache: @unchecked Sendable {
    private let cache = NSCache<NSString, UIImage>()
    init(megabytes: Int) { cache.totalCostLimit = megabytes * 1024 * 1024 }

    func image(for key: String) -> UIImage? { cache.object(forKey: key as NSString) }
    func insert(_ image: UIImage, for key: String) {
        let cost = Int(image.size.width * image.scale * image.size.height * image.scale * 4)
        cache.setObject(image, forKey: key as NSString, cost: cost)
    }
}

actor ImagePipeline {
    static let shared = ImagePipeline()

    nonisolated let memory = MemoryImageCache(megabytes: 80)
    private var inFlight: [String: Task<UIImage, Error>] = [:]
    private let directory: URL
    private let session: URLSession

    init(session: URLSession = .shared) {
        self.session = session
        directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("images", isDirectory: true)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    /// Synchronous fast path for cell configuration: no await, no hop.
    nonisolated func cachedImage(for url: URL, size: CGSize, scale: CGFloat) -> UIImage? {
        memory.image(for: Self.key(url, size, scale))
    }

    func image(for url: URL, size: CGSize, scale: CGFloat) async throws -> UIImage {
        let key = Self.key(url, size, scale)
        if let hit = memory.image(for: key) { return hit }
        if let running = inFlight[key] { return try await running.value }   // coalesce

        let file = directory.appendingPathComponent(Self.hash(url.absoluteString))
        let task = Task<UIImage, Error> { [session] in
            let data: Data
            if let cached = try? Data(contentsOf: file) {
                data = cached
                // Touch the file so trimming keeps recently used images (manual LRU).
                try? FileManager.default.setAttributes([.modificationDate: Date.now], ofItemAtPath: file.path)
            } else {
                let (body, response) = try await session.data(from: url)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                data = body                             // never cache an error page as an image
                try? data.write(to: file, options: .atomic)
            }
            guard let image = await Self.decode(data, size: size, scale: scale) else {
                try? FileManager.default.removeItem(at: file)   // corrupt file: download again next time
                throw URLError(.cannotDecodeContentData)
            }
            return image
        }
        inFlight[key] = task
        defer { inFlight[key] = nil }
        let image = try await task.value
        memory.insert(image, for: key)
        return image
    }

    @concurrent
    private static func decode(_ data: Data, size: CGSize, scale: CGFloat) async -> UIImage? {
        downsample(data, to: size, scale: scale)
    }

    private static func key(_ url: URL, _ size: CGSize, _ scale: CGFloat) -> String {
        "\(url.absoluteString)|\(Int(size.width))x\(Int(size.height))@\(scale)"
    }

    private static func hash(_ string: String) -> String {
        SHA256.hash(data: Data(string.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
```

The shared download task is unstructured, so a reused cell that cancels its own `Task` does not cancel the download other cells need. Awaiting `task.value` does not return early on cancellation, though, so the cell must check `Task.isCancelled` (or the URL it now shows) before it sets the image. Disk trimming is Problem 2 below.

## Pitfalls and interview traps

> [!TRAP]
> "I store the auth token in UserDefaults; it's in the sandbox." The plist is not separately encrypted, is included in backups, and is readable on jailbroken devices and from unencrypted backups. Tokens and passwords go in the Keychain.

> [!TRAP]
> "Logging out deletes everything." Uninstalling or logging out does not remove Keychain items automatically. Delete them explicitly on logout, and clear stale items on the first launch after a reinstall.

> [!WARNING]
> A refresh token stored with the default `kSecAttrAccessibleWhenUnlocked` cannot be read by background refresh or a silent push handler while the phone is locked. The refresh fails only in production, at night. Use `AfterFirstUnlockThisDeviceOnly` for secrets used in the background.

> [!TRAP]
> "Face ID check, then read the token" with `LAContext.evaluatePolicy` guarding an ordinary Keychain read is not real protection: a patched binary skips the check. Bind the item to biometry with `SecAccessControl` so the Secure Enclave enforces it.

> [!WARNING]
> Files in `Caches` and `tmp` can disappear whenever the app is not running. Never keep the only copy of user data there, and always handle a missing cache file as a normal case.

> [!TRAP]
> "NSCache is an LRU with a strict limit." Limits are advisory and the eviction policy is not documented. If you need exact LRU semantics, build it yourself and handle memory warnings.

> [!WARNING]
> Image memory is width × height × 4 bytes after decoding. Loading full-resolution photos into thumbnails is the most common cause of memory terminations in feed apps. Downsample to the display size.

## Interview questions

### Q1. What belongs in UserDefaults, and what does not?

UserDefaults is for small, non-sensitive preferences and flags: the selected theme, whether onboarding was shown, the last selected tab, a feature's local toggle. It is fast because the whole domain is cached in memory, and simple, with `@AppStorage` for SwiftUI.

It is the wrong place for secrets (not separately encrypted, included in backups, readable on compromised devices), for large data (the entire plist is loaded into memory and parsed, slowing launch), for collections of records or anything you query (use a database), and for data shared across devices (use iCloud key-value storage or your server). A good rule: if the value would not fit comfortably on one line of a settings screen, it probably does not belong in UserDefaults. Also remember it is a required-reason API in the privacy manifest.

### Q2. How does UserDefaults work under the hood?

Each domain (the app's bundle ID, or an app group suite) is a property list in `Library/Preferences`, owned by the `cfprefsd` daemon. When your process first reads a domain, it gets the contents and keeps them in memory. Reads come from that cache. Writes update the cache synchronously and are sent to `cfprefsd`, which persists them asynchronously, which is why `synchronize()` has been unnecessary for years.

Consequences: reads are cheap after the first; a huge plist costs memory and launch time in every process that opens it; values written by another process (a widget writing to a shared suite) are delivered through `cfprefsd`, and KVO on the key lets you observe them (`UserDefaults.didChangeNotification` is posted only for changes made in your own process). Because values are plist types, custom types must be encoded, usually as `Data` via `Codable` or as raw values, and that encoding is another reason to keep stored values small.

### Q3. How do you share data between an app and its widget or extensions?

Enable the same **App Group** on both targets. Then use the shared container: `UserDefaults(suiteName: "group.com.example.app")` for small values, `FileManager.containerURL(forSecurityApplicationGroupIdentifier:)` for files and databases (Core Data, SwiftData with `groupContainer`, SQLite), and a shared **Keychain access group** for secrets.

Two processes now write the same data, so coordinate. For databases, use WAL mode (default for SQLite stores) and observe cross-process changes: persistent history for Core Data and SwiftData; for GRDB, whose observation only sees writes made through its own connection in the same process, post a Darwin notification and refetch. Let the app do heavy writes and keep the widget mostly reading, because widgets have tight memory and time limits. After writing data a widget shows, call `WidgetCenter.shared.reloadTimelines(ofKind:)`. And be careful with Data Protection: a widget timeline reload while the device is locked cannot read `.complete` files.

### Q4. Documents, Application Support, Caches or tmp: how do you decide?

Ask two questions: did the user create it, and can it be re-created? User-created or imported content that the user thinks of as "their files" goes in **Documents**, which is backed up and can be exposed in the Files app. App data that cannot be re-created easily (databases, user state, drafts) goes in **Application Support**, backed up but hidden. Anything re-downloadable or re-computable (image caches, API response caches, thumbnails) goes in **Caches**, not backed up and purgeable when space is low. Files needed only during one operation (an export being assembled, an upload body) go in **tmp** and are deleted when done.

The grey zone is large content that is re-downloadable but which the user expects offline, such as downloaded episodes or offline maps. Caches would let the system delete them before a flight. Put them in Application Support with `isExcludedFromBackup = true`, and give the user a way to manage storage.

### Q5. Why and how do you exclude files from backup?

iCloud backup space belongs to the user, and App Review guidelines expect apps to back up only data that cannot be re-created. Large re-downloadable content in Documents or Application Support makes backups slow and big, and has been a classic reason for rejection.

Set the resource value: build a `URLResourceValues` with `isExcludedFromBackup = true` and call `setResourceValues` on the file or directory URL. The flag is per item, so set it on a directory to cover new files placed inside, and re-apply it if you replace the item by moving another file over it, since atomic replacement can drop it. Caches and tmp are never backed up, so this is only needed for content you keep in Documents or Application Support for durability reasons.

### Q6. How does the Keychain work, and why is it the right place for tokens?

The Keychain is an encrypted database managed by `securityd`, outside your app's container. You add, query, update and delete items with the `SecItem` functions, identifying generic password items by service and account. Each item is encrypted with keys derived from the device's hardware key and, depending on the accessibility class, the user's passcode, so the secret is only decryptable under the conditions you chose. It can be shared within your team through access groups, synced through iCloud Keychain, and bound to biometry with access control.

Tokens belong there because the protection is enforced by the system rather than by your code, items are never readable in a backup (in an unencrypted one they stay locked to the device's hardware key, and `ThisDeviceOnly` items never move to another device), and extensions can share them safely. The costs: an awkward C-style API (so wrap it), synchronous IPC calls (cache values in memory after the first read), items that survive app deletion, and the need to pick accessibility carefully for background use.

### Q7. Which kSecAttrAccessible value would you use for a refresh token, and why?

`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`. **AfterFirstUnlock** because the token is needed by background work: a background app refresh, a silent push that triggers a sync, a background URLSession completion. Those can run while the phone is locked, and the default `WhenUnlocked` would make the read fail with `errSecInteractionNotAllowed`. **ThisDeviceOnly** because a session credential should not move to another device through a backup restore; the user should sign in again on a new phone.

For secrets only used in the foreground and of high value, such as a key that decrypts locally stored medical records, prefer `WhenUnlockedThisDeviceOnly` or `WhenPasscodeSetThisDeviceOnly` with access control. The general principle: choose the strictest class that still lets the code that needs the secret run.

### Q8. How do you protect a secret with Face ID properly?

Store the item with a `SecAccessControl` created by `SecAccessControlCreateWithFlags`, using an accessibility like `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly` and a flag such as `.biometryCurrentSet` (or `.userPresence` to allow passcode fallback). When you read it with `SecItemCopyMatching`, the system shows the Face ID prompt, and the Secure Enclave releases the item's key only after a successful match. You pass an `LAContext` with `kSecUseAuthenticationContext` to set the reason text and to reuse a recent authentication.

The weak alternative, calling `LAContext.evaluatePolicy` and then reading an unprotected item, only protects against honest users: on a compromised device the check can be skipped. `.biometryCurrentSet` invalidates the item when biometric enrolment changes, so someone who adds their face cannot read it; handle that by asking the user to sign in again. For private keys, go further: generate the key in the Secure Enclave (`kSecAttrTokenIDSecureEnclave`) so it never leaves the hardware, and sign or decrypt through it. Since the read blocks its thread while the prompt is shown, run it on a dispatch queue, never on the main actor.

### Q9. Do Keychain items survive app deletion? What are the consequences?

Yes. Keychain items belong to the access group, not to the app container, and are not removed when the app is deleted. A user who deletes and reinstalls the app may find themselves still logged in, or, worse, the app may read a token for an account that was since closed or a different user's session on a shared device.

The standard pattern is to store a "has launched before" flag in UserDefaults, which is deleted with the app. On launch, once protected data is available, if the flag is missing, clear your Keychain items (or at least session tokens) and set the flag. If you add this to an app that is already live, first tell updates apart from new installs, or every existing user is signed out. Do not rely on this persistence as a feature either, such as "remembering the device across reinstalls" for fraud detection; Apple has changed related behaviour in the past and may again. For that use case, DeviceCheck and App Attest are the supported tools.

### Q10. What are Data Protection classes, and how can they break background features?

Every file has a protection class that decides when its per-file key is available. `.complete` files are readable only while the device is unlocked; `.completeUnlessOpen` lets files that were open stay open and allows creating new files while locked; `.completeUntilFirstUserAuthentication`, the default, makes files available after the first unlock since boot; `.none` is always available.

The trap is background execution. If your SQLite database or a token file is `.complete`, a silent push, a background refresh, a location update or a background URLSession completion that runs while the phone is locked cannot open it. You get "authorization denied" or I/O errors that never reproduce on a developer's unlocked device. Choose the class per file: the default for databases the background needs, `.complete` for sensitive exports that only the foreground reads, `.completeUnlessOpen` for downloads that must finish after lock. Check `isProtectedDataAvailable` before background access and defer work until unlock when needed.

### Q11. NSCache or a Dictionary for an in-memory cache?

Usually `NSCache`. It is thread-safe without your own locking, it evicts automatically under memory pressure (so you do not have to handle memory warnings), it supports cost-based limits, and it does not copy keys. Those are the properties a cache needs. Its limitations: keys and values must be objects, limits are advisory, eviction order is not documented as LRU, and objects can vanish at any time, including right after you inserted them.

Use a dictionary (inside an actor or behind a lock) when you need deterministic behaviour: an exact LRU with a strict capacity, presence guarantees, or value types without boxing. Then you must also subscribe to memory warnings and clear it. A common combination is an `NSCache` for decoded images plus a small actor-owned dictionary for in-flight requests, which must never be evicted while a download runs.

### Q12. Design an image cache for a feed with thousands of images.

Two tiers plus coalescing. The **memory tier** is an `NSCache` of decoded, downsampled images keyed by URL and target size, with each object's cost set to its bitmap bytes and a total limit sized to the device (tens of megabytes). The **disk tier** stores the original encoded bytes in `Caches/images`, named by a SHA-256 of the URL, with a size cap such as 200 MB and LRU eviction by last-access date that you update on hits, trimmed on launch and in the background.

The **pipeline**: check memory synchronously when configuring a cell; on a miss, check whether the same request is in flight and await it; else read disk or download, write the bytes to disk, downsample and decode on a background executor, insert into memory and deliver on the main actor. Cancel per-cell waits on reuse without cancelling shared downloads. Prefetch with `UICollectionViewDataSourcePrefetching` and lower `URLSessionTask.priority` for prefetches. Respect server cache headers or explicitly bypass `URLCache` to avoid double storage. Measure with the Allocations instrument and memory graph during fast scrolling on an old device.

> [!SENIOR]
> Mention what you would not build: in a real project I would evaluate an existing library (Nuke, Kingfisher, SDWebImage) first. The value of designing it in an interview is showing you know which knobs those libraries expose and why, so you can tune them when the feed jank ticket arrives.

### Q13. Why does a 2 MB JPEG use 48 MB of memory, and how do you fix it?

File size is the compressed size. To display an image, Core Graphics decodes it into a bitmap of width × height × bytes per pixel, usually 4 bytes in sRGB. A 4000 × 3000 photo becomes 12 million pixels × 4 bytes, about 48 MB, regardless of how small the JPEG was. Show ten of those in a feed and the app is terminated for memory.

Fix it by decoding at the size you display. With ImageIO, create an image source without caching, then `CGImageSourceCreateThumbnailAtIndex` with `kCGImageSourceThumbnailMaxPixelSize` set to the view's size in pixels and `kCGImageSourceShouldCacheImmediately` to decode right away on a background thread. Alternatively use `UIImage.preparingThumbnail(of:)` or its async form `byPreparingThumbnail(ofSize:)`; `byPreparingForDisplay()` decodes at full size, so it does not save memory. Cache the downsampled result, not the original. Also avoid decoding on the main thread: assigning an undecoded `UIImage` to an image view decodes lazily at render time on the main thread, which shows up as scroll hitches.

### Q14. When would you use SQLite or GRDB instead of Core Data or SwiftData?

When the problem is fundamentally a database problem. Signs: complex queries with joins, grouping and aggregates; full-text search (SQLite FTS5); large data sets where you want exact control of indexes and query plans; a schema shared with a backend or an Android app; bulk imports and updates where object-graph overhead hurts; or an architecture built on value types, where `Sendable` structs flowing between actors are simpler than context-confined classes.

GRDB gives you Swift records (often `Codable` structs), explicit versioned migrations, a `DatabasePool` in WAL mode with concurrent readers and a serial writer, and observation that publishes query results when underlying tables change, which covers what UI needs. The costs: you own the schema and SQL, there is no undo or object graph management, and no built-in CloudKit sync. For an offline-first app with its own sync engine, that explicitness is often an advantage.

### Q15. Where would you store each of these: an access token, the selected theme, downloaded PDFs the user saved, feed thumbnails, unsent chat messages, an analytics event queue, remote feature flags?

| Data | Store | Why |
| --- | --- | --- |
| Access and refresh token | Keychain, `AfterFirstUnlockThisDeviceOnly` | Secret, needed in background, should not migrate |
| Selected theme | UserDefaults (`@AppStorage`) | Small, non-sensitive preference |
| Saved PDFs | Documents or Application Support, backed up | User content, not re-creatable from the user's view |
| Feed thumbnails | Caches directory plus memory cache | Re-downloadable, purgeable |
| Unsent chat messages | Database in Application Support (outbox table) | Must survive termination, needs ordering and status |
| Analytics queue | Database or append-only file in Application Support, excluded from backup | Durable until uploaded, meaningless on another device |
| Remote feature flags | Small JSON file in Application Support or UserDefaults if tiny, with defaults in code | Must be available at launch before the network |

The reasoning matters more than the table: sensitivity, size, lifetime and sharing decide the store. Mention that the database itself should use a protection class compatible with background sync.

## Problem solving

### Problem 1: An O(1) LRU cache

Implement a generic `LRUCache<Key, Value>` with a fixed capacity, where `value(for:)` and `insert(_:for:)` are O(1) and the least recently used entry is evicted when capacity is exceeded. Make it safe to use from multiple tasks.

#### Solution

```swift
import Foundation

final class LRUCache<Key: Hashable & Sendable, Value: Sendable>: @unchecked Sendable {
    private final class Node {
        let key: Key
        var value: Value
        weak var prev: Node?   // the map owns the nodes: strong links both ways would leak them
        weak var next: Node?
        init(key: Key, value: Value) { self.key = key; self.value = value }
    }

    private let capacity: Int
    private var map: [Key: Node] = [:]
    private var head: Node?   // most recently used
    private var tail: Node?   // least recently used
    private let lock = NSLock()

    init(capacity: Int) {
        precondition(capacity > 0)
        self.capacity = capacity
    }

    func value(for key: Key) -> Value? {
        lock.withLock {
            guard let node = map[key] else { return nil }
            moveToFront(node)
            return node.value
        }
    }

    func insert(_ value: Value, for key: Key) {
        lock.withLock {
            if let node = map[key] {
                node.value = value
                moveToFront(node)
                return
            }
            let node = Node(key: key, value: value)
            map[key] = node
            addToFront(node)
            if map.count > capacity, let lru = tail {
                remove(lru)
                map[lru.key] = nil
            }
        }
    }

    private func addToFront(_ node: Node) {
        node.next = head
        node.prev = nil
        head?.prev = node
        head = node
        if tail == nil { tail = node }
    }

    private func remove(_ node: Node) {
        node.prev?.next = node.next
        node.next?.prev = node.prev
        if head === node { head = node.next }
        if tail === node { tail = node.prev }
        node.prev = nil
        node.next = nil
    }

    private func moveToFront(_ node: Node) {
        guard head !== node else { return }
        remove(node)
        addToFront(node)
    }
}
```

A dictionary gives O(1) lookup of the node, and a doubly linked list gives O(1) reordering and eviction from the tail. Reads mutate the order, so even reads take the lock; that is why a reader-writer lock does not help an LRU. The lock is held only for pointer updates, so contention is low. An actor would work too, but every lookup would then need `await`, which is awkward on hot synchronous paths such as cell configuration.

### Problem 2: Trim a disk cache to a size limit

Write a function that keeps a cache directory under a byte limit by deleting the least recently used files first, using the modification date that the image pipeline updates on each hit. It must not block the main actor.

#### Solution

```swift
import Foundation

@concurrent
func trimCache(at directory: URL, toBytes limit: Int) async throws -> (deleted: Int, remainingBytes: Int) {
    let keys: Set<URLResourceKey> = [.contentModificationDateKey, .totalFileAllocatedSizeKey, .isRegularFileKey]
    let fm = FileManager.default
    let urls = try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys),
                                          options: [.skipsHiddenFiles])

    struct Entry { let url: URL; let date: Date; let size: Int }
    var entries: [Entry] = []
    var total = 0
    for url in urls {
        guard let values = try? url.resourceValues(forKeys: keys),   // the file may be gone already
              values.isRegularFile == true else { continue }
        let size = values.totalFileAllocatedSize ?? 0   // real disk usage, including block rounding
        total += size
        entries.append(Entry(url: url, date: values.contentModificationDate ?? .distantPast, size: size))
    }
    guard total > limit else { return (0, total) }

    // Oldest first; aim below the limit so we do not trim again on the next write.
    let target = Int(Double(limit) * 0.8)
    var deleted = 0
    for entry in entries.sorted(by: { $0.date < $1.date }) {
        if total <= target { break }
        try Task.checkCancellation()
        do {
            try fm.removeItem(at: entry.url)
            total -= entry.size
            deleted += 1
        } catch CocoaError.fileNoSuchFile {
            total -= entry.size                        // another trim or the OS removed it
        }
    }
    return (deleted, total)
}
```

Prefetching resource values in `contentsOfDirectory` avoids one `stat` per property later. Using allocated size rather than logical size reflects actual disk usage. Trimming to 80 percent of the limit (hysteresis) avoids thrashing when the cache hovers at the limit. Run it at launch after the first screen is shown, or from a `BGProcessingTask`, never during scrolling.

## Recap

- Match data to storage by sensitivity, size and access pattern, lifetime and sharing.
- UserDefaults is an in-memory-cached plist for small preferences; never secrets or large data. App group suites share it with extensions.
- Documents for user content, Application Support for app data, Caches for purgeable data, tmp for one operation; exclude large re-downloadable data from backup.
- The Keychain stores secrets with system-enforced accessibility; `AfterFirstUnlockThisDeviceOnly` for background-used tokens; items survive uninstall.
- Bind biometric protection to the item with `SecAccessControl`, not to an `LAContext` check in your code.
- Data Protection classes trade availability for protection; `.complete` breaks background access while locked.
- `NSCache` is thread-safe and evicts under pressure, with advisory limits; build an explicit LRU when you need guarantees.
- Image memory is decoded size: downsample with ImageIO and decode off the main thread.
- A two-tier image cache combines memory, disk with LRU trimming, request coalescing and per-cell cancellation.
