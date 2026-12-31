---
title: iOS Security
summary: The iOS security model, Keychain and CryptoKit, Secure Enclave keys, App Transport Security, certificate and public-key pinning, Data Protection, jailbreak detection, App Attest, logging hygiene, screen privacy, passkeys and privacy manifests.
level: senior
tags: [ios, security, keychain, cryptokit, secure-enclave, ats, pinning, data-protection, app-attest, masvs, privacy-manifest]
checked: 2026-12-23
---

## Overview

iOS gives you a strong platform: every app is sandboxed, every binary is signed, user data is encrypted with keys tied to the passcode, and hardware holds keys that software cannot read. Most iOS security failures therefore come from the app, not the platform: a token in `UserDefaults`, a `NSAllowsArbitraryLoads` left in from a debugging session, a password in a log line, a business rule enforced only on the client, or a pinning rollout that took the app offline.

Interviewers want to see that you start from a **threat model** (who attacks, what they want, what they control), know what the platform already guarantees, and add controls where they pay off. They also expect concrete iOS knowledge: Keychain accessibility classes, Data Protection classes, `SecAccessControl` with biometrics, pinning with `NSPinnedDomains` or a `URLSessionDelegate`, App Attest, and what a privacy manifest declares.

## How it works under the hood

### The platform security model

```mermaid
flowchart TD
  A["Secure boot chain: Boot ROM to iBoot to kernel"] --> B["Kernel enforces code signing on every page"]
  B --> C["App sandbox: own container, entitlements gate capabilities"]
  C --> D["Data Protection: per-file keys wrapped by class keys"]
  D --> E["Class keys derived from passcode and hardware UID"]
  E --> F["Secure Enclave: key management, biometrics, never exports private keys"]
```

| Layer | What it guarantees | What it does not |
| --- | --- | --- |
| Code signing | Only Apple-approved, unmodified code runs on a stock device | Nothing on a jailbroken device, where signing checks are patched |
| Sandbox | Your container is private; other apps cannot read it; capabilities need entitlements | Protection from your own app leaking data (logs, pasteboard, shared containers) |
| Data Protection | Files and Keychain items are encrypted with keys unavailable while the device is locked, depending on class | Protection while the device is unlocked and your app reads the data |
| Secure Enclave | Keys generated inside it cannot be extracted, even by the kernel; biometric matching happens inside it | Correct use: if your app keeps a decrypted secret in memory or a plist, the enclave cannot help |

The attacker list for a typical app: someone with a stolen or borrowed device, an attacker on the same network, malware or a curious user on a jailbroken device with Frida, and a scripted client abusing your API. The platform handles the first two well when you use it correctly. The last two are mostly your **server's** problem: the client cannot be trusted, so prices, entitlements and limits are enforced server-side.

### The Keychain

The Keychain is an encrypted database managed by `securityd`. Items are rows with a class (`kSecClassGenericPassword`, `kSecClassInternetPassword`, `kSecClassKey`, `kSecClassCertificate`, `kSecClassIdentity`), attributes (service, account, access group) and encrypted data. Each item has an **accessibility** value that ties its key to a Data Protection class:

| Accessibility | Readable when | Migrates to new device in encrypted backup | Typical use |
| --- | --- | --- | --- |
| `kSecAttrAccessibleWhenUnlocked` (default) | Device unlocked | Yes | Foreground-only secrets |
| `kSecAttrAccessibleAfterFirstUnlock` | After the first unlock since boot | Yes | Tokens needed by background refresh, push handling |
| `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` | Device unlocked | No | Device-bound secrets |
| `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` | After first unlock | No | Background tokens that must not move devices |
| `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly` | Unlocked, and only while a passcode is set | No | Highest sensitivity; deleted if the passcode is removed |

Add **access control** with `SecAccessControlCreateWithFlags`: `.userPresence` (biometrics or passcode), `.biometryCurrentSet` (invalidated if Face ID or Touch ID enrolment changes), `.devicePasscode`, and `.privateKeyUsage` for Secure Enclave keys. The check happens in the Secure Enclave and `securityd`, not in your code, so hooking your app's `if` statement does not release the secret.

Keychain items are shared only through **keychain access groups** (`keychain-access-groups` entitlement, prefixed with the Team ID) and App Groups. In practice items survive app deletion, which is why many apps clear their items on the first launch after a fresh install.

### Never in plists or UserDefaults

`UserDefaults` is a plist in your container's `Library/Preferences`. It is protected by the default Data Protection class only, included in backups, readable on a jailbroken device, and often swept into diagnostics. `Info.plist`, asset catalogs, xcconfig values and Swift string literals are in the app bundle, which anyone can download and unzip. Nothing secret belongs in any of them.

### CryptoKit and the Secure Enclave

**CryptoKit** (iOS 13+) gives safe, Swift-native primitives: `SHA256`, `HMAC`, `AES.GCM`, `ChaChaPoly`, `P256`/`Curve25519` signing and key agreement, and `HKDF`. Its API makes the common mistakes hard: authenticated encryption by default, random nonces, no raw ECB mode.

`SecureEnclave.P256.Signing.PrivateKey` and `SecureEnclave.P256.KeyAgreement.PrivateKey` create keys **inside** the Secure Enclave. The app only gets an opaque `dataRepresentation`, an encrypted blob only that device's enclave can use, which you store in the Keychain. Since iOS 26 the same namespace also has post-quantum keys: `MLDSA65` and `MLDSA87` for signing, `MLKEM768` and `MLKEM1024` for key exchange. Signing requests go into the enclave, optionally gated by biometrics through the key's access control. This is how you build device binding: the server stores the public key and later verifies signatures, so a copied refresh token alone is not enough.

### App Transport Security

ATS makes `URLSession` and other Foundation networking refuse plain HTTP and weak TLS. By default a connection needs HTTPS with TLS 1.2 or later, forward-secret cipher suites, and a certificate signed with SHA-256 and an RSA key of 2048 bits or more or an ECC key of 256 bits or more.

Exceptions in `Info.plist` under `NSAppTransportSecurity`:

| Key | Effect | Review risk |
| --- | --- | --- |
| `NSAllowsArbitraryLoads` | Disables ATS for all domains | Requires a justification in App Review |
| `NSExceptionDomains` with `NSExceptionAllowsInsecureHTTPLoads` | HTTP for one domain | Acceptable for a legacy media host you do not control |
| `NSExceptionMinimumTLSVersion` | Lower TLS minimum for one domain | Temporary only |
| `NSAllowsLocalNetworking` | Plain connections to local hosts and `.local` names | Fine for device pairing |
| `NSAllowsArbitraryLoadsInWebContent` | Relaxes ATS for `WKWebView` content only | For browsers and general web content |
| `NSPinnedDomains` | Declarative certificate pinning (iOS 14+) | None; a hardening option |

ATS applies to Apple's networking stack. Low-level sockets, `Network.framework` raw TLS options and third-party TLS stacks need their own configuration.

### Certificate and public-key pinning

Normal TLS trusts any certificate that chains to one of the roots in the device's trust store. A user (or an attacker who convinces them) can install an extra root profile and intercept traffic. **Pinning** narrows trust for your domains to specific keys.

| Option | What you pin | Rotation impact |
| --- | --- | --- |
| Leaf certificate | The exact server certificate | Breaks on every renewal; avoid |
| Leaf public key (SPKI hash) | The server's key | Survives renewal if the key is reused; breaks if ops generate a new key |
| Intermediate or CA public key | Your CA's issuing key | Survives leaf rotation; breaks if you change CA, or if the CA changes its key, as many do now; avoid |
| Several pins including a backup | Your current key plus your pre-generated backup key | Safe rotation path |

Two implementations:

1. **`NSPinnedDomains`** in `Info.plist` (iOS 14+): ATS enforces pins on SPKI SHA-256 hashes (`NSPinnedCAIdentities` or `NSPinnedLeafIdentities`). No code, and it covers every `URLSession` request to that domain, but changing pins needs an app update. Test `WKWebView` separately: it has had bugs where these pins were ignored.
2. **`URLSessionDelegate`**: handle the server trust challenge, run normal evaluation, then compare the chain's keys against pins. More code, but failures can be reported, and pins can expire or be switched off by a signed remote config.

Pinning protects users from interception. It does not stop someone from reverse engineering your API on their own jailbroken device, because they can disable pinning there.

**By default, don't pin.** Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. If a rule or a contract demands it, pin public keys you control plus at least one backup, with an expiry, and a plan to turn it off. `NSPinnedDomains` has no expiry date, so an expiry and an off switch need the delegate.

### Data Protection classes for files

| Class | File key available | Notes |
| --- | --- | --- |
| `.complete` (`NSFileProtectionComplete`) | Only while unlocked; key discarded about 10 seconds after lock | Background code cannot read these files while locked |
| `.completeUnlessOpen` | New files can be created while locked; open files stay readable | Background downloads that write while locked |
| `.completeUntilFirstUserAuthentication` | After first unlock since boot | **Default** for app files |
| `.none` | Always | Only for data that is truly not sensitive |

Set a default for the whole app with the `com.apple.developer.default-data-protection` entitlement, or per file with `Data.WritingOptions.completeFileProtection` and `FileManager` attributes. Code that runs in the background (push handling, background tasks, location updates) must expect `.complete` files to be unreadable; check `UIApplication.shared.isProtectedDataAvailable` and observe `protectedDataWillBecomeUnavailableNotification`.

### Jailbreak detection and its limits

Typical signals: files and paths that exist only on jailbroken systems, the ability to write outside the sandbox, unexpected dynamic libraries loaded in the process (hooking frameworks), suspicious environment variables, and a debugger attached. All of these run inside the attacker's process on the attacker's device, so a hooking tool can make every check return "clean", and modern rootless jailbreaks move files to new paths. Treat detection as a **risk signal** sent to the server (step-up authentication, extra review for payouts), not as a gate that closes the app.

### App Attest and DeviceCheck

**App Attest** (`DCAppAttestService`, iOS 14+) proves to your server that requests come from a genuine instance of your app on a genuine Apple device:

```mermaid
sequenceDiagram
  participant App as "App"
  participant SE as "Secure Enclave"
  participant Apple as "Apple attestation service"
  participant Server as "Your server"
  App->>SE: "generateKey creates a key pair"
  App->>Server: "Request one-time challenge"
  Server-->>App: "Challenge"
  App->>Apple: "attestKey with hash of challenge"
  Apple-->>App: "Attestation object signed by Apple"
  App->>Server: "keyId plus attestation"
  Server->>Server: "Verify Apple chain, app ID, counter, store public key"
  App->>SE: "generateAssertion over hash of request"
  App->>Server: "Request plus assertion"
  Server->>Server: "Verify signature and increasing counter"
```

Use it on high-value endpoints (sign-up, login, promo redemption, payouts), roll it out gradually because attestation calls are rate-limited, handle unsupported devices and simulators, and treat failures as risk signals. It also works on macOS 27.

From iOS 27 the authenticator data also carries the bundle version and a **launch validation category**, so the server can spot an App Store app that claims to be a TestFlight build. Your server can also send the stored receipt to Apple and get a **fraud metric**: roughly how many keys that device attested in the last 30 days. It finds one phone attesting for many fake accounts. Apple advises not to block on it alone.

**DeviceCheck** (`DCDevice`) is older and simpler: the app gets a token, and your server can read and set **two bits per device** with Apple that survive reinstalls, for example "this device already claimed the free trial".

### Obfuscation reality

A Swift binary keeps type names for runtime metadata, Objective-C selectors and class names are fully visible, and string literals are readable with `strings`. Obfuscators rename symbols and encrypt strings, which slows down casual reverse engineering and breaks naive hooking scripts, but a determined attacker with a debugger reads decrypted strings at runtime. Use obfuscation for defence in depth if the threat model justifies it, and never as the reason a secret is "safe" in the binary.

### OWASP MASVS mapping

| MASVS category | iOS controls |
| --- | --- |
| MASVS-STORAGE | Keychain with correct accessibility, Data Protection classes, nothing in `UserDefaults` or logs, exclude caches from backup where needed |
| MASVS-CRYPTO | CryptoKit, Secure Enclave keys, no home-made crypto, no hard-coded keys |
| MASVS-AUTH | OAuth with PKCE in `ASWebAuthenticationSession`, passkeys, biometrics bound to Keychain items, server-side authorisation |
| MASVS-NETWORK | ATS without broad exceptions, optional pinning with backups |
| MASVS-PLATFORM | Universal Links over custom schemes, validated deep links, `WKWebView` hardening, pasteboard and screenshot hygiene |
| MASVS-CODE | Dependency review, current SDKs, input validation, no debug code in release |
| MASVS-RESILIENCE | App Attest, jailbreak and debugger signals, obfuscation where justified |
| MASVS-PRIVACY | Privacy manifests, data minimisation, App Tracking Transparency, accurate privacy labels |

### Logging hygiene with os.Logger

The unified logging system persists logs on the device, and they can be collected in sysdiagnoses. `os.Logger` redacts **dynamic strings and objects by default** in persisted logs (they show as `<private>` unless a debugger is attached), while integers and booleans are public by default. You opt in with `privacy: .public` or hash with `.private(mask: .hash)`, which keeps values correlatable without revealing them. `print` and `NSLog` have no such protection.

### Screenshots and the app switcher

When the app moves to the background, iOS takes a snapshot of the window for the app switcher, stored on disk. iOS has no public API to block screenshots. What you can do: cover sensitive content when the scene resigns active (before the snapshot), detect screen recording and mirroring and hide content, react to `userDidTakeScreenshotNotification` (after the fact), and use `.privacySensitive()` in SwiftUI so the system redacts content in widgets and other privacy contexts.

### Sign in with Apple and passkeys

**Sign in with Apple** (`ASAuthorizationAppleIDProvider`) gives a stable user identifier, an identity token (a JWT your server verifies against Apple's keys) and optionally a relay email. Check credential state at launch with `getCredentialState(forUserID:)` and handle revocation. When users delete their account, your server should revoke their Apple tokens.

**Passkeys** (iOS 16+) replace passwords with a key pair stored in iCloud Keychain and synced across the user's devices. Your app uses `ASAuthorizationPlatformPublicKeyCredentialProvider` with your domain as the relying party, linked through the `webcredentials:` associated domain. They are phishing-resistant because the browser or OS binds the credential to your domain, and the server stores only a public key.

### Privacy manifests

`PrivacyInfo.xcprivacy` is a property list included in your app and in every SDK. Since May 2024 the App Store rejects submissions that use a required-reason API without declaring it here, or that add a listed third-party SDK without its manifest. It declares:

- `NSPrivacyTracking` and `NSPrivacyTrackingDomains`: whether you track, and which domains are tracking domains (blocked until the user allows tracking).
- `NSPrivacyCollectedDataTypes`: what you collect, whether it is linked to the user, used for tracking, and why.
- `NSPrivacyAccessedAPITypes`: use of **required reason APIs** such as `UserDefaults`, file timestamps, system boot time, disk space and active keyboards, each with an approved reason code.

Xcode aggregates manifests from your app and SDKs into a privacy report you can export from the Organizer, which helps keep the App Store privacy label accurate. Commonly used third-party SDKs must also ship signatures, so Xcode can verify the binary came from its author.

## Code examples

### A small Keychain wrapper with biometric access control

```swift
import Foundation
import LocalAuthentication
import Security

enum KeychainError: Error, Equatable {
    case unexpectedStatus(OSStatus)
    case itemNotFound
    case accessControlCreationFailed
}

struct Keychain: Sendable {
    let service: String
    var accessGroup: String? = nil

    /// Stores data readable only on this device, only after first unlock (works in background).
    func save(_ data: Data, account: String) throws {
        var query = baseQuery(account: account)
        SecItemDelete(query as CFDictionary) // replace any existing item

        query[kSecValueData] = data
        query[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError.unexpectedStatus(status) }
    }

    /// Stores data that the OS releases only after Face ID or Touch ID with the current enrolment.
    func saveBiometricProtected(_ data: Data, account: String) throws {
        guard let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
            .biometryCurrentSet,
            nil
        ) else { throw KeychainError.accessControlCreationFailed }

        var query = baseQuery(account: account)
        SecItemDelete(query as CFDictionary)
        query[kSecValueData] = data
        query[kSecAttrAccessControl] = access
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError.unexpectedStatus(status) }
    }

    /// Reading a biometric item shows the system prompt; the check happens outside your process.
    func read(account: String, reason: String? = nil) throws -> Data {
        var query = baseQuery(account: account)
        query[kSecReturnData] = true
        query[kSecMatchLimit] = kSecMatchLimitOne
        if let reason {
            let context = LAContext()
            context.localizedReason = reason
            query[kSecUseAuthenticationContext] = context
        }
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data else { throw KeychainError.unexpectedStatus(status) }
            return data
        case errSecItemNotFound:
            throw KeychainError.itemNotFound
        default:
            throw KeychainError.unexpectedStatus(status) // errSecUserCanceled, errSecAuthFailed
        }
    }

    private func baseQuery(account: String) -> [CFString: Any] {
        var query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: account,
            kSecUseDataProtectionKeychain: true, // modern keychain semantics on macOS too
        ]
        if let accessGroup { query[kSecAttrAccessGroup] = accessGroup }
        return query
    }
}
```

`SecItemCopyMatching` with a biometric item blocks its thread while the prompt is up, so call it on a dispatch queue: not on the main thread, and not directly in an `async` function or actor, where it would hold a thread of the cooperative pool.

### A Secure Enclave signing key for device binding

```swift
import CryptoKit
import Foundation
import Security

struct DeviceKey {
    /// Creates a P-256 key inside the Secure Enclave. Only the encrypted blob leaves it.
    static func create() throws -> (blob: Data, publicKey: Data) {
        guard SecureEnclave.isAvailable else { throw CocoaError(.featureUnsupported) }
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            [.privateKeyUsage],
            &error
        ) else { throw error!.takeRetainedValue() as Error }

        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        // Store `blob` in the Keychain; send `publicKey` to the server at registration.
        return (key.dataRepresentation, key.publicKey.derRepresentation)
    }

    /// Signs a server challenge. Works only on the device whose enclave created the blob.
    static func sign(challenge: Data, blob: Data) throws -> Data {
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)
        return try key.signature(for: challenge).derRepresentation
    }
}
```

### Declarative pinning with NSPinnedDomains

```xml
<key>NSAppTransportSecurity</key>
<dict>
    <key>NSPinnedDomains</key>
    <dict>
        <key>api.example.com</key>
        <dict>
            <key>NSIncludesSubdomains</key>
            <true/>
            <key>NSPinnedLeafIdentities</key>
            <array>
                <!-- Our server's key pair; certificate renewals reuse it -->
                <dict>
                    <key>SPKI-SHA256-BASE64</key>
                    <string>r/mIkG3eEpVdm+u/ko/cwxzOMo1bk4TyHIlByibiA5E=</string>
                </dict>
                <!-- Our offline backup key: the server can switch without an app update -->
                <dict>
                    <key>SPKI-SHA256-BASE64</key>
                    <string>YLh1dUR9y6Kja30RrAn7JKnbQG/uEtLMkBgFF2Fuihg=</string>
                </dict>
            </array>
        </dict>
    </dict>
</dict>
```

The pin values here are placeholders. Compute the first from your server's certificate with `openssl x509 -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`. For the backup, which has no certificate yet, start with `openssl pkey -in backup.key -pubout -outform der` and the same last two steps.

### Public-key pinning in a URLSessionDelegate

```swift
import CryptoKit
import Foundation
import Security

final class PinningDelegate: NSObject, URLSessionDelegate, Sendable {
    private let pinnedHosts: Set<String>
    private let pins: Set<String> // base64 SHA-256 of SubjectPublicKeyInfo
    private let pinsExpire: Date  // from then on, only the system's normal checks

    init(pinnedHosts: Set<String>, pins: Set<String>, pinsExpire: Date) {
        self.pinnedHosts = pinnedHosts
        self.pins = pins
        self.pinsExpire = pinsExpire
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge
    ) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              pinnedHosts.contains(space.host),
              Date.now < pinsExpire,
              let trust = space.serverTrust
        else { return (.performDefaultHandling, nil) }

        // 1. Normal evaluation first: hostname, expiry, chain to a trusted root.
        guard SecTrustEvaluateWithError(trust, nil),
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate]
        else { return (.cancelAuthenticationChallenge, nil) }

        // 2. Then require at least one key in the chain to match a pin.
        let matched = chain.contains { certificate in
            guard let key = SecCertificateCopyKey(certificate),
                  let hash = Self.spkiHash(of: key) else { return false }
            return pins.contains(hash)
        }
        return matched
            ? (.useCredential, URLCredential(trust: trust))
            : (.cancelAuthenticationChallenge, nil) // report this to telemetry
    }

    /// SecKeyCopyExternalRepresentation returns the raw key, so prepend the ASN.1 SPKI header.
    static func spkiHash(of key: SecKey) -> String? {
        guard let attributes = SecKeyCopyAttributes(key) as? [CFString: Any],
              let type = attributes[kSecAttrKeyType] as? String,
              let bits = attributes[kSecAttrKeySizeInBits] as? Int,
              let raw = SecKeyCopyExternalRepresentation(key, nil) as Data?
        else { return nil }

        let header: [UInt8]
        switch (type, bits) {
        case (kSecAttrKeyTypeRSA as String, 2048):
            header = [0x30, 0x82, 0x01, 0x22, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86,
                      0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, 0x03, 0x82, 0x01, 0x0f, 0x00]
        case (kSecAttrKeyTypeRSA as String, 4096):
            header = [0x30, 0x82, 0x02, 0x22, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86,
                      0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, 0x03, 0x82, 0x02, 0x0f, 0x00]
        case (kSecAttrKeyTypeECSECPrimeRandom as String, 256):
            header = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
                      0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
                      0x42, 0x00]
        case (kSecAttrKeyTypeECSECPrimeRandom as String, 384):
            header = [0x30, 0x76, 0x30, 0x10, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
                      0x01, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22, 0x03, 0x62, 0x00]
        default:
            return nil
        }
        return Data(SHA256.hash(data: Data(header) + raw)).base64EncodedString()
    }
}

// Usage: the session retains its delegate until invalidated.
let session = URLSession(
    configuration: .default,
    delegate: PinningDelegate(
        pinnedHosts: ["api.example.com"],
        pins: ["r/mIkG3e...", "YLh1dUR9..."], // our server key and our backup key
        pinsExpire: Date(timeIntervalSince1970: 1_830_211_200) // 31 December 2027
    ),
    delegateQueue: nil
)
```

The delegate is `Sendable` because it holds only immutable state, which Swift 6 requires for a delegate called on URLSession's queue.

### Protecting files at rest

```swift
import Foundation

func saveStatement(_ data: Data, named name: String) throws -> URL {
    let directory = try FileManager.default.url(
        for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    )
    var url = directory.appendingPathComponent(name)
    // Unreadable while the device is locked, even to this app.
    try data.write(to: url, options: [.atomic, .completeFileProtection])

    // Regenerable or sensitive data that should not go to iCloud backup.
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try url.setResourceValues(values)
    return url
}
```

### App Attest client flow

```swift
import CryptoKit
import DeviceCheck
import Foundation

actor AttestationClient {
    private let service = DCAppAttestService.shared
    private let api: AttestationAPI          // your backend client
    private var keyID: String?               // persist in the Keychain in a real app
    private var attesting: Task<String, Error>? // shared, so concurrent callers create one key

    init(api: AttestationAPI) { self.api = api }

    func ensureAttested() async throws -> String {
        if let keyID { return keyID }
        if let attesting { return try await attesting.value }
        let task = Task { try await self.attestNewKey() }
        attesting = task
        defer { attesting = nil }
        return try await task.value
    }

    private func attestNewKey() async throws -> String {
        guard service.isSupported else { throw AttestationError.unsupported } // simulator, old devices
        let newKey = try await service.generateKey()
        let challenge = try await api.fetchChallenge()            // single use, short-lived
        let attestation = try await service.attestKey(newKey, clientDataHash: Data(SHA256.hash(data: challenge)))
        try await api.register(keyID: newKey, attestation: attestation, challenge: challenge)
        keyID = newKey
        return newKey
    }

    /// Signs a request body; the server checks the signature and an increasing counter.
    func assertion(for body: Data) async throws -> Data {
        let id = try await ensureAttested()
        return try await service.generateAssertion(id, clientDataHash: Data(SHA256.hash(data: body)))
    }
}

enum AttestationError: Error { case unsupported }

protocol AttestationAPI: Sendable {
    func fetchChallenge() async throws -> Data
    func register(keyID: String, attestation: Data, challenge: Data) async throws
}
```

The app also needs the App Attest entitlement (`com.apple.developer.devicecheck.appattest-environment`) set to `development` or `production`.

### Logging without leaking

```swift
import os

private let logger = Logger(subsystem: "com.example.rides", category: "auth")

func logSignIn(userID: String, method: String, attempt: Int) {
    // userID is hashed: correlatable across lines, not readable.
    // method is a fixed enum-like value, safe to make public.
    // attempt is an integer, public by default.
    logger.info("Sign-in user=\(userID, privacy: .private(mask: .hash)) method=\(method, privacy: .public) attempt=\(attempt)")
}

func logTokenRefreshFailed(_ error: Error) {
    // Never log the token or the response body; the error's description is private by default.
    logger.error("Token refresh failed: \(error.localizedDescription)")
}
```

### Hiding content in the app switcher (SwiftUI)

```swift
import SwiftUI

struct PrivacyShield: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .overlay {
                // .inactive happens before the app switcher snapshot is taken.
                if scenePhase != .active {
                    Rectangle()
                        .fill(.background)
                        .overlay { Image(systemName: "lock.fill").font(.largeTitle) }
                        .ignoresSafeArea()
                }
            }
    }
}

extension View {
    func privacyShield() -> some View { modifier(PrivacyShield()) }
}

struct CardDetailsView: View {
    let maskedNumber: String
    var body: some View {
        Text(maskedNumber)
            .privacySensitive() // redacted by the system in privacy contexts such as widgets
            .privacyShield()
    }
}
```

In UIKit, do the same in `sceneWillResignActive(_:)` by adding a cover view and removing it in `sceneDidBecomeActive(_:)`. For screen recording, observe the `sceneCaptureState` trait on iOS 17+ (or `UIScreen.capturedDidChangeNotification` on older versions) and hide sensitive views while captured.

### A privacy manifest

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>NSPrivacyTracking</key>
    <false/>
    <key>NSPrivacyCollectedDataTypes</key>
    <array>
        <dict>
            <key>NSPrivacyCollectedDataType</key>
            <string>NSPrivacyCollectedDataTypeCrashData</string>
            <key>NSPrivacyCollectedDataTypeLinked</key>
            <false/>
            <key>NSPrivacyCollectedDataTypeTracking</key>
            <false/>
            <key>NSPrivacyCollectedDataTypePurposes</key>
            <array>
                <string>NSPrivacyCollectedDataTypePurposeAppFunctionality</string>
            </array>
        </dict>
    </array>
    <key>NSPrivacyAccessedAPITypes</key>
    <array>
        <dict>
            <key>NSPrivacyAccessedAPIType</key>
            <string>NSPrivacyAccessedAPICategoryUserDefaults</string>
            <key>NSPrivacyAccessedAPITypeReasons</key>
            <array>
                <!-- Read and write data only accessible to the app itself -->
                <string>CA92.1</string>
            </array>
        </dict>
    </array>
</dict>
</plist>
```

## Pitfalls and interview traps

> [!TRAP]
> "The API key is safe because it's in a `.xcconfig` that isn't committed." It is still compiled into the bundle and readable from the `.ipa`. The only safe secret is one the app does not have. Proxy valuable third-party calls through your backend, and restrict client keys by bundle ID and quota at the provider.

> [!TRAP]
> "We use `LAContext.evaluatePolicy` and unlock the token when it returns true." The boolean comes back into your process, where a hooking tool can flip it. Store the secret in a Keychain item with `.biometryCurrentSet` access control so the Secure Enclave releases it only after a successful match.

> [!WARNING]
> Choosing `kSecAttrAccessibleWhenUnlocked` for a token that silent push or background refresh needs causes `errSecInteractionNotAllowed` while the device is locked, which looks like random sign-outs. Pick `AfterFirstUnlock` (usually `ThisDeviceOnly`) for background-needed items, and handle the error instead of treating it as "no token".

> [!TRAP]
> "Pinning protects our API from scrapers." Pinning protects legitimate users on hostile networks. The scraper controls their own device and disables pinning, or calls the API from a script with no pinning at all. API abuse is handled by authentication, rate limits, App Attest and server-side anomaly detection.

> [!WARNING]
> Pinning only the leaf certificate, with no backup pin and no way to relax it, has taken real apps offline on certificate renewal day for every installed version at once. A pin on the CA's intermediate fails the same way when the CA changes it. By default don't pin. If a rule demands it, pin your own keys plus a backup, set an expiry, agree a rotation runbook with the backend team, and make pinning failures visible in telemetry.

> [!TRAP]
> "Our logs are private because `os_log` redacts." Only dynamic strings and objects are private by default. A developer who adds `privacy: .public` to debug an issue and forgets to remove it leaks data into every sysdiagnose. Review logging in code review like any other data flow, and ban `print` in release code with a lint rule.

## Interview questions

### Q1. What does the iOS platform give you for security, and what is left to the app?

The platform gives a signed boot chain, mandatory code signing for every executable page, a per-app sandbox with entitlement-gated capabilities, Data Protection that encrypts files and Keychain items with keys derived from the passcode and a hardware key, and the Secure Enclave for key storage and biometric matching. On a stock device that blocks other apps from reading your data and makes stolen-device attacks hard.

What is left to the app: choosing the right protection classes, not putting secrets where encryption does not help (bundle, `UserDefaults`, logs, pasteboard), keeping network traffic on ATS without broad exceptions, validating deep links and web content, and, above all, not trusting the client. A jailbroken device removes most guarantees, so trust decisions live on the server.

### Q2. Where do you store an OAuth refresh token and why?

In the **Keychain**, as a generic password item with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`. Keychain because the data is encrypted with a key the OS manages and is not in plain files or backups in readable form; `AfterFirstUnlock` because background refresh and push handling need it while the screen is locked; `ThisDeviceOnly` so it does not migrate to another device through a backup restore. The access token stays in memory with a short lifetime. Refresh tokens rotate on every use so a stolen one is detected. On first launch after install I clear stale Keychain items, because items can survive app deletion. For high-risk apps I add device binding with a Secure Enclave key so a copied refresh token is useless without the device.

### Q3. What is the difference between Keychain accessibility and access control?

**Accessibility** (`kSecAttrAccessible`) says *when* the item's key is available relative to the device lock state and whether it can migrate to another device: when unlocked, after first unlock, only with a passcode set, and the `ThisDeviceOnly` variants. **Access control** (`SecAccessControl`) adds *who must prove presence* for each use: `.userPresence`, `.biometryAny`, `.biometryCurrentSet`, `.devicePasscode`, combined with `.or` or `.and`, and `.privateKeyUsage` for enclave keys. You create an access control object with an accessibility value plus flags. The important property is that both are enforced by `securityd` and the Secure Enclave, outside your process.

### Q4. How do you implement Face ID protection for a stored secret correctly?

Store the secret as a Keychain item with an access control created with `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly` and `.biometryCurrentSet`. To read it, pass an `LAContext` with a `localizedReason` in the query; iOS shows the Face ID prompt and returns the data only if the match succeeded inside the Secure Enclave. `.biometryCurrentSet` invalidates the item if someone adds a new face or fingerprint, so an attacker who knows the passcode cannot enrol their own face and read it. Handle `errSecUserCanceled` and `errSecAuthFailed`, provide a fallback (re-login or passcode via `.userPresence`), and add `NSFaceIDUsageDescription` to `Info.plist`. Using only `evaluatePolicy` and a boolean is presence UX, not protection.

### Q5. What is the Secure Enclave and when do you use it directly?

It is a separate secure coprocessor with its own boot and memory encryption. It stores keys that never leave it, performs biometric matching, and protects Data Protection class keys. You use it directly through CryptoKit's `SecureEnclave.P256` types or `kSecAttrTokenIDSecureEnclave` in `SecKeyCreateRandomKey` when you need a **non-exportable private key**: device binding, signing requests or challenges, or a key that unwraps local data only after biometrics. You store the encrypted key blob in the Keychain and send the public key to your server. The enclave's only elliptic curve is P-256. Since iOS 26, CryptoKit also offers post-quantum enclave keys, ML-DSA-65 and 87 and ML-KEM-768 and 1024. Limits: no export or backup (a new device needs a new key and re-enrolment), and the simulator is no substitute for testing on a real device.

### Q6. What does App Transport Security enforce, and how do you handle a domain that cannot meet it?

ATS requires HTTPS with TLS 1.2 or later, forward-secret ciphers and strong certificates for connections made through Foundation's networking, including `URLSession` and `WKWebView` loads. If a third-party domain cannot comply, I add a narrow exception under `NSExceptionDomains` for that domain only, such as `NSExceptionAllowsInsecureHTTPLoads` for a legacy image CDN, with a ticket to remove it, rather than `NSAllowsArbitraryLoads`, which disables ATS for everything and needs a justification at App Review. For local device communication `NSAllowsLocalNetworking` is enough, and for a browser-like feature `NSAllowsArbitraryLoadsInWebContent` limits the relaxation to web content.

### Q7. Should your app use certificate pinning? How would you implement it?

By default no. Pinning protects users against interception through a rogue or user-installed root CA. Its cost is an outage of every installed version when a pinned key changes. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. Apple also says to avoid it in most cases.

If a rule or a contract demands it, for example in banking: I pin **SPKI hashes of keys we control**, the server's key pair and at least one backup pair kept offline, agreed with the backend and infrastructure teams in a rotation runbook. The simplest implementation is `NSPinnedDomains` in `Info.plist` (iOS 14+), which ATS enforces for every request to that domain. It has no expiry, though. For an expiry date, telemetry or a remote off switch, I use a `URLSessionDelegate` that runs normal trust evaluation first and then checks the chain's public keys against the pin set, reporting failures. I never replace normal evaluation with pin checks alone.

### Q8. Explain Data Protection classes and a bug they can cause.

Every file has its own key, wrapped by a class key. **Complete** class keys are discarded shortly after the device locks; **CompleteUnlessOpen** allows creating new files while locked; **CompleteUntilFirstUserAuthentication**, the default, stays available after the first unlock since boot; **None** is always available. The classic bug: a team sets the app-wide default to Complete for compliance, and then a background push handler or background task tries to read the database while the phone is locked, gets a permission error, and the app crashes or wipes state thinking the database is corrupt. The fix is to put background-needed data in a less strict class, check `isProtectedDataAvailable`, and defer work until `protectedDataDidBecomeAvailableNotification`.

### Q9. How useful is jailbreak detection?

As a gate, not very; as a signal, moderately. Checks for known files, sandbox escapes, injected libraries or attached debuggers all run inside a process the attacker controls, so tools can hook and defeat each one, and rootless jailbreaks move the usual paths. Blocking the app also frustrates legitimate users with false positives. I collect these checks as signals, send them to the server's risk engine with App Attest results, and use them to require step-up authentication or manual review for risky actions such as changing payout details. Business rules and limits stay on the server regardless.

### Q10. What is App Attest and how does the server use it?

App Attest lets the app create a hardware-backed key in the Secure Enclave and get Apple to attest that the key belongs to a genuine instance of your app (by App ID) on a genuine device. The server sends a one-time challenge, the app calls `attestKey` with its hash, and the server verifies Apple's certificate chain, the App ID hash, the challenge and stores the public key. Later requests carry **assertions**, signatures over a hash of the request with an increasing counter, which the server verifies to block replay. From iOS 27 the data also names the bundle version and the launch validation category, and macOS 27 is supported. For fraud, the server can ask Apple roughly how many keys a device attested in 30 days. I enable it on high-value endpoints, roll it out gradually because of rate limits, handle unsupported cases, and treat failure as a risk signal. DeviceCheck is different: two bits per device stored by Apple for flags like "trial used".

### Q11. How do you keep sensitive data out of logs and crash reports?

Use `os.Logger` everywhere and ban `print` and `NSLog` in release code with a lint rule. Keep default privacy (dynamic strings private), make only fixed, non-personal values public, and use `.private(mask: .hash)` for identifiers you need to correlate. Never log tokens, passwords, full request or response bodies, precise location or payment data. For crash reporting and analytics, scrub breadcrumbs and custom keys before sending, design analytics events with allow-listed properties, and review new events. The privacy manifest and App Store privacy label must match what crash and analytics SDKs actually collect.

### Q12. How do you protect sensitive screens from screenshots and the app switcher?

There is no public API to block screenshots on iOS. I cover sensitive content when the scene becomes inactive, which is before the app switcher snapshot is taken: `scenePhase` in SwiftUI or `sceneWillResignActive` in UIKit. For screen recording and mirroring, I watch the capture state (the `sceneCaptureState` trait on iOS 17+) and hide sensitive views while captured. Screenshot notifications arrive after the fact, so they are only useful for warnings or audit. Most importantly I minimise what is shown: masked card numbers, reveal-on-tap with a timeout. Workarounds that abuse secure text field layers are undocumented and can break in any release.

### Q13. What goes into a privacy manifest and what happens if an SDK lacks one?

`PrivacyInfo.xcprivacy` declares whether the app or SDK tracks users and which domains are used for tracking, which data types it collects and for what purposes, and which required reason APIs it calls (`UserDefaults`, file timestamps, system boot time, disk space, active keyboards) with approved reason codes. Xcode merges the manifests of the app and all SDKs into a privacy report. Since May 2024 App Store submissions need them, and commonly used SDKs must also include manifests and signatures; uploads that use required reason APIs without declared reasons are rejected. If a dependency lacks one, I update it, ask the vendor, or replace it, because the app owns the final declaration.

### Q14. Passkeys or Sign in with Apple: what do they change for security?

Both remove passwords from your system. **Sign in with Apple** delegates authentication to Apple: your server verifies the identity token JWT and links the stable user ID, and you must handle credential revocation and revoke tokens when users delete their accounts. **Passkeys** are WebAuthn credentials synced in iCloud Keychain: the server stores only a public key, the private key never leaves the user's devices, and the credential is bound to your domain through the `webcredentials` associated domain, so phishing sites cannot use it. Both remove the risk of credential stuffing and password database leaks. Passkeys also work across platforms through the web, which makes them a good primary method with account recovery designed carefully.

### Q15. How would you run security for an iOS team as a lead?

Map controls to **OWASP MASVS** so security and product share a vocabulary, and write a short threat model per high-risk feature (auth, payments, personal data). Bake controls into the platform layer: one Keychain wrapper with safe defaults, one networking client with ATS and optional pinning, a logging facade with privacy defaults, and an App Attest client. Make them the easy path and enforce with lint rules and code review checklists. In CI, add secret scanning, dependency updates and privacy manifest checks. Run a penetration test before major launches and fix findings by severity. Keep risky controls (pinning, attestation enforcement) remotely adjustable, because a security control that causes an outage gets removed in panic.

> [!SENIOR]
> A senior answer weighs each control against what it costs: pinning against outage risk, jailbreak blocking against false positives, attestation against latency and quotas, Face ID prompts against friction. Put trust decisions on the server, use the platform's hardware-backed primitives instead of clever app code, and make sure every control has an owner and a way to switch it safely in production.

## Problem solving

### Problem 1: Find the security issues

Review this code and list every problem.

```swift
final class SessionStore {
    func save(token: String, refreshToken: String) {
        UserDefaults.standard.set(token, forKey: "token")              // ❌
        UserDefaults.standard.set(refreshToken, forKey: "refresh")     // ❌
        print("Saved tokens \(token) \(refreshToken)")                 // ❌
    }

    func unlockWithFaceID(completion: @escaping (String?) -> Void) {
        let context = LAContext()
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,
                               localizedReason: "Unlock") { ok, _ in
            completion(ok ? UserDefaults.standard.string(forKey: "refresh") : nil) // ❌
        }
    }
}
```

#### Solution

1. Tokens in `UserDefaults`: a plaintext plist in the container, included in backups. Use the Keychain.
2. The access token is persisted at all; it should live in memory only.
3. `print` writes both tokens in plain text to standard output, where Xcode's console or any tool that captures output shows them. Remove it or log an event without values through `Logger`.
4. Face ID protection is a boolean in app code, which a hook can flip, and the secret is not actually protected by biometrics.
5. The completion is called on an arbitrary queue.

```swift
import Foundation

actor SessionStore {
    private let keychain = Keychain(service: "com.example.rides.session")
    private(set) var accessToken: String?   // memory only

    func save(accessToken: String, refreshToken: String) throws {
        self.accessToken = accessToken
        try keychain.saveBiometricProtected(Data(refreshToken.utf8), account: "refresh")
    }

    /// The Secure Enclave releases the token only after a successful Face ID match.
    func unlockRefreshToken() async throws -> String {
        let keychain = keychain
        // The read blocks while the prompt is up, so keep it off the cooperative pool.
        let data = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result {
                    try keychain.read(account: "refresh", reason: "Unlock your account")
                })
            }
        }
        return String(decoding: data, as: UTF8.self)
    }
}
```

`Keychain` is the wrapper from the code examples. If silent background refresh also needs the refresh token, a biometric item does not work while locked, so the design must choose: a background-accessible item with device binding, or biometric unlock only on foreground use.

### Problem 2: Plan a pin rotation without downtime

Your app pins the SPKI hash of your current intermediate CA through `NSPinnedDomains`. Infrastructure must move to a new CA in four months. Describe the steps.

#### Solution

1. **Now**: ask whether a rule still demands the pin. If not, ship a version without it and go on with step 2. If yes, don't pin the new intermediate, because that CA can change it too. Generate two key pairs yourselves, one for the server and an offline backup, and get a certificate for the first from the **current** CA. Old versions still work, as long as the same intermediate signs it: check that first. Then ship a version that pins only your two keys, through `NSPinnedLeafIdentities`.
2. **Monitor adoption**: track the share of active users on versions without the old pin, through analytics by app version.
3. **Enforce a minimum version** a few weeks before the switch for versions that still pin the old CA: a soft update prompt first, then a hard gate served by remote config, with a fallback message.
4. **Switch**: infrastructure deploys a certificate from the new CA for the **same** server key. Versions that pin your keys keep working.
5. **Later rotations**: move the server to the backup key when you decide to, and add the next backup pin in the following release, so there is always a spare.
6. **Safety net**: telemetry for pin failures by version, and a delegate-based version with an expiry date and a remote off switch, because `NSPinnedDomains` alone cannot be changed without an update.

## Recap

- Start from a threat model; the platform gives sandboxing, code signing, Data Protection and the Secure Enclave, and the server owns trust.
- Secrets go in the Keychain with the right accessibility; nothing secret in plists, `UserDefaults`, the bundle or logs.
- Biometrics protect secrets only through `SecAccessControl` such as `.biometryCurrentSet`, never through an `evaluatePolicy` boolean.
- CryptoKit for primitives; Secure Enclave keys for non-exportable device binding, P-256 or, since iOS 26, post-quantum.
- ATS on by default; narrow per-domain exceptions only.
- By default don't pin. If a rule demands it, pin SPKI hashes of keys you control plus a backup, with a rotation runbook. `NSPinnedDomains` needs no code; an expiry and an off switch need a `URLSessionDelegate`.
- Data Protection classes control availability while locked; background code needs a less strict class.
- Jailbreak detection and obfuscation are signals and speed bumps; App Attest and DeviceCheck feed server risk decisions.
- `os.Logger` redacts dynamic strings by default; cover screens before the app switcher snapshot.
- Passkeys and Sign in with Apple remove passwords; privacy manifests declare tracking, data and required reason APIs.
