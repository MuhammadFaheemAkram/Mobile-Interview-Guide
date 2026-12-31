---
title: Android Security
summary: The Android security model from the sandbox to the Keystore, encryption at rest after security-crypto, network security config, pinning and Certificate Transparency, Play Integrity, root detection limits, exported components, WebView, secrets, biometrics, passkeys, obfuscation and OWASP MASVS.
level: senior
tags: [android, kotlin, security, keystore, strongbox, key-attestation, tink, network-security-config, certificate-pinning, certificate-transparency, play-integrity, biometrics, passkeys, credential-manager, webview, masvs]
checked: 2026-12-23
---

## Overview

A banking app always opens on its PIN screen. A security tester types one command and is looking at the transfer form, with no PIN:

```text
adb shell am start -n com.example.bank/.TransferActivity
```

The manifest says `android:exported="true"` for that activity. Nobody decided that. The activity has an intent filter, and before target SDK 31 that alone exported it. With 31 the build failed until the manifest gave a value, and somebody wrote `true` to make the error go away. Every app on the phone can open the form in the same way, and only the first screen checks the PIN.

Android gives every app a strong base: a Linux user per app, SELinux on every process, verified boot, file-based encryption of user data and a hardware-backed Keystore that keeps private keys out of reach of the operating system itself. Most Android security incidents therefore come from the app, not the platform: an exported screen, a token in plain `SharedPreferences`, a WebView with a JavaScript bridge loading arbitrary URLs, an API key in `BuildConfig`, a debug network config shipped to production, or a business rule enforced only on the client.

Interviewers use this topic to separate engineers who know a list of APIs from engineers who can **threat model**: who attacks, what they control, what they want, what the platform already guarantees, and where an extra control pays for itself. At senior level you are also expected to know the 2025 and 2026 changes: `security-crypto` (`EncryptedSharedPreferences`) is deprecated, Certificate Transparency is on by default for apps targeting Android 17, Play Integrity verdicts on Android 13+ rely on hardware-backed signals and a recent security patch for strong integrity, the key attestation root changed in 2026, and the Keystore supports post-quantum ML-DSA keys on supported Android 17 devices.

> [!NOTE]
> Neighbouring topics own the details of some areas mentioned here: intents, PendingIntent and App Links (Intents, Deep Links & App Links), runtime permissions (Permissions & Privacy), DataStore encryption wiring (DataStore & Storage Options), R8 configuration (R8, Shrinking & App Size), and signing keys and APK signature schemes (Signing, App Bundles & Play Delivery).

## How it works under the hood

### The threat model first

Before choosing any control, name the attackers. For a typical consumer app they are:

| Attacker | What they control | Typical goal | Main defence |
| --- | --- | --- | --- |
| Someone with a lost or stolen locked phone | The hardware, not the lock screen | Read stored data | File-based encryption, Keystore keys bound to the lock screen |
| Someone with the unlocked phone for a minute | The UI | Open your app and act as the user | Re-authentication for sensitive actions, `BiometricPrompt` |
| An attacker on the same network | Wi-Fi, DNS, a rogue CA if the user installs one | Read or change traffic | TLS with platform defaults, no user CAs, optional pinning, CT |
| A malicious app on the same device | Its own sandbox, IPC to exported components | Steal data or abuse your components | Non-exported components, signature permissions, `PendingIntent` immutability |
| The device owner with root, Frida and a debugger | Everything in your process | Bypass paywalls, scrape the API, cheat, commit fraud | Server-side enforcement, Play Integrity, key attestation, rate limits |
| A scripted client with no app at all | HTTP | Credential stuffing, promo abuse | Server-side controls, integrity tokens, passkeys |

The first four are handled well by the platform **if you use it correctly**. The last two are mainly your backend's problem: code running on a device the attacker owns can be read and changed, so prices, entitlements, limits and authorisation must be enforced on the server. Client controls raise the cost of attack and feed risk signals to the server; they are not the security boundary.

### The platform layers

```mermaid
flowchart TD
  A["Verified Boot: each stage checks the next, state reported to the TEE"] --> B["Linux kernel with SELinux in enforcing mode and seccomp filters"]
  B --> C["App sandbox: one Linux UID per app, private data directory"]
  C --> D["File-based encryption: credential-encrypted and device-encrypted storage"]
  D --> E["Keystore daemon keystore2"]
  E --> F["KeyMint in the TEE or in StrongBox: keys never leave secure hardware"]
  C --> G["Binder IPC: caller UID checked by the system for permissions"]
```

| Layer | What it guarantees | What it does not |
| --- | --- | --- |
| Verified Boot | The system partitions have not been modified on a locked bootloader; the boot state is reported to the TEE and appears in key attestation | Anything on a device with an unlocked bootloader or a rooted system |
| SELinux and seccomp | Even a compromised app process cannot touch most system resources or other apps' files | Protection from your own app's mistakes |
| UID sandbox | Your `/data/data/<package>` (or `/data/user/0/<package>`) is private; other apps cannot read it | Data you put in shared storage, logs, the clipboard, exported components or backups |
| File-based encryption | Credential-encrypted (CE) storage is unreadable until the user unlocks after boot; required on devices launching with Android 10 or later | Protection while the device is unlocked and an attacker has code execution as your app or root |
| Keystore with TEE or StrongBox | Key material cannot be extracted, even by the kernel; use can be bound to user authentication | A secret you decrypted and then left in memory, a file or a log |
| Binder permissions | The system checks the caller's UID against declared permissions | Your own exported components that declare no permission |

Two storage areas matter for apps that run before the first unlock (alarm clocks, messaging receiving pushes after a reboot): **device-encrypted** storage, reached through `createDeviceProtectedStorageContext()`, is available during Direct Boot; **credential-encrypted** storage (the default) is not. Never put secrets in device-encrypted storage.

### Android Keystore

The Keystore lets an app create and use keys without ever seeing the key material. The app talks to the `keystore2` system daemon through `java.security.KeyStore` with the `"AndroidKeyStore"` provider; the daemon forwards operations to **KeyMint** (formerly Keymaster), a trusted application running in the TEE (usually Arm TrustZone), or to **StrongBox**, a separate secure element with its own CPU, storage and true random number generator.

```mermaid
sequenceDiagram
  participant App
  participant KS as keystore2
  participant KM as KeyMint in TEE or StrongBox
  App->>KS: "generateKey with alias and KeyGenParameterSpec"
  KS->>KM: "Create key, apply authorisations"
  KM-->>KS: "Key blob encrypted with a hardware-bound key"
  KS-->>App: "Handle only, never key bytes"
  App->>KS: "Cipher.init then doFinal with data"
  KS->>KM: "Check authorisations: purpose, auth, unlock state"
  KM-->>App: "Ciphertext or plaintext"
```

The **authorisations** you set at creation are enforced inside secure hardware, not in your code. Hooking your app's `if (biometricOk)` does nothing, because KeyMint refuses the operation without a fresh authentication token from the biometric or lock-screen subsystem.

| `KeyGenParameterSpec` option | Effect | API level |
| --- | --- | --- |
| `setUserAuthenticationRequired(true)` with `setUserAuthenticationParameters(timeout, AUTH_BIOMETRIC_STRONG or AUTH_DEVICE_CREDENTIAL)` | Key usable only after the user authenticates; timeout 0 means every use needs its own authentication through a `CryptoObject` | Parameters method 30+ |
| `setInvalidatedByBiometricEnrollment(true)` (default) | Adding a fingerprint or face permanently invalidates the key (`KeyPermanentlyInvalidatedException`). Applies only to per-use keys that accept biometrics alone, not to keys that also accept the device credential | 24+ |
| `setUnlockedDeviceRequired(true)` | Key unusable while the device is locked | 28+, but buggy on Android 12 to 14; the docs advise using it only on 15+ |
| `setIsStrongBoxBacked(true)` | Key lives in StrongBox; throws `StrongBoxUnavailableException` if absent | 28+ |
| `setAttestationChallenge(bytes)` | Produces an attestation certificate chain for the key | 24+ |
| `setRandomizedEncryptionRequired(true)` (default) | The Keystore picks the IV; you cannot supply your own for encryption | 23+ |

Facts worth knowing:

- **Keys are never backed up and never migrate** to a new device. Anything encrypted with a Keystore key must be excluded from backup or treated as disposable.
- **StrongBox is slower** and supports a smaller set of algorithms (for example AES, HMAC, EC P-256 and RSA 2048). Use it for long-lived, high-value keys, not for encrypting every database page. Check `PackageManager.FEATURE_STRONGBOX_KEYSTORE`, and on API 31+ read `KeyInfo.securityLevel` to know where a key actually lives.
- **Keys can disappear**: a user removing the lock screen, a biometric enrolment change, a factory reset, some OEM bugs. Every Keystore-backed feature needs a recovery path ("sign in again"), never a crash loop.
- **Android 17 limits** how many Keystore keys one app can create (the limit depends on target SDK). Creating a key per item, per message or per request was never a good design; it now fails with an exception.
- **ML-DSA**: on supported Android 17 devices the Keystore can generate and use post-quantum ML-DSA-65 and ML-DSA-87 signing keys in secure hardware, through the standard `KeyPairGenerator`, `KeyFactory` and `Signature` classes.

### Key attestation

Key attestation lets a server verify that a key was generated in secure hardware on a genuine device, and learn facts about that device. When you pass `setAttestationChallenge(challenge)`, `getCertificateChain(alias)` returns a chain with a **key description extension** that holds:

- the challenge you sent (proves freshness),
- the attestation security level (software, TEE or StrongBox),
- the key's authorisations (purpose, auth required, origin generated),
- the **root of trust**: verified boot state (Verified, SelfSigned, Unverified, Failed) and whether the bootloader is locked,
- the OS version and patch levels, and the attesting application's package name and signing certificate digest.

The server verifies the chain up to a **Google attestation root**, checks revocation against Google's published status list, and checks the challenge and fields. It must not assume that the extension is in the leaf: only the one nearest to the root comes from secure hardware, and an attacker can extend the chain with a false one. In February 2026 Google introduced a new attestation root (an ECDSA P-384 key) alongside the old one, and devices that use Remote Key Provisioning have moved to it. A verifier that hard-coded the old root rejects them. Keep **both** roots, because factory-provisioned devices still chain to the old one. Chains for post-quantum keys end at a third root, an ML-DSA-87 key.

Key attestation is what Play Integrity builds on for its device verdicts on Android 13+, and you can use it directly when you need device binding without Google Play (for example on devices without Play services, or for enterprise apps).

### Encryption at rest after `security-crypto`

Android already encrypts credential-encrypted storage with keys tied to the user's lock screen, so data in `filesDir` is protected on a lost, locked phone. App-level encryption adds protection when the threat model includes rooted devices, forensic extraction of an unlocked device, or backups.

For years the answer was `EncryptedSharedPreferences` and `EncryptedFile` from `androidx.security:security-crypto`. In version 1.1.0 **every API in the library is deprecated** in favour of platform APIs and direct use of the Keystore. The library also had real problems: slow first access on the main thread, keyset corruption after backup restore, and crashes on some OEM Keystore implementations.

The current options:

| Need | Use | Notes |
| --- | --- | --- |
| Small secrets such as tokens | Typed DataStore with `datastore-tink` (`AeadSerializer`) | DataStore & Storage Options shows the wiring |
| Arbitrary files or blobs | Tink `Aead` or `StreamingAead` with a keyset wrapped by a Keystore key | Envelope encryption: Keystore key encrypts the Tink keyset, the keyset encrypts data |
| A single value bound to biometrics | A Keystore AES-GCM key with user authentication, used directly | No Tink needed |
| A whole database | SQLCipher for Android with Room, passphrase protected by a Keystore key | Measurable CPU cost; often unnecessary if the data is only cached server data |

**Envelope encryption** is the pattern to explain: the Keystore key never leaves secure hardware but is slow and limited, so it only encrypts a small data encryption key (the Tink keyset). The keyset, held in memory while the app runs, encrypts the bulk data quickly with AES-GCM. Rotating the keyset or recovering from a lost Keystore key are explicit, testable operations.

Always pass **associated data** (for example the file name or user ID) to `Aead.encrypt`. It is authenticated but not encrypted, so an attacker cannot swap one valid ciphertext for another.

### Network security

Since Android 9 (target 28), cleartext HTTP is blocked by default, and since Android 7 (target 24) apps trust only the **system** CA store, not CAs the user installed. Both are controlled by the **network security configuration**, an XML file referenced from the manifest with `android:networkSecurityConfig`.

| Element | Purpose | Default |
| --- | --- | --- |
| `<base-config cleartextTrafficPermitted>` | Cleartext policy for all domains | `false` for target 28+ |
| `<domain-config>` with `<domain includeSubdomains>` | Per-domain overrides | None |
| `<trust-anchors>` with `<certificates src="system" or "user" or "@raw/...">` | Which CAs are trusted | `system` only for target 24+ |
| `<pin-set expiration="yyyy-MM-dd">` with `<pin digest="SHA-256">` | SPKI pins for a domain | None; pins stop applying after the expiration date |
| `<certificateTransparency enabled>` | Certificate Transparency enforcement | Enabled for target 37+, opt-in on Android 16, unavailable on 15 and lower |
| `<debug-overrides>` | Extra trust anchors only when `android:debuggable="true"` | Ignored in release builds; overrides pins |

The configuration applies to everything that uses the platform TLS stack, including OkHttp, `HttpURLConnection`, Cronet's platform path and WebView. Libraries that bundle their own TLS (some games engines, some native SDKs) need their own configuration.

#### Certificate pinning

Normal TLS accepts any certificate that chains to a trusted root. Pinning narrows trust for your domains to specific public keys.

| What you pin | Survives | Breaks when |
| --- | --- | --- |
| Leaf certificate | Nothing | Every renewal; avoid |
| Leaf public key (SPKI hash) | Renewals that reuse the key | Ops generate a new key, which automated renewal often does |
| Intermediate CA key | Leaf rotation | You change CA, or the CA changes its intermediate, as many do now; avoid |
| Several pins: your current key plus your backup key | Planned rotation | Only if all pinned keys change at once |

Two ways to pin:

1. **Network security config `<pin-set>`**: declarative, covers every client including WebView, supports `expiration` so an old app version stops pinning rather than going offline forever. Changing pins needs an app update.
2. **OkHttp `CertificatePinner`**: code, so pins can come from a signed remote config, failures can be reported, and a kill switch can relax pinning. Covers only that OkHttp client.

The real risk of pinning is **bricking**: if the server's key changes and no pin matches, every installed version fails all requests, and old versions never update. A safe rollout always ships a backup pin whose private key is kept offline, uses an expiration date or a remote kill switch, and is coordinated with whoever owns TLS certificates.

#### Certificate Transparency and Android 17

**Certificate Transparency (CT)** requires that a server certificate was logged in public, append-only CT logs, proven by Signed Certificate Timestamps (SCTs) embedded in the certificate or delivered in the TLS handshake. A CA that issues a certificate for your domain, by mistake or under compromise, cannot do so silently, because the certificate must appear in logs that domain owners monitor.

On Android 16 apps could opt in with `<certificateTransparency enabled="true"/>`. For apps targeting **Android 17 (API 37)**, CT is **enabled by default** for TLS connections that use the platform trust; apps can opt out per domain with `enabled="false"`. Android 17 also enables Encrypted Client Hello (ECH) for apps targeting 37, which hides the server name from passive observers when both the app's networking library and the server support it.

What this means in an interview: CT removes much of the "rogue CA" risk that justified pinning, so **by default don't pin**. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. If a rule or a contract demands it, as in some banking apps, pin public keys you control plus at least one backup, with an expiry, and a plan to turn it off. Private PKI endpoints (internal CAs, some IoT backends) usually have no SCTs. CT is off by default for a config whose trust anchors include `user` or a bundled `@raw` CA, unless you enable it explicitly; still test those endpoints when you raise `targetSdk` to 37.

### Play Integrity API

Play Integrity answers one question for your **server**: is this request coming from my unmodified app, installed from Google Play, on a genuine certified Android device? The app asks Google Play for an encrypted, signed token bound to the request; the server sends the token to Google to decode (for classic requests it can also decrypt locally with keys from Play Console) and decides.

```mermaid
sequenceDiagram
  participant App
  participant Play as Google Play services
  participant Server as Your server
  participant Google as Play Integrity server
  App->>Play: "prepareIntegrityToken once, warm up"
  Play-->>App: "Token provider"
  App->>App: "Hash the request body as requestHash"
  App->>Play: "request with requestHash"
  Play-->>App: "Encrypted integrity token"
  App->>Server: "API request plus token"
  Server->>Google: "decodeIntegrityToken"
  Google-->>Server: "Verdicts JSON"
  Server->>Server: "Check package, requestHash, timestamp, verdicts, then decide"
```

| Verdict field | Key values | Meaning |
| --- | --- | --- |
| `appIntegrity.appRecognitionVerdict` | `PLAY_RECOGNIZED`, `UNRECOGNIZED_VERSION`, `UNEVALUATED` | The binary matches what you uploaded to Play |
| `deviceIntegrity.deviceRecognitionVerdict` | `MEETS_BASIC_INTEGRITY`, `MEETS_DEVICE_INTEGRITY`, `MEETS_STRONG_INTEGRITY`, `MEETS_VIRTUAL_INTEGRITY` | Basic checks only (possibly uncertified or unlocked), a genuine certified device, the same plus a recent patch, or Google Play Games on PC. The basic and strong labels are opt-in |
| `accountDetails.appLicensingVerdict` | `LICENSED`, `UNLICENSED`, `UNEVALUATED` | The user installed or paid for the app on Play |
| `environmentDetails.appAccessRiskVerdict` (opt-in) | Apps that can capture the screen, draw overlays or control the device | Malware-style remote control risk |
| `environmentDetails.playProtectVerdict` (opt-in) | Play Protect on, and whether it found risky apps | Device hygiene |
| `deviceIntegrity.recentDeviceActivity` (opt-in) | Levels of token requests in the last hour | Token farming from one device |
| `deviceRecall` (beta) | Bits you set per device that survive reinstall | "This device already claimed the trial" |

Since May 2025, verdicts on Android 13 and later rely on hardware-backed signals, and `MEETS_STRONG_INTEGRITY` there also requires a security update within the last year. That is why a strong verdict should be required only for the highest-risk actions; many legitimate users on older but honest devices will not have it.

Two request types:

- **Standard requests**: call `prepareIntegrityToken` ahead of time, then request tokens with a `requestHash` of the action. Low latency (Play caches device evaluation), designed for frequent calls, built-in replay protection. The default choice.
- **Classic requests**: one call with a server-generated `nonce`, higher latency, for rare, very high-value actions where you want the server to mint the nonce.

By default an app gets 10,000 token requests a day, shared by classic requests and standard token **preparations**. Decryptions on Google's servers have their own 10,000. You can ask for more, but call it on valuable actions (sign-up, login, payment, promo redemption), not on every screen.

The **remediation dialogs** (`showDialog` with `GET_LICENSED` since Play Integrity library 1.3.0, and `GET_INTEGRITY` or `GET_STRONG_INTEGRITY` since 1.5.0) let you ask Play to help the user fix a fixable problem (outdated Play services, app sideloaded) instead of just blocking.

### Root and tamper detection, and their limits

Typical client checks: `su` binaries and Magisk paths, test-keys build tags, writable system partitions, hooking frameworks (Frida's server port, Xposed classes in the stack), a debugger (`Debug.isDebuggerConnected()`), an emulator, a mismatched signing certificate.

Every one of these runs **inside the attacker's process on the attacker's device**. Magisk with Zygisk modules hides root from specific apps; Frida can make any check return `false`; repackaging can delete the checks. Detection libraries are a cat-and-mouse game you lose on time.

The mature position:

- Treat client checks as **risk signals** sent to the server, alongside Play Integrity or key attestation, which are verified **off-device** by Google's or your keys.
- Decide on the server: step-up authentication, lower limits, manual review for payouts, or refusing only the high-risk action.
- Do not kill the app on root alone: you lose honest power users and support costs rise, while real attackers bypass the check in minutes.

### Exported components and IPC

Any component with `android:exported="true"` is an API for every app on the device (since target 31, components with intent filters must declare it explicitly). The classic bugs are intent redirection, privileged services with no permission, providers open to SQL injection or path traversal, and mutable implicit `PendingIntent`s; Android 18 will also stop granting URI permissions implicitly for `ACTION_SEND` and `ACTION_IMAGE_CAPTURE`, so grant them explicitly now. The Intents and Broadcast Receivers topics show the code. The senior habit is to **audit the merged manifest** (libraries add components), treat each exported component as a public endpoint with an owner and input validation, and protect app-to-app channels with a `signature`-level permission.

### WebView security

A WebView runs untrusted web content inside your process with your permissions. The dangerous settings:

| Setting | Risk | Safe default |
| --- | --- | --- |
| `javaScriptEnabled = true` with `addJavascriptInterface` | Any page loaded can call the exposed methods | Use `WebViewCompat.addWebMessageListener` with an allow-list of origins |
| `allowFileAccess` | `file://` pages read app files | `false` (default since target 30) |
| `allowFileAccessFromFileURLs`, `allowUniversalAccessFromFileURLs` | Local HTML reads any file or origin | Never enable; load local content through `WebViewAssetLoader` on an `https` origin |
| `shouldOverrideUrlLoading` returning `false` for every URL | Navigation to attacker pages that then use the bridge | Allow-list hosts, open others in the browser or a Custom Tab |
| `onReceivedSslError` calling `proceed()` | Disables TLS validation | Always `cancel()`; Play flags apps that proceed |
| Mixed content allowed | HTTP scripts injected into HTTPS pages | `MIXED_CONTENT_NEVER_ALLOW` |

For **OAuth and sign-in**, do not use a WebView at all: identity providers block it, and the app could read the user's password. Use Custom Tabs (or Auth Tab where available) with PKCE.

### Secrets in the app

Anything shipped in the APK is public: `BuildConfig` fields, resources, assets, native libraries and constants are readable with `jadx`, `apktool` or `strings`, and the Secrets Gradle Plugin only keeps values out of source control, not out of the binary. Ship only keys that **identify** the app and are restricted at the provider; keys that **authorise** spending or access live behind your backend.

### Authentication: biometrics, passkeys and Credential Manager

`BiometricPrompt` (AndroidX `biometric`) shows a system UI for biometrics or the device credential. Biometric sensors are classed by the platform:

| Class | Constant | Can unlock Keystore keys |
| --- | --- | --- |
| Class 3 (strong) | `BIOMETRIC_STRONG` | Yes, through `CryptoObject` |
| Class 2 (weak) | `BIOMETRIC_WEAK` | No |
| Device credential | `DEVICE_CREDENTIAL` | Yes (PIN, pattern, password) |

Without a `CryptoObject`, biometric authentication is just a boolean callback in your process, which an attacker with Frida flips. **Crypto-based authentication** binds the result to a Keystore key that KeyMint will only use after a fresh strong authentication, so the outcome is enforced in hardware. Use it for anything that matters: unlocking a stored token, signing a payment.

**Passkeys** replace passwords with a public-key credential (FIDO2/WebAuthn) stored in a password provider such as Google Password Manager and synced across the user's devices. The server stores only the public key. They are **phishing-resistant** because the credential is bound to the relying party ID (your domain), and Android checks that your app is associated with that domain through a Digital Asset Links file (`assetlinks.json` with the `delegate_permission/common.get_login_creds` relation). A fake app or site cannot get an assertion for your domain.

**Credential Manager** (`androidx.credentials`) is the single API for passkeys, saved passwords and federated sign-in (Sign in with Google through `GetGoogleIdOption` or `GetSignInWithGoogleOption`), and it supersedes Smart Lock for Passwords and the legacy One Tap sign-in APIs. One `getCredential` call shows a unified bottom sheet with every credential type the user has for your app.

### UI and data leaks

| Leak | Control |
| --- | --- |
| Screenshots, screen recording, Recents thumbnail | `WindowManager.LayoutParams.FLAG_SECURE` on sensitive windows; Android 14 adds screenshot detection callbacks (`registerScreenCaptureCallback`) and Android 15 screen recording detection (`addScreenRecordingCallback`) |
| Overlays and tapjacking | `filterTouchesWhenObscured` on critical buttons; `setHideOverlayWindows(true)` with the `HIDE_OVERLAY_WINDOWS` permission (API 31+) for payment screens |
| Clipboard | Mark sensitive clips with `ClipDescription.EXTRA_IS_SENSITIVE` (Android 13+) so previews are hidden; avoid copying secrets at all |
| Keyboard learning | `inputType="textPassword"` or `textNoSuggestions`; in Compose use `SecureTextField` or `KeyboardOptions(autoCorrectEnabled = false)` |
| Logs | Logcat is readable through bug reports and by tools with `READ_LOGS`; strip debug logs in release, never log tokens or PII |
| Backups | Exclude tokens and Keystore-encrypted files in `dataExtractionRules`; they are useless or dangerous on another device |
| Notifications on the lock screen | `setVisibility(VISIBILITY_PRIVATE)` with a public version for OTPs and messages |

### Obfuscation and dynamic code loading

R8 obfuscation renames classes, methods and fields and removes unused code. It raises the cost of reading your code, breaks naive hooking scripts and shrinks the app. It does not encrypt strings, hide resources, or stop a debugger from reading values at runtime. Commercial protectors add string encryption, control-flow obfuscation and runtime self-protection; they help against casual attackers and for compliance checklists, never against a determined one.

**Dynamic code loading** (downloading DEX or native code at runtime) is a large risk: whoever can change the file can run code as your app, and Play policy restricts it outside Play Feature Delivery. Since Android 14 (target 34) dynamically loaded DEX and JAR files must be read-only, and Android 17 (target 37) extends this to native libraries loaded with `System.load()`, which now throws `UnsatisfiedLinkError` for writable files.

### OWASP MASVS mapping

The OWASP Mobile Application Security Verification Standard (MASVS v2) groups controls into eight categories, with the MASTG describing how to test each. It is the vocabulary security reviewers and pentesters use.

| MASVS category | Android controls |
| --- | --- |
| MASVS-STORAGE | Private storage, Tink or Keystore encryption for secrets, backup exclusions, no secrets in logs, shared storage or the clipboard |
| MASVS-CRYPTO | Keystore keys, Tink primitives, no hard-coded keys, no ECB, no home-made crypto, correct IV handling |
| MASVS-AUTH | OAuth with PKCE in Custom Tabs, passkeys through Credential Manager, crypto-bound `BiometricPrompt`, server-side authorisation and session expiry |
| MASVS-NETWORK | Default network security config, no cleartext, no user CAs, CT (default on target 37), pinning where justified |
| MASVS-PLATFORM | Exported components audited, signature permissions, immutable `PendingIntent`, validated deep links, WebView hardening, `FLAG_SECURE` |
| MASVS-CODE | Current `targetSdk` and dependencies, input validation, no debug code or `debuggable` in release, safe deserialisation |
| MASVS-RESILIENCE | Play Integrity, key attestation, R8 obfuscation, tamper and debugger signals sent to the server |
| MASVS-PRIVACY | Data minimisation, accurate Data safety form, permission rationale, no device identifiers for tracking |

## Code examples

### A Keystore AES-GCM key with StrongBox fallback

```kotlin
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class KeystoreCipher(private val context: Context, private val alias: String) {

    private val keyStore: KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    @Synchronized // two callers must not both generate: the second key would replace the first
    private fun key(): SecretKey {
        (keyStore.getEntry(alias, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val strongBox = Build.VERSION.SDK_INT >= 28 &&
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
        return try {
            generate(strongBox)
        } catch (e: StrongBoxUnavailableException) {
            generate(strongBox = false) // StrongBox cannot create this key on this device
        }
    }

    private fun generate(strongBox: Boolean): SecretKey {
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .apply {
                if (Build.VERSION.SDK_INT >= 28) setIsStrongBoxBacked(strongBox)
                // Unusable while locked: do not use for data a background worker needs.
                // API 28+, but Android 12 to 14 had bugs that made such keys unusable or deleted them.
                if (Build.VERSION.SDK_INT >= 35) setUnlockedDeviceRequired(true)
            }
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            .apply { init(spec) }
            .generateKey()
    }

    /** Returns IV (12 bytes) followed by ciphertext and tag. [aad] is authenticated, not encrypted. */
    fun encrypt(plain: ByteArray, aad: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key()) // the Keystore chooses a random IV
        cipher.updateAAD(aad)
        return cipher.iv + cipher.doFinal(plain)
    }

    fun decrypt(blob: ByteArray, aad: ByteArray): ByteArray {
        val iv = blob.copyOfRange(0, IV_SIZE)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(aad)
        return cipher.doFinal(blob, IV_SIZE, blob.size - IV_SIZE)
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_SIZE = 12
        const val TAG_BITS = 128
    }
}
```

The app never holds key bytes: `generateKey()` returns a handle, and every `doFinal` runs in KeyMint. Encrypting through the Keystore costs an IPC per operation, which is fine for a token and too slow for megabytes of data. For bulk data, use the next example.

### Envelope encryption with Tink and a Keystore master key

```kotlin
import android.content.Context
import com.google.crypto.tink.Aead
import com.google.crypto.tink.KeyTemplates
import com.google.crypto.tink.RegistryConfiguration
import com.google.crypto.tink.aead.AeadConfig
import com.google.crypto.tink.integration.android.AndroidKeysetManager
import java.io.File
import java.security.GeneralSecurityException

class FileVault(context: Context) {

    private val aead: Aead by lazy {
        AeadConfig.register()
        val keysetHandle = AndroidKeysetManager.Builder()
            // The keyset is stored encrypted in this SharedPreferences file...
            .withSharedPref(context, "vault_keyset", "vault_keyset_prefs")
            .withKeyTemplate(KeyTemplates.get("AES256_GCM"))
            // ...wrapped by this Android Keystore key, which never leaves secure hardware.
            .withMasterKeyUri("android-keystore://vault_master_key")
            .build()
            .keysetHandle
        keysetHandle.getPrimitive(RegistryConfiguration.get(), Aead::class.java)
    }

    private val dir = File(context.filesDir, "vault").apply { mkdirs() }

    fun write(name: String, data: ByteArray) {
        // Associated data binds the ciphertext to its name: swapping files fails decryption.
        File(dir, name).writeBytes(aead.encrypt(data, name.encodeToByteArray()))
    }

    fun read(name: String): ByteArray? {
        val file = File(dir, name).takeIf { it.exists() } ?: return null
        // Outside the try: if the keyset cannot be opened (Keystore key lost, or a temporary Keystore
        // error), this throws. The caller retries, then resets the vault and signs the user in again.
        val opened = aead
        val encrypted = file.readBytes() // an I/O error must not delete the file either
        return try {
            opened.decrypt(encrypted, name.encodeToByteArray())
        } catch (e: GeneralSecurityException) {
            file.delete() // corrupt, swapped, or written with an older keyset: unrecoverable
            null
        }
    }
}
```

Exclude both `vault/` and the keyset preferences file from backup. Initialise the vault off the main thread: the first `build()` touches the Keystore and disk.

### Biometric-bound decryption with `BiometricPrompt` and a `CryptoObject`

```kotlin
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.suspendCancellableCoroutine
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import kotlin.coroutines.resume

/** API 30+ for setUserAuthenticationParameters; throws if no strong biometric is enrolled. */
fun createBiometricKey(alias: String) {
    val spec = KeyGenParameterSpec.Builder(
        alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setUserAuthenticationRequired(true)
        // Timeout 0: every single use needs its own strong biometric through a CryptoObject.
        .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        .setInvalidatedByBiometricEnrollment(true)
        .build()
    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        .apply { init(spec) }
        .generateKey()
}

sealed interface BiometricOutcome {
    data class Success(val cipher: Cipher) : BiometricOutcome
    data class Error(val code: Int, val message: CharSequence) : BiometricOutcome
}

/** Suspends until the user authenticates; the returned cipher is unlocked for one operation. */
suspend fun FragmentActivity.authenticate(cipher: Cipher): BiometricOutcome =
    suspendCancellableCoroutine { cont ->
        val prompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    val unlocked = result.cryptoObject?.cipher
                    cont.resume(
                        if (unlocked != null) BiometricOutcome.Success(unlocked)
                        else BiometricOutcome.Error(-1, "No crypto object"),
                    )
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    cont.resume(BiometricOutcome.Error(errorCode, errString))
                }
                // onAuthenticationFailed is a single bad attempt; the prompt stays open.
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Unlock your account")
            .setSubtitle("Confirm it is you")
            .setAllowedAuthenticators(BIOMETRIC_STRONG)
            .setNegativeButtonText("Use password")
            .build()
        prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
        cont.invokeOnCancellation { prompt.cancelAuthentication() }
    }
```

The caller initialises the cipher with the key first (`cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))`). If that throws `KeyPermanentlyInvalidatedException`, a fingerprint was added since the key was created: delete the key and ask the user to sign in with their password again. AndroidX Biometric 1.4 (stable since December 2026) adds `registerForAuthenticationResult`, and `rememberAuthenticationLauncher` for Compose, as the newer entry points; the `CryptoObject` idea is the same.

### Network security config: no cleartext, CT, pins with a backup and debug-only proxy trust

```xml
<?xml version="1.0" encoding="utf-8"?>
<!-- res/xml/network_security_config.xml, referenced by android:networkSecurityConfig -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
        <!-- Default for targetSdk 37; explicit so behaviour does not change on older targets -->
        <certificateTransparency enabled="true" />
    </base-config>

    <domain-config>
        <domain includeSubdomains="true">api.example.com</domain>
        <!-- After this date the pins stop applying instead of bricking old versions -->
        <pin-set expiration="2027-12-31">
            <!-- Key pair our servers use now; certificate renewals reuse it -->
            <pin digest="SHA-256">REPLACE_WITH_BASE64_SPKI_HASH_1=</pin>
            <!-- Our backup key pair, kept offline, not yet in use -->
            <pin digest="SHA-256">REPLACE_WITH_BASE64_SPKI_HASH_2=</pin>
        </pin-set>
    </domain-config>

    <!-- Only when android:debuggable="true": lets QA use a proxy CA, ignored in release -->
    <debug-overrides>
        <trust-anchors>
            <certificates src="user" />
        </trust-anchors>
    </debug-overrides>
</network-security-config>
```

### Play Integrity standard request bound to the action

```kotlin
import android.content.Context
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.StandardIntegrityException
import com.google.android.play.core.integrity.StandardIntegrityManager.PrepareIntegrityTokenRequest
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenProvider
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenRequest
import com.google.android.play.core.integrity.model.StandardIntegrityErrorCode.INTEGRITY_TOKEN_PROVIDER_INVALID
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await // kotlinx-coroutines-play-services
import java.security.MessageDigest
import kotlin.io.encoding.Base64

class IntegrityTokens(context: Context, cloudProjectNumber: Long) {

    private val manager = IntegrityManagerFactory.createStandard(context)
    private val request = PrepareIntegrityTokenRequest.builder()
        .setCloudProjectNumber(cloudProjectNumber)
        .build()
    private val mutex = Mutex()
    private var cached: StandardIntegrityTokenProvider? = null

    /** Reuses the prepared provider; prepares one if there is none yet or [stale] has expired. */
    private suspend fun provider(stale: StandardIntegrityTokenProvider? = null) = mutex.withLock {
        cached?.takeIf { it !== stale }
            ?: manager.prepareIntegrityToken(request).await().also { cached = it }
    }

    /** Call early (app start or before the flow) so the first token is fast. A failure is retried later. */
    suspend fun warmUp() {
        provider()
    }

    /** The token proves this exact request body came from the genuine app. */
    suspend fun tokenFor(requestBody: ByteArray): String {
        val hash = Base64.UrlSafe.encode(MessageDigest.getInstance("SHA-256").digest(requestBody))
        val tokenRequest = StandardIntegrityTokenRequest.builder().setRequestHash(hash).build()
        val current = provider()
        return try {
            current.request(tokenRequest).await().token()
        } catch (e: StandardIntegrityException) {
            if (e.errorCode != INTEGRITY_TOKEN_PROVIDER_INVALID) throw e
            provider(stale = current).request(tokenRequest).await().token() // expired: prepare again once
        }
    }
}
```

The server decodes the token and checks every field before trusting the verdict:

```json
{
  "requestDetails": {
    "requestPackageName": "com.example.wallet",
    "requestHash": "base64url-sha256-of-the-body",
    "timestampMillis": "1765000000000"
  },
  "appIntegrity": {
    "appRecognitionVerdict": "PLAY_RECOGNIZED",
    "packageName": "com.example.wallet",
    "versionCode": "4211"
  },
  "deviceIntegrity": {
    "deviceRecognitionVerdict": ["MEETS_BASIC_INTEGRITY", "MEETS_DEVICE_INTEGRITY"]
  },
  "accountDetails": {
    "appLicensingVerdict": "LICENSED"
  }
}
```

A server policy might be: promo redemption needs `PLAY_RECOGNIZED` and `MEETS_DEVICE_INTEGRITY`; a payout above a threshold also needs `MEETS_STRONG_INTEGRITY` or a step-up check; a missing token never blocks login outright but lowers limits.

### Device binding with key attestation

```kotlin
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.Certificate
import java.security.spec.ECGenParameterSpec

class DeviceKey(private val alias: String = "device_binding") {

    private val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    /** Called during enrolment with a fresh challenge from the server. */
    fun enrol(serverChallenge: ByteArray): List<Certificate> {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setAttestationChallenge(serverChallenge)
            .build()
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            .apply { initialize(spec) }
            .generateKeyPair()
        // Leaf to root; the server verifies it against the published Google attestation roots.
        return keyStore.getCertificateChain(alias).toList()
    }

    /** Signs each sensitive request; a stolen refresh token alone is no longer enough. */
    fun sign(payload: ByteArray): ByteArray {
        val privateKey = keyStore.getKey(alias, null) as PrivateKey
        return Signature.getInstance("SHA256withECDSA").run {
            initSign(privateKey)
            update(payload)
            sign()
        }
    }
}
```

On supported Android 17 devices the same pattern can use a post-quantum key: `KeyPairGenerator.getInstance("ML-DSA-65", "AndroidKeyStore")` with a `KeyGenParameterSpec` for `PURPOSE_SIGN`. Keep EC as the fallback, because most of the installed base does not support ML-DSA, and your server must verify both (and trust the ML-DSA-87 attestation root for the new keys). For older devices Google now advises P-384 or RSA 2048+. The samples here use P-256 (`secp256r1`), which is still valid, because it is the only curve that StrongBox supports.

### Passkey sign-in with Credential Manager

```kotlin
import android.app.Activity
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPasswordOption
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PasswordCredential
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException

class SignInWithCredentials(private val api: AuthApi) {

    suspend fun signIn(activity: Activity): SignInResult {
        val credentialManager = CredentialManager.create(activity)
        // WebAuthn PublicKeyCredentialRequestOptions JSON from the server, with a fresh challenge.
        val requestJson = api.passkeyChallenge()
        val request = GetCredentialRequest(
            listOf(
                GetPublicKeyCredentialOption(requestJson = requestJson),
                GetPasswordOption(), // saved passwords appear in the same sheet
            ),
        )
        return try {
            when (val credential = credentialManager.getCredential(activity, request).credential) {
                is PublicKeyCredential -> api.verifyPasskey(credential.authenticationResponseJson)
                is PasswordCredential -> api.passwordLogin(credential.id, credential.password)
                else -> SignInResult.Unsupported
            }
        } catch (e: GetCredentialCancellationException) {
            SignInResult.Cancelled
        } catch (e: NoCredentialException) {
            SignInResult.NeedsAccount // offer sign-up or another method
        } catch (e: GetCredentialException) {
            SignInResult.Failed(e.type)
        }
    }
}
```

`AuthApi` and `SignInResult` are your own types. The `assetlinks.json` on `https://example.com/.well-known/assetlinks.json` links the app to the domain for both App Links and credential sharing:

```json
[
  {
    "relation": [
      "delegate_permission/common.handle_all_urls",
      "delegate_permission/common.get_login_creds"
    ],
    "target": {
      "namespace": "android_app",
      "package_name": "com.example.wallet",
      "sha256_cert_fingerprints": [
        "APP_SIGNING_KEY_SHA256_FROM_PLAY_CONSOLE",
        "ML_DSA_APP_SIGNING_KEY_SHA256_FROM_PLAY_CONSOLE"
      ]
    }
  }
]
```

Use the **app signing key** fingerprints from Play Console, not your upload key, or verification fails for Play-installed builds. With hybrid signing there are several: list every one that Play Console shows (the new classical key, the post-quantum key and, after an upgrade, the old classical key).

## Pitfalls and interview traps

> [!TRAP]
> **"Use `EncryptedSharedPreferences` for tokens."** The whole `androidx.security:security-crypto` library is deprecated (1.1.0) in favour of platform APIs and direct Keystore use. Answer with Tink and a Keystore-wrapped keyset, or DataStore with `datastore-tink`, and explain envelope encryption.

> [!TRAP]
> **"Biometric login is secure because we check `onAuthenticationSucceeded`."** Without a `CryptoObject` that is a boolean in your process, flipped by any hooking tool. Bind the prompt to a Keystore key with `setUserAuthenticationRequired(true)` so the hardware refuses to use the key without a fresh strong authentication.

> [!TRAP]
> **"We hide the API key in the NDK, so it is secret."** Native code is readable with `strings`, a disassembler or a debugger at runtime. Anything in the APK is public. Restrict identifying keys at the provider and keep authorising secrets behind your backend.

> [!TRAP]
> **"Pin the leaf certificate."** It breaks on every renewal. "Pin the intermediate" is no longer a good answer either, because CAs are changing those keys. By default don't pin, and explain what Certificate Transparency already covers on Android 17. If a rule demands it, pin public keys you control plus at least one backup, with an expiry, and a plan to turn it off.

> [!TRAP]
> **"Play Integrity returned true, so the request is safe."** The client never sees a verdict it can trust: the token goes to your server, which decodes it and checks the package name, the request hash, the timestamp and each verdict. An app that calls the API and branches locally is trivially patched.

> [!WARNING]
> **Keystore keys disappear.** After a restore to a new device, a lock-screen removal, a biometric enrolment change or some OEM updates, decryption fails. If the app crashes instead of resetting the encrypted data and asking the user to sign in again, you ship a crash loop to every migrating user. Exclude encrypted files from backup and test the failure path.

> [!WARNING]
> **A pinning change can take every installed version offline.** If the server gets a key that matches neither pin, for example from an automated renewal, no old version can reach the API and cannot download a fix either. Treat pins as a contract between the mobile and infrastructure teams, with expiry dates in the config.

> [!WARNING]
> **`debuggable`, `usesCleartextTraffic="true"` or a `<certificates src="user"/>` in `base-config`** shipped to production undo most network protections. Put proxy trust in `<debug-overrides>` only, and add a CI check on the merged release manifest.

> [!WARNING]
> **`setUnlockedDeviceRequired(true)` on a key that a background worker uses** makes that worker fail whenever the phone is locked, which is most of the time. Choose key properties per use case: foreground-only secrets can require unlock, sync tokens cannot.

## Interview questions

### Q1. What does the Android application sandbox guarantee, and what does it not?

Each app runs as its own Linux user (UID), so the kernel's file permissions keep `/data/data/<package>` private, and SELinux policy further restricts what each app process can reach. Binder IPC tells the system the caller's UID, so permission checks cannot be forged. Credential-encrypted storage is unreadable until the user unlocks after boot.

What it does not protect: data you place outside the sandbox (shared storage, logs, the clipboard, notifications), components you export, files you share through a careless provider, backups, and anything on a rooted device where the attacker is effectively root. It also does nothing against your own app leaking a token to a WebView page or an analytics SDK.

> [!SENIOR]
> Frame it as "the sandbox protects apps from each other; it does not protect the app from its owner or from itself". Then name the controls you add for the gaps: exported component audits, backup rules, log hygiene and server-side enforcement.

### Q2. Where would you store an OAuth refresh token on Android in 2026, and why?

In private storage, encrypted with a key that never leaves secure hardware: typically a typed DataStore with `datastore-tink`, whose Tink keyset is wrapped by an Android Keystore key, or a single Keystore AES-GCM key if it is one value. It is excluded from backup because the Keystore key does not travel, and the restore path logs the user out cleanly.

Why not the old answer: `EncryptedSharedPreferences` and the whole `security-crypto` library are deprecated, and had performance and corruption problems. Plain `SharedPreferences` relies only on file-based encryption, which protects a locked phone but not a rooted one or a backup.

For high-risk apps add **device binding**: the server only accepts the refresh token together with a signature from a hardware key created at enrolment, so a copied token is useless on another device. Keep refresh tokens short-lived and rotating, so a leak has a bounded window.

### Q3. How does the Android Keystore protect keys? What are the TEE and StrongBox?

The app talks to the `keystore2` daemon, which forwards operations to KeyMint running in secure hardware. Keys are generated inside that hardware and stored only as blobs encrypted with a hardware-bound key; the app gets a handle, never key bytes. Authorisations set at creation (purposes, block modes, user authentication, unlocked-device requirement) are enforced by KeyMint, so compromising the app or even the kernel does not let an attacker export the key, only use it while they control the device.

The **TEE** is an isolated execution environment on the main SoC (usually TrustZone). **StrongBox** is a separate tamper-resistant secure element with its own CPU and storage, which resists physical and side-channel attacks better but is slower and supports fewer algorithms. I request StrongBox for long-lived high-value keys when `FEATURE_STRONGBOX_KEYSTORE` is present, catch `StrongBoxUnavailableException`, and fall back to the TEE.

### Q4. What is key attestation, and how should a server verify it?

When a key is generated with `setAttestationChallenge(challenge)`, the Keystore returns a certificate chain with an extension that describes the key and the device: the challenge, the security level (TEE or StrongBox), the key's authorisations, the verified boot state and bootloader lock status, OS and patch levels, and the calling app's package and signing certificate digest.

The server must: verify every signature up to a Google attestation root; check the revocation status list; read the attestation extension nearest to the root and ignore any later one, because an attacker can extend the chain; compare the challenge to the one it issued (freshness); require hardware security level, a locked bootloader with verified boot, and the expected package and signing digest; then store the public key for later request signatures.

A 2026 detail: Google introduced a new ECDSA P-384 attestation root in February 2026, and devices with Remote Key Provisioning have moved to it. Verifiers must trust both the new and the old root.

> [!SENIOR]
> Explain when to use attestation directly versus Play Integrity: attestation works without Play services and gives you the raw facts, but you own parsing, root management and revocation; Play Integrity is simpler and adds app and licensing verdicts, but depends on Google Play and has quotas.

### Q5. Explain `setUserAuthenticationRequired` and its parameters. What goes wrong in practice?

It makes the key usable only after the user authenticates. With `setUserAuthenticationParameters(timeout, types)` (API 30+), a timeout of 0 means every operation needs its own authentication through a `BiometricPrompt` `CryptoObject`; a positive timeout means the key is usable for that many seconds after any successful authentication of the allowed types (strong biometric, device credential or both).

Per-use keys give the strongest binding (each payment signed after a fresh fingerprint). Time-bound keys are convenient (unlock once, decrypt several values) but any code running in that window can use the key.

What goes wrong: biometric-only per-use keys are invalidated when a new biometric is enrolled (by default), so `cipher.init` throws `KeyPermanentlyInvalidatedException` and the app must re-enrol after a password login (keys that also accept the device credential survive); removing the lock screen permanently invalidates auth-bound keys; and using an auth-bound key from a background worker fails, because nobody can authenticate there.

### Q6. Why should `BiometricPrompt` be used with a `CryptoObject`? What are biometric classes?

Without a `CryptoObject`, the callback `onAuthenticationSucceeded` is just a function call in my process. Anyone who can hook the process (root, Frida, repackaging) calls it directly. With a `CryptoObject` wrapping a `Cipher` or `Signature` whose key requires strong authentication, the TEE only performs the operation after it receives an authentication token from the biometric hardware. The result is enforced below the app.

Biometric sensors are classed by spoof and imposter acceptance rates: **Class 3** (`BIOMETRIC_STRONG`) can unlock Keystore keys; **Class 2** (`BIOMETRIC_WEAK`) cannot and is only good for convenience; `DEVICE_CREDENTIAL` (PIN, pattern, password) can. `BIOMETRIC_STRONG or DEVICE_CREDENTIAL` together is supported on API 30+, and when the device credential is allowed you must not set a negative button.

### Q7. How do you implement certificate pinning without taking the app offline? Should you pin at all?

By default I don't pin. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security.

If a rule or a contract demands it, I pin public key hashes (SPKI SHA-256) of keys we control: the server's key pair, which renewals reuse, and a backup pair kept offline. How: `<pin-set>` in the network security config (covers all clients including WebView, supports `expiration`) or OkHttp's `CertificatePinner` (allows remote configuration, reporting and a kill switch).

Rollout safety: always at least two pins; an expiration date so old versions eventually stop pinning instead of breaking; monitoring of pin failures by app version; a runbook with the infrastructure team so certificate rotation checks the pins first.

What it adds: pinning protects against a mis-issued or rogue-CA certificate and against users who install interception CAs. For apps targeting Android 17, Certificate Transparency is on by default and user CAs are already untrusted, so the remaining benefit is small and the operational risk is real. That is why I pin only where a compliance standard or a contract expects it, and I document the rotation and how we turn it off.

> [!SENIOR]
> A senior answer quantifies the blast radius: a wrong pin fails 100% of traffic for every installed version that cannot update. That is why expiry, backup keys and ownership matter more than the pinning code.

### Q8. What is Certificate Transparency, and what changed in Android 17?

CT requires that every publicly trusted TLS certificate is recorded in public, append-only logs. Logs return Signed Certificate Timestamps (SCTs), which the client checks during the handshake. Because issuance becomes public, a CA cannot issue a certificate for your domain without the record being visible to monitors, which deters and exposes mis-issuance.

Android 16 offered CT as an opt-in in the network security config. For apps targeting Android 17 (API 37), CT is enabled by default; an app can disable it per domain with `<certificateTransparency enabled="false"/>`, which you might need for a server whose certificates are not logged (configs with a bundled `@raw` or `user` CA have CT off already). When raising `targetSdk` to 37, test every backend, including third-party SDK endpoints, for SCT support.

### Q9. How does the Play Integrity API work, and how do you use its verdicts?

The app requests an integrity token from Google Play services, bound to the action through a `requestHash` (standard requests) or a server `nonce` (classic requests). It sends the token with the API call; the server decodes it through Google's API and receives verdicts: app recognition (is this my unmodified binary from Play), device recognition (basic, device, strong, virtual integrity), licensing, and optional environment signals such as app access risk, Play Protect status and recent device activity.

The server checks the package name, the request hash against the request it received, the timestamp freshness, then applies **policy per action**: sign-up and promo redemption might require `PLAY_RECOGNIZED` and `MEETS_DEVICE_INTEGRITY`; a large payout might also need `MEETS_STRONG_INTEGRITY` (which on Android 13+ requires a security patch from the last year). Failure usually means step-up or lower limits, not a hard block, because legitimate users on custom ROMs or old phones exist.

Standard requests are the default: prepare the provider early, then token requests are fast and protected against replay. Classic requests are for rare, very sensitive actions. Quotas apply per app per day, so do not call it on every screen.

> [!SENIOR]
> Roll it out in **monitor mode** first: log verdicts for a few weeks and measure how many legitimate users would be affected before enforcing. Then use the remediation dialogs to help fixable users instead of blocking them.

### Q10. Is root or tamper detection worth implementing?

As a gate, rarely. Every client check (su binaries, Magisk paths, hooking frameworks, debugger, signature mismatch) runs inside a process the attacker controls, so Magisk modules, Frida or a repackaged APK defeat it, while false positives block honest users on custom ROMs. As a **signal**, yes: send cheap checks with requests, and let the server combine them with Play Integrity or key attestation, which are verified off-device. The server then allows, steps up authentication, lowers limits or queues for review.

> [!SENIOR]
> Say what you would measure: how many active users fail each check, and how much fraud correlates with it. A check that blocks 2% of users to stop fraud that a server-side velocity rule already catches is a net loss.

### Q11. How do you keep a third-party API key secret in an Android app?

You cannot: anything in the APK is extractable. So split keys by what they allow. An **identifying** key (Maps, analytics ingestion) can ship if you restrict it on the provider side to your package name and signing certificate, limit allowed APIs and set quotas. An **authorising** key (payments secret, SMS gateway, an AI provider, cloud credentials) never ships; the app calls your backend, which authenticates the user, rate-limits and calls the provider with the secret.

Tools like the Secrets Gradle Plugin keep keys out of version control, which is good hygiene, but they still compile the value into `BuildConfig`. If a key leaks anyway, rotation must be possible without an app release, so the backend proxy pattern also helps operations.

### Q12. What vulnerabilities come from exported components, and how do you audit for them?

An exported activity, service, receiver or provider is a public API for every app on the device. Typical bugs: **intent redirection** (an exported activity forwards an attacker-supplied `Intent`, reaching private components with your identity), privileged services with no permission check, providers vulnerable to SQL injection or path traversal, broadcast receivers that trust extras, and mutable implicit `PendingIntent`s that another app can fill in.

Audit: open the **merged** manifest (libraries add components), list everything exported, and for each ask who should call it. Most should be `exported="false"`. Protect app-to-app channels with a `signature` permission. Validate every extra. Use `FileProvider` with temporary grants instead of exported providers, immutable explicit `PendingIntent`s, and explicit URI grants (Android 18 stops the implicit ones for share and camera intents). Add Android Lint security checks and a CI diff on exported components so new ones get reviewed.

### Q13. What is your WebView security checklist?

Trusted content only, served through `WebViewAssetLoader` on an `https` origin rather than `file://`; file and content access off; JavaScript only when needed, with `WebViewCompat.addWebMessageListener` limited to allowed origins instead of `addJavascriptInterface` (which every loaded page and iframe can call); navigation restricted in `shouldOverrideUrlLoading`, other hosts sent to a Custom Tab; never `proceed()` on SSL errors; no mixed content; Safe Browsing on.

And no WebView for sign-in: use Custom Tabs with PKCE, because a WebView lets the host app read credentials and identity providers block it.

### Q14. How do passkeys work on Android, and why are they phishing-resistant?

A passkey is a WebAuthn key pair. At registration the server sends creation options with a challenge and relying party ID (your domain); Credential Manager asks the user's credential provider (for example Google Password Manager) to create a key pair after a screen-lock check; the public key goes to the server. At sign-in the server sends a challenge; the provider signs it with the private key after local user verification; the server verifies the signature with the stored public key.

Phishing resistance comes from **origin binding**: the credential is scoped to the relying party ID, and Android only lets an app use it if the domain's `assetlinks.json` lists the app's package and signing certificate. A fake site or a repackaged app cannot produce a valid assertion for your domain, and there is no shared secret to type into the wrong place. The server stores only public keys, so a database breach leaks nothing reusable.

Credential Manager unifies passkeys, saved passwords and Sign in with Google in one `getCredential` call, and replaces Smart Lock and the old One Tap APIs.

### Q15. What does R8 obfuscation protect against, and what are the rules for loading code at runtime?

R8 renames classes and members, removes unused code and optimises, so decompiled output is harder to read and fragile hooking scripts break across versions. It does not hide string literals, resources, network endpoints or runtime values, and a debugger or Frida sees everything at runtime. It is a cost increase, not protection for secrets.

Loading code at runtime (downloaded DEX or `.so` files) lets whoever controls that file run code as your app, and Play policy restricts it outside Play Feature Delivery. The platform tightened it: since Android 14 (target 34) dynamically loaded DEX and JAR files must be read-only, and with target 37 native libraries passed to `System.load()` must be read-only too or loading fails with `UnsatisfiedLinkError`. Load only from your private directory, mark files read-only after verifying a signature, and prefer not to do it.

### Q16. How do you stop sensitive data leaking through the UI and system features?

I go through the channels in the "UI and data leaks" table above: `FLAG_SECURE` on windows with card numbers, OTPs or balances (blocks screenshots, recording and the Recents thumbnail); `filterTouchesWhenObscured` and hidden overlays on confirm and payment screens against tapjacking; `SecureTextField` or password input types so keyboards do not learn values; sensitive clipboard flags; private lock-screen notifications; no tokens or PII in logs; backup exclusions.

The one people forget is **third-party SDKs**: crash reporters, analytics and session replay tools capture screens, request bodies and headers. Configure their scrubbing and masking, and review what they send before launch.

### Q17. How would you run a security review for a new payments feature?

I start with a **threat model** on one page: assets (card tokens, account balance, the user's session), actors (thief with the phone, malicious app, network attacker, the user with root, a scripted attacker against the API), entry points (UI, exported components, deep links, the API, push messages) and the worst outcomes.

Then I map controls to OWASP MASVS categories: storage (no PAN on device, tokens via Tink and Keystore), crypto (Keystore keys, no custom crypto), auth (crypto-bound biometric confirmation per payment, passkeys or OAuth with PKCE), network (defaults plus CT, pinning if compliance requires it), platform (no exported components, `FLAG_SECURE`, deep link validation), resilience (Play Integrity on payment endpoints, server-side limits and idempotency keys), privacy (minimal data, Data safety form). Server-side controls get the same review, because the client is not the boundary.

Finally: automated checks in CI (Lint security rules, dependency vulnerability scanning, a diff of the merged manifest), a pentest against the MASTG before launch, and monitoring for abuse signals after launch.

> [!SENIOR]
> The lead-level addition is ownership: who owns the pins and their rotation, who reviews new exported components and SDKs, how secrets are rotated, and how a security fix gets out quickly through the release train and in-app updates.

### Q18. What is changing with post-quantum cryptography on Android, and what should an app team do now?

Android 17 adds hardware-backed ML-DSA (ML-DSA-65 and ML-DSA-87) signing keys in the Keystore on supported devices, through the standard `KeyPairGenerator`, `KeyFactory` and `Signature` APIs, and APK signature scheme v3.2 adds support for signing APKs with ML-DSA alongside classical keys. Android 17 also enables Encrypted Client Hello for apps targeting 37 when the networking library and server support it.

What a team should do now: use ML-DSA for new Keystore signing keys where the hardware supports it, which Google now advises, and a classical key elsewhere. Google names P-384 or RSA 2048+ for older devices. P-256 stays valid, and it is the only curve that StrongBox supports. TLS key exchange upgrades come from the platform and the server.

So first make the server's device-binding and signature verification **algorithm-agile** (store the algorithm with each public key, accept EC and ML-DSA), avoid hard-coding curves in protocols. Then inventory long-lived signing keys and data that must stay confidential for many years ("harvest now, decrypt later"), and register every fingerprint of the app signing keys: Play already gives new apps a hybrid key with ML-DSA by default, and an existing app gets one through a key upgrade.

## Problem solving

### Problem 1: Secure session storage with device binding for a banking app

Requirements: the app stores a refresh token; a copied token must not work from another device; a stolen unlocked phone must not allow transfers without the user; the design must survive app updates and handle key loss gracefully.

#### Solution

Design:

1. **Enrolment** after first login: the server sends a challenge; the app creates an EC P-256 signing key in the Keystore (StrongBox if available) with `setAttestationChallenge`, sends the attestation chain; the server verifies it (Google roots, the extension nearest to the root, hardware security level, locked bootloader, package and signing digest) and stores the public key against the session.
2. **Storage**: the refresh token is encrypted with Tink (keyset wrapped by a Keystore key) in private storage, excluded from backup.
3. **Every token refresh** carries a signature over `(refreshToken hash, timestamp, server nonce)` made with the device key. A copied token without the hardware key is rejected.
4. **Transfers** use a second key that requires `AUTH_BIOMETRIC_STRONG or AUTH_DEVICE_CREDENTIAL` with timeout 0: the app shows `BiometricPrompt` with a `CryptoObject(Signature)`, signs the transfer payload (amount, payee, idempotency key), and the server verifies the signature. A thief with the unlocked phone still needs the user's biometric or PIN for each transfer.
5. **Failure handling**: on `KeyPermanentlyInvalidatedException` or a missing key, delete local session data, sign the user in again and re-enrol. Never crash.

```kotlin
class TransferSigner(private val keyStore: KeyStore, private val alias: String = "transfer_key") {

    fun createKeyIfNeeded() {
        if (keyStore.containsAlias(alias)) return
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true)
            .setUserAuthenticationParameters(
                0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL,
            )
            .build()
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            .apply { initialize(spec) }
            .generateKeyPair()
    }

    /** Returns a Signature to wrap in BiometricPrompt.CryptoObject, or null if the key is missing or invalidated. */
    fun signatureForPrompt(): Signature? = try {
        Signature.getInstance("SHA256withECDSA").apply {
            // A missing key (never created, or removed with the lock screen) also means re-enrolment.
            initSign(keyStore.getKey(alias, null) as? PrivateKey ?: return null)
        }
    } catch (e: KeyPermanentlyInvalidatedException) {
        keyStore.deleteEntry(alias)
        null // caller forces password login and re-enrolment
    }
}
```

Trade-offs: device binding means a new phone always needs a fresh enrolment (usually with a second factor), which support must expect. StrongBox adds latency at enrolment and signing, acceptable for a few operations per session. Everything still relies on server-side checks; the client only proves possession of keys.

### Problem 2: Introduce certificate pinning to an app with 3 million installs without risking an outage

#### Solution

1. **Decide and document**: the default is not to pin, so pin only because the compliance standard requires it; record which domains, which keys, who owns rotation, and how pinning is turned off.
2. **Choose pins**: the SPKI hashes of two key pairs your team generated: the server's, which renewals must reuse, and a backup stored offline. Not the CA's intermediate, because the CA can change it without asking you.
3. **Ship in report-only mode first**: for one or two releases, evaluate pins in an OkHttp network interceptor or event listener without failing the request, and send mismatches to observability tagged with app version, carrier and Wi-Fi or mobile. Wrong or incomplete pins show up here. (Proxies that intercept TLS with a user-installed CA already fail before pinning, unless your config trusts user CAs.)
4. **Enforce with safety valves**: either `<pin-set expiration="...">` about a year ahead, which cannot be switched off remotely, or OkHttp's `CertificatePinner` behind a remote kill switch read from a config channel that is not pinned (or is pinned with a separate key). Do not combine them: the XML pins would ignore the switch. Track pin failure rate per version on the release dashboard with an alert.
5. **Rotation runbook**: before any certificate, key or CA change, the infra team checks the new chain against the shipped pins in CI (a script that fetches the chain from staging and compares hashes). New pins ship at least one release cycle before the server switches.
6. **Raise `targetSdk` to 37** in the same quarter, so Certificate Transparency is enforced by default, and test that every endpoint delivers SCTs.

Trade-off to state: report-only and expiry dates weaken the guarantee for a while, but an outage of every installed version is a worse security outcome (users move to less secure channels) and a business incident.

### Problem 3: Stop promo-code abuse by scripted clients and emulator farms

A referral promo is being abused: thousands of accounts created from emulators and scripts redeem a sign-up bonus.

#### Solution

The fix is mainly server-side, with the app supplying evidence:

- **App**: warm up a Play Integrity standard token provider at app start; on sign-up and redemption, send a token whose `requestHash` is the SHA-256 of the request body. Optionally include passkey creation at sign-up, which makes scripted sign-ups harder.
- **Server policy**: redemption requires `PLAY_RECOGNIZED`, `LICENSED` and `MEETS_DEVICE_INTEGRITY`; reject `MEETS_VIRTUAL_INTEGRITY` only for this promo; use `recentDeviceActivity` to detect one device minting many tokens; use **device recall** bits to mark devices that already claimed the bonus, which survive reinstalls and resets.
- **Graceful degradation**: requests without a token (Play services missing, quota exceeded) go to a manual-review queue or receive the bonus after a delay, instead of failing outright.
- **Other signals**: velocity limits per IP range and payment instrument, phone number verification for payouts, delayed bonus release so fraud can be detected before money leaves.
- **Measure**: run in monitor mode for a week, compare abuse rates and false positives, then enforce.

The key insight for the interviewer is that the app never decides, and that the policy is tuned with data before enforcement.

## Recap

- Threat model first: the platform protects apps from each other and protects a locked phone; the device owner and scripted clients are stopped only by server-side enforcement.
- The Keystore keeps keys in KeyMint (TEE) or StrongBox; authorisations such as user authentication are enforced in hardware; keys are never backed up and can disappear, so always have a recovery path.
- `security-crypto` is deprecated: use Tink with a Keystore-wrapped keyset (envelope encryption) or DataStore with `datastore-tink`, with associated data and backup exclusions.
- Key attestation proves a key lives in secure hardware on a verified device; verifiers read the extension nearest to the root, and must trust both the old and the 2026 P-384 Google roots (plus the ML-DSA root for post-quantum keys).
- Network security config: no cleartext (target 28+), no user CAs (target 24+), CT on by default for target 37, debug trust only in `<debug-overrides>`.
- By default don't pin: CT covers much of the risk, and CAs are changing their keys. If a rule demands it, pin keys you control plus a backup, with an expiration, an owner and a way to turn it off.
- Play Integrity tokens are verified on the server with per-action policy; standard requests by default; roll out in monitor mode; root detection is a signal, never a gate.
- Audit exported components, use signature permissions, immutable `PendingIntent`s and `FileProvider`; harden WebViews with `WebViewAssetLoader` and origin-restricted message listeners.
- Nothing in the APK is secret; R8 only raises cost; authorising keys live behind your backend.
- Crypto-bound `BiometricPrompt`, passkeys through Credential Manager and OWASP MASVS give you the vocabulary for a senior security discussion.
