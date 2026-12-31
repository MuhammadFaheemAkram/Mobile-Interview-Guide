---
title: Mobile Security
summary: Threat modelling, secure storage, why nothing in the binary is secret, API key protection, pinning, attestation, OAuth with PKCE, biometrics, screenshots, deep links, logging and OWASP MASVS.
level: senior
tags: [flutter, security, secure-storage, oauth, pkce, certificate-pinning, app-attest, play-integrity, masvs]
checked: 2026-12-23
---

## Overview

Finding 1 of the penetration test is two commands long:

```text
$ unzip -q app-release.apk -d out
$ strings out/lib/arm64-v8a/libapp.so | grep tr_live
tr_live_9f2c41d07be3
```

That is the key for a paid translation service. The team is surprised. The key was never in the repository, CI passes it with `--dart-define`, and the build is obfuscated. All of that is true, and none of it helps. The key is a constant in the compiled Dart code, and obfuscation renames classes and methods, not strings. Anyone who downloads the app can now translate at the company's cost. Which design never puts it on the phone?

A mobile app runs on a device you do not control, in the hands of users who may be attackers. They can unpack the binary, attach a debugger, hook functions with tools like Frida, proxy the network, and use a rooted or jailbroken device. Mobile security is therefore about **limiting what a compromised client can do**, protecting the user's data at rest and in transit, and making the server the place where trust decisions are made.

Senior interviews test whether you reason from a threat model: which assets matter, who the attackers are, which controls help, and what each one costs.

## How it works under the hood

### A threat model for a mobile app

| Asset | Threat | Main controls |
| --- | --- | --- |
| User credentials and tokens | Theft from storage, logs, backups, memory dumps | Keychain/Keystore storage, short-lived access tokens, refresh rotation, no tokens in logs |
| Data in transit | Interception on hostile networks, proxying | TLS everywhere, platform network security config, optional pinning |
| Backend APIs | Scripted abuse, scraping, fake clients, credential stuffing | Server-side auth and rate limits, app attestation, abuse detection |
| Business logic in the client | Tampering (free rides, skipped payments) | Never trust the client: price, eligibility and payment validated on the server |
| Secrets in the binary | Extraction from APK/IPA | Do not ship secrets; proxy third-party calls through your backend |
| On-screen sensitive data | Screenshots, screen recording, app switcher previews | `FLAG_SECURE` on Android, privacy overlays, capture detection on iOS |
| Deep links | Hijacking, parameter injection | Verified App Links and Universal Links, input validation, confirmation for actions |

The attackers differ: a thief with a stolen unlocked phone, malware on the device, someone on the same Wi-Fi, a competitor scraping your API, or a fraudster automating your client. Each control addresses some of them and none addresses all.

### Nothing in the binary is secret

A Flutter release build contains AOT-compiled Dart code plus assets. Strings, URLs, keys passed through `--dart-define`, JSON config files in assets and constants in code are all recoverable with standard tools. **Obfuscation** renames symbols but does not encrypt strings or hide logic. So:

- An API key in the app is effectively public. Treat it as an identifier, restrict it on the provider's side (by app signature, bundle ID, API scope, quota), or keep it on your server.
- Any check done only in the client (premium unlocked, price, feature allowed) can be patched out.

### Secure storage

- **iOS**: the **Keychain** stores small secrets encrypted by the Secure Enclave-backed data protection system. Items have accessibility classes (for example, available only after first unlock, or only on this device and not migrated in backups).
- **Android**: the **Android Keystore** holds cryptographic keys in hardware-backed storage (TEE or StrongBox where available). Data is encrypted with those keys and stored in app-private storage.
- **`flutter_secure_storage`** wraps both: Keychain on iOS, Keystore-backed encryption on Android. It is for small secrets like refresh tokens, not for large data. For a sensitive local database, encrypt it (for example SQLCipher-based options) with a key held in secure storage.
- `SharedPreferences` and plain files are not encrypted and can be read on rooted devices and from some backups.

### Network security

TLS is the baseline. On top of it:

- **Platform network config**: Android's Network Security Configuration and iOS App Transport Security block cleartext traffic and can restrict trusted certificate authorities. They apply to native networking stacks. Dart's `dart:io` `HttpClient` has its own TLS stack, so platform config does not apply to it automatically; packages like `cupertino_http` and `cronet_http` route Dart HTTP through the native stacks and inherit platform settings.
- **Certificate pinning**: the app accepts only specific certificates or public keys for your domains, defeating attackers who install a custom root CA. **By default, don't pin.** Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. If a rule or a contract demands it, pin public keys you control plus at least one backup, with an expiry, and a plan to turn it off. The big cost of pinning is operational: if the server's key changes and no pin matches, every installed version of the app loses network access until users update.

### App attestation

**App attestation** lets your backend check that a request comes from a genuine, unmodified copy of your app on a genuine device. Google's **Play Integrity API** returns a signed verdict about the app, the device and the account; Apple's **App Attest** (part of the DeviceCheck framework) creates a hardware-backed key that signs assertions your server verifies. **Firebase App Check** wraps both for Firebase services and custom backends. Attestation raises the cost of scripted abuse and modded clients, but it is a signal for the server's risk engine, not an absolute guarantee, and it has quotas and latency to plan for.

### Authentication flows

For user login with an identity provider, the standard is **OAuth 2.0 Authorization Code flow with PKCE** (RFC 7636), performed in the **system browser** (`ASWebAuthenticationSession` on iOS, Custom Tabs on Android) as recommended by RFC 8252, not in an embedded WebView that could capture credentials.

```mermaid
sequenceDiagram
  participant A as "App"
  participant B as "System browser"
  participant I as "Identity provider"
  participant S as "Backend API"
  A->>A: "Generate code_verifier and code_challenge"
  A->>B: "Open authorize URL with code_challenge"
  B->>I: "User signs in"
  I->>A: "Redirect with authorization code via verified link"
  A->>I: "Exchange code plus code_verifier for tokens"
  I->>A: "Access token short lived and refresh token"
  A->>S: "API call with access token"
  S->>A: "401 when expired"
  A->>I: "Refresh, receive rotated refresh token"
```

Token handling: keep the **access token in memory** with a short lifetime, store the **refresh token in secure storage**, use **refresh token rotation** (each refresh returns a new refresh token and invalidates the old one, so reuse is detected), and make refresh **single-flight** so concurrent requests do not race.

### Biometrics

`local_auth` shows the system biometric prompt and returns a boolean. A boolean in app code can be flipped with a hook on a compromised device. Stronger designs tie biometrics to a **cryptographic key**: a Keystore key created with user authentication required, or a Keychain item with biometric access control, so the OS only releases the secret after a successful biometric check.

### OWASP MASVS

The **OWASP Mobile Application Security Verification Standard (MASVS)** v2 groups controls into categories that map well to interview answers:

| Category | Covers | Flutter examples |
| --- | --- | --- |
| MASVS-STORAGE | Sensitive data at rest | `flutter_secure_storage`, encrypted DB, no secrets in prefs or logs |
| MASVS-CRYPTO | Correct cryptography | Platform crypto or vetted libraries, no home-made crypto, keys in Keystore/Keychain |
| MASVS-AUTH | Authentication and authorisation | OAuth + PKCE, server-side authorisation, biometric-bound keys |
| MASVS-NETWORK | Secure communication | TLS, no cleartext, optional pinning |
| MASVS-PLATFORM | Platform interaction | Deep links, WebViews, IPC, screenshots, permissions |
| MASVS-CODE | Code quality and supply chain | Dependency review, input validation, up-to-date SDKs |
| MASVS-RESILIENCE | Anti-tampering and reverse engineering | Obfuscation, attestation, root and jailbreak signals |
| MASVS-PRIVACY | User privacy | Data minimisation, consent, privacy manifests and data safety forms |

## Code examples

### Token storage and a single-flight refresh

```dart
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class TokenStore {
  TokenStore([FlutterSecureStorage? storage])
      : _storage = storage ??
            const FlutterSecureStorage(
              // Readable in the background after the first unlock, and never moved to another device.
              iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock_this_device),
            );

  final FlutterSecureStorage _storage;
  static const _refreshKey = 'refresh_token';

  String? accessToken; // Memory only: gone when the process dies.

  Future<String?> readRefreshToken() => _storage.read(key: _refreshKey);
  Future<void> saveRefreshToken(String token) => _storage.write(key: _refreshKey, value: token);
  Future<void> clear() async {
    accessToken = null;
    await _storage.delete(key: _refreshKey);
  }
}

class TokenRefresher {
  TokenRefresher(this._store, this._authApi);

  final TokenStore _store;
  final AuthApi _authApi;
  Future<String>? _inFlight;

  /// Many 401s at once trigger exactly one refresh; everyone awaits the same result.
  /// [failedToken] is the access token the server rejected, or null at app start.
  Future<String> refresh({required String? failedToken}) {
    if (_inFlight case final pending?) return pending;
    final current = _store.accessToken;
    if (current != null && current != failedToken) {
      return Future.value(current); // Already refreshed since that request was sent
    }
    return _inFlight = _refresh().whenComplete(() {
      _inFlight = null;
    });
  }

  Future<String> _refresh() async {
    try {
      final refreshToken = await _store.readRefreshToken();
      if (refreshToken == null) throw const SessionExpired();
      final tokens = await _authApi.refresh(refreshToken); // Server rotates the refresh token
      _store.accessToken = tokens.accessToken;
      await _store.saveRefreshToken(tokens.refreshToken);
      return tokens.accessToken;
    } on SessionExpired {
      await _store.clear(); // Really rejected: force sign-in. Timeouts and 5xx keep the session.
      rethrow;
    }
  }
}
```

`AuthApi` and `SessionExpired` stand for your auth client and domain error. `AuthApi.refresh` throws `SessionExpired` only when the refresh endpoint rejects the token (400 or 401), never for a timeout, being offline or a 5xx.

### Pinning with dart:io (when using the Dart HTTP stack)

```dart
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';

/// Trust only our own private CAs, bundled as assets, not the device trust store.
Future<http.Client> pinnedClient() async {
  final context = SecurityContext(withTrustedRoots: false);
  for (final asset in ['assets/certs/primary_ca.pem', 'assets/certs/backup_ca.pem']) {
    final bytes = await rootBundle.load(asset);
    context.setTrustedCertificatesBytes(
      bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes),
    );
  }
  final ioClient = HttpClient(context: context)
    // Never return true here: this callback is only for certificates that already failed.
    ..badCertificateCallback = (cert, host, port) => false;
  return IOClient(ioClient);
}
```

This fits a server whose certificate comes from a private CA that you run, so you control both CA keys, and it survives leaf certificate rotation. Don't bundle a public CA's root or intermediate: that CA can change it without asking you. If you use `cupertino_http` or `cronet_http`, configure pinning natively instead: `NSPinnedDomains` in `Info.plist` on iOS and a `pin-set` with an expiration date in Android's network security config, with your own server key and a backup key.

### Blocking screenshots on Android

```kotlin
// android/app/src/main/kotlin/com/example/rides/MainActivity.kt
package com.example.rides

import android.os.Bundle
import android.view.WindowManager
import io.flutter.embedding.android.FlutterActivity

class MainActivity : FlutterActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Blocks screenshots, screen recording and the app switcher thumbnail.
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
    }
}
```

To protect only some screens, toggle the flag through a method channel when those routes are shown. iOS has no public API to block screenshots; you can hide content in the app switcher by covering it when the app becomes inactive, detect screenshots via `UIApplication.userDidTakeScreenshotNotification`, and detect screen recording through the `sceneCaptureState` trait (iOS 17+; `UIScreen.isCaptured` before that).

### Hiding sensitive content in the app switcher

```dart
import 'package:material_ui/material_ui.dart';

/// Put it in `MaterialApp.builder`, above the Navigator, so it also covers dialogs.
class PrivacyShield extends StatefulWidget {
  const PrivacyShield({super.key, required this.child});
  final Widget child;

  @override
  State<PrivacyShield> createState() => _PrivacyShieldState();
}

class _PrivacyShieldState extends State<PrivacyShield> with WidgetsBindingObserver {
  bool _obscured = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // inactive arrives before the app switcher snapshot, and frames still run in it.
    setState(() => _obscured = state != AppLifecycleState.resumed);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      fit: StackFit.passthrough, // Keep the child's own constraints
      children: [
        widget.child,
        if (_obscured)
          Positioned.fill(child: ColoredBox(color: Theme.of(context).colorScheme.surface)),
      ],
    );
  }
}
```

### Validating deep links

```dart
/// Deep link parameters are untrusted input, even from verified domains.
sealed class DeepLinkAction {
  const DeepLinkAction();
}

final class OpenTrip extends DeepLinkAction {
  const OpenTrip(this.tripId);
  final String tripId;
}

final class ApplyPromo extends DeepLinkAction {
  const ApplyPromo(this.code);
  final String code;
}

final _tripId = RegExp(r'^[a-zA-Z0-9_-]{6,40}$');
final _promoCode = RegExp(r'^[A-Z0-9]{4,16}$');
const _allowedHosts = {'rides.example.com'};

DeepLinkAction? parseDeepLink(Uri uri) {
  if (uri.scheme != 'https' || !_allowedHosts.contains(uri.host)) return null;
  return switch (uri.pathSegments) {
    ['trips', final id] when _tripId.hasMatch(id) => OpenTrip(id),
    // Applying a promo changes state: the UI must ask the user to confirm.
    ['promo', final code] when _promoCode.hasMatch(code) => ApplyPromo(code),
    _ => null,
  };
}
```

## Pitfalls and interview traps

> [!TRAP]
> "We keep the API key safe by passing it with `--dart-define` and obfuscating the build." Both leave the key in the binary in recoverable form. If a key grants access to something valuable (a paid maps or translation API, a payment provider secret), it must stay on your server, and the app calls your backend, which authenticates the user and applies rate limits.

> [!TRAP]
> "We use certificate pinning, so our API is protected from abuse." Pinning protects users from interception on hostile networks. It does not stop an attacker from calling your API from their own script, or from disabling pinning on their own rooted device with a hooking tool. API abuse is handled server-side: authentication, rate limiting, attestation and anomaly detection.

> [!WARNING]
> Pinning to a leaf certificate without backup pins and without a plan for rotation has caused real outages where every installed version of an app stopped working at once. A pin on a public CA's intermediate fails the same way when the CA changes it. By default don't pin. If a rule demands it, pin keys you control, include a backup, set expirations where the platform supports them, and have a remote way to turn pinning off.

> [!TRAP]
> "`debugPrint` is stripped in release, so logging tokens is fine during development." `print` and `debugPrint` still run in release builds, and Android logs can be read over USB or by privileged apps. Use a logger that drops sensitive levels in release and never logs tokens, passwords, full card numbers, precise locations or personal data.

> [!WARNING]
> Root and jailbreak detection is easily bypassed by the same tools attackers use. Use it as one signal (for example, to require step-up auth or to report to your risk engine), not as a hard gate that blocks legitimate users with custom ROMs while determined attackers walk past it.

## Interview questions

### Q1. How do you approach security for a new mobile app?

Start with a **threat model**: list assets (credentials, payment data, location history, business logic), attackers (device thief, network attacker, malware, abusive client), and entry points (storage, network, IPC, deep links, WebViews, the binary). Then pick controls per threat and accept residual risk consciously. The principles I lead with: the server makes every trust decision; the client holds no secrets; sensitive data is minimised, encrypted at rest with platform key stores, and protected in transit; and controls are mapped to a standard like OWASP MASVS so coverage is reviewable. Security reviews happen for features that touch auth, payments or personal data, not once a year.

### Q2. Where do you store tokens and other secrets on the device?

Small secrets like refresh tokens go in the **Keychain** on iOS and in **Keystore-backed encrypted storage** on Android, usually through `flutter_secure_storage`. Access tokens stay in memory with a short lifetime. Nothing sensitive goes into `SharedPreferences`, plain files, logs or analytics. On iOS I pick a Keychain accessibility class that keeps items on this device only and available after first unlock for background refresh. For larger sensitive data, I encrypt the database with a key held in secure storage. And I remember Keychain items survive app uninstall on iOS, so first launch after reinstall should clear stale items.

### Q3. How do you protect a third-party API key used by the app?

Assume anything in the app is public. If the key is low-risk and designed for clients (for example a maps SDK key), restrict it at the provider: bind it to the app's package name and signing certificate fingerprint or bundle ID, restrict allowed APIs, and set quotas and alerts. If the key is valuable or billable, **do not ship it**: the app calls your backend, the backend authenticates the user, applies rate limits and attestation checks, and calls the third party with a key that never leaves the server. That **backend proxy** pattern also lets you rotate keys without an app release.

### Q4. Is --dart-define a secure way to provide secrets?

No. dart-define values are compile-time constants embedded in the snapshot. They keep values out of the repository, which is useful for configuration and for not committing environment-specific values, but anyone with the binary can extract them. Obfuscation does not encrypt them. They are fine for API base URLs, public client IDs and feature defaults, never for private keys or credentials.

### Q5. What does obfuscation protect, and what does it not?

`--obfuscate` renames Dart classes, methods and fields in the AOT snapshot, which makes reverse engineering slower and stack traces unreadable without symbols. It does not encrypt string literals, it does not hide control flow from a determined analyst, it does not cover native code (that needs R8 on Android), and it does not stop runtime hooking. It is a speed bump in a defence-in-depth approach, worth enabling for release builds as long as symbols are archived for crash reporting.

### Q6. Should you implement certificate pinning?

By default no. Pinning protects users against interception through a compromised or user-installed CA. Its cost is outage risk: a mismatch after a key change breaks every installed version until users update. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security.

If a rule or a contract demands it, for example in banking, I pin **public keys that we control**, include a backup, coordinate certificate changes with the backend team through a runbook, use platform configuration where possible (`NSPinnedDomains`, Android network security config with an expiration), and keep a remote kill switch. For most apps, TLS plus platform defaults plus server-side controls is the better trade-off.

### Q7. What are Play Integrity and App Attest, and how do you use them?

Both let your **server** verify that a request comes from a genuine install of your app on a genuine device. **Play Integrity** returns a signed verdict about app integrity (installed from Play, unmodified), device integrity and licensing. **App Attest** generates a hardware-backed key per install whose attestation Apple certifies, and the app signs assertions with it that your server validates. I use them as **risk signals** on sensitive endpoints such as sign-up, login, promo redemption and payouts, combined with rate limits and behavioural signals, not as a hard block for every request, because of quotas, latency, and legitimate devices that fail checks. Firebase App Check is a convenient wrapper when the backend is on Firebase or can verify its tokens.

### Q8. Describe a secure login flow for a Flutter app.

**OAuth 2.0 Authorization Code with PKCE** through the **system browser** (Custom Tabs, `ASWebAuthenticationSession`), for example with `flutter_appauth`. The app generates a random `code_verifier`, sends its hash as `code_challenge`, receives an authorization code via a verified redirect link, and exchanges code plus verifier for tokens, so an intercepted code is useless. The access token is short-lived and kept in memory; the refresh token goes into secure storage with **rotation** so a stolen refresh token is detected on reuse. Token refresh is single-flight. Logout revokes tokens server-side and clears local storage. Embedded WebViews for third-party login are avoided because the app could read the user's credentials.

### Q9. How do you use biometrics securely?

`local_auth` gives a good UX for confirming the user's presence, but a boolean result can be bypassed on a compromised device. For anything that unlocks real value, such as a stored refresh token or payment confirmation, I bind biometrics to a key: on Android a Keystore key that requires user authentication, on iOS a Keychain item with biometric access control that is invalidated when biometric enrolment changes. The OS releases the secret only after a successful biometric check, so bypassing the app's code does not reveal it. Biometrics should also have a fallback (device passcode or re-login) and should never be the only factor for high-risk operations like changing payout details.

### Q10. How do you protect sensitive screens from screenshots and recording?

On Android, set `FLAG_SECURE` on the window, globally or only while sensitive routes are visible; it blocks screenshots, recording and the recent-apps thumbnail. iOS has no public API to block screenshots, so I hide content when the app becomes inactive (which covers the app switcher snapshot), detect screenshots and screen capture to warn the user or blur the content, and avoid showing full sensitive values at all, for example masking card numbers. The policy should come from product and legal: blocking screenshots frustrates users who want to save a receipt.

### Q11. How do you secure deep links?

Use **verified links**: Android App Links with an `assetlinks.json` file and iOS Universal Links with an `apple-app-site-association` file, so another app cannot claim your links the way it can claim a custom URL scheme. Treat every parameter as untrusted input: allow-list hosts and paths, validate formats, and map links to a closed set of typed actions. Never perform state-changing actions (payments, account changes, accepting invites) directly from a link without the user confirming in the app, and require authentication before showing private data. Links that carry tokens, such as magic sign-in links, should be single-use and short-lived.

### Q12. How do you prevent personal data from leaking through logs and analytics?

Classify data first: what is personal, what is sensitive. Then: a logging facade with levels, where release builds drop debug output and never log request bodies, headers or tokens; redaction helpers for identifiers; analytics events designed with an allow-list of properties and no free-text fields that might contain personal data; crash reports scrubbed of personal data before sending (Sentry has a `beforeSend` hook; Crashlytics has none, so scrub messages, keys and logs before you pass them to it); and a review step for new events. This also feeds privacy obligations: Apple's privacy manifests and nutrition labels and Google Play's data safety form must match what the app actually collects.

> [!SENIOR]
> A senior security answer is about trade-offs and ownership. Every control has a cost: pinning risks outages, root detection blocks legitimate users, attestation adds latency and quotas, aggressive screenshot blocking annoys users. Choose controls from the threat model, put trust decisions on the server, make risky controls remotely switchable, and map everything to MASVS so security and product can discuss coverage in shared language. And make security part of the delivery process: dependency review, secret scanning in CI, and a security review for features that touch auth, payments or personal data.

## Recap

- Threat model first: assets, attackers, entry points; the server owns trust decisions.
- Nothing in the binary is secret, including dart-define values and obfuscated code.
- Keychain and Keystore through `flutter_secure_storage` for small secrets; access tokens in memory.
- Valuable third-party keys stay on the backend behind an authenticated proxy.
- By default don't pin. If a rule demands it, pin public keys you control plus a backup, with an expiry and a remote kill switch.
- Play Integrity and App Attest are server-side risk signals, not absolute gates.
- OAuth 2 with PKCE in the system browser; refresh rotation and single-flight refresh.
- Bind biometrics to OS-protected keys for anything valuable.
- `FLAG_SECURE` on Android; lifecycle-based hiding and capture detection on iOS.
- Verified App Links and Universal Links; validate deep link parameters; confirm state changes.
- Never log tokens or personal data; map controls to OWASP MASVS categories.
