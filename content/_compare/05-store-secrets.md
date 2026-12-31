---
title: Store secrets on the device
question: Where do you store an access token, and why there?
summary: "Keychain, Keystore and the plugins on top of them: who holds the key, when it can be used, and what happens after a reinstall or a restore."
from:
  ios:
    - networking-data/storage-options-caching-and-keychain: "How does the Keychain work, and why is it the right place for tokens?"
    - networking-data/storage-options-caching-and-keychain: "Do Keychain items survive app deletion? What are the consequences?"
  android:
    - delivery-and-security/android-security: "Where would you store an OAuth refresh token on Android in 2026, and why?"
    - system-design/design-payments-wallet-app: "How do you store tokens now that `EncryptedSharedPreferences` is deprecated?"
  flutter:
    - delivery-cicd/security: "Where do you store tokens and other secrets on the device?"
    - data-networking/local-storage-and-caching: "How does flutter_secure_storage protect data on each platform?"
  react-native:
    - delivery-security/security: "Where would you store an OAuth refresh token in React Native, and why?"
    - networking-data/storage-asyncstorage-mmkv-and-secure-storage: "What happens to the user's data when they uninstall and reinstall the app?"
checked: 2026-12-24
---

The access token stays in memory, because it lives for minutes and I can get a new one. The refresh token is the real secret, so it goes on disk encrypted, with a key that the system protects and my code never sees. Then I answer three questions: can it be read while the phone is locked, what happens on reinstall, and does it move to a new phone?

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| Where the refresh token goes | Keychain item | App file, encrypted with a Keystore-protected key | `flutter_secure_storage` | `expo-secure-store` or `react-native-keychain` |
| What the system keeps | The secret itself | Only the key. You store the encrypted value | Secret on iOS, only the key on Android | Secret on iOS, only the key on Android |
| Reading while locked | Decided by the accessibility class | Allowed, unless the key requires an unlocked device or user | Default fails on iOS. Set `first_unlock_this_device` | Default fails on iOS. Set `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` |
| After a reinstall | The item can still be there | Key deleted. Backup may restore the unreadable file | Old token on iOS, unreadable file on Android | Old token on iOS. On Android, nothing with Expo's defaults |
| On a new phone | `ThisDeviceOnly` items don't move | The key never moves, so exclude the file | Exclude its Android preferences from backup yourself | Expo excludes its data from Android backup by default |
| When you get it wrong | Refresh fails while locked, or an old session returns | Decryption fails after a restore, sometimes in a crash loop | Users are signed out at random | With AsyncStorage, the token sits in an unencrypted file |

## iOS

The Keychain is an encrypted database outside my app's container, run by a system process. I choose when an item can be read. A refresh token is `AfterFirstUnlockThisDeviceOnly`: background work can read it while the phone is locked, and it doesn't move to another device through a backup. The default, `WhenUnlocked`, fails while the phone is locked and can move to a new phone.

```swift
func saveRefreshToken(_ token: String) throws {
    let item: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.example.app.auth",
        kSecAttrAccount as String: "refresh_token",
    ]
    let value: [String: Any] = [
        kSecValueData as String: Data(token.utf8),
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var status = SecItemUpdate(item as CFDictionary, value as CFDictionary)
    if status == errSecItemNotFound {
        status = SecItemAdd(item.merging(value) { $1 } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw KeychainError.status(status) }
}
```

The trap is to say that deleting the app deletes the token. Keychain items normally survive. So on the first launch after an install I clear them, using a flag in `UserDefaults`, which is deleted with the app.

## Android

The Keystore holds keys, not data. The key is created there and never enters my process. I store the encrypted value myself, for example in DataStore, with Tink doing the encryption. `datastore-tink` does the same for a typed DataStore.

```kotlin
class TokenStore(context: Context, private val store: DataStore<Preferences>) {
    private val key = byteArrayPreferencesKey("refresh_token")
    private val aead by lazy {                 // AeadConfig.register() ran at startup
        AndroidKeysetManager.Builder()
            .withSharedPref(context, "keyset", "keyset_prefs")
            .withKeyTemplate(KeyTemplate.createFrom(AES256_GCM))
            .withMasterKeyUri("android-keystore://token_key")
            .build().keysetHandle
            .getPrimitive(RegistryConfiguration.get(), Aead::class.java)
    }

    suspend fun save(token: String) = withContext(Dispatchers.IO) {
        val secret = aead.encrypt(token.encodeToByteArray(), null)
        store.edit { it[key] = secret }
    }
}
```

The trap is to answer `EncryptedSharedPreferences`. Every API in that library is deprecated since 1.1.0, in favour of platform APIs and direct use of the Keystore. The second mistake is backup. Auto Backup can restore the file on any install, but the key is gone. I exclude the DataStore file and the keyset file, and treat a failed decryption as signed out.

## Flutter

`flutter_secure_storage` uses the Keychain on iOS. On Android it encrypts values with AES-GCM, protects that key with a Keystore key, and writes the result to shared preferences. Since version 10 it no longer builds on Jetpack Security, and version 11 removed that option.

```dart
class TokenStore {
  static const _storage = FlutterSecureStorage(
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.first_unlock_this_device,
    ),
  );

  Future<void> save(String token) =>
      _storage.write(key: 'refresh_token', value: token);
}
```

The trap is to trust the defaults. On iOS the default is `unlocked`: a background refresh on a locked phone can't read the token, and the item can move to a new phone. On Android the plugin's files are included in backup until I exclude them. By default the plugin also deletes data it can't decrypt, so I treat both `null` and a read error as signed out. The reinstall check for iOS is still mine to write.

## React Native

I use `expo-secure-store`, or `react-native-keychain` when I need finer control over biometrics. Both use the Keychain on iOS and a Keystore key on Android.

```typescript
import * as SecureStore from 'expo-secure-store';

const options: SecureStore.SecureStoreOptions = {
  keychainService: 'com.example.app.auth',   // pass it again when reading
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export function saveRefreshToken(token: string): Promise<void> {
  return SecureStore.setItemAsync('refresh_token', token, options);
}
```

The default class is `WHEN_UNLOCKED`. That is fine if only the open app refreshes the session. With a background task, it fails on a locked phone. The trap is AsyncStorage, often through a state library that saves the whole auth store. It adds no encryption, so anyone who can read the app's files or a backup has the token. After an iOS reinstall I also delete old Keychain items before I read the session.

## Changing platform

- **From iOS to Android:** no system store takes your secret. You keep the encrypted value, and you own its file, its backup rules and the failure when the key is gone.
- **From Android to iOS:** uninstalling doesn't clean up. Test delete, reinstall and launch, or a new user may meet the old user's session.
- **From native to Flutter or React Native:** one call hides two systems. Read the plugin's options for each platform, because reinstall, backup and the locked phone still behave differently.
- **From Flutter to React Native:** Expo configures the Android backup exclusion for you. If you add your own backup rules, that becomes your job again.

## What a lead adds

Storage only protects a token at rest. On a compromised phone, an attacker can use the app's own access, so I ask the backend for short access tokens, refresh tokens that rotate on every use, and a way to revoke a session. For a banking app I add device binding, so a copied token is useless elsewhere. I also count failed secure reads in production, because they show up to users as random sign-outs.
