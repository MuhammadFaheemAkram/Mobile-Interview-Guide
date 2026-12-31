---
title: Login on Mobile
summary: "The system browser and the way back into the app, refresh without random sign-outs, what a fingerprint really proves, signed payments, passkeys in apps, and a sign-out that leaves nothing behind."
level: senior
tags: [mobile-security, oauth, pkce, biometrics, passkeys, refresh-tokens, sign-out]
checked: 2026-12-27
---

## Overview

A support ticket for a savings app: "My son can open the app with his finger. I never allowed that."

The team looks for a bug and finds code that does what it says:

```kotlin
override fun onAuthenticationSucceeded(result: AuthenticationResult) {
    showAccounts()
}
```

The parent had added the boy's finger to the phone long ago, so that he could play games. The phone reports "one of the enrolled fingers". The app understood "our customer", a promise the phone never gave.

Login on mobile is full of such gaps between what a signal says and what we read into it. A code that arrives in the app doesn't say who asked for it. An old refresh token doesn't say whether a thief sent it or your own widget. A deleted token on the phone doesn't say that the session is over.

Interviewers like the topic because each step has a popular answer that is half right: "we use PKCE", "Face ID protects it", "we delete the token".

## How it works under the hood

### Why the browser, and not your own web view

With OAuth, the app never sees the password. It sends the user to the login server's page and gets back a short-lived **code**, which it exchanges for tokens.

That page must open in the system's browser component: `ASWebAuthenticationSession` on iOS, a Custom Tab or the newer Auth Tab on Android. The standard for native apps (RFC 8252) forbids an embedded web view:

- The app around a web view can read each key press and all cookies. So the user has to trust every app with their password.
- The browser already has the user's session, passkeys and password manager. A web view starts from nothing.

A native login form for your own app and server is possible, but then second factors and bot checks become your work, in every installed version. A standard for it (OAuth for First-Party Apps) is still a draft in December 2026, and it says that the browser flow is generally preferred.

### The way back is the weak point

```mermaid
sequenceDiagram
  participant A as App
  participant B as Browser
  participant L as Login
  A->>B: hash of verifier
  B->>L: user signs in
  L-->>B: code, state
  B-->>A: code, state
  A->>L: code, verifier
  L-->>A: tokens
```

**PKCE** ties the first and the last step together. The app sends the hash of a random secret at the start and the secret itself at the end. Somebody who catches only the code can't use it.

But is that enough? Here is what a small test login server answered in three cases:

```text
1 our app                        200
2 other app catches our code     400 invalid_grant
3 other app starts its own flow  200
```

Case 3 is the one candidates miss. The client id of your app isn't secret, since it's inside the app. Another app can start a login **as you**, with its own verifier. If the browser still has a session and the server doesn't ask anything, a code comes back. PKCE is satisfied, because it only proves that the same party began and ended the flow.

So the redirect address has to prove who receives it:

| Redirect address | Who can receive it |
| --- | --- |
| `com.example.shop:/callback` | Any app that registers the scheme |
| `https://login.example.com/app/callback` | Only the app that your domain names in its association file |

For iOS that file is `apple-app-site-association`, for Android `assetlinks.json`.

The modern browser components already close case 2: `ASWebAuthenticationSession` and Auth Tab give the answer only to the app that opened them, even with a custom scheme. Case 3 stays open until you use https (iOS 17.4 and later, Auth Tab with a host and path).

**State** is the third value. It's random, the app remembers it, and it must come back unchanged. It makes sure that the answer belongs to the question this app just asked.

### Staying signed in without random sign-outs

The access token lives for minutes, in memory. The refresh token gets new ones and lies in secure storage. For apps, the server should **rotate** it: each refresh returns a new refresh token, and the old one is dead. If an old one is used again, the server assumes a theft and ends the session.

The rule has a side effect, shown by the same test server:

```text
app     sends r1 -> 200, new token r2
widget  sends r1 -> 400, old token used again: session revoked
app     sends r2 -> 400, session is over
```

No thief was there. The app and its widget refreshed at the same time. The same happens when an answer gets lost in a tunnel: the server has moved to `r2`, the phone still has `r1`.

What a careful design does:

1. One refresh at a time inside the app. All other requests wait for its result.
2. Only the main app refreshes. A widget or a notification extension uses the access token it was given, and shows neutral content when that has expired. A file lock shared between processes looks tempting, but iOS kills an app that is suspended while it holds one.
3. Save the new refresh token before you use the new access token.
4. The server forgives one step back: the previous token still works until its replacement has been used once. That covers lost answers. The Sessions and Tokens topic explains the server side.
5. Only a clear "invalid" from the token endpoint ends the session. A timeout or a 500 never does.

Rotation helps because a copied token can be used. The stronger idea is a token that's useless when copied: with DPoP, each request carries a proof signed by a key that can't leave the phone. The banking profile FAPI 2.0 requires bound access tokens, by DPoP or mTLS, and advises servers not to rotate refresh tokens there.

### What a fingerprint proves

There are three levels, and the word "biometrics" covers all of them.

| Level | What the code does | What it proves |
| --- | --- | --- |
| 1. Gate | A callback says yes, the app shows the screen | Someone enrolled on this phone was here. Changed code can skip it |
| 2. Release | The system gives out a stored secret after the check | The same, and changed code can't skip it |
| 3. Sign | A key in hardware signs a message from the server after the check | The same, and the **server** can verify it |

At levels 1 and 2 the server learns nothing. It sees an ordinary token.

None of the levels answers the parent in the ticket. No API tells an app **whose** finger it was. What you can do:

- Bind the secret to the current set of fingers and faces: `.biometryCurrentSet` on iOS, and the default for biometric-only keys on Android. Whoever is added **later** makes the secret unusable, and the user has to sign in again.
- Say it when the user turns the feature on: "Everyone whose face or finger opens this phone can open the app."
- For risky steps, ask for something that a family member doesn't have.

Decide about the fallback as well. If the phone's passcode is accepted, everyone who knows the passcode is in.

> [!SENIOR]
> Level 3 is only as good as the registration of the key. If a stolen session can register a new device key, the thief simply brings their own. Tie registration to a fresh strong sign-in, tell the user on their other channels, and start new keys with a low limit. On Android, key attestation can also prove that the key is in hardware and needs biometrics.

### Passkeys inside an app

A **passkey** is a key pair for one website or service. The private key stays in the user's password manager, the server keeps the public key, and sign-in is a signature over a random value. In an app, three things are different from the web:

1. **The link between app and domain.** iOS needs the `webcredentials:` associated domain and the file on your server. Android needs `assetlinks.json` with the relation for login credentials.
2. **The origin.** The server checks where a request came from. iOS apps send your web address. Android apps send `android:apk-key-hash:` and the SHA-256 fingerprint of their signing certificate in URL-safe Base64, for example `Z-7T0OeIEk5u...`. Take all fingerprints from Play Console, because Google signs what users install. With your own key in the list, passkeys work in the debug build and fail in the store build.
3. **Sync.** Most passkeys are copied to the user's other devices, and can move between password managers. So a passkey proves the account's owner, not this one phone. For "this phone", use a separate hardware key.

### Sign-out is a server operation

Deleting the token on the phone hides the session. It doesn't end it. A copy of the refresh token still works, and so does the browser's own login session.

| Where | What must go |
| --- | --- |
| Server | Refresh token and its family, push token of this device |
| Browser | The login server's session, or the next tap signs the same person in again |
| App | Tokens, database, caches, web view cookies, shown notifications, widgets |
| System | On Android: `clearCredentialState`, twice (see below) |

Android's **restore credentials** sign a user in on a new phone after a restore. The default clear call leaves that key alone, so make a second call with `TYPE_CLEAR_RESTORE_CREDENTIAL`. A cloud copy can stay for weeks if the phone is offline, so the server must be able to end the key too.

## Code examples

### Sign-in on iOS

`challenge` is the hash of `verifier`, and `state` is a fresh random value for this attempt:

```swift
@Environment(\.webAuthenticationSession) private var browser

func signIn(_ attempt: LoginAttempt) async throws -> Tokens {
    let callback = try await browser.authenticate(
        using: attempt.authorizeURL,
        callback: .https(host: "login.example.com", path: "/app/callback"),
        preferredBrowserSession: nil,
        additionalHeaderFields: [:]
    )
    let code = try readCallback(callback, expectedState: attempt.state)
    return try await api.exchange(code: code, verifier: attempt.verifier)
}
```

The system refuses the https callback unless the app has `login.example.com` as a `webcredentials` associated domain. On shared devices, use an `.ephemeral` browser session, so nothing stays signed in.

The callback is input from outside, so `readCallback` is strict. First it compares `state`, then it looks for `error`, and only then does it take `code`.

### Sign-in on Android

`url` carries the same `state` and `challenge` as on iOS.

```kotlin
// androidx.browser 1.9 or later. Register before the activity starts.
private val launcher =
    AuthTabIntent.registerActivityResultLauncher(this, ::onLoginResult)

fun openLogin(url: Uri) = AuthTabIntent.Builder().build()
    .launch(launcher, url, "login.example.com", "/app/callback")

private fun onLoginResult(result: AuthTabIntent.AuthResult) {
    when (result.resultCode) {
        AuthTabIntent.RESULT_OK -> viewModel.finish(result.resultUri)
        AuthTabIntent.RESULT_CANCELED -> viewModel.cancelled()
        else -> viewModel.failed("link not verified")   // check assetlinks.json
    }
}
```

A browser without Auth Tab opens a Custom Tab instead. Then the answer comes as a normal App Link to your activity, and when the tab closes, the callback **also** reports `RESULT_CANCELED`. So `cancelled()` must not throw away an attempt that the link has just finished. Both paths end in the same strict check of `state`. Keep the attempt somewhere that survives if the system kills your app while the browser is open.

Flutter apps use `flutter_appauth`, React Native apps `react-native-app-auth` or `expo-auth-session`. Check your redirect: many examples still show a custom scheme.

### A payment that the server can check

At level 3, the server writes a message with an id, the payee and the amount, and stores it for two minutes. The phone signs exactly those bytes. The server then pays what it stored, not what the app sends back.

```python
def approve(user_id: int, approval_id: str, key_id: str, signature: bytes) -> dict:
    row = db.execute(                    # one statement, so an id works only once
        """UPDATE approval SET used_at = ? WHERE id = ? AND user_id = ?
           AND used_at IS NULL AND expires_at > ? RETURNING message""",
        (time.time(), approval_id, user_id, time.time())).fetchone()
    key = db.execute(
        "SELECT public_key FROM device_key WHERE key_id = ? AND user_id = ?",
        (key_id, user_id)).fetchone()
    if row is None or key is None:
        raise PermissionError("unknown, used or expired")
    try:
        load_der_public_key(key[0]).verify(signature, row[0], ec.ECDSA(SHA256()))
    except InvalidSignature:
        raise PermissionError("bad signature")
    return json.loads(row[0])            # pay what was stored
```

A small Kotlin program signed the first message, and the same signature was sent twice more:

```text
first:                       pays City Library, 1250 cents
again:                       refused: unknown, used or expired
old signature, new payment:  refused: bad signature
```

On the phone, the key was created with a biometric rule, so the system shows the prompt when you use it:

```swift
func sign(_ message: Data, keyBlob: Data, reason: String) throws -> Data {
    let context = LAContext()
    context.localizedReason = reason          // "Pay 12.50 EUR to City Library"
    let key = try SecureEnclave.P256.Signing.PrivateKey(
        dataRepresentation: keyBlob, authenticationContext: context)
    return try key.signature(for: message).derRepresentation
}
```

On Android you call `initSign` on a `Signature` with the Keystore key, wrap it in a `CryptoObject` for `BiometricPrompt`, and sign with the object that comes back. Call the Swift version off the main thread, because it waits for the user.

One detail breaks many first attempts: Keystore and `derRepresentation` give a DER signature, here 72 bytes with a varying length. JWT and DPoP want the raw form with exactly 64 bytes (`rawRepresentation` on iOS, a conversion on Android).

## Pitfalls and interview traps

> [!TRAP]
> "We use PKCE, so no other app can sign in as us." PKCE protects a code that was caught. It doesn't stop another app from starting its own flow with your public client id. Use an https redirect that only your verified app receives, and let the server ask the user before it gives out a code to a custom scheme.

> [!TRAP]
> "Face ID confirms that it's our customer." It confirms that someone enrolled on this phone was there. It also tells your server nothing, unless a key signs a message from the server.

> [!TRAP]
> "Sign-out deletes the token from the Keychain." The session on the server, the push token and the browser's login are still there. The next person taps "Sign in" and lands in the old account.

> [!TRAP]
> "The passkey proves that it's this phone." Passkeys are usually synced and can be moved. Keep a separate hardware key if a rule says "this device".

## Interview questions

### Q1. How should a mobile app sign users in with OAuth?

With the authorisation code flow and PKCE, in the system's browser component: `ASWebAuthenticationSession` on iOS, Auth Tab or a Custom Tab on Android.

The app creates a random verifier and a random state, and opens the login page with the hash of the verifier. After sign-in, the server redirects to an https address that only my verified app can receive. The app checks the state and exchanges the code together with the verifier for tokens.

The app has no client secret, because anything inside an app can be read. The access token stays in memory and lives for minutes. The refresh token goes into the Keychain, or a file encrypted with a Keystore key, and rotates with each use. The password never passes through my code, so the login page can add passkeys or a second factor without an app release.

### Q2. Why shouldn't an app show the login page in a web view?

Because the app around a web view controls it. It can read what the user types, the cookies and the page. If users learn to type their company or bank password into web views, each app they install could collect it. The standard for native apps forbids it, and Google, for example, blocks its sign-in page there.

There's also a practical side. A web view doesn't share the browser's session, so users type the password again, and passkeys may not work. And with the browser, changes to the login go live for all app versions at once.

### Q3. Which attack does PKCE stop, and which one does it not stop?

It stops the use of a stolen code. If another app or a log catches the code from the redirect, it can't exchange it, because the exchange needs the secret verifier that never left my app.

It doesn't stop another app from pretending to be mine. My client id is public. That app can start its own login with its own verifier, and if the user has a session in the browser, the server may return a code without asking anything.

Against that, the redirect address must identify the app. With an https address, the system gives it only to the app that my domain lists. With a custom scheme, any app can register the same one. If I have to support a custom scheme, the server should show a consent page each time instead of answering silently.

### Q4. Users are signed out at random since you turned on refresh token rotation. What do you check?

I look at the server log of one such session, first for "old token used again". If it's there, two parties used the same refresh token, and the question is who.

Usually it's us. Two parallel requests both got a 401 and both refreshed. Or a widget refreshed at the same time as the app. Or the answer to a refresh was lost, and the app repeated it with the old token. The time between the two uses tells me which: milliseconds, or after a network change.

In the app, I allow one refresh at a time and let only the main process do it. On the server, I accept the previous token until its replacement has been used once, because only then do I know that the phone received it. Every other reuse still ends the session. Then I watch the rate of sign-outs that users didn't start.

### Q5. What is wrong with this code?

```swift
context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,
                       localizedReason: "Confirm transfer") { ok, _ in
    if ok { api.transfer(amount: amount, to: payee) }
}
```

The biometric result is only a boolean in the app. On a phone with changed software, someone can turn it into `true`. More important, the server doesn't know about it. The transfer is an ordinary request with an access token, so whoever has the token can send it from a laptop with no finger at all.

I'd move the decision to the server. It creates a message with the payee, the amount, a one-time id and an expiry. A key in the Secure Enclave that requires biometrics signs it. The server checks the signature, uses the id once and pays what it stored.

If the amount is small, a gate may be fine for comfort. Then we shouldn't call it a security control, and limits on the server do the real work.

### Q6. How do you prove to the server that the user approved a payment on their own phone?

With a key pair that was created on the phone, in the Secure Enclave or the Keystore, and that needs biometrics for every use. The server got the public key when the device was registered, after a strong sign-in.

For each payment, the server creates the message: payee, amount, currency, a random id, valid for two minutes. The app shows these details and signs exactly those bytes. The server checks that the id is unused, verifies the signature against the key of this user, and executes the stored payment.

This stops replays and changed amounts, and a stolen token alone can't pay. It doesn't stop a caller who talks the user into it, or malware that changes what the screen shows. So limits and a delay for new payees still matter. The weak door is the registration of a new phone, so I put the strictest checks there.

### Q7. How do passkeys work in a native app, and what usually breaks?

The user's password manager holds a private key for my domain. To sign in, the server sends a random value, the system asks for face, finger or passcode, and returns a signature. A fake site or app can't get one, because the key is tied to the domain.

What breaks is the link between app and domain. On iOS it's the associated domain `webcredentials:` and the file on the server. On Android it's `assetlinks.json`, and in addition the server must accept the app's origin, which is a hash of the signing certificate. Teams test with the debug key and forget the one that Google Play uses.

I also plan for a user without a passkey, for example after a change of platform. That way back has to be as strong as the passkey, or attackers will use it instead.

### Q8. What must happen when the user signs out, and what if there's no network?

On the server: end the refresh token and everything derived from it, and remove the push token of this device. In the app: tokens, the account's database, caches, web view cookies, visible notifications and widgets. In the browser: the login session, otherwise the next sign-in goes straight into the old account.

Without a network I still clean the phone at once, because the user may be handing it over right now. The server call has to wait. I can keep only the refresh token for a small background job that revokes and deletes it, or let the session run into its idle limit. A list of active devices lets the user end it from elsewhere.

### Q9. How do you design sign-in for tablets that are shared between shifts?

I treat the tablet as company property with changing users. Personal shortcuts have to go: no biometric unlock, because the enrolled fingers belong to several colleagues, and no saved browser session, so I use an ephemeral one.

Sign-in must be quick, or people will share one account. A badge or a passkey on a security key works, with a short PIN that the server checks. Each user has their own database file and key. When a shift ends, or after some minutes without use, the app uploads open work, deletes that user's data and returns to the start screen.

Every action carries the person's own id.

### Q10. The crash reporting service turns out to contain refresh tokens from your app's logs. What do you do?

First I stop the flow: turn off that log field remotely if we can, or filter it at the service, and start a hotfix. Then I treat all tokens from that period as stolen, because we can't know who read them.

I ask which sessions are affected and whether tokens rotate. If they do, most of the logged ones are already dead, but the last one of each session may be alive. I'd revoke those sessions, even though the users have to sign in again, after telling support.

I search the same period for refreshes from unknown networks or devices. The security and privacy leads decide about notifying users, with the facts from me. Afterwards: tokens get a type that prints as "hidden", and a test looks for tokens in the crash payload.

### Q11. The design team wants a native login screen instead of the browser. How do you decide?

If the login page only looks foreign, I'd fix the design of that page. Otherwise I list what the browser gives us: passkeys and saved sessions, second factors, bot checks, and changes without an app release. With a native form, each of these becomes app code on two platforms, and old versions stay in use for years. The password also passes through our app and its SDKs.

If we have one app, our own accounts and no single sign-on, a native screen with passkeys through the system's API can be a good choice, with the browser as the fallback for anything unusual. If companies sign in with their own identity provider, it has to be the browser anyway.

## Problem solving

### Problem 1: The delivery app that signs drivers out

Drivers are thrown out of the app several times a day. The app refreshes on a 401. A background task sends the position every minute. The server rotates refresh tokens and revokes the session on reuse. From the log of one driver:

```text
09:14:02.118  refresh  family=81c  token=#44  ok      net=mobile
09:14:02.121  refresh  family=81c  token=#44  REUSED  net=mobile
09:14:02.122  revoke   family=81c
11:40:37.004  refresh  family=9a0  token=#07  ok      net=mobile
11:41:09.560  refresh  family=9a0  token=#07  REUSED  net=wifi
11:41:09.561  revoke   family=9a0
```

Explain both cases and fix them.

#### Solution

**09:14.** Three milliseconds apart, same network. The screen and the background task both got a 401 and both refreshed with `#44`. It's a race inside our own app.

Fix: one shared session object for the process. The first caller starts the refresh, and the others wait for its result. After waiting, a caller compares the token it failed with to the current one, and doesn't refresh again if it has already changed.

**11:41.** 32 seconds apart, and the network changed from mobile to Wi-Fi. The server answered the first refresh, but the answer never arrived. The app still had `#07` and tried again. No lock in the app can prevent this.

Fix on the server: `#08` was never used, so the server can know that it didn't arrive. It accepts `#07` once more, issues a new token and kills the lost one. As soon as a newer token has been used, `#07` is a sign of theft again. A fixed grace time of 30 seconds, a common choice, would have missed this case by two seconds.

**Also:** count revocations by app version and by the time between the two uses.

### Problem 2: Review this redirect setup

An Android shop app registers the activity below. The login server allows `shopapp://login` as redirect and returns the tokens directly in the address. A tester calls it critical. Explain why and write the new setup.

```markup
<activity android:name=".LoginResultActivity" android:exported="true">
    <intent-filter>
        <action android:name="android.intent.action.VIEW" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.BROWSABLE" />
        <data android:scheme="shopapp" android:host="login" />
    </intent-filter>
</activity>
```

#### Solution

**Why it's critical**

1. Any app can register `shopapp` and receive the answer.
2. The address contains the tokens themselves, so whoever receives it is signed in. There's no second step in which PKCE could help. Addresses also end up in logs and in the browser's history.
3. The activity accepts any link. A web page can open the app with an attacker's own token. The user is then in the attacker's account and may save their card there. Nothing checks that the app asked for this answer.

**New setup**

- On the server: the code flow with PKCE (`S256`), the old response type switched off for this client, and `https://login.example.com/app/callback` as the only redirect, compared character by character.
- In the app: Auth Tab with that host and path. For browsers without it, an intent filter with `android:autoVerify="true"` for the https address.
- `assetlinks.json` on `login.example.com` with all fingerprints from Play Console, and an automatic check that the file is reachable without a redirect.
- `state` is created per attempt, compared and deleted. An answer without an open attempt is ignored.

**Moving over.** Give the new app versions a new client id, watch the use of the old one fade, set a date and switch it off.

## Recap

- The login page belongs in the system's browser component. A web view lets the app read everything.
- PKCE protects a caught code. Only a verified https redirect proves which app receives it.
- Check `state` on every callback, and ignore answers that nobody asked for.
- Rotation needs one refresh at a time, one process that refreshes, and a server that forgives a lost answer.
- A fingerprint says "someone enrolled on this phone". Bind secrets to the current set, and tell users what that means.
- The server learns about biometrics only when a hardware key signs its message, once, with amount and payee inside.
- Passkeys need the app and domain link and the right Android origin. They prove the account's owner, not one device.
- Sign-out ends the refresh token, the push token and the browser session, and then removes the data on the phone.
- On shared devices, drop biometrics and saved browser sessions, and separate data by user.
