---
title: "Design a Payments and Wallet App in React Native"
summary: How to design a money-moving React Native app that stays correct and secure, covering exactly-once transfers with idempotency keys and an outbox, money types in JavaScript, which security work must be native (device-bound keys, biometrics, attestation, pinning), Apple Pay and Google Pay through a payments SDK, step-up authentication, offline history, OTA risks and code signing, compliance, testing and rollout.
level: senior
tags: [system-design, payments, wallet, security, idempotency, biometrics, attestation, ota, react-native]
checked: 2026-12-23
---

## Overview

> "Design a mobile wallet in React Native for iOS and Android. Users hold a balance, top up with a card, Apple Pay or Google Pay, send money to contacts, pay merchants by QR code and see their transaction history. The company is regulated. Walk me through the client."

A payments round is a **correctness and trust** round. The interviewer wants to hear four things, and a React Native candidate is probed hardest on the last two:

1. **Money moves exactly once**, even when the network drops at the worst moment, the user taps twice or the app is killed mid-request.
2. **The user always sees the truth** about their money: no optimistic balances, no false "failed" when the transfer went through.
3. **Security is layered and honest** about what each layer protects. In React Native this starts with a hard question: **what must not live in JavaScript?** Keys, biometric binding, attestation and card data belong in native code or vetted native SDKs. JavaScript holds flows and state, never secrets.
4. **The delivery model is safe.** React Native's OTA updates can change the money flow without a store review. That is a superpower for fixing bugs and a serious risk if the update pipeline is not signed, gated and audited.

The core idea to state early: **one idempotency key per user confirmation, persisted before the first request, reused on every retry, and reconciled after any unknown outcome; device-bound keys in the Secure Enclave and Android Keystore sign high-risk requests; JavaScript orchestrates, native code holds secrets; the server is the source of truth for balances and limits.**

> [!NOTE]
> **Coming from Flutter or iOS:** the architecture is the same as a native wallet. What changes is the trust boundary: your TypeScript ships as a bundle that can be inspected and, with OTA, replaced after review. Treat the JS layer like a web front end talking to a hardened native core, much as a Flutter app keeps keys in platform code behind a method channel.

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Stored-value wallet, or a front end for bank accounts? | Who holds the ledger, regulatory scope | Stored-value wallet with our own ledger, licensed e-money issuer |
| Which payment methods for top-up? | Card handling and PCI scope | Cards, Apple Pay and Google Pay through a payments provider SDK (Stripe in this answer) |
| Peer-to-peer and merchant QR payments? | Recipient model, limits, fraud | Both |
| Markets and currencies? | FX, formatting, regulation (PSD2 strong customer authentication in Europe) | UK and EU first, multi-currency balances |
| Expo or bare React Native? | How native security modules are written and configured | Expo with development builds; custom native modules through the Expo Modules API or Turbo Modules |
| OTA updates allowed? | Risk model for changing money flows after review | Yes, signed, gated by runtime version, with stricter rules for payment code |
| Offline requirements? | Whether transfers can be queued | View balance and history offline; no offline money movement |
| Minimum OS? | Attestation and biometric APIs | iOS 16, Android 9 (API 28) |

### Functional requirements

1. Sign up with identity verification (KYC) through a vendor SDK; log in with passkey or password plus OTP; biometric unlock.
2. View balances per currency and transaction history with search.
3. Top up with card, Apple Pay or Google Pay.
4. Send money to a contact or account; request money; pay a merchant by scanning a QR code.
5. Step-up authentication for risky actions (new recipient, large amount, new device).
6. Notifications for incoming money and completed payments.
7. Freeze the wallet, manage devices, view statements.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Duplicate transfers caused by the client | zero, by design |
| False failure shown for a completed transfer | zero; unknown outcomes are reconciled, never guessed |
| Time from Confirm to result | p50 under 1.5 s, p95 under 4 s |
| Cold start to balance visible | p50 under 1.5 s from encrypted cache |
| Crash-free sessions | 99.95 percent |
| Security | keys in hardware where available, MASVS L2 controls, no secrets in the JS bundle |
| Auditability | every money action traceable to user, device, app version and OTA update ID |
| Accessibility | WCAG 2.2 AA; amounts read correctly by screen readers |

### Scale estimates

- 5 million monthly active users, 30 million transactions a month, about 12 per second on average and 10 to 20 times that at payday peaks.
- History: a heavy user has thousands of items; the client caches the most recent few hundred and pages the rest.
- Balance reads dwarf writes; balance is cached on the client with an "as of" time and refreshed on foreground, push and after every money event.
- Unknown outcomes: at a 0.5 percent timeout rate, about 150,000 transfers a month need reconciliation. The design must make that path boring.

### Out of scope

The ledger and payment processing back end, fraud models, KYC vendor internals, and the web dashboard.

### High-level architecture

```mermaid
flowchart TD
  subgraph JS["JavaScript: flows and state"]
    UI["Screens: send, top-up, history, QR pay"]
    SM["Send flow state machine"]
    TS["Transfer service and outbox"]
    QC["Server cache: balance and history"]
    API["Typed API client"]
  end
  subgraph NATIVE["Native: secrets and platform security"]
    DK["Device key module: Secure Enclave and Keystore"]
    BIO["Biometric prompt bound to key use"]
    ATT["App Attest and Play Integrity"]
    PIN["TLS pinning in the native HTTP stack"]
    SS["Secure storage: Keychain and Keystore"]
    PAY["Payments SDK: card fields, Apple Pay, Google Pay, 3DS"]
    DB["Encrypted SQLite"]
  end
  subgraph BACKEND["Backend"]
    GW["API gateway"]
    WAL["Wallet and transfer service"]
    LED["Ledger"]
    RISK["Risk and step-up service"]
    PSP["Payment provider"]
  end
  UI --> SM --> TS --> API
  UI --> QC --> API
  TS --> DK
  DK --- BIO
  API --> PIN --> GW
  API --> ATT
  TS --> DB
  QC --> DB
  UI --> PAY --> PSP
  GW --> WAL --> LED
  WAL --> RISK
  PSP --> WAL
```

### The JS versus native split

This is the part of the answer that is specific to React Native, and interviewers push on it.

| Concern | Where it lives | Why |
| --- | --- | --- |
| Screens, flows, validation, formatting | JavaScript | Product logic that benefits from one codebase and fast iteration |
| Idempotency keys, outbox, reconciliation | JavaScript, persisted in encrypted SQLite | Business logic; correctness comes from the protocol, not from where it runs |
| Private keys for device binding and request signing | Native: Secure Enclave on iOS, Android Keystore (StrongBox where available) | Keys must never be extractable; JS only receives signatures and public keys |
| Biometric check for sensitive actions | Native, **bound to key use** | A boolean "biometric passed" returned to JS can be faked by patching the bundle or hooking the call |
| App and device attestation | Native APIs (App Attest, Play Integrity) through `@expo/app-integrity` | Platform APIs; verdicts are verified on the server, never trusted in JS |
| TLS certificate pinning | Native HTTP stack (OkHttp and the iOS URL loading system) configured from JS | `fetch` in React Native is backed by native networking; pinning must hook there |
| Tokens at rest | Keychain and Keystore through `expo-secure-store` or `react-native-keychain` | Hardware-backed encryption; never MMKV or AsyncStorage |
| Card numbers, CVC, Apple Pay and Google Pay tokens | The payment provider's native SDK UI (`@stripe/stripe-react-native`) | Card data never enters our JS state, logs or servers, which keeps PCI DSS scope small |
| Screen capture and app switcher protection | Native flags (`FLAG_SECURE`, a privacy cover in the scene delegate) | Must apply before the OS snapshot, faster than a JS render |

> [!SENIOR]
> The principle is not "native is secure, JS is insecure". Both run on a device the attacker controls. The principle is **minimise what a modified bundle can do**: if JS never holds a key, never decides that biometrics passed, and never sees a card number, then a tampered bundle can at most ask the user to approve something, and the server, which verifies signatures, attestation and limits, still decides.

### Library choices

| Need | Choice | Notes |
| --- | --- | --- |
| Card entry, Apple Pay, Google Pay, 3-D Secure | `@stripe/stripe-react-native` (0.88 in December 2026) | `PlatformPayButton` and `confirmPlatformPayPayment` for wallets, Payment Sheet for cards; 3DS challenges handled by the SDK; config plugin sets the Apple Pay merchant ID |
| Secure storage | `expo-secure-store` (or `react-native-keychain` 11 in bare apps) | Keychain with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`; Android Keystore-backed encryption |
| Device-bound signing key with biometric gate | Our own native module (Expo Modules API or Turbo Module) | Small, audited, owned by the security team; generic libraries rarely give the exact key policy you need |
| Attestation | `@expo/app-integrity` | `generateKeyAsync`, `attestKeyAsync`, `generateAssertionAsync` on iOS; `prepareIntegrityTokenProviderAsync` and `requestIntegrityCheckAsync` on Android |
| Passkeys | `react-native-passkey` or the platform credential APIs | Phishing-resistant login; needs associated domains and Digital Asset Links |
| Pinning | `react-native-ssl-public-key-pinning` | Pins public key hashes in the native stack for `fetch` and axios |
| Screen capture | `expo-screen-capture` | Blocks capture where the OS allows and reports screenshots |
| Encrypted database | `op-sqlite` with SQLCipher, or `expo-sqlite` with SQLCipher enabled | Key stored in secure storage |
| Server state | TanStack Query | Balance and history; no optimistic balance updates |

### Module breakdown

| Package | Contents | Owner |
| --- | --- | --- |
| `money` | `Money` type, arithmetic in minor units, formatting with `Intl.NumberFormat`, parsing user input | Platform |
| `transfers` | Send flow state machine, transfer service, outbox, reconciliation | Payments team |
| `topup` | Stripe integration, wallet buttons, card flows | Payments team |
| `history` | History list, search, statements, encrypted cache | Wallet team |
| `security-native` | Device key module, attestation wrapper, pinning setup, privacy cover | Security team, with CODEOWNERS on every change |
| `auth` | Login, passkeys, session, token refresh, step-up | Identity team |
| `platform/*` | API client, flags, analytics with PII scrubbing, design system | Platform |

### Data model

```typescript
// money/src/Money.ts: amounts are integers in minor units, never JavaScript numbers with decimals.
export type CurrencyCode = 'GBP' | 'EUR' | 'USD' | 'JPY';

export interface Money {
  readonly minor: bigint; // 12.34 GBP is 1234n
  readonly currency: CurrencyCode;
}

// transfers/src/types.ts
export type TransferState =
  | 'draft' // being edited, nothing persisted
  | 'submitting' // persisted with an idempotency key, request in flight
  | 'unknown' // timeout or transport error: we do not know the outcome
  | 'pending' // the server has it, the outcome is not final yet
  | 'completed'
  | 'failed'; // definitive failure from the server, with a code

export interface TransferIntent {
  idempotencyKey: string; // created when the user confirms, never replaced
  recipientId: string;
  amount: { minor: string; currency: CurrencyCode }; // bigint serialised as a string for storage
  note?: string;
  state: TransferState;
  serverTransferId?: string;
  failureCode?: string;
  signedEnvelope?: string; // canonical body plus device signature, reused on retries
  stepUp?: { type: string; challenge: string; proof?: string }; // asked by the server; proof added after the check
  createdAt: number;
  lastAttemptAt?: number;
  attempts: number;
}

export interface HistoryItem {
  id: string;
  kind: 'topup' | 'transfer_out' | 'transfer_in' | 'merchant' | 'refund' | 'fee';
  amount: { minor: string; currency: CurrencyCode };
  status: 'pending' | 'completed' | 'reversed';
  counterparty: { name: string; avatarUrl?: string };
  createdAt: string;
  settledAt?: string;
  relatedId?: string; // a refund points at its original payment
}
```

Local storage: an encrypted SQLite database holds the outbox (`TransferIntent` rows), a cache of recent `HistoryItem` rows and the last balance with its "as of" time. The database key and the refresh token live in secure storage. Nothing about money lives in MMKV or AsyncStorage.

### API contract

```bash
# Device binding after login
POST /v1/devices
{ publicKey, platform: "ios" | "android", attestation: { keyId, attestationObject } | { integrityToken }, deviceName }
-> 201 { deviceId }

# Single-use challenge for a sensitive action
POST /v1/challenges { purpose: "transfer" | "add_recipient" | "change_limits" }
-> { challenge, expiresAt }

# Create a transfer: idempotent on the key, signed by the device key
POST /v1/transfers
Idempotency-Key: 6f1c2f0e-...            # created when the user tapped Confirm
X-Device-Id: ...
X-Signature: base64(ECDSA P-256 over the canonical body)
X-App-Assertion: ...                     # App Attest assertion or Play Integrity token, high-risk only
{ recipientId, amount: { minor: "5000", currency: "GBP" }, note, challenge, clientCreatedAt }
-> 201 { transferId, state: "pending" | "completed" }
-> 200 same body if the key was already used with the same payload
-> 422 { code: "idempotency_key_reused" }  # same key, different payload: a client bug
-> 403 { code: "step_up_required", stepUp: { type: "biometric_signature" | "otp" | "selfie", challenge } }
-> 409 { code: "insufficient_funds" | "limit_exceeded" | "recipient_blocked" }

# Reconciliation by key
GET /v1/transfers/by-key/{idempotencyKey}?challenge=...
-> 200 transfer                # state "pending" while the first request is still running, never 404
-> 404 { expired: boolean }  # never received; expired: its challenge has lapsed, so a late copy is refused

GET /v1/balance
GET /v1/history?cursor=...&limit=50

# Top-up through the payment provider
POST /v1/topups { amount, method: "card" | "apple_pay" | "google_pay" }
-> { clientSecret }   # provider PaymentIntent secret, used by the SDK on the device
```

Contract rules:

- **Amounts are strings of integer minor units** in JSON, because JSON numbers become JavaScript doubles and lose precision above 2^53 and on decimal fractions.
- **4xx with a business code means definitely not done; timeouts, 5xx, 408, 429 and dropped connections mean unknown.** `idempotency_key_reused` is not a business code: the first request with that key may have moved money, so look it up. The client must never map "unknown" to "failed".
- **The server stores the idempotency key with a hash of the request** and returns the stored result for the same key and payload. The full response can be deleted after, for example, 7 days, but the key and the outcome stay with the transfer for good. If keys expired, a phone that was off for longer would get a 404 for a transfer that did execute, and say "nothing was sent". The hash leaves out the step-up proof, so a retry with proof is not a mismatch.
- **The key is looked up before the single-use challenge is checked.** Otherwise a resend of the same envelope is refused as "challenge used" after the money has moved, and the client shows a false failure.
- **A key whose first request is still running answers `pending`.** Otherwise a slow request could commit just after the client heard "404, expired" and told the user that nothing was sent.
- **FX quotes have an ID and expiry**; the confirmed quote is the charged rate.

### Exactly-once transfers, explained

Exactly-once delivery over a network is impossible; **exactly-once effect** is at-least-once delivery plus idempotent processing on the server.

```mermaid
sequenceDiagram
  participant U as User
  participant JS as Send flow
  participant OB as Outbox in SQLite
  participant NK as Native key module
  participant S as Transfer service
  participant L as Ledger
  U->>JS: Confirm send 50 GBP
  JS->>NK: sign canonical body with challenge
  NK->>U: biometric prompt
  NK-->>JS: signature
  JS->>OB: save intent key K state submitting
  JS->>S: POST transfers with key K and signature
  S->>S: lock K, not seen before
  S->>L: debit and credit in one transaction
  S-->>JS: response lost, timeout
  JS->>OB: state unknown
  JS->>S: GET transfers by key K
  S-->>JS: completed
  JS->>OB: state completed
  JS-->>U: Sent
```

Client rules:

1. **One intent per Confirm tap.** The Confirm button is disabled while an intent for this screen is in flight. Because the disabled state only appears with the next render, the service also joins a second tap to the confirmation already running.
2. **Persist the intent and key before the first byte is sent.** If the app is killed after sending, the next launch finds a `submitting` row and reconciles.
3. **Timeouts and transport errors move the intent to `unknown`, never to `failed`.**
4. **Reconcile unknown intents by key**: found means adopt the server's state; "never received" while the envelope's challenge is still valid means resend the **same signed envelope** with the same key; once the server says that challenge has expired, it will refuse even a late copy, so mark the intent failed and tell the user nothing was sent. The server decides expiry, not the phone's clock.
5. **On launch and on foreground, reconcile every `submitting`, `unknown` and `pending` intent** before the send screen shows any result.
6. **Single-flight reconciliation**: launch and a push notification can both trigger it; coalesce them into one run so the same intent is not resent twice in parallel (harmless thanks to the key, but wasteful and confusing in logs).

> [!SENIOR]
> Explain why the outbox does not allow queued offline transfers: the balance shown offline may be stale, limits and fraud checks need the server, the recipient may have been blocked, and a payment that executes hours after the user pressed Confirm surprises them. The outbox exists to survive crashes and flaky networks during a live confirmation, not to defer money movement. That boundary is a product and risk decision worth saying out loud.

### Money in JavaScript

JavaScript has one number type for non-integers: a 64-bit binary floating point. `0.1 + 0.2` is `0.30000000000000004`, and `19.99 * 100` is `1998.9999999999998`. For money that is unacceptable. The rules:

- **Represent amounts as integer minor units.** Use `bigint` (supported by Hermes) or a well-tested decimal library; never `parseFloat` user input.
- **Parse user input as a string** into minor units using the currency's exponent (JPY has 0, GBP has 2, some currencies have 3).
- **Format with `Intl.NumberFormat`** and the currency code, for the user's locale. Do not hand-build "£" plus digits.
- **Never mix currencies** in arithmetic; the type throws.
- **The server computes fees and FX**; the client displays the server's quote and never recomputes a total that will be charged.

### State layers

| State | Layer | Rule |
| --- | --- | --- |
| Balance | TanStack Query, cached encrypted for cold start, shown with "as of" | **No optimistic updates.** Refetch after any money event, on foreground and on push |
| History | TanStack Query infinite query, recent pages cached encrypted | Merge by server ID; pending items update in place; refunds are new items |
| Send flow | A reducer or XState machine local to the flow | Explicit states: editing, reviewing, authenticating, submitting, result, unknown |
| Outbox | Encrypted SQLite, owned by the transfer service | Source of truth for in-flight intents across restarts |
| Session and tokens | Memory plus secure storage | Access token in memory only; refresh token in secure storage |
| Feature flags and limits display | Remote config with compiled-in defaults | Limits are enforced by the server, displayed by the client |

> [!TRAP]
> **Using `useOptimistic` or an optimistic cache update for the balance.** React 19 makes optimistic UI easy, and for a "like" button it is right. For money, showing a reduced balance before the server confirms means showing a number that may be false, and users trust the balance above anything else in the app. It is fine to show the transfer itself as "Sending..." immediately; it is not fine to change the balance.

### Threading and concurrency

- **The JS thread runs flows, the outbox and reconciliation.** Everything is asynchronous and single-threaded, so the classic data race is not two threads but **two async paths**: a reconcile triggered by launch and another by a push. Coalesce them with a single in-flight promise.
- **Signing with a biometric-gated key** runs in the native module. The native code shows the system prompt and does the signing on a background queue; JS awaits a promise. Never block the main thread on Keychain or Keystore calls, which can take tens of milliseconds.
- **Secure storage reads are asynchronous.** Read the refresh token once at startup into the session layer, not on every request.
- **Crypto in JS** (hashing a canonical body, for example) is fine for small payloads with a JSI library such as `react-native-quick-crypto`, but private key operations stay in the native key module.

### Device binding and request signing

After login, the app generates a **non-exportable P-256 key pair** in the Secure Enclave (iOS) or Android Keystore (StrongBox if available), with an access policy that **requires biometric authentication for each use** and is invalidated if biometrics change. The public key is registered with the server together with an attestation. From then on, sensitive requests carry a signature over a canonical body that includes a server challenge.

```mermaid
sequenceDiagram
  participant JS as JS auth flow
  participant NK as Native key module
  participant AT as App integrity APIs
  participant S as Server
  JS->>S: login with passkey or password and OTP
  S-->>JS: session and binding challenge
  JS->>NK: generate key, biometric required
  NK-->>JS: public key
  JS->>AT: attest with challenge hash
  AT-->>JS: attestation or integrity token
  JS->>S: register device with public key and attestation
  S->>S: verify attestation with Apple or Google
  S-->>JS: deviceId
```

Why this is stronger than a stored token: a token can be copied off a compromised device and replayed elsewhere; a hardware key cannot be extracted, and each use requires the enrolled biometric on that device. The server verifies the signature with the stored public key, so a tampered JS bundle cannot produce a valid signature without the user's biometric on that device.

> [!TRAP]
> **`LocalAuthentication.authenticateAsync()` returning `success: true` as the security control.** That boolean lives in JavaScript. On a rooted device or with a patched bundle, it can be forced to true. Use it for convenience unlocks of non-sensitive screens, and bind real authorisation to a **key whose use requires biometrics**, so the proof is a signature the server verifies.

### Attestation and device integrity

- **iOS App Attest** (through `@expo/app-integrity`): generate a key once, attest it with a server challenge, then produce **assertions** over request hashes for high-risk calls. The server verifies with Apple's root and checks the counter increases.
- **Android Play Integrity**: prepare a standard integrity token provider with the cloud project number at startup, then request a token over the request hash for high-risk calls. The server decrypts the verdict through Google and checks app integrity, device integrity and account details.
- **Verdicts are risk signals, not gates in JS.** The server combines them with other signals; failing attestation might mean step-up, lower limits or blocking, decided server-side.
- **Root and jailbreak detection in JS is theatre.** Client checks can be hooked; use them only as one more signal sent to the server.
- Attestation has quotas and latency, so use it on device registration and high-risk actions, not on every request.

### Secrets in the bundle and the Hermes bytecode myth

Anything in the JS bundle is public. Hermes bytecode is not encryption: decompilers exist and strings are readable. So:

- **No API secrets, signing keys or "obfuscated" credentials** in JS or in `app.config` values that end up in the bundle. `EXPO_PUBLIC_` variables are public by name and by design.
- Publishable keys (such as the Stripe publishable key) are designed to be public; secret keys never leave the server.
- Obfuscation raises the cost of reverse engineering slightly; it is not a control you rely on.

### Certificate pinning without an outage

The default is not to pin. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. This design assumes that a partner contract demands it.

`fetch` in React Native uses OkHttp on Android and the iOS URL loading system, so pinning must be configured in the native layer, which `react-native-ssl-public-key-pinning` does from JS at startup.

- Pin **public key hashes (SPKI)**, not certificates, so certificate renewals with the same key do not break the app.
- Pin **at least two keys that you control**: the current server key and a backup key that is created and kept offline. Never a CA's intermediate.
- Pin only **your own API domains**, not third-party SDK domains you do not control.
- Have a **remote kill switch** (delivered through a channel that does not depend on the failing pin, for example a signed config file on another domain, or the next signed OTA update) and a **pin expiry** policy so an old app version does not become a brick when keys rotate.
- Report pin failures to monitoring: a spike means either an attack or a mis-rotation.

### Apple Pay, Google Pay and cards

- The server creates a **PaymentIntent** with the provider and returns its client secret.
- The app shows the platform wallet button (`PlatformPayButton`) when `isPlatformPaySupported` says it is available, and calls `confirmPlatformPayPayment` with the client secret and the cart summary. The provider SDK talks to Apple Pay or Google Pay, receives the network token, and confirms with the provider.
- For cards, the provider's **Payment Sheet** or native card field collects the number. The card number never touches our JS state, our logs or our servers, which keeps our PCI DSS scope as small as possible.
- **3-D Secure** challenges (strong customer authentication under PSD2) are presented by the SDK.
- The top-up is credited to the wallet **only when the provider's webhook reaches our server**, not when the SDK returns success on the device. The app shows "Top-up processing" and refetches the balance.
- The Apple Pay merchant identifier and Google Pay enablement are configured through the SDK's config plugin, so they are native configuration and need a binary build.

### Step-up authentication and fraud

The server decides when to step up, based on amount, recipient age, device age, attestation verdict, location and velocity. It answers `403 step_up_required` with a type and challenge. The client:

1. Keeps the intent and its idempotency key unchanged.
2. Runs the requested step: a biometric signature over the new challenge (native key module), an OTP, or a selfie liveness check through the KYC vendor's SDK.
3. Retries the same intent with the step-up proof attached.

The send flow state machine has an explicit `steppingUp` state so the UI never loses the intent during a multi-step check.

### Offline history

- Recent history and the last balance are cached in the **encrypted SQLite database**, so the app opens instantly with an "as of 10:42" label.
- Offline, the app is **read-only for money**: send, top-up and QR pay are disabled with a clear message.
- Logout wipes the database, the secure storage items for the session, image caches of avatars and any pending intents (after reconciling them if online).
- Account switching on one device is a full session teardown, tested end to end.

### Real-time and push

- Push notifications tell the user that money arrived; they are **hints**, not data. On receipt or on tap, the app refetches balance and history.
- Push payloads contain no amounts or names when the device is locked, unless the user opted in, because lock screens are visible to others.
- Data-only background pushes are not reliable on either platform; correctness never depends on them.
- A WebSocket for live updates is optional; foreground refetch plus push covers most needs at lower cost.

### Screen privacy

- `FLAG_SECURE` on Android (through `expo-screen-capture`) prevents screenshots and hides the app content in the recent apps screen.
- On iOS, screenshots cannot be blocked in general; the app can detect them and blank recordings. The **app switcher snapshot** must be covered by a native privacy view added when the scene resigns active, because a React render triggered by `AppState` may not commit before the OS takes the snapshot.
- Mask balances optionally ("tap to reveal") for users in public places.
- Disable autocorrect and suggestions on sensitive inputs; never copy account numbers to the clipboard without a timeout clear.

### OTA updates in a payments app

OTA is where React Native differs most from a native wallet, and a senior answer treats it as a security design topic.

- **Threat**: whoever can publish an update can change where money goes, what the confirmation screen shows, or what is sent to the server. The update pipeline is part of the attack surface.
- **Controls**:
  1. **Code signing of updates**. `expo-updates` supports end-to-end code signing: the app embeds a certificate and refuses updates not signed by the matching private key, which lives in a hardware security module or a locked-down CI secret, not on a laptop.
  2. **Runtime version or fingerprint gating** so an update only reaches binaries with matching native code.
  3. **Two-person rule** for publishing to production channels, with audit logs, the same as for server deploys.
  4. **Staged rollout** of updates with automatic monitoring of transfer error rates and unknown-outcome rates by update ID, and a one-command rollback.
  5. **Server-side enforcement** of everything that matters: limits, recipients, amounts and signatures are verified by the server, so a malicious update can mislead the user but cannot bypass server checks.
- **Store policy**: OTA must only change JS and assets, must not change the app's primary purpose, and must not bypass review for new features in a way that violates the guidelines. Bug fixes and content changes are the intended use.
- App Center's CodePush was retired on 31 March 2025; teams use EAS Update, a self-hosted CodePush server, or another provider. Whatever the provider, require signing.

> [!WARNING]
> **An unsigned OTA channel in a money app is a remote code execution path into every user's wallet.** If your OTA provider or self-hosted server does not support signature verification on the device, that alone is a reason to change provider or disable OTA for payment flows.

### Failure modes and edge cases

| Failure | Client behaviour |
| --- | --- |
| Timeout after sending a transfer | Intent goes to `unknown`; reconcile by key; show "Checking your payment" with a progress state, never "Failed" |
| App killed after sending | Next launch reconciles `submitting` intents before any send UI |
| Double tap on Confirm | The second tap joins the confirmation in progress; it must never create a second key, because a second key is a second payment |
| Step-up required | Keep the intent; run the step; retry with the same key |
| Biometrics changed (new fingerprint added) | Key is invalidated by its policy; signing fails with a specific code; re-bind the device after password and OTP |
| Device clock wrong | Server uses its own time for challenges; client timestamps are informational |
| Push received for unknown transfer | Refetch; never trust push payload for amounts |
| Pin validation fails | Block the request, report, show "secure connection failed"; check for a remote rotation notice |
| Attestation service unavailable | Server decides: allow with lower limits or require step-up; client never blocks on its own |
| OTA update causes errors | Automatic rollback on error-rate threshold; the binary's embedded bundle remains a safe fallback |
| Top-up SDK reports success but webhook delayed | Show "processing", poll balance with backoff, notify when credited |
| Recipient changed between review and confirm | Signed canonical body includes recipient ID; server rejects if it does not match the challenge context |

### Error UX for money

- **Say whether money moved.** "Your payment was not sent. No money left your account." or "We are confirming your payment. This can take a minute." Never "Something went wrong" after Confirm.
- **Give the next step**: retry, edit amount, contact support with a reference code.
- **Never show a raw server message** to the user; map codes to reviewed copy, localised.
- **Unknown states have their own screen** that survives app restarts and resolves itself when reconciliation finishes.
- **Accessibility**: amounts are read as currency by screen readers (format with `Intl` and set `accessibilityLabel` where the visual string is abbreviated).

### Performance

- Cold start shows the cached balance from the encrypted database within the first second; the network refresh follows.
- History uses FlashList with memoised rows and server-side search for anything beyond the cached pages.
- The send flow is preloaded (lazy chunk loaded after first frame) so tapping "Send" is instant.
- Avoid large crypto in JS; use the native module or a JSI crypto library.
- Keep the Stripe SDK and KYC SDK initialisation lazy: initialise when the user first opens top-up or verification, not at launch.

### Compliance and audit

- Every money action logs user ID, device ID, app version, **OTA update ID**, request ID and idempotency key, server-side. The client sends app version and update ID as headers on every request.
- Client logs never contain full account numbers, card data, tokens or names; analytics events are scrubbed by an allow-list, not a deny-list.
- Data retention and deletion follow the regulator's rules; the client wipes local data on logout and account closure.
- Strong customer authentication (PSD2) requires two of knowledge, possession and inherence; device binding is possession, biometrics is inherence, password or passkey covers the first factor.
- Accessibility and clear terms are regulatory expectations in many markets, not optional polish.

### Testing

- **Unit tests** for `Money` (property-based tests with a library such as fast-check: parse then format round-trips, addition is associative, currency mismatch throws), the send flow reducer, and reconciliation rules with a fake clock.
- **Contract tests** for the API client against recorded server responses, including the 422, 403 step-up and 409 codes.
- **Fault injection**: a test server that drops responses after committing, returns 500 after committing, delays beyond the timeout, and returns 404 for a key that will appear later. The client must never show a false failure or send a second debit.
- **Native module tests** in XCTest and JUnit for key generation, biometric policy and invalidation.
- **End-to-end** with Detox or Maestro on real devices for login, bind, top-up with test cards and wallets in the provider's test mode, send, step-up, logout and re-login as another user.
- **Security testing**: an external penetration test each major release, MASVS checklist, and checks that the bundle contains no secrets (a CI step that scans the built bundle for key patterns).

### Observability

- Dashboards for transfer success, `unknown` rate, reconciliation outcomes and time to resolve, step-up rates, top-up provider errors, pin failures and attestation failures, all segmented by app version and OTA update ID.
- Alerts on a rise in `unknown` outcomes or duplicate-key 422s (a client bug signal).
- Crash and JS error reporting with source maps for every OTA update; native crashes symbolicated.

### Rollout and feature flags

- New payment flows behind server-controlled flags, enabled per market and per cohort.
- Binary releases through phased release on the App Store and staged rollout on Google Play; OTA updates through percentage rollouts with automatic rollback.
- Kill switches for top-up methods, QR payments and new recipients, so an incident can be contained without a release.
- Minimum supported version enforced by the server, with a forced-update screen for security fixes.

### Trade-offs to state

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Offline transfers | Not allowed | Queue and send later | Stale balance, limits and fraud need the server |
| Balance display | Server value with "as of" | Optimistic local balance | Trust beats perceived speed |
| Biometric check | Key-bound signature | Boolean from `LocalAuthentication` | Server-verifiable proof |
| Card entry | Provider SDK UI | Own card form | PCI scope, 3DS and wallet support |
| OTA for payment code | Allowed, signed, two-person publish, staged | Disabled entirely | Fast fixes matter in payments too; controls make it safe |
| Native security module | Own small module | Generic biometric library | Exact key policy and an auditable surface |
| Attestation | Signal to server risk engine | Client-side block | Clients can be patched; servers decide |

### What a senior answer adds

- **Exactly-once effect**, stated as at-least-once plus idempotency, with the unknown state and reconciliation, and why there are no offline transfers.
- **The React Native trust boundary**: JS orchestrates, native holds keys and biometric binding, the provider SDK holds card data, the server decides.
- **Money types** that refuse floats and mixed currencies.
- **OTA as an attack surface** with signing, gating, two-person publishing and rollback.
- **Honest security**: what pinning, attestation and root checks do and do not protect, and how they feed a server-side risk engine.
- **Operational readiness**: dashboards for unknown outcomes, kill switches, and the incident playbook.

## Code examples

### A money type that refuses floating point and mixed currencies

```typescript
// money/src/Money.ts
export type CurrencyCode = 'GBP' | 'EUR' | 'USD' | 'JPY';

const EXPONENT: Record<CurrencyCode, number> = { GBP: 2, EUR: 2, USD: 2, JPY: 0 };

export class Money {
  private constructor(
    readonly minor: bigint,
    readonly currency: CurrencyCode,
  ) {}

  static ofMinor(minor: bigint, currency: CurrencyCode) {
    return new Money(minor, currency);
  }

  // Parses user input such as "12.5" or "1,234.56" without ever creating a float.
  // Pass the locale's decimal separator. Commas are never just stripped: "12,50" would become 1250.
  static parse(input: string, currency: CurrencyCode, decimal: '.' | ',' = '.'): Money | null {
    const exp = EXPONENT[currency];
    const [d, g] = decimal === '.' ? ['\\.', ','] : [',', '\\.'];
    const cents = exp === 0 ? '' : `(?:${d}\\d{1,${exp}})?`;
    const pattern = new RegExp(`^(?:\\d+|\\d{1,3}(?:${g}\\d{3})+)${cents}$`);
    const cleaned = input.replace(/\s/g, '');
    if (!pattern.test(cleaned)) return null;
    const [grouped, fraction = ''] = cleaned.split(decimal);
    const whole = grouped.replace(/[.,]/g, '');
    const minor = BigInt(whole) * 10n ** BigInt(exp) + BigInt(fraction.padEnd(exp, '0') || '0');
    return new Money(minor, currency);
  }

  plus(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.minor + other.minor, this.currency);
  }

  minus(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.minor - other.minor, this.currency);
  }

  isPositive() {
    return this.minor > 0n;
  }

  // Exact decimal string such as "12.34", for APIs that want one (payment SDK cart items).
  toDecimalString(): string {
    const exp = EXPONENT[this.currency];
    const negative = this.minor < 0n;
    const abs = negative ? -this.minor : this.minor;
    const divisor = 10n ** BigInt(exp);
    const whole = (abs / divisor).toString();
    const fraction = (abs % divisor).toString().padStart(exp, '0');
    return `${negative ? '-' : ''}${exp === 0 ? whole : `${whole}.${fraction}`}`;
  }

  // Formats for display only. The string is never parsed back for arithmetic.
  format(locale: string): string {
    const exp = EXPONENT[this.currency];
    // Converting to a number is exact for display while the value stays well inside 2^53 minor units.
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    if (this.minor > max || this.minor < -max) throw new Error('Amount too large to format');
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: this.currency,
      minimumFractionDigits: exp,
      maximumFractionDigits: exp,
    }).format(Number(this.minor) / 10 ** exp);
  }

  toJSON() {
    return { minor: this.minor.toString(), currency: this.currency }; // bigint is not JSON-serialisable
  }

  private assertSameCurrency(other: Money) {
    if (other.currency !== this.currency) {
      throw new Error(`Currency mismatch: ${this.currency} and ${other.currency}`);
    }
  }
}
```

> [!NOTE]
> Display is the only place a `Money` becomes a JavaScript number, and only after a range check. Arithmetic, storage and the API always use integer minor units. Test formatting on both platforms, because `Intl` output (symbols, spacing, separators) depends on the locale data in the Hermes build and the OS.

### The native device key module spec

```typescript
// security-native/src/NativeDeviceKey.ts
// A small, audited Turbo Native Module owned by the security team.
// Implementations: Secure Enclave (iOS, kSecAccessControlBiometryCurrentSet)
// and Android Keystore (setUserAuthenticationRequired, setInvalidatedByBiometricEnrollment, StrongBox if available).
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export type KeyInfo = {
  publicKeyDer: string; // base64 SPKI
  hardwareBacked: boolean;
  strongBox: boolean; // Android only, false on iOS
};

export interface Spec extends TurboModule {
  // Creates a non-exportable P-256 key that requires biometric authentication for every use.
  generateKey(alias: string): Promise<KeyInfo>;
  hasKey(alias: string): Promise<boolean>;
  deleteKey(alias: string): Promise<void>;
  // Shows the system biometric prompt and signs the payload natively.
  // Rejects with codes: 'user_cancelled', 'key_invalidated', 'lockout', 'not_enrolled'.
  sign(alias: string, payloadBase64: string, promptTitle: string): Promise<string>; // base64 DER signature
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeDeviceKey');
```

```kotlin
// security-native/android/src/main/java/com/wallet/security/DeviceKeyGenerator.kt
// The key policy is the security control: JS cannot weaken it.
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.spec.ECGenParameterSpec

fun generateBiometricKey(alias: String, useStrongBox: Boolean) {
    val builder = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setUserAuthenticationRequired(true)
        .setInvalidatedByBiometricEnrollment(true)
        .setIsStrongBoxBacked(useStrongBox)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        // 0 seconds plus BIOMETRIC_STRONG: every signature needs a fresh biometric through BiometricPrompt.
        builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    } else {
        // API 28 and 29: -1 means authentication is required for every use of the key.
        @Suppress("DEPRECATION")
        builder.setUserAuthenticationValidityDurationSeconds(-1)
    }
    val spec = builder.build()
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
        initialize(spec)
        generateKeyPair()
    }
}
```

### A transfer service that never reports a false failure

```typescript
// transfers/src/TransferService.ts
import * as Crypto from 'expo-crypto';
import NativeDeviceKey from 'security-native';
import type { TransferIntent } from './types';

export interface OutboxRepository {
  save(intent: TransferIntent): Promise<void>;
  pending(): Promise<TransferIntent[]>; // submitting, unknown or pending: none of them is final
}

type ConfirmDraft = Pick<TransferIntent, 'recipientId' | 'amount' | 'note'>;

type Outcome =
  | { kind: 'accepted'; transferId: string; state: 'pending' | 'completed' }
  | { kind: 'rejected'; code: string } // definitive: money did not move
  | { kind: 'stepUp'; type: string; challenge: string }
  | { kind: 'unknown' }; // timeout, 5xx, 408, 429, dropped connection

export class TransferService {
  private reconciling: Promise<void> | null = null;
  private confirming: Promise<TransferIntent> | null = null;
  private readonly sending = new Set<string>(); // keys with a request in flight

  constructor(
    private readonly outbox: OutboxRepository,
    private readonly http: {
      postTransfer(intent: TransferIntent, timeoutMs: number): Promise<Outcome>;
      getByKey(intent: TransferIntent): Promise<
        | { found: true; transferId?: string; state: 'pending' | 'completed' | 'failed'; code?: string }
        | { found: false; expired: boolean } // expired: the server now refuses this envelope
      >;
    },
  ) {}

  // Called on Confirm. `confirming` is set synchronously, so a second tap that lands before the
  // button is redrawn as disabled joins the first confirmation instead of creating a second key.
  confirm(draft: ConfirmDraft, canonicalBody: string, challenge: string): Promise<TransferIntent> {
    this.confirming ??= this.signAndSend(draft, canonicalBody, challenge).finally(() => {
      this.confirming = null;
    });
    return this.confirming;
  }

  private async signAndSend(draft: ConfirmDraft, canonicalBody: string, challenge: string) {
    const intent: TransferIntent = {
      ...draft,
      idempotencyKey: Crypto.randomUUID(), // created now, never replaced for this confirmation
      state: 'submitting',
      createdAt: Date.now(),
      attempts: 0,
    };

    // Native biometric prompt plus signing. JS only receives the signature.
    // Rejects when the user cancels: nothing was saved or sent yet.
    const signature = await NativeDeviceKey.sign('transfer-key', toBase64(canonicalBody + challenge), 'Confirm payment');
    intent.signedEnvelope = JSON.stringify({ body: canonicalBody, challenge, signature });

    await this.outbox.save(intent); // persisted before the first byte goes out
    return this.send(intent);
  }

  // The flow ran the step-up check: same intent, same key, now with the proof attached.
  resumeAfterStepUp(intent: TransferIntent, proof: string): Promise<TransferIntent> {
    if (!intent.stepUp) throw new Error('No step-up was requested');
    intent.stepUp = { ...intent.stepUp, proof };
    return this.send(intent);
  }

  private async send(intent: TransferIntent): Promise<TransferIntent> {
    this.sending.add(intent.idempotencyKey);
    try {
      intent.attempts += 1;
      intent.lastAttemptAt = Date.now();
      intent.failureCode = undefined;
      const outcome = await this.http.postTransfer(intent, 15_000).catch((): Outcome => ({ kind: 'unknown' }));

      switch (outcome.kind) {
        case 'accepted':
          Object.assign(intent, { state: outcome.state, serverTransferId: outcome.transferId });
          break;
        case 'rejected':
          Object.assign(intent, { state: 'failed', failureCode: outcome.code });
          break;
        case 'stepUp':
          // No money moved yet: the flow runs the check, then calls resumeAfterStepUp.
          Object.assign(intent, {
            state: 'submitting',
            failureCode: `step_up:${outcome.type}`,
            stepUp: { type: outcome.type, challenge: outcome.challenge },
          });
          break;
        case 'unknown':
          intent.state = 'unknown'; // never 'failed'
          break;
      }
      await this.outbox.save(intent);
      return intent;
    } finally {
      this.sending.delete(intent.idempotencyKey);
    }
  }

  // Launch, foreground and push all call this; concurrent calls share one run.
  reconcileAll(): Promise<void> {
    this.reconciling ??= this.runReconcile().finally(() => {
      this.reconciling = null;
    });
    return this.reconciling;
  }

  private async runReconcile() {
    for (const intent of await this.outbox.pending()) {
      // The biometric prompt itself causes a "foreground" event: leave a live request alone.
      if (this.sending.has(intent.idempotencyKey)) continue;
      const result = await this.http.getByKey(intent).catch(() => null);
      if (result === null) continue; // still offline: try again later
      if (result.found) {
        Object.assign(intent, { state: result.state, serverTransferId: result.transferId, failureCode: result.code });
        await this.outbox.save(intent);
      } else if (result.expired) {
        // Never seen, and the server refuses late copies: safe to tell the user nothing was sent.
        Object.assign(intent, { state: 'failed', failureCode: 'not_received' });
        await this.outbox.save(intent);
      } else if (!intent.stepUp || intent.stepUp.proof) {
        await this.send(intent); // same key, same signed envelope
      } // else: waiting for the user to finish the step-up check
    }
  }
}

function toBase64(text: string) {
  // Hermes provides btoa; encode to UTF-8 first so non-Latin notes are safe.
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}
```

### The send flow as an explicit state machine

```tsx
// transfers/src/useSendFlow.ts
import { useReducer } from 'react';

type State =
  | { tag: 'editing' }
  | { tag: 'reviewing'; quoteId: string }
  | { tag: 'authenticating'; quoteId: string }
  | { tag: 'submitting'; key: string }
  | { tag: 'steppingUp'; key: string; type: string }
  | { tag: 'done'; key: string; result: 'pending' | 'completed' }
  | { tag: 'failed'; key?: string; code: string }
  | { tag: 'checking'; key: string }; // unknown outcome, reconciling

type Action =
  | { type: 'review'; quoteId: string }
  | { type: 'confirm' }
  | { type: 'signed'; key: string }
  | { type: 'outcome'; key: string; state: string; code?: string }
  | { type: 'cancel' };

function reducer(state: State, action: Action): State {
  switch (state.tag) {
    case 'editing':
      return action.type === 'review' ? { tag: 'reviewing', quoteId: action.quoteId } : state;
    case 'reviewing':
      if (action.type === 'confirm') return { tag: 'authenticating', quoteId: state.quoteId };
      if (action.type === 'cancel') return { tag: 'editing' };
      return state;
    case 'authenticating':
      if (action.type === 'signed') return { tag: 'submitting', key: action.key };
      if (action.type === 'cancel') return { tag: 'reviewing', quoteId: state.quoteId }; // user dismissed biometrics
      return state;
    case 'submitting':
    case 'steppingUp':
    case 'checking':
      if (action.type !== 'outcome' || action.key !== state.key) return state; // ignore stale outcomes
      if (action.state === 'completed' || action.state === 'pending') return { tag: 'done', key: state.key, result: action.state };
      if (action.state === 'unknown') return { tag: 'checking', key: state.key };
      if (action.code?.startsWith('step_up:')) return { tag: 'steppingUp', key: state.key, type: action.code.slice(8) };
      return { tag: 'failed', key: state.key, code: action.code ?? 'unknown_error' };
    default:
      return state; // 'done' and 'failed' are terminal for this flow
  }
}

export function useSendFlow() {
  const [state, dispatch] = useReducer(reducer, { tag: 'editing' });
  // Disables the Confirm button outside 'reviewing'. A tap before the next render still gets
  // through, which is why TransferService.confirm joins a second call to the first.
  const canConfirm = state.tag === 'reviewing';
  return { state, dispatch, canConfirm };
}
```

### Pinning and the attestation handshake at startup

```typescript
// security-native/src/startup.ts
import { initializeSslPinning } from 'react-native-ssl-public-key-pinning';
import * as AppIntegrity from '@expo/app-integrity';
import { Platform } from 'react-native';

export async function initialiseNetworkSecurity() {
  // Two SPKI hashes of our own keys: the live one and an offline backup. Our API domains only.
  await initializeSslPinning({
    'api.wallet.example': {
      includeSubdomains: true,
      publicKeyHashes: ['LIVE_KEY_SHA256_BASE64=', 'BACKUP_KEY_SHA256_BASE64='],
      expirationDate: '2027-12-31', // then old versions stop pinning instead of failing
    },
  });

  if (Platform.OS === 'android') {
    // Warm the Play Integrity standard provider early; requests later are faster.
    // Without Play services this rejects; the app must still start, the server judges the missing proof.
    await AppIntegrity.prepareIntegrityTokenProviderAsync('123456789012').catch(() => undefined);
  }
}

// High-risk request: attach a platform integrity proof bound to this request's hash.
export async function integrityHeaderFor(requestHash: string, appAttestKeyId: string | null) {
  try {
    if (Platform.OS === 'ios' && appAttestKeyId) {
      return { 'X-App-Assertion': await AppIntegrity.generateAssertionAsync(appAttestKeyId, requestHash) };
    }
    if (Platform.OS === 'android') {
      return { 'X-Integrity-Token': await AppIntegrity.requestIntegrityCheckAsync(requestHash) };
    }
  } catch (error) {
    console.warn('Integrity proof unavailable', error); // sent without it: the server may step up or refuse
  }
  return {};
}
```

### A wallet top-up with the provider SDK

```tsx
// topup/src/WalletTopUp.tsx
import { PlatformPay, PlatformPayButton, PlatformPayError, usePlatformPay } from '@stripe/stripe-react-native';
import { useEffect, useRef, useState } from 'react';
import type { Money } from 'money';

export function WalletTopUp({ amount, createTopUp, onProcessing, onUnconfirmed }: {
  amount: Money;
  createTopUp: (amount: Money) => Promise<{ clientSecret: string }>;
  onProcessing: () => void; // balance refetch with backoff; credit arrives via webhook on the server
  onUnconfirmed: () => void; // ask the server for the top-up's status before saying that it failed
}) {
  const { isPlatformPaySupported, confirmPlatformPayPayment } = usePlatformPay();
  const [supported, setSupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false); // state changes only with the next render, a ref at once
  const attempt = useRef<{ key: string; clientSecret: string } | null>(null);

  useEffect(() => {
    isPlatformPaySupported({ googlePay: { testEnv: __DEV__ } }).then(setSupported, () => setSupported(false));
  }, [isPlatformPaySupported]);

  if (!supported) return null;

  const pay = async () => {
    if (inFlight.current) return; // one payment sheet at a time
    inFlight.current = true;
    setBusy(true);
    try {
      // A retry confirms the SAME PaymentIntent, which can be charged only once.
      const key = `${amount.currency}:${amount.minor}`;
      if (attempt.current?.key !== key) {
        const { clientSecret } = await createTopUp(amount); // server creates the PaymentIntent
        attempt.current = { key, clientSecret };
      }
      const { error } = await confirmPlatformPayPayment(attempt.current.clientSecret, {
        applePay: {
          cartItems: [{ label: 'Wallet top-up', amount: amount.toDecimalString(), paymentType: PlatformPay.PaymentType.Immediate }],
          merchantCountryCode: 'GB',
          currencyCode: amount.currency,
        },
        googlePay: { merchantCountryCode: 'GB', currencyCode: amount.currency, testEnv: __DEV__ },
      });
      if (!error) {
        attempt.current = null; // the next top-up is a new payment
        onProcessing(); // do not change the balance here: wait for the server
      } else if (error.code !== PlatformPayError.Canceled) {
        onUnconfirmed();
      }
    } catch {
      onUnconfirmed();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <PlatformPayButton
      type={PlatformPay.ButtonType.TopUp}
      onPress={pay}
      disabled={busy}
      style={{ height: 48 }}
    />
  );
}
```

> [!NOTE]
> The exact option names in payment SDKs change between versions. In an interview, the important parts are the shape: the server creates the payment and returns a client secret, the SDK talks to Apple Pay or Google Pay and confirms, and the wallet is credited only by the server after the provider's webhook.

## Pitfalls and interview traps

> [!TRAP]
> **Generating a new idempotency key on each retry.** The key identifies the user's confirmation, not the HTTP request. A new key per retry turns a timeout into a double payment.

> [!TRAP]
> **Mapping a timeout to "Payment failed".** The server may have committed. The user then pays again manually, and now there are two payments. Timeouts are unknown outcomes that must be reconciled.

> [!TRAP]
> **Storing amounts as JavaScript numbers.** `0.1 + 0.2 !== 0.3`, and amounts above 2^53 minor units lose precision. Use integer minor units as `bigint` or strings, and parse input as strings.

> [!TRAP]
> **Keeping tokens or the database key in AsyncStorage or MMKV.** Both are plain files in the app sandbox; MMKV encryption with a key stored next to it is not protection. Use Keychain and Keystore through secure storage.

> [!TRAP]
> **Putting secrets in the bundle and trusting Hermes bytecode to hide them.** Bytecode is readable. Any secret in the bundle is public.

> [!TRAP]
> **Root detection in JavaScript as a gate.** It is trivially hooked. Send integrity signals to the server and let the risk engine decide.

> [!WARNING]
> **Unsigned OTA updates in a payments app.** Whoever controls the update channel controls the money flow on every device. Require code signing, restricted publishing and staged rollouts.

> [!WARNING]
> **Pinning a single certificate with no backup and no kill switch.** The next certificate rotation bricks every installed version. By default don't pin; if a contract demands it, pin your own key plus a backup, with an expiry.

Other common misses:

- Crediting the wallet on SDK success instead of the provider webhook.
- Push notifications with amounts and names visible on the lock screen.
- Logging request bodies with account numbers in development builds that also ship to testers.
- Forgetting to wipe the encrypted database and secure items on logout, so the next user sees the previous user's history.
- No explicit `checking` state in the UI, so an unknown outcome looks like a failure.

## Interview questions

### Q1. How do you guarantee a transfer happens exactly once?

Exactly-once delivery is impossible over a network, so I aim for exactly-once effect: at-least-once delivery plus idempotent processing. When the user taps Confirm, the client creates one idempotency key, persists the intent with that key in an encrypted outbox before sending anything, and reuses the key on every retry, including after a relaunch. The server stores the key with a hash of the request and the result in the same transaction as the ledger entries, so a retry with the same key returns the stored result instead of moving money again, and the same key with a different payload is rejected as a client bug. The button is disabled while an intent is in flight, a second tap that slips through joins the same confirmation, and reconciliation runs single-flight so launch and push do not race. Those few rules make duplicates impossible from the client side.

### Q2. What does the client do when it does not know whether a transfer succeeded?

It says so, and it finds out. A timeout, a 5xx or a dropped connection moves the intent to `unknown`, never to `failed`, and the UI shows "Checking your payment" rather than an error. The transfer service then asks the server by idempotency key. If the server has it, the client adopts the server's state. If the server has never seen it and the envelope's challenge is still valid, the client resends the same signed envelope with the same key. Once the server says the challenge has expired, it would refuse even a late copy, so it is safe to say nothing was sent. Reconciliation also runs on every launch and foreground for intents left in `submitting` or `unknown`, so even if the app was killed the user ends up with the truth.

### Q3. What does this print, and what does it mean for a wallet?

```typescript
const price = 19.99;
console.log(price * 100);
console.log(0.1 + 0.2 === 0.3);
console.log(Number.MAX_SAFE_INTEGER + 2);
```

It prints `1998.9999999999998`, `false` and `9007199254740992`. JavaScript numbers are binary floating point, so most decimal fractions cannot be represented exactly, and integers above 2^53 lose precision. For a wallet that means never storing or computing amounts as decimal numbers. I represent money as integer minor units with an explicit currency, using `bigint` in Hermes or strings in JSON, parse user input as a string, refuse to add different currencies, and format with `Intl.NumberFormat` only for display. Fees, FX and totals that will be charged are computed by the server; the client displays the server's quote.

### Q4. How does device binding work in a React Native app, and why is it stronger than storing a token?

After login, a native module generates a non-exportable P-256 key pair in the Secure Enclave or Android Keystore, with a policy that requires a fresh biometric for every use and invalidates the key if biometrics change. The public key is registered with the server along with an App Attest attestation or a Play Integrity token. For sensitive actions, the server issues a challenge, the native module shows the system biometric prompt and signs a canonical body including the challenge, and the server verifies the signature with the stored public key. JavaScript only sees the public key and signatures. A token can be copied and replayed from another device; a hardware key cannot leave this device and cannot be used without the enrolled biometric, so the server gets proof of possession and of the user, not just a claim from JavaScript.

### Q5. Why is `expo-local-authentication` alone not enough for authorising a payment?

Because what it gives you is a boolean in JavaScript. `authenticateAsync` shows the system prompt and resolves with `success: true` or `false`, and the server never sees any proof. On a rooted device with a hooking framework, or with a modified bundle, that boolean can be forced to true. It is fine for convenience, such as unlocking the app to view the balance. For authorising money movement, the biometric must gate the use of a hardware key, so the result of a successful biometric is a signature the server can verify. That is why I write a small native key module rather than rely on a JS-visible boolean.

### Q6. What do App Attest and Play Integrity give you, and how do you use them from React Native?

They give the server evidence that a request comes from a genuine, unmodified build of our app on a real device. On iOS, App Attest generates a key, attests it once with a server challenge, then produces assertions over request hashes; the server verifies them with Apple's root and checks the counter. On Android, Play Integrity's standard requests return a token over a request hash that the server decrypts through Google to read app, device and account verdicts. In Expo I use `@expo/app-integrity`, which wraps both: `generateKeyAsync`, `attestKeyAsync` and `generateAssertionAsync` on iOS, and `prepareIntegrityTokenProviderAsync` and `requestIntegrityCheckAsync` on Android. The limits matter: they have quotas and latency, so I use them at registration and for high-risk calls, and the verdicts are signals for the server's risk engine, never a gate in JavaScript that a patched bundle could skip.

### Q7. A colleague says the API secret is safe in the bundle because Hermes compiles to bytecode. What do you say?

That it is not safe. Hermes bytecode is a compact format for fast startup, not encryption; strings are visible and there are decompilers. The same goes for any value in `app.config` or `EXPO_PUBLIC_` variables, which are embedded in the bundle by design. Anything in the app is public, so secrets stay on the server, and the app uses publishable keys designed to be public plus user-specific tokens obtained after authentication and stored in Keychain or Keystore. If a third-party service insists on a secret key in the client, we proxy it through our own backend. Obfuscation can make reverse engineering slower, but I never rely on it as a control.

### Q8. How would you implement certificate pinning without risking an outage?

First I'd ask whether we must, because the default today is not to pin: Google advises against it since December 2026, as certificate authorities are changing their keys for post-quantum security.

If a contract demands it, pin in the native networking layer, because React Native's `fetch` uses OkHttp and the iOS URL loading system; `react-native-ssl-public-key-pinning` configures that from JS at startup. Pin public key hashes rather than certificates, so renewals with the same key keep working. Always pin at least two keys that we control: the live one and an offline backup, so a compromise or rotation can move to the backup without an app release. Pin only our own API domains, not third-party SDKs. Report pin failures to monitoring. And have an escape hatch: a pin expiry policy and a remote rotation mechanism delivered over a signed channel that does not depend on the failing pin, so an old app version that cannot update does not become unusable. I test rotation in staging before every certificate change.

### Q9. Should the app refuse to run on a rooted or jailbroken device?

Usually no, not as a client-side decision. Client-side root checks are easily hooked, they produce false positives on legitimate customised devices, and a hard block mostly hurts honest users. I collect integrity signals, App Attest, Play Integrity verdicts and a few local checks, and send them to the server, where the risk engine can lower limits, require step-up, block specific actions or, for high-risk cases, block the account. Some regulators or partners require blocking compromised devices; then I implement it as a server decision based on attestation verdicts, with clear user messaging and a support path. The important thing to say is that the client cannot be the final judge of its own integrity.

### Q10. How do you integrate Apple Pay and Google Pay for top-ups, and how does that affect PCI scope?

Through the payment provider's native SDK, for example `@stripe/stripe-react-native`. The server creates a PaymentIntent and returns its client secret; the app shows the platform wallet button when it is supported and calls the SDK to confirm the payment with the client secret, and the SDK handles the wallet sheet, network tokens and any 3-D Secure challenge. For cards, the provider's Payment Sheet or card field collects the number. Our JavaScript never sees a card number, so it never enters our state, logs or crash reports, and our servers never receive it, which keeps PCI DSS scope as small as it can be. Crucially, the wallet is credited only when the provider's webhook reaches our server; the app shows "processing" on SDK success and refetches the balance.

### Q11. How does step-up authentication work in your design?

The server decides when, based on amount, recipient age, device age, attestation verdict, velocity and location. It answers the transfer request with `403 step_up_required`, a type and a challenge. The send flow moves to a `steppingUp` state while keeping the same intent and idempotency key. It runs the required step: a biometric signature over the new challenge through the native key module, an OTP, or a liveness selfie through the KYC vendor's SDK. Then it retries the same intent with the proof. Because the key does not change, a retry after step-up can never create a second transfer. In Europe this also satisfies strong customer authentication: device binding is possession and biometrics is inherence.

### Q12. OTA updates can change the payment flow without review. How do you make that safe?

I treat the update channel as part of the attack surface. First, updates must be code signed: `expo-updates` supports end-to-end signing, where the app embeds a certificate and rejects updates not signed with the matching private key, which lives in an HSM or locked-down CI, not on laptops. Second, runtime version or fingerprint gating so an update only reaches compatible binaries. Third, a two-person rule and audit log for publishing to production, exactly like server deploys. Fourth, staged rollouts with automatic rollback on rising transfer error or unknown-outcome rates, segmented by update ID. Fifth, the server enforces everything that matters, signatures, limits and recipients, so even a malicious update cannot move money the user did not approve on their device. And OTA stays within store policy: bug fixes and content, not new features that bypass review.

### Q13. Why not let users queue transfers while offline?

Because a transfer executed later is a different transfer from the one the user approved. Offline, the balance on screen may be stale, limits and fraud checks need the server, the recipient may have been blocked, and FX quotes expire. Executing hours later also surprises the user. The outbox exists only to make a live confirmation survive crashes and flaky networks; it is not a queue for deferred money movement. Offline, the app is read-only for money: it shows the cached balance with an "as of" time and history from the encrypted cache, and disables send, top-up and QR pay with a clear message.

### Q14. What is wrong with this confirm handler?

```tsx
function ConfirmButton({ draft }: { draft: Draft }) {
  const queryClient = useQueryClient();
  const [optimisticBalance, setOptimistic] = useOptimistic(useBalance().minor);
  const onPress = async () => {
    startTransition(async () => {
      setOptimistic((b) => b - BigInt(draft.amountMinor));
      try {
        await api.post('/v1/transfers', { ...draft, idempotencyKey: crypto.randomUUID() });
      } catch {
        Alert.alert('Payment failed');
      }
      queryClient.invalidateQueries({ queryKey: ['balance'] });
    });
  };
  return <Button title="Send" onPress={onPress} />;
}
```

Several things. It shows an optimistic balance, which may be false and erodes trust; the balance should only change when the server says so. It creates the idempotency key inside the request call, so a retry by the user after the alert would use a new key and could pay twice, and the key is never persisted, so a crash loses the intent. It maps every error, including timeouts, to "Payment failed", which is a false failure when the server committed. The button is never disabled, so double taps send twice with different keys. There is no biometric signing or step-up handling. And `crypto.randomUUID` is not a guaranteed global in Hermes; use `expo-crypto` or a polyfill. The fix is the transfer service: persist the intent with a key at confirm, sign natively, classify outcomes into accepted, rejected, step-up and unknown, reconcile unknowns, and drive the UI from a state machine with a `checking` state.

### Q15. Which parts would you insist on writing natively, and which in TypeScript?

Native: key generation and signing with biometric-bound keys, attestation calls, TLS pinning configuration in the HTTP stack, secure storage, the app switcher privacy cover, and anything the payment or KYC provider supplies as native SDK UI. Those either need platform APIs or must not expose secrets to JavaScript. TypeScript: flows, the send state machine, the outbox and reconciliation, money arithmetic and formatting, API client, history, settings and all UI. The native module surface is deliberately small and typed through a Codegen spec, owned by the security team with CODEOWNERS, and reviewed like security code. That gives us one codebase for most of the product while keeping the trust-critical parts small and auditable.

### Q16. How do you design error messages for money?

Every message after Confirm answers one question first: did money move? "Your payment was not sent. No money left your account." or "We are confirming your payment. This usually takes less than a minute." Then the next step: retry, change the amount, add funds, or contact support with a reference code. Server codes map to reviewed, localised copy; raw server text is never shown. Unknown outcomes get their own screen and history state that survives restarts and resolves itself. And amounts in messages are formatted with `Intl` for the user's locale and read correctly by screen readers. Vague errors in a money app generate support tickets and duplicate payments, so this is a correctness concern, not just copywriting.

### Q17. After an OTA update, the rate of transfers stuck in `unknown` triples. What do you do?

First, contain: pause the update's rollout and roll back to the previous update ID, which is one command with EAS Update or our server, while the binary's embedded bundle remains a safe fallback. Second, protect users already affected: reconciliation will resolve their intents, but I check that it is working, because if the update broke reconciliation, users may have intents stuck locally; support gets a script to look up by idempotency key. Third, diagnose with data segmented by update ID: did timeouts rise (perhaps a shorter client timeout), did the server see the requests (an API contract change), or did the client stop calling reconcile. Fourth, add a guardrail so it cannot recur silently: an automatic rollback threshold on unknown-outcome rate and a fault-injection test in CI that drops responses after commit. Then write the post-incident review.

### Q18. How do you test a payments client so that you trust it?

Layer it. Unit tests for the money type, including property-based tests that parsing and formatting round-trip and that mixed currencies throw, and for the send flow reducer and reconciliation with a fake clock. Contract tests for the API client against recorded responses, especially 422, step-up and 409 codes. A fault-injection server that commits and then drops the response, returns 500 after committing, delays past the timeout, or returns 404 and then the transfer: the test asserts there is never a false failure and never a second debit. Native tests for key policies and invalidation. End-to-end tests on real devices with provider test cards and wallets, plus logout and login as another user to check no data leaks. And security checks in CI: scan the built bundle for secrets, run a MASVS checklist, and a penetration test per major release.

### Q19. How do you handle logout and switching accounts on a shared device?

As a full teardown, tested end to end. Logout first reconciles any pending intents if online, then deletes the refresh token and session secure items, deletes the device-binding key alias if the policy requires re-binding per user, closes and deletes the encrypted database and its key, clears the TanStack Query cache and persisted cache, clears image caches with avatars, unregisters the push token for this user on the server, and resets navigation to the login stack. Feature modules must not keep user data in module-level singletons; anything user-scoped is created per session and dropped on logout. An end-to-end test logs in as one user, uses every money feature, logs out, logs in as another and asserts that no history, balance, recipient or draft from the first user is visible.

## Problem solving

### Problem 1: Parse and validate a user's amount

Write `parseAmount(input, currency, balance)` that returns either a `Money` or a validation error: empty, invalid format, too many decimal places, zero, or more than the available balance. Do not use floating point anywhere.

#### Solution

```typescript
import { Money, type CurrencyCode } from './Money';

type AmountResult =
  | { ok: true; amount: Money }
  | { ok: false; error: 'empty' | 'invalid' | 'zero' | 'insufficient' };

export function parseAmount(
  input: string,
  currency: CurrencyCode,
  available: Money,
  decimal: '.' | ',' = '.', // from the user's locale
): AmountResult {
  const trimmed = input.trim();
  if (trimmed === '') return { ok: false, error: 'empty' };
  const amount = Money.parse(trimmed, currency, decimal); // rejects too many decimals and letters
  if (!amount) return { ok: false, error: 'invalid' };
  if (!amount.isPositive()) return { ok: false, error: 'zero' };
  // minus() throws if the balance is in another currency.
  if (available.minus(amount).minor < 0n) return { ok: false, error: 'insufficient' };
  return { ok: true, amount };
}
```

The available balance check is a convenience for the user; the server enforces it. Locale matters: in many European locales the decimal separator is a comma, so read it from `Intl.NumberFormat(locale).formatToParts(1.1)` and pass it in. Stripping commas blindly would turn "12,50" into 1250.

### Problem 2: Coalesce reconciliation triggers

Launch, foreground, a push and a pull-to-refresh can all call `reconcileAll()` within a second. Write a helper that makes concurrent calls share one run and makes a call that arrives during a run schedule exactly one more run afterwards (because new intents may have been added).

#### Solution

```typescript
export function singleFlightWithTrailing(run: () => Promise<void>) {
  let current: Promise<void> | null = null;
  let again = false;

  const start = (): Promise<void> => {
    current = run().finally(() => {
      current = null;
      if (again) {
        again = false;
        // Exactly one trailing run, however many calls arrived. Nobody awaits it, so handle its error.
        start().catch(() => undefined);
      }
    });
    return current;
  };

  return function trigger(): Promise<void> {
    if (current) {
      again = true;
      return current;
    }
    return start();
  };
}
```

Callers that arrived during a run get the current run's promise; a single trailing run picks up anything they added. Without the trailing run, an intent saved during reconciliation would wait until the next trigger.

### Problem 3: Decide the client state from a server response

Map a raw HTTP result to the intent state: `{ status: number | null; body?: { code?: string; state?: string }; networkError?: boolean }`. Make the mapping total and conservative.

#### Solution

```typescript
type Raw = { status: number | null; body?: { code?: string; state?: string }; networkError?: boolean };
type Mapped = 'completed' | 'pending' | 'failed' | 'step_up' | 'unknown';

export function mapOutcome(r: Raw): Mapped {
  if (r.networkError || r.status === null) return 'unknown'; // never sure the request was not processed
  if (r.status === 200 || r.status === 201) {
    return r.body?.state === 'completed' ? 'completed' : r.body?.state === 'pending' ? 'pending' : 'unknown';
  }
  if (r.status === 403 && r.body?.code === 'step_up_required') return 'step_up';
  if ([401, 408, 429].includes(r.status)) return 'unknown'; // sign-in or load, not a decision about this transfer
  if (r.body?.code === 'idempotency_key_reused') return 'unknown'; // the first request with this key may have moved money
  if (r.status >= 400 && r.status < 500 && r.body?.code) return 'failed'; // definitive, with a reason code
  return 'unknown'; // 5xx, 4xx without a code (such as "key in progress"), anything unexpected
}
```

The rule to state: **only a definitive, coded rejection is a failure; everything else is unknown and gets reconciled.** A 200 with an unexpected body is also unknown, because the client cannot be sure what happened.

## Recap

- Exactly-once effect: one idempotency key per Confirm, persisted before sending, reused on retries, kept with the transfer on the server for good.
- Timeouts and 5xx are unknown, never failed; reconcile by key on launch, foreground and push, single-flight.
- No offline transfers; offline is read-only with an "as of" balance from an encrypted cache.
- Money as integer minor units (`bigint` or strings), parsed from strings, formatted with `Intl`, never mixed across currencies.
- JS orchestrates; native holds biometric-bound keys, attestation, pinning and secure storage; the provider SDK holds card data.
- `LocalAuthentication` booleans are convenience, not authorisation; signatures from hardware keys are proof.
- Attestation and root signals go to the server's risk engine; the client never judges its own integrity.
- No secrets in the bundle; Hermes bytecode is not encryption.
- OTA is an attack surface: code signing, runtime gating, two-person publishing, staged rollout and fast rollback.
- Dashboards on unknown-outcome rate by app version and update ID, kill switches, and a tested logout teardown.
