---
title: "Design a Payments and Wallet App"
summary: A wallet with balance, P2P transfers and card payments, Apple Pay with PassKit, Keychain and Secure Enclave device binding, biometrics, App Attest, integrity signals and certificate pinning, idempotent exactly-once transfers, offline transaction history, fraud and step-up authentication, audit logging and the UX of errors that involve money.
level: senior
tags: [system-design, payments, wallet, security, apple-pay, passkit, keychain, secure-enclave, app-attest, idempotency]
checked: 2026-12-23
---

## Overview

> "Design the iOS app for a digital wallet. Users see their balance, send money to friends, top up with Apple Pay or a card, pay merchants with a virtual card, and see their transaction history. It has to be secure, compliant, and it must never lose or duplicate money. Walk me through the client."

Every mobile design round has a business-critical action. In this one, almost every action is critical, and the cost of a mistake is not a bad review but a duplicated transfer, a fraud loss, a regulator's finding, or a user who no longer trusts you with their salary. The interviewer is testing three things:

1. **Correctness of money movement** under the realities of mobile: timeouts after the server has already acted, apps killed mid-request, double taps, retries from an outbox. The answer is idempotency keys created with the user's intent, a server-side state machine, and a client that knows the difference between "failed" and "we do not know yet".
2. **Security on a hostile device**: what the Keychain, the Secure Enclave, biometrics, App Attest and pinning actually protect against, and what they do not. A senior answer is honest that the client is never the security boundary; it produces signals and proofs that the server evaluates.
3. **Product judgement for money UX**: clear confirmation, honest pending states, no scary false failures, and receipts.

The core idea to say early: **the server's ledger is the only truth about money. The client expresses intents that are signed, idempotent and attributable to a device and a user, and renders the server's state, including the state "not yet known".**

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Which markets and licences? | Regulation drives KYC, strong customer authentication and data residency | UK and EU first; PSD2 strong customer authentication applies |
| Do we hold balances (e-money) or only move money between bank accounts? | Holding balances means a ledger and safeguarding; open-banking-only is different | Stored balance (e-money licence via the backend), plus bank top-ups |
| P2P only, or merchant payments too? | Merchants add card issuing, tokenised cards and in-store payments | P2P plus a virtual debit card usable online and in Apple Wallet |
| Top-up methods? | Apple Pay and cards need a payment service provider and 3-D Secure | Apple Pay, debit card, bank transfer |
| Must transfers work offline? | Offline value transfer is a different, much harder system | No. History is readable offline; money movement requires a live confirmation |
| Limits? | Drives step-up rules | Daily and per-transfer limits by verification tier |
| Minimum iOS? | App Attest needs iOS 14; some PassKit APIs are newer | iOS 17 |

### Functional requirements

1. Sign up, verify identity (KYC), set up a passcode and biometrics, bind the device.
2. See available and pending balance, and transaction history with search and filters (readable offline).
3. Send money to a contact, phone number or username; request money; split a bill.
4. Top up with Apple Pay, a debit card or a bank transfer.
5. Virtual card: view details behind re-authentication, freeze and unfreeze, add to Apple Wallet, pay online and in-store.
6. Notifications for incoming money, card payments and security events.
7. Manage devices: see and revoke trusted devices.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Duplicate or lost transfers | Zero. Exactly-once effect for every user intent |
| Transfer confirmation latency | p95 under 3 s from Confirm to a definitive state when online |
| Availability of balance and history | Readable offline from an encrypted cache with an "as of" time |
| Fraud loss | Measured in basis points of volume; risk checks on every money movement |
| Security | No secrets in the binary, tokens bound to device, sensitive actions need a fresh possession and inherence proof |
| Compliance | Strong customer authentication for payments and sensitive actions, full audit trail, data retention per regulation |
| Crash-free sessions | 99.95 percent or better; money flows are the most tested code in the app |

### Scale estimates

- 20 million users, 6 million daily active, 4 million transfers and card payments a day, peaks around 200 per second (salary days, evenings, Black Friday are much higher, so design for 10x).
- A history item is about 300 to 500 bytes of JSON; a heavy user has thousands a year. The client caches the most recent few hundred and pages older ones on demand.
- Push volume: every money event sends a notification, so roughly 5 to 10 million a day (a P2P transfer notifies both sides). Push is a hint to refresh; content is minimal.
- Each sensitive request carries a signature (about 70 bytes DER for P-256) and sometimes an App Attest assertion (roughly 150 bytes). Negligible for bandwidth, meaningful for server CPU at peak, which is why assertions are used for high-risk calls, not every call.

### Out of scope

The ledger implementation, card processing and issuing, the fraud models, KYC vendor internals and bank rails. I name them as boxes and define the contract the client relies on.

### High-level architecture

```mermaid
flowchart TD
  subgraph APP["iOS app"]
    UI["Feature UIs: Home, Send, Cards, History, Settings"]
    SES["Session and AuthManager"]
    TX["TransferService actor with outbox"]
    HIS["HistoryRepository with encrypted cache"]
    PAY["ApplePayCoordinator: PassKit"]
    SEC["SecurityKit: Keychain, Secure Enclave key, App Attest, integrity signals"]
    NET["APIClient: pinned URLSession, signing interceptor"]
  end
  UI --> SES
  UI --> TX
  UI --> HIS
  UI --> PAY
  TX --> SEC
  SES --> SEC
  TX --> NET
  HIS --> NET
  PAY --> NET
  NET --> GW["API gateway"]
  GW --> AUTH["Auth and device registry"]
  GW --> RISK["Risk engine"]
  GW --> PAYS["Payments service"]
  PAYS --> LED["Ledger: double entry"]
  PAYS --> PSP["Payment provider: cards, Apple Pay, 3DS"]
  PAYS --> ISS["Card issuing and tokenisation"]
  GW --> AUD["Audit log: append only"]
  PAYS --> PUSH["Notifications to APNs"]
  SEC --> AA["Apple App Attest service"]
```

What to say while drawing:

- **The ledger is server-side and double entry.** The balance on screen is a value the server computed; the client never adds up history to show a balance.
- **The risk engine sees every money movement** and can answer allow, step up, hold or deny. The client has a generic step-up flow so new challenges do not need a release.
- **`SecurityKit` is one package** that owns Keychain access, the device-bound Secure Enclave key, App Attest and integrity signals. Features ask it for proofs; nobody else touches `Security.framework` directly.
- **`TransferService` is an actor with a persisted outbox**, so an intent survives a crash and is retried with the same key.
- **Card data never passes through our servers or our code in raw form**: the payment provider's SDK or Apple Pay tokenises it.

### Module breakdown

| Module | Responsibility |
| --- | --- |
| `MoneyKit` | `Money` type with minor units and ISO 4217 currency, formatting, arithmetic that refuses mixed currencies |
| `SecurityKit` | Keychain wrapper, Secure Enclave signing key, biometrics policy, App Attest, integrity signals, pinning configuration |
| `Networking` | `URLSession` with pinning delegate, request signing, retries for safe methods only, error mapping |
| `Transfers` | Intent model, outbox, state machine, reconciliation, step-up handling |
| `History` | Paginated history, encrypted cache, search |
| `Cards` | Card management, reveal flow, Apple Wallet provisioning |
| `ApplePay` | PassKit request building and authorisation coordinator |
| `Onboarding` | KYC vendor SDK integration, device binding |
| `DesignSystem` | Amount input, confirmation sheets, receipt views |

### Data model

```swift
struct Money: Codable, Hashable, Sendable {
    let minorUnits: Int64     // pence, cents; never Double
    let currency: String      // ISO 4217, "GBP"
}

enum TransferState: String, Codable, Sendable {
    case created              // persisted locally, not yet sent
    case submitting           // request in flight
    case pending              // server accepted, processing
    case completed
    case failed               // definitive failure from the server
    case unknown              // we do not know the outcome yet
    case needsStepUp          // risk engine asked for more authentication
}
```

Local entities: `TransferIntent` (idempotency key, recipient, amount, note, state, server ID, failure code, signed envelope, pending step-up challenge, timestamps), `HistoryItem` (server ID, type, amount, counterparty, status, created and settled times, merchant info), `CachedBalance` (available, pending, as-of time), `DeviceBinding` (key reference, attest key ID, registration state).

### API contract

```bash
# Device binding after login
POST /v1/devices            { publicKey, attestation, attestKeyId, deviceName }
→ { deviceId }

# Challenge for a sensitive action (single use, short lived)
POST /v1/challenges         { purpose: "transfer" }
→ { challenge, expiresAt }

# Create a transfer: idempotent on the key, signed by the device key
POST /v1/transfers
Idempotency-Key: 0193f5a2-…         # UUIDv7 created on the first Confirm tap
X-Device-Id: …
X-Signature: base64(DER ECDSA P-256 over the canonical body)
{ idempotencyKey, deviceId, recipientId, amount: { minorUnits, currency }, note, challenge }
  # key and device are repeated in the signed body; the server checks they match the headers
→ 201 { transferId, state: "pending" | "completed", ledgerEntryId }
→ 200 same body if the key was already used with the same payload
→ 422 { code: "idempotency_key_reused" } if the key was used for a different transfer
→ 403 { code: "step_up_required", stepUp: { type: "biometric_signature" | "otp" | "selfie" , challenge } }
→ 409 { code: "insufficient_funds" | "limit_exceeded" | "recipient_blocked" | "challenge_expired" }

# Status by idempotency key, for reconciliation
GET /v1/transfers/by-key/{idempotencyKey}
→ 200 transfer | 404 never received

GET /v1/history?cursor=…&limit=50
GET /v1/balance
```

Rules:

- **The idempotency key is created when the user confirms**, stored with the intent before the first request, and reused on every retry, including after relaunch.
- **The server stores (key, request hash) with the result** for a retention window (for example 7 days). Same key and same payload returns the stored result; same key with a different payload is a client bug and returns 422. The hash covers what the user agreed to (recipient, amount, currency, note), not the challenge, signature or step-up proof, so a step-up retry is not a mismatch. `step_up_required` is not stored as a final result.
- **The key is looked up before the single-use challenge is checked.** Otherwise a resend of the same signed bytes would be refused as a used challenge after the money had already moved. The key also stays on the transfer record for good, so status by key still works after the retention window.
- **Responses distinguish definitive outcomes from transient ones.** A 4xx with a code means "definitely not done". A timeout, 5xx or dropped connection means "unknown"; the client must reconcile, not assume failure.
- **Amounts in minor units as integers**, currency always explicit, FX rates quoted with an ID and expiry so the confirmed rate is the charged rate.

### Exactly-once transfers, explained

Exactly-once delivery over a network is impossible; exactly-once **effect** is achievable as at-least-once delivery plus idempotent processing.

```mermaid
sequenceDiagram
  participant U as User
  participant A as App TransferService
  participant DB as Local outbox
  participant S as Payments service
  participant L as Ledger
  U->>A: Confirm send 50 GBP
  A->>A: biometric prompt, sign envelope with Secure Enclave key
  A->>DB: save intent with key K, state submitting
  A->>S: POST transfers, Idempotency-Key K
  S->>S: lookup K, not found, lock K
  S->>L: debit sender, credit recipient in one transaction
  S-->>A: response lost, timeout
  A->>DB: state unknown
  A->>S: GET transfers by-key K
  S-->>A: completed
  A->>DB: state completed
  A-->>U: Sent
```

Server side, the idempotency record and the ledger entries are written in **one database transaction**, or the key is locked first, the ledger entries carry the key, and a recovery job completes the record after a crash between the two. Either way a debit can always be found by its key. While K is locked, status by key answers `pending`, not 404. Client side, the rules are:

1. One intent per review screen: the first Confirm tap creates it, any later tap reuses it, and the button is disabled while it is in flight.
2. The intent and its key are persisted before the first byte is sent.
3. Timeouts and transport errors move the intent to `unknown`, never to `failed`.
4. `unknown` intents are reconciled by querying by key: found means apply the server's state; "never received" means resend the same signed envelope. If its challenge has expired, the server refuses it with `challenge_expired`, and only then is the intent failed and may we tell the user nothing was sent: a late copy of the request, still travelling, is refused the same way. Do not decide this with the phone's clock, which can be wrong.
5. On launch and on foreground, the outbox reconciles every `submitting` and `unknown` intent before showing a "Send" success or failure.

> [!SENIOR]
> Say why you do not allow offline queued transfers even though you have an outbox: the balance shown offline may be stale, limits and fraud checks need the server, the recipient may have changed, and a payment that executes hours after the user pressed Confirm surprises them. The outbox exists to survive crashes and flaky networks during a live confirmation, not to defer money movement. That boundary is a product and risk decision worth stating explicitly.

### Client data flow and state

- **Send flow** is a small state machine per screen: enter amount, choose recipient, review (shows fees, FX, arrival time), authenticate, submit, result. The review screen shows exactly what will be signed.
- **Balance**: shown from cache instantly with an "as of" time, refreshed on foreground, after any money event, and on push. Available and pending are separate values from the server.
- **History**: cursor-paginated from the server, cached encrypted locally, merged by server ID. Pending items update in place when they settle; a refund is a new item linked to the original.
- **Optimistic UI is limited.** It is fine to show a sent transfer as "Sending" immediately; it is not fine to reduce the displayed balance before the server confirms. Users trust the balance number above everything.

### Concurrency model

- UI and screen models on the `@MainActor`.
- **`TransferService` is an actor** owning the outbox. Re-entrancy matters: two concurrent `reconcile()` calls (launch plus a push) could resend the same intent twice. That is harmless thanks to the key, but wasteful, so reconciliation is coalesced with an in-flight task, as in the offline sync design.
- **Biometric signing blocks the calling thread** while the system shows Face ID, so it must not run on the main thread or on Swift's cooperative pool. Run it on its own dispatch queue behind a continuation, or first await `LAContext.evaluateAccessControl(_:operation:localizedReason:)` and then sign with that already authenticated context.
- **Keychain calls are synchronous and can be slow** (tens of milliseconds, more on first unlock). Never call them in `body` or on the main thread in a hot path; read tokens once into the session actor.
- **Network calls are `async`**, with typed errors that separate definitive outcomes from transport failures (`throws(TransferAPIError)` in Swift 6 makes the switch exhaustive).

### Security on the device

What each tool protects against, stated honestly:

| Tool | What it protects | What it does not |
| --- | --- | --- |
| Keychain (`ThisDeviceOnly`, `AfterFirstUnlock` or `WhenUnlocked`) | Tokens at rest; items cannot be restored onto another device | A compromised, unlocked device or a hooked app process |
| Secure Enclave key (P-256) with `.privateKeyUsage` and `.biometryCurrentSet` | Private key cannot be extracted; each signature needs a fresh biometric match; adding a new fingerprint or face invalidates the key | A user coerced into authenticating; malware that tricks the user into confirming |
| LocalAuthentication alone (`evaluatePolicy`) | UX gate | Anything, on its own: the boolean result can be hooked. Only bind it to a key operation or a Keychain item |
| App Attest (`DCAppAttestService`, iOS 14+) | Proves to your server that requests come from your genuine app on a genuine Apple device; assertions per request with a counter | Jailbroken devices with a genuine app instance under instrumentation in some cases; it is one signal |
| Certificate pinning | Interception by a user-installed or compromised CA | Attacks on the device itself; badly managed pins cause outages |
| Integrity signals (jailbreak, debugger, hooking) | Raise risk score, step up or limit | Determined attackers bypass client checks; never a hard security boundary |

**Device binding** after login:

1. Create a Secure Enclave signing key with an access control that requires biometrics for each use (or device passcode as fallback for users without biometrics, at a lower trust tier).
2. Generate an App Attest key, fetch a server challenge, attest the key with the hash of the challenge plus the Secure Enclave public key. The server verifies the attestation with Apple's certificate chain and stores the attest key, the device public key and the device ID.
3. From then on, sensitive requests carry an ECDSA signature by the Secure Enclave key over a canonical body that includes a single-use server challenge, plus an App Attest assertion for high-risk calls.

This gives **two factors in one action**, which is how a wallet meets strong customer authentication: possession (a key that cannot leave this device) and inherence (biometric required to use it). The server, not the client, decides the action was authenticated.

**Tokens**: short-lived access token in memory, refresh token in the Keychain with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` (so background refresh works) and rotated on every use. Refresh requests are signed by a second Secure Enclave key that needs no biometric match (the payment key would show Face ID on every refresh and cannot work in the background), so a stolen refresh token alone is useless on another device.

**Pinning**: the default is not to pin. Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security. This design assumes that a partner contract demands it, so it pins the hashes of two public keys we control: the server's, which renewals reuse, and an offline backup. The declarative `NSPinnedDomains` in Info.plist (iOS 14+) with `NSPinnedLeafIdentities` needs no code, but its pins change only with an app update. A remote way to add pins, let them expire or turn them off (signed config) needs the delegate version, which is what this wallet uses. Either way, have a plan for the day the server key changes.

**Other client hygiene**:

- Hide sensitive screens in the app switcher snapshot (overlay when the scene is not active).
- Card number reveal requires a fresh biometric signature, shows for a limited time, and is fetched just in time, never cached.
- Keep third-party keyboards away from sensitive input: iOS never uses them for `isSecureTextEntry` fields such as the passcode, and the app delegate's `application(_:shouldAllowExtensionPointIdentifier:)` turns them off for the whole app.
- Detect screen recording on screens that show card details (`UIScreen.isCaptured` or the `sceneCaptureState` trait on iOS 17+) and blur them.
- No secrets in the binary: API keys for providers are publishable keys only; anything secret stays server-side.
- Logs: never log amounts with names, card numbers, tokens or full account numbers. Redact at the logger, not at each call site.

### Jailbreak and integrity signals

Collect signals and send them with sensitive requests; let the risk engine decide.

- Files and paths typical of jailbreaks, ability to write outside the sandbox, suspicious dynamic libraries loaded (`_dyld_image_count` and `_dyld_get_image_name`), a debugger attached (`sysctl` with `P_TRACED`), and App Attest failing or not supported on a device that should support it.
- Responses: lower limits, require step-up more often, block card reveal, or deny high-risk actions. Never crash the app on detection; it frustrates legitimate users with false positives and teaches attackers what you check.

### Apple Pay and cards

**Top-up with Apple Pay (PassKit)**:

1. Show `PKPaymentButton` (UIKit) or `PayWithApplePayButton` (SwiftUI, iOS 16+) only if `PKPaymentAuthorizationController.canMakePayments(usingNetworks:)` is true.
2. Build a `PKPaymentRequest` with your merchant ID, supported networks, `merchantCapabilities` including 3-D Secure, country, currency, and summary items whose last item names your company and holds the total.
3. Present `PKPaymentAuthorizationController`. When the user authorises, you receive a `PKPayment` whose `token.paymentData` is encrypted for your payment provider. Send it to your server with an idempotency key; the server sends it to the provider and returns success or failure, which you pass back to PassKit as a `PKPaymentAuthorizationResult` while the sheet is still visible.
4. Credit the wallet only when the server confirms the provider's charge.

**Debit card top-up**: the provider's SDK collects card details in its own UI and returns a token; 3-D Secure 2 challenges are presented by the SDK. Our code and servers never see the card number, which keeps us out of most PCI DSS scope.

**The wallet's own virtual card**:

- Card details are shown inside a view rendered from data fetched just in time, after step-up, or (better for scope) inside the issuer's secure display component.
- **Add to Apple Wallet** with in-app provisioning (`PKAddPaymentPassViewController`), which requires a special entitlement from Apple and an issuer that supports it. After provisioning, in-store payments go through Apple Pay and the card is a device-specific token, not the real card number.
- Eligible apps can also make contactless NFC payments themselves, under an entitlement and an agreement with Apple: with host card emulation in the European Economic Area (iOS 17.4+), and with the Secure Element through the NFC & SE Platform in the UK, the US and a growing list of other countries (iOS 18.1+). Where neither applies, Apple Pay is the path for in-store contactless.

> [!NOTE]
> App Review rules matter here. Apple Pay is for physical goods and services and for funding stored value; digital goods and content unlocked in the app use In-App Purchase. Money transfer apps must be offered by appropriately licensed entities. Say that you would check the current guidelines with your compliance team rather than quote them from memory.

### Fraud and step-up authentication

```mermaid
flowchart TD
  R["Transfer request with signals"] --> E["Risk engine"]
  E -->|"low risk"| OK["Execute"]
  E -->|"medium risk"| SU["Step up required"]
  E -->|"high risk"| HOLD["Hold for review"]
  E -->|"very high risk"| DENY["Deny with generic message"]
  SU --> C["Client shows challenge: biometric signature, OTP, selfie"]
  C --> R2["Retry same idempotency key with proof"]
  R2 --> E
```

- **Signals the client contributes**: device ID and binding age, App Attest result, integrity signals, app version, locale and time zone, whether the recipient is new, whether the amount was typed or pasted, time spent on the review screen, whether a call is active (social engineering scams often happen during a phone call; a warning interstitial for new recipients during a call is a common mitigation).
- **Step-up is generic**: the server returns a type and a challenge; the client has handlers for each type, and an unknown type falls back to "update the app or contact support". The retry uses the **same idempotency key**, now with the proof attached.
- **Scam friction**: for first-time recipients and large amounts, a confirmation that asks what the payment is for and shows warnings. This is product work, but naming it shows you understand where fraud losses actually come from: authorised push payment scams and other social engineering, not broken cryptography.
- **Velocity limits** and cooling-off periods after sensitive changes (new device, new phone number, password reset) are enforced server-side; the client shows them clearly.

### Offline transaction history

- History and balance are cached in an encrypted store: SQLite with SQLCipher, or Core Data or SwiftData with the store file protected by `NSFileProtectionComplete` (readable only while unlocked). For a wallet, `Complete` is the right class for history because nothing needs to read it in the background.
- The cache holds the latest few hundred items and the balance with an "as of" timestamp, shown prominently when offline.
- Search over cached items locally; older items need the network and say so.
- **Logout and account switch wipe the cache and Keychain items** for that account. A device revoked from another device must wipe on next launch when the server says so.
- No money movement offline: the Send button explains that a connection is needed.

### Real-time and push

- Incoming money, card payments and security events send a push. The push carries an event ID and type; the app fetches details. A user setting controls whether amounts appear on the lock screen; the default is a neutral message for privacy.
- A notification service extension can decrypt an encrypted payload or fetch a short description, but it runs with a small memory budget and around 30 seconds; keep it minimal and never put tokens or full details in the payload.
- While the app is in the foreground, a server-sent events or WebSocket channel can update the activity screen live; polling the balance on foreground is often enough.
- Every money event in a push is also available by API; push is never the source of truth.

### Failure modes and edge cases

| Scenario | Correct handling |
| --- | --- |
| Timeout after server executed transfer | `unknown`, reconcile by key, show "Confirming" then "Sent" |
| User taps Confirm twice | Button disabled and the screen's intent is reused; even if two requests leave, same key yields one transfer |
| App killed during submit | Outbox has the intent; reconcile on launch before showing results |
| Same key reused with different amount (bug) | Server 422; client logs a high-severity event, shows a generic error, creates a new intent only after user re-confirms |
| Step-up required | Show challenge, retry same key with proof |
| Insufficient funds after balance was stale | Definitive failure with clear message and refreshed balance |
| FX rate expired between review and confirm | Server rejects with a specific code; client re-quotes and asks again |
| Biometrics changed (new face or finger enrolled) | Secure Enclave key with `.biometryCurrentSet` is invalidated; require full re-authentication and re-bind the device |
| Pinning failure | Block sensitive traffic, show "secure connection could not be established", report the event via a non-pinned telemetry endpoint |
| Clock wrong on device | Server times only; signatures include server challenges, not device time |
| Push arrives before API reflects it | Fetch with retry; show item as "Processing" until it appears |
| Account switch or logout | Wipe cache, Keychain items for that account and pending intents that never left the device |

### Error UX for money

- **Never show "failed" unless the server said so.** "We are confirming your transfer" with a spinner, then a definitive result, possibly via push later.
- **Show exactly what will happen before Confirm**: amount, fees, FX rate and its expiry, recipient name as verified by the bank or system (confirmation of payee where available), arrival time.
- **Definitive failures explain the fix**: "You have reached your daily limit of 1,000 GBP; it resets at midnight" beats "Error 409".
- **Fraud denials are generic** on purpose, to avoid teaching attackers, but give a route to support.
- **Receipts** for every completed transfer, shareable, with a reference number support can search.
- **Accessibility**: amounts read correctly by VoiceOver ("fifty pounds"), not "5 0 . 0 0 G B P", via formatted currency strings and accessibility labels.

### Performance

- Launch to balance from cache under 500 ms: the session actor reads the refresh token from the Keychain once, the home screen shows cached balance and history, network refresh runs after first frame.
- History list with cell reuse and prefetch; merchant logos through the image cache at display size.
- Signing is fast in the Secure Enclave (milliseconds) but the biometric prompt dominates; do not chain several prompts in one flow. One signature authorises one action.
- App Attest assertions add latency (a call into the system service); use them for money movement, device binding and card reveal, not for reading history.

### Compliance and audit logging

- **PCI DSS**: scope reduced by tokenisation: card data only in provider SDKs and Apple Pay tokens.
- **Strong customer authentication** (PSD2 in the EU and UK): two of possession, knowledge, inherence for payments and sensitive changes; the device-bound biometric key covers two. Exemptions (low value, trusted beneficiaries) are decided server-side.
- **KYC and AML**: identity verification with a vendor SDK during onboarding (document scan and liveness), sanctions and transaction monitoring server-side.
- **Audit log**: server-side, append-only, tamper-evident (hash-chained or written to write-once storage), retaining who did what, from which device and app version, with which authentication, and what the outcome was. The client contributes context with each request (device ID, app version, authentication method, signature) rather than keeping its own authoritative log.
- **Data protection**: privacy manifest and labels, data minimisation, retention schedules, right to access and erasure balanced against legal retention duties for financial records.

### Testing

- `MoneyKit`: exhaustive tests for minor-unit conversion per currency exponent (JPY 0, GBP 2, KWD 3), rounding rules, formatting per locale.
- Transfer state machine: table-driven Swift Testing over every response type (2xx, 4xx codes, 5xx, timeout, connection drop), plus "kill and relaunch" simulations using the persisted outbox.
- Fake server that executes then drops the response, to prove reconciliation never double-sends and never reports false failures.
- Security: tests that sensitive values never reach logs (a test logger that fails on known patterns), pinning tests against a local server with a wrong certificate, Keychain tests on device.
- UI tests for the send flow and step-up challenges; snapshot tests for confirmation and receipt screens in multiple locales and Dynamic Type sizes.
- Penetration testing and a mobile security review (MASVS as the checklist) before launch and on major changes.

### Observability

- Funnel: amount entered, review shown, authenticated, submitted, definitive result; time per step.
- Reliability: share of transfers that enter `unknown`, time to resolve `unknown`, reconciliation outcomes (completed, never received, failed), duplicate-key 422s (should be zero).
- Security: App Attest failures by app version, pinning failures by network and country, integrity signal rates, step-up rates and pass rates.
- Never log personal or financial data in client telemetry; use IDs and enums.
- Alerts: spikes in `unknown` (payments backend degraded), pinning failures (server key change or interception), step-up failure rate (broken challenge flow).

### Rollout and feature flags

- New money flows behind server flags per market and tier, with a kill switch that hides the entry point and makes the server reject the endpoint.
- Risk rules and step-up types are server-driven, so most fraud responses need no release.
- Pins and integrity checks have remote configuration (add a backup pin, disable a noisy check) delivered as signed config.
- Staged App Store rollout with dashboards per app version on the reliability metrics above, and a minimum supported version for security fixes.

### Trade-offs to state

| Decision | Chosen | Alternative and why not |
| --- | --- | --- |
| Device binding | Secure Enclave key with biometric access control | Biometric boolean from `LAContext` alone is bypassable |
| Integrity | Signals to risk engine | Hard blocking on jailbreak loses real users and is bypassed by attackers |
| Pinning | Only if a contract demands it: our own key plus backup, in a delegate with a signed remote pin set | `NSPinnedDomains` needs no code but cannot be updated remotely; a pin on the CA's intermediate breaks when the CA changes it |
| Offline | Read-only history and balance | Offline transfers need stored value on device and offline risk models |
| Retries | Same idempotency key, reconcile unknowns | Blind retries risk duplicates; no retries cause false failures |
| Card data | Provider SDK and Apple Pay tokens | Own card form puts the app and backend in full PCI scope |

### What a senior answer adds

- Separates "failed" from "unknown" and designs the UX and reconciliation around the unknown state.
- Explains idempotency end to end, including where the key is created and why it is persisted before the request.
- Is honest about client security: every client check is a signal; cryptographic proofs (Secure Enclave signatures, App Attest) are only meaningful because the server verifies them.
- Maps device security to regulation: the biometric-bound key is how strong customer authentication is met.
- Talks about scams and social engineering, which cause more losses than technical attacks, and designs friction accordingly.
- Plans pin rotation and kill switches so security features cannot cause an outage.

## Code examples

### A money type that refuses floating point and mixed currencies

```swift
import Foundation

struct Money: Codable, Hashable, Sendable {
    let minorUnits: Int64
    let currency: String                      // ISO 4217 code

    enum MoneyError: Error { case currencyMismatch, overflow }

    /// Number of decimal places for the currency (JPY 0, GBP 2, KWD 3).
    /// Shortened: ship the ISO 4217 table for every currency you support.
    static func exponent(for currency: String) -> Int {
        switch currency {
        case "JPY", "KRW", "VND": 0
        case "KWD", "BHD", "OMR", "JOD", "TND": 3
        default: 2
        }
    }

    var decimalValue: Decimal {
        Decimal(minorUnits) / pow(Decimal(10), Self.exponent(for: currency))
    }

    func adding(_ other: Money) throws(MoneyError) -> Money {
        guard currency == other.currency else { throw .currencyMismatch }
        let (sum, overflow) = minorUnits.addingReportingOverflow(other.minorUnits)
        guard !overflow else { throw .overflow }
        return Money(minorUnits: sum, currency: currency)
    }

    func formatted(locale: Locale = .current) -> String {
        decimalValue.formatted(.currency(code: currency).locale(locale))
    }
}
```

### A device-bound Secure Enclave signing key

```swift
import CryptoKit
import Foundation
import LocalAuthentication
import Security

enum DeviceKey {
    enum KeyError: Error { case accessControl, secureEnclaveUnavailable }

    /// Creates a P-256 key that never leaves the Secure Enclave.
    /// Each use needs a biometric match; enrolling a new face or finger invalidates it.
    static func create() throws -> SecureEnclave.P256.Signing.PrivateKey {
        guard SecureEnclave.isAvailable else { throw KeyError.secureEnclaveUnavailable }
        guard let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            [.privateKeyUsage, .biometryCurrentSet],
            nil
        ) else { throw KeyError.accessControl }
        return try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        // Store key.dataRepresentation (an opaque, device-bound handle) in the Keychain,
        // and send key.publicKey.derRepresentation to the server during device binding.
    }

    /// Blocks while Face ID or Touch ID runs: call it on its own dispatch queue,
    /// not on the main thread or the cooperative pool.
    static func sign(_ payload: Data, keyHandle: Data, reason: String) throws -> Data {
        let context = LAContext()
        context.localizedReason = reason
        let key = try SecureEnclave.P256.Signing.PrivateKey(
            dataRepresentation: keyHandle, authenticationContext: context)
        return try key.signature(for: payload).derRepresentation
    }
}

/// The exact bytes the server will verify. Sorted keys make the encoding canonical.
/// (CodingKeys for the API's JSON names are left out.)
struct TransferEnvelope: Codable, Sendable {
    let idempotencyKey: UUID
    let recipientID: String
    let amount: Money
    let note: String?
    let challenge: String                     // single-use, from the server
    let deviceID: String

    func canonicalBytes() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self)
    }
}
```

> [!TIP]
> The server should verify the signature over the bytes it received, not over a re-encoding of parsed JSON. Sending the canonical bytes as the request body (or as a separate signed field) avoids subtle mismatches in number or key formatting between platforms.

### App Attest: attest once, assert on high-risk requests

```swift
import CryptoKit
import DeviceCheck
import Foundation

protocol AttestAPI: Sendable {
    func challenge() async throws -> Data
    func registerAttestation(keyID: String, attestation: Data, challenge: Data,
                             devicePublicKey: Data) async throws
}

actor AppAttestManager {
    private let service = DCAppAttestService.shared
    private let api: any AttestAPI
    private var keyID: String?                // persist in the Keychain in real code

    init(api: any AttestAPI) { self.api = api }

    /// Call once after login. `devicePublicKey` is the Secure Enclave signing key's public half.
    func ensureAttested(devicePublicKey: Data) async throws {
        guard service.isSupported, keyID == nil else { return }
        let newKeyID = try await service.generateKey()
        let challenge = try await api.challenge()
        // Hashing both ties the device key to this genuine app instance.
        let clientDataHash = Data(SHA256.hash(data: challenge + devicePublicKey))
        let attestation = try await service.attestKey(newKeyID, clientDataHash: clientDataHash)
        try await api.registerAttestation(keyID: newKeyID, attestation: attestation,
                                          challenge: challenge, devicePublicKey: devicePublicKey)
        keyID = newKeyID
    }

    /// Assertion over the request body; the server checks signature and counter.
    func assertion(for body: Data) async throws -> Data? {
        guard service.isSupported, let keyID else { return nil }
        return try await service.generateAssertion(keyID, clientDataHash: Data(SHA256.hash(data: body)))
    }
}
```

If attestation fails because the key is invalid (for example after a restore to a new device), generate a new key and attest again; repeated failures become a risk signal on the server.

### A transfer service that never reports a false failure

```swift
import Foundation

enum TransferAPIError: Error, Sendable {
    case rejected(code: String)               // definitive: nothing happened
    case stepUpRequired(type: String, challenge: String)
    case transport                            // timeout, 5xx, dropped: outcome unknown
}

struct TransferResult: Sendable {
    let transferID: String
    let state: TransferState                  // pending or completed; a status call may say failed
}

protocol TransfersAPI: Sendable {
    func create(envelope: Data, signature: Data, assertion: Data?) async throws(TransferAPIError) -> TransferResult
    /// nil means the server never received a request with this key.
    func status(idempotencyKey: UUID) async throws -> TransferResult?
}

struct StepUpChallenge: Codable, Sendable {
    let type: String
    let challenge: String
}

struct TransferIntent: Codable, Sendable, Identifiable {
    let id: UUID                              // the idempotency key
    let envelope: Data                        // canonical bytes, signed once
    let signature: Data
    var state: TransferState
    var transferID: String?
    var failureCode: String?
    var stepUp: StepUpChallenge?
    let createdAt: Date
}

protocol OutboxStore: Sendable {
    func save(_ intent: TransferIntent) async
    func unresolved() async -> [TransferIntent]  // submitting, unknown or pending
}

actor TransferService {
    private let api: any TransfersAPI
    private let outbox: any OutboxStore
    private var inFlight: Set<UUID> = []

    init(api: any TransfersAPI, outbox: any OutboxStore) {
        self.api = api
        self.outbox = outbox
    }

    func submit(_ intent: TransferIntent, assertion: Data?) async -> TransferIntent {
        guard inFlight.insert(intent.id).inserted else { return intent }   // already being sent
        defer { inFlight.remove(intent.id) }
        var intent = intent
        intent.state = .submitting
        await outbox.save(intent)             // persisted before any byte is sent
        do {
            let result = try await api.create(envelope: intent.envelope,
                                              signature: intent.signature,
                                              assertion: assertion)
            intent.state = result.state
            intent.transferID = result.transferID
        } catch {
            switch error {                    // typed throws: exhaustive, no casting
            case .rejected(let code):
                intent.state = .failed
                intent.failureCode = code
            case .stepUpRequired(let type, let challenge):
                intent.state = .needsStepUp   // UI runs the challenge, resubmits same key
                intent.stepUp = StepUpChallenge(type: type, challenge: challenge)
            case .transport:
                intent.state = .unknown       // never "failed" without the server saying so
            }
        }
        await outbox.save(intent)
        return intent
    }

    /// Run on launch, on foreground and after connectivity returns.
    func reconcile() async {
        for var intent in await outbox.unresolved() where !inFlight.contains(intent.id) {
            let found: TransferResult?
            do {
                found = try await api.status(idempotencyKey: intent.id)
            } catch {
                continue                       // could not ask: leave it as it is, try later
            }
            if let found {
                intent.state = found.state
                intent.transferID = found.transferID
                await outbox.save(intent)
            } else {
                // Same key, same bytes: safe at any time. Too late? The server answers challenge_expired,
                // submit marks the intent failed, and only then may we say "nothing was sent".
                _ = await submit(intent, assertion: nil)
            }
        }
    }
}
```

> [!WARNING]
> Do not shorten the status call to `try?`: that treats "status call failed" like "not found", and an offline phone would then report a false failure. If the status call itself fails, the intent stays unresolved and is tried later; only a definitive 404 from the server allows the resend.

### Certificate pinning with a delegate

```swift
import CryptoKit
import Foundation
import Security

/// Pins SHA-256 hashes of public keys anywhere in the validated chain
/// (our server key and our offline backup, never a CA's intermediate).
final class PinningDelegate: NSObject, URLSessionDelegate, Sendable {
    private let pinnedKeyHashes: Set<String>

    init(pinnedKeyHashes: Set<String>) { self.pinnedKeyHashes = pinnedKeyHashes }

    func urlSession(_ session: URLSession,
                    didReceive challenge: URLAuthenticationChallenge)
        async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            return (.performDefaultHandling, nil)
        }
        // 1. Normal system validation first: expiry, hostname, trusted roots.
        guard SecTrustEvaluateWithError(trust, nil),
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate] else {
            return (.cancelAuthenticationChallenge, nil)
        }
        // 2. Then require one of our pinned keys in the chain.
        for certificate in chain {
            guard let key = SecCertificateCopyKey(certificate),
                  let keyData = SecKeyCopyExternalRepresentation(key, nil) as Data? else { continue }
            let hash = Data(SHA256.hash(data: keyData)).base64EncodedString()
            if pinnedKeyHashes.contains(hash) {
                return (.useCredential, URLCredential(trust: trust))
            }
        }
        return (.cancelAuthenticationChallenge, nil)
    }
}
```

This hashes the raw public key bytes, so the backend team must compute pins the same way. The declarative `NSPinnedDomains` configuration uses SPKI hashes and needs no code; prefer it when pins may change only with an app update.

### Apple Pay top-up

```swift
import Foundation
import PassKit

enum TopUpOutcome: Sendable {
    case completed, declined, cancelled
    case unknown(key: UUID)                   // may have been charged: ask the server by key
}

protocol TopUpAPI: Sendable {
    /// true: charged, false: definitely declined, throws: outcome unknown.
    func chargeApplePay(token: Data, amount: Money, idempotencyKey: UUID) async throws -> Bool
}

@MainActor
final class ApplePayTopUp: NSObject {
    private let api: any TopUpAPI
    private var amount: Money?
    private var key = UUID()
    private var completion: ((TopUpOutcome) -> Void)?
    private var outcome = TopUpOutcome.cancelled

    init(api: any TopUpAPI) { self.api = api }

    func start(amount: Money, onFinish: @escaping (TopUpOutcome) -> Void) async {
        let request = PKPaymentRequest()
        request.merchantIdentifier = "merchant.com.example.wallet"
        request.supportedNetworks = [.visa, .masterCard, .amex]
        request.merchantCapabilities = .threeDSecure
        request.countryCode = "GB"
        request.currencyCode = amount.currency
        let total = NSDecimalNumber(decimal: amount.decimalValue)
        request.paymentSummaryItems = [
            PKPaymentSummaryItem(label: "Wallet top-up", amount: total),
            PKPaymentSummaryItem(label: "Example Wallet", amount: total)   // last item is the total
        ]
        self.amount = amount
        self.key = UUID()
        self.completion = onFinish
        self.outcome = .cancelled
        let controller = PKPaymentAuthorizationController(paymentRequest: request)
        controller.delegate = self
        if await !controller.present() { finish() }   // no sheet, so no delegate callback
    }

    private func charge(token: Data) async -> Bool {
        guard let amount else { return false }
        do {
            // The token is encrypted for the payment provider; we only relay it.
            let approved = try await api.chargeApplePay(token: token, amount: amount,
                                                        idempotencyKey: key)
            outcome = approved ? .completed : .declined
            if !approved { key = UUID() }     // definitive no: the next try is a new charge
            return approved
        } catch {
            outcome = .unknown(key: key)      // keep the key: a retry must not charge twice
            return false
        }
    }

    private func finish() {
        completion?(outcome)
        completion = nil
    }
}

// PassKit does not document which thread it calls these on, so hop to the main actor explicitly.
extension ApplePayTopUp: PKPaymentAuthorizationControllerDelegate {
    nonisolated func paymentAuthorizationController(_ controller: PKPaymentAuthorizationController,
                                                    didAuthorizePayment payment: PKPayment) async
        -> PKPaymentAuthorizationResult {
        let approved = await charge(token: payment.token.paymentData)
        return PKPaymentAuthorizationResult(status: approved ? .success : .failure, errors: nil)
    }

    nonisolated func paymentAuthorizationControllerDidFinish(_ controller: PKPaymentAuthorizationController) {
        controller.dismiss()
        Task { @MainActor in finish() }
    }
}
```

The sheet can show only success or failure, so for `.unknown` the app says "We are confirming your top-up" and checks by key before it offers another try. If the user authorises again on the same sheet, the server sees the same key with a new single-use token, so its payload hash must leave the token out. Do not use `MainActor.assumeIsolated` in the `async` method: a `nonisolated async` method may run off the main thread, and the call would trap.

### Hiding sensitive content in the app switcher

```swift
import SwiftUI

struct PrivacyShield: ViewModifier {
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content.overlay {
            if phase != .active {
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
```

The app switcher shows the live screen while the scene is only inactive, and the system takes its stored snapshot after the scene moves to the background. Covering on every phase except `.active` handles both. An overlay does not cover sheets presented above it, so apply the modifier inside those too.

## Pitfalls and interview traps

> [!TRAP]
> **Treating a timeout as a failure.** The server may have moved the money and the response was lost. Showing "Transfer failed" invites the user to send again, and if the retry has a new key, they pay twice. Timeouts are `unknown`; reconcile by idempotency key.

> [!TRAP]
> **"We secure it with Face ID."** `LAContext.evaluatePolicy` returns a boolean in your process, which a hooked app can fake. Biometrics are meaningful only when bound to a cryptographic operation: a Secure Enclave key or a Keychain item whose access control requires biometry, verified by the server.

> [!TRAP]
> **Using `Double` for money.** `0.1 + 0.2 != 0.3`, and rounding differs by currency. Use integer minor units with an explicit currency, and `Decimal` only for display and FX calculations with defined rounding.

> [!TRAP]
> **Creating the idempotency key in the HTTP layer.** A key generated per request protects only transport retries in the same process. The key belongs to the user's intent and must be persisted before the first attempt so a relaunch can reuse it.

> [!WARNING]
> **Pinning with no backup and no remote update.** The day the pinned key changes, at your renewal or at the CA, every installed app version stops working and the fix needs a release that users cannot download through a broken app's in-app flow. By default don't pin. If a contract demands it, pin your own key plus a backup, and keep a signed remote pin set that can also expire or turn pinning off.

> [!WARNING]
> **Crashing or refusing to start on jailbreak detection.** False positives lock out real customers, and attackers patch the check out in minutes. Send signals to the risk engine and adapt limits.

Other common misses:

- Reducing the displayed balance optimistically before the server confirms.
- Putting amounts and names in push payloads visible on the lock screen by default.
- Caching revealed card numbers.
- No plan for biometric enrolment changes invalidating keys.
- Logging request bodies in debug builds that end up in TestFlight.

## Interview questions

### Q1. How do you guarantee a transfer happens exactly once?

Exactly-once delivery is impossible over a network, so I aim for exactly-once effect: at-least-once delivery plus idempotent processing. On the first Confirm tap, the app creates a UUIDv7 idempotency key, signs the transfer envelope that includes it, and persists the intent before sending anything. Every retry, including after a relaunch, sends the same key and the same signed bytes. The server stores the key with a hash of the payload and the result in the same transaction as the ledger entries, so a retry returns the stored result instead of moving money again, and a reused key with a different payload is rejected as a client bug. The client never marks a timeout as failed; it reconciles by asking the server for the transfer by key.

### Q2. What does the client do when it does not know whether a transfer succeeded?

It moves the intent to an `unknown` state and shows "Confirming your transfer", not an error. Reconciliation runs immediately, then on foreground, on connectivity changes and on launch. It queries the transfer by idempotency key: if found, it adopts the server state. If the server definitively says it never received the key it resends the same signed request, which is safe. If that request is too old by now, the server refuses it with a definitive code, and only then is the intent marked failed with "nothing was sent" and may the user try again with a new intent. A push for the completed transfer may also arrive and resolve it. The UX principle is that a false failure is worse than a short wait.

### Q3. How does device binding work, and why is it stronger than storing a token?

After login, the app creates a P-256 key in the Secure Enclave with an access control requiring biometry for each use, so the private key can never leave the device and each signature proves a fresh biometric match. It also creates an App Attest key and attests it against a server challenge, proving the request comes from our genuine app on a real device. The server stores the device's public key and attest key. Afterwards, sensitive requests carry a signature over a canonical body that includes a single-use server challenge. A stolen token alone is useless because the attacker cannot produce signatures without the device and the user's biometric. And this gives possession plus inherence in one gesture, which is how we meet strong customer authentication.

### Q4. Why is `LAContext.evaluatePolicy` alone not enough?

Because it only returns a boolean inside our process. On a jailbroken device, or with a hooked app, that boolean can be forced to true, and the server has no way to know whether a biometric check happened. It is a UX gate, not a security control. To make biometrics count, bind them to a key operation: a Secure Enclave key or Keychain item whose `SecAccessControl` requires `.biometryCurrentSet`, so the operation itself fails without a real match, and the server verifies the resulting signature. `.biometryCurrentSet` also invalidates the key when someone enrols a new face or fingerprint, which defends against a partner adding their face to the phone.

### Q5. What does App Attest give you, and what are its limits?

`DCAppAttestService`, iOS 14+, lets the app generate a key, have Apple attest that it belongs to a genuine instance of our app on a genuine Apple device, and then produce assertions over request data with a counter the server checks for replay. It defends against scripted clients, modified app copies and API abuse from emulators. Limits: it is not available on every device and simulator, attestation can fail for legitimate reasons such as restores, it adds latency so I use it for high-risk calls, and it does not prove the user intended the action or that the device is not compromised in every way. So it is one input to the risk engine, alongside device binding signatures and integrity signals.

### Q6. How would you do certificate pinning without causing an outage?

First I'd ask whether we must pin, because the default today is not to: Google advised on 10 December 2026 to drop pinning, and to avoid pinning root or intermediate certificates, because certificate authorities are changing their keys for post-quantum security.

If a contract demands it, pin hashes of public keys we control: the server's key, which renewals reuse, and at least one offline backup. The declarative `NSPinnedDomains` in Info.plist is simplest, but its pins change only with an app update. For a wallet I would use a `URLSessionDelegate` that first runs normal trust evaluation and then requires a pinned key in the chain, because it can read a remotely updatable, signed pin set with an expiry, so we can add a key before rotating or turn pinning off. Report pinning failures to a telemetry endpoint so we see interception or misconfiguration by country and network. And agree the rotation process with the infrastructure team in advance, because the failure mode of bad pinning is every installed app version going dark at once.

### Q7. Should the app refuse to run on a jailbroken device?

No. I collect integrity signals such as jailbreak artefacts, unexpected dynamic libraries, a debugger attached, and App Attest results, and send them with sensitive requests. The risk engine combines them with other signals and decides: lower limits, more step-ups, block card reveal, or deny high-risk actions. Hard blocking has high false positives and is bypassed quickly by anyone motivated, since client checks can be patched out. Regulators and partners sometimes require specific restrictions, which I would implement server-side as policy. The client never crashes on detection; it degrades gracefully and explains.

### Q8. How do you integrate Apple Pay for top-ups?

Check `canMakePayments(usingNetworks:)` and show the system Apple Pay button. Build a `PKPaymentRequest` with the merchant ID, networks, 3-D Secure capability, country, currency and summary items whose last item is our company name with the total. Present `PKPaymentAuthorizationController`; when the user authorises, the delegate receives a `PKPayment` whose token is encrypted for our payment provider. I send it to our server with an idempotency key that stays the same until there is a definitive answer; the server charges via the provider and only then credits the wallet ledger. The delegate returns success or failure to PassKit while the sheet is still visible. Our code never sees card numbers. For the wallet's own card, in-app provisioning adds it to Apple Wallet, which needs an Apple entitlement and issuer support.

### Q9. How does step-up authentication work in your design?

The risk engine evaluates every money movement with server and client signals. It can allow, deny, hold, or return `step_up_required` with a challenge type and data: a biometric signature, a one-time code, a selfie liveness check, or 3-D Secure for card top-ups. The client has a generic step-up flow that maps types to handlers; an unknown type tells the user to update. After the challenge, the client resubmits with the same idempotency key plus the proof, so step-up never creates a second transfer. Because rules and challenge types live on the server, the fraud team can tighten or relax them without a release.

### Q10. How do you store and show transaction history offline securely?

History and the balance are cached in a local store protected with `NSFileProtectionComplete`, so the file is encrypted whenever the device is locked; nothing needs it in the background. For extra protection I can use SQLCipher with a key in the Keychain. The cache holds the latest few hundred items and the balance with an "as of" time that is visible when offline. Items are merged by server ID, so a pending payment updates in place when it settles. Logout, account switch and remote device revocation wipe the cache and the account's Keychain items. Money movement is disabled offline with a clear explanation.

### Q11. Why not allow users to queue transfers offline?

Because every input to a safe decision is stale or missing offline: the balance may already be spent, limits and fraud checks run on the server, the recipient may have been blocked, FX quotes expire, and the user would be surprised by money leaving hours later. An offline payment system needs stored value and risk rules on the device, which is a different product with different regulation. The outbox in my design exists to survive crashes and flaky networks during a live confirmation, with a short resend window, not to defer money movement. I would say this explicitly because it is a product and risk boundary, not a technical limitation.

### Q12. What compliance requirements shape the client?

PCI DSS shapes card handling: provider SDKs and Apple Pay tokens keep raw card data out of our app and servers. Strong customer authentication under PSD2 in the EU and UK requires two factors for payments and sensitive changes; the biometric-bound device key covers possession and inherence, and the server applies exemptions. KYC requires identity verification at onboarding, usually a vendor SDK with document scanning and liveness, and the app must handle its permissions and failure paths. Audit requirements mean every sensitive request carries device, app version, authentication method and signature so the server's append-only log can show who did what. Privacy laws require data minimisation, clear labels and a privacy manifest, balanced against legal retention of financial records.

### Q13. How do you design error messages for money?

Three categories. Definitive failures explain the reason and the fix: limit reached with the reset time, insufficient funds with the current balance, an expired FX quote with a re-quote. Unknown outcomes never say "failed": they say we are confirming and resolve automatically, possibly via push. Fraud or compliance denials stay generic so we do not teach attackers, but offer a support route. Before Confirm, the review screen shows amount, fees, rate, verified recipient name and arrival time, which prevents many errors in the first place. Every completed transfer has a receipt with a reference support can search. And amounts must read correctly with VoiceOver and in every locale's formatting.

### Q14. A release causes a spike of transfers stuck in the unknown state. What do you do?

First, check whether it is client or server: dashboards by app version show whether only the new version is affected. If the backend is degraded, the reconciliation logic keeps users safe; we communicate status and the payments team scales or fails over. If it is the new client, for example a bug that drops responses or a wrong timeout, I halt the phased release, flip the feature flag back to the old flow if it exists, and ensure reconciliation still resolves the stuck intents when users relaunch. I would verify in the server logs that no key was used twice with different payloads, which would indicate a duplicate risk. Then the fix ships with a test that simulates dropped responses, and the alert threshold on unknown rate per version becomes part of the release checklist.

## Recap

- The server ledger is the truth; the client sends signed, idempotent intents and renders server state.
- Idempotency key created at Confirm, persisted before sending, reused on every retry; server stores key, payload hash and result atomically with the ledger.
- Timeouts are `unknown`, never `failed`; reconcile by key on launch, foreground and connectivity changes.
- Device binding: Secure Enclave P-256 key with `.biometryCurrentSet` plus App Attest; signatures over canonical bytes with a server challenge.
- Client security checks are signals for the risk engine; only server-verified proofs count.
- Don't pin by default; if a contract demands it, pin your own public key plus a backup, with an expiry and a remote, signed pin set.
- Apple Pay and provider SDKs keep card data out of scope; credit the wallet only after the provider confirms.
- Generic, server-driven step-up that retries the same key with a proof.
- Encrypted offline history with an "as of" time; no offline money movement.
- Money UX: show everything before Confirm, explain definitive failures, never show a false failure, receipts always.
