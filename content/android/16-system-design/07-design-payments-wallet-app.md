---
title: Design a Payments & Wallet App
summary: A senior Android case study for a wallet with balance, P2P transfers, Google Pay top-ups and a virtual card, covering idempotent exactly-once transfers, a Room outbox reconciled by WorkManager, Keystore and StrongBox device binding with key attestation, BiometricPrompt bound to a CryptoObject, Play Integrity, pinning, overlay and screen-capture defences, fraud step-up, encrypted offline history and compliance.
level: senior
tags: [android, kotlin, system-design, payments, wallet, security, keystore, biometricprompt, play-integrity, idempotency, workmanager]
checked: 2026-12-23
---

## Overview

> "Design the Android app for a digital wallet. Users see their balance, send money to friends, top up with Google Pay or a debit card, pay online with a virtual card, add that card to Google Wallet, and browse their transaction history. It must be secure, compliant, and it must never lose or duplicate money. Walk me through the client."

Most design rounds have one business-critical action. In a wallet, nearly every action is critical, and a mistake is not a bad review: it is a duplicated transfer, a fraud loss, a regulator's finding, or a customer who stops trusting you with their salary. The interviewer is testing three things:

1. **Correctness of money movement on Android.** Processes are killed in the background, the network drops after the server has already acted, users double tap, rotate the phone mid-request and swipe the app away. The answer is an idempotency key created with the user's intent, persisted in Room before the first byte leaves, a server-side state machine, and a client that knows the difference between "failed" and "not known yet".
2. **Security on a device you do not control.** What the Android Keystore, StrongBox, key attestation, `BiometricPrompt` with a `CryptoObject`, Play Integrity and pinning protect against, and what they do not. Android adds threats iOS interviews rarely cover: overlay attacks, malicious accessibility services, sideloaded banking trojans, screen sharing during a scam call. A senior answer says plainly that the client is never the security boundary; it produces proofs and signals that the server verifies.
3. **Product judgement for money UX.** Honest pending states, no false failures, a review screen that shows exactly what will be signed, receipts, and TalkBack reading amounts correctly.

The core idea to say in the first two minutes: **the server's ledger is the only truth about money. The Android client expresses intents that are idempotent, signed by a hardware-backed key that needs a fresh biometric, and attributable to a device and a user, then renders the server's state, including the state "not yet known".**

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Which markets and licences? | Regulation drives KYC, strong customer authentication and data residency | UK and EU first, so PSD2 strong customer authentication applies |
| Do we hold balances, or only move money between bank accounts? | A stored balance means a ledger and safeguarding | Stored balance (e-money licence held by the business), plus bank and card top-ups |
| P2P only, or merchant payments too? | Merchants add card issuing and tokenised cards | P2P plus a virtual debit card for online use and Google Wallet |
| Top-up methods? | Google Pay and cards need a payment provider and 3-D Secure | Google Pay, debit card through the provider's SDK, bank transfer |
| Must transfers work offline? | Offline value transfer is a different, much harder system | No. History is readable offline; money movement needs a live confirmation |
| Do we build our own tap-to-pay wallet with HCE? | Host card emulation makes us a full mobile wallet with issuer-side tokenisation | Not in v1. The card goes into Google Wallet with push provisioning |
| Minimum and target SDK? | Keystore and biometric APIs differ by level; Play sets the target | minSdk 28 (StrongBox and `setUnlockedDeviceRequired` exist), targetSdk 36 as Play requires, compileSdk 37 |

### Functional requirements

1. Sign up, verify identity (KYC), create a passcode, enrol biometrics, bind the device.
2. See available and pending balance and a searchable transaction history that works offline.
3. Send money to a contact, phone number or username; request money; split a bill.
4. Top up with Google Pay, a debit card or a bank transfer.
5. Virtual card: reveal details behind re-authentication, freeze and unfreeze, add to Google Wallet.
6. Notifications for incoming money, card payments and security events.
7. Manage trusted devices: list and revoke.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Duplicate or lost transfers | Zero: exactly-once effect for every user intent |
| Transfer confirmation latency | p95 under 3 s from Confirm to a definitive state when online |
| Balance and history availability | Readable offline from an encrypted cache, labelled with an "as of" time |
| Security | No secrets in the APK; tokens bound to the device; sensitive actions need a fresh possession plus inherence proof |
| Compliance | Strong customer authentication for payments and sensitive changes; full audit trail |
| Stability | User-perceived crash rate and ANR rate far below Play's bad-behaviour thresholds (1.09% and 0.47%); money flows are the most tested code |
| Cold start to cached balance | Under 1 s p50 on a mid-range device |

### Scale estimates

- 20 million users, 6 million daily active, 4 million transfers and card payments a day. Average about 46 per second; peaks around 200 per second on salary days, and design for 10 times that for promotions and Black Friday.
- A history item is about 300 to 500 bytes of JSON. The client caches the latest few hundred (well under 1 MB) and pages older ones on demand.
- Every money event triggers a push, so tens of millions of FCM messages a day. Push is a hint to refresh, never the source of truth.
- Each sensitive request carries an ECDSA P-256 signature (about 70 bytes DER) and, for high-risk calls, a Play Integrity token (a few KB). Bandwidth is negligible; server-side verification cost and Play Integrity quotas are not, so integrity tokens go on money movement, binding and card reveal, not on every read.

### Out of scope

The ledger implementation, card processing and issuing, fraud models, the KYC vendor's internals and banking rails. I draw them as boxes and define the contract the client relies on.

### High-level architecture

```mermaid
flowchart TD
  subgraph APP["Android app"]
    UI["Compose screens and ViewModels"]
    SES["SessionManager"]
    TX["TransferRepository with Room outbox"]
    WM["WorkManager: ReconcileTransfersWorker"]
    HIS["HistoryRepository: encrypted Room"]
    GP["GooglePayCoordinator"]
    SEC["core-security: Keystore key, BiometricPrompt, attestation, Play Integrity, signals"]
    NET["core-network: OkHttp with pinning and signing interceptor"]
  end
  UI --> SES
  UI --> TX
  UI --> HIS
  UI --> GP
  WM --> TX
  TX --> SEC
  SES --> SEC
  TX --> NET
  HIS --> NET
  GP --> NET
  NET --> GW["API gateway"]
  GW --> AUTH["Auth and device registry"]
  GW --> RISK["Risk engine"]
  GW --> PAYS["Payments service"]
  PAYS --> LED["Ledger: double entry"]
  PAYS --> PSP["Payment provider: cards, Google Pay, 3DS"]
  PAYS --> ISS["Card issuing and token service"]
  GW --> AUD["Audit log: append only"]
  PAYS --> FCM["Notifications via FCM"]
  AUTH --> PI["Google Play Integrity decode API"]
```

What to say while drawing:

- **The ledger is server-side and double entry.** The balance on screen is a number the server computed. The client never sums history to produce a balance.
- **The risk engine sees every money movement** and answers allow, step up, hold or deny. The client implements a generic step-up flow so the fraud team can add a challenge type without a release.
- **`core-security` is one Gradle module** that owns the Keystore alias, key generation, `BiometricPrompt` signing, attestation chains, Play Integrity tokens and device signals. Feature modules ask it for proofs; nobody else imports `java.security` or `android.security.keystore`.
- **`TransferRepository` writes every intent to a Room outbox** before sending, and `WorkManager` reconciles unresolved intents after process death, reboot or a lost response.
- **Card numbers never touch our code or servers in raw form.** The provider's SDK and Google Pay tokenise them, which keeps us out of most PCI DSS scope.

### Module breakdown

| Gradle module | Responsibility |
| --- | --- |
| `:core:money` | `Money` with `Long` minor units and an ISO 4217 code, exponent from `java.util.Currency`, formatting, arithmetic that refuses mixed currencies |
| `:core:security` | Device key lifecycle, `BiometricPrompt` signing, attestation, Play Integrity, root and overlay signals, `FLAG_SECURE` helpers |
| `:core:network` | OkHttp client, pinning, request signing interceptor, error mapping that separates definitive from unknown outcomes |
| `:core:database` | Two Room databases with SQLCipher: history and balance (key needs an unlocked device), and the outbox (key does not, so the worker can reconcile while the phone is locked) |
| `:feature:transfers` | Send flow, review screen, step-up handling, result screen |
| `:feature:history` | Paged history (Paging 3 with a `RemoteMediator`), search, receipts |
| `:feature:cards` | Card reveal, freeze, Google Wallet push provisioning |
| `:feature:topup` | Google Pay and provider card SDK flows |
| `:feature:onboarding` | KYC vendor SDK, device binding |
| `:core:designsystem` | Amount input, confirmation sheets, receipt components, secure surfaces |

Feature modules depend on `core` modules, never on each other; the app module wires them with Hilt. The super-app case study in this section goes deep on that structure.

### Data model

```kotlin
// Amounts are integers in minor units. Never Double, never Float.
data class Money(val minorUnits: Long, val currencyCode: String)

enum class TransferState {
    CREATED,        // persisted locally, nothing sent yet
    SUBMITTING,     // request in flight
    PENDING,        // server accepted, processing
    COMPLETED,
    FAILED,         // definitive failure the server reported
    UNKNOWN,        // outcome not known: timeout, 5xx, dropped connection
    NEEDS_STEP_UP,  // risk engine asked for more authentication
}
```

`Money` takes its exponent from `java.util.Currency.getInstance(code).defaultFractionDigits` (JPY 0, GBP 2, KWD 3), parses input with `BigDecimal(String)` and `longValueExact`, adds with `Math.addExact`, and refuses mixed currencies, so overflow and truncation throw instead of silently changing an amount.

Local entities in Room: `TransferIntentEntity` (idempotency key as primary key, signed envelope bytes, signature, state, server transfer ID, failure code, created and updated times), `HistoryItemEntity` (server ID, type, amount, counterparty, status, created and settled times, merchant data), `BalanceEntity` (available, pending, as-of time), `DeviceBindingEntity` (key alias, server device ID, binding time, security level reported by attestation).

### API contract

```text
# Device binding after login
POST /v1/challenges             { purpose: "device_binding" }
-> { challenge, expiresAt }
POST /v1/devices                { publicKey, attestationChain[], integrityToken, deviceName }
-> { deviceId, securityLevel: "strongbox" | "tee" }

# Challenge for a sensitive action (single use, short lived)
POST /v1/challenges             { purpose: "transfer" }
-> { challenge, expiresAt }

# Create a transfer: idempotent on the key, signed by the device key
POST /v1/transfers
Idempotency-Key: 0193f5a2-...   # UUIDv7 created when the user tapped Confirm
X-Device-Id: ...
X-Signature: base64(DER ECDSA P-256 over the exact body bytes)
X-Integrity-Token: ...          # Play Integrity standard token, requestHash = SHA-256 of body
{ recipientId, amount: { minorUnits, currency }, note, challenge, quoteId?, clientCreatedAt }
-> 201 { transferId, state: "pending" | "completed" }
-> 200 same body if the key was already used with the same payload
-> 422 { code: "idempotency_key_reused" }   # same key, different payload: client bug
-> 403 { code: "step_up_required", stepUp: { type, challenge } }
-> 409 { code: "insufficient_funds" | "limit_exceeded" | "quote_expired" | "challenge_expired" | "recipient_blocked" }

# Reconciliation by key
GET /v1/transfers/by-key/{idempotencyKey}
-> 200 transfer (state pending while the first request is still running) | 404 never received

GET /v1/history?cursor=...&limit=50
GET /v1/balance
```

Rules worth stating:

- **The idempotency key is created when the user confirms**, written to Room with the intent before the first request, and reused on every retry, including retries from a worker after the process was killed.
- **The server stores (key, payload hash, result)** in the same transaction as the ledger entries, and the key stays on the transfer for good. If keys expired after a week, a phone that was off for longer would get a 404 for a transfer that did execute. Same key and same payload returns the stored result; same key with a different payload is a client bug and returns 422.
- **The key is checked before the challenge.** A resend of the same bytes carries the same single-use challenge, so the server looks up the key first and consumes the challenge in the same transaction as the transfer. The challenge lives about two minutes, and that is the resend window: a copy that arrives later is refused with `challenge_expired`, by the server's clock.
- **Responses distinguish definitive outcomes from transient ones.** A 4xx with one of the codes above means "definitely not done". A 401 (refresh the token, resend the same bytes), 408, 429 or "this key is still being processed" is not a verdict and counts as unknown. A timeout, a 5xx or a dropped socket means "unknown"; the client reconciles, it never assumes failure.
- **The body that is signed is the body that is sent.** The client serialises once, signs those bytes, stores them in the outbox and sends exactly them on every attempt. The server verifies the signature over the raw bytes it received.

### Exactly-once transfers on Android

Exactly-once delivery over a network is impossible. Exactly-once **effect** is achievable as at-least-once delivery plus idempotent processing.

```mermaid
sequenceDiagram
  participant U as User
  participant VM as SendViewModel
  participant R as TransferRepository
  participant DB as Room outbox
  participant S as PaymentsService
  participant W as WorkManager
  U->>VM: Confirm 50 GBP
  VM->>VM: BiometricPrompt signs envelope with Keystore key
  VM->>R: submit intent with key K
  R->>DB: insert K, state SUBMITTING
  R->>W: enqueue unique reconcile work
  R->>S: POST transfers with Idempotency-Key K
  S->>S: lock K, debit and credit in one transaction
  S-->>R: response lost, timeout
  R->>DB: state UNKNOWN
  Note over U,W: process killed by the system
  W->>R: doWork after restart
  R->>S: GET transfers by-key K
  S-->>R: completed
  R->>DB: state COMPLETED
```

Client rules:

1. **One intent per Confirm tap.** The button is disabled while an intent for this screen is in flight, and the ViewModel holds the key in `SavedStateHandle` so a configuration change or process death during the review step does not mint a new one.
2. **Persist before send.** The Room insert completes, and the reconcile work is enqueued, before OkHttp opens a connection. Enqueuing only after a timeout would leave no worker if the process dies during the request.
3. **Transport errors become `UNKNOWN`, never `FAILED`.** That includes `SocketTimeoutException`, `IOException` after the request body was written, HTTP 5xx and a cancelled coroutine whose request may have reached the server.
4. **Reconcile by key.** Found means adopt the server state. A definitive 404 means resend the same signed bytes. If the challenge has expired, the server refuses them with a definitive code, and only then is the intent marked failed with "nothing was sent". Do not decide this with the phone's clock: a delayed copy of the first request could still execute after the app said "failed". A failing status call leaves the intent `UNKNOWN`.
5. **Reconcile triggers**: immediately after an unknown outcome, on app start, on `ProcessLifecycleOwner` reaching `ON_START`, on connectivity returning, on an FCM money event, and from a unique `WorkManager` job that survives process death and reboot.

> [!SENIOR]
> Say why the outbox does not allow offline queued transfers. The balance shown offline may be stale, limits and fraud checks run on the server, the recipient may be blocked by now, FX quotes expire, and a payment that executes hours after the tap surprises the user. The outbox exists to survive process death and flaky networks during a live confirmation, with a short resend window. Deferring money movement is a product and risk decision, not a technical one, and saying so is what interviewers want to hear.

### Where the coroutine lives matters

A submit launched only in `viewModelScope` is cancelled by a back press, which cancels the OkHttp call after the request may have reached the server. The outbox makes that safe, but it creates needless `UNKNOWN` states. So the ViewModel launches the submit into an injected application-scoped `CoroutineScope` and observes the intent in Room; anything that must outlive the process goes to WorkManager. No foreground service: a transfer takes seconds and reconciliation is short and deferrable.

### Client data flow and UI state

- **Send flow** is a small state machine per screen with unidirectional data flow: amount entry, recipient, review (fees, FX quote with expiry, verified payee name, arrival time), authenticate, submit, result. The ViewModel exposes one `StateFlow<SendUiState>`; the review screen shows exactly the fields that will be signed.
- **Process death during the flow**: amount, recipient ID and quote ID live in `SavedStateHandle`; the signed envelope and key live in Room once Confirm is pressed. When the activity is recreated after process death, the result screen reads the intent by key from Room instead of starting over.
- **Balance**: rendered from Room instantly with its "as of" time, refreshed on foreground, after every money event and on push. Available and pending are separate fields from the server.
- **History**: Paging 3 with a `RemoteMediator` writing to Room, which is the single source of truth. Pending items update in place by server ID when they settle; a refund is a new item linked to the original.
- **Optimistic UI is limited.** Showing a transfer as "Sending" immediately is fine. Reducing the displayed balance before the server confirms is not: users trust that number above anything else on the screen.

### Concurrency model

| Work | Where it runs | Why |
| --- | --- | --- |
| UI state, `BiometricPrompt` | Main thread | The prompt needs an activity and delivers callbacks on the main executor |
| Key generation | `Dispatchers.IO` | Keystore calls are Binder IPC to `keystore2`; StrongBox is markedly slower than the TEE |
| Outbox writes | Room suspend DAOs | Main-safe by design |
| Reconciliation | Single-flight behind a `Mutex`, and never while a send is in flight | App start, a push and a worker can trigger it together |
| Integrity token | Provider prepared ahead, request per action | Preparation is slow, requests are fast |

### Background work under Android limits

- **`ReconcileTransfersWorker`** is unique work with a network constraint and exponential backoff, expedited when quota allows (on API 30 and below expedited work runs as a foreground service, so the worker implements `getForegroundInfo()`).
- **Doze and App Standby buckets** delay jobs; reconciliation on `ON_START` covers the user who reopens the app, the worker covers the one who does not.
- **FCM high-priority data messages** for money events wake the app briefly even in Doze; keep high priority for messages that show a notification, or later ones get deprioritised.
- No exact alarms and no persistent services: a wallet has no legitimate need for them, and Play reviewers will ask.

### Security on the device

What each tool protects, stated honestly:

| Tool | What it protects | What it does not |
| --- | --- | --- |
| Android Keystore, TEE-backed | Private key material never enters the app process; key use can require user authentication | A compromised, rooted device driving the app while the user authenticates |
| StrongBox (`setIsStrongBoxBacked(true)`, API 28) | Keys in a separate tamper-resistant secure element, resistant to more physical attacks | Not present on every device; slower; supports fewer algorithms |
| Key attestation | Proves to the server that the key lives in TEE or StrongBox, was generated on this device with the stated properties, and reports verified boot state and patch level | It is a statement about the key and boot state, not about the app process at run time |
| `BiometricPrompt` with a `CryptoObject` and `BIOMETRIC_STRONG` | Each signature needs a fresh Class 3 biometric match inside secure hardware | A user coerced or tricked into authenticating |
| `BiometricPrompt` without a `CryptoObject` | A UX gate only | Anything: the success callback runs in your process and can be hooked |
| Play Integrity API | Server learns whether the app binary is the one Play recognises, whether the device passes integrity checks, and optional risk signals | A real, unmodified app on a real device under remote-control malware; it is one signal |
| Network security config pins, CT on Android 17 | Interception through a user-added or mis-issued CA | Attacks on the device itself; bad pins cause outages |
| Root, hook and overlay signals | Raise risk score, step up or limit | Determined attackers patch client checks; never a hard boundary |

**Device binding** after login: fetch a single-use challenge; generate an EC P-256 Keystore key (StrongBox first, TEE fallback) with that attestation challenge, per-use `BIOMETRIC_STRONG` authentication, invalidation on new enrolment and unlocked device required; send the public key, attestation chain and a Play Integrity token. The server validates the chain to a Google root, reads the attestation extension nearest to that root, checks challenge, package, signing digest, security level, boot state, patch level and revocation, and stores the device. The app registers a second key at the same time, without user authentication, for calls that must work in the background, such as token refresh. Later sensitive requests carry a signature over the body including a fresh challenge. That is **possession plus inherence in one gesture**, which is how a wallet meets strong customer authentication, and the server, not the client, decides the action was authenticated.

> [!NOTE]
> Users without a Class 3 biometric still need to pay. Offer a second key whose use requires `AUTH_DEVICE_CREDENTIAL` (PIN, pattern or password) and register it at a lower trust tier, so the risk engine applies tighter limits or extra step-up. Android 17 also brings hardware-backed ML-DSA keys, and Google now advises them where the hardware supports them. The server has to verify both types first, so the device binding protocol should carry an algorithm field. P-256 stays valid for the rest, and it is the only curve that StrongBox supports.

**Tokens**: access token in memory only; refresh token encrypted with an AES-256-GCM Keystore key and stored in DataStore (security-crypto's `EncryptedSharedPreferences` is deprecated; Tink with a Keystore-wrapped keyset is the library option). Refresh calls are signed by the second device key, the one that needs no biometric (the per-use key would put a prompt on every refresh), so a stolen refresh token is useless elsewhere.

**Backups**: Keystore keys are never backed up, so restored ciphertext cannot be decrypted. Exclude the token store, the database and the binding record from cloud backup and device-to-device transfer with `dataExtractionRules` (API 31+) and `fullBackupContent` for older levels, and treat "binding record present, key missing" as "re-bind this device".

**Pinning**: the default is not to pin. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. This design assumes that a partner contract demands it, so it pins SPKI hashes of two keys we control, the server's and an offline backup, in `network_security_config.xml`. The `pin-set` has an expiration date, so an old app version fails open rather than bricking, and there is a plan to remove the pins. Android 17 enforces Certificate Transparency by default for apps targeting it, which covers much of what pinning used to be justified by. Report pin failures to a telemetry endpoint outside the pinned domain.

### Android-specific threats: overlays, accessibility and screen capture

The losses on Android wallets rarely come from broken cryptography. They come from malware and social engineering that drive a genuine app on a genuine phone.

| Threat | Mitigation in the client | Signal to the server |
| --- | --- | --- |
| Overlay drawn over the confirm button (tapjacking) | `filterTouchesWhenObscured` on sensitive buttons, or check `MotionEvent.FLAG_WINDOW_IS_OBSCURED` and `FLAG_WINDOW_IS_PARTIALLY_OBSCURED`; `Window.setHideOverlayWindows(true)` with the `HIDE_OVERLAY_WINDOWS` permission (API 31) hides non-system overlays while our window is visible | Obscured-touch events during the flow |
| Malicious accessibility service reading the screen or tapping for the user | Mark sensitive views `accessibilityDataSensitive` (API 34; `isSensitiveData` in Compose semantics), so only services declared as accessibility tools, like TalkBack, can read or tap them; rely on server-side risk for the rest | Enabled non-system accessibility services, Play Integrity app access risk verdict |
| Screenshots and screen recording of card details | `FLAG_SECURE` on windows that show card numbers or OTPs, including dialogs and popups (`DialogProperties(securePolicy = SecureFlagPolicy.SecureOn)`); `setRecentsScreenshotEnabled(false)` (API 33) for the recents thumbnail | Screen recording callback (API 35, `DETECT_SCREEN_RECORDING`), screenshot callback (API 34) |
| Scam call: victim instructed to send money while on the phone | Warning interstitial for new payees during an active call (`AudioManager.mode` is `MODE_IN_CALL` or `MODE_IN_COMMUNICATION`, no permission needed) | Call active at confirm time |
| SMS OTP stolen by malware | Prefer the device-bound key; for SMS, the SMS Retriever or SMS User Consent API (Android 17 delays generic SMS OTP access by three hours) | OTP entry method |
| Repackaged or sideloaded app | Nothing reliable on the client | Play Integrity `appRecognitionVerdict` and app signing certificate digest |

> [!WARNING]
> `FLAG_SECURE` is per window and blocks screenshots, recordings, casting and the recents preview for the whole window. Set it only while a sensitive screen is visible, count nested requests (two composables setting and clearing it independently will clear it too early), and remember that bottom sheets, dialogs and popups have their own windows.

### Play Integrity in the money path

- **Standard requests**: `prepareIntegrityToken` once early (it can take seconds), then `request()` per sensitive action with `requestHash` set to the SHA-256 of the exact body. The server decodes the token through Google's API and checks the hash against the body it received, so a token cannot be replayed.
- The server reads request details, app integrity (`PLAY_RECOGNIZED`, certificate digest, version code), device labels, licensing, and optional signals such as the app access risk verdict and Play Protect status.
- Since May 2025 device verdicts lean on hardware-backed signals on Android 13 and above, and the strong label requires a security update within the last year. Use labels as **risk-tier inputs**, never as a gate at app start; send "no token" when Play services fail and let the server decide.

### Google Pay, cards and Google Wallet

**Top-up with Google Pay (Google Pay API for Android):**

1. Check readiness with `PaymentsClient.isReadyToPay` and show the official Pay button (`com.google.pay.button` has a Compose `PayButton`).
2. Build a `PaymentDataRequest` in JSON: allowed card networks and auth methods (`PAN_ONLY`, `CRYPTOGRAM_3DS`), a `tokenizationSpecification` of type `PAYMENT_GATEWAY` naming our provider, and the transaction amount and currency.
3. Launch with `loadPaymentData` through the Activity Result contract. The result contains a payment token encrypted for the provider; the app forwards it to our server with an idempotency key created for this sheet.
4. The server charges through the provider, runs 3-D Secure if the token is `PAN_ONLY` and the provider requires it, and credits the wallet ledger only after the charge succeeds.

**Debit card top-up**: the provider's Android SDK renders card fields in its own views and returns a token; 3-D Secure 2 challenges appear in the SDK's UI. Our code and servers never see the card number.

**The wallet's own virtual card:**

- Card details are fetched just in time after a biometric signature, shown on a `FLAG_SECURE` screen for a limited time, never cached and never logged. Better still for scope, the issuer's secure display component renders them.
- **Add to Google Wallet** uses push provisioning through the Google Pay Push Provisioning API (the TapAndPay client), which needs approval and allowlisting from Google and an issuer that supports it. The result is a device-specific network token in Google Wallet, not the real card number.
- **Our own tap-to-pay** would mean a `HostApduService` for host card emulation, becoming the default payment service, limited-use keys replenished from the issuer, and a large certification effort. That is a separate product decision; say it is out of v1 and why.

### Fraud and step-up authentication

```mermaid
flowchart TD
  R["Transfer request with signature, integrity token and signals"] --> E["Risk engine"]
  E -->|"low risk"| OK["Execute"]
  E -->|"medium risk"| SU["Step up required"]
  E -->|"high risk"| HOLD["Hold for review"]
  E -->|"very high risk"| DENY["Deny with generic message"]
  SU --> C["Client runs challenge: biometric signature, OTP, selfie"]
  C --> R2["Resubmit with the same idempotency key plus proof"]
  R2 --> E
```

- **Signals the client contributes**: binding age, attestation security level, Play Integrity result, root, hook and overlay signals, enabled accessibility services, active call, screen recording, new payee, typed or pasted amount, time on the review screen, app version.
- **Step-up is generic**: the server returns a type and a challenge, the client maps types to handlers, and an unknown type shows "update the app or contact support". The retry uses **the same idempotency key** and the same signed body, with the proof in a separate header (a changed body would be a 422), so a step-up never creates a second transfer.
- **Scam friction** for new payees and large amounts: ask what the payment is for, show tailored warnings, add cooling-off after sensitive changes. Authorised push payment scams cost more than any technical attack, so a senior answer spends time here.

### Offline transaction history

- **What Android encrypts for you**: app-private storage is in credential-encrypted storage under file-based encryption. It becomes readable after the user's first unlock following boot and stays readable while the device is locked. That is weaker than "readable only while unlocked".
- For a wallet, encrypt the database too: Room with SQLCipher (`net.zetetic:sqlcipher-android` through Room's `openHelperFactory`), with a random database key wrapped by a Keystore AES key that has `setUnlockedDeviceRequired(true)`. Nothing in the background needs history, so this costs nothing in features. The outbox is different: its worker runs while the phone is locked, so it lives in its own database, whose key does not require an unlocked device.
- The cache holds the latest few hundred items and the balance with an "as of" time, visible whenever the app is offline. Search runs locally over cached items; older items need the network and say so.
- **Logout, account switch and remote revocation wipe** the database, the token store, pending intents that never left the device, and the Keystore aliases for that account.
- No money movement offline: the Send button explains that a connection is needed.

### Push and real time

- FCM **data messages** carry an event ID and type, never amounts, names or tokens; the app fetches details. Notifications use `VISIBILITY_PRIVATE` with a neutral public version unless the user opts in, on separate channels for money in, card payments and security alerts.
- Ask for `POST_NOTIFICATIONS` (Android 13+) in context after the first transfer, not at launch.
- Push is never the source of truth: if it arrives before the API reflects the event, show "Processing" and retry the fetch.

### Failure modes and edge cases

| Scenario | Correct handling |
| --- | --- |
| Timeout after the server executed the transfer | `UNKNOWN`, reconcile by key, show "Confirming" then "Sent" |
| Double tap on Confirm | Button disabled; even if two requests leave, the same key yields one transfer |
| Process killed during submit | Intent and reconcile work were both stored before the send; the worker and the next `ON_START` reconcile it |
| Same key reused with a different amount (bug) | Server 422; client logs a high-severity event, shows a generic error, and requires a fresh confirm with a new key |
| Step-up required | Run the challenge, resubmit the same key with proof |
| Biometric enrolment changed | `KeyPermanentlyInvalidatedException` on `initSign`; delete the alias, require full re-authentication, re-bind the device |
| Device has no StrongBox | TEE-backed key; server records the security level and sets limits accordingly |
| Play services missing or outdated | No integrity token; server applies a lower tier; Google Pay button hidden |
| Pinning failure | Block sensitive traffic, explain "a secure connection could not be established", report through an unpinned telemetry endpoint |
| App restored from backup to a new phone | Key missing, ciphertext unreadable; treat as a new device and re-bind |
| Logout or account switch | Wipe database, token store, unsent intents and Keystore aliases for that account |

### Error UX for money

- **Never show "failed" unless the server said so.** "We are confirming your transfer", then a definitive result, possibly through a notification later.
- **Show exactly what will be signed**: amount, fees, FX rate and expiry, the payee name as verified by the bank (Confirmation of Payee in the UK, Verification of Payee in the EU), arrival time.
- **Definitive failures explain the fix** ("daily limit of 1,000 GBP reached, resets at midnight"); fraud denials stay generic but offer support; every completed transfer gets a receipt with a searchable reference.
- **TalkBack** reads amounts from a locale-formatted `contentDescription` ("fifty pounds"), and 200% font scaling wraps an amount rather than truncating it.

### Performance

- Cold start to cached balance: Room reads behind a Baseline Profile, network refresh after first frame, Keystore and Play Integrity warm-up on `Dispatchers.IO` after first frame.
- StrongBox key generation is slow enough to notice: run it during onboarding behind a progress indicator, never on a payment's critical path.
- One biometric prompt per action. The integrity token needs no user interaction, so never chain prompts.

### Compliance and audit

- **PCI DSS**: scope stays small because card data only exists in the provider SDK, Google Pay tokens and the issuer's display component.
- **Strong customer authentication** (PSD2 in the EU and UK): two of knowledge, possession and inherence. The biometric-bound Keystore key covers possession and inherence; exemptions (low value, trusted beneficiaries) are decided server-side.
- **KYC and AML**: a vendor SDK for document scan and liveness; handle its camera permission and retry paths, and leave no images in the cache.
- **Audit log**: server-side, append-only, tamper-evident. Each request carries device ID, app version, authentication method, signature and an integrity verdict reference, so the server can show who did what from which device.
- **Play policy and Data safety**: the form must match what the app and its SDKs collect; check current financial-services policy with compliance rather than quoting it from memory.

### Testing

- `:core:money`: minor-unit conversion per exponent (JPY 0, GBP 2, KWD 3), rounding and locale formatting.
- Transfer state machine: table-driven JVM tests over every response class (2xx, each 4xx code, 5xx, timeout before and after the body is written, reset) with a fake API and clock, plus a MockWebServer that reads the request and disconnects, proving no double send and no false failure.
- Process death: instrumented tests that kill the backgrounded app after submit and assert the worker resolves the intent; `TestListenableWorkerBuilder` for worker logic.
- Keystore and `BiometricPrompt` sit behind an interface in `:core:security`, faked in JVM tests (Robolectric has no real AndroidKeyStore) and run on real devices in a farm, including one without StrongBox.
- A test logger that fails on card-number and token patterns, a wrong-certificate pinning test, screenshot tests of review and receipt screens at large font scales and RTL, and a MASVS-based penetration test before launch.

### Observability

- **Funnel**: amount entered, review shown, authenticated, submitted, definitive result, with time per step.
- **Reliability**: share of transfers entering `UNKNOWN`, time to resolve, reconciliation outcomes, duplicate-key 422s (should be zero), worker retries, crash and ANR rates per release.
- **Security**: attestation security levels across the fleet, integrity verdicts by version, pin failures by network and country, biometric invalidations, step-up and pass rates.
- Telemetry carries IDs and enums only; redaction happens in the logger, not at each call site.

### Rollout and feature flags

- New money flows ship behind server flags per market and tier, with a kill switch that hides the entry point and makes the server reject the endpoint.
- Risk rules and step-up types are server-driven, so most fraud responses need no release.
- Pins and noisy integrity checks are remotely configurable through signed config.
- Play staged rollout (for example 1%, 5%, 20%, 50%, 100%) with dashboards per version on the reliability metrics above, halted on regression. A minimum supported version enforced by the API plus Play's in-app update `IMMEDIATE` flow for security fixes.

### Trade-offs to state

| Decision | Chosen | Alternative and why not |
| --- | --- | --- |
| Biometric binding | Keystore key requiring `BIOMETRIC_STRONG` per use, used through a `CryptoObject` | Plain `BiometricPrompt` success callback is a boolean an attacker can hook |
| Key storage | StrongBox if present, TEE otherwise, security level reported by attestation | Requiring StrongBox excludes many devices |
| Integrity | Play Integrity labels and client signals feed risk tiers | Blocking on root or on missing strong integrity locks out real users and is bypassed |
| Pinning | Only if a contract demands it: our own key plus backup, expiration date, CT on | Pins on a CA's intermediate break when the CA changes it |
| Background reconciliation | WorkManager unique work plus `ON_START` | A foreground service is overkill and draws policy scrutiny |
| Offline | Read-only history and balance | Offline payments need stored value and on-device risk models |
| Card data | Provider SDK, Google Pay tokens, push provisioning | Own card form puts app and backend in full PCI scope |

### What a senior answer adds

- Designs reconciliation and UX around "unknown", and explains why the key and the signed bytes are persisted before the request.
- Knows the Android process model: what a back press cancels, what WorkManager guarantees across process death and reboot, why no foreground service is needed.
- Is precise about the Keystore: authentication-bound keys, `CryptoObject`, StrongBox versus TEE, server-verified attestation, invalidation on enrolment.
- Names Android's real fraud vectors (overlays, accessibility abuse, scam calls, SMS OTP theft) and maps each to a mitigation or a signal, and makes every security feature fail safely.

## Code examples

### A device-bound Keystore signing key with attestation

```kotlin
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec

class DeviceKeyStore(private val context: Context) {

    private val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    /** Call off the main thread: Keystore is Binder IPC and StrongBox is slow. */
    fun createBindingKey(alias: String, serverChallenge: ByteArray): List<X509Certificate> {
        val wantStrongBox = context.packageManager
            .hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
        try {
            generate(alias, serverChallenge, strongBox = wantStrongBox)
        } catch (e: StrongBoxUnavailableException) {
            generate(alias, serverChallenge, strongBox = false)    // TEE fallback
        }
        // Leaf first. The server validates the chain up to a Google attestation root
        // and trusts only the attestation extension nearest to that root.
        return keyStore.getCertificateChain(alias).map { it as X509Certificate }
    }

    fun privateKey(alias: String): PrivateKey? = keyStore.getKey(alias, null) as? PrivateKey

    fun delete(alias: String) = keyStore.deleteEntry(alias)

    private fun generate(alias: String, challenge: ByteArray, strongBox: Boolean) {
        val builder = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1")) // the StrongBox curve
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)   // new fingerprint or face kills the key
            .setUnlockedDeviceRequired(true)
            .setAttestationChallenge(challenge)          // binds the attestation to this session
            .setIsStrongBoxBacked(strongBox)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Timeout 0: every single use needs its own Class 3 biometric through a CryptoObject.
            builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        } else {
            @Suppress("DEPRECATION")
            builder.setUserAuthenticationValidityDurationSeconds(-1) // per use, biometric only
        }
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE).run {
            initialize(builder.build())
            generateKeyPair()
        }
    }

    private companion object { const val ANDROID_KEYSTORE = "AndroidKeyStore" }
}
```

The server, not the app, parses the attestation extension, the one nearest to the root: it checks the challenge, the package name and signing certificate digest, `attestationSecurityLevel` (TEE or StrongBox), verified boot state and the OS patch level, and rejects chains whose certificates appear on Google's attestation revocation list.

### Signing with `BiometricPrompt` and a `CryptoObject`

```kotlin
import android.security.keystore.KeyPermanentlyInvalidatedException
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import java.security.PrivateKey
import java.security.Signature
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

sealed class SigningError(message: String) : Exception(message) {
    class KeyInvalidated : SigningError("Biometric enrolment changed; re-bind the device")
    class Cancelled(val code: Int) : SigningError("User or system cancelled: $code")
    class Failed(val code: Int, msg: String) : SigningError(msg)
}

/**
 * Shows the system biometric sheet and signs [payload] inside secure hardware.
 * The signature only exists if the Keystore saw a fresh Class 3 match:
 * a hooked onAuthenticationSucceeded cannot fake it.
 */
suspend fun FragmentActivity.signWithBiometric(
    key: PrivateKey,
    payload: ByteArray,
    title: String,
    description: String,
): ByteArray = suspendCancellableCoroutine { cont ->
    val signature = try {
        Signature.getInstance("SHA256withECDSA").apply { initSign(key) }
    } catch (e: KeyPermanentlyInvalidatedException) {
        cont.resumeWithException(SigningError.KeyInvalidated())
        return@suspendCancellableCoroutine
    }

    val callback = object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            val authorised = result.cryptoObject?.signature
            if (authorised == null) {
                cont.resumeWithException(SigningError.Failed(-1, "No CryptoObject returned"))
                return
            }
            runCatching { authorised.update(payload); authorised.sign() }
                .onSuccess { cont.resume(it) }
                .onFailure { cont.resumeWithException(it) }
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            val error = when (errorCode) {
                BiometricPrompt.ERROR_USER_CANCELED,
                BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                BiometricPrompt.ERROR_CANCELED -> SigningError.Cancelled(errorCode)
                else -> SigningError.Failed(errorCode, errString.toString())
            }
            cont.resumeWithException(error)
        }
        // onAuthenticationFailed = one non-matching attempt; the sheet stays open, nothing to do.
    }

    val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), callback)
    val info = BiometricPrompt.PromptInfo.Builder()
        .setTitle(title)
        .setDescription(description)        // for example "Send 50.00 GBP to Sam Taylor"
        .setAllowedAuthenticators(BIOMETRIC_STRONG)
        .setNegativeButtonText("Cancel")
        .setConfirmationRequired(true)      // face unlock needs an explicit tap for payments
        .build()
    prompt.authenticate(info, BiometricPrompt.CryptoObject(signature))
    cont.invokeOnCancellation {
        ContextCompat.getMainExecutor(this).execute { prompt.cancelAuthentication() }
    }
}
```

> [!TIP]
> androidx.biometric 1.4.0 (stable since December 2026) adds `registerForAuthenticationResult()` on a `ComponentActivity` and `rememberAuthenticationLauncher` in `biometric-compose`, following the Activity Result pattern. It removes the "create the prompt early enough" lifecycle trap of the classic constructor. The `CryptoObject` rule is the same with either API.

### Play Integrity standard requests bound to the body

```kotlin
import android.content.Context
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.StandardIntegrityException
import com.google.android.play.core.integrity.StandardIntegrityManager.PrepareIntegrityTokenRequest
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenProvider
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenRequest
import com.google.android.play.core.integrity.model.StandardIntegrityErrorCode
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await

class IntegrityTokenSource(context: Context, private val cloudProjectNumber: Long) {

    private val manager = IntegrityManagerFactory.createStandard(context)
    private val mutex = Mutex()
    private var provider: StandardIntegrityTokenProvider? = null

    /** Call early, for example when the send flow opens. Preparation can take seconds. */
    suspend fun warmUp() { provider() }

    /** Returns null when Play services cannot produce a token; the server decides what that means. */
    suspend fun tokenFor(body: ByteArray): String? {
        val requestHash = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(MessageDigest.getInstance("SHA-256").digest(body))
        return try {
            request(requestHash)
        } catch (e: StandardIntegrityException) {
            if (e.errorCode == StandardIntegrityErrorCode.INTEGRITY_TOKEN_PROVIDER_INVALID) {
                mutex.withLock { provider = null }       // prepare again once
                try { request(requestHash) } catch (e: StandardIntegrityException) { null }
            } else null
        }
    }

    private suspend fun request(hash: String): String =
        provider().request(
            StandardIntegrityTokenRequest.builder().setRequestHash(hash).build()
        ).await().token()

    private suspend fun provider(): StandardIntegrityTokenProvider = mutex.withLock {
        provider ?: manager.prepareIntegrityToken(
            PrepareIntegrityTokenRequest.builder().setCloudProjectNumber(cloudProjectNumber).build()
        ).await().also { provider = it }
    }
}
```

The client never inspects the verdict. It sends the opaque token; the server decodes it with Google's API, compares `requestHash` with the hash of the body it actually received, and feeds the verdict into the risk engine.

### The Room outbox and a repository that never reports a false failure

```kotlin
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

@Entity(tableName = "transfer_intent")
class TransferIntentEntity(
    @PrimaryKey val idempotencyKey: String,
    val envelope: ByteArray,          // exact body bytes, serialised once
    val signature: ByteArray,         // DER ECDSA over envelope
    val state: TransferState,
    val transferId: String? = null,
    val failureCode: String? = null,
    val createdAtMillis: Long,
    val updatedAtMillis: Long,
)

@Dao
interface TransferIntentDao {
    @Upsert suspend fun upsert(intent: TransferIntentEntity)

    // PENDING too: a lost push must not leave an accepted transfer "processing" on screen for good.
    @Query("SELECT idempotencyKey FROM transfer_intent WHERE state IN ('SUBMITTING', 'UNKNOWN', 'PENDING') ORDER BY createdAtMillis")
    suspend fun unresolvedKeys(): List<String>

    @Query("SELECT * FROM transfer_intent WHERE idempotencyKey = :key AND state IN ('SUBMITTING', 'UNKNOWN', 'PENDING')")
    suspend fun unresolved(key: String): TransferIntentEntity?

    @Query("SELECT * FROM transfer_intent WHERE idempotencyKey = :key")
    fun observe(key: String): Flow<TransferIntentEntity?>
}

sealed interface SubmitResponse {
    data class Accepted(val transferId: String, val state: TransferState) : SubmitResponse
    data class Rejected(val code: String) : SubmitResponse            // definitive 4xx code
    data class StepUp(val type: String, val challenge: String) : SubmitResponse
    data object Unknown : SubmitResponse                              // timeout, IOException, 5xx, 408, 429, "still processing"
}

sealed interface StatusLookup {
    data class Found(val transferId: String, val state: TransferState) : StatusLookup
    data object NeverReceived : StatusLookup                          // definitive 404
    data object Unavailable : StatusLookup                            // the lookup itself failed
}

interface TransfersApi {
    suspend fun create(key: String, body: ByteArray, signature: ByteArray, integrityToken: String?): SubmitResponse
    suspend fun statusByKey(key: String): StatusLookup
}

enum class ReconcileResult { ALL_RESOLVED, SOME_PENDING }

class TransferRepository(
    private val api: TransfersApi,
    private val dao: TransferIntentDao,
    private val scheduleReconcile: () -> Unit,               // ReconcileTransfersWorker.enqueue
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val reconcileLock = Mutex()                      // one pass at a time
    private val sendLock = Mutex()                           // never look up a request still in flight

    suspend fun submit(intent: TransferIntentEntity, integrityToken: String?): TransferIntentEntity =
        sendLock.withLock {
            dao.upsert(intent.copyWith(state = TransferState.SUBMITTING))   // persisted before any byte is sent
            scheduleReconcile()                              // and a worker queued, in case we die mid-request
            send(intent, integrityToken)
        }

    private suspend fun send(intent: TransferIntentEntity, integrityToken: String?): TransferIntentEntity {
        val result = when (val r = api.create(intent.idempotencyKey, intent.envelope, intent.signature, integrityToken)) {
            is SubmitResponse.Accepted -> intent.copyWith(state = r.state, transferId = r.transferId)
            is SubmitResponse.Rejected -> intent.copyWith(state = TransferState.FAILED, failureCode = r.code)
            is SubmitResponse.StepUp -> intent.copyWith(state = TransferState.NEEDS_STEP_UP)  // UI gets the challenge by key
            SubmitResponse.Unknown -> intent.copyWith(state = TransferState.UNKNOWN)  // never FAILED
        }
        dao.upsert(result)
        return result
    }

    /** Single-flight: a second caller while a pass runs simply returns. */
    suspend fun reconcile(): ReconcileResult {
        if (!reconcileLock.tryLock()) return ReconcileResult.SOME_PENDING
        try {
            var pending = false
            for (key in dao.unresolvedKeys()) sendLock.withLock {
                val intent = dao.unresolved(key) ?: return@withLock     // settled while we waited
                when (val lookup = api.statusByKey(key)) {
                    is StatusLookup.Found ->
                        dao.upsert(intent.copyWith(state = lookup.state, transferId = lookup.transferId))
                    StatusLookup.NeverReceived -> {
                        // Same key, same bytes. Too late? The server says challenge_expired, which is
                        // definitive, and send() marks the intent FAILED.
                        val after = send(intent, integrityToken = null)
                        pending = pending || after.state == TransferState.UNKNOWN
                    }
                    StatusLookup.Unavailable -> pending = true          // stay UNKNOWN, try later
                }
            }
            return if (pending) ReconcileResult.SOME_PENDING else ReconcileResult.ALL_RESOLVED
        } finally {
            reconcileLock.unlock()
        }
    }

    private fun TransferIntentEntity.copyWith(
        state: TransferState,
        transferId: String? = this.transferId,
        failureCode: String? = this.failureCode,
    ) = TransferIntentEntity(idempotencyKey, envelope, signature, state, transferId, failureCode,
        createdAtMillis, now())
}
```

Two deliberate choices: the entity is a plain class because `data class` `equals` on `ByteArray` compares references, and the lookup distinguishes `NeverReceived` from `Unavailable`, so a failing status call can never turn an executed transfer into a "failed" one. Room 3.0 moves these annotations to `androidx.room3`; the shape is identical.

### Reconciliation that survives process death

```kotlin
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.hilt.work.HiltWorker
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import java.util.concurrent.TimeUnit

@HiltWorker
class ReconcileTransfersWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val repository: TransferRepository,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result =
        when (repository.reconcile()) {
            ReconcileResult.ALL_RESOLVED -> Result.success()
            ReconcileResult.SOME_PENDING -> Result.retry()          // exponential backoff below
        }

    // Expedited work on API 30 and below runs as a foreground service and needs this.
    override suspend fun getForegroundInfo(): ForegroundInfo =
        ForegroundInfo(
            NOTIFICATION_ID,
            NotificationCompat.Builder(applicationContext, "transfers_status")
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("Confirming your transfer")
                .build(),
        )

    companion object {
        private const val NOTIFICATION_ID = 4101

        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<ReconcileTransfersWorker>()
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
                )
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork("reconcile-transfers", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }
    }
}
```

`APPEND_OR_REPLACE` rather than `KEEP`: with `KEEP`, an intent created just as a running pass finishes would get no worker of its own. Confirms are rare, so the chain stays short. A worker that starts at once simply waits for the send in flight and then finds nothing to do.

### Pinning and Certificate Transparency in the network security config

```xml
<!-- res/xml/network_security_config.xml, referenced from the manifest's application tag -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config>
        <domain includeSubdomains="true">api.wallet.example</domain>
        <!-- After this date pinning is disabled (fail open) so an old install cannot brick. -->
        <pin-set expiration="2027-12-31">
            <!-- Our server key (renewals reuse it), then our offline backup key. -->
            <pin digest="SHA-256">7HIpactkIAq2Y49orFOOQKurWxmmSFZhBCoQYcRhJ3Y=</pin>
            <pin digest="SHA-256">YLh1dUR9y6Kja30RrAn7JKnbQG/uEtLMkBgFF2Fuihg=</pin>
        </pin-set>
    </domain-config>
</network-security-config>
```

The pins above are placeholders. Declarative pins apply to every client that uses the platform's trust manager, including WebView and most SDKs, which an OkHttp `CertificatePinner` does not cover; use `CertificatePinner` only when you need pins that change at run time.

### A secure surface in Compose

```kotlin
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect

/** Sets FLAG_SECURE while this content is in composition (card details, OTP screens). */
@Composable
fun SecureContent(content: @Composable () -> Unit) {
    val window = LocalActivity.current?.window
    DisposableEffect(window) {
        window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose { window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
    }
    content()
}
```

If two secure screens can be composed at once (a card screen under a reveal sheet), reference-count the flag per window or the first `onDispose` clears it for both. Dialogs and popups have their own windows and need `securePolicy = SecureFlagPolicy.SecureOn` in their properties.

## Pitfalls and interview traps

> [!TRAP]
> **Treating a timeout as a failure.** The server may have moved the money and the response was lost. "Transfer failed" invites the user to send again, and with a new key they pay twice. Timeouts, 5xx and dropped sockets are `UNKNOWN`; reconcile by idempotency key.

> [!TRAP]
> **"We secure it with the fingerprint prompt."** `onAuthenticationSucceeded` runs in your process and can be hooked to fire without a match. Biometrics count only when bound to a Keystore operation: a key with user authentication required, unlocked through a `CryptoObject`, whose signature the server verifies.

> [!TRAP]
> **Creating the idempotency key in an OkHttp interceptor.** A per-request key only protects retries inside one process. The key belongs to the user's intent, is created at Confirm, and is persisted in Room before the first attempt so a worker can reuse it after process death.

> [!TRAP]
> **Launching the submit in `viewModelScope` and nothing else.** Back press cancels it mid-flight, leaving needless `UNKNOWN` states, and process death loses any in-memory retry. Submit in an application scope and reconcile from WorkManager.

> [!TRAP]
> **Gating the app on `MEETS_STRONG_INTEGRITY`.** It needs a recent security patch and hardware-backed signals, so it excludes real customers on older phones. Use verdicts as risk tiers and let the server decide per action.

> [!WARNING]
> **Pins with no backup, no expiration and no way to turn them off.** When the key changes, every installed version stops talking to the API. By default don't pin. If a contract demands it, pin your own key plus a backup, never the CA's intermediate, and set `pin-set expiration`.

> [!WARNING]
> **Relying on file-based encryption for "encrypted at rest".** Credential-encrypted storage is readable from first unlock until reboot, including while the screen is locked. Encrypt the history database with a key that requires an unlocked device.

Other common misses: `Double` for amounts, amounts in FCM payloads, caching revealed card numbers, `FLAG_SECURE` forgotten on dialogs, and Keystore aliases left behind after logout.

## Interview questions

### Q1. How do you guarantee a transfer happens exactly once?

I aim for exactly-once effect: at-least-once delivery plus idempotent processing. At Confirm the app creates a UUIDv7 idempotency key, serialises the envelope once, signs those bytes with the device key, and inserts the intent into a Room outbox before sending. Every retry, including one from a worker after process death, sends the same key and the same bytes. The server stores key, payload hash and result in the same transaction as the ledger entries, so a retry returns the stored result and a reused key with a different payload gets a 422. A timeout is never "failed": the client reconciles by key.

### Q2. What does the app do when it does not know whether a transfer succeeded?

The intent goes to `UNKNOWN` and the UI says "Confirming your transfer". The repository queries the server by key straight away, then again on `ON_START`, on connectivity, on an FCM money event and from a unique WorkManager job. Found means adopt the server state. A definitive 404 means resend the same signed bytes, which is safe: either the transfer goes through once, or the signed challenge has expired and the server refuses it for good, and only then the app says "nothing was sent". If the lookup itself fails, the intent stays `UNKNOWN`. A false failure is worse than a short wait, because it causes a second payment.

> [!SENIOR]
> Name the distinction between "not found" and "lookup unavailable". Collapsing them, a common shortcut, is exactly how an executed transfer gets shown as failed during a backend incident.

### Q3. Walk me through device binding on Android.

After login the app fetches a server challenge and generates an EC P-256 key in the Keystore with the challenge as attestation challenge, user authentication required per use with `BIOMETRIC_STRONG`, invalidation on new biometric enrolment, and unlocked device required, in StrongBox if available. It sends the public key, the attestation certificate chain and a Play Integrity token to the server. The server validates the chain to Google's root, checks the challenge, package name, signing certificate digest, security level, boot state, patch level and revocation status, then stores the device. Later sensitive requests carry a signature over the body including a fresh challenge. That is possession plus inherence in one gesture, which is how we meet strong customer authentication.

### Q4. Why is `BiometricPrompt` without a `CryptoObject` not enough?

Because then the only output is a callback in our process. On a rooted device or with a hooked app, `onAuthenticationSucceeded` can be invoked without any finger, and the server cannot tell. With a `CryptoObject` wrapping a `Signature` for a key that requires authentication, the Keystore only allows `sign()` after the secure hardware saw a Class 3 match, so the proof is the signature itself, verified by the server. Without a crypto operation, biometrics are a UX gate, which is fine for unlocking the UI but not for authorising money.

### Q5. TEE or StrongBox, and what does key attestation tell the server?

Both keep the private key out of the app process. StrongBox is a separate secure element with its own CPU and storage, more resistant to physical and side-channel attacks, but slower, not on every device and with fewer algorithms. I request StrongBox, fall back to the TEE on `StrongBoxUnavailableException`, and let attestation tell the server which one it got. Attestation is a certificate chain from the key up to a Google root, with an extension that describes the key. The server trusts only the copy nearest to the root and reads from it: security level, key properties such as authentication requirements, the attestation challenge, the app's package and signing certificate, verified boot state and OS patch level. The server can then set limits by security level instead of trusting the app's claim.

### Q6. How do you use Play Integrity without locking out real users?

Standard requests: prepare the token provider early, then request a token per sensitive action with `requestHash` set to the SHA-256 of the exact body. The server decodes it with Google's API, checks the hash, the package, `PLAY_RECOGNIZED`, the certificate digest and the device labels, and feeds all of that into the risk engine. I never block at app start: since 2025 the strong label requires a recent security patch, and Play services can be missing or offline. Weak verdicts lower limits or trigger step-up. Retry once on `INTEGRITY_TOKEN_PROVIDER_INVALID` and send "no token" on other errors, so the server decides.

### Q7. Where does each piece of work run when the user confirms a transfer?

The prompt runs on the main thread from the activity. The signature is produced inside the authentication callback and handed to a coroutine. The submit runs in an application-scoped coroutine so back navigation does not cancel it; the ViewModel only awaits it and then observes the intent in Room. The reconcile work is enqueued before the request leaves. Room writes go through suspend DAOs, network through OkHttp on its own threads, Keystore generation on `Dispatchers.IO`. Recovery after process death is WorkManager unique work with a network constraint, expedited if quota allows. No foreground service: nothing here is long-running or user-initiated in the FGS sense.

### Q8. How do you defend against overlay attacks and malicious accessibility services?

On the confirm button, ignore touches when the window is obscured (`filterTouchesWhenObscured`, or check the obscured flags on the `MotionEvent`), and on API 31 and above hide non-system overlays with `setHideOverlayWindows(true)` while sensitive screens are visible. For accessibility abuse, `accessibilityDataSensitive` on API 34 and above hides sensitive views from services that are not declared accessibility tools, so TalkBack still works. Malware can lie in that declaration, so it is also a signal: enabled non-system services and the Play Integrity app access risk verdict go to the risk engine, which steps up or holds. Screen recording and casting are blocked on sensitive windows with `FLAG_SECURE`, and recording callbacks on API 34 and 35 add signals. The theme is the same as everywhere in this design: the client mitigates what it can and reports the rest.

### Q9. How do you store tokens now that `EncryptedSharedPreferences` is deprecated?

Access token in memory only. Refresh token encrypted with AES-256-GCM under a Keystore key and written to DataStore; Tink with a Keystore-wrapped keyset is the library option. The key does not require user authentication, so a background refresh can run, but it is non-exportable and excluded from backups along with the file. Refresh requests are also signed by a second device key that needs no biometric, so a stolen refresh token is useless on another device. On restore to a new phone the key is gone, decryption fails, and the app treats that as a new device that must log in and bind again.

### Q10. How does Google Pay top-up work, and where does the money get credited?

The app checks `isReadyToPay`, shows the official button, builds a `PaymentDataRequest` with networks, auth methods, a gateway tokenisation spec for our provider and the amount, and launches `loadPaymentData` through the Activity Result contract. The result holds a token encrypted for the provider; the app sends it with an idempotency key created for that sheet. The server charges through the provider, handles 3-D Secure where needed, and credits the ledger only after the charge succeeds. The app never parses, stores or logs the token. For the virtual card, Google Wallet push provisioning gives a device token rather than the real card number.

### Q11. How do you keep transaction history readable offline and still secure?

Room is the single source of truth for history, filled by a Paging `RemoteMediator`, so the list works offline. App-private storage alone is not enough because file-based encryption leaves it readable from first unlock even while locked, so the database uses SQLCipher with a random key wrapped by a Keystore key that requires an unlocked device. The transfer outbox is a separate database, because its worker must run while the phone is locked. The UI shows an "as of" time when offline. Logout, account switch and remote revocation wipe the database, tokens, unsent intents and the account's key aliases. Money movement is disabled offline with an explanation.

### Q12. Why not let users queue transfers offline?

Every input to a safe decision is stale or missing offline: the balance may be spent, limits and fraud checks run on the server, the payee may be blocked, quotes expire, and money leaving hours later surprises the user. True offline payments need stored value and risk rules on the device, which is a different product with different regulation. My outbox survives crashes and flaky networks during a live confirmation, with a short resend window; it does not defer money movement. I state that as a product and risk boundary.

### Q13. A user enrols a new fingerprint. What happens?

Because the key was created with `setInvalidatedByBiometricEnrollment(true)`, it is permanently invalidated: `initSign` throws `KeyPermanentlyInvalidatedException`. That defends against someone adding their own fingerprint to an unlocked phone. The app deletes the alias, asks for full re-authentication (password plus OTP or a selfie check, as the risk engine decides), generates and attests a new key and re-binds. The server marks the old device key revoked and may apply a cooling-off period for large transfers. Telemetry on invalidations helps separate normal enrolment from an attack pattern.

### Q14. A release causes a spike of transfers stuck in `UNKNOWN`. What do you do?

First, client or server: dashboards by version code show whether only the new release is affected. If the backend is degraded, reconciliation keeps users safe while the payments team recovers. If it is the new client (a shorter timeout, a broken status call, a worker that never runs), I halt the Play staged rollout, turn the feature flag back to the old path, and confirm that reconciliation resolves stuck intents when users reopen the app. I check server logs for any key reused with a different payload, which would indicate duplicate risk. The fix ships with a test that drops responses, and an `UNKNOWN`-rate alert per version becomes a rollout gate.

## Recap

- The server ledger is the truth; the Android client sends signed, idempotent intents and renders server state, including "unknown".
- Idempotency key created at Confirm, envelope serialised and signed once, both persisted in Room before the first byte is sent.
- Timeouts and 5xx are `UNKNOWN`; reconcile by key on `ON_START`, connectivity, push and from WorkManager unique work.
- Submit in an application scope, recover through WorkManager; no foreground service needed.
- Device binding: EC P-256 Keystore key, StrongBox when available, per-use `BIOMETRIC_STRONG`, invalidated on enrolment, attested to the server.
- Biometrics only count through a `CryptoObject`; Play Integrity and root or overlay signals are risk inputs, never app-start gates.
- Android threats are overlays, accessibility abuse, screen capture and scam calls: mitigate locally, report the rest.
- Don't pin by default; if a contract demands it, pin your own key plus a backup, with an expiration. CT is on by default for apps targeting Android 17.
- Encrypted Room history with an "as of" time, wiped on logout; no money movement offline.
- Money UX: show what is signed, explain definitive failures, never show a false failure, always give a receipt.
