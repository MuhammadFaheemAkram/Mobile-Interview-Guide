---
title: React Native Security
summary: The React Native threat model from first principles, what is really inside a Hermes bundle, secure storage with Keychain and Keystore, secrets and API keys, certificate and public-key pinning, obfuscation limits, jailbreak and root detection, App Attest and Play Integrity, deep links, WebViews, OTA update signing, supply chain risk and the OWASP MASVS v2 mapping.
level: senior
tags: [react-native, security, keychain, keystore, secure-store, pinning, hermes, obfuscation, jailbreak, app-attest, play-integrity, deep-links, webview, masvs, supply-chain]
checked: 2026-12-23
---

## Overview

On a rooted Android phone with the store version of the app and the `sqlite3` tool, a colleague types two commands:

```text
# cd /data/data/com.example.wallet/databases
# sqlite3 RKStorage "select * from catalystLocalStorage"
refreshToken|eyJhbGciOiJSUzI1NiIsInR5cCI6...
```

The line that saved this token had passed review: `await AsyncStorage.setItem('refreshToken', token)`. The argument was that AsyncStorage is private to the app. It is, as long as the system keeps other apps out, but the value is still plain text in a database file (AsyncStorage 3 uses other names for the file and the table). Whoever gets the file can use the session from a laptop until the server ends it.

Everything you know about iOS and Android security still applies here. React Native adds a JavaScript bundle inside the binary that can be replaced over the air, a large npm dependency tree that runs code at install and build time, and a habit of putting configuration into JavaScript, where anyone can read it.

The most important idea is: **the client is not a trust boundary**. Anything that ships inside the app belongs to whoever holds the device. Client security protects the user's data on the device and in transit, raises the cost of attacks, and gives the server signals. Authorisation decisions live on the server.

Two other wrong beliefs are common: that Hermes bytecode hides secrets, and that `.env` files keep API keys private. A senior answer corrects them, then talks about threat models, pinning trade-offs, attestation, OTA signing and the supply chain.

Storage libraries, environment configuration and update channels each have their own topic.

> [!NOTE]
> **Coming from Flutter or iOS:** the platform side is what you already know: the same Keychain, Secure Enclave and ATS. The application layer differs. A Flutter release build ships Dart compiled to machine code, which is harder (not impossible) to read. A React Native release build ships Hermes bytecode, with a readable string table and public decompilers. Treat the JS bundle like a web page's source.

## How it works under the hood

### Start with a threat model

A threat model answers four questions: what are we protecting, from whom, how could they get it, and what does it cost us if they do. For a typical React Native app the assets and attackers look like this:

| Asset | Attacker | Typical attack | Main defence |
| --- | --- | --- | --- |
| User session (access and refresh tokens) | Malware, someone with a stolen or unlocked device, backups | Read from plain storage, logs or backups | Keychain or Keystore, short-lived tokens, server-side revocation |
| Data in transit | Attacker on the network, corporate proxy, malicious Wi-Fi | Man-in-the-middle with a rogue CA certificate | TLS everywhere, ATS and network security config, optional pinning |
| Business logic and API surface | Competitors, fraudsters, bot operators | Read the bundle, replay requests, script the API | Server-side checks, rate limits, attestation, no secrets in the client |
| Premium features, fraud controls | Users who patch the app | Modify the bundle, hook functions with Frida | Server decides entitlements, integrity signals, anti-tampering for high-value apps |
| The app itself | Supply chain attacker | Malicious npm package, compromised CI, hijacked OTA channel | Lockfiles, review, signed builds, signed OTA updates |

Being explicit about the attacker changes the answer. Pinning helps against a network attacker, and does nothing against someone who owns the device. Obfuscation slows a reverse engineer, and does nothing for a user whose token sits in plain text in a backup.

### What is inside a release build

When you build for release, Metro bundles all your JavaScript and dependencies into one file. With Hermes (the default engine, Hermes V1 since React Native 0.84), the build then compiles that file ahead of time into **Hermes bytecode** (HBC). The bytecode ends up in the app package:

- Android: `assets/index.android.bundle` inside the APK or AAB.
- iOS: `main.jsbundle` inside the `.app` bundle.

```mermaid
flowchart LR
  A["TypeScript source"] --> B["Metro bundle"]
  B --> C["hermesc compiler"]
  C --> D["Hermes bytecode file"]
  D --> E["APK or IPA"]
  E --> F["Attacker unzips the package"]
  F --> G["strings and disassembler"]
```

Anyone can download an APK (or decrypt an IPA from a jailbroken device), unzip it and look at that file. Three things are immediately visible:

1. **The string table.** Every string literal in your code (API base URLs, keys, feature flag names, error messages, GraphQL queries) is stored in a table. Running `strings` on the file shows most of them in seconds.
2. **Function and property names.** Local variable names are gone, but the names of functions, classes and object properties survive.
3. **The program logic.** Tools such as `hermes-dec` disassemble the bytecode and produce pseudo-code. In 2026 some community decompilers go further and rebuild loops, conditions, classes and async functions as readable JavaScript. Tools can lag behind new bytecode versions, which is a delay, not protection.

The conclusion is not "React Native is insecure". Native binaries are also readable with Ghidra, Hopper or jadx. The conclusion is that **the bundle cannot hold secrets**, and any check that runs only on the client can be removed.

### Secrets: what can and cannot ship

A **secret** is something that grants access by itself: a payment provider's secret key, an admin API token, a signing key, a database password. Secrets never ship in a mobile app, in any form. A **public identifier** is something designed to be public: a Firebase config, a Stripe publishable key, a Sentry DSN, a Maps API key. Public identifiers can ship, and you protect them with **restrictions on the provider side** (bundle ID or package name and signing certificate restrictions, API restrictions, quotas).

Common mistakes:

- Putting keys in `.env` and using `react-native-config` or Expo's `EXPO_PUBLIC_` variables. These are build-time inlining tools. `EXPO_PUBLIC_` variables are replaced into the bundle as string literals; `react-native-config` also writes values into native resources. Both are configuration mechanisms, not secret stores.
- "Encrypting" a key in the bundle. The decryption key and code are in the same bundle, so this is obfuscation with extra steps.
- Fetching a secret from your server at launch and caching it. The attacker just reads it from memory or from the network after bypassing pinning.

The fix is architectural: put a **backend for frontend** or a thin proxy in front of third-party APIs that need secrets, authenticate the user to your backend, and let the backend call the third party. The client holds only a user-scoped, short-lived token.

> [!TRAP]
> "We use Hermes, so the bytecode hides our API key." Hermes bytecode keeps string literals in a readable table. `strings index.android.bundle | grep -oiE '.{0,40}key.{0,40}'` is often enough (the literals sit in a few very long lines, so print only the surroundings). Bytecode is a performance feature (faster startup, less parsing), not a security feature.

### Storage: where sensitive data lives

React Native has no secure storage of its own. You pick a library that wraps the platform's secure storage:

| Storage | Backed by | Encrypted at rest | Use for |
| --- | --- | --- | --- |
| AsyncStorage | Files or SQLite in the app sandbox | Only by the OS file encryption, normally open from the first unlock after a restart | Non-sensitive preferences, cache |
| MMKV | Memory-mapped files | Optional, with a key you supply | Fast non-sensitive state, or sensitive data if the key itself lives in the Keychain or Keystore |
| `expo-secure-store` | iOS Keychain; Android Keystore-protected encrypted storage | Yes | Tokens, small secrets, with optional biometric requirement |
| `react-native-keychain` | iOS Keychain; Android Keystore with several storage options | Yes | Tokens and credentials with fine-grained access control (biometry, passcode, current biometric set) |
| SQLite with SQLCipher | Encrypted database file | Yes, with a key you supply | Large sensitive datasets (health, field records) |

Key points that interviewers probe:

- **The Keychain and Keystore protect data at rest and bind keys to the device.** On iOS, use an accessibility class such as `WhenUnlockedThisDeviceOnly` for tokens so they are not readable while the device is locked and do not migrate to a new device through a backup. On Android, Keystore keys can be hardware-backed (TEE or StrongBox) and are not exportable.
- **Keychain items survive app deletion on iOS.** A reinstalled app can find the previous user's refresh token. Many apps clear the Keychain on the first launch after install, detected with a flag in non-Keychain storage.
- **Do not store large blobs in the Keychain.** Store a symmetric key in the Keychain or Keystore and encrypt the large data with it (MMKV encryption key, SQLCipher key).
- **Backups.** On Android, `android:allowBackup` and backup rules decide whether app files go to the cloud or to `adb backup` style extraction. Exclude sensitive files or disable backup for apps that hold sensitive data.

### Authentication on mobile

The modern mobile pattern is OAuth 2.0 with **Authorization Code and PKCE**, run in the **system browser** (`ASWebAuthenticationSession` on iOS, Custom Tabs on Android) through a library such as `expo-auth-session` or `react-native-app-auth`. The system browser keeps the user's password out of your app, shares the browser's sign-in state, and is what identity providers expect. Embedded WebViews for login are discouraged: the app can read everything the user types.

Then:

- Keep the **access token** short-lived (minutes) and in memory where possible.
- Keep the **refresh token** in secure storage, rotate it on every use (refresh token rotation), and let the server revoke it.
- Serialise token refresh so that ten parallel 401 responses trigger one refresh, not ten (covered in the Networking and API Layer topic).
- Consider passkeys for passwordless sign-in. They are phishing-resistant because the credential is bound to your domain.

### Biometrics: a gate or a key

There are two ways to "protect with Face ID":

1. **Boolean gate.** Call `LocalAuthentication.authenticateAsync()` and, if it returns `success: true`, read the token from storage. An attacker with Frida hooks the function to return success. The token was readable all along.
2. **Key-bound access.** Store the secret with an access control that requires biometry (`requireAuthentication: true` in `expo-secure-store`, `'biometry'` from SDK 59, which is in beta, or an access control such as `BIOMETRY_CURRENT_SET` in `react-native-keychain`). The operating system releases the item only after a successful biometric check, inside the Secure Enclave or Keystore. Hooking JavaScript does not help, because the data never left the secure hardware without the check.

For high-value actions (payments, changing a payout account) the strongest pattern is a **server challenge signed by a hardware-backed key** that requires biometry. The server verifies the signature with the public key registered at enrolment. This also proves the request came from the enrolled device.

> [!TRAP]
> "We check Face ID before showing the wallet, so the token is protected." If the check returns a boolean to JavaScript and the token sits in storage that does not require authentication, the check is cosmetic. Bind the secret to biometry at the storage layer.

### Data in transit: TLS, ATS and network security config

React Native's `fetch` and `XMLHttpRequest` (and so axios) run on the platform stacks: `NSURLSession` on iOS and OkHttp on Android. So platform transport rules apply:

- **iOS App Transport Security** blocks plain HTTP and weak TLS by default. Exceptions go in `Info.plist`. A blanket `NSAllowsArbitraryLoads` is a review flag and a real risk.
- **Android network security config** (`res/xml/network_security_config.xml`) blocks cleartext by default since Android 9 (API 28) and controls which certificate authorities are trusted. Since Android 7, user-installed CAs are not trusted by apps unless the config says so. To use proxy tools in debug builds, trust user CAs inside `<debug-overrides>`, which the system ignores when the app is not debuggable; never add them to the base config.

### Certificate and public-key pinning

Normal TLS trusts any certificate signed by any CA in the device's trust store. **Pinning** adds a check: the server's certificate chain must contain a key you expect. It defends against a rogue or compromised CA and against a user-installed proxy CA on that device.

Pin the **public key** (the SHA-256 hash of the Subject Public Key Info, SPKI), not the whole certificate, because a certificate can be renewed with the same key. Always ship **at least two pins**: the current key and a backup key whose private half is stored offline. Don't pin a CA's root or intermediate keys, because the CA can change them without asking you.

Options in React Native:

| Option | How | Notes |
| --- | --- | --- |
| `react-native-ssl-public-key-pinning` | JS API that configures TrustKit on iOS and OkHttp `CertificatePinner` on Android | Pins `fetch` and `XMLHttpRequest` (axios included); requires at least two pins per domain on iOS; supports `includeSubdomains`, `expirationDate` and an error listener; works with Expo development and production builds, not Expo Go |
| iOS `NSPinnedDomains` in `Info.plist` | Declarative, iOS 14 and later | Applies to `URLSession`, so it covers React Native networking with no library |
| Android `<pin-set>` in network security config | Declarative, with an `expiration` date | Enforced by the platform TLS stack used by OkHttp |
| A custom native module | `URLSessionDelegate` or OkHttp `CertificatePinner` written yourself | Full control, more code to maintain |

Two traps specific to React Native:

- Pinning covers only traffic that goes through the platform stack your configuration touches. Native SDKs (analytics, payments, maps) that bring their own HTTP clients are **not** pinned by a JS library. WebViews are not pinned either. Expo replaces the global `fetch` with its own implementation since SDK 56, and the library's README does not mention it, so prove coverage with a deliberately wrong pin on both platforms.
- With Expo development builds, the dev client's network inspector can interfere with pinning on iOS; test pinning in a release-like build.

**Should you pin at all?** By default, no. Pinning protects against a narrow but real threat, and it can **brick the app** if your server key changes without a matching release. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. Many large apps now rely on standard validation instead, helped by Certificate Transparency, which Apple platforms enforce for publicly trusted certificates and Android enables by default for apps targeting Android 17. A senior answer: rely on TLS plus ATS and network security config. If a rule or a contract demands pinning, as in some banking and enterprise apps, pin public keys you control with a backup, set an expiry so an old app fails open rather than failing forever, monitor pin failures, and have a runbook for rotation and for turning it off.

> [!WARNING]
> Pinning does not stop someone who controls the device. With a rooted or jailbroken phone, Frida scripts disable pinning in one command. Pinning protects honest users on hostile networks; it is not anti-reverse-engineering.

### Obfuscation and code protection

Layers you can add, from cheapest to most expensive:

1. **Minification** shortens names, but Metro skips it for Hermes, and bytecode keeps no local variable names anyway.
2. **Hermes bytecode** removes the original source and comments. Readable with tools, but less pleasant than plain JavaScript.
3. **R8** on Android shrinks and obfuscates Kotlin and Java code (`minifyEnabled true`). It does nothing for the JS bundle.
4. **JavaScript obfuscators** (for example `javascript-obfuscator` run through a Metro transformer) rename properties, encode strings and flatten control flow. They cost bundle size and runtime speed, and can break code that relies on property names, reflection or `Function.prototype.name`.
5. **Commercial protection** (Jscrambler, Guardsquare, Appdome, Talsec's freeRASP and others) combines obfuscation, integrity checks, anti-debugging and hooking detection, often applied as a post-build step.

Obfuscation raises the cost of reading and changing your code. It never makes a client-side secret safe, and it never replaces a server-side check. Use it when the business case is clear: fraud-sensitive apps, DRM, games with economies, apps that are frequently cloned.

### Jailbreak and root detection

Detection libraries (for example `jail-monkey`, or the runtime protection in freeRASP) look for signs: `su` binaries, Cydia or Sileo paths, writable system partitions, Magisk artifacts, debuggers, hooking frameworks, emulators, mock locations.

Every such check runs on a device the attacker controls, so every check can be hidden or hooked away. Their value is:

- **Raising the bar** for casual attackers and stopping accidental exposure.
- **Producing a signal** you send to the server, which combines it with other signals for risk scoring.

Policy matters more than the check. Blocking every rooted device angers legitimate power users and is trivially bypassed by attackers. Common policies: warn and continue for low-risk apps; disable high-risk features (payments, payouts) for high-risk apps; step up authentication instead of refusing.

### App Attest and Play Integrity

Platform attestation moves the decision to the server and to Apple or Google, which is much harder to fake than a local check:

- **iOS App Attest** (part of DeviceCheck) generates a hardware-backed key in the Secure Enclave, has Apple attest that the key belongs to a genuine instance of your app on a genuine device, and then lets the app sign **assertions** over request data. Your server verifies the attestation once and each assertion afterwards.
- **Android Play Integrity API** (the replacement for the SafetyNet Attestation API, which Google shut down in January 2025) returns a signed verdict about the app (recognised by Play, not tampered), the device (meets integrity requirements) and the account (licensed). Your server decrypts and checks the verdict, including a request hash or nonce you supplied.

In React Native you call these through a native module: either a maintained library you have audited, or a small Turbo Native Module or Expo module of your own (covered in the Turbo Native Modules in Practice topic). The important parts are on the server: nonce handling, replay protection, verdict policy and graceful degradation when the attestation service is unavailable.

```mermaid
sequenceDiagram
  participant App as RN app
  participant Native as Native module
  participant API as Your server
  participant Vendor as Apple or Google
  App->>API: request a one-time challenge
  API-->>App: challenge
  App->>Native: attest or request integrity token with challenge
  Native->>Vendor: platform attestation
  Vendor-->>Native: signed token or attestation object
  Native-->>App: token
  App->>API: sensitive request plus token
  API->>API: verify signature, challenge, app identity, verdict
  API-->>App: allow, step up or deny
```

### Platform surfaces: deep links, WebViews, clipboard, screenshots

**Deep links.** A custom URL scheme (`myapp://`) can be registered by any app, so a malicious app can intercept or forge links. Prefer **Universal Links** on iOS and **verified Android App Links**, which are tied to your domain through `apple-app-site-association` and `assetlinks.json`. Whatever the transport, treat every incoming link as untrusted input:

- Parse with `URL`, allow-list hosts and paths, validate parameters with a schema.
- Never perform a state-changing action (transfer money, change email, accept an invite) directly from a link. Navigate to a screen that shows what will happen and asks for confirmation, and require authentication.
- Never pass a link parameter straight into a WebView URL, an `eval`-like API, a file path or an OAuth redirect.

**WebViews** (`react-native-webview`) are a browser inside your app with a bridge back to your code:

- Restrict navigation with `originWhitelist` and `onShouldStartLoadWithRequest`. The whitelist is only a prefix match (`https://help.example.com` also lets `https://help.example.com.evil.com` through), so compare the exact origin in the callback.
- Treat every `onMessage` payload as untrusted; check `event.nativeEvent.url` and validate the message shape.
- Do not inject tokens into pages you do not control. If a page needs auth, use a short-lived, scoped token.
- On Android, keep file access off unless you need it (`allowFileAccess`, `allowFileAccessFromFileURLs`, `allowUniversalAccessFromFileURLs`).

**Screenshots and the app switcher.** On Android, `FLAG_SECURE` blocks screenshots, screen recording and the recent-apps thumbnail for a window. iOS has no official API to block screenshots (libraries use a secure text field trick), but you can cover sensitive content when the app goes to the background (the app switcher snapshot) and react to screen capture. In Expo, `expo-screen-capture` exposes prevention and detection APIs.

**Clipboard and keyboard.** Avoid copying secrets to the clipboard; if you must (a one-time recovery code), clear it after a short time. Mark password fields with `secureTextEntry` and set `autoComplete` and `textContentType` correctly so password managers work and keyboards do not learn the value.

### Logging hygiene

In release builds, `console.log` is not free and not private: on Android its output goes to logcat under the `ReactNativeJS` tag, and on iOS to the system log. Logs often contain tokens, request bodies and personal data. Strip `console.*` in release (a Babel plugin such as `babel-plugin-transform-remove-console`, or a logger wrapper that is a no-op in production), and scrub crash and analytics payloads before they leave the device (covered in the Observability and Release Quality topic).

### OTA updates: a new code delivery channel

Over-the-air updates replace the JavaScript bundle without a store release. That is a powerful delivery tool and a powerful attack surface: whoever can publish to your update channel can run code on every device. Defences:

- **Code signing for updates.** `expo-updates` supports end-to-end code signing: you generate a key pair, the app embeds the certificate, the update is signed in CI, and the device rejects updates whose signature does not verify.
- **Least privilege for publishing.** Only CI can publish to production channels, with protected branches and required reviews; personal tokens cannot.
- **Store policy.** Apple's guidelines allow downloaded interpreted code only if it does not change the app's primary purpose or create a store-like experience. OTA is for fixes and tuning, not for shipping a different app.

### Supply chain

A React Native app commonly has more than a thousand transitive npm packages, plus CocoaPods or Swift packages and Gradle dependencies. Install scripts run on developer machines and CI with full access. In September 2025, widely used npm packages (including `chalk` and `debug`) were briefly published with malicious code after a maintainer was phished, and a self-propagating worm spread through other packages shortly after. Senior practices:

- Commit lockfiles and install with `npm ci`, `yarn install --immutable` or `pnpm install --frozen-lockfile` in CI.
- Review new dependencies (maintainers, downloads, install scripts, native code) and prefer fewer, well-maintained libraries.
- Use automated scanning (Dependabot or Renovate, `npm audit`, tools that flag suspicious install scripts) and delay adopting brand-new versions for a few days where your tooling supports it.
- Keep CI secrets scoped and short-lived; build signing keys in a managed service or secure CI storage, never in the repository.
- Generate an SBOM for compliance-heavy clients.

### OWASP MASVS v2 mapping

The **OWASP Mobile Application Security Verification Standard** is the reference checklist for mobile security. Version 2.0 (2023) simplified it into control groups and moved the old L1, L2 and R levels into the testing guide (MASTG) as profiles. Version 2.1 (January 2024) added the privacy group. The current groups and what they mean for React Native:

| Group | Controls | React Native meaning |
| --- | --- | --- |
| MASVS-STORAGE | 2 | Secure storage for sensitive data, no leaks to logs, backups or the clipboard |
| MASVS-CRYPTO | 2 | Platform crypto or vetted libraries, keys in Keychain or Keystore, no hard-coded keys |
| MASVS-AUTH | 3 | Server-side auth, OAuth with PKCE, biometrics bound to keys, step-up for sensitive actions |
| MASVS-NETWORK | 2 | TLS everywhere, ATS and network security config, pinning only where a rule demands it |
| MASVS-PLATFORM | 3 | Safe deep links and IPC, WebView hardening, protecting sensitive UI |
| MASVS-CODE | 4 | Up-to-date platform and dependencies, input validation, safe update mechanism |
| MASVS-RESILIENCE | 4 | Integrity, anti-tampering, anti-static and anti-dynamic analysis (for high-risk apps) |
| MASVS-PRIVACY | 4 | Data minimisation, no unnecessary identification, transparency, user control over data |

Use it to structure a security review or answer "how would you assess this app". Map the app to a profile, then check each control, rather than listing random techniques.

## Code examples

### A token store backed by the Keychain and Keystore

```typescript
// auth/tokenStore.ts
import * as SecureStore from 'expo-secure-store';

const REFRESH_KEY = 'auth.refreshToken';

// Access tokens live in memory only. They are short-lived and re-obtained on launch.
let accessToken: string | null = null;

export const tokenStore = {
  getAccessToken(): string | null {
    return accessToken;
  },

  setAccessToken(token: string | null): void {
    accessToken = token;
  },

  async saveRefreshToken(token: string): Promise<void> {
    await SecureStore.setItemAsync(REFRESH_KEY, token, {
      // Readable only while the device is unlocked, never restored to another device.
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  },

  async readRefreshToken(): Promise<string | null> {
    return SecureStore.getItemAsync(REFRESH_KEY);
  },

  async clear(): Promise<void> {
    accessToken = null;
    await SecureStore.deleteItemAsync(REFRESH_KEY);
  },
};
```

### Clearing stale Keychain items after a reinstall

```typescript
// auth/firstLaunch.ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import { tokenStore } from './tokenStore';

const INSTALL_MARKER = 'app.installMarker';

// AsyncStorage is deleted with the app; the iOS Keychain is not.
// If the marker is missing, this is a fresh install, so wipe anything the Keychain kept.
// Adding this to an app that is already live? Existing users have no marker either: first check
// for another key the old versions wrote, or the update signs everyone out.
export async function clearKeychainOnFreshInstall(): Promise<void> {
  const marker = await AsyncStorage.getItem(INSTALL_MARKER);
  if (marker === null) {
    await tokenStore.clear();
    await AsyncStorage.setItem(INSTALL_MARKER, String(Date.now()));
  }
}
```

### A secret that requires biometrics at the storage layer

```typescript
// security/biometricVault.ts
import * as SecureStore from 'expo-secure-store';

const VAULT_KEY = 'vault.paymentSecret';

// The OS shows the biometric prompt and releases the value only on success.
// Hooking JavaScript cannot skip this, because the check happens in secure hardware.
export async function saveVaultSecret(secret: string): Promise<void> {
  await SecureStore.setItemAsync(VAULT_KEY, secret, {
    requireAuthentication: true, // from SDK 59 (beta): 'biometry'
    authenticationPrompt: 'Confirm to unlock payments',
    keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
  });
}

export async function readVaultSecret(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(VAULT_KEY, {
      requireAuthentication: true,
      authenticationPrompt: 'Confirm to unlock payments',
    });
  } catch {
    // The prompt failed: user cancelled, or too many attempts. The value is still stored.
    // (If biometrics changed, the key is invalidated and getItemAsync resolves with null.)
    return null;
  }
}
```

### Public-key pinning with a JS API

```typescript
// network/pinning.ts
import {
  addSslPinningErrorListener,
  initializeSslPinning,
  isSslPinningAvailable,
} from 'react-native-ssl-public-key-pinning';
import { reportSecurityEvent } from '../observability/security';

export async function enablePinning(): Promise<void> {
  if (!isSslPinningAvailable()) {
    // For example in Expo Go, where the native module is not present.
    return;
  }

  await initializeSslPinning({
    'api.example.com': {
      includeSubdomains: false,
      publicKeyHashes: [
        // Current leaf key (base64 SHA-256 of the SPKI).
        'CLOmM1/OXvSPjw5UOYbAf9GKOxImEp9hhku9W90fHMk=',
        // Backup key held offline, ready for rotation.
        'hxqRlPTu1bMS/0DITB1SSu0vd4u/8l8TjPgfaAp63Gc=',
      ],
      // After this date the app stops enforcing pins instead of failing forever.
      expirationDate: '2027-12-31',
    },
  });

  // Pin failures are a security signal and an outage signal: report both.
  addSslPinningErrorListener((error) => {
    reportSecurityEvent('pin_failure', { host: error.serverHostname });
  });
}
```

### Declarative pinning on Android

```xml
<!-- android/app/src/main/res/xml/network_security_config.xml -->
<network-security-config>
  <!-- No cleartext anywhere. Debug builds load the bundle from Metro over HTTP, so give them
       their own copy in src/debug/res/xml that permits it. -->
  <base-config cleartextTrafficPermitted="false" />

  <domain-config>
    <domain includeSubdomains="false">api.example.com</domain>
    <pin-set expiration="2027-12-31">
      <pin digest="SHA-256">CLOmM1/OXvSPjw5UOYbAf9GKOxImEp9hhku9W90fHMk=</pin>
      <pin digest="SHA-256">hxqRlPTu1bMS/0DITB1SSu0vd4u/8l8TjPgfaAp63Gc=</pin>
    </pin-set>
  </domain-config>

  <!-- Debug builds may trust user CAs for proxy tools. This block is ignored in release. -->
  <debug-overrides>
    <trust-anchors>
      <certificates src="user" />
    </trust-anchors>
  </debug-overrides>
</network-security-config>
```

### Validating a deep link before navigating

```typescript
// linking/parseDeepLink.ts
import { z } from 'zod';

// Compare origins, not hostnames: React Native's own URL class parses `hostname` loosely and
// reads https://evil.com\@example.com/ as example.com.
const ALLOWED_ORIGINS = new Set(['https://example.com', 'https://www.example.com']);

const orderParams = z.object({
  orderId: z.string().regex(/^[A-Z0-9]{8,20}$/),
});

export type DeepLinkTarget =
  | { kind: 'order'; orderId: string }
  | { kind: 'home' };

// Every link is untrusted input. Unknown or malformed links fall back to home.
export function parseDeepLink(raw: string): DeepLinkTarget {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'home' };
  }

  if (!ALLOWED_ORIGINS.has(url.origin)) {
    return { kind: 'home' };
  }

  const match = url.pathname.match(/^\/orders\/([^/]+)$/);
  if (match) {
    const parsed = orderParams.safeParse({ orderId: match[1] });
    if (parsed.success) {
      // The screen loads the order with the user's session and shows it.
      // It never performs an action (cancel, pay) straight from the link.
      return { kind: 'order', orderId: parsed.data.orderId };
    }
  }
  return { kind: 'home' };
}
```

### A hardened WebView

```tsx
// components/HelpCentreWebView.tsx
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { Linking } from 'react-native';

const HELP_ORIGIN = 'https://help.example.com';

type HelpMessage = { type: 'openTicket'; ticketId: string };

// startsWith would also accept https://help.example.com.evil.com, so compare origins.
function isHelpOrigin(url: string): boolean {
  try {
    return new URL(url).origin === HELP_ORIGIN;
  } catch {
    return false;
  }
}

function isHelpMessage(value: unknown): value is HelpMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'openTicket' &&
    typeof (value as { ticketId?: unknown }).ticketId === 'string'
  );
}

export function HelpCentreWebView({ onOpenTicket }: { onOpenTicket: (id: string) => void }) {
  const onShouldStartLoad = (request: ShouldStartLoadRequest): boolean => {
    if (isHelpOrigin(request.url)) return true;
    // Other web pages open in the system browser, outside our bridge.
    if (request.url.startsWith('https://')) Linking.openURL(request.url).catch(() => {});
    return false;
  };

  const onMessage = (event: WebViewMessageEvent) => {
    // Only trust messages from our own origin, and only known shapes.
    if (!isHelpOrigin(event.nativeEvent.url)) return;
    let data: unknown;
    try {
      data = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (isHelpMessage(data)) onOpenTicket(data.ticketId);
  };

  return (
    <WebView
      source={{ uri: `${HELP_ORIGIN}/app` }}
      // A prefix match; the library itself passes URLs outside it to Linking.
      originWhitelist={[HELP_ORIGIN]}
      onShouldStartLoadWithRequest={onShouldStartLoad}
      onMessage={onMessage}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
    />
  );
}
```

### Signed OTA updates with Expo

```json
{
  "expo": {
    "updates": {
      "url": "https://u.expo.dev/your-project-id",
      "codeSigningCertificate": "./certs/certificate.pem",
      "codeSigningMetadata": {
        "keyid": "main",
        "alg": "rsa-v1_5-sha256"
      }
    }
  }
}
```

The private key stays in CI secrets. The device embeds the certificate and refuses any update whose signature does not verify, so a leaked publishing token alone cannot push code.

## Pitfalls and interview traps

> [!TRAP]
> "Our API key is safe because it is in `.env`." Build-time variables are inlined into the bundle or into native resources. If the client can use it, the client contains it. Move real secrets to a server and restrict public keys on the provider side.

> [!TRAP]
> "AsyncStorage is fine for tokens because the app is sandboxed." The sandbox stops other apps on a normal device. It does not stop Android backups, forensic extraction, rooted devices or a token that outlives the session. Tokens go in the Keychain or Keystore.

> [!TRAP]
> "Pinning makes our API impossible to reverse engineer." Pinning stops a network attacker. Anyone who owns the device disables it with Frida, then watches every request. Protect the API with server-side auth, rate limiting and attestation.

> [!TRAP]
> "We pinned the leaf certificate." When the certificate renews, every installed app fails to connect until users update. By default don't pin. If a rule demands it, pin SPKI hashes of keys you control, include a backup key, set an expiry and keep a rotation runbook.

> [!TRAP]
> "Biometric login means the token is protected." Only if the storage item requires biometry. A JavaScript `if (success)` gate is bypassed by hooking one function.

> [!TRAP]
> "Root detection blocks attackers." It blocks honest users with rooted phones. Attackers hide root. Use detection as a signal for the server and a reason to step up, not as a wall.

> [!WARNING]
> `console.log` in release builds writes to logcat on Android. A log line with a request body can leak tokens and personal data to any tool with log access. Strip logs in release and scrub crash payloads.

> [!WARNING]
> Native SDKs make their own network calls. A JS pinning library does not cover them, and neither does it cover WebView traffic. List every network client when you claim "all traffic is pinned".

> [!TRAP]
> "Custom URL schemes are safe because only our app registers them." Any app can register the same scheme. Use Universal Links and verified App Links, and validate every link as untrusted input.

> [!SENIOR]
> A senior answer starts with the threat model and the data classification, says what each control defends against and what it does not, and puts trust decisions on the server. It also covers operations: pin rotation, incident response for a leaked key, who can publish OTA updates, and how dependencies are reviewed.

## Interview questions

### Q1. Is a React Native app less secure than a native app?

Not inherently. The operating system protections are the same: the sandbox, code signing, the Keychain and Keystore, ATS, network security config. Security comes from how you use them.

The differences are practical. The JavaScript bundle is easier to read than compiled Swift or Kotlin, even as Hermes bytecode, because the string table is plain and decompilers exist. The npm dependency tree is large and runs code at install time, which widens the supply chain. OTA updates add a code delivery channel that must be protected. And React Native teams often come from the web and bring habits like `.env` files and `localStorage`-style storage.

So my answer is: same platform, different risk profile. I would never put secrets or trust decisions in the client in either stack, and in React Native I pay extra attention to bundle contents, dependency hygiene and OTA signing.

### Q2. Does Hermes bytecode protect our code and secrets?

No. Hermes compiles JavaScript to bytecode ahead of time for startup speed and lower memory, not for secrecy. String literals sit in a string table that `strings` reveals, many property and function names survive, and tools such as `hermes-dec` disassemble the bytecode and produce pseudo-code. Newer decompilers even rebuild loops and conditions as readable JavaScript. They can lag behind new bytecode versions, which slows people down but is not protection.

So anything in the bundle is public: URLs, keys, flag names, GraphQL documents, business rules. If something must stay secret, it stays on the server. If the business wants to slow down cloning or tampering, we can add obfuscation and runtime protection, with eyes open about the cost.

### Q3. Where would you store an OAuth refresh token in React Native, and why?

In the platform's secure storage through a library: `expo-secure-store` or `react-native-keychain`. On iOS that is the Keychain, on Android a value encrypted with a Keystore key that can be hardware-backed. I choose a this-device-only accessibility class, so the token does not move to another device in a backup. If only the open app refreshes the session, that is when-unlocked. If a background task does, it has to be after-first-unlock, or the refresh fails on a locked phone.

The access token I keep in memory, because it is short-lived and can be re-obtained with the refresh token at launch. I also rotate refresh tokens on every use so the server can detect reuse, clear Keychain items on the first launch after a reinstall on iOS, and clear everything on logout. Not AsyncStorage, not MMKV without a Keystore-held key, never logs.

### Q4. Our app needs a third-party API that requires a secret key. How do you call it from the app?

You don't, not directly. Any key in the client can be extracted, so I put a small backend endpoint in front of the third-party API. The app authenticates the user to our backend with its normal session; the backend holds the secret, enforces per-user rate limits and authorisation, and calls the third party.

If the provider offers a public or publishable key designed for clients (Stripe publishable keys, Maps keys, Firebase config), the client can hold that, and I lock it down on the provider side: restrict it to our bundle ID and package name plus signing certificate, limit the enabled APIs and set quotas and alerts. For high-abuse endpoints I add App Attest and Play Integrity so the backend can tell our genuine app from a script.

### Q5. Should our app use certificate pinning?

By default no. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security.

Pinning defends against interception through a rogue or compromised certificate authority, or a proxy CA installed on that device. It does not stop a device owner, who can disable it with Frida.

The cost is operational risk: if the server key changes and the app does not know the new pin, every installed version fails to connect, and you cannot fix it without a store release. So I pin only if a rule or a contract demands it, for example in banking. Then I pin SPKI hashes of keys we control, with at least one backup key whose private part is stored offline, set an expiry so very old builds fail open instead of failing forever, monitor pin failures, and agree with the backend and security teams how we rotate and how we turn it off.

Otherwise I rely on TLS, ATS, Android's network security config, plus the Certificate Transparency checks that Apple platforms enforce and Android 17 turns on by default for apps that target it.

### Q6. How would you implement pinning in a React Native app?

Three realistic options. The declarative way: `NSPinnedDomains` in `Info.plist` on iOS 14 and later, which applies to `URLSession` and therefore to React Native's networking, and a `<pin-set>` with an expiration in Android's network security config, which OkHttp respects through the platform TLS stack. No library, and it works for most native SDKs that use the platform stacks too.

The library way: `react-native-ssl-public-key-pinning`, which configures TrustKit on iOS and OkHttp's `CertificatePinner` on Android from JavaScript, pins `fetch` and XHR (so axios), requires at least two pins per domain on iOS, and gives an error listener for monitoring. It works in Expo development and production builds, not in Expo Go.

The custom way: a native module with a `URLSessionDelegate` and an OkHttp interceptor, for unusual needs such as dynamic pins.

Whichever I pick, I list every network client in the app, including WebViews and native SDKs with their own HTTP stacks, because a JS library only covers the React Native networking layer.

### Q7. What is wrong with this biometric login?

```typescript
async function unlockWallet() {
  const result = await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock' });
  if (result.success) {
    const token = await AsyncStorage.getItem('walletToken');
    navigation.navigate('Wallet', { token });
  }
}
```

Three things. The token is in AsyncStorage, which is not secure storage, so anyone with file access reads it without any biometric check. The biometric result is a boolean returned to JavaScript, so on a compromised device hooking `authenticateAsync` to return success bypasses it. And the token is passed as a navigation param, which can end up in navigation state persistence, logs or analytics screen tracking.

The fix is to store the token in the Keychain or Keystore with an access control that requires biometry (`requireAuthentication: true` in `expo-secure-store`, `'biometry'` from SDK 59, or a biometric access control in `react-native-keychain`), read it inside the data layer and keep it in memory, and pass only an identifier through navigation. For payments, I would go further and sign a server challenge with a biometric-protected hardware key.

### Q8. How useful is jailbreak and root detection?

Useful as a signal, weak as a wall. Detection runs on the attacker's device, so a determined attacker hides root or hooks the check. The value is stopping casual tampering, informing users and feeding a server-side risk score.

Policy is the important decision. For a news app I would not detect at all. For a banking app I would collect device integrity signals, combine them with attestation (App Attest, Play Integrity) on the server, and step up authentication or disable the riskiest features such as adding a payee, rather than refusing to start. Blocking all rooted devices creates support tickets from legitimate users while barely slowing real attackers.

### Q9. What are App Attest and Play Integrity, and where does the decision happen?

Both let your server ask the platform vendor whether a request comes from a genuine copy of your app on a genuine device. App Attest creates a Secure Enclave key, has Apple attest it, and lets the app sign assertions over request data, which the server verifies. Play Integrity returns a signed verdict about the app's integrity, the device and the Play licence, tied to a nonce or request hash that the server supplied. It replaced the SafetyNet Attestation API, which was shut down in January 2025.

The decision happens on the server. The client just fetches a challenge, asks the native API for a token and sends it along. The server verifies signatures, challenges, package or bundle identity and certificate, and applies a policy: allow, step up, rate limit or deny. In React Native I would expose this through a small native module, and I would design for the service being unavailable, because blocking all users when Google or Apple has an outage is worse than the fraud.

### Q10. How would you secure deep links?

First, transport: prefer Universal Links and verified Android App Links, which are bound to our domain, over custom schemes that any app can register. Second, treat every link as untrusted input: parse with `URL`, allow-list hosts and paths, validate params with a schema, and fall back to a safe screen for anything unknown.

Third, never perform a state-changing action straight from a link. A link to "accept invite" opens a screen that shows the invite and asks the signed-in user to confirm. Links that need authentication go through the auth flow first and resume afterwards. Fourth, never feed link parameters into a WebView URL, a redirect URI or a file path without validation. These rules matter more in React Native because the linking config makes it very easy to map a URL straight to a screen with params.

### Q11. What are the risks of a WebView in a React Native app, and how do you reduce them?

A WebView is a browser running content that may not be ours, with a message bridge into our JavaScript. Risks: navigating to a malicious page that then sends messages, injected scripts that read anything we passed to the page, file access on Android, and login pages that let the app see credentials.

Mitigations: restrict origins with `originWhitelist` and `onShouldStartLoadWithRequest`, open everything else in the system browser, validate every `onMessage` payload and its origin, never inject long-lived tokens, keep file access off on Android, and use the system browser (not a WebView) for OAuth. I also review `injectedJavaScript` code as carefully as native code, because it runs with the page's privileges.

### Q12. Is obfuscating the JavaScript bundle worth it?

Sometimes. It raises the cost of understanding and modifying the app: useful for apps with fraud exposure, DRM, games with economies, or a history of clones. It never protects a secret, and it never replaces a server-side check.

The costs are real. Obfuscators increase bundle size and startup time, can break code that relies on property names or function names, complicate crash symbolication unless you keep the mapping, and add a build step that can fail. Commercial tools add runtime checks such as anti-debugging and hook detection, which help but also need maintenance across OS versions.

My approach: Hermes bytecode by default, R8 for native Android code, and dedicated protection only when a threat model or a fraud metric justifies it, measured before and after.

### Q13. What does the OWASP MASVS cover, and how would you use it?

MASVS is OWASP's verification standard for mobile apps. Since version 2.0 it is organised into control groups: STORAGE, CRYPTO, AUTH, NETWORK, PLATFORM, CODE and RESILIENCE, and version 2.1 added PRIVACY. The old L1, L2 and R levels moved into the testing guide, MASTG, as profiles. MASTG then gives concrete tests per control.

I use it as a structure. For a security review I pick the profile that fits the app (a banking app gets the resilience controls, a recipe app does not), go group by group, and record evidence: where tokens live, which domains are pinned, how deep links are validated, how dependencies are updated, what data we collect. It turns "is our app secure" into a checklist that product, security and engineering can agree on, and it gives a common language with external penetration testers.

### Q14. How do OTA updates change your security posture?

They add a way to run new code on every device without a store review. If an attacker gets publishing rights, or tampers with the update in transit, they own the app. So I protect it like a deployment pipeline: only CI publishes to production channels, from protected branches after review; tokens are scoped and rotated; and I enable update code signing so devices reject any update not signed with our private key, which stays in CI.

There is also policy: Apple allows downloaded interpreted code only if it does not change the app's primary purpose. OTA is for fixes and tuning. And I check the runtime version or fingerprint so an update never runs against a native binary it was not built for, which is a stability issue that can become a security issue. The details of channels and rollouts are in the OTA Updates and Release Strategy topic.

### Q15. How do you keep sensitive data out of logs, crash reports and analytics?

Strip `console.*` from release bundles or route logging through a wrapper that is silent in production, because on Android release logs go to logcat. Never log full request or response bodies or headers. In the crash SDK, turn off default PII, scrub events and breadcrumbs in `beforeSend` and `beforeBreadcrumb`, and mask text and images in session replay. In analytics, use an allow-listed event schema so nobody can send arbitrary objects, and use pseudonymous IDs instead of emails.

Then make it enforceable: a lint rule against `console.log`, code review checklists, and a periodic audit of what actually reaches the dashboards. Privacy is now its own MASVS group, and Apple's privacy manifests and Google Play's data safety form require you to declare what you collect, so a leak in logs is also a compliance problem.

### Q16. How do you handle a leaked API key that shipped in the app?

Assume it is public, because it is. First contain: rotate the key on the provider side and restrict the new one (bundle ID and certificate, API scope, quotas). If old app versions need the key to work, I either keep the old key alive with tight quotas and monitoring until a forced update, or put a server proxy in front so the app no longer needs the key at all.

Second, fix the cause: move the call behind our backend, add a CI check that scans the bundle and repository for known key patterns, and review how the key got there. Third, assess impact from the provider's usage logs. And I write it up blamelessly, because the root cause is usually "the client was treated as a trust boundary", which is a design issue, not one person's mistake.

### Q17. What supply chain risks are specific to React Native, and what do you do about them?

The npm tree is huge (often over a thousand transitive packages), install scripts run with the developer's or CI's permissions, and many React Native libraries include native code that runs inside the app with full permissions. September 2025 showed the risk: popular packages like `chalk` and `debug` were published with malicious code after a maintainer was phished, and a worm then spread through other packages.

Controls: lockfiles committed and frozen installs in CI; a review step for any new dependency (maintenance, popularity, native code, install scripts); Renovate or Dependabot with grouped, reviewed updates and a short cooling-off period for brand-new versions; scanning for vulnerabilities and suspicious scripts; minimal CI secrets with short lifetimes; signing keys in a managed store. I also prefer fewer libraries: a ten-line utility is better than a dependency with its own dependencies.

### Q18. As a lead, how would you build security into a React Native team's process?

I would make it part of the normal workflow instead of a yearly audit. Concretely: a short threat model for each new feature that touches auth, payments, personal data or deep links; a security checklist in the pull request template mapped to MASVS groups; lint rules for the easy mistakes (no `console.log`, no AsyncStorage for keys named like tokens, no `NSAllowsArbitraryLoads`); dependency review rules; and CI checks that scan for secrets in the bundle.

Operationally: a documented pin rotation and key rotation runbook, OTA publishing restricted to CI with code signing, and an incident process. And I would invest in people: pairing backend and mobile engineers on auth design, and an annual external penetration test with findings tracked like bugs. The goal is that the default path is the secure path, so nobody has to remember every rule.

## Problem solving

### Problem 1: Find the security issues

Review this code from a payments app and list the issues in order of severity.

```typescript
// config.ts
export const config = {
  apiUrl: 'https://api.example.com',
  paymentSecretKey: process.env.EXPO_PUBLIC_PAYMENT_SECRET_KEY,
};

// session.ts
import AsyncStorage from '@react-native-async-storage/async-storage';
export async function saveSession(token: string, refresh: string) {
  await AsyncStorage.setMany({ token, refresh });
  console.log('Saved session', token, refresh);
}

// linking.ts
Linking.addEventListener('url', async ({ url }) => {
  const { amount, to } = Object.fromEntries(new URL(url).searchParams);
  await api.transfer({ amount: Number(amount), to });
});
```

#### Solution

1. **Critical: a payment secret key in the bundle.** `EXPO_PUBLIC_` variables are inlined as string literals, so the secret is readable from the binary. Rotate it immediately, move all secret-key calls to the backend, and keep only a publishable key in the app.
2. **Critical: a deep link performs a money transfer.** Any app, web page or message can trigger `myapp://pay?amount=1000&to=attacker` and the transfer runs with the user's session, with no confirmation. Links must navigate to a confirmation screen; the transfer requires an explicit, authenticated action (ideally with biometric step-up and a server-side challenge).
3. **High: tokens in AsyncStorage.** They are readable on compromised devices and can end up in Android backups. Move the refresh token to secure storage, keep the access token in memory.
4. **High: tokens in logs.** On Android, release `console.log` output goes to logcat. Remove the log, strip console in release builds.
5. **Medium: no link validation.** No host or scheme check, no schema validation, `Number(amount)` accepts `NaN` and negative values. Parse, allow-list and validate.

```typescript
// linking.ts (fixed)
Linking.addEventListener('url', ({ url }) => {
  // parseDeepLink, extended with a payRequest target: allow-listed origins, validated params
  const target = parseDeepLink(url);
  if (target.kind === 'payRequest') {
    // Show the request; nothing is sent until the user confirms on this screen.
    navigationRef.navigate('ConfirmPayment', { requestId: target.requestId });
  }
});
```

### Problem 2: Plan a pin rotation without bricking old versions

Your app pins the public key of `api.example.com`. The certificate provider says the server key will change in eight weeks. Some users never update. Describe the plan.

#### Solution

1. **Check what is pinned today.** If the app already ships a backup pin whose private key you hold, rotation is easy: switch the server to the backup key, then ship a new backup.
2. **If there is no backup pin**, generate the new key pair now. Release an app version that pins both the current key and the new key (plus a fresh offline backup key). Use the staged rollout and watch pin failure metrics.
3. **Measure adoption.** Before switching the server, check what share of active users run a version that knows the new pin. Use the release health dashboard or a version header on API requests.
4. **Protect the long tail.** For versions that only know the old pin, options are a minimum-version gate that asks them to update (served from an unpinned endpoint or before pinning applies), keeping a legacy endpoint on the old key for a limited time, or relying on the pin expiry date if one was set so those versions fail open.
5. **Switch the server key** once adoption is high enough, monitor error rates by app version, and keep the rollback path (old key still available) for a few days.
6. **Write it down.** Add a runbook, put pin expiry dates in the team calendar, and always ship a backup pin from now on.

### Problem 3: Design attestation for a promotions endpoint

Fraudsters are scripting your `/claim-promo` endpoint from emulators, claiming thousands of sign-up bonuses. Design a client and server solution with React Native.

#### Solution

- **Server issues a challenge:** `/attest/challenge` returns a random, single-use nonce with a short expiry, bound to the user's session.
- **Client gets a platform token:** a small native module (Turbo or Expo module) calls App Attest on iOS (generate key once, attest once, then sign assertions with the nonce and request hash) and Play Integrity on Android (standard request with the request hash).
- **Client sends the claim** with the token or assertion in a header.
- **Server verifies:** signature, nonce freshness and single use, app identity (bundle ID or package name and signing certificate), device and app verdicts, and that the hash matches the request body.
- **Policy, not a wall:** genuine app on genuine device proceeds; failing or missing verdicts go to a stricter path (lower limits, manual review, phone verification). If the attestation service is down, fall back to rate limits rather than blocking everyone.
- **Defence in depth:** per-device and per-account rate limits, velocity rules, and analytics on claim patterns. Attestation raises the cost of emulators and scripts; it does not replace fraud rules.

```typescript
// promo/claim.ts
import { api } from '../network/api';
import { Integrity } from '../native/IntegrityModule'; // our Turbo Native Module

export async function claimPromo(code: string): Promise<void> {
  const body = JSON.stringify({ code });
  const { nonce } = await api.get<{ nonce: string }>('/attest/challenge');
  // Native code hashes the body with the nonce and returns a platform token.
  const token = await Integrity.requestToken(nonce, body);
  await api.post('/claim-promo', body, { headers: { 'X-Integrity-Token': token } });
}
```

## Recap

- The client is not a trust boundary. Authorisation and secrets live on the server; the client protects user data and supplies signals.
- Hermes bytecode is a performance feature. Its string table and public decompilers make the bundle readable, so nothing secret ships in it, including `.env` and `EXPO_PUBLIC_` values.
- Tokens go in the Keychain or Keystore through `expo-secure-store` or `react-native-keychain`, with device-only accessibility. Access tokens in memory, refresh tokens rotated.
- Biometrics must be bound to the stored secret or a hardware key, not a JavaScript boolean.
- TLS everywhere through ATS and Android network security config. By default don't pin. If a rule demands it, pin SPKI hashes of your own keys with a backup and an expiry, and remember native SDKs and WebViews are separate.
- Obfuscation and root detection raise cost and produce signals; App Attest and Play Integrity let the server decide.
- Deep links and WebView messages are untrusted input: allow-list, validate, confirm before acting.
- OTA is a code delivery channel: CI-only publishing and update code signing.
- Supply chain: lockfiles, frozen installs, dependency review, scanning, minimal CI secrets.
- OWASP MASVS v2.1 groups: STORAGE, CRYPTO, AUTH, NETWORK, PLATFORM, CODE, RESILIENCE, PRIVACY. Use them to structure reviews.
