---
title: Storing Data on the Phone
summary: "What really stays on a phone after sign-out, which lock protects it in each situation, and how Keychain, Keystore, backups and database files behave when something goes wrong."
level: core
tags: [mobile-security, keychain, keystore, backups, encryption, storage]
checked: 2026-12-27
---

## Overview

A clinic app keeps the patient's messages on the phone for offline reading. When the user signs out, the app runs `DELETE FROM message`. A tester copies the app's folder from a test phone and looks:

```text
$ strings clinic.db-wal | grep HbA1c
iDr Lind: your HbA1c is 48, please book a visit
iDr Lind: your HbA1c is 48, please book a visit
$ sqlite3 clinic.db "SELECT count(*) FROM message"
0
```

The table is empty, and the blood result is still there, twice. SQLite writes changes to a second file first, the write-ahead log (`-wal`). The delete added a new page to that file. The page with the text stayed behind it. SQLite removes the log when the last connection closes, but a phone app is usually killed, not closed.

Nobody broke any encryption. The app had more copies of the data than the team knew about, and that's how most storage findings look: a cache, a log, a backup, a second file.

So you need to know two things: every place where data can stay, and in which situations the lock on that place is open.

Interviewers start with "where do you store a token?" and continue with "what if the phone is locked, stolen, restored from a backup, or rooted?" The API name is the easy part.

## How it works under the hood

### First ask what state the phone is in

Both systems encrypt the storage of every app. That only helps while the keys are not in memory.

| Situation | What can be read | What helps |
| --- | --- | --- |
| Restarted, never unlocked | Almost nothing of yours | The system, already on |
| Locked, but unlocked once today | Default files and items marked "after first unlock" | Stricter class for the worst data |
| Unlocked, in someone's hand | Everything your screens show | Re-check the user for risky steps |
| Backup or new phone | Files you didn't exclude | Backup rules, device-only keys |
| Rooted or jailbroken | Your files, memory, and the use of your keys | Keep less, short tokens, server checks |
| Another app, normal phone | Only what you share or export | The sandbox, already on |

The second row is the one people forget. A phone in a pocket is locked, but its owner unlocked it this morning. The keys for default files are still in memory, so that background work can run. A stolen phone is normally in this state.

Phones can go back to the first row by themselves. Since iOS 18.1, an iPhone restarts when it stays locked for a long time. On Android, Advanced Protection does it after 72 hours.

### The places where copies appear

Go through this list with your own app.

| Place | iOS | Android |
| --- | --- | --- |
| Preferences | `UserDefaults`, a readable plist | `SharedPreferences`, DataStore |
| Database | Main file, `-wal`, `-shm` | The same three files |
| Network cache | `URLSession` default cache, on disk | OkHttp cache if you set one, image loaders |
| Logs and crash reports | System log, SDK files waiting for upload | Logcat, bug reports, SDK files |
| Screen picture | Snapshot for the app switcher | Thumbnail in Recents |
| Clipboard | May sync to other Apple devices | Shown in a preview, read by the keyboard |
| Notifications | Text on the lock screen | Text on the lock screen |

A default `URLSession` can store responses on disk, so an account statement sent without `Cache-Control: no-store` may land in the app's caches folder. Fix the header on the server, and use an ephemeral configuration for sensitive calls.

For the screen, both platforms need a line of code. On Android, `FLAG_SECURE` blocks screenshots and the thumbnail. If you only care about the thumbnail, `setRecentsScreenshotEnabled(false)` (Android 13 and later) keeps screenshots working. iOS can't block screenshots, so you cover the screen when the scene stops being active, before the system takes its snapshot.

For the clipboard, mark a sensitive value: `localOnly` and `expirationDate` on iOS, `EXTRA_IS_SENSITIVE` on Android.

### One stores secrets, the other stores keys

The Keychain and the Android Keystore are often called "the same thing on two platforms". They aren't.

- The iOS **Keychain** is a small encrypted database outside your app. You give it a secret, and it gives the secret back when your rule is met.
- The Android **Keystore** holds only keys. You ask it to encrypt a value with a key you never see, and **you** store the encrypted value in a file.

```mermaid
flowchart TD
  A["App with a token"] -->|iOS| K["Keychain stores the token"]
  A -->|Android| S["Keystore encrypts the token"]
  K --> D["System database, not yours"]
  S --> F["Unreadable bytes in your file"]
```

That difference decides who owns the failures. On iOS the item outlives your app: after a delete and reinstall, the old token can still be there. On Android the key dies with the app, but a restored backup can bring back the file it encrypted. You then hold bytes that nobody can read.

The **Secure Enclave** (iOS) and the **TEE** or **StrongBox** (Android) are separate hardware for keys. The TEE is a protected area of the main processor. StrongBox is a separate chip: safer, slower, and Google itself says most apps don't need it.

> [!SENIOR]
> Say exactly what hardware keys promise: the key can't be **copied**. They don't promise that it can't be **used**. Someone with root on a running phone can act as your app and ask the Keystore to decrypt. Only a rule that the hardware checks itself, such as "after a fingerprint", stops that.

### Two choices for every secret

For each secret, decide when it may be used and whether it may move to a new phone.

| You want | iOS | Android |
| --- | --- | --- |
| Usable by background work while locked | `AfterFirstUnlockThisDeviceOnly` | A Keystore key without extra rules |
| Only while the phone is unlocked | `WhenUnlockedThisDeviceOnly` | `setUnlockedDeviceRequired(true)`, reliable from Android 15 |
| Only while unlocked, and only if a screen lock exists | `WhenPasscodeSetThisDeviceOnly` | A key that requires user authentication |
| Never on another phone | Any class ending in `ThisDeviceOnly` | Always true for the key. Exclude the file |

With the iOS default, `WhenUnlocked`, background work fails on a locked phone and the item can move to a new phone. So always write the class yourself.

Then choose per kind of data:

- **Access token:** memory only. It lives for minutes.
- **Refresh token:** Keychain, or a file encrypted with a Keystore key.
- **Password:** nowhere. You don't need it after sign-in.
- **Signing key of this device:** created inside the hardware, so there's nothing to store.
- **Cached customer data:** normal app files, excluded from backup, with an age limit, deleted at sign-out.
- **Very sensitive documents:** file protection `.complete` on iOS, so they close about ten seconds after the phone locks. On Android, encrypt them with a key that needs an unlocked phone.

### When the whole database needs its own lock

Cached news doesn't need extra encryption. Health records, messages or a wallet may, because of locked phones that were unlocked once, and because of backups.

The usual tool is SQLCipher, which encrypts each page of the database file, including the pages in the `-wal` file. The key matters more than the tool:

1. Create 32 random bytes once.
2. Keep them in the Keychain, or encrypted with a Keystore key.
3. Hand them to SQLCipher as a raw key, so it doesn't spend time turning a password into a key.

The worst idea at step 1 is a key made from the user's 4-digit app PIN. "But we use a slow hash" is the usual defence. Measured with argon2id, 19 MiB of memory and two passes, on one ordinary processor core:

```text
one try 20.2 ms
PIN 7431 found after 150 s
all 10,000 would take 202 s
```

Under four minutes for every possible PIN, and no counter stops the attacker, because the file is on their computer. A short PIN is only safe where hardware counts the attempts. So bind the key to the phone's own screen lock or biometrics.

### Backups and new phones

A backup is a copy of your app's folder that leaves the phone. Users also need it, so "turn it off" is a product decision.

**iOS** backs up `Documents` and `Library`, so `UserDefaults` too, but not `Library/Caches` or `tmp`. You exclude a file with the resource value `isExcludedFromBackup`.

**Android** Auto Backup copies preferences, files and databases by default, up to 25 MB per app. Two facts surprise people:

- With target 31 or later, `android:allowBackup="false"` stops cloud backup, but on phones of some manufacturers it doesn't stop a direct transfer to a new phone.
- The rules have one part per kind of transfer. If you write only the cloud part, the direct transfer copies everything. (Android 16 QPR2 added a third part, for a move to an iPhone. It names your iOS app.)

So write an allow-list. As soon as a part has one `include`, only the included files are copied, and a new secret file is safe without anyone thinking of it.

### What Flutter and React Native change

Both reach the same two systems through a plugin. The defaults of the plugin are your settings, until you change them.

| | Flutter | React Native |
| --- | --- | --- |
| Usual plugin | `flutter_secure_storage` 11 | `expo-secure-store`, `react-native-keychain` |
| iOS default | `unlocked`: fails while locked, can move | `WHEN_UNLOCKED`: the same |
| Android backup | You exclude its files | Expo's plugin excludes its data |
| Plain by default | `shared_preferences`, Hive, sqflite | AsyncStorage, MMKV without a key |

Two upgrade traps from 2026. `flutter_secure_storage` 11 no longer reads what version 9 wrote on Android: apps must ship version 10 first, because 10 moves the data. And since version 10 it deletes values that it can't decrypt, so a mistake looks like a sign-out and not like an error.

Native Android has the same task with `EncryptedSharedPreferences`, which is deprecated. Read it for as long as old installs exist, write to the new place, and count the users who still arrive with the old file.

## Code examples

### "Not found" and "not now" are different answers

One expensive storage bug fits in a line: any failed read counts as signed out. On a locked phone, a push message wakes the app, the read fails, and the app deletes a good session. Give the result four cases:

```swift
enum Stored {
    case token(String)
    case none              // really signed out
    case lockedNow         // keep the session, try again after unlock
    case broken(OSStatus)  // report it, then ask for a new sign-in
}

func classify(_ status: OSStatus, _ value: Any?) -> Stored {
    switch status {
    case errSecSuccess:
        guard let data = value as? Data,
              let text = String(data: data, encoding: .utf8)
        else { return .broken(status) }
        return .token(text)
    case errSecItemNotFound:
        return .none
    case errSecInteractionNotAllowed:   // -25308
        return .lockedNow
    default:
        return .broken(status)
    }
}
```

Android has the same four cases, but they arrive as exceptions:

```kotlin
class KeyMissing : Exception()   // open() throws it when getKey() gives null

sealed interface Stored {
    data class Token(val value: String) : Stored
    data object None : Stored
    data object TryLater : Stored
    data class Broken(val cause: Exception) : Stored
}

fun readToken(file: File, open: (ByteArray) -> ByteArray): Stored {
    if (!file.exists()) return Stored.None
    val sealed = try { file.readBytes() }
        catch (e: IOException) { return Stored.TryLater }
    return try {
        Stored.Token(open(sealed).decodeToString())
    } catch (e: AEADBadTagException) {
        Stored.Broken(e)       // other key or changed file: it will never open
    } catch (e: KeyPermanentlyInvalidatedException) {
        Stored.Broken(e)       // new fingerprint, or the screen lock was removed
    } catch (e: KeyMissing) {
        Stored.Broken(e)       // a backup brought the file, but never the key
    } catch (e: GeneralSecurityException) {
        Stored.TryLater        // for example: the phone is locked
    } catch (e: ProviderException) {
        Stored.TryLater        // the Keystore service failed: retry, then give up
    }
}
```

`open` is your decrypt function: a `Cipher` with the Keystore key, as shown in the Android Security topic. Limit the retries, or `TryLater` becomes a screen that never loads. If the key needs a fingerprint, catch `UserNotAuthenticatedException` before the general case and show the prompt.

### Backup rules as an allow-list

```xml
<!-- res/xml/data_extraction_rules.xml, set as android:dataExtractionRules -->
<data-extraction-rules>
    <cloud-backup disableIfNoEncryptionCapabilities="true">
        <include domain="sharedpref" path="display_settings.xml" />
        <include domain="file" path="drafts/" />
    </cloud-backup>
    <device-transfer>
        <include domain="sharedpref" path="display_settings.xml" />
        <include domain="file" path="drafts/" />
    </device-transfer>
</data-extraction-rules>
```

The flag on the cloud part stops that backup when it can't be encrypted, for example on a phone without a screen lock. Android 11 and older read a different file, set as `android:fullBackupContent`. Files that must never leave can also live in `noBackupFilesDir`, which no rule can include.

### Sign out by deleting files, not rows

Give each account its own database file. Then sign-out is: close it, delete it. On Android, `context.deleteDatabase(name)` also removes the `-wal` and `-shm` files. On iOS you remove the three files yourself:

```swift
func removeDatabase(at url: URL) throws {
    // Close every connection first.
    for suffix in ["", "-wal", "-shm"] {
        let file = URL(fileURLWithPath: url.path + suffix)
        if FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.removeItem(at: file)
        }
    }
}
```

If you must keep the file, run `PRAGMA wal_checkpoint(TRUNCATE)` after the delete, with `PRAGMA secure_delete = ON` for the main file. In the clinic example the log then had 0 bytes, and `strings` found nothing in either file.

### Search your own app for a marker

This test finds what a review misses. Create a test account in which every field contains a word that exists nowhere else, for example `CANARY7Q`. Use each screen, sign out, copy the app's folder from a debug build or the simulator, and search it with `grep -r -a`. The Testing a Mobile App topic has the commands and the CI version.

Each hit is a place you didn't clean. Zero hits is good but no proof: a compressed cache or a picture of the screen doesn't contain the word.

## Pitfalls and interview traps

> [!TRAP]
> "The phone is encrypted, so plain files are fine." The keys for default files stay in memory from the first unlock until the phone restarts. A stolen phone is locked but usually in that state. And a backup is a separate copy with its own protection.

> [!TRAP]
> "The key is in secure hardware, so a rooted phone can't read our data." The attacker can't copy the key, but on a running phone they can use it as your app. Hardware protects against copying to another device. A key that needs a fresh fingerprint for each use is a stronger promise.

> [!TRAP]
> "Every failed Keychain read means signed out." `errSecInteractionNotAllowed` means the phone is locked right now. Deleting the session at that moment signs out users who did nothing, mostly at night, and support can't reproduce it.

> [!TRAP]
> "The database is encrypted with the user's PIN." Four digits are 10,000 tries. Even with a slow hash that is minutes on one computer, because the attacker has the file and nobody counts. Use a random key that the system protects.

## Interview questions

### Q1. Where do you store a refresh token on iOS and on Android?

On iOS in the Keychain, with an accessibility class I choose: `AfterFirstUnlockThisDeviceOnly` if background work refreshes the session, otherwise `WhenUnlockedThisDeviceOnly`. Both keep it from moving to another phone.

On Android I create an AES key in the Keystore, encrypt the token with AES-GCM and store the result in an app file or DataStore. I exclude that file from backup, because the key never moves and the restored file would be unreadable.

The access token stays in memory. The password isn't stored at all. Storage is only half of the protection, so I also want refresh tokens that rotate and a server that can end a session. If someone does get the token, those two decide how long it's useful.

### Q2. What is the difference between the iOS Keychain and the Android Keystore?

The Keychain stores the secret itself, in an encrypted database that a system process manages. The Keystore stores only keys. My app asks it to encrypt something, and I store the encrypted bytes myself.

Two practical differences follow. First, lifetime: Keychain items normally survive when the app is deleted, so I clear them on the first launch after an install. Keystore keys are deleted with the app.

Second, failure: on Android my file and its key can be separated, for example by a backup restore. So I need a path for "the file is here and can't be decrypted". It must end at the sign-in screen, not in a crash at every start.

### Q3. Someone steals a locked phone. Can they read your app's data?

It depends on whether the phone was unlocked since it last started. Before the first unlock, app data is encrypted with keys that need the passcode, and practically nothing is readable.

After the first unlock, the keys for default files stay in memory so background work can run. The thief still faces the lock screen, but someone with a flaw in the phone's software could read those files. That's the state of most stolen phones.

For most apps I accept that. For health data or a wallet I use a stricter class: `.complete` protection on iOS, or a key that needs an unlocked phone on Android. The price is that background sync can't touch this data while the phone is locked, so I plan for it.

### Q4. When would you encrypt the local database, and where does the key come from?

When the database holds data that would hurt the user if the file leaked, such as health records, private messages or payment history, or when a rule requires it. For cached public content I don't, because it costs processor time and adds a new way to lose data.

The key is 32 random bytes, created once on the device. On iOS it's a Keychain item. On Android it's stored encrypted with a Keystore key. I never derive it from a short PIN and never put it in the code.

Then I plan for a lost key. If the data is also on the server, I delete the file and sync again. If it exists only on the phone, a lost key means lost data, so I need a backup plan first.

### Q5. What does a rooted or jailbroken phone change?

The walls between apps are gone. Someone with root can read my files, look into my process while it runs, and ask the Keystore to use my keys as if they were my app. They still can't copy a hardware key to another machine.

So I don't try to hide secrets from the owner of the phone. I keep less: short-lived tokens, a limited cache, nothing that opens other users' data. For the few risky actions I use a key that requires biometrics for each use, because hardware checks that.

Root detection gives the server a signal and nothing more, since the check runs on a device the attacker controls. The protection of other customers and of money must be on the server.

### Q6. What happens to your stored secrets when the user gets a new phone?

I decide it instead of leaving it to defaults. Tokens and device keys shouldn't move. On iOS that means a `ThisDeviceOnly` class. On Android the key can't move, so I exclude the encrypted file from cloud backup and from direct transfer. These are two separate parts of the rules file.

The user then signs in once on the new phone, ideally with a passkey. Settings and drafts can move, so I include those by name.

The bug I test for is a half-restored state: the app finds the flag "user is signed in" and an encrypted file, but no key. Without handling, it crashes or loops at launch. I install the app, restore a backup and check that it lands on the sign-in screen.

### Q7. What is wrong with this code?

```kotlin
val prefs = getSharedPreferences("session", MODE_PRIVATE)
prefs.edit().putString("refresh", token).apply()
Log.d("Auth", "saved session for $email, token=$token")
```

The token is stored as plain text. `MODE_PRIVATE` keeps other apps out, but not a backup, someone with root, or a tester with the app's folder. Preferences are part of Auto Backup by default, so the token may also be copied to the cloud and to a new phone.

The log line writes the token and the email to logcat, which ends up in bug reports. I'd delete it, and add a check that fails the build on logs with tokens.

The fix is to encrypt the value with a Keystore key and exclude the file from backup. And because the token has already been in logs and backups, I'd ask the backend to end the existing sessions. Moving the storage alone doesn't take back the copies.

### Q8. How do you make sure sign-out really removes the user's data?

I give each account its own folder and database file, so sign-out can delete files instead of rows. Deleting rows can leave the text in SQLite's write-ahead log. Then I go through the other places: HTTP cache, image cache, WebView cookies and storage, shown notifications, widgets, scheduled jobs, and the queues of analytics and crash SDKs.

On the server side I revoke the refresh token and remove the push token, or the next notification shows one person's message to another.

I prove it with a marker. A UI test signs in with an account whose fields contain a unique word, uses each screen, signs out and searches the app's folder. If the word is there, the build fails.

### Q9. Users report random sign-outs, mostly in the morning. How do you investigate?

I suspect secure storage first, because time of day is a hint: a background task ran at night on a locked phone. I look at what the code does with a failed read. If it treats each failure as signed out, a locked phone deletes a good session.

To confirm it, I log the status code and whether the phone was locked, never the value. On iOS `-25308` means locked, `-25300` means not found. On Android I separate a failed decryption from a Keystore service that didn't answer.

The fix is a class that can be read after first unlock, plus a result type that knows "not now". I also check the server's side, since two parallel refreshes with a rotating token give the same symptom. Then I add a metric for sign-outs that the user didn't start.

### Q10. A product owner wants the app to "remember the password". What do you say?

I say that the user's goal is not to type it again, and we can give them that without keeping the password. A stored password opens the account from any device and often opens other sites too, because people reuse passwords. A refresh token opens one session, and we can revoke it.

So I offer a long session with a refresh token, a quick unlock with biometrics that releases that token, and passkeys or the system's password manager for a new sign-in.

If the reason is an old backend without tokens, that's the real problem. I'd put a small service in front of it that issues sessions.

### Q11. As a lead, how do you keep eight teams from storing secrets badly?

I make the safe way the short way. One small storage module has three functions: save, read and wipe for the current account. It sets the accessibility class, the Keystore rules and the backup exclusions. Teams don't call the platform APIs directly, and a lint rule catches it when they do.

Next, one shared sign-out that each feature registers with, so a new cache can't be forgotten quietly. The marker test in CI covers what the design misses, including third-party SDKs.

Last, a metric: failed reads by reason and app version. It shows a broken upgrade within hours of a staged rollout.

## Problem solving

### Problem 1: Review the storage design of a home-care app

Nurses visit patients and need records offline. The design says: "Records are in SQLite, encrypted with SQLCipher. The key is argon2id of the nurse's 4-digit app PIN with a random salt, which we keep in `UserDefaults` or `SharedPreferences`. Five wrong PINs lock the app for a minute. Phones are shared between shifts." Find the problems and propose a better design.

#### Solution

1. **The key is guessable.** Whoever copies the folder has the file and the salt. They try 10,000 PINs on their own computer. The five-try limit exists only in the app's code, so it doesn't apply there.
2. **One database for several nurses.** The next shift can read the last one's patients, or one PIN is shared by all.
3. **Backup isn't mentioned.** The database may be copied to a personal cloud account.
4. **Records have no end date.** A lost phone holds everything it ever synced.

A better design:

- A random 32-byte key per nurse, in the Keychain (`WhenPasscodeSetThisDeviceOnly`) or encrypted with a Keystore key that requires the user to authenticate. Hardware now counts the attempts.
- Require a phone screen lock. If none is set, no offline records.
- One database file per nurse. At the end of the shift: upload unsent notes, check that the server has them, then delete the file and the key.
- Sync only today's and tomorrow's visits. That reduces the damage of a lost phone more than any cipher.
- Exclude the files from backup and transfer.
- The server can end the session of a lost phone. Be honest that an offline phone won't hear about it, so a local time limit also closes the records, for example after 12 hours without contact.

### Problem 2: An update signs out every Android user

A Flutter app updates `flutter_secure_storage` from 9.2 to 11.2 to clear old dependencies. Tests are green. At 10% rollout, sign-ins triple and almost all come from Android. iOS looks normal. What happened, what do you do now, and how do you prevent it?

#### Solution

**What happened.** Version 9 could store values through Jetpack's `EncryptedSharedPreferences` or with older ciphers. Version 11 removed that code, so it can't read them. With `resetOnError` on, which is the default since version 10, unreadable values are deleted, and the app sees `null`: signed out. iOS uses the Keychain and wasn't touched. Tests were green because they start with a fresh install.

**Now.** Stop the rollout. Users who updated have lost the stored value, and going back doesn't restore it. They only need to sign in, unless the app kept something there that exists nowhere else, such as a database key. Check that first, because then the local data is lost too.

**The fix.** Ship version 10, which reads the old format and moves the data. Ship 11 later, when nearly all active users have opened a version with 10. Someone who skips it will sign in again, which is acceptable if you know the number.

**Prevention.** Add an upgrade test: install the old store version, sign in, install the new build over it, and expect the signed-in screen. And watch one metric during rollouts: the share of first launches after an update that still have a session.

## Recap

- Ask what state the phone is in. Default files are readable from the first unlock until the next restart.
- The Keychain stores secrets. The Keystore stores keys, and you own the encrypted file.
- Hardware keys can't be copied, but someone with root can still use them, unless each use needs the user.
- Set the class yourself: when may it be read, and may it move to a new phone?
- "Locked right now" isn't "signed out". Give the read result separate cases.
- Database keys are random and protected by the system, never made from a short PIN.
- Write backup rules as an allow-list, for cloud backup and for direct transfer.
- Deleted rows can stay in the write-ahead log. One file per account makes sign-out simple.
- Search the app's folder for a marker word after sign-out, in CI.
- Test the upgrade path, not only a fresh install, when a storage library changes.
